import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { activeHero, emptyWorld, enlist, getPreset, playTurn, startBattle } from '@mahoshojo/domain/rpg';
import { BattleView, BattleSummary } from './BattleView';
import { Action } from './bits';

function firstRound() {
  const slot = activeHero(enlist(emptyWorld(), getPreset('M03'), 'showroom', 2026))!;
  return playTurn(startBattle(slot, { mode: 'tutorial' }), 'basic');
}

/** A live, deterministic demonstration without storage or a provider. */
export function RpgSample() {
  const [hero, setHero] = useState(firstRound);
  return <section aria-label="角色历练战斗样板" className="space-y-3">
    <Action icon={RotateCcw} onClick={() => setHero(firstRound())}>重置历练样板</Action>
    {hero.combat ? <BattleView hero={hero} act={(id) => setHero(playTurn(hero, id))} />
      : <BattleSummary hero={hero} finish={() => setHero(firstRound())} />}
  </section>;
}
