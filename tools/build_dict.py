# -*- coding: utf-8 -*-
"""검색용 한자 사전(data/dict.js)을 만든다.

사용법:  python -I tools/build_dict.py tools/raw data/dict.js

입력(tools/raw 아래):
  kanjivg/kanjivg-*.xml.gz   수록 한자 목록 (필기 인식 대상과 같은 집합)
  kanjidic2/kanjidic2.xml.gz 음독·훈독·획수·학년·빈도·한국어 음
  hanja/hanja.txt            한국어 훈음 (libhangul)
  unihan/Unihan.zip          일본 신자체 → 구자체 등 이체자 대응
"""
import sys, os, re, gzip, glob, json, zipfile

sys.stdout.reconfigure(encoding="utf-8")
RAW, OUT = sys.argv[1], sys.argv[2]


def is_kanji(cp):
    # U+F900~FAFF(호환용 한자)는 같은 모양의 통합 한자와 겹치므로 뺀다.
    return 0x3400 <= cp <= 0x4DBF or 0x4E00 <= cp <= 0x9FFF or 0x20000 <= cp <= 0x3FFFF


# ---------------------------------------------------------------- KanjiVG
with gzip.open(glob.glob(os.path.join(RAW, "kanjivg", "*.xml.gz"))[0], "rt", encoding="utf-8") as f:
    kvg = f.read()
chars = []
for m in re.finditer(r'<kanji id="kvg:kanji_([0-9a-f]+)">', kvg):
    cp = int(m.group(1), 16)
    if is_kanji(cp):
        chars.append(chr(cp))

# ---------------------------------------------------------------- KANJIDIC2
with gzip.open(os.path.join(RAW, "kanjidic2", "kanjidic2.xml.gz"), "rt", encoding="utf-8") as f:
    kd = f.read()
# KANJIDIC2에 없는 글자(KanjiVG의 부품용 글자)는 사전에서 뺀다.
_literals = set(re.findall(r"<literal>(.*?)</literal>", kd))
chars = [c for c in chars if c in _literals]
charset = set(chars)
kdic = {}
code2lit = {}   # ('jis208', '1-16-17') -> 한자
kd_xref = {}    # 한자 -> [(종류, 코드)]
for m in re.finditer(r"<character>(.*?)</character>", kd, re.S):
    blk = m.group(1)
    lit = re.search(r"<literal>(.*?)</literal>", blk).group(1)
    for t, v in re.findall(r'<cp_value cp_type="(\w+)">(.*?)</cp_value>', blk):
        code2lit[(t, v.lower())] = lit
    kd_xref[lit] = [(t, v.lower()) for t, v in re.findall(r'<variant var_type="(\w+)">(.*?)</variant>', blk)]
    if lit not in charset:
        continue
    g = re.search(r"<grade>(\d+)</grade>", blk)
    s = re.search(r"<stroke_count>(\d+)</stroke_count>", blk)
    fr = re.search(r"<freq>(\d+)</freq>", blk)
    kdic[lit] = {
        "grade": int(g.group(1)) if g else 0,
        "strokes": int(s.group(1)) if s else 0,
        "freq": int(fr.group(1)) if fr else 0,
        "on": re.findall(r'<reading r_type="ja_on">(.*?)</reading>', blk),
        "kun": re.findall(r'<reading r_type="ja_kun">(.*?)</reading>', blk),
        "ko": re.findall(r'<reading r_type="korean_h">(.*?)</reading>', blk),
    }

# ---------------------------------------------------------------- hanja.txt
hanja = {}      # 한자 -> [(음, 훈음 문자열)]
word_eum = {}   # (한자, 음) -> 그 음으로 읽히는 한자어 수. 대표 훈음을 고르는 데 쓴다.
with open(os.path.join(RAW, "hanja", "hanja.txt"), "r", encoding="utf-8") as f:
    for line in f:
        line = line.rstrip("\n")
        if not line or line.startswith("#"):
            continue
        parts = line.split(":")
        if len(parts) < 3:
            continue
        if len(parts[1]) != 1:
            if len(parts[0]) == len(parts[1]):
                for syl, han in zip(parts[0], parts[1]):
                    if syl != han:
                        word_eum[(han, syl)] = word_eum.get((han, syl), 0) + 1
            continue
        hanja.setdefault(parts[1], []).append((parts[0], ":".join(parts[2:]).strip()))

