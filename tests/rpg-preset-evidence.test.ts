import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRESET_LIST } from '../packages/domain/src/presets';
import { PRESETS, getPreset, reviewCard } from '../packages/domain/src/rpg';

const cardData = (id: string) => {
  const entry = PRESET_LIST.find((p) => p.filename.startsWith(id + '_'))!;
  return JSON.parse(readFileSync(new URL('../content/presets/' + entry.filename, import.meta.url), 'utf8'));
};

describe('角色历练预设出处', () => {
  it('25 个预设与权威目录和玩家看到的原文一致，不复活已失去的神器', () => {
    expect(PRESETS).toHaveLength(25);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const card of PRESETS) {
      const { source } = reviewCard(cardData(card.id));
      for (const skill of card.skills) expect(source.text, card.name).toContain(skill.source);
    }
    expect(getPreset('M01').skills.map((s) => s.name).join()).not.toMatch(/剪刀|标尺/);
    expect(reviewCard(cardData('M07')).source.text).toContain('虚弱期');
    expect(reviewCard(cardData('M08')).source.text).toContain('魔力消耗极其巨大');
  });
});
