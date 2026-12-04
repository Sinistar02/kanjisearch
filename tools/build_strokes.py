# -*- coding: utf-8 -*-
"""필기 인식용 획 데이터(data/strokes.js)를 만든다.

사용법:  python -I tools/build_strokes.py tools/raw data/strokes.js

KanjiVG의 각 글자를 획 단위 꺾은선으로 바꿔 작은 이진 형식으로 묶는다.
  글자마다: 코드포인트 3바이트 | 획수 1바이트 | 획마다 [점 개수 1바이트 | (x, y) 바이트 쌍 ...]
좌표는 KanjiVG의 109x109 좌표를 2배 해 0~218 범위의 정수로 저장한다.
"""
import sys, os, re, gzip, glob, base64, math

sys.stdout.reconfigure(encoding="utf-8")
RAW, OUT = sys.argv[1], sys.argv[2]

SMALL_KANA = set("ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ")


with gzip.open(os.path.join(RAW, "kanjidic2", "kanjidic2.xml.gz"), "rt", encoding="utf-8") as f:
    KANJIDIC = set(re.findall(r"<literal>(.*?)</literal>", f.read()))


def wanted(cp):
    ch = chr(cp)
    # 한자: 호환용 한자(U+F900~FAFF, 통합 한자와 모양이 겹침)와 KANJIDIC2에 없는
    # 부품용 글자는 뺀다. data/dict.js 의 수록 한자와 같은 집합이 된다.
    if 0x3400 <= cp <= 0x4DBF or 0x4E00 <= cp <= 0x9FFF or 0x20000 <= cp <= 0x3FFFF:
        return ch in KANJIDIC
    if (0x3041 <= cp <= 0x3093 or 0x30A1 <= cp <= 0x30F3) and ch not in SMALL_KANA:
        return True
    return False


NUM = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
TOKEN = re.compile(r"([MmCcSsLlHhVvZz])|(" + NUM.pattern + ")")


def flatten(d, steps=10):
    """SVG path(d) -> 점 목록. KanjiVG는 M/m, C/c, S/s만 쓴다."""
    tokens = [(m.group(1), m.group(2)) for m in TOKEN.finditer(d)]
    pts = []
    i = 0
    x = y = 0.0
    px = py = None  # 직전 3차 곡선의 둘째 조절점
    cmd = None

    def nums(n):
        nonlocal i
        vals = []
        for _ in range(n):
            if i >= len(tokens) or tokens[i][1] is None:
                raise ValueError("bad path: " + d)
            vals.append(float(tokens[i][1]))
            i += 1
        return vals

    while i < len(tokens):
        if tokens[i][0] is not None:
            cmd = tokens[i][0]
            i += 1
            if cmd in "Zz":
                continue
        if cmd in "Mm":
            a, b = nums(2)
            x, y = (a, b) if cmd == "M" else (x + a, y + b)
            pts.append((x, y))
            px = py = None
            cmd = "L" if cmd == "M" else "l"
        elif cmd in "Ll":
            a, b = nums(2)
            x, y = (a, b) if cmd == "L" else (x + a, y + b)
            pts.append((x, y))
            px = py = None
        elif cmd in "CcSs":
            if cmd in "Cc":
                x1, y1, x2, y2, x3, y3 = nums(6)
                if cmd == "c":
                    x1, y1, x2, y2, x3, y3 = x + x1, y + y1, x + x2, y + y2, x + x3, y + y3
            else:
                x2, y2, x3, y3 = nums(4)
                if cmd == "s":
                    x2, y2, x3, y3 = x + x2, y + y2, x + x3, y + y3
                if px is None:
                    x1, y1 = x, y
                else:
                    x1, y1 = 2 * x - px, 2 * y - py
            for k in range(1, steps + 1):
                t = k / steps
                u = 1 - t
                pts.append((
                    u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
                    u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
                ))
            px, py = x2, y2
            x, y = x3, y3
        else:
            raise ValueError("unsupported command %r in %s" % (cmd, d))
    return pts


def rdp(pts, eps):
    """Ramer-Douglas-Peucker 단순화."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        ln = math.hypot(dx, dy)
        best, bi = -1.0, -1
        for k in range(a + 1, b):
            qx, qy = pts[k]
            if ln < 1e-9:
                dist = math.hypot(qx - ax, qy - ay)
            else:
                t = max(0.0, min(1.0, ((qx - ax) * dx + (qy - ay) * dy) / (ln * ln)))
                dist = math.hypot(qx - (ax + t * dx), qy - (ay + t * dy))
            if dist > best:
                best, bi = dist, k
        if best > eps:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]


with gzip.open(glob.glob(os.path.join(RAW, "kanjivg", "*.xml.gz"))[0], "rt", encoding="utf-8") as f:
    kvg = f.read()

out = bytearray()
count = n_strokes = n_points = 0
kana = kanji = 0
for m in re.finditer(r'<kanji id="kvg:kanji_([0-9a-f]+)">(.*?)</kanji>', kvg, re.S):
    cp = int(m.group(1), 16)
    if not wanted(cp):
        continue
    paths = re.findall(r'<path id="kvg:[0-9a-f]+-s(\d+)"[^>]*? d="([^"]+)"', m.group(2))
    paths.sort(key=lambda p: int(p[0]))
    strokes = []
    for _, d in paths:
        pts = rdp(flatten(d), 0.45)
        q = []
        for x, y in pts:
            p = (max(0, min(255, int(round(x * 2)))), max(0, min(255, int(round(y * 2)))))
            if not q or q[-1] != p:
                q.append(p)
        if len(q) == 1:
            q.append(q[0])
        strokes.append(q[:255])
    if not strokes or len(strokes) > 255:
        continue
    out += bytes([(cp >> 16) & 255, (cp >> 8) & 255, cp & 255, len(strokes)])
    for q in strokes:
        out.append(len(q))
        for x, y in q:
            out += bytes([x, y])
        n_points += len(q)
    n_strokes += len(strokes)
    count += 1
    if cp < 0x3400:
        kana += 1
    else:
        kanji += 1

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("/* 필기 인식용 획 데이터. KanjiVG (c) Ulrich Apel, CC BY-SA 3.0 - https://kanjivg.tagaini.net\n")
    f.write("   tools/build_strokes.py 로 생성. 형식은 그 파일 머리말 참고. */\n")
    f.write('window.KANJI_STROKES = "' + base64.b64encode(bytes(out)).decode("ascii") + '";\n')

print("chars: %d (kanji %d, kana %d) strokes: %d points: %d (%.2f/stroke)" % (
    count, kanji, kana, n_strokes, n_points, n_points / n_strokes))
print("binary: %d bytes, js: %d bytes" % (len(out), os.path.getsize(OUT)))
