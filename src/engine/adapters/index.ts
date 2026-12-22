// The real provider adapters. Each drives the CLI the user already has installed and signed in.
import { createClaudeAdapter, type ClaudeAdapterOptions } from './claude.js';
import { createCodexAdapter, type CodexAdapterOptions } from './codex.js';
import { createGeminiAdapter, type GeminiAdapterOptions } from './gemini.js';
import { createGrokAdapter, type GrokAdapterOptions } from './grok.js';
import { createLocalAdapter, type LocalAdapterOptions } from './local.js';
import type { Adapters } from './types.js';

export function createAdapters(
  options: { claude?: ClaudeAdapterOptions; gemini?: GeminiAdapterOptions; local?: LocalAdapterOptions; grok?: GrokAdapterOptions; codex?: CodexAdapterOptions } = {},
): Adapters {
  return {
    claude: createClaudeAdapter(options.claude),
    gemini: createGeminiAdapter(options.gemini),
    local: createLocalAdapter(options.local),
    grok: createGrokAdapter(options.grok),
    codex: createCodexAdapter(options.codex),
  };
}

export { createClaudeAdapter, createCodexAdapter, createGeminiAdapter, createGrokAdapter, createLocalAdapter };
