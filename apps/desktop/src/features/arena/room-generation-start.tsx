import { useMemo, useRef, useState } from 'react';
import type { ArenaRoomSessionResponse } from '@mahoshojo/contracts/arena-room';
import { Button } from '@mahoshojo/ui-web/card-library';
import { RoomGenerationCancelAction, RoomGenerationStartConfirmButton, RoomGenerationPendingProposalsWarning } from '@mahoshojo/ui-web/arena-room';
import { captureArenaRoomGenerationCancelTarget, isArenaRoomGenerationCancelTargetCurrent, type ArenaRoomGenerationCancelTarget } from '@mahoshojo/multiplayer-core';
import { generationActionClassNames } from '@mahoshojo/ui-web/generation-actions';
import { prepareDesktopRoomStartSource } from './room-source';
import { desktopRoomStartSourceBudget } from './room-source-budget';
import type { DesktopArenaRoomSession, DesktopRoomState } from './room-session';
import type { ArenaDraft } from './session';
import { useDesktopAiConfig } from '../ai-config/use-desktop-ai-config';
import { DesktopRoomGenerationFunding, roomFundingBlockedReason, roomFundingLabel, type DesktopRoomFunding } from './room-generation-funding';

type Confirmation = { identity: symbol; session: ArenaRoomSessionResponse; draft: ArenaDraft; funding: DesktopRoomFunding; credentialRevision: number; intentId?: string };
/** Abandoning local retry material never claims that the server did not start. */
export function DesktopRoomStartTracking({ owner, state, disabled }: {
  owner: DesktopArenaRoomSession; state: DesktopRoomState; disabled: boolean;
}) {
  const [confirmation, setConfirmation] = useState<{ identity: symbol; intentId: string } | null>(null);
  const pending = state.unknown?.operation === 'generationStart' || state.unknown?.cancelMode === 'starting-v1' ? state.unknown : null;
  const blocked = disabled || state.busy || state.generationReading || state.phase === 'unavailable';
  const current = confirmation && confirmation.identity === owner.confirmationOwner() && pending?.intentId === confirmation.intentId ? confirmation : null;
  return <>
    {pending?.intentId ? <section aria-label="停止本机生成跟踪">
      <button type="button" className={generationActionClassNames.secondary} disabled={blocked} onClick={() => {
        const identity = owner.confirmationOwner(); if (identity && pending.intentId && !blocked) setConfirmation({ identity, intentId: pending.intentId });
      }}>停止本机跟踪并返回大厅</button>
      {current ? <div role="alertdialog" aria-label="确认停止本机生成跟踪">
        <p>这不会取消服务器任务。原材料和重试许可会被销毁，不能再以原 ID 重试；本窗口仍保留原房间防重复记录，暂不能开始新生成，但可查看、退出或换房。关闭应用会丢失本机记录，不代表生成未发生。</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" size="sm" disabled={blocked} onClick={() => { const frozen = current; setConfirmation(null); void owner.endGenerationStartTracking(frozen.intentId, frozen.identity); }}>确认停止本机跟踪</Button>
          <Button size="sm" onClick={() => setConfirmation(null)}>继续保留跟踪</Button>
        </div>
      </div> : null}
    </section> : null}
    {state.generationStartBlocked ? <section aria-label="未确认生成防重复记录">
      <p>本窗口保留一条未确认生成记录，暂不允许新的生成。大厅、只读、退出和换房仍可使用。</p>
      {state.generationStartFence ? <>
        <p>原房间：{state.generationStartFence.roomId}。原请求：{state.generationStartFence.generationRequestId}。只能核对，不能重新发送原请求；明确关闭原房间也不等于停止服务器模型。</p>
        <Button size="sm" disabled={disabled || state.busy || !!state.unknown || !!state.session && state.session.roomId !== state.generationStartFence.roomId} onClick={() => { void owner.checkGenerationStartFence(); }}>只读核对保留记录的原房间</Button>
        {state.session && state.session.roomId !== state.generationStartFence.roomId ? <p>请先明确断开当前房间、返回大厅，再核对原房间；当前成员草稿不会被只读按钮悄悄替换。</p> : null}
      </> : <p>请由原账号核对其未确认记录。这里不会显示其它账号的房间或请求信息。</p>}
    </section> : null}
  </>;
}
/** A confirmation never follows changed source/authority, and never stores a large request. */
export function DesktopRoomGenerationStart({ owner, state, draft, isDraftCurrent, disabled }: {
  owner: DesktopArenaRoomSession; state: DesktopRoomState; draft: ArenaDraft;
  isDraftCurrent: (draft: ArenaDraft) => boolean; disabled: boolean;
}) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [stopConfirmation, setStopConfirmation] = useState<{ identity: symbol; intentId: string; target: ArenaRoomGenerationCancelTarget } | null>(null);
  const { state: aiState, store: aiStore } = useDesktopAiConfig();
  const [funding, setFunding] = useState<DesktopRoomFunding>({});
  const fundingRef = useRef(funding);
  const changeFunding = (next: DesktopRoomFunding) => { fundingRef.current = next; setFunding(next); setConfirmation(null); };
  const fundingCurrent = (value: DesktopRoomFunding) => fundingRef.current === value && !roomFundingBlockedReason(value, aiStore.getSnapshot(), aiStore);
  const fundingBlocked = roomFundingBlockedReason(funding, aiState, aiStore);
  const session = state.session, identity = owner.confirmationOwner();
  const pending = state.unknown?.operation === 'generationStart' ? state.unknown : null;
  const stopCurrent = stopConfirmation && stopConfirmation.identity === identity && pending?.intentId === stopConfirmation.intentId
    && isArenaRoomGenerationCancelTargetCurrent(stopConfirmation.target, session) ? stopConfirmation : null;
  const stopBlocked = disabled || owner.startingCancelBlockedReason() !== null;
  const current = confirmation && confirmation.identity === identity && confirmation.session === session
    && confirmation.draft === draft && isDraftCurrent(draft)
    && (confirmation.intentId !== undefined || confirmation.funding === funding && fundingCurrent(confirmation.funding) && confirmation.credentialRevision === aiStore.getCredentialIntentRevision())
    && (confirmation.intentId === undefined ? !pending : pending?.intentId === confirmation.intentId) ? confirmation : null;
  const blocked = disabled || !!fundingBlocked || owner.startGenerationBlockedReason() !== null;
  const retryBlocked = disabled || state.busy || state.phase !== 'online' || !state.snapshotReceived || !pending?.generationStart?.retryable;
  const confirm = () => {
    setConfirmation(null);
    if (!current || disabled) return;
    if (current.intentId) { void owner.retryStartGeneration(current.intentId, current.identity); return; }
    void owner.startGeneration(current.session, current.identity, () => prepareDesktopRoomStartSource(current.draft), () => isDraftCurrent(current.draft) && fundingCurrent(current.funding) && current.credentialRevision === aiStore.getCredentialIntentRevision(), current.funding.presetConfig);
  };
  return <section aria-label="房主开始多人生成">
    <DesktopRoomVisibleSources draft={draft} busy={state.busy} />
    {!pending ? <DesktopRoomGenerationFunding value={funding} onChange={changeFunding} state={aiState} store={aiStore} disabled={disabled || owner.startGenerationBlockedReason() !== null} />
      : <p>原请求使用：{roomFundingLabel({ presetConfig: pending.generationStart?.presetConfig })}。重试仅沿本机冻结的原请求，不取当前设置中的模型或 Key。</p>}
    <p>当前可见配置与完整本地来源一致后才可开始；流式/非流式偏好不影响房间的实时共享战报。</p>
    {pending ? <>
      <p>{session?.snapshot.activeGeneration?.state === 'starting' ? '已占位，尚未确认启动。可只读核对、在原任务明确缺失后显式重试，或明确放弃原重试后尝试一次停止。' : '原生成请求结果未知。'}只读核对不会开始新任务；以原请求重试可能补执行原任务，不会读取新草稿。离开页面只断开本机连接，不取消服务器任务。</p>
      {!pending.generationStart?.retryable ? <p>原材料或授权暂不可用于重试。请只读核对；换账号、页面或房间后不会拼回旧请求，也不能据此另开新任务。</p> : null}
      <button type="button" className={generationActionClassNames.secondary} disabled={state.busy || disabled} onClick={() => { void owner.reconcile(); }}>只读核对生成状态</button>
      <button type="button" className={generationActionClassNames.secondary} disabled={retryBlocked} onClick={() => {
        if (identity && session && pending.intentId && !retryBlocked) { setStopConfirmation(null); setConfirmation({ identity, session, draft, funding, credentialRevision: aiStore.getCredentialIntentRevision(), intentId: pending.intentId }); }
      }}>以原请求重试</button>
      <RoomGenerationCancelAction startingHandoff confirmation={!!stopCurrent} disabled={stopBlocked}
        onRequest={() => {
          const target = captureArenaRoomGenerationCancelTarget(session);
          if (identity && pending.intentId && target && !stopBlocked) { setConfirmation(null); setStopConfirmation({ identity, intentId: pending.intentId, target }); }
        }} onDismiss={() => setStopConfirmation(null)} onConfirm={() => {
          const frozen = stopCurrent; setStopConfirmation(null);
          if (frozen && !stopBlocked) void owner.cancelPendingStart(frozen.intentId, frozen.target, frozen.identity);
        }} />
      {owner.startingCancelBlockedReason() ? <p>{owner.startingCancelBlockedReason()}</p> : null}
    </> : <>
      <button type="button" className={generationActionClassNames.primary} disabled={blocked} onClick={() => {
        if (identity && session && !blocked) setConfirmation({ identity, session, draft, funding, credentialRevision: aiStore.getCredentialIntentRevision() });
      }}>开始多人生成</button>
      {owner.startGenerationBlockedReason() ? <p>{owner.startGenerationBlockedReason()}</p> : null}
      <button type="button" className={generationActionClassNames.secondary} disabled={disabled || state.busy} onClick={() => { void owner.reconnect(); }}>只读核对当前房间状态</button>
    </>}
    {current ? <div role="alertdialog" aria-label={current.intentId ? '确认原请求重试' : '确认多人生成配置'}>
      {current.intentId ? <p>这会再次提交原请求，可能补执行尚未开始的生成；不是只读查询。账号、页面、房间或原材料失效时不会发送。</p>
        : <><p>本次：{roomFundingLabel(current.funding)}。{current.funding.presetConfig ? '所选已保存 Key 将由 Native 读取并交给项目生成服务转发输入。' : ''}</p><p>确认使用下方当前可见设置和完整本地正文开始？不会应用未处理的提案。配置未发布或来源不完整时会阻止发送。</p>
          <RoomGenerationPendingProposalsWarning count={session?.snapshot.proposals.filter(item => item.status === 'submitted').length ?? 0} /></>}
      <RoomGenerationStartConfirmButton retry={!!current.intentId} disabled={current.intentId ? retryBlocked : blocked} onConfirm={confirm} />
      <Button size="sm" onClick={() => setConfirmation(null)}>返回检查</Button>
    </div> : null}
  </section>;
}

