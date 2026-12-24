// For the tests of Gemini chats on a screen: the engine and the real adapter with a fake interactive agy in a pseudo-terminal.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach } from 'vitest';
import type { TranscriptItem } from '../../src/shared/protocol.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import { scenario, tempDir } from '../../src/engine/adapters/__fixtures__/harness.js';
import { perTest, startHarness, type Harness } from './harness.js';

const FAKE = path.join(import.meta.dirname, '../../src/engine/adapters/__fixtures__/fake-agy-screen.mjs');
export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const { own, shared } = perTest<{ h: Harness; records: () => any[]; letAgentsEnd: () => void; home: () => string }>();
export const { h, records, letAgentsEnd, home } = shared;
afterEach(() => own.h?.close());

// The engine alone, with the fake adapters.
export const beginPlain = async () => void (own.h = await startHarness());

export async function begin(chats: string[] = ['A'], cli: Record<string, unknown> = {}, settings: object | string = {}, more: Parameters<typeof startHarness>[0] = {}): Promise<void> {
  own.h = await startHarness({ quietCheckMs: 200, trusts: !cli.trust, ...more });
  const home = path.join(tempDir(), "the user's home");
  mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
  mkdirSync(path.join(home, '.gemini/config'), { recursive: true });
  writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  writeFileSync(path.join(home, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { theirs: {} } }));
  const s = scenario(home, { home, ...cli });
  Object.assign(own, { records: s.records, letAgentsEnd: s.letAgentsEnd, home: () => home });
  const real = createGeminiAdapter({ command: process.execPath, commandArgs: [FAKE, s.file], home, configDir: path.join(home, 'chats') });
  h.gemini.start = (o) => real.start({ ...o, model: cli.claude ? 'claude-opus-5' : 'gemini-4-neon', effort: o.effort ?? 'high' }) as never;
  await h.setup(Object.fromEntries(chats.map((c) => [c, 'Gemini'])));
  if (!cli.trust && !cli.asksAfter && !cli.asksOn) await ready(chats.length);
}
// The app has opened /mcp and closed it again.
export const escs = () => typed().flatMap((t) => t.match(/\x1b(?![[m])/g) ?? []).length;
export const ready = (n: number) => h.waitFor(() => escs() >= n, 'the screens');
export const keys = (data: string, chat = 'A') => h.cmd({ type: 'type_screen', chatId: h.chat(chat).id, data });
export const send = (text: string, chat = 'A') => h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
export const prompts = () => records().flatMap((r) => (r.kind === 'prompt' ? [r.prompt.trim()] : []));
export const times = (word: string) => prompts().join('\n').split(word).length - 1; // that agy read it
// The keys that went to a question of agy's, without a paste and Alt+M: one that was on its way when it opened does nothing there.
export const answers = () => records().flatMap((r) => (r.kind === 'answer' && r.key !== '\x1bm' && !r.key.startsWith('\x1b[200~') ? [r.key] : []));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Per agy, and as one text: a busy one reads at once what was typed one after the other.
const typed = () => {
  const by = new Map<number, string>();
  for (const r of records()) if (r.kind === 'keys') by.set(r.pid, (by.get(r.pid) ?? '') + r.data);
  return [...by.values()];
};
export const typedAndSent = (word: string) => {
  const sent = new RegExp(`${word}[^\\x1b]*\\x1b\\[201~\\x1bm`);
  return h.waitFor(() => typed().some((t) => sent.test(t)), 'sent');
};
export const starts = () => records().filter((r) => r.kind === 'start');
export const items = async (chat = 'A') =>
  ((await h.engine.handleCommand({ id: 'x', type: 'get_transcript', chatId: h.chat(chat).id, afterSeq: 0 })) as { item: TranscriptItem }[]).map((e) => e.item);
export const said = async (chat = 'A') => (await items(chat)).flatMap((i) => (i.type === 'assistant_text' ? [i.text.trim()] : []));
export const usersWords = async () => (await items()).flatMap((i) => (i.type === 'user_text' && i.from === 'user' ? [i.text] : []));
export const until = async (what: string, test: () => Promise<boolean>) => {
  const end = Date.now() + 45_000;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify([records().filter((r) => r.kind !== 'start').slice(-12), h.chat('A'), (await items()).slice(-6)])}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
export const answered = (text: string, chat = 'A') => until(text, async () => (await said(chat)).includes(text) && h.chat(chat).state === 'finished_unread');
// The last prompt but the news that Boss gets of A meanwhile.
export const holds = (text = 'HOLD on') => h.waitFor(() => prompts().findLast((p) => !p.startsWith('[Note from the app]')) === text && h.chat('A').step?.text.includes('sleep 99'), 'its command');
export const waitsFor = (words: string) => h.waitFor(() => h.chat('A').screenWaits?.includes(words), words);
export const status = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text)?.status;
export const tell = (message: string) => h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message, reason: 'news' });
export const beMaster = () => void (h.chat('A').parentId = h.chat('Boss').id);
