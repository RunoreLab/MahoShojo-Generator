/**
 * map-view.js — 高精度分形世界地图交互与信息可视化层（v2.1）
 * 升级：敌情出生雷达环、意图预告/行进发光箭头弧线、目标城锁敌警报环、可点击悬浮情报卡、城市微状态条与悬浮对比卡。
 */
(function (root) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const { esc, fmtPct } = root.HeijinDom;
  let mapData = null;
  let initialized = false;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let mode = 'infection';
  let callbacks = {};
  let latestState = null;
  let dragSession = null;
  let coachTarget = null;

  function clientToSvg(clientX, clientY) {
    const svg = document.getElementById('mapSvg');
    if (!svg) return { x: 600, y: 360 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 600, y: 360 };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const res = pt.matrixTransform(ctm.inverse());
    return { x: res.x, y: res.y };
  }

  function showMemberTooltip(member, city, clientX, clientY, pointerType) {
    if (pointerType === 'touch') return;
    const tip = document.getElementById('mapTooltip');
    if (!tip || !latestState) return;
    const stage = document.getElementById('stage');
    const sr = stage.getBoundingClientRect();
    const isField = String(member.role || '').includes('实地') || member.assignment === 'city';
    const assignZh = member.assignment === 'lab'
      ? `实验室科研 · ${city?.name || ''}`
      : (member.assignment === 'city'
        ? (city && !city.known ? `正在侦察 ${city.sectorCode}（本周推进中）` : `实地驻防 · ${city?.name || ''}`)
        : '总部待命');
    tip.innerHTML = `
      <h4>${esc(member.name)} <span class="txt-cyan">${esc(member.role)}</span></h4>
      <div class="tt-row"><span>当前岗位</span><b>${esc(assignZh)}</b></div>
      <div class="tt-row"><span>天赋</span><b>${esc((member.talents || []).join(' · ') || '常规特勤')}</b></div>
      <div class="tt-row"><span>操作提示</span><b>${isField ? '按住直接拖到地图任意城市/灰区' : '可按住拖往目标城市或实验室'}</b></div>
    `;
    const left = Math.min(sr.width - 260, Math.max(12, clientX - sr.left + 16));
    const top = Math.min(sr.height - 130, Math.max(12, clientY - sr.top + 14));
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tip.hidden = false;
  }

  function elSvg(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    return el;
  }

  function quadPoint(ax, ay, mx, my, bx, by, t) {
    const u = 1 - t;
    return [u * u * ax + 2 * u * t * mx + t * t * bx, u * u * ay + 2 * u * t * my + t * t * by];
  }

  function heatColor(t) {
    const x = Math.max(0, Math.min(1, t));
    if (x <= 0.02) return 'rgba(26, 76, 114, 0.24)';
    if (x < 0.45) {
      const k = x / 0.45;
      const r = Math.round(28 + k * 212);
      const g = Math.round(92 + k * 66);
      const b = Math.round(138 - k * 116);
      return `rgba(${r},${g},${b},${(0.28 + k * 0.24).toFixed(2)})`;
    }
    const k = (x - 0.45) / 0.55;
    const r = Math.round(240 + k * 10);
    const g = Math.round(158 - k * 112);
    const b = Math.round(22 + k * 28);
    return `rgba(${r},${g},${b},${(0.52 + k * 0.26).toFixed(2)})`;
  }

  function regionFill(state, city) {
    if (city.destroyed) return 'rgba(12, 10, 14, 0.85)';
    if (!city.known) return 'rgba(7, 17, 29, 0.62)';
    if (city.lost) return 'rgba(185, 28, 28, 0.72)';

    if (mode === 'medical') {
      const load = city.hospitalLoad || 0;
      if (load <= 0.4) return 'rgba(16, 185, 129, 0.26)';
      if (load <= 1.0) return 'rgba(56, 189, 248, 0.34)';
      return heatColor(Math.min(1, 0.45 + (load - 1) * 0.5));
    }
    if (mode === 'risk') {
      const risk = Math.min(1, city.panic * 0.5 + city.nonCompliance * 0.5 + (city.supplyShortage || 0) * 0.12);
      return heatColor(risk);
    }
    if (mode === 'special') {
      if (!state.pathogenConfirmed) return 'rgba(26, 76, 114, 0.22)';
      const code = state.plague.code;
      if (code === 'F') return `rgba(132, 204, 22, ${(0.14 + (city.spore || 0) / 140).toFixed(2)})`;
      if (code === 'G') return `rgba(16, 185, 129, ${(0.14 + (city.overgrowth || 0) / 130).toFixed(2)})`;
      if (code === 'N') return `rgba(34, 211, 238, ${(0.14 + (city.hijack || 0) / 120).toFixed(2)})`;
      if (code === 'Z') return `rgba(220, 38, 38, ${(0.12 + (city.zombieDensity || 0) / 125).toFixed(2)})`;
      if (code === 'R1') return `rgba(234, 179, 8, ${(0.12 + (city.primateColony || 0) / 130).toFixed(2)})`;
      if (code === 'R2') return city.coastal ? `rgba(14, 165, 233, ${(0.14 + (city.marinePod || 0) / 125).toFixed(2)})` : 'rgba(26, 76, 114, 0.16)';
      if (code === 'Bl') {
        if (city.audited && (city.shadow || 0) >= 20) return `rgba(190, 18, 60, ${(0.24 + city.shadow / 140).toFixed(2)})`;
        return 'rgba(26, 76, 114, 0.22)';
      }
      if (code === 'Pn') return `rgba(168, 85, 247, ${(0.15 + Math.min(0.7, (city.latent || 0) * 14)).toFixed(2)})`;
    }

    const inf = state.plague.code === 'Bl' || state.plague.code === 'T' ? (city.reportedInfected ?? city.infected) : city.infected;
    if (city.vaccinated >= 0.85 && inf < 0.01) return 'rgba(16, 185, 129, 0.34)';
    const sev = Math.min(1, Math.pow(inf * 6, 0.55) + city.dead * 1.4);
    return heatColor(sev);
  }

  function showTooltip(cityId, clientX, clientY, pointerType) {
    if (pointerType === 'touch') return;
    const tip = document.getElementById('mapTooltip');
    if (!tip || !latestState) return;
    const c = (latestState.cities || []).find((x) => x.id === cityId);
    if (!c) { tip.hidden = true; return; }
    const stage = document.getElementById('stage');
    const sr = stage.getBoundingClientRect();

    if (!c.known) {
      const scouting = (latestState.team || []).some((m) => m.alive && m.assignment === 'city' && m.city === c.id);
      const inc = (latestState.special?.hostiles || []).find((h) => (h.status === 'transit' ? h.target : h.plannedTarget) === c.id || h.city === c.id);
      tip.innerHTML = `
        <h4>${esc(c.sectorCode)} · 未勘探 <span>${esc(c.climate)}</span></h4>
        <div class="tt-row"><span>状态</span><b>${scouting ? '实地组勘探中' : '需拖入实地组侦察'}</b></div>
        ${inc ? `<div class="tt-row"><span class="txt-crimson">⚠ 敌情动向</span><b class="txt-crimson">${esc(inc.name)} (威胁${inc.threat})</b></div>` : ''}
      `;
    } else {
      const dispInf = (latestState.plague.code === 'Bl' || latestState.plague.code === 'T') ? (c.reportedInfected ?? c.infected) : c.infected;
      const defPow = root.HeijinSpecial ? root.HeijinSpecial.defensePowerOf(latestState, c) : (c.defense || 0);
      let extra = '';
      if (latestState.plague.code === 'F' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>孢子残留</span><b>${Math.round(c.spore || 0)}%</b></div>`;
      else if (latestState.plague.code === 'G' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>绿蚀置换</span><b>${Math.round(c.overgrowth || 0)}%</b></div>`;
      else if (latestState.plague.code === 'N' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>硬件劫持</span><b>${Math.round(c.hijack || 0)}%</b></div>`;
      else if (latestState.plague.code === 'Bl' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>暗影审计</span><b>${c.audited ? Math.round(c.shadow || 0) + '%' : '未审计'}</b></div>`;
      else if (latestState.plague.code === 'Z' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>游荡尸群</span><b>${Math.round(c.zombieDensity || 0)}%</b></div>`;
      else if (latestState.plague.code === 'R1' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>觉醒猿群 / 盲区</span><b>${Math.round(c.primateColony || 0)}% · ${(c.testingGap || 0).toFixed(1)}级</b></div>`;
      else if (latestState.plague.code === 'R2' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>觉醒鲸群 / 短缺</span><b>${c.coastal ? Math.round(c.marinePod || 0) + '%' : '内陆'} · ${(c.supplyShortage || 0).toFixed(1)}级</b></div>`;
      else if (latestState.plague.code === 'T' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>遥测滞后</span><b>${Math.round(c.telemetryLag || 0)} 周</b></div>`;
      else if (latestState.plague.code === 'D' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>都市对抗</span><b>${(c.rivalry || 0).toFixed(1)} 级</b></div>`;
      else if (latestState.plague.code === 'Pn' && latestState.pathogenConfirmed) extra = `<div class="tt-row"><span>隐性潜伏</span><b>${((c.latent || 0) * 100).toFixed(2)}%</b></div>`;
      else extra = `<div class="tt-row"><span>公众恐慌</span><b>${Math.round((c.panic || 0) * 100)}%</b></div>`;

      const incoming = (latestState.special?.hostiles || []).find((h) => (h.status === 'transit' ? h.target : h.plannedTarget) === c.id);
      const incHtml = incoming ? `<div class="tt-row"><span class="txt-crimson">⚠ 敌情指向</span><b class="txt-crimson">${esc(incoming.name)} (威胁${incoming.threat})</b></div>` : '';
      tip.innerHTML = `
        <h4>${esc(c.name)} <span class="txt-cyan">${esc(c.sectorCode)}</span></h4>
        <div class="tt-row"><span>感染 / 接种</span><b>${fmtPct(dispInf)} · ${Math.round(c.vaccinated * 100)}%</b></div>
        <div class="tt-row"><span>医疗负荷</span><b>${(c.hospitalLoad || 0).toFixed(2)}×</b></div>
        ${(latestState.pathogenConfirmed || defPow > 0) ? `<div class="tt-row"><span>城防战力</span><b>${defPow} 级</b></div>` : ''}
        ${extra}
        ${incHtml}
      `;
    }

    const left = Math.min(sr.width - 240, Math.max(12, clientX - sr.left + 16));
    const top = Math.min(sr.height - 130, Math.max(12, clientY - sr.top + 14));
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tip.hidden = false;
  }

  function hideTooltip() {
    const tip = document.getElementById('mapTooltip');
    if (tip) tip.hidden = true;
  }

  const MIN_ZOOM = 0.85;
  const MAX_ZOOM = 3.2;

  function clampView() {
    const baseW = mapData?.width || 1200;
    const baseH = mapData?.height || 720;
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    const vw = baseW / zoom;
    const vh = baseH / zoom;
    const maxPanX = Math.max(120, Math.abs(baseW - vw) / 2 + 120);
    const maxPanY = Math.max(80, Math.abs(baseH - vh) / 2 + 80);
    panX = Math.max(-maxPanX, Math.min(maxPanX, panX));
    panY = Math.max(-maxPanY, Math.min(maxPanY, panY));
    return { baseW, baseH, vw, vh };
  }

  function applyTransform() {
    const svg = document.getElementById('mapSvg');
    const vp = document.getElementById('mapViewport');
    if (vp && vp.style.transform) vp.style.transform = '';
    if (svg && mapData) {
      const { baseW, baseH, vw, vh } = clampView();
      const vx = (baseW - vw) / 2 - panX;
      const vy = (baseH - vh) / 2 - panY;
      svg.setAttribute('viewBox', `${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}`);
    }
    const lbl = document.getElementById('zoomLabel');
    if (lbl) lbl.textContent = Math.round(zoom * 100) + '%';
  }

  function zoomAtClientPoint(nextZoom, clientX, clientY) {
    const clampedNext = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    if (Math.abs(clampedNext - zoom) < 1e-4) return;
    const svg = document.getElementById('mapSvg');
    if (svg && mapData && Number.isFinite(clientX) && Number.isFinite(clientY)) {
      const before = clientToSvg(clientX, clientY);
      const baseW = mapData.width || 1200;
      const baseH = mapData.height || 720;
      const ratio = zoom / clampedNext;
      const oldCx = baseW / 2 - panX;
      const oldCy = baseH / 2 - panY;
      const newCx = before.x + (oldCx - before.x) * ratio;
      const newCy = before.y + (oldCy - before.y) * ratio;
      zoom = clampedNext;
      panX = baseW / 2 - newCx;
      panY = baseH / 2 - newCy;
    } else {
      zoom = clampedNext;
    }
    applyTransform();
  }

  function init(mData, cbs) {
    mapData = mData;
    callbacks = cbs || {};
    const svg = document.getElementById('mapSvg');
    if (!svg || !mapData) return;

    svg.innerHTML = '';
    svg.setAttribute('text-rendering', 'geometricPrecision');
    svg.setAttribute('shape-rendering', 'geometricPrecision');
    const defs = elSvg('defs');
    defs.innerHTML = `
      <radialGradient id="oceanBg" cx="50%" cy="46%" r="68%">
        <stop offset="0%" stop-color="#0d253a"/><stop offset="58%" stop-color="#071625"/><stop offset="100%" stop-color="#020911"/>
      </radialGradient>
      <marker id="arrowAmber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24"/>
      </marker>
      <marker id="arrowRed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="#ff4d45"/>
      </marker>
    `;
    svg.appendChild(defs);

    svg.appendChild(elSvg('rect', { width: mapData.width, height: mapData.height, fill: 'url(#oceanBg)' }));
    const gridG = elSvg('g', { stroke: '#214d69', 'stroke-width': '0.6', 'stroke-dasharray': '2 8', opacity: '0.32' });
    [120, 240, 360, 480, 600].forEach((y) => gridG.appendChild(elSvg('line', { x1: 0, y1: y, x2: mapData.width, y2: y })));
    [150, 300, 450, 600, 750, 900, 1050].forEach((x) => gridG.appendChild(elSvg('line', { x1: x, y1: 0, x2: x, y2: mapData.height })));
    svg.appendChild(gridG);

    const regionsG = elSvg('g', { id: 'svgRegions' });
    for (const r of mapData.cities) {
      const offsets = [[-42, -26], [40, -26], [51, -12], [42, 28], [-40, 28], [-51, 12]];
      const points = offsets.map(([dx, dy]) => `${r.x + dx},${r.y + dy}`).join(' ');
      const p = elSvg('polygon', {
        points, class: 'map-region', 'data-city': r.id,
        fill: 'rgba(20,52,80,0.2)', stroke: '#6fc8ee', 'stroke-opacity': '0.42', 'stroke-width': '0.85',
      });
      p.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (callbacks.onSelectCity) callbacks.onSelectCity(r.id);
      });
      p.addEventListener('pointermove', (ev) => showTooltip(r.id, ev.clientX, ev.clientY, ev.pointerType));
      p.addEventListener('pointerleave', hideTooltip);
      p.addEventListener('dragover', (ev) => { ev.preventDefault(); p.classList.add('drop-hover'); });
      p.addEventListener('dragleave', () => p.classList.remove('drop-hover'));
      p.addEventListener('drop', (ev) => {
        ev.preventDefault();
        p.classList.remove('drop-hover');
        const memberId = ev.dataTransfer?.getData('text/plain');
        if (memberId && callbacks.onDropMember) callbacks.onDropMember(memberId, r.id);
      });
      regionsG.appendChild(p);
    }
    svg.appendChild(regionsG);

    svg.appendChild(elSvg('g', { id: 'svgRoutes', 'pointer-events': 'none' }));
    svg.appendChild(elSvg('g', { id: 'svgPins' }));
    // 敌情图层置于城市标签之上，人员可拖动图标与拖拽引导层置顶以确保全时可抓取！
    svg.appendChild(elSvg('g', { id: 'svgHostiles' }));
    svg.appendChild(elSvg('g', { id: 'svgTokens' }));
    svg.appendChild(elSvg('g', { id: 'svgDrag', 'pointer-events': 'none' }));
    svg.appendChild(elSvg('g', { id: 'svgCoach', 'pointer-events': 'none' }));
    if (!initialized) {
      bindPanZoom();
      bindTokenDrag();
      initialized = true;
    }
    applyTransform();
  }

  function svgUnitsPerPx() {
    const svg = document.getElementById('mapSvg');
    if (!svg || !mapData) return 1;
    const rect = svg.getBoundingClientRect();
    const { vw, vh } = clampView();
    return Math.max(vw / Math.max(1, rect.width), vh / Math.max(1, rect.height));
  }

  function bindPanZoom() {
    const wrap = document.getElementById('worldMap');
    if (!wrap) return;
    const activePointers = new Map();
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    let pinchLastDist = 0;
    let pinchLastMid = null;

    wrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.map-op-token')) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePointers.size === 2) {
        dragging = false;
        const pts = [...activePointers.values()];
        pinchLastDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        pinchLastMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        hideTooltip();
        return;
      }
      if (e.target.closest('.city-pin') || e.target.closest('.enemy-callout')) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY; ox = panX; oy = panY;
      wrap.classList.add('panning');
      hideTooltip();
    });

    window.addEventListener('pointermove', (e) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (activePointers.size === 2) {
        const pts = [...activePointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        if (pinchLastDist > 12 && dist > 12) {
          const factor = dist / pinchLastDist;
          if (Math.abs(factor - 1) > 0.005) {
            zoomAtClientPoint(zoom * factor, mid.x, mid.y);
          }
        }
        if (pinchLastMid) {
          const scale = svgUnitsPerPx();
          panX += (mid.x - pinchLastMid.x) * scale;
          panY += (mid.y - pinchLastMid.y) * scale;
          applyTransform();
        }
        pinchLastDist = dist;
        pinchLastMid = mid;
        return;
      }
      if (!dragging) return;
      const scale = svgUnitsPerPx();
      panX = ox + (e.clientX - sx) * scale;
      panY = oy + (e.clientY - sy) * scale;
      applyTransform();
    });

    const endPtr = (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) {
        pinchLastDist = 0;
        pinchLastMid = null;
      }
      if (activePointers.size === 0) {
        dragging = false;
        wrap.classList.remove('panning');
      }
    };
    window.addEventListener('pointerup', endPtr);
    window.addEventListener('pointercancel', endPtr);
    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      zoomAtClientPoint(zoom * step, e.clientX, e.clientY);
    }, { passive: false });
  }

  function findDropCity(svgPt, clientX, clientY) {
    if (!latestState) return null;
    const alive = (latestState.cities || []).filter((c) => !c.destroyed);
    let nearest = null;
    let bestD = 54;
    for (const c of alive) {
      const d = Math.hypot(svgPt.x - c.x, svgPt.y - c.y);
      if (d <= bestD) {
        bestD = d;
        nearest = c;
      }
    }
    if (nearest) return nearest;
    const elUnder = document.elementFromPoint(clientX, clientY);
    const region = elUnder?.closest?.('.map-region[data-city], .city-pin[data-city]');
    const cid = region?.getAttribute('data-city');
    return cid ? (alive.find((c) => c.id === cid) || null) : null;
  }

  function renderDragOverlay() {
    const dragG = document.getElementById('svgDrag');
    const regionsG = document.getElementById('svgRegions');
    if (!dragG) return;
    dragG.innerHTML = '';

    if (regionsG) {
      for (const p of regionsG.children) {
        p.classList.toggle('drop-hover', Boolean(dragSession?.active && dragSession.targetCityId && p.getAttribute('data-city') === dragSession.targetCityId));
      }
    }

    if (!dragSession || !dragSession.active) return;

    const { member, originX, originY, curSvg, targetCityId, dropRecall } = dragSession;
    const targetCity = targetCityId ? (latestState?.cities || []).find((c) => c.id === targetCityId) : null;
    const endX = targetCity ? targetCity.x : curSvg.x;
    const endY = targetCity ? targetCity.y : curSvg.y;

    // 1. 轨迹引导线
    dragG.appendChild(elSvg('line', {
      x1: originX, y1: originY, x2: endX, y2: endY,
      class: 'op-drag-tether',
      stroke: dropRecall ? '#38bdf8' : (targetCity ? '#22d3ee' : '#f59e0b'),
    }));

    // 2. 总部召回停靠区（当队员当前不在总部时显示）
    if (member.assignment !== 'hq') {
      const rzX = 1045, rzY = 610, rzW = 132, rzH = 34;
      const rz = elSvg('g', { transform: `translate(${rzX}, ${rzY})` });
      rz.appendChild(elSvg('rect', {
        x: -rzW / 2, y: -rzH / 2, width: rzW, height: rzH, rx: 8,
        fill: dropRecall ? 'rgba(14, 116, 144, 0.96)' : 'rgba(10, 26, 44, 0.92)',
        stroke: dropRecall ? '#38bdf8' : '#64748b',
        'stroke-width': dropRecall ? '2' : '1.2',
        'stroke-dasharray': dropRecall ? 'none' : '4 3',
      }));
      const rt = elSvg('text', { y: 4, 'text-anchor': 'middle', fill: '#e0f2fe', 'font-size': '11', 'font-weight': '800' });
      rt.textContent = '⌂ 拖回总部待命';
      rz.appendChild(rt);
      dragG.appendChild(rz);
    }

    // 3. 目标城市落点光环
    if (targetCity) {
      dragG.appendChild(elSvg('circle', {
        cx: targetCity.x, cy: targetCity.y, r: 22,
        class: 'op-drop-ring',
      }));
    }

    // 4. 跟随光标的半透明幽灵徽章 + 即时战情提示牌
    const ghost = elSvg('g', { transform: `translate(${curSvg.x}, ${curSvg.y})` });
    const isField = String(member.role || '').includes('实地') || member.assignment === 'city';
    const badgeW = 66;
    ghost.appendChild(elSvg('rect', {
      x: -badgeW / 2, y: -12, width: badgeW, height: 24, rx: 7,
      fill: isField ? 'rgba(217, 119, 6, 0.95)' : 'rgba(13, 148, 136, 0.95)',
      stroke: '#fff', 'stroke-width': '1.6',
    }));
    const gt = elSvg('text', { y: 4, 'text-anchor': 'middle', fill: '#fff', 'font-size': '11', 'font-weight': '800' });
    gt.textContent = `${isField ? '⊙' : '⚗'} ${member.name}`;
    ghost.appendChild(gt);

    let hintText = '拖至任意城市或未勘探区松开';
    let hintStroke = targetCity || dropRecall ? '#38bdf8' : '#64748b';
    let hintFill = 'rgba(6, 17, 29, 0.95)';
    if (dropRecall) {
      hintText = '松开：调回总部待命';
    } else if (targetCity) {
      const targetLabel = targetCity.known ? targetCity.name : targetCity.sectorCode;
      const isScientist = String(member.role || '').includes('实验');
      const targetHostiles = (latestState?.special?.hostiles || []).filter(
        (h) => (h.status === 'transit' ? h.target : h.plannedTarget) === targetCity.id
      );
      if (member.city === targetCity.id && member.assignment !== 'hq') {
        hintText = `已在 ${targetLabel} 驻守`;
      } else if (isField && targetHostiles.length) {
        const Special = root.HeijinSpecial;
        const curDef = Special ? Special.defensePowerOf(latestState, targetCity) : (targetCity.defense || 0);
        const alreadyField = (latestState?.team || []).some((m) => m.alive && m.assignment === 'city' && m.city === targetCity.id);
        const nextDef = curDef + (alreadyField ? 0 : 1);
        const maxThreat = Math.max(...targetHostiles.map((h) => h.threat || 1));
        if (nextDef >= maxThreat) {
          hintText = `拦截预判：${targetLabel}（防卫${curDef}→${nextDef} ≥ 威胁${maxThreat} · 胜+5点）`;
          hintStroke = '#34d399';
          hintFill = 'rgba(6, 62, 47, 0.96)';
        } else {
          hintText = `增援：${targetLabel}（防卫${curDef}→${nextDef} / 威胁${maxThreat}）`;
          hintStroke = '#fbbf24';
        }
      } else if (isField && targetCity.crisis > 0) {
        hintText = `投入救援：${targetLabel}（${targetCity.clearTeam ? '配合清剿队解除危机' : '增援实地组'}）`;
        hintStroke = '#fb923c';
      } else if (!targetCity.known) {
        hintText = `松开侦察：${targetCity.sectorCode}（${(targetCity.overgrowth || 0) >= 60 ? '2周' : '1周'}解锁 · +4点）`;
      } else if (isScientist && (latestState?.labSites || []).includes(targetCity.id)) {
        hintText = `松开进驻：${targetLabel} 实验室`;
      } else if (isScientist) {
        hintText = `松开调派：${targetLabel}（暂无实验室·作实地支援）`;
      } else {
        hintText = `松开调派：${targetLabel}（+1 城防）`;
      }
    }
    let textW = 0;
    for (const ch of hintText) textW += ch.charCodeAt(0) > 255 ? 10.4 : 5.9;
    const hw = Math.max(132, Math.min(340, Math.round(textW + 22)));
    const hx = Math.max(12 - curSvg.x, Math.min(1188 - hw - curSvg.x, -hw / 2));
    const hy = curSvg.y < 70 ? 22 : -34;
    ghost.appendChild(elSvg('rect', {
      x: hx, y: hy, width: hw, height: 20, rx: 4,
      fill: hintFill, stroke: hintStroke, 'stroke-width': '1.2',
    }));
    const ht = elSvg('text', { x: hx + hw / 2, y: hy + 13.5, 'text-anchor': 'middle', fill: '#e6f2fa', 'font-size': '10', 'font-weight': '700' });
    ht.textContent = hintText;
    ghost.appendChild(ht);

    dragG.appendChild(ghost);
  }

  function bindTokenDrag() {
    window.addEventListener('pointermove', (ev) => {
      if (!dragSession) return;
      const dist = Math.hypot(ev.clientX - dragSession.startClientX, ev.clientY - dragSession.startClientY);
      if (!dragSession.active && dist >= 5) {
        dragSession.active = true;
        hideTooltip();
        document.body.classList.add('op-dragging');
        const origEl = document.querySelector(`.map-op-token[data-member-id="${CSS.escape(dragSession.memberId)}"]`);
        if (origEl) origEl.classList.add('dragging-origin');
      }
      if (!dragSession.active) return;

      const svgPt = clientToSvg(ev.clientX, ev.clientY);
      dragSession.curSvg = svgPt;

      // Hit-test HQ recall zone (1045, 610, 132x34)
      const inRecall = dragSession.member.assignment !== 'hq'
        && Math.abs(svgPt.x - 1045) <= 68
        && Math.abs(svgPt.y - 610) <= 22;
      dragSession.dropRecall = inRecall;

      if (inRecall) {
        dragSession.targetCityId = null;
      } else {
        const dropCity = findDropCity(svgPt, ev.clientX, ev.clientY);
        dragSession.targetCityId = dropCity ? dropCity.id : null;
      }
      renderDragOverlay();
    });

    const finishDrag = () => {
      if (!dragSession) return;
      const sess = dragSession;
      dragSession = null;
      document.body.classList.remove('op-dragging');
      document.querySelectorAll('.map-op-token.dragging-origin').forEach((el) => el.classList.remove('dragging-origin'));
      renderDragOverlay();

      if (!sess.active) {
        if (callbacks.onSelectCity) callbacks.onSelectCity(sess.originCityId);
        return;
      }
      if (sess.dropRecall && callbacks.onRecallMember) {
        callbacks.onRecallMember(sess.memberId);
      } else if (sess.targetCityId && callbacks.onDropMember) {
        callbacks.onDropMember(sess.memberId, sess.targetCityId);
      }
    };

    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  }

  function setZoom(action) {
    if (action === 'in') zoom = Math.min(MAX_ZOOM, zoom + 0.3);
    else if (action === 'out') zoom = Math.max(MIN_ZOOM, zoom - 0.3);
    else { zoom = 1; panX = 0; panY = 0; }
    applyTransform();
  }

  function setMode(m) { mode = m || 'infection'; }

  function render(state, data, selectedCityId) {
    if (!state || !mapData) return;
    latestState = state;
    const regionsG = document.getElementById('svgRegions');
    const routesG = document.getElementById('svgRoutes');
    const hostilesG = document.getElementById('svgHostiles');
    const pinsG = document.getElementById('svgPins');
    const tokensG = document.getElementById('svgTokens');
    if (!regionsG || !routesG || !hostilesG || !pinsG || !tokensG) return;

    const cityById = Object.fromEntries(state.cities.map((c) => [c.id, c]));

    // 1. Regions
    for (const pathEl of regionsG.children) {
      const cid = pathEl.getAttribute('data-city');
      const c = cityById[cid];
      if (!c) continue;
      pathEl.setAttribute('fill', regionFill(state, c));
      pathEl.classList.toggle('selected', cid === selectedCityId);
    }

    // 2. Transport Corridors (Stellaris-style Luminous Connections: spotlight incident links of selectedCityId)
    routesG.innerHTML = '';
    const hasSel = Boolean(selectedCityId);
    for (const conn of data.connections || []) {
      const a = cityById[conn.a], b = cityById[conn.b];
      if (!a || !b || a.destroyed || b.destroyed) continue;
      const closed = (conn.mode === 'air' && (a.toggles.closeAir || b.toggles.closeAir))
        || (conn.mode === 'sea' && (a.toggles.closeSea || b.toggles.closeSea))
        || (conn.mode === 'land' && (a.toggles.closeLand || b.toggles.closeLand))
        || a.routesBlocked || b.routesBlocked;
      const incident = hasSel && (conn.a === selectedCityId || conn.b === selectedCityId);
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      let dPath;
      if (conn.mode === 'air') {
        const bow = Math.min(76, Math.max(26, dist * 0.2));
        dPath = `M${a.x},${a.y} Q${mx.toFixed(1)},${(my - bow).toFixed(1)} ${b.x},${b.y}`;
      } else if (conn.mode === 'sea') {
        const bow = Math.min(68, Math.max(24, dist * 0.18));
        const nx = -dy / dist, ny = dx / dist;
        const sign = ny >= 0 ? 1 : -1;
        dPath = `M${a.x},${a.y} Q${(mx + nx * bow * sign).toFixed(1)},${(my + ny * bow * sign).toFixed(1)} ${b.x},${b.y}`;
      } else {
        dPath = `M${a.x},${a.y} Q${mx.toFixed(1)},${(my - Math.min(14, dist * 0.05)).toFixed(1)} ${b.x},${b.y}`;
      }
      const stroke = closed
        ? (incident ? '#ef4444' : '#475569')
        : (conn.mode === 'air' ? '#f59e0b' : (conn.mode === 'sea' ? '#38bdf8' : '#94a3b8'));
      const strokeOpacity = incident
        ? (closed ? '0.35' : '0.88')
        : (hasSel ? (closed ? '0.06' : '0.14') : (closed ? '0.10' : '0.28'));
      const strokeWidth = incident ? (closed ? '1.3' : '2.0') : (closed ? '0.8' : '1.05');
      routesG.appendChild(elSvg('path', {
        d: dPath,
        'data-incident': incident ? '1' : '0',
        fill: 'none', stroke, 'stroke-opacity': strokeOpacity,
        'stroke-width': strokeWidth,
        'stroke-dasharray': closed && incident ? '3 4' : (conn.mode === 'air' ? '4 5' : (conn.mode === 'sea' ? '2 5' : 'none')),
      }));
      // 开放航线/海运通道上绘制轻量实时航运光点（断航/断海后立刻停止，直观反馈封锁生效！）
      if (!closed && (conn.mode === 'air' || conn.mode === 'sea') && (a.known || b.known)) {
        const dot = elSvg('circle', {
          r: conn.mode === 'air' ? 2.1 : 1.8,
          fill: conn.mode === 'air' ? '#fbbf24' : '#38bdf8',
          opacity: '0.78',
        });
        const anim = elSvg('animateMotion', {
          dur: conn.mode === 'air' ? '7.5s' : '12s',
          repeatCount: 'indefinite',
          path: dPath,
        });
        dot.appendChild(anim);
        routesG.appendChild(dot);
      }
    }

    // 3. City Pins + SVG Facility Icons + Micro Infection/Vaccination Bars
    pinsG.innerHTML = '';
    for (const c of state.cities) {
      if (c.destroyed) continue;
      const g = elSvg('g', {
        class: `city-pin${c.known ? '' : ' unknown'}${c.id === selectedCityId ? ' selected' : ''}`,
        transform: `translate(${c.x},${c.y})`, 'data-city': c.id,
      });
      g.addEventListener('click', (ev) => { ev.stopPropagation(); if (callbacks.onSelectCity) callbacks.onSelectCity(c.id); });
      g.addEventListener('pointermove', (ev) => showTooltip(c.id, ev.clientX, ev.clientY, ev.pointerType));
      g.addEventListener('pointerleave', hideTooltip);

      const inf = (state.plague.code === 'Bl' || state.plague.code === 'T') ? (c.reportedInfected ?? c.infected) : c.infected;
      if (c.known && inf >= 0.008) {
        g.appendChild(elSvg('circle', { r: Math.min(18, 8 + inf * 35), class: 'pulse-ring' }));
      }

      const dotColor = !c.known ? '#64748b' : (c.lost ? '#dc2626' : (inf >= 0.03 ? '#ff5d55' : (inf >= 0.002 ? '#f59e0b' : '#38bdf8')));
      g.appendChild(elSvg('circle', { r: c.hub ? 5.2 : 4.2, fill: dotColor, stroke: '#040c16', 'stroke-width': '1.5' }));

      let iconX = -16;
      const drawBadge = (kind, bg) => {
        const bgR = elSvg('rect', { x: iconX - 7, y: -22, width: 14, height: 14, rx: 3.5, fill: bg, stroke: '#040c16', 'stroke-width': '1' });
        g.appendChild(bgR);
        const pathD = root.HeijinIcons?.mapBadgePath ? root.HeijinIcons.mapBadgePath(kind) : '';
        if (pathD) {
          const ic = elSvg('g', { transform: `translate(${iconX}, -15)` });
          ic.appendChild(elSvg('path', {
            d: pathD,
            fill: 'none',
            stroke: '#f8fafc',
            'stroke-width': '1.3',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          }));
          g.appendChild(ic);
        }
        iconX += 16;
      };
      if (c.id === state.hqCity) drawBadge('hq', '#0284c7');
      if ((state.labSites || []).includes(c.id)) drawBadge('lab', '#0d9488');
      if ((c.specialLevel || 0) > 0) drawBadge('special', '#7c3aed');
      if ((c.defense || 0) > 0) drawBadge('defense', '#d97706');
      if (c.clearTeam) drawBadge('clear', '#dc2626');
      // 瘟疫专属现场异象角标（直观区分 G 绿蚀封路 / N 硬件劫持 / F 孢子库 / T 时序滞后）
      if (c.known && state.pathogenConfirmed) {
        if (state.plague.code === 'G' && c.routesBlocked) drawBadge('green', '#059669');
        else if (state.plague.code === 'N' && (c.hijack || 0) >= 25) drawBadge('nanite', '#0891b2');
        else if (state.plague.code === 'F' && (c.spore || 0) >= 25) drawBadge('spore', '#65a30d');
        else if (state.plague.code === 'T' && (c.telemetryLag || 0) >= 1) drawBadge('chrono', '#0284c7');
      }

      const label = c.known ? c.name : c.sectorCode;
      const w = Math.max(46, label.length * 12 + 14);
      g.appendChild(elSvg('rect', { x: -w / 2, y: 8, width: w, height: c.known ? 21 : 17, rx: 3.5, class: 'city-label-bg' }));
      const txt = elSvg('text', { y: 20, 'text-anchor': 'middle', class: 'city-label-text' });
      txt.textContent = label;
      g.appendChild(txt);

      // 已知城市底部直接显示感染红条 + 接种绿条（一眼对比全局！）
      if (c.known) {
        const barW = w - 8;
        g.appendChild(elSvg('rect', { x: -barW / 2, y: 24, width: barW, height: 2.6, rx: 1.2, fill: 'rgba(255,255,255,0.12)' }));
        if (inf > 0.0005) {
          g.appendChild(elSvg('rect', { x: -barW / 2, y: 24, width: Math.max(3, Math.min(barW, Math.pow(inf, 0.5) * barW)), height: 2.6, rx: 1.2, fill: '#ff5d55' }));
        }
        if (c.vaccinated > 0.02) {
          g.appendChild(elSvg('rect', { x: -barW / 2, y: 24, width: Math.min(barW, c.vaccinated * barW), height: 2.6, rx: 1.2, fill: '#10b981', opacity: '0.85' }));
        }
      }

      pinsG.appendChild(g);
    }

    // 4. High-Clarity Hostile Units Layer (Spawn Radar + Intent Forecast / Transit Arc + Clickable Callout + Target Lock Ring)
    hostilesG.innerHTML = '';
    const Special = root.HeijinSpecial;

    const dstSlotCount = Object.create(null);
    const srcSlotCount = Object.create(null);
    for (const h of state.special?.hostiles || []) {
      const cur = cityById[h.city];
      if (!cur) continue;
      const isTransit = h.status === 'transit' && !!h.target;
      const dstId = isTransit ? h.target : h.plannedTarget;
      const dst = dstId ? cityById[dstId] : null;
      const pv = (dst && Special) ? Special.previewDefense(state, dst.id, h.threat, h.behavior) : null;

      // 4a. 出生/驻留双雷达环
      hostilesG.appendChild(elSvg('circle', {
        cx: cur.x, cy: cur.y, r: 16,
        class: `enemy-radar${isTransit ? '' : ' staging'}`,
        'pointer-events': 'none',
      }));

      // 4b. 预告或行进曲弧 + 箭头 + 目标城市锁敌告警环
      let unitPosX = cur.x;
      let unitPosY = cur.y;
      if (dst) {
        const mx = (cur.x + dst.x) / 2;
        const my = (cur.y + dst.y) / 2 - 36;
        hostilesG.appendChild(elSvg('path', {
          d: `M${cur.x},${cur.y} Q${mx},${my} ${dst.x},${dst.y}`,
          class: isTransit ? 'enemy-transit-arc' : 'enemy-forecast-arc',
          'marker-end': isTransit ? 'url(#arrowRed)' : 'url(#arrowAmber)',
          'pointer-events': 'none',
        }));

        // 若处于转移中，把敌情标记稳稳置于弧线中段，绝不与目标城重叠！
        if (isTransit) {
          const prog = h.eta >= 2 ? 0.36 : 0.56;
          const [px, py] = quadPoint(cur.x, cur.y, mx, my, dst.x, dst.y, prog);
          unitPosX = px;
          unitPosY = py;
        }

        // 目标城市锁敌告警环 + 下方避让拦截预判标签（置于城市名下方，彻底零遮挡）
        hostilesG.appendChild(elSvg('circle', {
          cx: dst.x, cy: dst.y, r: 19,
          class: 'enemy-target-ring',
          stroke: pv?.willIntercept ? '#10b981' : '#ff4d45',
          'pointer-events': 'none',
        }));

        const dSlot = dstSlotCount[dst.id] || 0;
        dstSlotCount[dst.id] = dSlot + 1;
        const dstG = elSvg('g', {
          class: 'enemy-callout',
          transform: `translate(${dst.x},${dst.y + 42 + dSlot * 24})`,
        });
        dstG.addEventListener('click', (ev) => { ev.stopPropagation(); if (callbacks.onSelectCity) callbacks.onSelectCity(dst.id); });
        const dstLbl = dst.known ? dst.name : (dst.sectorCode || dst.id);
        const dstLabel = pv?.willIntercept
          ? `✓ ${dstLbl} 可拦截（防卫${pv.defPower}）`
          : `⚠ 袭向 ${dstLbl} · 防卫不足！`;
        const dw = Math.max(118, dstLabel.length * 9 + 18);
        dstG.appendChild(elSvg('rect', {
          x: -dw / 2, y: -11, width: dw, height: 20, rx: 4,
          fill: pv?.willIntercept ? 'rgba(6,78,59,0.94)' : 'rgba(127,29,29,0.95)',
          stroke: pv?.willIntercept ? '#34d399' : '#fca5a5', 'stroke-width': '1.1',
        }));
        const dt = elSvg('text', { y: 2.5, 'text-anchor': 'middle', fill: '#fff', 'font-size': '10', 'font-weight': '700' });
        dt.textContent = dstLabel;
        dstG.appendChild(dt);
        hostilesG.appendChild(dstG);
      }

      // 4c. 敌情本体菱形徽章 + 悬浮战情卡（点击直达目标城布防）
      const cardG = elSvg('g', {
        class: 'enemy-callout',
        transform: `translate(${unitPosX},${unitPosY})`,
      });
      cardG.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (callbacks.onSelectCity) callbacks.onSelectCity(dst ? dst.id : cur.id);
      });

      // 高对比度菱形单位
      cardG.appendChild(elSvg('polygon', {
        points: '0,-11 11,0 0,11 -11,0',
        fill: isTransit ? '#dc2626' : '#d97706',
        stroke: '#fff7ed', 'stroke-width': '1.6',
      }));
      const thT = elSvg('text', { y: 3.5, 'text-anchor': 'middle', fill: '#fff', 'font-size': '10', 'font-weight': '900' });
      thT.textContent = String(h.threat || 1);
      cardG.appendChild(thT);

      // 悬浮情报卡：行进中居中悬于弧线上方，驻留时向远离目标一侧避让展开！
      const curLbl = cur.known ? cur.name : (cur.sectorCode || cur.id);
      const dstLbl2 = dst ? (dst.known ? dst.name : (dst.sectorCode || dst.id)) : '';
      const line1 = `[敌] ${h.name} · 威胁${h.threat}`;
      const modeZh = (isTransit ? h.mode : h.plannedMode) === 'air' ? '空运' : ((isTransit ? h.mode : h.plannedMode) === 'sea' ? '海运' : '陆路');
      const line2 = dst
        ? (isTransit ? `转移中(${modeZh}) → ${dstLbl2} · 剩${h.eta}周` : `驻${curLbl} · ${h.departIn}周后→${dstLbl2}`)
        : `驻留 ${curLbl}`;
      const bw = Math.max(150, Math.max(line1.length, line2.length) * 8.6 + 18);
      const sSlot = srcSlotCount[cur.id] || 0;
      srcSlotCount[cur.id] = sSlot + 1;
      let boxX = -bw / 2;
      let boxY = -52 - sSlot * 42;
      if (!isTransit && dst) {
        boxX = dst.x >= cur.x ? -(bw + 16) : 16;
        boxY = -48 - sSlot * 42;
      }
      if (unitPosX + boxX < 18) boxX = 18 - unitPosX;
      if (unitPosX + boxX + bw > 1180) boxX = 1180 - bw - unitPosX;
      if (unitPosY + boxY < 16) boxY = 16 - unitPosY;
      if (unitPosY + boxY + 36 > 685) boxY = 685 - 36 - unitPosY;

      cardG.appendChild(elSvg('rect', {
        x: boxX, y: boxY, width: bw, height: 36, rx: 5,
        fill: isTransit ? 'rgba(69,10,10,0.95)' : 'rgba(54,32,6,0.95)',
        stroke: isTransit ? '#ff5d55' : '#fbbf24', 'stroke-width': '1.2',
      }));
      const t1 = elSvg('text', { x: boxX + 8, y: boxY + 14, fill: '#fff', 'font-size': '10.5', 'font-weight': '800' });
      t1.textContent = line1;
      const t2 = elSvg('text', { x: boxX + 8, y: boxY + 29, fill: isTransit ? '#fecaca' : '#fde68a', 'font-size': '9.8', 'font-weight': '600' });
      t2.textContent = line2;
      cardG.appendChild(t1);
      cardG.appendChild(t2);
      hostilesG.appendChild(cardG);
    }

    // 血族已暴露始祖标记（复核后且暴露才显示，含潜逃航迹、暗红雷达环与点击定位）
    if (state.plague.code === 'Bl' && state.pathogenConfirmed) {
      for (const bl of state.pm?.bloodlords || []) {
        if (!bl.alive || !bl.exposed) continue;
        const c = cityById[bl.city];
        if (!c) continue;
        if (bl.lastFrom) {
          const prev = cityById[bl.lastFrom];
          if (prev && prev.id !== c.id) {
            const mx = (prev.x + c.x) / 2, my = (prev.y + c.y) / 2 - 34;
            hostilesG.appendChild(elSvg('path', {
              d: `M${prev.x},${prev.y} Q${mx},${my} ${c.x},${c.y}`,
              class: 'enemy-transit-arc', 'marker-end': 'url(#arrowRed)', 'pointer-events': 'none',
            }));
          }
        }
        hostilesG.appendChild(elSvg('circle', { cx: c.x, cy: c.y, r: 17, class: 'enemy-radar', stroke: '#f43f5e', 'pointer-events': 'none' }));
        const g = elSvg('g', { class: 'enemy-callout', transform: `translate(${c.x - 16},${c.y - 38})` });
        g.addEventListener('click', (ev) => { ev.stopPropagation(); if (callbacks.onSelectCity) callbacks.onSelectCity(c.id); });
        g.appendChild(elSvg('rect', { x: -46, y: -12, width: 108, height: 22, rx: 4, fill: 'rgba(136,19,55,0.95)', stroke: '#fda4af', 'stroke-width': '1.2' }));
        const bt = elSvg('text', { x: 8, y: 3, 'text-anchor': 'middle', fill: '#fff1f2', 'font-size': '10', 'font-weight': '800' });
        bt.textContent = `👁 ${bl.name.slice(0, 6)} · 抗性${bl.hp}`;
        g.appendChild(bt);
        hostilesG.appendChild(g);
      }
    }

    // 5. Directly Draggable Map Operative Tokens (仅展示外勤实地人员与前线驻点科研员；总部留守人员无需移动，不占用地图版面)
    tokensG.innerHTML = '';
    const cityOpGroups = Object.create(null);
    const hqOps = [];
    for (const m of state.team || []) {
      if (!m.alive) continue;
      if (m.assignment === 'hq' || !m.city || !cityById[m.city] || cityById[m.city].destroyed) {
        if (String(m.role || '').includes('实地')) hqOps.push(m);
      } else {
        cityOpGroups[m.city] = cityOpGroups[m.city] || [];
        cityOpGroups[m.city].push(m);
      }
    }

    const renderToken = (m, tx, ty, anchorCity, isHqBench) => {
      const isField = String(m.role || '').includes('实地') || m.assignment === 'city';
      const isScouting = isField && anchorCity && !anchorCity.known;
      const isLab = m.assignment === 'lab';
      const w = isField ? 56 : 48;
      const h = isField ? 21 : 18;
      const glyph = isField ? '⌖' : (isLab ? '⚗' : '⌂');
      const shortName = isField ? m.name.slice(0, 3) : m.name.slice(0, 2);

      // Tether tick connecting token to its city pin
      if (anchorCity && !isHqBench) {
        tokensG.appendChild(elSvg('line', {
          x1: anchorCity.x, y1: anchorCity.y, x2: tx, y2: ty,
          stroke: isScouting ? '#22d3ee' : (isField ? '#fbbf24' : '#2dd4bf'),
          'stroke-width': '1', 'stroke-opacity': '0.55', 'stroke-dasharray': '2 2',
          'pointer-events': 'none',
        }));
      }

      const isDraggingMe = Boolean(dragSession?.active && dragSession.memberId === m.id);
      const tg = elSvg('g', {
        class: `map-op-token${isField ? ' is-field' : (isLab ? ' is-lab' : ' is-hq')}${isScouting ? ' scouting' : ''}${isDraggingMe ? ' dragging-origin' : ''}`,
        transform: `translate(${tx},${ty})`,
        'data-member-id': m.id,
        'data-city': anchorCity?.id || state.hqCity,
      });

      if (isScouting) {
        tg.appendChild(elSvg('rect', {
          x: -w / 2 - 3, y: -h / 2 - 3, width: w + 6, height: h + 6, rx: 9,
          class: 'op-scout-pulse',
        }));
      }

      tg.appendChild(elSvg('rect', {
        x: -w / 2, y: -h / 2, width: w, height: h, rx: isField ? 6 : 9,
        class: 'op-token-bg',
      }));

      if (isField) {
        // 矢量战术准星徽标（不依赖系统字体字形）
        const ic = elSvg('g', { transform: `translate(${-w / 2 + 10}, 0)`, 'pointer-events': 'none' });
        ic.appendChild(elSvg('circle', { r: 4.2, fill: 'none', stroke: '#fffbeb', 'stroke-width': '1.3' }));
        ic.appendChild(elSvg('circle', { r: 1.4, fill: '#fffbeb' }));
        tg.appendChild(ic);
        const labelText = elSvg('text', {
          x: 2, y: 3.6, 'text-anchor': 'middle',
          class: 'op-token-text',
        });
        labelText.textContent = shortName;
        tg.appendChild(labelText);
      } else {
        const badgeKind = isLab ? 'lab' : 'hq';
        const pathD = root.HeijinIcons?.mapBadgePath ? root.HeijinIcons.mapBadgePath(badgeKind) : '';
        if (pathD) {
          const ic = elSvg('g', { transform: `translate(${-w / 2 + 10}, 0)`, 'pointer-events': 'none' });
          ic.appendChild(elSvg('path', {
            d: pathD,
            fill: 'none',
            stroke: '#e0f2fe',
            'stroke-width': '1.25',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          }));
          tg.appendChild(ic);
        }
        const labelText = elSvg('text', {
          x: 2, y: 3.4, 'text-anchor': 'middle',
          class: 'op-token-text',
        });
        labelText.textContent = shortName;
        tg.appendChild(labelText);
      }

      // Subtle drag-grip dots on right
      const grip = elSvg('text', {
        x: w / 2 - 6, y: isField ? 3.5 : 3.2, 'text-anchor': 'middle',
        class: 'op-token-grip',
      });
      grip.textContent = '⋮';
      tg.appendChild(grip);

      tg.addEventListener('pointerenter', (ev) => {
        if (!dragSession?.active) showMemberTooltip(m, anchorCity, ev.clientX, ev.clientY, ev.pointerType);
      });
      tg.addEventListener('pointermove', (ev) => {
        if (!dragSession?.active) showMemberTooltip(m, anchorCity, ev.clientX, ev.clientY, ev.pointerType);
      });
      tg.addEventListener('pointerleave', hideTooltip);
      tg.addEventListener('pointerdown', (ev) => {
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.stopPropagation();
        ev.preventDefault();
        hideTooltip();
        dragSession = {
          memberId: m.id,
          member: m,
          originCityId: anchorCity?.id || state.hqCity,
          originX: tx,
          originY: ty,
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          curSvg: { x: tx, y: ty },
          active: false,
          targetCityId: null,
          dropRecall: false,
        };
      });

      tokensG.appendChild(tg);
    };

    // City-assigned tokens (field operatives & lab staff)
    for (const [cid, list] of Object.entries(cityOpGroups)) {
      const c = cityById[cid];
      if (!c) continue;
      // Put field operatives first for visual priority
      list.sort((a, b) => (a.assignment === 'city' ? -1 : 1) - (b.assignment === 'city' ? -1 : 1));
      const placeLeft = c.x > 980;
      list.forEach((m, idx) => {
        const tx = Math.max(36, Math.min(1162, c.x + (placeLeft ? -48 : 48)));
        const ty = Math.max(24, Math.min(688, c.y - 10 + idx * 24));
        renderToken(m, tx, ty, c, false);
      });
    }

    // HQ-bench tokens neatly fanned below HQ city (offset down if HQ also hosts city/lab staff)
    const hqCityObj = cityById[state.hqCity] || state.cities.find((c) => !c.destroyed);
    if (hqCityObj && hqOps.length) {
      const hqCityStaffCount = (cityOpGroups[hqCityObj.id] || []).length;
      const baseBenchY = hqCityObj.y + (hqCityStaffCount >= 3 ? 64 : 46);
      hqOps.forEach((m, idx) => {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const rowCount = Math.min(3, hqOps.length - row * 3);
        const tx = Math.max(36, Math.min(1162, hqCityObj.x + (col - (rowCount - 1) / 2) * 54));
        const ty = Math.max(24, Math.min(688, baseBenchY + row * 22));
        renderToken(m, tx, ty, hqCityObj, true);
      });
    }

    renderCoachOverlay(cityById);
  }

  function renderCoachOverlay(cityById) {
    const g = document.getElementById('svgCoach');
    if (!g) return;
    g.innerHTML = '';
    if (!coachTarget || !coachTarget.cityId) return;
    const map = cityById || Object.fromEntries((latestState?.cities || []).map((c) => [c.id, c]));
    const c = map[coachTarget.cityId];
    if (!c) return;

    if (coachTarget.fromCityId && map[coachTarget.fromCityId]) {
      const src = map[coachTarget.fromCityId];
      const mx = (src.x + c.x) / 2;
      const my = (src.y + c.y) / 2 - 36;
      g.appendChild(elSvg('path', {
        d: `M${src.x},${src.y} Q${mx},${my} ${c.x},${c.y}`,
        class: 'coach-svg-arc',
      }));
    }

    const r = 17;
    const d = 6;
    const brackets = [
      `M${c.x - r},${c.y - r + d} V${c.y - r} H${c.x - r + d}`,
      `M${c.x + r - d},${c.y - r} H${c.x + r} V${c.y - r + d}`,
      `M${c.x - r},${c.y + r - d} V${c.y + r} H${c.x - r + d}`,
      `M${c.x + r - d},${c.y + r} H${c.x + r} V${c.y + r - d}`,
    ].join(' ');
    g.appendChild(elSvg('path', { d: brackets, class: 'coach-svg-bracket' }));
    g.appendChild(elSvg('line', { x1: c.x - r - 5, y1: c.y, x2: c.x - r + 2, y2: c.y, class: 'coach-svg-tick' }));
    g.appendChild(elSvg('line', { x1: c.x + r - 2, y1: c.y, x2: c.x + r + 5, y2: c.y, class: 'coach-svg-tick' }));

    const label = String(coachTarget.label || 'TARGET');
    const bw = Math.max(96, label.length * 11 + 18);
    let lx = c.x - bw / 2;
    let ly = c.y - 44;
    if (lx < 14) lx = 14;
    if (lx + bw > 1186) lx = 1186 - bw;
    if (ly < 18) ly = c.y + 24;

    const tag = elSvg('g', { class: 'coach-svg-tag' });
    const anchorY = ly < c.y ? ly + 20 : ly;
    tag.appendChild(elSvg('line', {
      x1: c.x, y1: ly < c.y ? c.y - r : c.y + r,
      x2: lx + bw / 2, y2: anchorY,
      stroke: 'rgba(217, 119, 6, 0.72)', 'stroke-width': '1',
    }));
    tag.appendChild(elSvg('rect', {
      x: lx, y: ly, width: bw, height: 20, rx: 2,
      fill: 'rgba(5, 11, 18, 0.94)', stroke: '#d97706', 'stroke-width': '1',
    }));
    const txt = elSvg('text', {
      x: lx + bw / 2, y: ly + 13.5, 'text-anchor': 'middle',
      fill: '#fcd34d', 'font-size': '10', 'font-weight': '700', 'letter-spacing': '0.03em',
    });
    txt.textContent = label;
    tag.appendChild(txt);
    g.appendChild(tag);
  }

  function setCoachTarget(target) {
    coachTarget = target || null;
    renderCoachOverlay();
  }

  root.HeijinMapView = { init, render, setZoom, setMode, hideTooltip, setCoachTarget };
})(typeof globalThis !== 'undefined' ? globalThis : window);
