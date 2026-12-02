# iOS Safari & WebKit Silent Pitfalls（Agent Skill）

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | **日本語** | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> 注記：本プロジェクトの正式ドキュメントは英語版 [README.md](./README.md) です。翻訳版は一部遅れる場合があります。

> **Chrome・Linter・デスクトップエミュレータでは通るのに、iOS Safari / WebKit ではサイレントに壊れる／挙動が変わる標準 CSS・JS・ビルド出力・HTTP パターン**を実装時に防ぐガードレール Skill です。

---

## この Skill の位置づけ

- 新規 JS/CSS 構文や Web API の対応可否（`Set.union()`、RegExp `v`、CSS nesting、`Object.groupBy()`、`anchor-name`、`requestIdleCallback` 等）は `eslint-plugin-compat`・`es-check`・Stylelint 互換プラグイン＋`browserslist` に任せ、本 Skill はツールでは検知できない**「構文は合法だが実行・描画挙動が異なる」**地雷に集中します。
- EU 等の一部例外を除き、iOS 上の Chrome・Edge・Firefox・アプリ内 WebView はすべて **WebKit** です。ブラウザ名ではなく **iOS / WebKit バージョン**で追跡してください。

---

## 収録する 16 のサイレント地雷

| 区分 | ID | 罠の内容 | 影響範囲 |
| --- | --- | --- | --- |
| **特定バージョン** | `V1` | `fixed` モーダル内の `sticky` が描画されない（DOM 幾何・判定は正常） | iOS 26（27 で正常） |
| | `V2` | クロスサイト遷移で前ページの `Referrer-Policy` が引き継がれる（Bug `309645`） | WebKit 26.x（Safari 27 修正） |
| | `V3` | Safari UA の OS バージョン凍結（`18_6` / `18_7`）。先に iOS 判定してから `Version/` を読む | iOS 26+ Safari |
| | `V4` | ビルド後 CSS `@media (width >= ...)` でブレークポイント無効化（Tailwind v4 は 16.4+ 必須） | Safari <= 16.3 |
| | `V5` | 正規表現の後読み `(?<=...)` / `(?<!...)` がパース時 `SyntaxError` | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | 仮想キーボードは `visualViewport` のみ縮小（`interactive-widget` 安定版未対応・27.3 beta 対応） | iOS WebKit |
| | `W2` | iPadOS デスクトップモードの UA が `Macintosh` を返す | iPadOS 13+ |
| | `W3` | ゼロ埋めなしの `new Date('2026-3-5')` が `Invalid Date`（`new Date(y, m - 1, d)` を使用、UTC 変換になるゼロ埋め不可） | WebKit 17.0–18.5（26.4 以降は正常） |
| | `W4` | 非同期 `clipboard` / `window.open()` のジェスチャー失効＋`window.open(..., 'noopener'\|'noreferrer')` が `null` | Safari / WebKit |
| | `W5` | `<button>`・`<a>`・checkbox のクリックでフォーカスが移動しない | Safari（macOS/iOS） |
| | `W6` | WebKit ITP が JS `document.cookie`（最大 7 日／リンク装飾 24 時間）とストレージ（Safari 利用 7 日間）を別々に制限 | 全 WebKit |
| **クロスブラウザ／モバイル** | `M1` | `100vh` がツールバー格納時基準＋モーダル `flex` 幅収縮・`transform` の罠 | モバイル（iOS で顕著） |
| | `M2` | スクロール時の URL バー伸縮で `window.resize` 誤発火（幅依存ロジックのみガード） | モバイル |
| | `M3` | `overflow-x: hidden` が暗黙に `overflow-y: auto` となり `sticky` を無効化 | Chromium と WebKit |
| | `M4` | Grid の裸 `1fr` がコンテンツ幅へ膨張し横スクロール発生 | Chromium と WebKit |
| | `M5` | `paint-order` なしの `-webkit-text-stroke` 潰れ／スワイプ戻りの `bfcache` | モバイル / iOS |

---

## クイックスタート

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
python3 -m http.server 8080 -d "$SKILL_DIR/repro"
```

---

## ライセンス

[MIT](./LICENSE)
