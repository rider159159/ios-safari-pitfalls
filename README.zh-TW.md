# iOS Safari & WebKit Silent Pitfalls（iOS Safari 靜默踩坑防呆 Skill）

[English](./README.md) | **繁體中文** | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> 說明：本專案文件以英文版 [README.md](./README.md) 為準，翻譯版本可能偶有落後。

> 一套專門防止開發者與 AI 寫出「**在 Chrome、Linter 與桌機模擬器正常，卻會在 iOS Safari／WebKit 靜默壞掉或行為分歧**」的寫作期防呆 Skill。已在 Claude Code 驗證，亦適用於任何支援 `SKILL.md` 格式的 AI 開發工具。

---

## 為什麼需要這個 Skill？

市面上多數 Safari／行動端 Skill 偏向通用體感優化或事後 QA 百科全書。但在真實線上環境裡，最難防的往往是**看起來完全合標準的一般 CSS、JS 與 HTTP 寫法**：

1. **語法合法，但執行行為不同**：未補零日期 `new Date('2026-3-5')`（WebKit 17.0–18.5 回 `Invalid Date`，Chrome 正常；且補零成 `'2026-03-05'` 會從當地午夜偏移成 UTC 午夜）、WebKit 26.x 省略 `Referrer-Policy`、Safari 點 `<button>` 不移焦點、ITP 7 天／24 小時限制，或對需要再跳轉的 `window.open()` 誤帶 `'noopener'`／`'noreferrer'`（依規格回傳 `null`），一般 lint 全都不會報錯。
2. **建置工具鏈會把「安全原始碼」編譯成「舊 Safari 失效寫法」**：即使原始碼寫 `@media (min-width: 768px)`，PostCSS／Tailwind CSS v4 打包後會轉成 `@media (width >= 768px)`，Safari 16.3 以下會直接忽略——只掃原始碼抓不到，必須掃**打包產物**。
3. **特定版本回歸會躲過 DOM 探針與模擬器**：iOS 26 上 `fixed` 浮層裡的 `sticky` 沒畫出來時，`getBoundingClientRect()` 與 `elementFromPoint()` 全部回報正常；WebKit 26.x 跨站換 process 會沿用前頁 `Referrer-Policy`（WebKit Bug `309645`，Safari 27 已列修正）；iOS 26 起 Safari UA 凍結系統版本號（`18_6`、`18_7`）。
4. **與現有相容性工具清楚分工**：新版 JS／CSS 語法與 Web API 支援度（如 `Set.union()`、RegExp `v`、CSS nesting、`Object.groupBy()`、`Promise.withResolvers()`、`text-wrap: balance`、`anchor-name`、`requestIdleCallback`），交由 `eslint-plugin-compat`、`es-check` 與 Stylelint 相容性外掛搭配 `browserslist` 把關；本 Skill 專注在工具抓不到的**「語法合法但行為／繪製不同」**地雷。
5. **在 iOS 要看版本、不要看瀏覽器品牌**：除歐盟等少數地區外，iPhone 上的 Chrome、Edge、Firefox 與 App 內建 WebView 底層都是 **WebKit**，問題綁定的是 **iOS／WebKit 版本**。

---

## 收錄的 16 條靜默地雷

| 分類 | 編號 | 地雷內容 | 影響範圍 |
| --- | --- | --- | --- |
| **特定版本** | `V1` | `fixed` 彈窗內的 `sticky` 沒畫出來（但 DOM 幾何與點擊都回報正常） | iOS 26（27 正常） |
| | `V2` | 跨站導頁沿用前頁 `Referrer-Policy`（WebKit Bug `309645`） | WebKit 26.x（Safari 27 修正） |
| | `V3` | Safari UA 凍結系統版本（`18_6`／`18_7`）；須先判定為 iOS 裝置再讀 `Version/` | iOS 26 起 Safari |
| | `V4` | 打包後 CSS `@media (width >= ...)` 斷點失效（註：Tailwind v4 官方最低即 16.4+） | Safari <= 16.3 |
| | `V5` | 正規表示式 lookbehind（`(?<=...)`／`(?<!...)`）解析期直接拋 `SyntaxError` | Safari <= 16.3 |
| **Safari／WebKit 專屬** | `W1` | 鍵盤只縮 `visualViewport`（`interactive-widget` 正式版未支援，27.3 beta 已支援） | iOS WebKit |
| | `W2` | iPadOS 桌面模式 UA 回報 `Macintosh`，導致裝置判斷與抽樣漏抓 | iPadOS 13 起 |
| | `W3` | 未補零日期 `new Date('2026-3-5')` 回 `Invalid Date`（改用 `new Date(y, m - 1, d)`，勿補零成 UTC 日期） | WebKit 17.0–18.5（26.4 起確認正常） |
| | `W4` | 非同步 `clipboard`／`window.open()` 手勢逾時＋`window.open(..., 'noopener'\|'noreferrer')` 回 `null` | Safari／WebKit |
| | `W5` | 點擊 `<button>`、`<a>`、checkbox 不會取得 focus（`activeElement` 掉回 `BODY`） | Safari（macOS/iOS） |
| | `W6` | WebKit ITP 分別限制 JS `document.cookie`（最長 7 天／帶追蹤參數 24 小時）與儲存（有用 Safari 滿 7 天） | 全 WebKit |
| **跨瀏覽器／行動端** | `M1` | `100vh` 採網址列收起高度＋彈窗 `flex` 無明確寬度縮水／`transform` 雷 | 行動端（iOS 最明顯） |
| | `M2` | 捲動時網址列收合觸發僅高度變化的 `window.resize`（僅針對寬度驅動邏輯過濾） | 行動端 |
| | `M3` | `overflow-x: hidden` 隱含 `overflow-y: auto`，直接殺掉 `position: sticky` | Chromium 與 WebKit |
| | `M4` | Grid 裸寫 `1fr` 被內容撐爆，窄螢幕出現水平捲動 | Chromium 與 WebKit |
| | `M5` | 缺少 `paint-order` 時 `-webkit-text-stroke` 蓋掉筆畫；側滑返回 `bfcache` 不觸發 `load` | 行動端／iOS |

