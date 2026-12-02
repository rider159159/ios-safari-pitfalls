# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | **한국어** | [Español](./README.es.md) | [Français](./README.fr.md)

> 참고: 본 프로젝트의 기준 문서는 영문판 [README.md](./README.md)이며, 번역본은 일부 지연될 수 있습니다.

> **Chrome, 린터, 데스크톱 에뮬레이터에서는 정상 통과하지만 iOS Safari / WebKit에서만 조용히 깨지거나 오류를 내는 표준 CSS·JS·빌드 산출물·HTTP 패턴**을 작성 시점에 차단하는 가드레일 Skill입니다. Claude Code에서 검증되었으며 `SKILL.md`를 지원하는 모든 AI 코딩 도구에서 사용할 수 있습니다.

---

## 왜 이 Skill이 필요한가?

1. **Chrome·린터·에뮬레이터가 모두 통과함**: `new Date('2026-03-15 12:00:00')`, `await` 뒤의 `navigator.clipboard.writeText()` / `window.open()`, `grid-template-columns: 1fr`, `position: sticky` 상위 요소의 `overflow-x: hidden`, `Referrer-Policy` 미설정 등은 Chrome에서 오류 없이 동작합니다.
2. **빌드 파이프라인이 안전한 소스를 구형 Safari 비호환 문법으로 변환함**: 소스에 `@media (min-width: 768px)`를 써도 Tailwind CSS v4 / PostCSS가 `@media (width >= 768px)`로 컴파일하여 Safari 16.3 이하에서 모든 브레이크포인트가 무시됩니다. 반드시 **빌드 결과물**을 검사해야 합니다.
3. **특정 버전 회귀 버그는 DOM 계측과 에뮬레이터를 피함**: iOS 26의 `fixed` 내부 `sticky` 미표시 버그는 `getBoundingClientRect()`와 `elementFromPoint()`가 정상 값을 반환하며, WebKit 26.x 교차 사이트 이동은 이전 페이지의 `Referrer-Policy`를 상속할 수 있고(WebKit Bug `309645`), Safari 26+는 UA OS 버전을 동결합니다(`18_6` / `18_7`).
4. **iOS에서는 브라우저 브랜드가 아니라 버전이 기준**: EU 등 일부 예외를 제외하면 iPhone의 Chrome·Edge·Firefox·인앱 WebView 모두 **WebKit** 엔진을 사용합니다.

---

## 포함된 16가지 조용한 함정

| 분류 | ID | 함정 내용 | 영향 범위 |
| --- | --- | --- | --- |
| **특정 버전** | `V1` | `fixed` 오버레이 내부 `sticky` 미렌더링 (DOM 좌표·히트테스트는 정상) | iOS 26 (27에서 수정) |
| | `V2` | 교차 사이트 이동 시 이전 `Referrer-Policy` 누수 (WebKit Bug `309645`) | WebKit 26.x |
| | `V3` | Safari UA OS 버전 동결 (`18_6` / `18_7`), `Version/` 우선 파싱 필요 | iOS 26+ Safari |
| | `V4` | 빌드된 CSS `@media (width >= ...)`로 모든 브레이크포인트 무시 | Safari <= 16.3 |
| | `V5` | 정규식 후방탐색 `(?<=...)` / `(?<!...)` 파싱 시 `SyntaxError` | Safari <= 16.3 |
| **전체 WebKit** | `W1` | CSS Grid `1fr`가 콘텐츠 너비로 확장되어 전체 가로 스크롤 발생 | WebKit |
| | `W2` | 가상 키보드가 `visualViewport`만 축소 (안정판 iOS `interactive-widget` 미지원) | iOS WebKit |
| | `W3` | iPadOS 데스크톱 모드 UA가 `Macintosh`로 보고됨 | iPadOS 13+ |
| | `W4` | `new Date()`가 공백 구분 날짜·콜론 없는 오프셋(`+0800`)에서 `Invalid Date` 반환 | 전체 WebKit |
| | `W5` | `await` 이후 `clipboard.writeText()` / `window.open()` 호출 시 사용자 제스처 소멸 | 전체 WebKit |
| | `W6` | `<button>`·`<a>`·체크박스 클릭 시 포커스 이동 안 됨 (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W7` | WebKit ITP가 JS `document.cookie` 및 스토리지를 7일(조건부 24시간)로 제한 | 전체 WebKit |
| **모바일 공통** | `M1` | `100vh` 주소창 축소 높이 기준 + 모달 `flex` 너비 축소·`transform` 함정 | 모바일 (iOS 두드러짐) |
| | `M2` | 스크롤 시 주소창 축소로 높이 전용 `window.resize` 오발화 | 모바일 |
| | `M3` | `overflow-x: hidden`이 암묵적 `overflow-y: auto`를 유발해 `sticky` 무력화 | 모바일 / WebKit |
| | `M4` | `paint-order` 없는 `-webkit-text-stroke` 획 침식 / 스와이프 뒤로가기 `bfcache` | 모바일 / iOS |

---

## 빠른 시작

```bash
# 소스 및 빌드 산출물(--built) 스캔
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# 로컬 서버 Referrer-Policy 헤더 검증 (기본 localhost 전용)
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# 내장 회귀 테스트 실행
node --test scripts/check-ios-traps.test.mjs

# 실기기 iPhone에서 최소 재현 랩 열기
python3 -m http.server 8080 -d repro
```

---

## 라이선스

[MIT](./LICENSE)
