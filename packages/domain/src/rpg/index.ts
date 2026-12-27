export {
  activeHero, emptyWorld, xpNeeded, MAX_HEROES, MAX_CARDS,
  type World, type Hero, type Combat, type Blueprint, type Gear, type Item, type BattleResult, type Category,
} from './state';
export { GROWTH, STYLES, STYLE_IDS, ITEMS, GEAR, BRANCHES, BRANCH_HINTS, PRESETS, getPreset, BOSSES } from './catalog';
export { generatedCard, manualCard, reviewCard, sourceId } from './source';
export {
  TRIALS, TRIAL_REWARDS, MAX_LEVEL, techniques, heroStats, baseStats, hasTrial, enlist, remember, updateHero, prepare,
  nextMilestone, type Preparation,
} from './characters';
export {
  ATTACKS, MODES, ROUND_LIMIT, duelEnemyStats, startBattle, enemyStats, intentFor, opponent, trialGoal, type Intent, type Encounter,
} from './encounters';
export { milestones } from './journey';
export { techniqueInfo } from './moves';
export { actionsFor, playTurn, winReward, type Command } from './battle';

export { importWorld, parseWorld, readWorldDocument } from './save';

export * from './deck';
export { cardBonuses, cardInfo, cardStats, type CardInfo, type BattleCard, type CardKind, type CardPlan, type CardPlay } from './cards';
export { cardTable, startDuel, type EnemyCard } from './table';
export { playCards, previewPlan, type CardPreview } from './duel';
