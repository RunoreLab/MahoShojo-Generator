/**
 * app.js — 《黑烬黎明：零号协议》v2.0 前端主控制器
 * 清晰单向数据流：用户动作 → HeijinSim → renderAll()，零全局污染、全量转义防 XSS。
 */
(function (root) {
  'use strict';

  const { esc, $, $$, fmtPct, fmtInt, showToast } = root.HeijinDom;
  const Sim = root.HeijinSim;
  const Special = root.HeijinSpecial;
  const Cheat = root.HeijinCheat;
  const CustomPack = root.HeijinCustomPack;
  const AudioMgr = root.HeijinAudio;
  const MapView = root.HeijinMapView;
  const StrategyView = root.HeijinStrategyView;
  const Icons = root.HeijinIcons;

  const SAVE_KEY = 'heijin.v2.autosave';
  const CUSTOM_LIB_KEY = 'heijin.v2.customPlagues';
  const AUTOPAUSE_KEY = 'heijin.v2.autoPauseBriefings';

  let storage = null;
  try { storage = root.localStorage; } catch (_) { /* 受限 Web 包没有站点存储。 */ }

  function loadAutoPausePref() {
    try { return storage?.getItem(AUTOPAUSE_KEY) !== '0'; } catch (_) { return true; }
  }

  const G = {
    data: null,
    baseData: null,
    chapter: null,
    scenarios: [],
    mapData: null,
    newsBank: null,
    baseNewsBank: null,
    state: null,
    selectedCity: null,
    dockOpen: true,
    dockMode: 'global', // global | city
    dockTab: 'overview', // overview | log | cities
    logFilter: 'all', // all | enemy | action | crisis
    matrixSort: 'infected', // infected | load | vaccinated | defense
    prevKpi: { auth: null, res: null },
    speed: 0,
    preBriefingSpeed: 1,
    lastTick: 0,
    tickAccum: 0,
    coachDismissed: false,
    coachStrategyOpened: false,
    customPlagues: [],
    autoPauseBriefings: loadAutoPausePref(),
    briefingQueue: [],
    activeBriefing: null,
    // 开场配置草稿
    draft: {
      scenarioIdx: 0,
      pathogenMode: 'scenario',
      fixedPlague: 'V',
      difficulty: 'normal',
      hqCity: '汐港',
      hqTalent: 'dispatch',
      teamAssignments: {},
      pendingCheats: {},
    },
  };

  function hydrateIcons() {
    if (!Icons) return;
    $$('[data-ico]').forEach((el) => {
      const name = el.getAttribute('data-ico');
      if (name) el.innerHTML = Icons.get(name);
    });
  }

  /* ---------------- Boot & Data Loading ---------------- */

  async function loadJson(url, fallback) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (_) {
      return fallback;
    }
  }

  function scenarioSignature(sc) {
    if (!sc) return '';
    const teamStr = (sc.setup?.team || []).map((m) => m?.name || '').join(',');
    return `${sc.meta?.title || ''}|${sc.setup?.plague || ''}|${sc.setup?.city || ''}|${teamStr}`;
  }

  function mergeChapterAndScenarios(ch, scList) {
    const list = Array.isArray(scList) ? scList.slice() : [];
    if (!ch || typeof ch !== 'object') return list;
    const chSig = scenarioSignature(ch);
    const filtered = list.filter((item) => scenarioSignature(item) !== chSig);
    return [{ ...ch, _fromChapterJson: filtered.length === list.length }, ...filtered];
  }

  function defaultMemberAssignment(m) {
    const role = String(m?.role || '');
    if (role.includes('实验') || role.includes('科研') || role.includes('医疗')) return 'lab';
    if (role.includes('实地') || role.includes('控制') || role.includes('筛查') || role.includes('外勤')) return 'city';
    return 'hq';
  }

  async function boot() {
    try {
      const [data, chapter, scenarios, news] = await Promise.all([
        loadJson('static/game-data.json', null),
        loadJson('static/chapter.json', null),
        loadJson('static/scenarios.json', []),
        loadJson('static/news.json', { items: [] }),
      ]);
      if (!data || !chapter) throw new Error('核心数据或开局章加载失败');
      G.data = data;
      G.chapter = chapter;
      G.scenarios = mergeChapterAndScenarios(chapter, scenarios);
      G.mapData = { width: 1200, height: 720, cities: data.cities };
      G.newsBank = news;
      G.baseData = JSON.parse(JSON.stringify(G.data));
      G.baseNewsBank = JSON.parse(JSON.stringify(G.newsBank || { items: [] }));
      loadCustomLibrary();

      // 默认 HQ 设为非起始城的第一个枢纽
      const sc0 = G.scenarios[0] || G.chapter;
      const origin0 = sc0?.setup?.city || '伦敦桥';
      const defHq = (G.data.cities || []).find((c) => c.id !== origin0 && c.hub)?.id || '汐港';
      G.draft.hqCity = defHq;

      MapView.init(G.mapData, {
        onSelectCity: (cityId) => {
          AudioMgr.play('select');
          G.selectedCity = cityId;
          G.dockMode = 'city';
          setDockOpen(true);
          renderAll();
        },
        onDropMember: (memberId, cityId) => {
          if (!G.state) return;
          const m = (G.state.team || []).find((x) => x.id === memberId);
          if (!m) return;
          const isLabRole = m.role.includes('实验') || m.role.includes('科研') || m.role.includes('医疗');
          const mode = (isLabRole && Sim.hasLab(G.state, cityId)) ? 'lab' : 'city';
          const r = Sim.assignMember(G.state, memberId, mode, cityId);
          showToast(r.msg);
          if (r.ok) { AudioMgr.play('deploy'); saveGame(); }
          renderAll();
        },
        onRecallMember: (memberId) => {
          if (!G.state) return;
          const r = Sim.assignMember(G.state, memberId, 'hq');
          showToast(r.msg);
          if (r.ok) { AudioMgr.play('click'); saveGame(); }
          renderAll();
        },
      });

      bindGlobalEvents();
      syncOrientationGate();
      hydrateIcons();
      syncAudioControls();
      $('#boot').hidden = true;
      $('#app').hidden = false;

      // 先建一个预览态用于底图显示，同时弹出开场配置窗
      G.state = Sim.createState(G.data, {
        plague: sc0?.setup?.plague || 'V',
        origin: origin0,
        hqCity: defHq,
        team: sc0?.setup?.team,
        dilemmas: sc0?.dilemmas,
        events: sc0?.events,
        weeks: sc0?.meta?.dayTotal,
        interactive: true,
      });
      renderAll();
      openIntro();
      requestAnimationFrame(loop);
    } catch (err) {
      const b = $('#boot');
      if (b) b.innerHTML = `<div class="boot-emblem">!</div><p>${esc(err.message || err)}</p>`;
    }
  }

  /* ---------------- Save / Load & Custom Library ---------------- */

  function saveGame() {
    if (!storage || !G.state || G.state.outcome) return;
    try {
      const copy = { ...G.state, _data: undefined };
      storage?.setItem(SAVE_KEY, JSON.stringify({
        savedAt: Date.now(),
        scenarioTitle: $('#scenarioTitle')?.textContent || '',
        chapterSig: scenarioSignature(G.chapter),
        state: copy,
      }));
    } catch (_) {}
  }

  function loadSavedMeta() {
    try {
      const raw = storage?.getItem(SAVE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.state) return null;
      const curSig = scenarioSignature(G.chapter);
      if (parsed.chapterSig && curSig && parsed.chapterSig !== curSig) return null;
      return parsed;
    } catch (_) { return null; }
  }

  function clearSave() {
    try { storage?.removeItem(SAVE_KEY); } catch (_) {}
  }

  function loadCustomLibrary() {
    try {
      const raw = storage?.getItem(CUSTOM_LIB_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        G.customPlagues = arr.filter((cp) => {
          if (!cp || typeof cp !== 'object') return false;
          return CustomPack?.validateCustomPack ? CustomPack.validateCustomPack(cp).ok : true;
        });
      }
    } catch (_) { G.customPlagues = []; }
  }

  function saveCustomLibrary() {
    try { storage?.setItem(CUSTOM_LIB_KEY, JSON.stringify(G.customPlagues)); } catch (_) {}
  }

  /* ---------------- Main Realtime Loop ---------------- */

  const BASE_WEEK_MS = 8000;
  function loop(ts) {
    if (!G.lastTick) G.lastTick = ts;
    const dt = Math.min(250, ts - G.lastTick);
    G.lastTick = ts;

    if (
      G.state && !G.state.outcome && !G.state.pending && G.speed > 0 &&
      $('#intro').hidden && $('#strategy').hidden && $('#help').hidden &&
      $('#fiscalModal').hidden && $('#cheat').hidden && $('#end').hidden &&
      $('#briefingModal').hidden
    ) {
      G.tickAccum += dt * G.speed;
      if (G.tickAccum >= BASE_WEEK_MS) {
        G.tickAccum -= BASE_WEEK_MS;
        advanceOneWeek();
      }
      const tickEl = $('#barWeekTick');
      if (tickEl) tickEl.style.width = `${Math.min(100, Math.round((G.tickAccum / BASE_WEEK_MS) * 100))}%`;
    }
    requestAnimationFrame(loop);
  }

  function queueBriefing(item) {
    if (!item || !G.state || G.state.outcome) return;
    const dup = G.briefingQueue.some((x) => x.key && x.key === item.key) || (G.activeBriefing && G.activeBriefing.key === item.key);
    if (dup) return;
    if (!G.autoPauseBriefings) {
      showToast(`${item.title}（${item.weekLabel || '第' + G.state.week + '周'}）`, 3600);
      return;
    }
    G.briefingQueue.push(item);
  }

  function openNextBriefing() {
    if (!G.briefingQueue.length || !$('#modal').hidden || !$('#end').hidden || !$('#intro').hidden) return;
    const item = G.briefingQueue.shift();
    G.activeBriefing = item;
    if (G.speed > 0) G.preBriefingSpeed = G.speed;
    setSpeed(0);

    const iconEl = $('#briefingIcon');
    if (iconEl) {
      iconEl.className = 'briefing-icon kind-' + (item.kind || 'info');
      iconEl.innerHTML = Icons ? Icons.forBriefingKind(item.kind) : '';
    }
    $('#briefingKicker').textContent = item.kicker || 'TACTICAL BRIEFING · PAUSED';
    $('#briefingTitle').textContent = item.title || '重要战情简报';
    $('#briefingWeek').textContent = `第 ${item.week ?? G.state?.week ?? 0} 周`;
    const artEl = $('#briefingArt');
    if (artEl) {
      const artHtml = Icons?.forBriefingArt ? Icons.forBriefingArt(item, G.state) : '';
      artEl.innerHTML = artHtml;
      artEl.hidden = !artHtml;
    }
    $('#briefingBody').textContent = item.body || '';
    const advEl = $('#briefingAdvice');
    if (item.advice) {
      advEl.hidden = false;
      advEl.textContent = item.advice;
    } else {
      advEl.hidden = true;
      advEl.textContent = '';
    }
    const chk = $('#briefingAutoPauseChk');
    if (chk) chk.checked = G.autoPauseBriefings;

    const jumpBtn = $('#briefingJumpBtn');
    if (item.action) {
      jumpBtn.hidden = false;
      jumpBtn.textContent = item.action.label || '前往处理';
    } else {
      jumpBtn.hidden = true;
    }
    $('#briefingModal').hidden = false;
  }

  function closeBriefingModal(resumeSpeed) {
    $('#briefingModal').hidden = true;
    G.activeBriefing = null;
    if (G.briefingQueue.length) {
      openNextBriefing();
    } else if (resumeSpeed && G.state && !G.state.outcome && !G.state.pending) {
      setSpeed(G.preBriefingSpeed > 0 ? G.preBriefingSpeed : 1);
    }
  }

  function collectWeekBriefings(prev) {
    const s = G.state;
    if (!s || s.outcome) return;

    // 1. 病原初步分离
    if (!prev.known && s.known) {
      const first = s.plague.misdiagnosis ? `初判暂定为「${s.plague.misdiagnosis}」，真实序列仍在进一步复核中。` : `已完成分离并确认病原为【${s.plague.name}】。`;
      queueBriefing({
        key: 'known',
        kind: 'known',
        kicker: 'PATHOGEN ISOLATION · 病原初步识别',
        title: '病原体完成初步分离',
        week: s.week,
        body: `第 ${s.week} 周实验室报告：${first}`,
        advice: '建议现在打开「手段」面板启用「全面检测」与「医疗扩容」，并持续推进样本解析。',
        action: { label: '前往手段面板', type: 'strategy', tab: 'policies' },
      });
    }

    // 2. 病原正式复核
    if (!prev.confirmed && s.pathogenConfirmed) {
      queueBriefing({
        key: 'confirmed-' + s.plague.code,
        kind: 'confirmed',
        kicker: 'PATHOGEN CONFIRMED · 病原真相揭示',
        title: `正式确认病原体：【${s.plague.name}】`,
        week: s.week,
        body: `${s.plague.misdiagnosis ? `复核推翻「${s.plague.misdiagnosis}」初判！` : ''}${s.plague.specialText || ''}`,
        advice: `破局重点：${s.plague.mechanic?.counterplay || '已解锁本型专属应对策略卡与城市专项防卫设施。'}`,
        action: { label: '查看专属对策', type: 'strategy', tab: 'special' },
      });
    }

    // 3. 样本解析 40% + 病原复核双条件达成才解锁研发 / 100% 完成
    const researchReadyNow = s.pathogenConfirmed && s.plague.vaccineAvailable !== false && s.analysis >= 40;
    const researchReadyPrev = prev.confirmed && s.plague.vaccineAvailable !== false && prev.analysis >= 40;
    if (!researchReadyPrev && researchReadyNow && !s.policies.research) {
      queueBriefing({
        key: 'analysis-40',
        kind: 'analysis',
        kicker: 'RESEARCH UNLOCKED · 疫苗研发前置已就绪',
        title: '疫苗研发前置已解锁！',
        week: s.week,
        body: `第 ${s.week} 周已完成病原复核且样本解析达 ${Math.round(s.analysis)}%，现在即可启动「疫苗研发」。`,
        advice: '建议尽早开启疫苗研发，并与科研驻站团队协同提速。',
        action: { label: '去开启疫苗研发', type: 'strategy', tab: 'policies' },
      });
    }
    if (prev.analysis < 100 && s.analysis >= 100) {
      queueBriefing({
        key: 'analysis-100',
        kind: 'analysis',
        kicker: 'ANALYSIS COMPLETE · 样本解析 100%',
        title: '病原体全序列解析完成',
        week: s.week,
        body: `第 ${s.week} 周样本解析已达到 100%。`,
        advice: !s.pathogenConfirmed
          ? '全部样本测序数据已就绪，待病原复核完成后即可启动最终突破路径。'
          : (s.plague.vaccineAvailable === false
            ? '本型病原无常规疫苗路线，请集中调度点推进专属应对措施与城防清剿！'
            : '全部基因数据已就绪，请全力推进疫苗研发与产能建设。'),
      });
    }

    // 4. 疫苗研发 35% 解锁产能 / 100% 研发完成 / 全球接种启动
    if (s.pathogenConfirmed && prev.research < 35 && s.research >= 35 && s.plague.vaccineAvailable !== false && !s.policies.manufacturing) {
      queueBriefing({
        key: 'research-35',
        kind: 'vaccine',
        kicker: 'MANUFACTURING UNLOCKED · 研发过 35%',
        title: '疫苗产能建设已解锁！',
        week: s.week,
        body: `第 ${s.week} 周疫苗研发已达 ${Math.round(s.research)}%。提前开启「产能建设」可与研发并行推进，避免研发完成后等待产线空窗。`,
        action: { label: '去开启产能建设', type: 'strategy', tab: 'policies' },
      });
    }
    if (s.pathogenConfirmed && prev.research < 100 && s.research >= 100 && s.plague.vaccineAvailable !== false) {
      queueBriefing({
        key: 'research-100',
        kind: 'vaccine',
        kicker: 'VACCINE DEVELOPED · 疫苗研发 100%',
        title: '特效疫苗研发完成（维护费已清零）',
        week: s.week,
        body: `第 ${s.week} 周疫苗研发进度达到 100%，研发政策不再扣除每周维护费。${s.manufacturing >= 100 ? '产能亦已就绪！' : `当前产能建设 ${Math.round(s.manufacturing)}%，满 100% 后立即启动全球接种。`}`,
        action: !s.policies.manufacturing ? { label: '开启产能建设', type: 'strategy', tab: 'policies' } : null,
      });
    }
    if (!prev.deployed && s.deployed) {
      queueBriefing({
        key: 'vaccine-deployed',
        kind: 'vaccine',
        kicker: 'GLOBAL ROLLOUT · 疫苗量产就绪',
        title: '全球疫苗接种正式启动！',
        week: s.week,
        body: `第 ${s.week} 周疫苗研发与产能双双达到 100%，各地医疗点开始大规模接种免疫。`,
        advice: !s.policies.vaccinate ? '请在「全球措施」中开启「全球接种」以最大化每周免疫覆盖速度！' : '全线接种已全力运转，维持城市稳定即可锁定胜局。',
        action: !s.policies.vaccinate ? { label: '去开启全球接种', type: 'strategy', tab: 'policies' } : null,
      });
    }

    // 5. 专属决胜里程碑（N 密钥 100% / Bl 光敏破防 45%）
    if (s.plague.code === 'N' && prev.killSwitch < 100 && (s.pm?.killSwitch || 0) >= 100 && !s.pm?.broadcastDone) {
      queueBriefing({
        key: 'n-killswitch-100',
        kind: 'vaccine',
        kicker: 'DECISIVE MOMENT · 终止密钥 100%',
        title: '失控纳米终止密钥破译完成！',
        week: s.week,
        body: '全球长波发射塔已锁定休眠母指令，随时可以广播终止指令结束危机。',
        action: { label: '立即前往态势广播', type: 'global' },
      });
    }
    if (s.plague.code === 'Bl' && s.pathogenConfirmed && prev.photoDisrupt < 45 && (s.pm?.photoDisrupt || 0) >= 45) {
      queueBriefing({
        key: 'bl-photo-45',
        kind: 'confirmed',
        kicker: 'TACTICAL THRESHOLD · 光敏破防 ≥ 45%',
        title: '破晓围猎条件已达成！',
        week: s.week,
        body: '光敏阻断剂已突破 45% 阈值，现在在暴露始祖所在城市发动「破晓围猎」即可造成致命打击！',
      });
    }

    // 6. 新增城市城防危机 / 城市失守
    const newCrisis = s.cities.find((c) => (c.crisis || 0) > 0 && !prev.crisisIds.has(c.id));
    if (newCrisis) {
      queueBriefing({
        key: `crisis-${newCrisis.id}-${s.week}`,
        kind: 'danger',
        kicker: 'CITY CRISIS · 紧急城防警报',
        title: `${newCrisis.name} 防线遭突破，进入 ${newCrisis.crisis} 周毁灭倒计时！`,
        week: s.week,
        body: `敌情单位突破了 ${newCrisis.name} 防线。若倒计时归零前未组织清剿夺回，该区块将被永久摧毁。`,
        advice: '建议立刻派驻实地组或启用清剿队，然后点击「夺回防线」。',
        action: { label: `定位 ${newCrisis.name}`, type: 'city', cityId: newCrisis.id },
      });
    } else if (s.stats.lostCities.length > prev.lostCount) {
      const lostId = s.stats.lostCities[s.stats.lostCities.length - 1];
      const lc = Sim.cityById(s, lostId);
      queueBriefing({
        key: `lost-${lostId}`,
        kind: 'danger',
        kicker: 'SECTOR LOST · 城市失守通告',
        title: `${lc?.name || lostId} 秩序崩溃并失守`,
        week: s.week,
        body: `${lc?.name || lostId} 医疗超载且民众抵触失控，常规行政指挥链已中断。请严防周边交通节点继续外溢。`,
        action: lc ? { label: `查看 ${lc.name}`, type: 'city', cityId: lc.id } : null,
      });
    }

    // 7. 重点新闻 / 异象快讯（高优先级新闻或异象新闻停时播报）
    const topNews = s.newsFeed?.[0];
    if (
      topNews &&
      topNews.week === s.week &&
      topNews.id !== prev.topNewsId &&
      !String(topNews.id || '').startsWith('SYS-') &&
      ((topNews.priority || 0) >= 3 || topNews.voice === 'anomaly' || topNews.voice === 'alert')
    ) {
      queueBriefing({
        key: `news-${topNews.id}`,
        kind: topNews.voice === 'anomaly' ? 'danger' : 'news',
        kicker: `PRIORITY DISPATCH · ${topNews.source || '重点新闻'}`,
        title: topNews.headline,
        week: s.week,
        body: topNews.body,
      });
    }
  }

  function advanceOneWeek() {
    if (!G.state || G.state.outcome) return;
    const prev = {
      known: G.state.known,
      confirmed: G.state.pathogenConfirmed,
      analysis: G.state.analysis || 0,
      research: G.state.research || 0,
      deployed: G.state.deployed,
      killSwitch: G.state.pm?.killSwitch || 0,
      photoDisrupt: G.state.pm?.photoDisrupt || 0,
      topNewsId: G.state.newsFeed?.[0]?.id || null,
      lostCount: G.state.stats.lostCities.length,
      crisisIds: new Set(G.state.cities.filter((c) => (c.crisis || 0) > 0).map((c) => c.id)),
    };
    const prevTopAlert = G.state.special?.recentAlerts?.[0]?.text || '';

    Sim.stepWeek(G.state, G.data, G.newsBank);

    // 敌情现身 / 出发 / 突破立刻给出醒目战情提示
    const newTopAlert = G.state.special?.recentAlerts?.[0];
    if (newTopAlert && newTopAlert.week === G.state.week && newTopAlert.text !== prevTopAlert) {
      AudioMgr.play('alert');
      showToast('敌情雷达：' + newTopAlert.text, 4200);
    }

    if (G.state.stats.lostCities.length > prev.lostCount) {
      AudioMgr.play('breach');
    }

    if (G.state.economySummary?.circuitBroken) {
      const susp = (G.state.economySummary.suspendedItems || []).slice(0, 3).join('、');
      showToast(`财政熔断已触发：已自动暂停${susp ? '【' + susp + '】等' : '高维护措施'}，防止 0 点赤字死锁`, 4200);
    }

    collectWeekBriefings(prev);

    if (G.state.pending) {
      setSpeed(0);
      AudioMgr.play(G.state.pending.kind === 'dilemma' ? 'dispatch' : 'breach');
      openEventModal();
    } else if (G.briefingQueue.length && !G.state.outcome) {
      const nextKind = G.briefingQueue[0]?.kind;
      AudioMgr.play(nextKind === 'danger' ? 'breach' : 'dispatch');
      openNextBriefing();
    }

    if (G.state.outcome) {
      G.briefingQueue = [];
      G.activeBriefing = null;
      $('#briefingModal').hidden = true;
      setSpeed(0);
      clearSave();
      AudioMgr.play(G.state.outcome.result === 'win' ? 'win' : 'lose');
      openEndModal();
    } else {
      saveGame();
    }
    renderAll();
  }

  function setSpeed(sp) {
    G.speed = Number(sp) || 0;
    $$('.speed-group button').forEach((b) => b.classList.toggle('active', Number(b.getAttribute('data-speed')) === G.speed));
    const pBtn = $('#pauseBtn');
    if (pBtn) pBtn.textContent = G.speed === 0 ? '继续' : '暂停';
    $('#hudClock')?.classList.toggle('is-paused', G.speed === 0);
  }

  function setDockOpen(open) {
    G.dockOpen = !!open;
    $('#stage').classList.toggle('dock-open', G.dockOpen);
    $('#railStatus').classList.toggle('active', G.dockOpen && G.dockMode === 'global');
  }

  /* ---------------- Opening Setup Modal ---------------- */

  function openIntro() {
    setSpeed(0);
    document.body.setAttribute('data-plague', 'unknown');
    MapView.hideTooltip?.();
    const saved = loadSavedMeta();
    const rp = $('#resumePanel');
    $('#sessionNotice').hidden = Boolean(storage);
    if (saved) {
      rp.hidden = false;
      const s = saved.state;
      $('#resumeMeta').textContent = `${saved.scenarioTitle || '上次对局'} · 第 ${s.week} 周 · ${s.known ? Sim.pathogenLabel(s) : '未知病原'}`;
    } else {
      rp.hidden = true;
    }

    // 填充局面列表
    const scSel = $('#scenarioSelect');
    scSel.innerHTML = G.scenarios.map((sc, i) =>
      `<option value="${i}">${sc._fromChapterJson ? '★ 本局生成 · ' : ''}${esc(sc.meta?.title || ('局面 ' + (i + 1)))}（${esc(sc.setup?.city || '')}）</option>`
    ).join('');
    scSel.value = String(G.draft.scenarioIdx);

    // 填充 12 型瘟疫下拉（含自定义库）
    const pSel = $('#pathogenPick');
    const groups = { conventional: '常规 4 型', scifi: '科学幻想 4 型', niche: '生态位重置 4 型' };
    let optsHtml = '';
    for (const [tier, label] of Object.entries(groups)) {
      const list = G.data.plagues.filter((p) => p.tier === tier);
      optsHtml += `<optgroup label="${label}">` + list.map((p) => `<option value="${esc(p.code)}">${esc(p.code)} · ${esc(p.name)}</option>`).join('') + `</optgroup>`;
    }
    if (G.customPlagues.length) {
      optsHtml += `<optgroup label="自定义瘟疫">` + G.customPlagues.map((cp) => `<option value="custom:${esc(cp.plague.code)}">★ ${esc(cp.plague.name)}</option>`).join('') + `</optgroup>`;
    }
    pSel.innerHTML = optsHtml;
    pSel.value = G.draft.fixedPlague;

    renderIntroDynamic();
    $('#intro').hidden = false;
  }

  function renderIntroDynamic() {
    const sc = G.scenarios[G.draft.scenarioIdx] || G.chapter;
    const mode = G.draft.pathogenMode;
    $('#pathogenMode').value = mode;
    $('#pathogenPickWrap').hidden = mode !== 'fixed';

    $('#introTitle').textContent = sc?.meta?.title || '雾中的第一例';
    $('#introCityBadge').textContent = '起点 · ' + (sc?.setup?.city || '伦敦桥');

    const chosenCode = mode === 'fixed' ? G.draft.fixedPlague : null;
    const plagueObj = chosenCode ? G.data.plagues.find((p) => p.code === chosenCode) : null;
    $('#introPlagueBadge').textContent = mode === 'fixed' && plagueObj
      ? `${plagueObj.code} · ${plagueObj.name}`
      : (mode === 'random' ? '随机未知（12 型）' : '未知病原 · 待一线复核');

    // 瘟疫特色机制预览卡：未手选固定病原前，绝不提前剧透开局瘟疫类型与破局攻略
    const preview = $('#plaguePreviewCard');
    if (mode === 'fixed' && plagueObj) {
      preview.innerHTML = `
        <h4>${esc(plagueObj.tierLabel)} · ${esc(plagueObj.name)} — ${esc(plagueObj.mechanic?.title || '')}</h4>
        <p>${esc(plagueObj.specialText)}</p>
        <p class="mt-6 txt-cyan">破局思路：${esc(plagueObj.mechanic?.counterplay || '')}</p>
      `;
    } else if (mode === 'random') {
      preview.innerHTML = `<h4>正式随机盲抽（全 12 型）</h4><p>包含常规 4 型、科幻 4 型与生态位重置 4 型。开局保持未知，建好实验室并完成复核后才揭示病原体类型、专属机制与胜利条件。</p>`;
    } else {
      preview.innerHTML = `<h4>迷雾初探（开局未知病原）</h4><p>当前尚未捕获足够病理样本。请先建设战地实验室并派驻科研/实地人员完成初判与复核，确认病原体真实类型后再解锁专项对抗设施与战术分支。</p>`;
    }

    // 序章剧情
    const nar = $('#introNarrative');
    const opening = sc?.narrative?.opening || [];
    nar.innerHTML = opening.map((line) => `<blockquote><cite>${esc(line.from)}</cite>${esc(line.text)}</blockquote>`).join('');

    const dSpec = Sim.difficultySpec ? Sim.difficultySpec(G.draft.difficulty, G.data) : null;
    const diffBadgeEl = $('#introDiffBadge');
    if (diffBadgeEl && dSpec) {
      diffBadgeEl.textContent = dSpec.name;
      diffBadgeEl.className = 'pill diff-pill diff-' + dSpec.id;
    }

    // 指挥难度选择
    const diffGrid = $('#difficultyGrid');
    if (diffGrid) {
      const diffs = G.data.difficulties || [
        { id: 'casual', name: '驰援（休闲）', badge: '初始150 · 传播-22%', desc: '高额初始经费与稳定度，敌情压境缓慢。' },
        { id: 'normal', name: '常规（标准）', badge: '初始120 · 标准曲线', desc: '均衡推荐体验。' },
        { id: 'hard', name: '严苛（挑战）', badge: '初始100 · 传播+22%', desc: '紧张的财政与更高传播压迫。' },
        { id: 'nightmare', name: '末日（绝境）', badge: '初始85 · 传播+45%', desc: '极致资源紧缩与高频突发敌情。' },
      ];
      diffGrid.innerHTML = diffs.map((d) => `
        <button type="button" class="diff-card diff-${esc(d.id)}${G.draft.difficulty === d.id ? ' selected' : ''}" data-pick-diff="${esc(d.id)}">
          <div class="diff-card-head">
            <span class="diff-ico">${Icons ? Icons.forDifficulty(d.id) : ''}</span>
            <div>
              <b>${esc(d.name)}</b>
              <small class="diff-badge-txt">${esc(d.badge || '')}</small>
            </div>
          </div>
          <p class="diff-desc">${esc(d.desc || '')}</p>
        </button>
      `).join('');
      $$('[data-pick-diff]', diffGrid).forEach((b) => b.addEventListener('click', () => {
        G.draft.difficulty = b.getAttribute('data-pick-diff');
        renderIntroDynamic();
      }));
    }

    // HQ 城市选择
    $('#hqCityGrid').innerHTML = G.data.cities.map((c) => `
      <button type="button" class="pick-item${G.draft.hqCity === c.id ? ' selected' : ''}" data-pick-hq="${esc(c.id)}">
        <b>${esc(c.name)}</b>
        <small>${esc(c.climate)} · 医疗 ${c.medical}</small>
      </button>
    `).join('');
    $$('[data-pick-hq]').forEach((b) => b.addEventListener('click', () => {
      G.draft.hqCity = b.getAttribute('data-pick-hq');
      renderIntroDynamic();
    }));

    // HQ 天赋选择
    $('#hqTalentGrid').innerHTML = (G.data.hqTalents || []).map((t) => `
      <button type="button" class="pick-item talent-pick${G.draft.hqTalent === t.id ? ' selected' : ''}" data-pick-hqt="${esc(t.id)}">
        <div class="talent-pick-head">
          <span class="talent-ico">${Icons ? Icons.forHqTalent(t.id) : ''}</span>
          <div>
            <b>${esc(t.name)}</b>
            ${t.badge ? `<span class="talent-badge">${esc(t.badge)}</span>` : ''}
          </div>
        </div>
        <small>${esc(t.desc || t.text || '')}</small>
      </button>
    `).join('');
    $$('[data-pick-hqt]').forEach((b) => b.addEventListener('click', () => {
      G.draft.hqTalent = b.getAttribute('data-pick-hqt');
      renderIntroDynamic();
    }));

    // 7 人编组切换
    const team = (sc?.setup?.team || G.data.team).map((m, idx) => ({ ...m, id: m.id || ('member_' + idx) }));
    const roleCycle = ['hq', 'lab', 'city'];
    const roleLabel = { hq: '总部', lab: '实验室', city: '实地控制' };
    $('#introTeamList').innerHTML = team.map((m) => {
      const cur = G.draft.teamAssignments[m.id] || defaultMemberAssignment(m);
      const spec = m.specialty || (G.data?.team || []).find((x) => x.id === m.id)?.specialty || '';
      return `
        <div class="team-card">
          <div class="row-gap">
            <span class="team-ico">${Icons ? Icons.forMember(m) : ''}</span>
            <div>
              <b>${esc(m.name)}</b> <small class="muted">${esc(m.role)}</small>
              <small class="block">${esc((m.talents || []).join(' / '))}</small>
              ${spec ? `<small class="block txt-cyan">${esc(spec)}</small>` : ''}
            </div>
          </div>
          <button type="button" class="btn ghost sm" data-cycle-role="${esc(m.id)}">${roleLabel[cur]}</button>
        </div>
      `;
    }).join('');
    $$('[data-cycle-role]').forEach((b) => b.addEventListener('click', () => {
      const id = b.getAttribute('data-cycle-role');
      const m = team.find((x) => x.id === id);
      const cur = G.draft.teamAssignments[id] || defaultMemberAssignment(m);
      G.draft.teamAssignments[id] = roleCycle[(roleCycle.indexOf(cur) + 1) % 3];
      renderIntroDynamic();
    }));

    $('#customCount').textContent = String(G.customPlagues.length);
  }

  function startNewGame() {
    AudioMgr.play('confirm');
    StrategyView.reset?.();
    if (G.baseData) G.data = JSON.parse(JSON.stringify(G.baseData));
    if (G.baseNewsBank) G.newsBank = JSON.parse(JSON.stringify(G.baseNewsBank));

    const sc = G.scenarios[G.draft.scenarioIdx] || G.chapter;
    let plagueCode = sc?.setup?.plague || 'V';
    let activePack = null;
    if (G.draft.pathogenMode === 'random') {
      const pool = G.data.plagues;
      plagueCode = pool[Math.floor(Math.random() * pool.length)].code;
    } else if (G.draft.pathogenMode === 'fixed') {
      if (G.draft.fixedPlague.startsWith('custom:')) {
        const code = G.draft.fixedPlague.slice(7);
        const pack = G.customPlagues.find((cp) => cp.plague?.code === code);
        if (pack) {
          activePack = pack;
          const customPlagueObj = {
            ...pack.plague,
            tier: 'niche',
            tierLabel: pack.plague.tierLabel || '自定义型',
            vaccineAvailable: pack.plague.vaccineAvailable !== undefined ? pack.plague.vaccineAvailable : (pack.plague.vaccine !== false),
            victory: pack.plague.victory || { label: '感染归零或全员接种', allowVaccine: true },
          };
          const pIdx = G.data.plagues.findIndex((p) => p.code === code);
          if (pIdx >= 0) G.data.plagues[pIdx] = customPlagueObj;
          else G.data.plagues.push(customPlagueObj);
          if (Array.isArray(pack.specialStrategies?.cards) && pack.specialStrategies.cards.length) {
            G.data.specialStrategies = G.data.specialStrategies || { plagues: [] };
            G.data.specialStrategies.plagues = (G.data.specialStrategies.plagues || []).filter((sp) => sp.code !== code);
            G.data.specialStrategies.plagues.push({ code, cards: pack.specialStrategies.cards });
          }
          if (Array.isArray(pack.cities) && pack.cities.length) {
            const byId = new Map(pack.cities.map((c) => [c.id, c]));
            G.data.cities = G.data.cities.map((base) => {
              const ov = byId.get(base.id);
              return ov ? { ...base, ...ov, x: base.x, y: base.y, sectorCode: base.sectorCode } : base;
            });
          }
          if (Array.isArray(pack.activeSkills) && pack.activeSkills.length) {
            G.data.activeSkills = pack.activeSkills;
          }
          if (Array.isArray(pack.news) && pack.news.length) {
            G.newsBank = { items: [...pack.news, ...(G.newsBank?.items || [])] };
          }
        }
        plagueCode = code;
      } else {
        plagueCode = G.draft.fixedPlague;
      }
    }

    const customTeam = Array.isArray(activePack?.chapter?.setup?.team) && activePack.chapter.setup.team.length === 7
      ? activePack.chapter.setup.team
      : null;
    const baseTeam = (customTeam || sc?.setup?.team || G.data.team).map((m, idx) => {
      const id = m.id || ('member_' + idx);
      return {
        ...m,
        id,
        assignment: G.draft.teamAssignments[id] || undefined,
      };
    });

    const packDilemmas = activePack?.chapter?.dilemmas || activePack?.dilemmas;
    const packEvents = activePack?.chapter?.events || activePack?.events;

    G.state = Sim.createState(G.data, {
      plague: plagueCode,
      origin: activePack?.chapter?.setup?.city || sc?.setup?.city || undefined,
      difficulty: G.draft.difficulty || 'normal',
      hqCity: G.draft.hqCity,
      hqTalent: G.draft.hqTalent,
      team: baseTeam,
      dilemmas: Array.isArray(packDilemmas) && packDilemmas.length ? packDilemmas : sc?.dilemmas,
      events: Array.isArray(packEvents) && packEvents.length ? packEvents : sc?.events,
      weeks: activePack?.chapter?.meta?.dayTotal || sc?.meta?.dayTotal,
      interactive: true,
      seed: activePack?.meta?.seed ?? sc?.meta?.seed ?? (Date.now() & 0xffff),
    });

    G.briefingQueue = [];
    G.activeBriefing = null;
    const bModal = $('#briefingModal');
    if (bModal) bModal.hidden = true;

    if (Object.values(G.draft.pendingCheats || {}).some(Boolean)) {
      Cheat.apply(G.state, G.draft.pendingCheats);
      G.draft.pendingCheats = {};
    }

    $('#scenarioTitle').textContent = sc?.meta?.title || '零号协议';
    G.selectedCity = null;
    G.dockMode = 'global';
    G.tickAccum = 0;
    const tickEl = $('#barWeekTick');
    if (tickEl) tickEl.style.width = '0%';
    G.coachDismissed = false;
    G.coachStrategyOpened = false;
    MapView.hideTooltip?.();
    const toastEl = $('#toast');
    if (toastEl) toastEl.hidden = true;
    const isCompactViewport = window.innerWidth <= 920 || window.innerHeight <= 520;
    setDockOpen(!isCompactViewport);
    $('#intro').hidden = true;
    $('#end').hidden = true;
    setSpeed(0); // 开局暂停供阅读五步指引，点击开始计时或变速键启动
    saveGame();
    renderAll();
  }

  /* ---------------- Rendering ---------------- */

  function renderAll() {
    if (!G.state) return;
    renderHUD();
    renderNewsBar();
    renderTacticalStrip();
    renderTelemetry();
    renderRightDock();
    renderCoach();
    MapView.render(G.state, G.data, G.selectedCity);
    if (!$('#strategy').hidden) {
      StrategyView.render(G.state, G.data, strategyHandlers());
    }
    const activeModeBtn = document.querySelector('#mapModes button.active');
    if (activeModeBtn) updateMapLegend(activeModeBtn.getAttribute('data-mode'));
    $('#cheatBanner').hidden = !G.state.cheat?.enabled;
  }

  function renderHUD() {
    const s = G.state;
    const inf = Sim.avgInfection(s);
    const totalPopM = s.cities.reduce((n, c) => n + c.population, 0);
    const cases = Math.round(inf * totalPopM * 1e6);
    const dead = Math.round(Sim.totalDeaths(s));
    const deadWk = Math.round(s.cities.reduce((n, c) => n + (c.deathsThisWeek || 0) * c.population * 1e6, 0));

    $('#statInfected').textContent = fmtPct(inf, 2);
    let extraInfTag = '';
    if (s.pathogenConfirmed || s.plague.code === 'N') {
      const pc = s.plague.code;
      if (pc === 'Z') extraInfTag = ` · 尸群 ${Math.round(s.pm?.undeadLoad || 0)}%`;
      else if (pc === 'R1') extraInfTag = ` · 猿群 ${Math.round(s.pm?.primateAwakened || 0)}%`;
      else if (pc === 'R2') extraInfTag = ` · 鲸群 ${Math.round(s.pm?.marineAwakened || 0)}%`;
      else if (pc === 'F') extraInfTag = ` · 孢子 ${Math.round(s.pm?.avgSpore || 0)}%`;
      else if (pc === 'G') extraInfTag = ` · 绿蚀 ${Math.round(s.pm?.avgOvergrowth || 0)}%`;
      else if (pc === 'Bl') extraInfTag = ` · 暗影 ${s.pm?.shadowTerritories || 0}城`;
      else if (pc === 'Pn') extraInfTag = ` · 潜伏 ${((s.pm?.totalLatentPct || 0) * 100).toFixed(1)}%`;
    }
    $('#statCases').textContent = fmtInt(cases) + ' 人' + extraInfTag;
    $('#statDead').textContent = fmtInt(dead);
    $('#statDeadDelta').textContent = '本周 +' + fmtInt(deadWk);

    // 疫苗 / 专属核心条切换
    if (s.plague.code === 'N') {
      $('#statPrimaryLabel').textContent = '终止密钥进度';
      const ks = Math.round(s.pm?.killSwitch || 0);
      $('#statCure').textContent = ks + '%';
      $('#barCure').style.width = ks + '%';
    } else if (s.plague.code === 'Bl' && s.pathogenConfirmed) {
      $('#statPrimaryLabel').textContent = '光敏阻断剂';
      const pd = Math.round(s.pm?.photoDisrupt || 0);
      $('#statCure').textContent = pd + '%';
      $('#barCure').style.width = pd + '%';
    } else if (s.plague.vaccineAvailable === false && s.pathogenConfirmed) {
      $('#statPrimaryLabel').textContent = '样本解析（无疫苗）';
      const an = Math.round(s.analysis || 0);
      $('#statCure').textContent = an + '%';
      $('#barCure').style.width = an + '%';
    } else if (s.deployed) {
      $('#statPrimaryLabel').textContent = '全球接种覆盖';
      const vx = Math.round(Sim.avgVaccination(s) * 100);
      $('#statCure').textContent = vx + '%';
      $('#barCure').style.width = vx + '%';
    } else {
      $('#statPrimaryLabel').textContent = s.policies.research ? '疫苗研发 / 产能' : '样本解析';
      const pct = s.policies.research ? Math.round((s.research + s.manufacturing) / 2) : Math.round(s.analysis || 0);
      $('#statCure').textContent = pct + '%';
      $('#barCure').style.width = pct + '%';
    }

    const flashKpi = (el, delta) => {
      if (!el || Math.abs(delta) < 2) return;
      el.classList.remove('flash-pos', 'flash-neg');
      void el.offsetWidth;
      el.classList.add(delta > 0 ? 'flash-pos' : 'flash-neg');
    };

    const auth = Math.round(s.authority);
    if (G.prevKpi.auth !== null && G.prevKpi.auth !== auth) flashKpi($('#kpiAuth'), auth - G.prevKpi.auth);
    G.prevKpi.auth = auth;
    $('#statAuthority').textContent = String(auth);
    $('#barAuthority').style.width = auth + '%';
    const ab = s.authorityBreakdown || {};
    $('#kpiAuth').title = `稳定度周变 ${ab.net >= 0 ? '+' : ''}${ab.net || 0}（死亡 ${ab.deaths || 0} · 过载 ${ab.overload || 0} · 失守 ${ab.lost || 0} · 稳控 +${ab.bonus || 0}）`;

    const resFloor = Math.max(0, Math.floor(s.resources || 0));
    if (G.prevKpi.res !== null && Math.abs(resFloor - G.prevKpi.res) >= 8) flashKpi($('#kpiRes'), resFloor - G.prevKpi.res);
    G.prevKpi.res = resFloor;
    $('#statResources').textContent = String(resFloor);
    const ec = s.economySummary || { netIncome: 0, grossIncome: 0, upkeep: 0 };
    const netEl = $('#statNetIncome');
    netEl.textContent = `${ec.netIncome >= 0 ? '+' : ''}${ec.netIncome.toFixed(1)}/周`;
    netEl.className = ec.netIncome < 0 ? 'net-neg' : (ec.netIncome < 1.5 ? 'net-tight' : 'net-pos');
    $('#kpiRes').title = `周收入 +${ec.grossIncome} · 周维护 -${ec.upkeep} · 净收支 ${ec.netIncome >= 0 ? '+' : ''}${ec.netIncome}（点击查看明细并可随时暂停政策）`;
    if (!$('#fiscalModal').hidden) renderFiscalModal();

    $('#statWeek').textContent = String(s.week);

    const hudDiff = $('#hudDiffBadge');
    if (hudDiff && Sim.difficultySpec) {
      const dSpec = Sim.difficultySpec(s, G.data);
      hudDiff.textContent = (dSpec.name || '常规').replace(/（.*）/, '');
      hudDiff.className = 'pill diff-pill diff-' + (dSpec.id || 'normal');
    }

    // 严重度大气氛围分级 0..4 + 病原确认后专属主题氛围
    const sev = inf > 0.12 || auth < 25 ? 4 : (inf > 0.05 || auth < 45 ? 3 : (inf > 0.015 ? 2 : (inf > 0.002 ? 1 : 0)));
    document.body.setAttribute('data-severity', String(sev));
    document.body.setAttribute('data-plague', s.pathogenConfirmed ? (s.plague?.code || 'unknown') : 'unknown');

    // 更新左侧导航徽章：活跃敌情数 / 待命侦察人数
    const hCount = (s.special?.hostiles || []).length + (s.plague.code === 'Bl' && s.pathogenConfirmed ? (s.pm?.bloodlords || []).filter((b) => b.alive && b.exposed).length : 0);
    const bh = $('#badgeHostiles');
    if (bh) { bh.hidden = hCount === 0; bh.textContent = String(hCount); }

    const hasUnknown = s.cities.some((c) => !c.destroyed && !c.known);
    const idleOps = hasUnknown ? s.team.filter((m) => m.alive && m.role.includes('实地') && (!m.city || Sim.cityById(s, m.city)?.known)).length : 0;
    const bt = $('#badgeIdleTeam');
    if (bt) { bt.hidden = idleOps === 0; bt.textContent = String(idleOps); }
  }

  function renderNewsBar() {
    const feed = G.state.newsFeed || [];
    const latest = feed[0];
    const badge = $('#newsBadge');
    const text = $('#newsHeadlineText');
    if (latest) {
      const voiceLabel = { wire: '快讯', social: '热搜', field: '一线', tabloid: '传闻', official: '简报', anomaly: '异象', alert: '战情' }[latest.voice] || 'NEWS';
      badge.textContent = voiceLabel;
      badge.className = 'news-badge voice-' + (latest.voice || 'wire');
      text.textContent = `[W${latest.week}] ${latest.headline}`;
    } else {
      badge.textContent = 'NEWS';
      badge.className = 'news-badge';
      text.textContent = '全球指挥链路已建立，等待首周部署。';
    }
    $('#newsCount').textContent = feed.length + ' 条';
    if (!$('#newsDropdown').hidden) {
      $('#newsList').innerHTML = feed.length
        ? feed.map((n) => `
            <article class="news-card">
              <div class="news-card-meta"><b>${esc(n.source)}</b><span>第 ${n.week} 周</span></div>
              <h4>${esc(n.headline)}</h4>
              <p>${esc(n.body)}</p>
            </article>
          `).join('')
        : '<p class="muted pad-12">暂无战情新闻，推进时间后将实时播报。</p>';
    }
  }

  function renderTacticalStrip() {
    const strip = $('#tacticalStrip');
    if (!strip || !G.state) return;
    const focus = Sim.getPriorityFocus(G.state);
    if (!focus.length) { strip.innerHTML = ''; return; }
    // 顶部显示最紧迫的 1 条（有敌情/危机时最多显示 2 条，避免遮挡地图）
    const maxShow = focus.filter((f) => f.severity === 'danger').length >= 2 ? 2 : 1;
    const list = focus.slice(0, maxShow);
    strip.innerHTML = list.map((f, idx) => `
      <div class="focus-pill sev-${esc(f.severity || 'info')}">
        <div class="focus-main">
          <span class="focus-tag">${esc(f.tag)}</span>
          <div class="focus-copy">
            <b>${esc(f.title)}</b>
            <small>${esc(f.detail)}</small>
          </div>
        </div>
        <div class="focus-actions">
          ${f.quick ? `<button type="button" class="btn primary sm focus-quick" data-focus-quick="${idx}">${esc(f.quick.label)}</button>` : ''}
          <button type="button" class="btn ${(f.severity === 'danger' || f.severity === 'ok') && !f.quick ? 'primary' : 'ghost'} sm" data-focus-idx="${idx}">${esc(f.actionLabel || '前往')}</button>
        </div>
      </div>
    `).join('');

    $$('[data-focus-quick]', strip).forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = list[Number(btn.getAttribute('data-focus-quick'))];
        const q = item?.quick;
        if (!q) return;
        let res = null;
        if (q.kind === 'dispatch') {
          res = Sim.assignMember(G.state, q.memberId, 'city', q.cityId);
        } else if (q.kind === 'assignLab') {
          res = Sim.assignMember(G.state, q.memberId, 'lab', q.cityId);
        } else if (q.kind === 'deployLab') {
          res = Sim.deployLab(G.state, q.cityId);
        }
        if (res) {
          showToast(res.msg);
          AudioMgr.play(res.ok ? 'confirm' : 'warn');
          if (res.ok) saveGame();
          renderAll();
        }
      });
    });

    $$('[data-focus-idx]', strip).forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = list[Number(btn.getAttribute('data-focus-idx'))];
        if (!item) return;
        AudioMgr.play('select');
        if (item.actionType === 'city' && item.targetId) {
          G.selectedCity = item.targetId;
          G.dockMode = 'city';
          setDockOpen(true);
          renderAll();
        } else if (item.actionType === 'strategy') {
          G.coachStrategyOpened = true;
          $('#strategy').hidden = false;
          renderAll();
        } else if (item.actionType === 'plagueAction' && item.targetId) {
          const r = Sim.usePlagueAction(G.state, item.targetId);
          showToast(r.msg);
          if (G.state.outcome) openEndModal();
          renderAll();
        }
      });
    });
  }

  function buildSparklineSvg(history, wide) {
    const pts = Array.isArray(history) ? history : [];
    if (pts.length < 2) {
      return '<p class="muted m-0">推进 2 周后生成多维疫情趋势曲线（感染 / 接种 / 稳定）。</p>';
    }
    const W = wide ? 640 : 268, H = wide ? 80 : 68, pad = 4;
    const maxInf = Math.max(5, ...pts.map((p) => p.infectedPct || 0));
    const poly = (getter, maxY) => pts.map((p, i) => {
      const x = pad + (i / (pts.length - 1)) * (W - pad * 2);
      const y = H - pad - Math.min(1, Math.max(0, getter(p) / maxY)) * (H - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');

    const infPts = poly((p) => p.infectedPct || 0, maxInf);
    const vaxPts = poly((p) => p.vaccinatedPct || 0, 100);
    const authPts = poly((p) => p.authority || 0, 100);
    const first = pts[0];
    const last = pts[pts.length - 1];
    const spanTag = wide && first?.week != null && last?.week != null
      ? `<span class="spark-span">第 ${first.week}–${last.week} 周</span>`
      : '';

    return `
      <svg class="spark-svg" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" aria-label="近24周态势曲线">
        <line x1="0" y1="${H - pad}" x2="${W}" y2="${H - pad}" stroke="rgba(105,178,218,0.16)" stroke-width="1" vector-effect="non-scaling-stroke"/>
        <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="rgba(105,178,218,0.1)" stroke-dasharray="3 4" stroke-width="1" vector-effect="non-scaling-stroke"/>
        <polyline fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-opacity="0.88" vector-effect="non-scaling-stroke" points="${authPts}"/>
        <polyline fill="none" stroke="#38bdf8" stroke-width="1.8" vector-effect="non-scaling-stroke" points="${vaxPts}"/>
        <polyline fill="none" stroke="#ff5d55" stroke-width="2.1" vector-effect="non-scaling-stroke" points="${infPts}"/>
      </svg>
      <div class="spark-legend">
        <span><i class="spark-dot-inf"></i>感染 ${(last.infectedPct || 0).toFixed(2)}%</span>
        <span><i class="spark-dot-vax"></i>接种 ${Math.round(last.vaccinatedPct || 0)}%</span>
        <span><i class="spark-dot-auth"></i>稳定 ${Math.round(last.authority || 0)}</span>
        ${spanTag}
      </div>
    `;
  }

  function renderTelemetry() {
    const s = G.state;
    $('#telPathogen').textContent = Sim.pathogenLabel(s);
    const knownCount = s.cities.filter((c) => c.known).length;
    $('#telKnown').textContent = `${knownCount} / ${s.cities.length}`;
    const aliveTeam = s.team.filter((m) => m.alive).length;
    $('#telTeam').textContent = `${aliveTeam} / ${s.team.length}`;

    const meter = Sim.plagueMeter(s);
    const wrap = $('#telMeterWrap');
    if (s.pathogenConfirmed || s.plague.code === 'N') {
      $('#telMeterLabel').textContent = meter.label;
      $('#telMeterVal').textContent = `${meter.value}${meter.unit}`;
      wrap.classList.toggle('danger', !!meter.danger);
    } else if (s.known) {
      $('#telMeterLabel').textContent = '复核状态';
      $('#telMeterVal').textContent = '待复核';
      wrap.classList.remove('danger');
    } else {
      $('#telMeterLabel').textContent = '识别进度';
      $('#telMeterVal').textContent = Math.round(s.identProgress || 0) + '%';
      wrap.classList.remove('danger');
    }
  }

  function clearCoachTargets() {
    $$('.coach-target-pulse').forEach((el) => el.classList.remove('coach-target-pulse'));
    MapView.setCoachTarget?.(null);
  }

  function pickCoachTargetCities(s) {
    const knownCities = (s.cities || []).filter((c) => c.known && !c.destroyed);
    const labReadyCity = (s.labSites || [])[0] || (s.labBuilds || [])[0]?.city;
    const hqKnown = knownCities.find((c) => c.id === s.hqCity) || knownCities[0];
    let unknownTarget = null;
    let scoutOrigin = hqKnown;
    for (const k of knownCities) {
      for (const nbId of (k.neighbors || [])) {
        const nb = Sim.cityById(s, nbId);
        if (nb && !nb.known && !nb.destroyed) {
          unknownTarget = nb;
          scoutOrigin = k;
          break;
        }
      }
      if (unknownTarget) break;
    }
    if (!unknownTarget) {
      unknownTarget = (s.cities || []).find((c) => !c.known && !c.destroyed) || null;
    }
    return { hqKnown, labReadyCity, unknownTarget, scoutOrigin };
  }

  function renderCoach() {
    const card = $('#coachCard');
    clearCoachTargets();
    if (G.coachDismissed || G.state.outcome) { card.hidden = true; return; }
    const s = G.state;
    const stepLab = s.labSites.length > 0 || s.labBuilds.length > 0;
    const stepStaff = s.team.some((m) => m.alive && m.assignment === 'lab' && s.labSites.includes(m.city));
    const stepRecon = s.cities.filter((c) => c.known).length >= 3;
    const stepKnown = s.known;
    const stepStrat = G.coachStrategyOpened || Object.keys(s.policies).length > 0 || Object.keys(s.tech).length > 0;

    const doneMap = { lab: stepLab, staff: stepStaff, recon: stepRecon, known: stepKnown, strategy: stepStrat };
    const doneCount = Object.values(doneMap).filter(Boolean).length;
    if (doneCount >= 5) {
      G.coachDismissed = true;
      card.hidden = true;
      return;
    }

    card.hidden = false;
    $('#coachProgress').textContent = `${doneCount} / 5`;
    const order = ['lab', 'staff', 'recon', 'known', 'strategy'];
    const curKey = order.find((k) => !doneMap[k]) || 'strategy';
    $$('#coachSteps li').forEach((li) => {
      const k = li.getAttribute('data-step');
      li.classList.toggle('done', !!doneMap[k]);
      li.classList.toggle('current', k === curKey);
    });

    const { hqKnown, labReadyCity, unknownTarget, scoutOrigin } = pickCoachTargetCities(s);
    const labBuilding = s.labSites.length === 0 && s.labBuilds.length > 0;
    let spotTitle = '';
    let spotDesc = '';
    let focusLabel = '定位引导';
    let spotIcon = Icons.forStrategy('testing');

    if (curKey === 'lab') {
      spotTitle = '01 · 建设首座战地实验室';
      spotDesc = hqKnown
        ? `点选地图上高亮的「${hqKnown.name}」，在右侧点击「建实验室 (5点)」。`
        : '点选任意已知城市，在右侧点击「建实验室」。';
      focusLabel = hqKnown ? `打开 ${hqKnown.name}` : '定位城市';
      spotIcon = Icons.forStrategy('research');
      if (G.dockOpen && G.dockMode === 'city' && $('#buildLabBtn')) {
        $('#buildLabBtn').classList.add('coach-target-pulse');
      } else if (hqKnown) {
        MapView.setCoachTarget?.({ type: 'city', cityId: hqKnown.id, label: '点此建实验室' });
      }
    } else if (curKey === 'staff') {
      spotIcon = Icons.forStrategy('hospital');
      if (labBuilding) {
        spotTitle = '02 · 等待实验室完工并驻站';
        spotDesc = '实验室施工中，点「1×」推进 1 周完工后即可派驻科研官。';
        focusLabel = G.speed === 0 ? '开始 1× 推进' : '查看实验室城';
        if (G.speed === 0) $('.speed-group button[data-speed="1"]')?.classList.add('coach-target-pulse');
        if (labReadyCity) MapView.setCoachTarget?.({ type: 'city', cityId: labReadyCity, label: '施工中·即将完工' });
      } else {
        spotTitle = '02 · 派科研人员进驻实验室';
        spotDesc = `打开「队伍」或在「${labReadyCity || '实验室城市'}」指派科研官进实验室。`;
        focusLabel = '一键打开队伍';
        $('#railTeam')?.classList.add('coach-target-pulse');
        if (labReadyCity) MapView.setCoachTarget?.({ type: 'city', cityId: labReadyCity, label: '派科研官进驻' });
      }
    } else if (curKey === 'recon') {
      spotIcon = Icons.forStrategy('detect');
      spotTitle = '03 · 侦察灰色未勘探区块';
      spotDesc = unknownTarget
        ? `点选虚线指向的灰色区块「${unknownTarget.sectorCode}」，点击派出实地组即可。`
        : '点选任意灰色未知区块并派出实地组侦察。';
      focusLabel = unknownTarget ? `定位 ${unknownTarget.sectorCode}` : '定位未知区';
      if (G.dockOpen && G.dockMode === 'city' && G.selectedCity === unknownTarget?.id) {
        $('[data-scout-member]')?.classList.add('coach-target-pulse');
      } else if (unknownTarget) {
        MapView.setCoachTarget?.({
          type: 'scout',
          cityId: unknownTarget.id,
          fromCityId: scoutOrigin?.id,
          label: '点此派实地组侦察',
        });
      }
    } else if (curKey === 'known') {
      spotIcon = Icons.forStrategy('testing');
      spotTitle = '04 · 推进时间完成病原初判';
      spotDesc = G.speed === 0
        ? '点击右上角「1× / 2×」开始推演，等待实验室给出病原初判。'
        : `正在推演解析中（当前识别 ${Math.round(s.identProgress || 0)}%），即将触发初判。`;
      focusLabel = G.speed === 0 ? '开始 1× 推演' : '加速至 2×';
      if (G.speed === 0) $('.speed-group button[data-speed="1"]')?.classList.add('coach-target-pulse');
    } else {
      spotIcon = Icons.forStrategy('masks');
      spotTitle = '05 · 打开「手段」启用首项措施';
      spotDesc = '点击左侧闪烁的「手段」按钮，启用「扩大检测」或「口罩令」压制传播。';
      focusLabel = '立即打开手段';
      $('#railStrategy')?.classList.add('coach-target-pulse');
    }

    const spotIcoEl = $('#coachSpotIco');
    if (spotIcoEl) spotIcoEl.innerHTML = spotIcon;
    const spotTitleEl = $('#coachSpotTitle');
    if (spotTitleEl) spotTitleEl.textContent = spotTitle;
    const spotDescEl = $('#coachSpotDesc');
    if (spotDescEl) spotDescEl.textContent = spotDesc;
    const focusBtn = $('#coachFocusBtn');
    if (focusBtn) {
      focusBtn.textContent = focusLabel;
      focusBtn.dataset.stepKey = curKey;
    }
    $('#coachAction').textContent = G.speed === 0 ? '开始 (1×)' : '运行中';
  }

  /* ---------------- Right Dock (Global Situation <-> Layered City Panel) ---------------- */

  function renderRightDock() {
    const dock = $('#rightDock');
    const s = G.state;
    if (G.dockMode === 'city' && G.selectedCity) {
      const city = Sim.cityById(s, G.selectedCity);
      if (city) {
        renderCityInspector(dock, s, city);
        return;
      }
    }
    renderGlobalSituation(dock, s);
  }

  function renderGlobalSituation(dock, s) {
    const meter = Sim.plagueMeter(s);
    const knownCities = s.cities.filter((c) => c.known && !c.destroyed).sort((a, b) => b.infected - a.infected);
    const hostiles = s.special?.hostiles || [];
    const globalSkills = (s.activeSkills || []).filter((sk) => sk.layer === 'global');
    const cs = s.special?.contact;
    const def = Special.defOf(s.plague);
    const checklist = Sim.getVictoryChecklist(s);
    const ab = s.authorityBreakdown || {};
    const ec = s.economySummary || { grossIncome: 0, upkeep: 0, netIncome: 0 };

    const tabHtml = `
      <nav class="dock-tabs" aria-label="态势子视图">
        <button type="button" class="dock-tab${G.dockTab === 'overview' ? ' active' : ''}" data-dtab="overview">战情总览</button>
        <button type="button" class="dock-tab${G.dockTab === 'log' ? ' active' : ''}" data-dtab="log">战报日志 (${(s.log || []).length})</button>
        <button type="button" class="dock-tab${G.dockTab === 'cities' ? ' active' : ''}" data-dtab="cities">城市对比 (${knownCities.length})</button>
      </nav>
    `;

    let bodyHtml = '';
    if (G.dockTab === 'log') {
      const filters = [
        { id: 'all', label: '全部' },
        { id: 'enemy', label: '敌情/防线' },
        { id: 'action', label: '策略/调派' },
        { id: 'crisis', label: '突变/危机' },
      ];
      const matchFilter = (entry) => {
        if (G.logFilter === 'all') return true;
        const tag = entry.tag || '';
        if (G.logFilter === 'enemy') return /敌情|防线|尸潮|血系|猎杀|始祖|设施遭袭|港口|硬件|根系/.test(tag);
        if (G.logFilter === 'action') return /策略|政策|实验室|调派|侦察|流调|技能|管控|援助/.test(tag);
        return /危机|失守|毁灭|逃逸|院感|爆雷|回流|难民|延迟|困境|复核|终局/.test(tag);
      };
      const clsOf = (tag) => /敌情|失守|毁灭|告急|猩红|爆雷|遭袭/.test(tag) ? 'tag-danger' : (/复核|逃逸|难民|回流|延迟|困境/.test(tag) ? 'tag-warn' : (/拦截|清除|疫苗|策略网/.test(tag) ? 'tag-ok' : ''));
      const logs = (s.log || []).filter(matchFilter).slice(0, 45);
      bodyHtml = `
        <div class="log-filters">
          ${filters.map((f) => `<button type="button" class="chip-btn${G.logFilter === f.id ? ' active' : ''}" data-lfilt="${f.id}">${f.label}</button>`).join('')}
        </div>
        <div class="log-list">
          ${logs.length ? logs.map((e) => `
            <article class="log-entry ${clsOf(e.tag || '')}">
              <div class="log-entry-head"><b>[${esc(e.tag)}]</b><span>第 ${e.week} 周</span></div>
              <div>${esc(e.text)}</div>
            </article>
          `).join('') : '<p class="muted">暂无该分类战报记录。</p>'}
        </div>
      `;
    } else if (G.dockTab === 'cities') {
      const sorts = [
        { id: 'infected', label: '按感染' },
        { id: 'load', label: '按负荷' },
        { id: 'vaccinated', label: '按接种' },
        { id: 'defense', label: '按城防' },
      ];
      const sorted = knownCities.slice().sort((a, b) => {
        if (G.matrixSort === 'load') return (b.hospitalLoad || 0) - (a.hospitalLoad || 0);
        if (G.matrixSort === 'vaccinated') return (b.vaccinated || 0) - (a.vaccinated || 0);
        if (G.matrixSort === 'defense') return Special.defensePowerOf(s, b) - Special.defensePowerOf(s, a);
        return (b.infected || 0) - (a.infected || 0);
      });
      bodyHtml = `
        <div class="matrix-sorts">
          ${sorts.map((so) => `<button type="button" class="chip-btn${G.matrixSort === so.id ? ' active' : ''}" data-msort="${so.id}">${so.label}</button>`).join('')}
        </div>
        <table class="matrix-table">
          <thead><tr><th>城市</th><th>感染</th><th>负荷</th><th>接种</th><th>防卫</th></tr></thead>
          <tbody>
            ${sorted.map((c) => {
              const dispInf = (s.plague.code === 'Bl' || s.plague.code === 'T') ? (c.reportedInfected ?? c.infected) : c.infected;
              const defPow = Special.defensePowerOf(s, c);
              return `
                <tr data-jump-city="${esc(c.id)}">
                  <td><b>${esc(c.name)}</b>${c.id === s.hqCity ? ' ⌂' : ''}${Sim.hasLab(s, c.id) ? ' ⚗' : ''}</td>
                  <td class="${dispInf > 0.03 ? 'txt-crimson' : ''}">${fmtPct(dispInf, 1)}</td>
                  <td class="${c.hospitalLoad > 1 ? 'txt-crimson' : ''}">${c.hospitalLoad.toFixed(1)}×</td>
                  <td class="txt-emerald">${Math.round(c.vaccinated * 100)}%</td>
                  <td>${(s.pathogenConfirmed || defPow > 0) ? defPow : '—'}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } else {
      bodyHtml = `
        <section class="dock-card${meter.danger ? ' danger' : ''}">
          <h3>胜负进度清单 · ${s.pathogenConfirmed || s.plague.code === 'N' ? esc(s.plague.name) : '初判阶段'}</h3>
          <div class="check-list">
            ${checklist.map((item) => `
              <div class="check-item${item.met ? ' met' : ''}${item.danger ? ' danger' : ''}">
                <div class="check-head">
                  <span>${item.met ? '☑' : '☐'} ${esc(item.label)}</span>
                  <b>${esc(item.text)}</b>
                </div>
                <progress class="clean-prog" value="${Math.max(0, Math.min(100, Math.round(item.pct || 0)))}" max="100"></progress>
              </div>
            `).join('')}
          </div>
          ${s.plague.code === 'N' ? `
            <button type="button" class="btn primary sm mt-10 w-full" data-plague-act="broadcastKillSwitch" ${(s.pm?.killSwitch || 0) >= 100 ? '' : 'disabled'}>
              ${(s.pm?.killSwitch || 0) >= 100 ? '⚡ 立即广播终止密钥（获胜）' : `终止密钥破译中 ${Math.round(s.pm?.killSwitch || 0)}%`}
            </button>
          ` : ''}
        </section>

        <section class="dock-card">
          <h3>近 24 周趋势曲线</h3>
          <div class="spark-wrap">${buildSparklineSvg(s.stats?.history)}</div>
        </section>

        <section class="dock-card" id="globalAttributionCard">
          <h3>稳定度与财政周度归因</h3>
          <div class="driver-rows">
            <div class="driver-row"><span>稳定周变（死亡 ${ab.deaths || 0} / 过载 ${ab.overload || 0} / 失守 ${ab.lost || 0} / 稳控 +${ab.bonus || 0}）</span><b class="${(ab.net || 0) >= 0 ? 'pos' : 'neg'}">${(ab.net || 0) >= 0 ? '+' : ''}${ab.net || 0}</b></div>
            <div class="driver-row"><span>财政收支（收入 +${ec.grossIncome} / 维护 -${ec.upkeep}）</span><b class="${ec.netIncome >= 0 ? 'pos' : 'neg'}">${ec.netIncome >= 0 ? '+' : ''}${ec.netIncome}/周</b></div>
          </div>
          ${(() => {
            const drags = s.cities
              .filter((c) => c.known && !c.destroyed && !c.lost && (c.hospitalLoad > 1.05 || c.panic > 0.45))
              .sort((a, b) => (b.hospitalLoad + b.panic) - (a.hospitalLoad + a.panic))
              .slice(0, 2);
            return drags.length
              ? `<div class="row-gap flex-wrap mt-8">${drags.map((c) => `<button type="button" class="btn ghost sm" data-jump-city="${esc(c.id)}">查看拖累点 · ${esc(c.name)}（负荷 ${c.hospitalLoad.toFixed(1)}）</button>`).join('')}</div>`
              : '';
          })()}
          ${(ec.netIncome < 2 || (ec.upkeep || 0) >= 3) ? '<button type="button" class="btn ghost sm mt-8 w-full" data-open-fiscal>调节收支与高耗能政策</button>' : ''}
        </section>

        ${cs && s.pathogenConfirmed ? (() => {
          const cLv = Special.contactLevel ? Special.contactLevel(s) : 0;
          const req = cs.demands?.[0] || { resources: 28, authority: 4 };
          const canContact = cLv >= 1;
          const canDemands = cLv >= 2;
          const canAgree = cLv >= 3 && s.resources >= (req.resources || 0);
          const contactTip = canContact ? '建立初步信号接触' : `需先在任意已知城建成 Lv.1 专项设施（当前最高 Lv.${cLv}）`;
          const demandsTip = canDemands ? '破译对方和平共存条件' : `需先升至 Lv.2 专项设施（当前最高 Lv.${cLv}）`;
          const agreeTip = cLv < 3
            ? `需先升至 Lv.3 专项设施（当前最高 Lv.${cLv}）`
            : (s.resources < (req.resources || 0)
              ? `调度点不足（需 ${req.resources} 点，当前 ${Math.floor(s.resources)} 点）`
              : `消耗 ${req.resources || 0} 调度点与 ${req.authority || 0} 稳定度签署共存协议`);
          return `
          <section class="dock-card warn">
            <h3>外交共存线 · ${esc(def.faction)}（当前专项最高 Lv.${cLv}）</h3>
            <p class="muted m-0 mb-8">${cs.stage >= 2 ? `对方诉求：${esc(req.text || '')}（消耗 ${req.resources || 0}点 · 稳定 -${req.authority || 0}）` : '升级任意城市专项设施（Lv.1→Lv.3）可建立信号接触并谈判共存。'}</p>
            <div class="row-gap flex-wrap">
              ${!cs.contacted ? `<button type="button" class="btn sm" data-dip="contact" ${canContact ? '' : 'disabled'} title="${esc(contactTip)}">建立接触 (Lv.1)</button>` : ''}
              ${cs.contacted && cs.stage < 2 ? `<button type="button" class="btn sm" data-dip="demands" ${canDemands ? '' : 'disabled'} title="${esc(demandsTip)}">听取诉求 (Lv.2)</button>` : ''}
              ${cs.stage >= 2 && !cs.agreement ? `<button type="button" class="btn primary sm" data-dip="agree" ${canAgree ? '' : 'disabled'} title="${esc(agreeTip)}">签署共存协议 (${req.resources || 28}点)</button>` : ''}
            </div>
          </section>`;
        })() : ''}

        ${hostiles.length ? `
          <section class="dock-card danger">
            <h3>活跃敌情单位与落点预判（${hostiles.length}）</h3>
            <div class="hotspot-list">
              ${hostiles.map((h) => {
                const isT = h.status === 'transit' && h.target;
                const nextId = isT ? h.target : h.plannedTarget;
                const curLbl = Special.cityLabel ? Special.cityLabel(s, h.city) : h.city;
                const nextLbl = nextId && Special.cityLabel ? Special.cityLabel(s, nextId) : nextId;
                const pv = nextId ? Special.previewDefense(s, nextId, h.threat, h.behavior) : null;
                const statusTxt = nextId
                  ? (isT ? `${curLbl} → ${nextLbl}（转移中·剩${h.eta}周）` : `驻${curLbl} · ${h.departIn}周后→${nextLbl}`)
                  : `驻留 ${curLbl}`;
                return `
                  <button type="button" class="hotspot-item" data-jump-city="${esc(nextId || h.city)}">
                    <div>
                      <b>${esc(h.name)}（威胁 ${h.threat}）</b>
                      <small>${esc(statusTxt)}</small>
                      ${pv ? `<small class="block ${pv.willIntercept ? 'txt-soft-green' : 'txt-soft-red'}">${esc(pv.summary)}</small>` : ''}
                    </div>
                    <span class="pill ${pv?.willIntercept ? 'ok' : 'danger'}">${pv?.willIntercept ? '可拦截' : '去布防'}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}

        ${s.plague.code === 'Bl' && s.pathogenConfirmed ? `
          <section class="dock-card danger">
            <h3>始祖追踪档案</h3>
            <div class="hotspot-list">
              ${(s.pm?.bloodlords || []).map((bl) => {
                const blLbl = Special.cityLabel ? Special.cityLabel(s, bl.city) : bl.city;
                return `
                <div class="hotspot-item cursor-default">
                  <div><b>${esc(bl.name)}</b><small>${!bl.alive ? '已清除' : (bl.exposed ? `藏身：${esc(blLbl)}（抗性 ${bl.hp}）` : '行踪隐匿 · 需审计疑似太平都市')}</small></div>
                  <span class="pill ${bl.alive ? (bl.exposed ? 'danger' : 'warn') : 'ok'}">${!bl.alive ? '清除' : (bl.exposed ? '已暴露' : '潜伏')}</span>
                </div>`;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <section class="dock-card">
          <h3>热点城市（点击直达）</h3>
          <div class="hotspot-list">
            ${knownCities.slice(0, 6).map((c) => {
              const dispInf = (s.plague.code === 'Bl' || s.plague.code === 'T') ? (c.reportedInfected ?? c.infected) : c.infected;
              return `
                <button type="button" class="hotspot-item" data-jump-city="${esc(c.id)}">
                  <div><b>${esc(c.name)}${c.id === s.hqCity ? ' · HQ' : ''}</b><small>感染 ${fmtPct(dispInf)} · 接种 ${Math.round(c.vaccinated * 100)}%</small></div>
                  <span class="pill ${c.lost ? 'danger' : (dispInf > 0.03 ? 'warn' : '')}">${c.lost ? '失守' : (c.camouflageActive ? '太平?' : '查看')}</span>
                </button>
              `;
            }).join('')}
          </div>
        </section>

        ${globalSkills.length ? `
          <section class="dock-card">
            <h3>行动组全局技能</h3>
            <div class="skill-list">
              ${globalSkills.map((sk) => {
                const owner = s.team.find((m) => m.id === sk.owner);
                const cd = s.skillCooldowns[sk.id] || 0;
                const disabled = !owner?.alive || cd > 0 || s.resources < sk.cost;
                const skTip = !owner?.alive
                  ? '所属干员已阵亡，无法发动'
                  : (cd > 0
                    ? `技能冷却中（剩余 ${cd} 周）`
                    : (s.resources < sk.cost ? `调度点不足（需 ${sk.cost} 点，当前 ${Math.floor(s.resources)} 点）` : `消耗 ${sk.cost} 点立即发动`));
                return `
                  <button type="button" class="skill-btn" data-use-skill="${esc(sk.id)}" ${disabled ? 'disabled' : ''} title="${esc(skTip)}">
                    <div><b>${esc(owner?.name || '')} · ${esc(sk.name)}</b><small>${esc(sk.desc)}</small></div>
                    <span class="pill">${cd > 0 ? `CD ${cd}周` : `${sk.cost}点`}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}
      `;
    }

    dock.innerHTML = `
      <header class="dock-head">
        <div>
          <h2>全球态势</h2>
          <div class="dock-sub">${esc(Sim.pathogenLabel(s))} · ${s.pathogenConfirmed ? esc(s.plague.tierLabel) : '待复核'}</div>
        </div>
        <button type="button" class="icon-btn" id="dockCloseBtn" aria-label="收起面板">×</button>
      </header>
      ${tabHtml}
      <div class="dock-body">${bodyHtml}</div>
    `;

    $$('[data-dtab]', dock).forEach((b) => b.addEventListener('click', () => {
      G.dockTab = b.getAttribute('data-dtab');
      renderRightDock();
    }));
    $$('[data-lfilt]', dock).forEach((b) => b.addEventListener('click', () => {
      G.logFilter = b.getAttribute('data-lfilt');
      renderRightDock();
    }));
    $$('[data-msort]', dock).forEach((b) => b.addEventListener('click', () => {
      G.matrixSort = b.getAttribute('data-msort');
      renderRightDock();
    }));

    $('#dockCloseBtn', dock)?.addEventListener('click', () => setDockOpen(false));
    $$('[data-open-fiscal]', dock).forEach((b) => b.addEventListener('click', openFiscalModal));
    $$('[data-jump-city]', dock).forEach((b) => b.addEventListener('click', () => {
      G.selectedCity = b.getAttribute('data-jump-city');
      G.dockMode = 'city';
      renderAll();
    }));
    $$('[data-use-skill]', dock).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.useActiveSkill(G.state, b.getAttribute('data-use-skill'));
      showToast(r.msg);
      if (r.ok) { AudioMgr.play('confirm'); saveGame(); } else AudioMgr.play('warn');
      renderAll();
    }));
    $$('[data-plague-act]', dock).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.usePlagueAction(G.state, b.getAttribute('data-plague-act'));
      showToast(r.msg);
      if (r.ok) { AudioMgr.play('confirm'); saveGame(); } else AudioMgr.play('warn');
      if (G.state.outcome) openEndModal();
      renderAll();
    }));
    $$('[data-dip]', dock).forEach((b) => b.addEventListener('click', () => {
      const act = b.getAttribute('data-dip');
      const r = act === 'contact' ? Special.makeContact(G.state) : (act === 'demands' ? Special.hearDemands(G.state) : Special.signAgreement(G.state));
      showToast(r.msg);
      if (r.ok) {
        AudioMgr.play('confirm');
        Sim.checkOutcome(G.state);
        saveGame();
        if (G.state.outcome) { clearSave(); AudioMgr.play('win'); openEndModal(); }
      } else AudioMgr.play('warn');
      renderAll();
    }));
  }

  function renderCityInspector(dock, s, c) {
    const def = Special.defOf(s.plague);
    const hasLab = Sim.hasLab(s, c.id);
    const labBuilding = (s.labBuilds || []).some((b) => b.cityId === c.id);
    const stationed = s.team.filter((m) => m.alive && m.city === c.id);
    const citySkills = (s.activeSkills || []).filter((sk) => sk.layer === 'city');

    const incomingHostiles = (s.special?.hostiles || []).filter((h) => (h.status === 'transit' ? h.target : h.plannedTarget) === c.id);
    const curDefPow = Special.defensePowerOf(s, c);
    const incomingBanner = incomingHostiles.length ? incomingHostiles.map((h) => {
      const pv = Special.previewDefense(s, c.id, h.threat, h.behavior);
      const etaTxt = h.status === 'transit' ? `${h.eta} 周后抵达` : `${h.departIn} 周后从 ${h.city} 出发`;
      return `
        <div class="dock-card ${pv.willIntercept ? '' : 'danger'}">
          <h3>${pv.willIntercept ? '✓ 敌情来袭 · 防线可拦截' : '⚠ 敌情来袭 · 防卫不足！'}</h3>
          <p class="muted m-0 mb-6">「${esc(h.name)}」（威胁 ${h.threat}）${esc(etaTxt)}。当前本城防卫战力 <b>${curDefPow}</b>（城防 ${c.defense} + 清剿 ${c.clearTeam ? 2 : 0} + 实地组 ${curDefPow - c.defense - (c.clearTeam ? 2 : 0)}）。</p>
          <p class="muted m-0 ${pv.willIntercept ? 'txt-soft-green' : 'txt-soft-red'}">${pv.willIntercept ? '保持现有防卫即可在抵达时全歼该股敌情。' : `若不增援将：${esc(pv.consequence)}。立即派实地组进城（+1 防卫，同时解锁侦察）或升级专项设施！`}</p>
        </div>
      `;
    }).join('') : '';

    if (!c.known) {
      const freeField = s.team.filter((m) => m.alive && m.role.includes('实地'));
      dock.innerHTML = `
        <header class="dock-head">
          <div>
            <h2>${esc(c.sectorCode)} · 未勘探区块</h2>
            <div class="dock-sub">${esc(c.climate)} · 需实地侦察解锁情报 · 防卫 ${curDefPow}</div>
          </div>
          <button type="button" class="icon-btn" id="backGlobalBtn" title="返回全球态势">←</button>
        </header>
        <div class="dock-body">
          ${incomingBanner}
          <div class="dock-card">
            <h3>派遣实地控制组侦察 / 协防</h3>
            <p class="muted">派驻任意实地队员 1 周后即可解锁该区块数据，并立即为该区提供 +1 敌情拦截防卫（也可直接从队伍抽屉拖入地图）。</p>
            <div class="skill-list">
              ${freeField.map((m) => `
                <button type="button" class="skill-btn" data-scout-member="${esc(m.id)}">
                  <div><b>${esc(m.name)}</b><small>当前：${esc(m.city || '总部')}</small></div>
                  <span class="pill">派去侦察</span>
                </button>
              `).join('')}
            </div>
          </div>
        </div>
      `;
      $('#backGlobalBtn', dock).addEventListener('click', () => { G.dockMode = 'global'; G.selectedCity = null; renderAll(); });
      $$('[data-scout-member]', dock).forEach((b) => b.addEventListener('click', () => {
        const r = Sim.assignMember(G.state, b.getAttribute('data-scout-member'), 'city', c.id);
        showToast(r.msg);
        if (r.ok) { AudioMgr.play('confirm'); saveGame(); }
        renderAll();
      }));
      return;
    }

    const dispInf = (s.plague.code === 'Bl' || s.plague.code === 'T') ? (c.reportedInfected ?? c.infected) : c.infected;
    const dispDead = Math.round(((s.plague.code === 'T' ? c.reportedDead : c.dead) || 0) * c.population * 1e6);
    const toggles = [
      { id: 'lockdown', key: 'lockdown', name: '封锁' },
      { id: 'close_air', key: 'closeAir', name: '断航' },
      { id: 'close_sea', key: 'closeSea', name: '断海' },
      { id: 'close_land', key: 'closeLand', name: '断陆' },
      { id: 'alert', key: 'alert', name: '警报' },
    ];

    const labCostVal = Sim.labCost(s);
    const canBuildLab = !c.destroyed && !c.lost && s.resources >= labCostVal;
    const buildLabTip = c.destroyed || c.lost ? '城市已失守，无法建设实验室'
      : (s.resources < labCostVal ? `调度点不足（需 ${labCostVal} 点）` : `耗 ${labCostVal} 点建设战地实验室，1 周后启用`);
    const hasFieldHere = stationed.some((m) => m.assignment === 'city');
    const aidCost = Sim.actionCost(s, G.data, 'targeted_aid', c);
    const canAid = !c.destroyed && !c.lost && s.resources >= aidCost;
    const aidTip = c.destroyed || c.lost ? '城市已失守'
      : (s.resources < aidCost ? `调度点不足（需 ${aidCost} 点）` : `消耗 ${aidCost} 点投放定向援助，压低恐慌与抵触`);
    const invCost = s.hqTalent === 'field' ? 3 : 5;
    const canInv = !c.destroyed && !c.lost && hasFieldHere && s.resources >= invCost;
    const invTip = c.destroyed || c.lost ? '城市已失守'
      : (!hasFieldHere ? '需先派驻实地行动组（沈砾/洛珊）进城'
        : (s.resources < invCost ? `调度点不足（需 ${invCost} 点）` : `消耗 ${invCost} 点开展实地深度流调，改善检测盲区并推进解析`));
    const nextSci = s.team.find((m) => m.alive && m.role.includes('实验') && (m.assignment !== 'lab' || m.city !== c.id)) || s.team.find((m) => m.alive && m.assignment !== 'lab');
    const nextFld = s.team.find((m) => m.alive && m.role.includes('实地') && m.city !== c.id) || s.team.find((m) => m.alive && !String(m.role || '').includes('总部') && m.city !== c.id);
    const toggleUpkeep = { lockdown: 1.4, closeAir: 0.45, closeSea: 0.4, closeLand: 0.35, alert: 0 };

    const defCost = Special.defenseCost(c, s);
    const clrCost = Special.clearCost ? Special.clearCost(s) : Special.CLEAR_COST;
    const specBlockReason = !hasLab ? '需先在本城建成实验室'
      : (c.specialLevel >= 3 ? '专项设施已达最高 Lv.3'
        : (c.lost ? '城市已失守'
          : (s.resources < Special.upgradeCost(c) ? `调度点不足（需 ${Special.upgradeCost(c)} 点）` : '升级专项设施，解锁并提高城防上限')));
    const defBlockReason = c.specialLevel <= 0 ? '需先将本城专项设施升至 Lv.1'
      : (c.defense >= c.specialLevel ? `城防上限受专项等级限制（当前上限 Lv.${c.specialLevel}）`
        : (c.lost ? '城市已失守'
          : (s.resources < defCost ? `调度点不足（需 ${defCost} 点）` : '提升本城驻防战力，拦截来袭敌情')));
    const clearBlockReason = c.clearTeam ? '本城清剿队已就位'
      : (c.specialLevel <= 0 ? '需先将本城专项设施升至 Lv.1'
        : (c.lost ? '城市已失守'
          : (s.resources < clrCost ? `调度点不足（需 ${clrCost} 点）` : '组建机动清剿队，主动清剿高危目标')));
    const specHint = s.pathogenConfirmed
      ? (!hasLab ? '<p class="muted m-0 mt-6">提示：需先建成实验室，才可升级专项设施。</p>'
        : (c.specialLevel === 0 ? '<p class="muted m-0 mt-6">提示：专项设施升至 Lv.1 后解锁城防与清剿队。</p>' : ''))
      : '';
    // 瘟疫专属区块提示与独占操作
    let specialCityBlock = '';
    if (s.plague.code === 'Bl' && s.pathogenConfirmed) {
      const bl = (s.pm?.bloodlords || []).find((b) => b.alive && b.city === c.id && b.exposed);
      specialCityBlock = `
        <section class="dock-card ${c.shadowTerritory || bl ? 'danger' : 'warn'}">
          <h3>血族暗面情报</h3>
          <p class="muted m-0 mb-8">${c.audited
            ? `暗影渗透：${Math.round(c.shadow || 0)}% · 异常失踪：${c.missingPop || 0} 人${bl ? ` · 锁定始祖【${esc(bl.name)}】` : ''}`
            : `表面通报太平，但失踪记录异常（疑似牧场伪装，需先审计）。`}</p>
          <div class="action-grid">
            <button type="button" class="btn sm" data-city-pact="auditCity">暗面审计 (6点)</button>
            <button type="button" class="btn danger sm" data-city-pact="huntBloodlord">破晓围猎 (14点)</button>
          </div>
        </section>
      `;
    } else if (s.plague.code === 'G' && s.pathogenConfirmed) {
      specialCityBlock = `
        <section class="dock-card ${c.routesBlocked ? 'danger' : 'warn'}">
          <h3>绿蚀置换度：${Math.round(c.overgrowth || 0)}%${c.routesBlocked ? ' · 干线已封死！' : ''}</h3>
          <p class="muted m-0 mb-8">超过 75% 将锁死机场港口并向邻城爆发难民潮。</p>
          <div class="action-grid">
            <button type="button" class="btn danger sm" data-city-pact="scorchCity">焦土焚烧 (10点)</button>
            <button type="button" class="btn primary sm" data-city-pact="dormancySpray" ${s.analysis >= 80 ? '' : 'disabled'} title="${s.analysis >= 80 ? '喷洒定向休眠剂压制绿蚀置换' : `需先完成 80% 样本解析（当前 ${Math.round(s.analysis || 0)}%）`}">定向休眠 (12点)</button>
          </div>
        </section>
      `;
    } else if (s.plague.code === 'F' && s.pathogenConfirmed) {
      specialCityBlock = `
        <section class="dock-card ${(c.spore || 0) >= 25 ? 'warn' : ''}">
          <h3>环境孢子残留：${Math.round(c.spore || 0)}%</h3>
          <button type="button" class="btn sm w-full" data-city-pact="purgeSpore">深度环境消杀 (8点)</button>
        </section>
      `;
    } else if (s.plague.code === 'Z' && s.pathogenConfirmed) {
      const zd = Math.round(c.zombieDensity || 0);
      specialCityBlock = `
        <section class="dock-card ${zd >= 25 ? 'danger' : 'warn'}">
          <h3>游荡尸群密度：${zd}%</h3>
          <p class="muted m-0 mb-8">即便活人病例归零，城郊游荡尸群仍会持续啃噬回溢；部署清剿队或执行定点清剿可压至 ≤ 5%。</p>
          <button type="button" class="btn danger sm w-full" data-city-pact="sweepZombies">定点清剿尸群 (8点)</button>
        </section>
      `;
    } else if (s.plague.code === 'R1' && s.pathogenConfirmed) {
      const pc = Math.round(c.primateColony || 0);
      specialCityBlock = `
        <section class="dock-card ${pc >= 28 ? 'danger' : 'warn'}">
          <h3>野生觉醒猿群：${pc}% · 盲区 ${(c.testingGap || 0).toFixed(1)} 级</h3>
          <p class="muted m-0 mb-8">灵长宿主动向独立于人类病例；建跨物种站压制或升至 Lv.3 开启划界谈判。</p>
          <button type="button" class="btn primary sm w-full" data-city-pact="containHabitat">栖息地隔离清控 (10点)</button>
        </section>
      `;
    } else if (s.plague.code === 'R2' && s.pathogenConfirmed) {
      const mp = Math.round(c.marinePod || 0);
      specialCityBlock = c.coastal ? `
        <section class="dock-card ${mp >= 28 ? 'danger' : 'warn'}">
          <h3>沿岸觉醒鲸群：${mp}% · 海运短缺 ${(c.supplyShortage || 0).toFixed(1)} 级</h3>
          <p class="muted m-0 mb-8">海洋觉醒种群不受陆地隔离影响；可用声呐驱离或升至 Lv.3 签署潮汐共存协议。</p>
          <button type="button" class="btn primary sm w-full" data-city-pact="sonarDisperse">港湾声学驱离 (10点)</button>
        </section>
      ` : `<div class="dock-card"><h3>内陆非涉海城市</h3><p class="muted m-0">该城不直接临海，请关注沿海港口鲸群脉冲与海运短缺外溢。</p></div>`;
    } else if (s.plague.code === 'T' && s.pathogenConfirmed && c.telemetryLag > 0) {
      specialCityBlock = `<div class="dock-card warn"><h3>时序遥测滞后 ${c.telemetryLag} 周</h3><p class="muted" >当前读数为旧快照；建设时间锚定基准站可恢复实时遥测。</p></div>`;
    } else if (s.plague.code === 'N' && s.pathogenConfirmed) {
      specialCityBlock = `<div class="dock-card warn"><h3>硬件劫持度：${Math.round(c.hijack || 0)}%</h3><p class="muted" >升级电磁屏蔽与密钥节点可保护医疗设备并加速终止密钥。</p></div>`;
    } else if (s.plague.code === 'Pn' && s.pathogenConfirmed) {
      specialCityBlock = `<div class="dock-card warn"><h3>隐性潜伏池：${c.latentExposed ? fmtPct(c.latent, 2) : '未筛查（黑箱）'}</h3><p class="muted" >派实地组深度流调或建神经蛋白筛查实验室可照出隐性感染者。</p></div>`;
    }

    dock.innerHTML = `
      <header class="dock-head">
        <div>
          <h2>${esc(c.name)} ${c.id === s.hqCity ? '<span class="pill">HQ</span>' : ''} ${c.lost ? '<span class="pill danger">失守</span>' : ''}</h2>
          <div class="dock-sub">${esc(c.sectorCode)} · ${c.population}00万人口 · ${esc(c.climate)}${(s.pathogenConfirmed || curDefPow > 0) ? ` · 防卫 ${curDefPow}` : ''}</div>
        </div>
        <button type="button" class="icon-btn" id="backGlobalBtn" title="返回全球态势">←</button>
      </header>
      <div class="dock-body">
        ${incomingBanner}
        ${(c.preciseLockdownWeeks || 0) > 0 ? `<div class="dock-card ok"><h3>精准封控生效中（剩余 ${c.preciseLockdownWeeks} 周）</h3><p class="muted m-0">本城传染系数 -60% · 零经济额外损耗 · 城防拦截战力 +2。</p></div>` : ''}
        ${c.crisis > 0 ? `
          <div class="dock-card danger">
            <h3>城防危机倒计时：${c.crisis} 周</h3>
            <button type="button" class="btn danger sm w-full" id="retakeCityBtn">组织清剿夺回防线</button>
          </div>
        ` : ''}

        <div class="kpi-grid-4">
          <div class="mini-kpi ${dispInf > 0.03 ? 'danger' : ''}"><span>感染率</span><b class="${dispInf > 0.03 ? 'txt-crimson' : ''}">${fmtPct(dispInf)}</b><progress class="clean-prog" value="${Math.min(100, Math.round(Math.pow(dispInf, 0.5) * 100))}" max="100"></progress></div>
          <div class="mini-kpi ok"><span>疫苗接种 / 死亡</span><b>${Math.round(c.vaccinated * 100)}% · ${fmtInt(dispDead)}</b><progress class="clean-prog" value="${Math.round(c.vaccinated * 100)}" max="100"></progress></div>
          <div class="mini-kpi ${c.hospitalLoad > 1 ? 'danger' : 'ok'}"><span>医疗负荷</span><b class="${c.hospitalLoad > 1 ? 'txt-crimson' : 'txt-emerald'}">${c.hospitalLoad.toFixed(2)}×</b><progress class="clean-prog" value="${Math.min(100, Math.round(c.hospitalLoad * 60))}" max="100"></progress></div>
          <div class="mini-kpi ${c.panic > 0.55 || c.nonCompliance > 0.55 ? 'danger' : ''}"><span>恐慌 / 抵触</span><b>${Math.round(c.panic * 100)}% / ${Math.round(c.nonCompliance * 100)}%</b><progress class="clean-prog" value="${Math.round(Math.max(c.panic, c.nonCompliance) * 100)}" max="100"></progress></div>
        </div>

        ${specialCityBlock}

        <section class="dock-card">
          <h3>实验室与专项设施</h3>
          <div class="action-grid">
            ${hasLab
              ? `<span class="pill ok center-pill${s.pathogenConfirmed ? '' : ' span-2'}">⚗ 实验室已建成</span>`
              : (labBuilding
                ? `<span class="pill warn center-pill${s.pathogenConfirmed ? '' : ' span-2'}">⚗ 实验室建设中</span>`
                : `<button type="button" class="btn primary sm${s.pathogenConfirmed ? '' : ' span-2'}" id="buildLabBtn" ${canBuildLab ? '' : 'disabled'} title="${esc(buildLabTip)}">建实验室 (${labCostVal}点)</button>`)}
            ${s.pathogenConfirmed ? `
              <button type="button" class="btn sm" id="upgradeSpecBtn" ${Special.canUpgrade(s, c, hasLab) ? '' : 'disabled'} title="${esc(specBlockReason)}">
                ${esc(def.facility)} Lv.${c.specialLevel}/3 (${Special.upgradeCost(c)})
              </button>
              <button type="button" class="btn sm" id="trainDefBtn" ${Special.canTrainDefense(s, c) ? '' : 'disabled'} title="${esc(defBlockReason)}">
                城防 Lv.${c.defense}/${c.specialLevel} (${defCost})
              </button>
              <button type="button" class="btn sm" id="trainClearBtn" ${Special.canTrainClear(s, c) ? '' : 'disabled'} title="${esc(clearBlockReason)}">
                ${c.clearTeam ? '✓ 清剿队已部署' : `建清剿队 (${clrCost})`}
              </button>
            ` : '<span class="pill center-pill span-2">🔒 专项防控与清剿设施：确认病原类型后解锁</span>'}
          </div>
          ${specHint}
        </section>

        <section class="dock-card">
          <h3>现场管控措施</h3>
          <div class="action-grid">
            ${toggles.map((t) => {
              const on = !!c.toggles[t.key];
              const cost = Sim.actionCost(s, G.data, t.id, c);
              const up = toggleUpkeep[t.key] || 0;
              const blocked = !on && (c.destroyed || c.lost || s.resources < cost);
              const tip = on
                ? `已开启（点击免费取消${up ? `，节省周维护 ${up} 点` : ''}）`
                : (c.destroyed || c.lost
                  ? '城市已失守'
                  : (s.resources < cost
                    ? `调度点不足（需 ${cost} 点）`
                    : `开启消耗 ${cost} 点${up ? `，每周维护 -${up} 点` : ''}`));
              return `<button type="button" class="toggle-btn${on ? ' on' : ''}" data-city-toggle="${t.key}" ${blocked ? 'disabled' : ''} title="${esc(tip)}"><span>${t.name}</span><small>${on ? '已开' : cost + '点'}</small></button>`;
            }).join('')}
            <button type="button" class="toggle-btn" id="targetedAidBtn" ${canAid ? '' : 'disabled'} title="${esc(aidTip)}"><span>定向援助</span><small>${aidCost}点</small></button>
            <button type="button" class="toggle-btn" id="investigateBtn" ${canInv ? '' : 'disabled'} title="${esc(invTip)}"><span>实地流调</span><small>${invCost}点</small></button>
          </div>
        </section>

        <section class="dock-card">
          <h3>驻城行动组（${stationed.length} 人）</h3>
          ${stationed.length ? stationed.map((m) => `
            <div class="row-gap flex-between mb-6">
              <span><b>${esc(m.name)}</b> <small class="muted">${m.assignment === 'lab' ? '科研驻守' : '实地行动'}</small></span>
              <button type="button" class="btn ghost sm" data-recall-member="${esc(m.id)}">召回</button>
            </div>
          `).join('') : '<p class="muted" >暂无驻员。点击下方一键派驻或从「队伍」拖入。</p>'}
          <div class="row-gap flex-wrap mt-6">
            ${hasLab ? `<button type="button" class="btn sm" id="quickAssignLab" ${nextSci ? '' : 'disabled'} title="${nextSci ? `派驻 ${esc(nextSci.name)} 进驻实验室` : '科研人员已全部就位'}">派科研员进实验室</button>` : ''}
            <button type="button" class="btn sm" id="quickAssignField" ${nextFld ? '' : 'disabled'} title="${nextFld ? `调派 ${esc(nextFld.name)} 进驻本城` : '无可调派队员'}">派实地组进城</button>
          </div>
        </section>

        ${citySkills.length ? `
          <section class="dock-card">
            <h3>城市定向技能</h3>
            <div class="skill-list">
              ${citySkills.map((sk) => {
                const owner = s.team.find((m) => m.id === sk.owner);
                const cd = s.skillCooldowns[sk.id] || 0;
                const disabled = !owner?.alive || cd > 0 || s.resources < sk.cost;
                const skTip = !owner?.alive
                  ? '所属干员已阵亡，无法发动'
                  : (cd > 0
                    ? `技能冷却中（剩余 ${cd} 周）`
                    : (s.resources < sk.cost ? `调度点不足（需 ${sk.cost} 点，当前 ${Math.floor(s.resources)} 点）` : `对 ${esc(c.name)} 发动（消耗 ${sk.cost} 点）`));
                return `
                  <button type="button" class="skill-btn" data-city-skill="${esc(sk.id)}" ${disabled ? 'disabled' : ''} title="${esc(skTip)}">
                    <div><b>${esc(owner?.name || '')} · ${esc(sk.name)}</b><small>${esc(sk.desc)}</small></div>
                    <span class="pill">${cd > 0 ? `CD ${cd}周` : `${sk.cost}点`}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <details class="fold-box">
          <summary>次要诊断数据与城市词条</summary>
          <div class="kpi-grid-4 mt-8">
            <div class="mini-kpi"><span>经济活跃</span><b>${Math.round(c.economy * 100)}%</b></div>
            <div class="mini-kpi"><span>检测覆盖</span><b>${Math.round(c.testing * 100)}%</b></div>
            <div class="mini-kpi"><span>接种覆盖</span><b>${Math.round(c.vaccinated * 100)}%</b></div>
            <div class="mini-kpi"><span>物资短缺</span><b>${(c.supplyShortage || 0).toFixed(1)}</b></div>
          </div>
          <div class="row-gap flex-wrap mt-8">
            ${(c.mods || []).map((m) => `<span class="pill" title="${esc(m.desc)}">${esc(m.label)}</span>`).join('')}
          </div>
        </details>
      </div>
    `;

    $('#backGlobalBtn', dock).addEventListener('click', () => { G.dockMode = 'global'; G.selectedCity = null; renderAll(); });
    $('#buildLabBtn', dock)?.addEventListener('click', () => {
      const r = Sim.deployLab(G.state, c.id); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $('#upgradeSpecBtn', dock)?.addEventListener('click', () => {
      const r = Special.upgrade(G.state, c, hasLab); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $('#trainDefBtn', dock)?.addEventListener('click', () => {
      const r = Special.trainDefense(G.state, c); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $('#trainClearBtn', dock)?.addEventListener('click', () => {
      const r = Special.trainClear(G.state, c); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $('#retakeCityBtn', dock)?.addEventListener('click', () => {
      const r = Special.retake(G.state, c); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $$('[data-city-toggle]', dock).forEach((b) => b.addEventListener('click', () => {
      const k = b.getAttribute('data-city-toggle');
      const r = Sim.setToggle(G.state, G.data, c.id, k, !c.toggles[k]);
      showToast(r.msg); if (r.ok) { AudioMgr.play('click'); saveGame(); } renderAll();
    }));
    $('#targetedAidBtn', dock)?.addEventListener('click', () => {
      const r = Sim.targetedAid(G.state, G.data, c.id); showToast(r.msg); if (r.ok) { AudioMgr.play('confirm'); saveGame(); } renderAll();
    });
    $('#investigateBtn', dock)?.addEventListener('click', () => {
      const r = Sim.investigateCity(G.state, c.id); showToast(r.msg); if (r.ok) { AudioMgr.play('confirm'); saveGame(); } renderAll();
    });
    $$('[data-city-pact]', dock).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.usePlagueAction(G.state, b.getAttribute('data-city-pact'), c.id);
      showToast(r.msg); if (r.ok) { AudioMgr.play('confirm'); saveGame(); }
      if (G.state.outcome) openEndModal();
      renderAll();
    }));
    $$('[data-recall-member]', dock).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.assignMember(G.state, b.getAttribute('data-recall-member'), 'hq');
      showToast(r.msg); if (r.ok) { AudioMgr.play('click'); saveGame(); } renderAll();
    }));
    $('#quickAssignLab', dock)?.addEventListener('click', () => {
      const sci = s.team.find((m) => m.alive && m.role.includes('实验') && (m.assignment !== 'lab' || m.city !== c.id)) || s.team.find((m) => m.alive && m.assignment !== 'lab');
      if (!sci) { showToast('科研人员已全部就位'); return; }
      const r = Sim.assignMember(G.state, sci.id, 'lab', c.id); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $('#quickAssignField', dock)?.addEventListener('click', () => {
      const fld = s.team.find((m) => m.alive && m.role.includes('实地') && m.city !== c.id)
        || s.team.find((m) => m.alive && !String(m.role || '').includes('总部') && m.city !== c.id);
      if (!fld) { showToast('无可调派队员'); return; }
      const r = Sim.assignMember(G.state, fld.id, 'city', c.id); showToast(r.msg); if (r.ok) { AudioMgr.play('deploy'); saveGame(); } renderAll();
    });
    $$('[data-city-skill]', dock).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.useActiveSkill(G.state, b.getAttribute('data-city-skill'), c.id);
      showToast(r.msg); if (r.ok) { AudioMgr.play('confirm'); saveGame(); } renderAll();
    }));
  }

  /* ---------------- Team Drawer (Drag-Drop + Quick Assign) ---------------- */

  function openTeamDrawer() {
    const s = G.state;
    const body = $('#teamDrawerBody');
    const aliveCities = s.cities.filter((c) => !c.destroyed);
    const mobileTeam = s.team.filter((m) => m.assignment !== 'hq' || !String(m.role || '').includes('总部'));
    const hqTeam = s.team.filter((m) => m.assignment === 'hq' && String(m.role || '').includes('总部'));
    const hqT = (G.data?.hqTalents || []).find((t) => t.id === s.hqTalent);

    body.innerHTML = `
      ${hqT ? `
        <div class="dock-card mb-12">
          <div class="row-gap flex-between mb-4">
            <span class="row-gap"><span class="team-ico">${Icons ? Icons.forHqTalent(s.hqTalent) : ''}</span><b>总部天赋 · ${esc(hqT.name)}</b></span>
            <span class="pill ok">${esc(hqT.badge || '')}</span>
          </div>
          <p class="muted m-0">${esc(hqT.desc || hqT.text || '')}</p>
        </div>
      ` : ''}
      <p class="muted">提示：也可以直接关闭此抽屉，在主地图上<b>按住任意地图行动组图标直接拖动</b>到目标城市或未勘探灰色区块！</p>
      <h4 class="team-sec-title">外勤与科研调派组（${mobileTeam.length} 人 · 可拖拽至地图）</h4>
      <div class="team-setup-list">
        ${mobileTeam.map((m) => {
          const curCity = m.city ? Sim.cityById(s, m.city) : null;
          const curDesc = m.assignment === 'hq' ? '总部待命' : `${curCity ? (curCity.known ? curCity.name : curCity.sectorCode) : m.city} (${m.assignment === 'lab' ? '实验室' : '实地'})`;
          const cityOpts = aliveCities.map((c) =>
            `<option value="${esc(c.id)}">${esc(c.known ? c.name : c.sectorCode + '（未勘探）')}${m.city === c.id && m.assignment !== 'hq' ? ' · 当前' : ''}</option>`
          ).join('');
          const spec = m.specialty || (G.data?.team || []).find((x) => x.id === m.id)?.specialty || '';
          return `
            <div class="team-card" draggable="true" data-drag-member="${esc(m.id)}">
              <div class="row-gap">
                <span class="team-ico">${Icons ? Icons.forMember(m) : ''}</span>
                <div>
                  <b>${esc(m.name)}</b>
                  <small class="block">${esc(m.role)} · 当前：${esc(curDesc)}</small>
                  ${spec ? `<small class="block txt-cyan">${esc(spec)}</small>` : ''}
                </div>
              </div>
              <div class="row-gap">
                <select data-assign-select="${esc(m.id)}" class="assign-select">
                  <option value="" selected>— 选择目标 —</option>
                  ${m.assignment !== 'hq' ? '<option value="hq">调回总部待命</option>' : ''}
                  ${cityOpts}
                </select>
                <button type="button" class="btn primary sm" data-assign-go="${esc(m.id)}">派驻</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      ${hqTeam.length ? `
        <h4 class="team-sec-title">总部常驻指挥组（${hqTeam.length} 人 · 留守总部，无需移动）</h4>
        <div class="hq-roster-grid">
          ${hqTeam.map((m) => {
            const spec = m.specialty || (G.data?.team || []).find((x) => x.id === m.id)?.specialty || '';
            return `
            <div class="team-card is-hq-stationary">
              <div class="row-gap">
                <span class="team-ico">${Icons ? Icons.forMember(m) : ''}</span>
                <div>
                  <b>${esc(m.name)}</b>
                  <small class="block">${esc(m.role)}</small>
                  ${spec ? `<small class="block txt-cyan">${esc(spec)}</small>` : ''}
                </div>
              </div>
              <span class="pill">总部留守</span>
            </div>
          `;
          }).join('')}
        </div>
      ` : ''}
    `;

    $$('[data-drag-member]', body).forEach((card) => {
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/plain', card.getAttribute('data-drag-member'));
        setTimeout(() => { $('#teamDrawer').hidden = true; }, 40);
      });
    });
    $$('[data-assign-go]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-assign-go');
        const target = $(`[data-assign-select="${id}"]`, body)?.value;
        if (!target) { showToast('请先选择目标城市或调回总部'); return; }
        const m = s.team.find((x) => x.id === id);
        if (target === 'hq') {
          const r = Sim.assignMember(G.state, id, 'hq'); showToast(r.msg);
        } else {
          const isLabRole = m?.role.includes('实验') || m?.role.includes('科研') || m?.role.includes('医疗');
          const mode = (isLabRole && Sim.hasLab(G.state, target)) ? 'lab' : 'city';
          const r = Sim.assignMember(G.state, id, mode, target); showToast(r.msg);
        }
        AudioMgr.play('confirm');
        saveGame();
        openTeamDrawer();
        renderAll();
      });
    });

    $('#teamDrawer').hidden = false;
  }

  function renderFiscalModal() {
    const s = G.state;
    const body = $('#fiscalBody');
    if (!s || !body) return;
    const ec = Sim.computeEconomyBreakdown ? Sim.computeEconomyBreakdown(s, G.data) : (s.economySummary || {});
    const policies = ec.activePolicies || [];
    const toggles = ec.activeCityToggles || [];
    body.innerHTML = `
      <div class="kpi-grid-4 mb-12">
        <div class="mini-kpi"><span>当前结余</span><b>${Math.max(0, Math.floor(s.resources || 0))} 点</b></div>
        <div class="mini-kpi"><span>每周总收入</span><b class="txt-soft-green">+${ec.grossIncome || 0}</b></div>
        <div class="mini-kpi"><span>每周总维护</span><b>-${ec.upkeep || 0}</b></div>
        <div class="mini-kpi"><span>每周净收支</span><b class="${(ec.netIncome || 0) < 0 ? 'txt-soft-red' : 'txt-soft-green'}">${(ec.netIncome || 0) >= 0 ? '+' : ''}${ec.netIncome || 0}</b></div>
      </div>
      <div class="fiscal-cols">
        <section class="fiscal-sec">
          <h4>已启用全局措施 (${policies.length})</h4>
          ${policies.length ? policies.map((p) => `
            <div class="fiscal-row">
              <span>${esc(p.name)} <b>-${p.upkeep}/周</b></span>
              <button type="button" class="btn ghost sm" data-fiscal-policy="${esc(p.id)}">暂停</button>
            </div>
          `).join('') : '<p class="muted">暂无启用的全局措施。</p>'}
        </section>
        <section class="fiscal-sec">
          <h4>已开启城市管控 (${toggles.length})</h4>
          ${toggles.length ? toggles.map((t) => `
            <div class="fiscal-row">
              <span>${esc(t.cityName)} · ${esc(t.label)} <b>-${t.upkeep}/周</b></span>
              <button type="button" class="btn ghost sm" data-fiscal-city="${esc(t.cityId)}" data-fiscal-key="${esc(t.key)}">解除</button>
            </div>
          `).join('') : '<p class="muted">暂无开启的城市封锁或交通管控。</p>'}
        </section>
      </div>
      <p class="muted mt-12">实验室维护 -${ec.labUpkeep || 0}/周${(ec.specUpkeep || 0) > 0 ? ` · 专项设施维护 -${ec.specUpkeep}/周` : ''}${(ec.shadowDrain || 0) > 0 ? ` · 暗影领地抽血 -${ec.shadowDrain}/周` : ''}。调度点见底且处于赤字时，系统会自动触发财政熔断保护，不会出现长期负增长死锁。</p>
    `;

    $$('[data-fiscal-policy]', body).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.togglePolicy(G.state, G.data, b.getAttribute('data-fiscal-policy'), false);
      showToast(r.msg); if (r.ok) { AudioMgr.play('click'); saveGame(); } renderAll();
    }));
    $$('[data-fiscal-city]', body).forEach((b) => b.addEventListener('click', () => {
      const r = Sim.setToggle(G.state, G.data, b.getAttribute('data-fiscal-city'), b.getAttribute('data-fiscal-key'), false);
      showToast(r.msg); if (r.ok) { AudioMgr.play('click'); saveGame(); } renderAll();
    }));
  }

  function openFiscalModal() {
    renderFiscalModal();
    $('#fiscalModal').hidden = false;
  }

  /* ---------------- Modals: Event/Dilemma, End-Game, Cheat ---------------- */

  function openEventModal() {
    const p = G.state?.pending;
    if (!p) return;
    $('#modalKicker').textContent = p.kind === 'dilemma' ? '道德与代价困境' : '全球突发事件';
    $('#modalTitle').textContent = p.item.title || '突发状况';
    const mArt = $('#modalArt');
    if (mArt) {
      const mHtml = Icons?.forEventArt ? Icons.forEventArt(p, G.state) : '';
      mArt.innerHTML = mHtml;
      mArt.hidden = !mHtml;
    }
    $('#modalText').textContent = p.item.text || '';
    const TARGET_ZH = {
      authority: { name: '全局稳定', pct: false },
      resources: { name: '调度点', pct: false },
      research: { name: '疫苗研发', pct: false, unit: '%' },
      manufacturing: { name: '疫苗产能', pct: false, unit: '%' },
      analysis: { name: '样本解析', pct: false, unit: '%' },
      panic: { name: '公众恐慌', pct: true },
      nonCompliance: { name: '抵触情绪', pct: true },
      economy: { name: '城市经济', pct: true },
      infected: { name: '感染率', pct: true },
    };
    const fmtEff = (e) => {
      const meta = TARGET_ZH[e.target] || { name: e.target, pct: false };
      const val = meta.pct ? Math.round((e.delta || 0) * 100) : (e.delta || 0);
      const unit = meta.pct ? '%' : (meta.unit || '');
      return `${meta.name} ${val > 0 ? '+' : ''}${val}${unit}`;
    };
    const opts = p.kind === 'dilemma' ? (p.item.options || []) : (p.item.choices || []);
    $('#modalOptions').innerHTML = opts.map((o) => {
      const effText = (o.effects || []).map(fmtEff).join(' · ');
      const delayText = (o.delayed || []).map((d) => `${d.weeks}周后：${d.text}（${(d.effects || []).map(fmtEff).join(' / ')}）`).join('；');
      return `
        <button type="button" class="event-opt" data-resolve-opt="${esc(o.id)}">
          <b>${esc(o.text)}</b>
          ${effText ? `<div class="opt-eff">即时：${esc(effText)}</div>` : ''}
          ${delayText ? `<div class="opt-delay">延迟后果：${esc(delayText)}</div>` : ''}
        </button>
      `;
    }).join('');
    $$('[data-resolve-opt]', $('#modalOptions')).forEach((b) => b.addEventListener('click', () => {
      Sim.resolvePending(G.state, b.getAttribute('data-resolve-opt'));
      $('#modal').hidden = true;
      AudioMgr.play('confirm');
      saveGame();
      renderAll();
      if (G.briefingQueue.length) {
        openNextBriefing();
      } else {
        setSpeed(1);
      }
    }));
    $('#modal').hidden = false;
  }

  function openEndModal() {
    const s = G.state;
    const o = s?.outcome;
    if (!o) return;
    G.briefingQueue = [];
    G.activeBriefing = null;
    if ($('#briefingModal')) $('#briefingModal').hidden = true;
    $('#endKicker').textContent = o.result === 'win' ? 'VICTORY · 零号协议完成' : 'DEFEAT · 指挥链中断';
    $('#endTitle').textContent = o.result === 'win' ? '疫情危机解除' : '防线失守';
    const endArtEl = $('#endArt');
    if (endArtEl) {
      const eHtml = Icons?.forEndArt ? Icons.forEndArt(o, s) : '';
      endArtEl.innerHTML = eHtml;
      endArtEl.hidden = !eHtml;
    }
    $('#endReason').textContent = o.reason;
    $('#endGrade').textContent = o.grade || 'B';
    $('#endCode').textContent = o.code || 'H2+P2+Q2';
    $('#endWeeks').textContent = s.week + ' 周';
    $('#endAuth').textContent = String(Math.round(s.authority));
    $('#endDeaths').textContent = fmtInt(Sim.totalDeaths(s));

    const sparkEl = $('#endSparkline');
    if (sparkEl) sparkEl.innerHTML = buildSparklineSvg(s.stats?.history, true);
    const rosterEl = $('#endRoster');
    if (rosterEl) {
      rosterEl.innerHTML = (s.team || []).map((m) =>
        `<span class="pill ${m.alive ? 'ok' : 'danger'}">${esc(m.name)} · ${m.alive ? '生还' : '阵亡'}</span>`
      ).join('');
    }
    const sc = G.scenarios[G.draft.scenarioIdx] || G.chapter;
    const ROUTE_EPILOGUES = {
      'N:win': '长波发射塔送出最后一段母指令的瞬间，全球三千家重症监护室的呼吸机屏幕齐声跳回了平稳的绿线。失控的银灰色纳米群在血管与电路里同时进入永久休眠。工程师们拔掉备用柴油机，久违地听见病房里只剩下规律的心跳声。',
      'N:lose': '底层协议覆写跳上 100% 的那一刻，所有现代医院与通信枢纽同时亮起同一行冷蓝代码。人类没有死于古老的瘟疫，而是被自己亲手造出的修补工具锁在了门外。',
      'Bl:win': '最后一道全谱紫外灯阵在雾夜里熄灭时，天际线刚好翻出鱼肚白。市政血库的秘密出库单全部公开，那些表面太平的大都市终于从无声的牧场里醒来。人们第一次看清，昨夜有多惊险。',
      'Bl:diplomacy': '《夜行法案》在黎明前正式签署。地图上的红灯一夜之间全部熄灭，城市恢复了令人毛骨悚然的秩序与繁荣——只是每个人都清楚，从今晚起，人类不再是这座星球唯一签字画押的物种。',
      'Bl:lose': '没有硝烟，没有废墟，甚至没有一场大规模暴乱。半数以上核心都市的报表依然漂亮得刺眼，只是天穹拂晓再也没有接到过哪怕一条真实回应。人类在最安静的夜晚，和平地跌落到了食物链的下一层。',
      'G:win': '定向休眠剂随着季风掠过连片的萤绿冠层，疯狂啃食高架桥的藤根在日落前彻底静止。工程车重新开进被封死的机场跑道，绿意仍留在废墟缝隙里，但城市终究还是留在了人类手里。',
      'Z:win': '清晨的探照灯缓缓熄灭，最后一段城防铁丝网外再也没有摇晃的脚步声。清剿分队的队员靠在装甲车旁分着冷掉的干粮——没有疫苗，没有奇迹，人类硬是用防线与代价把黑夜熬了过去。',
      'R1:win': '最后一批认知干扰隔离区的警报灯在黎明前熄灭，卫星遥测图上再没有新的异常迁徙波。人类没有等来全面接种，而是靠极早期封控、精准追踪与硬隔离把觉醒潮按回了临界线以下。',
      'R2:win': '潮汐监测浮标的红灯在天亮前逐一转绿，声呐驱离网与沿海检疫线同时交出零新增简报。港务员把封港令从公告栏扯下——海上航道重新开放，这一次守住防线的是海疆本身。',
      'diplomacy': '停火与划界协议在无线电公频上逐字宣读。港口重新亮起航标灯，保护区外围撤下了武装警戒线。旧时代的孤傲终结了，但文明火种在新秩序的边界上活了下来。',
      'eradication': '最后一份复核样本回报阴性时，疫苗产线甚至还没来得及亮灯。没有排起长队的接种站，没有漫长的拉锯战——依靠早期精准侦察、果断封控与清零拦截，火苗在烧成燎原之前就被硬生生掐灭在了源头。',
      'cheat:win': '「掀桌协议」的最高覆盖指令在短短几周内强行抹平了整张疫情版图。所有异常读数被绝对权限清零，天穹拂晓完成了演习级的极速压制——但后台记录很清楚，这是一次脱离常规资源与时间约束的非常规终局。',
    };
    const lastHist = (s.stats?.history || [])[(s.stats?.history || []).length - 1];
    const vaxPct = Math.round(lastHist?.vaccinatedPct || 0);
    const keyRoute = o.route === 'diplomacy'
      ? (ROUTE_EPILOGUES[s.plague.code + ':diplomacy'] ? s.plague.code + ':diplomacy' : 'diplomacy')
      : (s.cheat?.enabled && o.result === 'win'
        ? 'cheat:win'
        : (o.route === 'eradication' && vaxPct < 15 && !ROUTE_EPILOGUES[s.plague.code + ':win']
          ? 'eradication'
          : (s.plague.code + ':' + o.result)));
    const endNar = ROUTE_EPILOGUES[keyRoute] || (o.result === 'win' ? (sc?.narrative?.ending?.success || '') : (sc?.narrative?.ending?.failure || ''));
    $('#endNarrative').textContent = endNar;

    const achName = (id) => {
      const hit = (G.data?.achievements || []).find((x) => x.id === id);
      return hit?.name || String(id).replace(/^ACH_/, '');
    };
    $('#endAchievements').innerHTML = s.achievementsDisabled
      ? '<span class="pill warn">本局已启用掀桌协议 · 成就未记录</span>'
      : (s.achievements.length ? s.achievements.map((a) => `<span class="pill ok">🏆 ${esc(achName(a))}</span>`).join(' ') : '<span class="muted">本局未解锁新成就</span>');
    $('#end').hidden = false;
  }

  function openCheatModal() {
    const list = $('#cheatList');
    list.innerHTML = Cheat.meta().map((m) => `
      <label class="cheat-opt">
        <input type="checkbox" data-cheat-id="${esc(m.id)}" ${G.draft.pendingCheats[m.id] || G.state?.cheat?.active?.[m.id] ? 'checked' : ''} />
        <div><b>${esc(m.name)}</b><div class="muted" >${esc(m.desc)}（口令：${esc(m.code)}）</div></div>
      </label>
    `).join('');
    $('#cheat').hidden = false;
  }

  function strategyHandlers() {
    return {
      onBuyPolicy: (pid) => {
        const r = Sim.buyPolicy(G.state, G.data, pid);
        showToast(r.msg);
        if (r.ok) { AudioMgr.play('confirm'); saveGame(); } else AudioMgr.play('warn');
        renderAll();
      },
      onTogglePolicy: (pid, on) => {
        const r = Sim.togglePolicy(G.state, G.data, pid, on);
        showToast(r.msg);
        if (r.ok) { AudioMgr.play(on ? 'confirm' : 'click'); saveGame(); } else AudioMgr.play('warn');
        renderAll();
      },
      onBuyTech: (cid) => {
        const r = Sim.buyTech(G.state, G.data, cid);
        showToast(r.msg);
        if (r.ok) { AudioMgr.play('confirm'); saveGame(); } else AudioMgr.play('warn');
        renderAll();
      },
      onUseSkill: (skId, cityId) => {
        const r = Sim.useActiveSkill(G.state, skId, cityId);
        showToast(r.msg);
        if (r.ok) { AudioMgr.play('confirm'); saveGame(); } else AudioMgr.play('warn');
        renderAll();
      },
    };
  }

  /* ---------------- Global Event Bindings ---------------- */

  function syncAudioControls() {
    $('#volumeRange').value = String(Math.round(AudioMgr.getVolume() * 100));
    const m = AudioMgr.isMuted();
    const btn = $('#soundToggle');
    btn.setAttribute('aria-pressed', m ? 'true' : 'false');
    btn.innerHTML = Icons ? Icons.get(m ? 'soundOff' : 'soundOn') : (m ? '静' : '声');
  }

  function updateMapLegend(m) {
    const el = $('#mapLegend');
    if (!el) return;
    const confirmed = Boolean(G.state?.pathogenConfirmed);
    const metric = G.state?.plague?.mechanic?.meterName;
    const labels = {
      infection: '严重度 低→高',
      medical: '医疗 充裕→过载',
      risk: '动荡风险 低→高',
      special: confirmed ? `${metric || '专属指标'} 弱→强` : '专属图层（待病原复核）',
    };
    const grad = el.querySelector('.legend-grad');
    if (grad) {
      grad.className = 'legend-grad mode-' + (m || 'infection');
      grad.innerHTML = '<i></i>' + (labels[m] || labels.infection);
    }
  }

  function bindGlobalEvents() {
    // 首次交互即预加载默认 BGM 并在任意点击/按键时自动解除浏览器播放拦截
    document.addEventListener('pointerdown', () => {
      if ($('#intro')?.hidden) AudioMgr.unlock();
    }, { passive: true });
    document.addEventListener('keydown', () => {
      if ($('#intro')?.hidden) AudioMgr.unlock();
    }, { passive: true });

    // Speed buttons
    $$('.speed-group button').forEach((b) => b.addEventListener('click', () => {
      AudioMgr.unlock();
      const sp = Number(b.getAttribute('data-speed'));
      if (sp === 0 && G.speed === 0) setSpeed(1);
      else setSpeed(sp);
    }));

    // Volume & Mute
    $('#volumeRange').addEventListener('input', (e) => AudioMgr.setVolume(Number(e.target.value) / 100));
    $('#soundToggle').addEventListener('click', () => {
      AudioMgr.setMuted(!AudioMgr.isMuted());
      syncAudioControls();
    });
    $('#helpBtn').addEventListener('click', () => { $('#help').hidden = false; });
    $('#restartBtn').addEventListener('click', openIntro);
    function focusStabilityAttribution() {
      if (!G.state) return;
      AudioMgr.play('select');
      G.dockMode = 'global';
      G.dockTab = 'overview';
      setDockOpen(true);
      renderAll();
      const card = $('#globalAttributionCard');
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('flash-focus');
        void card.offsetWidth;
        card.classList.add('flash-focus');
        setTimeout(() => card.classList.remove('flash-focus'), 1400);
      }
    }
    $('#kpiAuth').addEventListener('click', focusStabilityAttribution);
    $('#kpiAuth').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focusStabilityAttribution(); }
    });
    $('#kpiRes').addEventListener('click', openFiscalModal);
    $('#kpiRes').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFiscalModal(); }
    });

    // Left Command Rail
    $('#railStatus').addEventListener('click', () => {
      const wasGlobal = G.dockMode === 'global';
      G.dockMode = 'global';
      G.selectedCity = null;
      setDockOpen(!G.dockOpen || !wasGlobal);
      renderAll();
    });
    $('#railTeam').addEventListener('click', openTeamDrawer);
    $('#railStrategy').addEventListener('click', () => {
      G.coachStrategyOpened = true;
      $('#strategy').hidden = false;
      renderAll();
    });
    $('#railHelp').addEventListener('click', () => { $('#help').hidden = false; });

    // News Dropdown
    $('#newsToggle').addEventListener('click', (e) => {
      e.stopPropagation();
      const dd = $('#newsDropdown');
      dd.hidden = !dd.hidden;
      $('#newsToggle').setAttribute('aria-expanded', dd.hidden ? 'false' : 'true');
      renderNewsBar();
    });
    document.addEventListener('click', (e) => {
      const dd = $('#newsDropdown');
      if (dd && !dd.hidden && !e.target.closest('#newsBar')) {
        dd.hidden = true;
        $('#newsToggle').setAttribute('aria-expanded', 'false');
      }
    });

    // Map Modes & Zoom
    $$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
      $$('[data-mode]').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      const m = b.getAttribute('data-mode');
      MapView.setMode(m);
      updateMapLegend(m);
      MapView.render(G.state, G.data, G.selectedCity);
    }));
    $$('[data-zoom]').forEach((b) => b.addEventListener('click', () => MapView.setZoom(b.getAttribute('data-zoom'))));

    // Onboarding Coach
    $('#coachSkip').addEventListener('click', () => { G.coachDismissed = true; renderCoach(); if (G.speed === 0) setSpeed(1); });
    $('#coachAction').addEventListener('click', () => { AudioMgr.unlock(); if (G.speed === 0) setSpeed(1); renderCoach(); });
    $('#coachFocusBtn')?.addEventListener('click', () => {
      if (!G.state) return;
      AudioMgr.unlock();
      AudioMgr.play('select');
      const s = G.state;
      const stepKey = $('#coachFocusBtn').dataset.stepKey || 'lab';
      const { hqKnown, labReadyCity, unknownTarget } = pickCoachTargetCities(s);
      if (stepKey === 'lab' && hqKnown) {
        G.selectedCity = hqKnown.id;
        G.dockMode = 'city';
        setDockOpen(true);
        renderAll();
      } else if (stepKey === 'staff') {
        if (s.labSites.length === 0 && s.labBuilds.length > 0) {
          if (G.speed === 0) setSpeed(1);
          if (labReadyCity) { G.selectedCity = labReadyCity; G.dockMode = 'city'; setDockOpen(true); }
          renderAll();
        } else {
          openTeamDrawer();
        }
      } else if (stepKey === 'recon' && unknownTarget) {
        G.selectedCity = unknownTarget.id;
        G.dockMode = 'city';
        setDockOpen(true);
        renderAll();
      } else if (stepKey === 'known') {
        setSpeed(G.speed === 0 ? 1 : 2);
        renderCoach();
      } else if (stepKey === 'strategy') {
        G.coachStrategyOpened = true;
        $('#strategy').hidden = false;
        renderAll();
      }
    });

    // Intro controls
    $('#scenarioSelect').addEventListener('change', (e) => { G.draft.scenarioIdx = Number(e.target.value); G.draft.teamAssignments = {}; renderIntroDynamic(); });
    $('#pathogenMode').addEventListener('change', (e) => { G.draft.pathogenMode = e.target.value; renderIntroDynamic(); });
    $('#pathogenPick').addEventListener('change', (e) => { G.draft.fixedPlague = e.target.value; renderIntroDynamic(); });
    $$('#setupTabs button').forEach((b) => b.addEventListener('click', () => {
      const tab = b.getAttribute('data-tab');
      $$('#setupTabs button').forEach((x) => x.classList.toggle('active', x === b));
      $('#setupPanelHq').classList.toggle('active', tab === 'hq');
      $('#setupPanelTalent').classList.toggle('active', tab === 'talent');
      $('#setupPanelTeam').classList.toggle('active', tab === 'team');
    }));
    $('#introStart').addEventListener('click', () => {
      if (isTouchOrCompactMobile() && !isFullscreenActive()) requestImmersiveFullscreen();
      startNewGame();
    });
    $('#resumeBtn').addEventListener('click', () => {
      if (isTouchOrCompactMobile() && !isFullscreenActive()) requestImmersiveFullscreen();
      const saved = loadSavedMeta();
      if (!saved) return;
      const clean = Sim.sanitizeSavedState(saved.state, G.data);
      if (!clean) { clearSave(); $('#resumePanel').hidden = true; showToast('存档已损坏，已清理'); return; }
      StrategyView.reset?.();
      G.state = clean;
      G.selectedCity = null;
      G.dockMode = 'global';
      G.tickAccum = 0;
      const tickEl = $('#barWeekTick');
      if (tickEl) tickEl.style.width = '0%';
      const isCompactViewport = window.innerWidth <= 920 || window.innerHeight <= 520;
      setDockOpen(!isCompactViewport);
      $('#scenarioTitle').textContent = saved.scenarioTitle || '零号协议';
      $('#intro').hidden = true;
      $('#end').hidden = true;
      setSpeed(0);
      renderAll();
      if (G.state.pending) openEventModal();

      AudioMgr.play('confirm');
      showToast(`已恢复第 ${G.state.week} 周进度`);
    });

    // 自定义局面 JSON 安全导入
    $('#importScenario').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        const sc = JSON.parse(text);
        const chk = CustomPack.validateCustomScenario(sc);
        if (!chk.ok) {
          AudioMgr.play('warn');
          showToast('导入失败：' + chk.errors[0], 4000);
          e.target.value = '';
          return;
        }
        G.scenarios.unshift(sc);
        G.draft.scenarioIdx = 0;
        AudioMgr.play('confirm');
        openIntro();
        showToast(`已导入局面「${sc.meta.title || '未命名局面'}」`);
      } catch (_) {
        AudioMgr.play('warn');
        showToast('局面 JSON 解析失败');
      }
      e.target.value = '';
    });
    $('#discardSave').addEventListener('click', () => { clearSave(); $('#resumePanel').hidden = true; showToast('已放弃上次存档'); });
    $('#cheatOpenBtn').addEventListener('click', openCheatModal);

    // Custom Plague Import
    $('#importCustomPack').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const pack = JSON.parse(await f.text());
        const chk = CustomPack.validateCustomPack(pack);
        if (!chk.ok) {
          AudioMgr.play('warn');
          showToast('导入失败：' + chk.errors[0], 4000);
          return;
        }
        G.customPlagues = G.customPlagues.filter((x) => x.plague.code !== pack.plague.code);
        G.customPlagues.push(pack);
        G.draft.pathogenMode = 'fixed';
        G.draft.fixedPlague = 'custom:' + pack.plague.code;
        saveCustomLibrary();
        AudioMgr.play('confirm');
        openIntro();
        showToast(`已导入并选中自定义瘟疫「${pack.plague.name}」`);
      } catch (_) {
        AudioMgr.play('warn');
        showToast('自定义瘟疫 JSON 解析失败');
      } finally {
        e.target.value = '';
      }
    });

    // Cheat apply
    $('#cheatApply').addEventListener('click', () => {
      const opts = {};
      $$('[data-cheat-id]').forEach((cb) => { if (cb.checked) opts[cb.getAttribute('data-cheat-id')] = true; });
      if (!$('#intro').hidden) {
        G.draft.pendingCheats = opts;
        showToast('已预约掀桌协议，开局生效');
      } else if (G.state) {
        Cheat.apply(G.state, opts);
        renderAll();
        showToast('掀桌协议已激活（仅禁用本局成就）');
      }
      $('#cheat').hidden = true;
    });
    $('#cheatCommandRun').addEventListener('click', () => {
      const res = Cheat.resolveCommand($('#cheatCommand').value);
      if (!res) { showToast('未识别的口令'); return; }
      for (const k of Object.keys(res)) {
        const cb = $(`[data-cheat-id="${k}"]`);
        if (cb) cb.checked = true;
      }
      showToast('口令已匹配，点击「应用到本局」生效');
    });

    // End modal & briefing modal & generic close buttons
    $('#briefingAckBtn')?.addEventListener('click', () => closeBriefingModal(true));
    $('#briefingJumpBtn')?.addEventListener('click', () => {
      const act = G.activeBriefing?.action;
      closeBriefingModal(false);
      if (!act) return;
      if (act.type === 'strategy') {
        G.coachStrategyOpened = true;
        $('#strategy').hidden = false;
        renderAll();
      } else if (act.type === 'city' && act.cityId) {
        G.selectedCity = act.cityId;
        G.dockMode = 'city';
        setDockOpen(true);
        renderAll();
      } else if (act.type === 'global') {
        G.dockMode = 'global';
        G.dockTab = 'overview';
        setDockOpen(true);
        renderAll();
      }
    });
    $('#briefingAutoPauseChk')?.addEventListener('change', (e) => {
      G.autoPauseBriefings = !!e.target.checked;
      try { storage?.setItem(AUTOPAUSE_KEY, G.autoPauseBriefings ? '1' : '0'); } catch (_) {}
      showToast(G.autoPauseBriefings ? '已开启：重要战情与里程碑将自动停时弹窗' : '已关闭自动停时，将改为底部轻提示');
    });

    $('#endRestart').addEventListener('click', () => { $('#end').hidden = true; openIntro(); });
    $('#endClose').addEventListener('click', () => { $('#end').hidden = true; });
    $$('[data-close]').forEach((b) => b.addEventListener('click', () => {
      const id = b.getAttribute('data-close');
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    }));

    // Immersive Fullscreen controls & auto orientation sync
    $('#fsToggle')?.addEventListener('click', toggleFullscreen);
    $('#introFsBtn')?.addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', () => { syncFullscreenButtons(); syncOrientationGate(); });
    document.addEventListener('webkitfullscreenchange', () => { syncFullscreenButtons(); syncOrientationGate(); });
    syncFullscreenButtons();

    // Rotate gate button & continuous portrait mobile lock
    window.addEventListener('resize', syncOrientationGate);
    window.addEventListener('orientationchange', syncOrientationGate);
    try { screen.orientation?.addEventListener?.('change', syncOrientationGate); } catch (_) {}

    $('#rotateEnter')?.addEventListener('click', async () => {
      const hint = $('#rotateHint');
      try {
        await requestImmersiveFullscreen();
        syncOrientationGate();
      } catch (_) {
        if (hint) hint.textContent = '当前浏览器不支持自动锁屏，请开启系统「自动旋转」并将手机横置。';
      }
      setTimeout(() => {
        syncOrientationGate();
        if (hint && document.body.classList.contains('mobile-portrait-locked') && !hint.textContent) {
          hint.textContent = '请开启手机系统「自动旋转」并横向握持设备，横屏后将自动解锁指挥界面。';
        }
      }, 280);
    });

    // Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (!$('#briefingModal')?.hidden) {
        if (e.key === 'Escape') { closeBriefingModal(false); return; }
        if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); closeBriefingModal(true); return; }
        return;
      }
      if (e.key === 'Escape') {
        $('#newsDropdown').hidden = true;
        $('#strategy').hidden = true;
        $('#teamDrawer').hidden = true;
        $('#help').hidden = true;
        $('#cheat').hidden = true;
        $('#fiscalModal').hidden = true;
        return;
      }
      if (!$('#intro').hidden) return;
      if (e.code === 'Space') { e.preventDefault(); setSpeed(G.speed === 0 ? 1 : 0); }
      else if (e.key === '0') setSpeed(0);
      else if (e.key === '1') setSpeed(0.5);
      else if (e.key === '2') setSpeed(1);
      else if (e.key === '3') setSpeed(2);
      else if (e.key === '4') setSpeed(4);
      else if (e.key === 't' || e.key === 'T') { G.coachStrategyOpened = true; $('#strategy').hidden = !$('#strategy').hidden; renderAll(); }
      else if (e.key === 'c' || e.key === 'C') { G.dockMode = 'global'; setDockOpen(!G.dockOpen); renderAll(); }
      else if (e.key === 'm' || e.key === 'M') { AudioMgr.setMuted(!AudioMgr.isMuted()); syncAudioControls(); }
      else if (e.key === 'f' || e.key === 'F') { toggleFullscreen(); }
      else if (e.key === 'h' || e.key === 'H' || e.key === '?') { $('#help').hidden = !$('#help').hidden; }
    });
  }

  function isTouchOrCompactMobile() {
    const coarse = Boolean(window.matchMedia?.('(any-pointer: coarse), (pointer: coarse)')?.matches);
    const touch = (navigator.maxTouchPoints || 0) > 0;
    const h = window.innerHeight || document.documentElement.clientHeight || 0;
    return coarse || touch || (h > 0 && h <= 560);
  }

  function isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  async function requestImmersiveFullscreen() {
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen({ navigationUI: 'hide' });
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch (_) {
      try {
        if (el.requestFullscreen) await el.requestFullscreen();
      } catch (__) {}
    }
    try {
      if (screen.orientation?.lock) await screen.orientation.lock('landscape');
    } catch (_) {}
    syncFullscreenButtons();
  }

  async function toggleFullscreen() {
    if (isFullscreenActive()) {
      try {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } catch (_) {}
      syncFullscreenButtons();
      return;
    }
    await requestImmersiveFullscreen();
  }

  function syncFullscreenButtons() {
    const active = isFullscreenActive();
    const hudBtn = $('#fsToggle');
    if (hudBtn) {
      hudBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      hudBtn.innerHTML = Icons.get(active ? 'fullscreenExit' : 'fullscreen');
      hudBtn.title = active ? '退出全屏（F）' : '沉浸全屏（F）';
    }
    const introBtn = $('#introFsBtn');
    if (introBtn) {
      introBtn.classList.toggle('active', active);
      introBtn.textContent = active ? '退出全屏' : '沉浸全屏';
    }
  }

  function isMobilePortraitBlocked() {
    const w = window.innerWidth || document.documentElement.clientWidth || 0;
    const h = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!w || !h || h <= w) return false;
    const coarse = Boolean(window.matchMedia?.('(any-pointer: coarse), (pointer: coarse)')?.matches);
    const touch = (navigator.maxTouchPoints || 0) > 0;
    const mobUa = /Mobi|Android|iPhone|iPad|iPod|HarmonyOS/i.test(navigator.userAgent || '');
    return (coarse || touch || mobUa || w <= 640) && w <= 960;
  }

  function syncOrientationGate() {
    const blocked = isMobilePortraitBlocked();
    const gate = $('#rotateGate');
    const hint = $('#rotateHint');
    document.body.classList.toggle('mobile-portrait-locked', blocked);
    if (gate) gate.hidden = !blocked;
    if (blocked) {
      if (G.state && !G.state.outcome && G.speed > 0) {
        G.pausedByRotateGate = true;
        G.prevSpeedBeforeRotate = G.speed;
        setSpeed(0);
      }
    } else {
      if (hint) hint.textContent = '';
      if (G.pausedByRotateGate) {
        const prev = G.prevSpeedBeforeRotate || 0;
        G.pausedByRotateGate = false;
        G.prevSpeedBeforeRotate = 0;
        if (prev > 0 && G.state && !G.state.outcome && $('#intro')?.hidden && !G.state.pending && !G.activeBriefing) {
          setSpeed(prev);
        }
      }
    }
  }

  G.stepNow = advanceOneWeek;
  G.renderAll = renderAll;
  G.openEventModal = openEventModal;
  G.syncOrientationGate = syncOrientationGate;
  root.__HEIJIN_APP__ = G;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof globalThis !== 'undefined' ? globalThis : window);
