// Local illustration pigments only. The UI, text and focus indicators use the shared theme.
import { useId } from 'react';
import type { CardKind } from '@mahoshojo/domain/rpg';

const palettes = {
  dusk: ['#191743', '#7445a8', '#f2b1fa', '#fff5ec'],
  tide: ['#091d48', '#146395', '#7ee6ed', '#e6ffff'],
  flare: ['#4a172e', '#bb364a', '#ffa965', '#fff2b9'],
  gold: ['#39204b', '#985068', '#ffce70', '#fff9d4'],
  rose: ['#471344', '#a1346e', '#ff9ec4', '#ffede4'],
  spring: ['#083843', '#128776', '#99efb4', '#fcffd1'],
} as const;
type Pigment = keyof typeof palettes;
const subjects: Record<CardKind, [Pigment, string]> = {
  basic: ['tide', '银剑横过风墙，在攻守之间蓄势'],
  intercept: ['gold', '双剑格挡时迸发的金色星火'],
  dispel: ['dusk', '紫色的术式在月刃下碎裂'],
  guard: ['tide', '蓝宝石盾牌与湛蓝守护结界'],
  strong: ['flare', '重剑挥落时划出的烈焰弧线'],
  strike: ['gold', '闪着星光的银剑划破夜色'],
  pierce: ['gold', '彗星般贯穿屏障的长枪'],
  reflect: ['dusk', '浮空棱镜折射多束银紫色魔力'],
  heal: ['spring', '发光的治愈花朵与漂浮的花瓣'],
  charge: ['tide', '环绕蓝色魔力核心旋转的星轨'],
  burn: ['flare', '在余烬中盛放的一簇凤凰之火'],
  weaken: ['rose', '编织成束缚结界的绯色丝线'],
  drain: ['rose', '汇聚在红宝石水滴中的生命微光'],
  finish: ['gold', '穿透星夜的金色十字星爆'],
  dawn: ['flare', '一道朝阳自群山之间刺破夜幕'],
  web: ['spring', '青绿色剑光切开封印蛛网'],
  signature: ['dusk', '银蓝魔法阵中升起一颗星辰'],
};

const subject = (kind: string) => Object.hasOwn(subjects, kind) ? subjects[kind as CardKind] : subjects.signature;
export const artPrompt = (kind: string, name: string) =>
  '「' + name + '」技能插画，' + subject(kind)[1] + '。横幅构图，主体居中，明暗层次清晰，精致幻想风，无文字、边框或标志。';

