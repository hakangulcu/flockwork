// The CLI of a chat that nobody needs is ended after a while, and the next message starts it again.
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/shared/protocol.js';
import type { Delivery } from '../../src/engine/engine.js';
import { SLEEP_AFTER_MS } from '../../src/engine/sleep.js';
import { fakeAuthProcess, startHarness, type Harness } from './harness.js';

let h: Harness;
let clock: number;
let inside: { checkQuiet(): void; deliver(chat: unknown, d: Delivery): void };

beforeEach(async () => {
  clock = Date.now();
  h = await startHarness({ quietMs: 24 * 3_600_000, stopTimeoutMs: 50, askWaitMs: 20, now: () => clock });
  h.claude.canSleep = true;
  h.claude.onSessionFile = () => path.join(h.repo, 'README.md');
  inside = h.engine as never;
  await h.setup({ A: 'Claude Work', B: 'Claude Personal' });
  await Promise.all(['A', 'B'].map((chat) => send(chat, 'one').then(() => done(chat, 'one')))); // before that there is nothing to resume
});
afterEach(() => h.close());

const id = (name: string) => h.chat(name).id;
const send = (chat: string, text: string) => h.cmd({ type: 'send', chatId: id(chat), text });
const done = (chat: string, prompt: string) => h.waitFor(() => h.turns.some((t) => t.chat === chat && t.prompt.includes(prompt) && t.result !== null) && h.chat(chat).state === 'finished_unread', `${chat}: ${prompt}`);
const items = async (chat: string) => ((await h.cmd({ type: 'get_transcript', chatId: id(chat), afterSeq: 0 })) as { item: TranscriptItem }[]).map((e) => e.item);
const gotBy = (chat: string, word: string) => h.turns.filter((t) => t.chat === chat && t.prompt.includes(word)).length;
const look = () => inside.checkQuiet();
// Everything rests from now on, for so long.
const rest = (ms = SLEEP_AFTER_MS) => {
  look();
  clock += ms;
  look();
};

it.each(['the user', 'an ask', 'a tell'])('ends an idle CLI after a while, one at a time; its chat stays as it was, and a message starts it again in the same session (%s)', async (by) => {
  await h.cmd({ type: 'set_effort', chatId: id('A'), effort: 'high' });
  const [before, said, cli] = [structuredClone(h.chat('A')), await items('A'), h.proc('A')];
  h.events.length = 0;
  rest(SLEEP_AFTER_MS - 1);
  expect(cli.stopCalls).toBe(0);
  clock += 1;
  look();
  expect([cli.stopCalls, h.proc('B').stopCalls]).toEqual([1, 0]);
  look();
  expect(h.proc('B').stopCalls).toBe(1);
  await h.waitFor(() => !cli.used, 'let go');
  expect(h.chat('A')).toEqual({ ...before, runs: null, screenWaits: null });
  expect(await items('A')).toEqual(said);
  expect(h.events.filter((e) => e.type === 'notify')).toEqual([]);

  if (by === 'the user') await send('A', 'two');
  else {
    h.scripts.set('B', async (_, ctx) => (await ctx.call(by === 'an ask' ? 'ask' : 'tell', { chat: 'A', message: 'two' })).text);
    await send('B', 'go');
  }
  await done('A', 'two');
  expect(gotBy('A', 'two')).toBe(1);
  expect(h.claude.started.filter((s) => s.name === 'A')).toHaveLength(2);
  expect(h.claude.started.findLast((s) => s.name === 'A')!.options).toMatchObject({ resumeSessionId: before.sessionId, model: 'sonnet', effort: 'high', permissionMode: 'auto' });
});

it.each<[string, () => unknown]>([
  ['works', () => (h.scripts.set('A', () => new Promise(() => {})), send('A', 'long'))],
  ['waits for a permission', () => (h.scripts.set('A', () => new Promise(() => {})), void send('A', 'may I'), h.holdForUser('A'))],
  [
    'waits for the answer to a ticket',
    async () => {
      h.scripts.set('B', () => new Promise(() => {}));
      h.scripts.set('A', async (_, ctx) => (await ctx.call('ask', { chat: 'B', message: 'well?' })).text);
      await send('A', 'ask B');
      await h.waitFor(() => h.turns.some((t) => t.chat === 'A' && t.prompt.includes('ask B') && t.result) && gotBy('B', 'well?'), 'the ticket');
    },
  ],
  ['has its screen open', () => h.engine.screens.open(id('A'), { send: () => {}, waiting: () => 0 })],
  ['has a command of the user running', () => h.cmd({ type: 'run_shell', chatId: id('A'), command: 'sleep 60' })],
  ['has a message in line', () => inside.deliver(h.chat('A'), { text: 'from a stop', from: 'user', waiter: null, messageId: null, restored: true })],
  ['is on an account that signs in', () => ((h.claude.onSignIn = async () => fakeAuthProcess().proc), h.cmd({ type: 'sign_in_account', accountId: h.account('Claude Work').id }))],
  ['has a session that nobody can find', () => void (h.claude.onSessionFile = () => path.join(h.repo, 'gone.jsonl'))],
  ['ordered a prompt for later', () => (h.scripts.set('A', (_, ctx) => (ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'c1', name: 'CronCreate', input: {}, subagentOf: null } }), 'done')), send('A', 'every day'))],
  ['is in a CLI that may lose something', () => void (h.claude.canSleep = false)],
])('never ends the CLI of a chat that %s', async (_, make) => {
  await make();
  await new Promise((r) => setTimeout(r, 50));
  rest();
  look(); // B went first, where it could
  expect(h.proc('A').stopCalls).toBe(0);
  expect(h.chat('A').runs).toBeTruthy();
});

it('what the user does with the chat counts as use', async () => {
  rest(SLEEP_AFTER_MS - 1);
  await h.cmd({ type: 'set_effort', chatId: id('A'), effort: 'low' });
  clock += 1;
  look();
  expect([h.proc('A').stopCalls, h.proc('B').stopCalls]).toEqual([0, 1]);
});

const two = (): Delivery => ({ text: 'two', from: 'user', waiter: null, messageId: null });

it('a message in the very moment: when it comes first, the CLI stays and takes it', async () => {
  look();
  clock += SLEEP_AFTER_MS;
  inside.deliver(h.chat('A'), two());
  look();
  await done('A', 'two');
  expect(gotBy('A', 'two')).toBe(1);
  expect(h.claude.processes.filter((p) => p.name === 'A').map((p) => p.stopCalls)).toEqual([0]);
});

it.each(['ok', 'hang', 'reject'] as const)('a message in the very moment: when the end comes first, a new CLI takes it once the old one is gone (its stop: %s)', async (how) => {
  const [cli, { sessionId }] = [h.proc('A'), h.chat('A')];
  h.claude.stopBehaviour = how;
  rest();
  inside.deliver(h.chat('A'), two());
  if (how !== 'ok') expect(h.claude.started.filter((s) => s.name === 'A')).toHaveLength(1);
  await done('A', 'two');
  h.claude.stopBehaviour = 'ok';
  expect(cli).toMatchObject({ stopCalls: 1, killCalls: how === 'ok' ? 0 : 1 });
  expect(gotBy('A', 'two')).toBe(1);
  expect(h.claude.started.filter((s) => s.name === 'A').map((s) => s.options.resumeSessionId)).toEqual([null, sessionId]);
  expect((await items('A')).filter((i) => i.type === 'error' || i.type === 'note')).toEqual([]);
  expect(h.events.filter((e) => e.type === 'notify' && !e.title.includes('finished'))).toEqual([]);
});
