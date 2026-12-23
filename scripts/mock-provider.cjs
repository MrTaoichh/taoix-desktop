'use strict';

/**
 * A tiny, local OpenAI-compatible mock used by the automated tests and for
 * trying Taoix without spending API credits. It supports both Responses and
 * Chat Completions, plus one tool-call round.
 */

const http = require('node:http');
const crypto = require('node:crypto');

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function lastUserText(body) {
  if (Array.isArray(body.input)) {
    for (let i = body.input.length - 1; i >= 0; i -= 1) {
      const item = body.input[i];
      if (item.role === 'user') {
        if (typeof item.content === 'string') return item.content;
        if (Array.isArray(item.content)) {
          return item.content.map((part) => part.text || '').join('');
        }
      }
    }
  }
  if (Array.isArray(body.messages)) {
    for (let i = body.messages.length - 1; i >= 0; i -= 1) {
      if (body.messages[i].role === 'user') {
        return typeof body.messages[i].content === 'string'
          ? body.messages[i].content
          : '';
      }
    }
  }
  return '';
}

function hasToolOutput(body) {
  if (Array.isArray(body.input)) {
    return body.input.some((item) => item.type === 'function_call_output');
  }
  if (Array.isArray(body.messages)) {
    return body.messages.some((item) => item.role === 'tool');
  }
  return false;
}

function lastToolOutput(body) {
  if (Array.isArray(body.input)) {
    const item = [...body.input].reverse().find((entry) => entry.type === 'function_call_output');
    return item?.output || '';
  }
  if (Array.isArray(body.messages)) {
    const item = [...body.messages].reverse().find((entry) => entry.role === 'tool');
    return item?.content || '';
  }
  return '';
}

function responseBase(id, model) {
  return {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'in_progress',
    model,
    output: [],
    parallel_tool_calls: false,
    tool_choice: 'auto',
    tools: [],
  };
}

function completedResponse(base, output, textTokens = 20) {
  return {
    ...base,
    status: 'completed',
    output,
    usage: {
      input_tokens: 120,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: textTokens,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 120 + textTokens,
    },
  };
}

function createServer(options = {}) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'taoix-mock', object: 'model' },
              { id: 'gpt-6.2-sol', object: 'model' },
              { id: 'mock-chat', object: 'model' },
            ],
          })
        );
        return;
      }
      if (request.method !== 'POST') {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Not found' } }));
        return;
      }
      const raw = await readBody(request);
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        /* invalid body is handled below */
      }
      requests.push({
        method: request.method,
        path: url.pathname,
        headers: request.headers,
        body,
      });
      if (url.pathname === '/v1/responses') {
        await handleResponses(body, response, request.headers.authorization || '', options);
      } else if (url.pathname === '/v1/chat/completions') {
        await handleChat(body, response);
      } else {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Not found' } }));
      }
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      if (!response.writableEnded) {
        response.end(JSON.stringify({ error: { message: error.message } }));
      }
    }
  });
  return { server, requests };
}

