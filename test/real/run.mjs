// npm run real-test: fifteen real chats do small jobs, then a check says whether the app showed the truth (docs/real-test.md).
// Vite, which the project has, loads the TypeScript.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const { module } = await runnerImport(fileURLToPath(new URL('./main.ts', import.meta.url)), { configFile: false, logLevel: 'error' });
try {
  process.exitCode = await module.main(process.argv.slice(2));
} catch (err) {
  console.error(`\n${module.messageOf(err)}`);
  process.exitCode = 1;
}
process.exit();