# ---------------------------------------------------------------- Unihan
z = zipfile.ZipFile(os.path.join(RAW, "unihan", "Unihan.zip"))
VAR_ORDER = ["kJapaneseOldVariant", "kTraditionalVariant", "kZVariant",
             "kSemanticVariant", "kSpecializedSemanticVariant", "kSimplifiedVariant"]
variants = {}  # 한자 -> {필드: [한자]}
for line in z.read("Unihan_Variants.txt").decode("utf-8").split("\n"):
    if not line or line.startswith("#"):
        continue
    cp, field, val = line.split("\t")
    if field not in VAR_ORDER:
        continue
    src = chr(int(cp[2:], 16))
    tg = [chr(int(t, 16)) for t in re.findall(r"U\+([0-9A-F]+)", val)]
    variants.setdefault(src, {}).setdefault(field, []).extend(tg)
khangul = {}
for line in z.read("Unihan_Readings.txt").decode("utf-8").split("\n"):
    if "\tkHangul\t" in line:
        cp, _, val = line.split("\t")
        khangul[chr(int(cp[2:], 16))] = [v.split(":")[0] for v in val.split()]

# 반대 방향(구자체 → 신자체 등)도 찾아볼 수 있게 뒤집은 표
reverse = {}
for src, fields in variants.items():
    for field, tgs in fields.items():
        for t in tgs:
            reverse.setdefault(t, []).append(src)

# KANJIDIC2의 이체자 상호참조(양방향)
kd_var = {}
for src, refs in kd_xref.items():
    for ref in refs:
        t = code2lit.get(ref)
        if t and t != src:
            kd_var.setdefault(src, []).append(t)
            kd_var.setdefault(t, []).append(src)

# Unihan·KANJIDIC2 어디에도 연결이 없는 일본식 자형 → 훈음이 실린 자형
MANUAL_VARIANT = {
    "青": "靑", "清": "淸", "尚": "尙", "既": "旣", "舎": "舍", "舗": "舖", "閲": "閱",
    "闘": "鬪", "姫": "姬", "冨": "富", "尭": "堯", "巌": "巖", "聡": "聰", "穣": "穰",
    "讃": "讚", "萠": "萌", "槙": "槇", "祢": "禰", "晒": "曬", "掴": "摑",
}

# ---------------------------------------------------------------- 수동 보충
# 원본 어디에도 한국어 훈음이 없는 일본 상용·인명용 한자(주로 일본 국자)의 훈음.
MANUAL = {
    "働": "일할 동", "込": "담을 입", "匂": "향내 내", "枠": "테두리 화", "塀": "담 병",
    "搾": "짤 착", "栃": "상수리나무 회", "腺": "샘 선", "錮": "막을 고", "頰": "뺨 협",
    "𠮟": "꾸짖을 질", "塡": "메울 전", "剝": "벗길 박", "喩": "깨우칠 유", "嗅": "맡을 후",
    "凪": "바람 잔잔해질 지", "凧": "연 궤", "俣": "갈래질 오", "笹": "조릿대 세", "榊": "비쭈기나무 신",
    "畠": "밭 전", "辻": "네거리 십", "峠": "고개 상", "鰯": "정어리 약", "躾": "가르칠 미",
    "噺": "이야기 신", "樫": "떡갈나무 견", "椛": "단풍나무 화", "麿": "나 마", "雫": "물방울 하",
    "匁": "몸메 문", "裃": "예복 상", "鱈": "대구 설", "糀": "누룩 국", "籾": "벼 인",
    "杢": "목수 목", "杣": "산전 산", "鋲": "넓은 못 병", "鯰": "메기 점", "鴫": "도요새 전",
    "瓩": "킬로그램 천", "粁": "킬로미터 천", "粍": "밀리미터 모", "糎": "센티미터 리", "竍": "데카리터 십",
    "喰": "먹을 식", "噌": "떠들썩할 쟁", "塙": "굳을 각", "崚": "험준할 릉", "惣": "모두 총",
    "捗": "거둘 보, 칠 척", "摑": "칠 괵, 잡을 괵", "掴": "칠 괵, 잡을 괵", "晒": "쬘 쇄",
    "槇": "나무 끝 전", "槙": "나무 끝 전", "澪": "강 이름 령", "祢": "아버지 사당 녜",
    "禰": "아버지 사당 녜", "舗": "가게 포, 펼 포", "萠": "싹 맹", "蕗": "감초 로, 머위 로",
    "錆": "자세할 창, 녹 창", "鵜": "사다새 제, 가마우지 제",
}