function Emblem({ kind, pigment }: { kind: string; pigment: (typeof palettes)[Pigment] }) {
  const [night, mid, edge, light] = pigment;
  const sword = <g strokeLinejoin="round">
    <path d="M-5 18 -6 -20 0 -43 6 -20 5 18Z" fill={light} stroke={edge} />
    <path d="M0 -43 6 -20 5 18 0 14Z" fill={edge} />
    <path d="M0 -22 2 -12 0 12 -2 -12Z" fill={mid} />
    <path d="M-18 11 -6 15 0 10 6 15 18 11 13 19 4 20 2 33 5 37 0 41 -5 37 -2 33 -4 20 -13 19Z" fill={edge} stroke={light} />
    <path d="M-5 17 0 11 5 17 0 23Z" fill={mid} stroke={light} />
  </g>;
  switch (kind) {
    case 'strong':
    case 'strike':
    case 'intercept': return <>
      <path d="M-79 25Q-20 43 58 -28Q-11 30 -79 25" fill={edge} />
      <path d="M-53 35Q0 39 70 -40Q1 49 -53 35" fill={light} />
      {kind === 'intercept' && <g transform="rotate(-45) scale(.8)">{sword}</g>}
      <g transform={kind === 'strong' ? 'rotate(41) scale(1.65 1.1)' : 'rotate(45)'}>{sword}</g>
    </>;
    case 'basic': return <>
      <path d="M-82 -13Q26 -45 42 -12Q16 -30 -82 -13M82 13Q-26 45 -42 12Q-16 30 82 13" fill={light} />
      <path d="M-70 1Q-7 -11 30 1Q-3 -3 -53 5Z M70 -1Q7 11 -30 -1Q3 3 53 -5Z" fill={edge} />
      <g transform="rotate(25)">{sword}</g>
    </>;
    case 'guard': return <>
      <path d="M0 -34Q12 -24 29 -22Q29 20 0 36Q-29 20 -29 -22Q-12 -24 0 -34" fill={mid} stroke={light} strokeWidth="2" />
      <path d="M0 -28 23 -18Q23 15 0 30Z" fill={edge} />
      <path d="M0 -21 5 -6 18 -2 5 2 0 22 -5 2 -18 -2 -5 -6Z" fill={light} stroke={mid} />
      <path d="M-72 -10Q-35 -2 -16 15L-54 6 -32 6ZM72 -10Q35 -2 16 15L54 6 32 6Z" fill={light} />
    </>;
    case 'reflect': return <>
      <path d="M-96 27 -23 0 75 -38 5 4 93 29 -22 7Z" fill={edge} opacity=".6" />
      {[-1, 0, 1].map(i => <g key={i} transform={'translate(' + i * 31 + ' ' + Math.abs(i) * 5 + ') rotate(' + i * 17 + ') scale(' + (i ? .55 : 1) + ')'}>
        <path d="M0 -35 20 -12 18 15 0 34 -18 15 -20 -12Z" fill={mid} stroke={light} strokeWidth="2" />
        <path d="M0 -35 9 -9 -18 15 -20 -12Z M9 -9 18 15 0 34Z" fill={edge} />
        <path d="M0 -35 20 -12 9 -9Z M-18 15 9 -9 3 8Z" fill={light} />
        <path d="M-15 9 9 -17M-3 6 8 -5" stroke={light} strokeWidth="2" />
      </g>)}
    </>;
    case 'pierce': return <g transform="rotate(-25)">
      <path d="M-104 1 18 -3 18 3Z" fill={light} />
      <path d="M-32 -19 2 -10 60 0 2 10 -32 19 -14 0Z" fill={edge} stroke={light} />
      <path d="M-14 0 -32 -19 60 0Z" fill={light} />
      <path d="M-26 0 -4 -5 21 0 -4 5Z" fill={mid} />
      <path d="M-79 -17 -32 -8 -67 -10ZM-79 17 -32 8 -67 10Z" fill={edge} />
    </g>;
    case 'heal': return <>
      {Array.from({ length: 8 }, (_, i) => <g key={i} transform={'rotate(' + 45 * i + ')'}>
        <path d="M0 0 Q-18 -11 0 -35Q18 -11 0 0" fill={i % 2 ? edge : light} stroke={mid} />
        <path d="M0 0 -4 -12 0 -24 4 -12Z" fill={mid} opacity=".45" />
      </g>)}
      <circle r="10" fill={mid} stroke={light} />
      <path d="M0 -8 2 -2 8 0 2 2 0 8 -2 2 -8 0 -2 -2Z" fill={light} />
    </>;
    case 'burn': return <>
      <path d="M-1 35C-34 28 -35 1 -17 -13Q-20 -2 -14 2C-17 -14 6 -26 0 -42Q25 -22 17 -1Q27 -7 25 -16C40 16 24 30 -1 35" fill={edge} stroke={light} />
      <path d="M-3 33C-30 17 3 7 2 -17Q21 14 10 27Z" fill={light} />
      <path d="M0 32Q-10 24 3 13Q11 28 0 32" fill={mid} />
      <path d="M-33 -22Q-26 -24 -28 -34Q-36 -28 -33 -22M37 11Q32 25 25 32Q42 28 37 11" fill={light} />
    </>;
    case 'weaken': return <>
      {[-55, 0, 55].map(angle => <g key={angle} transform={'rotate(' + angle + ')'}>
        <path d="M-100 -30Q-24 22 11 -7T75 -13Q27 -21 -1 3T-100 -30" fill={edge} />
        <path d="M-85 10C-28 14 -10 -33 2 -3S59 8 89 23" stroke={light} fill="none" strokeWidth="1.5" />
      </g>)}
      <path d="M0 -17 12 0 0 17 -12 0Z" fill={mid} stroke={light} strokeWidth="2" />
      <path d="M0 -12 8 0 0 4Z" fill={edge} />
    </>;
    case 'drain': return <>
      <path d="M0 -38C-6 -18 -25 -6 -23 10A23 23 0 0 0 23 10C25 -6 6 -18 0 -38" fill={edge} stroke={light} strokeWidth="2" />
      <path d="M0 -30Q-3 -1 -15 15L0 30 18 16 9 0Z" fill={mid} />
      <path d="M0 -10 7 9 0 23 -7 9Z" fill={light} />
      <path d="M-59 -15Q-24 33 29 9T69 -21Q42 26 -13 20T-59 -15" fill={light} />
    </>;
    case 'dispel': return <>
      <path d="M7 -32A33 33 0 1 0 33 7A29 29 0 0 1 7 -32" fill={edge} stroke={light} />
      <path d="M-72 29 -19 5 0 -3 73 -27 12 1Z M9 -21 27 -32 19 -16Z M20 12 34 10 37 22Z" fill={light} />
      <path d="M0 -6 11 -17 7 -4 17 0 5 5 1 16 -5 6 -15 0Z" fill={light} />
    </>;
    case 'web': return <>
      <g fill="none" stroke={edge} strokeWidth="2">
        {Array.from({ length: 8 }, (_, i) => <path key={i} transform={'rotate(' + i * 45 + ')'}
          d="M0 -43V0 M0 -33Q8 -21 23 -23 M0 -19Q5 -12 13 -13" />)}
      </g>
      <path d="M-61 32 -8 -1 -9 4 62 -31 6 6 7 1Z" fill={light} stroke={mid} />
      <path d="M-42 -7 -13 -4 -16 -1ZM43 8 10 7 16 3Z" fill={light} />
    </>;
    case 'dawn': return <>
      <circle cy="1" r="21" fill={light} stroke={edge} strokeWidth="2" />
      {[-80, -40, 0, 40, 80].map(n =>
        <path key={n} d="M-3 -26 0 -42 3 -26Z" transform={'rotate(' + n + ')'} fill={light} />)}
      <path d="M-88 15 -49 6 -44 7 -33 2 0 13 41 -1 53 5 85 12 0 27Z" fill={mid} />
      <path d="M-86 14 -45 6 -4 17 48 1 88 11 43 9 0 31 -51 12Z" fill={night} />
      <path d="M-75 13 0 15 76 10 0 20Z" fill={light} />
    </>;
    case 'charge': return <>
      <circle r="18" fill={edge} stroke={light} strokeWidth="2" />
      <circle r="11" fill={light} />
      {[-24, 24, 90].map(angle => <g key={angle} transform={'rotate(' + angle + ')'}>
        <ellipse rx="39" ry="10" stroke={light} fill="none" strokeWidth="1.5" />
        <circle cx="37" cy="3" r="3" fill={light} stroke={mid} />
      </g>)}
    </>;
    default: return <>
      {Array.from({ length: 8 }, (_, i) => <path key={i}
        transform={'rotate(' + i * 45 + ')'} d={i % 2 ? 'M0 -29 8 -6 0 0 -8 -6Z' : 'M0 -43 8 -6 0 0 -8 -6Z'}
        fill={i % 2 ? edge : light} stroke={mid} />)}
      <circle r="10" fill={night} stroke={light} strokeWidth="2" />
      <path d="M0 -9 3 -3 9 0 3 3 0 9 -3 3 -9 0 -3 -3Z" fill={light} />
    </>;
  }
}

