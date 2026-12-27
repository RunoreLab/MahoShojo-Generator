import { describe, expect, it } from 'vitest';
import { rpgBlueprintResponse, rpgDraftVersion, RpgBlueprintRequestSchema, RpgDraftSchema, RpgSourceSchema } from '../src/rpg';

const skill = {
  name: '余烬', source: '生命低于一半，消耗三枚印记', stage: 'late', effect: 'finish',
  condition: 'guarding', lowHp: true, spend: 3, exhaust: true,
};
const draft = { style: 'ember', growth: 'power', trait: '积蓄热量', caution: '', skills: [skill] };

describe('角色历练提炼协议', () => {
  it('保留同时成立的限制和代价，允许明确的空能力列表', () => {
    expect(RpgDraftSchema.parse(draft)).toEqual(draft);
    expect(RpgDraftSchema.parse({ ...draft, skills: [] }).skills).toEqual([]);
  });

  it.each([{ spend: -1 }, { spend: 1.2 }, { spend: 4 }, { name: ' ' }, { damage: 9999 },
    { effect: 'eval' }, { condition: ['magic', 'physical'] }, { source: '' }])('拒绝无效能力 %j', (invalid) => {
    expect(RpgDraftSchema.safeParse({ ...draft, skills: [{ ...skill, ...invalid }] }).success).toBe(false);
  });

  it('新版配点与技能扩展有界，旧客户端仍能按原协议读取', () => {
    const curve = { start: -10, mid: 3, end: 10 };
    const enhanced = RpgDraftSchema.parse({ ...draft, curve, skills: [{ ...skill, rider: 'ward' }] });
    expect(rpgDraftVersion(RpgDraftSchema.parse(draft))).toBe(1);
    expect(rpgDraftVersion({ ...enhanced, curve: undefined })).toBe(2);
    expect(rpgDraftVersion({ ...enhanced, skills: [] })).toBe(2);
    expect(rpgBlueprintResponse(enhanced)).toEqual({ draft, draftV2: enhanced });
    expect(rpgBlueprintResponse(RpgDraftSchema.parse(draft))).toEqual({ draft });
    for (const bad of [{ start: 0 }, { ...curve, mid: 0.5 }, { ...curve, end: 11 }, { ...curve, hp: 999 }]) {
      expect(RpgDraftSchema.safeParse({ ...draft, curve: bad }).success).toBe(false);
    }
    expect(RpgDraftSchema.safeParse({ ...draft, skills: [{ ...skill, rider: 'immortal' }] }).success).toBe(false);
  });

  it('调用必须绑定请求身份，通用请求不接受供应商秘密', () => {
    const request = { requestId: 'c7e92992-a9c3-4318-a53a-37f59a2f4993', source: { name: '槐序', text: '魔扇' } };
    expect(RpgBlueprintRequestSchema.parse(request)).toEqual(request);
    expect(RpgBlueprintRequestSchema.safeParse({ ...request, requestId: '' }).success).toBe(false);
    expect(RpgBlueprintRequestSchema.safeParse({ ...request, key: 'x' }).success).toBe(false);
  });

  it('模型无权修改结算或携带任意内容', () => {
    expect(RpgDraftSchema.safeParse({ ...draft, gold: 10 }).success).toBe(false);
    expect(RpgDraftSchema.safeParse({ ...draft, skills: Array(5).fill(skill) }).success).toBe(false);
    expect(RpgSourceSchema.safeParse({ name: '槐序', text: 'a'.repeat(6001) }).success).toBe(false);
    expect(RpgSourceSchema.safeParse({ name: '槐序', text: '魔扇', signature: 'x' }).success).toBe(false);
    expect(RpgSourceSchema.parse({ name: ' 槐序 ', text: ' 魔扇 ' })).toEqual({ name: '槐序', text: '魔扇' });
  });
});
