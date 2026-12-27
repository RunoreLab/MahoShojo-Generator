import type { RpgGrowth, RpgStyle, RpgTechnique } from '@mahoshojo/contracts/rpg';
import { PRESET_LIST } from '../presets';
import type { Blueprint, Gear, Item } from './state';

export const STYLES = {
  mirror: { name: '折射', skill: '返照', hint: '迎接魔力重击，将力量折回对手。', mark: '镜光' },
  weave: { name: '守御', skill: '回护', hint: '先防御，再趁隙反击。', mark: '丝线' },
  edge: { name: '破阵', skill: '破势', hint: '抓住敌人架盾的瞬间，直接穿透防线。', mark: '锋芒' },
  ember: { name: '侵蚀', skill: '灼痕', hint: '给对手留下持续受损的伤痕。', mark: '余热' },
  bloom: { name: '复苏', skill: '回春', hint: '在负伤时边进攻边恢复生命。', mark: '花瓣' },
  echo: { name: '蓄势', skill: '回响', hint: '累积印记，找准时机集中释放。', mark: '回音' },
} as const;
export const GROWTH = { balanced: '均衡', vitality: '坚韧', power: '强攻' };
export const STYLE_IDS = Object.keys(STYLES) as RpgStyle[];

export const ITEMS: Record<Item, { name: string; price: number; hint: string }> = {
  potion: { name: '愈合药', price: 30, hint: '先恢复 20% 生命，本轮两路伤害减半。留意重击仍可能让你倒下。' },
  tonic: { name: '星砂', price: 35, hint: '回满能量和印记，清除技能冷却，本轮两路伤害减半。' },
  bomb: { name: '碎晶', price: 40, hint: '穿过护盾，打断对手的行动并造成小额伤害。' },
};
export const GEAR: Record<Gear, { name: string; price: number; hint: string }> = {
  none: { name: '不佩戴', price: 0, hint: '恢复基础属性。' },
  charm: { name: '平安结', price: 140, hint: '生命 +12%，攻击 −6%。' },
  needle: { name: '银针', price: 180, hint: '攻击 +10%，生命 −9%。' },
  lamp: { name: '微光灯', price: 220, hint: '开场多 1 点能量与 1 枚印记，防御牌的基础防护降低 2 点（随等级变化）。' },
};

export const BRANCHES = [
  { level: 5, name: '招牌技', a: '留守', b: '追击' },
  { level: 15, name: '起手', a: '先机', b: '护身' },
  { level: 25, name: '极意', a: '不屈', b: '决胜' },
] as const;

export const BRANCH_HINTS: Record<RpgStyle, [string, string]> = {
  weave: ['回护基础防护增加 4 点。', '基础攻击增加 5 点，防护降低 3 点。'],
  mirror: ['返照基础防护增加 4 点。', '基础攻击增加 5 点，防护降低 3 点。'],
  edge: ['破势不消耗能量。', '基础攻击增加 5 点，放弃防护。'],
  ember: ['灼痕基础防护增加 4 点。', '灼烧延长 1 回合。'],
  bloom: ['回春恢复 14% 生命。', '回春恢复 8% 生命，基础攻击增加 5 点。'],
  echo: ['回响只消耗 1 枚印记。', '基础攻击增加 5 点，放弃防护。'],
};

type Technique = [name: string, effect: RpgTechnique['effect'], source: string, condition?: RpgTechnique['condition']];
function preset(code: string, style: RpgStyle, growth: RpgGrowth, trait: string, ...skills: Technique[]): Blueprint {
  const entry = PRESET_LIST.find((p) => p.filename.startsWith(code + '_'));
  if (!entry) throw new Error('缺少历练预设 ' + code);
  return {
    id: code, name: entry.name, style, growth, trait, origin: 'preset', caution: '',
    skills: skills.map(([name, effect, source, condition = 'any'], i) => ({
      name, effect, source, condition, stage: i === 0 ? 'early' : i === 1 ? 'middle' : 'late',
      lowHp: false, spend: i === 0 ? 0 : i, exhaust: effect === 'finish',
    })),
  };
}

