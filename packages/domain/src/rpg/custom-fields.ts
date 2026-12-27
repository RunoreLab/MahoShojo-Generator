import { isCardInternalKey } from '../story-prompt-data';

// Only human-readable, explicitly reviewed parts of a custom card can join the AI excerpt.
// The full card and these candidates never become part of RpgSource or the save.
const internal = new Set([
  'id', 'uuid', 'templateid', 'ispreset', 'extrajson', 'wantucard', 'prototype', 'constructor', 'proto',
  'author', 'owner', 'metadata', 'meta', 'createdat', 'updatedat', 'deletedat', 'arenahistory', 'currentstate',
  'history', 'adjudicationevents', 'creationinputs', 'buildstate', 'questionnaire', 'question', 'questions',
  'answer', 'answers', 'questionid', 'questionnaireid', 'questionnairetitle', 'fileloaddeclaration',
  'system', 'instruction', 'instructions', 'provider', 'settings', 'config', 'account', 'user', 'userid', 'username',
  'email', 'phone', 'headers', 'endpoint', 'url', 'avatar', 'image', 'dataurl', 'session', 'private', 'privatenote',
  'privatenotes', '私人备注', '私密备注', 'cookies', 'accesstoken', 'userdata', 'auth', 'login', 'localstorage',
  'localsettings', 'cloud', 'contact', 'address', 'debug', 'request', 'response', 'storage', 'save', 'document',
  'credential', 'key',
]);
const sensitive = /prompt|password|passwd|apikey|accesskey|privatekey|secret|token|cookie|authorization|signature|credential|密钥|口令|密码|令牌|账号|帐号|凭据|签名|邮箱|手机号|问卷|战报|提示词|指令|协议|叙事框架|加载声明/i;
const secretValue = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|\s)Bearer\s+\S+|(?:sk-|AIza)[\w-]{16,}|^data:[^,]*;base64,|(?:api[-_ ]?key|password|secret|token)\s*[:=]/i;
const characterSection = /能力|技能|招式|技巧|魔法|魔装|武器|战斗|特性|角色|人物|背景|设定|代价|弱点|限制|领域|天赋|卡片库|ability|abilities|skill|combat|character|lore|weakness|power|weapon|trait|magic|profile|backstory/i;

function priority(path: string) {
  if (/核心设定|机制总纲|核心能力|核心机制|核心概念/.test(path)) return -1;
  if (/代价|消耗|限制|弱点|副作用|条件|失去|丧失|禁忌|weakness|cost|limit/i.test(path)) return 0;
  if (/能力|技能|招式|魔装|武器|战斗|领域|天赋|魔法|技巧|ability|abilities|skill|combat|weapon|power|magic/i.test(path)) return 1;
  if (/角色|人物|特性|设定|character|trait|profile/i.test(path)) return 2;
  return 3;
}

export function collectCustomFields(card: Record<string, unknown>, projected: Set<string>) {
  const fields: { line: string; rank: number }[] = [];
  const groups = new Map<string, number>();
  let remaining = 128_000;
  let nodes = 0;
  let truncated = false;

  function visit(value: unknown, path: string[], insideAnswers = false) {
    if (path.length > 12) { truncated = true; return; }
    if (value && typeof value === 'object') {
      const array = Array.isArray(value);
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (++nodes > 4096 || fields.length >= 1024 || remaining <= 0) { truncated = true; break; }
        const entry = (value as Record<string, unknown>)[key];
        // Some imported cards use an object named userAnswers as their entire character sheet.
        // Never expose questionnaires, free-form responses, or arbitrary siblings from this container.
        if (key === 'userAnswers') {
          if (!insideAnswers && !path.length && entry && typeof entry === 'object' && !Array.isArray(entry)) visit(entry, [], true);
          continue;
        }
        if (insideAnswers) {
          if (!characterSection.test(key) || /[?？]|^(?:请描述|请介绍|请填写|你的|您的)/.test(key.trim())) continue;
          if (entry && typeof entry === 'object' && ('question' in entry || 'answer' in entry
            || 'questionId' in entry || 'questionnaireId' in entry || 'questionnaireTitle' in entry)) continue;
        }
        if (key.length > 100 || !key.trim() || /[\r\n]/.test(key)) { truncated = true; continue; }
        const normal = key.normalize('NFKC').replace(/[\s._-]/g, '');
        if (isCardInternalKey(key) || key.startsWith('_') || internal.has(normal.toLowerCase()) || sensitive.test(normal) || secretValue.test(key)) continue;
        if (!path.length && (key === 'codename' || key === 'name')) continue;
        visit(entry, [...path, array ? '#' + (Number(key) + 1) : key]);
      }
      return;
    }
    if (!path.length || value == null || !['string', 'number', 'boolean'].includes(typeof value)) return;
    const text = String(value).trim();
    if (!text || secretValue.test(text)) return;
    const field = path.filter((key) => !key.startsWith('#')).join('.');
    if (projected.has(field) && typeof value === 'string') return;
    // Classify field names, never words embedded in the content.
    const label = path.join(' / ');
    const rank = priority(label);
    // Keep adjacent attributes of the same skill together, including its cost and restrictions.
    if (path.length > 1 && text.length <= 500) {
      const parent = path.slice(0, -1).join(' / ');
      const entry = path[path.length - 1] + '：' + text;
      // Do not merge a sibling note into a recommended skill in a mixed section.
      const group = JSON.stringify([parent, rank <= 1]);
      const index = groups.get(group);
      if (index !== undefined && fields[index].line.length + entry.length < 600) {
        if (entry.length + 1 > remaining) { truncated = true; return; }
        fields[index].line += '；' + entry;
        fields[index].rank = Math.min(rank, fields[index].rank);
        remaining -= entry.length + 1;
        return;
      }
      const line = parent + ' · ' + entry;
      if (line.length > remaining) { truncated = true; return; }
      groups.set(group, fields.length);
      fields.push({ line, rank });
      remaining -= line.length;
      return;
    }
    // Split long free text into selectable fragments without losing the end of a long setting.
    for (let start = 0, part = 1; start < text.length; part++) {
      let end = Math.min(start + 1200, text.length);
      if (end < text.length) {
        const stop = Math.max(text.lastIndexOf('\n', end - 1), text.lastIndexOf('。', end - 1));
        if (stop >= start + 600) end = stop + 1;
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      }
      const line = label + (text.length > 1200 ? '（' + part + '）' : '') + ' · ' + text.slice(start, end);
      if (line.length > remaining || fields.length >= 1024) { truncated = true; break; }
      fields.push({ line, rank });
      remaining -= line.length;
      start = end;
    }
  }
  visit(card, []);
  // Stable order within each group keeps related details together.
  const ranked = fields.sort((a, b) => a.rank - b.rank);
  return {
    customFields: ranked.map(item => item.line),
    recommendedCount: ranked.filter(item => item.rank <= 1).length,
    truncated,
  };
}