async function handleResponses(body, response, authorization, options = {}) {
  const model = body.model || 'taoix-mock';
  const id = `resp_mock_${crypto.randomUUID().slice(0, 8)}`;
  const base = responseBase(id, model);
  const prompt = lastUserText(body);
  const toolOutput = hasToolOutput(body);

  // Simulates relays whose /responses endpoint only accepts a minimal body.
  if (
    options.relay &&
    (body.tools?.length ||
      body.tool_choice ||
      body.parallel_tool_calls !== undefined ||
      body.reasoning ||
      body.text ||
      body.store !== undefined ||
      body.include)
  ) {
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Bad request', type: 'invalid_request' } }));
    return;
  }

  if (!body.stream) {
    const message = {
      id: `msg_mock_${crypto.randomUUID().slice(0, 8)}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Mock connected.', annotations: [] }],
    };
    const complete = completedResponse(base, [message], 2);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(complete));
    return;
  }

  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  sse(response, 'response.created', { type: 'response.created', response: base });

  let output = [];
  let shouldTool = false;
  let toolName = '';
  let toolArgs = '';
  if (!toolOutput && /写文件|写入|write file|write-file/i.test(prompt)) {
    shouldTool = true;
    toolName = 'write_file';
    toolArgs = JSON.stringify({
      path: 'mock-output.txt',
      content: 'hello from Taoix mock\n',
    });
  } else if (!toolOutput && /命令|工具|运行|测试|run|tool|test/i.test(prompt)) {
    shouldTool = true;
    toolName = 'run_command';
    toolArgs = JSON.stringify({ command: 'Write-Output TAOIX_TOOL_OK' });
  }

  if (shouldTool) {
    const reasoningText = '先调用工具验证工作区。';
    sse(response, 'response.reasoning_summary_text.delta', {
      type: 'response.reasoning_summary_text.delta',
      delta: reasoningText,
    });
    const reasoningItem = {
      id: 'rs_mock_1',
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: reasoningText }],
      encrypted_content: 'mock-encrypted-reasoning',
    };
    const callItem = {
      id: 'fc_mock_1',
      type: 'function_call',
      status: 'completed',
      call_id: `call_mock_${crypto.randomUUID().slice(0, 8)}`,
      name: toolName,
      arguments: toolArgs,
    };
    output = [reasoningItem, callItem];
    sse(response, 'response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: reasoningItem });
    sse(response, 'response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: callItem });
  } else {
    let text;
    if (toolOutput) {
      const toolText = String(lastToolOutput(body));
      if (toolName === 'write_file' || /mock-output|Wrote/i.test(toolText)) {
        text = '文件已写好：mock-output.txt。';
      } else if (/TAOIX_TOOL_OK/.test(toolText)) {
        text = '命令执行成功，输出是：TAOIX_TOOL_OK。';
      } else {
        text = `工具已执行，结果是：${toolText.slice(0, 120)}`;
      }
    } else {
      text = '你好，我是 Taoix 的模拟模型。连接和流式输出都正常。';
    }
    const reasoningText = toolOutput ? '根据工具结果整理最终答复。' : '确认连接正常，生成一个简短回复。';
    sse(response, 'response.reasoning_summary_text.delta', {
      type: 'response.reasoning_summary_text.delta',
      delta: reasoningText,
    });
    const reasoningItem = {
      id: 'rs_mock_final',
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: reasoningText }],
      encrypted_content: 'mock-encrypted-reasoning-final',
    };
    const chunks = text.match(/.{1,12}/gu) || [text];
    for (const chunk of chunks) {
      sse(response, 'response.output_text.delta', { type: 'response.output_text.delta', delta: chunk });
    }
    const message = {
      id: `msg_mock_${crypto.randomUUID().slice(0, 8)}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    };
    output = [reasoningItem, message];
    sse(response, 'response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: message });
  }
  const complete = completedResponse(base, output, 30);
  sse(response, 'response.completed', { type: 'response.completed', response: complete });
  response.write('data: [DONE]\n\n');
  response.end();
}

async function handleChat(body, response) {
  const lastMessages = Array.isArray(body.messages) ? body.messages : [];
  const prompt = lastUserText(body);
  const toolMessage = [...lastMessages].reverse().find((item) => item.role === 'tool');
  const toolOutput = toolMessage?.content || '';
  if (!body.stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        id: 'chatcmpl_mock',
        object: 'chat.completion',
        model: body.model || 'taoix-mock',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Mock connected.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      })
    );
    return;
  }
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  const id = `chatcmpl_mock_${crypto.randomUUID().slice(0, 8)}`;
  const model = body.model || 'taoix-mock';
  const send = (delta, finishReason = null, usage = undefined) => {
    const chunk = {
      id,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  };
  if (!toolMessage && /命令|工具|运行|测试|run|tool|test/i.test(prompt)) {
    send({ role: 'assistant', content: null, reasoning_content: '通过工具确认执行结果。' });
    send({ tool_calls: [{ index: 0, id: 'call_chat_1', type: 'function', function: { name: 'run_command', arguments: '' } }] });
    send({ tool_calls: [{ index: 0, function: { arguments: '{"command":"Write-Output CHAT_TOOL_OK"}' } }] });
    send({}, 'tool_calls');
  } else {
    let text;
    if (toolMessage) {
      text = /CHAT_TOOL_OK/.test(toolOutput)
        ? 'Chat 工具执行完成，输出是：CHAT_TOOL_OK。'
        : `Chat 工具返回：${toolOutput.slice(0, 120)}`;
    } else {
      text = '你好，来自 Chat Completions 模拟接口的回复。';
    }
    send({ role: 'assistant', content: null, reasoning_content: '生成最终回复。' });
    for (const chunk of text.match(/.{1,8}/gu) || [text]) send({ content: chunk });
    send({}, 'stop', { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 });
  }
  response.write('data: [DONE]\n\n');
  response.end();
}

function startMockProvider(options = {}) {
  const { server, requests } = createServer(options);
  return new Promise((resolve) => {
    server.listen(options.port || 0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        requests,
        port: address.port,
        url: `http://127.0.0.1:${address.port}/v1`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

module.exports = { startMockProvider };

if (require.main === module) {
  startMockProvider({ port: Number(process.env.TAOIX_MOCK_PORT) || 43117 }).then((mock) => {
    console.log(`Taoix mock provider listening at ${mock.url}`);
    console.log('Use this base URL and any API key in Taoix Desktop.');
  });
}
