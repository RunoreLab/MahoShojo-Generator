// 只在专用模拟器跨页面测试失败时读取。不要打印日志、异常消息、安装路径或 dumpsys 原文。
import { spawnSync } from 'node:child_process';

const stages = new Set(['launch', 'home', 'recreate', 'storage', 'routes', 'direct', 'files', 'creation', 'draft', 'renderer', 'closing']);

export function describeHostFailure(serial, pkg, attempt) {
  function query(...args) {
    const result = spawnSync('adb', ['-s', serial, ...args], {
      timeout: 6000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    return result.status === 0 ? result.stdout : '';
  }

  const logs = query('logcat', '-b', 'main', '-b', 'crash', '-d', '-v', 'threadtime',
    '-s', 'MahoHostTest:I', 'AndroidRuntime:E', 'libc:F');
  const marker = 'attempt=' + attempt + ' phase=';
  let pid, phase, signal, frame;
  let fatal = false;
  for (const line of logs.split(/\r?\n/)) {
    const fields = line.match(/^\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+\s+\w\s+(\w+)\s*: (.*)$/);
    if (!fields) continue;
    const [, owner, tag, message] = fields;
    if (tag === 'MahoHostTest' && message.startsWith(marker)) {
      const name = message.slice(marker.length);
      if (!stages.has(name) || (pid && owner !== pid)) continue;
      pid = owner;
      phase = name;
    }
    if (owner !== pid) continue;
    if (tag === 'libc') signal ??= message.match(/^Fatal signal (\d{1,3})\b/)?.[1];
    if (tag === 'AndroidRuntime') {
      if (message.includes('FATAL EXCEPTION')) fatal = true;
      if (fatal) frame ??= message.match(/\bat me\.colanns\.mahoshojo\.[\w.$]+\(((?:MainActivity|PageWebView|MobileScreen|MobileHost|HostWorkflowTest)\.kt:\d{1,5})\)/)?.[1];
    }
  }
  if (!pid) return '未找到本次跨页面测试的阶段标记。';

  // 仅关联这次运行场景的主进程。忽略上一次 instrumentation 结束和刻意终止的渲染进程。
  const history = query('shell', 'dumpsys', 'activity', 'exit-info', pkg);
  const record = history.split(/ApplicationExitInfo #\d+:/).find(entry =>
    entry.match(/\btimestamp=.*?\bpid=(\d+)\b/)?.[1] === pid && entry.includes('process=' + pkg + ' reason='));
  const reason = record?.match(/\breason=(\d{1,3})\b/)?.[1];
  const status = record?.match(/\bstatus=(-?\d{1,4})\b/)?.[1];
  return [
    '跨页面测试阶段=' + phase, '退出原因码=' + (reason ?? '未知'), '状态码=' + (status ?? '未知'),
    fatal && '检测到未捕获异常', frame && '应用栈=' + frame, signal && '原生信号=' + signal,
  ].filter(Boolean).join('，');
}
