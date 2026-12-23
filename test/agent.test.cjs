'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startMockProvider } = require('../scripts/mock-provider.cjs');
const { beginUserTurn, runAgentTurn, buildSystemPrompt } = require('../lib/agent.cjs');
const { TaoixStore } = require('../lib/store.cjs');
const { testConnection, fetchModels, streamChat } = require('../lib/provider.cjs');

function makeThread(projectPath) {
  return {
    id: 'thread-test',
    title: '新线程',
    projectPath,
    status: 'idle',
    model: null,
    reasoningEffort: null,
    permission: null,
    messages: [],
    apiHistory: [],
    chatHistory: [],
    changedFiles: [],
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  };
}

function makeSettings(url, wireApi = 'responses', permission = 'ask') {
  return {
    theme: 'dark',
    defaultPermission: permission,
    customInstructions: 'Keep answers short.',
    api: {
      baseUrl: url,
      wireApi,
      apiKey: 'sk-test-key',
      model: 'taoix-mock',
      reasoningEffort: 'low',
      verbosity: 'low',
    },
  };
}

test('responses wire: tool call, approval, execution and follow-up work end-to-end', async () => {
  const mock = await startMockProvider();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  fs.writeFileSync(path.join(workspace, 'AGENTS.md'), 'Always verify the real output.');
  const thread = makeThread(workspace);
  const settings = makeSettings(mock.url, 'responses', 'ask');
  let approvalPayload = null;
  const events = [];
  try {
    beginUserTurn(thread, '请帮我运行一条命令确认工具正常');
    const result = await runAgentTurn({
      thread,
      settings,
      emit: (event) => events.push(event),
      requestApproval: async (payload) => {
        approvalPayload = payload;
        return { approved: true };
      },
    });
    assert.equal(result.status, 'done');
    assert.equal(approvalPayload.tool, 'run_command');
    assert.match(result.content, /TAOIX_TOOL_OK/);
    assert.equal(result.activities.length, 1);
    assert.equal(result.activities[0].type, 'run_command');
    assert.equal(result.activities[0].status, 'done');
    assert.match(result.activities[0].output, /TAOIX_TOOL_OK/);
    assert.equal(mock.requests.filter((r) => r.path === '/v1/responses').length, 2);
    const first = mock.requests.find((r) => r.path === '/v1/responses');
    assert.equal(first.headers.authorization, 'Bearer sk-test-key');
    assert.equal(first.body.instructions.includes('AGENTS.md'), true);
    assert.equal(first.body.instructions.includes('Always verify the real output.'), true);
    const second = mock.requests.filter((r) => r.path === '/v1/responses')[1];
    const output = second.body.input.find((item) => item.type === 'function_call_output');
    assert.match(output.output, /TAOIX_TOOL_OK/);
    assert.equal(second.body.input.some((item) => item.type === 'function_call'), true);
    assert.equal(events.some((event) => event.type === 'thread:delta' && event.field === 'content'), true);
    assert.equal(events.some((event) => event.type === 'turn-end' && event.status === 'done'), true);
  } finally {
    await mock.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('denied approval is reported to the model and leaves the activity denied', async () => {
  const mock = await startMockProvider();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  const thread = makeThread(workspace);
  try {
    beginUserTurn(thread, '请运行命令');
    const result = await runAgentTurn({
      thread,
      settings: makeSettings(mock.url, 'responses', 'ask'),
      requestApproval: async () => ({ approved: false }),
    });
    assert.equal(result.status, 'done');
    assert.equal(result.activities[0].status, 'denied');
    const second = mock.requests.filter((r) => r.path === '/v1/responses')[1];
    const output = second.body.input.find((item) => item.type === 'function_call_output');
    assert.match(output.output, /denied/i);
    assert.equal(result.activities[0].info, null);
  } finally {
    await mock.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('write_file creates a file and records it in changedFiles', async () => {
  const mock = await startMockProvider();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  const thread = makeThread(workspace);
  try {
    beginUserTurn(thread, '请写文件');
    const result = await runAgentTurn({
      thread,
      settings: makeSettings(mock.url, 'responses', 'auto'),
      requestApproval: async () => {
        throw new Error('auto permission should not ask');
      },
    });
    assert.equal(result.status, 'done');
    assert.equal(result.activities[0].type, 'write_file');
    assert.equal(result.activities[0].status, 'done');
    assert.equal(fs.readFileSync(path.join(workspace, 'mock-output.txt'), 'utf8'), 'hello from Taoix mock\n');
    assert.equal(thread.changedFiles.length, 1);
    assert.equal(thread.changedFiles[0].path, 'mock-output.txt');
    assert.match(result.content, /mock-output\.txt/);
  } finally {
    await mock.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('chat completions wire supports streaming tool calls', async () => {
  const mock = await startMockProvider();
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  const thread = makeThread(workspace);
  try {
    beginUserTurn(thread, '请运行命令测试 chat 接口');
    const result = await runAgentTurn({
      thread,
      settings: makeSettings(mock.url, 'chat', 'auto'),
      requestApproval: async () => ({ approved: true }),
    });
    assert.equal(result.status, 'done');
    assert.match(result.content, /CHAT_TOOL_OK/);
    assert.equal(result.activities[0].type, 'run_command');
    assert.equal(result.activities[0].status, 'done');
    assert.equal(mock.requests.every((r) => r.path === '/v1/chat/completions'), true);
    assert.equal(thread.chatHistory.some((message) => message.role === 'tool'), true);
  } finally {
    await mock.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('provider health check, model listing, and chat streaming still work in isolation', async () => {
  const mock = await startMockProvider();
  try {
    const api = {
      baseUrl: mock.url,
      apiKey: 'sk-test-key',
      model: 'taoix-mock',
      wireApi: 'responses',
    };
    const health = await testConnection(api);
    assert.equal(health.ok, true);
    assert.match(health.text, /Mock connected/);
    const chatHealth = await testConnection({ ...api, wireApi: 'chat' });
    assert.equal(chatHealth.ok, true);
    const models = await fetchModels(api);
    assert.deepEqual(models, ['gpt-6.2-sol', 'mock-chat', 'taoix-mock']);
    let text = '';
    let reasoning = '';
    const streamed = await streamChat({
      baseUrl: mock.url,
      apiKey: api.apiKey,
      model: api.model,
      messages: [{ role: 'user', content: 'hello' }],
      onTextDelta: (delta) => { text += delta; },
      onReasoningDelta: (delta) => { reasoning += delta; },
    });
    assert.equal(text, streamed.content);
    assert.match(text, /Chat Completions/);
    assert.ok(reasoning.length > 0);
  } finally {
    await mock.close();
  }
});

test('system prompt carries workspace, tool rules, custom and project instructions', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  try {
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), 'Project rule: run tests.');
    const prompt = buildSystemPrompt({
      cwd: workspace,
      permission: 'ask',
      settings: makeSettings('http://127.0.0.1:1/v1').settings || makeSettings('http://127.0.0.1:1/v1'),
      model: 'taoix-mock',
      effort: 'low',
    });
    assert.match(prompt, /Project rule: run tests\./);
    assert.match(prompt, /Ask before edits/);
    assert.match(prompt, /Workspace root:/);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('store can persist an agent thread after a turn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-store-'));
  try {
    const store = new TaoixStore(dir);
    const thread = store.createThread();
    thread.messages.push({ id: 'x', role: 'user', content: 'hello' });
    store.saveThreads();
    assert.equal(new TaoixStore(dir).listThreads()[0].messageCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('probe detects a minimal Responses relay and recommends Chat Completions', async () => {
  const mock = await startMockProvider({ relay: true });
  try {
    const api = {
      baseUrl: mock.url,
      apiKey: 'sk-test-key',
      model: 'taoix-mock',
      wireApi: 'responses',
      reasoningEffort: 'medium',
      verbosity: 'low',
    };
    const result = await testConnection(api);
    assert.equal(result.ok, true);
    assert.equal(result.wireApi, 'chat');
    assert.equal(result.recommendedWireApi, 'chat');
    assert.equal(result.requestStyle, 'rich');
    assert.match(result.note, /Responses/);
    const paths = mock.requests.map((request) => request.path);
    assert.equal(paths[0], '/v1/responses');
    assert.ok(paths.includes('/v1/chat/completions'));
  } finally {
    await mock.close();
  }
});

test('agent automatically falls back to Chat Completions when full Responses fields are rejected', async () => {
  const mock = await startMockProvider({ relay: true });
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-agent-'));
  const thread = makeThread(workspace);
  const events = [];
  try {
    beginUserTurn(thread, '请运行命令验证自动回退');
    const result = await runAgentTurn({
      thread,
      settings: makeSettings(mock.url, 'responses', 'auto'),
      emit: (event) => events.push(event),
      requestApproval: async () => ({ approved: true }),
    });
    assert.equal(result.status, 'done');
    assert.match(result.content, /CHAT_TOOL_OK/);
    assert.equal(thread.wireApi, 'chat');
    assert.match(result.notice || '', /Chat Completions/);
    assert.equal(result.activities[0].status, 'done');
    assert.equal(events.some((event) => event.type === 'wire-fallback' && event.to === 'chat'), true);
    const paths = mock.requests.map((request) => request.path);
    assert.equal(paths[0], '/v1/responses');
    assert.ok(paths.filter((item) => item === '/v1/chat/completions').length >= 2);
    assert.equal(paths.includes('/v1/responses'), true);
  } finally {
    await mock.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