// Curated playable interpretations. Labels and stable identities come from the shared card catalogue.
export const PRESETS: Blueprint[] = [
  preset('M03', 'mirror', 'balanced', '小镜排成半弧。挡住一次魔力重击，就是下一次反攻的开始。',
    ['魔力折射', 'reflect', '削弱并反射接触到的魔力攻击', 'magic'], ['空间转送', 'pierce', '从另一面镜子中传送出来']),
  preset('M01', 'weave', 'vitality', '织命的银线先编成盾，再化为刃。剪刀与标尺已经失去。',
    ['丝线束缚', 'weaken', '丝线操控'], ['杰作编织', 'pierce', '杰作编织'], ['奇境·同命', 'drain', '共享得失']),
  preset('M05', 'edge', 'power', '百武可变刀枪。看准对手架起魔力防线的一刻，以气破魔。',
    ['万兵化形', 'strike', '万兵化形'], ['气劲破魔', 'pierce', '气劲破魔'], ['百势成武', 'finish', '百势成武']),
  preset('M04', 'bloom', 'power', '天音在危急时加速自愈，下一段乐曲则转向进攻。',
    ['天音·共振', 'heal', '加速肉体自愈能力'], ['斗志', 'charge', '激发斗志']),
  preset('M09', 'echo', 'balanced', '把记忆的余响收入琥珀，等待对手露出空隙再一并释放。',
    ['回忆凝固', 'charge', '回忆凝固'], ['琥珀弹', 'strike', '魔力弹'], ['追思逐忆', 'finish', '追思逐忆']),
  preset('M06', 'ember', 'balanced', '飞爪追踪敌人，缠绕和腐蚀使战场渐渐倾斜。',
    ['牵引与束缚', 'weaken', '牵引与束缚'], ['腐蚀爪击', 'burn', '腐蚀魔力附加']),
  preset('M02', 'weave', 'balanced', '王钥在权杖与长枪之间切换，先积蓄魔力，再牵引反击。',
    ['魔力源泉', 'charge', '魔力源泉'], ['丝线牵引', 'weaken', '丝线牵引']),
  preset('M07', 'bloom', 'vitality', '杯中凝成的情绪既能疗伤，也能成为洒向对手的武器。',
    ['情热', 'heal', '饮用可疗伤'], ['共饮', 'drain', '共饮'], ['酌情热醉', 'finish', '酌情热醉']),
  preset('M08', 'mirror', 'balanced', '将来袭的术式记入书页，合上扉页时便可再现。',
    ['记录与复现', 'reflect', '记录与复现', 'magic'], ['即时施法', 'strike', '即时施法'], ['追忆', 'drain', '追忆']),
  preset('M10', 'echo', 'vitality', '用记事本记录敌人立下的承诺，等到破绽显现，再以其言还之。',
    ['话语记录', 'charge', '话语记录'], ['规则敕令', 'weaken', '规则敕令'], ['常言有道', 'finish', '常言有道']),
  preset('M11', 'mirror', 'power', '镜头捕捉一闪而过的术式，旧景重现时，攻守易位。',
    ['场景记录', 'charge', '场景记录'], ['景象再现', 'reflect', '景象再现', 'magic'], ['旧景重现', 'finish', '旧景重现']),
  preset('M12', 'edge', 'balanced', '净云驱散繁复的术式，扇尖凝聚的风直击防线。',
    ['清明之纱', 'guard', '清明之纱'], ['直击之风', 'pierce', '直击之风'], ['破繁归真', 'finish', '破繁归真']),
  preset('M13', 'echo', 'power', '以星光编织因果，用预见的轨迹困住对手。',
    ['星辰编织', 'guard', '星辰编织'], ['概念固化', 'weaken', '概念固化'], ['万象归序', 'finish', '万象归序']),
  preset('M14', 'ember', 'power', '爪痕的丝线侵入目标，以承受的苦痛换取反击。',
    ['苦痛纺织', 'reflect', '苦痛纺织'], ['灾厄杰作', 'strike', '灾厄杰作'], ['命运剪切', 'finish', '命运剪切']),
  preset('M15', 'weave', 'balanced', '丝网探查先机，借神器的形态守护或裁断。',
    ['防御与探查', 'guard', '防御与探查'], ['概念剪切', 'pierce', '概念剪切'], ['同命', 'drain', '同命']),
  preset('M16', 'weave', 'vitality', '一把小扇子足以隔开喧嚣，也能在恰到好处的时候打断对手。',
    ['社交屏蔽', 'guard', '社交屏蔽'], ['物理降温', 'weaken', '物理降温']),
  preset('M90', 'edge', 'power', '没有魔装。它歪了歪脑袋，正在丈量你的脚踝到它嘴边的距离。'),
  preset('C01', 'bloom', 'vitality', '厚实的黏液吸收冲击，稍有喘息就会再生。',
    ['缓慢再生', 'heal', '缓慢再生'], ['酸液喷射', 'burn', '强酸性消化液']),
  preset('C02', 'edge', 'power', '两个头轮流试探，一旦锁定目标就会同时扑击。',
    ['毒雾', 'weaken', '毒雾'], ['协同攻击', 'strike', '协同攻击']),
  preset('C03', 'mirror', 'balanced', '歌声扰乱心神，蛹壳瓦解正面袭来的魔力。',
    ['合唱', 'weaken', '精神干扰'], ['蛹壳', 'guard', '蛹壳']),
  preset('C04', 'ember', 'vitality', '蛛丝从关节处生长，收紧的丝线抽走魔力。',
    ['缠绕', 'weaken', '蛛丝缠绕'], ['吸取', 'drain', '抽取魔力']),
  preset('C05', 'weave', 'vitality', '脚下的网只是投影。仔细看，真正的丝线在头顶。',
    ['蛛丝', 'guard', '蛛网'], ['高温突刺', 'burn', '高温']),
  preset('C06', 'echo', 'power', '灯火拉长了影子。它等着夺走你积蓄的魔力。',
    ['魔力掠夺', 'drain', '魔力掠夺'], ['暗影魔弹', 'strike', '魔力球']),
  preset('C07', 'edge', 'balanced', '复杂的招式逐一瓦解，朴素的一击或许才是答案。',
    ['归元', 'pierce', '归元'], ['魔法消解', 'weaken', '魔法消解']),
  preset('C08', 'ember', 'balanced', '听不见的振动侵蚀着身体，失调和弦扰乱魔力。',
    ['声波侵蚀', 'burn', '声波侵蚀'], ['失调和弦', 'weaken', '失调和弦']),
];

export function getPreset(id: string): Blueprint {
  const card = PRESETS.find((p) => p.id === id);
  if (!card) throw new Error('未找到该预设。');
  return card;
}

export const BOSSES = [
  { id: 'C02', level: 5, title: '猎场双影', hint: '看到夹击时防御，扑空的猎犬会露出破绽。' },
  { id: 'C03', level: 10, title: '谢幕之前', hint: '歌声会使你下回合无法施放技能。用强攻或穿透打断它。' },
  { id: 'C05', level: 15, title: '天花板上的月亮', hint: '脚下的丝线没有实体，趁织网时击破头顶的蛛网。' },
  { id: 'C06', level: 20, title: '长影夺光', hint: '魔力掠夺将至，花掉能量，别让它吸收余力。' },
  { id: 'C07', level: 25, title: '化繁为简', hint: '归元时使用普通攻击，击碎它的消解层。' },
  { id: 'M13', level: 30, title: '群星尽头', hint: '星轨交替。用防御承接坠星，用强攻截断星图。' },
] as const;