export function ArtScene({ kind }: { kind: string }) {
  const id = useId();
  const pigment = palettes[subject(kind)[0]];
  const [night, mid, edge, light] = pigment;
  // The sky fills any aspect ratio. Keep the spell itself inside even a shallow hand-card banner.
  return <span className="relative block size-full overflow-hidden" aria-hidden="true">
    <svg focusable="false" viewBox="-96 -48 192 96" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full">
      <defs>
        <radialGradient id={id} cx=".55" cy=".46" r=".66">
          <stop stopColor={edge} /><stop offset=".47" stopColor={mid} /><stop offset="1" stopColor={night} />
        </radialGradient>
      </defs>
      <path d="M-96 -48H96V48H-96Z" fill={'url(#' + id + ')'} />
      <path fill={night} opacity=".64" d="M-96 -48H50L-52 -34 -27 -35 -81 -23 -96 -13ZM96 48H-50L52 34 27 35 81 23 96 13Z" />
      <path d="M-96 39 85 -47 -77 37ZM96 -34 -43 46 77 -30Z" fill={edge} opacity=".27" />
      {[-1, 1].map(dir => <g key={dir} transform={'scale(' + dir + ')'} fill={light}>
        <path d="M65 -13 67 -2 78 0 67 2 65 13 63 2 52 0 63 -2Z M43 -35 46 -26 52 -24 46 -22 43 -14 41 -22 35 -24 41 -26Z" />
        <path d="M30 22 31 25 37 26 31 27 30 30 29 27 25 26 29 25Z" />
        <circle cx="80" cy="-19" r="1.5" /><circle cx="48" cy="17" r="1.3" />
        <circle cx="71" cy="27" r="1.1" /><circle cx="22" cy="-33" r="1.1" />
      </g>)}
    </svg>
    <svg focusable="false" viewBox="-50 -46 100 92" preserveAspectRatio="xMidYMid meet" className="absolute inset-0 size-full">
      <g stroke={light} fill="none">
        <circle r="37" opacity=".44" /><circle r="42" opacity=".45" strokeDasharray="1 4" />
        <path d="M-320 0H-40M40 0H320" opacity=".46" />
      </g>
      <Emblem kind={kind} pigment={pigment} />
    </svg>
  </span>;
}
