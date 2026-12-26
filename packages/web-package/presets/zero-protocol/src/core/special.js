/**
 * special.js — 统一特殊设施、城防/清剿、全周期意图预告敌情 AI 与三阶段外交系统
 * v2.1 升级：敌情出生瞬间即锁定并预告下一转移目标、出发倒计时、行进 ETA 与落点拦截预判。
 */
(function (root) {
  'use strict';

  const CLAMP = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const CLEAR_COST = 9;
  const CRISIS_WEEKS = 10;

  function diffSpec(state) {
    const d = state?.difficulty || 'normal';
    if (d === 'casual') return { interval: 16, maxNormal: 1, maxZ: 2, threatDelta: -1, departIn: 4 };
    if (d === 'hard') return { interval: 10, maxNormal: 3, maxZ: 5, threatDelta: 0, departIn: 3 };
    if (d === 'nightmare') return { interval: 8, maxNormal: 3, maxZ: 6, threatDelta: 1, departIn: 2 };
    return { interval: 12, maxNormal: 2, maxZ: 4, threatDelta: 0, departIn: 3 };
  }

  function fieldDiscount(state) {
    return state?.hqTalent === 'field' ? 0.7 : 1;
  }

  const BEHAVIOR_CONSEQUENCE = {
    horde: '击破防线，触发 10 周城市毁灭危机倒计时',
    hijack: '医疗与通信硬件劫持 +22%',
    raider: '破坏当地监测站（检测盲区 +1.2、补给受损）',
    coastal: '冲击港口航道（海运物资短缺 +1.5、恐慌上升）',
    overgrowth: '强推植物冠层（城市绿蚀度 +18%）',
    medical: '引爆院内耐药传播（感染 +2.5%、恐慌上升）',
    spore: '播撒高浓孢子团（孢子残留 +18%、感染上升）',
    stealth: '隐性潜伏扩散（隐蔽感染链蔓延）',
    unrest: '煽动阵营冲突（都市对抗与恐慌上升）',
    chrono: '加剧时序畸变（遥测滞后与稳定受损）',
    spread: '突破防线引发局部爆发（感染 +2.5%、恐慌 +6%）',
  };

  function defOf(plague) {
    const f = plague?.facility || {};
    return {
      facility: f.name || '专项处置站',
      defense: f.defense || '城防支队',
      clearTeam: f.clearTeam || '快速反应清剿分队',
      units: Array.isArray(f.units) && f.units.length ? f.units : [{ name: '高危集群', threat: 1, behavior: 'spread' }],
      contact: !!plague?.allowDiplomacy,
      faction: f.faction || null,
      demands: Array.isArray(f.demands) ? f.demands : [],
    };
  }

  function ensure(state) {
    if (!state) return state;
    const def = defOf(state.plague);
    state.special = state.special || { hostiles: [], contact: null, seq: 1, recentAlerts: [] };
    state.special.hostiles = state.special.hostiles || [];
    state.special.recentAlerts = state.special.recentAlerts || [];
    if (def.contact && !state.special.contact) {
      state.special.contact = { contacted: false, stage: 0, agreement: false, demands: def.demands };
    }
    for (const c of state.cities || []) {
      if (c.specialLevel == null) c.specialLevel = 0;
      if (c.defense == null) c.defense = 0;
      if (c.clearTeam == null) c.clearTeam = false;
      if (c.crisis == null) c.crisis = 0;
      if (c.destroyed == null) c.destroyed = false;
    }
    return state;
  }

  function cityById(state, id) {
    return (state.cities || []).find((c) => c.id === id) || null;
  }

  function cityLabel(state, idOrCity) {
    const c = typeof idOrCity === 'string' ? cityById(state, idOrCity) : idOrCity;
    if (!c) return String(idOrCity || '');
    return c.known ? c.name : (c.sectorCode || c.id);
  }

  function neighborsOf(state, cityId) {
    const out = [];
    for (const conn of state._data?.connections || []) {
      if (conn.a === cityId) out.push({ id: conn.b, mode: conn.mode });
      else if (conn.b === cityId) out.push({ id: conn.a, mode: conn.mode });
    }
    return out;
  }

  function upgradeCost(city) { return 9 + (city.specialLevel || 0) * 6; }
  function defenseCost(city, state) { return Math.max(3, Math.round((5 + (city.defense || 0) * 4) * fieldDiscount(state))); }
  function clearCost(state) { return Math.max(5, Math.round(CLEAR_COST * fieldDiscount(state))); }

  function canUpgrade(state, city, hasLab) {
    return !!(state?.pathogenConfirmed && city && !city.destroyed && !city.lost && city.crisis <= 0 && hasLab && (city.specialLevel || 0) < 3);
  }

  function upgrade(state, city, hasLab) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    if (!state.pathogenConfirmed) return { ok: false, msg: '需先完成病原复核后解锁专项设施' };
    if (!canUpgrade(state, city, hasLab)) return { ok: false, msg: '需先在该城建成实验室，或设施已满级' };
    const cost = upgradeCost(city);
    if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
    state.resources = Math.max(0, Math.round((state.resources - cost) * 10) / 10);
    city.specialLevel += 1;
    return { ok: true, msg: `${city.name} ${defOf(state.plague).facility} 升至 Lv.${city.specialLevel}` };
  }

  function canTrainDefense(state, city) {
    return !!(state?.pathogenConfirmed && city && !city.destroyed && !city.lost && city.crisis <= 0 && (city.specialLevel || 0) > 0 && (city.defense || 0) < city.specialLevel);
  }

  function trainDefense(state, city) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    if (!state.pathogenConfirmed) return { ok: false, msg: '需先完成病原复核后解锁城防训练' };
    if (!canTrainDefense(state, city)) return { ok: false, msg: '需先升级专项设施，或城防已满级' };
    const cost = defenseCost(city, state);
    if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
    state.resources = Math.max(0, Math.round((state.resources - cost) * 10) / 10);
    city.defense += 1;
    return { ok: true, msg: `${city.name} ${defOf(state.plague).defense} 升至 Lv.${city.defense}` };
  }

  function canTrainClear(state, city) {
    return !!(state?.pathogenConfirmed && city && !city.destroyed && !city.lost && city.crisis <= 0 && (city.specialLevel || 0) > 0 && !city.clearTeam);
  }

  function trainClear(state, city) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    if (!state.pathogenConfirmed) return { ok: false, msg: '需先完成病原复核后解锁清剿队' };
    if (!canTrainClear(state, city)) return { ok: false, msg: '需先建专项设施，或已有清剿队' };
    const cost = clearCost(state);
    if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
    state.resources = Math.max(0, Math.round((state.resources - cost) * 10) / 10);
    city.clearTeam = true;
    return { ok: true, msg: `${city.name} 已部署 ${defOf(state.plague).clearTeam}` };
  }

  function hasFieldTeam(state, city) {
    return (state.team || []).some((m) => m.alive && m.assignment === 'city' && m.city === city.id);
  }

  function fieldDefenseBonus(state, city) {
    const stationed = (state.team || []).filter((m) => m.alive && m.assignment === 'city' && m.city === city.id);
    if (!stationed.length) return 0;
    const hasCommander = stationed.some((m) => m.perk === 'authority' || /控制|指挥|反恐|安保/.test(String(m.role || '')));
    const hqFieldBonus = state?.hqTalent === 'field' ? 1 : 0;
    return 1 + (hasCommander ? 1 : 0) + hqFieldBonus;
  }

  function defensePowerOf(state, city) {
    if (!city || city.destroyed) return 0;
    return (city.defense || 0)
      + (city.clearTeam ? 2 : 0)
      + fieldDefenseBonus(state, city)
      + ((city.preciseLockdownWeeks || 0) > 0 ? 2 : 0);
  }

  function previewDefense(state, cityId, threat, behavior) {
    const city = cityById(state, cityId);
    const defPower = defensePowerOf(state, city);
    const willIntercept = defPower >= (threat || 1);
    return {
      cityId,
      defPower,
      threat: threat || 1,
      willIntercept,
      summary: willIntercept
        ? `可拦截（防卫 ${defPower} ≥ 威胁 ${threat || 1}）`
        : `防线不足（防卫 ${defPower} < 威胁 ${threat || 1}）`,
      consequence: BEHAVIOR_CONSEQUENCE[behavior] || BEHAVIOR_CONSEQUENCE.spread,
    };
  }

  function retake(state, city) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    if (!city || city.crisis <= 0) return { ok: false, msg: '该城不在危机倒计时中' };
    if (!hasFieldTeam(state, city) && !city.clearTeam) return { ok: false, msg: '需派驻实地行动组或具备清剿队' };
    state.special.hostiles = state.special.hostiles.filter((h) => h.city !== city.id);
    city.crisis = 0;
    city.lost = false;
    city.infected = CLAMP(city.infected * 0.5, 0, 1);
    return { ok: true, msg: `${city.name} 危机解除，防线重夺！` };
  }

  /* ---- 3-stage Diplomacy (Bl / R1 / R2) ---- */

  function contactLevel(state) {
    const alive = (state.cities || []).filter((c) => !c.destroyed);
    return Math.max(0, ...alive.map((c) => c.specialLevel || 0));
  }

  function makeContact(state) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    const cs = state.special.contact;
    if (!cs) return { ok: false, msg: '当前病原不支持外交接触' };
    if (cs.contacted) return { ok: false, msg: '已建立接触' };
    if (contactLevel(state) < 1) return { ok: false, msg: '需先建成至少 1 座 Lv.1 专项研究/翻译站' };
    cs.contacted = true;
    cs.stage = 1;
    return { ok: true, msg: `已与「${defOf(state.plague).faction}」建立初步信号接触` };
  }

  function hearDemands(state) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    const cs = state.special.contact;
    if (!cs || !cs.contacted) return { ok: false, msg: '请先建立接触' };
    if (cs.stage >= 2) return { ok: false, msg: '已获取对方诉求' };
    if (contactLevel(state) < 2) return { ok: false, msg: '需至少 1 座 Lv.2 专项设施才能破译完整诉求' };
    cs.stage = 2;
    return { ok: true, msg: `对方提出条件：${cs.demands?.[0]?.text || '承认边界与和平共存'}` };
  }

  function signAgreement(state) {
    if (state?.outcome) return { ok: false, msg: '本局已结束' };
    ensure(state);
    const cs = state.special.contact;
    if (!cs || cs.stage < 2) return { ok: false, msg: '需先听取完整诉求' };
    if (contactLevel(state) < 3) return { ok: false, msg: '需至少 1 座 Lv.3 专项设施才能签署正式协议' };
    const req = cs.demands?.[0] || { resources: 28, authority: 4 };
    if (state.resources < (req.resources || 0)) return { ok: false, msg: `调度点不足（需 ${req.resources}）` };
    state.resources = Math.max(0, Math.round((state.resources - (req.resources || 0)) * 10) / 10);
    state.authority = CLAMP(state.authority - (req.authority || 0), 0, 100);
    cs.stage = 3;
    cs.agreement = true;
    return { ok: true, msg: `已与「${defOf(state.plague).faction}」签署共存协议！` };
  }

  /* ---- Distinct Hostile AI + Immediate Target Telegraphing ---- */

  function chooseNextCity(state, fromCityId, behavior) {
    const neigh = neighborsOf(state, fromCityId)
      .map((n) => ({ city: cityById(state, n.id), mode: n.mode }))
      .filter((x) => x.city && !x.city.destroyed);
    if (!neigh.length) return null;

    if (behavior === 'raider') {
      neigh.sort((a, b) => defensePowerOf(state, a.city) - defensePowerOf(state, b.city) || b.city.economy - a.city.economy);
      return neigh[0];
    }
    if (behavior === 'coastal') {
      const coastal = neigh.filter((x) => x.city.coastal);
      if (coastal.length) return coastal.sort((a, b) => defensePowerOf(state, a.city) - defensePowerOf(state, b.city))[0];
      return neigh[0];
    }
    if (behavior === 'hijack') {
      neigh.sort((a, b) => (b.city.medical + b.city.economy) - (a.city.medical + a.city.economy));
      return neigh[0];
    }
    if (behavior === 'horde') {
      neigh.sort((a, b) => (a.mode === 'land' ? -1 : 1) - (b.mode === 'land' ? -1 : 1) || b.city.population - a.city.population);
      return neigh[0];
    }
    neigh.sort((a, b) => defensePowerOf(state, a.city) - defensePowerOf(state, b.city) || b.city.density - a.city.density);
    return neigh[0];
  }

  function pushAlert(state, alert) {
    state.special.recentAlerts = state.special.recentAlerts || [];
    state.special.recentAlerts.unshift({ week: state.week, ...alert });
    if (state.special.recentAlerts.length > 8) state.special.recentAlerts.length = 8;
  }

  function planUnitMove(state, unit) {
    const pick = chooseNextCity(state, unit.city, unit.behavior);
    const spec = diffSpec(state);
    if (pick) {
      unit.plannedTarget = pick.city.id;
      unit.plannedMode = pick.mode;
      unit.departIn = spec.departIn;
      unit.status = 'staging';
    } else {
      unit.plannedTarget = null;
      unit.plannedMode = null;
      unit.departIn = 0;
      unit.status = 'staging';
    }
  }

  function spawnHostile(state, srcCity, proto, ctx) {
    const spec = diffSpec(state);
    const threat = Math.max(1, (proto.threat || 1) + spec.threatDelta);
    const unit = {
      id: state.plague.code + '-U-' + (state.special.seq++),
      name: proto.name,
      behavior: proto.behavior || 'spread',
      threat,
      city: srcCity.id,
      spawnCity: srcCity.id,
      spawnWeek: state.week,
      status: 'staging', // staging (准备转移) | transit (转移中)
      plannedTarget: null,
      plannedMode: null,
      departIn: spec.departIn,
      target: null,
      mode: null,
      eta: 0,
      totalEta: 2,
    };
    planUnitMove(state, unit);
    state.special.hostiles.push(unit);
    const srcLbl = cityLabel(state, srcCity);
    const tgtLbl = unit.plannedTarget ? cityLabel(state, unit.plannedTarget) : '';
    const nextHint = tgtLbl ? `，预计 ${unit.departIn} 周后转向 ${tgtLbl}` : '';
    ctx.log('敌情出现', `${srcLbl} 现身「${unit.name}」（威胁 ${unit.threat}）${nextHint}。`);
    pushAlert(state, { kind: 'spawn', unitId: unit.id, name: unit.name, from: srcCity.id, to: unit.plannedTarget, text: `${srcLbl} 出现「${unit.name}」${nextHint}` });
    return unit;
  }

  function step(state, ctx) {
    ensure(state);
    if (!state.pathogenConfirmed) return;
    if (state.plague.code === 'Bl') return;

    const def = defOf(state.plague);
    const spec = diffSpec(state);
    const alive = state.cities.filter((c) => !c.destroyed);
    const maxHostiles = state.plague.code === 'Z' ? spec.maxZ : spec.maxNormal;
    const firstSpawnWeek = state.plague.code === 'N' ? 4 : (state.plague.code === 'Z' ? Math.max(6, state.plague.confirmWeek || 8) : Math.max(6, (state.plague.confirmWeek || 5) + 1));

    // 确认后按难度间隔刷出敌情，保持意图预告博弈但不再过于频繁压榨
    if (state.week >= firstSpawnWeek && (state.week - firstSpawnWeek) % spec.interval === 0) {
      if (state.special.hostiles.length < maxHostiles) {
        const candidates = alive
          .filter((c) => c.infected >= 0.002 || c.id === state.originCity || (state.plague.code === 'R2' && c.coastal && (c.marinePod || 0) >= 16) || (state.plague.code === 'R1' && (c.primateColony || 0) >= 16) || (state.plague.code === 'Z' && (c.zombieDensity || 0) >= 16))
          .sort((a, b) => (b.infected + (b.zombieDensity || b.marinePod || b.primateColony || 0) * 0.005) - (a.infected + (a.zombieDensity || a.marinePod || a.primateColony || 0) * 0.005));
        const src = candidates[0];
        if (src) {
          const heavy = state.week >= 24 && def.units.length > 1;
          const proto = heavy ? def.units[1] : def.units[0];
          spawnHostile(state, src, proto, ctx);
        }
      }
    }

    // 推演敌情：staging（蓄势预告） -> transit（沿弧线转移） -> arrival（落点拦截或击破）
    const survivors = [];
    for (const h of state.special.hostiles) {
      const cur = cityById(state, h.city);
      if (!cur || cur.destroyed) continue;

      if (h.status === 'transit' && h.target) {
        h.eta -= 1;
        if (h.eta <= 0) {
          const dst = cityById(state, h.target);
          h.city = dst && !dst.destroyed ? dst.id : h.city;
          h.target = null;
          h.mode = null;
          h.status = 'staging';
          const at = cityById(state, h.city);
          if (at && !at.destroyed) resolveArrival(state, at, h, ctx);
          if (h._dead) continue;
          planUnitMove(state, h);
        }
        survivors.push(h);
        continue;
      }

      // staging 阶段：倒计时结束立刻沿已预告路线出发
      if (!h.plannedTarget) planUnitMove(state, h);
      h.departIn = Math.max(0, (h.departIn ?? 2) - 1);
      if (h.departIn <= 0 && h.plannedTarget) {
        const dst = cityById(state, h.plannedTarget);
        if (dst && !dst.destroyed) {
          h.status = 'transit';
          h.target = dst.id;
          h.mode = h.plannedMode || 'land';
          h.totalEta = 2;
          h.eta = 2;
          const modeTxt = h.mode === 'air' ? '航空' : (h.mode === 'sea' ? '海运' : '陆路');
          const curLbl = cityLabel(state, cur);
          const dstLbl = cityLabel(state, dst);
          ctx.log('敌情出发', `「${h.name}」已从 ${curLbl} 经${modeTxt}出发前往 ${dstLbl}（2 周后抵达）。`);
          pushAlert(state, { kind: 'depart', unitId: h.id, name: h.name, from: cur.id, to: dst.id, text: `「${h.name}」正从 ${curLbl} → ${dstLbl}（2 周后抵达）` });
        } else {
          planUnitMove(state, h);
        }
      }
      survivors.push(h);
    }
    state.special.hostiles = survivors;

    // 危机倒计时结算
    for (const c of alive) {
      if (c.crisis > 0) {
        if (c.clearTeam && hasFieldTeam(state, c)) {
          c.crisis = 0;
          ctx.log('防线稳固', `${cityLabel(state, c)} 清剿队与实地组联手解除危机。`);
        } else {
          c.crisis -= 1;
          if (c.crisis <= 0) {
            c.destroyed = true;
            c.lost = true;
            state.authority = CLAMP(state.authority - 10, 0, 100);
            ctx.log('城市毁灭', `${cityLabel(state, c)} 危机倒计时归零，城市防线与设施永久失守！`);
          }
        }
      }
    }
  }

  function resolveArrival(state, city, h, ctx) {
    const defPower = defensePowerOf(state, city);
    const cLbl = cityLabel(state, city);
    if (defPower >= h.threat) {
      h._dead = true;
      state.resources = Math.round(((state.resources || 0) + 5) * 10) / 10;
      ctx.log('防线拦截', `${cLbl} 防卫力量（${defPower}）成功拦截并清除了「${h.name}」（+5 调度点）！`);
      pushAlert(state, { kind: 'intercept', unitId: h.id, name: h.name, from: city.id, to: city.id, text: `${cLbl} 成功拦截「${h.name}」（+5 调度点）` });
      return;
    }
    pushAlert(state, { kind: 'breach', unitId: h.id, name: h.name, from: city.id, to: city.id, text: `「${h.name}」突破 ${cLbl} 防线！` });
    if (h.behavior === 'raider') {
      city.testingGap = CLAMP((city.testingGap || 0) + 1.2, 0, 5);
      city.supplyShortage = CLAMP((city.supplyShortage || 0) + 0.8, 0, 5);
      ctx.log('设施遭袭', `「${h.name}」绕过薄弱点破坏了 ${cLbl} 的监测与补给站！`);
    } else if (h.behavior === 'coastal') {
      city.supplyShortage = CLAMP((city.supplyShortage || 0) + 1.5, 0, 5);
      city.panic = CLAMP(city.panic + 0.08, 0, 1);
      ctx.log('港口受阻', `「${h.name}」冲击 ${cLbl} 沿岸航道，物资短缺激增！`);
    } else if (h.behavior === 'hijack') {
      city.hijack = CLAMP((city.hijack || 0) + 22, 0, 90);
      ctx.log('硬件劫持', `「${h.name}」侵入 ${cLbl} 医院控制系统！`);
    } else if (h.behavior === 'overgrowth') {
      city.overgrowth = CLAMP((city.overgrowth || 0) + 18, 0, 100);
      ctx.log('根系推进', `「${h.name}」将绿蚀冠层推入 ${cLbl}！`);
    } else if (h.behavior === 'spore') {
      city.spore = CLAMP((city.spore || 0) + 18, 0, 100);
      city.infected = CLAMP(city.infected + 0.02, 0, 1);
      ctx.log('孢子袭击', `「${h.name}」在 ${cLbl} 播撒高浓度环境孢子！`);
    } else if (h.behavior === 'horde') {
      city.infected = CLAMP(city.infected + 0.04, 0, 1);
      if (city.crisis <= 0) city.crisis = CRISIS_WEEKS;
      ctx.log('城防告急', `「${h.name}」攻破 ${cLbl} 外围防线！进入 ${CRISIS_WEEKS} 周危机倒计时。`);
    } else {
      city.infected = CLAMP(city.infected + 0.025, 0, 1);
      city.panic = CLAMP(city.panic + 0.06, 0, 1);
    }
  }

  const api = {
    defOf, cityLabel, ensure, upgradeCost, defenseCost, clearCost, CLEAR_COST, CRISIS_WEEKS,
    canUpgrade, upgrade, canTrainDefense, trainDefense, canTrainClear, trainClear,
    fieldDefenseBonus, defensePowerOf, previewDefense, retake, contactLevel, makeContact, hearDemands, signAgreement,
    spawnHostile, step,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinSpecial = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
