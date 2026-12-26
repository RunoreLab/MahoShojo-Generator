/* 魔法少女日麻回放 · 回放播放器运行时（移动端自适应 + 四人牌桌） */
(function () {
  'use strict';

  var WIND_ORDER = ['东', '南', '西', '北'];
  var SUIT_ORDER = { '万': 1, '筒': 2, '索': 3, '东': 4, '南': 5, '西': 6, '北': 7, '白': 8, '发': 9, '中': 10 };

  var state = {
    match: null,
    isDemo: false,
    frames: [],
    stepIndex: 0,
    playing: false,
    playTimer: null,
    hudTimer: null,
    hudVisible: true,
    perspectiveIndex: 0,
    revealAllHands: false,
    muteLive: false,
    leftIsNext: true, // 默认：左侧为下家(+1)，右侧为上家(+3)；可在右上角设置切换
    speed: '1'
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function tileSortKey(tile) {
    var norm = window.RiichiTiles.normalizeTile(tile);
    var aka = norm.indexOf('赤') === 0;
    var clean = aka ? norm.slice(1) : norm;
    var m = /^([1-9])([万筒索])$/.exec(clean);
    if (m) {
      return SUIT_ORDER[m[2]] * 100 + parseInt(m[1], 10) * 2 + (aka ? 0.5 : 0);
    }
    return (SUIT_ORDER[clean] || 99) * 100;
  }

  function sortTiles(list) {
    return list.slice().sort(function (a, b) {
      return tileSortKey(a) - tileSortKey(b);
    });
  }

  function removeOneTile(list, target) {
    var normTarget = window.RiichiTiles.normalizeTile(target);
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (window.RiichiTiles.normalizeTile(list[i]) === normTarget) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) {
      list.splice(idx, 1);
      return true;
    }
    return false;
  }

  function stripTrailer(rawText) {
    return String(rawText || '')
      .replace(/<!--\s*MAHOSHOJO_[A-Z_]*META[\s\S]*?-->\s*$/i, '')
      .trim();
  }

  function normalizeMatch(raw) {
    var d = raw && typeof raw === 'object' ? clone(raw) : {};
    if (!d.meta || typeof d.meta !== 'object') d.meta = {};
    if (!d.meta.roundLabel) d.meta.roundLabel = '东1局';
    if (!d.meta.roundWind) d.meta.roundWind = '东';
    if (typeof d.meta.honba !== 'number') d.meta.honba = 0;
    if (typeof d.meta.remainingTiles !== 'number') d.meta.remainingTiles = 70;
    if (typeof d.meta.riichiSticks !== 'number') d.meta.riichiSticks = 0;
    if (!Array.isArray(d.meta.doraIndicators)) d.meta.doraIndicators = ['1万'];
    if (!Array.isArray(d.meta.uraDoraIndicators)) d.meta.uraDoraIndicators = [];

    var players = Array.isArray(d.players) ? d.players.slice(0, 4) : [];
    for (var i = 0; i < players.length; i++) {
      var p = players[i] || {};
      p.seat = WIND_ORDER.indexOf(p.seat) >= 0 ? p.seat : WIND_ORDER[i];
      p.name = String(p.name || ('雀士' + (i + 1)));
      p.scoreBefore = typeof p.scoreBefore === 'number' ? p.scoreBefore : 25000;
      p.scoreAfter = typeof p.scoreAfter === 'number' ? p.scoreAfter : p.scoreBefore;
      p.initialHand = Array.isArray(p.initialHand) ? p.initialHand.slice() : [];
      p.isBuiltinBot = p.source === 'builtin';
      players[i] = p;
    }
    if (players.length !== WIND_ORDER.length || new Set(players.map(function (p) { return p.seat; })).size !== WIND_ORDER.length) {
      throw new Error('回放需要东、南、西、北四个不同座位。');
    }
    d.players = players;
    d.spectators = Array.isArray(d.spectators) ? d.spectators : [];
    d.events = Array.isArray(d.events) ? d.events : [];
    if (!d.result || typeof d.result !== 'object') {
      d.result = { outcome: '流局', winners: [], summaryText: '对局结束', isFinalMatchOver: false };
    }
    return d;
  }

  function describeEvent(name, ev, tile) {
    var turnTag = ev.turn ? ('[第' + ev.turn + '巡] ') : '';
    var map = {
      draw: '摸入 ' + tile,
      discard: '打出 ' + tile,
      riichi: '立直宣言 · 切 ' + tile,
      chi: '吃 ' + tile,
      pon: '碰 ' + tile,
      kan: '杠 ' + tile,
      tsumo: '自摸和牌 ' + tile,
      ron: '荣和 ' + tile,
      draw_game: '荒牌流局'
    };
    return turnTag + name + ' · ' + (map[ev.type] || ev.type);
  }

  function buildFrames(match) {
    var baseSeats = {};
    match.players.forEach(function (p) {
      baseSeats[p.seat] = {
        seat: p.seat,
        name: p.name,
        isBuiltinBot: Boolean(p.isBuiltinBot),
        score: p.scoreBefore,
        hand: sortTiles(p.initialHand),
        drawnTile: null,
        melds: [],
        river: [],
        riichi: false,
        tenpai: [],
        mood: p.moodAfter || '平稳',
        hesitatingTiles: [],
        speech: '',
        actionDesc: '',
        thinkingMs: 0,
        revealed: false
      };
    });

    var currentHub = {
      roundLabel: match.meta.roundLabel,
      roundWind: match.meta.roundWind,
      honba: match.meta.honba || 0,
      remainingTiles: match.meta.remainingTiles,
      riichiSticks: match.meta.riichiSticks,
      doraIndicators: match.meta.doraIndicators.slice(),
      turn: 0,
      activeSeat: '东',
      banner: '配牌完成',
      spectatorComment: null
    };

    var frames = [{
      seats: clone(baseSeats),
      hub: clone(currentHub),
      moveText: '开局配牌完成 · 由东家开始',
      actorName: match.players[0] ? match.players[0].name : '东家',
      actorSeat: '东',
      speech: '',
      actionDesc: '等待点击播放或步进查看回放',
      thinkingMs: 0,
      hesitatingTiles: [],
      spectatorComment: null
    }];

    var seats = clone(baseSeats);
    var hub = clone(currentHub);

    match.events.forEach(function (ev, idx) {
      if (!ev || typeof ev !== 'object') return;
      Object.keys(seats).forEach(function (k) {
        seats[k].hesitatingTiles = [];
        seats[k].speech = '';
        seats[k].actionDesc = '';
        seats[k].thinkingMs = 0;
      });
      hub.banner = '';
      hub.spectatorComment = null;

      var type = String(ev.type || 'discard');
      var seatKey = WIND_ORDER.indexOf(ev.seat) >= 0 ? ev.seat : '东';
      var actor = seats[seatKey];
      if (!actor) return;

      if (typeof ev.turn === 'number' && ev.turn > 0) hub.turn = ev.turn;
      hub.activeSeat = seatKey;

      actor.thinkingMs = typeof ev.thinkingMs === 'number' ? ev.thinkingMs : 0;
      actor.hesitatingTiles = Array.isArray(ev.hesitatingTiles) ? ev.hesitatingTiles.slice() : [];
      actor.speech = ev.speech ? String(ev.speech) : '';
      actor.actionDesc = ev.actionDesc ? String(ev.actionDesc) : '';

      if (ev.spectatorComment && typeof ev.spectatorComment === 'object') {
        hub.spectatorComment = ev.spectatorComment;
      }

      var tile = ev.tile ? String(ev.tile) : '';

      if (type === 'draw') {
        if (actor.drawnTile) {
          actor.hand = sortTiles(actor.hand.concat([actor.drawnTile]));
        }
        actor.drawnTile = tile || null;
        if (hub.remainingTiles > 0) hub.remainingTiles -= 1;
      } else if (type === 'discard') {
        if (actor.drawnTile && window.RiichiTiles.normalizeTile(actor.drawnTile) === window.RiichiTiles.normalizeTile(tile)) {
          actor.drawnTile = null;
        } else {
          if (actor.drawnTile) {
            actor.hand.push(actor.drawnTile);
            actor.drawnTile = null;
          }
          removeOneTile(actor.hand, tile);
          actor.hand = sortTiles(actor.hand);
        }
        actor.river.push({ tile: tile, riichi: false, called: false });
      } else if (type === 'riichi') {
        actor.riichi = true;
        actor.score -= 1000;
        hub.riichiSticks += 1;
        hub.banner = actor.name + ' 立直！';
        if (tile) {
          if (actor.drawnTile && window.RiichiTiles.normalizeTile(actor.drawnTile) === window.RiichiTiles.normalizeTile(tile)) {
            actor.drawnTile = null;
          } else {
            if (actor.drawnTile) {
              actor.hand.push(actor.drawnTile);
              actor.drawnTile = null;
            }
            removeOneTile(actor.hand, tile);
            actor.hand = sortTiles(actor.hand);
          }
          actor.river.push({ tile: tile, riichi: true, called: false });
        }
      } else if (type === 'chi' || type === 'pon' || type === 'kan') {
        if (actor.drawnTile) {
          actor.hand.push(actor.drawnTile);
          actor.drawnTile = null;
        }
        var meldTiles = Array.isArray(ev.meldTiles) ? ev.meldTiles.slice() : (tile ? [tile] : []);
        var fromSeat = WIND_ORDER.indexOf(ev.fromSeat) >= 0 ? ev.fromSeat : null;
        var removedFromTarget = false;
        if (fromSeat && seats[fromSeat] && seats[fromSeat].river.length > 0 && tile) {
          var targetRiver = seats[fromSeat].river;
          for (var r = targetRiver.length - 1; r >= 0; r--) {
            if (!targetRiver[r].called && window.RiichiTiles.normalizeTile(targetRiver[r].tile) === window.RiichiTiles.normalizeTile(tile)) {
              targetRiver[r].called = true;
              removedFromTarget = true;
              break;
            }
          }
        }
        var skipCalledOnce = removedFromTarget && Boolean(tile);
        meldTiles.forEach(function (mt) {
          if (skipCalledOnce && window.RiichiTiles.normalizeTile(mt) === window.RiichiTiles.normalizeTile(tile)) {
            skipCalledOnce = false;
            return;
          }
          removeOneTile(actor.hand, mt);
        });
        actor.hand = sortTiles(actor.hand);
        actor.melds.push({
          type: type,
          tiles: meldTiles,
          calledTile: tile,
          fromSeat: fromSeat
        });
        if (ev.newDoraIndicator) {
          hub.doraIndicators.push(ev.newDoraIndicator);
        }
        var callLabel = type === 'chi' ? '吃' : (type === 'pon' ? '碰' : '杠');
        hub.banner = actor.name + ' ' + callLabel + '！';
      } else if (type === 'tsumo' || type === 'ron') {
        actor.revealed = true;
        if (type === 'tsumo' && tile && !actor.drawnTile) {
          actor.drawnTile = tile;
        }
        hub.riichiSticks = 0;
        hub.banner = actor.name + (type === 'tsumo' ? ' 自摸！' : ' 荣和！');
      } else if (type === 'draw_game') {
        Object.keys(seats).forEach(function (k) {
          seats[k].revealed = true;
        });
        hub.banner = '荒牌流局';
      }

      if (idx === match.events.length - 1) {
        match.players.forEach(function (p) {
          if (seats[p.seat]) {
            seats[p.seat].score = p.scoreAfter;
            seats[p.seat].revealed = true;
          }
        });
      }

      frames.push({
        seats: clone(seats),
        hub: clone(hub),
        moveText: describeEvent(actor.name, ev, tile),
        actorName: actor.name,
        actorSeat: seatKey,
        speech: actor.speech,
        actionDesc: actor.actionDesc,
        thinkingMs: actor.thinkingMs,
        hesitatingTiles: actor.hesitatingTiles.slice(),
        spectatorComment: hub.spectatorComment
      });
    });

    return frames;
  }

  function renderTileNode(tile, opts) {
    opts = opts || {};
    var cls = ['tile-slot'];
    if (opts.drawn) cls.push('tile-slot--drawn');
    if (opts.sideways) cls.push('tile-slot--sideways');
    if (opts.hesitate) cls.push('tile-slot--hesitate');
    if (opts.called) cls.push('tile-slot--called');

    return '<span class="' + cls.join(' ') + '">' +
      window.RiichiTiles.renderTileSvg(tile, { faceDown: Boolean(opts.faceDown) }) +
      '</span>';
  }

  function renderSeatZone(zoneId, plateId, riverId, edgeId, seatData, isBottom, isActive, muteLive, revealAll) {
    var zoneEl = $(zoneId);
    var plateEl = $(plateId);
    var riverEl = $(riverId);
    var edgeEl = $(edgeId);
    if (!zoneEl || !plateEl || !riverEl || !edgeEl || !seatData) return;

    // 1. 名牌
    plateEl.classList.toggle('is-active', Boolean(isActive));
    var windCls = seatData.seat === '东' ? 'nameplate__wind nameplate__wind--east' : 'nameplate__wind';
    var plateTags = '';
    if (seatData.riichi) plateTags += '<span class="nameplate__tag">立</span>';
    if (seatData.isBuiltinBot) plateTags += '<span class="nameplate__tag nameplate__tag--bot">补</span>';
    if (!muteLive && seatData.thinkingMs > 0 && isActive) {
      plateTags += '<span class="nameplate__tag nameplate__tag--think">' + (seatData.thinkingMs / 1000).toFixed(1) + 's</span>';
    }
    plateEl.innerHTML =
      '<span class="' + windCls + '">' + esc(seatData.seat) + '</span>' +
      '<span class="nameplate__name" title="' + esc(seatData.name) + '">' + esc(seatData.name) + '</span>' +
      plateTags;

    // 2. 中央计分盘边条
    edgeEl.classList.toggle('is-active', Boolean(isActive));
    edgeEl.innerHTML =
      '<span class="hub-edge__w' + (seatData.seat === '东' ? ' hub-edge__w--east' : '') + '">' + esc(seatData.seat) + '</span>' +
      '<span class="hub-edge__s">' + esc(seatData.score) + '</span>';

    // 3. 手牌 + 右侧副露区（所有方向共用同一条局部手牌带，通过旋转保证每个方向右侧都是副露区）
    var hideHand = !isBottom && !revealAll && !seatData.revealed;
    var hesitates = (!muteLive && Array.isArray(seatData.hesitatingTiles)) ? seatData.hesitatingTiles.map(window.RiichiTiles.normalizeTile) : [];

    var handHtml = seatData.hand.map(function (t) {
      var isHes = !hideHand && hesitates.indexOf(window.RiichiTiles.normalizeTile(t)) >= 0;
      return renderTileNode(t, { faceDown: hideHand, hesitate: isHes });
    }).join('');

    if (seatData.drawnTile) {
      var drawnHes = !hideHand && hesitates.indexOf(window.RiichiTiles.normalizeTile(seatData.drawnTile)) >= 0;
      handHtml += renderTileNode(seatData.drawnTile, { drawn: true, faceDown: hideHand, hesitate: drawnHes });
    }

    var meldsHtml = '';
    if (seatData.melds.length > 0) {
      meldsHtml = '<div class="meld-groups">' + seatData.melds.map(function (m) {
        return '<div class="meld-group">' + m.tiles.map(function (mt, idx) {
          var isSide = m.calledTile && window.RiichiTiles.normalizeTile(mt) === window.RiichiTiles.normalizeTile(m.calledTile) && idx === 0;
          return renderTileNode(mt, { sideways: isSide });
        }).join('') + '</div>';
      }).join('') + '</div>';
    }

    zoneEl.innerHTML =
      '<div class="seat-strip">' +
        '<div class="hand-tiles">' + handHtml + '</div>' +
        meldsHtml +
      '</div>';

    // 4. 牌河（中心朝向各个方位）
    riverEl.innerHTML = seatData.river.map(function (r) {
      return renderTileNode(r.tile, { sideways: r.riichi, called: r.called });
    }).join('');
  }

  function renderFrame() {
    if (!state.match || state.frames.length === 0) return;
    var frame = state.frames[state.stepIndex];
    var hub = frame.hub;
    var muteLive = state.muteLive;
    var revealAll = state.revealAllHands;

    // 席位映射：默认按用户要求「左侧为下家(+1)、右侧为上家(+3)、上方为对家(+2)」，也可在设置中反转左右席位
    var leftOffset = state.leftIsNext ? 1 : 3;
    var rightOffset = state.leftIsNext ? 3 : 1;

    var bottomSeat = WIND_ORDER[state.perspectiveIndex % 4];
    var leftSeat = WIND_ORDER[(state.perspectiveIndex + leftOffset) % 4];
    var topSeat = WIND_ORDER[(state.perspectiveIndex + 2) % 4];
    var rightSeat = WIND_ORDER[(state.perspectiveIndex + rightOffset) % 4];

    renderSeatZone('seatBottom', 'plateBottom', 'riverBottom', 'hubEdgeBottom', frame.seats[bottomSeat], true, hub.activeSeat === bottomSeat, muteLive, revealAll);
    renderSeatZone('seatLeft', 'plateLeft', 'riverLeft', 'hubEdgeLeft', frame.seats[leftSeat], false, hub.activeSeat === leftSeat, muteLive, revealAll);
    renderSeatZone('seatTop', 'plateTop', 'riverTop', 'hubEdgeTop', frame.seats[topSeat], false, hub.activeSeat === topSeat, muteLive, revealAll);
    renderSeatZone('seatRight', 'plateRight', 'riverRight', 'hubEdgeRight', frame.seats[rightSeat], false, hub.activeSeat === rightSeat, muteLive, revealAll);

    // 左上角宝牌区（固定 5 格，未翻开显示牌背）
    var doraHtml = '';
    for (var i = 0; i < 5; i++) {
      if (i < hub.doraIndicators.length) {
        doraHtml += renderTileNode(hub.doraIndicators[i], { faceDown: false });
      } else {
        doraHtml += renderTileNode('', { faceDown: true });
      }
    }
    $('hudDoraTiles').innerHTML = doraHtml;
    $('hudRiichi').textContent = String(hub.riichiSticks);
    $('hudHonba').textContent = String(hub.honba || 0);
    $('hubRound').textContent = hub.roundLabel;
    $('hubRemaining').textContent = String(hub.remainingTiles);

    var bannerEl = $('actionBanner');
    if (hub.banner) {
      bannerEl.textContent = hub.banner;
      bannerEl.hidden = false;
    } else {
      bannerEl.hidden = true;
    }

    // 下方字幕（附带发起者 + 当前语言与行为）
    var subEl = $('subtitleBar');
    if (muteLive) {
      subEl.hidden = true;
    } else {
      var parts = [];
      if (frame.speech) parts.push('「' + esc(frame.speech) + '」');
      if (frame.actionDesc) parts.push('<span class="subtitle-bar__action">' + esc(frame.actionDesc) + '</span>');
      var actor = frame.seats[frame.actorSeat];
      var canShowHes = frame.hesitatingTiles.length > 0 && (frame.actorSeat === bottomSeat || revealAll || (actor && actor.revealed));
      if (canShowHes) {
        parts.push('<span class="subtitle-bar__action">犹豫：' + esc(frame.hesitatingTiles.join('/')) + '</span>');
      }

      var hasMain = parts.length > 0;
      var hasSpec = Boolean(frame.spectatorComment && frame.spectatorComment.text);
      if (hasMain || hasSpec) {
        var html = '';
        if (hasMain) {
          html += '<div><span class="subtitle-bar__actor">[' + esc(frame.actorSeat + '·' + frame.actorName) + ']</span>' +
            parts.join(' ') +
            (frame.thinkingMs > 0 ? '<span class="subtitle-bar__think">(' + (frame.thinkingMs / 1000).toFixed(1) + 's)</span>' : '') +
            '</div>';
        }
        if (hasSpec) {
          html += '<div class="subtitle-bar__spec">观战 · ' + esc(frame.spectatorComment.name || '观众') + '：「' + esc(frame.spectatorComment.text) + '」</div>';
        }
        subEl.innerHTML = html;
        subEl.hidden = false;
      } else {
        subEl.hidden = true;
      }
    }

    // 进度条
    var totalSteps = state.frames.length - 1;
    $('progressRange').max = String(totalSteps);
    $('progressRange').value = String(state.stepIndex);
    var curDelayHint = '';
    if (state.playing && state.speed !== 'instant' && !muteLive) {
      var staySec = (nextDelayMs() / 1000).toFixed(1);
      curDelayHint = ' · 停留' + staySec + 's';
    }
    $('progressText').textContent = state.stepIndex + ' / ' + totalSteps + ' · 第' + hub.turn + '巡' + curDelayHint;

    // 高亮左右抽屉当前步
    syncDrawerHighlight('moveLogList');
    syncDrawerHighlight('speechLogList');
  }

  function syncDrawerHighlight(listId) {
    var list = $(listId);
    if (!list) return;
    var items = list.children;
    for (var i = 0; i < items.length; i++) {
      var step = parseInt(items[i].getAttribute('data-step'), 10);
      items[i].classList.toggle('is-current', step === state.stepIndex);
    }
  }

  function renderStaticMeta() {
    var match = state.match;
    $('hudRoomLabel').textContent = (state.isDemo ? '[演示] ' : '') + match.meta.roundLabel + ' · ' + match.meta.roundWind + '风场';

    var badges = [];
    var bots = match.players.filter(function (p) { return p.isBuiltinBot; });
    if (bots.length > 0) {
      badges.push('<span class="mini-badge">补位：' + bots.map(function (b) { return esc(b.name); }).join('、') + '</span>');
    }
    if (match.result && match.result.isFinalMatchOver && match.result.finalWinner) {
      badges.push('<span class="mini-badge mini-badge--win">完结·胜者：' + esc(match.result.finalWinner) + '</span>');
    }
    $('hudBadges').innerHTML = badges.join('');

    if (match.spectators.length > 0) {
      $('hudSpectators').textContent = '观战 ' + match.spectators.length + ' 人：' + match.spectators.map(function (s) { return s.name; }).join('、');
      $('hudSpectators').hidden = false;
    } else {
      $('hudSpectators').hidden = true;
    }

    var sel = $('selectPerspective');
    sel.innerHTML = match.players.map(function (p, idx) {
      return '<option value="' + idx + '">' + esc(p.seat + '家 · ' + p.name) + '</option>';
    }).join('');
    sel.value = String(state.perspectiveIndex);

    // 右侧抽屉：历史出牌操作
    $('moveLogList').innerHTML = state.frames.map(function (f, idx) {
      return '<li class="log-item" data-step="' + idx + '">' + esc(f.moveText) + '</li>';
    }).join('');

    // 左侧抽屉：历史行为语言
    var speechRows = [];
    state.frames.forEach(function (f, idx) {
      if (!f.speech && !f.actionDesc && !f.spectatorComment && f.thinkingMs <= 0) return;
      var think = f.thinkingMs > 0 ? (' · 思考 ' + (f.thinkingMs / 1000).toFixed(1) + 's') : '';
      speechRows.push(
        '<li class="log-item" data-step="' + idx + '">' +
          '<div class="log-item__meta">[' + esc(f.actorSeat + '·' + f.actorName) + ']' + esc(think) + '</div>' +
          (f.actionDesc ? '<div>' + esc(f.actionDesc) + '</div>' : '') +
          (f.speech ? '<div class="log-item__speech">「' + esc(f.speech) + '」</div>' : '') +
          (f.spectatorComment ? '<div class="log-item__spec">观战(' + esc(f.spectatorComment.name) + ')：「' + esc(f.spectatorComment.text) + '」</div>' : '') +
        '</li>'
      );
    });
    $('speechLogList').innerHTML = speechRows.length > 0
      ? speechRows.join('')
      : '<li class="log-item">暂无行为与语言记录</li>';
  }

  function openSummaryModal() {
    if (!state.match) return;
    var match = state.match;
    var res = match.result || {};
    var winnersHtml = Array.isArray(res.winners) && res.winners.length > 0
      ? res.winners.map(function (w) {
          var yaku = Array.isArray(w.yaku) ? w.yaku.join('·') : '—';
          return '<div class="summary-card">' +
            '<div class="summary-card__head"><span>和牌：' + esc(w.name) + '（' + esc(w.type || '') + '）</span><span>' + esc(w.han || 0) + '番 · +' + esc(w.points || 0) + '</span></div>' +
            '<div class="summary-card__line">牌型：' + esc(yaku) + (w.loser ? (' ｜ 放铳：' + esc(w.loser)) : '') + '</div>' +
            '<div class="summary-card__line">' + esc(res.summaryText || '') + '</div>' +
          '</div>';
        }).join('')
      : '<div class="summary-card"><div class="summary-card__head"><span>结果：' + esc(res.outcome || '流局') + '</span></div><div class="summary-card__line">' + esc(res.summaryText || '') + '</div></div>';

    var playersHtml = match.players.map(function (p) {
      var delta = p.scoreAfter - p.scoreBefore;
      var deltaStr = (delta >= 0 ? '+' : '') + delta;
      var impactPreview = p.impactText || (p.isWinner ? ('胡牌-' + (p.yakuSummary || '立直') + '-' + (p.hanCount || 1) + '番') : '未胡牌');
      if (res.isFinalMatchOver && res.finalWinner && impactPreview.indexOf('本场完结') === -1) {
        impactPreview += '｜【本场完结·最终胜者：' + res.finalWinner + '】';
      }
      return '<div class="summary-card">' +
        '<div class="summary-card__head"><span>' + esc(p.seat + ' · ' + p.name) + '</span><span>' + esc(p.scoreAfter) + ' (' + deltaStr + ')</span></div>' +
        '<div class="summary-card__line">历战：' + esc(impactPreview) + '</div>' +
        '<div class="summary-card__line">状态：场次:' + esc(match.meta.roundLabel) + ' | 分数:' + esc(p.scoreAfter) + ' | 心态:' + esc(p.moodAfter || '平稳') + '</div>' +
      '</div>';
    }).join('');

    $('modalTitle').textContent = '本局结算';
    $('modalBody').innerHTML = winnersHtml + playersHtml;
    $('modalBackdrop').hidden = false;
  }

  function openRulesModal() {
    $('modalTitle').textContent = '规则与说明 · 魔法少女日麻回放';
    $('modalBody').innerHTML =
      '<div class="summary-card"><div class="summary-card__head"><span>操作说明</span></div>' +
        '<div class="summary-card__line">• 点击桌面任意空白区域：呼出/隐藏下方半透明播放控制栏（4秒无操作自动隐藏）。</div>' +
        '<div class="summary-card__line">• 左侧标签「行为语言」：查看全过程角色发言、思考时长与微动作。</div>' +
        '<div class="summary-card__line">• 右侧标签「出牌操作」：查看纯出牌与鸣牌流水记录，点击任意行可跳转。</div>' +
        '<div class="summary-card__line">• 右上角「⚙」菜单：切换视角、明暗牌、屏蔽实况与席位方向。</div>' +
      '</div>' +
      '<div class="summary-card"><div class="summary-card__head"><span>开局与补位规则</span></div>' +
        '<div class="summary-card__line">• 不足 4 人时由内置原创角色（松花、雪绒等）补位；超过 4 人则前 4 位上桌、其余进入观战席吐槽。</div>' +
        '<div class="summary-card__line">• 默认从东1局开始，四家各 25000 点。仅在用户要求续局且四家上局记录完整时承接。</div>' +
        '<div class="summary-card__line">原作与牌桌播放器：I_moly</div>' +
      '</div>';
    $('modalBackdrop').hidden = false;
  }

  /* ==================== 播放与半透明控制条自动隐藏 ==================== */
  function showPlaybackHud(autoHide) {
    var hud = $('playbackHud');
    state.hudVisible = true;
    hud.classList.remove('is-hidden');
    clearTimeout(state.hudTimer);
    if (autoHide !== false) {
      state.hudTimer = setTimeout(function () {
        state.hudVisible = false;
        hud.classList.add('is-hidden');
      }, 4000);
    }
  }

  function togglePlaybackHud() {
    if (state.hudVisible) {
      clearTimeout(state.hudTimer);
      state.hudVisible = false;
      $('playbackHud').classList.add('is-hidden');
    } else {
      showPlaybackHud(true);
    }
  }

  function calcTextDisplayMs(frame) {
    if (!frame || state.muteLive) return 0;
    var textLen = 0;
    if (frame.speech) textLen += frame.speech.length;
    if (frame.actionDesc) textLen += frame.actionDesc.length;
    if (frame.spectatorComment && frame.spectatorComment.text) {
      textLen += frame.spectatorComment.text.length + 6;
    }
    if (textLen === 0) return 0;
    // 基础阅读缓冲 1400ms + 按字数动态扩展（约 115ms/字，范围 2600ms ~ 9500ms）
    var readingMs = 1400 + textLen * 115;
    return Math.min(9500, Math.max(2600, readingMs));
  }

  function nextDelayMs() {
    if (state.speed === 'instant') return 45;
    var factor = parseFloat(state.speed) || 1;
    var currentFrame = state.frames[state.stepIndex];
    var nextFrame = state.frames[state.stepIndex + 1];
    if (state.muteLive) {
      return Math.max(80, Math.round(520 / factor));
    }
    // 1. 当前帧的字幕（语言/行为/观战吐槽）所需的最低阅读停留时长
    var currentReadMs = calcTextDisplayMs(currentFrame);
    // 2. 下一步行动角色的思考耗时（1-15s）
    var nextThinkMs = (nextFrame && nextFrame.thinkingMs > 0) ? nextFrame.thinkingMs : 900;
    // 若当前帧有字幕且下一步思考很短，至少保证当前帧字幕有足够展示时间；
    // 若当前帧字幕很长而下一步思考也很长，取两者较大值并略作缓冲，避免过快切走也避免过度拖沓
    var base = Math.max(currentReadMs, nextThinkMs);
    if (currentReadMs > 0 && nextFrame && nextFrame.thinkingMs > 0 && nextFrame.thinkingMs < currentReadMs) {
      base = currentReadMs + Math.round(nextFrame.thinkingMs * 0.25);
    }
    return Math.max(80, Math.round(base / factor));
  }

  function stopPlayback() {
    state.playing = false;
    clearTimeout(state.playTimer);
    state.playTimer = null;
    $('btnPlay').textContent = '▶ 播放';
  }

  function scheduleNext() {
    clearTimeout(state.playTimer);
    if (!state.playing) return;
    if (state.stepIndex >= state.frames.length - 1) {
      stopPlayback();
      return;
    }
    state.playTimer = setTimeout(function () {
      if (!state.playing) return;
      state.stepIndex += 1;
      renderFrame();
      scheduleNext();
    }, nextDelayMs());
  }

  function togglePlay() {
    if (!state.frames.length) return;
    showPlaybackHud(true);
    if (state.playing) {
      stopPlayback();
    } else {
      if (state.stepIndex >= state.frames.length - 1) {
        state.stepIndex = 0;
        renderFrame();
      }
      state.playing = true;
      $('btnPlay').textContent = '⏸ 暂停';
      scheduleNext();
    }
  }

  function closeDrawersAndMenu() {
    $('drawerSpeech').hidden = true;
    $('drawerMoves').hidden = true;
    $('tabSpeech').setAttribute('aria-expanded', 'false');
    $('tabMoves').setAttribute('aria-expanded', 'false');
    $('settingsMenu').hidden = true;
    $('btnSettingsToggle').setAttribute('aria-expanded', 'false');
  }

  function loadData(path, isDemo) {
    return fetch(path, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (txt) {
        var parsed = JSON.parse(stripTrailer(txt));
        state.match = normalizeMatch(parsed);
        state.isDemo = Boolean(isDemo);
        state.frames = buildFrames(state.match);
        state.stepIndex = 0;
        state.perspectiveIndex = 0;
        stopPlayback();
        renderStaticMeta();
        renderFrame();
        showPlaybackHud(true);
      });
  }

  function bindUi() {
    // 点击桌面呼出/收起半透明播放控制栏
    $('tableFelt').addEventListener('click', function (e) {
      if (e.target.closest('.hud-topright') || e.target.closest('.hud-dora')) return;
      if (!$('settingsMenu').hidden || !$('drawerSpeech').hidden || !$('drawerMoves').hidden) {
        closeDrawersAndMenu();
        return;
      }
      togglePlaybackHud();
    });

    // 控制栏内部操作重置自动隐藏计时
    $('playbackHud').addEventListener('pointerdown', function () {
      showPlaybackHud(true);
    });
    $('playbackHud').addEventListener('click', function (e) {
      e.stopPropagation();
      showPlaybackHud(true);
    });

    $('btnPlay').addEventListener('click', togglePlay);
    $('btnPrev').addEventListener('click', function () {
      stopPlayback();
      if (state.stepIndex > 0) {
        state.stepIndex -= 1;
        renderFrame();
      }
    });
    $('btnNext').addEventListener('click', function () {
      stopPlayback();
      if (state.stepIndex < state.frames.length - 1) {
        state.stepIndex += 1;
        renderFrame();
      }
    });
    $('btnRestart').addEventListener('click', function () {
      stopPlayback();
      state.stepIndex = 0;
      renderFrame();
    });
    $('progressRange').addEventListener('input', function (e) {
      stopPlayback();
      showPlaybackHud(true);
      state.stepIndex = Math.max(0, Math.min(state.frames.length - 1, parseInt(e.target.value, 10) || 0));
      renderFrame();
    });
    $('selectSpeed').addEventListener('change', function (e) {
      state.speed = e.target.value;
      showPlaybackHud(true);
      if (state.playing) scheduleNext();
    });

    // 右上角二级设置菜单
    $('btnSettingsToggle').addEventListener('click', function (e) {
      e.stopPropagation();
      var menu = $('settingsMenu');
      var open = menu.hidden;
      closeDrawersAndMenu();
      menu.hidden = !open;
      $('btnSettingsToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    $('btnSettingsClose').addEventListener('click', function () {
      $('settingsMenu').hidden = true;
      $('btnSettingsToggle').setAttribute('aria-expanded', 'false');
    });

    $('selectPerspective').addEventListener('change', function (e) {
      state.perspectiveIndex = parseInt(e.target.value, 10) || 0;
      renderFrame();
    });
    $('btnRevealHands').addEventListener('click', function (e) {
      state.revealAllHands = !state.revealAllHands;
      e.currentTarget.setAttribute('aria-pressed', state.revealAllHands ? 'true' : 'false');
      e.currentTarget.textContent = state.revealAllHands ? '明牌（全显）' : '暗牌（隐藏）';
      renderFrame();
    });
    $('btnMuteLive').addEventListener('click', function (e) {
      state.muteLive = !state.muteLive;
      e.currentTarget.setAttribute('aria-pressed', state.muteLive ? 'true' : 'false');
      e.currentTarget.textContent = state.muteLive ? '已屏蔽' : '开启';
      renderFrame();
      if (state.playing) scheduleNext();
    });
    $('btnSeatOrder').addEventListener('click', function (e) {
      state.leftIsNext = !state.leftIsNext;
      e.currentTarget.setAttribute('aria-pressed', state.leftIsNext ? 'false' : 'true');
      e.currentTarget.textContent = state.leftIsNext ? '左为下家' : '右为下家(逆)';
      renderFrame();
    });

    $('btnSummaryOpen').addEventListener('click', openSummaryModal);
    $('btnOpenSummaryFromMenu').addEventListener('click', function () {
      closeDrawersAndMenu();
      openSummaryModal();
    });
    $('btnOpenRules').addEventListener('click', function () {
      closeDrawersAndMenu();
      openRulesModal();
    });
    $('btnModalClose').addEventListener('click', function () {
      $('modalBackdrop').hidden = true;
    });
    $('modalBackdrop').addEventListener('click', function (e) {
      if (e.target === $('modalBackdrop')) $('modalBackdrop').hidden = true;
    });

    // 左右历史抽屉
    $('tabSpeech').addEventListener('click', function () {
      var open = $('drawerSpeech').hidden;
      closeDrawersAndMenu();
      $('drawerSpeech').hidden = !open;
      $('tabSpeech').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    $('tabMoves').addEventListener('click', function () {
      var open = $('drawerMoves').hidden;
      closeDrawersAndMenu();
      $('drawerMoves').hidden = !open;
      $('tabMoves').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.querySelectorAll('[data-close-drawer]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = $(btn.getAttribute('data-close-drawer'));
        if (target) target.hidden = true;
        $('tabSpeech').setAttribute('aria-expanded', 'false');
        $('tabMoves').setAttribute('aria-expanded', 'false');
      });
    });

    function handleLogJump(e) {
      var li = e.target.closest('[data-step]');
      if (!li) return;
      stopPlayback();
      state.stepIndex = parseInt(li.getAttribute('data-step'), 10) || 0;
      renderFrame();
    }
    $('moveLogList').addEventListener('click', handleLogJump);
    $('speechLogList').addEventListener('click', handleLogJump);

    $('btnLoadDemo').addEventListener('click', function () {
      closeDrawersAndMenu();
      loadData('generation/example.json', true).catch(function (err) {
        $('actionBanner').textContent = '演示载入失败：' + err.message;
        $('actionBanner').hidden = false;
      });
    });
  }

  function init() {
    bindUi();
    loadData('data/match.json', false)
      .then(function () {
        if (state.match && state.match.isPlaceholder) {
          $('btnLoadDemo').hidden = false;
        }
      })
      .catch(function (err) {
        $('btnLoadDemo').hidden = false;
        $('actionBanner').textContent = '本局无法加载：' + err.message;
        $('actionBanner').hidden = false;
      });
  }

  init();
})();