# 원본 훈음이 옛 뜻이나 드문 뜻을 앞세운 글자의 대표 훈음. 맨 앞에 놓인다.
PREFERRED = {
    "金": "쇠 금", "社": "모일 사", "発": "필 발", "題": "제목 제", "点": "점 점", "区": "구분할 구",
    "県": "고을 현", "第": "차례 제", "予": "미리 예", "文": "글월 문", "組": "짤 조", "台": "대 대",
    "町": "밭두둑 정", "球": "공 구", "止": "그칠 지", "配": "나눌 배", "宮": "집 궁", "残": "남을 잔",
    "然": "그럴 연", "商": "장사 상", "景": "볕 경", "極": "다할 극", "岡": "산등성이 강", "答": "대답 답",
    "港": "항구 항", "候": "기후 후", "敗": "패할 패", "管": "대롱 관", "号": "이름 호", "森": "수풀 삼",
    "館": "집 관", "給": "줄 급", "富": "부유할 부", "昭": "밝을 소", "駅": "역 역", "旅": "나그네 려",
    "城": "재 성", "茶": "차 다", "荷": "멜 하", "械": "기계 계", "犬": "개 견", "梨": "배나무 리",
    "刷": "인쇄할 쇄", "利": "이로울 리", "料": "헤아릴 료", "位": "자리 위", "置": "둘 치", "受": "받을 수",
    "対": "대할 대", "通": "통할 통", "本": "근본 본", "公": "공평할 공", "取": "가질 취", "院": "집 원",
    "品": "물건 품", "計": "셀 계", "係": "맬 계", "特": "특별할 특", "終": "마칠 종", "局": "판 국",
    "研": "갈 연", "消": "사라질 소", "神": "귀신 신", "番": "차례 번", "乗": "탈 승", "親": "친할 친",
    "仕": "섬길 사", "差": "다를 차", "課": "공부할 과", "申": "거듭 신", "注": "부을 주", "科": "과목 과",
    "丸": "둥글 환", "戸": "집 호", "卒": "마칠 졸", "等": "무리 등", "令": "하여금 령", "季": "계절 계",
    "願": "원할 원", "札": "편지 찰", "沖": "화할 충", "借": "빌릴 차", "包": "쌀 포", "焼": "불사를 소",
    "章": "글 장", "典": "법 전", "浴": "목욕할 욕", "兆": "억조 조", "詩": "시 시", "兄": "형 형",
    "矢": "화살 시", "丁": "고무래 정", "泣": "울 읍", "帳": "장막 장", "員": "인원 원", "野": "들 야",
    "平": "평평할 평", "話": "말씀 화", "教": "가르칠 교", "書": "글 서", "考": "생각할 고", "物": "물건 물",
    "感": "느낄 감", "打": "칠 타", "運": "옮길 운", "算": "셈 산", "究": "연구할 구", "線": "줄 선",
    "早": "이를 조", "谷": "골 곡", "悪": "악할 악", "週": "주일 주", "岸": "언덕 안", "客": "손 객",
    "息": "쉴 식", "曜": "빛날 요", "湯": "끓일 탕", "漢": "한나라 한", "老": "늙을 로", "辞": "말씀 사",
    "経": "지날 경", "制": "절제할 제", "総": "다 총", "領": "거느릴 령", "支": "지탱할 지", "派": "갈래 파",
    "済": "건널 제", "解": "풀 해", "際": "즈음 제", "査": "조사할 사", "策": "꾀 책", "件": "물건 건",
    "勢": "형세 세", "応": "응할 응", "演": "펼 연", "格": "격식 격", "税": "세금 세", "検": "검사할 검",
    "営": "경영할 영", "職": "직분 직", "構": "얽을 구", "防": "막을 방", "収": "거둘 수", "規": "법 규",
    "備": "갖출 비", "輸": "보낼 수", "述": "펼 술", "率": "비율 률", "衛": "지킬 위", "準": "준할 준",
    "復": "회복할 복", "姿": "모양 자", "閣": "집 각", "脳": "뇌 뇌", "型": "모형 형", "推": "밀 추",
    "程": "길 정", "接": "이을 접", "討": "칠 토", "処": "곳 처", "激": "격할 격", "批": "비평할 비",
    "券": "문서 권", "編": "엮을 편", "除": "덜 제", "弁": "분별할 변", "就": "나아갈 취", "将": "장수 장",
    "厳": "엄할 엄", "遺": "남길 유", "貿": "무역할 무", "装": "꾸밀 장", "素": "본디 소", "航": "배 항",
    "模": "본뜰 모", "適": "맞을 적", "暴": "사나울 폭", "盛": "성할 성", "延": "늘일 연", "略": "간략할 략",
    "承": "이을 승", "版": "판목 판", "築": "쌓을 축", "我": "나 아", "染": "물들 염", "困": "곤할 곤",
    "傷": "다칠 상", "秘": "숨길 비", "欲": "하고자 할 욕", "縮": "줄일 축", "枚": "낱 매", "属": "붙일 속",
    "複": "겹칠 복", "郵": "우편 우", "似": "닮을 사", "探": "찾을 탐", "射": "쏠 사", "巻": "책 권",
    "賃": "품삯 임", "預": "맡길 예", "納": "들일 납", "誕": "낳을 탄", "純": "순수할 순", "訳": "번역할 역",
    "吸": "마실 흡", "快": "쾌할 쾌", "沿": "물 따라갈 연", "誠": "정성 성", "俳": "배우 배", "誤": "그르칠 오",
    "尊": "높을 존", "液": "진 액", "酸": "실 산", "句": "글귀 구", "縦": "세로 종", "頂": "정수리 정",
    "穴": "구멍 혈", "熟": "익을 숙", "綿": "솜 면", "潔": "깨끗할 결", "机": "책상 궤", "論": "논할 론",
    "増": "더할 증", "護": "도울 호", "展": "펼 전", "導": "인도할 도", "故": "연고 고", "己": "몸 기",
    "鋼": "강철 강", "寸": "마디 촌", "異": "다를 이", "桜": "앵두 앵, 벚나무 앵",
}


