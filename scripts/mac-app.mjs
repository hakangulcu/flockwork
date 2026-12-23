// The binary that starts the app. On a Mac that is out/Flockwork.app: Electron's own app under our name and bundle
// id, signed as a whole. macOS refuses notifications from the stock one, because the name in its signature ("Electron")
// is not its bundle id. Ad hoc signing needs no Apple account. The app under its earlier name is src/main/old-app.ts's.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const ID = 'com.hakangulcu.orchestrator'; // macOS keeps the user's permissions under this: never change it
const RECIPE = 4; // raise it when this file makes the app differently
// macOS 26 cuts the corners of an icon itself and takes a whole square; older ones take the finished tile.
const ICON = fileURLToPath(new URL(Number(os.release().split('.')[0]) >= 25 ? './icon/flockwork.icns' : './icon/flockwork-older.icns', import.meta.url));
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const out = fileURLToPath(new URL('../out', import.meta.url));
const app = path.join(out, 'Flockwork.app');
const binary = path.join(app, 'Contents/MacOS/Electron');
const stamp = path.join(out, 'Flockwork.app.from'); // what the app was made from: there only while the app is whole

// What the app loads, however it is started: the build in this checkout. Finder, Spotlight and the Dock give no PATH of the
// user's, and without it the hooks of their CLIs may not run. So it is asked from their shell, and without it nothing starts.
// SIGKILL: an interactive zsh ignores SIGTERM.
const LOADER = `import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { app, dialog } from 'electron';
const folder = path.resolve(import.meta.dirname, '../../../../..');
try {
  if (!process.argv.some((a) => a.endsWith('dist/main/main.js'))) {
    const env = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'echo its-env; /usr/bin/env'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] });
    process.env.PATH = /^its-env\\n[^]*?^PATH=(.+)$/m.exec(env)[1];
  }
  await import(path.join(folder, 'dist/main/main.js'));
} catch (e) {
  dialog.showErrorBox('Flockwork could not start', \`Open a terminal in \${folder} and run: npm run app\\n\\n\${e.message}\`);
  app.exit(1);
}
`;

function macApp() {
  const stock = path.resolve(electron, '../../..');
  const from = `Electron ${readFileSync(path.join(stock, '../version'), 'utf8').trim()}, ${ID}, recipe ${RECIPE}`;
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8') === from) return binary;

  const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const next = path.join(out, `next-${process.pid}.app`);
  mkdirSync(out, { recursive: true });
  try {
    run('cp', '-Rc', stock, next); // -c: a clone, so it takes no disk space of its own
    for (const [key, value] of [['CFBundleIdentifier', ID], ['CFBundleName', 'Flockwork'], ['CFBundleDisplayName', 'Flockwork'], ['CFBundleIconFile', 'flockwork.icns']])
      run('plutil', '-replace', key, '-string', value, path.join(next, 'Contents/Info.plist'));
    copyFileSync(ICON, path.join(next, 'Contents/Resources/flockwork.icns'));
    const loads = path.join(next, 'Contents/Resources/app');
    mkdirSync(loads);
    // The earlier name: Electron would take a data folder from it, if anything asked before main.ts names the user's.
    writeFileSync(path.join(loads, 'package.json'), JSON.stringify({ name: 'Orchestrator', main: 'main.mjs' }));
    writeFileSync(path.join(loads, 'main.mjs'), LOADER);
    run('codesign', '--force', '--deep', '--sign', '-', next);
    run('codesign', '--verify', '--deep', '--strict', next);
    rmSync(stamp, { force: true });
    rmSync(app, { recursive: true, force: true });
    renameSync(next, app);
    run(LSREGISTER, '-f', app); // or macOS may not know the app yet when it first asks (electron/electron#52177)
    writeFileSync(stamp, from);
  } finally {
    rmSync(next, { recursive: true, force: true });
  }
  return binary;
}

export function appBinary() {
  let why = 'this is not a Mac';
  if (process.platform === 'darwin') {
    try {
      return macApp();
    } catch (e) {
      why = String(e.stderr || e.message).trim().split('\n').at(-1);
    }
  }
  console.error(`Starting with the stock Electron, not as Flockwork.app: ${why}`);
  return electron;
}
