/**
 * news.js — 多信源新闻运行时调度（触发条件、冷却去重、阶段推进）
 */
(function (root) {
  'use strict';

  function evalOp(lhs, op, rhs) {
    if (op === '>=') return lhs >= rhs;
    if (op === '>') return lhs > rhs;
    if (op === '<=') return lhs <= rhs;
    if (op === '<') return lhs < rhs;
    if (op === '===') return lhs === rhs;
    return false;
  }

  function matches(item, state) {
    const t = item.trigger || {};
    if (item.plague && item.plague !== state.plague?.code) return false;
    if (t.confirmedOnly && !state.pathogenConfirmed) return false;
    if (t.weekMin != null && state.week < t.weekMin) return false;
    if (t.weekMax != null && state.week > t.weekMax) return false;
    if (t.dayMin != null && state.week < t.dayMin) return false;
    if (t.dayMax != null && state.week > t.dayMax) return false;

    const alive = (state.cities || []).filter((c) => !c.destroyed);
    if (item.city) {
      const c = alive.find((x) => x.id === item.city);
      if (!c) return false;
      if (t.cityKnown && !c.known) return false;
      if (t.cityStat) {
        const val = Number(c[t.cityStat] || 0);
        if (!evalOp(val, t.op || '>=', Number(t.value || 0))) return false;
      }
      if (t.toggle && !c.toggles?.[t.toggle]) return false;
    }

    if (t.globalStat) {
      let gval = 0;
      if (t.globalStat === 'avgInfection') gval = alive.reduce((n, c) => n + c.infected, 0) / Math.max(1, alive.length);
      else if (t.globalStat === 'totalDeaths') gval = alive.reduce((n, c) => n + c.dead * c.population * 1e6, 0);
      else if (t.globalStat === 'authority') gval = state.authority;
      else if (t.globalStat === 'research') gval = state.research;
      else if (t.globalStat === 'avgVaccination') gval = alive.reduce((n, c) => n + c.vaccinated, 0) / Math.max(1, alive.length);
      else if (t.globalStat === 'lostCities') gval = alive.filter((c) => c.lost).length;
      else if (t.globalStat === 'pm' && t.pmKey) gval = Number(state.pm?.[t.pmKey] || 0);
      if (!evalOp(gval, t.op || '>=', Number(t.value || 0))) return false;
    }

    if (t.policy && !state.policies?.[t.policy]) return false;
    return true;
  }

  function tick(state, newsBank) {
    if (!newsBank || !Array.isArray(newsBank.items) || !newsBank.items.length) return null;
    state._newsSeen = state._newsSeen || {};
    state.newsFeed = state.newsFeed || [];
    const candidates = [];
    for (const item of newsBank.items) {
      const lastWeek = state._newsSeen[item.id];
      if (lastWeek != null) {
        if (item.once !== false && !item.repeatable) continue;
        if (state.week - lastWeek < (item.cooldownWeeks || 14)) continue;
      }
      if (matches(item, state)) candidates.push(item);
    }
    if (!candidates.length) return null;
    // 优先播报高优先级与当前瘟疫专属新闻
    candidates.sort((a, b) => {
      const pa = (b.priority || 1) - (a.priority || 1);
      if (pa !== 0) return pa;
      const sp = (b.plague ? 1 : 0) - (a.plague ? 1 : 0);
      return sp;
    });
    const picked = candidates[0];
    state._newsSeen[picked.id] = state.week;
    const entry = {
      id: picked.id,
      week: state.week,
      voice: picked.voice || picked.type || 'wire',
      source: picked.source || '联合通讯社',
      headline: picked.headline,
      body: picked.body,
      city: picked.city || null,
      plague: picked.plague || null,
    };
    state.newsFeed.unshift(entry);
    if (state.newsFeed.length > 60) state.newsFeed.length = 60;
    return entry;
  }

  const api = { matches, tick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinNews = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
