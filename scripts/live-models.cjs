'use strict';

/** Verify the picker is populated only from the real provider's /models. */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'release', 'Taoix Desktop-win32-x64', 'Taoix Desktop.exe');
const USER_DATA = path.join(process.env.APPDATA, 'Taoix Desktop');
const DOCS = path.join(ROOT, 'docs');
const PORT = 9346;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getTarget() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'));
      if (page) return page;
    } catch {
      /* booting */
    }
    await sleep(250);
  }
  throw new Error('DevTools target did not appear');
}

async function connect(url) {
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
  return { socket, evaluate };
}

function launch(extraEnv = {}, detached = false) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.TAOIX_DATA_DIR;
  delete env.TAOIX_USER_DATA;
  const child = spawn(EXE, ['--no-sandbox'], {
    cwd: path.dirname(EXE),
    env,
    stdio: detached ? 'ignore' : ['ignore', 'ignore', 'ignore'],
    detached,
  });
  if (detached) child.unref();
  return child;
}

async function main() {
  const beforeSettings = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'settings.json'), 'utf8'));
  const report = {
    startedAt: new Date().toISOString(),
    beforeAvailableModels: beforeSettings.availableModels || [],
    currentModel: beforeSettings.api?.model,
    baseUrl: beforeSettings.api?.baseUrl,
  };
  const child = launch({ TAOIX_DEBUG_PORT: String(PORT) });
  let cdp;
  try {
    cdp = await connect((await getTarget()).webSocketDebuggerUrl);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const saved = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'settings.json'), 'utf8'));
      if (Array.isArray(saved.availableModels) && saved.availableModels.length) break;
      await sleep(300);
    }
    await sleep(400);
    const afterSettings = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'settings.json'), 'utf8'));
    report.afterAvailableModels = afterSettings.availableModels || [];
    report.availableModelsPersisted = report.afterAvailableModels.length > 0;
    await cdp.evaluate(`document.querySelector('#model-chip').click()`);
    report.pickerModels = await cdp.evaluate(
      `Array.from(document.querySelectorAll('[data-model-pick]')).map((el) => el.dataset.modelPick)`
    );
    report.pickerMatchesProviderList =
      JSON.stringify(report.pickerModels.slice().sort()) ===
      JSON.stringify(report.afterAvailableModels.slice().sort());
    report.unverifiedPresetStillOffered = report.pickerModels.includes('gpt-6.3-astra');
    report.currentModelStillAvailable = report.afterAvailableModels.includes(beforeSettings.api?.model);
    report.success = report.availableModelsPersisted && report.pickerMatchesProviderList && !report.unverifiedPresetStillOffered;
    fs.writeFileSync(path.join(DOCS, 'live-models-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await cdp.evaluate(
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
    );
    await Promise.race([cdp.evaluate(`window.taoix.quit()`).catch(() => {}), sleep(1000)]);
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(4000)]);
  } catch (error) {
    report.error = error.message;
    fs.writeFileSync(path.join(DOCS, 'live-models-report.json'), JSON.stringify(report, null, 2));
    console.error(error);
    try {
      if (cdp) await Promise.race([cdp.evaluate(`window.taoix.quit()`).catch(() => {}), sleep(800)]);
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
  launch({}, true);
  console.log('Relaunched Taoix Desktop for the user.');
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
