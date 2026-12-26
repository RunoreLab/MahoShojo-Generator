/* 包内全矢量 SVG 日麻牌面渲染器（支持四家真实朝向与横置牌零误差排版） */
(function (global) {
  'use strict';

  var CN_NUMS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

  function normalizeTile(raw) {
    if (raw == null) return '';
    var s = String(raw).trim();
    if (!s) return '';
    var codeMap = { m: '万', p: '筒', s: '索' };
    var zMap = { '1z': '东', '2z': '南', '3z': '西', '4z': '北', '5z': '白', '6z': '发', '7z': '中' };
    if (zMap[s.toLowerCase()]) return zMap[s.toLowerCase()];
    var m = /^(0|[1-9])([mps])$/i.exec(s);
    if (m) {
      var suit = codeMap[m[2].toLowerCase()];
      return m[1] === '0' ? ('赤5' + suit) : (m[1] + suit);
    }
    return s;
  }

  function parseTile(raw) {
    var s = normalizeTile(raw);
    if (!s) return { kind: 'back', label: '牌背' };
    var aka = false;
    if (s.indexOf('赤') === 0) {
      aka = true;
      s = s.slice(1);
    }
    var m = /^([1-9])([万筒索条饼])$/.exec(s);
    if (m) {
      var n = parseInt(m[1], 10);
      var suit = m[2] === '条' ? '索' : (m[2] === '饼' ? '筒' : m[2]);
      return { kind: 'num', n: n, suit: suit, aka: aka, label: (aka ? '赤' : '') + n + suit };
    }
    if (/^[东南西北中发白]$/.test(s)) {
      return { kind: 'honor', ch: s, aka: false, label: s };
    }
    return { kind: 'unknown', ch: s.slice(0, 2), label: s };
  }

  function renderPips(n) {
    var coords = {
      1: [[17, 23, 8.5, '#c62828', true]],
      2: [[17, 13, 4.3, '#1e3a8a'], [17, 33, 4.3, '#15803d']],
      3: [[10, 11, 3.6, '#1e3a8a'], [17, 23, 3.6, '#c62828'], [24, 35, 3.6, '#15803d']],
      4: [[11, 13, 3.8, '#1e3a8a'], [23, 13, 3.8, '#15803d'], [11, 33, 3.8, '#15803d'], [23, 33, 3.8, '#1e3a8a']],
      5: [[10, 11, 3.3, '#1e3a8a'], [24, 11, 3.3, '#15803d'], [17, 23, 3.5, '#c62828'], [10, 35, 3.3, '#15803d'], [24, 35, 3.3, '#1e3a8a']],
      6: [[11, 10, 3.2, '#15803d'], [23, 10, 3.2, '#15803d'], [11, 22, 3.2, '#c62828'], [23, 22, 3.2, '#c62828'], [11, 34, 3.2, '#c62828'], [23, 34, 3.2, '#c62828']],
      7: [[10, 9, 2.7, '#15803d'], [17, 12, 2.7, '#15803d'], [24, 15, 2.7, '#15803d'], [11, 25, 3.0, '#c62828'], [23, 25, 3.0, '#c62828'], [11, 36, 3.0, '#c62828'], [23, 36, 3.0, '#c62828']],
      8: [[11, 9, 2.8, '#1e3a8a'], [23, 9, 2.8, '#1e3a8a'], [11, 18.5, 2.8, '#1e3a8a'], [23, 18.5, 2.8, '#1e3a8a'], [11, 28, 2.8, '#1e3a8a'], [23, 28, 2.8, '#1e3a8a'], [11, 37.5, 2.8, '#1e3a8a'], [23, 37.5, 2.8, '#1e3a8a']],
      9: [[9.5, 10, 2.7, '#15803d'], [17, 10, 2.7, '#15803d'], [24.5, 10, 2.7, '#15803d'], [9.5, 23, 2.7, '#c62828'], [17, 23, 2.7, '#c62828'], [24.5, 23, 2.7, '#c62828'], [9.5, 36, 2.7, '#1e3a8a'], [17, 36, 2.7, '#1e3a8a'], [24.5, 36, 2.7, '#1e3a8a']]
    }[n] || [];

    return coords.map(function (c) {
      var x = c[0], y = c[1], r = c[2], col = c[3], big = c[4];
      return '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + col + '" stroke="#fff" stroke-width="0.7"/>' +
        '<circle cx="' + x + '" cy="' + y + '" r="' + (r * (big ? 0.55 : 0.42)) + '" fill="none" stroke="#fff" stroke-width="0.9"/>' +
        (big ? '<circle cx="' + x + '" cy="' + y + '" r="1.8" fill="#fff"/>' : '');
    }).join('');
  }

  function renderSou(n, aka) {
    if (n === 1) {
      return '<path d="M17 11 C13 13 11 17 13 22 C11 25 11 31 16 34 L14 38 L20 38 L18 34 C23 31 24 24 20 19 C22 16 20 12 17 11 Z" fill="#15803d"/>' +
        '<circle cx="16.5" cy="14.5" r="1.1" fill="#fff"/>' +
        '<path d="M12 22 L22 25 M13 27 L21 29" stroke="#b91c1c" stroke-width="1.3" stroke-linecap="round"/>';
    }
    var col = aka ? '#c62828' : '#15803d';
    var sticks = {
      2: [[17, 8, 13], [17, 25, 13]],
      3: [[17, 8, 12], [11, 25, 13], [23, 25, 13]],
      4: [[11, 8, 13], [23, 8, 13], [11, 25, 13], [23, 25, 13]],
      5: [[10, 8, 13], [24, 8, 13], [17, 17, 12], [10, 26, 13], [24, 26, 13]],
      6: [[10, 8, 13], [17, 8, 13], [24, 8, 13], [10, 25, 13], [17, 25, 13], [24, 25, 13]],
      7: [[17, 6, 10], [10, 18, 10], [17, 18, 10], [24, 18, 10], [10, 30, 10], [17, 30, 10], [24, 30, 10]],
      8: [[9, 7, 11], [17, 10, 8], [25, 7, 11], [11, 21, 5], [23, 21, 5], [9, 28, 11], [17, 28, 8], [25, 28, 11]],
      9: [[9.5, 7, 9], [17, 7, 9], [24.5, 7, 9], [9.5, 18.5, 9], [17, 18.5, 9], [24.5, 18.5, 9], [9.5, 30, 9], [17, 30, 9], [24.5, 30, 9]]
    }[n] || [];
    return sticks.map(function (st, idx) {
      var x = st[0], y = st[1], h = st[2];
      var sc = (n === 5 && idx === 2) || (n === 7 && idx === 0) ? '#c62828' : col;
      return '<rect x="' + (x - 1.6) + '" y="' + y + '" width="3.2" height="' + h + '" rx="1.5" fill="' + sc + '"/>' +
        '<line x1="' + (x - 2.1) + '" y1="' + (y + h * 0.5) + '" x2="' + (x + 2.1) + '" y2="' + (y + h * 0.5) + '" stroke="#fef3c7" stroke-width="1"/>';
    }).join('');
  }

  function innerTileMarkup(raw, faceDown) {
    if (faceDown) {
      return {
        label: '暗牌',
        markup:
          '<rect x="1" y="1" width="32" height="44" rx="4" fill="#d97706" stroke="#92400e" stroke-width="1.3"/>' +
          '<rect x="3.5" y="3.5" width="27" height="39" rx="2.5" fill="#f59e0b" stroke="#fef3c7" stroke-width="0.9"/>' +
          '<circle cx="17" cy="23" r="6" fill="none" stroke="#fef3c7" stroke-width="1.1"/>'
      };
    }

    var t = parseTile(raw);
    var body = '';
    var akaDot = t.aka ? '<circle cx="28" cy="8" r="2.2" fill="#dc2628"/>' : '';

    if (t.kind === 'num') {
      if (t.suit === '万') {
        var topCol = t.aka ? '#dc2628' : '#111827';
        body = '<text x="17" y="19" text-anchor="middle" font-size="14" font-weight="800" fill="' + topCol + '">' + CN_NUMS[t.n] + '</text>' +
          '<text x="17" y="37" text-anchor="middle" font-size="14" font-weight="800" fill="#b91c1c">萬</text>';
      } else if (t.suit === '筒') {
        body = renderPips(t.n);
        if (t.aka) {
          body = body.replace(/#1e3a8a|#15803d/g, '#dc2628');
        }
      } else if (t.suit === '索') {
        body = renderSou(t.n, t.aka);
      }
    } else if (t.kind === 'honor') {
      if (t.ch === '白') {
        body = '<rect x="7" y="8" width="20" height="30" rx="2.5" fill="none" stroke="#1e3a8a" stroke-width="2.1"/>' +
          '<rect x="10" y="11" width="14" height="24" rx="1.5" fill="none" stroke="#1e3a8a" stroke-width="0.8"/>';
      } else {
        var color = t.ch === '中' ? '#c62828' : (t.ch === '发' ? '#15803d' : '#111827');
        var ch = t.ch === '发' ? '發' : t.ch;
        body = '<text x="17" y="30" text-anchor="middle" font-size="21" font-weight="800" fill="' + color + '">' + ch + '</text>';
      }
    } else {
      body = '<text x="17" y="27" text-anchor="middle" font-size="11" font-weight="700" fill="#334155">' +
        String(t.ch).replace(/[<>&"]/g, '') + '</text>';
    }

    return {
      label: t.label,
      markup:
        '<rect x="1" y="1" width="32" height="44" rx="4" fill="#faf7ef" stroke="#64748b" stroke-width="1.2"/>' +
        '<rect x="2.2" y="2.2" width="29.6" height="40.5" rx="3" fill="#ffffff" stroke="#e2e8f0" stroke-width="0.7"/>' +
        body + akaDot
    };
  }

  /**
   * opts.rotateCw: 0 (下方90°正立) | 90 (左侧0°朝右) | 180 (对家270°朝下) | 270 (右侧180°朝左)
   */
  function renderTileSvg(raw, opts) {
    opts = opts || {};
    var cw = ((opts.rotateCw || 0) % 360 + 360) % 360;
    var info = innerTileMarkup(raw, Boolean(opts.faceDown));
    var vb = (cw === 90 || cw === 270) ? '0 0 46 34' : '0 0 34 46';
    var tf = '';
    if (cw === 90) tf = 'transform="translate(46,0) rotate(90)"';
    else if (cw === 180) tf = 'transform="translate(34,46) rotate(180)"';
    else if (cw === 270) tf = 'transform="translate(0,46) rotate(-90)"';

    return '<svg viewBox="' + vb + '" width="100%" height="100%" role="img" aria-label="' +
      String(info.label).replace(/"/g, '') + '">' +
      (tf ? '<g ' + tf + '>' + info.markup + '</g>' : info.markup) +
      '</svg>';
  }

  global.RiichiTiles = {
    normalizeTile: normalizeTile,
    renderTileSvg: renderTileSvg
  };
})(window);
