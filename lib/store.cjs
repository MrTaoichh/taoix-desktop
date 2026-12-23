'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_API = {
  providerLabel: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  wireApi: 'responses',
  model: 'gpt-6.2-sol',
  reasoningEffort: 'medium',
  verbosity: 'low',
  apiKeyEnc: '',
  apiKeyPlain: '',
};

const DEFAULT_SETTINGS = {
  theme: 'dark',
  defaultPermission: 'ask',
  customInstructions: '',
  welcomeSeen: false,
  availableModels: [],
  api: { ...DEFAULT_API },
};

const DEFAULT_THREAD_TITLE = '新线程';

function decodeFallback(value) {
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

class TaoixStore {
  constructor(dataDir, codec = null) {
    this.dataDir = dataDir;
    this.codec = codec;
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.threadsFile = path.join(dataDir, 'threads.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this._load();
  }

  _load() {
    this.settings = { ...DEFAULT_SETTINGS, api: { ...DEFAULT_API } };
    try {
      const saved = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
      this.settings = {
        ...this.settings,
        ...saved,
        api: { ...this.settings.api, ...(saved.api || {}) },
      };
    } catch {
      /* first run */
    }

    try {
      const savedThreads = JSON.parse(fs.readFileSync(this.threadsFile, 'utf8'));
      this.threads = Array.isArray(savedThreads) ? savedThreads : [];
    } catch {
      this.threads = [];
    }

    let changed = false;
    for (const thread of this.threads) {
      if (thread.status === 'running') {
        thread.status = 'idle';
        changed = true;
      }
      if (!Array.isArray(thread.messages)) thread.messages = [];
      if (!Array.isArray(thread.apiHistory)) thread.apiHistory = [];
      if (!Array.isArray(thread.chatHistory)) thread.chatHistory = [];
      if (typeof thread.pinned !== 'boolean') thread.pinned = false;
      if (typeof thread.archived !== 'boolean') thread.archived = false;
      if (thread.wireApi == null) thread.wireApi = null;
    }
    if (changed) this.saveThreads();
  }

  _writeJson(file, value) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  saveSettings() {
    this._writeJson(this.settingsFile, this.settings);
  }

  saveThreads() {
    this._writeJson(this.threadsFile, this.threads);
  }

  apiKey() {
    const api = this.settings.api;
    if (api.apiKeyEnc) {
      if (this.codec && this.codec.decrypt) {
        try {
          const plain = this.codec.decrypt(api.apiKeyEnc);
          if (plain) return plain;
        } catch {
          /* fall back to legacy plain value */
        }
      }
      return decodeFallback(api.apiKeyEnc);
    }
    return api.apiKeyPlain || '';
  }

  getSettings() {
    const api = { ...this.settings.api, apiKey: this.apiKey() };
    delete api.apiKeyEnc;
    delete api.apiKeyPlain;
    return {
      ...this.settings,
      api: {
        ...api,
        hasApiKey: Boolean(api.apiKey),
      },
    };
  }

  /**
   * Accepts a full settings object or a partial patch. The apiKey field is
   * converted to encrypted-at-rest storage when a codec is available.
   */
  saveSettingsPatch(patch = {}) {
    const next = { ...this.settings };
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'api') continue;
      next[key] = value;
    }
    next.api = { ...this.settings.api, ...(patch.api || {}) };
    if (patch.api && Object.prototype.hasOwnProperty.call(patch.api, 'apiKey')) {
      const key = String(patch.api.apiKey || '');
      delete next.api.apiKey;
      delete next.api.hasApiKey;
      next.api.apiKeyPlain = '';
      if (key && this.codec && this.codec.encrypt) {
        next.api.apiKeyEnc = this.codec.encrypt(key);
      } else {
        next.api.apiKeyEnc = '';
        next.api.apiKeyPlain = key;
      }
    }
    delete next.api.hasApiKey;
    this.settings = next;
    this.saveSettings();
    return this.getSettings();
  }

  listThreads() {
    return this.threads
      .slice()
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      })
      .map((thread) => this.summarize(thread));
  }

  summarize(thread) {
    const lastText = [...(thread.messages || [])]
      .reverse()
      .find((message) => message.role === 'assistant' && message.content && message.content.trim())
      ?.content || [...(thread.messages || [])]
      .reverse()
      .find((message) => message.role === 'user' && message.content)
      ?.content || '';
    return {
      id: thread.id,
      title: thread.title || DEFAULT_THREAD_TITLE,
      createdAt: thread.createdAt || 0,
      updatedAt: thread.updatedAt || 0,
      projectPath: thread.projectPath || null,
      pinned: Boolean(thread.pinned),
      archived: Boolean(thread.archived),
      status: thread.status || 'idle',
      preview: lastText.replace(/\s+/g, ' ').trim().slice(0, 120),
      model: thread.model || null,
      reasoningEffort: thread.reasoningEffort || null,
      permission: thread.permission || null,
      changedFiles: Array.isArray(thread.changedFiles) ? thread.changedFiles.length : 0,
      messageCount: (thread.messages || []).length,
    };
  }

  createThread({ projectPath = null, title = DEFAULT_THREAD_TITLE } = {}) {
    const now = Date.now();
    const thread = {
      id: crypto.randomUUID(),
      title,
      createdAt: now,
      updatedAt: now,
      projectPath: projectPath || null,
      pinned: false,
      archived: false,
      status: 'idle',
      model: null,
      reasoningEffort: null,
      permission: null,
      wireApi: null,
      messages: [],
      apiHistory: [],
      chatHistory: [],
      changedFiles: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    };
    this.threads.push(thread);
    this.saveThreads();
    return thread;
  }

  getThread(id) {
    return this.threads.find((thread) => thread.id === id) || null;
  }

  deleteThread(id) {
    const index = this.threads.findIndex((thread) => thread.id === id);
    if (index < 0) return false;
    this.threads.splice(index, 1);
    this.saveThreads();
    return true;
  }

  updateThread(id, patch = {}) {
    const thread = this.getThread(id);
    if (!thread) return null;
    for (const key of [
      'title',
      'projectPath',
      'pinned',
      'archived',
      'model',
      'reasoningEffort',
      'permission',
      'status',
    ]) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        thread[key] = patch[key];
      }
    }
    thread.updatedAt = Date.now();
    this.saveThreads();
    return thread;
  }
}

function deriveTitle(text) {
  const compact = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return DEFAULT_THREAD_TITLE;
  return compact.length > 56 ? `${compact.slice(0, 55)}…` : compact;
}

module.exports = {
  TaoixStore,
  DEFAULT_SETTINGS,
  DEFAULT_API,
  DEFAULT_THREAD_TITLE,
  deriveTitle,
};
