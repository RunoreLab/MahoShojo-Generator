// 只安装到用户指定、专用的干净模拟器。拒绝覆盖已有安装或隐式清除数据。
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const [runtime, serial] = process.argv.slice(2);
if (!['tauri', 'capacitor'].includes(runtime) || !/^emulator-\d+$/.test(serial ?? '')) {
  throw new Error('用法：node scripts/test-poc.mjs tauri|capacitor emulator-端口号');
}
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 270000 });
const pkg = 'me.colanns.mahoshojo.poc.' + runtime;
if (adb('shell', 'getprop', 'ro.kernel.qemu').trim() !== '1') throw new Error('请使用专用 Android 模拟器');
if (adb('shell', 'pm', 'list', 'packages', pkg).trim()) throw new Error('验证包已存在，请另选空白模拟器');
const dir = fileURLToPath(new URL('../artifacts/' + runtime + '/debug/', import.meta.url));
for (const suffix of ['', '-androidTest']) {
  const file = join(dir, 'maho-poc-' + runtime + '-debug' + suffix + '.apk');
  const result = adb('install', file);
  if (!result.includes('Success')) throw new Error('无法安装验证包');
}
function instrument(...args) {
  const result = adb('shell', 'am', 'instrument', '-w', ...args, pkg + '.test/androidx.test.runner.AndroidJUnitRunner');
  console.log(result);
  const count = result.match(/^OK \(([1-9]\d*) tests?\)\s*$/m);
  if (!count || /INSTRUMENTATION_FAILED|FAILURES!!!|Process crashed/.test(result)) {
    throw new Error('设备测试未通过');
  }
  return Number(count[1]);
}

// 宿主流程在独立进程运行，必须真实进入主界面。Tauri 关闭最后一个窗口会直接结束应用进程，
// 此场景让 Android 收到 instrumentation 结果后再统一清理，仍严格检查崩溃和失败。
const hostTest = 'me.colanns.mahoshojo.mobile.HostWorkflowTest';
const nativeTests = instrument('-e', 'notClass', hostTest);
const options = runtime === 'tauri' ? ['-e', 'waitForActivitiesToComplete', 'false'] : [];
const hostTests = instrument('-e', 'class', hostTest, ...options);
if (hostTests !== 1) throw new Error('未按预期完成宿主流程');
console.log(runtime + ' 已通过 ' + (nativeTests + hostTests) + ' 项设备测试');
