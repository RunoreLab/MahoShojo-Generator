import { useEffect, useState } from 'react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { AppearanceSettingsSection } from '@mahoshojo/ui-web/settings';
import { KeyRound, ShieldCheck, Timer } from 'lucide-react';
import { MobileError, runtime } from '../platform/bridge';
import { readProfile, removeProfile, saveProfile, type DirectProfile } from '../platform/direct';
import { readDirectTimeout, saveDirectTimeout } from '../platform/direct-timeout';
import { useLeaveGuard } from '../platform/navigation';

const input = 'mt-1 block w-full min-h-12 rounded-lg border border-(--app-border-strong) bg-(--app-surface) px-3 text-base text-(--app-text)';
function blank() {
  return { name: '', baseUrl: '', model: '', apiKey: '', allowPublicHttp: false };
}

function initialLimit() {
  try {
    return { value: String(readDirectTimeout() ?? ''), dirty: false, error: '', message: '' };
  } catch (caught) {
    return { value: '', dirty: false, error: caught instanceof MobileError ? caught.message : '无法读取直连时限。', message: '' };
  }
}

export default function Settings({ navigate }: { navigate: (href: string) => void }) {
  const [profile, setProfile] = useState<DirectProfile | null>();
  const [draft, setDraft] = useState(blank);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  const [limit, setLimit] = useState(initialLimit);

  useLeaveGuard(() => dirty || saving || limit.dirty, '设置尚未确认保存，离开后需重新填写。确定离开？');

  function applyTimeout() {
    try {
      const seconds = saveDirectTimeout(limit.value);
      setLimit({ value: String(seconds ?? ''), dirty: false, error: '',
        message: seconds ? '之后的直连总时限为 ' + seconds + ' 秒。' : '之后的直连不限时。' });
    } catch (caught) {
      setLimit({ ...limit, error: caught instanceof MobileError ? caught.message : '未能保存直连时限。', message: '' });
    }
  }

  function reset(value: DirectProfile | null) {
    setProfile(value);
    setDraft(value ? { name: value.name, model: value.model, baseUrl: value.baseUrl,
      allowPublicHttp: value.allowPublicHttp, apiKey: '' } : blank());
    setDirty(false);
  }
  useEffect(() => {
    let live = true;
    setError('');
    void readProfile().then(value => { if (live) reset(value); })
      .catch(() => { if (live) setError('无法读取本机连接，请检查设备。'); });
    return () => { live = false; };
  }, [reload]);

  const cleartext = /^http:\/\//i.test(draft.baseUrl.trim());
  function edit(change: Partial<typeof draft>) {
    setDraft({ ...draft, ...change });
    setDirty(true);
    setMessage('');
  }

  async function apply(remove: boolean) {
    if (saving || profile === undefined) return;
    const question = remove ? '删除此连接和本机保存的密钥？' :
      (profile?.hasKey || profile?.keyUnavailable) && !draft.apiKey ? '本次没有填写密钥，将删除旧密钥并以无密钥方式连接。确定保存？' : '';
    if (question && !window.confirm(question)) return;
    setMessage('');
    setError('');
    setSaving(true);
    try {
      if (remove && profile) {
        await removeProfile(profile.id);
        reset(null);
        setMessage('已删除连接和密钥。');
      } else {
        const saved = await saveProfile({
          ...draft, name: draft.name.trim(), baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(), allowPublicHttp: cleartext && draft.allowPublicHttp,
        });
        reset(saved);
        setMessage('已在本机保存，尚未发送请求。');
      }
    } catch (caught) {
      setError(caught instanceof MobileError ? caught.message : '未能确认本机配置，请重新读取。');
      setDraft(value => ({ ...value, apiKey: '' }));
    } finally { setSaving(false); }
  }

  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-5 pb-10">
    <section aria-labelledby="connection" className="rounded-2xl border border-(--app-border) bg-(--app-surface) p-4 shadow-sm">
      <h1 className="flex items-center gap-2 text-lg font-semibold" id="connection"><KeyRound size={20} aria-hidden />模型连接</h1>
      <p className="mt-1 text-sm text-(--app-text-muted)">支持一个 OpenAI 兼容接口。生成由本机直连该服务，费用按服务商规则结算。</p>
      {profile?.keyUnavailable && <p role="alert" className="mt-3 text-sm text-(--app-accent-strong)">
        暂时无法读取此连接的密钥，已暂停发送。请重新填写密钥并保存，或删除连接。
      </p>}
      {profile && !profile.keyUnavailable && <p className="mt-3 flex items-center gap-2 text-sm">
        <ShieldCheck size={18} className="shrink-0" aria-hidden />{profile.name} · {profile.hasKey ? '密钥已保存在本机' : '无密钥'}
      </p>}
      {profile !== undefined && <form onSubmit={event => { event.preventDefault(); void apply(false); }} autoComplete="off">
        <fieldset className="mt-4 min-w-0 space-y-3 text-sm" disabled={saving}>
          <label className="block">连接名称
            <input className={input} value={draft.name} required maxLength={120} placeholder="我的模型"
              onChange={e => edit({ name: e.target.value })} />
          </label>
          <label className="block">接口根地址
            <input className={input} type="url" autoCapitalize="none" spellCheck={false} required maxLength={2048}
              placeholder="https://example.com/v1" value={draft.baseUrl}
              onChange={e => edit({ baseUrl: e.target.value, allowPublicHttp: false, apiKey: '' })} />
          </label>
          {cleartext && <label className="flex items-start gap-3 rounded-lg border border-(--app-border-strong) p-3">
            <input type="checkbox" className="mt-1 size-5 shrink-0" checked={draft.allowPublicHttp} required
              onChange={e => edit({ allowPublicHttp: e.target.checked })} />
            我了解 HTTP 会明文传输密钥和内容，允许此地址使用 HTTP。
          </label>}
          <label className="block">模型 ID
            <input className={input} autoCapitalize="none" spellCheck={false} required maxLength={256} value={draft.model}
              onChange={e => edit({ model: e.target.value })} />
          </label>
          <label className="block">API Key（可选）
            <input className={input} type="password" autoComplete="new-password" maxLength={8192}
              spellCheck={false} value={draft.apiKey} onChange={e => edit({ apiKey: e.target.value })} />
          </label>
          <p className="text-(--app-text-muted)">请核对服务地址。密钥不回显，修改地址即清空已填密钥。留空保存将移除旧密钥。</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!dirty} variant="primary" className="min-h-12 flex-1">{saving ? '处理中…' : '保存连接'}</Button>
            {profile && <Button variant="danger" onClick={() => void apply(true)}>删除连接</Button>}
          </div>
        </fieldset>
      </form>}
      {message && <p role="status" className="mt-2 text-sm">{message}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-(--app-accent-strong)">{error}</p>}
      {error && profile === undefined && <Button onClick={() => setReload(n => n + 1)}>重新读取</Button>}
      <Button className="mt-2 w-full" variant="link" onClick={() => navigate('/writing')}>打开随笔与最近一次生成</Button>
    </section>
    <section aria-labelledby="direct-timeout-title" className="rounded-2xl border border-(--app-border) bg-(--app-surface) p-4 shadow-sm">
      <h2 id="direct-timeout-title" className="flex items-center gap-2 text-lg font-semibold">
        <Timer size={20} aria-hidden />直连总时限
      </h2>
      <p id="direct-timeout-hint" className="mt-1 text-sm text-(--app-text-muted)">
        默认不限时。时限从本机发出请求开始计算，收到片段也不会重新计时。到时本机会停止等待，服务商仍可能处理或计费。
      </p>
      <form className="mt-4 space-y-3 text-sm" onSubmit={event => { event.preventDefault(); applyTimeout(); }}>
        <label className="block">总时长（秒，可选）
          <input id="direct-timeout" className={input} inputMode="numeric" autoComplete="off"
            aria-describedby="direct-timeout-hint direct-timeout-scope" placeholder="留空不限时" value={limit.value}
            onChange={e => setLimit({ value: e.target.value, dirty: true, error: '', message: '' })} />
        </label>
        <p id="direct-timeout-scope" className="text-(--app-text-muted)">
          可填 1 到 86400 秒，留空保存可取消时限。适用于本机之后的所有直连，换连接后仍生效。
        </p>
        <Button type="submit" disabled={!limit.dirty && !limit.error} className="min-h-12 w-full">保存时限</Button>
        {limit.message && <p role="status">{limit.message}</p>}
        {limit.error && <p role="alert" className="text-(--app-accent-strong)">{limit.error}</p>}
      </form>
    </section>
    <AppearanceSettingsSection />
    <p className="text-center text-xs text-(--app-text-muted)">Android · {runtime() === 'capacitor' ? 'Capacitor' : '浏览器预览'} · 功能验证版<br />作品保存在本机，卸载前请导出备份。</p>
  </div>;
}
