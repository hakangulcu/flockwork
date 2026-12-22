// npm run dev: the Vite dev server for the window, and Electron pointed at it.
// Arguments after `--` go to Electron, e.g. `npm run dev -- --demo`.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { appBinary } from './mac-app.mjs';

const server = await createServer({ configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)) });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('The Vite dev server did not report a URL.');
server.printUrls();

const child = spawn(appBinary(), ['dist/main/main.js', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ORCHESTRATOR_DEV_URL: url },
});
process.on('SIGINT', () => {}); // Ctrl+C: the app got it too, and asks
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
