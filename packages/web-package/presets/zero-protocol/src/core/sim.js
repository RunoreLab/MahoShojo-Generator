/**
 * sim.js — 《黑烬黎明：零号协议》v2.0 核心周推演引擎
 * 单一真源：Node 自动化测试与浏览器运行完全一致。
 * 特性：严格 SEIRD 守恒、统一周刻度、维护费经济闭环、全域稳定度、12 瘟疫可插拔驱动、敌情/外交一体化。
 */
(function (root) {
  'use strict';

  const Rng = (typeof module !== 'undefined' && module.exports) ? require('./rng.js') : root.HeijinRng;
  const Plagues = (typeof module !== 'undefined' && module.exports) ? require('./plagues.js') : root.HeijinPlagues;
  const Special = (typeof module !== 'undefined' && module.exports) ? require('./special.js') : root.HeijinSpecial;
  const SkillGen = (typeof module !== 'undefined' && module.exports) ? require('./skill-gen.js') : root.HeijinSkillGen;
  const News = (typeof module !== 'undefined' && module.exports) ? require('./news.js') : root.HeijinNews;

  const CLAMP = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const ROUND = (v, d = 2) => {
    const k = Math.pow(10, d);
    return Math.round((Number(v) || 0) * k) / k;
  };

  /* ---------------- helpers ---------------- */

  function cityById(state, id) {
    return (state.cities || []).find((c) => c.id === id) || null;
  }

  function aliveCities(state) {
    return (state.cities || []).filter((c) => !c.destroyed);
  }

  function totalPop(cities) {
    return cities.reduce((n, c) => n + c.population, 0) || 1;
  }

  function totalDeaths(state) {
    return (state.cities || []).reduce((n, c) => n + c.dead * c.population * 1e6, 0);
  }

  function avgInfection(state) {
    const alive = aliveCities(state);
    if (!alive.length) return 0;
    const pop = totalPop(alive);
    return alive.reduce((n, c) => n + c.infected * c.population, 0) / pop;
  }

  function avgVaccination(state) {
    const alive = aliveCities(state);
    if (!alive.length) return 0;
    const pop = totalPop(alive);
    return alive.reduce((n, c) => n + c.vaccinated * c.population, 0) / pop;
  }

  function avgNonCompliance(state) {
    const alive = aliveCities(state);
    if (!alive.length) return 0;
    return alive.reduce((n, c) => n + c.nonCompliance, 0) / alive.length;
  }

  function worstCity(state) {
    const alive = aliveCities(state);
    return alive.slice().sort((a, b) => b.infected - a.infected)[0] || null;
  }

  function logEvent(state, tag, text) {
    state.log = state.log || [];
    state.log.unshift({ week: state.week, tag, text });
    if (state.log.length > 140) state.log.length = 140;
  }

  function newsOnce(state, key, text) {
    state.flags = state.flags || {};
    if (state.flags['news:' + key]) return;
    state.flags['news:' + key] = true;
    state.newsFeed = state.newsFeed || [];
    state.newsFeed.unshift({
      id: 'SYS-' + key,
      week: state.week,
      voice: 'alert',
      source: '天穹拂晓·战情简报',
      headline: text,
      body: text,
    });
    if (state.newsFeed.length > 60) state.newsFeed.length = 60;
  }

  function cityMod(city, kind) {
    return (city.mods || []).filter((m) => m.kind === kind).reduce((n, m) => n + (m.value || 0), 0);
  }

  function hqCity(state) {
    return cityById(state, state.hqCity);
  }

  function hqSafe(state) {
    const c = hqCity(state);
    return !!(c && !c.destroyed && !c.lost);
  }

  /* ---------------- talents (passive rules engine) ---------------- */

  function talentLevel(state, talentId) {
    const lv = (state.talentLevels && state.talentLevels[talentId]) || 0;
    if (lv > 0) return lv;
    // 若队伍有人携带该天赋但未显式设定等级，默认为 1 级
    const carried = (state.team || []).some((m) => m.alive && Array.isArray(m.talents) && m.talents.includes(talentId));
    return carried ? 1 : 0;
  }

  function activeTalentRules(state) {
    const rules = [];
    const defs = state._data?.talents || [];
    const seen = new Set();
    for (const m of state.team || []) {
      if (!m.alive) continue;
      for (const tid of m.talents || []) {
        if (seen.has(tid)) continue;
        seen.add(tid);
        const lv = talentLevel(state, tid);
        const def = defs.find((t) => t.id === tid || t.name === tid);
        if (!def) continue;
        for (const entry of def.levels || []) {
          if (entry.level <= lv && Array.isArray(entry.rules)) {
            for (const r of entry.rules) rules.push(r);
          }
        }
      }
    }
    return rules;
  }

  function talentModifier(state, key) {
    let val = 1;
    for (const r of activeTalentRules(state)) {
      if (r.type !== 'modifier' || r.key !== key) continue;
      if (r.op === 'add') val += Number(r.value || 0);
      else val *= Number(r.value ?? 1);
    }
    return val;
  }

  function talentFlag(state, flagName) {
    return activeTalentRules(state).some((r) => r.type === 'flag' && r.key === flagName);
  }

  function spendResources(state, cost) {
    state.resources = ROUND(Math.max(0, (state.resources || 0) - (cost || 0)), 1);
  }

  function applyTalentPerWeek(state) {
    const alive = aliveCities(state);
    for (const r of activeTalentRules(state)) {
      if (r.type !== 'perWeek') continue;
      if (r.target === 'city') {
        for (const c of alive) {
          c[r.stat] = CLAMP((c[r.stat] || 0) + (r.delta || 0), 0, r.max ?? 1);
        }
      } else if (r.target === 'authority') {
        state.authority = CLAMP(state.authority + (r.delta || 0), 0, 100);
      } else if (r.target === 'resources') {
        state.resources = ROUND(Math.max(0, (state.resources || 0) + (r.delta || 0)), 1);
      }
    }
  }

  /* ---------------- strategy tree & networks ---------------- */

  function allTechEntries(data, plagueCode) {
    const list = [];
    for (const b of data?.strategyTree?.branches || []) {
      for (const card of b.cards || []) list.push({ card, branch: b, special: false });
    }
    for (const pl of data?.specialStrategies?.plagues || []) {
      if (plagueCode && pl.code !== plagueCode) continue;
      for (const card of pl.cards || []) list.push({ card, branch: { id: 'special', name: pl.name }, special: true, plague: pl });
    }
    return list;
  }

  function techCardEntry(data, cardId) {
    for (const b of data?.strategyTree?.branches || []) {
      const card = (b.cards || []).find((c) => c.id === cardId);
      if (card) return { card, branch: b, special: false };
    }
    for (const pl of data?.specialStrategies?.plagues || []) {
      const card = (pl.cards || []).find((c) => c.id === cardId);
      if (card) return { card, branch: { id: 'special', name: pl.name }, special: true, plague: pl };
    }
    return null;
  }

  function techLevel(state, cardId) {
    return (state.tech && state.tech[cardId]) || 0;
  }

  function techVal(state, key, branchFilter) {
    const data = state._data;
    if (!data) return 0;
    let total = 0;
    for (const [cardId, lv] of Object.entries(state.tech || {})) {
      if (!lv) continue;
      const entry = techCardEntry(data, cardId);
      if (!entry) continue;
      if (branchFilter && entry.branch?.id !== branchFilter && branchFilter !== 'any') {
        // 兼容跨分支全局属性求和
        if (entry.branch?.id !== 'special') continue;
      }
      const lvObj = (entry.card.levels || []).find((x) => x.level === lv);
      if (!lvObj) continue;
      for (const ef of lvObj.effects || []) {
        if (ef.key === key) total += Number(ef.value || 0);
      }
    }
    // 策略网已点亮节点加成
    if (state.network) {
      const net = (data.strategyNetworks?.networks || []).find((n) => n.id === state.network.id);
      if (net) {
        for (const node of (net.nodes || []).slice(0, state.network.lit || 0)) {
          if (node.effectKey === key) total += Number(node.value || 0);
        }
        if (state.network.l4 && (!branchFilter || branchFilter === net.branch)) {
          total *= 1 + (net.l4.branchBonus || 10) / 100;
        }
      }
    }
    return total;
  }

  function techCanBuy(state, data, cardId) {
    const entry = techCardEntry(data, cardId);
    if (!entry) return { ok: false, reason: '未找到策略卡' };
    const cur = techLevel(state, cardId);
    if (cur >= 3) return { ok: false, reason: '已满级' };
    if (entry.special) {
      if (!state.pathogenConfirmed || entry.plague.code !== state.plague.code) {
        return { ok: false, reason: '需复核本型病原后解锁' };
      }
    } else if (entry.branch?.id === 'vaccine') {
      if (!state.pathogenConfirmed && state.plague.code !== 'N') return { ok: false, reason: '需先完成病原复核后评估疫苗路线' };
      if (state.plague.vaccineAvailable === false) return { ok: false, reason: '本型病原无常规疫苗路线' };
      if (!state.known || state.analysis < 25) return { ok: false, reason: '需病原识别且解析 ≥ 25%' };
    } else if (entry.branch?.id === 'armed') {
      if (!state.pathogenConfirmed && state.plague.code !== 'N') return { ok: false, reason: '需复核确认高危态势后解锁' };
    }
    if (entry.card.capstone && cur === 0) {
      const peers = (entry.branch.cards || []).filter((c) => !c.capstone);
      const ready = peers.every((c) => techLevel(state, c.id) >= 1);
      if (!ready) return { ok: false, reason: '终局卡需先激活本分支其余四张卡（至少 L1）' };
    }
    const next = (entry.card.levels || []).find((l) => l.level === cur + 1);
    if (!next) return { ok: false, reason: '无下一级' };
    if (state.resources < next.cost) return { ok: false, reason: `调度点不足（需 ${next.cost}）` };
    return { ok: true, next, entry };
  }

  function buyTech(state, data, cardId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    state._data = data;
    const chk = techCanBuy(state, data, cardId);
    if (!chk.ok) return chk;
    spendResources(state, chk.next.cost);
    state.tech[cardId] = chk.next.level;
    logEvent(state, '策略', `激活【${chk.next.name}】（${cardId} L${chk.next.level}，耗 ${chk.next.cost} 点）。`);
    // 终局卡 L3 自动挂载对应策略网
    if (!chk.entry.special && chk.entry.card.capstone && chk.next.level === 3 && !state.network) {
      const net = (data.strategyNetworks?.networks || []).find((n) => n.branch === chk.entry.branch.id);
      if (net) {
        state.network = { id: net.id, lit: 1, l4: false };
        logEvent(state, '策略网', `终局卡满级！【${net.name}】自动挂载，每周逐步点亮节点。`);
      }
    }
    return { ok: true, msg: `已激活 ${chk.next.name}` };
  }

  function updateNetwork(state, data) {
    if (!state.network) return;
    const net = (data.strategyNetworks?.networks || []).find((n) => n.id === state.network.id);
    if (!net) return;
    const maxNodes = (net.nodes || []).length;
    if (state.network.lit < maxNodes) {
      state.network.lit += 1;
      if (state.network.lit >= maxNodes && !state.network.l4) {
        state.network.l4 = true;
        logEvent(state, '策略网', `【${net.name}】全部节点点亮，终极协同「${net.l4?.name}」生效！`);
      }
    }
  }

  const DEFAULT_DIFFICULTIES = {
    casual: { id: 'casual', name: '驰援（休闲）', startResources: 150, startAuthority: 86, spreadMult: 0.78, lethalityMult: 0.75, incomeMult: 1.25 },
    normal: { id: 'normal', name: '常规（标准）', startResources: 120, startAuthority: 78, spreadMult: 1.0, lethalityMult: 1.0, incomeMult: 1.0 },
    hard: { id: 'hard', name: '严苛（挑战）', startResources: 100, startAuthority: 72, spreadMult: 1.22, lethalityMult: 1.2, incomeMult: 0.9 },
    nightmare: { id: 'nightmare', name: '末日（绝境）', startResources: 85, startAuthority: 65, spreadMult: 1.45, lethalityMult: 1.38, incomeMult: 0.8 },
  };

  function difficultySpec(stateOrId, data) {
    const id = typeof stateOrId === 'string' ? stateOrId : (stateOrId?.difficulty || 'normal');
    const pool = data?.difficulties || stateOrId?._data?.difficulties || [];
    const found = pool.find((d) => d.id === id);
    return found || DEFAULT_DIFFICULTIES[id] || DEFAULT_DIFFICULTIES.normal;
  }

  /* ---------------- state creation ---------------- */

  function createState(data, config) {
    const cfg = config || {};
    const diffId = DEFAULT_DIFFICULTIES[cfg.difficulty] ? cfg.difficulty : 'normal';
    const dSpec = difficultySpec(diffId, data);
    const plagueCode = cfg.plague || cfg.plagueCode || 'V';
    const plague = (data.plagues || []).find((p) => p.code === plagueCode) || data.plagues[0];
    const origin = cfg.origin || plague.origin || data.cities[0].id;
    const hq = cfg.hqCity || (data.cities.find((c) => c.id !== origin && c.hub)?.id) || data.cities[1]?.id || origin;
    const weekTotal = Number(cfg.weeks || cfg.days || data.meta?.dayTotal || 140);

    const cities = (data.cities || []).map((c, idx) => ({
      id: c.id,
      sector: c.sector || idx + 1,
      sectorCode: c.sectorCode || ('S-' + String(idx + 1).padStart(2, '0')),
      name: c.name,
      continent: c.continent || 'north',
      x: c.x ?? 600,
      y: c.y ?? 360,
      coastal: !!c.coastal,
      cold: !!c.cold,
      hub: !!c.hub,
      island: !!c.island,
      climate: c.climate || '温带',
      population: c.population,
      density: c.density,
      medical: c.medical,
      economy: c.economy,
      panic: c.panic ?? 0.1,
      mods: Array.isArray(c.mods) ? c.mods.slice() : [],
      // SEIRD 严格守恒仓室
      susceptible: 1,
      latent: 0,
      infected: 0,
      recovered: 0,
      dead: 0,
      vaccinated: 0,
      // 遥测与伪装（供 T / Bl / Pn 使用）
      reportedInfected: 0,
      reportedDead: 0,
      reportedPanic: c.panic ?? 0.1,
      telemetryLag: 0,
      camouflageActive: false,
      // 城市运作状态
      known: false,
      reconWeeks: 0,
      investigated: false,
      nonCompliance: 0,
      testing: 0.08,
      hospitalLoad: 0,
      capacityAdd: 0,
      deathsThisWeek: 0,
      newInfectionsThisWeek: 0,
      lost: false,
      destroyed: false,
      crisis: 0,
      specialLevel: 0,
      defense: 0,
      clearTeam: false,
      // 瘟疫专属城市层字段
      spore: 0,
      overgrowth: 0,
      routesBlocked: false,
      hijack: 0,
      shadow: 0,
      shadowTerritory: false,
      audited: false,
      missingPop: 0,
      crimsonFrenzy: 0,
      rivalry: 0,
      supplyShortage: 0,
      testingGap: 0,
      targetedAidWeeks: 0,
      preciseLockdownWeeks: 0,
      toggles: { lockdown: false, closeAir: false, closeSea: false, closeLand: false, alert: false },
    }));

    const originCityObj = cities.find((c) => c.id === origin) || cities[0];
    originCityObj.infected = 0.0005;
    originCityObj.susceptible = 1 - originCityObj.infected;
    originCityObj.reportedInfected = originCityObj.infected;
    originCityObj.known = true;

    const hqCityObj = cities.find((c) => c.id === hq) || cities[1] || cities[0];
    hqCityObj.known = true;

    // 默认队伍分配：2 总部、2 实验室、3 实地控制
    const teamSource = Array.isArray(cfg.team) && cfg.team.length ? cfg.team : data.team;
    const team = teamSource.map((m, idx) => {
      const role = String(m.role || '');
      let assignment = m.assignment;
      if (!assignment) {
        if (role.includes('实验') || role.includes('科研') || role.includes('医疗')) assignment = 'lab';
        else if (role.includes('实地') || role.includes('控制') || role.includes('筛查') || role.includes('外勤')) assignment = 'city';
        else assignment = 'hq';
      }
      return {
        ...m,
        id: m.id || ('member_' + idx),
        hp: m.hp ?? 100,
        alive: true,
        assignment,
        city: assignment === 'city' ? originCityObj.id : (assignment === 'lab' ? hqCityObj.id : null),
      };
    });

    const skills = SkillGen ? SkillGen.ensureTeamSkills(team, cfg.activeSkills || data.activeSkills) : [];

    const state = {
      version: data.meta?.version || '2.0.0',
      seed: Rng.normalizeSeed(cfg.seed ?? 42),
      rngState: Rng.normalizeSeed(cfg.seed ?? 42),
      week: 0,
      day: 0, // 兼容字段
      weekTotal,
      dayTotal: weekTotal,
      interactive: !!cfg.interactive,
      difficulty: diffId,
      strategy: cfg.strategy || 'balanced',
      plague: JSON.parse(JSON.stringify(plague)),
      originCity: originCityObj.id,
      hqCity: hqCityObj.id,
      hqTalent: cfg.hqTalent || 'dispatch',
      authority: dSpec.startAuthority,
      authorityBreakdown: { deaths: 0, overload: 0, lost: 0, panic: 0, bonus: 0, net: 0 },
      resources: dSpec.startResources + ((cfg.hqTalent || 'dispatch') === 'stockpile' ? 45 : 0),
      economySummary: { grossIncome: 18, upkeep: 0, netIncome: 18 },
      recession: 0,
      known: false,
      identProgress: 0,
      pathogenConfirmed: false,
      analysisStarted: false,
      analysis: 0,
      research: 0,
      manufacturing: 0,
      deployed: false,
      deploymentWeeks: 0,
      labSites: [],
      labBuilds: [], // [{ cityId, readyWeek }]
      policies: {},
      policiesUnlocked: {},
      tech: {},
      network: null,
      talentLevels: { ...(cfg.talentLevels || {}) },
      activeSkills: skills,
      skillCooldowns: {},
      timedBuffs: { fatalityWeeks: 0 },
      cities,
      team,
      pm: {},
      special: { hostiles: [], contact: null, seq: 1 },
      pending: null,
      dilemmasTriggered: {},
      eventsTriggered: {},
      scenarioDilemmas: Array.isArray(cfg.dilemmas) && cfg.dilemmas.length ? cfg.dilemmas : null,
      scenarioEvents: Array.isArray(cfg.events) && cfg.events.length ? cfg.events : null,
      delayedConsequences: [],
      achievements: [],
      achievementsDisabled: false,
      cheat: { enabled: false, active: {} },
      flags: {},
      stats: {
        peakInfectedPct: originCityObj.infected,
        peakHospitalLoad: 0,
        lostCities: [],
        history: [], // 近 16 周感染/死亡/接种趋势
      },
      log: [],
      newsFeed: [],
      outcome: null,
      _data: data,
    };

    // 初始化 12 瘟疫专属驱动器 & Special 状态
    Special.ensure(state);
    const driver = Plagues.get(state.plague.code);
    if (driver.init) driver.init(state);
    // 重新保证开局 origin 仓室守恒
    normalizeCityCompartments(originCityObj);
    recomputeEconomy(state, data);

    logEvent(state, '开局', `天穹拂晓上线，总部设于 ${hqCityObj.name}，${originCityObj.name} 报告首批异常病例。`);
    return state;
  }

  function normalizeCityCompartments(c) {
    c.infected = Math.max(0, c.infected || 0);
    c.latent = Math.max(0, c.latent || 0);
    c.recovered = Math.max(0, c.recovered || 0);
    c.dead = Math.max(0, c.dead || 0);
    const sum = c.infected + c.latent + c.recovered + c.dead;
    if (sum > 1) {
      const k = 1 / sum;
      c.infected *= k;
      c.latent *= k;
      c.recovered *= k;
      c.dead *= k;
      c.susceptible = 0;
    } else {
      c.susceptible = Math.max(0, 1 - sum);
    }
  }

  /* ---------------- player actions ---------------- */

  function hasLab(state, cityId) {
    return (state.labSites || []).includes(cityId);
  }

  function labCost(state) {
    const count = (state.labSites?.length || 0) + (state.labBuilds?.length || 0);
    if (state.hqTalent === 'mobile' && count === 0) return 0;
    const base = Math.min(12, 5 + count * 2);
    return state.hqTalent === 'mobile' ? Math.max(3, Math.round(base * 0.6)) : base;
  }

  function deployLab(state, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const city = cityById(state, cityId || state.hqCity);
    if (!city || city.destroyed || city.lost || !city.known) return { ok: false, msg: '需选择已勘探且未失守的城市建设实验室' };
    if (hasLab(state, city.id) || (state.labBuilds || []).some((b) => b.cityId === city.id)) {
      return { ok: false, msg: '该城已有实验室或在建' };
    }
    const cost = labCost(state);
    if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
    spendResources(state, cost);
    state.labBuilds.push({ cityId: city.id, readyWeek: state.week + 1 });
    logEvent(state, '实验室', `${city.name} 动工建设战地实验室（1 周后启用，耗 ${cost} 点）。`);
    return { ok: true, msg: `${city.name} 实验室开工（下周启用）` };
  }

  function assignMember(state, memberId, assignment, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const m = (state.team || []).find((x) => x.id === memberId);
    if (!m || !m.alive) return { ok: false, msg: '队员不可用' };
    if (assignment === 'hq') {
      m.assignment = 'hq';
      m.city = null;
      return { ok: true, msg: `${m.name} 调回总部` };
    }
    const c = cityById(state, cityId);
    if (!c || c.destroyed) return { ok: false, msg: '目标城市无效' };
    if (assignment === 'lab' && !hasLab(state, c.id)) return { ok: false, msg: '该城尚未建成实验室' };
    m.assignment = assignment;
    m.city = c.id;
    logEvent(state, '调派', `${m.name} 派驻 ${c.name}（${assignment === 'lab' ? '实验室科研' : '实地行动'}）。`);
    return { ok: true, msg: `${m.name} 已前往 ${c.name}` };
  }

  function actionById(data, id) {
    return (data?.actions || []).find((a) => a.id === id) || null;
  }

  function actionCost(state, data, actionId, city) {
    const a = actionById(data, actionId);
    if (!a) return Infinity;
    let cost = a.cost || 0;
    if (city && (city.hijack || 0) >= 25) cost = Math.ceil(cost * (1 + city.hijack / 180));
    if (city && actionId === 'lockdown' && city.island) cost = Math.ceil(cost * 0.9);
    cost *= talentModifier(state, 'actionCost');
    if (city && city.id !== state.hqCity) cost *= talentModifier(state, 'crossCityActionCost');
    if (!city && hqSafe(state) && state.hqTalent === 'dispatch') cost *= 0.85;
    if (state.hqTalent === 'field' && (actionId === 'targeted_aid' || (city && a.layer === 'city'))) cost *= 0.7;
    return Math.max(1, Math.round(cost));
  }

  function policyUpkeep(state, data, policyId) {
    const a = actionById(data, policyId);
    if (!a) return 0;
    const base = Number(a.upkeep || 0);
    if (policyId === 'research' && (state.research || 0) >= 100) return 0;
    if (policyId === 'manufacturing' && (state.manufacturing || 0) >= 100) return ROUND(base * 0.5, 1);
    return base;
  }

  function policyResumeCost(state, data, policyId) {
    const base = actionCost(state, data, policyId);
    if (state.policiesUnlocked?.[policyId]) return Math.max(1, Math.ceil(base * 0.5));
    return base;
  }

  function policyCanEnable(state, data, policyId) {
    if (state.outcome) return { ok: false, reason: '本局已结束', cost: 0 };
    const a = actionById(data, policyId);
    if (!a) return { ok: false, reason: '未知政策', cost: 0 };
    const cost = policyResumeCost(state, data, policyId);
    if ((policyId === 'research' || policyId === 'manufacturing') && !state.pathogenConfirmed && state.plague.code !== 'N') {
      return { ok: false, reason: '需先完成病原复核后评估疫苗研发路径', cost };
    }
    if ((policyId === 'research' || policyId === 'manufacturing') && state.plague.vaccineAvailable === false && state.plague.code !== 'N') {
      return { ok: false, reason: '本型病原无常规疫苗路线', cost };
    }
    if (policyId === 'research' && state.analysis < 40 && state.plague.code !== 'N') {
      return { ok: false, reason: `样本解析达到 40% 后才可启动疫苗研发（当前 ${Math.round(state.analysis || 0)}%）`, cost };
    }
    if (policyId === 'manufacturing' && state.research < 35) {
      return { ok: false, reason: `疫苗研发达到 35% 后才可启动量产建设（当前 ${Math.round(state.research || 0)}%）`, cost };
    }
    if (state.resources < cost) return { ok: false, reason: `调度点不足（需 ${cost} 点，当前 ${Math.floor(state.resources || 0)} 点）`, cost };
    return { ok: true, reason: '', cost };
  }

  function togglePolicy(state, data, policyId, on) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    state._data = data;
    const a = actionById(data, policyId);
    if (!a) return { ok: false, msg: '未知政策' };
    const wantOn = on === undefined ? !state.policies[policyId] : !!on;
    if (!!state.policies[policyId] === wantOn) {
      return { ok: true, msg: wantOn ? '该政策已启用' : '该政策已暂停' };
    }
    if (!wantOn) {
      const saved = policyUpkeep(state, data, policyId);
      state.policies[policyId] = false;
      recomputeEconomy(state, data);
      logEvent(state, '政策', `暂停全局措施【${a.name}】（释放维护 ${saved}/周）。`);
      return { ok: true, msg: `已暂停 ${a.name}（省 ${saved}/周）` };
    }
    const chk = policyCanEnable(state, data, policyId);
    if (!chk.ok) return { ok: false, msg: chk.reason };
    state.policiesUnlocked = state.policiesUnlocked || {};
    const resumed = !!state.policiesUnlocked[policyId];
    const cost = chk.cost;
    spendResources(state, cost);
    state.policies[policyId] = true;
    state.policiesUnlocked[policyId] = true;
    recomputeEconomy(state, data);
    const up = policyUpkeep(state, data, policyId);
    logEvent(state, '政策', `${resumed ? '重启' : '启用'}全局措施【${a.name}】（耗 ${cost} 点，维护 ${up}/周）。`);
    return { ok: true, msg: `已${resumed ? '重启' : '启用'} ${a.name}` };
  }

  function buyPolicy(state, data, policyId) {
    if (state.policies[policyId]) return { ok: false, msg: '该政策已启用' };
    return togglePolicy(state, data, policyId, true);
  }

  function setToggle(state, data, cityId, toggleKey, on) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    state._data = data;
    const c = cityById(state, cityId);
    if (!c || c.destroyed || !c.known) return { ok: false, msg: '城市不可操作' };
    const mapKey = { close_air: 'closeAir', close_sea: 'closeSea', close_land: 'closeLand' }[toggleKey] || toggleKey;
    const actId = { closeAir: 'close_air', closeSea: 'close_sea', closeLand: 'close_land' }[mapKey] || mapKey;
    const cur = !!c.toggles[mapKey];
    if (cur === !!on) return { ok: true, msg: '状态未变' };
    if (on) {
      const cost = actionCost(state, data, actId, c);
      if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
      spendResources(state, cost);
    }
    c.toggles[mapKey] = !!on;
    recomputeEconomy(state, data);
    logEvent(state, '管控', `${c.name} ${on ? '开启' : '解除'}【${actionById(data, actId)?.name || mapKey}】。`);
    return { ok: true, msg: `${c.name} 已${on ? '开启' : '解除'}` };
  }

  function targetedAid(state, data, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const c = cityById(state, cityId);
    if (!c || c.destroyed || !c.known) return { ok: false, msg: '城市不可操作' };
    const cost = actionCost(state, data, 'targeted_aid', c);
    if (state.resources < cost) return { ok: false, msg: `调度点不足（需 ${cost}）` };
    spendResources(state, cost);
    c.targetedAidWeeks = Math.min(6, (c.targetedAidWeeks || 0) + 3);
    c.nonCompliance = CLAMP(c.nonCompliance - 0.12, 0, 1);
    c.panic = CLAMP(c.panic - 0.08, 0, 1);
    c.supplyShortage = CLAMP((c.supplyShortage || 0) - 0.8, 0, 5);
    logEvent(state, '援助', `向 ${c.name} 投放定向援助（抵触与恐慌回落，补给改善）。`);
    return { ok: true, msg: `${c.name} 已获得定向援助` };
  }

  function investigateCity(state, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const c = cityById(state, cityId);
    if (!c || c.destroyed || !c.known) return { ok: false, msg: '需选择已勘探城市' };
    const hasField = (state.team || []).some((m) => m.alive && m.assignment === 'city' && m.city === c.id);
    if (!hasField) return { ok: false, msg: '需有实地行动组驻扎在该城' };
    const invCost = state.hqTalent === 'field' ? 3 : 5;
    if (state.resources < invCost) return { ok: false, msg: `调度点不足（需 ${invCost}）` };
    spendResources(state, invCost);
    c.investigated = true;
    c.audited = true;
    c.testingGap = CLAMP((c.testingGap || 0) - 1.5, 0, 5);
    if (state.analysisStarted && state.analysis < 100) state.analysis = CLAMP(state.analysis + 8, 0, 100);
    if (state.plague.code === 'Bl') {
      const bl = (state.pm?.bloodlords || []).find((b) => b.alive && b.city === c.id);
      if (bl) bl.exposed = true;
    }
    logEvent(state, '流调', `实地组完成 ${c.name} 深度调查，解析 +8% 且检测盲区大幅改善。`);
    return { ok: true, msg: `${c.name} 深度流调完成` };
  }

  function useActiveSkill(state, skillId, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const skill = (state.activeSkills || []).find((s) => s.id === skillId);
    if (!skill) return { ok: false, msg: '未找到技能' };
    const owner = (state.team || []).find((m) => m.id === skill.owner);
    if (!owner || !owner.alive) return { ok: false, msg: '技能所属队员已阵亡' };
    const chk = SkillGen ? SkillGen.validateSkill(skill) : { ok: true };
    if (!chk.ok) return { ok: false, msg: chk.reason };
    const cd = state.skillCooldowns[skill.id] || 0;
    if (cd > 0) return { ok: false, msg: `冷却中（剩余 ${cd} 周）` };
    if (state.resources < (skill.cost || 0)) return { ok: false, msg: `调度点不足（需 ${skill.cost}）` };

    const e = skill.effect || {};
    let targetCity = null;
    if (skill.layer === 'city' || e.type === 'cityStat' || e.type === 'timedCity') {
      targetCity = cityById(state, cityId);
      if (!targetCity || targetCity.destroyed || !targetCity.known) return { ok: false, msg: '请选择有效已知城市' };
    }

    spendResources(state, skill.cost || 0);
    state.skillCooldowns[skill.id] = skill.cooldownWeeks || 3;

    if (e.type === 'globalStat') {
      if (e.analysis && state.analysisStarted) state.analysis = CLAMP(state.analysis + e.analysis, 0, 100);
      if (e.research && state.policies.research) state.research = CLAMP(state.research + e.research, 0, 100);
      if (e.research && state.plague.code === 'N') state.pm.killSwitch = CLAMP((state.pm.killSwitch || 0) + e.research, 0, 100);
      if (e.authority) state.authority = CLAMP(state.authority + e.authority, 0, 100);
      if (e.resources) state.resources = ROUND(Math.max(0, state.resources + e.resources), 1);
      if (e.panic) aliveCities(state).forEach((c) => { c.panic = CLAMP(c.panic + e.panic, 0, 1); });
      if (e.nonCompliance) aliveCities(state).forEach((c) => { c.nonCompliance = CLAMP(c.nonCompliance + e.nonCompliance, 0, 1); });
    } else if (e.type === 'cityStat' && targetCity) {
      if (e.infected) { targetCity.infected = CLAMP(targetCity.infected + e.infected, 0, 1); normalizeCityCompartments(targetCity); }
      if (e.panic) targetCity.panic = CLAMP(targetCity.panic + e.panic, 0, 1);
      if (e.nonCompliance) targetCity.nonCompliance = CLAMP(targetCity.nonCompliance + e.nonCompliance, 0, 1);
      if (e.capacityAdd) targetCity.capacityAdd = CLAMP((targetCity.capacityAdd || 0) + e.capacityAdd, 0, 1.5);
      if (e.testingGap) targetCity.testingGap = CLAMP((targetCity.testingGap || 0) + e.testingGap, 0, 5);
      if (e.analysis && state.analysisStarted) state.analysis = CLAMP(state.analysis + e.analysis, 0, 100);
      if (e.spore) targetCity.spore = CLAMP((targetCity.spore || 0) + e.spore, 0, 100);
      if (e.overgrowth) targetCity.overgrowth = CLAMP((targetCity.overgrowth || 0) + e.overgrowth, 0, 100);
      targetCity.investigated = true;
      targetCity.audited = true;
      if (state.plague.code === 'Pn') targetCity.latentExposed = true;
    } else if (e.type === 'timedCity' && targetCity) {
      if (e.key === 'preciseLockdown') {
        targetCity.preciseLockdownWeeks = Math.max(targetCity.preciseLockdownWeeks || 0, e.weeks || 3);
      }
    } else if (e.type === 'timedState') {
      state.timedBuffs[e.key] = Math.max(state.timedBuffs[e.key] || 0, e.weeks || 3);
    }

    logEvent(state, '技能', `${owner.name} 发动【${skill.name}】${targetCity ? '（' + targetCity.name + '）' : ''}。`);
    return { ok: true, msg: `${owner.name} 发动了「${skill.name}」` };
  }

  function usePlagueAction(state, actionName, cityId) {
    if (state.outcome) return { ok: false, msg: '本局已结束' };
    const driver = Plagues.get(state.plague.code);
    const fn = driver?.actions?.[actionName];
    if (!fn) return { ok: false, msg: '当前病原无此专属操作' };
    const c = cityId ? cityById(state, cityId) : null;
    const res = fn.call(driver, state, c, makeCtx(state));
    if (res?.ok) {
      if (state._data) recomputeEconomy(state, state._data);
      checkOutcome(state);
    }
    return res;
  }

  /* ---------------- weekly simulation steps ---------------- */

  function makeCtx(state) {
    return {
      log: (tag, text) => logEvent(state, tag, text),
      newsOnce: (key, text) => newsOnce(state, key, text),
      techVal: (key, branch) => techVal(state, key, branch),
    };
  }

  function updateLabsAndKnowledge(state) {
    // 实验室竣工
    const ready = (state.labBuilds || []).filter((b) => b.readyWeek <= state.week);
    state.labBuilds = (state.labBuilds || []).filter((b) => b.readyWeek > state.week);
    for (const b of ready) {
      if (!state.labSites.includes(b.cityId)) {
        state.labSites.push(b.cityId);
        const c = cityById(state, b.cityId);
        logEvent(state, '实验室', `${c?.name || b.cityId} 战地实验室竣工启用！`);
      }
    }

    // 实地组侦察未勘探城市（1 周解锁，绿蚀高置换城需 2 周；前沿授权天赋永远 1 周）
    for (const c of aliveCities(state)) {
      if (c.known) continue;
      const scouts = (state.team || []).filter((m) => m.alive && m.assignment === 'city' && m.city === c.id);
      if (!scouts.length) continue;
      c.reconWeeks = (c.reconWeeks || 0) + scouts.length;
      const needed = (c.overgrowth || 0) >= 60 && state.hqTalent !== 'field' ? 2 : 1;
      if (c.reconWeeks >= needed) {
        c.known = true;
        state.resources = ROUND((state.resources || 0) + 4, 1);
        logEvent(state, '侦察', `实地组完成 ${c.name} 勘探，实时数据已接入指挥网（+4 调度点）。`);
      }
    }

    // 实验室驻守科研人力统计（区分科研专家/医疗官/普通队员效能）
    let labStaffPower = 0;
    let staffedLabCount = 0;
    let emptyLabs = 0;
    let scienceCityBonus = 0;
    for (const cid of state.labSites || []) {
      const c = cityById(state, cid);
      if (!c || c.destroyed || c.lost) continue;
      const labOps = (state.team || []).filter((m) => m.alive && m.assignment === 'lab' && m.city === cid);
      if (labOps.length > 0) {
        staffedLabCount += 1;
        for (const m of labOps) {
          if (m.perk === 'research' || /科研|实验/.test(String(m.role || ''))) labStaffPower += 0.9;
          else if (m.perk === 'medical') labStaffPower += 0.65;
          else labStaffPower += 0.55;
        }
        scienceCityBonus += cityMod(c, 'research') / 100;
      } else {
        emptyLabs += 1;
      }
    }

    const fastMult = state.cheat?.active?.fastResearch ? 3 : 1;
    const hqSci = hqSafe(state) && state.hqTalent === 'science' ? 1.3 : 1;
    const chronoPace = state.plague.code === 'T' ? (state.pm?.paceFactor || 1) : 1;
    const rawLabPower = (staffedLabCount > 0 ? (0.85 + labStaffPower) : 0.4) + emptyLabs * 0.14;
    const labPower = state.hqTalent === 'mobile' ? Math.max(0.9, rawLabPower) : rawLabPower;
    const sciMult = labPower * (1 + scienceCityBonus) * hqSci * chronoPace * fastMult;

    // 病原初步识别（受实验室加速！不再是死等第 3 周）
    if (!state.known) {
      state.identProgress = CLAMP((state.identProgress || 0) + 28 * labPower, 0, 100);
      if (state.identProgress >= 100 || state.week >= 4) {
        state.known = true;
        state.analysisStarted = true;
        const first = state.plague.misdiagnosis ? `初判为「${state.plague.misdiagnosis}」（待复核）。` : `确认为「${state.plague.name}」。`;
        logEvent(state, '识别', `第 ${state.week} 周病原完成初步分离：${first}`);
        newsOnce(state, 'known', `病原体初步分离完成：${first}`);
      }
    }

    // 复核确认真实瘟疫身份
    if (state.known && !state.pathogenConfirmed) {
      const confirmWeek = state.plague.confirmWeek || 3;
      if (!state.plague.misdiagnosis || state.week >= confirmWeek) {
        state.pathogenConfirmed = true;
        const rev = state.plague.misdiagnosis ? `推翻「${state.plague.misdiagnosis}」初判！正式确认病原为【${state.plague.name}】！` : `确认【${state.plague.name}】全序列。`;
        logEvent(state, '复核', rev);
        newsOnce(state, 'confirmed-' + state.plague.code, rev);
      }
    }

    // 样本解析 (0 -> 100%)
    if (state.analysisStarted && state.analysis < 100) {
      const rate = 4.4 * sciMult * (1 + techVal(state, 'analysisRate', 'any') / 100)
        * talentModifier(state, 'analysisMult') * talentModifier(state, 'analysisRate');
      state.analysis = CLAMP(state.analysis + rate, 0, 100);
    }

    // 疫苗研发与量产 (仅支持常规疫苗的瘟疫)
    if (state.plague.vaccineAvailable !== false) {
      if (state.policies.research && state.analysis >= 40 && state.research < 100) {
        const resRate = 2.0 * sciMult * (1 + techVal(state, 'researchRate', 'vaccine') / 100)
          * talentModifier(state, 'researchMult') * talentModifier(state, 'researchRate');
        state.research = CLAMP(state.research + resRate, 0, 100);
      }
      if (state.policies.manufacturing && state.research >= 35 && state.manufacturing < 100) {
        const mfgRate = 2.3 * (0.7 + 0.3 * sciMult) * (1 + techVal(state, 'manufacturing', 'vaccine') / 100);
        state.manufacturing = CLAMP(state.manufacturing + mfgRate, 0, 100);
      }
      // 真实按城疫苗接种推进（不再是 3 周假胜利！）
      if (state.research >= 100 && state.manufacturing >= 100) {
        if (!state.deployed) {
          state.deployed = true;
          logEvent(state, '疫苗投放', '疫苗研发与产能双双就绪，全球分批接种正式启动！');
          newsOnce(state, 'vaccine-deploy', '首批量产疫苗抵港，全球重点城市启动大规模接种。');
        }
        state.deploymentWeeks += 1;
        const vaxTech = techVal(state, 'vaccination', 'vaccine') / 1000;
        for (const c of aliveCities(state)) {
          if (c.lost) continue;
          const speed = (0.075 + c.medical * 0.03 + vaxTech) * (c.routesBlocked ? 0.45 : 1) * (1 - c.nonCompliance * 0.35);
          c.vaccinated = CLAMP(c.vaccinated + Math.max(0.025, speed), 0, 1);
          // 高接种率直接压低活跃感染
          if (c.vaccinated > 0.4 && c.infected > 0) {
            const cleared = c.infected * (0.28 * c.vaccinated);
            c.infected = Math.max(0, c.infected - cleared);
            c.recovered += cleared;
            normalizeCityCompartments(c);
          }
        }
      }
    }
  }

  function updateCitiesSEIRD(state, data) {
    const driver = Plagues.get(state.plague.code);
    const traits = state.plague.traits;
    const alive = aliveCities(state);
    const dSpec = difficultySpec(state, data);

    const masksMult = state.policies.masks ? 0.84 : 1;
    const hospitalMult = state.policies.hospital ? 1.32 : 1;
    const testingAdd = state.policies.testing ? 0.22 : 0;
    const aidOn = !!state.policies.aid;
    const hasLabMedic = (state.team || []).some((m) => m.alive && m.assignment === 'lab' && m.perk === 'medical' && hasLab(state, m.city));
    const hasHqAuthor = (state.team || []).some((m) => m.alive && m.assignment === 'hq' && (m.perk === 'author' || m.perk === 'authority'));
    const hqMedicalSafe = hqSafe(state) && state.hqTalent === 'medical';
    const hqStabSafe = hqSafe(state) && state.hqTalent === 'stability';

    // 1. 各城 SEIRD 严格守恒步进
    for (const c of alive) {
      const stationed = (state.team || []).filter((m) => m.alive && m.assignment === 'city' && m.city === c.id);
      const hasFieldOp = stationed.length > 0;
      const hasFieldCmd = stationed.some((m) => m.perk === 'authority' || /控制|指挥|反恐|安保/.test(String(m.role || '')));
      const hasFieldMedic = stationed.some((m) => m.perk === 'medical');
      const hasFieldEcon = stationed.some((m) => m.perk === 'resources');

      c.testing = CLAMP(
        (0.08 + testingAdd + (c.toggles.alert ? 0.1 : 0) + techVal(state, 'detectRate', 'detect') / 100)
          * (1 + cityMod(c, 'detect') / 100)
          * (hasFieldOp ? 1.35 : 1)
          * talentModifier(state, 'detectMult')
          * Math.max(0.45, 1 - (c.testingGap || 0) * 0.1),
        0.02,
        1
      );

      let rates = {
        betaMult: masksMult * (state.cheat?.active?.sterile ? 0.4 : 1) * (dSpec.spreadMult || 1),
        fatalityMult: (state.timedBuffs.fatalityWeeks > 0 ? 0.55 : 1)
          * (dSpec.lethalityMult || 1)
          * (hqMedicalSafe ? 0.85 : 1)
          * (hasLabMedic ? 0.92 : 1)
          * (hasFieldMedic ? 0.78 : 1),
        capacityMult: hospitalMult
          * (1 + (c.capacityAdd || 0))
          * (1 + techVal(state, 'medicalCapacity', 'medical') / 100)
          * (hqMedicalSafe && c.id === state.hqCity ? 1.45 : 1)
          * (hasFieldMedic ? 1.25 : 1)
          * (hasFieldOp && !hasFieldMedic ? 1.12 : 1)
          / Math.max(0.65, talentModifier(state, 'hospitalLoadMult')),
        panicMult: (hqStabSafe ? 0.8 : 1) * (hasHqAuthor ? 0.9 : 1) * talentModifier(state, 'panicMult'),
        vaccineProtection: 0.78,
        latentConversion: 0.1,
      };

      // 先计算基础负荷供 B 等驱动器判断
      const baseCap = 0.06 * c.medical * rates.capacityMult * (1 + cityMod(c, 'capacity') / 100) * Math.max(0.5, 1 - (c.supplyShortage || 0) * 0.09);
      c.hospitalLoad = baseCap > 0 ? c.infected / baseCap : 0;

      if (driver.modifyCityRates) rates = driver.modifyCityRates(state, c, rates);

      const finalCap = 0.06 * c.medical * rates.capacityMult * (1 + cityMod(c, 'capacity') / 100) * Math.max(0.5, 1 - (c.supplyShortage || 0) * 0.09);
      c.hospitalLoad = finalCap > 0 ? c.infected / finalCap : 0;
      state.stats.peakHospitalLoad = Math.max(state.stats.peakHospitalLoad, c.hospitalLoad);

      // 城市局部管控折减 + 实地驻守 + 精准封控技能
      const complianceEff = c.shadowTerritory ? 0.45 : (1 - c.nonCompliance * 0.45);
      if (c.toggles.lockdown && !c.lost) rates.betaMult *= 1 - 0.56 * complianceEff;
      if ((c.preciseLockdownWeeks || 0) > 0) {
        rates.betaMult *= 0.4;
        c.preciseLockdownWeeks -= 1;
      }
      if (hasFieldOp) rates.betaMult *= hasFieldCmd ? 0.78 : 0.84;
      if (c.toggles.alert) rates.betaMult *= 0.94;
      rates.betaMult *= 1 - 0.22 * c.testing * complianceEff;
      rates.betaMult *= Math.max(0.08, 1 - rates.vaccineProtection * c.vaccinated);
      rates.betaMult *= Math.max(0.25, 1 - techVal(state, 'spreadSuppression', 'any') / 120);
      rates.betaMult *= talentModifier(state, 'betaMult');

      // 周刻度传染率、康复率、致死率
      const beta = (0.14 + 0.075 * traits.infectivity) * (0.78 + 0.35 * c.density) * (1 + cityMod(c, 'spread') / 100) * rates.betaMult;
      const gamma = (0.16 + c.testing * 0.08 + (state.policies.hospital ? 0.03 : 0) + (c.clearTeam ? 0.05 : 0) + (state.timedBuffs.fatalityWeeks > 0 ? 0.04 : 0)) * (c.lost ? 0.65 : 1);
      const overloadPenalty = Math.max(0, c.hospitalLoad - 1) * 0.45 * (hqMedicalSafe ? 0.75 : 1);
      const fatality = CLAMP(
        (0.004 + 0.011 * Math.max(0, traits.lethality - 1))
          * (1 + overloadPenalty)
          * Math.max(0.2, 1 - 0.55 * c.vaccinated)
          * rates.fatalityMult
          * talentModifier(state, 'fatalityMult'),
        0,
        0.45
      );

      normalizeCityCompartments(c);
      const S = c.susceptible;

      let newExposed = 0;
      let newInf = 0;
      if (driver.useLatentCompartment) {
        // Pn 朊毒体：先入潜伏仓 L，再缓慢转入显性感染 I
        const infForce = beta * S * (c.infected + c.latent * 0.55);
        newExposed = Math.min(S, infForce);
        const convert = Math.min(c.latent, c.latent * rates.latentConversion);
        c.latent = c.latent + newExposed - convert;
        newInf = convert;
      } else {
        newInf = Math.min(S, beta * S * c.infected);
      }

      // 严格保证 newDead + newRec <= c.infected
      const totalExitRate = Math.min(0.92, gamma + fatality);
      const scale = (gamma + fatality) > 0 ? totalExitRate / (gamma + fatality) : 0;
      const newDead = c.infected * fatality * scale;
      const newRec = c.infected * gamma * scale;

      c.newInfectionsThisWeek = newInf;
      c.deathsThisWeek = newDead;
      c.infected = Math.max(0, c.infected + newInf - newDead - newRec);
      c.recovered += newRec;
      c.dead += newDead;

      // 武装清剿额外压制丧尸残余
      if (state.plague.code === 'Z' && state.pathogenConfirmed && (c.clearTeam || Object.keys(state.tech || {}).some((k) => k.startsWith('A-')))) {
        const sweep = c.infected * (c.clearTeam ? 0.35 : 0.14);
        c.infected = Math.max(0, c.infected - sweep);
        c.recovered += sweep;
      }
      // 极低残留清零阈值（避免指数衰减永远到不了 0；若有活跃丧尸/非人宿主则不自动清零）
      const zeroCut = state.plague.code === 'Z' ? 0.0002 : 0.00008;
      if (c.infected < zeroCut && (c.spore || 0) < 12 && !c.shadowTerritory && (c.zombieDensity || 0) < 12 && (c.primateColony || 0) < 15 && (c.marinePod || 0) < 15) {
        c.recovered += c.infected;
        c.infected = 0;
      }
      normalizeCityCompartments(c);

      // 经济、恐慌、抵触更新（统一周刻度）
      const borderPen = talentModifier(state, 'borderEconPenalty');
      let dEcon = -0.012 * c.infected - 0.003 * c.panic;
      if (c.toggles.lockdown) dEcon -= 0.008 * talentModifier(state, 'lockdownEconomyPenalty');
      if (c.toggles.closeAir) dEcon -= 0.003 * borderPen;
      if (c.toggles.closeSea) dEcon -= 0.003 * borderPen;
      if (c.toggles.closeLand) dEcon -= 0.002 * borderPen;
      if (hasFieldEcon && dEcon < 0) dEcon *= 0.5;
      if (aidOn) dEcon += 0.005;
      else if (c.infected < 0.005 && !c.toggles.lockdown) dEcon += 0.003;
      c.economy = CLAMP(c.economy + dEcon, 0.05, 1);

      let dPanic = (newDead * 8 + Math.max(0, c.hospitalLoad - 1) * 0.025) * rates.panicMult * (hasFieldOp ? 0.78 : 1);
      if (aidOn) dPanic -= 0.012;
      else if (c.infected < 0.003) dPanic -= 0.008;
      c.panic = CLAMP(c.panic + dPanic, 0, 1);

      const ncGrowMult = talentModifier(state, 'ncMult')
        * (state.hqTalent === 'media' ? 0.75 : 1)
        * (hasFieldCmd ? 0.7 : (hasFieldOp ? 0.8 : 1));
      let dNc = 0;
      if (c.toggles.lockdown) dNc += 0.032 * (aidOn ? 0.65 : 1) * ncGrowMult;
      if (c.toggles.closeAir) dNc += 0.006 * ncGrowMult;
      if (c.toggles.closeSea) dNc += 0.005 * ncGrowMult;
      if (c.toggles.closeLand) dNc += 0.006 * ncGrowMult;
      if (aidOn) dNc -= 0.018;
      if (c.targetedAidWeeks > 0) { dNc -= 0.03; c.targetedAidWeeks -= 1; }
      dNc -= techVal(state, 'compliance', 'voice') / 600;
      dNc += (c.rivalry || 0) * 0.004;
      if (!c.toggles.lockdown && c.panic < 0.35) dNc -= 0.008;
      c.nonCompliance = CLAMP(c.nonCompliance + dNc, 0, 1);

      // 非 Bl / T 时直接同步遥测值
      if (state.plague.code !== 'T' && state.plague.code !== 'Bl') {
        c.reportedInfected = c.infected;
        c.reportedDead = c.dead;
        c.reportedPanic = c.panic;
      }

      // 失守判定（感染极高 + 医疗崩溃 + 抵触失控）
      if (!c.lost && c.infected > 0.36 && c.hospitalLoad > 2.2 && c.nonCompliance > 0.72) {
        c.lost = true;
        if (!state.stats.lostCities.includes(c.id)) state.stats.lostCities.push(c.id);
        state.authority = CLAMP(state.authority - 7, 0, 100);
        logEvent(state, '城市失守', `${c.name} 医疗与秩序同时崩溃，进入失守状态！`);
      } else if (c.lost && c.infected < 0.04 && (c.clearTeam || c.vaccinated > 0.65)) {
        c.lost = false;
        logEvent(state, '秩序恢复', `${c.name} 感染回落，重新恢复指挥链路。`);
      }
    }

    // 2. 跨城交通传播（海/陆/空 + 断航/绿蚀封锁折减）
    for (const conn of data.connections || []) {
      const a = cityById(state, conn.a);
      const b = cityById(state, conn.b);
      if (!a || !b || a.destroyed || b.destroyed) continue;
      spreadAcrossEdge(state, a, b, conn.mode, driver);
      spreadAcrossEdge(state, b, a, conn.mode, driver);
    }

    state.stats.peakInfectedPct = Math.max(state.stats.peakInfectedPct, avgInfection(state));
  }

  function spreadAcrossEdge(state, from, to, mode, driver) {
    const sourceLoad = driver.useLatentCompartment ? (from.infected + from.latent * 0.6) : from.infected;
    if (sourceLoad < 0.003 || from.routesBlocked || to.routesBlocked) return;
    let mult = 1;
    if (mode === 'air' && (from.toggles.closeAir || to.toggles.closeAir)) mult *= 0.06;
    if (mode === 'sea' && (from.toggles.closeSea || to.toggles.closeSea)) mult *= 0.08;
    if (mode === 'land' && (from.toggles.closeLand || to.toggles.closeLand)) mult *= 0.18;
    if (mode === 'sea') mult *= 1 + cityMod(from, 'seaSpread') / 100;
    mult *= Math.max(0.25, 1 - techVal(state, 'movementControl', 'contain') * 0.04);
    mult *= talentModifier(state, 'inputMult');
    const seed = 0.0022 * sourceLoad * (1 - to.vaccinated * 0.85) * (1 - to.testing * 0.35) * mult;
    if (seed <= 0.00002) return;
    const add = Math.min(to.susceptible, seed);
    if (driver.useLatentCompartment) to.latent += add;
    else to.infected += add;
    normalizeCityCompartments(to);
  }

  function updateAuthorityAndEconomy(state, data) {
    const alive = aliveCities(state);

    // 1. 全域稳定度（未勘探城市同样按 65% 暗流权重扣分，彻底封死“不侦察稳赢”漏洞！）
    let dDeaths = 0;
    let dOverload = 0;
    let dLost = 0;
    let dPanic = 0;
    for (const c of alive) {
      const weight = c.known ? 1.0 : 0.65;
      const deadK = (c.deathsThisWeek || 0) * c.population * 1000; // 千人
      dDeaths -= Math.min(1.6, deadK * 0.012) * weight;
      if (c.hospitalLoad > 1.15) dOverload -= 0.16 * weight;
      if (c.lost) dLost -= 0.9;
      if (c.panic > 0.6) dPanic -= 0.08 * weight;
    }

    let dBonus = 0;
    if (hqSafe(state) && state.hqTalent === 'stability') dBonus += 0.8;
    if (state.hqTalent === 'media' && state.week <= 8) dBonus += 1.2;
    for (const m of state.team || []) {
      if (!m.alive || m.assignment !== 'hq') continue;
      if (m.perk === 'author' || m.perk === 'authority') dBonus += 0.35;
      else if (m.perk !== 'resources') dBonus += 0.15;
    }
    if (state.policies.authority) dBonus += 0.65;
    if (state.policies.aid) dBonus += 0.35;
    dBonus += techVal(state, 'compliance', 'voice') * 0.015;
    // 疫情很轻且无失守时稳定度缓慢回暖
    if (avgInfection(state) < 0.004 && dLost === 0 && dOverload === 0) dBonus += 0.35;

    const netAuth = dDeaths + dOverload + dLost + dPanic + dBonus;
    state.authority = CLAMP(state.authority + netAuth, state.cheat?.active?.stability ? 85 : 0, 100);
    state.authorityBreakdown = {
      deaths: ROUND(dDeaths, 2),
      overload: ROUND(dOverload, 2),
      lost: ROUND(dLost, 2),
      panic: ROUND(dPanic, 2),
      bonus: ROUND(dBonus, 2),
      net: ROUND(netAuth, 2),
    };

    // 2. 经济与维护费闭环（可逆停用政策 + 研发完结自动免维护 + 零点财政熔断防死锁）
    let eco = computeEconomyBreakdown(state, data);
    const suspended = [];

    // 若调度点已见底且本周仍为负收支：触发财政赤字熔断，优先暂停低优先级城控与非核心全局措施
    if ((state.resources || 0) <= 0 && eco.netIncome < 0) {
      const aliveSorted = [...alive].sort((a, b) => (a.infected || 0) - (b.infected || 0));
      const toggleOrder = [
        ['closeLand', '断陆'],
        ['closeSea', '断海'],
        ['closeAir', '断航'],
        ['lockdown', '局部封锁'],
      ];
      for (const [tk, label] of toggleOrder) {
        if (eco.netIncome >= 0.5) break;
        for (const c of aliveSorted) {
          if (eco.netIncome >= 0.5) break;
          if (c.toggles?.[tk]) {
            c.toggles[tk] = false;
            suspended.push(`${c.name}·${label}`);
            eco = computeEconomyBreakdown(state, data);
          }
        }
      }
      const policyOrder = ['martial_law', 'armed_quarantine', 'authority', 'aid', 'hospital', 'masks', 'testing', 'manufacturing', 'research'];
      for (const pid of policyOrder) {
        if (eco.netIncome >= 0.5) break;
        if (state.policies?.[pid]) {
          state.policies[pid] = false;
          suspended.push(actionById(data, pid)?.name || pid);
          eco = computeEconomyBreakdown(state, data);
        }
      }
      if (suspended.length) {
        logEvent(state, '财政熔断', `调度点见底且处于赤字，已自动暂停【${suspended.slice(0, 4).join('、')}${suspended.length > 4 ? ' 等' : ''}】止损，当前周净收支 ${eco.netIncome >= 0 ? '+' : ''}${eco.netIncome}/周。`);
      }
    }

    let effectiveNet = eco.netIncome;
    let emergencyGrant = 0;
    if ((state.resources || 0) <= 0 && effectiveNet < 0) {
      // 极端绝境保底：即使无措施可停（如暗影领地抽血/高实验室），也不允许 0 点长期负周收支死锁
      emergencyGrant = ROUND(1.5 - effectiveNet, 1);
      effectiveNet = 1.5;
    }

    state.resources = ROUND(Math.max(0, (state.resources || 0) + effectiveNet), 1);
    state.economySummary = {
      ...eco,
      grossIncome: ROUND(eco.grossIncome + emergencyGrant, 1),
      netIncome: ROUND(effectiveNet, 1),
      emergencyGrant,
      circuitBroken: suspended.length > 0 || emergencyGrant > 0,
      suspendedItems: suspended,
    };
  }

  function computeEconomyBreakdown(state, data) {
    const alive = aliveCities(state);
    const avgEcon = alive.length ? alive.reduce((n, c) => n + c.economy, 0) / alive.length : 0;
    state.recession = avgEcon < 0.25 ? 3 : avgEcon < 0.38 ? 2 : avgEcon < 0.48 ? 1 : 0;
    const avgShortage = alive.length ? alive.reduce((n, c) => n + (c.supplyShortage || 0), 0) / alive.length : 0;

    const dSpec = difficultySpec(state, data);
    let gross = (10.0 + avgEcon * 11.2) * (dSpec.incomeMult || 1) * Math.max(0.65, 1 - state.recession * 0.08 - avgShortage * 0.04);
    if (hqSafe(state) && state.hqTalent === 'dispatch') gross += 3.0;
    let hqHasResourcesOp = false;
    for (const m of state.team || []) {
      if (!m.alive || m.assignment !== 'hq') continue;
      if (m.perk === 'resources') { gross += 1.2; hqHasResourcesOp = true; }
      else if (m.perk !== 'author' && m.perk !== 'authority') gross += 0.4;
    }
    if (state.cheat?.incomeBonus) gross += state.cheat.incomeBonus;

    let policyCost = 0;
    const activePolicies = [];
    const stockpileMult = (state.hqTalent === 'stockpile' && state.week <= 6) ? 0.5 : 1;
    const hqUpkeepMult = (hqHasResourcesOp ? 0.92 : 1) * stockpileMult;
    for (const [pid, on] of Object.entries(state.policies || {})) {
      if (!on) continue;
      const up = ROUND(policyUpkeep(state, data, pid) * hqUpkeepMult, 1);
      policyCost += up;
      activePolicies.push({ id: pid, name: actionById(data, pid)?.name || pid, upkeep: up });
    }

    let cityCost = 0;
    let specUpkeep = 0;
    const activeCityToggles = [];
    for (const c of alive) {
      let cUp = 0;
      if (c.toggles?.lockdown) { cUp += 1.4; activeCityToggles.push({ cityId: c.id, cityName: c.name, key: 'lockdown', label: '局部封锁', upkeep: 1.4 }); }
      if (c.toggles?.closeAir) { cUp += 0.45; activeCityToggles.push({ cityId: c.id, cityName: c.name, key: 'closeAir', label: '断航', upkeep: 0.45 }); }
      if (c.toggles?.closeSea) { cUp += 0.4; activeCityToggles.push({ cityId: c.id, cityName: c.name, key: 'closeSea', label: '断海', upkeep: 0.4 }); }
      if (c.toggles?.closeLand) { cUp += 0.35; activeCityToggles.push({ cityId: c.id, cityName: c.name, key: 'closeLand', label: '断陆', upkeep: 0.35 }); }
      const sUp = (c.specialLevel || 0) * 0.35;
      specUpkeep += sUp;
      cUp += sUp;
      cityCost += cUp;
    }

    const labCostTotal = Math.max(0, (state.labSites?.length || 0) - 1) * 0.35;
    const shadowDrain = state.plague?.code === 'Bl' ? (state.pm?.shadowTerritories || 0) * 0.55 : 0;
    const upkeep = policyCost + cityCost + labCostTotal + shadowDrain;
    const net = Math.max(-4, gross - upkeep);

    return {
      grossIncome: ROUND(gross, 1),
      upkeep: ROUND(upkeep, 1),
      netIncome: ROUND(net, 1),
      policyUpkeep: ROUND(policyCost, 1),
      cityUpkeep: ROUND(cityCost, 1),
      specUpkeep: ROUND(specUpkeep, 1),
      labUpkeep: ROUND(labCostTotal, 1),
      shadowDrain: ROUND(shadowDrain, 1),
      activePolicies,
      activeCityToggles,
      emergencyGrant: 0,
      circuitBroken: false,
      suspendedItems: [],
    };
  }

  function recomputeEconomy(state, data) {
    if (!state) return null;
    state.economySummary = computeEconomyBreakdown(state, data || state._data);
    return state.economySummary;
  }

  /* ---------------- dilemmas, delayed consequences & events ---------------- */

  function processDelayedConsequences(state) {
    const due = (state.delayedConsequences || []).filter((d) => d.week <= state.week);
    state.delayedConsequences = (state.delayedConsequences || []).filter((d) => d.week > state.week);
    for (const item of due) {
      applyEffects(state, item.effects || []);
      logEvent(state, '延迟后果', item.text || '早期决策的滞后代价开始显现。');
    }
  }

  function applyEffects(state, effects, targetCity) {
    const alive = aliveCities(state);
    for (const ef of effects || []) {
      const d = Number(ef.delta || 0);
      if (ef.target === 'authority') state.authority = CLAMP(state.authority + d, 0, 100);
      else if (ef.target === 'resources') state.resources = ROUND(Math.max(0, state.resources + d), 1);
      else if (ef.target === 'research') state.research = CLAMP(state.research + d, 0, 100);
      else if (ef.target === 'manufacturing') state.manufacturing = CLAMP(state.manufacturing + d, 0, 100);
      else if (ef.target === 'analysis') state.analysis = CLAMP(state.analysis + d, 0, 100);
      else if (['panic', 'nonCompliance', 'economy', 'infected', 'infection', 'capacityAdd', 'vaccinatedAdd'].includes(ef.target)) {
        const key = ef.target === 'infection' ? 'infected' : ef.target;
        const maxVal = key === 'capacityAdd' ? 2 : 1;
        const list = (ef.scope === 'city' && targetCity) ? [targetCity] : (ef.city ? [cityById(state, ef.city)].filter(Boolean) : alive);
        for (const c of list) {
          c[key] = CLAMP((c[key] || 0) + d, 0, maxVal);
          if (key === 'infected' || key === 'vaccinatedAdd') {
            if (key === 'vaccinatedAdd') c.vaccinated = CLAMP((c.vaccinated || 0) + d, 0, 1);
            normalizeCityCompartments(c);
          }
        }
      } else if (ef.target === 'city.lost' && ef.city) {
        const tc = cityById(state, ef.city);
        if (tc) tc.lost = !!ef.value;
      } else if (['teamHp', 'teamSp', 'teamStamina'].includes(ef.target)) {
        const prop = ef.target === 'teamHp' ? 'hp' : (ef.target === 'teamSp' ? 'sp' : 'stamina');
        for (const m of state.team || []) {
          if (!ef.who || ef.who === 'all' || m.id === ef.who) {
            m[prop] = CLAMP((m[prop] ?? 80) + d, 0, 100);
            if (prop === 'hp' && m.hp <= 0) m.alive = false;
          }
        }
      }
    }
  }

  function triggerDilemmasAndEvents(state, data) {
    if (state.pending) return;
    const dilemmas = (Array.isArray(state.scenarioDilemmas) && state.scenarioDilemmas.length) ? state.scenarioDilemmas : (data.dilemmas || []);
    const events = (Array.isArray(state.scenarioEvents) && state.scenarioEvents.length) ? state.scenarioEvents : (data.events || []);
    for (const d of dilemmas) {
      if (state.dilemmasTriggered[d.id]) continue;
      if (state.week >= (d.day || 999)) {
        state.dilemmasTriggered[d.id] = true;
        if (state.interactive) {
          state.pending = { kind: 'dilemma', item: d };
          return;
        }
        resolvePendingChoice(state, 'dilemma', d, d.options?.[0]?.id || 'A');
      }
    }
    for (const ev of events) {
      if (state.eventsTriggered[ev.id]) continue;
      if (state.week >= (ev.day || 999)) {
        state.eventsTriggered[ev.id] = true;
        if (state.interactive) {
          state.pending = { kind: 'event', item: ev };
          return;
        }
        resolvePendingChoice(state, 'event', ev, ev.choices?.[0]?.id || 'A');
      }
    }
  }

  function resolvePending(state, choiceId) {
    if (!state.pending) return { ok: false, msg: '当前无待处理事件' };
    const { kind, item } = state.pending;
    state.pending = null;
    return resolvePendingChoice(state, kind, item, choiceId);
  }

  function resolvePendingChoice(state, kind, item, choiceId) {
    const list = kind === 'dilemma' ? item.options : item.choices;
    const opt = (list || []).find((o) => o.id === choiceId) || list?.[0];
    if (!opt) return { ok: false, msg: '无效选项' };
    applyEffects(state, opt.effects || []);
    for (const del of opt.delayed || []) {
      state.delayedConsequences.push({
        week: state.week + (del.weeks || 3),
        text: del.text,
        effects: del.effects || [],
      });
    }
    logEvent(state, kind === 'dilemma' ? '困境' : '事件', `【${item.title}】选择「${opt.text}」。`);
    return { ok: true, msg: opt.text };
  }

  /* ---------------- outcome & grading ---------------- */

  function computeGrade(state, win) {
    if (!win) return { grade: 'F', code: 'H0+P0+Q0' };
    const deadPct = totalDeaths(state) / (totalPop(state.cities) * 1e6);
    const lost = (state.cities || []).filter((c) => c.lost || c.destroyed).length;
    const score = (state.authority * 0.5) + Math.max(0, 40 - deadPct * 400) + Math.max(0, 15 - lost * 5) + (state.week < 90 ? 10 : 0);
    const grade = score >= 88 ? 'S' : score >= 74 ? 'A' : score >= 60 ? 'B' : score >= 45 ? 'C' : 'D';
    const H = deadPct < 0.01 ? 'H4' : deadPct < 0.05 ? 'H3' : deadPct < 0.15 ? 'H2' : 'H1';
    const P = state.authority >= 70 ? 'P3' : state.authority >= 45 ? 'P2' : 'P1';
    const Q = lost === 0 ? 'Q3' : lost <= 2 ? 'Q2' : 'Q1';
    return { grade, code: `${H}+${P}+${Q}` };
  }

  function checkOutcome(state) {
    if (state.outcome) return;
    const finish = (outcomeObj) => {
      state.outcome = outcomeObj;
      checkAchievements(state);
    };
    const driver = Plagues.get(state.plague.code);
    const alive = aliveCities(state);

    // 1. 外交共存胜利（Bl / R1 / R2）
    if (state.special?.contact?.agreement) {
      const g = computeGrade(state, true);
      state.outcome = {
        result: 'win',
        route: 'diplomacy',
        reason: `已与「${Special.defOf(state.plague).faction}」签署正式共存协议`,
        ...g,
      };
      logEvent(state, '终局', state.outcome.reason);
      return;
    }

    // 2. 瘟疫专属即时胜/负钩子（如 N 终止密钥广播胜 / N 覆写 100% 负 / Bl 9城暗影牧场负）
    if (driver.checkVictoryOverride) {
      const ov = driver.checkVictoryOverride(state);
      if (ov?.win) {
        const g = computeGrade(state, true);
        state.outcome = { result: 'win', route: 'special', reason: ov.reason, ...g };
        logEvent(state, '终局', ov.reason);
        return;
      }
    }
    if (driver.checkDefeatExtra) {
      const df = driver.checkDefeatExtra(state);
      if (df?.lose) {
        const g = computeGrade(state, false);
        state.outcome = { result: 'lose', route: 'special', reason: df.reason, ...g };
        logEvent(state, '终局', df.reason);
        return;
      }
    }

    // 3. 通用败局：无城可守 / 权威归零 / 全员阵亡
    if (!alive.length) {
      state.outcome = { result: 'lose', route: 'collapse', reason: '无城可守：所有城市防线已摧毁', ...computeGrade(state, false) };
      return;
    }
    if (state.authority <= 0) {
      state.outcome = { result: 'lose', route: 'authority', reason: `全局稳定度归零（第 ${state.week} 周），指挥体系瓦解`, ...computeGrade(state, false) };
      logEvent(state, '终局', state.outcome.reason);
      return;
    }
    if ((state.team || []).every((m) => !m.alive)) {
      state.outcome = { result: 'lose', route: 'team', reason: '特别行动组全员阵亡', ...computeGrade(state, false) };
      return;
    }

    // 4. 真实感染清零或全员接种胜利（必须满足本瘟疫专属额外条件，且非疫苗路线清零需先完成 80%+ 样本解析）
    const isSpecialClearOnly = ['N', 'Bl'].includes(state.plague.code);
    const allZero = state.pathogenConfirmed && !isSpecialClearOnly && state.analysis >= 80 && alive.every((c) => !c.lost && c.infected <= 0.0002);
    const vaxCoverage = avgVaccination(state);
    const maxInf = Math.max(...alive.map((c) => c.infected), 0);
    const allVaccinated = state.plague.vaccineAvailable !== false && state.deployed && vaxCoverage >= 0.85 && maxInf <= 0.025;

    if (allZero || allVaccinated) {
      const extra = driver.checkVictoryExtra ? driver.checkVictoryExtra(state) : { ok: true };
      if (extra.ok) {
        const g = computeGrade(state, true);
        const route = allVaccinated ? 'vaccine' : 'eradication';
        const reason = allVaccinated
          ? `全球接种率达 ${Math.round(vaxCoverage * 100)}%，${state.plague.name}传播链彻底阻断`
          : `全球活跃感染归零，成功遏制${state.plague.name}`;
        state.outcome = { result: 'win', route, reason, ...g };
        logEvent(state, '终局', reason);
        return;
      }
    }

    // 5. 时间耗尽
    if (state.week >= state.weekTotal) {
      state.outcome = { result: 'lose', route: 'timeout', reason: `第 ${state.weekTotal} 周时限耗尽，未能达成遏制或免疫目标`, ...computeGrade(state, false) };
      logEvent(state, '终局', state.outcome.reason);
    }
  }

  /* ---------------- achievements ---------------- */

  function checkAchievements(state) {
    if (state.achievementsDisabled) return;
    const add = (id) => { if (!state.achievements.includes(id)) state.achievements.push(id); };
    if (state.known) add('ACH_第一例确诊');
    if (state.cities.some((c) => c.toggles.lockdown)) add('ACH_第一次隔离');
    if (totalDeaths(state) > 0) add('ACH_首例死亡');
    if (state.policies.research) add('ACH_疫苗开始');
    if (state.research >= 50) add('ACH_疫苗过半');
    if (state.deployed) add('ACH_疫苗之王');
    if (state.week >= 100) add('ACH_百日');
    if (state.outcome?.result === 'win') {
      if ((state.team || []).every((m) => m.alive)) add('ACH_全员生还');
      if (state.stats.lostCities.length === 0) add('ACH_无城失守');
      if (state.authority >= 50) add('ACH_权威五十');
    }
  }

  /* ---------------- autopilot strategy (for balance sweeps & AI tests) ---------------- */

  function applyAutopilot(state, data, strategy) {
    if (strategy === 'passive') return;
    const alive = aliveCities(state);

    // 1. 尽早建 1-2 座实验室并派驻科研员
    if ((state.labSites.length + state.labBuilds.length) < 1 && state.resources >= labCost(state)) {
      deployLab(state, state.hqCity);
    }
    if ((state.plague.code === 'N' || state.plague.code === 'D') && (state.labSites.length + state.labBuilds.length) < 2 && state.resources >= labCost(state) + 8) {
      const second = alive.find((c) => c.known && !hasLab(state, c.id) && !state.labBuilds.some((b) => b.cityId === c.id));
      if (second) deployLab(state, second.id);
    }
    for (const m of state.team) {
      if (m.alive && m.role.includes('实验') && state.labSites.length > 0 && (!m.city || !hasLab(state, m.city))) {
        assignMember(state, m.id, 'lab', state.labSites[0]);
      }
    }

    // 2. 派实地组侦察未勘探城市
    const unknown = alive.filter((c) => !c.known);
    if (unknown.length) {
      const fielders = state.team.filter((m) => m.alive && m.role.includes('实地'));
      fielders.forEach((m, idx) => {
        const cur = cityById(state, m.city);
        if (!cur || cur.known) {
          const target = unknown[idx % unknown.length];
          if (target) assignMember(state, m.id, 'city', target.id);
        }
      });
    }

    // 3. 基础全球政策（控制维护费，只在盈余允许时购买）
    const order = state.plague.vaccineAvailable !== false
      ? ['masks', 'testing', 'research', 'manufacturing', 'aid', 'hospital', 'authority']
      : ['masks', 'testing', 'aid', 'hospital', 'authority'];
    for (const pid of order) {
      if (!state.policies[pid] && state.economySummary.netIncome > -1.5) {
        buyPolicy(state, data, pid);
      }
    }

    // 4. 瘟疫专属智能应对
    const code = state.plague.code;
    if (code === 'N') {
      if ((state.pm?.killSwitch || 0) >= 100) usePlagueAction(state, 'broadcastKillSwitch');
      buyTech(state, data, 'N-02');
      buyTech(state, data, 'N-01');
      buyTech(state, data, 'N-03');
      for (const cid of state.labSites) {
        const c = cityById(state, cid);
        if (c && c.specialLevel < 2 && state.resources >= Special.upgradeCost(c) + 10) Special.upgrade(state, c, true);
      }
    } else if (code === 'Bl') {
      buyTech(state, data, 'Bl-01');
      buyTech(state, data, 'Bl-02');
      buyTech(state, data, 'Bl-03');
      // 审计未查过的高经济城
      const suspect = alive.find((c) => !c.audited && (c.shadow >= 15 || c.hub));
      if (suspect && state.resources >= 14) usePlagueAction(state, 'auditCity', suspect.id);
      // 封航并围猎已暴露的始祖
      for (const bl of state.pm?.bloodlords || []) {
        if (!bl.alive || !bl.exposed) continue;
        const c = cityById(state, bl.city);
        if (!c) continue;
        if (!c.toggles.closeAir && state.resources >= 10) setToggle(state, data, c.id, 'closeAir', true);
        if ((state.pm.photoDisrupt || 0) >= 40 && c.toggles.closeAir && state.resources >= 16) {
          usePlagueAction(state, 'huntBloodlord', c.id);
        }
      }
      // 也可尝试外交路线
      const labCity = cityById(state, state.labSites[0]);
      if (labCity && labCity.specialLevel < 2 && state.resources >= Special.upgradeCost(labCity) + 12) Special.upgrade(state, labCity, true);
    } else if (code === 'G') {
      buyTech(state, data, 'G-01');
      buyTech(state, data, 'G-02');
      buyTech(state, data, 'G-03');
      const hotG = alive.filter((c) => c.known && (c.overgrowth || 0) >= 40).sort((a, b) => b.overgrowth - a.overgrowth)[0];
      if (hotG && state.analysis >= 80 && state.resources >= 18) usePlagueAction(state, 'dormancySpray', hotG.id);
      else if (hotG && hotG.overgrowth >= 72 && state.resources >= 14) usePlagueAction(state, 'scorchCity', hotG.id);
    } else if (code === 'Z') {
      buyTech(state, data, 'A-01');
      buyTech(state, data, 'Z-01');
      buyTech(state, data, 'Z-02');
      for (const cid of state.labSites) {
        const c = cityById(state, cid);
        if (c && c.specialLevel < 2 && state.resources >= Special.upgradeCost(c) + 8) Special.upgrade(state, c, true);
        if (c && c.specialLevel > 0 && c.defense < c.specialLevel && state.resources >= Special.defenseCost(c) + 8) Special.trainDefense(state, c);
        if (c && c.specialLevel > 0 && !c.clearTeam && state.resources >= Special.CLEAR_COST + 8) Special.trainClear(state, c);
      }
      const hotZ = alive.filter((c) => c.known && (c.zombieDensity || 0) >= 10).sort((a, b) => (b.zombieDensity || 0) - (a.zombieDensity || 0))[0];
      if (hotZ && state.resources >= 14) usePlagueAction(state, 'sweepZombies', hotZ.id);
    } else {
      // 常规/其余特殊型升级专项设施 + 关键科技
      const labCity = cityById(state, state.labSites[0]);
      if (labCity && labCity.specialLevel < 2 && state.resources >= Special.upgradeCost(labCity) + 12) Special.upgrade(state, labCity, true);
      if (labCity && labCity.specialLevel > 0 && !labCity.clearTeam && state.resources >= Special.CLEAR_COST + 12) Special.trainClear(state, labCity);
      if (code === 'F') {
        buyTech(state, data, 'F-01');
        buyTech(state, data, 'F-02');
        const sporeCity = alive.filter((c) => c.known && (c.spore || 0) >= 20).sort((a, b) => b.spore - a.spore)[0];
        if (sporeCity && state.resources >= 14) usePlagueAction(state, 'purgeSpore', sporeCity.id);
      } else if (code === 'R1') {
        const hotR1 = alive.filter((c) => c.known && (c.primateColony || 0) >= 14).sort((a, b) => (b.primateColony || 0) - (a.primateColony || 0))[0];
        if (hotR1 && state.resources >= 16) usePlagueAction(state, 'containHabitat', hotR1.id);
      } else if (code === 'R2') {
        const hotR2 = alive.filter((c) => c.known && c.coastal && (c.marinePod || 0) >= 14).sort((a, b) => (b.marinePod || 0) - (a.marinePod || 0))[0];
        if (hotR2 && state.resources >= 16) usePlagueAction(state, 'sonarDisperse', hotR2.id);
      }
      buyTech(state, data, 'D-01');
      buyTech(state, data, 'M-01');
      if (state.plague.vaccineAvailable !== false) buyTech(state, data, 'V-01');
      if (['R1', 'R2'].includes(code) && strategy === 'diplomacy') {
        if (labCity && labCity.specialLevel < 3 && state.resources >= Special.upgradeCost(labCity)) Special.upgrade(state, labCity, true);
        Special.makeContact(state);
        Special.hearDemands(state);
        Special.signAgreement(state);
      }
    }

    // 5. 局部疫情封控（有节制地开/关，防止经济与抵触爆掉）
    for (const c of alive) {
      if (!c.known) continue;
      if (c.infected > 0.05 && !c.toggles.lockdown && c.nonCompliance < 0.55 && state.resources >= 14) {
        setToggle(state, data, c.id, 'lockdown', true);
      } else if (c.toggles.lockdown && (c.infected < 0.01 || c.nonCompliance > 0.72)) {
        setToggle(state, data, c.id, 'lockdown', false);
      }
      if (c.infected > 0.08 && !c.toggles.closeAir && state.resources >= 10) setToggle(state, data, c.id, 'closeAir', true);
      else if (c.toggles.closeAir && c.infected < 0.01 && code !== 'Bl') setToggle(state, data, c.id, 'closeAir', false);
    }
  }

  /* ---------------- main weekly step ---------------- */

  function stepWeek(state, data, newsBank) {
    if (state.outcome) return state;
    state._data = data;
    if (state.interactive && state.pending) return state;

    state.week += 1;
    state.day = state.week;

    // 冷却与限时增益递减
    for (const k of Object.keys(state.skillCooldowns || {})) {
      if (state.skillCooldowns[k] > 0) state.skillCooldowns[k] -= 1;
    }
    if (state.timedBuffs?.fatalityWeeks > 0) state.timedBuffs.fatalityWeeks -= 1;

    applyTalentPerWeek(state);
    processDelayedConsequences(state);
    if (!state.interactive) applyAutopilot(state, data, state.strategy);
    if (state.outcome) return state;
    triggerDilemmasAndEvents(state, data);
    if (state.outcome || (state.interactive && state.pending)) return state;

    updateLabsAndKnowledge(state);
    updateNetwork(state, data);
    updateCitiesSEIRD(state, data);

    // 统一执行：12 瘟疫专属驱动 + Special 敌情/危机步进，并强制重新校验仓室守恒
    const ctx = makeCtx(state);
    const driver = Plagues.get(state.plague.code);
    if (driver.step) driver.step(state, ctx);
    Special.step(state, ctx);
    for (const c of state.cities) normalizeCityCompartments(c);

    updateAuthorityAndEconomy(state, data);

    // 新闻调度
    if (News && newsBank) News.tick(state, newsBank);

    // 记录近 16 周趋势快照
    state.stats.history.push({
      week: state.week,
      infectedPct: ROUND(avgInfection(state) * 100, 3),
      vaccinatedPct: ROUND(avgVaccination(state) * 100, 1),
      authority: ROUND(state.authority, 1),
      deaths: Math.round(totalDeaths(state)),
    });
    if (state.stats.history.length > 24) state.stats.history.shift();

    checkOutcome(state);
    checkAchievements(state);
    return state;
  }

  function run(data, config, newsBank) {
    const state = createState(data, config);
    while (!state.outcome && state.week < state.weekTotal) {
      stepWeek(state, data, newsBank);
    }
    checkOutcome(state);
    return { state, outcome: state.outcome };
  }

  function pathogenLabel(state) {
    if (!state || !state.known) return '未知病原';
    if (!state.pathogenConfirmed && state.plague.misdiagnosis) return state.plague.misdiagnosis;
    return state.plague.name;
  }

  function plagueMeter(state) {
    const driver = Plagues.get(state.plague.code);
    return driver.meter ? driver.meter(state) : { label: '态势', value: 0, unit: '%', sub: '' };
  }

  /**
   * 实时胜负进度清单（让玩家永远清楚“离胜利还差哪几步”）
   */
  function getVictoryChecklist(state) {
    if (!state) return [];
    const alive = aliveCities(state);
    const code = state.plague.code;
    if (!state.pathogenConfirmed && code !== 'N') {
      return [
        { label: '建设实验室并完成病原复核', met: false, text: `识别 ${Math.round(state.identProgress || 0)}% · 复核第 ${state.plague.confirmWeek || 3} 周`, pct: state.identProgress || 0 },
        { label: '勘探全部 18 座城市掌握全域态势', met: alive.every((c) => c.known), text: `${alive.filter((c) => c.known).length} / ${alive.length} 城`, pct: (alive.filter((c) => c.known).length / Math.max(1, alive.length)) * 100 },
      ];
    }

    const list = [];
    if (code === 'N') {
      const ks = Math.round(state.pm?.killSwitch || 0);
      const ov = Math.round(state.pm?.overwrite || 0);
      list.push({ label: '破译终止密钥至 100% 并广播休眠', met: !!state.pm?.broadcastDone, text: `${ks}% / 100%`, pct: ks });
      list.push({ label: '阻止底层协议覆写达到 100%（败局红线）', met: ov < 100, danger: ov >= 65, text: `当前覆写 ${ov}%`, pct: ov });
      return list;
    }
    if (code === 'Bl') {
      const aliveBL = (state.pm?.bloodlords || []).filter((b) => b.alive).length;
      const totalBL = (state.pm?.bloodlords || []).length || 3;
      const sh = state.pm?.shadowTerritories || 0;
      list.push({ label: '清除全部觉醒始祖（先断航 + 光敏破防）', met: aliveBL === 0, text: `已清除 ${totalBL - aliveBL} / ${totalBL}`, pct: ((totalBL - aliveBL) / totalBL) * 100 });
      list.push({ label: '净化所有暗影领地（≥ 9 城将和平沦陷）', met: sh === 0, danger: sh >= 5, text: `${sh} / 9 城`, pct: Math.max(0, 100 - sh * 12) });
      list.push({ label: '或走外交线：升级站至 Lv.3 签署《夜行法案》', met: !!state.special?.contact?.agreement, text: `外交阶段 ${state.special?.contact?.stage || 0} / 3`, pct: ((state.special?.contact?.stage || 0) / 3) * 100 });
      return list;
    }
    if (code === 'Z') {
      const forceUsed = Object.keys(state.tech || {}).some((k) => k.startsWith('A-')) || state.policies.armed_quarantine || state.policies.martial_law || state.cities.some((c) => (c.specialLevel || 0) > 0);
      const lostCount = alive.filter((c) => c.lost).length;
      const hostiles = (state.special?.hostiles || []).length;
      const queueLen = (state.pm?.corpseQueue || []).length;
      const undead = Math.round(state.pm?.undeadLoad || 0);
      const inf = avgInfection(state);
      list.push({ label: '样本解析 ≥ 80% 并启用武装清剿体系', met: state.analysis >= 80 && forceUsed, text: `解析 ${Math.round(state.analysis)}% · ${forceUsed ? '已武装' : '未武装'}`, pct: state.analysis >= 80 && forceUsed ? 100 : Math.min(90, state.analysis) });
      list.push({ label: '清剿游荡尸群至 ≤ 5% 且待转化遗体归零', met: undead <= 5 && queueLen === 0 && hostiles === 0 && lostCount === 0, danger: undead >= 30 || hostiles >= 2 || lostCount > 0, text: `尸群峰值 ${undead}% · 尸潮 ${hostiles} · 待转化 ${queueLen}`, pct: Math.max(0, 100 - undead) });
      list.push({ label: '活人活跃感染归零', met: inf <= 0.0002, text: `${(inf * 100).toFixed(2)}%`, pct: Math.max(0, 100 - inf * 800) });
      return list;
    }

    // 其余 9 型（含常规疫苗/清零 + 各自专属门槛）
    const vax = avgVaccination(state) * 100;
    const inf = avgInfection(state) * 100;
    list.push({
      label: '全员接种 ≥ 85% 或活跃感染归零',
      met: (state.deployed && vax >= 85 && inf <= 2.5) || inf <= 0.02,
      text: state.deployed ? `接种 ${Math.round(vax)}% · 感染 ${inf.toFixed(2)}%` : `解析 ${Math.round(state.analysis)}% · 研发 ${Math.round(state.research)}% · 产能 ${Math.round(state.manufacturing)}%`,
      pct: state.deployed ? Math.min(100, (vax / 85) * 100) : Math.min(100, (state.analysis * 0.3 + state.research * 0.4 + state.manufacturing * 0.3)),
    });
    if (code === 'B') {
      const maxLoad = Math.max(...alive.map((c) => c.hospitalLoad || 0), 0);
      const amr = Math.round(state.pm?.amr || 0);
      list.push({ label: '最高医疗负荷 ≤ 1.05× 且耐药指数 ≤ 55%', met: maxLoad <= 1.05 && amr <= 55, danger: maxLoad > 1.05 || amr > 55, text: `负荷 ${maxLoad.toFixed(2)}× · 耐药 ${amr}%`, pct: Math.max(0, 100 - amr) });
    } else if (code === 'F') {
      const sp = state.pm?.avgSpore || 0;
      list.push({ label: '解析 100% 且平均孢子残留 ≤ 8%', met: state.analysis >= 100 && sp <= 8, danger: sp > 25, text: `孢子均值 ${sp.toFixed(1)}%`, pct: Math.max(0, 100 - sp) });
    } else if (code === 'Pn') {
      const lat = (state.pm?.totalLatentPct || 0) * 100;
      list.push({ label: '隐性潜伏池压至 ≤ 0.20%', met: lat <= 0.2, danger: lat > 1.0, text: `当前 ${lat.toFixed(2)}%`, pct: Math.max(0, 100 - lat * 20) });
    } else if (code === 'D') {
      const riv = alive.reduce((n, c) => n + (c.rivalry || 0), 0) / Math.max(1, alive.length);
      list.push({ label: '解析锁定 100% 且平均都市对抗 ≤ 1.5', met: state.analysis >= 100 && riv <= 1.5, text: `对抗均值 ${riv.toFixed(1)}`, pct: Math.max(0, 100 - riv * 25) });
    } else if (code === 'T') {
      const ch = Math.round(state.pm?.chronoDistortion || 0);
      list.push({ label: '稳定度 ≥ 50 且时序畸变 ≤ 25%', met: state.authority >= 50 && ch <= 25, danger: ch > 45, text: `稳定 ${Math.round(state.authority)} · 畸变 ${ch}%`, pct: Math.max(0, 100 - ch) });
    } else if (code === 'G') {
      const og = state.pm?.avgOvergrowth || 0;
      list.push({ label: '解析 100% 且平均绿蚀度 ≤ 22%', met: state.analysis >= 100 && og <= 22, danger: og > 35, text: `平均绿蚀 ${og.toFixed(1)}%`, pct: Math.max(0, 100 - og) });
    } else if (code === 'R1') {
      const gap = state.pm?.avgGap || 0;
      const aw = Math.round(state.pm?.primateAwakened || 0);
      list.push({ label: '觉醒灵长种群 ≤ 10% 且盲区 ≤ 1.0（或外交划界）', met: (aw <= 10 && gap <= 1.0 && state.analysis >= 80) || !!state.special?.contact?.agreement, danger: aw >= 32, text: `觉醒猿群 ${aw}% · 盲区 ${gap.toFixed(1)} · 外交 ${state.special?.contact?.stage || 0}/3`, pct: Math.max(0, 100 - aw) });
    } else if (code === 'R2') {
      const sh = state.pm?.avgShortage || 0;
      const ma = Math.round(state.pm?.marineAwakened || 0);
      list.push({ label: '海洋觉醒鲸群 ≤ 10% 且短缺 ≤ 1.2（或潮汐议和）', met: (ma <= 10 && sh <= 1.2 && state.analysis >= 80) || !!state.special?.contact?.agreement, danger: ma >= 34, text: `觉醒鲸群 ${ma}% · 短缺 ${sh.toFixed(1)} · 外交 ${state.special?.contact?.stage || 0}/3`, pct: Math.max(0, 100 - ma) });
    }
    return list;
  }

  /**
   * 实时战情焦点（直接回答玩家：“我现在到底该忙什么？”）
   */
  function getPriorityFocus(state) {
    if (!state || state.outcome) return [];
    const items = [];
    const alive = aliveCities(state);
    const cityLbl = (id) => {
      const c = cityById(state, id);
      return c ? (c.known ? c.name : (c.sectorCode || c.id)) : String(id || '');
    };

    // 1. 最高优先级：即将袭击防线不足城市的敌情单位！
    const threatenedIds = new Set(
      (state.special?.hostiles || [])
        .map((x) => (x.status === 'transit' ? x.target : x.plannedTarget))
        .filter(Boolean)
    );
    const pickFieldOp = (destId) => (state.team || []).find((m) =>
      m.alive && m.role.includes('实地') && m.city !== destId && (!m.city || m.assignment === 'hq' || !threatenedIds.has(m.city))
    );
    for (const h of state.special?.hostiles || []) {
      const nextId = h.status === 'transit' ? h.target : h.plannedTarget;
      if (!nextId) continue;
      const pv = Special.previewDefense(state, nextId, h.threat, h.behavior);
      if (!pv.willIntercept) {
        const etaTxt = h.status === 'transit' ? `${h.eta} 周后抵达` : `${h.departIn} 周后出发`;
        const op = pickFieldOp(nextId);
        const nextLbl = cityLbl(nextId);
        items.push({
          severity: 'danger',
          tag: '敌情逼近',
          title: `「${h.name}」指向 ${nextLbl}（${etaTxt}，防线不足！）`,
          detail: `当前防卫 ${pv.defPower} < 威胁 ${h.threat}；若不布防将：${pv.consequence}`,
          actionLabel: '去布防',
          actionType: 'city',
          targetId: nextId,
          quick: op ? { kind: 'dispatch', label: `调派 ${op.name}`, memberId: op.id, cityId: nextId } : null,
        });
      }
    }

    // 2. 城市危机倒计时
    const crisisCity = alive.find((c) => c.crisis > 0);
    if (crisisCity) {
      const op = pickFieldOp(crisisCity.id);
      items.push({
        severity: 'danger',
        tag: '毁城倒计时',
        title: `${cityLbl(crisisCity.id)} 剩余 ${crisisCity.crisis} 周毁灭！`,
        detail: '立即调派实地组或启用清剿队夺回防线。',
        actionLabel: '立刻救援',
        actionType: 'city',
        targetId: crisisCity.id,
        quick: op ? { kind: 'dispatch', label: `派 ${op.name} 救援`, memberId: op.id, cityId: crisisCity.id } : null,
      });
    }

    // 3. 尚未建实验室 / 科研员未驻站
    if ((state.labSites.length + state.labBuilds.length) === 0) {
      const lc = labCost(state);
      const hqObj = cityById(state, state.hqCity);
      const canDeployHq = hqObj && !hqObj.destroyed && !hqObj.lost && hqObj.known && state.resources >= lc;
      items.push({
        severity: 'warn',
        tag: '开局瓶颈',
        title: state.hqTalent === 'mobile' ? '尚未建设战地实验室（移动基地保底 90%）' : '尚未建设战地实验室（科研效率仅 40%）',
        detail: `在 ${state.hqCity} 或其他已知城建实验室（${lc} 点），1 周后大幅提速识别与解析。`,
        actionLabel: '去建实验室',
        actionType: 'city',
        targetId: state.hqCity,
        quick: canDeployHq ? { kind: 'deployLab', label: `总部建室(${lc}点)`, cityId: state.hqCity } : null,
      });
    } else if (state.labSites.length > 0 && !state.team.some((m) => m.alive && m.assignment === 'lab' && state.labSites.includes(m.city))) {
      const labOp = (state.team || []).find((m) => m.alive && m.role.includes('实验') && m.assignment !== 'lab');
      items.push({
        severity: 'warn',
        tag: '人力闲置',
        title: `${state.labSites[0]} 实验室尚无科研人员驻守`,
        detail: `派驻${labOp ? labOp.name : '科研人员'}进入实验室以发挥 100% 科研速率。`,
        actionLabel: '去派驻',
        actionType: 'city',
        targetId: state.labSites[0],
        quick: labOp ? { kind: 'assignLab', label: `进驻 ${labOp.name}`, memberId: labOp.id, cityId: state.labSites[0] } : null,
      });
    }

    // 4. N 纳米密钥就绪可获胜！
    if (state.plague.code === 'N' && (state.pm?.killSwitch || 0) >= 100 && !state.pm?.broadcastDone) {
      items.push({
        severity: 'ok',
        tag: '决胜时刻',
        title: '终止密钥已破译至 100%！立即广播休眠！',
        detail: '点击下方广播按钮即可让全球失控纳米群永久休眠并赢得胜利。',
        actionLabel: '全球广播',
        actionType: 'plagueAction',
        targetId: 'broadcastKillSwitch',
      });
    }

    // 5. 疫苗研发/量产门槛已解锁但未启动（必须与 policyCanEnable 严格一致：仅病原复核后触发）
    if (state.pathogenConfirmed && state.plague.vaccineAvailable !== false && state.analysis >= 40 && !state.policies.research) {
      items.push({
        severity: 'info',
        tag: '科研解锁',
        title: '样本解析已过 40%，可立即启动「疫苗研发」',
        detail: '打开手段 → 全球措施启用疫苗研发，抢占免疫时间窗口。',
        actionLabel: '去手段',
        actionType: 'strategy',
        targetId: 'policies',
      });
    } else if (state.pathogenConfirmed && state.plague.vaccineAvailable !== false && state.research >= 35 && !state.policies.manufacturing) {
      items.push({
        severity: 'info',
        tag: '产能解锁',
        title: '疫苗研发已过 35%，可提前开启「产能建设」',
        detail: '研发与产能双满 100% 才会启动全球接种，尽早并行建设。',
        actionLabel: '去手段',
        actionType: 'strategy',
        targetId: 'policies',
      });
    }

    // 6. 血族已暴露始祖 / 未审计可疑城
    if (state.plague.code === 'Bl' && state.pathogenConfirmed) {
      const exp = (state.pm?.bloodlords || []).find((b) => b.alive && b.exposed);
      if (exp) {
        items.push({
          severity: 'danger',
          tag: '始祖锁定',
          title: `「${exp.name}」藏身 ${cityLbl(exp.city)}（光敏破防 ${Math.round(state.pm?.photoDisrupt || 0)}%）`,
          detail: '先在该城开启断航封锁退路，待光敏阻断剂 ≥ 45% 再发动破晓围猎！',
          actionLabel: '定位始祖',
          actionType: 'city',
          targetId: exp.city,
        });
      }
    }

    // 7. 财政赤字预警
    if ((state.economySummary?.netIncome || 0) < -0.5) {
      items.push({
        severity: 'warn',
        tag: '财政赤字',
        title: `当前每周净支出 ${state.economySummary.netIncome.toFixed(1)} 点`,
        detail: '过多的封锁或政策维护费正在消耗结余，可解除低危城市封锁。',
        actionLabel: '看财政',
        actionType: 'strategy',
        targetId: 'policies',
      });
    }

    // 8. 常规建议：继续侦察未知区块或压制最热疫区
    if (!items.length) {
      const unk = alive.find((c) => !c.known);
      if (unk) {
        const op = pickFieldOp(unk.id);
        items.push({
          severity: 'info',
          tag: '全域侦察',
          title: `仍有 ${alive.filter((c) => !c.known).length} 个灰色区块未勘探`,
          detail: '未勘探城市爆发死亡同样扣减稳定度；点击或拖入实地组侦察。',
          actionLabel: '去侦察',
          actionType: 'city',
          targetId: unk.id,
          quick: op && (!op.city || cityById(state, op.city)?.known) ? { kind: 'dispatch', label: `派 ${op.name} 侦察`, memberId: op.id, cityId: unk.id } : null,
        });
      } else {
        const hot = worstCity(state);
        if (hot && hot.infected > 0.01) {
          items.push({
            severity: 'info',
            tag: '重点压制',
            title: `当前最重疫区：${hot.name}（感染 ${(hot.infected * 100).toFixed(2)}%）`,
            detail: '持续关注医疗负荷与接种进度，按需升级手段科技树。',
            actionLabel: '查看疫区',
            actionType: 'city',
            targetId: hot.id,
          });
        }
      }
    }
    return items.slice(0, 3);
  }

  /**
   * 存档反序列化安全清洗（防原型污染、NaN/Infinity 与缺字段崩溃）
   */
  function sanitizeSavedState(raw, data) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!raw.plague || typeof raw.plague.code !== 'string' || !Array.isArray(raw.cities) || !Array.isArray(raw.team)) return null;
    if (raw.cities.length > 64 || raw.team.length > 32) return null;
    const isPlainObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
    const finite = (v, fb, lo = -1e9, hi = 1e9) => (typeof v === 'number' && Number.isFinite(v) ? CLAMP(v, lo, hi) : fb);
    let clean;
    try {
      clean = JSON.parse(JSON.stringify(raw, (k, v) => (k === '__proto__' || k === 'constructor' || k === 'prototype') ? undefined : v));
    } catch {
      return null;
    }
    clean.week = Math.floor(finite(clean.week, 0, 0, 500));
    clean.day = clean.week;
    clean.weekTotal = Math.floor(finite(clean.weekTotal, 140, 10, 500));
    clean.difficulty = DEFAULT_DIFFICULTIES[clean.difficulty] ? clean.difficulty : 'normal';
    clean.authority = finite(clean.authority, 75, 0, 100);
    clean.resources = finite(clean.resources, 80, 0, 99999);
    clean.analysis = finite(clean.analysis, 0, 0, 100);
    clean.research = finite(clean.research, 0, 0, 100);
    clean.manufacturing = finite(clean.manufacturing, 0, 0, 100);
    clean.identProgress = finite(clean.identProgress, 0, 0, 100);
    clean.policies = isPlainObj(clean.policies) ? clean.policies : {};
    clean.policiesUnlocked = isPlainObj(clean.policiesUnlocked) ? clean.policiesUnlocked : { ...clean.policies };
    clean.tech = isPlainObj(clean.tech) ? clean.tech : {};
    clean.skillCooldowns = isPlainObj(clean.skillCooldowns) ? clean.skillCooldowns : {};
    clean.dilemmasTriggered = isPlainObj(clean.dilemmasTriggered) ? clean.dilemmasTriggered : {};
    clean.eventsTriggered = isPlainObj(clean.eventsTriggered) ? clean.eventsTriggered : {};
    clean.scenarioDilemmas = Array.isArray(clean.scenarioDilemmas) ? clean.scenarioDilemmas : null;
    clean.scenarioEvents = Array.isArray(clean.scenarioEvents) ? clean.scenarioEvents : null;
    clean.pm = isPlainObj(clean.pm) ? clean.pm : {};
    clean.labSites = Array.isArray(clean.labSites) ? clean.labSites.filter((x) => typeof x === 'string') : [];
    clean.labBuilds = Array.isArray(clean.labBuilds) ? clean.labBuilds.filter((b) => isPlainObj(b) && typeof b.cityId === 'string') : [];
    clean.delayedConsequences = Array.isArray(clean.delayedConsequences) ? clean.delayedConsequences.filter((d) => isPlainObj(d)) : [];
    clean.events = Array.isArray(clean.events) ? clean.events.slice(-200) : [];
    clean.news = Array.isArray(clean.news) ? clean.news.slice(-200) : [];
    clean.stats = isPlainObj(clean.stats) ? clean.stats : { peakInfectedPct: 0, peakHospitalLoad: 0, lostCities: [], history: [] };
    if (!Array.isArray(clean.stats.history)) clean.stats.history = [];
    if (!Array.isArray(clean.stats.lostCities)) clean.stats.lostCities = [];
    clean._data = data;
    clean.cities = clean.cities.filter((c) => isPlainObj(c) && typeof c.id === 'string' && c.id.length <= 40);
    Special.ensure(clean);
    const cityIds = new Set(clean.cities.map((c) => c.id));
    if (clean.cities.length && (typeof clean.hqCity !== 'string' || !cityIds.has(clean.hqCity))) clean.hqCity = clean.cities[0].id;
    for (const c of clean.cities) {
      normalizeCityCompartments(c);
      c.population = finite(c.population, 5, 0.1, 200);
      c.vaccinated = finite(c.vaccinated, 0, 0, 1);
      c.panic = finite(c.panic, 0, 0, 1);
      c.nonCompliance = finite(c.nonCompliance, 0, 0, 1);
      c.economy = finite(c.economy, 0.7, 0, 1);
      c.toggles = isPlainObj(c.toggles) ? c.toggles : {};
      c.defense = Math.floor(finite(c.defense, 0, 0, 5));
      c.specialLevel = Math.floor(finite(c.specialLevel, 0, 0, 3));
      c.crisis = Math.floor(finite(c.crisis, 0, 0, 30));
      c.preciseLockdownWeeks = Math.floor(finite(c.preciseLockdownWeeks, 0, 0, 12));
    }
    clean.special.hostiles = (clean.special.hostiles || [])
      .filter((h) => h && typeof h === 'object' && typeof h.city === 'string' && cityIds.has(h.city))
      .map((h) => ({
        ...h,
        threat: Math.floor(finite(h.threat, 1, 1, 10)),
        eta: Math.floor(finite(h.eta, 0, 0, 10)),
        departIn: Math.floor(finite(h.departIn, 2, 0, 10)),
        status: h.status === 'transit' ? 'transit' : 'staging',
      }));
    recomputeEconomy(clean, data);
    return clean;
  }

  const api = {
    createState, stepWeek, stepDay: stepWeek, run, checkOutcome,
    difficultySpec, hqSafe,
    cityById, aliveCities, totalDeaths, avgInfection, avgVaccination, avgNonCompliance, worstCity,
    hasLab, labCost, deployLab, assignMember,
    actionById, actionCost, policyUpkeep, policyResumeCost, policyCanEnable, buyPolicy, togglePolicy, setToggle, targetedAid, investigateCity,
    computeEconomyBreakdown, recomputeEconomy,
    techCardEntry, techLevel, techVal, techCanBuy, buyTech,
    useActiveSkill, usePlagueAction, resolvePending,
    pathogenLabel, plagueMeter, getVictoryChecklist, getPriorityFocus, sanitizeSavedState,
    normalizeCityCompartments,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
