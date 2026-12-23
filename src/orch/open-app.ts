// `flockwork` without words: opens the app as the Finder does, or brings it to the front where it is open.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

type Run = (args: string[], env: NodeJS.ProcessEnv) => void;
const runs: Run = (args, env) => void execFileSync('/usr/bin/open', args, { env, stdio: 'ignore', timeout: 30_000 });

// -n, as in scripts/open.mjs: a second start on the same data only shows the window of the first, and an app on other data
// is not taken for this one. `open` hands its own environment on, so it gets the data folder and nothing else: with
// ELECTRON_RUN_AS_NODE no window would come. macOS adds what the Finder gives, and the app asks the user's shell for the PATH.
export function openApp(folder: string, dataDir: string, run: Run = runs): void {
  const app = path.join(folder, 'out', 'Flockwork.app');
  if (!existsSync(app) || !existsSync(`${app}.from`)) throw new Error(`Flockwork.app is not there. Run \`npm run open\` in ${folder} to make it and open it.`);
  try {
    run(['-n', app], { ORCHESTRATOR_DATA_DIR: dataDir });
  } catch {
    throw new Error(`macOS did not open ${app}. Run \`npm run open\` in ${folder} instead.`);
  }
}
