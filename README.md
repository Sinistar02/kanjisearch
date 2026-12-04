# 한자 검색 — 손글씨 검색

손으로 그린 한자를 인식해 가장 비슷한 한자 8개를 찾아 주는 정적 웹 사이트입니다.
서버 없이 브라우저 안에서만 동작하며, GitHub Pages에 그대로 올릴 수 있습니다.

- 손글씨 인식: 일본 한자 6,417자와 가나 146자 (획순·획수가 달라도 인식)
- 검색: 한국어 뜻·음(예: `갈대`, `갈대 위`, `먹다`), 한자(예: `葦`), 가나 읽기(예: `あし`, `アシ`, `たべる`)

## 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `index.html`, `css/`, `js/` | 화면과 동작 |
| `js/recognizer.js` | 필기 인식 엔진 |
| `js/search.js` | 사전 검색 |
| `data/strokes.js` | 인식용 획 데이터 (생성물) |
| `data/dict.js` | 검색용 사전 데이터 (생성물) |
| `tools/` | 데이터 생성 스크립트와 인식 정확도 평가 페이지 (사이트 동작에는 필요 없음) |

## GitHub Pages에 올리기

1. 이 폴더를 GitHub 저장소에 올립니다.
2. 저장소의 **Settings → Pages**에서 Source를 **Deploy from a branch**, 브랜치는 `main`, 폴더는 `/ (root)`로 지정합니다.
3. 잠시 뒤 `https://<계정>.github.io/<저장소>/` 에서 열립니다.

모든 경로가 상대 경로라 저장소 이름이 무엇이든 그대로 동작합니다. 빌드 과정은 없습니다.

## 내 컴퓨터에서 열기

`index.html`을 더블클릭해도 열리지만, 실제 배포 환경과 같게 보려면 간단한 서버를 띄우세요.

```
python -m http.server 8765
```

그다음 브라우저에서 `http://localhost:8765` 를 엽니다.

## 데이터 다시 만들기

`data/` 안의 두 파일은 아래 원본에서 만들어집니다. 원본은 저장소에 넣지 않습니다(`tools/raw/`, `.gitignore`에 등록).

| 원본 | 놓을 위치 |
| --- | --- |
| [KanjiVG](https://github.com/KanjiVG/kanjivg/releases) `kanjivg-*.xml.gz` | `tools/raw/kanjivg/` |
| [KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project) `kanjidic2.xml.gz` | `tools/raw/kanjidic2/` |
| [libhangul](https://github.com/libhangul/libhangul) `data/hanja/hanja.txt` | `tools/raw/hanja/` |
| [Unihan](https://www.unicode.org/Public/UCD/latest/ucd/) `Unihan.zip` | `tools/raw/unihan/` |

```
python tools/build_strokes.py tools/raw data/strokes.js
python tools/build_dict.py tools/raw data/dict.js
```

인식 정확도는 `tools/eval.html`을 열어 콘솔에서 `Eval.runAll()`로 잴 수 있습니다. 낙서 획 판정(`isForeignStroke`)은 `Eval.foreign()`으로 잽니다.

## 데이터 출처와 라이선스

- **KanjiVG** © Ulrich Apel — [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). `data/strokes.js`는 KanjiVG의 획 데이터를 가공한 2차 저작물이며 같은 라이선스를 따릅니다. <https://kanjivg.tagaini.net>
- **KANJIDIC2** © Electronic Dictionary Research and Development Group — [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). `data/dict.js`의 음독·훈독·획수·학년 정보에 쓰였으며, `data/dict.js`는 같은 라이선스를 따릅니다. <https://www.edrdg.org/wiki/index.php/KANJIDIC_Project>
- **libhangul hanja.txt** © 2005, 2006 Choe Hwanjin — BSD 3-Clause (아래 전문). 한국어 훈음에 쓰였습니다.
- **Unihan Database** © Unicode, Inc. — [Unicode License v3](https://www.unicode.org/license.txt). 일본 신자체와 구자체의 대응에 쓰였습니다.

### libhangul hanja.txt 라이선스 전문

```
Copyright (c) 2005,2006 Choe Hwanjin
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the author nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```
