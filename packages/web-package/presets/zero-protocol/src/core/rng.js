/**
 * rng.js — 确定性伪随机数发生器（Mulberry32），保证无头扫盘与浏览器回放完全可复现。
 */
(function (root) {
  'use strict';

  function normalizeSeed(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) return (seed >>> 0) || 1;
    const str = String(seed || 'heijin-v2');
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h || 1;
  }

  function nextState(s) {
    let t = (s + 0x6D2B79F5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    const value = ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    return { state: t, value };
  }

  function random(stateObj) {
    const cur = normalizeSeed(stateObj.rngState);
    const out = nextState(cur);
    stateObj.rngState = out.state;
    return out.value;
  }

  function pick(stateObj, arr) {
    if (!Array.isArray(arr) || !arr.length) return null;
    const idx = Math.floor(random(stateObj) * arr.length);
    return arr[Math.min(arr.length - 1, idx)];
  }

  const api = { normalizeSeed, nextState, random, pick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinRng = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
