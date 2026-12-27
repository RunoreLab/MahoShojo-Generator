// 仅生成验证包。两个候选使用独立 applicationId 和 Android 默认调试证书。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const [runtime, mode = 'debug'] = process.argv.slice(2);
if (!['tauri', 'capacitor'].includes(runtime) || !['debug', 'optimized'].includes(mode)) {
  throw new Error('用法：node scripts/build-poc.mjs tauri|capacitor [debug|optimized]');
}
const debug = mode === 'debug';
const tools = join(process.env.ANDROID_HOME ?? '', 'build-tools', '36.0.0');
const env = { ...process.env, ORG_GRADLE_PROJECT_mahoPocTestSigning: 'true' };
if (!env.ANDROID_HOME || !env.JAVA_HOME || !existsSync(join(tools, 'apksigner'))) {
  throw new Error('请检查 ANDROID_HOME、JAVA_HOME 和 Android Build Tools 36.0.0');
}
function run(command, args, cwd = root, output = false) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: output ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' 未完成，退出码 ' + result.status);
  return result.stdout;
}

const gradleFlags = ['--max-workers=2', '-Pkotlin.compiler.execution.strategy=in-process'];
let apk;
let tests;
// 每套宿主独占输出目录，另一边构建时不能清掉 Rust 正在嵌入的文件。
run('pnpm', ['run', 'build', '--outDir', 'dist-' + runtime]);
if (runtime === 'tauri') {
  const project = join(root, 'src-tauri/gen/android');
  const cli = join(root, 'node_modules/.bin/tauri');
  if (!existsSync(join(project, 'gradlew'))) run(cli, ['android', 'init', '--ci', '--skip-targets-install']);
  run(process.execPath, ['scripts/prepare-tauri.mjs']);
  run(cli, ['android', 'build', '--ci', '--apk', ...(debug ? ['--debug'] : []), '-t', 'x86_64', 'aarch64']);
  const variant = debug ? 'debug' : 'release';
  apk = join(project, 'app/build/outputs/apk/universal', variant, 'app-universal-' + variant + '.apk');
  if (debug) {
    // CLI 已构建实际 APK 和两份 so。纯测试 APK 不应重入已经结束的 CLI 构建会话。
    run('./gradlew', [':app:assembleUniversalDebugAndroidTest', '-x', ':app:rustBuildUniversalDebug', ...gradleFlags], project);
    tests = join(project, 'app/build/outputs/apk/androidTest/universal/debug/app-universal-debug-androidTest.apk');
  }
} else {
  const project = join(root, 'capacitor');
  run('gradle', [...gradleFlags, ...(debug ? [':app:assembleDebug', ':app:assembleDebugAndroidTest'] : [':app:assembleRelease'])], project);
  const variant = debug ? 'debug' : 'release';
  apk = join(project, 'app/build/outputs/apk', variant, 'app-' + variant + '.apk');
  if (debug) tests = join(project, 'app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');
}

function verify(file, testOnly) {
  const signature = run(join(tools, 'apksigner'), ['verify', '--verbose', '--print-certs', file], root, true);
  const certificate = signature.match(/Signer #1 certificate SHA-256 digest: ([a-f0-9]+)/i)?.[1];
  if (!certificate || !signature.includes('CN=Android Debug') || signature.includes('Signer #2 certificate')) {
    throw new Error('只接受单一 Android 调试签名');
  }
  run(join(tools, 'zipalign'), ['-c', '-P', '16', '4', file]);
  const meta = run(join(tools, 'aapt'), ['dump', 'badging', file], root, true);
  const pkg = 'me.colanns.mahoshojo.poc.' + runtime + (testOnly ? '.test' : '');
  if (!meta.includes("package: name='" + pkg + "'")) throw new Error('验证包名称异常');
  if (!testOnly && meta.includes('application-debuggable') !== debug) throw new Error('调试标志与构建模式不一致');
  const data = readFileSync(file);
  const libraries = unzipSync(data, { filter: ({ name }) => name.startsWith('lib/') && name.endsWith('.so') });
  if (!testOnly && runtime === 'tauri') {
    for (const abi of ['arm64-v8a', 'x86_64']) {
      if (!libraries['lib/' + abi + '/libmaho_mobile_lib.so']) throw new Error('缺少 ' + abi);
    }
  }
  // 两个 64 位小端目标。核对每个 ELF PT_LOAD，不能仅凭 ZIP 容器对齐下结论。
  for (const [name, bytes] of Object.entries(libraries)) {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    if (b.readUInt32BE(0) !== 0x7f454c46 || b[4] !== 2 || b[5] !== 1) throw new Error('无法校验 ' + name);
    const offset = Number(b.readBigUInt64LE(32));
    let loads = 0;
    for (let i = 0; i < b.readUInt16LE(56); i++) {
      const pos = offset + i * b.readUInt16LE(54);
      if (b.readUInt32LE(pos) !== 1) continue;
      loads++;
      if (b.readBigUInt64LE(pos + 48) < 16384n ||
          (b.readBigUInt64LE(pos + 16) - b.readBigUInt64LE(pos + 8)) % 16384n !== 0n) {
        throw new Error('ELF 未按 16 KiB 对齐 ' + name);
      }
    }
    if (loads === 0) throw new Error('ELF 未找到 PT_LOAD 载入段');
  }
  return { file, certificate, digest: createHash('sha256').update(data).digest('hex'), size: data.length };
}

const main = verify(apk, false);
const androidTest = tests && verify(tests, true);
if (androidTest && main.certificate !== androidTest.certificate) throw new Error('测试 APK 证书不匹配');
const output = resolve(root, 'artifacts', runtime, mode);
mkdirSync(output, { recursive: true });
const sums = [];
for (const info of [main, androidTest].filter(Boolean)) {
  const name = 'maho-poc-' + runtime + '-' + mode + (info === main ? '' : '-androidTest') + '.apk';
  copyFileSync(info.file, join(output, name));
  sums.push(info.digest + '  ' + name);
  console.log(name, info.size, 'bytes', info.digest);
}
writeFileSync(join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log('调试证书 SHA-256', main.certificate);
