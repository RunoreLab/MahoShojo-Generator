import { useState } from 'react';
import { ArrowRightLeft, BookOpen, Check, Coins, Layers, LockKeyhole, RotateCcw, X } from 'lucide-react';
import {
  ATTACKS, cardStats, deckFor, FIRST_EDITABLE, FIRST_FLEX, learnedCards, learningOffers, LESSON_PRICE,
  PRESETS, replacementOptions, type BattleCard, type DeckAction, type Hero,
} from '@mahoshojo/domain/rpg';
import { BaseModal } from '../modal';
import { ArtPicker, artId, CardArt } from './Art';
import { Action, Title, accent, field, inset, muted, panel, prose } from './bits';
import { HandCard } from './DuelCard';

type DeckProps = { hero: Hero; change: (action: DeckAction) => void };

function slotLabel(index: number) {
  if (index < 4) return '基础';
  if (index === 4) return '流派';
  if (index < FIRST_EDITABLE) return '招式';
  if (index < FIRST_FLEX) return '可换';
  return '自由';
}

function CardDetails({ hero, card }: { hero: Hero; card: BattleCard }) {
  const stats = cardStats(hero, card);
  return <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <strong>{card.name}</strong>
      {card.source && <span className={muted}>{card.borrowed ? '借自' : ''}{card.source}</span>}
    </div>
    <p className="flex flex-wrap gap-x-2 text-sm tabular-nums">
      <span>攻击 {stats.attack}</span><span>防护 {stats.guard}</span><span>交锋 {stats.clash}</span>
      {stats.counter && <span className={accent}>对{ATTACKS[stats.counter]} +2</span>}
      {stats.cost > 0 && <span>耗能 {stats.cost}</span>}
      {stats.spend > 0 && <span>耗印 {stats.spend}</span>}
    </p>
    <p className={prose}>{stats.hint}</p>
    {card.skill && <p className={prose}>「{card.skill.source}」</p>}
  </div>;
}

function deckCounters(hero: Hero, cards: BattleCard[]) {
  const counts = { physical: 0, magic: 0, guarding: 0 };
  for (const card of cards) {
    const { counter } = cardStats(hero, card);
    if (counter) counts[counter]++;
  }
  return counts;
}

function DeckSlot({ hero, change, index, close, counts }: DeckProps & {
  index: number; close: () => void; counts: ReturnType<typeof deckCounters>;
}) {
  const [query, setQuery] = useState('');
  const card = deckFor(hero)[index];
  const { counter } = cardStats(hero, card);
  const editable = index >= FIRST_EDITABLE;
  const flex = index >= FIRST_FLEX;
  const id = artId(hero, card);
  const options = editable ? replacementOptions(hero, index - FIRST_EDITABLE) : [];
  const keyword = query.trim().toLowerCase();
  const shown = keyword ? options.filter(({ card: option }) =>
    [option.name, option.source, cardStats(hero, option).hint].some(v => v?.toLowerCase().includes(keyword))) : options;
  return <BaseModal isOpen onClose={close} maxWidthClassName="max-w-2xl"
    title={'第 ' + (index + 1) + ' 张 · ' + card.name}>
    <div className="space-y-4">
      <div className="grid items-center gap-3 sm:grid-cols-3">
        <div className="aspect-video overflow-hidden rounded-xl bg-(--creator-subpanel-muted-bg)">
          <CardArt id={id} kind={card.kind} />
        </div>
        <div className="min-w-0 space-y-2 sm:col-span-2">
          <CardDetails hero={hero} card={card} />
          <ArtPicker id={id} kind={card.kind} name={card.name} />
        </div>
      </div>
      {!editable ? <p className={prose}>{index < 4 ? '基础牌固定保留，保障每副牌都有攻防手段。'
        : index === 4 ? '流派牌随角色固定保留。' : '在「成长」中更换装备的招式，未装备时自动补入替补牌。'}</p> :
        <section className="space-y-3 border-t border-(--app-border-strong) pt-4">
          <h3 className="font-semibold">{flex ? '自由位 · 选择训练牌或学会的借招' : '选择训练牌'}</h3>
          {counter && counts[counter] === 1 && <p className={prose}>
            「{card.name}」是牌组中唯一对{ATTACKS[counter]} +2 的牌。
          </p>}
          {flex && !hero.deck?.learned.length && <p className={prose}>在自由挑战中战胜预设对手后，可免费学习一项技巧。</p>}
          {options.length > 8 && <input className={field} type="search" aria-label="筛选换入的牌"
            placeholder="搜索牌名、来源或效果" value={query} onChange={e => setQuery(e.target.value)} />}
          {!shown.length && <p className={muted} role="status">没有匹配的牌。试试其他名称或效果。</p>}
          {shown.map(({ card: option, reason }) => (
            <div key={option.id} className={inset + ' flex flex-wrap items-center justify-between gap-3'}>
              <CardDetails hero={hero} card={option} />
              <Action icon={reason ? LockKeyhole : ArrowRightLeft} disabled={!!reason}
                aria-label={'换入' + option.name + (option.source ? '，来自' + option.source : '') + (reason ? '，' + reason : '')}
                onClick={() => { change({ kind: 'replace', index: index - FIRST_EDITABLE, id: option.id }); close(); }}>
                {reason || '换入'}
              </Action>
            </div>
          ))}
        </section>}
    </div>
  </BaseModal>;
}

