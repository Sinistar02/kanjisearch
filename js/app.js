/*
 * 화면 동작: 손글씨 입력란, 비슷한 한자 8칸, 검색창 추천 목록, 검색 결과 사이드바
 */
(function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ─────────────────────────────── 상단 메뉴: 눌리는 반응만 있고 기능은 없다

  Array.prototype.forEach.call(
    document.querySelectorAll(".nav-item"),
    function (btn) {
      btn.addEventListener("click", function () {
        btn.classList.remove("is-pressed");
        void btn.offsetWidth; // 애니메이션을 처음부터 다시 재생
        btn.classList.add("is-pressed");
      });
      btn.addEventListener("animationend", function () {
        btn.classList.remove("is-pressed");
      });
    },
  );

  // ─────────────────────────────── 필기 인식

  var recognizer = null;
  if (window.KanjiRecognizer && window.KANJI_STROKES) {
    recognizer = new window.KanjiRecognizer(window.KANJI_STROKES);
    // 상용한자(학년 1~8)와 인명용 한자(9~10)를 조금 우대한다
    (window.KANJI_DICT || "").split("\n").forEach(function (line) {
      var f = line.split("\t"),
        grade = +f[6];
      if (grade) recognizer.setPrior(f[0], grade <= 8 ? 0.02 : 0.01);
    });
    recognizer.prepare().then(function () {
      recognizer.prepareShapes();
    }); // 둘 다 틈틈이 미리 계산해 둔다
  }

  var pad = $("pad"),
    canvas = $("pad-canvas"),
    ctx = canvas.getContext("2d");
  var kanaToggle = $("kana-toggle"),
    refreshBtn = $("pad-refresh");
  var candButtons = Array.prototype.slice.call(
    document.querySelectorAll(".cand"),
  );
  var strokes = []; // 다 그은 획들. 획 = [{x, y}, ...] (CSS 픽셀)
  var current = null; // 지금 긋고 있는 획
  var activePointer = null;
  var W = 0,
    H = 0,
    framePending = false;

  var INK = "#111111",
    LINE_WIDTH = 7;

  var candsBox = $("cands");

  // 글자만 따로 움직일 수 있도록 칸마다 글자를 담는 요소를 하나씩 둔다
  var candGlyphs = candButtons.map(function (btn) {
    btn.textContent = "";
    return btn.appendChild(el("span", "cand-glyph"));
  });

  function setCandidate(i, char) {
    candGlyphs[i].textContent = char || "";
    candButtons[i].disabled = !char;
    if (char)
      candButtons[i].setAttribute(
        "aria-label",
        "후보 " + (i + 1) + ": " + char,
      );
    else candButtons[i].removeAttribute("aria-label");
  }

  /** 후보 8칸을 채운다. alarm 이 참이면 글씨를 굵고 붉게 한다(이스터에그 마지막 단계 전용). */
  function showCandidates(list, alarm) {
    candsBox.classList.toggle("is-alarm", !!alarm);
    candButtons.forEach(function (btn, i) {
      var c = list[i];
      setCandidate(i, c ? c.char : "");
      candGlyphs[i].style.transform = "";
      btn.classList.remove("is-fled");
      btn.classList.toggle("is-best", i === 0 && !!c);
    });
  }

  // 이스터에그: 후보 8칸이 정해진 글자로 고정된다. 단계마다 조건이 둘이고, 하나만 채워도 켜진다.
  //   foreign — 한자·가나와 관련성이 매우 낮은 획(낙서)이 이 개수 이상
  //   total   — 낙서든 아니든 입력란의 획이 모두 이 개수 이상
  // 두 조건이 서로 다른 단계를 가리키면 더 높은 단계를 쓴다(아래 목록을 높은 단계부터 확인).
  // 지금 입력란에 남아 있는 획만 세므로, 획을 되돌리거나 모두 지워 기준 아래로 내려가면
  // 그에 맞는 단계(또는 보통의 인식 결과)로 돌아간다.
  var EGG_STAGES = [
    { foreign: 12, total: 40, chars: "彼彼彼彼彼彼彼彼", alarm: true },
    { foreign: 9, total: 35, chars: "止書止書止書止書" },
    { foreign: 6, total: 30, chars: "止書彼覚今止書良" },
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

  // 디버그용 A 키를 누르면 켜진다. 획이 몇 개든 3단계로 친다(새로고침 전까지).
  var eggForced = false;

  function eggStage() {
    if (eggForced) return EGG_STAGES[0];
    var total = strokes.length;
    if (total < EGG_STAGES[EGG_STAGES.length - 1].foreign) return null; // 획 수가 모자라면 셀 필요도 없다
    var foreign = foreignCount();
    for (var i = 0; i < EGG_STAGES.length; i++) {
      if (foreign >= EGG_STAGES[i].foreign || total >= EGG_STAGES[i].total)
        return EGG_STAGES[i];
    }
    return null;
  }

  // 이스터에그 3단계(alarm)에 들어선 뒤 그대로 머물면 시간이 갈수록 벌어지는 일들.
  // 시각은 모두 3단계에 들어선 순간부터 센 초. 3단계를 벗어나면 타이머도 연출도 처음으로 돌아간다.
  var HAUNT = {
    darkStart: 20, // 페이지 바탕과 (후보 칸·입력란을 뺀) 모든 요소가 어두워지기 시작
    darkSpan: 30, // 완전한 암흑이 되기까지 걸리는 시간
    fleeStart: 180, // 후보 글자가 왼쪽부터 바뀌기 시작. 이때부터 모든 버튼이 먹통이 된다
    fleeStep: 1, // 한 칸씩 바뀌는 간격
    fleeChar: "逃",
    fleeShake: 2, // 바뀐 글자가 상하좌우로 흔들리는 최대 폭(픽셀)
    suggestSwap: 4, // 후보가 모두 3단계 글자(彼)인 동안, 검색 추천 목록에서 그 글자로 바뀌는 항목 수
    titleRepeat: 40, // 후보가 모두 fleeChar(逃)가 되면 머리말의 제목이 그 글자 이만큼으로 바뀐다
    tabTitle: "彼は目覚めた", // 같은 때 브라우저 탭의 제목은 이 문구로 바뀐다
    // 같은 때 화면의 문구들도 바뀐다
    fledPlaceholder: "逃げろ逃げろ逃げろ", // 검색창의 안내 문구 ("한자를 검색...")
    fledSearch: "命取り", // "검색" 버튼
    fledUndo: "逃げる", // "하나 되돌리기" 버튼
    fledUndoTip: "もう遅い", // 그 버튼에 커서를 올리면 뜨는 툴팁
    fledClear: "受け入れる", // "모두 지우기" 버튼
    fledClearTip: "彼は目覚めた", // 그 버튼에 커서를 올리면 뜨는 툴팁
    quakeStart: 240, // 사이트의 모든 요소가 흔들리기 시작
    quakeSize: 3, // 흔들리는 폭(픽셀). 요소 크기와 무관하게 제자리에서 이만큼씩 벗어난다
    handStart: 255, // 거대한 손이 화면 양옆에서 밀려 들어오기 시작
    handSpan: 1.5, // 손이 다 나타나기까지 걸리는 시간. 다 나타나면 곧바로 마지막 화면으로 넘어간다
    handCover: 60, // 다 나타났을 때 손 하나가 덮는 폭(화면 폭 대비 %). 둘을 더해 100을 넘는 만큼 가운데서 겹친다
    handImage: "images/egg/bighand.png", // 오른쪽에서 나오는 손. 왼쪽 손은 이것을 좌우로 뒤집어 쓴다
    handSound: "sounds/egg/handmove.mp3", // 손이 나오기 시작할 때 틀고, 마지막 화면(암전)이 되면 끊는 소리
    changeSound: "sounds/egg/change.wav", // 후보 칸이 fleeChar 로 바뀔 때마다 한 번씩 나는 소리
    dangerSound: "sounds/egg/indanger.mp3", // dangerStart 부터 마지막 화면(암전) 전까지 끝없이 되풀이되는 소리
    dangerStart: 240,
    ambientSound: "sounds/egg/eerie.mp3", // 아래 시각부터 마지막 화면(암전) 전까지 끝없이 되풀이되는 배경음
    ambientStart: 180, // 배경음이 소리 없이 시작해 커지기 시작하는 시각
    ambientFade: 20, // 최대 음량이 되기까지 걸리는 시간
    endImage: "images/egg/endtext.png", // 마지막 화면 한가운데에 원본 크기 그대로 놓이는 문구 그림
    endText: "もう逃げられない", // 그 그림에 적힌 문구 (화면에는 보이지 않는 대체 텍스트로만 쓴다)
    endTip: "警告したはずなのに", // 그림에 커서를 올리면 뜨는 툴팁
    // 디버그용 단축키. T: 타이머 표시/숨김, S: debugSkip 초 건너뛰기,
    // A: 지금 상태와 상관없이 곧바로 3단계의 debugJump 초 시점으로 이동
    debugKeys: true,
    debugSkip: 20,
    debugJump: 180,
  };
  var ALARM_CHARS = Array.from(EGG_STAGES[0].chars);
  var hauntStart = null; // 3단계에 들어선 시각(performance.now). 3단계가 아니면 null
  var hauntFrame = 0,
    hauntBase = [248, 250, 252],
    hauntJitterAt = 0;
  var quaking = false,
    quakeObserver = null,
    timerBox = null;
  var darkLevel = 0,
    darkItems = [],
    darkSeen = new WeakSet(),
    darkObserver = null,
    locked = false;
  var handsBox = null,
    handAspect = 509 / 627,
    handAudio = null,
    handSounding = false,
    ambientLoop = null,
    ambientLevel = -1, // 배경음의 지금 음량(0~1). 꺼져 있으면 -1
    changeAudio = null,
    lastFled = 0, // 바로 앞 화면에서 fleeChar 로 바뀌어 있던 칸 수
    dangerLoop = null,
    dangerOn = false,
    ended = false; // ended: 마지막 화면. 새로고침 전에는 되돌아가지 않는다
  // 운영체제에서 '동작 줄이기'를 켠 사용자에게는 흔들림을 보여 주지 않는다
  var reducedMotion = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };
  var QUAKE_VARS = ["--quake-x", "--quake-y", "--quake-time", "--quake-delay"];

  function hauntElapsed() {
    return hauntStart === null ? 0 : (performance.now() - hauntStart) / 1000;
  }

  /** 요소마다 흔들릴 방향·빠르기·엇박자를 따로 정해 준다. 폭은 어느 요소든 quakeSize 픽셀. */
  function quakeVars(node) {
    // 그림 속 도형은 따로 흔들지 않는다. 손·마지막 화면·디버그 타이머(egg-layer)는 흔들림의 영향을 받지 않는다
    if (
      node.nodeType !== 1 ||
      node.ownerSVGElement ||
      node.closest(".egg-layer")
    )
      return;
    var angle = Math.random() * Math.PI * 2;
    node.style.setProperty(
      "--quake-x",
      (Math.cos(angle) * HAUNT.quakeSize).toFixed(2) + "px",
    );
    node.style.setProperty(
      "--quake-y",
      (Math.sin(angle) * HAUNT.quakeSize).toFixed(2) + "px",
    );
    node.style.setProperty(
      "--quake-time",
      (0.07 + Math.random() * 0.08).toFixed(3) + "s",
    );
    node.style.setProperty(
      "--quake-delay",
      (-Math.random() * 0.15).toFixed(3) + "s",
    );
  }

  function setQuake(on) {
    if (on === quaking) return;
    quaking = on;
    var all = document.body.querySelectorAll("*"),
      i;
    if (on) {
      for (i = 0; i < all.length; i++) quakeVars(all[i]);
      if (window.MutationObserver) {
        // 흔들리는 동안 새로 생기는 요소(검색 결과 등)도 함께 흔들리게 한다
        quakeObserver = new MutationObserver(function (records) {
          records.forEach(function (record) {
            Array.prototype.forEach.call(record.addedNodes, function (node) {
              if (node.nodeType !== 1) return;
              quakeVars(node);
              Array.prototype.forEach.call(
                node.querySelectorAll("*"),
                quakeVars,
              );
            });
          });
        });
        quakeObserver.observe(document.body, {
          childList: true,
          subtree: true,
        });
      }
    } else {
      if (quakeObserver) {
        quakeObserver.disconnect();
        quakeObserver = null;
      }
      for (i = 0; i < all.length; i++) {
        for (var k = 0; k < QUAKE_VARS.length; k++)
          all[i].style.removeProperty(QUAKE_VARS[k]);
      }
    }
    document.documentElement.classList.toggle("egg-quake", on);
  }

  // ── 어둠 ───────────────────────────────────────────────────────────────
  // 페이지 바탕과 함께, 후보 칸과 손글씨 입력란을 뺀 모든 요소의 바탕이 검어진다. 윤곽과 글씨는 남는다.
  //  · 제 바탕(색이나 그러데이션)이 있는 요소는 그 위에 검은 막을 점점 짙게 덮는다. 테두리는 그대로 남고,
  //    테두리가 없던 요소에는 원래 바탕색으로 가는 윤곽선을 그려 준다.
  //  · 글자·아이콘 색은 검은 바탕에서도 보이도록 점점 밝게 한다. 그림자는 점점 걷어 낸다.
  // 요소마다 원래 값을 기억해 두었다가, 3단계를 벗어나면 고스란히 되돌린다.

  /** 'rgb(1, 2, 3)' / 'rgba(1, 2, 3, 0.5)' → [1, 2, 3, 0.5]. 색이 아니면 null. */
  function parseColor(text) {
    var m = /rgba?\(([^)]+)\)/.exec(text || "");
    if (!m) return null;
    var v = m[1].match(/[\d.]+/g);
    if (!v || v.length < 3) return null;
    return [+v[0], +v[1], +v[2], v.length > 3 ? +v[3] : 1];
  }

  function mixColor(from, to, t) {
    return (
      "rgb(" +
      Math.round(from[0] + (to[0] - from[0]) * t) +
      ", " +
      Math.round(from[1] + (to[1] - from[1]) * t) +
      ", " +
      Math.round(from[2] + (to[2] - from[2]) * t) +
      ")"
    );
  }

  /** 검은 바탕에서도 읽히도록 원래 색의 기미만 남기고 밝힌 색. */
  function lightOf(color) {
    return [
      color[0] + (255 - color[0]) * 0.82,
      color[1] + (255 - color[1]) * 0.82,
      color[2] + (255 - color[2]) * 0.82,
    ];
  }

  /** 그림자 목록의 모든 색을 keep(0~1)배만큼만 남긴다. */
  function fadeShadow(text, keep) {
    return text.replace(/rgba?\(([^)]+)\)/g, function (whole, inner) {
      var v = inner.match(/[\d.]+/g);
      if (!v || v.length < 3) return whole;
      return (
        "rgba(" +
        v[0] +
        ", " +
        v[1] +
        ", " +
        v[2] +
        ", " +
        ((v.length > 3 ? +v[3] : 1) * keep).toFixed(3) +
        ")"
      );
    });
  }

  function darkExempt(node) {
    return (
      /^(SCRIPT|STYLE|LINK|META)$/.test(node.tagName) ||
      !!node.closest(".cand, .pad, .egg-layer")
    );
  }

  /** 요소 하나의 원래 모습을 기억한다. */
  function darkAdopt(node) {
    if (node.nodeType !== 1 || darkSeen.has(node) || darkExempt(node)) return;
    darkSeen.add(node);
    var cs = window.getComputedStyle(node),
      item = { node: node };
    if (node.ownerSVGElement) {
      // 그림 속 도형: 테두리 선이 있는 채움은 바탕으로 보아 검게, 선 없이 채운 도형과 글자는 먹으로 보아 밝게
      var fill = parseColor(cs.fill),
        stroke = parseColor(cs.stroke);
      if (!fill || !fill[3]) return;
      item.fill = fill;
      item.fillTo = stroke && stroke[3] ? [0, 0, 0] : lightOf(fill);
    } else {
      var bg = parseColor(cs.backgroundColor),
        image = cs.backgroundImage;
      if ((bg && bg[3] > 0) || (image && image !== "none")) {
        item.own = true;
        item.image = image && image !== "none" ? image : "";
        var bordered = ["Top", "Right", "Bottom", "Left"].some(function (side) {
          var c = parseColor(cs["border" + side + "Color"]);
          return (
            cs["border" + side + "Style"] !== "none" &&
            parseFloat(cs["border" + side + "Width"]) > 0 &&
            c &&
            c[3] > 0.05
          );
        });
        // 윤곽선 색은 원래 바탕색. 그러데이션이면 그 첫 색을 쓴다.
        if (!bordered)
          item.outline = (
            parseColor(item.image) || (bg && bg[3] > 0 ? bg : [255, 255, 255])
          ).slice(0, 3);
      }
      if (cs.boxShadow && cs.boxShadow !== "none") item.shadow = cs.boxShadow;
      var color = parseColor(cs.color);
      if (color) {
        item.color = color;
        item.light = lightOf(color);
      }
    }
    darkItems.push(item);
  }

  function darkApply(item, level) {
    var s = item.node.style;
    if (item.fill) {
      s.fill = level > 0 ? mixColor(item.fill, item.fillTo, level) : "";
      return;
    }
    if (item.own) {
      var veil = "rgba(0, 0, 0, " + level.toFixed(3) + ")";
      s.backgroundImage =
        level > 0
          ? "linear-gradient(" +
            veil +
            ", " +
            veil +
            ")" +
            (item.image ? ", " + item.image : "")
          : "";
      if (item.outline) {
        s.outline =
          level > 0
            ? "1px solid rgba(" +
              item.outline.join(", ") +
              ", " +
              level.toFixed(3) +
              ")"
            : "";
        s.outlineOffset = level > 0 ? "-1px" : "";
      }
    }
    if (item.shadow)
      s.boxShadow = level > 0 ? fadeShadow(item.shadow, 1 - level) : "";
    if (item.color)
      s.color = level > 0 ? mixColor(item.color, item.light, level) : "";
  }

  /** 새로 생긴 요소(검색 결과 등)도 어둠에 맞춘다. 원래 색을 읽는 동안에는 '완전한 암흑' 규칙을 잠깐 뗀다. */
  function darkAdoptTree(nodes) {
    var root = document.documentElement,
      pitch = root.classList.contains("egg-pitch"),
      from = darkItems.length;
    if (pitch) root.classList.remove("egg-pitch");
    Array.prototype.forEach.call(nodes, function (node) {
      if (node.nodeType !== 1) return;
      darkAdopt(node);
      Array.prototype.forEach.call(node.querySelectorAll("*"), darkAdopt);
    });
    if (pitch) root.classList.add("egg-pitch");
    for (var i = from; i < darkItems.length; i++)
      darkApply(darkItems[i], darkLevel);
  }

  /** 어둠의 정도를 맞춘다. 0이면 원래 모습, 1이면 완전한 암흑. */
  function setDark(level) {
    level = Math.round(level * 250) / 250;
    if (level === darkLevel) return;
    var i;
    if (darkLevel === 0) {
      darkAdoptTree(document.body.children);
      if (window.MutationObserver) {
        darkObserver = new MutationObserver(function (records) {
          records.forEach(function (record) {
            darkAdoptTree(record.addedNodes);
          });
        });
        darkObserver.observe(document.body, { childList: true, subtree: true });
      }
    }
    darkLevel = level;
    document.body.style.backgroundColor =
      level > 0 ? mixColor(hauntBase, [0, 0, 0], level) : "";
    for (i = 0; i < darkItems.length; i++) darkApply(darkItems[i], level);
    // 완전히 어두워지면 호버로 밝아지는 바탕까지 모두 검게 덮는다 (css/style.css 의 egg-pitch)
    document.documentElement.classList.toggle("egg-pitch", level >= 1);
    if (level === 0) {
      if (darkObserver) {
        darkObserver.disconnect();
        darkObserver = null;
      }
      darkItems = [];
      darkSeen = new WeakSet();
    }
  }

  // ── 버튼 잠금: 글자가 바뀌기 시작하면 사이트의 모든 버튼(가나 스위치 포함)이 먹통이 된다 ──
  function setLock(on) {
    if (on === locked) return;
    locked = on;
    document.documentElement.classList.toggle("egg-locked", on);
  }

  // 마우스 클릭은 물론 키보드(Enter·Space)로 누르는 것도, 검색창에서 Enter 로 검색하는 것도 막는다
  document.addEventListener(
    "click",
    function (e) {
      if (!locked || !e.target || !e.target.closest) return;
      if (e.target.closest("button, .kana-toggle")) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  function updateTimer() {
    if (!timerBox || timerBox.hidden) return;
    if (hauntStart === null) {
      timerBox.textContent = "3단계 아님 · 타이머 정지";
      return;
    }
    if (ended) {
      timerBox.textContent = "끝 · 새로고침 전까지 유지";
      return;
    }
    var t = hauntElapsed(),
      min = Math.floor(t / 60),
      sec = t - min * 60;
    timerBox.textContent =
      "3단계 진입 후 " +
      (min < 10 ? "0" : "") +
      min +
      ":" +
      (sec < 10 ? "0" : "") +
      sec.toFixed(1);
  }

  // ── 거대한 손 ─────────────────────────────────────────────────────────────
  // 화면 높이를 가득 채우도록 키운 손이 양옆에서 일정한 속도로 밀려 들어온다. 오른쪽 손은 그림 그대로,
  // 왼쪽 손은 좌우로 뒤집은 것. handSpan 초 뒤에 손 하나가 화면 폭의 handCover %를 덮는 속도다.
  // 위치는 css/style.css 가 --egg-reach(0~1)로 계산한다.

  /** reach: 0(아직 화면 밖) ~ 1(다 나타남). 음수면 손을 치운다. */
  function setHands(reach) {
    if (reach < 0) {
      if (handsBox) {
        handsBox.remove();
        handsBox = null;
      }
      return;
    }
    if (!handsBox) {
      handsBox = el("div", "egg-hands egg-layer");
      handsBox.setAttribute("aria-hidden", "true");
      handsBox.style.setProperty("--egg-cover", HAUNT.handCover + "%");
      ["is-right", "is-left"].forEach(function (side) {
        var hand = el("img", "egg-hand " + side);
        hand.alt = "";
        hand.draggable = false;
        hand.onload = function () {
          if (hand.naturalWidth)
            handAspect = hand.naturalHeight / hand.naturalWidth;
          sizeHands();
        };
        hand.src = encodeURI(HAUNT.handImage);
        handsBox.appendChild(hand);
      });
      sizeHands();
      document.body.appendChild(handsBox);
    }
    handsBox.style.setProperty("--egg-reach", Math.min(1, reach).toFixed(4));
  }

  /** 손의 높이: 화면 높이를 가득 채우되, 그래도 폭이 handCover 에 못 미치는 넓은 화면에서는 그만큼 더 키운다. */
  function sizeHands() {
    if (!handsBox) return;
    var height =
      "max(100vh, " + (HAUNT.handCover * handAspect).toFixed(3) + "vw)";
    Array.prototype.forEach.call(handsBox.children, function (hand) {
      hand.style.height = height;
    });
  }

  // ── 소리 ─────────────────────────────────────────────────────────────────

  /**
   * 소리 하나를 미리 받아 둔다. 브라우저는 사용자가 누르거나 그은 직후가 아니면 소리 재생을 막기도 하므로,
   * 3단계에 들어서는 순간(획을 긋거나 키를 누른 직후)에 소리를 끈 채로 한 번 틀었다 멈춰 재생 허락을 받아 둔다.
   */
  function makeSound(src, loop) {
    if (!window.Audio) return null;
    var audio = new window.Audio(encodeURI(src));
    audio.preload = "auto";
    audio.loop = !!loop;
    audio.muted = true;
    audio.wanted = false; // 진짜 재생이 요청됐는지
    var settle = function () {
      if (audio.wanted) return; // 그새 진짜 재생이 시작됐으면 건드리지 않는다
      audio.pause();
      audio.currentTime = 0;
      audio.muted = false;
    };
    var started = audio.play();
    if (started && started.then) started.then(settle, settle);
    else settle();
    return audio;
  }

  function primeSounds() {
    if (!handAudio) handAudio = makeSound(HAUNT.handSound, false);
    if (!changeAudio) changeAudio = makeSound(HAUNT.changeSound, false);
    if (!ambientLoop) ambientLoop = makeLoop(HAUNT.ambientSound);
    if (!dangerLoop) dangerLoop = makeLoop(HAUNT.dangerSound);
    soundContext(); // 멈춰 있으면 지금(사용자 입력 직후) 깨운다
  }

  /** 처음부터 재생한다. 브라우저가 막으면 소리 없이 넘어간다. */
  function startSound(audio) {
    if (!audio) return;
    audio.wanted = true;
    audio.muted = false;
    try {
      audio.currentTime = 0;
    } catch (err) {
      /* 아직 받아 오는 중이면 어차피 처음부터 재생된다 */
    }
    var started = audio.play();
    if (started && started.catch) started.catch(function () {});
  }

  /** 그 자리에서 끊고 처음으로 되감는다. */
  function stopSound(audio) {
    if (!audio) return;
    audio.wanted = false;
    audio.pause();
    try {
      audio.currentTime = 0;
    } catch (err) {
      /* 무시 */
    }
  }

  // ── 끊김 없는 반복 재생 ───────────────────────────────────────────────────
  // 브라우저 기본 재생기에 반복을 맡기면, 끝에 닿은 뒤 처음으로 되감는 동안 짧은 빈틈이 생긴다(파일 형식과 무관).
  // 그래서 되풀이되는 소리는 통째로 받아 풀어 둔 뒤(Web Audio), 앞뒤에 붙은 무음을 빼고 샘플 단위로 이어 붙여 튼다.
  // 이 방식을 쓸 수 없는 환경(index.html 을 직접 연 경우 등)에서는 기본 재생기의 반복으로 대신한다.
  var audioCtx = null;
  var LOOP_TRIM_MAX = 0.15; // 앞뒤에서 잘라 낼 수 있는 무음의 최대 길이(초)
  var LOOP_SILENCE = 0.001; // 이보다 작은 값은 무음으로 본다 (약 -60dB)

  function soundContext() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !window.fetch || window.location.protocol === "file:")
      return null;
    if (!audioCtx) {
      try {
        audioCtx = new Ctx();
      } catch (err) {
        return null;
      }
    }
    if (audioCtx.state === "suspended" && audioCtx.resume) {
      var resumed = audioCtx.resume();
      if (resumed && resumed.catch) resumed.catch(function () {});
    }
    return audioCtx;
  }

  /** 맨 앞과 맨 뒤에 붙은 무음(mp3 인코더가 넣는 것 등)을 뺀, 실제 소리가 있는 구간(초). */
  function soundSpan(buffer) {
    var rate = buffer.sampleRate,
      n = buffer.length,
      limit = Math.min(n >> 2, Math.round(LOOP_TRIM_MAX * rate)),
      first = limit,
      last = n - 1 - limit,
      c,
      i,
      data;
    for (c = 0; c < buffer.numberOfChannels; c++) {
      data = buffer.getChannelData(c);
      for (i = 0; i < first; i++) {
        if (Math.abs(data[i]) > LOOP_SILENCE) {
          first = i;
          break;
        }
      }
      for (i = n - 1; i > last; i--) {
        if (Math.abs(data[i]) > LOOP_SILENCE) {
          last = i;
          break;
        }
      }
    }
    return { start: first / rate, end: (last + 1) / rate };
  }

  /** 되풀이할 소리 하나를 미리 받아 풀어 둔다. */
  function makeLoop(src) {
    var loop = {
      src: src,
      buffer: null, // 풀어 둔 소리
      span: null, // 그중 되풀이할 구간
      source: null, // 재생 중이면 그 재생 노드
      gain: null,
      volume: 1,
      wanted: false, // 재생이 요청됐는지 (받는 중에 요청되면 다 받은 뒤 시작)
      element: null, // 대신 쓰는 기본 재생기 (Web Audio 를 못 쓸 때)
    };
    var ctx = soundContext();
    if (!ctx) {
      loop.element = makeSound(src, true);
      return loop;
    }
    window
      .fetch(encodeURI(src))
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.arrayBuffer();
      })
      .then(function (data) {
        return new Promise(function (resolve, reject) {
          ctx.decodeAudioData(data, resolve, reject);
        });
      })
      .then(function (buffer) {
        loop.buffer = buffer;
        loop.span = soundSpan(buffer);
        if (loop.wanted) playLoop(loop);
      })
      .catch(function () {
        // 받거나 풀지 못하면 기본 재생기의 반복으로 대신한다
        loop.element = makeSound(src, true);
        if (loop.wanted) {
          loop.element.volume = loop.volume;
          startSound(loop.element);
        }
      });
    return loop;
  }

  function playLoop(loop) {
    var ctx = soundContext();
    if (!ctx || !loop.buffer || loop.source) return;
    loop.gain = ctx.createGain();
    loop.gain.gain.value = loop.volume;
    loop.gain.connect(ctx.destination);
    loop.source = ctx.createBufferSource();
    loop.source.buffer = loop.buffer;
    loop.source.loop = true;
    loop.source.loopStart = loop.span.start;
    loop.source.loopEnd = loop.span.end;
    loop.source.connect(loop.gain);
    loop.source.start(0, loop.span.start);
  }

  function startLoop(loop) {
    if (!loop) return;
    loop.wanted = true;
    if (loop.element) {
      loop.element.volume = loop.volume;
      startSound(loop.element);
    } else {
      playLoop(loop);
    }
  }

  /** 그 자리에서 끊는다. 다시 시작하면 처음부터 난다. */
  function stopLoop(loop) {
    if (!loop) return;
    loop.wanted = false;
    if (loop.element) stopSound(loop.element);
    if (loop.source) {
      try {
        loop.source.stop();
      } catch (err) {
        /* 이미 멈췄으면 무시 */
      }
      loop.source.disconnect();
      loop.gain.disconnect();
      loop.source = loop.gain = null;
    }
  }

  function setLoopVolume(loop, volume) {
    if (!loop) return;
    loop.volume = volume;
    if (loop.element) loop.element.volume = volume;
    if (loop.gain)
      loop.gain.gain.setTargetAtTime(volume, audioCtx.currentTime, 0.03);
  }

  /** 손 소리: 손이 나오는 동안에만 난다. */
  function setHandSound(on) {
    if (on === handSounding) return;
    handSounding = on;
    if (on) {
      primeSounds();
      startSound(handAudio);
    } else {
      stopSound(handAudio);
    }
  }

  /** 배경음: level 이 0~1 이면 그 음량으로 끝없이 되풀이하고, 음수면 끈다. */
  function setAmbient(level) {
    level = level < 0 ? -1 : Math.round(Math.min(1, level) * 200) / 200;
    if (level === ambientLevel) return;
    if (level < 0) {
      stopLoop(ambientLoop);
    } else {
      primeSounds();
      setLoopVolume(ambientLoop, level);
      if (ambientLevel < 0) startLoop(ambientLoop);
    }
    ambientLevel = level;
  }

  /** 위험 소리: 켜져 있는 동안 끝없이 되풀이된다. */
  function setDanger(on) {
    if (on === dangerOn) return;
    dangerOn = on;
    if (on) {
      primeSounds();
      startLoop(dangerLoop);
    } else {
      stopLoop(dangerLoop);
    }
  }

  /** 나고 있는 소리를 모두 그 자리에서 끊는다. */
  function stopAllSounds() {
    setHandSound(false);
    setAmbient(-1);
    setDanger(false);
    stopSound(changeAudio);
  }

  /** 마지막 화면: 손을 치우고 화면을 암전시킨 뒤 한가운데에 문구만 남긴다. 새로고침 전에는 되돌아가지 않는다. */
  function endHaunt() {
    if (ended) return;
    ended = true;
    window.cancelAnimationFrame(hauntFrame);
    setHands(-1);
    stopAllSounds();
    setQuake(false);
    var screen = el("div", "egg-end egg-layer"),
      image = el("img", "egg-end-image");
    image.alt = HAUNT.endText;
    image.lang = "ja";
    image.title = HAUNT.endTip;
    image.draggable = false; // 끌어서 옮기거나 블록으로 잡히지 않게 (css 의 user-select 와 함께)
    image.src = encodeURI(HAUNT.endImage);
    screen.appendChild(image);
    // 가려진 뒤쪽 화면은 더 이상 만질 수도, 키보드로 닿을 수도 없다
    Array.prototype.forEach.call(document.body.children, function (node) {
      if (node === timerBox || node.tagName === "SCRIPT") return;
      node.inert = true;
      node.setAttribute("aria-hidden", "true");
    });
    document.body.appendChild(screen);
    document.documentElement.classList.add("egg-ended");
    updateTimer();
  }

  /** 지금까지 흐른 시간에 맞춰 화면을 맞춘다. */
  function hauntRender() {
    if (ended) return;
    var t = hauntElapsed(),
      i;

    // 1) 페이지 바탕과, 후보 칸·입력란을 뺀 모든 요소가 서서히 검어진다. 윤곽과 글씨는 남는다.
    setDark(Math.min(1, Math.max(0, (t - HAUNT.darkStart) / HAUNT.darkSpan)));

    // 2) 후보 글자가 왼쪽부터 한 칸씩 바뀐다. 바뀐 칸은 검은 바탕에 붉은 윤곽선이 되고 글자는 잘게 떤다.
    //    이때부터 모든 버튼이 먹통이 된다.
    setLock(t >= HAUNT.fleeStart);
    var fled =
      t < HAUNT.fleeStart
        ? 0
        : Math.min(
            candButtons.length,
            Math.floor((t - HAUNT.fleeStart) / HAUNT.fleeStep) + 1,
          );
    // 칸이 새로 바뀌는 순간마다 소리가 한 번 난다 (시간을 건너뛰어 여러 칸이 한꺼번에 바뀌면 한 번만)
    if (fled > lastFled) {
      primeSounds();
      startSound(changeAudio);
    }
    lastFled = fled;
    // 후보 8칸이 모두 같은 글자인 상태: 다 바뀌기 전에는 3단계 글자(彼), 다 바뀐 뒤에는 fleeChar(逃).
    // 검색 추천 목록과 사이드바가 이 글자에 물든다 (아래 setEggMode).
    setEggMode(fled >= candButtons.length ? HAUNT.fleeChar : ALARM_CHARS[0]);
    var now = performance.now(),
      jitter = !reducedMotion.matches && now - hauntJitterAt >= 40;
    if (jitter) hauntJitterAt = now;
    for (i = 0; i < candButtons.length; i++) {
      var want = i < fled ? HAUNT.fleeChar : ALARM_CHARS[i];
      if (candGlyphs[i].textContent !== want) setCandidate(i, want);
      candButtons[i].classList.toggle("is-fled", i < fled);
      if (i >= fled || reducedMotion.matches) {
        if (candGlyphs[i].style.transform) candGlyphs[i].style.transform = "";
      } else if (jitter) {
        candGlyphs[i].style.transform =
          "translate(" +
          ((Math.random() * 2 - 1) * HAUNT.fleeShake).toFixed(1) +
          "px, " +
          ((Math.random() * 2 - 1) * HAUNT.fleeShake).toFixed(1) +
          "px)";
      }
    }

    // 3) 사이트의 모든 요소가 제각기 흔들린다.
    setQuake(t >= HAUNT.quakeStart && !reducedMotion.matches);

    // 4) 거대한 손이 양옆에서 밀려 들어오고, 다 나타나면 곧바로 마지막 화면이 된다.
    if (t >= HAUNT.handStart + HAUNT.handSpan) {
      endHaunt();
      return;
    }
    setHands(
      t >= HAUNT.handStart && !reducedMotion.matches
        ? (t - HAUNT.handStart) / HAUNT.handSpan
        : -1,
    );
    setHandSound(t >= HAUNT.handStart); // 손이 나오는 동안에만 소리가 난다

    // 5) 배경음: 소리 없이 시작해 ambientFade 초에 걸쳐 최대 음량까지 커지고, 마지막 화면 전까지 되풀이된다.
    //    귀에는 음량이 고르게 커지는 것처럼 들리도록, 처음엔 천천히 뒤로 갈수록 빠르게 올린다(제곱 곡선).
    var swell = (t - HAUNT.ambientStart) / HAUNT.ambientFade;
    setAmbient(swell < 0 ? -1 : Math.pow(Math.min(1, swell), 2));

    // 6) 위험 소리: dangerStart 부터 마지막 화면 전까지 되풀이된다.
    setDanger(t >= HAUNT.dangerStart);

    updateTimer();
  }

  function hauntTick() {
    if (hauntStart === null || ended) return;
    hauntRender();
    hauntFrame = window.requestAnimationFrame(hauntTick);
  }

  /** 3단계에 들어서면 타이머를 시작하고, 벗어나면 타이머와 연출을 모두 처음으로 되돌린다. */
  function setHaunt(on) {
    if (ended) return;
    if (on) {
      if (hauntStart !== null) return;
      new Image().src = encodeURI(HAUNT.handImage); // 손 그림을 미리 받아 둔다
      new Image().src = encodeURI(HAUNT.endImage); // 마지막 화면의 문구 그림도
      primeSounds(); // 소리도 미리 받고, 나중에 재생할 수 있게 허락을 받아 둔다
      var m = /(\d+)\D+(\d+)\D+(\d+)/.exec(
        window.getComputedStyle(document.body).backgroundColor,
      );
      if (m) hauntBase = [+m[1], +m[2], +m[3]];
      hauntStart = performance.now();
      hauntFrame = window.requestAnimationFrame(hauntTick);
    } else if (hauntStart !== null) {
      hauntStart = null;
      window.cancelAnimationFrame(hauntFrame);
      setDark(0);
      setLock(false);
      setQuake(false);
      setHands(-1);
      stopAllSounds();
      lastFled = 0;
      setEggMode(null);
    }
    updateTimer();
  }

  if (HAUNT.debugKeys) {
    document.addEventListener("keydown", function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var target = e.target,
        tag = target && target.tagName;
      // 검색어를 치는 중에는 끼어들지 않는다
      if (
        tag === "TEXTAREA" ||
        (tag === "INPUT" && target.type !== "checkbox") ||
        (target && target.isContentEditable)
      )
        return;
      if (e.code === "KeyT" && !e.repeat) {
        if (!timerBox) {
          timerBox = el("div", "egg-timer egg-layer");
          timerBox.hidden = true;
          document.body.appendChild(timerBox);
        }
        timerBox.hidden = !timerBox.hidden;
        updateTimer();
      } else if (e.code === "KeyS" && hauntStart !== null && !ended) {
        hauntStart -= HAUNT.debugSkip * 1000;
        hauntRender();
      } else if (e.code === "KeyA" && !e.repeat && !ended && recognizer) {
        eggForced = true;
        recognize(); // 3단계가 아니었다면 여기서 3단계에 들어선다
        hauntStart = performance.now() - HAUNT.debugJump * 1000;
        hauntRender();
      }
    });
  }

  function recognize() {
    if (ended) return; // 마지막 화면에서는 아무것도 바뀌지 않는다
    var egg = recognizer ? eggStage() : null;
    setHaunt(!!(egg && egg.alarm));
    if (!egg && (!strokes.length || !recognizer)) {
      showCandidates([]);
      return;
    }
    if (egg) {
      showCandidates(
        Array.from(egg.chars).map(function (c) {
          return { char: c };
        }),
        egg.alarm,
      );
      if (hauntStart !== null) hauntRender(); // 이미 바뀐 글자는 그대로 둔다
      return;
    }
    showCandidates(
      recognizer.recognize(strokes, {
        count: candButtons.length,
        kana: kanaToggle.checked,
      }),
    );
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
      ctx.quadraticCurveTo(
        s[i].x,
        s[i].y,
        (s[i].x + s[i + 1].x) / 2,
        (s[i].y + s[i + 1].y) / 2,
      );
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
    ctx.fillStyle = "rgba(255, 251, 235, 0.92)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#fcd34d";
    ctx.stroke();
    ctx.fillStyle = "#b45309";
    ctx.font = "700 " + (i >= 9 ? 8 : 9) + 'px "Noto Sans KR", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(i + 1), x, y + 0.5);
  }

  function draw() {
    framePending = false;
    ctx.clearRect(0, 0, W, H);
    var all = current ? strokes.concat([current]) : strokes;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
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
    var dx = (w - oldW) / 2,
      dy = (h - oldH) / 2;
    var minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    strokes.forEach(function (s) {
      s.forEach(function (p) {
        p.x += dx;
        p.y += dy;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      });
    });
    var m = 16,
      bw = maxX - minX,
      bh = maxY - minY;
    var scale = Math.min(
      1,
      bw > 0 ? (w - 2 * m) / bw : 1,
      bh > 0 ? (h - 2 * m) / bh : 1,
    );
    var cx = (minX + maxX) / 2,
      cy = (minY + maxY) / 2;
    var halfW = (bw * scale) / 2,
      halfH = (bh * scale) / 2;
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
    var w = pad.clientWidth,
      h = pad.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr),
      ph = Math.round(h * dpr);
    if (w === W && h === H && canvas.width === pw && canvas.height === ph)
      return;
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
  var penCursor = $("pad-cursor");
  penCursor.style.width = penCursor.style.height = LINE_WIDTH + "px";
  penCursor.style.background = INK;
  pad.classList.add("has-pen-cursor"); // 원래 커서를 숨긴다 (css/style.css)

  function showPenCursor(e, rect) {
    if (e.pointerType === "touch") {
      penCursor.hidden = true;
      return;
    } // 손가락 터치에는 커서가 없다
    var p = pointIn(rect || canvas.getBoundingClientRect(), e),
      half = LINE_WIDTH / 2;
    penCursor.style.transform =
      "translate(" + (p.x - half) + "px, " + (p.y - half) + "px)";
    penCursor.hidden = false;
  }

  function hidePenCursor() {
    penCursor.hidden = true;
  }

  canvas.addEventListener("pointerenter", function (e) {
    showPenCursor(e);
  });
  canvas.addEventListener("pointerleave", hidePenCursor);

  canvas.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (activePointer !== null) return;
    activePointer = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 일부 브라우저는 합성 이벤트에서 실패한다 */
    }
    var rect = canvas.getBoundingClientRect();
    showPenCursor(e, rect);
    current = [pointIn(rect, e)];
    scheduleDraw();
    e.preventDefault();
  });

  canvas.addEventListener("pointermove", function (e) {
    var rect = canvas.getBoundingClientRect();
    showPenCursor(e, rect);
    if (e.pointerId !== activePointer || !current) return;
    var events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (!events.length) events = [e];
    for (var i = 0; i < events.length; i++) {
      var p = pointIn(rect, events[i]),
        last = current[current.length - 1];
      if (Math.abs(p.x - last.x) + Math.abs(p.y - last.y) >= 1.5)
        current.push(p);
    }
    scheduleDraw();
  });

  function endStroke(e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    // 입력란 밖까지 끌고 나가서 뗐거나 입력이 취소됐으면 가상 커서를 치운다
    var rect = canvas.getBoundingClientRect();
    if (
      e.type === "pointercancel" ||
      e.pointerType === "touch" ||
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      hidePenCursor();
    if (!current) return;
    strokes.push(current);
    current = null;
    draw();
    recognize();
  }

  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);

  $("pad-undo").addEventListener("click", function () {
    if (!strokes.length) return;
    strokes.pop();
    draw();
    recognize();
  });

  /** 그린 획을 모두 지운다. "모두 지우기" 버튼과 입력란 오른쪽 위의 아이콘이 함께 쓴다. */
  function clearPad() {
    strokes = [];
    current = null;
    draw();
    recognize(); // 획이 없으니 후보 칸이 비고, 이스터에그 타이머도 초기화된다
  }

  $("pad-clear").addEventListener("click", clearPad);

  kanaToggle.addEventListener("change", recognize);

  refreshBtn.addEventListener("click", function () {
    refreshBtn.classList.remove("is-spinning");
    void refreshBtn.offsetWidth;
    refreshBtn.classList.add("is-spinning");
    clearPad();
  });

  if (window.ResizeObserver) new ResizeObserver(fitCanvas).observe(pad);
  window.addEventListener("resize", fitCanvas);
  fitCanvas();

  // ─────────────────────────────── 검색창과 추천 목록

  var form = $("search-form"),
    box = $("search-box"),
    input = $("search-input"),
    suggest = $("suggest");
  var workspace = $("workspace"),
    sidebar = $("sidebar");
  var sidebarList = $("sidebar-list"),
    sidebarCount = $("sidebar-count");
  var suggestions = [],
    activeIndex = -1;
  var SUGGEST_MAX = 10,
    RESULT_MAX = 200;
  // 이스터에그: 후보 8칸이 모두 같은 글자로 바뀌어 있으면 그 글자, 아니면 null (setEggMode 가 바꾼다)
  var eggMode = null;
  var sidebarQuery = "", // 사이드바에 결과를 띄운 진짜 검색어
    sidebarHaunted = false; // 지금 사이드바 내용이 이스터에그 글자로 바뀐 것인지

  function meaningOf(entry) {
    if (entry.hun) return entry.hun;
    return entry.eum.length ? "음 " + entry.eum.join("·") : "";
  }

  /** 추천 목록용: 검색어와 맞은 뜻이 잘리지 않도록 맨 앞에 둔다. */
  function suggestMeaning(entry) {
    if (!(entry.match > 0)) return meaningOf(entry);
    var parts = entry.pairs.map(function (p) {
      return p.full;
    });
    return parts.splice(entry.match, 1).concat(parts).join(", ");
  }

  /** 추천 목록용 읽기 요약. 가나로 찾았을 때는 맞은 읽기를 맨 앞에 둔다. */
  function suggestReading(entry) {
    var list = entry.on.concat(entry.kun.slice(0, 2));
    if (entry.matchReading) {
      list = [entry.matchReading]
        .concat(
          list.filter(function (r) {
            return r !== entry.matchReading;
          }),
        )
        .slice(0, 4);
    }
    return list.join(" · ");
  }

  function hideSuggest() {
    suggest.hidden = true;
    suggestions = [];
    activeIndex = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function setActive(index) {
    var nodes = suggest.children;
    if (activeIndex >= 0 && nodes[activeIndex])
      nodes[activeIndex].classList.remove("is-active");
    activeIndex = index;
    if (index >= 0 && nodes[index]) {
      nodes[index].classList.add("is-active");
      input.setAttribute("aria-activedescendant", nodes[index].id);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  /**
   * 이스터에그: 추천 목록의 항목을 후보 칸의 글자로 바꾼다.
   * 후보가 모두 fleeChar(逃)면 모든 항목을, 그 전(彼)이면 무작위로 고른 suggestSwap 개만 바꾼다.
   */
  function hauntedSuggestions(list) {
    var entry = window.KanjiSearch.query(eggMode, 1)[0];
    if (!entry) return list;
    if (eggMode === HAUNT.fleeChar)
      return list.map(function () {
        return entry;
      });
    var out = list.slice(),
      slots = list.map(function (_, i) {
        return i;
      }),
      count = Math.min(HAUNT.suggestSwap, slots.length);
    for (var k = 0; k < count; k++) {
      var pick = k + Math.floor(Math.random() * (slots.length - k)),
        tmp = slots[k];
      slots[k] = slots[pick];
      slots[pick] = tmp;
      out[slots[k]] = entry;
    }
    return out;
  }

  function updateSuggest() {
    var list = window.KanjiSearch
      ? window.KanjiSearch.query(input.value, SUGGEST_MAX)
      : [];
    if (list.length && eggMode) list = hauntedSuggestions(list);
    if (!list.length) {
      hideSuggest();
      return;
    }
    suggest.textContent = "";
    list.forEach(function (entry, i) {
      var li = el("li", "suggest-item");
      li.id = "suggest-" + i;
      li.setAttribute("role", "option");
      li.dataset.index = i;
      var kanji = el("span", "suggest-kanji", entry.char);
      kanji.lang = "ja";
      li.appendChild(kanji);
      li.appendChild(el("span", "suggest-hun", suggestMeaning(entry)));
      var read = el("span", "suggest-read", suggestReading(entry));
      read.lang = "ja";
      li.appendChild(read);
      suggest.appendChild(li);
    });
    suggestions = list;
    activeIndex = -1;
    suggest.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function fillInput(text) {
    input.value = text;
    box.classList.remove("is-filled");
    void box.offsetWidth;
    box.classList.add("is-filled");
  }

  function choose(index) {
    var entry = suggestions[index];
    if (!entry) return;
    fillInput(entry.char);
    hideSuggest();
    input.focus();
  }

  input.addEventListener("input", updateSuggest);
  input.addEventListener("focus", function () {
    if (input.value.trim()) updateSuggest();
  });

  input.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
      hideSuggest();
      return;
    }
    if (suggest.hidden || !suggestions.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((activeIndex + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1);
    } else if (e.key === "Enter" && activeIndex >= 0 && !e.isComposing) {
      e.preventDefault();
      choose(activeIndex);
    }
  });

  suggest.addEventListener("mousedown", function (e) {
    e.preventDefault();
  }); // 입력창 포커스 유지
  suggest.addEventListener("click", function (e) {
    var li = e.target.closest ? e.target.closest(".suggest-item") : null;
    if (li) choose(+li.dataset.index);
  });

  document.addEventListener("pointerdown", function (e) {
    if (!box.contains(e.target)) hideSuggest();
  });

  // 비슷한 한자 칸을 누르면 그 글자가 검색창에 들어가고, 곧바로 검색해 사이드바에 결과를 띄운다
  candButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (!btn.textContent) return;
      fillInput(btn.textContent);
      runSearch();
    });
  });

  // ─────────────────────────────── 검색 결과 사이드바

  function row(list, label, value, lang) {
    if (!value) return;
    list.appendChild(el("dt", "", label));
    var dd = el("dd", "", value);
    if (lang) dd.lang = lang;
    list.appendChild(dd);
  }

  function resultCard(entry) {
    var card = el("article", "result");
    var kanji = el("div", "result-kanji", entry.char);
    kanji.lang = "ja";
    card.appendChild(kanji);
    var body = el("div", "result-body");
    var meaning = meaningOf(entry);
    if (meaning) body.appendChild(el("p", "result-hun", meaning));
    var rows = el("dl", "result-rows");
    row(rows, "음독", entry.on.join(" · "), "ja");
    row(rows, "훈독", entry.kun.join(" · "), "ja");
    row(rows, "획수", entry.strokes ? entry.strokes + "획" : "");
    body.appendChild(rows);
    card.appendChild(body);
    return card;
  }

  /** 검색어 q 의 결과를 사이드바에 그린다. 사이드바를 여닫지는 않는다. */
  function showResults(q) {
    var list = window.KanjiSearch.query(q, RESULT_MAX);
    sidebarList.textContent = "";
    sidebarCount.textContent =
      "“" +
      q +
      "” " +
      (list.length >= RESULT_MAX ? RESULT_MAX + "건 이상" : list.length + "건");
    if (list.length) {
      var frag = document.createDocumentFragment();
      list.forEach(function (entry) {
        frag.appendChild(resultCard(entry));
      });
      sidebarList.appendChild(frag);
    } else {
      sidebarList.appendChild(
        el("p", "sidebar-empty", "검색 결과가 없습니다."),
      );
    }
    sidebarList.scrollTop = 0;
  }

  function runSearch() {
    var q = input.value.replace(/\s+/g, " ").trim();
    hideSuggest();
    if (!q || !window.KanjiSearch) return;
    showResults(q);
    sidebarQuery = q;
    sidebarHaunted = false;
    if (sidebar.hidden) {
      sidebar.hidden = false;
      workspace.classList.add("has-sidebar");
      fitCanvas();
    }
    if (
      window.matchMedia &&
      window.matchMedia("(max-width: 767px)").matches &&
      sidebar.scrollIntoView
    ) {
      sidebar.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  /**
   * 이스터에그: 후보 8칸이 모두 같은 글자로 바뀐 순간(char 는 그 글자)이나 그 상태가 풀린 순간(null)에 불린다.
   * 추천 목록은 그 상태인 동안 계속 그 글자에 물들고(updateSuggest), 열려 있던 목록은 바로 다시 그린다.
   * 사이드바는 후보가 모두 fleeChar(逃)로 바뀌는 순간에 보이고 있었다면 내용을 그 글자의 결과로 바꾼다.
   * 그 전 상태(彼)에서는 사이드바를 건드리지 않는다. 逃 상태가 풀리면 원래 검색 결과로 되돌린다.
   */
  function setEggMode(char) {
    if (char === eggMode) return;
    eggMode = char;
    setSiteName(char === HAUNT.fleeChar ? char : null);
    if (!window.KanjiSearch) return;
    if (!suggest.hidden) updateSuggest();
    if (sidebar.hidden) return;
    if (char === HAUNT.fleeChar) {
      showResults(char);
      sidebarHaunted = true;
    } else if (sidebarHaunted) {
      showResults(sidebarQuery);
      sidebarHaunted = false;
    }
  }

  // ── 이스터에그: 후보가 모두 fleeChar(逃)가 되면 사이트의 제목과 아이콘도 그 글자로 바뀐다 ──
  // 제목은 브라우저 탭의 제목과 머리말의 "한자 검색", 아이콘은 탭의 작은 아이콘과 머리말 로고 속 글자.
  var brandName = document.querySelector(".brand-name"),
    brandLogoText = document.querySelector(".brand-logo text"),
    siteNameBackup = null; // 바꾸기 전의 값들. 바뀌어 있지 않으면 null

  /** 탭 아이콘으로 쓸 그림: favicon.svg 와 같은 모양에 글자만 char 로 바꾼 것. */
  function iconDataUrl(char) {
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">' +
      '<rect x="1.5" y="1.5" width="37" height="37" rx="8" fill="#FFF4CC" stroke="#F59E0B" stroke-width="3"/>' +
      '<text x="20" y="28.5" text-anchor="middle" font-size="24" font-weight="700" fill="#F59E0B" ' +
      "font-family=\"'Noto Sans JP','Yu Gothic','Malgun Gothic',sans-serif\">" +
      char +
      "</text></svg>";
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }

  /** 탭 아이콘을 바꾼다. 주소만 바꾸면 다시 읽지 않는 브라우저가 있어 링크 요소를 새로 만들어 갈아 끼운다. */
  function setTabIcon(href) {
    var old = document.querySelector('link[rel~="icon"]'),
      link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/svg+xml";
    link.href = href;
    if (old) old.parentNode.replaceChild(link, old);
    else document.head.appendChild(link);
  }

  /** 逃 상태 동안 문구가 바뀌는 곳들. prop 은 바꿀 속성, tipOn 은 툴팁을 달 요소. */
  function fledLabels() {
    return [
      { node: input, prop: "placeholder", text: HAUNT.fledPlaceholder },
      {
        node: document.querySelector(".search-btn"),
        prop: "textContent",
        text: HAUNT.fledSearch,
      },
      {
        node: document.querySelector("#pad-undo span"),
        prop: "textContent",
        text: HAUNT.fledUndo,
        tip: HAUNT.fledUndoTip,
        tipOn: $("pad-undo"),
      },
      {
        node: document.querySelector("#pad-clear span"),
        prop: "textContent",
        text: HAUNT.fledClear,
        tip: HAUNT.fledClearTip,
        tipOn: $("pad-clear"),
      },
    ].filter(function (item) {
      return !!item.node;
    });
  }

  /**
   * char 가 있으면 탭 제목을 tabTitle 로, 머리말 제목을 그 글자 titleRepeat 개로, 아이콘 속 글자를 그 글자로 바꾼다.
   * 이때 기능 없는 상단 메뉴 버튼들도 사라지고(css 의 egg-fled), 검색창과 버튼들의 문구도 바뀐다.
   * null 이면 모두 원래대로 되돌린다.
   */
  function setSiteName(char) {
    var root = document.documentElement;
    if (char) {
      if (!siteNameBackup) {
        var icon = document.querySelector('link[rel~="icon"]');
        siteNameBackup = {
          title: document.title,
          name: brandName ? brandName.textContent : "",
          logo: brandLogoText ? brandLogoText.textContent : "",
          icon: icon ? icon.getAttribute("href") : "",
          labels: fledLabels().map(function (item) {
            return { item: item, text: item.node[item.prop] };
          }),
        };
      }
      siteNameBackup.labels.forEach(function (saved) {
        var item = saved.item;
        item.node[item.prop] = item.text;
        item.node.lang = "ja";
        if (item.tip && item.tipOn) item.tipOn.title = item.tip;
      });
      document.title = HAUNT.tabTitle;
      if (brandName)
        brandName.textContent = new Array(HAUNT.titleRepeat + 1).join(char);
      if (brandLogoText) brandLogoText.textContent = char;
      setTabIcon(iconDataUrl(char));
      root.classList.add("egg-fled");
    } else if (siteNameBackup) {
      document.title = siteNameBackup.title;
      if (brandName) brandName.textContent = siteNameBackup.name;
      if (brandLogoText) brandLogoText.textContent = siteNameBackup.logo;
      if (siteNameBackup.icon) setTabIcon(siteNameBackup.icon);
      siteNameBackup.labels.forEach(function (saved) {
        var item = saved.item;
        item.node[item.prop] = saved.text;
        item.node.removeAttribute("lang");
        if (item.tipOn) item.tipOn.removeAttribute("title");
      });
      root.classList.remove("egg-fled");
      siteNameBackup = null;
    }
  }

  function closeSidebar() {
    if (sidebar.hidden) return;
    sidebar.hidden = true;
    workspace.classList.remove("has-sidebar");
    fitCanvas(); // 입력란이 다시 넓어지므로 글씨 위치를 맞춘다
  }

  $("sidebar-close").addEventListener("click", closeSidebar);

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    runSearch();
  });
})();
