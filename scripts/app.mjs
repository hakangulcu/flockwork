// npm run app: starts the built app. Arguments after `--` go to it, e.g. `npm run app -- --demo`.
import { spawn } from 'node:child_process';
import { appBinary } from './mac-app.mjs';

const child = spawn(appBinary(), ['dist/main/main.js', ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGTERM', () => child.kill('SIGTERM')); // the app stops its chats first
process.on('SIGINT', () => {}); // Ctrl+C: the terminal has sent it to the app too, which asks. This waits for the answer.
