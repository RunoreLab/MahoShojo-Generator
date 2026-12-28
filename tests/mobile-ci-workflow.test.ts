import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hasBash } from './support/posix';

const read = (path: string) => readFileSync(path, 'utf8');
const yaml = read('.github/workflows/mobile-ci.yml');
const workflow = parse(yaml);
const job = workflow.jobs.verify;
const commands = job.steps.flatMap((step: { run?: string }) => step.run ? [step.run] : []) as string[];

describe('Android 验证渠道', () => {
  it('限制触发范围和凭据，只构建 Capacitor 并在验证后上传调试包', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    expect(workflow.on.push.branches).toEqual(['feature/android-client', 'feature/android-client-ci']);
    expect(workflow.on.push).not.toHaveProperty('tags');
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(workflow.jobs)).toEqual(['verify']);
    expect(job).not.toHaveProperty('environment');
    expect(job).not.toHaveProperty('permissions');
    expect(yaml).not.toMatch(/\bsecrets\b|id-token|gh release|production-release|pull_request_target|deploy:/i);
    expect(job.steps[0].with['persist-credentials']).toBe(false);
    expect(job).not.toHaveProperty('strategy.matrix.host');
    expect(job.name).toBe('Android · Capacitor');
    expect(yaml).not.toMatch(/tauri|cargo|rust-toolchain|ndk;|HOST_RUNTIME/i);
    const gradle = job.steps.find((step: { uses?: string }) => step.uses === 'gradle/actions/setup-gradle@v6');
    expect(gradle.with).toMatchObject({
      'gradle-version': '8.14.3',
      'cache-provider': 'basic',
      'cache-read-only': "${{ github.event_name != 'push' }}",
    });
    const steps = job.steps as { run?: string; uses?: string; with?: Record<string, unknown> }[];
    const build = steps.findIndex(step => step.run?.includes('android:build'));
    const test = steps.findIndex(step => step.run?.includes('android:test'));
    const upload = steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact'));
    expect(build).toBeGreaterThan(0);
    expect(steps[build].run).toContain('android:build debug');
    expect(steps[build].run).toContain('android:build optimized');
    expect(test).toBeGreaterThan(build);
    const device = steps[test].run ?? '';
    expect(device).toMatch(/airplane-mode enable[^]*Active default network: none[^]*android:test/);
    expect(device).toMatch(/android:test emulator-5574[^]*install -r .*optimized\.apk"[^]*measure-android\.mjs emulator-5574 --smoke/);
    expect(upload).toBeGreaterThan(test);
    expect(steps[upload].with?.path).toMatch(/^apps\/mobile\/artifacts\/.*\/debug\/$/);
    expect(yaml).not.toContain('continue-on-error');
  });

  it('显式共享虚拟设备目录，构建前检查模拟器可见性，启动超时必须报错', () => {
    const init = commands.find(command => command.includes('avdmanager create avd'));
    expect(init).toContain('export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"');
    expect(init).toContain('echo "ANDROID_AVD_HOME=$ANDROID_AVD_HOME" >> "$GITHUB_ENV"');
    expect(init).toContain('test -f "$ANDROID_AVD_HOME/maho35.ini"');
    expect(init).toContain('-list-avds | grep -Fx maho35');
    const launch = commands.find(command => command.includes('emulator @maho35'));
    expect(launch).toMatch(/done\s+if .*sys\.boot_completed.*!= 1 .*\n[^]*?exit 1/);
  });

  it.skipIf(!hasBash)('断网必须稳定，瞬时无网络、查询失败或持续联网均不能放行', () => {
    const device = commands.find(command => command.includes('emulator @maho35'))!;
    const start = device.indexOf('disconnect_maho_avd()');
    const end = device.indexOf('pnpm --filter @mahoshojo/mobile run android:test');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(device.slice(end)).toMatch(/android:test[^]*\nmaho_avd_offline\nadb [^]*--smoke\nmaho_avd_offline/);
    // 执行工作流原文。只模拟系统状态，不调用 adb 或等待真实时钟。
    const simulate = (...states: string[]) => spawnSync('bash', ['-c', `
      set -euo pipefail
      sleep() { :; }
      adb() {
        [[ "$*" == "-s emulator-5574 shell dumpsys connectivity" ]] || return 0
        local state
        IFS= read -r state || return 1
        echo probe >&2
        if [[ "$state" == error ]]; then return 1; fi
        printf '  Active default network: %s\\r\\n' "$state"
      }
      ${device.slice(start, end)}
      echo ready
    `], { input: states.join('\n') + '\n', encoding: 'utf8' });
    const recovered = simulate('none', '101', 'none', 'none', 'error', 'none', 'none', 'none');
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.stderr.match(/probe/g)).toHaveLength(8);
    expect(recovered.stdout).toContain('ready');
    for (const state of ['101', 'error', 'none pending']) {
      const failed = simulate('none', 'none', ...Array<string>(28).fill(state));
      expect(failed.status).toBe(1);
      expect(failed.stdout).not.toContain('ready');
      expect(failed.stderr).toContain('未安装验证包');
    }
  });

  it.skipIf(!hasBash)('模拟器服务尚未就绪时重新断网，不能在命令失败后开始安装', () => {
    const device = commands.find(command => command.includes('emulator @maho35'))!;
    const snippet = device.slice(device.indexOf('disconnect_maho_avd()'), device.indexOf('pnpm --filter @mahoshojo/mobile run android:test'));
    const run = (command: string, failures: number) => spawnSync('bash', ['-c', `
      set -euo pipefail
      sleep() { :; }
      target=$1
      failures=$2
      attempts=0
      adb() {
        if [[ "$*" == "-s emulator-5574 shell $target" ]]; then
          attempts=$((attempts + 1))
          echo radio >&2
          if (( attempts <= failures )); then return 1; fi
        elif [[ "$*" == "-s emulator-5574 shell dumpsys connectivity" ]]; then
          echo probe >&2
          echo 'Active default network: none'
        fi
        return 0
      }
      ${snippet}
      echo ready
    `, 'check-offline', command, String(failures)], { encoding: 'utf8' });
    for (const command of ['cmd connectivity airplane-mode enable', 'svc wifi disable', 'svc data disable']) {
      const booting = run(command, 2);
      expect(booting.status, booting.stderr).toBe(0);
      expect(booting.stderr.match(/radio/g)).toHaveLength(3);
      expect(booting.stderr.match(/probe/g)).toHaveLength(3);
      const missing = run(command, 30);
      expect(missing.status).toBe(1);
      expect(missing.stderr).not.toContain('probe');
      expect(missing.stdout).not.toContain('ready');
    }
  });

  it.skipIf(!hasBash)('每段多行脚本都是合法 Bash', () => {
    for (const command of commands) {
      const check = spawnSync('bash', ['-n'], { input: command, encoding: 'utf8' });
      expect(check.status, check.stderr).toBe(0);
    }
  });

  it.skipIf(process.platform === 'win32')('查包后才出现旧安装时，主包和测试包都拒绝覆盖，也不进入设备测试', () => {
    // 只在临时目录寻找 adb。即使验收脚本回归也不会连接真实设备。
    const bin = mkdtempSync(join(tmpdir(), 'maho-test-device-'));
    try {
      writeFileSync(join(bin, 'adb'), `#!/bin/sh
set -eu
[ "$1 $2" = "-s emulator-5574" ] || exit 2
shift 2
echo "$*" >> "$TRACE"
case "$*" in
  "shell getprop ro.kernel.qemu") echo 1 ;;
  "shell getprop sys.boot_completed") [ "$STATE" = booting ] || echo 1 ;;
  "shell pm list packages -u me.colanns.mahoshojo.poc.capacitor")
    case "$STATE" in
      existing) echo package:me.colanns.mahoshojo.poc.capacitor ;;
      error) exit 3 ;;
    esac ;;
  install*)
    [ "$2" = "-R" ] || exit 4
    case "$STATE:$3" in
      main:*debug.apk|test:*androidTest.apk) echo INSTALL_FAILED_ALREADY_EXISTS >&2; exit 5 ;;
      aborted:*) echo "No Success"; exit 0 ;;
    esac
    echo Success ;;
  "shell am instrument "*)
    echo "OK (1 test)" ;;
  *) exit 6 ;;
esac
`, { mode: 0o700 });
      const attempts = { booting: 0, existing: 0, error: 0, main: 1, test: 2, aborted: 1, clean: 2 };
      for (const [state, installs] of Object.entries(attempts)) {
        const trace = join(bin, state);
        const result = spawnSync(process.execPath, ['apps/mobile/scripts/test-android.mjs', 'emulator-5574'], {
          env: { ...process.env, PATH: bin, STATE: state, TRACE: trace }, encoding: 'utf8',
        });
        expect(result.status, state).toBe(state === 'clean' ? 0 : 1);
        const calls = readFileSync(trace, 'utf8').trim().split('\n');
        const commands = calls.filter(cmd => cmd.startsWith('install '));
        expect(commands, state).toHaveLength(installs);
        for (const cmd of commands) expect(cmd).toMatch(/^install -R /);
        expect(calls.filter(cmd => cmd.startsWith('shell am instrument ')), state).toHaveLength(state === 'clean' ? 2 : 0);
        if (state === 'main' || state === 'test') expect(result.stderr).toContain('INSTALL_FAILED_ALREADY_EXISTS');
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('跨页面测试崩溃后仅报告本轮进程的固定诊断，缺少日志时仍然失败', () => {
    const bin = mkdtempSync(join(tmpdir(), 'maho-host-failure-'));
    try {
      writeFileSync(join(bin, 'adb'), `#!/bin/sh
set -eu
[ "$1 $2" = "-s emulator-5574" ] || exit 2
shift 2
case "$*" in
  "shell getprop ro.kernel.qemu"|"shell getprop sys.boot_completed") echo 1 ;;
  "shell pm list packages -u me.colanns.mahoshojo.poc.capacitor") ;;
  install*) echo Success ;;
  "shell am instrument "*)
    if [ "$6" = notClass ]; then echo "OK (38 tests)"; exit 0; fi
    [ "$9" = mahoAttempt ] || exit 3
    echo "\${10}" > "$ATTEMPT"
    echo 'INSTRUMENTATION_RESULT: shortMsg=Process crashed. NEVER_PRINT'
    ;;
  "logcat "*)
    echo NEVER_PRINT >&2
    if [ "$STATE" = missing ]; then exit 4; fi
    IFS= read -r id < "$ATTEMPT"
    echo "12-28 11:00:00.001  334  335 I MahoHostTest: attempt=other phase=files"
    echo "12-28 11:00:01.002  123  124 I MahoHostTest: attempt=$id phase=launch"
    echo "12-28 11:00:01.003  123  124 I MahoHostTest: attempt=$id phase=recreate"
    echo "12-28 11:00:01.004  123  124 I MahoHostTest: attempt=$id phase=NEVER_PRINT"
    echo "12-28 11:00:01.005  334  335 F libc    : Fatal signal 6 (SIGABRT)"
    echo "12-28 11:00:01.006  123  124 E AndroidRuntime: FATAL EXCEPTION: NEVER_PRINT"
    echo "12-28 11:00:01.007  123  124 E AndroidRuntime:  at me.colanns.mahoshojo.poc.capacitor.MainActivity.onCreate(MainActivity.kt:18) NEVER_PRINT"
    ;;
  "shell dumpsys activity exit-info me.colanns.mahoshojo.poc.capacitor")
    echo 'ApplicationExitInfo #0: timestamp=now pid=334 process=me.colanns.mahoshojo.poc.capacitor reason=10 (USER REQUESTED) status=0'
    echo 'ApplicationExitInfo #1: timestamp=now pid=123 process=me.colanns.mahoshojo.poc.capacitor reason=4 (CRASH) status=9 description=NEVER_PRINT'
    ;;
  *) exit 5 ;;
esac
`, { mode: 0o700 });
      for (const state of ['crash', 'missing']) {
        const result = spawnSync(process.execPath, ['apps/mobile/scripts/test-android.mjs', 'emulator-5574'], {
          env: { ...process.env, PATH: bin, STATE: state, ATTEMPT: join(bin, state) }, encoding: 'utf8',
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('设备测试未通过');
        expect(result.stdout + result.stderr).not.toMatch(/NEVER_PRINT|原生信号|退出原因码=10|已通过 39 项/);
        if (state === 'crash') {
          expect(result.stderr).toContain('阶段=recreate，退出原因码=4，状态码=9');
          expect(result.stderr).toContain('应用栈=MainActivity.kt:18');
        } else expect(result.stderr).toContain('未找到本次跨页面测试的阶段标记');
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('安装测试只面向专用模拟器，不能清除已有安装', () => {
    const runner = read('apps/mobile/scripts/test-android.mjs');
    expect(runner).toContain('ro.kernel.qemu');
    expect(runner).toContain("'list', 'packages'");
    expect(runner).not.toMatch(/uninstall|'clear'|'-r'|'-d'/);
    expect(runner).toContain('INSTRUMENTATION_FAILED');
    expect(runner).toContain('Process crashed');
    expect(runner).toContain("instrument('-e', 'notClass', hostTest)");
    expect(runner).toContain("instrument('-e', 'class', hostTest)");
    expect(runner).toContain('hostTests !== 1');
  });
});
