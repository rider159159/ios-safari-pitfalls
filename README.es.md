# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | **Español** | [Français](./README.fr.md)

> Nota: La documentación principal es la versión en inglés [README.md](./README.md); las traducciones pueden quedar ocasionalmente rezagadas.

> Reglas de prevención en tiempo de escritura para **patrones estándar de CSS, JavaScript, salida de compilación y HTTP que pasan en Chrome, linters y emuladores de escritorio, pero fallan en silencio o lanzan errores en iOS Safari / WebKit**. Probado en Claude Code y compatible con cualquier herramienta de IA que use `SKILL.md`.

---

## Por qué existe este Skill

1. **Chrome, linters y emuladores muestran todo en verde:** `new Date('2026-03-15 12:00:00')`, `await` antes de `navigator.clipboard.writeText()` o `window.open()`, `grid-template-columns: 1fr`, `overflow-x: hidden` sobre `position: sticky`, u omitir `Referrer-Policy` funcionan sin error en Chrome.
2. **Las herramientas de build reescriben CSS seguro:** Incluso escribiendo `@media (min-width: 768px)`, Tailwind CSS v4 / PostCSS compila a `@media (width >= 768px)`, anulando todos los breakpoints en Safari <= 16.3. Hay que inspeccionar el **bundle compilado**.
3. **Las regresiones por versión evaden sondas DOM y emuladores:** En iOS 26, `sticky` dentro de un modal `fixed` puede dejar de pintarse mientras `getBoundingClientRect()` y `elementFromPoint()` informan coordenadas normales; WebKit 26.x puede heredar `Referrer-Policy` entre sitios (WebKit Bug `309645`); y Safari 26+ congela la versión del SO en el UA (`18_6` / `18_7`).
4. **En iOS importa la versión, no la marca del navegador:** Salvo excepciones regionales acotadas (como la UE), Chrome, Edge, Firefox y los WebViews en iOS usan **WebKit**.

---

## Las 16 trampas silenciosas cubiertas

| Grupo | ID | Trampa | Alcance |
| --- | --- | --- | --- |
| **Por versión** | `V1` | `sticky` dentro de un overlay `fixed` no se pinta (geometría DOM sigue normal) | iOS 26 (corregido en 27) |
| | `V2` | Navegación cross-site hereda `Referrer-Policy` previo (WebKit Bug `309645`) | WebKit 26.x |
| | `V3` | Safari UA congela versión del SO (`18_6` / `18_7`); leer `Version/` primero | Safari iOS 26+ |
| | `V4` | CSS compilado `@media (width >= ...)` ignora todos los breakpoints | Safari <= 16.3 |
| | `V5` | Lookbehind regex `(?<=...)` / `(?<!...)` lanza `SyntaxError` al parsear | Safari <= 16.3 |
| **Todo WebKit** | `W1` | Grid `1fr` se expande al ancho del contenido causando scroll horizontal | WebKit |
| | `W2` | El teclado solo reduce `visualViewport` (`interactive-widget` no soportado en iOS estable) | iOS WebKit |
| | `W3` | Modo escritorio de iPadOS reporta `Macintosh` en el UA | iPadOS 13+ |
| | `W4` | `new Date()` rechaza fechas con espacio y offsets sin dos puntos (`+0800`) | Todo WebKit |
| | `W5` | `await` antes de `clipboard.writeText()` / `window.open()` pierde la activación del usuario | Todo WebKit |
| | `W6` | Hacer clic en `<button>`, `<a>` o checkbox no mueve el foco (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W7` | WebKit ITP limita `document.cookie` JS y almacenamiento a 7 días (24h con link decoration) | Todo WebKit |
| **Móvil** | `M1` | `100vh` usa altura con barra contraída + trampa de contracción `flex` y `transform` | Móvil (peor en iOS) |
| | `M2` | El scroll colapsa la barra de URL y dispara `window.resize` solo de altura | Móvil |
| | `M3` | `overflow-x: hidden` calcula `overflow-y: auto` y rompe `position: sticky` | Móvil / WebKit |
| | `M4` | `-webkit-text-stroke` recorta trazos sin `paint-order`; `bfcache` al deslizar omite `load` | Móvil / iOS |

---

## Inicio rápido

```bash
# Escanear código fuente y bundles compilados (--built)
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# Verificar cabecera Referrer-Policy en localhost (solo localhost por defecto)
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# Ejecutar pruebas de regresión integradas
node --test scripts/check-ios-traps.test.mjs

# Abrir el laboratorio mínimo de reproducción en un iPhone real
python3 -m http.server 8080 -d repro
```

---

## Licencia

[MIT](./LICENSE)
