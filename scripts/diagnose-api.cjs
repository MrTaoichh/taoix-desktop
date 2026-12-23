'use strict';

/**
 * Electron-side compatibility probe. Run with:
 *   node_modules\electron\dist\electron.exe --no-sandbox scripts\diagnose-api.cjs
 *
 * Reads the current Taoix settings (including its DPAPI-encrypted key),
 * never prints the key, and tries a few progressively richer Responses /
 * Chat Completions requests against the configured endpoint.
 */

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { toolsForPermission } = require('../lib/tools.cjs');

const DATA_DIR = process.env.TAOIX_DATA_DIR || path.join(app.getPath('appData'), 'Taoix Desktop');
app.setPath('userData', DATA_DIR);

function short(text, length = 700) {
  return String(text || '').replace(/\s+/g, ' ').slice(0, length);
}

async function request(label, api, apiKey, endpointPath, body) {
  const url = `${api.baseUrl.replace(/\/+$/, '')}${endpointPath}`;
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        accept: body.stream ? 'text/event-stream' : 'application/json',
        'user-agent': 'taoix-desktop-diagnose/0.1.0',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    const text = await response.text();
    let summary = short(text);
    if (text.includes('data:')) {
      const events = text.split('\n').filter((line) => line.startsWith('event:')).length;
      const dataLines = text.split('\n').filter((line) => line.startsWith('data:')).length;
      summary = `SSE events=${events} data=${dataLines} :: ${short(text, 360)}`;
    }
    console.log(
      `${response.ok ? 'OK  ' : 'FAIL'} ${label.padEnd(30)} HTTP ${response.status} ${Date.now() - started}ms :: ${summary}`
    );
    return { ok: response.ok, status: response.status, text };
  } catch (error) {
    console.log(`ERR  ${label.padEnd(30)} ${Date.now() - started}ms :: ${error.message}`);
    return { ok: false, status: 0, text: '', error };
  }
}

async function main() {
  const settingsPath = path.join(DATA_DIR, 'settings.json');
  if (!fs.existsSync(settingsPath)) {
    console.log('No settings.json in', DATA_DIR);
    app.quit();
    return;
  }
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const api = settings.api || {};
  let apiKey = '';
  const encoded = api.apiKeyEnc || '';
  if (encoded.startsWith('enc:')) {
    apiKey = safeStorage.decryptString(Buffer.from(encoded.slice(4), 'base64'));
  } else if (encoded.startsWith('b64:')) {
    apiKey = Buffer.from(encoded.slice(4), 'base64').toString('utf8');
  } else {
    apiKey = api.apiKeyPlain || '';
  }
  console.log('data dir:', DATA_DIR);
  console.log('api:', {
    baseUrl: api.baseUrl,
    wireApi: api.wireApi,
    model: api.model,
    reasoningEffort: api.reasoningEffort,
    verbosity: api.verbosity,
    keyLength: apiKey.length,
    keyPrefix: apiKey ? `${apiKey.slice(0, 3)}…` : '',
  });

  try {
    const modelsResponse = await fetch(`${api.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(30000),
    });
    const modelsText = await modelsResponse.text();
    let count = null;
    try {
      const data = JSON.parse(modelsText);
      count = (data.data || data.models || []).length;
    } catch {
      /* ignore */
    }
    console.log(`models: HTTP ${modelsResponse.status} count=${count} :: ${short(modelsText, 160)}`);
  } catch (error) {
    console.log('models error:', error.message);
  }

  const userInput = [{ role: 'user', content: [{ type: 'input_text', text: '你好' }] }];
  const tools = toolsForPermission('auto');
  const instructions =
    'You are Taoix, a coding agent. Use tools when useful. Reply briefly.';

  // 1) The minimal probe that Taoix's 测试连接 uses.
  await request('responses.basic.nonstream', api, apiKey, '/responses', {
    model: api.model,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with OK.' }] }],
    stream: false,
  });

  // 2) Progressive additions for the Responses route.
  const minimal = { model: api.model, input: userInput, stream: true };
  await request('responses.minimal.stream', api, apiKey, '/responses', minimal);
  await request('responses.+instructions', api, apiKey, '/responses', {
    ...minimal,
    instructions,
  });
  await request('responses.+tools', api, apiKey, '/responses', {
    ...minimal,
    instructions,
    tools,
    tool_choice: 'auto',
  });
  await request('responses.+tools+parallel', api, apiKey, '/responses', {
    ...minimal,
    instructions,
    tools,
    tool_choice: 'auto',
    parallel_tool_calls: false,
  });
  await request('responses.+reasoning', api, apiKey, '/responses', {
    ...minimal,
    instructions,
    reasoning: { effort: 'medium', summary: 'auto' },
  });
  await request('responses.+reasoning+include', api, apiKey, '/responses', {
    ...minimal,
    instructions,
    reasoning: { effort: 'medium', summary: 'auto' },
    include: ['reasoning.encrypted_content'],
  });
  await request('responses.+text+store', api, apiKey, '/responses', {
    ...minimal,
    instructions,
    text: { verbosity: 'low' },
    store: false,
  });

  const full = {
    model: api.model,
    stream: true,
    input: userInput,
    instructions,
    tools,
    tool_choice: 'auto',
    parallel_tool_calls: false,
    reasoning: { effort: 'medium', summary: 'auto' },
    store: false,
    include: ['reasoning.encrypted_content'],
    text: { verbosity: 'low' },
  };
  await request('responses.full', api, apiKey, '/responses', full);
  const without = (key) => {
    const copy = { ...full };
    delete copy[key];
    return copy;
  };
  await request('responses.full-tools', api, apiKey, '/responses', without('tools'));
  await request('responses.full-reasoning', api, apiKey, '/responses', without('reasoning'));
  await request('responses.full-text', api, apiKey, '/responses', without('text'));
  await request('responses.full-include', api, apiKey, '/responses', without('include'));

  // 3) Chat Completions alternative, in case this relay only supports Chat for this model.
  const chatMessages = [{ role: 'user', content: '你好' }];
  await request('chat.basic.nonstream', api, apiKey, '/chat/completions', {
    model: api.model,
    messages: chatMessages,
    stream: false,
  });
  await request('chat.basic.stream', api, apiKey, '/chat/completions', {
    model: api.model,
    messages: chatMessages,
    stream: true,
  });
  await request('chat.+tools', api, apiKey, '/chat/completions', {
    model: api.model,
    messages: chatMessages,
    stream: true,
    tools: tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })),
    tool_choice: 'auto',
  });
  await request('chat.+tools+reasoning', api, apiKey, '/chat/completions', {
    model: api.model,
    messages: chatMessages,
    stream: true,
    tools: tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    })),
    tool_choice: 'auto',
    reasoning_effort: 'medium',
  });

  app.quit();
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
