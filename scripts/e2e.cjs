'use strict';

/**
 * Starts the mock provider and a real Electron window, drives it over the
 * Chrome DevTools Protocol, and writes a screenshot + report into docs/.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startMockProvider } = require('./mock-provider.cjs');
const { TaoixStore } = require('../lib/store.cjs');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, '.e2e-data');
const DOCS = path.join(ROOT, 'docs');
const PORT = 9333;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getTarget() {
  const deadline = Date.now() + 30000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'));
      if (page) return page;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`Electron DevTools target did not appear: ${lastError?.message || ''}`);
}

async function connectCdp(webSocketDebuggerUrl) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const consoleEvents = [];
  const exceptions = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const handler = pending.get(message.id);
      pending.delete(message.id);
      if (!handler) return;
      if (message.error) handler.reject(new Error(message.error.message));
      else handler.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      consoleEvents.push({
        type: message.params.type,
        text: message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '),
      });
    }
    if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `Evaluation failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`
      );
    }
    return result.result.value;
  };
  return { socket, send, evaluate, consoleEvents, exceptions };
}

async function waitFor(cdp, expression, timeout = 20000, label = expression) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await cdp.evaluate(expression);
    if (value) return value;
    await sleep(160);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  const mock = await startMockProvider();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(DOCS, { recursive: true });

  const packagedExe = process.env.TAOIX_E2E_EXE || null;
  const electron = packagedExe || require('electron');
  const env = {
    ...process.env,
    TAOIX_DATA_DIR: DATA_DIR,
    TAOIX_USER_DATA: path.join(DATA_DIR, 'chromium'),
    TAOIX_DEBUG_PORT: String(PORT),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, packagedExe ? ['--no-sandbox'] : ['--no-sandbox', ROOT], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let mainOutput = '';
  child.stdout.on('data', (chunk) => { mainOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { mainOutput += chunk.toString(); });

  const report = {
    startedAt: new Date().toISOString(),
    checks: {},
    requests: [],
    consoleEvents: [],
    exceptions: [],
  };
  let cdp;
  try {
    const target = await getTarget();
    cdp = await connectCdp(target.webSocketDebuggerUrl);
    await waitFor(cdp, `document.readyState === 'complete' && !!window.taoix`, 20000, 'app boot');
    await waitFor(cdp, `!!document.querySelector('#new-thread-btn')`, 5000, 'static UI');
    await sleep(400);

    report.checks.booted = true;
    report.checks.title = await cdp.evaluate('document.title');
    await waitFor(
      cdp,
      `!document.querySelector('#welcome-screen').classList.contains('hidden') && !!document.querySelector('#welcome-key')`,
      5000,
      'welcome screen'
    );
    report.checks.welcomeVisibleOnFirstRun = true;
    // Connect an API key through the same welcome form a user sees.
    await cdp.evaluate(`(() => {
      const set = (id, value) => {
        const el = document.getElementById(id);
        const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set('welcome-key', 'sk-e2e-key');
      set('welcome-base', ${JSON.stringify(mock.url)});
      set('welcome-model', 'taoix-mock');
      set('welcome-wire', 'responses');
      document.querySelector('#welcome-connect').click();
    })()`);
    await waitFor(
      cdp,
      `document.querySelector('#welcome-screen').classList.contains('hidden')`,
      20000,
      'welcome API key connect'
    );
    await sleep(250);
    report.checks.apiKeyConnectedViaWelcome = true;
    report.checks.welcomeHiddenAfterConnect = true;
    report.checks.availableModelsPersisted = await cdp.evaluate(
      `window.taoix.getSettings().then((settings) => settings.availableModels || [])`
    );
    await cdp.evaluate(`document.querySelector('#model-chip').click()`);
    report.checks.modelPickerIds = await cdp.evaluate(
      `Array.from(document.querySelectorAll('[data-model-pick]')).map((el) => el.dataset.modelPick)`
    );
    report.checks.modelPickerHasNoUnverifiedPresets =
      !report.checks.modelPickerIds.includes('gpt-6.3-astra') &&
      report.checks.modelPickerIds.includes('taoix-mock') &&
      report.checks.modelPickerIds.length <= 4;
    await cdp.evaluate(
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
    );
    report.checks.initialLayout = await cdp.evaluate(`(() => {
      const side = document.querySelector('#sidebar').getBoundingClientRect();
      const main = document.querySelector('#main').getBoundingClientRect();
      return {
        width: innerWidth, height: innerHeight,
        sidebarWidth: Math.round(side.width), mainWidth: Math.round(main.width),
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        emptyVisible: !document.querySelector('#empty-state').classList.contains('hidden'),
        theme: document.documentElement.dataset.theme,
        accountStatus: document.querySelector('#account-status').textContent,
      };
    })()`);
    await cdp.send('Page.captureScreenshot', { format: 'png' }).then((result) => {
      fs.writeFileSync(path.join(DOCS, 'screenshot-empty.png'), Buffer.from(result.data, 'base64'));
    });

    // Send a prompt that makes the mock model call run_command, then approve it.
    await cdp.evaluate(`(() => {
      const input = document.querySelector('#composer-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, '请运行一条命令，确认工具调用正常');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#send-btn').click();
    })()`);

    await waitFor(cdp, `!!document.querySelector('[data-approve-id]')`, 20000, 'approval card');
    report.checks.approvalCardShown = true;
    await cdp.evaluate(`document.querySelector('[data-approve-id]').click()`);
    await waitFor(
      cdp,
      `Array.from(document.querySelectorAll('.message.assistant .md-body')).some(el => el.textContent.includes('TAOIX_TOOL_OK'))`,
      25000,
      'final assistant answer'
    );
    await waitFor(
      cdp,
      `document.querySelector('.thread-row .thread-title')?.textContent.includes('请运行一条命令')`,
      10000,
      'sidebar thread'
    );
    report.checks.toolApprovedAndCompleted = true;
    report.checks.messages = await cdp.evaluate(`Array.from(document.querySelectorAll('.message')).map(el => ({
      role: el.classList.contains('user') ? 'user' : 'assistant',
      text: el.innerText.slice(0, 300),
    }))`);
    report.checks.activityStatus = await cdp.evaluate(`document.querySelector('.activity')?.dataset.status || null`);
    report.checks.conversation = await cdp.evaluate(`document.querySelector('#messages').innerText`);
    report.checks.threadTitle = await cdp.evaluate(`document.querySelector('#topbar-title').textContent`);
    report.checks.modelChip = await cdp.evaluate(`document.querySelector('#model-chip-label')?.textContent`);
    report.checks.permissionChip = await cdp.evaluate(`document.querySelector('#permission-chip-label')?.textContent`);

    // Open the right workbench, then its Files tab.
    await cdp.evaluate(`document.querySelector('#workbench-toggle').click()`);
    await waitFor(cdp, `!document.querySelector('#workbench').classList.contains('hidden')`, 4000, 'workbench');
    await cdp.evaluate(`document.querySelector('[data-wb-tab="files"]').click()`);
    await waitFor(cdp, `!!document.querySelector('.file-row')`, 8000, 'workspace files');
    report.checks.workbenchOpen = true;
    report.checks.fileRows = await cdp.evaluate(`document.querySelectorAll('.file-row').length`);

    // Open settings to make sure the API key form renders.
    await cdp.evaluate(`document.querySelector('#settings-btn').click()`);
    await waitFor(cdp, `!!document.querySelector('.settings-modal')`, 4000, 'settings modal');
    await cdp.evaluate(`document.querySelector('[data-settings-tab="api"]').click()`);
    await waitFor(cdp, `!!document.querySelector('[data-api-field="apiKey"]')`, 4000, 'API form');
    report.checks.settingsOpen = true;
    report.checks.apiKeyFieldPresent = true;
    report.checks.apiKeyNotLeakedToTitle = !(await cdp.evaluate('document.title')).includes('sk-e2e');
    await cdp.evaluate(`document.querySelector('[data-settings-close]').click()`);

    await sleep(300);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(DOCS, 'screenshot-thread.png'), Buffer.from(shot.data, 'base64'));
    report.checks.screenshotWritten = true;
    report.checks.finalLayout = await cdp.evaluate(`({
      width: innerWidth, height: innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      bodyTextLength: document.body.innerText.length,
      visibleWorkbench: !document.querySelector('#workbench').classList.contains('hidden'),
    })`);
    report.consoleEvents = cdp.consoleEvents;
    report.exceptions = cdp.exceptions;
    report.requests = mock.requests.map((request) => ({
      method: request.method,
      path: request.path,
      authorization: request.headers.authorization,
      model: request.body?.model || null,
      stream: request.body?.stream ?? null,
    }));
    fs.writeFileSync(path.join(DOCS, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report.checks, null, 2));
    // The app exits as a result of this IPC call, so its reply may never
    // arrive before the target closes. Never await it indefinitely.
    await Promise.race([
      cdp.evaluate(`window.taoix.quit()`).catch(() => {}),
      sleep(1200),
    ]);
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(4000)]);
  } catch (error) {
    report.error = error.message;
    report.consoleEvents = cdp?.consoleEvents || [];
    report.exceptions = cdp?.exceptions || [];
    report.mainOutput = mainOutput.slice(-5000);
    fs.writeFileSync(path.join(DOCS, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.error('E2E FAILED:', error);
    console.error('console:', report.consoleEvents);
    console.error('exceptions:', report.exceptions);
    console.error('main:', report.mainOutput);
    try {
      if (cdp) {
        await Promise.race([
          cdp.evaluate('window.taoix.quit()').catch(() => {}),
          sleep(1000),
        ]);
      }
    } catch {
      /* ignore */
    }
    await sleep(500);
    try {
      if (!child.killed) child.kill();
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  } finally {
    await mock.close();
    try {
      cdp?.socket.close();
    } catch {
      /* ignore */
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  // The test is done writing its report; do not let an idle CDP/socket handle
  // keep the test process alive.
  setTimeout(() => process.exit(process.exitCode || 0), 100);
});
