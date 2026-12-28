// 仅生成验证包。优化包同样只使用 Android 默认调试证书。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const mode = process.argv[2] ?? 'debug';
if (process.argv.length > 3 || !['debug', 'optimized'].includes(mode)) {
  throw new Error('用法：node scripts/build-android.mjs [debug|optimized]');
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
const project = join(root, 'capacitor');
run('pnpm', ['run', 'build']);
run('gradle', [...gradleFlags, ...(debug ? [':app:assembleDebug', ':app:assembleDebugAndroidTest'] : [':app:assembleRelease'])], project);
const variant = debug ? 'debug' : 'release';
const apk = join(project, 'app/build/outputs/apk', variant, 'app-' + variant + '.apk');
const tests = debug && join(project, 'app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');

function verify(file, testOnly) {
  const signature = run(join(tools, 'apksigner'), ['verify', '--verbose', '--print-certs', file], root, true);
  const certificate = signature.match(/Signer #1 certificate SHA-256 digest: ([a-f0-9]+)/i)?.[1];
  if (!certificate || !signature.includes('CN=Android Debug') || signature.includes('Signer #2 certificate')) {
    throw new Error('只接受单一 Android 调试签名');
  }
  run(join(tools, 'zipalign'), ['-c', '-P', '16', '4', file]);
  const meta = run(join(tools, 'aapt'), ['dump', 'badging', file], root, true);
  const pkg = 'me.colanns.mahoshojo.poc.capacitor' + (testOnly ? '.test' : '');
  if (!meta.includes("package: name='" + pkg + "'")) throw new Error('验证包名称异常');
  if (!testOnly) {
    const declared = meta.match(/^package: name='[^']+' versionCode='([0-9]+)' versionName='([^']+)'/m);
    if (!declared || Number(declared[1]) < 1 || declared[2] !== version) throw new Error('APK 与工作区版本不一致');
    if (meta.includes('application-debuggable') !== debug) throw new Error('调试标志与构建模式不一致');
    console.log('验证包版本', declared[2], 'versionCode', declared[1]);
  }
  const data = readFileSync(file);
  const libraries = unzipSync(data, { filter: ({ name }) => name.startsWith('lib/') && name.endsWith('.so') });
  // 如后续引入 64 位原生动态库，核对每个 ELF PT_LOAD，不能仅凭 ZIP 容器对齐下结论。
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
const output = resolve(root, 'artifacts', 'capacitor', mode);
mkdirSync(output, { recursive: true });
const sums = [];
for (const info of [main, androidTest].filter(Boolean)) {
  const name = 'maho-poc-capacitor-' + mode + (info === main ? '' : '-androidTest') + '.apk';
  copyFileSync(info.file, join(output, name));
  sums.push(info.digest + '  ' + name);
  console.log(name, info.size, 'bytes', info.digest);
}
writeFileSync(join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log('调试证书 SHA-256', main.certificate);
