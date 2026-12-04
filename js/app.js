/*
 * 화면 동작: 손글씨 입력란, 비슷한 한자 8칸, 검색창 추천 목록, 검색 결과 사이드바
 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ─────────────────────────────── 상단 메뉴: 눌리는 반응만 있고 기능은 없다

  Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (btn) {
    btn.addEventListener('click', function () {
      btn.classList.remove('is-pressed');
      void btn.offsetWidth; // 애니메이션을 처음부터 다시 재생
      btn.classList.add('is-pressed');
    });
    btn.addEventListener('animationend', function () { btn.classList.remove('is-pressed'); });
  });

  // ─────────────────────────────── 필기 인식

  var recognizer = null;
  if (window.KanjiRecognizer && window.KANJI_STROKES) {
    recognizer = new window.KanjiRecognizer(window.KANJI_STROKES);
    // 상용한자(학년 1~8)와 인명용 한자(9~10)를 조금 우대한다
    (window.KANJI_DICT || '').split('\n').forEach(function (line) {
      var f = line.split('\t'), grade = +f[6];
      if (grade) recognizer.setPrior(f[0], grade <= 8 ? 0.02 : 0.01);
    });
    recognizer.prepare().then(function () { recognizer.prepareShapes(); }); // 둘 다 틈틈이 미리 계산해 둔다
  }

  var pad = $('pad'), canvas = $('pad-canvas'), ctx = canvas.getContext('2d');
  var kanaToggle = $('kana-toggle'), refreshBtn = $('pad-refresh');
  var candButtons = Array.prototype.slice.call(document.querySelectorAll('.cand'));
  var strokes = [];      // 다 그은 획들. 획 = [{x, y}, ...] (CSS 픽셀)
  var current = null;    // 지금 긋고 있는 획
  var activePointer = null;
  var W = 0, H = 0, framePending = false;

  var INK = '#111111', LINE_WIDTH = 7;

  var candsBox = $('cands');

  /** 후보 8칸을 채운다. alarm 이 참이면 글씨를 굵고 붉게 한다(이스터에그 마지막 단계 전용). */
  function showCandidates(list, alarm) {
    candsBox.classList.toggle('is-alarm', !!alarm);
    candButtons.forEach(function (btn, i) {
      var c = list[i];
      btn.textContent = c ? c.char : '';
      btn.disabled = !c;
      btn.classList.toggle('is-best', i === 0 && !!c);
      if (c) btn.setAttribute('aria-label', '후보 ' + (i + 1) + ': ' + c.char);
      else btn.removeAttribute('aria-label');
    });
  }

  // 이스터에그: 후보 8칸이 정해진 글자로 고정된다. 단계마다 조건이 둘이고, 하나만 채워도 켜진다.
  //   foreign — 한자·가나와 관련성이 매우 낮은 획(낙서)이 이 개수 이상
  //   total   — 낙서든 아니든 입력란의 획이 모두 이 개수 이상
  // 두 조건이 서로 다른 단계를 가리키면 더 높은 단계를 쓴다(아래 목록을 높은 단계부터 확인).
  // 지금 입력란에 남아 있는 획만 세므로, 획을 되돌리거나 모두 지워 기준 아래로 내려가면
  // 그에 맞는 단계(또는 보통의 인식 결과)로 돌아간다.
  var EGG_STAGES = [
    { foreign: 12, total: 40, chars: '彼彼彼彼彼彼彼彼', alarm: true },
    { foreign: 9, total: 35, chars: '止書止書止書止書' },
    { foreign: 6, total: 30, chars: '止書彼覚今止書良' }
  ];

  /** 입력란에 있는 낙서 획의 수. 판정은 획마다 한 번만 하고 획에 적어 둔다. */
  function foreignCount() {
    var count = 0;
    for (var i = 0; i < strokes.length; i++) {
      var s = strokes[i];
      if (s.foreign === undefined) s.foreign = recognizer.isForeignStroke(s);
      if (s.foreign) count++;
    }
    return count;
  }

  function eggStage() {
    var total = strokes.length;
    if (total < EGG_STAGES[EGG_STAGES.length - 1].foreign) return null; // 획 수가 모자라면 셀 필요도 없다
    var foreign = foreignCount();
    for (var i = 0; i < EGG_STAGES.length; i++) {
      if (foreign >= EGG_STAGES[i].foreign || total >= EGG_STAGES[i].total) return EGG_STAGES[i];
    }
    return null;
  }

  function recognize() {
    if (!strokes.length || !recognizer) { showCandidates([]); return; }
    var egg = eggStage();
    if (egg) {
      showCandidates(Array.from(egg.chars).map(function (c) { return { char: c }; }), egg.alarm);
      return;
    }
    showCandidates(recognizer.recognize(strokes, { count: candButtons.length, kana: kanaToggle.checked }));
  }

  function drawStroke(s) {
    if (s.length === 1) {
      ctx.beginPath();
      ctx.arc(s[0].x, s[0].y, LINE_WIDTH / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(s[0].x, s[0].y);
    for (var i = 1; i < s.length - 1; i++) {
      ctx.quadraticCurveTo(s[i].x, s[i].y, (s[i].x + s[i + 1].x) / 2, (s[i].y + s[i + 1].y) / 2);
    }
    ctx.lineTo(s[s.length - 1].x, s[s.length - 1].y);
    ctx.stroke();
  }

  /** 획이 시작된 자리 옆에 획 번호를 단다. */
  function drawBadge(s, i) {
    var r = 7.5;
    var x = Math.min(W - r - 1, Math.max(r + 1, s[0].x - 8));
    var y = Math.min(H - r - 1, Math.max(r + 1, s[0].y - 10));
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 251, 235, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fcd34d';
    ctx.stroke();
    ctx.fillStyle = '#b45309';
    ctx.font = '700 ' + (i >= 9 ? 8 : 9) + 'px "Noto Sans KR", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x, y + 0.5);
  }

  function draw() {
    framePending = false;
    ctx.clearRect(0, 0, W, H);
    var all = current ? strokes.concat([current]) : strokes;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = LINE_WIDTH;
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    all.forEach(drawStroke);
    all.forEach(drawBadge);
  }

  function scheduleDraw() {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(draw);
  }

  /** 입력란 크기가 바뀌면(사이드바가 열릴 때 등) 그려 둔 글씨가 잘리지 않게 옮기고 필요하면 줄인다. */
  function refit(oldW, oldH, w, h) {
    if (!strokes.length) return;
    var dx = (w - oldW) / 2, dy = (h - oldH) / 2;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    strokes.forEach(function (s) {
      s.forEach(function (p) {
        p.x += dx; p.y += dy;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      });
    });
    var m = 16, bw = maxX - minX, bh = maxY - minY;
    var scale = Math.min(1, bw > 0 ? (w - 2 * m) / bw : 1, bh > 0 ? (h - 2 * m) / bh : 1);
    var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    var halfW = bw * scale / 2, halfH = bh * scale / 2;
    var nx = Math.min(w - m - halfW, Math.max(m + halfW, cx));
    var ny = Math.min(h - m - halfH, Math.max(m + halfH, cy));
    if (scale === 1 && nx === cx && ny === cy) return;
    strokes.forEach(function (s) {
      s.forEach(function (p) {
        p.x = nx + (p.x - cx) * scale;
        p.y = ny + (p.y - cy) * scale;
      });
    });
  }

  function fitCanvas() {
    var w = pad.clientWidth, h = pad.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (w === W && h === H && canvas.width === pw && canvas.height === ph) return;
    if (W && H && (w !== W || h !== H)) refit(W, H, w, h);
    canvas.width = pw;
    canvas.height = ph;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    W = w;
    H = h;
    draw();
  }

  function pointIn(rect, e) {
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  // 가상 커서: 입력란 안에서는 펜 굵기와 같은 지름·같은 색의 동그라미가 포인터를 따라다닌다
  var penCursor = $('pad-cursor');
  penCursor.style.width = penCursor.style.height = LINE_WIDTH + 'px';
  penCursor.style.background = INK;
  pad.classList.add('has-pen-cursor'); // 원래 커서를 숨긴다 (css/style.css)

  function showPenCursor(e, rect) {
    if (e.pointerType === 'touch') { penCursor.hidden = true; return; } // 손가락 터치에는 커서가 없다
    var p = pointIn(rect || canvas.getBoundingClientRect(), e), half = LINE_WIDTH / 2;
    penCursor.style.transform = 'translate(' + (p.x - half) + 'px, ' + (p.y - half) + 'px)';
    penCursor.hidden = false;
  }

  function hidePenCursor() {
    penCursor.hidden = true;
  }

  canvas.addEventListener('pointerenter', function (e) { showPenCursor(e); });
  canvas.addEventListener('pointerleave', hidePenCursor);

  canvas.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointer !== null) return;
    activePointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 일부 브라우저는 합성 이벤트에서 실패한다 */ }
    var rect = canvas.getBoundingClientRect();
    showPenCursor(e, rect);
    current = [pointIn(rect, e)];
    scheduleDraw();
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', function (e) {
    var rect = canvas.getBoundingClientRect();
    showPenCursor(e, rect);
    if (e.pointerId !== activePointer || !current) return;
    var events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (!events.length) events = [e];
    for (var i = 0; i < events.length; i++) {
      var p = pointIn(rect, events[i]), last = current[current.length - 1];
      if (Math.abs(p.x - last.x) + Math.abs(p.y - last.y) >= 1.5) current.push(p);
    }
    scheduleDraw();
  });

  function endStroke(e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    // 입력란 밖까지 끌고 나가서 뗐거나 입력이 취소됐으면 가상 커서를 치운다
    var rect = canvas.getBoundingClientRect();
    if (e.type === 'pointercancel' || e.pointerType === 'touch' || e.clientX < rect.left || e.clientX > rect.right ||
        e.clientY < rect.top || e.clientY > rect.bottom) hidePenCursor();
    if (!current) return;
    strokes.push(current);
    current = null;
    draw();
    recognize();
  }

  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  $('pad-undo').addEventListener('click', function () {
    if (!strokes.length) return;
    strokes.pop();
    draw();
    recognize();
  });

  $('pad-clear').addEventListener('click', function () {
    strokes = [];
    current = null;
    draw();
    showCandidates([]);
  });

  kanaToggle.addEventListener('change', recognize);

  refreshBtn.addEventListener('click', function () {
    refreshBtn.classList.remove('is-spinning');
    void refreshBtn.offsetWidth;
    refreshBtn.classList.add('is-spinning');
    recognize();
  });

  if (window.ResizeObserver) new ResizeObserver(fitCanvas).observe(pad);
  window.addEventListener('resize', fitCanvas);
  fitCanvas();

  // ─────────────────────────────── 검색창과 추천 목록

  var form = $('search-form'), box = $('search-box'), input = $('search-input'), suggest = $('suggest');
  var workspace = $('workspace'), sidebar = $('sidebar');
  var sidebarList = $('sidebar-list'), sidebarCount = $('sidebar-count');
  var suggestions = [], activeIndex = -1;
  var SUGGEST_MAX = 10, RESULT_MAX = 200;

  function meaningOf(entry) {
    if (entry.hun) return entry.hun;
    return entry.eum.length ? '음 ' + entry.eum.join('·') : '';
  }

  /** 추천 목록용: 검색어와 맞은 뜻이 잘리지 않도록 맨 앞에 둔다. */
  function suggestMeaning(entry) {
    if (!(entry.match > 0)) return meaningOf(entry);
    var parts = entry.pairs.map(function (p) { return p.full; });
    return parts.splice(entry.match, 1).concat(parts).join(', ');
  }

  /** 추천 목록용 읽기 요약. 가나로 찾았을 때는 맞은 읽기를 맨 앞에 둔다. */
  function suggestReading(entry) {
    var list = entry.on.concat(entry.kun.slice(0, 2));
    if (entry.matchReading) {
      list = [entry.matchReading].concat(list.filter(function (r) { return r !== entry.matchReading; })).slice(0, 4);
    }
    return list.join(' · ');
  }

  function hideSuggest() {
    suggest.hidden = true;
    suggestions = [];
    activeIndex = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function setActive(index) {
    var nodes = suggest.children;
    if (activeIndex >= 0 && nodes[activeIndex]) nodes[activeIndex].classList.remove('is-active');
    activeIndex = index;
    if (index >= 0 && nodes[index]) {
      nodes[index].classList.add('is-active');
      input.setAttribute('aria-activedescendant', nodes[index].id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function updateSuggest() {
    var list = window.KanjiSearch ? window.KanjiSearch.query(input.value, SUGGEST_MAX) : [];
    if (!list.length) { hideSuggest(); return; }
    suggest.textContent = '';
    list.forEach(function (entry, i) {
      var li = el('li', 'suggest-item');
      li.id = 'suggest-' + i;
      li.setAttribute('role', 'option');
      li.dataset.index = i;
      var kanji = el('span', 'suggest-kanji', entry.char);
      kanji.lang = 'ja';
      li.appendChild(kanji);
      li.appendChild(el('span', 'suggest-hun', suggestMeaning(entry)));
      var read = el('span', 'suggest-read', suggestReading(entry));
      read.lang = 'ja';
      li.appendChild(read);
      suggest.appendChild(li);
    });
    suggestions = list;
    activeIndex = -1;
    suggest.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function fillInput(text) {
    input.value = text;
    box.classList.remove('is-filled');
    void box.offsetWidth;
    box.classList.add('is-filled');
  }

  function choose(index) {
    var entry = suggestions[index];
    if (!entry) return;
    fillInput(entry.char);
    hideSuggest();
    input.focus();
  }

  input.addEventListener('input', updateSuggest);
  input.addEventListener('focus', function () {
    if (input.value.trim()) updateSuggest();
  });

  input.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { hideSuggest(); return; }
    if (suggest.hidden || !suggestions.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((activeIndex + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1);
    } else if (e.key === 'Enter' && activeIndex >= 0 && !e.isComposing) {
      e.preventDefault();
      choose(activeIndex);
    }
  });

  suggest.addEventListener('mousedown', function (e) { e.preventDefault(); }); // 입력창 포커스 유지
  suggest.addEventListener('click', function (e) {
    var li = e.target.closest ? e.target.closest('.suggest-item') : null;
    if (li) choose(+li.dataset.index);
  });

  document.addEventListener('pointerdown', function (e) {
    if (!box.contains(e.target)) hideSuggest();
  });

  // 비슷한 한자 칸을 누르면 그 글자가 검색창에 들어가고, 곧바로 검색해 사이드바에 결과를 띄운다
  candButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (!btn.textContent) return;
      fillInput(btn.textContent);
      runSearch();
    });
  });

  // ─────────────────────────────── 검색 결과 사이드바

  function row(list, label, value, lang) {
    if (!value) return;
    list.appendChild(el('dt', '', label));
    var dd = el('dd', '', value);
    if (lang) dd.lang = lang;
    list.appendChild(dd);
  }

  function resultCard(entry) {
    var card = el('article', 'result');
    var kanji = el('div', 'result-kanji', entry.char);
    kanji.lang = 'ja';
    card.appendChild(kanji);
    var body = el('div', 'result-body');
    var meaning = meaningOf(entry);
    if (meaning) body.appendChild(el('p', 'result-hun', meaning));
    var rows = el('dl', 'result-rows');
    row(rows, '음독', entry.on.join(' · '), 'ja');
    row(rows, '훈독', entry.kun.join(' · '), 'ja');
    row(rows, '획수', entry.strokes ? entry.strokes + '획' : '');
    body.appendChild(rows);
    card.appendChild(body);
    return card;
  }

  function runSearch() {
    var q = input.value.replace(/\s+/g, ' ').trim();
    hideSuggest();
    if (!q || !window.KanjiSearch) return;
    var list = window.KanjiSearch.query(q, RESULT_MAX);
    sidebarList.textContent = '';
    sidebarCount.textContent = '“' + q + '” ' + (list.length >= RESULT_MAX ? RESULT_MAX + '건 이상' : list.length + '건');
    if (list.length) {
      var frag = document.createDocumentFragment();
      list.forEach(function (entry) { frag.appendChild(resultCard(entry)); });
      sidebarList.appendChild(frag);
    } else {
      sidebarList.appendChild(el('p', 'sidebar-empty', '검색 결과가 없습니다.'));
    }
    sidebarList.scrollTop = 0;
    if (sidebar.hidden) {
      sidebar.hidden = false;
      workspace.classList.add('has-sidebar');
      fitCanvas();
    }
    if (window.matchMedia && window.matchMedia('(max-width: 767px)').matches && sidebar.scrollIntoView) {
      sidebar.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function closeSidebar() {
    if (sidebar.hidden) return;
    sidebar.hidden = true;
    workspace.classList.remove('has-sidebar');
    fitCanvas(); // 입력란이 다시 넓어지므로 글씨 위치를 맞춘다
  }

  $('sidebar-close').addEventListener('click', closeSidebar);

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    runSearch();
  });
})();