/** Browse each full local source without enabling editor mutations or keeping a second whole draft. */
function DesktopRoomVisibleSources({ draft, busy }: { draft: ArenaDraft; busy: boolean }) {
  const [selection, setSelection] = useState('');
  const entries = useMemo(() => Object.entries(draft).filter(([key]) => !['generationMode'].includes(key)), [draft]);
  const budget = useMemo(() => desktopRoomStartSourceBudget(draft), [draft]);
  const text = useMemo(() => busy || budget || !selection ? '' : JSON.stringify(entries.find(([key]) => key === selection)?.[1], null, 2), [entries, selection, busy, budget]);
  return <section aria-label="房主完整本机来源只读检查">
    <label>查看完整来源或设置<select aria-label="选择完整本机来源" disabled={busy || !!budget} value={selection} onChange={event => setSelection(event.target.value)}>
      <option value="">选择要检查的部分</option>{entries.map(([key]) => <option key={key} value={key}>{key}</option>)}
    </select></label>
    {budget ? <p role="alert">{budget === 'complexity' ? '本机材料结构过于复杂' : '本机材料超过 12 MiB 来源检查上限'}，无法在本房间完整检查或开始。请减少材料后重试；普通草稿保持完整，不会截断。</p> : null}
    <p>这是眼前草稿的完整本机正文，可逐项只读检查。在线引用仍由服务器按公开来源校验；发送时不会从隐藏草稿另取正文。</p>
    {text ? <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all">{text}</pre> : null}
  </section>;
}
