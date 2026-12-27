import { HomeHero } from '@mahoshojo/ui-web/home';
import {
  BookOpenText, ChevronRight, Dices, Feather, Flower2, Library, ListChecks, NotebookPen, Palette, Settings,
  Sparkles, Swords, Users, WandSparkles, type LucideIcon,
} from 'lucide-react';

type Entry = readonly [string, string, LucideIcon];
export const entries: readonly Entry[] = [
  ['/local-library', '本地卡库', Library],
  ['/rpg', '角色历练', Dices],
  ['/name', '花名灵感', Flower2],
  ['/free', '自由生成', WandSparkles],
  ['/character-party', '角色组队', Users],
  ['/battle', '普通战斗', Swords],
  ['/writing', '随笔', Feather],
  ['/questionnaire-editor', '问卷编辑', ListChecks],
  ['/tavern', '酒馆转换', NotebookPen],
  ['/card-forge', '卡牌工坊', Palette],
  ['/encyclopedia', '离线百科', BookOpenText],
  ['/settings', '设置', Settings],
];

export default function Home({ navigate }: { navigate: (href: string) => void }) {
  return <div className="mx-auto w-full max-w-2xl px-4 pt-6 pb-8">
    <h1 className="sr-only">魔法少女生成器</h1>
    <HomeHero assetSource={{ baseUrl: '/' }} width={198} height={127} />
    <nav className="mt-5 space-y-6" aria-label="功能">
      <div className="grid grid-cols-2 gap-3">
        {entries.slice(0, 2).map(([href, title, Icon], index) =>
          <button key={href} onClick={() => navigate(href)} type="button"
            className="flex flex-col gap-2 rounded-2xl border border-(--app-border) bg-(--app-surface) p-4 text-left shadow-sm">
            <Icon size={24} aria-hidden className="text-(--app-accent-strong)" />
            <span className="flex w-full items-center justify-between gap-1 font-semibold">{title}<ChevronRight size={16} aria-hidden /></span>
            <span className="text-xs text-(--app-text-muted)">{index ? '组建小队，踏上旅途' : '查看、导入和备份'}</span>
          </button>)}
      </div>
      <div>
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold"><Sparkles aria-hidden size={17} />创作与工具</h2>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {entries.slice(2).map(([href, title, Icon]) =>
            <li key={href}><button type="button" onClick={() => navigate(href)}
              className="flex min-h-14 w-full items-center gap-2 rounded-xl border border-(--app-border) bg-(--app-surface) px-3 py-2 text-left text-sm font-medium">
              <Icon aria-hidden className="shrink-0 text-(--app-accent-strong)" size={19} />{title}
            </button></li>)}
        </ul>
      </div>
    </nav>
    <p className="mt-5 text-center text-xs leading-5 text-(--app-text-muted)">Android 功能验证版 · 作品存放在本机<br />请在卸载或更换设备前导出需要的文件。</p>
  </div>;
}
