# Codex CLI 0.179.0 逆向笔记

采样时间：2026-12-22（Asia/Shanghai）  
样本：`@openai/codex@0.179.0`，Windows x64 平台包

本报告只分析本机安装的 CLI 和它自带的内置数据、调试命令、协议生成器。没有读取 openai/codex 源码，也没有向 OpenAI 真实模型发请求。下面的 wire 请求来自本机模拟 provider 的抓包，因此能证明 Codex 客户端发了什么，不代表服务端会如何处理。

## 一眼看结论

- `@openai/codex` npm 包只是个查找器，真正的程序是 406 MB 的原生 `codex.exe`。
- 当前版本使用一个内部 Responses 变体，请求头带 `x-openai-internal-codex-responses-lite: true`。`/v1/responses` 请求顶层没有 `instructions` 和 `tools`，这两样都被塞进了 `input` 数组。
- 提示词按模型组装。内置 15 个模型条目，有 9 套不同的基础提示词；`gpt-6.2-sol` 的基础提示词有 25,933 个字符，隔离环境的默认模型 `gpt-6.3-astra` 是 18,141 个字符。
- 14/15 个模型是 `code_mode_only`。模型主要看到的是一个 `functions.exec` 自由文本工具，用 JavaScript 在 V8 isolate 里调用 `tools.exec_command`、`tools.apply_patch` 等嵌套工具。
- 一次真实的 `codex exec` 请求有 7 个 `input` 项：工具定义、模型基础提示词、技能与权限、团队角色、团队模式、环境上下文、用户消息。
- app-server 协议自带 196 个客户端请求方法、88 个服务端通知、10 个服务端请求，另有 1 个客户端通知。协议是逐行 JSON，不带 `jsonrpc` 字段。
- 内置 254 个 feature flag，其中 93 个默认开启。

## 1. 安装形态

`codex --version` 输出 `codex-cli 0.179.0`。npm 包装入口 `@openai/codex/bin/codex.js` 根据平台和架构找到可选依赖，再启动平台包里的可执行文件。本机实际执行的是：

```text
...\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe
```

样本属性：

| 项目 | 值 |
| --- | --- |
| 大小 | 406,134,576 bytes |
| SHA-256 | `a6820f2e507da17ca63f7d27b0ab1dae8481895f99f8f3192924c6c0fddd2213` |
| 形态 | 自带运行时资源的大体积原生二进制，字符串中出现 Rust/Cargo 路径 |
| 主要入口 | 交互 TUI、`exec`、`review`、`app-server`、`mcp`、`plugin`、`sandbox`、`debug` 等 |

二进制里还能看到这些 originator 名称：`codex_exec`、`codex-tui`、`codex_vscode`、`codex_desktop`、`codex-app-server`、`codex_mcp_server`、`codex_cli_rs`、`codex-cli`、`codex_sdk_ts`。`codex exec` 的抓包实际使用了 `originator: codex_exec`。

## 2. 模型看到的提示词

用隔离的 `CODEX_HOME` 执行 `codex debug prompt-input -c 'model="gpt-6.2-sol"' -c 'model_reasoning_effort="high"' "帮我逆向codex"`，得到 7 个 `input` 项。隔离环境里没有用户技能、AGENTS.md、MCP 和记忆，所以这是干净的基线，不应把长度当成线上会话固定值。

| # | type / role | 字符数 | 内容 |
| ---: | --- | ---: | --- |
| 0 | `additional_tools` / developer | — | `functions`、`clock`、`collaboration` 三个 namespace，共 12 个工具定义 |
| 1 | `message` / developer | 25,933 | `gpt-6.2-sol` 的基础提示词 |
| 2 | `message` / developer | 629 + 3,939 + 82 | 技能目录；沙箱与提权说明；延迟加载的 `message_user` namespace |
| 3 | `message` / developer | 2,400 | `<multi_agent_role>`，`/root` 的主代理说明 |
| 4 | `message` / developer | 271 | `<multi_agent_mode>`，没有明确要求时不要主动派生子代理 |
| 5 | `message` / user | 507 | `<environment_context>`，包含 cwd、shell、日期、时区、文件系统权限 |
| 6 | `message` / user | 9 | 实际用户输入 |

几个值得注意的设计：

