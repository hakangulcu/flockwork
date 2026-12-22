// Says when the app could not read a part of what a CLI wrote: once in the chat for each run of the CLI, once to the user
// for each version of it (never for a found chat, which sends no notifications), and in the log with the kinds of line and
// how many. Never what stood in them.

import type { Chat, Id, Provider } from '../shared/protocol.js';
import type { UnreadableLine } from './adapters/unreadable.js';
import type { Store } from './store.js';

export type Runs = 'screen' | 'plain' | 'outside';

const WHERE: Record<Runs, string> = {
  screen: 'Its own screen shows everything.',
  plain: 'If something looks missing, ask the chat about it.',
  outside: 'Its terminal window shows everything.',
};

export interface UnreadableDeps {
  store: Store;
  cli(chat: Chat): { provider: Provider; version: string | null };
  who(chat: Chat): string;
  note(chat: Chat, text: string): void;
  notify(chat: Chat, title: string, body: string): void;
  log(line: string): void;
}

export class Unreadable {
  private readonly runs = new Map<Id, Map<string, number>>(); // chat -> kind of line -> how many

  constructor(private readonly deps: UnreadableDeps) {}

  got(chat: Chat, lines: readonly UnreadableLine[], how: Runs): void {
    if (!lines.length) return;
    const { provider, version } = this.deps.cli(chat);
    const first = !this.runs.has(chat.id);
    const run = this.runs.get(chat.id) ?? new Map<string, number>();
    this.runs.set(chat.id, run);
    const told = new Set<string>();
    for (const { type, why } of lines) {
      const kind = `type ${type}, ${why}`;
      const n = (run.get(kind) ?? 0) + 1;
      run.set(kind, n);
      if (/^10*$/.test(String(n))) told.add(kind); // the 1st, the 10th, the 100th: a log is no place for each
    }
    if (told.size) this.log(chat, [...told]);
    if (!first) return;
    const cli = provider === 'gemini' ? 'agy' : provider === 'grok' ? 'Grok' : provider === 'codex' ? 'Codex' : 'Claude Code';
    const part = `The app could not read part of what ${cli} wrote (version ${version ?? 'unknown'}), so something may be missing`;
    const inApp = chat.found && chat.found !== 'terminal';
    this.deps.note(chat, `${part} here. ${inApp ? 'The app it is open in shows everything.' : WHERE[how]}`);
    const key = `unreadable:${provider}:${version}`;
    if (chat.found || this.deps.store.setting(key)) return;
    this.deps.store.putSetting(key, 'told');
    this.deps.notify(chat, `Something may be missing in ${chat.name}`, `${part}. Each chat that this happens in says so.`);
  }

  // The CLI has ended, or another run of it begins.
  ended(chat: Chat): void {
    const run = this.runs.get(chat.id);
    this.runs.delete(chat.id);
    const more = [...(run ?? [])].flatMap(([kind, n]) => (n > 1 ? [kind] : []));
    if (more.length) this.log(chat, more, run);
  }

  private log(chat: Chat, kinds: string[], run = this.runs.get(chat.id)!): void {
    const { provider, version } = this.deps.cli(chat);
    this.deps.log(`${this.deps.who(chat)}: could not read lines of ${provider === 'gemini' ? 'agy' : provider === 'grok' ? 'grok' : provider === 'codex' ? 'codex' : 'claude'} ${version ?? 'of unknown version'}: ${kinds.map((k) => `${run.get(k)} (${k})`).join(', ')}`);
  }
}
