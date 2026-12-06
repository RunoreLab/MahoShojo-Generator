// 设置页：云账号面板（`DESK-ONLINE-008`）。
//
// 会话状态来自 `DesktopCloudSessionStore` 进程级单例——顶栏账号区与本面板读的是
// 同一份投影、同一个授权流程（`use-desktop-cloud-session.ts`）。面板只保留自己
// 私有的交互状态：在线探针 busy 结果、授权 URL 的「已复制」提示与退出后的
// revoked 说明。
//
// 面板按正交状态投影而不是折叠成布尔值：`account` 是「本机认识谁」
// （cached-first 启动身份），`verification` 是本轮服务端结论，两者分开
// 表达——有身份且不可达时是「已登录（本机凭据）+ 服务暂时不可达」，既不是
// 「未登录」也不是「已验证」；无身份时 `bootstrapped=false` 仍是「尚未验证」，
// 不冒称已登出（DESK-ONLINE-008）。登录入口统一走 `requestAuth`：先经
// `cloud_auth_status` 验证身份再按需开授权流，没有绕过确认直达
// `startLogin` 的路径。
//
// 进入设置页时做一次有界、非阻塞再验证；与 bootstrap 在途验证会合。
// 已确认身份下的操作错误留给用户查看，下一次显式操作仍经同一 store 重试。

import { useEffect, useState } from 'react';

import type { DesktopCloudOnlineStatus } from '@mahoshojo/contracts/desktop-cloud';
import { Button } from '@mahoshojo/ui-web/card-library';

import { invoke } from '@tauri-apps/api/core';
import { DesktopCloudError, probeCloudOnlineStatus } from '../../platform/cloud-bridge';
import { useDesktopCloudSession } from './use-desktop-cloud-session';

const describeProbeError = (cause: unknown): string =>
  cause instanceof DesktopCloudError ? `${cause.code}：${cause.message}` : 'unknown bridge failure';

type OnlineDiagnostics = NonNullable<DesktopCloudOnlineStatus['diagnostics']>;

const credentialCheckLabel = {
  present: '可读取',
  absent: '本机未保存',
  invalid: '记录无效',
  unavailable: '读取失败',
} satisfies Record<OnlineDiagnostics['credentials'], string>;

const networkCheckLabel = {
  ok: '连接正常',
  dns: '域名解析失败',
  connection: '无法建立连接',
  tls: 'TLS 握手失败',
  timeout: '请求超时',
  http: 'HTTP 状态异常',
  'invalid-response': '服务响应格式无效',
  transport: '网络传输失败',
} satisfies Record<OnlineDiagnostics['network'], string>;

const StatusChip = ({ label, className }: { label: string; className: string }) => (
  <span className={`rounded-full border px-2 py-0.5 text-xs ${className}`}>{label}</span>
);

