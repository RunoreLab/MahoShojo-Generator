import type { GameCardFaceData } from '@mahoshojo/contracts/game-card';
import { CARD_TYPE_LABELS, ELEMENT_LABELS, RARITY_LABELS } from '@mahoshojo/domain/game-card-presentation';
import { Button } from '@mahoshojo/ui-web/card-library';

const categories = [
  ['cardType', '类型', CARD_TYPE_LABELS],
  ['rarity', '稀有度', RARITY_LABELS],
  ['element', '属性', ELEMENT_LABELS],
] as const;

const stats = [
  ['cost', '费用', 0],
  ['attack', '攻击', 0],
  ['defense', '防御', 0],
  ['hp', '生命', 1],
] as const;

export function ForgeFaceFields({ face, onChange }: {
  face: GameCardFaceData;
  onChange: (patch: Partial<GameCardFaceData>) => void;
}) {
  return <section className="card-forge-panel space-y-3 rounded-2xl p-4">
    <h2 className="text-lg font-semibold">卡面内容</h2>
    <label className="block"><span className="input-label">卡牌名称</span>
      <input className="input-field" value={face.cardName} onChange={event => onChange({ cardName: event.target.value })} />
    </label>
    <div className="grid grid-cols-2 gap-3">
      {categories.map(([key, label, choices]) => <label key={key}>
        <span className="input-label">{label}</span>
        <select className="input-field" value={face[key]} onChange={event => onChange({ [key]: event.target.value })}>
          {Object.entries(choices).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>)}
      <label><span className="input-label">强度评级</span>
        <input className="input-field" value={face.powerLevel} onChange={event => onChange({ powerLevel: event.target.value })} />
      </label>
      {stats.map(([key, label, min]) => <label key={key}>
        <span className="input-label">{label}{key === 'cost' ? '（0–20）' : ''}</span>
        <input className="input-field" type="number" inputMode="numeric" min={min} max={key === 'cost' ? 20 : undefined}
          placeholder="无" value={face[key] ?? ''} onChange={event => {
            const input = event.currentTarget;
            if (!input.value && key !== 'cost') onChange({ [key]: null });
            else if (input.validity.valid) onChange({ [key]: Number(input.value) });
          }} />
      </label>)}
    </div>
    <label className="block"><span className="input-label">描述（没有效果时显示）</span>
      <textarea rows={3} className="input-field" value={face.description} onChange={event => onChange({ description: event.target.value })} />
    </label>
    <label className="block"><span className="input-label">风味文字</span>
      <textarea rows={2} className="input-field" value={face.flavorText} onChange={event => onChange({ flavorText: event.target.value })} />
    </label>
    <details className="space-y-3">
      <summary className="cursor-pointer py-2 font-semibold">效果（{face.effects.length}）与特性（{face.traits.length}）</summary>
      {face.effects.map((effect, index) => <div className="space-y-2" key={index}>
        <input className="input-field" aria-label={'效果分类 ' + (index + 1)} placeholder="效果分类，如入场" value={effect.type}
          onChange={event => onChange({ effects: face.effects.map((entry, i) => i === index ? { ...entry, type: event.target.value } : entry) })} />
        <textarea className="input-field" aria-label={'效果描述 ' + (index + 1)} placeholder="效果描述" value={effect.description}
          onChange={event => onChange({ effects: face.effects.map((entry, i) => i === index ? { ...entry, description: event.target.value } : entry) })} />
        <Button onClick={() => onChange({ effects: face.effects.filter((_, i) => i !== index) })}>移除效果 {index + 1}</Button>
      </div>)}
      <div><Button onClick={() => onChange({ effects: [...face.effects, { type: '', description: '' }] })}>添加效果</Button></div>
      {face.traits.map((trait, index) => <div className="flex items-center gap-2" key={index}>
        <input className="input-field min-w-0" aria-label={'特性 ' + (index + 1)} placeholder="特性，如飞行" value={trait}
          onChange={event => onChange({ traits: face.traits.map((entry, i) => i === index ? event.target.value : entry) })} />
        <Button className="shrink-0" aria-label={'移除特性 ' + (index + 1)}
          onClick={() => onChange({ traits: face.traits.filter((_, i) => i !== index) })}>移除</Button>
      </div>)}
      <div><Button onClick={() => onChange({ traits: [...face.traits, ''] })}>添加特性</Button></div>
    </details>
  </section>;
}
