import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

// The window: built from src/window into dist/window, loaded by Electron through app://orchestrator.
export default defineConfig({
  root: `${root}src/window`,
  base: './',
  plugins: [react()],
  build: { outDir: `${root}dist/window`, emptyOutDir: true, target: 'chrome140' },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  // Sources only: never the compiled copies in dist/ or other worktrees under .claude/.
  test: {
    dir: root,
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'dist/**', '.claude/**'],
    environment: 'node',
    testTimeout: 20_000, // the engine tests run real git and real processes, slow on a busy Mac
  },
});
