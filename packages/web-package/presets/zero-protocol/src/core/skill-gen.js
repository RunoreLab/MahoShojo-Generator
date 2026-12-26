/**
 * skill-gen.js — 队员主动技能数值预算校验 + 自定义队伍技能自动生成
 */
(function (root) {
  'use strict';

  const BUDGET = { global: 28, city: 24 };

  function computeSkillPoints(skill) {
    if (!skill || !skill.effect) return 999;
    const e = skill.effect;
    let pts = 0;
    if (e.type === 'globalStat') {
      pts += Math.max(0, Number(e.analysis || 0)) * 1.0;
      pts += Math.max(0, Number(e.research || 0)) * 1.0;
      pts += Math.max(0, Number(e.manufacturing || 0)) * 1.0;
      pts += Math.max(0, Number(e.authority || 0)) * 1.5;
      pts += Math.max(0, Number(e.resources || 0)) * 0.7;
      pts += Math.max(0, -Number(e.panic || 0)) * 80;
      pts += Math.max(0, -Number(e.nonCompliance || 0)) * 120;
    } else if (e.type === 'cityStat') {
      pts += Math.max(0, -Number(e.infected || 0)) * 150;
      pts += Math.max(0, -Number(e.panic || 0)) * 45;
      pts += Math.max(0, -Number(e.nonCompliance || 0)) * 60;
      pts += Math.max(0, Number(e.capacityAdd || 0)) * 25;
      pts += Math.max(0, -Number(e.spore || 0)) * 0.25;
      pts += Math.max(0, -Number(e.overgrowth || 0)) * 0.3;
      pts += Math.max(0, -Number(e.testingGap || 0)) * 2.0;
      pts += Math.max(0, Number(e.analysis || 0)) * 1.0;
    } else if (e.type === 'timedState') {
      pts += Math.max(1, Number(e.weeks || 1)) * 3;
    } else if (e.type === 'timedCity') {
      pts += Math.max(1, Number(e.weeks || 1)) * 4;
    } else {
      return 999;
    }
    return Math.round(pts * 10) / 10;
  }

  function validateSkill(skill) {
    if (!skill || typeof skill !== 'object') return { ok: false, reason: '技能定义为空' };
    const layer = skill.layer === 'city' ? 'city' : 'global';
    const limit = BUDGET[layer];
    const pts = computeSkillPoints(skill);
    if (pts > limit) return { ok: false, reason: `技能数值超预算（${pts} > ${limit}）`, points: pts, limit };
    return { ok: true, points: pts, limit };
  }

  function generateForMember(member, idx) {
    const role = String(member.role || '');
    const id = 'skill_auto_' + (member.id || idx);
    if (role.includes('科研') || role.includes('实验')) {
      return {
        id, owner: member.id, name: '样本速析', layer: 'global', cost: 10, cooldownWeeks: 4,
        desc: '集中实验台算力推进样本解析与研发进度。',
        effect: { type: 'globalStat', analysis: 6, research: 4 },
      };
    }
    if (role.includes('医疗') || role.includes('临床')) {
      return {
        id, owner: member.id, name: '移动重症舱', layer: 'city', cost: 9, cooldownWeeks: 3,
        desc: '在选定城市快速架设临时重症病房并安抚恐慌。',
        effect: { type: 'cityStat', capacityAdd: 0.25, panic: -0.08 },
      };
    }
    if (role.includes('实地') || role.includes('筛查')) {
      return {
        id, owner: member.id, name: '街区快筛清扫', layer: 'city', cost: 8, cooldownWeeks: 3,
        desc: '对目标城市高风险街区开展快速流调与定向压制。',
        effect: { type: 'cityStat', infected: -0.02, nonCompliance: -0.05 },
      };
    }
    return {
      id, owner: member.id, name: '应急统筹调度', layer: 'global', cost: 9, cooldownWeeks: 3,
      desc: '协调跨区后勤并稳定公众情绪。',
      effect: { type: 'globalStat', authority: 3, resources: 8 },
    };
  }

  function ensureTeamSkills(team, existingSkills) {
    const map = new Map();
    for (const s of Array.isArray(existingSkills) ? existingSkills : []) {
      if (s && s.owner && validateSkill(s).ok) map.set(s.owner, s);
    }
    return (team || []).map((m, i) => map.get(m.id) || generateForMember(m, i));
  }

  const api = { BUDGET, computeSkillPoints, validateSkill, generateForMember, ensureTeamSkills };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinSkillGen = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
