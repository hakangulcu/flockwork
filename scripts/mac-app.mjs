// The binary that starts the app. On a Mac that is out/Orchestrator.app: Electron's own app under our name and bundle
// id, signed as a whole. macOS refuses notifications from the stock one, because the name in its signature ("Electron")
// is not its bundle id. Ad hoc signing needs no Apple account.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const ID = 'com.hakangulcu.orchestrator'; // macOS keeps the user's permissions under this: never change it
const RECIPE = 1; // raise it when this file makes the app differently
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const out = fileURLToPath(new URL('../out', import.meta.url));
const app = path.join(out, 'Orchestrator.app');
const binary = path.join(app, 'Contents/MacOS/Electron');
const stamp = path.join(out, 'Orchestrator.app.from'); // what the app was made from: there only while the app is whole

function macApp() {
  const stock = path.resolve(electron, '../../..');
  const from = `Electron ${readFileSync(path.join(stock, '../version'), 'utf8').trim()}, ${ID}, recipe ${RECIPE}`;
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8') === from) return binary;

  const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const next = path.join(out, `next-${process.pid}.app`);
  mkdirSync(out, { recursive: true });
  try {
    run('cp', '-Rc', stock, next); // -c: a clone, so it takes no disk space of its own
    for (const [key, value] of [['CFBundleIdentifier', ID], ['CFBundleName', 'Orchestrator'], ['CFBundleDisplayName', 'Orchestrator']])
      run('plutil', '-replace', key, '-string', value, path.join(next, 'Contents/Info.plist'));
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
  console.error(`Starting with the stock Electron, not as Orchestrator.app: ${why}`);
  return electron;
}
