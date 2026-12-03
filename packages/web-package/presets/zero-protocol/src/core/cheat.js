/**
 * cheat.js — 掀桌协议（仅影响当轮对局成就，重开新局自动清零）
 */
(function (root) {
  'use strict';

  const META = [
    { id: 'resources', code: '我要掀桌-无限经费', name: '财政直通车', desc: '立即获得 +300 调度点，且每周额外 +15 收入。' },
    { id: 'stability', code: '我要掀桌-稳如泰山', name: '舆情压舱石', desc: '稳定度锁定下限 85，不会因权威归零失败。' },
    { id: 'revealAll', code: '我要掀桌-全图透视', name: '全图卫星链路', desc: '立即勘探全部 18 城并完成病原复核。' },
    { id: 'fastResearch', code: '我要掀桌-极速科研', name: '加速实验室', desc: '样本解析、疫苗研发与终止密钥速度 ×3。' },
    { id: 'sterile', code: '我要掀桌-洁净屏障', name: '全域洁净场', desc: '所有城市基础传播率降至 40%。' },
  ];

  function meta() { return META.slice(); }

  function apply(state, options) {
    if (!state || !options) return state;
    state.cheat = state.cheat || { enabled: false, active: {} };
    let any = false;
    for (const m of META) {
      if (options[m.id]) {
        state.cheat.active[m.id] = true;
        any = true;
      }
    }
    if (!any) return state;
    state.cheat.enabled = true;
    state.achievementsDisabled = true; // 仅作用于本局 state，不写永久 localStorage！

    if (options.resources) {
      state.resources += 300;
      state.cheat.incomeBonus = 15;
    }
    if (options.stability) {
      state.authority = Math.max(state.authority, 90);
    }
    if (options.revealAll) {
      state.known = true;
      state.pathogenConfirmed = true;
      state.analysisStarted = true;
      for (const c of state.cities || []) {
        c.known = true;
        c.audited = true;
      }
      if (state.pm?.bloodlords) {
        for (const bl of state.pm.bloodlords) bl.exposed = true;
      }
    }
    return state;
  }

  function resolveCommand(cmd) {
    const s = String(cmd || '').trim();
    if (!s) return null;
    if (s.includes('全部开启')) {
      const all = {};
      for (const m of META) all[m.id] = true;
      return all;
    }
    for (const m of META) {
      if (s === m.code || s === m.name || s === m.id) return { [m.id]: true };
    }
    return null;
  }

  const api = { meta, apply, resolveCommand };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinCheat = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
