# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | **한국어** | [Español](./README.es.md) | [Français](./README.fr.md)

> 참고: 본 프로젝트의 기준 문서는 영문판 [README.md](./README.md)이며, 번역본은 일부 지연될 수 있습니다.

> **Chrome, 린터, 데스크톱 에뮬레이터에서는 통과하지만 iOS Safari / WebKit에서 조용히 깨지거나 동작이 달라지는 표준 CSS·JS·빌드 산출물·HTTP 패턴**을 작성 시점에 방지하는 가드레일 Skill입니다.

---

## 역할 분담

- 최신 JS/CSS 문법 및 Web API 호환성(`Set.union()`, RegExp `v`, CSS nesting, `Object.groupBy()`, `anchor-name`, `requestIdleCallback` 등)은 `eslint-plugin-compat`, `es-check`, Stylelint 호환 플러그인 + `browserslist`에 맡기고, 이 Skill은 도구가 잡지 못하는 **“문법은 정상이나 동작·렌더링이 다른”** 함정에 집중합니다.
- EU 등 일부 예외를 제외하면 iOS의 Chrome·Edge·Firefox·인앱 WebView 모두 **WebKit** 엔진을 사용합니다.

---

## 포함된 16가지 조용한 함정

| 분류 | ID | 함정 내용 | 영향 범위 |
| --- | --- | --- | --- |
| **특정 버전** | `V1` | `fixed` 오버레이 내부 `sticky` 미렌더링 (DOM 좌표·히트테스트는 정상) | iOS 26 (27 정상) |
| | `V2` | 교차 사이트 이동 시 이전 `Referrer-Policy` 누수 (WebKit Bug `309645`) | WebKit 26.x (Safari 27 수정) |
| | `V3` | Safari UA OS 버전 동결 (`18_6` / `18_7`); iOS 판별 후 `Version/` 파싱 | iOS 26+ Safari |
| | `V4` | 빌드된 CSS `@media (width >= ...)` 브레이크포인트 무시 (Tailwind v4는 16.4+ 필수) | Safari <= 16.3 |
| | `V5` | 정규식 후방탐색 `(?<=...)` / `(?<!...)` 파싱 시 `SyntaxError` | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | 가상 키보드가 `visualViewport`만 축소 (`interactive-widget` 안정판 미지원, 27.3 beta 지원) | iOS WebKit |
| | `W2` | iPadOS 데스크톱 모드 UA가 `Macintosh`로 보고됨 | iPadOS 13+ |
| | `W3` | 0-패딩 없는 `new Date('2026-3-5')`가 `Invalid Date` (`new Date(y, m - 1, d)` 사용, UTC 자정 변환 주의) | WebKit 17.0–18.5 (26.4부터 정상) |
| | `W4` | 비동기 `clipboard` / `window.open()` 제스처 만료 + `window.open(..., 'noopener'\|'noreferrer')`의 `null` 반환 | Safari / WebKit |
| | `W5` | `<button>`·`<a>`·체크박스 클릭 시 포커스 이동 안 됨 (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W6` | WebKit ITP가 JS `document.cookie` (최대 7일 / 링크 장식 24시간)와 스토리지 (Safari 사용 7일)를 각각 제한 | 전체 WebKit |
| **크로스브라우저 / 모바일** | `M1` | `100vh` 주소창 축소 높이 기준 + 모달 `flex` 너비 축소·`transform` 함정 | 모바일 (iOS 두드러짐) |
| | `M2` | 스크롤 시 주소창 축소로 높이 전용 `window.resize` 발화 (너비 의존 로직만 가드) | 모바일 |
| | `M3` | `overflow-x: hidden`이 암묵적 `overflow-y: auto`를 유발해 `sticky` 무력화 | Chromium 및 WebKit |
| | `M4` | Grid `1fr`가 콘텐츠 너비로 확장되어 가로 스크롤 발생 | Chromium 및 WebKit |
| | `M5` | `paint-order` 없는 `-webkit-text-stroke` 획 침식 / 스와이프 뒤로가기 `bfcache` | 모바일 / iOS |

---

## 빠른 시작

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
python3 -m http.server 8080 -d "$SKILL_DIR/repro"
```

---

## 라이선스

[MIT](./LICENSE)
