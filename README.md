# Taoix Desktop

一个按 Codex Desktop 工作区形态复刻的本地编码代理桌面应用。Electron 壳、三栏布局、侧边栏线程、流式对话、工具审批和右侧工作台都能直接运行；模型通过你自己的 API Key 接入，兼容 OpenAI Responses API 与 Chat Completions。

![Taoix Desktop 对话截图](docs/screenshot-thread.png)

## 直接运行

双击：

```text
G:\Taoix\release\Taoix Desktop-win32-x64\Taoix Desktop.exe
```

或双击根目录的 `Start Taoix.cmd`。

首次启动会看到欢迎页。填入 API Key、Base URL 和模型后点击“连接并开始”即可；也可以点“稍后设置”先进入界面，之后在左下角“设置 → 模型与 API”里填写。

> 这是未签名的本地构建，Windows 首次运行可能显示 SmartScreen 提示，选择“更多信息 → 仍要运行”即可。

> 本机 Electron 在含中文的项目路径下启动时发生过原生崩溃，所以运行与打包请使用 ASCII 路径 `G:\Taoix`（本交付已放在这里）。`main.cjs` 会自动追加 `no-sandbox` 启动参数，`Start Taoix.cmd` 和 `scripts/launch.cjs` 也会显式传入；Electron 可执行文件本身位于 `node_modules\electron\dist`。

### API Key 填写示例

| 服务 | Base URL | 接口类型 | 说明 |
| --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | Responses API | 默认方式，与 Codex 的请求路线一致 |
| OpenRouter | `https://openrouter.ai/api/v1` | Chat Completions | 在设置里点 OpenRouter 预设即可切换 |
| 本地 Ollama | `http://127.0.0.1:11434/v1` | Chat Completions | API Key 可以留空 |
| 其他兼容服务 | 以 `/v1` 结尾的根地址 | 按服务选择 | 可手输任意模型 ID |

API Key 保存在本机数据目录的 `settings.json` 中，使用 Electron `safeStorage`（Windows 上是 DPAPI）加密；请求由主进程发往你填写的 Base URL。设置页的“测试连接”和“获取模型列表”会使用当前表单里的值。

### 接口兼容与自动回退

很多第三方中转的 `/responses` 只实现了最简请求：可以连通，但带上 `tools`、`reasoning`、`text`、`store`、`include` 就会返回 `400 Bad request`。Taoix 现在会：

1. “测试连接”用**带工具的完整请求**探测；如果当前接口不兼容，会自动探测另一个接口，并推荐可用的接口类型。
2. 对话中如果 Responses 返回 400/404/422 等兼容性错误，会保留已有上下文，**自动切换到 Chat Completions 重试**，并在消息里显示切换提示。
3. 自动切换后会把线程与全局设置一起记住，后续消息不再重复失败。

也可以用 `node_modules\electron\dist\electron.exe --no-sandbox scripts\diagnose-api.cjs` 对当前 Base URL 逐字段探测（不会打印 API Key）。

### 模型列表来自当前服务

旧版本把 Codex CLI 0.179.0 内置目录里的 12 个模型直接放进选择器，但这些是 Codex 的模型代号，不保证任意中转都有。现在已改成：

- 首次连接成功、设置页“测试连接”、以及每次启动时，自动请求当前 Base URL 的 `/models`
- 结果写入 `settings.json` 的 `availableModels`；模型选择器只显示**当前服务实际返回的模型**
- 欢迎页和设置页都有“从当前服务获取模型列表”按钮，可随时刷新
- 服务没有 `/models` 接口时，仍可手动输入任意模型 ID
- 原 Codex 目录只保留作名称/上下文/推理强度的元数据，不再作为可选模型出现

## 已实现功能

- 欢迎页 / API Key 接入：测试连接、保存加密密钥、获取 `/models`
- 三栏工作区：左侧项目与线程、中间会话、右侧可收起工作台
- 项目与线程：按文件夹分组、置顶、重命名、删除、搜索（Ctrl+K）
- 模型设置：任意模型 ID、推理强度、回复详细度、Responses / Chat Completions
- 模型列表自动同步：来自当前服务的 `/models`，不写死模型
- 接口自动探测与回退：Responses 不兼容时自动改用 Chat Completions
- 流式对话：SSE 文本、思考摘要、Markdown、代码块复制
- 代理循环：工具调用、多轮追问、停止生成、排队消息
- 工具：`list_files`、`read_file`、`search_files`、`write_file`、`run_command`、`update_plan`
- 权限：编辑前询问 / 完全访问 / 只读；写入与命令的审批卡片
- 工作台：本次文件更改与行级 diff、工作区文件列表与预览、命令终端记录
- 主题：深色、浅色、跟随系统
- 数据：线程和设置本地持久化；重启后保留
- 快捷键：Ctrl+N 新线程，Ctrl+K 搜索，Ctrl+, 设置，Ctrl+B 侧边栏，Ctrl+Alt+B 工作台
- 附件：任意本地文件作为路径提示附在消息里，让 Taoix 用工具读取