- 基础提示词不是固定一段。它由模型目录里的 `base_instructions`、`model_messages.instructions_template` 和运行时拼的 developer/user 块组成。`models.bundled.json` 里共有 15 个模型、9 个不同的基础提示词文本。
- `gpt-6.2-sol` 的提示词有 `Personality`、`Writing style`、`Frontend Design Guidance`、`Coding Style`、`Formatting rules`、`Using skills`、`Plugins and Apps` 等大段内容。写作风格规则很具体，例如避免 `X, not Y` 这类对比框架、散文里不用分号、不要用冒号引出解释。
- `model_messages` 里还装着很多按条件才启用的提示：`persistent_instructions`、`collaboration_modes.default`、`auto_review`、`guardian_v2.classifier_instructions`、`token_budget`、`confirmation_policies.browser_use`，以及 approvals/permissions 模板。模型目录本身就是一个小型提示词仓库。
- 环境信息不是 system 消息，而是 `role: user` 的 `<environment_context>`。基础提示词同样放在 developer 消息里。

完整原文在 [prompt-input.gpt-6.2-sol.json](prompt-input.gpt-6.2-sol.json)，可读版在 [base_instructions.gpt-6.2-sol.md](base_instructions.gpt-6.2-sol.md)。隔离环境默认模型 `gpt-6.3-astra` 的转储是 [prompt-input.gpt-6.3-astra.json](prompt-input.gpt-6.3-astra.json)。

## 3. 实际的 HTTP 请求

[capture_request.py](capture_request.py) 启动一个本地 HTTP 服务，把隔离 `CODEX_HOME` 的 `model_provider` 指过去，再运行一次 `codex exec --ephemeral --skip-git-repo-check --json "Reply with exactly OK."`。模拟服务收到请求后返回 SSE，Codex 成功输出 `OK` 并结束。

抓到的请求是 `POST /v1/responses`，原始 body 为 54,505 bytes，7 个 `input` 项。顶层结构如下，展示的是字段和示例值：

```json
{
  "model": "gpt-6.2-sol",
  "stream": true,
  "input": ["... 7 items ..."],
  "tool_choice": "auto",
  "parallel_tool_calls": false,
  "reasoning": {"effort": "low", "context": "all_turns"},
  "store": false,
  "include": ["reasoning.encrypted_content"],
  "prompt_cache_key": "<thread id>",
  "text": {"verbosity": "low"},
  "client_metadata": {"...": "..."}
}
```

关键请求头：

| Header | 抓到的值 |
| --- | --- |
| `x-openai-internal-codex-responses-lite` | `true` |
| `x-codex-exclude` | `tools` |
| `x-codex-exclude-stream-fields` | `delta.sequence_number,reasoning.added.encrypted_content` |
| `x-codex-beta-features` | `remote_compaction_v2` |
| `x-codex-turn-metadata` | 一段 JSON，记录安装 ID、线程、turn、请求类型、沙箱、模型、推理强度等 |
| `originator` | `codex_exec` |
| `user-agent` | `codex_exec/0.179.0 (Windows 10.0.26300; x86_64) unknown (codex_exec; 0.179.0)` |
| `session-id` / `thread-id` | 同一个线程 UUID |
| `accept` / `content-type` | `text/event-stream` / `application/json` |

`client_metadata` 里还有 `x-codex-installation-id`、`x-codex-window-id`、`turn_id`、`root_turn_id`、`x-codex-turn-metadata` 等字段。`prompt_cache_key` 与线程 ID 相同。顶层字段中没有 `instructions` 和 `tools`，这应该是该 Responses Lite 变体与传统 Responses API 请求最明显的区别。

本地模拟器给回的 SSE 事件类型是 `response.created`、`response.output_item.added`、`response.output_text.delta`、`response.output_item.done`、`response.completed`，最后是 `data: [DONE]`；这一串能让该版本客户端正常收尾并打印 `OK`。

完整样本在 [captured_request.json](captured_request.json)、[capture_summary.md](capture_summary.md)。二进制静态字符串里还出现了这些官方端点，但本报告没有对它们发请求：

```text
https://api.openai.com/v1/responses
https://chatgpt.com/backend-api/codex
https://auth.openai.com/oauth/token
```

## 4. 工具系统：code mode 是主角

`gpt-6.2-sol` 的 `additional_tools` 只有 3 个 namespace、12 个工具：

| namespace | 工具 |
| --- | --- |
| `functions` | `exec` (custom)、`wait`、`request_user_input_async`、`send_message_to_user_async`、`list_agent_models` |
| `clock` | `sleep` |
| `collaboration` | `followup_task`、`interrupt_agent`、`list_agents`、`send_message`、`spawn_agent`、`wait_agent` |

