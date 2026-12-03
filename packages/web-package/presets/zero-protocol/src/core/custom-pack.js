/**
 * custom-pack.js — 自定义瘟疫包严格校验器（防原型污染、防脚本注入、防数值越界）
 */
(function (root) {
  'use strict';

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const OFFICIAL_PLAGUE_CODES = new Set(['V', 'B', 'F', 'Pn', 'Z', 'D', 'T', 'N', 'Bl', 'G', 'R1', 'R2']);
  const UNSAFE_HTML = /<\s*(script|iframe|object|embed|svg)\b|(?:javascript|vbscript):|data:text\/html|on[a-z]+\s*=/i;

  function scanUnsafe(val, pathStr, errors, depth = 0) {
    if (depth > 16) {
      errors.push(`${pathStr}: JSON 嵌套层级超过 16 层`);
      return;
    }
    if (typeof val === 'string') {
      if (UNSAFE_HTML.test(val)) errors.push(`${pathStr}: 包含不安全文本或脚本片段`);
      if (val.length > 4000) errors.push(`${pathStr}: 文本长度超过 4000 字符`);
      return;
    }
    if (Array.isArray(val)) {
      if (val.length > 200) errors.push(`${pathStr}: 数组长度超过 200`);
      val.forEach((item, i) => scanUnsafe(item, `${pathStr}[${i}]`, errors, depth + 1));
      return;
    }
    if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) {
        if (FORBIDDEN_KEYS.has(k)) {
          errors.push(`${pathStr}: 禁止使用危险属性名 ${k}`);
          continue;
        }
        scanUnsafe(val[k], `${pathStr}.${k}`, errors, depth + 1);
      }
    }
  }

  function validateCustomPack(pack) {
    const errors = [];
    if (!pack || typeof pack !== 'object') return { ok: false, errors: ['包体必须是 JSON 对象'] };
    if (!['heijin-custom-pack-v1', 'heijin-custom-pack-v2'].includes(pack.format)) {
      errors.push('format 必须为 heijin-custom-pack-v1 或 heijin-custom-pack-v2');
    }
    if (!pack.plague || typeof pack.plague !== 'object') {
      errors.push('缺少 plague 字段');
    } else {
      const p = pack.plague;
      if (!p.code || typeof p.code !== 'string' || !/^[A-Za-z0-9_-]{1,12}$/.test(p.code)) {
        errors.push('plague.code 必须为 1-12 位字母数字下划线');
      } else if (OFFICIAL_PLAGUE_CODES.has(p.code)) {
        errors.push(`plague.code "${p.code}" 与官方 12 型病原重名，请更换自定义编号`);
      }
      if (!p.name || typeof p.name !== 'string') errors.push('缺少 plague.name');
      else if (p.name.length > 60) errors.push('plague.name 长度不能超过 60 字符');
      if (p.victory !== undefined && (!p.victory || typeof p.victory !== 'object' || Array.isArray(p.victory))) {
        errors.push('plague.victory 必须为对象');
      }
      const t = p.traits || {};
      for (const k of ['infectivity', 'lethality', 'mutability', 'resistance', 'stealth', 'environment']) {
        if (typeof t[k] !== 'number' || !Number.isFinite(t[k]) || t[k] < 0 || t[k] > 6) {
          errors.push(`plague.traits.${k} 必须为 0-6 的数字`);
        }
      }
    }
    scanUnsafe(pack, 'root', errors);
    return { ok: errors.length === 0, errors };
  }

  function validateCustomScenario(sc) {
    const errors = [];
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return { ok: false, errors: ['局面必须为 JSON 对象'] };
    if (!sc.meta || typeof sc.meta !== 'object' || Array.isArray(sc.meta)) {
      errors.push('缺少 meta 字段');
    } else if (sc.meta.title !== undefined && (typeof sc.meta.title !== 'string' || sc.meta.title.length > 80)) {
      errors.push('meta.title 必须为不超过 80 字符的文本');
    }
    if (!sc.setup || typeof sc.setup !== 'object' || Array.isArray(sc.setup)) {
      errors.push('缺少 setup 字段');
    } else if (!Array.isArray(sc.setup.team) || sc.setup.team.length !== 7) {
      errors.push('setup.team 必须正好包含 7 名队员');
    } else {
      sc.setup.team.forEach((m, idx) => {
        if (!m || typeof m !== 'object' || !m.id || typeof m.id !== 'string' || !m.name || typeof m.name !== 'string') {
          errors.push(`setup.team[${idx}] 必须包含有效的 id 与 name`);
        }
      });
    }
    scanUnsafe(sc, 'scenario', errors);
    return { ok: errors.length === 0, errors };
  }

  const api = { validateCustomPack, validateCustomScenario };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinCustomPack = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