---

## 專案結構

```text
ios-safari-pitfalls/
├── SKILL.md                                  # 核心寫作期防呆規則、工具分工與盲區矩陣
├── README.md                                 # English
├── README.zh-TW.md                           # 繁體中文（本檔）
├── README.zh-CN.md                           # 简体中文
├── README.ja.md                              # 日本語
├── README.ko.md                              # 한국어
├── README.es.md                              # Español
├── README.fr.md                              # Français
├── LICENSE                                   # MIT License
├── references/
│   ├── pitfall-catalog.md                    # 16 條地雷完整對照（影響／修復版本、驗證方式、程式碼）
│   └── verification-blind-spots.md           # 驗證工具盲區矩陣、不偏頗 RUM 抽樣與實機清單原則
├── repro/
│   ├── index.html                            # 互動實驗室入口＋即時 iOS 裝置限定 UA／視口探針
│   ├── v1-fixed-sticky-ios26.html            # V1：fixed 內 sticky 與 DOM 幾何誤判實測
│   ├── m4-grid-1fr-overflow.html             # M4：grid 1fr 與 minmax(0, 1fr) 即時寬度對照
│   ├── m1-100vh-modal-and-flex-shrink.html   # M1：100vh 裁切與 flex 縮水對照
│   └── w3-w4-w5-js-traps.html                # W3/W4/W5：Date('2026-3-5')、剪貼簿／開窗、按鈕 focus 實測
└── scripts/
    ├── check-ios-traps.mjs                   # 零依賴 Node.js 18+ 原始碼＋打包產物＋Header 掃描器
    └── check-ios-traps.test.mjs              # 內建 node:test 回歸測試套件
```

---

## 快速上手

### 1. 放入 AI 工具的 Skills 目錄

- **Claude Code（專案層級）**：`.claude/skills/ios-safari-pitfalls/`
- **Claude Code（使用者層級）**：`~/.claude/skills/ios-safari-pitfalls/`
- **其他支援 `SKILL.md` 的工具**：放入該工具設定的 skills 目錄。

> 若專案本身已有專屬的 iOS／WebKit skill，以專案規則為優先，本 skill 僅作為補充防呆。

### 2. 執行零依賴掃描腳本

請從 skill 所在目錄呼叫腳本，以便在任何專案根目錄都能執行：

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

# 掃描原始碼（預設下限 Safari 16.4；設為 16.3 以下會啟用 V4／V5 檢查）
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --min-safari 16.3

# 同時掃描原始碼與打包後的 CSS／JS 產物（--built）
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3

# 驗證本機 dev server 是否明確輸出 Referrer-Policy header（預設只允許 localhost）
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/

# 執行內建回歸測試
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
```

*（原始碼掃描會自動略過 `.claude` 等隱藏目錄；`--built` 同時檢查 `V4`、`V5`、`W3`；若有檔案因 `--max-files`、`--max-bytes` 或讀取錯誤被跳過，輸出會標示 `[INCOMPLETE]` 並回傳非 `0` 結束碼，絕不顯示 `[OK]`。）*

### 3. 在 iPhone 實機開啟最小可重現實驗室

```bash
python3 -m http.server 8080 -d "$HOME/.claude/skills/ios-safari-pitfalls/repro"
# 再用 iPhone Safari / Chrome 開啟 http://<你的區網 IP>:8080/
# 註：w3-w4-w5-js-traps.html 的剪貼簿測試需要 HTTPS（或 localhost）安全環境
```

---

## 授權條款

[MIT](./LICENSE)
