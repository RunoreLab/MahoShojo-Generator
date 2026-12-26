/**
 * icons.js — 零外链纯内联 CAD 战术矢量图标库（file:// 与严格 CSP 安全）
 */
(function (root) {
  'use strict';

  const SVG = {
    brand: `<svg viewBox="0 0 40 40" class="svg-ico svg-brand" aria-hidden="true">
      <polygon points="20,2 33,7.5 38,20 33,32.5 20,38 7,32.5 2,20 7,7.5" fill="#050c14" stroke="#5b758a" stroke-width="1.2"/>
      <circle cx="20" cy="20" r="13.5" fill="none" stroke="#38bdf8" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="4 3"/>
      <path d="M20 4v5M20 31v5M4 20h5M31 20h5" stroke="#7dd3fc" stroke-width="1.3"/>
      <path d="M20 12.5L26.5 24H13.5Z" fill="none" stroke="#dc2626" stroke-width="1.4"/>
      <rect x="18.5" y="18.5" width="3" height="3" fill="#d97706"/>
    </svg>`,

    radar: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/>
      <circle cx="12" cy="12" r="4.5" opacity="0.5"/>
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" opacity="0.6"/>
      <path d="M12 12l5.6-5.6"/>
      <rect x="11" y="11" width="2" height="2" fill="currentColor" stroke="none"/>
    </svg>`,

    squad: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M12 3l7.5 2.8v6c0 4.5-3.1 7.9-7.5 9.2-4.4-1.3-7.5-4.7-7.5-9.2v-6L12 3Z"/>
      <path d="M9 11h6M12 8v6"/>
    </svg>`,

    strategy: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <rect x="3" y="4.5" width="4" height="4"/>
      <rect x="3" y="15.5" width="4" height="4"/>
      <rect x="10.5" y="10" width="4" height="4"/>
      <rect x="17" y="10" width="4" height="4"/>
      <path d="M7 6.5h2v5.5h1.5M7 17.5h2V12h1.5M14.5 12H17"/>
    </svg>`,

    manual: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <rect x="5" y="3" width="14" height="18"/>
      <path d="M8.5 7.5h7M8.5 11.5h7M8.5 15.5h4.5"/>
    </svg>`,

    soundOn: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M11 5L6.5 9H3v6h3.5L11 19V5Z"/>
      <path d="M15 8.5v7M18.5 6v12"/>
    </svg>`,

    soundOff: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M11 5L6.5 9H3v6h3.5L11 19V5Z"/>
      <path d="M15.5 9l5 6M20.5 9l-5 6"/>
    </svg>`,

    help: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16"/>
      <path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.6-2.4 2-2.4 3.4"/>
      <rect x="11.2" y="16.4" width="1.6" height="1.6" fill="currentColor" stroke="none"/>
    </svg>`,

    restart: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M4.5 12a7.5 7.5 0 1 1 2.2 5.3"/>
      <path d="M4.5 17V12h5"/>
    </svg>`,

    lab: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M8.5 3h7M10 3v5.5L5.5 18.5h13L14 8.5V3"/>
      <path d="M7.2 14.5h9.6"/>
    </svg>`,

    hq: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M3 20h18M5 20V7l7-3.5L19 7v13"/>
      <path d="M9.5 20v-5h5v5M12 8v3M10.5 9.5h3"/>
    </svg>`,

    field: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <circle cx="12" cy="12" r="7.5"/>
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
      <rect x="10.8" y="10.8" width="2.4" height="2.4" fill="currentColor" stroke="none"/>
    </svg>`,

    medical: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16"/>
      <path d="M12 8v8M8 12h8"/>
    </svg>`,

    resources: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M13 2.5L5 13h6l-1 8.5L19 11h-6Z"/>
    </svg>`,

    authority: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M12 3l7.5 3v6c0 4.5-3.2 7.8-7.5 9-4.3-1.2-7.5-4.5-7.5-9V6L12 3Z"/>
      <path d="M9 12.2l2 2 4-4.2"/>
    </svg>`,

    alert: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M12 3.5L3 19.5h18L12 3.5Z"/>
      <path d="M12 9.5v4.5"/>
      <rect x="11.2" y="16" width="1.6" height="1.6" fill="currentColor" stroke="none"/>
    </svg>`,

    news: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16"/>
      <path d="M7 8.5h10M7 12h6M7 15.5h8"/>
    </svg>`,

    vaccine: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M18 3l3 3M15.5 5.5l3 3M8.5 12.5l7-7 3 3-7 7-3-3ZM5 19l3.5-3.5M10.5 10.5l2 2"/>
    </svg>`,

    milestone: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <polygon points="12,3 20,8 20,16 12,21 4,16 4,8"/>
      <rect x="10.5" y="10.5" width="3" height="3" fill="currentColor" stroke="none"/>
    </svg>`,

    fullscreen: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M4 9V4h5M15 4h5v5M4 15v5h5M15 20h5v-5"/>
    </svg>`,

    fullscreenExit: `<svg viewBox="0 0 24 24" class="svg-ico" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>
    </svg>`,
  };

  const HQ_TALENT_ICON_MAP = {
    dispatch: 'resources',
    science: 'lab',
    stability: 'authority',
    medical: 'medical',
    stockpile: 'hq',
    field: 'field',
    media: 'news',
    mobile: 'strategy',
  };

  const DIFF_ICON_MAP = {
    casual: 'authority',
    normal: 'radar',
    hard: 'field',
    nightmare: 'alert',
  };

  function get(name) {
    return SVG[name] || SVG.radar;
  }

  function forHqTalent(id) {
    return get(HQ_TALENT_ICON_MAP[id] || 'hq');
  }

  function forDifficulty(id) {
    return get(DIFF_ICON_MAP[id] || 'radar');
  }

  function forMember(m) {
    if (!m) return get('squad');
    if (m.perk === 'research') return get('lab');
    if (m.perk === 'medical') return get('medical');
    if (m.perk === 'resources') return get('resources');
    if (m.perk === 'authority') return get('field');
    if (m.perk === 'author') return get('authority');
    if (m.assignment === 'lab') return get('lab');
    if (m.assignment === 'city') return get('field');
    return get('hq');
  }

  function forBriefingKind(kind) {
    if (kind === 'vaccine' || kind === 'analysis') return get('vaccine');
    if (kind === 'confirmed' || kind === 'known') return get('milestone');
    if (kind === 'news') return get('news');
    if (kind === 'danger' || kind === 'hostile') return get('alert');
    return get('radar');
  }

  function mapBadgePath(kind) {
    const paths = {
      hq: 'M-3.8 4V-1L0-4l3.8 3V4H1.4V1h-2.8v3Z',
      lab: 'M-1.5-4h3M-1-4v2.6l-3 4.5h8l-3-4.5V-4',
      special: 'M0-4.4L3.8 0 0 4.4-3.8 0Z',
      defense: 'M0-4.2L3.6-2.8v3.1C3.6 2.5 2 4 0 4.6-2 4-3.6 2.5-3.6.3v-3.1L0-4.2Z',
      clear: 'M0-4.4v8.8M-4.4 0h8.8M0-2.6a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z',
      green: 'M-3 3.5C-3 0 .5-3.5 3.5-3.5 3.5.5 0 3.5-3 3.5ZM-3 3.5L1-0.5',
      nanite: 'M.6-4.4L-3.2.6h2.7L-.9 4.4 3.4-.6H.7l-.1-3.8Z',
      spore: 'M-2.5 3V-1L0-3.5 2.5-1V3Z',
      chrono: 'M0-4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 1.4V0l2 1.2',
    };
    return paths[kind] || paths.special;
  }

  // 线框 CAD 工程图（统一冷钢主线 + 单个克制功能色，取消糖果配色与粗圆卡通描边）
  const STEEL = '#9cb8d1';
  const STRATEGY_INNER = {
    // --- 全局措施 ---
    testing: `<g fill="none" stroke-width="1.25"><path d="M9 13h26M9 21h14M9 29h14" stroke="${STEEL}" stroke-opacity="0.45"/><circle cx="23" cy="22" r="6.5" stroke="#38bdf8"/><path d="M27.8 26.8L33 32" stroke="#d97706" stroke-width="1.6"/><path class="art-sweep" d="M9 11h26" stroke="#38bdf8" stroke-opacity="0.7"/></g>`,
    hospital: `<g fill="none" stroke-width="1.25"><path d="M18 10h8v6h6v8h-6v6h-8v-6h-6v-8h6z" stroke="${STEEL}" stroke-opacity="0.45"/><path d="M8 24h7l2.5-6 3.5 11 3-7 2 2h10" stroke="#10b981" stroke-opacity="0.35"/><path class="art-glow" d="M8 24h7l2.5-6 3.5 11 3-7 2 2h10" stroke="#2dd4bf" stroke-width="1.4"/></g>`,
    masks: `<g fill="none" stroke-width="1.25"><polygon points="11,17 22,14 33,17 31,28 22,31 13,28" fill="rgba(56,189,248,0.08)" stroke="${STEEL}"/><path d="M15 21h14M16 25h12" stroke="#38bdf8" stroke-opacity="0.7"/><path d="M11 19H8v6h3M33 19h3v6h-3" stroke="${STEEL}" stroke-opacity="0.6"/></g>`,
    research: `<g fill="none" stroke-width="1.2"><g class="art-spin"><ellipse cx="22" cy="22" rx="12" ry="4.5" stroke="#38bdf8" transform="rotate(30 22 22)"/><ellipse cx="22" cy="22" rx="12" ry="4.5" stroke="${STEEL}" transform="rotate(-30 22 22)"/></g><rect x="20.5" y="20.5" width="3" height="3" fill="#38bdf8"/></g>`,
    manufacturing: `<g fill="none" stroke-width="1.25"><rect x="10" y="20" width="6" height="12" stroke="${STEEL}"/><rect x="19" y="14" width="6" height="18" stroke="#38bdf8"/><path class="art-flow" d="M30 30V12m-2.5 2.5L30 12l2.5 2.5" stroke="#d97706"/></g>`,
    vaccinate: `<g fill="none" stroke-width="1.25"><path d="M27 11l6 6M24.5 13.5l6 6M15.5 22.5l9-9 4 4-9 9zM11 31l4.5-4.5" stroke="${STEEL}"/><path d="M18 20l4 4" stroke="#10b981"/></g>`,
    aid: `<g fill="none" stroke-width="1.25"><rect x="12" y="13" width="20" height="18" stroke="${STEEL}"/><path d="M12 19h20M22 13v18" stroke="#d97706" stroke-opacity="0.7"/></g>`,
    authority: `<g fill="none" stroke-width="1.25"><path d="M22 9l10 3.8v6.6c0 5.5-4.1 9.6-10 11.4-5.9-1.8-10-5.9-10-11.4v-6.6z" stroke="${STEEL}"/><path d="M17 20l3.2 3.2L27 16.5" stroke="#d97706" stroke-width="1.5"/></g>`,
    lockdown: `<g fill="none" stroke-width="1.25"><polygon points="22,9 33,15.5 33,28.5 22,35 11,28.5 11,15.5" stroke="#d97706"/><rect x="17.5" y="20" width="9" height="7" stroke="${STEEL}"/><path d="M19.5 20v-3h5v3" stroke="${STEEL}"/></g>`,
    close_air: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="11.5" stroke="${STEEL}" stroke-opacity="0.55"/><path d="M14 23l8-3 8 3-8-9zM22 14v15" stroke="${STEEL}"/><line x1="12" y1="32" x2="32" y2="12" stroke="#dc2626" stroke-width="1.6"/></g>`,
    close_sea: `<g fill="none" stroke-width="1.25"><path d="M10 27h24M14 23l2-7h12l2 7" stroke="${STEEL}"/><line x1="12" y1="31" x2="32" y2="13" stroke="#dc2626" stroke-width="1.6"/></g>`,
    close_land: `<g fill="none" stroke-width="1.25"><path d="M15 33l4-22h6l4 22" stroke="${STEEL}" stroke-opacity="0.55"/><rect x="10" y="20" width="24" height="4.5" fill="rgba(217,119,6,0.22)" stroke="#d97706"/></g>`,
    alert: `<g fill="none" stroke-width="1.25"><path d="M22 10l10 18H12z" stroke="#dc2626"/><path d="M22 16v5" stroke="${STEEL}"/><rect x="21.2" y="23.5" width="1.6" height="1.6" fill="#d97706" stroke="none"/></g>`,
    targeted_aid: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="10.5" stroke="${STEEL}" stroke-dasharray="3 2.5"/><path d="M22 9v4M22 31v4M9 22h4M31 22h4" stroke="#38bdf8"/><path d="M22 18v8M18 22h8" stroke="#d97706"/></g>`,
    armed_quarantine: `<g fill="none" stroke-width="1.25"><path d="M22 9l10 4v7c0 6.5-4.3 11.4-10 13.4-5.7-2-10-6.9-10-13.4v-7z" stroke="#dc2626"/><path d="M22 15v12M16 21h12" stroke="${STEEL}"/></g>`,
    clear_nest: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="10" stroke="#dc2626"/><path d="M15 15l14 14M29 15L15 29" stroke="#d97706" stroke-width="1.4"/></g>`,
    martial_law: `<g fill="none" stroke-width="1.25"><polygon points="22,9 25.2,17 34,17.6 27.2,23 29.4,31.5 22,26.8 14.6,31.5 16.8,23 10,17.6 18.8,17" stroke="#d97706"/><rect x="20.5" y="20" width="3" height="3" fill="#dc2626" stroke="none"/></g>`,

    // --- 检测分支 D-01 ~ D-05 ---
    'D-01': `<g fill="none" stroke-width="1.25"><rect x="11" y="10" width="14" height="21" stroke="${STEEL}"/><path d="M14 15h8M14 20h6M14 25h5" stroke="#38bdf8" stroke-opacity="0.7"/><circle cx="27" cy="26" r="5" fill="#050c14" stroke="#d97706"/><line x1="30.5" y1="29.5" x2="34.5" y2="33.5" stroke="#d97706" stroke-width="1.6"/></g>`,
    'D-02': `<g fill="none" stroke-width="1.25"><rect x="18" y="9" width="6" height="20" stroke="${STEEL}"/><line x1="21" y1="14" x2="21" y2="27" stroke="#dc2626" stroke-width="1.8"/><path d="M27 13h4M27 18h3M27 23h4" stroke="#38bdf8" stroke-opacity="0.7"/></g>`,
    'D-03': `<g fill="none" stroke-width="1.25"><path d="M13 15l17-1-9 15z" stroke="${STEEL}" stroke-opacity="0.65"/><rect x="11" y="13" width="4" height="4" fill="#050c14" stroke="#38bdf8"/><rect x="28" y="12" width="4" height="4" fill="#050c14" stroke="#d97706"/><rect x="19" y="27" width="4" height="4" fill="#050c14" stroke="#38bdf8"/></g>`,
    'D-04': `<g fill="none" stroke-width="1.25"><circle cx="22" cy="24" r="9.5" stroke="${STEEL}"/><path d="M17 24h10M22 19v10" stroke="#38bdf8" stroke-opacity="0.5"/><line x1="29" y1="10" x2="22" y2="22" stroke="#d97706" stroke-width="1.5"/></g>`,
    'D-05': `<g fill="none" stroke-width="1.25"><path d="M15 10c0 6 14 6 14 12s-14 6-14 12M29 10c0 6-14 6-14 12s14 6 14 12" stroke="#38bdf8"/><path d="M17 14h10M17 22h10M17 30h10" stroke="${STEEL}" stroke-opacity="0.7"/></g>`,

    // --- 管控分支 C-01 ~ C-05 ---
    'C-01': `<g fill="none" stroke-width="1.25"><polygon points="22,9 33,15.5 33,28.5 22,35 11,28.5 11,15.5" stroke="#d97706"/><rect x="17.5" y="20" width="9" height="7" stroke="${STEEL}"/><path d="M19.5 20v-3h5v3" stroke="${STEEL}"/></g>`,
    'C-02': `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="11" stroke="${STEEL}" stroke-opacity="0.55"/><path d="M14 23l8-3 8 3-8-9zM22 14v15" stroke="${STEEL}"/><line x1="12" y1="32" x2="32" y2="12" stroke="#dc2626" stroke-width="1.6"/></g>`,
    'C-03': `<g fill="none" stroke-width="1.25"><path d="M10 28h24M22 11v13M17 16h10M15 22a7 7 0 0 0 14 0" stroke="${STEEL}"/><line x1="13" y1="31" x2="31" y2="13" stroke="#d97706" stroke-width="1.5"/></g>`,
    'C-04': `<g fill="none" stroke-width="1.25"><path d="M15 33l4-22h6l4 22" stroke="${STEEL}" stroke-opacity="0.55"/><rect x="10" y="19" width="24" height="5" fill="rgba(217,119,6,0.2)" stroke="#d97706"/></g>`,
    'C-05': `<g fill="none" stroke-width="1.25"><rect x="10" y="13" width="24" height="18" stroke="${STEEL}"/><rect x="14" y="17" width="6" height="6" stroke="#38bdf8"/><path d="M23 18h8M23 22h6M14 27h16" stroke="${STEEL}" stroke-opacity="0.7"/></g>`,

    // --- 医疗分支 M-01 ~ M-05 ---
    'M-01': `<g fill="none" stroke-width="1.25"><rect x="11" y="12" width="22" height="21" stroke="${STEEL}"/><path d="M22 17v11M16.5 22.5h11" stroke="#10b981" stroke-width="1.8"/></g>`,
    'M-02': `<g fill="none" stroke-width="1.25"><polygon points="10,31 22,13 34,31" stroke="${STEEL}"/><path d="M22 20v7M18.5 23.5h7" stroke="#10b981" stroke-width="1.5"/></g>`,
    'M-03': `<g fill="none" stroke-width="1.25"><rect x="9" y="12" width="26" height="19" stroke="${STEEL}"/><path d="M11 22h5l2-6 3.5 11 2.5-6 2 1H33" stroke="#2dd4bf" stroke-width="1.4"/></g>`,
    'M-04': `<g fill="none" stroke-width="1.25"><rect x="15" y="11" width="14" height="22" stroke="${STEEL}"/><path d="M15 22h14M19 16h6M19 27h6" stroke="#38bdf8"/></g>`,
    'M-05': `<g fill="none" stroke-width="1.25"><rect x="11" y="14" width="22" height="16" stroke="${STEEL}"/><path d="M14 22h16M25 18l5 4-5 4" stroke="#10b981" stroke-width="1.4"/></g>`,

    // --- 疫苗分支 V-01 ~ V-05 ---
    'V-01': `<g fill="none" stroke-width="1.25"><path d="M18 10h8M20 10v7l-6 11h16l-6-11v-7" stroke="${STEEL}"/><path d="M16 25h12" stroke="#38bdf8"/></g>`,
    'V-02': `<g fill="none" stroke-width="1.25"><path d="M10 32V20l6 4v-4l6 4V14h10v18z" stroke="${STEEL}"/><path d="M25 18v8M29 18v8" stroke="#38bdf8"/></g>`,
    'V-03': `<g fill="none" stroke-width="1.25"><rect x="11" y="13" width="22" height="19" stroke="${STEEL}"/><path d="M22 16v13M16.5 19.2l11 6.5M27.5 19.2l-11 6.5" stroke="#38bdf8"/></g>`,
    'V-04': `<g fill="none" stroke-width="1.25"><path d="M22 9l9 3.6v6.8c0 5.4-3.7 9.6-9 11.4-5.3-1.8-9-6-9-11.4v-6.8z" stroke="${STEEL}"/><path d="M17 24l9-9 3 3-9 9z" stroke="#10b981"/></g>`,
    'V-05': `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="10.5" stroke="#10b981" stroke-dasharray="4 3"/><path d="M17 17l10 10M27 17L17 27" stroke="${STEEL}"/></g>`,

    // --- 宣传分支 P-01 ~ P-05 ---
    'P-01': `<g fill="none" stroke-width="1.25"><path d="M22 15v17M17 32h10" stroke="${STEEL}"/><rect x="20.5" y="12.5" width="3" height="3" fill="#38bdf8" stroke="none"/><path class="art-pulse" d="M15 11a10 10 0 0 0 0 10M29 11a10 10 0 0 1 0 10" stroke="#38bdf8"/></g>`,
    'P-02': `<g fill="none" stroke-width="1.25"><polygon points="11,20 22,12 33,20 33,32 11,32" stroke="${STEEL}"/><rect x="18" y="22" width="8" height="10" stroke="#38bdf8"/></g>`,
    'P-03': `<g fill="none" stroke-width="1.25"><polygon points="12,19 18,19 29,13 29,31 18,25 12,25" stroke="${STEEL}"/><path class="art-pulse" d="M32 17v10" stroke="#d97706"/></g>`,
    'P-04': `<g fill="none" stroke-width="1.25"><polygon points="9,22 16,15 28,15 35,22 28,29 16,29" stroke="${STEEL}"/><circle cx="22" cy="22" r="3.5" stroke="#38bdf8"/><path d="M22 16v2M22 26v2M16 22h2M26 22h2" stroke="#38bdf8"/></g>`,
    'P-05': `<g fill="none" stroke-width="1.25"><rect x="20" y="12" width="4" height="4" stroke="#38bdf8"/><rect x="12" y="23" width="4" height="4" stroke="${STEEL}"/><rect x="28" y="23" width="4" height="4" stroke="${STEEL}"/><path d="M16 23l4-7M28 23l-4-7M16 25h12" stroke="${STEEL}" stroke-opacity="0.7"/></g>`,

    // --- 武装分支 A-01 ~ A-05 ---
    'A-01': `<g fill="none" stroke-width="1.25"><path d="M22 9l10 4v7c0 6.5-4.3 11.4-10 13.4-5.7-2-10-6.9-10-13.4v-7z" stroke="#dc2626"/><path d="M16 21h12M22 15v12" stroke="${STEEL}"/></g>`,
    'A-02': `<g fill="none" stroke-width="1.25"><polygon points="22,10 25,17.5 33,18 26.8,23 29,31 22,26.5 15,31 17.2,23 11,18 19,17.5" stroke="#dc2626"/><rect x="20.5" y="19.5" width="3" height="3" fill="#d97706" stroke="none"/></g>`,
    'A-03': `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="10.5" stroke="#dc2626"/><circle cx="22" cy="22" r="4" stroke="${STEEL}"/><path d="M22 8v5M22 31v5M8 22h5M31 22h5" stroke="#dc2626"/></g>`,
    'A-04': `<g fill="none" stroke-width="1.25"><rect x="10" y="16" width="24" height="12" stroke="${STEEL}"/><path class="art-sweep" d="M14 14v16" stroke="#dc2626" stroke-width="1.5"/><rect x="25" y="20" width="4" height="4" stroke="#d97706"/></g>`,
    'A-05': `<g fill="none" stroke-width="1.25"><rect x="11" y="15" width="22" height="15" stroke="${STEEL}"/><path d="M18 15v-3h8v3M22 19v7M18.5 22.5h7" stroke="#38bdf8"/></g>`,

    // --- 分支兜底 & 专属反制 ---
    detect: `<g fill="none" stroke-width="1.2"><circle cx="22" cy="22" r="11.5" stroke="${STEEL}" stroke-opacity="0.4"/><circle cx="22" cy="22" r="6" stroke="${STEEL}" stroke-opacity="0.5"/><g class="art-spin"><line x1="22" y1="22" x2="32" y2="14" stroke="#38bdf8" stroke-width="1.5"/></g><rect x="26" y="16" width="2.5" height="2.5" fill="#d97706" stroke="none"/></g>`,
    contain: `<g fill="none" stroke-width="1.25"><polygon points="22,8 34,15 34,29 22,36 10,29 10,15" stroke="#d97706"/><path d="M14 22h16" stroke="#dc2626" stroke-dasharray="3 2"/><rect x="19" y="18" width="6" height="8" stroke="${STEEL}"/></g>`,
    medical: `<g fill="none" stroke-width="1.25"><rect x="11" y="11" width="22" height="22" stroke="${STEEL}"/><path d="M13 22h4.5l2-5 3 10 2.5-6 1.5 1H31" stroke="#2dd4bf" stroke-width="1.4"/></g>`,
    vaccine: `<g fill="none" stroke-width="1.25"><circle class="art-spin" cx="22" cy="22" r="11.5" stroke="#10b981" stroke-dasharray="6 4"/><path d="M17 17c5-2 10 8 10 10M27 17c-5-2-10 8-10 10" stroke="${STEEL}"/></g>`,
    voice: `<g fill="none" stroke-width="1.25"><rect x="20.5" y="20.5" width="3" height="3" fill="#38bdf8" stroke="none"/><circle class="art-pulse" cx="22" cy="22" r="7.5" stroke="#38bdf8"/><circle cx="22" cy="22" r="12.5" stroke="${STEEL}" stroke-opacity="0.45" stroke-dasharray="4 3"/></g>`,
    armed: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="11" stroke="#dc2626"/><path d="M22 8v5M22 31v5M8 22h5M31 22h5" stroke="#dc2626"/><rect x="20.5" y="20.5" width="3" height="3" fill="#d97706" stroke="none"/></g>`,
    special_bio: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="11" stroke="#8b5cf6"/><rect x="20.5" y="20.5" width="3" height="3" fill="#38bdf8" stroke="none"/><circle cx="22" cy="14" r="2.6" stroke="${STEEL}"/><circle cx="15" cy="26" r="2.6" stroke="${STEEL}"/><circle cx="29" cy="26" r="2.6" stroke="${STEEL}"/></g>`,
    special_chrono: `<g fill="none" stroke-width="1.25"><circle cx="22" cy="22" r="11.5" stroke="#8b5cf6"/><path class="art-spin" d="M22 22V14m0 8l5 3" stroke="#d97706" stroke-width="1.5"/></g>`,
    special_nanite: `<g fill="none" stroke-width="1.25"><polygon points="22,9 33,16 29,31 15,31 11,16" stroke="#38bdf8"/><path d="M23 14l-5 8h4l-1 8 6-9h-4z" stroke="#d97706"/></g>`,
    special_flora: `<g fill="none" stroke-width="1.25"><path d="M13 31c0-10 8-18 18-18 0 10-8 18-18 18z" stroke="#10b981"/><path d="M13 31l10-10" stroke="${STEEL}"/></g>`,
    special_blood: `<g fill="none" stroke-width="1.25"><polygon points="22,10 31,24 22,34 13,24" stroke="#dc2626"/><path d="M18 25l8-8M18 17l8 8" stroke="${STEEL}"/></g>`,
    special_sonar: `<g fill="none" stroke-width="1.25"><rect x="13" y="20.5" width="3" height="3" fill="#38bdf8" stroke="none"/><path class="art-pulse" d="M20 15a10 10 0 0 1 0 14M25 11a15 15 0 0 1 0 22" stroke="#38bdf8"/></g>`,
    special_shield: `<g fill="none" stroke-width="1.25"><path d="M22 9l10 4v7c0 6.5-4.3 11.4-10 13.4-5.7-2-10-6.9-10-13.4v-7z" stroke="#8b5cf6"/><path d="M17 21h10M22 16v10" stroke="#38bdf8"/></g>`,
    special_key: `<g fill="none" stroke-width="1.25"><rect x="11" y="17" width="8" height="8" stroke="#38bdf8"/><path d="M19 21h14M29 21v4M33 21v3" stroke="#d97706"/></g>`,
    special_flame: `<g fill="none" stroke-width="1.25"><polygon points="22,10 31,27 13,27" stroke="#dc2626"/><path d="M22 16v7" stroke="#d97706"/></g>`,
  };

  function inferBranchKey(id, branchId) {
    if (branchId && branchId !== 'control') return branchId;
    if (branchId === 'control') return 'contain';
    const p = String(id || '');
    if (p.startsWith('D-') || p === 'testing') return 'detect';
    if (p.startsWith('C-') || p === 'lockdown' || p.startsWith('close_')) return 'contain';
    if (p.startsWith('M-') || p === 'hospital' || p === 'masks') return 'medical';
    if (p.startsWith('V-') || p === 'research' || p === 'manufacturing' || p === 'vaccinate') return 'vaccine';
    if (p.startsWith('P-') || p === 'authority' || p === 'aid' || p === 'targeted_aid' || p === 'alert') return 'voice';
    if (p.startsWith('A-') || p === 'armed_quarantine' || p === 'clear_nest' || p === 'martial_law') return 'armed';
    return 'special';
  }

  function resolveStrategyInnerKey(id, branchId) {
    if (STRATEGY_INNER[id]) return id;
    const p = String(id || '');
    const slot = p.endsWith('-02') ? 2 : (p.endsWith('-03') ? 3 : 1);
    if (p.startsWith('N-')) return slot === 1 ? 'special_shield' : (slot === 2 ? 'special_key' : 'special_nanite');
    if (p.startsWith('T-')) return slot === 2 ? 'special_shield' : (slot === 3 ? 'P-04' : 'special_chrono');
    if (p.startsWith('Bl-')) return slot === 2 ? 'C-02' : (slot === 3 ? 'special_key' : 'special_blood');
    if (p.startsWith('G-') || p.startsWith('F-')) return slot === 2 ? 'special_shield' : (slot === 3 ? 'special_flame' : 'special_flora');
    if (p.startsWith('R2-')) return slot === 1 ? 'C-03' : (slot === 2 ? 'special_sonar' : 'special_flora');
    if (p.startsWith('Z-') || p.startsWith('Pn-') || p.startsWith('D-') || p.startsWith('R1-')) {
      return slot === 2 ? 'special_flame' : (slot === 3 ? 'A-03' : 'special_bio');
    }
    const b = inferBranchKey(id, branchId);
    if (STRATEGY_INNER[b]) return b;
    return 'special_bio';
  }

  function strategyColorOf(branchKey) {
    if (branchKey === 'medical' || branchKey === 'vaccine') return { col: '#2dd4bf', accent: '#38bdf8', bg: '#050d15' };
    if (branchKey === 'armed') return { col: '#dc2626', accent: '#d97706', bg: '#0b080e' };
    if (branchKey === 'contain') return { col: '#d97706', accent: '#9cb8d1', bg: '#090d14' };
    if (branchKey === 'special') return { col: '#8b5cf6', accent: '#38bdf8', bg: '#090914' };
    return { col: '#38bdf8', accent: '#9cb8d1', bg: '#050c15' };
  }

  function forStrategy(id, branchId) {
    const bKey = inferBranchKey(id, branchId);
    const key = resolveStrategyInnerKey(id, bKey);
    const { col, bg } = strategyColorOf(bKey);
    const inner = STRATEGY_INNER[key] || STRATEGY_INNER.detect;
    return `<svg viewBox="0 0 44 44" class="strat-svg" aria-hidden="true"><rect x="2.5" y="2.5" width="39" height="39" rx="1.5" fill="${bg}" stroke="${col}" stroke-opacity="0.34" stroke-width="1"/><path d="M2.5 7.5V2.5H7.5M36.5 2.5H41.5V7.5M2.5 36.5V41.5H7.5M36.5 41.5H41.5V36.5" fill="none" stroke="${col}" stroke-opacity="0.7" stroke-width="1"/>${inner}</svg>`;
  }

  function forStrategyScene(id, branchId, active) {
    const bKey = inferBranchKey(id, branchId);
    const key = resolveStrategyInnerKey(id, bKey);
    const inner = STRATEGY_INNER[key] || STRATEGY_INNER.detect;
    const { col, accent, bg } = strategyColorOf(bKey);
    const uid = String(id || bKey || 'x').replace(/[^a-zA-Z0-9_-]/g, '_');
    const stText = active ? 'ACTIVE · 运行中' : 'STANDBY · 待命';
    const stCol = active ? '#2dd4bf' : '#7fa6c4';
    const activeBars = active ? 8 : 3;

    let bars = '';
    for (let i = 0; i < 8; i += 1) {
      const lit = i < activeBars;
      bars += `<rect x="${213 + i * 11.4}" y="39" width="8.5" height="10" fill="${lit ? (active ? '#10b981' : '#d97706') : 'rgba(148,163,184,0.14)'}"/>`;
    }

    let diagram = '';
    if (bKey === 'detect') {
      diagram = `
        <circle cx="136" cy="32" r="20" fill="none" stroke="${col}" stroke-opacity="0.22" stroke-width="1"/>
        <circle cx="136" cy="32" r="10" fill="none" stroke="${col}" stroke-opacity="0.32" stroke-width="1"/>
        <line x1="114" y1="32" x2="158" y2="32" stroke="${col}" stroke-opacity="0.2" stroke-width="0.8"/>
        <line x1="136" y1="10" x2="136" y2="54" stroke="${col}" stroke-opacity="0.2" stroke-width="0.8"/>
        <g transform="translate(136,32)"><g class="art-spin"><path d="M0 0 L17 -10 A20 20 0 0 1 20 0 Z" fill="${col}" fill-opacity="0.16"/><line x1="0" y1="0" x2="17" y2="-10" stroke="${col}" stroke-width="1.25"/></g></g>
        <rect class="art-pulse" x="125" y="23" width="3" height="3" fill="#d97706"/>
        <rect class="art-pulse" x="145" y="38" width="3" height="3" fill="#2dd4bf"/>
      `;
    } else if (bKey === 'contain' || bKey === 'armed') {
      diagram = `
        <path class="art-flow" d="M82 18 H128" stroke="#9cb8d1" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4 3"/>
        <path class="art-flow" d="M82 32 H128" stroke="${col}" stroke-width="1.3" stroke-dasharray="4 3"/>
        <path class="art-flow" d="M82 46 H128" stroke="#9cb8d1" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4 3"/>
        <path d="M148 13 L167 19 V34 C167 44 158 50 148 53 C138 50 129 44 129 34 V19 Z" fill="rgba(217,119,6,0.08)" stroke="${col}" stroke-width="1.3"/>
        <path d="M148 23 V41 M140 32 H156" stroke="#cbd5e1" stroke-width="1.2"/>
      `;
    } else if (bKey === 'medical') {
      diagram = `
        <path d="M82 36 H100 L108 18 L117 48 L126 25 L133 36 H180" fill="none" stroke="${col}" stroke-opacity="0.28" stroke-width="1.4"/>
        <path class="art-glow" d="M82 36 H100 L108 18 L117 48 L126 25 L133 36 H180" fill="none" stroke="${col}" stroke-width="1.6"/>
        <rect x="188" y="34" width="4" height="14" fill="#2dd4bf" opacity="0.45"/>
        <rect x="195" y="24" width="4" height="24" fill="#2dd4bf" opacity="0.82"/>
      `;
    } else if (bKey === 'vaccine') {
      diagram = `
        <path d="M88 21 Q110 43 132 21 T176 21" fill="none" stroke="#2dd4bf" stroke-width="1.35"/>
        <path d="M88 43 Q110 21 132 43 T176 43" fill="none" stroke="#38bdf8" stroke-width="1.35"/>
        <line x1="110" y1="25" x2="110" y2="39" stroke="#9cb8d1" stroke-opacity="0.65" stroke-width="1"/>
        <line x1="154" y1="25" x2="154" y2="39" stroke="#9cb8d1" stroke-opacity="0.65" stroke-width="1"/>
      `;
    } else {
      diagram = `
        <rect x="111" y="29" width="6" height="6" fill="${col}"/>
        <circle class="art-pulse" cx="114" cy="32" r="12" fill="none" stroke="${col}" stroke-width="1.1"/>
        <circle cx="114" cy="32" r="20" fill="none" stroke="${col}" stroke-opacity="0.3" stroke-dasharray="3 3" stroke-width="1"/>
        <path class="art-flow" d="M136 32 H188" stroke="${accent}" stroke-width="1.3" stroke-dasharray="4 3"/>
        <rect x="185" y="29" width="6" height="6" fill="none" stroke="${accent}" stroke-width="1.2"/>
      `;
    }

    return `
      <div class="strat-scene${active ? ' is-active' : ''}">
        <svg viewBox="0 0 320 64" preserveAspectRatio="xMidYMid meet" class="strat-scene-svg" aria-hidden="true">
          <defs>
            <pattern id="scGrid_${uid}" width="16" height="16" patternUnits="userSpaceOnUse">
              <path d="M16 0H0v16" fill="none" stroke="rgba(100,152,194,0.08)" stroke-width="1"/>
            </pattern>
          </defs>
          <rect width="320" height="64" rx="2" fill="#040b12"/>
          <rect width="320" height="64" rx="2" fill="url(#scGrid_${uid})"/>
          <g transform="translate(14,10)">
            <rect x="2" y="2" width="40" height="40" rx="1.5" fill="${bg}" stroke="${col}" stroke-opacity="0.45"/>
            ${inner}
          </g>
          ${diagram}
          <rect x="208" y="13" width="100" height="19" rx="1.5" fill="rgba(5,12,20,0.94)" stroke="${stCol}" stroke-opacity="0.48"/>
          <rect x="214" y="20" width="5" height="5" fill="${stCol}"/>
          <text x="263" y="25.5" text-anchor="middle" fill="${stCol}" font-size="8.8" font-weight="700" letter-spacing="0.03em">${stText}</text>
          <rect x="208" y="36" width="100" height="16" rx="1.5" fill="rgba(10,20,32,0.75)" stroke="rgba(100,152,194,0.18)"/>
          ${bars}
        </svg>
      </div>
    `;
  }

  const PLAGUE_THEME = {
    V:  { code: 'V',  art: 'plague-V',  tone: 'cyan',    tag: 'VIRAL CAPSID · 病毒株', sub: '高变异包膜 · 抗药漂移监测' },
    B:  { code: 'B',  art: 'plague-B',  tone: 'amber',   tag: 'BACILLUS · 细菌株', sub: '质粒耐药谱系 · 抗生素防线' },
    F:  { code: 'F',  art: 'plague-F',  tone: 'lime',    tag: 'SPORE AEROSOL · 真菌株', sub: '气溶胶沉降 · 孢子残留清消' },
    Pn: { code: 'Pn', art: 'plague-Pn', tone: 'slate',   tag: 'PRION LATTICE · 朊毒体', sub: '隐性神经潜伏池 · 突触静默' },
    Z:  { code: 'Z',  art: 'plague-Z',  tone: 'orange',  tag: 'NECROTIC HORDE · 丧尸型', sub: '城防戒严封锁 · 尸潮武装压制' },
    D:  { code: 'D',  art: 'plague-D',  tone: 'violet',  tag: 'RETRO-DRIFT · 逆分化型', sub: '逆向分裂畸变 · 低温样本锁相' },
    T:  { code: 'T',  art: 'plague-T',  tone: 'indigo',  tag: 'CHRONO-DESYNC · 时序畸变', sub: '时间感知错位 · 双相位时序校准' },
    N:  { code: 'N',  art: 'plague-N',  tone: 'cyan',    tag: 'NANITE SWARM · 失控纳米', sub: '协议覆写竞赛 · 终止母密钥破译' },
    Bl: { code: 'Bl', art: 'plague-Bl', tone: 'crimson', tag: 'PROGENITOR · 血族', sub: '静默暗影领地 · 光敏破防围猎' },
    G:  { code: 'G',  art: 'plague-G',  tone: 'emerald', tag: 'VERDANT SPORE · 绿蚀型', sub: '根系廊道蔓延 · 隔离清烧防线' },
    R1: { code: 'R1', art: 'plague-R1', tone: 'gold',    tag: 'COGNITIVE BLIND · 灵长觉醒', sub: '检测盲区隐匿 · 三阶段外交博弈' },
    R2: { code: 'R2', art: 'plague-R2', tone: 'cyan',    tag: 'PELAGIC SONAR · 海洋崛起', sub: '远洋声呐预警 · 海运封锁博弈' },
    unknown: { code: '??', art: 'brief-known', tone: 'slate', tag: 'UNKNOWN AGENT · 待复核', sub: '生物安全三级隔离 · 样本光谱解析中' },
  };

  function escSvg(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function dossierVector(key) {
    const signal = key === 'event-comms';
    const threat = key === 'brief-danger' || key === 'event-lockdown' || key.startsWith('plague-');
    if (signal) {
      return '<path d="M298 126v-20m-18 2a30 30 0 0 1 36 0m-49-13a46 46 0 0 1 62 0m-76-13a64 64 0 0 1 90 0"/>';
    }
    if (threat) {
      return '<path d="m300 49 53 29v61l-53 29-53-29V78z"/><path d="m274 125 26-48 26 48zM300 94v16m0 6v2"/>';
    }
    return '<path d="M286 66h28v28h28v28h-28v28h-28v-28h-28V94h28z"/>';
  }

  function renderVectorDossier(opts) {
    const key = String(opts.art || 'brief-news');
    const tone = opts.tone || 'cyan';
    const tag = escSvg(opts.tag || 'TACTICAL DOSSIER');
    const sub = escSvg(opts.sub || '');
    const rightCode = escSvg(opts.rightCode || 'C4ISR');
    const rightVal = escSvg(opts.rightVal || 'LIVE');
    const fxClass = opts.fx ? ` fx-${opts.fx}` : '';
    return `
      <figure class="dossier-plate tone-${tone}${fxClass}">
        <svg class="dossier-img" viewBox="0 0 380 180" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
          <g fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.5">
            <path d="M0 143h179l46-37h29M0 150h195l40-29h12M181 0l66 58h68l65-37M222 180l48-28h110"/>
            <circle cx="300" cy="110" r="70" stroke-dasharray="2 6"/>
            ${dossierVector(key)}
          </g>
        </svg>
        <div class="dossier-scan" aria-hidden="true"></div>
        <figcaption class="dossier-overlay">
          <div class="dossier-meta">
            <span class="dossier-code">${rightCode}</span>
            <span class="dossier-val">${rightVal}</span>
          </div>
          <div class="dossier-titles">
            <strong>${tag}</strong>
            <span>${sub}</span>
          </div>
        </figcaption>
      </figure>`;
  }

  function forPlagueDossier(code, overrides) {
    const spec = PLAGUE_THEME[code] || PLAGUE_THEME.unknown;
    const o = overrides || {};
    const fxMap = { N: 'scan', T: 'sweep', Bl: 'pulse', G: 'pulse', D: 'scan' };
    return renderVectorDossier({
      art: o.art || spec.art,
      tone: o.tone || spec.tone,
      tag: o.tag || spec.tag,
      sub: o.sub || spec.sub,
      rightCode: o.rightCode || ('TYPE · ' + spec.code),
      rightVal: o.rightVal || 'CONFIRMED',
      fx: o.fx || fxMap[code] || '',
    });
  }

  function forBriefingArt(item, state) {
    const kind = item?.kind || 'info';
    const code = state?.pathogenConfirmed ? (state?.plague?.code || 'unknown') : 'unknown';
    const weekTag = `W${item?.week ?? state?.week ?? 0}`;
    if (kind === 'confirmed' || String(item?.key || '').startsWith('confirmed-')) {
      return forPlagueDossier(code, {
        rightCode: 'PATHOGEN ID · ' + (state?.plague?.code || '??'),
        rightVal: weekTag,
        sub: state?.plague?.name ? `已确认为【${state.plague.name}】` : undefined,
      });
    }
    if (kind === 'vaccine' && code === 'N') {
      return forPlagueDossier('N', {
        rightCode: 'KILL-SWITCH',
        rightVal: `${Math.round(state?.pm?.killSwitch || 0)}%`,
        tag: '休眠母指令破译完成',
        sub: '长波发射阵列锁定 · 准备全局广播',
      });
    }
    if (kind === 'known') {
      return renderVectorDossier({
        art: 'brief-known',
        tone: 'cyan',
        tag: '病原体初步分离',
        sub: '生物安全三级样本捕获 · 等待全序列复核',
        rightCode: 'ISOLATION',
        rightVal: weekTag,
      });
    }
    if (kind === 'analysis') {
      const pct = Math.round(state?.analysis || 0);
      return renderVectorDossier({
        art: 'brief-analysis',
        tone: 'cyan',
        tag: pct >= 100 ? '全基因组序列锁定' : '基因序列解码阶段',
        sub: `当前解析度 ${pct}% · ${pct >= 100 ? '数据完整' : '疫苗研发前置已解锁'}`,
        rightCode: 'SEQUENCING',
        rightVal: `${pct}%`,
        fx: 'scan',
      });
    }
    if (kind === 'vaccine') {
      const resPct = Math.round(state?.research || 0);
      const mfgPct = Math.round(state?.manufacturing || 0);
      return renderVectorDossier({
        art: 'brief-vaccine',
        tone: 'emerald',
        tag: state?.deployed ? '全球免疫接种投放' : '疫苗研发与产能管线',
        sub: `研发 ${resPct}% · 产能 ${mfgPct}%`,
        rightCode: 'VAX PIPELINE',
        rightVal: state?.deployed ? 'ACTIVE' : `${resPct}%`,
      });
    }
    if (kind === 'danger') {
      return renderVectorDossier({
        art: 'brief-danger',
        tone: 'crimson',
        tag: '高危防御警报',
        sub: '前线告警触发 · 需立即调度行动组或清剿防线',
        rightCode: 'BREACH ALERT',
        rightVal: weekTag,
        fx: 'pulse',
      });
    }
    return renderVectorDossier({
      art: 'brief-news',
      tone: 'amber',
      tag: '战情电讯 · 优先级播报',
      sub: '全球应急中心截获高优先级前线与舆情信号',
      rightCode: 'DISPATCH',
      rightVal: weekTag,
    });
  }

  function forEventArt(pending, state) {
    const item = pending?.item || {};
    const txt = `${item.title || ''} ${item.text || ''}`;
    const isDilemma = pending?.kind === 'dilemma';
    const weekTag = `W${state?.week ?? 0}`;
    if (item.plague && PLAGUE_THEME[item.plague]) {
      return forPlagueDossier(item.plague, {
        rightCode: isDilemma ? 'DILEMMA · 抉择' : 'EVENT · 态势',
        rightVal: weekTag,
      });
    }
    if (/封锁|隔离|宵禁|停航|口岸|封城|航运|港口/.test(txt)) {
      return renderVectorDossier({
        art: 'event-lockdown',
        tone: 'amber',
        tag: isDilemma ? '封控与秩序抉择' : '交通封锁态势',
        sub: '区域通行与口岸管制 · 社会抵触与经济评估',
        rightCode: isDilemma ? 'DILEMMA' : 'LOCKDOWN',
        rightVal: weekTag,
      });
    }
    if (/媒体|舆论|谣言|公开|隐瞒|播报|恐慌|抗议|通讯|广播/.test(txt)) {
      return renderVectorDossier({
        art: 'event-comms',
        tone: 'cyan',
        tag: isDilemma ? '信息披露困境' : '舆情波频监测',
        sub: '公众信任度、信息透明度与社会稳定权衡',
        rightCode: isDilemma ? 'DILEMMA' : 'COMMS',
        rightVal: weekTag,
      });
    }
    if (/医疗|医院|重症|特效|药品|救援|样本|试验|疫苗|病房|临床/.test(txt)) {
      return renderVectorDossier({
        art: 'event-medical',
        tone: 'emerald',
        tag: isDilemma ? '临床伦理抉择' : '医疗与科研态势',
        sub: '重症床位分配与一线临床伦理裁决',
        rightCode: isDilemma ? 'DILEMMA' : 'MEDICAL',
        rightVal: weekTag,
      });
    }
    return renderVectorDossier({
      art: isDilemma ? 'brief-news' : 'brief-danger',
      tone: isDilemma ? 'amber' : 'crimson',
      tag: isDilemma ? '高层指挥抉择' : '全球突发危机',
      sub: '即时代价与延迟战略后果评估',
      rightCode: isDilemma ? 'DILEMMA' : 'INCIDENT',
      rightVal: weekTag,
      fx: isDilemma ? '' : 'pulse',
    });
  }

  function forEndArt(outcome, state) {
    const win = outcome?.result === 'win';
    const code = state?.pathogenConfirmed ? state?.plague?.code : null;
    if (win) {
      if (outcome?.route === 'killswitch' || outcome?.route === 'eradication' || outcome?.route === 'diplomacy') {
        if (code && PLAGUE_THEME[code]) {
          return forPlagueDossier(code, {
            rightCode: 'OPERATION CLOSED',
            rightVal: `GRADE ${outcome?.grade || 'A'}`,
            sub: `第 ${state?.week ?? 0} 周危机解除 · 零号协议归档`,
          });
        }
      }
      return renderVectorDossier({
        art: 'brief-vaccine',
        tone: 'emerald',
        tag: '零号协议行动完成',
        sub: `第 ${state?.week ?? 0} 周 · 全球公共卫生秩序恢复`,
        rightCode: 'VICTORY',
        rightVal: `GRADE ${outcome?.grade || 'A'}`,
      });
    }
    return renderVectorDossier({
      art: (code && PLAGUE_THEME[code]) ? PLAGUE_THEME[code].art : 'brief-danger',
      tone: 'crimson',
      tag: '全球指挥链中断',
      sub: `第 ${state?.week ?? 0} 周 · 零号协议失效归档`,
      rightCode: 'DEFEAT',
      rightVal: `W${state?.week ?? 0}`,
      fx: 'pulse',
    });
  }

  root.HeijinIcons = {
    SVG,
    get,
    forHqTalent,
    forDifficulty,
    forMember,
    forBriefingKind,
    mapBadgePath,
    forStrategy,
    forStrategyScene,
    forPlagueDossier,
    forBriefingArt,
    forEventArt,
    forEndArt,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
