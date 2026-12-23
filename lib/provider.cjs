'use strict';

const { toolsForPermission } = require('./tools.cjs');

class ProviderError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.body = body;
  }
}

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

function endpoint(baseUrl, suffix) {
  return `${normalizeBaseUrl(baseUrl)}${suffix}`;
}

function errorMessageFromBody(text) {
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    return (
      parsed?.error?.message ||
      parsed?.message ||
      parsed?.detail ||
      parsed?.error ||
      text
    );
  } catch {
    return text;
  }
}

async function httpError(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    /* ignore */
  }
  const message = errorMessageFromBody(text) || `HTTP ${response.status} ${response.statusText}`;
  return new ProviderError(`${response.status} ${message}`.trim(), {
    status: response.status,
    body: text.slice(0, 4000),
  });
}

function headersFor(apiKey, extra = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'taoix-desktop/0.1.0',
    ...extra,
  };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

async function readSse(response, onMessage) {
  if (!response.body) throw new ProviderError('Provider returned an empty stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatch = (block) => {
    let eventName = '';
    const dataLines = [];
    for (const rawLine of block.split('\n')) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    const dataText = dataLines.join('\n');
    if (dataText === '[DONE]') return;
    try {
      const data = JSON.parse(dataText);
      onMessage({ eventName, data });
    } catch {
      /* Some compatible providers emit comments or non-JSON keepalives. */
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (block.trim()) dispatch(block);
      boundary = buffer.indexOf('\n\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) dispatch(buffer);
}

function textFromDelta(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        return part?.text || part?.content || '';
      })
      .join('');
  }
  return '';
}

function responseOutputText(response) {
  const chunks = [];
  for (const item of response?.output || []) {
    if (item.type !== 'message') continue;
    for (const part of item.content || []) {
      if (part.type === 'output_text' || part.type === 'text') chunks.push(part.text || '');
      if (part.type === 'refusal') chunks.push(part.refusal || '');
    }
  }
  return chunks.join('');
}

function reasoningTextFromResponse(response) {
  const chunks = [];
  for (const item of response?.output || []) {
    if (item.type !== 'reasoning') continue;
    for (const part of item.summary || []) {
      if (part.text) chunks.push(part.text);
    }
    for (const part of item.content || []) {
      if (part.text) chunks.push(part.text);
    }
  }
  return chunks.join('\n\n');
}

function normalizedUsage(usage) {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens ?? 0,
    outputTokens: usage.output_tokens ?? usage.completion_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
    cachedTokens:
      usage.input_tokens_details?.cached_tokens ??
      usage.prompt_tokens_details?.cached_tokens ??
      0,
    reasoningTokens:
      usage.output_tokens_details?.reasoning_tokens ??
      usage.completion_tokens_details?.reasoning_tokens ??
      0,
  };
}

async function streamResponses({
  baseUrl,
  apiKey,
  model,
  instructions,
  input,
  tools = [],
  reasoningEffort = '',
  verbosity = '',
  signal,
  onTextDelta,
  onReasoningDelta,
}) {
  const body = {
    model,
    stream: true,
    input,
    store: false,
    tool_choice: 'auto',
    parallel_tool_calls: false,
  };
  if (instructions) body.instructions = instructions;
  if (tools.length) body.tools = tools;
  if (reasoningEffort && reasoningEffort !== 'none') {
    body.reasoning = { effort: reasoningEffort, summary: 'auto' };
    body.include = ['reasoning.encrypted_content'];
  }
  if (verbosity && verbosity !== 'default') body.text = { verbosity };

  let response;
  try {
    response = await fetch(endpoint(baseUrl, '/responses'), {
      method: 'POST',
      headers: headersFor(apiKey, { accept: 'text/event-stream' }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ProviderError(`连接失败: ${error?.message || error}`);
  }
  if (!response.ok) throw await httpError(response);

  const doneItems = [];
  let completed = null;

  await readSse(response, ({ eventName, data }) => {
    const type = data?.type || eventName || '';
    if (type === 'response.output_text.delta') {
      if (data.delta) onTextDelta?.(data.delta);
    } else if (
      type === 'response.reasoning_summary_text.delta' ||
      type === 'response.reasoning_text.delta'
    ) {
      if (data.delta) onReasoningDelta?.(data.delta);
    } else if (type === 'response.output_item.done' && data.item) {
      doneItems[data.output_index ?? doneItems.length] = data.item;
    } else if (type === 'response.completed') {
      completed = data.response || data;
    } else if (type === 'response.failed' || type === 'response.incomplete') {
      const failed = data.response || data;
      if (type === 'response.failed' || failed.status === 'failed') {
        const reason =
          failed?.error?.message ||
          data?.error?.message ||
          data?.message ||
          'Provider response failed';
        throw new ProviderError(reason);
      }
      completed = failed;
    } else if (type === 'error') {
      const reason = data?.error?.message || data?.message || 'Provider stream error';
      throw new ProviderError(reason);
    }
  });

  const output = completed?.output || doneItems.filter(Boolean);
  return {
    id: completed?.id || null,
    output,
    usage: normalizedUsage(completed?.usage),
    status: completed?.status || 'completed',
    text: responseOutputText({ output }),
    reasoning: reasoningTextFromResponse({ output }),
  };
}

function toChatTools(tools) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description || '',
      parameters: tool.parameters || { type: 'object', properties: {} },
    },
  }));
}

