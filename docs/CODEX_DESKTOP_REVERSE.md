# Codex Desktop 逆向摘要

对象：本机安装的 OpenAI Codex Desktop

- Appx 包：`C:\Program Files\WindowsApps\OpenAI.Codex_26.1215.9514.0_x64__2p2nqsd0c76g0`
- 应用显示名：ChatGPT；`package.json` 的 `productName` 是 Codex，版本 `26.1215.71434`
- 主进程 `ChatGPT.exe` 文件版本 `159.0.8154.113`（Chromium/Electron）
- `resources/app.asar`：29,487,957 bytes，722 个文件
- `resources/webview.asar`：447,148,468 bytes，15,337 个文件
- 渲染层入口：`webview/index.html`；主样式：`webview/assets/4ee1ff793df8.css`（约 1.77 MB）
- 同目录还携带 `codex.exe`（406,134,576 bytes）、`codex-command-runner.exe`、`codex-windows-sandbox-service.exe` 等原生代理运行时
- 本机 CLI 反向补充：`codex-cli 0.179.0`，`@openai/codex` npm 包只是 Electron-free 的 Node 启动器，核心是 Rust 二进制

## 打开方式

`app.asar` 和 `webview.asar` 的文件头是 16 字节 ASAR header，之后是 JSON 目录表。根 JSON 的 `files` 可递归解析；数据区偏移 = `8 + headerSize`。见 `docs/reverse/codex-desktop/extract_asar.py`。

主进程包是 `.vite/build/early-bootstrap.js` 与多块 chunk、worker、preload，使用 Electron BrowserWindow、IPC、node-pty、better-sqlite3、ws 等；渲染层是 Vite 产出的 React 应用，资源包含 ProseMirror、Radix、Shiki、Mermaid、KaTeX、Mapbox、OpenAI Sans 字体等。它不是一个简单的纯网页，而是「Electron 壳 + 巨大 webview renderer + 本地 codex.exe 子进程 + app-server」的组合。

## UI 结构

- 整体三栏：左侧项目/线程导航（约 272px 级别）、中间会话与 composer、右侧 workbench 面板
- 首页：居中的空状态、大号标题 “What should we build?”（默认英文资源，可本地化）、项目/权限/模型选择器与输入框
- 侧边栏：Codex 品牌、`New thread`、搜索、`Threads`/项目列表、底部的账户/设置区；项目可展开折叠
- 会话：用户气泡、助手整段回复、一行或多行 activity 摘要（`Ran ...` / `Worked for ...`）、可折叠输出与推理
- composer：模型 + 推理强度合一显示；权限「Full access / Ask before edits / Read only」；附件、模式切换；tool call 审批会进入线程
- 右侧 workbench：Files、Side chat、Review、Terminal、Browser 等标签；本次 Taoix 实现其中 Changes（diff）、Files（预览）、Terminal（命令输出）
- 字体：OpenAI Sans 为主；`--font-sans-default` 和 `--font-mono-default` 明确存在；设计稿文字为无衬线 UI

## 颜色与动效（从 `webview/assets/4ee1ff793df8.css` 提取）

默认灰阶（深色）：`#0d0d0d` → `#101010` → `#131313` → `#161616` → `#181818` → `#1c1c1c` → `#212121` → `#282828` → `#303030` → `#393939`；基础强调色 `--blue-400: #0285ff`。正文主色来自 `--gray-850 / #dcdcdc`。
应用 shell 变量如 `--app-shell-sidebar-docked-background`、`--app-shell-left-panel-width`、`--app-shell-window-radius`、`--app-shell-titlebar-height` 定义了三栏与窗口外框。启动页有 OpenAI blossom 的 clip-path 和 shimmer 动画；请求模型有 transient/streaming 文本、可折叠活动与 diff 动画。
Taoix 使用了同一组灰阶关系、近黑主窗口、圆角/胶囊控件和单点蓝紫强调色，并以自己的 token 重写，不直接加载 Codex 的 CSS / JS bundle。

## 与 Taoix 的取舍

Codex Desktop 的功能范围远大于本次可交付的核心路径：Cloud、Worktree、Automations、Plugins、Computer Use、内置浏览器、多代理、统一搜索、Git PR、终端等。Taoix 第一版复刻了最容易感知的结构与工作流：项目/线程 → composer → 流式回复 → 工具审批 → diff/workbench，并把原本偏 ChatGPT 登录的入口换成了显式的 API Key 接入。

Taoix 不是调用 Codex 二进制的壳，也没有复用 Codex 的 app-server；它通过直接调用 OpenAI 兼容 HTTP API 完成对话与工具循环，因此「能接入 API Key」是它的独立实现。Codex 的 server-side tools、Skills、MCP 和特殊模型提示规则未逐个移植。
