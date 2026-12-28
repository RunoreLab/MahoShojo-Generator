// 只安装到用户指定、专用的干净模拟器。拒绝覆盖已有安装或隐式清除数据。
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { describeHostFailure } from './host-failure.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const [serial] = process.argv.slice(2);
if (process.argv.length !== 3 || !/^emulator-\d+$/.test(serial ?? '')) {
  throw new Error('用法：node scripts/test-android.mjs emulator-端口号');
}
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 270000 });
const pkg = 'me.colanns.mahoshojo.poc.capacitor';
if (adb('shell', 'getprop', 'ro.kernel.qemu').trim() !== '1') throw new Error('请使用专用 Android 模拟器');
if (adb('shell', 'getprop', 'sys.boot_completed').trim() !== '1') throw new Error('请等待模拟器完成启动');
if (adb('shell', 'pm', 'list', 'packages', '-u', pkg).trim()) throw new Error('验证包或保留数据已存在，请另选空白模拟器');
const dir = fileURLToPath(new URL('../artifacts/capacitor/debug/', import.meta.url));
for (const suffix of ['', '-androidTest']) {
  const file = join(dir, 'maho-poc-capacitor-debug' + suffix + '.apk');
  // 查包与安装之间的状态可能变化。让系统在安装每个 APK 时再次拒绝替换已有包。
  const result = adb('install', '-R', file);
  if (!/^Success\r?$/m.test(result)) throw new Error('无法安装验证包');
}
function instrument(...args) {
  const attempt = args[1] === 'class' && args[2] === hostTest ? randomUUID() : undefined;
  const marker = attempt ? ['-e', 'mahoAttempt', attempt] : [];
  const result = adb('shell', 'am', 'instrument', '-w', ...args, ...marker, pkg + '.test/androidx.test.runner.AndroidJUnitRunner');
  // 系统崩溃摘要可能含异常参数。仅输出测试阶段和固定的系统信息。
  if (/Process crashed/.test(result)) console.error('Android 设备测试进程崩溃。');
  else console.log(result);
  const count = result.match(/^OK \(([1-9]\d*) tests?\)\s*$/m);
  if (!count || /INSTRUMENTATION_FAILED|FAILURES!!!|Process crashed/.test(result)) {
    if (attempt) console.error(describeHostFailure(serial, pkg, attempt));
    throw new Error('设备测试未通过');
  }
  return Number(count[1]);
}

// 主界面流程独立运行，必须真实启动页面并完成全部断言。
const hostTest = 'me.colanns.mahoshojo.mobile.HostWorkflowTest';
const nativeTests = instrument('-e', 'notClass', hostTest);
const hostTests = instrument('-e', 'class', hostTest);
if (hostTests !== 1) throw new Error('未按预期完成宿主流程');
console.log('Capacitor 已通过 ' + (nativeTests + hostTests) + ' 项设备测试');
