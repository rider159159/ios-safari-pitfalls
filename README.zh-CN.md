# iOS Safari & WebKit Silent Pitfalls（iOS Safari 静默踩坑防呆 Skill）

[English](./README.md) | [繁體中文](./README.zh-TW.md) | **简体中文** | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> 说明：本项目文档以英文版 [README.md](./README.md) 为准，翻译版本可能偶有滞后。

> 一套专门防止开发者与 AI 写出“**在 Chrome、Linter 与桌面模拟器中完全正常，但在 iOS Safari / WebKit 中静默失效或报错**”的编写期防呆 Skill。已在 Claude Code 验证，适用于所有支持 `SKILL.md` 格式的 AI 编程工具。

---

## 为什么需要这个 Skill？

市面上多数 Safari / 移动端 Skill 偏向通用体验优化或事后 QA 百科。而在真实生产环境中，最难防的往往是**看起来完全符合标准的常规 CSS、JS 与 HTTP 写法**：

1. **Chrome、Linter 与桌面模拟器全绿**：`new Date('2026-03-15 12:00:00')`、`await` 后再调用 `navigator.clipboard.writeText()` 或 `window.open()`、`grid-template-columns: 1fr`、在 `position: sticky` 外层写 `overflow-x: hidden`，或页面未声明 `Referrer-Policy`，在 Chrome 与常规 lint 下都不会报错。
2. **构建工具链会把“安全源码”编译成“旧 Safari 失效语法”**：即便源码写的是 `@media (min-width: 768px)`，Tailwind CSS v4 / PostCSS 打包后也会转成 `@media (width >= 768px)`，导致 Safari 16.3 及以下整条断点静默失效——必须扫描**打包产物**。
3. **版本绑定的回归会绕过 DOM 探针与模拟器**：iOS 26 上 `fixed` 弹层内的 `sticky` 停止绘制时，`getBoundingClientRect()` 和 `elementFromPoint()` 仍报告正常；WebKit 26.x 跨站切换进程可能沿用前页 `Referrer-Policy`（WebKit Bug `309645`）；Safari 26+ 冻结 UA 系统版本号（`18_6` / `18_7`）。
4. **在 iOS 上看版本、不看浏览器品牌**：除欧盟等少数地区外，iPhone 上的 Chrome、Edge、Firefox 与 App 内置 WebView 底层均为 **WebKit**，应按 **iOS / WebKit 版本**追踪问题。

---

## 收录的 16 条静默地雷

| 分类 | 编号 | 地雷内容 | 影响范围 |
| --- | --- | --- | --- |
| **特定版本** | `V1` | `fixed` 弹层内的 `sticky` 不绘制（DOM 几何与点击仍报告正常） | iOS 26（27 正常） |
| | `V2` | 跨站跳转沿用前页 `Referrer-Policy`（WebKit Bug `309645`） | WebKit 26.x |
| | `V3` | Safari UA 冻结系统版本（`18_6` / `18_7`），须优先读取 `Version/` | iOS 26+ Safari |
| | `V4` | 打包后 CSS `@media (width >= ...)` 使断点整条失效 | Safari <= 16.3 |
| | `V5` | 正则后行断言（`(?<=...)` / `(?<!...)`）解析期直接抛出 `SyntaxError` | Safari <= 16.3 |
| **全 WebKit** | `W1` | CSS Grid `1fr` 被内容撑大，整页出现横向滚动 | WebKit |
| | `W2` | 软键盘仅缩 `visualViewport`（正式版 iOS 不支持 `interactive-widget`） | iOS WebKit |
| | `W3` | iPadOS 桌面模式 UA 上报 `Macintosh`，导致识别与采样遗漏 | iPadOS 13+ |
| | `W4` | `new Date()` 遇到空格分隔日期或无冒号时区（`+0800`）返回 `Invalid Date` | 全 WebKit |
| | `W5` | `await` 后调用 `clipboard.writeText()` / `window.open()` 丢失用户手势 | 全 WebKit |
| | `W6` | 点击 `<button>`、`<a>`、checkbox 不转移焦点（`activeElement` 落回 `BODY`） | Safari（macOS/iOS） |
| | `W7` | WebKit ITP 将 JS `document.cookie` 与前端存储上限限制为 7 天（带链接参数缩为 24 小时） | 全 WebKit |
| **跨移动端** | `M1` | `100vh` 取地址栏收起高度 + 弹窗 `flex` 无显式宽度收缩 / `transform` 陷阱 | 移动端（iOS 最明显） |
| | `M2` | 滚动收起地址栏触发仅高度变化的 `window.resize` | 移动端 |
| | `M3` | `overflow-x: hidden` 隐式触发 `overflow-y: auto`，静默破坏 `position: sticky` | 移动端 / WebKit |
| | `M4` | 缺 `paint-order` 时 `-webkit-text-stroke` 吞笔画；侧滑返回 `bfcache` 不触发 `load` | 移动端 / iOS |

---

## 快速开始

```bash
# 扫描源码与打包产物（--built）
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# 检查本地服务是否显式返回 Referrer-Policy（默认仅允许 localhost）
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# 运行内置回归测试
node --test scripts/check-ios-traps.test.mjs

# 在真机 iPhone 上打开最小复现实验室
python3 -m http.server 8080 -d repro
```

---

## 许可证

[MIT](./LICENSE)
