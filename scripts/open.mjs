// npm run open: makes the Mac app, opens it as the Finder does, and ends. Arguments after `--` go to the app.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appBinary } from './mac-app.mjs';

const app = path.resolve(appBinary(), '../../..');
const own = path.basename(app) === 'Flockwork.app'; // it knows what to load; the stock Electron does not
const args = [...(own ? [] : [fileURLToPath(new URL('../dist/main/main.js', import.meta.url))]), ...process.argv.slice(2)];
// -n: also while one runs, which then says that a new version is ready. Never two on the same data.
execFileSync('/usr/bin/open', ['-n', app, ...(args.length ? ['--args', ...args] : [])], { stdio: 'inherit' });
console.log('Flockwork is open. If it was open before, press Restart in its window.');
