# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | **Français**

> Remarque : La documentation de référence est la version anglaise [README.md](./README.md) ; les traductions peuvent occasionnellement accuser un léger retard.

> Garde-fous à l'écriture pour les **motifs CSS, JavaScript, bundles compilés et en-têtes HTTP standards qui passent Chrome, les linters et les émulateurs desktop mais échouent silencieusement ou divergent sur iOS Safari / WebKit**.

---

## Périmètre et outils complémentaires

- Pour la syntaxe JS/CSS récente et la compatibilité des API Web (`Set.union()`, RegExp `v`, CSS nesting, `Object.groupBy()`, `anchor-name`, `requestIdleCallback`), appuyez-vous sur `eslint-plugin-compat`, `es-check` et les plugins Stylelint avec `browserslist`. Ce Skill couvre ce que ces outils ne détectent pas : **une syntaxe valide dont le comportement ou le rendu diverge sur iOS/WebKit**.
- Hors exceptions régionales limitées (UE), Chrome, Edge, Firefox et les WebViews iOS reposent tous sur **WebKit**.

---

## Les 16 pièges silencieux couverts

| Groupe | ID | Piège | Portée |
| --- | --- | --- | --- |
| **Liés à une version** | `V1` | `sticky` dans un overlay `fixed` ne se peint pas (géométrie DOM normale) | iOS 26 (normal en 27) |
| | `V2` | Navigation cross-site hérite du `Referrer-Policy` précédent (Bug `309645`) | WebKit 26.x (corrigé Safari 27) |
| | `V3` | L'UA Safari fige la version OS (`18_6` / `18_7`) ; vérifier iOS avant de lire `Version/` | Safari iOS 26+ |
| | `V4` | CSS compilé `@media (width >= ...)` ignore les breakpoints (Tailwind v4 exige 16.4+) | Safari <= 16.3 |
| | `V5` | Lookbehind regex `(?<=...)` / `(?<!...)` lève `SyntaxError` au parsing | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | Le clavier réduit uniquement `visualViewport` (`interactive-widget` non stable ; 27.3 beta) | iOS WebKit |
| | `W2` | Le mode bureau d'iPadOS annonce `Macintosh` dans l'UA | iPadOS 13+ |
| | `W3` | `new Date('2026-3-5')` renvoie `Invalid Date` (utiliser `new Date(y, m - 1, d)`, pas `'YYYY-MM-DD'` UTC) | WebKit 17.0–18.5 (ok dès 26.4) |
| | `W4` | Expiration d'activation async (`clipboard` / `window.open()`) + `window.open(..., 'noopener'\|'noreferrer')` renvoie `null` | Safari / WebKit |
| | `W5` | Cliquer sur `<button>`, `<a>` ou checkbox ne déplace pas le focus (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W6` | WebKit ITP limite `document.cookie` JS (max 7 jours / 24h link decoration) et stockage (7 jours d'utilisation Safari) | Tout WebKit |
| **Cross-Browser / Mobile** | `M1` | `100vh` utilise la hauteur barre repliée + pièges `flex` et `transform` sur modale | Mobile (critique sur iOS) |
| | `M2` | Le scroll replie la barre d'URL et déclenche `window.resize` en hauteur seule (filtrer uniquement la logique liée à la largeur) | Mobile |
| | `M3` | `overflow-x: hidden` force `overflow-y: auto` et casse `position: sticky` | Chromium et WebKit |
| | `M4` | Grid `1fr` s'étend à la largeur du contenu et provoque un scroll horizontal | Chromium et WebKit |
| | `M5` | `-webkit-text-stroke` ronge les glyphes sans `paint-order` ; `bfcache` au swipe saute `load` | Mobile / iOS |

---

## Démarrage rapide

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
python3 -m http.server 8080 -d "$SKILL_DIR/repro"
```

---

## Licence

[MIT](./LICENSE)
