'use strict';

/**
 * One-off verification against the user's real configured relay.
 * It opens Taoix, sends a short message in the existing thread, waits for the
 * automatic Responses -> Chat fallback, writes docs/live-fix-report.json, then
 * relaunches the app without a debug port and leaves it open for the user.
 *
 * No key material is written into the report.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'release', 'Taoix Desktop-win32-x64', 'Taoix Desktop.exe');
const USER_DATA = path.join(process.env.APPDATA, 'Taoix Desktop');
const DOCS = path.join(ROOT, 'docs');
const PORT = 9345;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getTarget() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'));
      if (page) return page;
    } catch {
      /* still booting */
    }
    await sleep(250);
  }
  throw new Error('Taoix DevTools target did not appear');
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const handler = pending.get(message.id);
    pending.delete(message.id);
    if (!handler) return;
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };
  return { socket, send, evaluate };
}

async function waitFor(evaluate, expression, timeout, label) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await evaluate(expression);
    if (value) return value;
    await sleep(180);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function launch(extraEnv = {}, detached = false) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.TAOIX_DATA_DIR;
  delete env.TAOIX_USER_DATA;
  const child = spawn(EXE, ['--no-sandbox'], {
    cwd: path.dirname(EXE),
    env,
    stdio: detached ? 'ignore' : ['ignore', 'pipe', 'pipe'],
    detached,
  });
  if (detached) child.unref();
  return child;
}

async function main() {
  fs.mkdirSync(DOCS, { recursive: true });
  const settingsBefore = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'settings.json'), 'utf8'));
  const threadsBefore = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'threads.json'), 'utf8'));
  const report = {
    startedAt: new Date().toISOString(),
    userDataDir: USER_DATA,
    before: {
      wireApi: settingsBefore.api?.wireApi,
      model: settingsBefore.api?.model,
      baseUrl: settingsBefore.api?.baseUrl,
      threadCount: threadsBefore.length,
      threadTitles: threadsBefore.map((thread) => thread.title),
    },
  };
  const child = launch({ TAOIX_DEBUG_PORT: String(PORT) });
  child.stderr.on('data', () => {});
  child.stdout.on('data', () => {});
  let cdp;
  try {
    const target = await getTarget();
    cdp = await connectCdp(target.webSocketDebuggerUrl);
    await waitFor(cdp.evaluate, `document.readyState === 'complete' && !!window.taoix`, 20000, 'app boot');
    await waitFor(
      cdp.evaluate,
      `document.querySelector('#welcome-screen').classList.contains('hidden')`,
      10000,
      'welcome already seen'
    );
    // The last active thread is remembered in localStorage. Open the first
    // thread if the user closed the app on a blank draft.
    if (await cdp.evaluate(`!document.querySelector('.message.user')`)) {
      const hasThread = await cdp.evaluate(`!!document.querySelector('.thread-row')`);
      if (hasThread) {
        await cdp.evaluate(`document.querySelector('.thread-row').click()`);
        await sleep(500);
      }
    }
    report.before.uiMessages = await cdp.evaluate(`document.querySelectorAll('.message').length`);
    report.before.lastError = await cdp.evaluate(
      `document.querySelector('.message.assistant:last-of-type .message-error')?.innerText || ''`
    );
    const beforeAssistants = await cdp.evaluate(`document.querySelectorAll('.message.assistant').length`);

    await cdp.evaluate(`(() => {
      const input = document.querySelector('#composer-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, '你好，现在可以正常回复了吗？');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#send-btn').click();
    })()`);

    await waitFor(
      cdp.evaluate,
      `document.querySelectorAll('.message.assistant').length > ${beforeAssistants}`,
      15000,
      'new assistant message'
    );
    await waitFor(
      cdp.evaluate,
      `(() => {
        const nodes = document.querySelectorAll('.message.assistant');
        const last = nodes[nodes.length - 1];
        return last && !last.classList.contains('streaming') &&
          (last.querySelector('.md-body')?.innerText.trim() || last.querySelector('.message-error'));
      })()`,
      90000,
      'live model reply'
    );
    await sleep(400);
    report.afterUi = await cdp.evaluate(`(() => {
      const nodes = document.querySelectorAll('.message.assistant');
      const last = nodes[nodes.length - 1];
      return {
        assistantCount: nodes.length,
        lastText: last.innerText.slice(0, 2000),
        lastNotice: last.querySelector('.message-notice')?.innerText || '',
        lastError: last.querySelector('.message-error')?.innerText || '',
        streaming: last.classList.contains('streaming'),
        modelChip: document.querySelector('#model-chip-label')?.textContent || '',
        topbarSub: document.querySelector('#topbar-sub')?.textContent || '',
      };
    })()`);
    // Give the main process a moment to persist the fallback discovery.
    await sleep(800);
    const settingsAfter = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'settings.json'), 'utf8'));
    const threadsAfter = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'threads.json'), 'utf8'));
    report.after = {
      wireApi: settingsAfter.api?.wireApi,
      activeThreadWireApi: threadsAfter[0]?.wireApi || null,
      activeThreadTitle: threadsAfter[0]?.title || null,
      assistantMessageStatus: threadsAfter[0]?.messages?.at(-1)?.status || null,
    };
    report.success =
      report.after.wireApi === 'chat' &&
      Boolean(report.afterUi.lastText) &&
      !report.afterUi.lastError;
    fs.writeFileSync(path.join(DOCS, 'live-fix-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await Promise.race([cdp.evaluate(`window.taoix.quit()`).catch(() => {}), sleep(1200)]);
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(4000)]);
  } catch (error) {
    report.error = error.message;
    report.afterUi = report.afterUi || null;
    fs.writeFileSync(path.join(DOCS, 'live-fix-report.json'), JSON.stringify(report, null, 2));
    console.error(JSON.stringify(report, null, 2));
    try {
      if (cdp) await Promise.race([cdp.evaluate(`window.taoix.quit()`).catch(() => {}), sleep(1000)]);
    } catch {
      /* ignore */
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  } finally {
    try {
      cdp?.socket.close();
    } catch {
      /* ignore */
    }
  }
  await sleep(300);
  // Leave the normal app open for the user, without the debug port.
  launch({}, true);
  console.log('Relaunched Taoix Desktop for the user.');
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
