/**
 * dom.js — 安全 DOM 工具与格式化函数（全量转义防 XSS）
 */
(function (root) {
  'use strict';

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(val) {
    return String(val == null ? '' : val).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  const $ = (sel, scope) => (scope || document).querySelector(sel);
  const $$ = (sel, scope) => Array.from((scope || document).querySelectorAll(sel));

  function fmtPct(v, digits = 2) {
    const n = Number(v || 0) * 100;
    if (n > 0 && n < 0.01) return '<0.01%';
    return n.toFixed(digits) + '%';
  }

  function fmtInt(n) {
    const v = Math.round(Number(n) || 0);
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return v.toLocaleString('zh-CN');
  }

  let toastTimer = null;
  function showToast(msg, ms = 2600) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  root.HeijinDom = { esc, $, $$, fmtPct, fmtInt, showToast };
})(typeof globalThis !== 'undefined' ? globalThis : window);
