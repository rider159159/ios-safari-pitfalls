# iOS Safari & WebKit Silent Pitfalls（iOS Safari 静默踩坑防呆 Skill）

[English](./README.md) | [繁體中文](./README.zh-TW.md) | **简体中文** | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> 说明：本项目文档以英文版 [README.md](./README.md) 为准，翻译版本可能偶有滞后。

> 一套专门防止开发者与 AI 写出“**在 Chrome、Linter 与桌面模拟器中正常，但在 iOS Safari / WebKit 中静默失效或行为分歧**”的编写期防呆 Skill。已在 Claude Code 验证，适用于所有支持 `SKILL.md` 格式的 AI 编程工具。

---

## 为什么需要这个 Skill？

1. **语法合法，但运行行为不同**：未补零日期 `new Date('2026-3-5')`（WebKit 17.0–18.5 返回 `Invalid Date`，Chrome 正常；补零成 `'2026-03-05'` 会偏移为 UTC 午夜）、WebKit 26.x 省略 `Referrer-Policy`、Safari 点击 `<button>` 不转移焦点、ITP 7 天 / 24 小时限制，或对还需跳转的 `window.open()` 误加 `'noopener'` / `'noreferrer'`（按规范返回 `null`）。
2. **构建工具链改写安全源码**：即便源码写 `@media (min-width: 768px)`，PostCSS / Tailwind CSS v4 打包后会编译成 `@media (width >= 768px)`，Safari 16.3 及以下直接忽略——必须扫描**打包产物**。
3. **与兼容性工具明确分工**：新版 JS/CSS 语法与 Web API 兼容（如 `Set.union()`、RegExp `v`、CSS nesting、`Object.groupBy()`、`anchor-name`、`requestIdleCallback`）交给 `eslint-plugin-compat`、`es-check` 与 Stylelint 兼容插件配合 `browserslist`；本 Skill 专注工具查不到的**“语法合法但行为/绘制不同”**陷阱。
4. **在 iOS 上看版本、不看浏览器品牌**：除欧盟等少数地区外，iPhone 上的 Chrome、Edge、Firefox 与 App 内置 WebView 底层均为 **WebKit**。

---

## 收录的 16 条静默地雷

| 分类 | 编号 | 地雷内容 | 影响范围 |
| --- | --- | --- | --- |
| **特定版本** | `V1` | `fixed` 弹层内的 `sticky` 不绘制（DOM 几何与点击仍报告正常） | iOS 26（27 正常） |
| | `V2` | 跨站跳转沿用前页 `Referrer-Policy`（WebKit Bug `309645`） | WebKit 26.x（Safari 27 修复） |
| | `V3` | Safari UA 冻结系统版本（`18_6` / `18_7`）；须先判定为 iOS 设备再读 `Version/` | iOS 26+ Safari |
| | `V4` | 打包后 CSS `@media (width >= ...)` 断点失效（注：Tailwind v4 官方要求 16.4+） | Safari <= 16.3 |
| | `V5` | 正则后行断言 `(?<=...)` / `(?<!...)` 解析期抛出 `SyntaxError` | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | 软键盘仅缩 `visualViewport`（`interactive-widget` 正式版不支持，27.3 beta 支持） | iOS WebKit |
| | `W2` | iPadOS 桌面模式 UA 上报 `Macintosh`，导致识别与采样遗漏 | iPadOS 13+ |
| | `W3` | 未补零日期 `new Date('2026-3-5')` 返回 `Invalid Date`（改用 `new Date(y, m - 1, d)`，勿补零成 UTC 日期） | WebKit 17.0–18.5（26.4 起确认正常） |
| | `W4` | 异步 `clipboard` / `window.open()` 手势超时 + `window.open(..., 'noopener'\|'noreferrer')` 返回 `null` | Safari / WebKit |
| | `W5` | 点击 `<button>`、`<a>`、checkbox 不转移焦点（`activeElement` 落回 `BODY`） | Safari（macOS/iOS） |
| | `W6` | WebKit ITP 分别限制 JS `document.cookie`（最长 7 天 / 链参 24 小时）与存储（使用 Safari 满 7 天） | 全 WebKit |
| **跨浏览器 / 移动端** | `M1` | `100vh` 取地址栏收起高度 + 弹窗 `flex` 无显式宽度收缩 / `transform` 陷阱 | 移动端（iOS 最明显） |
| | `M2` | 滚动收起地址栏触发仅高度变化的 `window.resize`（仅过滤宽度驱动逻辑） | 移动端 |
| | `M3` | `overflow-x: hidden` 隐式触发 `overflow-y: auto`，静默破坏 `position: sticky` | Chromium 与 WebKit |
| | `M4` | Grid 裸写 `1fr` 被内容撑大，窄屏出现横向滚动 | Chromium 与 WebKit |
| | `M5` | 缺 `paint-order` 时 `-webkit-text-stroke` 吞笔画；侧滑返回 `bfcache` 不触发 `load` | 移动端 / iOS |

---

## 快速开始

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

# 扫描源码与打包产物（--built）
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3

# 检查本地服务是否显式返回 Referrer-Policy（默认仅允许 localhost）
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/

# 运行内置回归测试
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"

# 在真机 iPhone 上打开最小复现实验室
python3 -m http.server 8080 -d "$SKILL_DIR/repro"
```

---

## 许可证

[MIT](./LICENSE)
