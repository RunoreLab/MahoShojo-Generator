import { useEffect, useRef, useState } from 'react';
import { getCombatantTypeLabel } from '@mahoshojo/domain/arena-file-parser';
import { ArenaRosterSection, type ArenaRosterSectionModel } from '@mahoshojo/ui-web/arena';
import { Button } from '@mahoshojo/ui-web/card-library';
import { cardRepository } from '../../platform/cards';
import { MAX_FIGHTERS, type BattleDraft, type Fighter } from './input';

export function moveInList<T>(items: T[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = items.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function moveWithinTeam(roster: Fighter[], id: number, from: number, to: number) {
  const group = moveInList(roster.filter(entry => entry.teamId === id), from, to);
  let index = 0;
  return roster.map(entry => entry.teamId === id ? group[index++] : entry);
}

export function Roster({ draft, disabled, onChange, onDirtyChange }: {
  draft: BattleDraft;
  disabled: boolean;
  onChange: (patch: Partial<BattleDraft>) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { roster, teams } = draft;
  const update = (key: string, patch: Partial<Fighter>) => onChange({
    roster: roster.map(entry => entry.key === key ? { ...entry, ...patch } : entry),
  });
  const model: ArenaRosterSectionModel = {
    rows: roster.map((entry, index) => ({
      key: entry.key, index, displayName: entry.name, typeLabel: getCombatantTypeLabel(entry.type),
      guidance: entry.guidance, teamKey: entry.teamId ? String(entry.teamId) : null, isPlaceholder: false,
    })),
    teams: teams.map(team => ({
      key: String(team.id), name: team.name, collapsed: team.collapsed,
      memberKeys: roster.filter(entry => entry.teamId === team.id).map(entry => entry.key),
    })),
    rowExtras: row => {
      const source = roster[row.index].source.kind;
      return { tags: <span className="text-xs">{source === 'preset' ? '预设' : source === 'local' ? '本机卡库' : '已导入'}</span> };
    },
    capabilities: {
      reorderRows: true, removeRows: true, editGuidance: true, ranking: false, addPlaceholders: false, clearRoster: true,
      createTeams: true, renameTeams: true, removeTeams: true, reorderTeams: true,
      assignTeamMembers: true, reorderTeamMembers: true, collapseTeams: true,
    },
    disabled, combatantCountLabel: roster.length + ' / ' + MAX_FIGHTERS, combatantCapReached: roster.length >= MAX_FIGHTERS,
    actions: {
      moveRow: (from, to) => onChange({ roster: moveInList(roster, from, to) }),
      removeRow: key => onChange({ roster: roster.filter(entry => entry.key !== key) }),
      setGuidance: (key, guidance) => update(key, { guidance }),
      addPlaceholder() { /* 普通直连不使用随机匹配占位符。 */ },
      clearRoster: () => onChange({ roster: [], teams: [] }),
      createTeam() {
        const id = Math.max(0, ...teams.map(team => team.id)) + 1;
        onChange({ teams: [...teams, { id, name: '分队 ' + id, collapsed: false }] });
        return String(id);
      },
      renameTeam: (key, name) => onChange({
        teams: teams.map(team => team.id === Number(key) ? { ...team, name: name.trim() || '分队 ' + key } : team),
      }),
      removeTeam: key => onChange({
        teams: teams.filter(team => team.id !== Number(key)),
        roster: roster.map(entry => entry.teamId === Number(key) ? { ...entry, teamId: undefined } : entry),
      }),
      moveTeam: (key, direction) => {
        const from = teams.findIndex(team => team.id === Number(key));
        onChange({ teams: moveInList(teams, from, from + direction) });
      },
      assignCombatant: (key, teamKey) => update(key, { teamId: teamKey ? Number(teamKey) : undefined }),
      moveTeamMember: (key, from, to) => onChange({ roster: moveWithinTeam(roster, Number(key), from, to) }),
      toggleTeamCollapsed: key => onChange({
        teams: teams.map(team => team.id === Number(key) ? { ...team, collapsed: !team.collapsed } : team),
      }),
    },
  };
  return <ArenaRosterSection model={model} onDirtyChange={onDirtyChange} emptyLabel="从预设、本机卡库或 JSON 中添加参战角色。" />;
}

export function BattleLibrary({ kind, disabled, selected, onSelect }: {
  kind: 'character' | 'scenario';
  disabled: boolean;
  selected: string[];
  onSelect: (id: string) => void;
}) {
  const [items, setItems] = useState<{ id: string; title: string }[]>();
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function load(more: boolean) {
    if (disabled || lock.current) return;
    lock.current = true;
    setPending(true);
    setError('');
    try {
      const page = await cardRepository.list({ cardTypes: [kind], limit: 10, cursor: more ? cursor : undefined });
      if (!alive.current) return;
      const next = page.items.map(({ id, title }) => ({ id, title }));
      setItems(previous => more ? [...(previous ?? []), ...next] : next);
      setCursor(page.nextCursor);
    } catch {
      if (alive.current) setError('本机卡库读取失败，请重试或选用内置预设。');
    } finally {
      lock.current = false;
      if (alive.current) setPending(false);
    }
  }

  const noun = kind === 'character' ? '角色卡' : '情景卡';
  return <div className="space-y-2">
    <Button disabled={disabled || pending} onClick={() => void load(false)}>
      {pending ? '读取中…' : items ? '刷新本机' + noun : '读取本机' + noun}
    </Button>
    {error && <p role="alert">{error}</p>}
    {items?.length === 0 && <p className="text-sm">本机还没有{noun}。</p>}
    {items?.map(({ id, title }) => <Button key={id} className="w-full break-words" disabled={disabled || pending}
      aria-pressed={selected.includes(id)} variant={selected.includes(id) ? 'primary' : 'secondary'}
      onClick={() => onSelect(id)}>{selected.includes(id) ? '移除' : '选择'} · {title}</Button>)}
    {cursor && <Button onClick={() => void load(true)} disabled={disabled || pending}>加载更多</Button>}
  </div>;
}
