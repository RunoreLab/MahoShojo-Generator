import { describe, expect, it } from 'vitest';
import { RpgSourceSchema } from '@mahoshojo/contracts/rpg';
import { reviewCard } from '../src/rpg';

describe('角色历练的本地资料选取', () => {
  it('从借用问卷容器的异形通用卡中恢复角色设定，不自动发送问卷、指令或历史', () => {
    const input = {
      name: '灯守', templateId: '通用角色', arena_history: { entries: ['私有历史'] },
      userAnswers: {
        templateId: '通用角色', 'system prompt': '私有指令', FILE_LOAD_DECLARATION: '私有声明',
        角色介绍: { 核心设定: { 职业: '提灯人', 代号: '暮色' } },
        能力体系: { 常规能力: [{ 名称: '摇灯', 效果: '火苗蔓延', 代价: '熄灭一盏灯' }] },
        叙事优化协议: '私有文本', 问题: { answer: '私有答案' }, 角色问卷: { value: '私有问卷' },
        角色设定: { questionnaireId: 'id', value: '私有回答' }, 你的角色能力是什么: '私有提问',
        其他: '私有资料', '你有什么能力？': '私有问卷', 角色: { question: '姓名', value: '私有记录' }, 技能: { question: '描述', answer: '私有答案' },
      },
    };
    const original = JSON.stringify(input);
    const result = reviewCard(input);
    expect(result.source).toEqual({ name: '灯守', text: '' });
    expect(result.customFields).toHaveLength(2);
    expect(result.customFields.join('\n')).not.toContain('私有');
    expect(result.customFields.some((line) => line.includes('能力体系 / 常规能力 / #1')
      && line.includes('摇灯') && line.includes('火苗蔓延') && line.includes('熄灭一盏灯'))).toBe(true);
    expect(result.truncated).toBe(false);
    expect(RpgSourceSchema.safeParse(result).success).toBe(false);
    expect(JSON.stringify(input)).toBe(original);
  });

  it('只推荐核心设定、能力与限制，其他内容可单选，私人备注不并入技能', () => {
    const result = reviewCard({
      name: '灯守', 背景: '守夜人', 能力: { 技能: '点灯', 私人备注: '私有笔记' }, 限制: '怕水', 武器: '提灯',
      旁白: '长夜将尽', 角色介绍: { 核心设定: '巡夜', 备注: '代价：笔记内容' },
    });
    expect(result.recommendedCount).toBe(4);
    expect(result.customFields.slice(0, result.recommendedCount)).toEqual([
      '角色介绍 · 核心设定：巡夜', '限制 · 怕水', '能力 · 技能：点灯', '武器 · 提灯',
    ]);
    expect(result.customFields.slice(result.recommendedCount)).toEqual(['角色介绍 · 备注：代价：笔记内容', '背景 · 守夜人', '旁白 · 长夜将尽']);
  });

  it('保留已知字段的原投影，深层扩展可选且不按内容误删同名设定', () => {
    const card = {
      codename: '灯', magicConstruct: { name: '萤', basicAbilities: ['照亮'], 额外能力: { 限制: '照亮', 范围: 8, 常驻: false } },
      userAnswers: ['私有问卷'], current_state: '私有状态', _author: '私有作者', wantuCard: '私有内容',
      extraJson: '私有附加', meta: '私有元信息', signature: '私有签名', createdAt: '私有时间',
      extension: { api_key: '私有令牌', APIKey: '私有密钥', config: { note: '私有配置' },
        password: '私有密码', token: '私有凭证', hint: 'Bearer private', authorization: '私有鉴权' },
    };
    const result = reviewCard(card);
    expect(result.source.text).toBe('魔装·萤\n能力 · 照亮');
    expect(result.customFields).toEqual(['magicConstruct / 额外能力 · 限制：照亮；范围：8；常驻：false']);
    expect(reviewCard({ name: '灯', magicConstruct: { basicAbilities: [{ ab: '火' }] } }).customFields.join('')).toContain('火');
    expect(reviewCard({ name: '灯', content: '角色', userAnswers: [{ question: '问题', answer: '答案' }] }).customFields).toEqual([]);
  });

  it('长正文可以选回结尾，嵌套深度与宽度有界，不切断代理对', () => {
    const value = 'a'.repeat(1199) + '🌟' + 'b'.repeat(8000) + '重要限制';
    const result = reviewCard({ name: '灯', content: value });
    expect(result.truncated).toBe(true);
    expect(result.customFields.map((line) => line.split(' · ')[1]).join('')).toBe(value);
    expect(result.customFields.join('')).not.toMatch(/[\ud800-\udfff]/u);
    expect(reviewCard({ name: '灯', skills: Array(20_000).fill('特技') }).truncated).toBe(true);
    const cycle: Record<string, unknown> = { name: '灯' };
    cycle.child = cycle;
    expect(reviewCard(cycle).truncated).toBe(true);
  });
});
