'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TaoixStore } = require('../lib/store.cjs');

const codec = {
  encrypt: (plain) => `test:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (encoded) => Buffer.from(encoded.slice(5), 'base64').toString('utf8'),
};

test('settings encrypt the key at rest and decrypt it on load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-store-'));
  try {
    const store = new TaoixStore(dir, codec);
    store.saveSettingsPatch({
      theme: 'light',
      api: {
        apiKey: 'sk-super-secret',
        baseUrl: 'https://example.test/v1',
        model: 'demo-model',
      },
    });
    const raw = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
    assert.equal(raw.includes('sk-super-secret'), false);
    assert.match(raw, /test:/);
    const loaded = new TaoixStore(dir, codec);
    assert.equal(loaded.getSettings().api.apiKey, 'sk-super-secret');
    assert.equal(loaded.getSettings().api.hasApiKey, true);
    assert.equal(loaded.getSettings().theme, 'light');
    assert.equal(loaded.getSettings().api.baseUrl, 'https://example.test/v1');
    assert.equal('apiKeyEnc' in loaded.getSettings().api, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('thread CRUD persists and produces summaries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taoix-store-'));
  try {
    const store = new TaoixStore(dir);
    const thread = store.createThread({ projectPath: 'C:\\work\\demo' });
    thread.messages.push({ id: 'u1', role: 'user', content: 'hello world' });
    thread.messages.push({ id: 'a1', role: 'assistant', content: 'ready to help' });
    store.updateThread(thread.id, { title: 'Demo thread', pinned: true });
    store.saveThreads();
    const loaded = new TaoixStore(dir);
    const summaries = loaded.listThreads();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].title, 'Demo thread');
    assert.equal(summaries[0].pinned, true);
    assert.equal(summaries[0].preview, 'ready to help');
    assert.equal(summaries[0].projectPath, 'C:\\work\\demo');
    assert.equal(loaded.deleteThread(thread.id), true);
    assert.equal(loaded.listThreads().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
