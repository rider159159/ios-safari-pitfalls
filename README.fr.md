# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | **Français**

> Remarque : La documentation de référence est la version anglaise [README.md](./README.md) ; les traductions peuvent occasionnellement accuser un léger retard.

> Garde-fous à l'écriture pour les **motifs CSS, JavaScript, bundles compilés et en-têtes HTTP standards qui passent Chrome, les linters et les émulateurs desktop mais échouent silencieusement ou plantent sur iOS Safari / WebKit**. Testé avec Claude Code et conçu pour tout outil d'IA compatible `SKILL.md`.

---

## Pourquoi ce Skill ?

1. **Chrome, les linters et les émulateurs restent au vert :** `new Date('2026-03-15 12:00:00')`, `await` avant `navigator.clipboard.writeText()` ou `window.open()`, `grid-template-columns: 1fr`, `overflow-x: hidden` autour de `position: sticky`, ou l'absence de `Referrer-Policy` passent sans erreur dans Chrome.
2. **La chaîne de build réécrit du CSS pourtant sûr :** Même si le code source utilise `@media (min-width: 768px)`, Tailwind CSS v4 / PostCSS compile en `@media (width >= 768px)`, désactivant tous les breakpoints sur Safari <= 16.3. Il faut scanner le **bundle compilé**.
3. **Les régressions liées à une version échappent aux sondes DOM et émulateurs :** Sur iOS 26, un `sticky` dans une modale `fixed` peut ne pas s'afficher alors que `getBoundingClientRect()` et `elementFromPoint()` semblent normaux ; WebKit 26.x peut hériter du `Referrer-Policy` du site précédent (WebKit Bug `309645`) ; Safari 26+ fige la version OS dans l'UA (`18_6` / `18_7`).
4. **Sur iOS, suivez la version et non la marque du navigateur :** Hors exceptions régionales limitées (UE), Chrome, Edge, Firefox et les WebViews iOS reposent tous sur **WebKit**.

---

## Les 16 pièges silencieux couverts

| Groupe | ID | Piège | Portée |
| --- | --- | --- | --- |
| **Liés à une version** | `V1` | `sticky` dans un overlay `fixed` ne se peint pas (géométrie DOM normale) | iOS 26 (corrigé en 27) |
| | `V2` | Navigation cross-site hérite du `Referrer-Policy` précédent (Bug `309645`) | WebKit 26.x |
| | `V3` | L'UA Safari fige la version OS (`18_6` / `18_7`) ; lire `Version/` d'abord | Safari iOS 26+ |
| | `V4` | CSS compilé `@media (width >= ...)` ignore tous les breakpoints | Safari <= 16.3 |
| | `V5` | Lookbehind regex `(?<=...)` / `(?<!...)` lève `SyntaxError` au parsing | Safari <= 16.3 |
| **Tout WebKit** | `W1` | Grid `1fr` s'étend à la largeur du contenu et provoque un scroll horizontal | WebKit |
| | `W2` | Le clavier réduit uniquement `visualViewport` (`interactive-widget` non supporté sur iOS stable) | iOS WebKit |
| | `W3` | Le mode bureau d'iPadOS annonce `Macintosh` dans l'UA | iPadOS 13+ |
| | `W4` | `new Date()` rejette les dates avec espace et les offsets sans deux-points (`+0800`) | Tout WebKit |
| | `W5` | `await` avant `clipboard.writeText()` / `window.open()` perd l'activation utilisateur | Tout WebKit |
| | `W6` | Cliquer sur `<button>`, `<a>` ou checkbox ne déplace pas le focus (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W7` | WebKit ITP limite `document.cookie` JS et le stockage à 7 jours (24h avec link decoration) | Tout WebKit |
| **Mobile** | `M1` | `100vh` utilise la hauteur barre repliée + pièges `flex` et `transform` sur modale | Mobile (critique sur iOS) |
| | `M2` | Le scroll replie la barre d'URL et déclenche `window.resize` en hauteur seule | Mobile |
| | `M3` | `overflow-x: hidden` force `overflow-y: auto` et casse `position: sticky` | Mobile / WebKit |
| | `M4` | `-webkit-text-stroke` ronge les glyphes sans `paint-order` ; `bfcache` au swipe saute `load` | Mobile / iOS |

---

## Démarrage rapide

```bash
# Scanner le code source et les bundles compilés (--built)
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# Vérifier l'en-tête Referrer-Policy en local (localhost uniquement par défaut)
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# Lancer la suite de tests de régression intégrée
node --test scripts/check-ios-traps.test.mjs

# Ouvrir le laboratoire de reproduction minimale sur un vrai iPhone
python3 -m http.server 8080 -d repro
```

---

## Licence

[MIT](./LICENSE)
