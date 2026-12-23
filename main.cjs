'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  safeStorage,
  shell,
  nativeTheme,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { TaoixStore } = require('./lib/store.cjs');
const { beginUserTurn, runAgentTurn } = require('./lib/agent.cjs');
const { testConnection, fetchModels } = require('./lib/provider.cjs');
const { MODELS } = require('./lib/models.cjs');
const { executeTool, resolveInside } = require('./lib/tools.cjs');

const APP_NAME = 'Taoix Desktop';
app.setName(APP_NAME);
// Helps on elevated Windows sessions where the default sandbox cannot start.
// The launcher also passes --no-sandbox explicitly.
app.commandLine.appendSwitch('no-sandbox');
if (process.env.TAOIX_USER_DATA) {
  // Tests pass an isolated Chromium profile so localStorage/singletons do not
  // leak between runs.
  app.setPath('userData', process.env.TAOIX_USER_DATA);
}
if (process.env.TAOIX_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.TAOIX_DEBUG_PORT));
}

let mainWindow = null;
let store = null;
let dataDir = '';
let saveTimer = null;
const running = new Map();
const pendingApprovals = new Map();

function isLocalBaseUrl(baseUrl) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
    String(baseUrl || '').trim()
  );
}

function createCodec() {
  return {
    encrypt(plain) {
      try {
        if (safeStorage.isEncryptionAvailable()) {
          return `enc:${safeStorage.encryptString(plain).toString('base64')}`;
        }
      } catch {
        /* Fall back to clearly-marked base64 when the OS keyring is unavailable. */
      }
      return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
    },
    decrypt(encoded) {
      if (encoded.startsWith('enc:')) {
        return safeStorage.decryptString(Buffer.from(encoded.slice(4), 'base64'));
      }
      if (encoded.startsWith('b64:')) {
        return Buffer.from(encoded.slice(4), 'base64').toString('utf8');
      }
      return Buffer.from(encoded, 'base64').toString('utf8');
    },
  };
}

function send(event) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('taoix:event', event);
  }
}

function scheduleThreadSave(delay = 350) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (store) store.saveThreads();
  }, delay);
}

function flushThreadSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (store) store.saveThreads();
}

function emitFromAgent(event) {
  if (event.type === 'wire-fallback') {
    const thread = store.getThread(event.threadId);
    if (thread && thread.wireApi !== 'chat') {
      thread.wireApi = 'chat';
      store.saveThreads();
    }
    // Persist the discovery for future threads as well. The next settings
    // open will show "Chat Completions" selected instead of the broken route.
    if (store.settings.api.wireApi === 'responses' && event.to === 'chat') {
      store.saveSettingsPatch({ api: { wireApi: 'chat' } });
      send({ type: 'settings:changed', settings: store.getSettings() });
    }
  }
  if (event.type === 'thread:update' || event.type === 'turn-end') {
    scheduleThreadSave(250);
  } else if (event.type === 'thread:delta') {
    scheduleThreadSave(1500);
  }
  send(event);
}

function broadcastThread(thread) {
  scheduleThreadSave(50);
  send({ type: 'thread:update', thread });
}

function getThreadOrThrow(threadId) {
  const thread = store.getThread(threadId);
  if (!thread) throw new Error('Thread not found');
  return thread;
}

