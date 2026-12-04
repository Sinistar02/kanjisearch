/*
 * 한자 필기 인식 엔진 (브라우저 전용, 외부 의존성 없음)
 *
 * data/strokes.js 의 획 데이터(KanjiVG 기반)를 견본으로 삼아, 사용자가 그린 획과
 * 가장 비슷한 글자를 찾는다. 두 단계로 동작한다.
 *
 *  1단계  글자 전체를 "어느 위치에 어느 방향의 선이 얼마나 있는가"로 요약한 방향 특징
 *         벡터를 만들어 모든 견본과 비교한다. 획순·획수와 무관하다.
 *  2단계  1단계 상위 후보에 대해서만 획 대 획 거리를 계산한다. 획순이 맞을 때의
 *         정합(이어 쓴 획·끊어 쓴 획 허용)과 획순을 무시한 최적 짝짓기를 모두 구해
 *         더 나은 쪽을 쓴다.
 *
 * 두 단계의 거리를 더해 최종 순위를 정한다.
 */
(function (root) {
  'use strict';

  var P = {
    norm: 'moment',      // 정규화 방식: 'moment'(무게중심·퍼짐) 또는 'bbox'(외곽 상자)
    spread: 0.26,        // 'moment' 정규화에서 긴 쪽 표준편차를 맞추는 값
    gridFine: 10,        // 세밀한 격자 한 변의 칸 수
    gridCoarse: 5,       // 거친 격자 한 변의 칸 수
    wDir: 1.0,           // 진행 방향을 구분하는 8방향 성분의 가중치
    wOri: 0.7,           // 진행 방향을 구분하지 않는 4방향 성분의 가중치
    wCoarse: 0.8,        // 거친 격자 성분의 가중치
    dotMass: 0.04,       // 길이가 없는 점 획에 주는 최소 질량
    simplifyEps: 0.012,  // 입력 획 단순화 허용 오차 (정규화 좌표)
    shortlist: 160,      // 2단계로 넘기는 후보 수
    points: 10,          // 획 하나를 다시 표본화하는 점 수
    lambda: 1.5,         // 획 단위 거리의 가중치
    revPenalty: 0.05,    // 획을 거꾸로 그었을 때의 벌점
    mergePenalty: 0.02,  // 획을 잇거나 끊어 썼을 때의 벌점
    skipPenalty: 0.2,    // 짝이 없는 획 하나당 벌점
    orderPenalty: 0.015, // 획순을 무시한 짝짓기를 썼을 때의 벌점

    // 아래는 '한자·가나와 관련성이 매우 낮은 획' 판정(isForeignStroke)에 쓰는 값
    shapePoints: 12,        // 획 모양을 비교할 때 쓰는 점 수
    foreignMinSize: 20,     // 이보다 작은 획(점 등)은 판정하지 않는다 (입력 좌표 단위)
    foreignSimpleEps: 0.06, // 획을 꺾은선으로 단순화할 때의 허용 오차 (획 크기 대비)
    foreignSegments: 4,     // 단순화한 선분이 이 개수 이하면 평범한 획으로 본다
    foreignThreshold: 0.45, // 가장 비슷한 획 모양과의 거리가 이보다 크면 관련성이 매우 낮다고 본다
    foreignTurning: 800,    // 꺾인 각도의 합(도)이 이보다 크면 모양과 상관없이 낙서로 본다
    foreignBothTurning: 600,   // 위 두 기준에 조금씩 못 미쳐도, 꺾임이 이만큼 크면서
    foreignBothThreshold: 0.35 // 모양 거리도 이만큼 크면 낙서로 본다
  };

  // ------------------------------------------------------------------ 기하 도구

  /**
   * 획 묶음을 단위 정사각형 안으로 옮긴다. 가늘고 긴 글자(一, 丨 등)는 비율을 대체로 유지한다.
   * 기본은 먹(선 길이)의 무게중심과 퍼짐에 맞추는 방식이라, 한두 획이 길게 삐져나와도 전체가 덜 흔들린다.
   */
  function normalize(strokes) {
    return P.norm === 'bbox' ? normalizeBox(strokes) : normalizeMoment(strokes);
  }

  function normalizeMoment(strokes) {
    var L = 0, mx = 0, my = 0, sxx = 0, syy = 0, i, k, s, len, ax, ay, bx, by;
    for (i = 0; i < strokes.length; i++) {
      s = strokes[i];
      for (k = 2; k < s.length; k += 2) {
        len = Math.hypot(s[k] - s[k - 2], s[k + 1] - s[k - 1]);
        L += len;
        mx += len * (s[k] + s[k - 2]) / 2;
        my += len * (s[k + 1] + s[k - 1]) / 2;
      }
    }
    if (L < 1e-9) return normalizeBox(strokes);
    mx /= L;
    my /= L;
    for (i = 0; i < strokes.length; i++) {
      s = strokes[i];
      for (k = 2; k < s.length; k += 2) {
        ax = s[k - 2] - mx; ay = s[k - 1] - my; bx = s[k] - mx; by = s[k + 1] - my;
        len = Math.hypot(bx - ax, by - ay);
        sxx += len * (ax * ax + ax * bx + bx * bx) / 3;
        syy += len * (ay * ay + ay * by + by * by) / 3;
      }
    }
    var sdx = Math.sqrt(sxx / L), sdy = Math.sqrt(syy / L), big = Math.max(sdx, sdy);
    if (big < 1e-9) return normalizeBox(strokes);
    var g = Math.sin(Math.PI / 2 * (Math.min(sdx, sdy) / big));
    var sx = sdx >= sdy ? P.spread / sdx : (sdx > 1e-9 ? P.spread * g / sdx : 0);
    var sy = sdy >= sdx ? P.spread / sdy : (sdy > 1e-9 ? P.spread * g / sdy : 0);
    var out = new Array(strokes.length);
    for (i = 0; i < strokes.length; i++) {
      s = strokes[i];
      var o = new Float32Array(s.length);
      for (k = 0; k < s.length; k += 2) {
        o[k] = 0.5 + (s[k] - mx) * sx;
        o[k + 1] = 0.5 + (s[k + 1] - my) * sy;
      }
      out[i] = o;
    }
    return out;
  }

  function normalizeBox(strokes) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, i, k, s;
    for (i = 0; i < strokes.length; i++) {
      s = strokes[i];
      for (k = 0; k < s.length; k += 2) {
        if (s[k] < minX) minX = s[k];
        if (s[k] > maxX) maxX = s[k];
        if (s[k + 1] < minY) minY = s[k + 1];
        if (s[k + 1] > maxY) maxY = s[k + 1];
      }
    }
    var w = maxX - minX, h = maxY - minY, lng = Math.max(w, h);
    var tw = 0, th = 0;
    if (lng > 1e-9) {
      var r = Math.sin(Math.PI / 2 * (Math.min(w, h) / lng));
      tw = w >= h ? 1 : r;
      th = h >= w ? 1 : r;
    }
    var sx = w > 1e-9 ? tw / w : 0, sy = h > 1e-9 ? th / h : 0;
    var ox = (1 - tw) / 2, oy = (1 - th) / 2;
    var out = new Array(strokes.length);
    for (i = 0; i < strokes.length; i++) {
      s = strokes[i];
      var o = new Float32Array(s.length);
      for (k = 0; k < s.length; k += 2) {
        o[k] = ox + (s[k] - minX) * sx;
        o[k + 1] = oy + (s[k + 1] - minY) * sy;
      }
      out[i] = o;
    }
    return out;
  }

  /** Ramer-Douglas-Peucker 단순화. 손떨림을 없애 방향 추정을 안정시킨다. */
  function simplify(s, eps) {
    var n = s.length / 2;
    if (n < 3) return s;
    var keep = new Uint8Array(n), stack = [0, n - 1], a, b, k;
    keep[0] = keep[n - 1] = 1;
    while (stack.length) {
      b = stack.pop();
      a = stack.pop();
      var ax = s[a * 2], ay = s[a * 2 + 1], dx = s[b * 2] - ax, dy = s[b * 2 + 1] - ay;
      var len2 = dx * dx + dy * dy, best = -1, bi = -1;
      for (k = a + 1; k < b; k++) {
        var qx = s[k * 2] - ax, qy = s[k * 2 + 1] - ay, d;
        if (len2 < 1e-12) {
          d = qx * qx + qy * qy;
        } else {
          var t = (qx * dx + qy * dy) / len2;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          var ex = qx - t * dx, ey = qy - t * dy;
          d = ex * ex + ey * ey;
        }
        if (d > best) { best = d; bi = k; }
      }
      if (best > eps * eps) {
        keep[bi] = 1;
        stack.push(a, bi, bi, b);
      }
    }
    var cnt = 0;
    for (k = 0; k < n; k++) cnt += keep[k];
    var out = new Float32Array(cnt * 2), j = 0;
    for (k = 0; k < n; k++) {
      if (keep[k]) { out[j++] = s[k * 2]; out[j++] = s[k * 2 + 1]; }
    }
    return out;
  }

  /** 꺾은선을 호 길이 기준으로 K개 점으로 다시 표본화한다. */
  function resample(s, K) {
    var n = s.length / 2, out = new Float32Array(K * 2), k, i;
    var total = 0;
    for (i = 1; i < n; i++) {
      total += Math.hypot(s[i * 2] - s[i * 2 - 2], s[i * 2 + 1] - s[i * 2 - 1]);
    }
    if (total < 1e-9) {
      for (k = 0; k < K; k++) { out[k * 2] = s[0]; out[k * 2 + 1] = s[1]; }
      return out;
    }
    var step = total / (K - 1), acc = 0, target = 0, seg = 1;
    var px = s[0], py = s[1];
    out[0] = px; out[1] = py;
    k = 1;
    while (k < K - 1 && seg < n) {
      var nx = s[seg * 2], ny = s[seg * 2 + 1];
      var d = Math.hypot(nx - px, ny - py);
      target = k * step;
      if (acc + d >= target && d > 0) {
        var t = (target - acc) / d;
        px += (nx - px) * t;
        py += (ny - py) * t;
        acc = target;
        out[k * 2] = px; out[k * 2 + 1] = py;
        k++;
      } else {
        acc += d;
        px = nx; py = ny;
        seg++;
      }
    }
    for (; k < K; k++) { out[k * 2] = s[n * 2 - 2]; out[k * 2 + 1] = s[n * 2 - 1]; }
    return out;
  }

  function concat(a, b) {
    var o = new Float32Array(a.length + b.length);
    o.set(a, 0);
    o.set(b, a.length);
    return o;
  }

  /** 같은 점 수로 표본화된 두 획 사이의 평균 점 거리. */
  function dist(a, b) {
    var s = 0, dx, dy;
    for (var k = 0; k < a.length; k += 2) {
      dx = a[k] - b[k];
      dy = a[k + 1] - b[k + 1];
      s += Math.sqrt(dx * dx + dy * dy);
    }
    return s * 2 / a.length;
  }

  /** b를 거꾸로 그은 것으로 보고 잰 거리. */
  function distRev(a, b) {
    var s = 0, dx, dy, n = a.length;
    for (var k = 0; k < n; k += 2) {
      dx = a[k] - b[n - 2 - k];
      dy = a[k + 1] - b[n - 1 - k];
      s += Math.sqrt(dx * dx + dy * dy);
    }
    return s * 2 / n;
  }

  // ------------------------------------------------------------------ 방향 특징

  /** 획들의 길이를 G x G 격자의 8방향 칸에 나눠 쌓는다 (위치·방향 모두 선형 보간). */
  function accumulate(strokes, G, acc) {
    var step = 0.5 / G, last = G - 1;
    for (var si = 0; si < strokes.length; si++) {
      var s = strokes[si], total = 0;
      for (var p = 2; p < s.length; p += 2) {
        var x0 = s[p - 2], y0 = s[p - 1], dx = s[p] - x0, dy = s[p + 1] - y0;
        var L = Math.sqrt(dx * dx + dy * dy);
        if (L < 1e-6) continue;
        total += L;
        var a = Math.atan2(dy, dx) * (4 / Math.PI);
        if (a < 0) a += 8;
        var b0 = Math.floor(a), fb = a - b0;
        b0 &= 7;
        var b1 = (b0 + 1) & 7;
        var n = Math.ceil(L / step), m = L / n;
        for (var k = 0; k < n; k++) {
          var t = (k + 0.5) / n;
          put(acc, G, last, x0 + dx * t, y0 + dy * t, b0, m * (1 - fb), b1, m * fb);
        }
      }
      if (total < 1e-6 && s.length >= 2) {
        // 점: 방향이 없으므로 모든 방향에 고르게 나눈다
        var w = P.dotMass / 8;
        for (var d = 0; d < 8; d += 2) put(acc, G, last, s[0], s[1], d, w, d + 1, w);
      }
    }
  }

  function put(acc, G, last, x, y, b0, w0, b1, w1) {
    var u = x * G - 0.5, v = y * G - 0.5;
    var i0 = Math.floor(u), j0 = Math.floor(v), fx = u - i0, fy = v - j0;
    var i1 = i0 + 1, j1 = j0 + 1;
    if (i0 < 0) i0 = 0; else if (i0 > last) i0 = last;
    if (i1 < 0) i1 = 0; else if (i1 > last) i1 = last;
    if (j0 < 0) j0 = 0; else if (j0 > last) j0 = last;
    if (j1 < 0) j1 = 0; else if (j1 > last) j1 = last;
    var c00 = (j0 * G + i0) * 8, c01 = (j0 * G + i1) * 8, c10 = (j1 * G + i0) * 8, c11 = (j1 * G + i1) * 8;
    var w00 = (1 - fx) * (1 - fy), w01 = fx * (1 - fy), w10 = (1 - fx) * fy, w11 = fx * fy;
    acc[c00 + b0] += w00 * w0; acc[c00 + b1] += w00 * w1;
    acc[c01 + b0] += w01 * w0; acc[c01 + b1] += w01 * w1;
    acc[c10 + b0] += w10 * w0; acc[c10 + b1] += w10 * w1;
    acc[c11 + b0] += w11 * w0; acc[c11 + b1] += w11 * w1;
  }

  /** 쌓은 값을 하나의 단위 벡터로 만든다: [세밀 8방향 | 세밀 4방향 | 거친 8방향 | 거친 4방향]. */
  function buildVector(acc1, acc2, out) {
    var k = 0, c, d, n1 = acc1.length / 8, n2 = acc2.length / 8, v, sum = 0;
    for (c = 0; c < n1; c++) for (d = 0; d < 8; d++) out[k++] = Math.sqrt(acc1[c * 8 + d]) * P.wDir;
    for (c = 0; c < n1; c++) for (d = 0; d < 4; d++) out[k++] = Math.sqrt(acc1[c * 8 + d] + acc1[c * 8 + d + 4]) * P.wOri;
    for (c = 0; c < n2; c++) for (d = 0; d < 8; d++) out[k++] = Math.sqrt(acc2[c * 8 + d]) * P.wDir * P.wCoarse;
    for (c = 0; c < n2; c++) for (d = 0; d < 4; d++) out[k++] = Math.sqrt(acc2[c * 8 + d] + acc2[c * 8 + d + 4]) * P.wOri * P.wCoarse;
    for (c = 0; c < k; c++) sum += out[c] * out[c];
    if (sum > 0) {
      v = 1 / Math.sqrt(sum);
      for (c = 0; c < k; c++) out[c] *= v;
    }
  }

  // ------------------------------------------------------------------ 최적 짝짓기

  /** 헝가리안 알고리즘. C는 rows x cols(행 우선), rows <= cols. 모든 행을 서로 다른 열에 맺는 최소 비용. */
  function hungarian(C, rows, cols, transposed, stride) {
    var u = new Float64Array(rows + 1), v = new Float64Array(cols + 1);
    var p = new Int32Array(cols + 1), way = new Int32Array(cols + 1);
    var minv = new Float64Array(cols + 1), used = new Uint8Array(cols + 1);
    for (var i = 1; i <= rows; i++) {
      p[0] = i;
      var j0 = 0, j;
      for (j = 0; j <= cols; j++) { minv[j] = Infinity; used[j] = 0; }
      do {
        used[j0] = 1;
        var i0 = p[j0], delta = Infinity, j1 = 0;
        for (j = 1; j <= cols; j++) {
          if (used[j]) continue;
          var c = transposed ? C[(j - 1) * stride + (i0 - 1)] : C[(i0 - 1) * stride + (j - 1)];
          var cur = c - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
        for (j = 0; j <= cols; j++) {
          if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else { minv[j] -= delta; }
        }
        j0 = j1;
      } while (p[j0] !== 0);
      do {
        var jn = way[j0];
        p[j0] = p[jn];
        j0 = jn;
      } while (j0);
    }
    return -v[0];
  }

  // ------------------------------------------------------------------ 획 모양

  var SHAPE_SCALE = 40; // 모양 좌표(평균 반지름 1)를 정수로 담을 때의 배율

  /**
   * 획 하나를 위치·크기와 무관한 '모양'으로 바꿔 out(길이 2K)에 담는다.
   * 무게중심을 원점에 두고 평균 반지름을 1로 맞춘 뒤 정수로 만든다. 길이가 없는 획이면 false.
   */
  function strokeShape(s, K, out) {
    var r = resample(s, K), cx = 0, cy = 0, m = 0, k, dx, dy, v;
    for (k = 0; k < K; k++) { cx += r[k * 2]; cy += r[k * 2 + 1]; }
    cx /= K;
    cy /= K;
    for (k = 0; k < K; k++) {
      dx = r[k * 2] - cx;
      dy = r[k * 2 + 1] - cy;
      m += dx * dx + dy * dy;
    }
    m = Math.sqrt(m / K);
    if (m < 1e-6) return false;
    m = SHAPE_SCALE / m;
    for (k = 0; k < K * 2; k++) {
      v = Math.round((r[k] - (k & 1 ? cy : cx)) * m);
      out[k] = v > 127 ? 127 : (v < -127 ? -127 : v);
    }
    return true;
  }

  /** 점 목록([x, y] 또는 {x, y})을 [x0, y0, x1, y1, ...] 로 편다. 연달아 겹친 점은 하나로 친다. */
  function toFlat(src) {
    var pts = [];
    for (var k = 0; k < src.length; k++) {
      var x = src[k].x !== undefined ? src[k].x : src[k][0];
      var y = src[k].y !== undefined ? src[k].y : src[k][1];
      var L = pts.length;
      if (L >= 2 && pts[L - 2] === x && pts[L - 1] === y) continue;
      pts.push(x, y);
    }
    return pts;
  }

  // ------------------------------------------------------------------ 인식기

  function KanjiRecognizer(b64) {
    var bin = atob(b64), n = bin.length, bytes = new Uint8Array(n), i;
    for (i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i);
    this.bytes = bytes;

    var cps = [], offs = [], cnts = [], pos = 0;
    while (pos + 4 <= n) {
      cps.push((bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2]);
      var ns = bytes[pos + 3];
      pos += 4;
      offs.push(pos);
      cnts.push(ns);
      for (i = 0; i < ns; i++) pos += 1 + bytes[pos] * 2;
    }
    var N = this.size = cps.length;
    this.cps = Int32Array.from(cps);
    this.offs = Int32Array.from(offs);
    this.cnts = Uint8Array.from(cnts);
    this.isKana = new Uint8Array(N);
    this.chars = new Array(N);
    this.index = {};
    for (i = 0; i < N; i++) {
      this.chars[i] = String.fromCodePoint(cps[i]);
      this.index[this.chars[i]] = i;
      this.isKana[i] = cps[i] < 0x3400 ? 1 : 0;
    }

    this.g1 = P.gridFine;
    this.g2 = P.gridCoarse;
    this.dim = (this.g1 * this.g1 + this.g2 * this.g2) * 12;
    this.feat = new Uint8Array(N * this.dim);
    this.invNorm = new Float32Array(N);
    this.prior = new Float32Array(N);
    this.built = 0;
    this._acc1 = new Float32Array(this.g1 * this.g1 * 8);
    this._acc2 = new Float32Array(this.g2 * this.g2 * 8);
    this._vec = new Float32Array(this.dim);
    this._sims = new Float32Array(N);
    this._order = new Int32Array(N);
    this._cache = new Map();
    this._C = new Float64Array(64);
    this._dp = new Float64Array(64);

    // 획 모양 사전 (isForeignStroke 용). 처음 필요할 때 또는 prepareShapes()로 만든다.
    this.shapes = null;
    this.shapesBuilt = 0;
    this._shapeList = [];
    this._shapeSeen = Object.create(null);
    this._shapeTmp = new Int8Array(P.shapePoints * 2);
    this._shapeRev = new Int8Array(P.shapePoints * 2);
  }

  /**
   * 글자별 우대 점수. 모양이 거의 같은 후보끼리(人과 𠆢, 未와 末 등) 경합할 때
   * 자주 쓰는 글자가 앞서도록 최종 거리에서 이만큼 빼 준다.
   */
  KanjiRecognizer.prototype.setPrior = function (char, value) {
    var t = this.index[char];
    if (t !== undefined) this.prior[t] = value;
  };

  /** 견본 t의 획들을 원래 좌표(0~218)의 꺾은선으로 돌려준다. */
  KanjiRecognizer.prototype.rawStrokes = function (t) {
    var b = this.bytes, pos = this.offs[t], ns = this.cnts[t], out = new Array(ns);
    for (var i = 0; i < ns; i++) {
      var np = b[pos++], s = new Float32Array(np * 2);
      for (var k = 0; k < np * 2; k++) s[k] = b[pos++];
      out[i] = s;
    }
    return out;
  };

  /** 견본 t의 획들을 정규화된 꺾은선으로 돌려준다. */
  KanjiRecognizer.prototype.templateStrokes = function (t) {
    return normalize(this.rawStrokes(t));
  };

  KanjiRecognizer.prototype._build = function (from, to) {
    var acc1 = this._acc1, acc2 = this._acc2, vec = this._vec, dim = this.dim, T = this.feat, k;
    for (var t = from; t < to; t++) {
      var st = this.templateStrokes(t);
      acc1.fill(0);
      acc2.fill(0);
      accumulate(st, this.g1, acc1);
      accumulate(st, this.g2, acc2);
      buildVector(acc1, acc2, vec);
      var mx = 0;
      for (k = 0; k < dim; k++) if (vec[k] > mx) mx = vec[k];
      var sc = mx > 0 ? 255 / mx : 0, off = t * dim, n2 = 0, q;
      for (k = 0; k < dim; k++) {
        q = Math.round(vec[k] * sc);
        T[off + k] = q;
        n2 += q * q;
      }
      this.invNorm[t] = n2 > 0 ? 1 / Math.sqrt(n2) : 0;
    }
    this.built = to;
  };

  /** 견본 특징을 화면이 멈추지 않도록 조금씩 나눠 미리 계산한다. */
  KanjiRecognizer.prototype.prepare = function () {
    var self = this;
    if (this._preparing) return this._preparing;
    this._preparing = new Promise(function (resolve) {
      (function chunk() {
        if (self.built >= self.size) { resolve(); return; }
        var end = Math.min(self.size, self.built + 400), t0 = Date.now();
        self._build(self.built, end);
        setTimeout(chunk, Date.now() - t0 > 30 ? 8 : 0);
      })();
    });
    return this._preparing;
  };

  /** 아직 계산하지 못한 견본이 있으면 지금 바로 마저 계산한다. */
  KanjiRecognizer.prototype.ensureReady = function () {
    if (this.built < this.size) this._build(this.built, this.size);
  };

  KanjiRecognizer.prototype._template = function (t) {
    var e = this._cache.get(t);
    if (e) return e;
    if (this._cache.size > 2500) this._cache.clear();
    var st = this.templateStrokes(t), K = P.points, n = st.length;
    e = { n: n, raw: st, s1: new Array(n), s2: new Array(n), s3: new Array(n) };
    for (var i = 0; i < n; i++) e.s1[i] = resample(st[i], K);
    this._cache.set(t, e);
    return e;
  };

  function merged2(e, i) {
    return e.s2[i] || (e.s2[i] = resample(concat(e.raw[i], e.raw[i + 1]), P.points));
  }

  function merged3(e, i) {
    return e.s3[i] || (e.s3[i] = resample(concat(concat(e.raw[i], e.raw[i + 1]), e.raw[i + 2]), P.points));
  }

  /** 입력과 견본 t 사이의 획 단위 거리. */
  KanjiRecognizer.prototype._strokeDistance = function (inp, t) {
    var tpl = this._template(t), n = inp.n, m = tpl.n, big = Math.max(n, m), i, j;
    if (this._C.length < n * m) this._C = new Float64Array(n * m * 2);
    var C = this._C;
    for (i = 0; i < n; i++) {
      var a = inp.s1[i];
      for (j = 0; j < m; j++) {
        var d = dist(a, tpl.s1[j]), r = distRev(a, tpl.s1[j]) + P.revPenalty;
        C[i * m + j] = d < r ? d : r;
      }
    }

    // 획순을 무시한 최적 짝짓기
    var assign = n <= m ? hungarian(C, n, m, false, m) : hungarian(C, m, n, true, m);
    var dAssign = (assign + P.skipPenalty * Math.abs(n - m)) / big + P.orderPenalty;

    // 획순을 지킨 정합 (획을 2~3개 이어 쓰거나 끊어 쓴 경우 허용)
    var W = m + 1, size = (n + 1) * W;
    if (this._dp.length < size) this._dp = new Float64Array(size * 2);
    var dp = this._dp, skip = P.skipPenalty, mp = P.mergePenalty, best, c;
    dp[0] = 0;
    for (j = 1; j <= m; j++) dp[j] = j * skip;
    for (i = 1; i <= n; i++) {
      dp[i * W] = i * skip;
      for (j = 1; j <= m; j++) {
        best = dp[(i - 1) * W + j - 1] + C[(i - 1) * m + j - 1];
        c = dp[(i - 1) * W + j] + skip;
        if (c < best) best = c;
        c = dp[i * W + j - 1] + skip;
        if (c < best) best = c;
        if (j >= 2) {
          c = dp[(i - 1) * W + j - 2] + 2 * dist(inp.s1[i - 1], merged2(tpl, j - 2)) + mp;
          if (c < best) best = c;
        }
        if (j >= 3) {
          c = dp[(i - 1) * W + j - 3] + 3 * dist(inp.s1[i - 1], merged3(tpl, j - 3)) + 2 * mp;
          if (c < best) best = c;
        }
        if (i >= 2) {
          c = dp[(i - 2) * W + j - 1] + 2 * dist(merged2(inp, i - 2), tpl.s1[j - 1]) + mp;
          if (c < best) best = c;
        }
        if (i >= 3) {
          c = dp[(i - 3) * W + j - 1] + 3 * dist(merged3(inp, i - 3), tpl.s1[j - 1]) + 2 * mp;
          if (c < best) best = c;
        }
        dp[i * W + j] = best;
      }
    }
    var dDp = dp[n * W + m] / big;
    return dDp < dAssign ? dDp : dAssign;
  };

  // ------------------------------------------------------------------ 관련성 낮은 획 판정

  /**
   * 한자·가나에 실제로 나오는 획 모양을 모은다: 낱획과, 이어 쓴 두 획(흘려 쓸 때 생기는 모양).
   * 거의 같은 모양은 하나만 담는다.
   */
  KanjiRecognizer.prototype._buildShapes = function (from, to) {
    var K = P.shapePoints, n = K * 2, tmp = this._shapeTmp, seen = this._shapeSeen, list = this._shapeList;
    function add(s) {
      if (!strokeShape(s, K, tmp)) return;
      var key = '', k;
      for (k = 0; k < n; k++) key += String.fromCharCode(80 + Math.round(tmp[k] / 12));
      if (seen[key]) return;
      seen[key] = 1;
      for (k = 0; k < n; k++) list.push(tmp[k]);
    }
    for (var t = from; t < to; t++) {
      var raw = this.rawStrokes(t);
      for (var i = 0; i < raw.length; i++) {
        add(raw[i]);
        if (i + 1 < raw.length) add(concat(raw[i], raw[i + 1]));
      }
    }
    this.shapesBuilt = to;
    if (to >= this.size) {
      this.shapes = Int8Array.from(list);
      this._shapeList = this._shapeSeen = null;
    }
  };

  /** 획 모양 사전을 화면이 멈추지 않도록 조금씩 나눠 미리 만든다. */
  KanjiRecognizer.prototype.prepareShapes = function () {
    var self = this;
    if (this._preparingShapes) return this._preparingShapes;
    this._preparingShapes = new Promise(function (resolve) {
      (function chunk() {
        if (self.shapes) { resolve(); return; }
        var end = Math.min(self.size, self.shapesBuilt + 250), t0 = Date.now();
        self._buildShapes(self.shapesBuilt, end);
        setTimeout(chunk, Date.now() - t0 > 30 ? 8 : 0);
      })();
    });
    return this._preparingShapes;
  };

  /**
   * 획 하나의 모양이 한자·가나의 획 모양과 얼마나 다른지.
   * 0이면 똑같은 모양이 있다는 뜻이고, 클수록 낯선 모양이다. 긋는 방향은 따지지 않는다.
   * @param flat  [x0, y0, x1, y1, ...]
   */
  KanjiRecognizer.prototype.strokeNovelty = function (flat) {
    if (!this.shapes) this._buildShapes(this.shapesBuilt, this.size);
    var K = P.shapePoints, n = K * 2, a = this._shapeTmp, b = this._shapeRev, lib = this.shapes, k, d;
    if (!strokeShape(flat, K, a)) return 0;
    for (k = 0; k < K; k++) {
      b[k * 2] = a[n - 2 - k * 2];
      b[k * 2 + 1] = a[n - 1 - k * 2];
    }
    var best = Infinity;
    for (var off = 0; off < lib.length; off += n) {
      var s1 = 0, s2 = 0;
      for (k = 0; k < n; k++) {
        d = a[k] - lib[off + k];
        s1 += d * d;
        d = b[k] - lib[off + k];
        s2 += d * d;
        if (s1 >= best && s2 >= best) break;
      }
      if (k === n) best = s1 < s2 ? s1 : s2;
    }
    return Math.sqrt(best / K) / SHAPE_SCALE;
  };

  /**
   * 그은 획 하나가 한자·가나와 관련성이 매우 낮은 획(낙서)인지 판정한다.
   *  - 점처럼 작은 획, 몇 번 꺾이지 않는 단순한 획은 언제나 평범한 획으로 본다.
   *    (가로획·세로획·삐침은 물론, 두세 획을 이어 쓴 꺾은선도 여기에 든다.)
   *  - 그보다 복잡한 획은 두 가지 중 하나라도 해당하면 낙서로 본다.
   *      · 지그재그나 여러 겹의 고리처럼 꺾인 각도의 합이 지나치게 크다.
   *      · 한자·가나의 모든 획 모양과 견주어, 가장 비슷한 것과도 크게 다르다.
   * @param points  점 배열. 점은 [x, y] 또는 {x, y}.
   */
  KanjiRecognizer.prototype.isForeignStroke = function (points) {
    var flat = toFlat(points || []), k;
    if (flat.length < 6) return false;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (k = 0; k < flat.length; k += 2) {
      if (flat[k] < minX) minX = flat[k];
      if (flat[k] > maxX) maxX = flat[k];
      if (flat[k + 1] < minY) minY = flat[k + 1];
      if (flat[k + 1] > maxY) maxY = flat[k + 1];
    }
    var size = Math.hypot(maxX - minX, maxY - minY);
    if (size < P.foreignMinSize) return false;

    var line = simplify(flat, P.foreignSimpleEps * size), n = line.length / 2;
    if (n - 1 <= P.foreignSegments) return false;

    var turning = 0;
    for (k = 1; k < n - 1; k++) {
      var a = Math.atan2(line[k * 2 + 1] - line[k * 2 - 1], line[k * 2] - line[k * 2 - 2]);
      var b = Math.atan2(line[k * 2 + 3] - line[k * 2 + 1], line[k * 2 + 2] - line[k * 2]);
      var d = Math.abs(b - a);
      turning += d > Math.PI ? 2 * Math.PI - d : d;
    }
    turning *= 180 / Math.PI;
    if (turning > P.foreignTurning) return true;

    var novelty = this.strokeNovelty(flat);
    return novelty > P.foreignThreshold ||
      (turning > P.foreignBothTurning && novelty > P.foreignBothThreshold);
  };

  /** 화면 좌표의 획들을 인식용 꺾은선으로 바꾼다. 점은 [x, y] 또는 {x, y}. */
  function prepareInput(raw) {
    var flat = [];
    for (var i = 0; i < raw.length; i++) {
      var pts = toFlat(raw[i]);
      if (pts.length) flat.push(pts);
    }
    if (!flat.length) return [];
    var norm = normalize(flat);
    for (i = 0; i < norm.length; i++) norm[i] = simplify(norm[i], P.simplifyEps);
    return norm;
  }

  /**
   * 그린 획과 가장 비슷한 글자를 찾는다.
   * @param raw   획 배열. 획은 점 배열, 점은 [x, y] 또는 {x, y}.
   * @param opts  { count: 돌려줄 개수(기본 8), kana: 가나를 후보에 넣을지 }
   * @returns     [{ char, score }] 비슷한 순. 획이 하나라도 있으면 항상 count개.
   */
  KanjiRecognizer.prototype.recognize = function (raw, opts) {
    opts = opts || {};
    var count = opts.count || 8, kana = !!opts.kana;
    var strokes = prepareInput(raw || []);
    if (!strokes.length) return [];
    this.ensureReady();

    var N = this.size, dim = this.dim, T = this.feat, vec = this._vec, k, t;
    this._acc1.fill(0);
    this._acc2.fill(0);
    accumulate(strokes, this.g1, this._acc1);
    accumulate(strokes, this.g2, this._acc2);
    buildVector(this._acc1, this._acc2, vec);

    // 1단계: 0이 아닌 성분만 골라 모든 견본과 내적
    var idx = [], val = [];
    for (k = 0; k < dim; k++) if (vec[k] > 0) { idx.push(k); val.push(vec[k]); }
    var nz = idx.length, sims = this._sims, order = this._order, cnt = 0;
    for (t = 0; t < N; t++) {
      if (!kana && this.isKana[t]) continue;
      var off = t * dim, sum = 0;
      for (k = 0; k < nz; k++) sum += val[k] * T[off + idx[k]];
      sims[t] = sum * this.invNorm[t];
      order[cnt++] = t;
    }
    var cand = Array.prototype.slice.call(order.subarray(0, cnt));
    cand.sort(function (a, b) { return sims[b] - sims[a]; });
    var short = Math.min(cand.length, Math.max(count, opts.shortlist || P.shortlist));

    // 2단계: 상위 후보만 획 단위로 다시 채점
    var K = P.points, n = strokes.length;
    var inp = { n: n, raw: strokes, s1: new Array(n), s2: new Array(n), s3: new Array(n) };
    for (k = 0; k < n; k++) inp.s1[k] = resample(strokes[k], K);
    var res = new Array(short);
    for (k = 0; k < short; k++) {
      t = cand[k];
      var df = 1 - sims[t];
      var ds = P.lambda > 0 ? this._strokeDistance(inp, t) : 0;
      res[k] = { char: this.chars[t], score: df + P.lambda * ds - this.prior[t], feature: df, stroke: ds };
    }
    res.sort(function (a, b) { return a.score - b.score; });
    return res.slice(0, count);
  };

  KanjiRecognizer.params = P;
  KanjiRecognizer.util = { normalize: normalize, simplify: simplify, resample: resample };
  root.KanjiRecognizer = KanjiRecognizer;
})(window);