最关键的是 `functions.exec`：

- 类型是 `custom`，格式是 Lark 语法，输入是原始 JavaScript，不是 JSON。
- 在一个全新的 V8 isolate 里当作 async module 执行；没有 Node、文件系统、网络和 `console`。
- 全局有 `tools` 对象，例如 `await tools.exec_command(...)`。还有 `text()`、`image()`、`audio()`、`store()`、`load()`、`notify()`、`yield_control()`、`ALL_TOOLS` 等。
- 第一行可写 `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}` pragma，让长时间运行的代码提前返回，之后再用 `wait` 取结果。
- 工具描述不是普通的短 schema，光 `exec` 的描述就有 11,559 个字符。里面以 TypeScript 声明形式列出嵌套工具：`apply_patch`、`exec_command`、`list_mcp_resource_templates`、`list_mcp_resources`、`read_mcp_resource`、`view_image`、`write_stdin`、`clock__curr_time`。描述还提示某些 deferred 工具会出现在 `ALL_TOOLS` 里。

模型目录显示，15 个模型中有 14 个 `tool_mode = "code_mode_only"`，只有 `gpt-5.5` 是空值。这解释了为什么抓包里只给模型看 12 个顶层工具：传统工具被包进了 JS 编排层。

工具定义原始 JSON 在 [native_tools.json](native_tools.json)。

## 5. 内置模型目录

`codex debug models --bundled` 输出 15 个模型，写入 [models.bundled.json](models.bundled.json)（约 1 MB）。可见 12 个，隐藏 3 个，隐藏的是 Daybreak Blue、Daybreak Red、Codex Auto Review。

几个头部条目：

| 模型 | 上下文窗口 | 默认推理强度 | 可选推理强度 | 多代理版本 |
| --- | ---: | --- | --- | --- |
| `gpt-6.3-astra` | 272,000 | low | low 到 persistent | v2 |
| `gpt-6.2-sol` | 500,000 | low | low 到 ultra | v2 |
| `gpt-6.2-astra` | 272,000 | low | low 到 ultra | v2 |
| `gpt-6.1-sol` | 500,000 | low | low 到 ultra | v2 |
| `gpt-6.1-terra` | 500,000 | low | low 到 ultra | v2 |
| `gpt-6-sol` | 272,000 | medium | low 到 ultra | v2 |
| `gpt-5.6-sol` | 272,000 | low | low 到 ultra | v2 |
| `gpt-5.5` | 272,000 | medium | low 到 xhigh | 无 |

`gpt-6.3-astra` 独有 `persistent` 推理档位。多数模型支持 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`。每行更完整的字段、隐藏模型和磁盘上的逐模型提示词见 [model-catalog-summary.md](model-catalog-summary.md) 与 `model-prompts/`。

模型条目还记录 `shell_type = "unified_exec"`、`apply_patch_tool_type = "freeform"`、`web_search_tool_type = "text_and_image"`、`service_tiers`（priority 档位，不同模型描述为 1.5x 或 2x speed）、截断策略、输入模态、实验工具列表等能力。本机实际配置是 `model = "gpt-6.2-sol"`、`model_reasoning_effort = "high"`、`service_tier = "priority"`，`CODEX_HOME` 环境变量指向 `G:\CodexData\.codex`。

## 6. app-server 协议

执行 `codex app-server generate-json-schema --experimental --out app-server-schema`，生成 499 个文件、约 5.45 MB 的 schema，包含 v1/v2 两套目录。汇总文件 [protocol-methods.txt](protocol-methods.txt) 统计：

| 方向与类型 | 数量 |
| --- | ---: |
| Client -> Server request | 196 |
| Server -> Client request | 10 |
| Client -> Server notification | 1（`initialized`） |
| Server -> Client notification | 88 |

用隔离环境实际启动 `codex app-server --listen stdio://` 后，最小握手如下：

```json
{"id":1,"method":"initialize","params":{"clientInfo":{"name":"reverse-probe","version":"0.1"},"capabilities":{"experimentalApi":true}}}
```

客户端收到：

```json
{"id":1,"result":{"userAgent":"reverse-probe/0.179.0 (Windows 10.0.26300; x86_64) unknown (reverse-probe; 0.1)","codexHome":"...","platformFamily":"windows","platformOs":"windows"}}
```

