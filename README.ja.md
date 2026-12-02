# iOS Safari & WebKit Silent Pitfalls（Agent Skill）

[English](./README.md) | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | **日本語** | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> 注記：本プロジェクトの正式ドキュメントは英語版 [README.md](./README.md) です。翻訳版は一部遅れる場合があります。

> **Chrome・Linter・デスクトップエミュレータでは問題なく通るのに、iOS Safari / WebKit ではサイレントに壊れる／エラーを吐く標準 CSS・JS・ビルド出力・HTTP パターン**を実装時に防ぐガードレール Skill です。Claude Code で検証済みで、`SKILL.md` 対応ツール全般で利用できます。

---

## この Skill の目的

一般的なモバイル／Safari 向け Skill は UI 仕上げや事後 QA チェックリストが中心です。しかし本番で最も厄介なのは、人間も AI も「普通の標準コード」として書いてしまうパターンです。

1. **Chrome・Linter・エミュレータがすべて通ってしまう**：`new Date('2026-03-15 12:00:00')`、`await` 後の `navigator.clipboard.writeText()` / `window.open()`、`grid-template-columns: 1fr`、`position: sticky` の祖先の `overflow-x: hidden`、`Referrer-Policy` 未設定など。
2. **ビルドツールが安全なソース CSS を旧 Safari 非対応構文へ変換する**：ソースに `@media (min-width: 768px)` と書いても、Tailwind CSS v4 / PostCSS が `@media (width >= 768px)` へ変換し、Safari 16.3 以下でブレークポイントが全滅します。**ビルド成果物の検査**が必須です。
3. **特定バージョン依存の回帰は DOM 計測やエミュレータをすり抜ける**：iOS 26 の `fixed` 内 `sticky` 描画欠落は `getBoundingClientRect()` や `elementFromPoint()` が正常値を返し、WebKit 26.x のクロスサイト遷移は前ページの `Referrer-Policy` を引き継ぎ（WebKit Bug `309645`）、Safari 26+ は UA の OS バージョンを固定（`18_6` / `18_7`）します。
4. **iOS ではブラウザ名ではなくバージョンで追う**：EU など一部例外を除き、iPhone 上の Chrome・Edge・Firefox・アプリ内 WebView はすべて **WebKit** です。

---

## 収録する 16 のサイレント地雷

| 区分 | ID | 罠の内容 | 影響範囲 |
| --- | --- | --- | --- |
| **特定バージョン** | `V1` | `fixed` モーダル内の `sticky` が描画されない（DOM 幾何・判定は正常） | iOS 26（27 で解消） |
| | `V2` | クロスサイト遷移で前ページの `Referrer-Policy` が引き継がれる（Bug `309645`） | WebKit 26.x |
| | `V3` | Safari UA の OS バージョン凍結（`18_6` / `18_7`）。`Version/` を優先参照 | iOS 26+ Safari |
| | `V4` | ビルド後 CSS の `@media (width >= ...)` でブレークポイントが無効化 | Safari <= 16.3 |
| | `V5` | 正規表現の後読み `(?<=...)` / `(?<!...)` がパース時 `SyntaxError` | Safari <= 16.3 |
| **全 WebKit** | `W1` | Grid の `1fr` がコンテンツ幅へ膨張しページ全体が横スクロール | WebKit |
| | `W2` | 仮想キーボードは `visualViewport` のみ縮小（`interactive-widget` 安定版未対応） | iOS WebKit |
| | `W3` | iPadOS デスクトップモードの UA が `Macintosh` を返す | iPadOS 13+ |
| | `W4` | `new Date()` が空白区切り日時やコロンなしオフセット（`+0800`）で `Invalid Date` | 全 WebKit |
| | `W5` | `await` 後の `clipboard.writeText()` / `window.open()` でユーザージェスチャー喪失 | 全 WebKit |
| | `W6` | `<button>`・`<a>`・checkbox のクリックでフォーカスが移動しない | Safari（macOS/iOS） |
| | `W7` | WebKit ITP が JS `document.cookie`・ストレージを 7 日間（条件により 24 時間）に制限 | 全 WebKit |
| **モバイル全般** | `M1` | `100vh` がツールバー格納時基準＋モーダル `flex` 幅収縮・`transform` の罠 | モバイル（iOS で顕著） |
| | `M2` | スクロール時の URL バー伸縮で `window.resize` が誤発火 | モバイル |
| | `M3` | `overflow-x: hidden` が暗黙に `overflow-y: auto` となり `sticky` を無効化 | モバイル / WebKit |
| | `M4` | `paint-order` なしの `-webkit-text-stroke` 潰れ／スワイプ戻りの `bfcache` | モバイル / iOS |

---

## クイックスタート

```bash
# ソースとビルド成果物（--built）をスキャン
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# ローカルサーバーの Referrer-Policy ヘッダー検査（デフォルトは localhost のみ許可）
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# 組み込み回帰テストを実行
node --test scripts/check-ios-traps.test.mjs

# 実機 iPhone で最小再現ラボを開く
python3 -m http.server 8080 -d repro
```

---

## ライセンス

[MIT](./LICENSE)