export const AccountPanel = () => {
  const { state: sessionState, store: sessionStore } = useDesktopCloudSession();
  const { account, bootstrapped, verification } = sessionState;
  const attempt =
    sessionState.authFlow.kind === 'authenticating' ? sessionState.authFlow : null;
  const busy = verification === 'checking' || attempt !== null;

  // 面板私有状态：退出结果说明、在线探针、授权 URL 复制提示。
  const [notice, setNotice] = useState<{ epoch: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probe, setProbe] = useState<DesktopCloudOnlineStatus | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const current = sessionStore.getSnapshot();
    // 顶栏登录/退出失败后才打开设置时，不让自动读取抹掉失败原因。
    // 启动或会话读取失败仍是 unreachable，进入设置可照常重新验证。
    const hasActionError = current.lastError !== null &&
      ['verified', 'signed-out', 'expired'].includes(current.verification);
    if (!hasActionError) void sessionStore.refresh();
    // 不在卸载时取消在途授权：flow 是进程级会话（顶栏发起的登录同样流经
    // 这个 store），只有显式「取消登录」、native deadline 或应用生命周期
    // 结束才终止它——离开设置页不等于放弃授权。
  }, [sessionStore]);

  const login = async () => {
    setError(null);
    setNotice(null);
    setCopied(false);
    await sessionStore.requestAuth();
  };

  const signOut = async () => {
    setError(null);
    setNotice(null);
    const epoch = sessionStore.getCredentialEpoch();
    const result = await sessionStore.signOut();
    const current = sessionStore.getSnapshot();
    if (
      result !== null && sessionStore.getCredentialEpoch() === epoch + 1 &&
      current.account === null && current.verification === 'signed-out'
    ) {
      setNotice({
        epoch: epoch + 1,
        text: result.revoked
          ? '已退出登录，服务端会话已同步作废。'
          : '已退出登录：本地凭据已删除，但服务端会话未能确认作废（可能已过期）。',
      });
      setProbe(null);
    }
  };

  const runProbe = async () => {
    setProbeBusy(true);
    setError(null);
    setNotice(null);
    setProbe(null);
    try {
      const result = await probeCloudOnlineStatus(invoke);
      setProbe(result);
    } catch (cause) {
      setError(`在线探针失败：${describeProbeError(cause)}`);
    } finally {
      setProbeBusy(false);
    }
  };

  const copyAuthorizeUrl = async () => {
    if (!attempt) return;
    try {
      await navigator.clipboard.writeText(attempt.authorizeUrl);
      setCopied(true);
    } catch {
      setCopied(false);
      setError('复制授权地址失败，请手动选中地址复制。');
    }
  };

  const panelError = error ?? sessionState.lastError;
  const diagnostics = probe?.diagnostics;

  return (
    <section
      data-testid="account-panel"
      className="rounded-lg border border-(--app-border) bg-(--app-surface) p-4"
    >
      <h2 className="mb-2 text-sm font-medium text-(--app-text-muted)">云账号</h2>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>会话状态：</span>
        {!bootstrapped && (
          <StatusChip
            label="尚未验证"
            className="border-(--app-border) text-(--app-text-muted)"
          />
        )}
        {bootstrapped && account === null && verification === 'checking' && (
          <span>正在读取…</span>
        )}
        {attempt && (
          <StatusChip
            label="授权进行中"
            className="border-(--app-accent) text-(--app-accent-strong)"
          />
        )}
        {account !== null && (
          <StatusChip
            label={`${verification === 'verified' ? '已登录' : '本机账号'} · ${account.displayName ?? account.username}`}
            className="border-(--app-accent) text-(--app-accent-strong)"
          />
        )}
        {account === null && verification === 'signed-out' && (
          <StatusChip
            label="未登录"
            className="border-(--app-border) text-(--app-text-muted)"
          />
        )}
        {account === null && verification === 'expired' && (
          <StatusChip
            label="会话已过期"
            className="border-(--app-accent) text-(--app-accent-strong)"
          />
        )}
        {account === null && verification === 'unreachable' && (
          <StatusChip
            label="服务不可用"
            className="border-(--app-border) text-(--app-text-muted)"
          />
        )}
        {account !== null && verification === 'unreachable' && (
          <StatusChip
            label="服务暂时不可达（显示本机账号）"
            className="border-(--app-border) text-(--app-text-muted)"
          />
        )}
        {account !== null && verification === 'checking' && (
          <span className="text-xs text-(--app-text-muted)">正在验证…</span>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {account === null && !busy && (
          <Button
            type="button"
            onClick={() => void login()}
          >
            登录账号
          </Button>
        )}
        {attempt && (
          <Button
            type="button"
            onClick={() => void sessionStore.cancelLogin()}
          >
            取消登录
          </Button>
        )}
        {account !== null && !attempt && (
          <Button
            type="button"
            onClick={() => void signOut()}
          >
            退出登录
          </Button>
        )}
        <Button
          type="button"
          disabled={probeBusy}
          onClick={() => void runProbe()}
        >
          {probeBusy ? '正在探测…' : '检查在线服务'}
        </Button>
      </div>

      {attempt && (
        <div className="mt-3 space-y-1.5 text-sm">
          <p>
            已在系统浏览器中打开授权页。完成登录后本面板会自动更新；若浏览器未弹出，请复制以下地址手动打开：
          </p>
          <p className="break-all rounded-md border border-gray-300 bg-gray-50 dark:border-gray-600 dark:bg-gray-900 px-2 py-1.5 font-mono text-xs">
            {attempt.authorizeUrl}
          </p>
          <Button
            type="button"
            onClick={() => void copyAuthorizeUrl()}
          >
            复制授权地址
          </Button>
          {copied && <span className="ml-2 text-xs text-(--app-text-muted)">已复制</span>}
        </div>
      )}

      <div aria-live="polite">
        {probe && (
          <dl className="mt-3 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
            {diagnostics ? (
              <>
                <dt className="text-(--app-text-muted)">项目服务探测</dt>
                <dd>
                  {networkCheckLabel[diagnostics.network]}
                  {diagnostics.httpStatus !== undefined && `（HTTP ${diagnostics.httpStatus}）`}
                </dd>
                <dt className="text-(--app-text-muted)">本机账号凭据</dt>
                <dd>{credentialCheckLabel[diagnostics.credentials]}</dd>
                {diagnostics.cfRay && (
                  <>
                    <dt className="text-(--app-text-muted)">CF-Ray</dt>
                    <dd className="font-mono">{diagnostics.cfRay}</dd>
                  </>
                )}
              </>
            ) : (
              <>
                <dt className="text-(--app-text-muted)">服务可达</dt>
                <dd>{probe.reachable ? '是' : '否'}</dd>
              </>
            )}
            <dt className="text-(--app-text-muted)">服务端契约</dt>
            <dd>{probe.contractVersion ?? '未声明'}</dd>
            <dt className="text-(--app-text-muted)">版本兼容</dt>
            <dd>{probe.compatible === null ? '无法判定' : probe.compatible ? '兼容' : '不兼容'}</dd>
          </dl>
        )}
      </div>

      {notice && notice.epoch === sessionStore.getCredentialEpoch() && account === null && (
        <p className="mt-3 text-sm text-(--app-text-muted)">{notice.text}</p>
      )}
      {panelError && (
        <p role="alert" className="mt-3 text-sm text-(--app-accent-strong)">
          {panelError}
        </p>
      )}
    </section>
  );
};


