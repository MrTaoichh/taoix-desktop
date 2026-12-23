# Captured wire request summary

POST /v1/responses  (54505 bytes)

## Request headers

- `x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content`
- `x-codex-exclude: tools`
- `x-codex-beta-features: remote_compaction_v2`
- `x-codex-window-id: 01a29dff-3a75-7ec3-acc8-841b8e33a172:0`
- `x-codex-turn-metadata: {"installation_id":"ca92cab2-8857-473c-b4ec-167df154e741","session_id":"01a29dff-3a75-7ec3-acc8-841b8e33a172","thread_id":"01a29dff-3a75-7ec3-acc8-841b8e33a172","agent_name":"/root","turn_id":"01a29dff-3aaa-7b42-9690-56fb026eb6af","window_id":"01a29dff-3a75-7ec3-acc8-841b8e33a172:0","window_number":0,"context_window_id":"01a29dff-3a77-70a0-918b-05c1b9b3cdd6","request_kind":"turn","history_initialization":"new","root_turn_id":"01a29dff-3aaa-7b42-9690-56fb026eb6af","thread_source":"user","turn_trigger":"exec","sandbox":"none","sandbox_mode":"read-only","auto_review_enabled":false,"node_repl_auto_review_required":true,"node_repl_disabled":false,"turn_started_at_unix_ms":1797947079348,"analytics_enabled":true,"model":"gpt-6.2-sol","reasoning_effort":"low"}`
- `x-openai-internal-codex-responses-lite: true`
- `x-client-request-id: 01a29dff-3a75-7ec3-acc8-841b8e33a172`
- `session-id: 01a29dff-3a75-7ec3-acc8-841b8e33a172`
- `thread-id: 01a29dff-3a75-7ec3-acc8-841b8e33a172`
- `accept: text/event-stream`
- `content-type: application/json`
- `authorization: Bearer dummy-k...masked`
- `originator: codex_exec`
- `user-agent: codex_exec/0.179.0 (Windows 10.0.26300; x86_64) unknown (codex_exec; 0.179.0)`
- `accept-encoding: zstd,gzip`
- `host: 127.0.0.1:53472`
- `content-length: 54505`

## Top-level JSON fields

- `model`: `"gpt-6.2-sol"`
- `stream`: `true`
- `input`: 7 items (additional_tools/developer, message/developer, message/developer, message/developer, message/developer, message/user, message/user)
- `tool_choice`: `"auto"`
- `parallel_tool_calls`: `false`
- `reasoning`: `{"effort": "low", "context": "all_turns"}`
- `store`: `false`
- `include`: `["reasoning.encrypted_content"]`
- `prompt_cache_key`: `"01a29dff-3a75-7ec3-acc8-841b8e33a172"`
- `text`: `{"verbosity": "low"}`
- `client_metadata`: `{"turn_id": "01a29dff-3aaa-7b42-9690-56fb026eb6af", "originator": "codex_exec", "x-codex-installation-id": "ca92cab2-8857-473c-b4ec-167df154e741", "root_turn_id": "01a29dff-3aaa-7b42-9690-56fb026eb6af", "thread_id": "01a29dff-3a75-7ec3-acc8-841b8e33a172", "x-codex-turn-metadata": "{\"installation_id\":\"ca92cab2-8857-473c-b4ec-167df154e741\",\"session_id\":\"01a29dff-3a75-7ec3-acc8-841b8e33a172\",\"thread_id\":\"01a29dff-3a75-7ec3-acc8-841b8e33a172\",\"agent_name\":\"/root\",`

## Input item sizes (JSON characters)

0. `additional_tools` role=`developer` size=21904 
1. `message` role=`developer` size=26300 You are Codex, an agent based on GPT-6. You and the user share a workspace, and your job is to colla
2. `message` role=`developer` size=1329 <skills_instructions>
3. `message` role=`developer` size=2575 <multi_agent_role>You are `/root`, the primary agent in a team of agents collaborating to fulfill th
4. `message` role=`developer` size=410 <multi_agent_mode>Any earlier instruction enabling proactive multi-agent delegation no longer applie
5. `message` role=`user` size=663 <environment_context>
6. `message` role=`user` size=156 Reply with exactly OK.
