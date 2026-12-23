# Taoix Desktop 验证记录

日期：2026-12-23（Asia/Shanghai）  
构建：Taoix Desktop 0.1.0，Electron 44.13.3，Windows x64

## 单元与集成测试

`G:\Taoix` 下执行 `npm test`，11 个测试全部通过：

- 设置加密落盘与重新加载解密
- 线程创建、读取、更新、删除与摘要
- Responses API：真实子进程 `run_command`、审批、工具结果回传、最终回答
- 审批被拒绝时把 denied 结果回传给模型
- `write_file` 写入工作区并记录 changedFiles
- Chat Completions：流式正文、推理内容和 tool_calls 分片重组
- 非流式连接检查、`/models` 列表、Chat 流式独立验证
- 系统提示包含工作区、`AGENTS.md`、自定义指令与权限说明
- 最小 Responses 中转的接口探测（完整字段 400，Chat Completions 可用）
- Responses 兼容性失败后的自动回退：上下文重建、切到 Chat、工具调用与最终回复

## 端到端（已打包 exe）

使用 `scripts/e2e.cjs` 启动：

```text
G:\Taoix\release\Taoix Desktop-win32-x64\Taoix Desktop.exe
```

通过 DevTools Protocol 驱动真实窗口，连接本地模拟 provider，测得：

| 检查 | 结果 |
| --- | --- |
| 应用启动成功，窗口标题 `Taoix Desktop` | 通过 |
| 首次运行显示欢迎页 | 通过 |
| 在欢迎页填 API Key / Base URL / 模型并“连接并开始” | 通过 |
| 连接后进入空状态，左下角显示 `已连接 · taoix-mock` | 通过 |
| 布局 1442×922，侧边栏 272px，无横向溢出 | 通过 |
| 发送消息后显示审批卡片 | 通过 |
| 点击允许后 PowerShell 真实执行 `Write-Output TAOIX_TOOL_OK` | 通过 |
| 最终回答包含 `TAOIX_TOOL_OK`，活动状态 `done` | 通过 |
| 线程自动进入侧边栏，标题取自首条消息 | 通过 |
| 右侧工作台打开，Files 标签加载 260 个工作区文件 | 通过 |
| 设置弹窗与 API Key 表单可用 | 通过 |
| 页面 console 错误 / 未捕获异常 | 0 / 0 |
| 发往模拟 provider 的 HTTP 请求 | 2 次 `/v1/responses`，流式，带 Bearer key |
| 连接成功后 `availableModels` 落盘 | 为 mock `/models` 返回的 3 个 id |
| 打开模型选择器只出现服务模型，不再出现 `gpt-6.3-astra` 等 Codex 预设 | 通过 |

模拟 provider 不校验真实密钥，因此这个测试证明的是：表单保存、密钥回读、请求鉴权头、接口形状与工具循环都正确。

截图：

- `docs/screenshot-empty.png`：首次连接后的空状态
- `docs/screenshot-thread.png`：工具审批通过后的会话与右侧工作台

机器可读结果：`docs/e2e-report.json`

## 真实中转修复验证

用户使用 `https://needtoken.shop/v1`、模型 `deepseek-v4.1-flash-abliterated`、接口类型 Responses 时，能连接、能列出模型，但发送消息得到 `400 Bad request`。

逐字段探测结果：

- `/v1/responses`：最简请求 200，加 `instructions` 200；加 `tools`、`reasoning`、`text`、`store`、`include` 任意一个都会 400
- `/v1/chat/completions`：流式、`tools`、`reasoning_effort` 全部 200

修复后使用打包版 Taoix 与真实 Key 实测：

1. 保留旧设置 `wireApi = responses` 向已有线程发送“你好，现在可以正常回复了吗？”
2. 首请求按 Responses 发送得到 400，Taoix 自动重建上下文并切换到 Chat Completions
3. 界面出现切换提示；模型调用 `Get-Location` 工具成功；最终回复“你好！可以，现在能正常回复。有什么需要帮忙的，直接说就行。”
4. 磁盘设置验证：`settings.api.wireApi` 从 `responses` 变为 `chat`，线程 `wireApi = chat`，助手消息状态 `done`

详细记录：`docs/live-fix-report.json`。该记录不包含 API Key。

## 真实模型列表验证（2026-12-23）

修复“预设很多模型但用不了”的问题后，用真实中转 `needtoken.shop` 验证：

- `/models` 返回并持久化到 `settings.availableModels` 的 7 个模型：
  `deepseek-v4.1-flash-1017`、`deepseek-v4.1-flash-1214`、`deepseek-v4.1-flash-abliterated`、`glm-5.3-abliterated`、`glm-5.3-flash-abliterated`、`kimi-k3.1-pro-abliterated`、`Qwen4-35b-abliterated`
- 打开 Taoix 的模型选择器，实际列出的也是这 7 个，与 `/models` 完全一致
- 旧的 Codex 预设（如 `gpt-6.3-astra`）不再出现在选择器里
- 当前使用的 `deepseek-v4.1-flash-abliterated` 仍在列表中

记录在 `docs/live-models-report.json`。

## 交付构建指纹

- `release/Taoix Desktop-win32-x64/Taoix Desktop.exe`
  - SHA-256 `A3F57469E55A628B403CD5B6186651786C8FB19A291CB82F9C805B51F0213EC6`
  - FileVersion 0.1.0
- `release/Taoix Desktop-win32-x64/resources/app.asar`
  - SHA-256 `14D40C63293A47D846097A4BC3A571CEB61B6267F00141A4459AC9C99F90E104`

## 环境状态

测试用临时 profile 与 `.e2e-data` 已清理。真实用户数据目录 `%APPDATA%\Taoix Desktop` 保留了本次实际对话“你好”：原 400 错误消息，以及修复后成功的助手回复和自动切换提示；`settings.availableModels` 中也已保存真实服务返回的 7 个模型。验证完成后已重新打开 Taoix Desktop，供用户验收。
