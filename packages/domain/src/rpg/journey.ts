import { PRESETS } from './catalog';
import type { Intent } from './encounters';
import type { Combat, Hero } from './state';

/** Progress derives from completed encounters. A card seen as a boss can still be met in a free duel. */
export function milestones(hero: Hero) {
  const wins = hero.records.filter((r) => r.wins > 0);
  const presets = new Set(wins.filter((r) => r.mode === 'duel' && PRESETS.some((p) => p.id === r.foeId)).map((r) => r.foeId));
  const open = PRESETS.filter((p) => !presets.has(p.id));
  return {
    presets, open,
    bosses: wins.filter((r) => r.mode === 'boss').length,
    trials: wins.filter((r) => r.mode === 'trial').length,
    masters: wins.filter((r) => r.mode === 'master').length,
  };
}

const signatureText = {
  mirror: '来袭的魔力沿原路折返，在空中留下一弯亮弧。',
  weave: '上一击留下的震颤还未散去，你借势反击。',
  edge: '盾面合拢前的一瞬，锋芒穿过了缝隙。',
  ember: '火星隐入裂缝，余热沿着伤口蔓延。',
  bloom: '呼吸重新平稳下来，你迎着攻势向前一步。',
  echo: '积攒的印记同时亮起，回声汇成一击。',
};

const counters = {
  pincer: '双首一左一右扑来，你压低重心，让它们撞在了一起。',
  song: '最后一个音节断在蛹壳里，四周重归寂静。',
  web: '脚下的网还在，你的武器却指向穹顶。银丝应声而断。',
  theft: '影子掠过空空的掌心。最后一点能量，已经用在这一击里。',
  erase: '消解层没有等来术式，只迎来干脆利落的一击。',
  star: '星雨沿着防线滑落。下一颗星还未升起，破绽已现。',
  chart: '最后两颗星之间，那条即将闭合的轨迹被你截断。',
};

/** Only narrate events that were resolved. Leave routine exchanges short enough to skim. */
export function turnText(hero: Hero, fight: Combat, intent: Intent, id: string, interrupted: boolean) {
  if (interrupted && intent.special && id !== 'bomb') return counters[intent.special];
  if (id === 'signature' && !fight.triggerCount) return signatureText[hero.card.style];
  if (id === 'dawn') return '只剩一线微光。你把它化成了破开护盾的晨曦。';
  return '';
}
