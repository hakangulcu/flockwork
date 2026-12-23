// The pages outside the app that it opens in the user's browser. The window names one of them: no address comes from it.
import type { SetupPage } from './bridge.js';

const PAGES: Record<SetupPage, string> = {
  claude: 'https://code.claude.com/docs/en/setup', // Claude Code Docs, "Install Claude Code"
  antigravity: 'https://antigravity.google/docs/getting-started/?tab=cli', // Google Antigravity Docs, "Setup" of the CLI
};

export function addressOf(which: unknown): string {
  if (which !== 'claude' && which !== 'antigravity') throw new Error('That is not a page the app opens.');
  return PAGES[which];
}