def split_pairs(text):
    """'갈대 위, 작은 배 위' -> [('갈대', '위'), ('작은 배', '위')]"""
    out = []
    for item in re.split(r"[,，/]", text):
        item = item.strip()
        if not item:
            continue
        m = re.match(r"^(.*\S)\s+(\S{1,2})$", item)
        hun, eum = (m.group(1), m.group(2)) if m else (item, "")
        # '초.실 산'처럼 점으로 이어 쓴 뜻은 따로 나눈다
        for h in (hun.split(".") if re.match(r"^[가-힣]+(\.[가-힣]+)+$", hun) else [hun]):
            out.append((h, eum))
    return out


HANJA_RE = re.compile(r"[㐀-鿿豈-﫿]")
CHO_N, CHO_R, CHO_O = 2, 5, 11
JUNG_Y = {2, 6, 7, 12, 17, 20}      # ㅑ ㅕ ㅖ ㅛ ㅠ ㅣ
JUNG_A = {0, 1, 8, 11, 13, 18}      # ㅏ ㅐ ㅗ ㅚ ㅜ ㅡ


def own_pairs(ch):
    """hanja.txt의 훈음. '黨의 略字', '衞와 同字' 같은 주석 항목은 훈음이 아니므로 뺀다."""
    pairs = []
    keys = {eum for eum, _ in hanja.get(ch, [])}
    has_words = any(word_eum.get((ch, e), 0) for e in keys)
    for eum, text in hanja.get(ch, []):
        for hun, e in split_pairs(text):
            if HANJA_RE.search(hun) or HANJA_RE.search(e):
                continue
            e = e or eum
            # 두음법칙형(냉)은 본음(랭)이 실제 단어에서 쓰일 때만 본음으로 합친다.
            for b in bon_eum(e):
                if word_eum.get((ch, b), 0) > 0 or (b in keys and not has_words):
                    e = b
                    break
            # 반대로 단어에서 한 번도 안 쓰이는 본음 표기(異 '리')는 실제 쓰이는 음(이)으로 돌린다.
            if has_words and not word_eum.get((ch, e), 0):
                for d in dueum_forms(e):
                    if word_eum.get((ch, d), 0) > 0:
                        e = d
                        break
            pairs.append((hun, e))
    # 단어에서 많이 쓰이는 음의 훈음을 앞에 둔다 (食: '밥 먹일 사'보다 '밥 식'이 먼저).
    pairs.sort(key=lambda p: -eum_weight(ch, p[1]))
    return pairs