export function DeckLessons({ hero, foeId, change }: DeckProps & { foeId: string }) {
  const [pending, setPending] = useState<string | null>(null);
  const offers = learningOffers(hero, foeId);
  const acquired = learnedCards(hero, foeId);
  const selected = offers.find(o => o.card.id === pending);
  const first = offers[0];
  if (!first && !acquired.length) return null;
  const source = first?.card.source ?? acquired[0].source;
  return <section className={inset + ' space-y-3 [overflow-wrap:anywhere]'} aria-label={'向' + source + '学习'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">向{source}学习</h3>
      <span className={muted}>已学 {acquired.length} / {acquired.length + offers.length} · 金币 {hero.coins}</span>
    </div>
    {acquired.length > 0 && <p className={prose} role="status">已学会{acquired.map(c => '「' + c.name + '」').join('、')}。可在牌组的自由位换入。</p>}
    {first && <p className={prose}>{first.price
      ? '再战胜该对手 ' + (first.nextFreeWin - first.wins) + ' 次可免费选一项，也可用金币提前学。'
      : '本次可免费任选一项。可稍后在牌组中继续选择。'}</p>}
    {offers.map(({ card, price }) => <div key={card.id}
      className="flex flex-wrap items-center justify-between gap-2 border-t border-(--app-border-strong) pt-3">
      <CardDetails hero={hero} card={card} />
      <Action icon={price ? Coins : BookOpen} main={!price} disabled={price > hero.coins}
        aria-label={'学习' + card.name + '，' + (price ? price + ' 金币' : '免费')}
        onClick={() => price ? setPending(card.id) : change({ kind: 'learn', id: card.id, price })}>
        {price ? (price > hero.coins ? '金币不足' : '提前学') + ' · ' + price + ' 金币' : '免费学习'}
      </Action>
    </div>)}
    {selected && <BaseModal isOpen title="提前学习" maxWidthClassName="max-w-md" onClose={() => setPending(null)}>
      <p className={prose}>花费 {selected.price} 金币学习「{selected.card.name}」后，还剩 {hero.coins - selected.price} 金币。也可以再战胜{source} {selected.nextFreeWin - selected.wins} 次免费学习。</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Action icon={X} onClick={() => setPending(null)}>取消</Action>
        <Action main icon={Check} disabled={hero.coins < selected.price} onClick={() => {
          change({ kind: 'learn', id: selected.card.id, price: selected.price });
          setPending(null);
        }}>确认花费 {selected.price} 金币</Action>
      </div>
    </BaseModal>}
  </section>;
}

function LessonBook({ hero, change }: DeckProps) {
  const [selection, setSelection] = useState('');
  const foes = hero.records.filter(r => r.mode === 'duel' && r.wins && PRESETS.some(p => p.id === r.foeId));
  const selected = foes.find(r => r.foeId === selection) ?? foes.find(r => learningOffers(hero, r.foeId)[0]?.price === 0) ?? foes[0];
  return <section className={panel + ' space-y-3'}>
    <Title icon={BookOpen}>借招 · 已学 {hero.deck?.learned.length ?? 0} 项</Title>
    <p className={prose}>自由挑战中，每位预设对手的第 1、3、5 次胜利各能免费选一项。首选后也可以每项 {LESSON_PRICE} 金币提前学。借招在符合原流派条件时提高对位攻击。终结技只学起势，消耗 1 枚印记打出强攻。</p>
    {selected && <>
      <label className="block space-y-1">
        <span className={muted}>已战胜的对手</span>
        <select className={field} value={selected.foeId} onChange={e => setSelection(e.target.value)}>
          {foes.map(foe => {
            const offer = learningOffers(hero, foe.foeId)[0];
            return <option value={foe.foeId} key={foe.foeId}>{foe.name} · {foe.wins} 胜 · {!offer ? '已学全' : !offer.price ? '可免费学' : '可提前学'}</option>;
          })}
        </select>
      </label>
      <DeckLessons key={selected.foeId} hero={hero} foeId={selected.foeId} change={action => {
        setSelection(selected.foeId);
        change(action);
      }} />
    </>}
  </section>;
}

export function DeckView({ hero, change }: DeckProps) {
  const [slot, setSlot] = useState<number | null>(null);
  const cards = deckFor(hero);
  const counts = deckCounters(hero, cards);
  const recommended = deckFor({ ...hero, deck: undefined });
  const custom = cards.some((c, i) => c.id !== recommended[i].id);
  return <div className="space-y-4">
    <section className={panel + ' @container space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title icon={Layers}>出战牌组 · {cards.length} 张</Title>
        {custom && <Action size="sm" icon={RotateCcw} onClick={() => {
          if (window.confirm('将可调整的牌位恢复为推荐配置。已学习的借招、已装备的招式和自选插图都会保留。')) change({ kind: 'reset' });
        }}>恢复推荐</Action>}
      </div>
      <p className={prose}>点牌查看详情或换图。招式随「成长」中的装备变化。后五张可换，最后两个自由位还能放入借招。</p>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums" role="status">
        <span className={muted}>交锋 +2 的牌数（不含转化）</span>
        {(['physical', 'magic', 'guarding'] as const).map(type => <span key={type}>对{ATTACKS[type]} {counts[type]} 张</span>)}
      </p>
      <div className="grid grid-cols-2 gap-2 [overflow-wrap:anywhere] @sm:grid-cols-3 @xl:grid-cols-4 @3xl:grid-cols-6">
        {cards.map((card, i) => <HandCard key={i} hero={hero} card={card} index={i} deckLabel={slotLabel(i)}
          onClick={() => setSlot(i)} />)}
      </div>
      <p className={muted}>训练牌同种最多两张。每项借招限带一张，最多带两项。</p>
      {slot !== null && <DeckSlot hero={hero} change={change} index={slot} counts={counts} close={() => setSlot(null)} />}
    </section>
    <LessonBook hero={hero} change={change} />
  </div>;
}
