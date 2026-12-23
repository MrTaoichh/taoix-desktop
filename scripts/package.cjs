'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { packager } = require('@electron/packager');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'release');
const ELECTRON_VERSION = require('electron/package.json').version;
const zipName = `electron-v${ELECTRON_VERSION}-win32-x64.zip`;
const LOCAL_ZIP_DIR = path.join(ROOT, '.electron-cache');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let electronZipDir = LOCAL_ZIP_DIR;
  const zipPath = path.join(LOCAL_ZIP_DIR, zipName);
  if (!fs.existsSync(zipPath)) {
    // Keep a direct copy next to the project so packaging never needs to
    // redownload the 150 MB runtime when a cache already exists elsewhere.
    const candidates = [
      path.join(ROOT, '..', '.electron-cache'),
      path.join(process.env.LOCALAPPDATA || '', 'electron', 'Cache'),
    ];
    let found = null;
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) continue;
      for (const child of fs.readdirSync(candidate, { withFileTypes: true })) {
        const full = path.join(candidate, child.name);
        const potential = child.isDirectory() ? path.join(full, zipName) : full;
        if (fs.existsSync(potential)) {
          found = potential;
          break;
        }
      }
      if (found) break;
    }
    if (found) {
      fs.mkdirSync(LOCAL_ZIP_DIR, { recursive: true });
      fs.copyFileSync(found, zipPath);
    }
  }
  if (!fs.existsSync(zipPath)) electronZipDir = undefined;

  const apps = await packager({
    dir: ROOT,
    out: OUT,
    name: 'Taoix Desktop',
    executableName: 'Taoix Desktop',
    appVersion: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    icon: path.join(ROOT, 'assets', 'icon.ico'),
    overwrite: true,
    asar: true,
    prune: true,
    ...(electronZipDir ? { electronZipDir } : {}),
    win32metadata: {
      CompanyName: 'Taoix',
      FileDescription: 'Taoix Desktop',
      ProductName: 'Taoix Desktop',
      OriginalFilename: 'Taoix Desktop.exe',
      InternalName: 'TaoixDesktop',
    },
    ignore: [
      /^\/\.(?:electron-cache|npm-cache|e2e-data|debug-data|electron-smoke|test-tmp)(?:\/|$)/,
      /^\/docs(?:\/|$)/,
      /^\/test(?:\/|$)/,
      /^\/scripts(?:\/|$)/,
      /^\/release(?:\/|$)/,
      /^\/README\.md$/,
      /^\/test-noflag\.cjs$/,
    ],
  });
  for (const appDir of apps) {
    console.log(`Taoix Desktop packaged at: ${appDir}`);
    console.log(`Executable: ${path.join(appDir, 'Taoix Desktop.exe')}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