def dueum_forms(e):
    """본음에 두음법칙을 적용한 꼴 (락 -> 낙, 려 -> 여, 녀 -> 여)."""
    if len(e) != 1 or not ("가" <= e <= "힣"):
        return []
    n = ord(e) - 0xAC00
    cho, jung, jong = n // 588, (n % 588) // 28, n % 28
    mk = lambda c: chr(0xAC00 + c * 588 + jung * 28 + jong)
    if cho == 5:
        return [mk(11)] if jung in JUNG_Y else ([mk(2)] if jung in JUNG_A else [])
    if cho == 2 and jung in JUNG_Y:
        return [mk(11)]
    return []


def eum_weight(ch, e):
    return word_eum.get((ch, e), 0) + sum(word_eum.get((ch, d), 0) for d in dueum_forms(e))


def note_refs(ch):
    """주석 항목('黨의 略字')이 가리키는 본래 글자들."""
    refs = []
    for _, text in hanja.get(ch, []):
        for item in re.split(r"[,，/]", text):
            m = re.match(r"^\s*((?:[㐀-鿿豈-﫿]·?)+)(?:의|과|와)\s", item)
            if m:
                for c in HANJA_RE.findall(m.group(1)):
                    if c != ch and c not in refs:
                        refs.append(c)
    return refs


def variant_targets(ch):
    seen, out = {ch}, []
    for t in note_refs(ch):
        if t not in seen:
            seen.add(t)
            out.append(("note", t))
    for field in VAR_ORDER:
        for t in variants.get(ch, {}).get(field, []):
            if t not in seen:
                seen.add(t)
                out.append((field, t))
    for t in reverse.get(ch, []):
        if t not in seen:
            seen.add(t)
            out.append(("reverse", t))
    for t in kd_var.get(ch, []):
        if t not in seen:
            seen.add(t)
            out.append(("kanjidic", t))
    if ch in MANUAL_VARIANT and MANUAL_VARIANT[ch] not in seen:
        out.append(("manual", MANUAL_VARIANT[ch]))
    return out


def bon_eum(e):
    """두음법칙이 적용된 음의 본음 후보 (낙 -> 락, 여 -> 려/녀)."""
    if len(e) != 1 or not ("가" <= e <= "힣"):
        return []
    n = ord(e) - 0xAC00
    cho, jung, jong = n // 588, (n % 588) // 28, n % 28
    mk = lambda c: chr(0xAC00 + c * 588 + jung * 28 + jong)
    if cho == CHO_O and jung in JUNG_Y:
        return [mk(CHO_R), mk(CHO_N)]
    if cho == CHO_N and jung in JUNG_A:
        return [mk(CHO_R)]
    return []


def dedupe(pairs):
    """같은 뜻이 여러 음으로 겹치면 처음(대표 음) 것만 남긴다."""
    seen, out = set(), []
    for hun, eum in pairs:
        if hun in seen:
            continue
        seen.add(hun)
        out.append((hun, eum))
    return out


