// The real provider adapters. Each drives the CLI the user already has installed and signed in.
import { createClaudeAdapter, type ClaudeAdapterOptions } from './claude.js';
import { createGeminiAdapter, type GeminiAdapterOptions } from './gemini.js';
import { createLocalAdapter, type LocalAdapterOptions } from './local.js';
import type { Adapters } from './types.js';

export function createAdapters(
  options: { claude?: ClaudeAdapterOptions; gemini?: GeminiAdapterOptions; local?: LocalAdapterOptions } = {},
): Omit<Adapters, 'codex'> {
  return {
    claude: createClaudeAdapter(options.claude),
    gemini: createGeminiAdapter(options.gemini),
    local: createLocalAdapter(options.local),
  };
}

export { createClaudeAdapter, createGeminiAdapter, createLocalAdapter };