async function streamChat({
  baseUrl,
  apiKey,
  model,
  messages,
  tools = [],
  reasoningEffort = '',
  signal,
  onTextDelta,
  onReasoningDelta,
}) {
  const body = {
    model,
    stream: true,
    messages,
    tool_choice: 'auto',
  };
  if (tools.length) body.tools = toChatTools(tools);
  if (reasoningEffort && reasoningEffort !== 'none') body.reasoning_effort = reasoningEffort;

  let response;
  try {
    response = await fetch(endpoint(baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: headersFor(apiKey, { accept: 'text/event-stream' }),
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ProviderError(`连接失败: ${error?.message || error}`);
  }
  if (!response.ok) throw await httpError(response);

  let content = '';
  let reasoning = '';
  const toolAccumulators = new Map();
  let finishReason = null;
  let usage = null;

  await readSse(response, ({ data }) => {
    if (data?.error) {
      throw new ProviderError(data.error.message || JSON.stringify(data.error));
    }
    if (data?.usage) usage = normalizedUsage(data.usage);
    for (const choice of data?.choices || []) {
      if (choice?.usage) usage = normalizedUsage(choice.usage);
      const delta = choice?.delta || {};
      const text = textFromDelta(delta.content);
      if (text) {
        content += text;
        onTextDelta?.(text);
      }
      const reasoningDelta = textFromDelta(delta.reasoning_content ?? delta.reasoning);
      if (reasoningDelta) {
        reasoning += reasoningDelta;
        onReasoningDelta?.(reasoningDelta);
      }
      for (const part of delta.tool_calls || []) {
        const index = part.index ?? 0;
        if (!toolAccumulators.has(index)) {
          toolAccumulators.set(index, { id: '', name: '', arguments: '' });
        }
        const accumulator = toolAccumulators.get(index);
        if (part.id) accumulator.id = part.id;
        if (part.function?.name) accumulator.name += part.function.name;
        if (part.function?.arguments != null) {
          const args = part.function.arguments;
          accumulator.arguments +=
            typeof args === 'string' ? args : JSON.stringify(args);
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
  });

  const toolCalls = [...toolAccumulators.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call], index) => ({
      id: call.id || `call_${Date.now()}_${index}`,
      type: 'function',
      function: { name: call.name, arguments: call.arguments || '{}' },
    }))
    .filter((call) => call.function.name);

  return { content, reasoning, toolCalls, finishReason, usage };
}

function chatMessageText(payload) {
  return textFromDelta(payload?.choices?.[0]?.message?.content) || '';
}

function richResponsesBody(api, tools) {
  const body = {
    model: api.model,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
    instructions: 'You are Taoix, a coding agent. Reply briefly.',
    stream: false,
    tools: toolsForPermission('auto'),
    tool_choice: 'auto',
    parallel_tool_calls: false,
    store: false,
  };
  if (api.reasoningEffort && api.reasoningEffort !== 'none') {
    body.reasoning = { effort: api.reasoningEffort, summary: 'auto' };
    body.include = ['reasoning.encrypted_content'];
  }
  if (api.verbosity && api.verbosity !== 'default') body.text = { verbosity: api.verbosity };
  return body;
}

function richChatBody(api) {
  const body = {
    model: api.model,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    stream: false,
    tools: toolsForPermission('auto').map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || '',
        parameters: tool.parameters || { type: 'object', properties: {} },
      },
    })),
    tool_choice: 'auto',
  };
  if (api.reasoningEffort && api.reasoningEffort !== 'none') {
    body.reasoning_effort = api.reasoningEffort;
  }
  return body;
}

