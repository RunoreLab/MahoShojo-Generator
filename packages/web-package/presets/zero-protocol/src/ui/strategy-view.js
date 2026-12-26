/**
 * strategy-view.js — 全屏「手段与策略网」战术指令矩阵（非卡片化指挥简图）
 * 含：无框线顶栏遥测带、分组开关矩阵（全球措施）、SVG 电路连接式三阶策略管线、
 * 12 型专属对策矩阵、真实 SVG 节点拓扑策略网图谱、总部天赋与 7 人编制档案。
 */
(function (root) {
  'use strict';

  const { esc, $ } = root.HeijinDom;
  let activeTab = 'policies';
  let selectedCardId = null;
  let selectedPolicyId = null;
  let selectedNetId = null;
  let selectedNetNode = 1;
  let selectedMemberId = null;

  const EFFECT_LABELS = {
    detectRate: '检测率',
    unrest: '社会动荡',
    earlySignal: '早期预警',
    analysisRate: '解析速率',
    spreadSuppression: '传播压制',
    trace: '流调追踪',
    movementControl: '流动管控',
    portControl: '口岸管控',
    medicalCapacity: '医疗容量',
    fatalityRate: '重症致死',
    authority: '稳定度',
    researchRate: '研发速率',
    researchMult: '研发乘数',
    manufacturing: '疫苗产能',
    manufacturingRate: '疫苗产能',
    vaccination: '接种速率',
    compliance: '民众配合',
    security: '防务安全',
    labSafety: '实验室防护',
    naniteShield: '电磁屏蔽',
    overwriteSlow: '覆写减速',
    killSwitchRate: '密钥破译',
    shadowAudit: '暗面审计',
    bloodlordReveal: '始祖溯源',
    bloodlordTrap: '始祖封锁',
    shadowSuppress: '反渗透压制',
    photoDisrupt: '光敏破防',
    overgrowthSlow: '绿蚀减速',
    overgrowthClean: '绿蚀清理',
    refugeeBuffer: '难民缓冲',
    supplyGuard: '干线保障',
  };
  const labelOfEffect = (k) => EFFECT_LABELS[k] || k;

  const POLICY_GROUPS = [
    { id: 'detect', title: '检测与医疗救治', ids: ['testing', 'hospital', 'masks'] },
    { id: 'vaccine', title: '疫苗科研与量产', ids: ['research', 'manufacturing', 'vaccinate'] },
    { id: 'society', title: '社会稳定与安保', ids: ['aid', 'authority'] },
  ];

  const POLICY_VISUAL_CHIPS = {
    masks: [{ cls: 'ok', text: '传播 -15%' }],
    testing: [{ cls: 'info', text: '检测 +25%' }, { cls: 'ok', text: '传播 -8%' }],
    hospital: [{ cls: 'ok', text: '医疗容量 +30%' }],
    aid: [{ cls: 'ok', text: '抵触下降' }, { cls: 'info', text: '稳经济' }],
    research: [{ cls: 'info', text: '解锁疫苗研发' }],
    manufacturing: [{ cls: 'info', text: '解锁疫苗量产' }],
    authority: [{ cls: 'ok', text: '稳定 +6' }, { cls: 'info', text: '持续稳盘' }],
    armed_quarantine: [{ cls: 'ok', text: '强力压传染' }, { cls: 'warn', text: '稳定 -3' }],
    clear_nest: [{ cls: 'ok', text: '定点压制感染' }],
    martial_law: [{ cls: 'ok', text: '稳定 +6' }, { cls: 'warn', text: '恐慌/抵触↑' }],
  };

  function pickRecommendedPolicy(state, data, globalActs) {
    const Sim = root.HeijinSim;
    const priority = ['testing', 'masks', 'hospital', 'research', 'manufacturing', 'aid', 'authority'];
    for (const pid of priority) {
      const a = globalActs.find((x) => x.id === pid);
      if (!a || state.policies[a.id]) continue;
      const chk = Sim.policyCanEnable ? Sim.policyCanEnable(state, data, a.id) : { ok: true };
      if (chk.ok) return a;
    }
    return null;
  }

  function pickRecommendedCard(state, data, cards) {
    const Sim = root.HeijinSim;
    for (const c of cards || []) {
      const lv = Sim.techLevel(state, c.id);
      if (lv >= 3) continue;
      const chk = Sim.techCanBuy(state, data, c.id);
      if (chk.ok) return c;
    }
    return null;
  }

  function renderPriorityGuide(guide) {
    if (!guide) return '';
    return `
      <div class="strat-guide ${guide.tone || 'info'}">
        <div class="strat-guide-main">
          <span class="strat-guide-dot" aria-hidden="true"></span>
          <div class="strat-guide-copy">
            <b>${esc(guide.title)}</b>
            <small>${esc(guide.desc)}</small>
          </div>
        </div>
        ${guide.btnLabel ? `<button type="button" class="btn primary sm" data-strat-quick="${esc(guide.btnAction || '')}" data-strat-arg="${esc(guide.btnArg || '')}">${esc(guide.btnLabel)}</button>` : ''}
      </div>
    `;
  }

  // 策略网 SVG 拓扑坐标（双环中继星图：中央 L4 核心 + 内环 4 中继 + 外环 6 节点）
  const NET_LAYOUT = [
    { order: 1, x: 295, y: 145, ring: 'inner' },
    { order: 2, x: 585, y: 145, ring: 'inner' },
    { order: 3, x: 585, y: 290, ring: 'inner' },
    { order: 4, x: 295, y: 290, ring: 'inner' },
    { order: 5, x: 440, y: 66, ring: 'outer' },
    { order: 6, x: 750, y: 112, ring: 'outer' },
    { order: 7, x: 750, y: 325, ring: 'outer' },
    { order: 8, x: 440, y: 372, ring: 'outer' },
    { order: 9, x: 130, y: 325, ring: 'outer' },
    { order: 10, x: 130, y: 112, ring: 'outer' },
  ];
  const NET_EDGES = [
    // 内环与 L4 核心总线
    [0, 1], [0, 2], [0, 3], [0, 4],
    // 内环闭合中继总线
    [1, 2], [2, 3], [3, 4], [4, 1],
    // 内环向外环扇出链路
    [1, 5], [1, 10],
    [2, 5], [2, 6],
    [3, 7], [3, 8],
    [4, 8], [4, 9],
    // 外环协同骨干网
    [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 5],
    // 外环直达中继跨线
    [10, 1], [9, 4],
  ];

  function render(state, data, handlers) {
    const Sim = root.HeijinSim;
    $('#strategyPoints').textContent = Math.max(0, Math.floor(state.resources));
    const net = state.economySummary?.netIncome ?? 0;
    const netEl = $('#strategyNet');
    netEl.textContent = (net >= 0 ? '+' : '') + net.toFixed(1) + '/周';
    netEl.className = net < 0 ? 'txt-soft-red' : (net < 1.5 ? 'txt-amber' : 'txt-soft-green');

    const tabsEl = $('#strategyTabs');
    const branches = data.strategyTree?.branches || [];
    const specialSet = (data.specialStrategies?.plagues || []).find((p) => p.code === state.plague.code);

    const branchProgress = (b) => {
      const sum = (b.cards || []).reduce((n, c) => n + Sim.techLevel(state, c.id), 0);
      const max = (b.cards || []).length * 3;
      const locked = (b.id === 'vaccine' && ((!state.pathogenConfirmed && state.plague.code !== 'N') || (state.pathogenConfirmed && state.plague.vaccineAvailable === false) || !state.known || state.analysis < 25))
        || (b.id === 'armed' && !state.pathogenConfirmed && state.plague.code !== 'N');
      return locked ? `${b.name} 🔒` : (sum > 0 ? `${b.name} (${sum}/${max})` : b.name);
    };
    const polCount = Object.values(state.policies || {}).filter(Boolean).length;
    const tabDefs = [
      { id: 'policies', label: polCount > 0 ? `全球措施 (${polCount})` : '全球措施' },
      ...branches.map((b) => ({ id: 'branch:' + b.id, label: branchProgress(b) })),
      ...(specialSet ? [{ id: 'special', label: `★ 专属·${state.pathogenConfirmed ? state.plague.name : '待复核 🔒'}`, special: true }] : []),
      { id: 'network', label: state.network ? `策略网 (${state.network.lit}/10)` : '策略网' },
      { id: 'talents', label: '总部与队伍天赋' },
    ];

    tabsEl.innerHTML = tabDefs.map((t) =>
      `<button type="button" class="strategy-tab${t.special ? ' special-tab' : ''}${activeTab === t.id ? ' active' : ''}" data-stab="${esc(t.id)}">${esc(t.label)}</button>`
    ).join('');

    tabsEl.querySelectorAll('[data-stab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-stab');
        selectedCardId = null;
        render(state, data, handlers);
      });
    });

    const canvas = $('#strategyCanvas');
    const detail = $('#strategyDetail');

    if (activeTab === 'policies') {
      renderPolicies(state, data, canvas, detail, handlers);
    } else if (activeTab === 'network') {
      renderNetwork(state, data, canvas, detail);
    } else if (activeTab === 'talents') {
      renderTalents(state, data, canvas, detail, handlers);
    } else if (activeTab === 'special') {
      renderSpecialCards(state, data, specialSet, canvas, detail, handlers);
    } else if (activeTab.startsWith('branch:')) {
      const bid = activeTab.slice(7);
      const branch = branches.find((b) => b.id === bid);
      if (branch) renderBranchTree(state, data, branch, canvas, detail, handlers);
    }
  }

  function renderTopRibbon(state, data) {
    const hqT = (data.hqTalents || []).find((t) => t.id === state.hqTalent);
    const dSpec = root.HeijinSim.difficultySpec ? root.HeijinSim.difficultySpec(state, data) : null;
    const labs = state.labSites?.length || 0;
    const builds = state.labBuilds?.length || 0;
    const staffed = (state.team || []).filter((m) => m.alive && m.assignment === 'lab').length;
    const analysisStr = `${Math.round(state.analysis || 0)}%`;
    let vaxStr;
    if (!state.pathogenConfirmed && state.plague.code !== 'N') {
      vaxStr = '待病原复核';
    } else if (state.plague.vaccineAvailable === false) {
      vaxStr = '无常规疫苗路线';
    } else {
      vaxStr = `研 ${Math.round(state.research || 0)}% / 产 ${Math.round(state.manufacturing || 0)}%`;
    }
    return `
      <div class="strat-strip">
        <div class="strat-strip-cell"><span>指挥难度</span><b>${esc(dSpec?.name || '常规')}</b></div>
        <div class="strat-strip-cell"><span>总部天赋</span><b>${esc(hqT?.name || '联合调度')}</b></div>
        <div class="strat-strip-cell"><span>实验室矩阵</span><b>${labs} 座${builds ? ` (+${builds}在建)` : ''} · ${staffed} 科研驻站</b></div>
        <div class="strat-strip-cell"><span>样本解析</span><b>${esc(analysisStr)}</b></div>
        <div class="strat-strip-cell"><span>疫苗推进</span><b>${esc(vaxStr)}</b></div>
      </div>
    `;
  }

  function renderPolicies(state, data, canvas, detail, handlers) {
    const Sim = root.HeijinSim;
    const Icons = root.HeijinIcons;
    const globalActs = (data.actions || []).filter((a) => a.layer === 'policy');
    if (!selectedPolicyId && globalActs.length) selectedPolicyId = globalActs[0].id;
    const recPolicy = pickRecommendedPolicy(state, data, globalActs);
    const ec = state.economySummary || { grossIncome: 0, upkeep: 0, netIncome: 0, policyUpkeep: 0, cityUpkeep: 0, labUpkeep: 0, shadowDrain: 0, activePolicies: [] };

    const guideHtml = recPolicy
      ? renderPriorityGuide({
          tone: ec.netIncome < 0 ? 'warn' : 'info',
          title: `优先建议 · 启用「${recPolicy.name}」`,
          desc: `${recPolicy.desc}（${Sim.policyResumeCost ? Sim.policyResumeCost(state, data, recPolicy.id) : Sim.actionCost(state, data, recPolicy.id)} 点）`,
          btnLabel: `启用 ${recPolicy.name}`,
          btnAction: 'policy',
          btnArg: recPolicy.id,
        })
      : (ec.netIncome < 0
        ? renderPriorityGuide({
            tone: 'warn',
            title: '财政赤字警告',
            desc: '暂停非关键措施可立即释放每周维护费。',
          })
        : '');

    const groupsHtml = POLICY_GROUPS.map((grp) => {
      const items = grp.ids.map((id) => globalActs.find((a) => a.id === id)).filter(Boolean);
      const extra = grp.id === 'society'
        ? globalActs.filter((a) => !POLICY_GROUPS.some((g) => g.ids.includes(a.id)))
        : [];
      const all = [...items, ...extra];
      return `
        <section class="cmd-sector">
          <div class="cmd-sector-head">
            <h4>${esc(grp.title)}</h4>
            <span>${all.filter((a) => state.policies[a.id]).length} / ${all.length} 项启用</span>
          </div>
          <div class="cmd-matrix">
            ${all.map((a) => {
              const on = !!state.policies[a.id];
              const resumed = !!state.policiesUnlocked?.[a.id];
              const cost = Sim.policyResumeCost ? Sim.policyResumeCost(state, data, a.id) : Sim.actionCost(state, data, a.id);
              const chk = on ? { ok: true, reason: '', cost } : (Sim.policyCanEnable ? Sim.policyCanEnable(state, data, a.id) : { ok: state.resources >= cost, reason: '', cost });
              const isLocked = !on && !chk.ok && !String(chk.reason || '').includes('调度点不足');
              const isRec = !on && recPolicy && recPolicy.id === a.id;
              const up = Sim.policyUpkeep ? Sim.policyUpkeep(state, data, a.id) : (a.upkeep || 0);
              const upNote = (a.id === 'research' && (state.research || 0) >= 100)
                ? '已完结·免维护'
                : (a.id === 'manufacturing' && (state.manufacturing || 0) >= 100 ? `满产半额 ${up}/周` : `-${up}/周`);
              const stCls = on ? 'is-on' : (isLocked ? 'is-locked' : (chk.ok ? 'is-ready' : ''));
              const chips = POLICY_VISUAL_CHIPS[a.id] || [];
              return `
                <div class="cmd-row ${stCls}${isRec ? ' is-recommended' : ''}${selectedPolicyId === a.id ? ' selected' : ''}" data-select-policy="${esc(a.id)}">
                  <div class="cmd-row-main">
                    <span class="cmd-art${on ? ' is-active' : ''}">${Icons ? Icons.forStrategy(a.id) : ''}</span>
                    <div class="cmd-row-copy">
                      <div class="cmd-row-title">
                        <b>${esc(a.name)}</b>
                        ${isRec ? '<span class="rec-tag">推荐首启</span>' : `<span class="cmd-tag">${on ? '生效中' : (isLocked ? '待前置' : (resumed ? '已暂停' : '可启用'))}</span>`}
                      </div>
                      <div class="cmd-chips">
                        ${chips.map((c) => `<span class="fx-chip ${c.cls}">${esc(c.text)}</span>`).join('')}
                        ${isLocked ? `<span class="fx-chip warn">${esc(chk.reason)}</span>` : ''}
                      </div>
                    </div>
                  </div>
                  <div class="cmd-row-ops">
                    <span class="cmd-upkeep">${esc(upNote)}</span>
                    ${on
                      ? `<button type="button" class="btn ghost sm" data-toggle-policy="${esc(a.id)}" data-want="0">暂停</button>`
                      : `<button type="button" class="btn primary sm" data-toggle-policy="${esc(a.id)}" data-want="1" ${chk.ok ? '' : 'disabled'} title="${esc(chk.ok ? '' : (chk.reason || ''))}">${resumed ? '重启' : '启用'} · ${cost}</button>`}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      `;
    }).join('');

    canvas.innerHTML = renderTopRibbon(state, data) + guideHtml + groupsHtml;

    canvas.querySelectorAll('[data-strat-quick="policy"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-strat-arg');
        if (!pid) return;
        selectedPolicyId = pid;
        if (handlers.onTogglePolicy) handlers.onTogglePolicy(pid, true);
        else handlers.onBuyPolicy(pid);
      });
    });

    canvas.querySelectorAll('[data-select-policy]').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-toggle-policy]')) return;
        selectedPolicyId = row.getAttribute('data-select-policy');
        render(state, data, handlers);
      });
    });

    canvas.querySelectorAll('[data-toggle-policy]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const pid = btn.getAttribute('data-toggle-policy');
        const want = btn.getAttribute('data-want') === '1';
        selectedPolicyId = pid;
        if (handlers.onTogglePolicy) handlers.onTogglePolicy(pid, want);
        else handlers.onBuyPolicy(pid);
      });
    });

    const selAct = globalActs.find((a) => a.id === selectedPolicyId) || globalActs[0];
    const selOn = selAct ? !!state.policies[selAct.id] : false;
    const selCost = selAct ? (Sim.policyResumeCost ? Sim.policyResumeCost(state, data, selAct.id) : Sim.actionCost(state, data, selAct.id)) : 0;
    const selUp = selAct ? (Sim.policyUpkeep ? Sim.policyUpkeep(state, data, selAct.id) : (selAct.upkeep || 0)) : 0;

    detail.innerHTML = `
      <p class="eyebrow">FISCAL & POLICY TELEMETRY</p>
      <h3>全球财政与措施控制</h3>
      ${selAct && Icons ? Icons.forStrategyScene(selAct.id, null, selOn) : ''}
      ${selAct ? `
        <div class="detail-spec mt-10${selOn ? ' is-on' : ''}">
          <div class="row-gap flex-between mb-4">
            <b>${esc(selAct.name)}</b>
            <span class="pill${selOn ? ' ok' : ''}">${selOn ? '运行中' : '未激活'}</span>
          </div>
          <p class="muted m-0 mb-6">${esc(selAct.desc)}</p>
          <div class="driver-rows">
            <div class="driver-row"><span>${state.policiesUnlocked?.[selAct.id] ? '重启折半费用' : '首次启用费用'}</span><b>${selCost} 调度点</b></div>
            <div class="driver-row"><span>每周维护</span><b>${selUp} 调度点/周</b></div>
          </div>
        </div>
      ` : ''}
      <div class="kpi-grid-4 mt-10">
        <div class="mini-kpi"><span>周总收入</span><b class="txt-soft-green">+${ec.grossIncome}</b></div>
        <div class="mini-kpi"><span>周总维护</span><b>-${ec.upkeep}</b></div>
        <div class="mini-kpi"><span>每周净结余</span><b class="${ec.netIncome < 0 ? 'txt-soft-red' : 'txt-soft-green'}">${ec.netIncome >= 0 ? '+' : ''}${ec.netIncome}</b></div>
        <div class="mini-kpi"><span>衰退等级</span><b>Lv.${state.recession || 0}</b></div>
      </div>
      <div class="driver-rows mt-10">
        <div class="driver-row"><span>全局措施维护 (${ec.activePolicies?.length || 0} 项)</span><b>-${ec.policyUpkeep ?? 0}/周</b></div>
        <div class="driver-row"><span>城市封锁与防卫设施</span><b>-${ec.cityUpkeep ?? 0}/周</b></div>
        <div class="driver-row"><span>战地实验室 (${state.labSites?.length || 0} 座 · 首座免费)</span><b>-${ec.labUpkeep ?? 0}/周</b></div>
        ${(ec.shadowDrain || 0) > 0 ? `<div class="driver-row"><span>暗影领地抽血</span><b class="txt-soft-red">-${ec.shadowDrain}/周</b></div>` : ''}
      </div>
    `;
  }

  function renderBranchTree(state, data, branch, canvas, detail, handlers) {
    const Sim = root.HeijinSim;
    const Icons = root.HeijinIcons;
    const regular = (branch.cards || []).filter((c) => !c.capstone);
    const capstone = (branch.cards || []).find((c) => c.capstone);
    if (!selectedCardId || !(branch.cards || []).some((c) => c.id === selectedCardId)) {
      selectedCardId = branch.cards?.[0]?.id || null;
    }
    const recCard = pickRecommendedCard(state, data, branch.cards || []);

    const capReady = capstone ? regular.every((c) => Sim.techLevel(state, c.id) >= 1) : true;
    const tier1 = regular.slice(0, 2);
    const tier2 = regular.slice(2, 4);
    const tier3 = capstone ? [capstone] : regular.slice(4);

    const nodeHtml = (c, isCap) => {
      const lv = Sim.techLevel(state, c.id);
      const curObj = (c.levels || []).find((l) => l.level === Math.max(1, lv));
      const curName = curObj?.name || c.baseName;
      const next = (c.levels || []).find((l) => l.level === lv + 1);
      const chk = Sim.techCanBuy(state, data, c.id);
      const isMax = lv >= 3;
      const isLocked = !isMax && !chk.ok && !String(chk.reason || '').includes('调度点不足');
      const isRec = recCard && recCard.id === c.id;
      const stateCls = isMax ? ' maxed' : (chk.ok ? ' affordable' : (isLocked ? ' locked' : ''));
      const badge = isMax
        ? '<span class="pill ok">MAX</span>'
        : (chk.ok
          ? `<span class="pill">${next.cost}点</span>`
          : (isLocked ? '<span class="pill warn">🔒</span>' : `<span class="pill">${next.cost}点</span>`));
      const chips = (curObj?.effects || []).slice(0, 2).map((ef) =>
        `<span class="fx-chip ${ef.value > 0 ? 'info' : 'ok'}">${esc(labelOfEffect(ef.key))} ${ef.value > 0 ? '+' : ''}${ef.value}${esc(ef.unit || '')}</span>`
      ).join('');
      return `
        <button type="button" class="tech-node${isCap ? ' is-cap' : ''}${stateCls}${isRec ? ' is-recommended' : ''}${selectedCardId === c.id ? ' selected' : ''}" data-card="${esc(c.id)}">
          <div class="tech-node-top">
            <span class="tech-id">${esc(c.id)}${isCap ? ' · 终局' : ''}</span>
            <div class="tech-leds"><i class="${lv >= 1 ? 'lit' : ''}"></i><i class="${lv >= 2 ? 'lit' : ''}"></i><i class="${lv >= 3 ? 'lit' : ''}"></i><span>L${lv}</span></div>
            ${isRec ? '<span class="rec-tag">可升</span>' : badge}
          </div>
          <div class="tech-node-head">
            <span class="cmd-art sm${lv > 0 ? ' is-active' : ''}">${Icons ? Icons.forStrategy(c.id, branch.id) : ''}</span>
            <h4>${esc(curName)}</h4>
          </div>
          <div class="cmd-chips">${chips}</div>
        </button>
      `;
    };

    const branchBonuses = {};
    let totalBranchLv = 0;
    for (const c of branch.cards || []) {
      const lv = Sim.techLevel(state, c.id);
      totalBranchLv += lv;
      if (!lv) continue;
      const lvObj = (c.levels || []).find((x) => x.level === lv);
      for (const ef of lvObj?.effects || []) {
        branchBonuses[ef.key] = (branchBonuses[ef.key] || 0) + Number(ef.value || 0);
      }
    }
    const bonusEntries = Object.entries(branchBonuses);
    const t1Ready = tier1.every((c) => Sim.techLevel(state, c.id) >= 1);
    const t2Ready = tier2.every((c) => Sim.techLevel(state, c.id) >= 1);

    const branchGuide = recCard
      ? renderPriorityGuide({
          tone: 'info',
          title: `可推进节点 · ${recCard.id} ${recCard.baseName}`,
          desc: '双击节点或点右侧执行下一级升级。',
          btnLabel: `升级 ${recCard.id} (${((recCard.levels || []).find((l) => l.level === Sim.techLevel(state, recCard.id) + 1)?.cost) || 0}点)`,
          btnAction: 'card',
          btnArg: recCard.id,
        })
      : '';

    canvas.innerHTML = renderTopRibbon(state, data) + branchGuide + `
      <div class="branch-header-line">
        <div>
          <span class="eyebrow m-0">${esc(branch.id.toUpperCase())} SCHEMATIC · 已激活 ${totalBranchLv} / ${(branch.cards?.length || 0) * 3} 级</span>
          <h3>${esc(branch.name)}策略管线</h3>
        </div>
        <span class="pill${capReady ? ' ok' : ''}">${capstone ? (capReady ? '✓ 终局枢纽已解锁' : '前四节点均达 L1 解锁终局枢纽') : '五节点协同序列 · 双击直购升级'}</span>
      </div>
      <div class="schematic-board">
        <div class="schematic-col">
          <div class="schematic-col-head"><span>STAGE I</span><b>基础部署</b></div>
          <div class="schematic-nodes">${tier1.map((c) => nodeHtml(c, false)).join('')}</div>
        </div>
        <div class="schematic-bus${t1Ready ? ' lit' : ''}" aria-hidden="true">
          <svg viewBox="0 0 48 200" preserveAspectRatio="none">
            <path d="M0,48 C22,48 16,100 48,100 M0,152 C22,152 16,100 48,100" fill="none" stroke-width="2.2"/>
            <circle cx="24" cy="100" r="3.5"/>
          </svg>
        </div>
        <div class="schematic-col">
          <div class="schematic-col-head"><span>STAGE II</span><b>协同强化</b></div>
          <div class="schematic-nodes">${tier2.map((c) => nodeHtml(c, false)).join('')}</div>
        </div>
        <div class="schematic-bus${capReady && t2Ready ? ' lit' : ''}" aria-hidden="true">
          <svg viewBox="0 0 48 200" preserveAspectRatio="none">
            <path d="M0,48 C22,48 16,100 48,100 M0,152 C22,152 16,100 48,100" fill="none" stroke-width="2.2"/>
            <circle cx="24" cy="100" r="3.5"/>
          </svg>
        </div>
        <div class="schematic-col col-cap">
          <div class="schematic-col-head"><span>STAGE III</span><b>${capstone ? '终局枢纽（L3 挂载策略网）' : '终阶深化节点'}</b></div>
          <div class="schematic-nodes">${tier3.map((c) => nodeHtml(c, !!c.capstone)).join('')}</div>
        </div>
      </div>
      <div class="branch-summary-bar">
        <b>本分支累计加成</b>
        ${bonusEntries.length
          ? `<div class="row-gap flex-wrap">${bonusEntries.map(([k, v]) => `<span class="pill ok">${esc(labelOfEffect(k))} ${v > 0 ? '+' : ''}${v}</span>`).join('')}</div>`
          : '<span class="muted">尚未激活节点；单击节点查看动画示意与三级详情，双击即可升级。</span>'}
      </div>
    `;

    canvas.querySelectorAll('[data-strat-quick="card"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.getAttribute('data-strat-arg');
        if (cid) { selectedCardId = cid; handlers.onBuyTech(cid); }
      });
    });

    canvas.querySelectorAll('[data-card]').forEach((btn) => {
      const id = btn.getAttribute('data-card');
      btn.addEventListener('click', () => {
        selectedCardId = id;
        render(state, data, handlers);
      });
      btn.addEventListener('dblclick', () => handlers.onBuyTech(id));
    });

    renderCardDetail(state, data, selectedCardId, detail, handlers);
  }

  function renderSpecialCards(state, data, specialSet, canvas, detail, handlers) {
    const Icons = root.HeijinIcons;
    if (!state.pathogenConfirmed) {
      canvas.innerHTML = renderTopRibbon(state, data) + `
        <div class="detail-spec warn">
          <h3>病原尚未完成复核</h3>
          <p class="muted m-0">完成本型病原复核后，将解锁 3 条专属反制管线（共 9 级）及全部专属应急处突手段。</p>
        </div>
        <div class="cmd-sector mt-12">
          <div class="cmd-sector-head"><h4>快速解锁路径</h4><span>3 步</span></div>
          <div class="cmd-matrix">
            <div class="cmd-row"><div class="cmd-row-main"><span class="cmd-art">${Icons ? Icons.forStrategy('testing') : ''}</span><div class="cmd-row-copy"><b>1. 建设战地实验室</b><small>任意已勘探城市即可开工（首座仅需 5 点）。</small></div></div></div>
            <div class="cmd-row"><div class="cmd-row-main"><span class="cmd-art">${Icons ? Icons.forStrategy('research') : ''}</span><div class="cmd-row-copy"><b>2. 拖入科研驻站队员</b><small>将科研官或医疗官拖至实验室城市加快解析。</small></div></div></div>
            <div class="cmd-row"><div class="cmd-row-main"><span class="cmd-art">${Icons ? Icons.forStrategy('special') : ''}</span><div class="cmd-row-copy"><b>3. 推进时间完成复核</b><small>复核触发停时简报后，立即开放专属反制手段。</small></div></div></div>
          </div>
        </div>
      `;
      detail.innerHTML = `<p class="eyebrow">CLASSIFIED</p><h3>机密病原档案</h3>${Icons ? Icons.forStrategyScene('special', 'special', false) : ''}<p class="muted mt-10">复核前无法预知真实机制与专属对策，请先建立监测链路。</p>`;
      return;
    }
    const Sim = root.HeijinSim;
    const cards = specialSet.cards || [];
    if (!selectedCardId || !cards.some((c) => c.id === selectedCardId)) {
      selectedCardId = cards[0]?.id || null;
    }
    const recCard = pickRecommendedCard(state, data, cards);
    const meter = Sim.plagueMeter ? Sim.plagueMeter(state) : null;

    canvas.innerHTML = renderTopRibbon(state, data) + `
      <div class="branch-header-line">
        <div>
          <span class="eyebrow m-0">PATHOGEN COUNTERMEASURES</span>
          <h3>${esc(state.plague.name)} · 专属反制矩阵</h3>
        </div>
        ${meter ? `<span class="pill warn">${esc(meter.label)}：${esc(meter.text)}</span>` : ''}
      </div>
      <p class="muted mb-12">${esc(state.plague.mechanic?.counterplay || state.plague.specialText)}</p>
      <div class="cmd-matrix">
        ${cards.map((c) => {
          const lv = Sim.techLevel(state, c.id);
          const curObj = (c.levels || []).find((l) => l.level === Math.max(1, lv));
          const next = (c.levels || []).find((l) => l.level === lv + 1);
          const chk = Sim.techCanBuy(state, data, c.id);
          const isMax = lv >= 3;
          const isLocked = !isMax && !chk.ok && !String(chk.reason || '').includes('调度点不足');
          const isRec = recCard && recCard.id === c.id;
          const stCls = isMax ? 'is-on' : (chk.ok ? 'is-ready' : (isLocked ? 'is-locked' : ''));
          const chips = (curObj?.effects || []).slice(0, 2).map((ef) =>
            `<span class="fx-chip ${ef.value > 0 ? 'info' : 'ok'}">${esc(labelOfEffect(ef.key))} ${ef.value > 0 ? '+' : ''}${ef.value}${esc(ef.unit || '')}</span>`
          ).join('');
          return `
            <div class="cmd-row ${stCls}${isRec ? ' is-recommended' : ''}${selectedCardId === c.id ? ' selected' : ''}" data-card="${esc(c.id)}">
              <div class="cmd-row-main">
                <span class="cmd-art${lv > 0 ? ' is-active' : ''}">${Icons ? Icons.forStrategy(c.id, 'special') : ''}</span>
                <div class="cmd-row-copy">
                  <div class="cmd-row-title">
                    <b>${esc(c.id)} · ${esc(c.baseName)}</b>
                    ${isRec ? '<span class="rec-tag">推荐反制</span>' : `<span class="cmd-tag">Lv.${lv}/3</span>`}
                  </div>
                  <div class="cmd-chips">${chips}</div>
                </div>
              </div>
              <div class="cmd-row-ops">
                ${isMax
                  ? '<span class="pill ok">已满级</span>'
                  : `<button type="button" class="btn primary sm" data-buy-inline="${esc(c.id)}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.reason || '')}">升级 · ${next.cost}</button>`}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    canvas.querySelectorAll('[data-card]').forEach((row) => {
      const id = row.getAttribute('data-card');
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-buy-inline]')) return;
        selectedCardId = id;
        render(state, data, handlers);
      });
      row.addEventListener('dblclick', () => handlers.onBuyTech(id));
    });
    canvas.querySelectorAll('[data-buy-inline]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        handlers.onBuyTech(btn.getAttribute('data-buy-inline'));
      });
    });
    renderCardDetail(state, data, selectedCardId, detail, handlers);
  }

  function renderCardDetail(state, data, cardId, detail, handlers) {
    const Sim = root.HeijinSim;
    const Icons = root.HeijinIcons;
    const entry = cardId ? Sim.techCardEntry(data, cardId) : null;
    if (!entry) { detail.innerHTML = '<p class="muted">选择左侧策略节点查看三维示意与三级详情。</p>'; return; }
    const curLv = Sim.techLevel(state, cardId);
    const chk = Sim.techCanBuy(state, data, cardId);
    detail.innerHTML = `
      <p class="eyebrow">${esc(entry.card.id)} · ${esc(entry.branch?.name || '专属')}</p>
      <h3 class="mb-8 m-0">${esc(entry.card.baseName)}</h3>
      ${Icons ? Icons.forStrategyScene(entry.card.id, entry.branch?.id || 'special', curLv > 0) : ''}
      <div class="detail-levels mt-10">
        ${(entry.card.levels || []).map((lv) => {
          const owned = curLv >= lv.level;
          const isNext = curLv + 1 === lv.level;
          return `
            <div class="detail-lv-row${owned ? ' owned' : (isNext ? ' next' : '')}">
              <div class="row-gap flex-between mb-4">
                <b>L${lv.level} · ${esc(lv.name)}</b>
                ${owned ? '<span class="pill ok">✓ 已激活</span>' : (isNext
                  ? `<button type="button" class="btn primary sm" data-activate-card="${esc(cardId)}" ${chk.ok ? '' : 'disabled'} title="${esc(chk.ok ? `消耗 ${lv.cost} 点激活` : (chk.reason || '条件未满足'))}">激活 · ${lv.cost}点</button>`
                  : `<span class="pill">${lv.cost} 点</span>`)}
              </div>
              <p class="muted m-0 mb-6">${esc(lv.desc)}</p>
              <div class="row-gap flex-wrap">
                ${(lv.effects || []).map((ef) => `<span class="pill">${esc(labelOfEffect(ef.key))} ${ef.value > 0 ? '+' : ''}${ef.value}${esc(ef.unit || '')}</span>`).join('')}
              </div>
            </div>
          `;
        }).join('')}
      </div>
      ${!chk.ok && curLv < 3 ? `<p class="warn-banner mt-12">${esc(chk.reason)}</p>` : ''}
    `;
    const actBtn = detail.querySelector('[data-activate-card]');
    if (actBtn) actBtn.addEventListener('click', () => handlers.onBuyTech(cardId));
  }

  function renderNetwork(state, data, canvas, detail) {
    const nets = data.strategyNetworks?.networks || [];
    const active = state.network ? nets.find((n) => n.id === state.network.id) : null;
    const previewNet = active || nets.find((n) => n.id === selectedNetId) || nets[0];
    const litCount = active ? (state.network?.lit || 0) : 0;

    if (!previewNet) return;
    const nodes = previewNet.nodes || [];
    const curNode = nodes.find((nd) => nd.order === selectedNetNode) || nodes[0];

    const posByOrder = { 0: { x: 440, y: 218 } };
    for (const p of NET_LAYOUT) posByOrder[p.order] = p;

    const edgesSvg = NET_EDGES.map(([a, b]) => {
      const pa = posByOrder[a], pb = posByOrder[b];
      if (!pa || !pb) return '';
      const aLit = a === 0 ? (active && state.network?.l4) : (active && a <= litCount);
      const bLit = b === 0 ? (active && state.network?.l4) : (active && b <= litCount);
      const edgeLit = aLit && bLit;
      const edgeNext = active && ((a <= litCount && b === litCount + 1) || (b <= litCount && a === litCount + 1));
      const cls = edgeLit ? 'net-edge lit' : (edgeNext ? 'net-edge next' : 'net-edge');
      return `<line x1="${pa.x}" y1="${pa.y}" x2="${pb.x}" y2="${pb.y}" class="${cls}" />`;
    }).join('');

    const nodesSvg = NET_LAYOUT.map((pos) => {
      const nd = nodes.find((x) => x.order === pos.order);
      if (!nd) return '';
      const isLit = active && nd.order <= litCount;
      const isFrontier = active && nd.order === litCount + 1;
      const isSel = curNode && curNode.order === nd.order;
      const cls = `net-svg-node${isLit ? ' lit' : ''}${isFrontier ? ' frontier' : ''}${isSel ? ' selected' : ''}`;
      return `
        <g class="${cls}" data-net-node="${nd.order}" transform="translate(${pos.x},${pos.y})">
          <circle r="${pos.ring === 'inner' ? 28 : 24}" class="net-node-ring" />
          <polygon points="0,-20 18,-10 18,10 0,20 -18,10 -18,-10" class="net-node-hex" />
          <text y="-2" text-anchor="middle" class="net-node-num">#${nd.order}</text>
          <text y="11" text-anchor="middle" class="net-node-state">${isLit ? 'ONLINE' : (isFrontier ? 'NEXT' : 'SYNC')}</text>
          <rect x="-52" y="25" width="104" height="19" rx="4" class="net-node-lbl-bg" />
          <text y="38" text-anchor="middle" class="net-node-lbl">${esc(nd.name)}</text>
        </g>
      `;
    }).join('');

    const coreLit = !!(active && state.network?.l4);
    const coreSvg = `
      <g class="net-core${coreLit ? ' lit' : (active ? ' active' : '')}" transform="translate(440,218)">
        <circle r="50" class="net-core-orbit" />
        <circle r="38" class="net-core-bg" />
        <text y="-7" text-anchor="middle" class="net-core-kicker">L4 核心</text>
        <text y="10" text-anchor="middle" class="net-core-title">${active ? `${litCount}/10` : esc(previewNet.capstone)}</text>
      </g>
    `;

    canvas.innerHTML = renderTopRibbon(state, data) + `
      <div class="net-toolbar">
        <div class="net-switcher">
          ${active
            ? `<span class="pill ok">✓ 已挂载：${esc(active.name)}（每周自动点亮 +1 节点）</span>`
            : nets.map((n) => `
              <button type="button" class="net-switch-btn${previewNet.id === n.id ? ' active' : ''}" data-preview-net="${esc(n.id)}">
                <b>${esc(n.name)}</b>
                <small>${esc(n.capstone)} L3 触发</small>
              </button>
            `).join('')}
        </div>
        <span class="muted">${active ? (coreLit ? 'L4 终极协同已完全激活' : `距 L4 跃迁还需 ${Math.max(0, 10 - litCount)} 周`) : '点击拓扑图任意节点查看协同细节'}</span>
      </div>
      <div class="net-graph-stage">
        <svg viewBox="0 0 880 436" class="net-graph-svg" role="img" aria-label="${esc(previewNet.name)} 协同拓扑图">
          <defs>
            <pattern id="netGrid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(56,189,248,0.08)" stroke-width="1"/>
            </pattern>
          </defs>
          <rect width="880" height="436" fill="url(#netGrid)" />
          <circle cx="440" cy="218" r="148" fill="none" stroke="rgba(56,189,248,0.12)" stroke-dasharray="4 6" />
          <circle cx="440" cy="218" r="260" fill="none" stroke="rgba(56,189,248,0.08)" stroke-dasharray="2 8" />
          ${edgesSvg}
          ${coreSvg}
          ${nodesSvg}
        </svg>
      </div>
      <div class="net-seq-strip">
        ${nodes.map((nd) => {
          const isLit = active && nd.order <= litCount;
          return `<button type="button" class="net-seq-pill${isLit ? ' lit' : ''}${curNode?.order === nd.order ? ' selected' : ''}" data-net-node="${nd.order}">#${nd.order} ${esc(nd.name)}</button>`;
        }).join('')}
      </div>
    `;

    canvas.querySelectorAll('[data-preview-net]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedNetId = btn.getAttribute('data-preview-net');
        selectedNetNode = 1;
        renderNetwork(state, data, canvas, detail);
      });
    });
    canvas.querySelectorAll('[data-net-node]').forEach((el) => {
      el.addEventListener('click', () => {
        selectedNetNode = Number(el.getAttribute('data-net-node'));
        renderNetwork(state, data, canvas, detail);
      });
    });

    detail.innerHTML = `
      <p class="eyebrow">${active ? 'ACTIVE TOPOLOGY' : 'NETWORK BLUEPRINT'}</p>
      <h3>${esc(previewNet.name)}</h3>
      <div class="detail-spec${coreLit ? ' is-on' : ''}">
        <div class="row-gap flex-between mb-4">
          <b>终极 L4 协同 · ${esc(previewNet.l4?.name || '')}</b>
          <span class="pill${coreLit ? ' ok' : ''}">${coreLit ? '已生效' : `${litCount}/10 节点`}</span>
        </div>
        <p class="muted m-0">${esc(previewNet.l4?.desc || '')}</p>
      </div>
      ${curNode ? `
        <div class="detail-spec mt-12${active && curNode.order <= litCount ? ' is-on' : ''}">
          <div class="row-gap flex-between mb-4">
            <b>节点 #${curNode.order} · ${esc(curNode.name)}</b>
            <span class="pill">${active && curNode.order <= litCount ? '已点亮' : (active ? '待同步' : '预览')}</span>
          </div>
          <p class="muted m-0">${esc(curNode.note)}</p>
        </div>
      ` : ''}
      <p class="muted mt-12">任一分支终局枢纽卡（D-05 / C-05 / M-05）升至 Lv.3 后自动挂载对应策略网，每周零耗点亮 1 个节点；全节点联网后激活 L4 协同跃迁。</p>
    `;
  }

  function renderTalents(state, data, canvas, detail, handlers) {
    const Icons = root.HeijinIcons;
    const hqT = (data.hqTalents || []).find((t) => t.id === state.hqTalent);
    const hqOk = root.HeijinSim.hqSafe ? root.HeijinSim.hqSafe(state) : true;
    const team = state.team || [];
    if (!selectedMemberId && team.length) selectedMemberId = team[0].id;
    const selMember = team.find((m) => m.id === selectedMemberId) || team[0];

    const hqBanner = `
      <div class="detail-spec mb-12${hqOk ? ' is-on' : ' warn'}">
        <div class="row-gap flex-between mb-4">
          <span class="row-gap">
            <span class="strat-ico">${Icons ? Icons.forHqTalent(state.hqTalent) : ''}</span>
            <div>
              <b>当前总部天赋 · ${esc(hqT?.name || state.hqTalent)}</b>
              <small class="block muted">${esc(hqT?.desc || hqT?.text || '')}</small>
            </div>
          </span>
          <span class="pill ${hqOk ? 'ok' : 'warn'}">${hqOk ? (hqT?.badge || '生效中') : '总部失守·已失效'}</span>
        </div>
      </div>
    `;

    const rosterRows = team.map((m) => {
      const sk = (state.activeSkills || []).find((s) => s.owner === m.id);
      const cd = sk ? (state.skillCooldowns?.[sk.id] || 0) : 0;
      const spec = m.specialty || (data.team || []).find((x) => x.id === m.id)?.specialty || '';
      const loc = m.assignment === 'hq' ? '总部' : `${m.city} (${m.assignment === 'lab' ? '实验室' : '实地'})`;
      return `
        <div class="cmd-row ${m.alive ? 'is-on' : 'is-locked'}${selectedMemberId === m.id ? ' selected' : ''}" data-select-member="${esc(m.id)}">
          <div class="cmd-row-main">
            <span class="strat-ico">${Icons ? Icons.forMember(m) : ''}</span>
            <div class="cmd-row-copy">
              <div class="cmd-row-title">
                <b>${esc(m.name)}</b>
                <span class="cmd-tag">${esc(m.role)} · ${esc(loc)}</span>
              </div>
              <small>${esc(spec)}</small>
            </div>
          </div>
          <div class="cmd-row-ops">
            ${sk ? `<span class="cmd-upkeep">${esc(sk.name)} (${cd > 0 ? `冷却 ${cd}周` : `${sk.cost}点`})</span>` : ''}
            <span class="pill ${m.alive ? 'ok' : 'danger'}">${m.alive ? '在岗' : '阵亡'}</span>
          </div>
        </div>
      `;
    }).join('');

    const allHqMatrix = `
      <section class="cmd-sector mt-12">
        <div class="cmd-sector-head"><h4>全部 8 项总部天赋档案</h4><span>${esc(hqT?.name || '')}</span></div>
        <div class="cmd-matrix two-col">
          ${(data.hqTalents || []).map((t) => `
            <div class="cmd-row ${t.id === state.hqTalent ? 'is-on selected' : ''}">
              <div class="cmd-row-main">
                <span class="strat-ico sm">${Icons ? Icons.forHqTalent(t.id) : ''}</span>
                <div class="cmd-row-copy">
                  <div class="cmd-row-title"><b>${esc(t.name)}</b><span class="cmd-tag">${esc(t.badge || '')}</span></div>
                  <small>${esc(t.desc || t.text || '')}</small>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;

    canvas.innerHTML = renderTopRibbon(state, data) + hqBanner + `
      <section class="cmd-sector">
        <div class="cmd-sector-head"><h4>特别行动组驻站与主动技能清单</h4><span>${team.filter((m) => m.alive).length} / ${team.length} 在岗</span></div>
        <div class="cmd-matrix">${rosterRows}</div>
      </section>
      ${allHqMatrix}
    `;

    canvas.querySelectorAll('[data-select-member]').forEach((row) => {
      row.addEventListener('click', () => {
        selectedMemberId = row.getAttribute('data-select-member');
        renderTalents(state, data, canvas, detail, handlers);
      });
    });

    if (selMember) {
      const sk = (state.activeSkills || []).find((s) => s.owner === selMember.id);
      const cd = sk ? (state.skillCooldowns?.[sk.id] || 0) : 0;
      const spec = selMember.specialty || (data.team || []).find((x) => x.id === selMember.id)?.specialty || '';
      const aliveCities = (state.cities || []).filter((c) => !c.destroyed && !c.lost && c.known);
      const defTarget = selMember.city && aliveCities.some((c) => c.id === selMember.city)
        ? selMember.city
        : (state.originCity || aliveCities[0]?.id || state.hqCity);
      detail.innerHTML = `
        <p class="eyebrow">OPERATIVE DOSSIER</p>
        <h3>${esc(selMember.name)} · ${esc(selMember.role)}</h3>
        <div class="detail-spec mb-10">
          <b>驻站与被动专长</b>
          <p class="muted mt-6 m-0">${esc(spec || (selMember.talents || []).join('；'))}</p>
        </div>
        ${sk ? `
          <div class="detail-spec is-on">
            <div class="row-gap flex-between mb-4">
              <b>主动技能 · ${esc(sk.name)}</b>
              <span class="pill">${sk.cost} 点 · 冷却 ${sk.cooldownWeeks} 周</span>
            </div>
            <p class="muted m-0 mb-8">${esc(sk.desc)}</p>
            ${sk.layer === 'city' ? `
              <select id="stratSkillCity" class="assign-select mb-8">
                ${aliveCities.map((c) => `<option value="${esc(c.id)}"${c.id === defTarget ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}
              </select>
            ` : ''}
            <button type="button" class="btn primary sm w-full" id="stratUseSkillBtn" ${(!selMember.alive || cd > 0 || state.resources < sk.cost) ? 'disabled' : ''}>
              ${!selMember.alive ? '队员已阵亡' : (cd > 0 ? `冷却中（剩 ${cd} 周）` : `立即发动（消耗 ${sk.cost} 点）`)}
            </button>
          </div>
        ` : ''}
      `;
      const btn = $('#stratUseSkillBtn', detail);
      if (btn && sk && handlers?.onUseSkill) {
        btn.addEventListener('click', () => {
          const cid = sk.layer === 'city' ? ($('#stratSkillCity', detail)?.value || defTarget) : null;
          handlers.onUseSkill(sk.id, cid);
        });
      }
    }
  }

  function reset() {
    activeTab = 'policies';
    selectedCardId = null;
    selectedPolicyId = null;
    selectedNetId = null;
    selectedNetNode = 1;
    selectedMemberId = null;
  }

  root.HeijinStrategyView = { render, reset };
})(typeof globalThis !== 'undefined' ? globalThis : window);
