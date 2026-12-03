/**
 * plagues.js — 12 型瘟疫可插拔驱动引擎
 * 每种瘟疫拥有独立的状态字段、每周期专属演进、地图/情报扭曲、特殊玩家行动与终局钩子。
 */
(function (root) {
  'use strict';

  const CLAMP = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function getNeighbors(state, cityId) {
    const out = [];
    for (const conn of state._data?.connections || []) {
      if (conn.a === cityId) out.push({ id: conn.b, mode: conn.mode });
      else if (conn.b === cityId) out.push({ id: conn.a, mode: conn.mode });
    }
    return out;
  }

  function cityById(state, id) {
    return (state.cities || []).find((c) => c.id === id) || null;
  }

  function countStaffedLabs(state) {
    const sites = state.labSites || [];
    return sites.filter((cid) => {
      const c = cityById(state, cid);
      if (!c || c.destroyed || c.lost) return false;
      return (state.team || []).some((m) => m.alive && m.assignment === 'lab' && m.city === cid);
    }).length;
  }

  function avgOf(cities, fn) {
    if (!cities.length) return 0;
    return cities.reduce((acc, c) => acc + fn(c), 0) / cities.length;
  }

  const BLOODLORD_NAMES = ['夜爵·卡洛斯', '灰瞳·伊莎贝尔', '静默审计官·维克托'];

  const DRIVERS = {
    /* ============ 常规 4 型 ============ */

    V: {
      code: 'V',
      init(state) {
        state.pm = {
          drift: 8,
          strainGen: 1,
          vaccineEfficacy: 1.0,
          escapeCount: 0,
        };
      },
      modifyCityRates(state, city, rates) {
        // 疫苗逃逸会削弱已接种人群的防护
        rates.vaccineProtection = 0.72 * (state.pm?.vaccineEfficacy ?? 1.0);
        return rates;
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const avgInf = avgOf(alive, (c) => c.infected);
        const labs = countStaffedLabs(state);
        const seqMitigation = (ctx.techVal('detectRate', 'detect') + ctx.techVal('analysisRate', 'detect')) * 0.06 + labs * 1.4;
        const gain = (1.6 + avgInf * 52 + (state.plague.traits.mutability || 3) * 0.75) - seqMitigation * 0.45;
        pm.drift = CLAMP(pm.drift + Math.max(0.4, gain), 0, 120);
        // 逐步恢复疫苗针对新株的适配度
        if (labs > 0 && pm.vaccineEfficacy < 1) {
          pm.vaccineEfficacy = CLAMP(pm.vaccineEfficacy + 0.015 * labs, 0.45, 1.0);
        }
        if (pm.drift >= 100) {
          pm.drift = 18;
          pm.strainGen += 1;
          pm.escapeCount += 1;
          pm.vaccineEfficacy = CLAMP(pm.vaccineEfficacy - 0.16, 0.48, 1.0);
          if (state.research > 18 && state.research < 100) {
            state.research = CLAMP(state.research - 12, 0, 100);
          }
          // 轻微突破感染
          for (const c of alive) {
            if (c.vaccinated > 0.1 && c.infected > 0.0002) {
              c.vaccinated = CLAMP(c.vaccinated - 0.05, 0, 1);
            }
          }
          ctx.log('毒株逃逸', `第 ${pm.strainGen} 代变异亚型出现！疫苗防护降至 ${Math.round(pm.vaccineEfficacy * 100)}%，未完成研发回退。`);
          ctx.newsOnce(`v-escape-${pm.strainGen}`, `毒株迭代至第 ${pm.strainGen} 代，现有抗体中和效力下滑。`);
        }
      },
      meter(state) {
        const pm = state.pm || {};
        return { label: '毒株漂移', value: Math.round(pm.drift || 0), unit: '%', sub: `第 ${pm.strainGen || 1} 代 · 效力 ${Math.round((pm.vaccineEfficacy ?? 1) * 100)}%`, danger: (pm.drift || 0) >= 75 };
      },
    },

    B: {
      code: 'B',
      init(state) {
        state.pm = { amr: 16, nosocomialEvents: 0, maxHospitalLoad: 0 };
      },
      modifyCityRates(state, city, rates) {
        const amr = state.pm?.amr || 0;
        const load = city.hospitalLoad || 0;
        if (load > 1.0) {
          // 医院过载反成超级传播与致死放大器
          const excess = Math.min(2.5, load - 1.0);
          rates.betaMult *= 1 + excess * (0.35 + amr / 220);
          rates.fatalityMult *= 1 + excess * (0.3 + amr / 180);
        }
        rates.fatalityMult *= 1 + amr / 200;
        return rates;
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const overloaded = alive.filter((c) => (c.hospitalLoad || 0) > 1.0);
        pm.maxHospitalLoad = Math.max(...alive.map((c) => c.hospitalLoad || 0), 0);
        const controlCenters = alive.reduce((n, c) => n + (c.specialLevel || 0), 0);
        const medTech = ctx.techVal('medicalCapacity', 'medical') * 0.05;
        let delta = overloaded.length * 1.9 + (state.policies.hospital ? 0.35 : 0) - controlCenters * 1.6 - medTech * 0.45 - 0.35;
        pm.amr = CLAMP(pm.amr + delta, 5, 100);
        if (overloaded.length > 0 && pm.amr >= 60 && state.week % 5 === 0) {
          pm.nosocomialEvents += 1;
          const worst = overloaded.sort((a, b) => b.hospitalLoad - a.hospitalLoad)[0];
          worst.panic = CLAMP(worst.panic + 0.06, 0, 1);
          ctx.log('院感暴发', `${worst.name} 医疗超载诱发泛耐药院内感染（耐药指数 ${Math.round(pm.amr)}%）。`);
        }
      },
      checkVictoryExtra(state) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const maxLoad = Math.max(...alive.map((c) => c.hospitalLoad || 0), 0);
        const amr = state.pm?.amr || 0;
        return {
          ok: maxLoad <= 1.05 && amr <= 55,
          reason: maxLoad > 1.05 ? `存在医院过载城市（峰值 ${maxLoad.toFixed(2)}）` : (amr > 55 ? `耐药指数过高（${Math.round(amr)}% > 55%）` : ''),
        };
      },
      meter(state) {
        const pm = state.pm || {};
        return { label: '耐药指数', value: Math.round(pm.amr || 0), unit: '%', sub: `峰值负荷 ${(pm.maxHospitalLoad || 0).toFixed(2)}（需 ≤ 1.0）`, danger: (pm.amr || 0) >= 60 };
      },
    },

    F: {
      code: 'F',
      init(state) {
        state.pm = { avgSpore: 0, blooms: 0 };
        const origin = cityById(state, state.originCity);
        if (origin) origin.spore = 22;
      },
      step(state, ctx) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const cleanTech = ctx.techVal('spreadSuppression', 'special') * 0.14 + ctx.techVal('medicalCapacity', 'medical') * 0.04;
        for (const c of alive) {
          c.spore = c.spore || 0;
          // 感染城持续沉淀环境孢子
          if (c.infected > 0.0005) {
            c.spore = CLAMP(c.spore + 1.8 + c.infected * 24, 0, 100);
          }
          // 负压消杀站、清剿队、疫苗高覆盖与专属科技持续净化环境
          const scrub = (c.specialLevel || 0) * 4.5 + (c.clearTeam ? 3.0 : 0) + (c.toggles.alert ? 1.1 : 0) + (c.vaccinated > 0.7 ? 1.4 : 0) + cleanTech;
          if (scrub > 0) c.spore = CLAMP(c.spore - scrub, 0, 100);
          // 孢子未净化则从环境死灰复燃
          if (c.spore >= 18 && c.vaccinated < 0.85) {
            const reignite = 0.0008 * (c.spore / 100) * (1 - c.vaccinated * 0.8);
            const S = Math.max(0, 1 - c.infected - c.recovered - c.dead - (c.latent || 0));
            const add = Math.min(S, reignite);
            c.infected += add;
          }
        }
        // 每 4 周同大陆风带播撒孢子
        if (state.week % 4 === 0 && state.pathogenConfirmed) {
          const highSpore = alive.filter((c) => (c.spore || 0) >= 35);
          for (const src of highSpore) {
            const peers = alive.filter((x) => x.id !== src.id && x.continent === src.continent);
            const target = peers.sort((a, b) => (a.spore || 0) - (b.spore || 0))[0];
            if (target && (target.specialLevel || 0) < 2) {
              target.spore = CLAMP((target.spore || 0) + 6, 0, 100);
            }
          }
        }
        state.pm.avgSpore = avgOf(alive, (c) => c.spore || 0);
      },
      actions: {
        purgeSpore(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 8) return { ok: false, msg: '调度点不足（需 8）' };
          state.resources = Math.max(0, Math.round((state.resources - 8) * 10) / 10);
          city.spore = CLAMP((city.spore || 0) - 35, 0, 100);
          ctx.log('孢子消杀', `对 ${city.name} 实施深度环境消杀，孢子残留大幅下降。`);
          return { ok: true, msg: `${city.name} 孢子残留 -35%` };
        },
      },
      checkVictoryExtra(state) {
        const avg = state.pm?.avgSpore || 0;
        if (state.analysis < 100) return { ok: false, reason: '样本解析需达 100%' };
        if (avg > 8) return { ok: false, reason: `环境孢子残留偏高（均值 ${avg.toFixed(1)}% > 8%）` };
        return { ok: true };
      },
      meter(state) {
        const v = Math.round(state.pm?.avgSpore || 0);
        return { label: '孢子残留', value: v, unit: '%', sub: '需压至 ≤ 8% 防复燃', danger: v >= 30 };
      },
    },

    Pn: {
      code: 'Pn',
      init(state) {
        state.pm = { totalLatentPct: 0, burstTriggered: false };
        const origin = cityById(state, state.originCity);
        if (origin) origin.latent = 0.018; // 开局就藏着隐性潜伏池
      },
      useLatentCompartment: true,
      modifyCityRates(state, city, rates) {
        rates.latentConversion = 0.08 + (state.week > 24 ? 0.04 : 0);
        rates.fatalityMult *= 1.35;
        return rates;
      },
      step(state, ctx) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const screenPower = ctx.techVal('detectRate', 'detect') / 100;
        for (const c of alive) {
          // 实地调查、神经筛查实验室或高检测率把隐藏潜伏暴露出来并加速干预
          const hasScreen = (c.specialLevel || 0) > 0 || c.investigated || screenPower > 0.25;
          c.latentExposed = hasScreen;
          if (hasScreen && (c.latent || 0) > 0) {
            // 筛查出来后可阻断部分转显性
            const suppressed = c.latent * (0.04 * (c.specialLevel || 0) + (c.toggles.alert ? 0.02 : 0));
            c.latent = Math.max(0, c.latent - suppressed);
            c.recovered = Math.min(1 - c.infected - c.dead - c.latent, c.recovered + suppressed);
          }
        }
        state.pm.totalLatentPct = avgOf(alive, (c) => c.latent || 0);
        if (!state.pm.burstTriggered && state.week >= 26 && state.pm.totalLatentPct > 0.015) {
          state.pm.burstTriggered = true;
          ctx.log('潜伏爆雷', '前期未被筛出的隐性朊毒体感染者集中进入显性期，多城重症陡增！');
          ctx.newsOnce('pn-burst', '多地同时报告晚期神经退行急症，隐性潜伏链曝光。');
        }
      },
      checkVictoryExtra(state) {
        const avgLat = state.pm?.totalLatentPct || 0;
        if (avgLat > 0.002) return { ok: false, reason: `隐性潜伏池尚未清空（${(avgLat * 100).toFixed(2)}%）` };
        return { ok: true };
      },
      meter(state) {
        const pct = ((state.pm?.totalLatentPct || 0) * 100).toFixed(2);
        return { label: '隐性潜伏池', value: Number(pct), unit: '%', sub: '需深筛压至 ≤ 0.20%', danger: Number(pct) >= 1.5 };
      },
    },

    /* ============ 科学幻想 4 型 ============ */

    Z: {
      code: 'Z',
      init(state) {
        state.pm = { corpseQueue: [], totalReanimated: 0, armedUnlocked: false, undeadLoad: 24 };
        const origin = cityById(state, state.originCity);
        if (origin) origin.zombieDensity = 24;
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const armedTech = ctx.techVal('security', 'armed');
        // 收集本周新增死亡进入 2 周延迟转化队列
        for (const c of alive) {
          const deadPeople = (c.deathsThisWeek || 0) * c.population * 1e6;
          if (deadPeople > 40) {
            pm.corpseQueue.push({ cityId: c.id, amount: deadPeople, readyWeek: state.week + 2 });
          }
        }
        // 游荡尸群独立演进与清剿消减
        for (const c of alive) {
          c.zombieDensity = c.zombieDensity || 0;
          if (c.zombieDensity > 0 || c.infected > 0.002) {
            const grow = (c.zombieDensity > 0 ? 1.3 : 0) + (c.infected > 0.002 ? 1.4 : 0);
            const sweep = (c.clearTeam ? 7.2 : 0) + (c.defense || 0) * 2.4 + (c.specialLevel || 0) * 1.8
              + (state.policies.armed_quarantine ? 2.4 : 0) + (state.policies.martial_law ? 2.2 : 0) + armedTech * 0.1;
            c.zombieDensity = CLAMP(c.zombieDensity + grow - sweep, 0, 100);
          }
        }
        if (state.pathogenConfirmed) {
          pm.armedUnlocked = true;
          const due = pm.corpseQueue.filter((q) => q.readyWeek <= state.week);
          pm.corpseQueue = pm.corpseQueue.filter((q) => q.readyWeek > state.week);
          for (const item of due) {
            const c = cityById(state, item.cityId);
            if (!c || c.destroyed) continue;
            const suppress = (c.clearTeam ? 0.55 : 0) + (c.defense || 0) * 0.18;
            const survivors = item.amount * Math.max(0.1, 1 - suppress);
            if (survivors > 300) {
              pm.totalReanimated += Math.round(survivors);
              c.zombieDensity = CLAMP((c.zombieDensity || 0) + Math.min(28, Math.max(4, survivors / 4000)), 0, 100);
              const boost = Math.min(0.035, (survivors / (c.population * 1e6)) * 0.8);
              const S = Math.max(0, 1 - c.infected - c.recovered - c.dead);
              c.infected += Math.min(S, boost);
              if (state.special && state.special.hostiles.length < 6 && survivors > 8000) {
                state.special.hostiles.push({
                  id: 'Z-H-' + state.week + '-' + c.sector,
                  name: survivors > 60000 ? '暴走尸潮' : '游走尸群',
                  behavior: 'horde',
                  threat: survivors > 60000 ? 3 : 1,
                  city: c.id,
                  target: null,
                  eta: 0,
                });
                ctx.log('尸潮转化', `${c.name} 未及时火化的遗体发生复苏，形成新的尸群！`);
              }
            }
          }
          // 残留尸群会持续啃噬无防卫城市，不会因活人一时清零而自动消失
          if (state.week % 3 === 0) {
            for (const c of alive) {
              if ((c.zombieDensity || 0) >= 16 && !c.clearTeam && (c.defense || 0) < 2) {
                const S = Math.max(0, 1 - c.infected - c.recovered - c.dead);
                const bite = Math.min(S, 0.002 + c.zombieDensity * 0.00012);
                c.infected += bite;
                const landPeer = getNeighbors(state, c.id)
                  .filter((n) => n.mode === 'land')
                  .map((n) => cityById(state, n.id))
                  .find((x) => x && !x.destroyed && (x.zombieDensity || 0) < 30);
                if (landPeer) landPeer.zombieDensity = CLAMP((landPeer.zombieDensity || 0) + 4, 0, 100);
              }
            }
          }
        }
        pm.undeadLoad = Math.round(Math.max(...alive.map((c) => c.zombieDensity || 0), 0));
      },
      actions: {
        sweepZombies(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 8) return { ok: false, msg: '调度点不足（需 8）' };
          state.resources = Math.max(0, Math.round((state.resources - 8) * 10) / 10);
          city.zombieDensity = CLAMP((city.zombieDensity || 0) - 42, 0, 100);
          const cutInf = (city.infected || 0) * 0.25;
          city.infected = CLAMP((city.infected || 0) - cutInf, 0, 1);
          city.recovered = CLAMP((city.recovered || 0) + cutInf, 0, 1);
          const alive = state.cities.filter((c) => !c.destroyed);
          state.pm.undeadLoad = Math.round(Math.max(...alive.map((c) => c.zombieDensity || 0), 0));
          ctx.log('定点清剿', `武装清剿分队扫荡 ${city.name} 周边游荡尸群（残余 ${Math.round(city.zombieDensity)}%）。`);
          return { ok: true, msg: `${city.name} 游荡尸群 -42%` };
        },
      },
      checkVictoryExtra(state) {
        const forceUsed = Object.keys(state.tech || {}).some((k) => k.startsWith('A-')) || state.policies.armed_quarantine || state.policies.martial_law || state.cities.some((c) => (c.specialLevel || 0) > 0);
        const lostCount = state.cities.filter((c) => c.lost && !c.destroyed).length;
        const hostiles = (state.special?.hostiles || []).length;
        const queueLen = (state.pm?.corpseQueue || []).length;
        const undead = state.pm?.undeadLoad || 0;
        if (state.analysis < 80) return { ok: false, reason: `样本解析需达 80%（当前 ${Math.round(state.analysis || 0)}%）` };
        if (!forceUsed) return { ok: false, reason: '需启用武装防务或清剿体系' };
        if (lostCount > 0) return { ok: false, reason: `仍有 ${lostCount} 座失守城市未收复` };
        if (hostiles > 0) return { ok: false, reason: `仍有 ${hostiles} 股活跃尸潮未清剿` };
        if (queueLen > 0) return { ok: false, reason: `仍有 ${queueLen} 批待转化感染遗体未处置` };
        if (undead > 5) return { ok: false, reason: `游荡尸群未清零（城市峰值 ${undead}% > 5%）` };
        return { ok: true };
      },
      meter(state) {
        const pm = state.pm || {};
        const count = (state.special?.hostiles || []).length;
        const load = Math.round(pm.undeadLoad || 0);
        return { label: '游荡尸群峰值', value: load, unit: '%', sub: `尸潮 ${count} 股 · 待转化 ${pm.corpseQueue?.length || 0} 批 · 需 ≤ 5%`, danger: load >= 35 || count >= 2 };
      },
    },

    D: {
      code: 'D',
      init(state) {
        state.pm = { sampleDrift: 12, lockedAnalysis: 0 };
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const cryoLabs = alive.reduce((n, c) => n + (c.specialLevel || 0), 0);
        const staffedLabs = countStaffedLabs(state);
        const locked = cryoLabs >= 1 || staffedLabs >= 2;
        if (locked) {
          pm.lockedAnalysis = Math.max(pm.lockedAnalysis, state.analysis);
          pm.sampleDrift = CLAMP(pm.sampleDrift - (2.5 + cryoLabs * 2), 0, 100);
        } else if (state.known && state.analysis > pm.lockedAnalysis && state.analysis < 100) {
          // 样本自改写造成解析回流
          const regression = 2.4;
          state.analysis = Math.max(pm.lockedAnalysis, state.analysis - regression);
          pm.sampleDrift = CLAMP(pm.sampleDrift + 3.2, 0, 100);
          if (state.week % 6 === 0) {
            ctx.log('样本回流', '单座实验室无法锁定逆分化样本，解析进度回退；需建多城实验室或低温封存站交叉锁定。');
          }
        }
        // 高感染城市引发接纳派/清除派都市对抗
        for (const c of alive) {
          if (c.infected > 0.04) {
            c.rivalry = CLAMP((c.rivalry || 0) + 0.14, 0, 5);
          } else if (state.policies.authority || ctx.techVal('compliance', 'voice') > 10) {
            c.rivalry = CLAMP((c.rivalry || 0) - 0.12, 0, 5);
          }
        }
      },
      checkVictoryExtra(state) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const avgRiv = avgOf(alive, (c) => c.rivalry || 0);
        if (state.analysis < 100) return { ok: false, reason: '样本解析需锁定至 100%' };
        if (avgRiv > 1.5) return { ok: false, reason: `都市社会对抗过高（${avgRiv.toFixed(1)} > 1.5）` };
        return { ok: true };
      },
      meter(state) {
        const pm = state.pm || {};
        return { label: '样本漂移', value: Math.round(pm.sampleDrift || 0), unit: '%', sub: `已锁定解析底线 ${Math.round(pm.lockedAnalysis || 0)}%`, danger: (pm.sampleDrift || 0) >= 50 };
      },
    },

    T: {
      code: 'T',
      init(state) {
        state.pm = { chronoDistortion: 15, paceFactor: 1.0 };
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const avgInf = avgOf(alive, (c) => c.infected);
        const anchors = alive.reduce((n, c) => n + (c.specialLevel || 0), 0);
        const gain = avgInf * 45 + (state.pathogenConfirmed ? 1.8 : 0.6) - anchors * 2.8;
        pm.chronoDistortion = CLAMP(pm.chronoDistortion + gain, 0, 100);
        // 研发节拍受时序畸变抖动影响
        const wave = Math.sin(state.week * 0.9) * (pm.chronoDistortion / 100) * 0.45;
        pm.paceFactor = CLAMP(1 + wave - (pm.chronoDistortion / 100) * 0.25, 0.45, 1.25);
        // 未锚定城市的遥测读数滞后 1-3 周
        for (const c of alive) {
          c._hist = c._hist || [];
          c._hist.push({ infected: c.infected, dead: c.dead, panic: c.panic });
          if (c._hist.length > 4) c._hist.shift();
          const lag = (c.specialLevel || 0) > 0 ? 0 : (pm.chronoDistortion > 50 ? 2 : (pm.chronoDistortion > 20 ? 1 : 0));
          const snap = c._hist[Math.max(0, c._hist.length - 1 - lag)] || c._hist[c._hist.length - 1];
          c.telemetryLag = lag;
          c.reportedInfected = snap.infected;
          c.reportedDead = snap.dead;
        }
        // 高畸变消耗稳定度；建成时间锚定站后可逐步安抚公众时感
        if (pm.chronoDistortion > 32) {
          state.authority = CLAMP(state.authority - (pm.chronoDistortion - 32) * 0.011, 0, 100);
        } else if (anchors >= 1 && pm.chronoDistortion <= 15) {
          state.authority = CLAMP(state.authority + 0.15, 0, 100);
        }
      },
      checkVictoryExtra(state) {
        const d = state.pm?.chronoDistortion || 0;
        if (state.authority < 50) return { ok: false, reason: `全局稳定度需 ≥ 50（当前 ${Math.round(state.authority)}）` };
        if (d > 25) return { ok: false, reason: `时序畸变仍过高（${Math.round(d)}% > 25%）` };
        return { ok: true };
      },
      meter(state) {
        const d = Math.round(state.pm?.chronoDistortion || 0);
        return { label: '时序畸变', value: d, unit: '%', sub: `研发节拍 ${((state.pm?.paceFactor || 1) * 100).toFixed(0)}% · 需 ≤ 25%`, danger: d >= 45 };
      },
    },

    N: {
      code: 'N',
      init(state) {
        // 开局即全明牌！直接进入高速终止密钥赛跑
        state.known = true;
        state.pathogenConfirmed = true;
        state.analysisStarted = true;
        state.analysis = 100;
        state.pm = {
          overwrite: 4,
          killSwitch: 0,
          broadcastDone: false,
          hijackedCities: 0,
        };
      },
      modifyCityRates(state, city, rates) {
        // 硬件劫持直接削减医疗容量
        const hijack = city.hijack || 0;
        if (hijack > 0) {
          rates.capacityMult *= Math.max(0.5, 1 - hijack * 0.005);
        }
        return rates;
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const shieldTech = ctx.techVal('naniteShield', 'special');
        const slowTech = ctx.techVal('overwriteSlow', 'special');
        const ksTech = ctx.techVal('killSwitchRate', 'special');

        let hijacked = 0;
        for (const c of alive) {
          const shield = (c.specialLevel || 0) * 24 + shieldTech * 0.6;
          const targetHijack = CLAMP(c.infected * 260 + (c.hub ? 10 : 0) - shield, 0, 90);
          c.hijack = CLAMP((c.hijack || 0) * 0.75 + targetHijack * 0.25, 0, 90);
          if (c.hijack >= 25) hijacked += 1;
        }
        pm.hijackedCities = hijacked;

        // 底层协议覆写倒计时随受染与劫持城数加速（约 55-80 周决生死）
        const avgInf = avgOf(alive, (c) => c.infected);
        const overwriteStep = (1.05 + avgInf * 9.5 + hijacked * 0.12) * Math.max(0.4, 1 - slowTech / 100);
        pm.overwrite = CLAMP(pm.overwrite + overwriteStep, 0, 100);

        // 多城驻守科研实验室 + 密钥节点推进终止密钥
        const staffedLabs = countStaffedLabs(state);
        const nodes = alive.reduce((n, c) => n + (c.specialLevel || 0), 0);
        const ksGain = (staffedLabs * 0.65 + nodes * 0.48 + (state.policies.research ? 0.45 : 0)) * (1 + ksTech / 100);
        if (ksGain > 0) pm.killSwitch = CLAMP(pm.killSwitch + ksGain, 0, 100);

        if (pm.killSwitch >= 100 && !pm.broadcastDone) {
          // 玩家可手动点广播，或在自动模拟/满载下直接触发
          if (!state.interactive || state.flags.autoBroadcastKillSwitch) {
            this.actions.broadcastKillSwitch(state, null, ctx);
          }
        }
      },
      checkDefeatExtra(state) {
        if ((state.pm?.overwrite || 0) >= 100) {
          return { lose: true, reason: '底层协议全域覆写达到 100%：医疗与通信基础设施彻底沦陷' };
        }
        return null;
      },
      checkVictoryOverride(state) {
        if (state.pm?.broadcastDone) {
          return { win: true, reason: '终止密钥全球广播成功：失控纳米群强制进入永久休眠' };
        }
        return null;
      },
      checkVictoryExtra(state) {
        if (!state.pm?.broadcastDone) {
          return { ok: false, reason: '需将终止密钥破译至 100% 并广播休眠指令' };
        }
        return { ok: true };
      },
      actions: {
        broadcastKillSwitch(state, _city, ctx) {
          if ((state.pm?.killSwitch || 0) < 100) return { ok: false, msg: '终止密钥尚未破译至 100%' };
          state.pm.broadcastDone = true;
          for (const c of state.cities) {
            c.recovered = CLAMP((c.recovered || 0) + (c.infected || 0), 0, 1);
            c.infected = 0;
            c.hijack = 0;
          }
          ctx.log('紧急休眠', '终止密钥已向全球广播！所有失控纳米群收到母指令并彻底休眠。');
          return { ok: true, msg: '全球休眠广播完成！' };
        },
      },
      meter(state) {
        const pm = state.pm || {};
        return { label: '协议覆写 / 密钥', value: Math.round(pm.overwrite || 0), unit: '%', sub: `终止密钥 ${Math.round(pm.killSwitch || 0)}% · 劫持 ${pm.hijackedCities || 0} 城`, danger: (pm.overwrite || 0) >= 65 };
      },
    },

    /* ============ 生态位重置 4 型 ============ */

    Bl: {
      code: 'Bl',
      init(state) {
        const hubs = state.cities.filter((c) => c.hub || c.id === state.originCity).slice(0, 3);
        const startCities = hubs.length >= 3 ? hubs : state.cities.slice(0, 3);
        state.pm = {
          photoDisrupt: 0,
          shadowTerritories: 0,
          crimsonNights: 0,
          bloodlords: startCities.map((c, idx) => ({
            id: 'BL-' + (idx + 1),
            name: BLOODLORD_NAMES[idx] || ('高阶始祖-' + (idx + 1)),
            city: c.id,
            exposed: idx === 0 && c.id === state.originCity,
            alive: true,
            hp: 2,
            lastMoveWeek: 0,
          })),
        };
        for (const bl of state.pm.bloodlords) {
          const c = cityById(state, bl.city);
          if (c) c.shadow = Math.max(c.shadow || 0, bl.exposed ? 28 : 18);
        }
      },
      modifyCityRates(state, city, rates) {
        // 血族刻意压低显性死亡率以维持“太平牧场”
        if (!city.crimsonFrenzy) {
          rates.fatalityMult *= 0.42;
          rates.panicMult *= 0.45;
        } else {
          rates.fatalityMult *= 2.4;
          rates.panicMult *= 2.2;
        }
        return rates;
      },
      step(state, ctx) {
        const pm = state.pm;
        const alive = state.cities.filter((c) => !c.destroyed);
        const auditTech = ctx.techVal('shadowAudit', 'special');
        const photoTech = ctx.techVal('photoDisrupt', 'special');
        const suppressTech = ctx.techVal('shadowSuppress', 'special');
        const staffedLabs = countStaffedLabs(state);

        // 光敏代谢阻断剂研发进度（实验室 + Bl-03）
        if (state.pathogenConfirmed) {
          pm.photoDisrupt = CLAMP(pm.photoDisrupt + staffedLabs * 1.4 + photoTech * 0.08, 0, 100);
        }

        // 活跃始祖持续加深所在城市与邻城的暗影渗透
        for (const bl of pm.bloodlords) {
          if (!bl.alive) continue;
          const host = cityById(state, bl.city);
          if (!host || host.destroyed) continue;
          const rate = (2.8 + (host.hub ? 0.9 : 0)) * Math.max(0.35, 1 - suppressTech / 120 - (host.specialLevel || 0) * 0.18);
          host.shadow = CLAMP((host.shadow || 0) + rate, 0, 100);
          host.missingPop = Math.round((host.missingPop || 0) + host.shadow * 18);
          // 定期向高经济未渗透邻城蔓延
          if (state.week % 5 === 0) {
            const neigh = getNeighbors(state, host.id)
              .map((n) => cityById(state, n.id))
              .filter((c) => c && !c.destroyed && (c.shadow || 0) < 60)
              .sort((a, b) => b.economy - a.economy)[0];
            if (neigh) neigh.shadow = CLAMP((neigh.shadow || 0) + 7, 0, 100);
          }
          // Bl-01 L3 自动暴露始祖
          if (ctx.techVal('bloodlordReveal', 'special') > 0 && !bl.exposed) {
            bl.exposed = true;
            host.audited = true;
            ctx.log('血系溯源', `基因谱系图锁定了「${bl.name}」藏身于 ${host.name}！`);
          }
        }

        let shadowCount = 0;
        for (const c of alive) {
          c.shadow = c.shadow || 0;
          if (c.crimsonFrenzy > 0) c.crimsonFrenzy -= 1;
          // 暗影领地判定
          c.shadowTerritory = c.shadow >= 70;
          if (c.shadowTerritory) {
            shadowCount += 1;
            // 暗影领地的财政抽血由 updateAuthorityAndEconomy 统一记账，保证收支明细透明
          }
          // 审计站或高审计科技逐步揭穿
          if ((c.specialLevel || 0) > 0 && c.shadow > 10) {
            c.audited = true;
            c.shadow = CLAMP(c.shadow - (c.specialLevel * 2.4 + (c.clearTeam ? 2.0 : 0)), 0, 100);
          } else if (auditTech >= 45 && c.shadow >= 35) {
            c.audited = true;
          }
          // 牧场伪装：未审计前表面看起来非常太平！
          if (!c.audited && c.shadow > 15 && !c.crimsonFrenzy) {
            c.reportedInfected = c.infected * 0.2;
            c.reportedPanic = Math.min(c.panic, 0.14);
            c.camouflageActive = true;
          } else {
            c.reportedInfected = c.infected;
            c.reportedPanic = c.panic;
            c.camouflageActive = false;
          }
        }
        pm.shadowTerritories = shadowCount;
      },
      actions: {
        // 暗面审计：揭穿表面太平的城市
        auditCity(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 6) return { ok: false, msg: '调度点不足（需 6）' };
          state.resources = Math.max(0, Math.round((state.resources - 6) * 10) / 10);
          city.audited = true;
          city.known = true;
          const bl = (state.pm?.bloodlords || []).find((b) => b.alive && b.city === city.id);
          if (bl) bl.exposed = true;
          if ((city.shadow || 0) >= 20 || bl) {
            // 揭穿精英层渗透引爆舆论震荡
            state.authority = CLAMP(state.authority - 3, 0, 100);
            city.panic = CLAMP(city.panic + 0.1, 0, 1);
            ctx.log('暗面审计', `${city.name} 伪装被掀开！暗影渗透 ${Math.round(city.shadow)}%${bl ? `，锁定始祖「${bl.name}」` : ''}（媒体哗然，稳定度 -3）。`);
            return { ok: true, msg: `揭穿 ${city.name} 暗影渗透${bl ? '并锁定始祖！' : '！'}` };
          }
          ctx.log('暗面审计', `${city.name} 账目与血库核查正常。`);
          return { ok: true, msg: `${city.name} 核查正常` };
        },
        // 破晓围猎：击杀藏身该城的始祖（若未封航/未破防会打草惊蛇触发猩红之夜并逃逸！）
        huntBloodlord(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 14) return { ok: false, msg: '调度点不足（需 14）' };
          const bl = (state.pm?.bloodlords || []).find((b) => b.alive && b.city === city.id);
          if (!bl) {
            state.resources = Math.max(0, Math.round((state.resources - 6) * 10) / 10);
            city.shadow = CLAMP((city.shadow || 0) - 25, 0, 100);
            ctx.log('清查暗网', `${city.name} 未发现始祖，清理了当地血奴节点（渗透 -25%）。`);
            return { ok: true, msg: '清理了当地血奴节点' };
          }
          state.resources = Math.max(0, Math.round((state.resources - 14) * 10) / 10);
          const trapPower = (city.toggles.closeAir ? 45 : 0) + (city.defense || 0) * 18 + ctx.techVal('bloodlordTrap', 'special');
          const weakenPower = (state.pm?.photoDisrupt || 0) + ctx.techVal('photoDisrupt', 'special') * 0.5 + (city.clearTeam ? 25 : 0);

          if (trapPower < 45 || weakenPower < 45) {
            // 打草惊蛇！发动猩红之夜并跨城潜逃
            city.crimsonFrenzy = 3;
            city.panic = CLAMP(city.panic + 0.22, 0, 1);
            const deltaInf = Math.min(city.susceptible || 0, 0.03);
            city.susceptible = CLAMP((city.susceptible || 0) - deltaInf, 0, 1);
            city.infected = CLAMP((city.infected || 0) + deltaInf, 0, 1);
            state.authority = CLAMP(state.authority - 4, 0, 100);
            state.pm.crimsonNights += 1;
            const escapeTarget = state.cities
              .filter((c) => !c.destroyed && c.id !== city.id && !c.toggles.closeAir)
              .sort((a, b) => b.economy - a.economy)[0];
            if (escapeTarget) {
              bl.lastFrom = city.id;
              bl.city = escapeTarget.id;
              bl.exposed = false;
              bl.lastMoveWeek = state.week;
              escapeTarget.shadow = CLAMP((escapeTarget.shadow || 0) + 22, 0, 100);
            }
            ctx.log('猩红之夜', `围猎准备不足（需先断航封锁并研发光敏阻断剂）！「${bl.name}」在 ${city.name} 发动猩红反扑后趁乱潜逃！`);
            return { ok: false, msg: '打草惊蛇！始祖反扑后潜逃（需先断航 + 光敏破防）' };
          }

          // 成功重创/击杀始祖！
          bl.hp -= (weakenPower >= 80 ? 2 : 1);
          city.shadow = CLAMP((city.shadow || 0) - 45, 0, 100);
          if (bl.hp <= 0) {
            bl.alive = false;
            city.shadow = 0;
            city.shadowTerritory = false;
            ctx.log('破晓猎杀', `在封航与光敏阻断掩护下，破晓特遣组成功清除始祖「${bl.name}」！`);
            return { ok: true, msg: `始祖「${bl.name}」已被彻底清除！` };
          }
          ctx.log('重创始祖', `「${bl.name}」受光敏阻断重创（剩余抗性 ${bl.hp}），继续锁死本城即可收网。`);
          return { ok: true, msg: `重创「${bl.name}」，可乘胜追击！` };
        },
      },
      checkDefeatExtra(state) {
        if ((state.pm?.shadowTerritories || 0) >= 9) {
          return { lose: true, reason: '暗影牧场建成：半数以上核心城市静默易主，人类跌落食物链底层' };
        }
        return null;
      },
      checkVictoryOverride(state) {
        if (!state.pathogenConfirmed) return null;
        const aliveBL = (state.pm?.bloodlords || []).filter((b) => b.alive).length;
        const shadows = state.pm?.shadowTerritories || 0;
        if (aliveBL === 0 && shadows === 0) {
          return { win: true, reason: '破晓清剿成功：全部觉醒始祖已被清除，暗影牧场体系彻底瓦解' };
        }
        return null;
      },
      checkVictoryExtra(state) {
        const aliveBL = (state.pm?.bloodlords || []).filter((b) => b.alive).length;
        const shadows = state.pm?.shadowTerritories || 0;
        if (aliveBL > 0) return { ok: false, reason: `仍有 ${aliveBL} 名高阶始祖存活` };
        if (shadows > 0) return { ok: false, reason: `仍有 ${shadows} 座暗影领地未净化` };
        return { ok: true };
      },
      meter(state) {
        const aliveBL = (state.pm?.bloodlords || []).filter((b) => b.alive).length;
        const sh = state.pm?.shadowTerritories || 0;
        return { label: '始祖 / 暗影领地', value: sh, unit: '城', sub: `存活始祖 ${aliveBL} · 光敏破防 ${Math.round(state.pm?.photoDisrupt || 0)}%`, danger: sh >= 5 };
      },
    },

    G: {
      code: 'G',
      init(state) {
        state.pm = { avgOvergrowth: 0, refugeeWaves: 0, blockedCities: 0 };
        const origin = cityById(state, state.originCity);
        if (origin) origin.overgrowth = 18;
      },
      modifyCityRates(state, city, rates) {
        // 绿蚀致死低，但经济和物流窒息严重
        rates.fatalityMult *= 0.45;
        return rates;
      },
      step(state, ctx) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const slowTech = ctx.techVal('overgrowthSlow', 'special');
        const cleanTech = ctx.techVal('overgrowthClean', 'special');
        const refBuf = ctx.techVal('refugeeBuffer', 'special');
        let blocked = 0;

        for (const c of alive) {
          c.overgrowth = c.overgrowth || 0;
          if (c.infected > 0.001 || c.overgrowth >= 15) {
            const grow = (1.6 + c.infected * 18 + (c.climate?.includes('雨林') ? 0.8 : 0)) * Math.max(0.35, 1 - slowTech / 100);
            const trim = (c.specialLevel || 0) * 2.8 + (c.clearTeam ? 1.8 : 0) + cleanTech * 0.08;
            c.overgrowth = CLAMP(c.overgrowth + grow - trim, 0, 100);
          }
          // 绿蚀超过 45% 拖垮经济，超过 75% 封死干线并爆发难民潮
          if (c.overgrowth >= 45) {
            c.economy = CLAMP(c.economy - 0.008, 0.05, 1);
          }
          c.routesBlocked = c.overgrowth >= 75;
          if (c.routesBlocked) {
            blocked += 1;
            if (state.week % 4 === 0) {
              state.pm.refugeeWaves += 1;
              const impact = Math.max(0.25, 1 - refBuf / 100);
              for (const n of getNeighbors(state, c.id)) {
                const peer = cityById(state, n.id);
                if (!peer || peer.destroyed || peer.routesBlocked) continue;
                peer.panic = CLAMP(peer.panic + 0.07 * impact, 0, 1);
                peer.supplyShortage = CLAMP((peer.supplyShortage || 0) + 0.5 * impact, 0, 5);
                peer.overgrowth = CLAMP((peer.overgrowth || 0) + 4 * impact, 0, 100);
              }
              state.authority = CLAMP(state.authority - 1.5 * impact, 0, 100);
              ctx.log('绿蚀难民潮', `${c.name} 交通被植物冠层封死，失居难民涌向周边城市！`);
            }
          }
        }
        state.pm.avgOvergrowth = avgOf(alive, (c) => c.overgrowth || 0);
        state.pm.blockedCities = blocked;
      },
      actions: {
        scorchCity(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 10) return { ok: false, msg: '调度点不足（需 10）' };
          state.resources = Math.max(0, Math.round((state.resources - 10) * 10) / 10);
          city.overgrowth = CLAMP((city.overgrowth || 0) - 38, 0, 100);
          city.routesBlocked = city.overgrowth >= 75;
          city.economy = CLAMP(city.economy - 0.16, 0.05, 1);
          state.authority = CLAMP(state.authority - 3.5, 0, 100);
          ctx.log('焦土焚烧', `对 ${city.name} 实施控火清障：绿蚀度骤降，干线重通，但经济与舆论承受剧烈代价。`);
          return { ok: true, msg: `${city.name} 绿蚀 -38%（经济与稳定受损）` };
        },
        dormancySpray(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.analysis < 80) return { ok: false, msg: '需先完成 80% 以上样本解析以合成休眠剂' };
          if (state.resources < 12) return { ok: false, msg: '调度点不足（需 12）' };
          state.resources = Math.max(0, Math.round((state.resources - 12) * 10) / 10);
          city.overgrowth = CLAMP((city.overgrowth || 0) - 28, 0, 100);
          const cutInf = (city.infected || 0) * 0.3;
          city.infected = CLAMP((city.infected || 0) - cutInf, 0, 1);
          city.recovered = CLAMP((city.recovered || 0) + cutInf, 0, 1);
          city.routesBlocked = city.overgrowth >= 75;
          ctx.log('定向休眠', `在 ${city.name} 播撒植物休眠剂，无损压制绿蚀冠层。`);
          return { ok: true, msg: `${city.name} 绿蚀 -28%（无经济反噬）` };
        },
      },
      checkVictoryExtra(state) {
        const avg = state.pm?.avgOvergrowth || 0;
        if (state.analysis < 100) return { ok: false, reason: '样本解析需达 100%' };
        if (avg > 22) return { ok: false, reason: `平均绿蚀置换度过高（${avg.toFixed(1)}% > 22%）` };
        return { ok: true };
      },
      meter(state) {
        const avg = Math.round(state.pm?.avgOvergrowth || 0);
        return { label: '平均绿蚀度', value: avg, unit: '%', sub: `干线封死 ${state.pm?.blockedCities || 0} 城 · 需 ≤ 22%`, danger: avg >= 38 };
      },
    },

    R1: {
      code: 'R1',
      init(state) {
        state.pm = { avgGap: 0, raids: 0, primateAwakened: 22 };
        const origin = cityById(state, state.originCity);
        if (origin) origin.primateColony = 28;
        const neighIds = new Set(getNeighbors(state, state.originCity).filter((n) => n.mode === 'land').map((n) => n.id));
        for (const c of state.cities || []) {
          if (c.id === state.originCity) continue;
          if (neighIds.has(c.id)) c.primateColony = 14;
          else if (!c.island) c.primateColony = 6;
        }
      },
      step(state, ctx) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const detBonus = ctx.techVal('detectRate', 'detect') * 0.04;
        for (const c of alive) {
          c.primateColony = c.primateColony || 0;
          if (c.primateColony > 0 || c.infected > 0.002) {
            const grow = 1.25 + (state.pathogenConfirmed ? 0.55 : 0.15) + (c.infected > 0.01 ? 0.6 : 0);
            const trim = (c.specialLevel || 0) * 3.8 + (c.clearTeam ? 3.2 : 0) + (c.defense || 0) * 1.4
              + (c.vaccinated > 0.7 ? 1.0 : 0) + (c.toggles.alert ? 0.8 : 0) + detBonus;
            c.primateColony = CLAMP(c.primateColony + grow - trim, 0, 100);
          }
          if ((c.infected > 0.015 || c.primateColony >= 35) && (c.defense || 0) === 0 && (c.specialLevel || 0) === 0) {
            c.testingGap = CLAMP((c.testingGap || 0) + 0.16, 0, 5);
          } else if ((c.specialLevel || 0) > 0 || c.toggles.alert || c.clearTeam) {
            c.testingGap = CLAMP((c.testingGap || 0) - 0.25, 0, 5);
          }
        }
        // 非人觉醒猿群独立扩散与跨物种回溢（哪怕人类病例归零，野生栖息地依然存在外溢风险）
        if (state.week % 4 === 0 && state.pathogenConfirmed) {
          for (const c of alive) {
            if ((c.primateColony || 0) >= 32) {
              const peer = getNeighbors(state, c.id)
                .filter((n) => n.mode === 'land')
                .map((n) => cityById(state, n.id))
                .find((x) => x && !x.destroyed && (x.primateColony || 0) < 40);
              if (peer) peer.primateColony = CLAMP((peer.primateColony || 0) + 5, 0, 100);
              if ((c.defense || 0) === 0 && (c.specialLevel || 0) === 0) {
                const S = Math.max(0, 1 - c.infected - c.recovered - c.dead);
                c.infected += Math.min(S, 0.003);
              }
            }
          }
        }
        state.pm.avgGap = avgOf(alive, (c) => c.testingGap || 0);
        state.pm.primateAwakened = avgOf(alive, (c) => c.primateColony || 0);
      },
      actions: {
        containHabitat(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (state.resources < 10) return { ok: false, msg: '调度点不足（需 10）' };
          state.resources = Math.max(0, Math.round((state.resources - 10) * 10) / 10);
          city.primateColony = CLAMP((city.primateColony || 0) - 36, 0, 100);
          city.testingGap = CLAMP((city.testingGap || 0) - 1.2, 0, 5);
          const alive = state.cities.filter((c) => !c.destroyed);
          state.pm.primateAwakened = avgOf(alive, (c) => c.primateColony || 0);
          state.pm.avgGap = avgOf(alive, (c) => c.testingGap || 0);
          ctx.log('栖息地清控', `对 ${city.name} 周边灵长栖息区实施隔离管控（觉醒种群 ${Math.round(city.primateColony)}%）。`);
          return { ok: true, msg: `${city.name} 觉醒猿群 -36%` };
        },
      },
      checkVictoryExtra(state) {
        const gap = state.pm?.avgGap || 0;
        const aw = state.pm?.primateAwakened || 0;
        if (state.analysis < 80) return { ok: false, reason: `样本解析需达 80%（当前 ${Math.round(state.analysis || 0)}%）` };
        if (gap > 1.0) return { ok: false, reason: `检测盲区偏高（${gap.toFixed(1)} > 1.0）` };
        if (aw > 10) return { ok: false, reason: `野生觉醒灵长种群过高（${Math.round(aw)}% > 10%），需压制或外交划界` };
        return { ok: true };
      },
      meter(state) {
        const aw = Math.round(state.pm?.primateAwakened || 0);
        const gap = Number((state.pm?.avgGap || 0).toFixed(1));
        return { label: '觉醒灵长种群', value: aw, unit: '%', sub: `检测盲区 ${gap} 级 · 需 ≤ 10% 或外交划界`, danger: aw >= 32 || gap >= 2.0 };
      },
    },

    R2: {
      code: 'R2',
      init(state) {
        state.pm = { avgShortage: 0, coastalPressure: 0, marineAwakened: 24 };
        for (const c of state.cities || []) {
          if (!c.coastal) continue;
          c.marinePod = c.id === state.originCity ? 34 : (c.hub ? 20 : 12);
        }
      },
      step(state, ctx) {
        const alive = state.cities.filter((c) => !c.destroyed);
        const coastal = alive.filter((c) => c.coastal);
        const portTech = ctx.techVal('portControl', 'contain') * 0.05;
        let pressure = 0;
        for (const c of coastal) {
          c.marinePod = c.marinePod || 0;
          const grow = 1.4 + (state.pathogenConfirmed ? 0.55 : 0.2) + (c.infected > 0.005 ? 0.5 : 0);
          const trim = (c.specialLevel || 0) * 4.0 + (c.clearTeam ? 3.4 : 0) + (c.defense || 0) * 1.5
            + (c.toggles.closeSea ? 1.0 : 0) + portTech;
          c.marinePod = CLAMP(c.marinePod + grow - trim, 0, 100);

          if (state.pathogenConfirmed && (c.infected > 0.004 || c.marinePod >= 28 || state.week % 5 === 0)) {
            const shield = (c.specialLevel || 0) * 0.35 + (c.defense || 0) * 0.2;
            const add = Math.max(0, 0.28 - shield);
            if (add > 0) c.supplyShortage = CLAMP((c.supplyShortage || 0) + add, 0, 5);
            pressure += c.supplyShortage || 0;
          }
          if ((c.specialLevel || 0) >= 2 || state.policies.aid) {
            c.supplyShortage = CLAMP((c.supplyShortage || 0) - 0.22, 0, 5);
          }
        }
        // 海洋鲸群独立跨海集结并从沿岸向人类港口回溢
        if (state.week % 4 === 0 && state.pathogenConfirmed) {
          for (const c of coastal) {
            if ((c.marinePod || 0) >= 30 && (c.specialLevel || 0) === 0 && (c.defense || 0) === 0) {
              const S = Math.max(0, 1 - c.infected - c.recovered - c.dead);
              c.infected += Math.min(S, 0.0035);
            }
          }
        }
        state.pm.avgShortage = avgOf(alive, (c) => c.supplyShortage || 0);
        state.pm.coastalPressure = coastal.length ? pressure / coastal.length : 0;
        state.pm.marineAwakened = avgOf(coastal, (c) => c.marinePod || 0);
      },
      actions: {
        sonarDisperse(state, city, ctx) {
          if (!city || city.destroyed || city.lost) return { ok: false, msg: '无效城市' };
          if (!city.coastal) return { ok: false, msg: '仅沿海港口城市可执行声学驱离' };
          if (state.resources < 10) return { ok: false, msg: '调度点不足（需 10）' };
          state.resources = Math.max(0, Math.round((state.resources - 10) * 10) / 10);
          city.marinePod = CLAMP((city.marinePod || 0) - 38, 0, 100);
          city.supplyShortage = CLAMP((city.supplyShortage || 0) - 1.2, 0, 5);
          const alive = state.cities.filter((c) => !c.destroyed);
          const coastal = alive.filter((c) => c.coastal);
          state.pm.marineAwakened = avgOf(coastal, (c) => c.marinePod || 0);
          state.pm.avgShortage = avgOf(alive, (c) => c.supplyShortage || 0);
          ctx.log('声学驱离', `在 ${city.name} 外海启动声呐驱离阵列，沿岸鲸群活跃度降至 ${Math.round(city.marinePod)}% 。`);
          return { ok: true, msg: `${city.name} 沿岸鲸群 -38%` };
        },
      },
      checkVictoryExtra(state) {
        const sh = state.pm?.avgShortage || 0;
        const ma = state.pm?.marineAwakened || 0;
        if (state.analysis < 80) return { ok: false, reason: `样本解析需达 80%（当前 ${Math.round(state.analysis || 0)}%）` };
        if (sh > 1.2) return { ok: false, reason: `海运物资短缺偏高（${sh.toFixed(1)} > 1.2）` };
        if (ma > 10) return { ok: false, reason: `海洋觉醒鲸群依然活跃（${Math.round(ma)}% > 10%），需声学驱离或潮汐议和` };
        return { ok: true };
      },
      meter(state) {
        const ma = Math.round(state.pm?.marineAwakened || 0);
        const sh = Number((state.pm?.avgShortage || 0).toFixed(1));
        return { label: '海洋觉醒鲸群', value: ma, unit: '%', sub: `海运短缺 ${sh} 级 · 需 ≤ 10% 或潮汐议和`, danger: ma >= 34 || sh >= 2.2 };
      },
    },
  };

  function get(code) {
    return DRIVERS[code] || DRIVERS.V;
  }

  const api = { DRIVERS, get };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HeijinPlagues = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
