// npm run cli-check: does the installed claude and agy still speak as the adapters expect? No quota (docs/real-test.md).
// Vite, which the project has, loads the TypeScript.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const { module } = await runnerImport(fileURLToPath(new URL('./cli-check.ts', import.meta.url)), { configFile: false, logLevel: 'error' });
try {
  process.exitCode = await module.main(process.argv.slice(2));
} catch (err) {
  console.error(`\n${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
}
process.exit();
