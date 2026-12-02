# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | **Español** | [Français](./README.fr.md)

> Nota: La documentación principal es la versión en inglés [README.md](./README.md); las traducciones pueden quedar ocasionalmente rezagadas.

> Reglas de prevención en tiempo de escritura para **patrones estándar de CSS, JavaScript, bundles compilados y HTTP que pasan en Chrome, linters y emuladores de escritorio, pero fallan en silencio o divergen en iOS Safari / WebKit**.

---

## Alcance y herramientas complementarias

- Para sintaxis moderna de JS/CSS y soporte de APIs web (`Set.union()`, RegExp `v`, CSS nesting, `Object.groupBy()`, `anchor-name`, `requestIdleCallback`), usa `eslint-plugin-compat`, `es-check` y plugins de compatibilidad de Stylelint con `browserslist`. Este Skill cubre lo que esas herramientas no detectan: **sintaxis válida con distinto comportamiento o renderizado en iOS/WebKit**.
- Salvo excepciones regionales acotadas (UE), Chrome, Edge, Firefox y los WebViews en iOS usan **WebKit**.

---

## Las 16 trampas silenciosas cubiertas

| Grupo | ID | Trampa | Alcance |
| --- | --- | --- | --- |
| **Por versión** | `V1` | `sticky` dentro de un overlay `fixed` no se pinta (geometría DOM normal) | iOS 26 (normal en 27) |
| | `V2` | Navegación cross-site hereda `Referrer-Policy` previo (WebKit Bug `309645`) | WebKit 26.x (corregido Safari 27) |
| | `V3` | Safari UA congela versión del SO (`18_6` / `18_7`); validar iOS antes de leer `Version/` | Safari iOS 26+ |
| | `V4` | CSS compilado `@media (width >= ...)` ignora breakpoints (Tailwind v4 exige 16.4+) | Safari <= 16.3 |
| | `V5` | Lookbehind regex `(?<=...)` / `(?<!...)` lanza `SyntaxError` al parsear | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | El teclado solo reduce `visualViewport` (`interactive-widget` no estable; 27.3 beta) | iOS WebKit |
| | `W2` | Modo escritorio de iPadOS reporta `Macintosh` en el UA | iPadOS 13+ |
| | `W3` | `new Date('2026-3-5')` sin ceros devuelve `Invalid Date` (usa `new Date(y, m - 1, d)`, no `'YYYY-MM-DD'` UTC) | WebKit 17.0–18.5 (ok desde 26.4) |
| | `W4` | Expiración async en `clipboard` / `window.open()` + `window.open(..., 'noopener'\|'noreferrer')` devuelve `null` | Safari / WebKit |
| | `W5` | Hacer clic en `<button>`, `<a>` o checkbox no mueve el foco (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W6` | WebKit ITP limita `document.cookie` JS (máx. 7 días / 24h link decoration) y almacenamiento (7 días de uso de Safari) | Todo WebKit |
| **Cross-Browser / Móvil** | `M1` | `100vh` usa altura con barra contraída + trampa de contracción `flex` y `transform` | Móvil (peor en iOS) |
| | `M2` | El scroll colapsa la barra de URL y dispara `window.resize` solo de altura (filtrar solo lógica dependiente de ancho) | Móvil |
| | `M3` | `overflow-x: hidden` calcula `overflow-y: auto` y rompe `position: sticky` | Chromium y WebKit |
| | `M4` | Grid `1fr` se expande al ancho del contenido causando scroll horizontal | Chromium y WebKit |
| | `M5` | `-webkit-text-stroke` recorta trazos sin `paint-order`; `bfcache` al deslizar omite `load` | Móvil / iOS |

---

## Inicio rápido

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
python3 -m http.server 8080 -d "$SKILL_DIR/repro"
```

---

## Licencia

[MIT](./LICENSE)
