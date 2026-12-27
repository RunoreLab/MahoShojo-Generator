import type { RpgTechnique } from '@mahoshojo/contracts/rpg';

/** Trade a share of the direct hit (including reflection) for a secondary effect. */
export function riderInfo(skill: RpgTechnique) {
  switch (skill.rider) {
    case 'ward': return { power: 0.8, resist: 0.18, heal: 0, hint: '护身 · 再减免所受伤害的 18%' };
    case 'mend': return { power: 0.8, resist: 0, heal: 0.04, hint: '回生 · 额外回复 4% 生命' };
    default: return { power: 1, resist: 0, heal: 0, hint: '' };
  }
}
