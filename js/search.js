/*
 * 한자 사전 검색 (data/dict.js 를 읽는다)
 *
 *  - 검색어에 한자가 들어 있으면 그 한자들을 입력한 순서대로 돌려준다.
 *  - 한글이면 한국어 훈음(예: "갈대 위")에서 찾는다. 뜻이 정확히 일치하는 글자를
 *    먼저, 그다음 음이 일치하는 글자, 앞부분이 일치하는 글자 순으로 늘어놓는다.
 *    같은 조건이면 자주 쓰는 한자가 앞선다.
 *  - 가나(히라가나·가타카나)면 음독·훈독에서 찾는다. 읽기가 정확히 일치하는 글자를
 *    먼저, 그다음 오쿠리가나 앞부분만 일치하는 글자(た → た(べる)), 앞부분이 일치하는
 *    글자 순이다. 히라가나와 가타카나는 구분하지 않는다.
 */
(function (root) {
  'use strict';

  var CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  var JUNG = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅗㅏ', 'ㅗㅐ', 'ㅗㅣ', 'ㅛ', 'ㅜ', 'ㅜㅓ', 'ㅜㅔ', 'ㅜㅣ', 'ㅠ', 'ㅡ', 'ㅡㅣ', 'ㅣ'];
  var JONG = ['', 'ㄱ', 'ㄲ', 'ㄱㅅ', 'ㄴ', 'ㄴㅈ', 'ㄴㅎ', 'ㄷ', 'ㄹ', 'ㄹㄱ', 'ㄹㅁ', 'ㄹㅂ', 'ㄹㅅ', 'ㄹㅌ', 'ㄹㅍ', 'ㄹㅎ', 'ㅁ', 'ㅂ', 'ㅂㅅ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  var COMPOUND = {
    'ㄳ': 'ㄱㅅ', 'ㄵ': 'ㄴㅈ', 'ㄶ': 'ㄴㅎ', 'ㄺ': 'ㄹㄱ', 'ㄻ': 'ㄹㅁ', 'ㄼ': 'ㄹㅂ', 'ㄽ': 'ㄹㅅ', 'ㄾ': 'ㄹㅌ',
    'ㄿ': 'ㄹㅍ', 'ㅀ': 'ㄹㅎ', 'ㅄ': 'ㅂㅅ', 'ㅘ': 'ㅗㅏ', 'ㅙ': 'ㅗㅐ', 'ㅚ': 'ㅗㅣ', 'ㅝ': 'ㅜㅓ', 'ㅞ': 'ㅜㅔ',
    'ㅟ': 'ㅜㅣ', 'ㅢ': 'ㅡㅣ'
  };
  var KANJI = /[㐀-䶿一-鿿豈-﫿]|[\uD840-\uD87F][\uDC00-\uDFFF]/;

  /** 한글을 낱자로 풀어 쓴다. 조합 중인 글자("갈ㄷ")도 앞부분 비교가 되도록 하기 위함. */
  function toJamo(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i), code = ch.charCodeAt(0);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        var n = code - 0xAC00;
        out += CHO[Math.floor(n / 588)] + JUNG[Math.floor((n % 588) / 28)] + JONG[n % 28];
      } else {
        out += COMPOUND[ch] || ch;
      }
    }
    return out;
  }

  /** 두음법칙이 적용된 음의 본음 후보 (냉 → 랭, 여 → 려·녀). */
  function originalSounds(eum) {
    if (eum.length !== 1) return [];
    var n = eum.charCodeAt(0) - 0xAC00;
    if (n < 0 || n > 11171) return [];
    var cho = Math.floor(n / 588), jung = Math.floor((n % 588) / 28), jong = n % 28;
    var make = function (c) { return String.fromCharCode(0xAC00 + c * 588 + jung * 28 + jong); };
    if (cho === 11 && [2, 6, 7, 12, 17, 20].indexOf(jung) >= 0) return [make(5), make(2)];
    if (cho === 2 && [0, 1, 8, 11, 13, 18].indexOf(jung) >= 0) return [make(5)];
    return [];
  }

  /**
   * "먹다" 같은 기본형을 훈에 쓰이는 꼴("먹을")로 바꾼 후보들.
   * 받침 없는 어간은 ㄹ받침을 붙이고(크다 → 클), ㄹ받침 어간은 그대로(살다 → 살),
   * 그 밖에는 "을"을 붙인다. ㅂ·ㄷ·ㅅ 불규칙(덥다 → 더울, 듣다 → 들을, 짓다 → 지을)도 함께 만든다.
   */
  function adnominalForms(word) {
    if (word.length < 2 || word.charAt(word.length - 1) !== '다') return [];
    var stem = word.slice(0, -1), head = stem.slice(0, -1);
    var n = stem.charCodeAt(stem.length - 1) - 0xAC00;
    if (n < 0 || n > 11171) return [];
    var jong = n % 28, base = 0xAC00 + n - jong;
    var bare = String.fromCharCode(base), withL = String.fromCharCode(base + 8);
    if (jong === 0) return [head + withL];
    if (jong === 8) return [stem];
    var forms = [stem + '을'];
    if (jong === 17) forms.push(head + bare + '울');
    if (jong === 7) forms.push(head + withL + '을');
    if (jong === 19) forms.push(head + bare + '을');
    return forms;
  }

  function isKanaCode(code) {
    return (code >= 0x3041 && code <= 0x3096) || (code >= 0x30A1 && code <= 0x30FA) || code === 0x30FC;
  }

  /** 가타카나를 히라가나로 바꾸고 가나가 아닌 기호(괄호 등)는 버린다. */
  function toHiragana(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (!isKanaCode(code)) continue;
      out += code >= 0x30A1 && code <= 0x30F6 ? String.fromCharCode(code - 0x60) : text.charAt(i);
    }
    return out;
  }

  /** 검색어가 가나로만 이루어졌으면 히라가나로 바꿔 돌려주고, 아니면 빈 문자열. */
  function kanaQuery(q) {
    var text = q.replace(/\s+/g, '');
    if (/[ｦ-ﾟ]/.test(text) && text.normalize) text = text.normalize('NFKC'); // 반각 가타카나
    if (!text) return '';
    for (var i = 0; i < text.length; i++) if (!isKanaCode(text.charCodeAt(i))) return '';
    return toHiragana(text);
  }

  var entries = null, byChar = null;

  function load() {
    if (entries) return;
    entries = [];
    byChar = {};
    var lines = (root.KANJI_DICT || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var f = lines[i].split('\t');
      if (f.length < 7) continue;
      var e = {
        char: f[0],
        hun: f[1],
        eum: f[2] ? f[2].split('·') : [],
        on: f[3] ? f[3].split('·') : [],
        kun: f[4] ? f[4].split('·') : [],
        strokes: +f[5],
        grade: +f[6],
        rank: entries.length,
        pairs: [],
        readings: []   // { text: 표시용 원문, kana: 히라가나로 푼 전체 읽기, stem: 오쿠리가나 앞부분, order: 음독·훈독 안에서의 순번 }
      };
      var r, cutAt;
      for (r = 0; r < e.on.length; r++) {
        e.readings.push({ text: e.on[r], kana: toHiragana(e.on[r]), stem: '', order: r });
      }
      for (r = 0; r < e.kun.length; r++) {
        cutAt = e.kun[r].indexOf('(');
        e.readings.push({
          text: e.kun[r],
          kana: toHiragana(e.kun[r]),
          stem: cutAt > 0 ? toHiragana(e.kun[r].slice(0, cutAt)) : '',
          order: r
        });
      }
      if (e.hun) {
        var items = e.hun.split(', ');
        for (var k = 0; k < items.length; k++) {
          var cut = items[k].lastIndexOf(' ');
          var hun = cut > 0 ? items[k].slice(0, cut) : items[k];
          e.pairs.push({
            full: items[k],
            hun: hun,
            eum: cut > 0 ? items[k].slice(cut + 1) : '',
            jamo: toJamo(hun),
            words: hun.split(' ')
          });
        }
      }
      entries.push(e);
      byChar[e.char] = e;
    }
  }

  function withMatch(entry, index, reading) {
    var copy = Object.create(entry);
    copy.match = index;
    copy.matchReading = reading || '';
    return copy;
  }

  /** 가나 검색어(히라가나)로 음독·훈독을 찾는다. */
  function queryReadings(hq, limit) {
    var scored = [], i, k;
    for (i = 0; i < entries.length; i++) {
      var e = entries[i], best = 0, text = '';
      for (k = 0; k < e.readings.length; k++) {
        var r = e.readings[k], s = 0;
        if (r.kana === hq) s = 100;
        else if (r.stem === hq) s = 90;
        else if (r.kana.indexOf(hq) === 0) s = 60;
        if (s) s -= Math.min(r.order, 6) * 0.2; // 앞에 실린 읽기(대표 읽기)를 조금 우대
        if (s > best) { best = s; text = r.text; }
      }
      if (best) scored.push({ e: e, s: best, text: text });
    }
    scored.sort(function (a, b) { return b.s - a.s || a.e.rank - b.e.rank; });
    var out = [];
    for (i = 0; i < scored.length && i < limit; i++) out.push(withMatch(scored[i].e, -1, scored[i].text));
    return out;
  }

  function scorePair(p, q, jq, forms) {
    if (p.full === q) return 100;
    if (p.hun === q) return 95;
    if (forms.indexOf(p.hun) >= 0) return 90;
    if (p.eum === q) return 85;
    var w = p.words, i;
    if (w.length > 1) {
      for (i = 0; i < w.length; i++) if (w[i] === q) return 75;
      if (forms.indexOf(w[w.length - 1]) >= 0) return 72;
    }
    if (p.hun.indexOf(q) === 0) return 70;
    if (p.jamo.indexOf(jq) === 0) return 60;
    for (i = 1; i < w.length; i++) if (w[i].indexOf(q) === 0) return 50;
    if (p.hun.indexOf(q) > 0) return 40;
    if (p.full.indexOf(q) >= 0) return 30;
    return 0;
  }

  /**
   * @param text   검색어 (한국어 뜻·음, 한자, 또는 가나 읽기)
   * @param limit  최대 개수
   * @returns      사전 항목 배열 { char, hun, eum[], on[], kun[], strokes, grade, match, matchReading }
   *               match 는 검색어와 맞은 훈음의 순번(없으면 -1),
   *               matchReading 은 가나 검색어와 맞은 읽기(없으면 빈 문자열).
   */
  function query(text, limit) {
    load();
    var q = String(text || '').replace(/\s+/g, ' ').trim();
    if (!q) return [];
    limit = limit || 10;
    var out = [], seen = {}, i, e;

    if (KANJI.test(q)) {
      var chars = Array.from(q);
      for (i = 0; i < chars.length && out.length < limit; i++) {
        e = byChar[chars[i]];
        if (e && !seen[e.char]) { seen[e.char] = 1; out.push(withMatch(e, -1)); }
      }
      return out;
    }

    var hq = kanaQuery(q);
    if (hq) return queryReadings(hq, limit);

    var jq = toJamo(q), forms = adnominalForms(q);
    var orig = originalSounds(q), scored = [];
    for (i = 0; i < entries.length; i++) {
      e = entries[i];
      var best = 0, at = -1, k, s;
      for (k = 0; k < e.pairs.length; k++) {
        s = scorePair(e.pairs[k], q, jq, forms);
        if (!s && orig.indexOf(e.pairs[k].eum) >= 0) s = 80;
        if (s) s -= Math.max(0, Math.min(k, 5) - 1) * 0.5; // 셋째 뜻부터는 조금씩 뒤로
        if (s > best) { best = s; at = k; }
      }
      if (!best) {
        if (e.eum.indexOf(q) >= 0) best = 84;
        else for (k = 0; k < orig.length; k++) if (e.eum.indexOf(orig[k]) >= 0) best = 79;
      }
      if (best) scored.push({ e: e, s: best, at: at });
    }
    scored.sort(function (a, b) { return b.s - a.s || a.e.rank - b.e.rank; });
    for (i = 0; i < scored.length && i < limit; i++) out.push(withMatch(scored[i].e, scored[i].at));
    return out;
  }

  root.KanjiSearch = { query: query, toJamo: toJamo };
})(window);