## 从源码运行

```powershell
cd G:\Taoix
npm start
```

开发依赖：Node.js 24、Electron 44.13.3。

### 无 API Key 演示

终端一：

```powershell
cd G:\Taoix
npm run mock
```

终端二启动：

```powershell
npm start
```

在欢迎页或设置里：

- API Key：`anything`
- Base URL：`http://127.0.0.1:43117/v1`
- 模型：`taoix-mock`
- 接口类型：Responses API

发送“请运行一条命令”，会触发一次真实的 `run_command` 工具调用并出现审批卡片。批准后窗口显示 `TAOIX_TOOL_OK`。

## 测试

```powershell
cd G:\Taoix
npm test
npm run e2e
```

`npm test` 共 11 个测试，覆盖存储、密钥加密、两种协议、工具调用、审批拒绝、写入、Chat 流式工具调用、最小 Responses 中转探测与自动回退。

`scripts/e2e.cjs` 会启动本地模拟模型，拉起真实 Electron 窗口，通过 DevTools Protocol 填写欢迎页、连接 API Key、发送消息、点击审批、验证工具输出，并检查工作台与设置面板。本次交付的实测报告在 [docs/e2e-report.json](docs/e2e-report.json)，通过打包后的可执行文件再跑一遍也已通过。

另外已用当前真实中转 `needtoken.shop` 与模型 `deepseek-v4.1-flash-abliterated` 验证：旧设置（Responses）下发送消息，Taoix 捕获 400 后自动切换 Chat Completions，模型经工具调用后给出了正常回复。记录在 [docs/live-fix-report.json](docs/live-fix-report.json)。

## 目录

| 路径 | 说明 |
| --- | --- |
| `main.cjs` | Electron 主进程：窗口、IPC、API Key 加解密、线程运行 |
| `preload.cjs` | 安全的 `window.taoix` 桥 |
| `lib/agent.cjs` | 系统提示拼装与代理循环 |
| `lib/provider.cjs` | Responses / Chat Completions 与 SSE 解析 |
| `lib/tools.cjs` | 工作区工具实现（PowerShell 命令、文件读写等） |
| `lib/store.cjs` | 设置/线程 JSON 存储，密钥落盘前加密 |
| `src/` | 界面 HTML/CSS/JS（无打包器，直接加载） |
| `scripts/mock-provider.cjs` | 本地 OpenAI 兼容模拟服务 |
| `scripts/e2e.cjs` | 真实 Electron 端到端测试 |
| `scripts/diagnose-api.cjs` | 用当前设置直接探测当前中转的兼容性（不打印 Key） |
| `docs/live-fix-report.json` | 真实中转自动回退修复的实测记录 |
| `docs/live-models-report.json` | 真实中转模型列表与选择器一致性的实测记录 |
| `docs/CODEX_DESKTOP_REVERSE.md` | Codex Desktop 逆向笔记 |
| `docs/CODEX_CLI_REVERSE.md` | 之前对 Codex CLI 0.179.0 的逆向报告 |
| `release/Taoix Desktop-win32-x64/` | Windows x64 免安装可执行版本 |

## 设计来源与限制

Taoix 的视觉和交互参考了本机安装的 Codex Desktop 26.1215.71434：Electron 主进程 + 独立 webview 渲染层、近黑三栏布局、OpenAI Sans 字体、侧边栏项目/线程、底部 composer 与右侧工作台。界面字体复用了 Codex 安装包中的 OpenAI Sans Woff2；若将 Taoix 对外分发，请自行确认该字体的授权。

这不是 Codex Desktop 的逐像素 1:1 复制，也不是 Codex 二进制的包装器。当前不包含 ChatGPT OAuth 登录、Cloud/Worktree 管理、Git commit/PR 面板、插件市场、Automations、内置浏览器、Computer Use、语音输入、MCP、多代理、图片视觉输入和长上下文自动压缩。模型只能通过 API Key 或兼容端点接入；正式发布还应补充代码签名、自动更新和更完整的多模态支持。

本项目用本地模拟模型验证了 HTTP 请求形状、鉴权头、流式解析、审批与工具执行，也已用当前真实中转做过一次自动回退与正常回复的验证。

验证细节见 [docs/TEST_REPORT.md](docs/TEST_REPORT.md)。
