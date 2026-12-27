// 仅用于专用 AVD。验证单个优化包可交互，或对比同机两份优化包。强制停止进程，不清除应用数据。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [serial, mode, target] = process.argv.slice(2);
const smoke = mode === '--smoke';
if (process.argv.length !== 3 && !(smoke && process.argv.length === 5 && ['capacitor', 'tauri'].includes(target))) {
  throw new Error('用法：node scripts/measure-poc.mjs emulator-端口号 [--smoke capacitor|tauri]');
}
if (!/^emulator-\d+$/.test(serial ?? '')) throw new Error('请指定专用模拟器，例如 emulator-5574');
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {
  encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
}).trim();
const shell = (...args) => adb('shell', ...args);
if (shell('getprop', 'ro.kernel.qemu') !== '1' || shell('getprop', 'sys.boot_completed') !== '1') {
  throw new Error('请使用已启动且解锁的专用模拟器');
}
const hosts = smoke ? [target] : ['capacitor', 'tauri'];
const packageOf = host => 'me.colanns.mahoshojo.poc.' + host;
const builds = {};
for (const host of hosts) {
  const pkg = packageOf(host);
  const path = shell('pm', 'path', pkg).match(/^package:(\/data\/app\/[a-zA-Z0-9_.~=\-\/]+\/base\.apk)$/)?.[1];
  if (!path || !path.includes('/' + pkg + '-')) throw new Error('未找到验证包 ' + pkg);
  const apk = readFileSync(new URL('../artifacts/' + host + '/optimized/maho-poc-' + host + '-optimized.apk', import.meta.url));
  const digest = createHash('sha256').update(apk).digest('hex');
  if (shell('sha256sum', path).split(/\s/)[0] !== digest || /\bDEBUGGABLE\b/.test(shell('dumpsys', 'package', pkg))) {
    throw new Error('请先在模拟器安装本次构建的优化包 ' + pkg);
  }
  builds[host] = { sha256: digest, apkBytes: apk.length };
}

function lastDrawn(pkg) {
  const log = adb('logcat', '-d', '-b', 'main', '-b', 'system', '-v', 'epoch', '-s', 'ActivityTaskManager:I');
  return log.split('\n').filter(line => line.includes('Fully drawn ' + pkg + '/.MainActivity: ')).at(-1);
}

async function fullyDrawn(pkg, previous) {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    const line = lastDrawn(pkg);
    const time = line?.trim().match(/: \+(?:(\d+)s)?(?:(\d+)ms)?$/);
    if (time && line !== previous && (time[1] || time[2])) return Number(time[1] ?? 0) * 1000 + Number(time[2] ?? 0);
    await delay(150);
  }
  throw new Error('未收到本次首页可交互标记 ' + pkg);
}

function memory(pid) {
  const summary = shell('dumpsys', 'meminfo', pid).match(/TOTAL PSS:\s+(\d+)\s+TOTAL RSS:\s+(\d+)/);
  const peak = shell('cat', '/proc/' + pid + '/status').match(/^VmHWM:\s+(\d+) kB/m);
  if (!summary || !peak) throw new Error('设备未提供 PSS、RSS 或进程峰值 RSS');
  return { pssKiB: Number(summary[1]), rssKiB: Number(summary[2]), peakRssKiB: Number(peak[1]) };
}

function processes(pkg) {
  const pid = shell('pidof', pkg);
  if (!/^[0-9]+$/.test(pid)) throw new Error('没有唯一的主进程');
  // API 35 AOSP 通过 u0a<应用编号>i<隔离编号> 标明宿主。不可归属的进程不能合计。
  const records = shell('dumpsys', 'activity', 'processes').split('\n').filter(line => line.includes('*APP* UID'));
  const owner = records.find(line => line.includes(' ' + pid + ':' + pkg + '/'))?.match(/\/(u0a\d+)\}/)?.[1];
  const renderers = records.flatMap(line => {
    const m = line.match(/ (\d+):com\.android\.webview:sandboxed_process[^/]+\/(u0a\d+)i\d+\}/);
    return m && m[2] === owner ? [memory(m[1])] : [];
  });
  if (!owner || !renderers.length) throw new Error('无法确认专用 AVD 的 WebView 渲染进程归属');
  const main = memory(pid);
  return { main, renderers, combinedPssKiB: main.pssKiB + renderers.reduce((sum, item) => sum + item.pssKiB, 0) };
}

async function launch(host) {
  for (const other of hosts) shell('am', 'force-stop', packageOf(other));
  const pkg = packageOf(host);
  const before = lastDrawn(pkg);
  const output = shell('am', 'start', '-W', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER',
    '-n', pkg + '/.MainActivity');
  const first = output.match(/TotalTime:\s*(\d+)/);
  if (!first || !output.includes('Status: ok') || !output.includes('LaunchState: COLD')) throw new Error('未确认冷启动 ' + pkg);
  const fullyDrawnMs = await fullyDrawn(pkg, before);
  const timing = { host, firstDisplayMs: Number(first[1]), fullyDrawnMs };
  if (smoke) return timing;
  await delay(1250);
  return { ...timing, ...processes(pkg) };
}

const device = {
  sdk: shell('getprop', 'ro.build.version.sdk'), abi: shell('getprop', 'ro.product.cpu.abi'),
  pageBytes: Number(shell('getconf', 'PAGE_SIZE')), size: shell('wm', 'size'), density: shell('wm', 'density'),
  webview: shell('dumpsys', 'webviewupdate').split('\n').find(line => line.includes('Current WebView package'))?.trim(),
};
const samples = [];
// 每个宿主先预热一次，随后交替先后次序。进程冷启动，资源和系统缓存没有清除。
for (let round = smoke ? 1 : 0; round <= (smoke ? 1 : 6); round++) {
  for (const host of round % 2 ? hosts : hosts.toReversed()) {
    const result = await launch(host);
    if (round > 0) samples.push({ round, ...result });
    console.error(round ? '第 ' + round + ' 轮' : '预热', host, result.fullyDrawnMs + ' ms');
  }
}
console.log(JSON.stringify({ device, builds, samples }, null, 2));