function createWindow() {
  const saved = store.settings.windowBounds || {};
  const bounds = {
    width: Math.max(1040, Number(saved.width) || 1440),
    height: Math.max(680, Number(saved.height) || 920),
    ...(Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? { x: saved.x, y: saved.y }
      : {}),
  };
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#181818',
    title: APP_NAME,
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  mainWindow.on('maximize', () => send({ type: 'window:state', maximized: true }));
  mainWindow.on('unmaximize', () => send({ type: 'window:state', maximized: false }));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  mainWindow.on('close', () => {
    try {
      if (!mainWindow.isMaximized()) {
        store.settings.windowBounds = mainWindow.getBounds();
        store.saveSettings();
      }
    } catch {
      /* ignore */
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function installMenu() {
  const template = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  ipcMain.handle('app:bootstrap', () => ({
    settings: store.getSettings(),
    threads: store.listThreads(),
    modelSuggestions: MODELS,
    version: app.getVersion(),
    dataDir,
    platform: process.platform,
    homeDir: os.homedir(),
    maxMemoryMb: Math.round(process.getSystemMemoryInfo().total / 1024),
  }));

  ipcMain.handle('settings:save', (_event, patch) => {
    const next = store.saveSettingsPatch(patch || {});
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'theme')) {
      nativeTheme.themeSource = ['dark', 'light'].includes(patch.theme) ? patch.theme : 'system';
    }
    return next;
  });
  ipcMain.handle('settings:get', () => store.getSettings());

  ipcMain.handle('api:test', async (_event, draft) => {
    const stored = store.getSettings().api;
    const api = {
      ...stored,
      ...(draft || {}),
      apiKey:
        draft && Object.prototype.hasOwnProperty.call(draft, 'apiKey')
          ? draft.apiKey
          : stored.apiKey,
    };
    let availableModels = [];
    try {
      try {
        const result = await testConnection(api);
        try {
          availableModels = await fetchModels(api);
        } catch {
          /* A connection can still work when /models is not implemented. */
        }
        return { ok: true, ...result, availableModels };
      } catch (firstError) {
        // If the typed model is not in this provider's /models catalog, try
        // the first actually listed model once instead of leaving the user
        // staring at an opaque 400/404.
        try {
          availableModels = await fetchModels(api);
        } catch {
          availableModels = [];
        }
        if (availableModels.length && !availableModels.includes(api.model)) {
          const fallbackModel = availableModels[0];
          try {
            const retried = await testConnection({ ...api, model: fallbackModel });
            return {
              ok: true,
              ...retried,
              availableModels,
              recommendedModel: fallbackModel,
              note:
                `模型 "${api.model}" 不在服务返回的模型列表中，已试用并改用 "${fallbackModel}"。` +
                (retried.note ? ` ${retried.note}` : ''),
            };
          } catch (retryError) {
            return {
              ok: false,
              error: retryError?.message || String(retryError),
              availableModels,
            };
          }
        }
        return {
          ok: false,
          error: firstError?.message || String(firstError),
          availableModels,
        };
      }
    } catch (error) {
      return { ok: false, error: error?.message || String(error), availableModels };
    }
  });

  ipcMain.handle('api:fetchModels', async (_event, draft) => {
    const stored = store.getSettings().api;
    const api = {
      ...stored,
      ...(draft || {}),
      apiKey:
        draft && Object.prototype.hasOwnProperty.call(draft, 'apiKey')
          ? draft.apiKey
          : stored.apiKey,
    };
    try {
      return { ok: true, models: await fetchModels(api) };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle('threads:list', () => store.listThreads());
  ipcMain.handle('threads:create', (_event, input = {}) => {
    const thread = store.createThread({
      projectPath: input.projectPath || null,
    });
    return thread;
  });
  ipcMain.handle('threads:get', (_event, id) => store.getThread(id));
  ipcMain.handle('threads:update', (_event, { id, patch }) => {
    const thread = store.updateThread(id, patch || {});
    if (!thread) return null;
    broadcastThread(thread);
    return thread;
  });
  ipcMain.handle('threads:delete', (_event, id) => {
    const thread = store.getThread(id);
    if (!thread) return false;
    const active = running.get(id);
    if (active) active.controller.abort();
    for (const [requestId, pending] of pendingApprovals) {
      if (pending.threadId === id) {
        pendingApprovals.delete(requestId);
        pending.resolve({ approved: false, aborted: true });
      }
    }
    store.deleteThread(id);
    send({ type: 'threads:deleted', threadId: id });
    return true;
  });

  ipcMain.handle('dialog:chooseDirectory', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择工作区文件夹',
      buttonLabel: '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('dialog:chooseFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '添加附件',
      buttonLabel: '添加',
      properties: ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('chat:send', (_event, { threadId, text }) => {
    const thread = getThreadOrThrow(threadId);
    if (running.has(threadId)) return { ok: false, code: 'BUSY' };
    const content = String(text || '').trim();
    if (!content) return { ok: false, code: 'EMPTY' };
    const settings = store.getSettings();
    if (!settings.api.apiKey && !isLocalBaseUrl(settings.api.baseUrl)) {
      return {
        ok: false,
        code: 'NO_API_KEY',
        message: '请先在设置里填写 API Key。',
      };
    }

    beginUserTurn(thread, content);
    store.saveThreads();
    broadcastThread(thread);

    const controller = new AbortController();
    const requestApproval = (payload, signal) =>
      new Promise((resolve) => {
        const pending = {
          threadId: payload.threadId,
          resolve,
          signal,
        };
        pendingApprovals.set(payload.requestId, pending);
        send({ type: 'approval:request', ...payload });
        const onAbort = () => {
          if (pendingApprovals.get(payload.requestId) === pending) {
            pendingApprovals.delete(payload.requestId);
            resolve({ approved: false, aborted: true });
          }
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });

    const entry = { controller, promise: null };
    running.set(threadId, entry);
    entry.promise = runAgentTurn({
      thread,
      settings,
      emit: emitFromAgent,
      requestApproval,
      signal: controller.signal,
    })
      .catch((error) => {
        console.error('Agent turn failed before it could report an error:', error);
        thread.status = 'idle';
        send({ type: 'thread:update', thread });
      })
      .finally(() => {
        if (running.get(threadId) === entry) running.delete(threadId);
        flushThreadSave();
      });
    return { ok: true };
  });

  ipcMain.handle('chat:stop', (_event, threadId) => {
    const entry = running.get(threadId);
    if (!entry) return false;
    entry.controller.abort();
    for (const [requestId, pending] of pendingApprovals) {
      if (pending.threadId === threadId) {
        pendingApprovals.delete(requestId);
        pending.resolve({ approved: false, aborted: true });
      }
    }
    return true;
  });

  ipcMain.handle('approval:respond', (_event, { requestId, approved }) => {
    const pending = pendingApprovals.get(requestId);
    if (!pending) return false;
    pendingApprovals.delete(requestId);
    pending.resolve({ approved: Boolean(approved) });
    return true;
  });

  ipcMain.handle('workspace:gitInfo', async (_event, threadId) => {
    const thread = store.getThread(threadId);
    if (!thread) return null;
    const cwd = thread.projectPath || os.homedir();
    return getGitInfo(cwd);
  });

  ipcMain.handle('workspace:files', async (_event, threadId) => {
    const thread = getThreadOrThrow(threadId);
    const cwd = thread.projectPath || os.homedir();
    try {
      const result = await executeTool('list_files', { max_depth: 4 }, { cwd });
      const files = String(result.output || '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('(') && !line.startsWith('…'));
      return { ok: true, cwd, files, truncated: /truncated/.test(result.output) };
    } catch (error) {
      return { ok: false, cwd, files: [], error: error.message };
    }
  });

  ipcMain.handle('workspace:readFile', async (_event, { threadId, filePath }) => {
    const thread = getThreadOrThrow(threadId);
    const cwd = thread.projectPath || os.homedir();
    try {
      const result = await executeTool('read_file', { path: filePath }, { cwd });
      return { ok: true, output: result.output, info: result.info || null };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('workspace:openPath', async (_event, { threadId, filePath }) => {
    const thread = getThreadOrThrow(threadId);
    const cwd = thread.projectPath || os.homedir();
    try {
      const target = resolveInside(cwd, filePath);
      const error = await shell.openPath(target);
      return { ok: !error, error };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('system:openExternal', async (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:isMaximized', () => Boolean(mainWindow?.isMaximized()));
  ipcMain.handle('app:openDataDir', async () => {
    const error = await shell.openPath(dataDir);
    return { ok: !error, error };
  });
  ipcMain.handle('app:quit', () => app.quit());
}

function getGitInfo(cwd) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd, timeout: 4_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const branch = String(stdout || '').trim();
        execFile(
          'git',
          ['status', '--porcelain'],
          { cwd, timeout: 4_000, windowsHide: true },
          (statusError, statusStdout) => {
            const lines = String(statusStdout || '')
              .split(/\r?\n/)
              .filter(Boolean);
            resolve({
              branch: branch || 'HEAD',
              dirty: statusError ? 0 : lines.length,
              isRepo: true,
            });
          }
        );
      }
    );
  });
}

async function start() {
  app.setAppUserModelId('com.taoix.desktop');
  dataDir = process.env.TAOIX_DATA_DIR || app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });
  store = new TaoixStore(dataDir, createCodec());
  nativeTheme.themeSource = ['dark', 'light'].includes(store.settings.theme)
    ? store.settings.theme
    : 'system';
  installMenu();
  registerIpc();
  createWindow();
}

const hasLock =
  Boolean(process.env.TAOIX_DATA_DIR) || app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(start);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && store) createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    for (const entry of running.values()) {
      try {
        entry.controller.abort();
      } catch {
        /* ignore */
      }
    }
    try {
      flushThreadSave();
      store?.saveSettings();
    } catch {
      /* ignore */
    }
  });
}

process.on('uncaughtException', (error) => {
  console.error('Taoix main uncaught exception:', error);
});
process.on('unhandledRejection', (error) => {
  console.error('Taoix main unhandled rejection:', error);
});