/**
 * Tests not just "is this base URL alive", but whether it can accept the
 * request shape Taoix actually uses (tools + reasoning/text fields).
 *
 * Many OpenAI-compatible relays implement only a reduced `/responses`
 * endpoint and reject `tools`, `reasoning`, `text`, `store` or `include`.
 * In that case we probe `/chat/completions`; if it works, the caller can
 * automatically switch the selected wire protocol.
 */
async function testConnection(api, signal) {
  const started = Date.now();
  if (!api.baseUrl) throw new ProviderError('请填写 Base URL');
  if (!api.model) throw new ProviderError('请填写模型');
  const preferred = api.wireApi === 'chat' ? 'chat' : 'responses';
  const alternate = preferred === 'responses' ? 'chat' : 'responses';
  const tools = toolsForPermission('auto');

  const attempt = async (label, wire, rich) => {
    const requestSignal = signal || AbortSignal.timeout(30000);
    try {
      let response;
      let payload;
      if (wire === 'chat') {
        response = await fetch(endpoint(api.baseUrl, '/chat/completions'), {
          method: 'POST',
          headers: headersFor(api.apiKey),
          body: JSON.stringify(rich ? richChatBody(api) : {
            model: api.model,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            stream: false,
          }),
          signal: requestSignal,
        });
        if (!response.ok) throw await httpError(response);
        payload = await response.json();
        return {
          ok: true,
          wire,
          rich,
          label,
          text: chatMessageText(payload).trim(),
          latencyMs: Date.now() - started,
        };
      }
      response = await fetch(endpoint(api.baseUrl, '/responses'), {
        method: 'POST',
        headers: headersFor(api.apiKey),
        body: JSON.stringify(rich ? richResponsesBody(api, tools) : {
          model: api.model,
          input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
          stream: false,
        }),
        signal: requestSignal,
      });
      if (!response.ok) throw await httpError(response);
      payload = await response.json();
      return {
        ok: true,
        wire,
        rich,
        label,
        text: (responseOutputText(payload) || payload?.output_text || '').trim(),
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      if (error?.name === 'AbortError' && signal?.aborted) throw error;
      return {
        ok: false,
        wire,
        rich,
        label,
        error: error?.message || String(error),
      };
    }
  };

  const attempts = [];
  // First look for a route that can carry the full request shape.
  for (const wire of [preferred, alternate]) {
    const result = await attempt('rich', wire, true);
    attempts.push(result);
    if (result.ok) {
      return {
        ok: true,
        text: result.text,
        latencyMs: result.latencyMs,
        wireApi: result.wire,
        recommendedWireApi: result.wire,
        requestedWireApi: api.wireApi,
        requestStyle: 'rich',
        note:
          result.wire === preferred
            ? ''
            : `${preferred === 'responses' ? '该服务的 Responses 接口不兼容工具/推理字段' : '该服务的 Chat Completions 接口兼容性不足'}，已探测到 ${result.wire === 'chat' ? 'Chat Completions' : 'Responses API'} 可用。`,
      };
    }
  }

  // Finally accept a reduced request if that is all the endpoint offers.
  for (const wire of [preferred, alternate]) {
    const result = await attempt('plain', wire, false);
    attempts.push(result);
    if (result.ok) {
      return {
        ok: true,
        text: result.text,
        latencyMs: result.latencyMs,
        wireApi: result.wire,
        recommendedWireApi: result.wire,
        requestedWireApi: api.wireApi,
        requestStyle: 'plain',
        note: '接口只接受简化请求，工具与推理字段可能不兼容。',
      };
    }
  }

  const summary = attempts
    .filter((item) => !item.ok)
    .map((item) => `${item.wire}${item.rich ? '（完整）' : '（简化）'}: ${item.error}`)
    .join('；');
  throw new ProviderError(`连接失败：${summary || '没有可用的接口'}`);
}

async function fetchModels(api, signal) {
  let response;
  try {
    response = await fetch(endpoint(api.baseUrl, '/models'), {
      method: 'GET',
      headers: headersFor(api.apiKey),
      signal,
    });
  } catch (error) {
    throw new ProviderError(`连接失败: ${error?.message || error}`);
  }
  if (!response.ok) throw await httpError(response);
  const payload = await response.json();
  const list = payload?.data || payload?.models || [];
  return list
    .map((model) => (typeof model === 'string' ? model : model?.id || model?.name))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

module.exports = {
  ProviderError,
  streamResponses,
  streamChat,
  testConnection,
  fetchModels,
  toChatTools,
  normalizedUsage,
  responseOutputText,
  reasoningTextFromResponse,
  endpoint,
};
