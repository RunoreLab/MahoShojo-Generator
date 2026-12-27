import { useEffect, useRef, useState } from 'react';
import { BookOpen, FilePlus2, RotateCcw } from 'lucide-react';
import { activeHero, emptyWorld, enlist, generatedCard, getPreset, playCards, prepareDeck, startDuel } from '@mahoshojo/domain/rpg';
import { BaseModal } from '../modal';
import { DeckView } from './DeckView';
import { DuelView } from './DuelView';
import { BattleSummary } from './BattleView';
import { Workshop } from './Workshop';
import { Portrait } from './picker';
import { Action, muted, summary } from './bits';
import type { RpgLibraryProps, RpgSourcePanelProps } from './ports';
import { createRpgProtection } from './useSession';

function firstRound(card = getPreset('M03')) {
  const slot = activeHero(enlist(emptyWorld(), card, 'showroom', 2026))!;
  return playCards(startDuel(slot, { mode: 'tutorial' }), { plays: [{ index: 0, target: 0 }, { index: 1, target: 1 }] });
}

const sample = {
  name: '行灯', templateId: '通用角色',
  userAnswers: { 角色介绍: '长街上的守夜人。', 能力体系: { 技能: '点燃灯芯照亮长街。', 代价: '光亮会引来飞蛾。' } },
};

const sampleDesign = generatedCard({ name: '霜枝', text: '以冰刃反击并获得一层护盾。' }, {
  style: 'weave', growth: 'balanced', curve: { start: -7, mid: 2, end: 8 },
  trait: '从守势中练习反击，后期转向主动进攻。', caution: '',
  skills: [{
    name: '冰刃', source: '以冰刃反击并获得一层护盾', stage: 'early', effect: 'strike', rider: 'ward',
    condition: 'afterGuard', lowHp: false, spend: 0, exhaust: false,
  }],
});

function SampleLibrary({ modal, children }: RpgLibraryProps) {
  return <>
    {children(async () => sample)}
    <BaseModal isOpen={modal.isOpen} onClose={modal.onClose} title="样板卡库">
      <Action icon={BookOpen} onClick={() => {
        modal.onSelectCard?.(sample, { selectionId: 'local:sample', storageLocation: 'local', rawSourceData: sample });
        modal.onClose();
      }}>载入行灯</Action>
    </BaseModal>
  </>;
}

function SampleModel({ onProvider }: RpgSourcePanelProps) {
  useEffect(() => {
    onProvider({ hosted: true, label: '样板通道', unavailable: '样板间不联网，请选本地模板。',
      async generate() { throw new Error('样板间不联网。'); } });
    return () => onProvider(null);
  }, [onProvider]);
  return <p className={muted}>样板间不读取凭据，也不会调用模型。</p>;
}

/** A live, deterministic demonstration without storage or a provider. */
export function RpgSample() {
  const [hero, setHero] = useState(firstRound);
  const [deckHero, setDeckHero] = useState(() => activeHero(enlist(emptyWorld(), getPreset('M03'), 'display', 1))!);
  const [importing, setImporting] = useState(false);
  const protection = useRef(createRpgProtection());
  return <section aria-label="角色历练战斗样板" className="space-y-3">
    {importing ? <Workshop Library={SampleLibrary} SourcePanel={SampleModel} protection={protection} target="hero" library={[]}
      exit={() => setImporting(false)} apply={() => {}} notifyBusy={() => {}}
      onChoose={card => { setHero(firstRound(card)); setImporting(false); }} />
      : <>
        <div className="flex flex-wrap gap-2">
          <Action icon={RotateCcw} onClick={() => setHero(firstRound())}>重置历练样板</Action>
          <Action icon={FilePlus2} onClick={() => setImporting(true)}>体验历练导入</Action>
        </div>
        <details>
          <summary className={summary}>查看阶段配点与组合招式样板</summary>
          <Portrait card={sampleDesign} />
        </details>
        <details>
          <summary className={summary}>查看十二张战斗牌与编组</summary>
          <DeckView hero={deckHero} change={action => setDeckHero(prepareDeck(deckHero, action))} />
        </details>
        {hero.combat ? <DuelView hero={hero} act={plan => setHero(playCards(hero, plan))} />
          : <BattleSummary hero={hero} finish={() => setHero(firstRound())} />}
      </>}
  </section>;
}