stats = {"own": 0, "old": 0, "variant": 0, "manual": 0, "none": 0}
missing = []
rows = []
for ch in chars:
    k = kdic.get(ch, {"grade": 0, "strokes": 0, "freq": 0, "on": [], "kun": [], "ko": []})
    ko = list(k["ko"]) or khangul.get(ch, [])
    pairs = []
    # 일본 신자체는 구자체의 훈음을 맨 앞에 둔다 (芸 → 藝 '재주 예').
    for t in variants.get(ch, {}).get("kJapaneseOldVariant", []):
        pairs += own_pairs(t)
    if pairs:
        stats["old"] += 1
        pairs += own_pairs(ch)
    else:
        pairs = own_pairs(ch)
        if pairs:
            stats["own"] += 1
    if not pairs:
        for field, t in variant_targets(ch):
            p = own_pairs(t)
            if p:
                # 음이 전혀 겹치지 않는 대응은 다른 글자일 가능성이 높아 버린다.
                eums = {e for _, e in p}
                mine = set(ko) | {e for e, _ in hanja.get(ch, [])}
                if mine and not (eums & mine):
                    continue
                pairs = p
                stats["variant"] += 1
                break
    if not pairs and ch in MANUAL:
        pairs = split_pairs(MANUAL[ch])
        stats["manual"] += 1
    if not pairs:
        stats["none"] += 1
        missing.append(ch)
    if ch in PREFERRED:
        pairs = split_pairs(PREFERRED[ch]) + pairs
    pairs = dedupe(pairs)
    eums = []
    for e in [e for _, e in pairs] + ko + [e for e, _ in hanja.get(ch, [])]:
        if not e or e in eums:
            continue
        # 두음법칙형과 본음이 함께 있으면 훈음에 쓰인 쪽 하나만 남긴다
        if any(b in eums for b in bon_eum(e)) or any(d in eums for d in dueum_forms(e)):
            continue
        eums.append(e)
    ko = eums
    hun = ", ".join((h + " " + e).strip() for h, e in pairs)

    def kun_fmt(r):
        r = r.strip("-")
        if "." in r:
            a, b = r.split(".", 1)
            return a + "(" + b + ")"
        return r

    kun = []
    for r in k["kun"]:
        r = kun_fmt(r)
        if r not in kun:
            kun.append(r)
    rows.append({
        "c": ch, "hun": hun, "ko": ko, "on": k["on"], "kun": kun,
        "s": k["strokes"], "g": k["grade"], "f": k["freq"],
    })


def rank(r):
    g = r["g"] if r["g"] else 99
    f = r["f"] if r["f"] else 9999
    return (0 if g <= 8 else (1 if g <= 10 else 2), f, g, r["s"], ord(r["c"]))


rows.sort(key=rank)
lines = []
for r in rows:
    lines.append("\t".join([
        r["c"], r["hun"], "·".join(r["ko"]), "·".join(r["on"]), "·".join(r["kun"]),
        str(r["s"]), str(r["g"]),
    ]))
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("/* 한자 사전 데이터. 출처: KANJIDIC2 (CC BY-SA 4.0, EDRDG), libhangul hanja.txt (BSD), Unihan (Unicode License).\n")
    f.write("   한 줄 = 한자 \\t 한국어 훈음 \\t 한국어 음 \\t 음독 \\t 훈독 \\t 획수 \\t 학년 */\n")
    f.write("window.KANJI_DICT = " + json.dumps("\n".join(lines), ensure_ascii=False) + ";\n")

print("kanji:", len(rows), "| size:", os.path.getsize(OUT), "bytes")
print("stats:", stats)
jm = [c for c in missing if kdic.get(c, {}).get("grade", 0)]
print("missing with grade (%d): %s" % (len(jm), "".join(jm)))
print("missing others (%d): %s" % (len(missing) - len(jm), "".join(c for c in missing if c not in jm)[:400]))
for c in "葦学国芸缶糸虫予弁台体医欠冷樂楽円働一日本語":
    for r in rows:
        if r["c"] == c:
            print(lines[rows.index(r)])
