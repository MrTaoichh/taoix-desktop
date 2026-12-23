'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const electron = require('electron');
const root = path.join(__dirname, '..');
const env = { ...process.env };
// The harness sets ELECTRON_RUN_AS_NODE=1 for its own process. Remove it so
// the Electron binary starts as a desktop app rather than a Node interpreter.
delete env.ELECTRON_RUN_AS_NODE;

// no-sandbox is needed on hosts where Chromium's Windows sandbox cannot
// initialize (for example an elevated automation session). It is harmless for
// a local desktop app launched from our own launcher.
const child = spawn(electron, ['--no-sandbox', root, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (error) => {
  console.error('Failed to start Taoix Desktop:', error);
  process.exit(1);
});