然后发送 `{"method":"initialized"}`，就可以调 `{"id":2,"method":"config/read","params":{}}` 并拿到完整配置树。实际记录在 [app-server-handshake.log](app-server-handshake.log)。传输是逐行 JSON 对象，没有 `jsonrpc` 字段，响应只有 `id` 和 `result`，通知只有 `method`、`params`、`emittedAtMs`。

常用方法包括 `thread/start`、`thread/resume`、`thread/fork`、`turn/start`、`turn/steer`、`turn/interrupt`、`thread/items/list`、`config/read`、`command/exec`、`account/read`、`model/list`、`skills/list`。服务端会向客户端反向请求审批、用户输入、MCP elicitation 和动态工具调用，例如 `item/commandExecution/requestApproval`、`item/tool/requestUserInput`、`item/tool/call`。服务端通知覆盖流式文本与推理、命令输出、turn 状态、token 用量、自动审批、登录态、配置警告等。

完整定义按文件名放在 `app-server-schema/`，入口是 `ClientRequest.json`、`ServerRequest.json`、`ServerNotification.json` 和两个 `*.schemas.json`。

## 7. Feature flags 与配置面

`codex features list` 输出 254 个开关，93 个为 true、161 个为 false；完整清单在 [features.txt](features.txt)。状态包括 stable、experimental、under development、deprecated、removed。开启项里能看到 `shell_tool`、`unified_exec`、`memories`、`plugins`、`computer_use`、`image_generation`、`multi_agent_v2` 等。开关名和当前值只是本机版本内置默认值与当前配置的结果，不代表远端部署行为。

从二进制结构字符串和当前配置可确认的自定义 provider 字段包括 `name`、`base_url`、`wire_api`、`env_key`、`query_params`、`http_headers`、`env_http_headers`、`request_max_retries`、`stream_max_retries`、`requires_openai_auth`、`supports_websockets` 等。抓包用的本地 provider 就是：

```toml
model = "gpt-6.2-sol"
model_provider = "localcap"

[model_providers.localcap]
name = "Local Capture"
base_url = "http://127.0.0.1:<port>/v1"
env_key = "LOCAL_CODEX_KEY"
wire_api = "responses"
```

`auth.json` 的字段结构也做了只读检查，顶层是 `auth_mode`、`OPENAI_API_KEY`、`tokens`、`last_refresh`；`tokens` 有 `id_token`、`access_token`、`refresh_token`、`account_id`。这部分没有把任何 token 值写进报告。

## 8. 文件索引与复现

| 文件 | 用途 |
| --- | --- |
| [capture_request.py](capture_request.py) | 可重复运行的本地 provider 抓包工具 |
| [captured_request.json](captured_request.json) | `codex exec` 实际发出的请求体 |
| [prompt-input.gpt-6.2-sol.json](prompt-input.gpt-6.2-sol.json) | 当前配置模型的 prompt input |
| [base_instructions.gpt-6.2-sol.md](base_instructions.gpt-6.2-sol.md) | 当前配置模型的基础提示词可读版 |
| [models.bundled.json](models.bundled.json) | 完整内置模型目录与所有提示词组件 |
| [native_tools.json](native_tools.json) | Responses Lite 里的顶层工具定义 |
| [app-server-schema/](app-server-schema/) | 499 个协议 schema 文件 |
| [build_artifacts.py](build_artifacts.py) | 将原始捕获归一化为本报告所用文件 |

抓包脚本的核心思路是：用临时 `CODEX_HOME`、自定义 `base_url`、假 API key 启动 `codex exec --ephemeral --json`，HTTP 端记录 body/headers，然后回一段最小 Responses SSE。没有触碰正式账号的 token，也没有消耗真实模型额度。

## 9. 局限

- 数据来自已安装二进制的运行行为和自描述数据，没有对照 openai/codex 源码，因此字段名和架构结论仅限于本机 0.179.0 版本。
- prompt 转储用了隔离 `CODEX_HOME`，所以技能、MCP、app 工具、用户 AGENTS.md、记忆和 project trust 等会话相关提示词比真实用户启动时少。
- 请求抓包只覆盖了一个最简单的 `codex exec` 首轮请求，使用本地 provider、低推理强度和临时会话。TUI、恢复会话、压缩、工具调用循环和服务端官方 provider 的请求会追加更多字段。
- 生成协议 schema 时用了 `--experimental`，其中 196 个方法包含实验和 feature-gated 项，不代表默认全部开启。
- 抓包响应是手写的最小 SSE，只用于让客户端成功完成一次 turn；它不能证明官方后端对每个事件字段的完整校验方式。
