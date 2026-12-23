// npm run show-run: real chats work in three invented projects, to be filmed (docs/show-run.md).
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
