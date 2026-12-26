import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createSessionVault } from './core/dpapi.mjs';
import { VbxStore } from './core/store.mjs';
import { startPlayer } from './server.mjs';

export function loadStaticAssets(rootDir) {
  const assets = {};
  const webDir = path.join(rootDir, 'web');
  const readDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        readDir(full);
      } else {
        assets[entry.name] = fs.readFileSync(full);
      }
    }
  };
  readDir(webDir);

  const licDir = path.join(rootDir, 'licenses');
  if (fs.existsSync(licDir)) {
    const files = fs.readdirSync(licDir).sort((a, b) => {
      if (a === 'CHANGES.txt') return -1;
      if (b === 'CHANGES.txt') return 1;
      if (a === 'NOTICE') return -1;
      if (b === 'NOTICE') return 1;
      return a.localeCompare(b);
    });
    const text = files
      .map((f) => `${f}\n\n${fs.readFileSync(path.join(licDir, f), 'utf8')}`)
      .join('\n\n' + '—'.repeat(10) + '\n\n');
    assets['licences.txt'] = Buffer.from(text, 'utf8');
  }
  return assets;
}

async function launch() {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const assets = typeof globalThis.__VBX_ASSETS__ === 'object' ? globalThis.__VBX_ASSETS__ : loadStaticAssets(rootDir);

  if (process.argv.includes('--check')) {
    const check = await startPlayer(assets);
    const root = new URL(check.url).origin;
    try {
      let r = await fetch(root);
      if (!r.ok || !(await r.text()).includes('VBX Live')) throw new Error('HTML check failed');
      const resp = await fetch(root + '/open', { method: 'POST', headers: { origin: root }, body: check.url.split('#')[1] });
      if (!resp.ok) throw new Error('Open handshake failed');
      const cookie = resp.headers.get('set-cookie').split(';')[0];
      for (const item of ['vbx.png', 'hls.min.js', 'shaka-player.compiled.js', 'app.js', 'player.js', 'style.css', 'licences.txt', 'test.m3u8', 'sample.ts']) {
        r = await fetch(root + '/' + item, { headers: { cookie } });
        if (!r.ok || (await r.arrayBuffer()).byteLength < 20) throw new Error('Asset missing: ' + item);
      }
      r = await fetch(root + '/api/state', {
        method: 'POST',
        headers: { origin: root, cookie, 'content-type': 'application/json' },
        body: '{}'
      });
      if (!r.ok || (await r.json()).signedIn !== false) throw new Error('State check failed');
      console.log('READY');
    } finally {
      check.close();
    }
    return;
  }

  const baseDir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'VBX Live 2.0');
  fs.mkdirSync(baseDir, { recursive: true });

  const candidates = [
    'Google/Chrome/Application/chrome.exe',
    'Microsoft/Edge/Application/msedge.exe'
  ];
  if (process.env.VBX_EDGE === '1' || process.env.JTV_EDGE === '1') candidates.reverse();
  const browser = candidates
    .flatMap((p) =>
      [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean)
        .map((d) => path.join(d, p))
    )
    .find((f) => fs.existsSync(f));

  if (!browser) {
    process.exitCode = 3;
    return;
  }

  const store = new VbxStore(path.join(baseDir, 'vbx-live.sqlite'));
  const sessions = createSessionVault(baseDir, process.env.VBX_LAUNCHER || process.env.JTV_LAUNCHER || '');
  const artworkCacheDir = path.join(baseDir, 'artwork-cache');

  const profileName = path.basename(browser).toLowerCase() === 'msedge.exe' ? 'EdgeProfile' : 'ChromeProfile';
  // Use Chrome's normal profile selection. Only a short-lived local playback request crosses profiles.
  const chromeExe=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(d=>path.join(d,'Google/Chrome/Application/chrome.exe')).find(p=>fs.existsSync(p));
  const openChrome = chromeExe ? (url)=>new Promise((resolve,reject)=>{
    const child=spawn(chromeExe,['--new-tab',url],
      {stdio:'ignore',windowsHide:false});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve()});
  }) : null;
  const session = await startPlayer(
    assets,
    { sessions, store, artworkCacheDir, openChrome },
    (failed) => process.exit(failed ? 4 : 0)
  );


  const app = spawn(
    browser,
    [
      `--user-data-dir=${path.join(baseDir, profileName)}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--app=${session.url}`,
      '--window-size=1366,820'
    ],
    { stdio: 'ignore', windowsHide: false }
  );
  app.on('error', () => {
    session.close();
    process.exit(3);
  });
  app.unref();
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isEntry || typeof globalThis.__VBX_BUNDLED__ === 'boolean') {
  launch().catch(() => {
    process.exit(2);
  });
}
