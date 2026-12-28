// What a limit has a chat do, for the cells of the table in src/engine/limit-state.ts that no other test has: something happens
// between the limit and the end of its turn, while the app looks for an account, while the chat moves, or while it waits.
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ChatProcessEvent } from '../../src/engine/adapters/types.js';
import { normalizedAccountKey } from '../../src/engine/accounts.js';
import { parseSharingConsent } from '../../src/engine/sharing.js';
import { Store } from '../../src/engine/store.js';
import { dayClock } from '../../src/engine/times.js';
import type { LimitWindow, RuleSet, TranscriptItem } from '../../src/shared/protocol.js';
import { gate, git, startHarness, WITH_OLLAMA, type Harness, type TurnContext } from './harness.js';

const ACCOUNTS = [
  { name: 'Work', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const } },
  { name: 'Personal', provider: 'claude' as const, configDir: '~/.claude-personal', look: { color: 'orange' as const, icon: 'person' as const } },
];
const FAR = '2099-01-01T00:00:00Z';
const GO_ON = expect.stringContaining('Continue from where you left off');

let h: Harness;
let full: Record<string, string | null>; // each account here refuses every turn, with this reset time
let looked: ReturnType<typeof gate>; // the app's reading of Personal waits for this
let used: Record<string, number>; // what a reading says of an account

const id = (name: string) => h.chat(name).id;
const at = (name: string) => h.engine.snapshot().accounts.find((a) => a.id === h.chat(name).accountId)!.name;
const prompts = (name: string) => h.turns.filter((t) => t.chat === name).map((t) => t.prompt);
const done = (name: string) => h.turns.filter((t) => t.chat === name && t.result === 'done').length;
const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const send = (name: string, text: string) => h.cmd({ type: 'send', chatId: id(name), text });
const tell = (from: string, chat: string, message: string) => h.engine.toolTell(id(from), { chat, message, reason: 'test' }).then((r) => r.text, (e: Error) => e.message);
const failure = (what: Promise<unknown>) => what.then(() => 'it worked', (e: Error) => e.message);
const read = (name: string) => (h.engine as unknown as { readings: { refreshLimits(a: unknown): Promise<void> } }).readings.refreshLimits(h.account(name));
const told = () => h.events.flatMap((e) => (e.type === 'notify' ? [`${e.title} | ${e.body}`] : []));
const transcript = async (name: string) => (await h.cmd<{ item: TranscriptItem }[]>({ type: 'get_transcript', chatId: id(name), afterSeq: 0 })).map((e) => e.item);

function rule(mode: 'order' | 'off', names = ACCOUNTS.map((a) => a.name), allowed?: string[]): Promise<unknown> {
  const accounts = names.map((n) => h.account(n).id);
  const rules: RuleSet = {
    scope: { level: 'app' }, allowedAccounts: allowed?.map((n) => h.account(n).id) ?? null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null },
    mayPublish: null, maxChatAgeMinutes: null, handover: { mode, accounts }, text: '',
  };
  return h.cmd({ type: 'set_rules', rules });
}

// Keep separate, in one group.
function separate(...names: string[]): void {
  const consent = { decidedAt: FAR, choices: {}, separate: true, group: 'separate:both' };
  const accounts = Object.fromEntries(names.map((n) => [normalizedAccountKey(h.account(n), h.dataDir), { ...consent, accountId: h.account(n).id }]));
  (h.engine as unknown as { sharingConsent: unknown }).sharingConsent = parseSharingConsent(JSON.stringify({ accounts }));
}

// A chat works a little, and then hits the limit of its account while that is in `full`. `late`: what it does before its turn ends.
function limited(name: string, late: (ctx: TurnContext) => unknown = () => {}): void {
  h.scripts.set(name, async (_p, ctx) => {
    if (!(at(name) in full)) return 'done';
    ctx.emit({ type: 'works' });
    ctx.emit({ type: 'account_limit', resetsAt: full[at(name)]! });
    await late(ctx);
    return '';
  });
}

async function start(opts: Parameters<typeof startHarness>[0] = {}): Promise<void> {
  h = await startHarness({ accounts: ACCOUNTS, askWaitMs: 100, ...opts });
  h.claude.readLimits = async (a) => {
    if (a.name === 'Personal') await looked.promise;
    return { fiveHour: { usedPct: used[a.name] ?? 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } };
  };
}

async function again(): Promise<void> {
  const { dataDir } = h;
  await h.close(true);
  await start({ dataDir });
}

beforeEach(async () => {
  full = { Work: FAR };
  used = {};
  looked = gate();
  await start();
  await h.setup({ A: 'Work', B: 'Work', Other: 'Personal' });
  await rule('order');
});
afterEach(() => h.close());

// A's turn is cut on Work, and the app looks for an account until `looked` opens.
async function cut(): Promise<void> {
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.turns.some((t) => t.chat === 'A' && t.result === ''), 'the cut');
  await wait();
}

// Holds the end of a chat's CLI, as each move waits for it.
function slowEnd(name: string): ReturnType<typeof gate> {
  const proc = h.proc(name);
  const ends = gate();
  const stop = proc.stop.bind(proc);
  proc.stop = async () => (await ends.promise, stop());
  return ends;
}

it('between the limit and the end of its turn: a message goes in front of the cut turn, a stop or a quit ends it all', async () => {
  looked.open();
  const ends = { A: gate(), B: gate() };
  for (const name of ['A', 'B'] as const) limited(name, () => ends[name].promise);
  await Promise.all([send('A', 'the job'), send('B', 'the job')]);
  await h.waitFor(() => h.engine.snapshot().limits.some((l) => l.blockedUntil === FAR) && h.turns.length === 2, 'the limit');
  await wait();
  await send('A', 'also this');
  await tell('Other', 'A', 'some news');
  await h.cmd({ type: 'stop_chat', chatId: id('B') });
  for (const g of Object.values(ends)) g.open();
  await h.waitFor(() => done('A'), 'A goes on');
  await wait();
  expect(prompts('A')).toHaveLength(2);
  expect(prompts('A')[1]).toMatch(/also this[^]*some news[^]*Continue from where you left off/);
  expect([at('A'), at('B'), h.chat('B').state, prompts('B').length]).toEqual(['Personal', 'Work', 'stopped', 1]);

  // Quit there: the next start of the app moves nothing and starts nothing.
  const last = gate();
  limited('B', () => last.promise);
  full = { Work: FAR, Personal: FAR };
  h.scripts.set('Other', (_p, ctx) => (ctx.emit({ type: 'account_limit', resetsAt: FAR }), last.promise.then(() => '')));
  await send('Other', 'the job');
  await h.waitFor(() => prompts('Other').at(-1) === 'the job', 'its turn');
  await wait();
  await again();
  await wait();
  expect([h.turns.length, h.chat('Other').state, at('Other')]).toEqual([0, 'finished_unread', 'Personal']);
  last.open();
});

it.each([
  ['the turn ends', 'ok', 0],
  ['its CLI does not react and is ended', 'hang', 0],
  ['the limit comes only then', 'hang', 60],
] as const)('an interrupt by its master ends a turn at a limit for good, also when %s: only the next message starts it, and gets its answer', async (_when, behaviour, ms) => {
  await h.close();
  looked.open();
  await start({ interruptMs: 120 });
  await h.setup({ Other: 'Personal' });
  await rule('order');
  await h.cmd({ type: 'open_chat', projectId: h.engine.snapshot().projects[0]!.id, taskId: null, parentId: id('Other'), name: 'Kid', accountId: h.account('Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  h.claude.interruptBehaviour = behaviour;
  h.scripts.set('Kid', async (p, ctx) => {
    if (!p.endsWith('the job')) return 'a good answer';
    ctx.emit({ type: 'works' });
    await wait(ms);
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
    return ms ? '' : new Promise(() => {});
  });
  await send('Kid', 'the job');
  await wait(20);
  await h.engine.toolInterrupt(id('Other'), { chat: 'Kid', reason: 'enough' });
  await wait(5);
  await Promise.all([read('Work'), read('Personal')]);
  await wait(100);
  expect([at('Kid'), prompts('Kid')]).toEqual(['Work', ['the job']]);
  const answer = await h.engine.toolAsk(id('Other'), { chat: 'Kid', message: 'something new', reason: 'test' });
  expect([answer.text, prompts('Kid').length, h.chat('Kid').limitResetsAt]).toEqual([expect.stringContaining('a good answer'), 2, null]);
});

// Kid is Other's chat, on the only account that the rules allow. Its work is ended on purpose, and it stands at a limit then or later.
it.each([
  ['the limit comes during the interrupt, before any work', []],
  ['the same, and the user wrote during the turn', [/also this$/]],
  ['the turn was the app\'s own, for a cut one', []],
  ['with the rule off, and on later', []],
  ['with the rule off, and a reading later', []],
  ['the turn is stopped before any work, the chat started again, and then refused a message', []],
  ['the same with a turn of the app\'s own, for a cut one', []],
] as const)('what was interrupted or stopped does not start by itself when there is room again, and is not named; what else waits does (%s)', async (which, after) => {
  await h.close();
  await start({ interruptMs: 120, limitRetryMs: 100 });
  await h.setup({ Other: 'Personal' });
  await h.cmd({ type: 'open_chat', projectId: h.engine.snapshot().projects[0]!.id, taskId: null, parentId: id('Other'), name: 'Kid', accountId: h.account('Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  const [off, stops, own] = [/rule off/, /stopped|the same with/, /own/].map((x) => x.test(which));
  await rule(off ? 'off' : 'order', ['Work']);
  looked.open();
  h.claude.silent = true;
  h.claude.interruptBehaviour = off ? 'ok' : 'hang';
  h.scripts.set('Kid', async (_p, ctx) => {
    if (!(at('Kid') in full)) return 'done';
    if ((own || off) && !prompts('Kid')[1]) ctx.emit({ type: 'works' });
    if (!off && (!own || prompts('Kid')[1])) await wait(60); // so the limit comes during the interrupt
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
    if (off) await wait(60);
    return '';
  });
  const room = async (is: boolean) => {
    used = is ? {} : { Work: 100 };
    await wait(5); // a reading counts when it began after the rejection
    await read('Work');
  };
  await send('Kid', 'the job');
  if (own) {
    await h.waitFor(() => h.chat('Kid').state === 'account_limit' && h.turns.at(-1)!.result === '', 'it waits');
    await wait(100);
    await room(true);
    await h.waitFor(() => prompts('Kid')[1], 'it goes on');
  } else await wait(20);
  if (after.length) await send('Kid', 'also this');
  if (stops) {
    await h.cmd({ type: 'stop_chat', chatId: id('Kid') });
    await h.cmd({ type: 'restart_chat', chatId: id('Kid') });
    await h.waitFor(() => h.chat('Kid').state === 'idle', 'it runs again');
  } else await h.engine.toolInterrupt(id('Other'), { chat: 'Kid', reason: 'enough' });
  await room(false);
  if (stops) await h.engine.toolAsk(id('Other'), { chat: 'Kid', message: 'a question', reason: 'test' });
  await wait(120);
  expect([h.chat('Kid').state, prompts('Kid').length]).toEqual(['account_limit', own ? 2 : 1]);
  const [n, before] = [prompts('Kid').length, told().length];
  full = {};
  if (which.endsWith('on later')) await rule('order');
  else await room(true);
  await wait(150);
  expect(prompts('Kid').slice(n)).toEqual(after.map((text) => expect.stringMatching(text)));
  expect(told().slice(before).filter((t) => t.includes('Kid ('))).toEqual(after.map(() => expect.stringContaining('Kid (1 message) goes on by itself')));
});

// A's turn was cut with the rule off, and the rule is on now: the app looks for an account for what waits.
async function waitsAndLooks(): Promise<void> {
  await rule('off');
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  await rule('order');
}

it.each([['a cut turn', cut], ['what waits', waitsAndLooks]])('while it looks for an account for %s: room on its own account starts nothing besides', async (_what, looks) => {
  await looks();
  await wait(5); // a reading counts when it began after the rejection
  await read('Work');
  await wait();
  expect(prompts('A')).toHaveLength(1);
  looked.open();
  await h.waitFor(() => done('A'), 'it goes on');
  await wait();
  expect([at('A'), prompts('A')]).toEqual(['Personal', ['the job', GO_ON]]);
});

it.each(['after the move', 'during the move'])('while it looks for an account for a cut turn: the user moves it, and it goes on there, once (the look ends %s)', async (when) => {
  await h.close();
  await start({ askWaitMs: 10_000, accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  await h.setup({ A: 'Work', Other: 'Personal' });
  await rule('order'); // its look ends at Personal
  limited('A');
  const ends = slowEnd('A');
  const answer = h.engine.toolAsk(id('Other'), { chat: 'A', message: 'the job', reason: 'test' });
  await h.waitFor(() => h.turns[0]?.result === '', 'the cut');
  const news = send('A', 'some news');
  const moved = h.cmd({ type: 'move_chat_account', chatId: id('A'), accountId: h.account('Third').id });
  await wait();
  if (when === 'during the move') looked.open();
  await wait();
  ends.open();
  await moved;
  await h.waitFor(() => done('A') === 2, 'both turns');
  looked.open();
  expect((await answer).text).toMatch(/done$/);
  await news;
  await wait();
  expect([at('A'), prompts('A')]).toEqual(['Third', [expect.stringMatching(/the job$/), GO_ON, 'some news']]);
});

it.each([
  ['both had begun', true, true, false],
  ['only the first had begun', true, false, false],
  ['only the second had begun', false, true, false],
  ['none had begun', false, false, false],
  ['the look ends during the second', true, false, true],
])('while it looks for an account for a cut turn: the user types on its screen, and that turn is cut too: both go on, and who asked first hears of it (%s)', async (_which, first, second, late) => {
  await h.close();
  await start({ askWaitMs: 10_000 });
  await h.setup({ A: 'Work', Other: 'Personal' });
  await rule('order');
  const cutHere = (ctx: { emit: (e: ChatProcessEvent) => void }, works: boolean) => {
    if (works) ctx.emit({ type: 'works' });
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
  };
  h.scripts.set('A', (_p, ctx) => (at('A') === 'Work' ? (cutHere(ctx, first), '') : 'done'));
  const answer = h.engine.toolAsk(id('Other'), { chat: 'A', message: 'a question', reason: 'test' }).then((r) => r.text);
  await h.waitFor(() => h.turns[0]?.result === '', 'the cut');
  await wait();
  const proc = h.proc('A');
  proc.emit({ type: 'typed', text: 'typed here' });
  if (late) looked.open();
  await wait();
  cutHere(proc, second);
  proc.emit({ type: 'turn_end', resultText: '', usage: { costUsd: 0, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, contextTokens: null, contextWindow: null } });
  await wait();
  looked.open();
  expect(await Promise.race([answer, wait(3_000).then(() => 'silence')])).toMatch(late ? /could not move to Personal.*It goes on with this work by itself/ : /done$/);
  await h.waitFor(() => done('A'), 'its turn');
  await wait();
  expect([at('A'), prompts('A').length, h.chat('A').state]).toEqual(['Personal', 2, 'finished_unread']);
  const again = prompts('A')[1]!.split('[App note] Moved from Work').at(-1)!; // after the summary of what was said
  expect([/a question/.test(again), /typed here/.test(again), /Continue from where you left off/.test(again)]).toEqual([!first, !second, first || second]);
});

it('while it looks for an account for a cut turn: a message that waits hears that there is no room, also when the user typed a turn that was cut too', async () => {
  await cut();
  const sent = failure(send('A', 'also this'));
  const proc = h.proc('A');
  proc.emit({ type: 'typed', text: 'typed here' });
  await wait();
  proc.emit({ type: 'account_limit', resetsAt: FAR });
  proc.emit({ type: 'turn_end', resultText: '', usage: { costUsd: 0, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, contextTokens: null, contextWindow: null } });
  used = { Work: 100, Personal: 100 };
  looked.open();
  expect(await sent).toMatch(/^No allowed account has limit left/);
  await wait();
  expect([h.chat('A').state, prompts('A').length]).toEqual(['account_limit', 1]);
  full = used = {};
  await wait(5); // a reading counts when it began after the rejection
  await read('Work');
  await h.waitFor(() => done('A'), 'it goes on');
  await wait();
  expect(prompts('A')).toEqual(['the job', expect.stringMatching(/typed here[^]*Continue from where you left off/)]);
});

it('while it looks for an account for a cut turn: a quit refuses what waits, and nothing starts later', async () => {
  await cut();
  const [mine, theirs] = [failure(send('A', 'also this')), tell('Other', 'A', 'some news')];
  await wait();
  const next = again();
  await wait();
  looked.open(); // while the app closes
  await next;
  expect([await mine, await theirs]).toEqual(['The app is closing.', 'The app is closing.']);
  await wait();
  expect([h.turns.length, h.chat('A').state, at('A')]).toEqual([0, 'finished_unread', 'Work']);
});

it('while it looks for an account for a message: another one shares the move, and after a stop none arrives', async () => {
  for (const name of ['A', 'B']) limited(name);
  h.proc('Other').emit({ type: 'alive' });
  looked.open();
  await send('A', 'the job'); // so the app knows that Work is full
  await h.waitFor(() => done('A'), 'A has moved');
  looked = gate();
  const now = Date.now() + 120_000; // the reading of Personal is old by now
  await h.close(true);
  await start({ dataDir: h.dataDir, now: () => now });
  limited('B');
  const sent = [send('B', 'one'), send('B', 'two'), tell('Other', 'B', 'three')];
  await wait();
  expect(prompts('B')).toEqual([]);
  looked.open();
  await Promise.all(sent);
  await h.waitFor(() => /one[^]*two[^]*three/.test([...prompts('B'), ...(h.proc('B')?.sentNow ?? [])].join()), 'all of it');
  await wait();
  const got = [...prompts('B'), ...h.proc('B').sentNow].join('\n');
  for (const text of ['one', 'two', 'three']) expect(got.split(text)).toHaveLength(2);
  expect([at('B'), (await transcript('B')).filter((i) => i.type === 'note' && i.text.startsWith('Moved from')).length]).toEqual(['Personal', 1]);
});

it('while it looks for an account for a message: after a stop none arrives and nothing moves, until the user writes again', async () => {
  for (const name of ['A', 'B']) h.proc(name).emit({ type: 'account_limit', resetsAt: FAR });
  await h.waitFor(() => ['A', 'B'].every((n) => h.chat(n).state === 'account_limit'), 'the limits');
  const sent = ['A', 'B'].flatMap((n) => [failure(send(n, 'one')), tell('Other', n, 'two')]);
  await wait();
  for (const name of ['A', 'B']) await h.cmd({ type: 'stop_chat', chatId: id(name) });
  const next = send('B', 'three'); // the look of the first ones has not ended yet
  await wait();
  looked.open();
  for (const [i, s] of sent.entries()) expect(await s).toContain(`stopped "${i < 2 ? 'A' : 'B'}"`);
  await next;
  await h.waitFor(() => prompts('B').length, 'its turn');
  await wait();
  expect([at('A'), h.chat('A').state, prompts('A')]).toEqual(['Work', 'stopped', []]);
  expect([at('B'), prompts('B')]).toEqual(['Personal', [expect.stringMatching(/three$/)]]);
});

it('while a cut turn moves: a message comes after it, a reading starts nothing besides, and a stop leaves it where it was', async () => {
  looked.open();
  const ends = { A: slowEnd('A'), B: slowEnd('B') };
  for (const name of ['A', 'B']) limited(name);
  await Promise.all([send('A', 'the job'), send('B', 'the job')]);
  await h.waitFor(() => ['A', 'B'].every((n) => h.proc(n).listeners.size === 1), 'both move');
  const sent = [send('A', 'also this'), failure(send('B', 'also this'))];
  await read('Work');
  await wait();
  expect(h.turns).toHaveLength(2);
  const stopped = h.cmd({ type: 'stop_chat', chatId: id('B') });
  for (const g of Object.values(ends)) g.open();
  await stopped;
  await h.waitFor(() => done('A') === 2, 'A goes on');
  await wait();
  expect(prompts('A')).toEqual(['the job', GO_ON, 'also this']);
  expect(await sent[1]).toContain('stopped "B"');
  expect([at('A'), at('B'), h.chat('B').state, prompts('B').length]).toEqual(['Personal', 'Work', 'stopped', 1]);
});

it.each([['move_chat_account', 'Personal'], ['start_fresh_chat', 'Work']] as const)('while the user has it %s: a message waits and arrives once, whatever limit it had', async (type, there) => {
  h.proc('A').emit({ type: 'account_limit', resetsAt: FAR });
  await rule('off');
  const ends = slowEnd('A');
  const moved = h.cmd({ type, chatId: id('A'), accountId: h.account('Personal').id } as never);
  await h.waitFor(() => h.proc('A').listeners.size === 1, 'its CLI ends');
  const sent = send('A', 'one');
  await wait();
  expect(prompts('A')).toEqual([]);
  full = {};
  ends.open();
  await Promise.all([moved, sent]);
  await h.waitFor(() => done('A') || h.turns.some((t) => t.chat === 'A' && t.result), 'its turn');
  await wait();
  expect([at('A'), prompts('A').length, h.chat('A').limitResetsAt]).toEqual([there, 1, null]);
  expect(prompts('A')[0]).toMatch(/one$/);
});

it('while the user moves it, a look for a message that has ended does not refuse it: the message arrives there', async () => {
  h.proc('A').emit({ type: 'account_limit', resetsAt: FAR });
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
  const ends = slowEnd('A');
  const sent = tell('Other', 'A', 'some news');
  await wait();
  const moved = h.cmd({ type: 'move_chat_account', chatId: id('A'), accountId: h.account('Personal').id });
  await wait();
  looked.open();
  await wait();
  ends.open();
  await moved;
  expect(await sent).toMatch(/it starts now/);
  await h.waitFor(() => prompts('A').length, 'its turn');
  await wait();
  expect([at('A'), prompts('A')]).toEqual(['Personal', [expect.stringMatching(/some news$/)]]);
});

it('a move by the user takes the chat off its limit and starts nothing: what waited goes in front of their next message', async () => {
  full = { Work: FAR, Personal: FAR };
  used = { Work: 100, Personal: 100 };
  looked.open();
  h.claude.silent = true;
  h.scripts.set('A', (_p, ctx) => (at('A') in full ? (ctx.emit({ type: 'account_limit', resetsAt: full[at('A')]! }), '') : 'done'));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  const there = at('A') === 'Work' ? 'Personal' : 'Work';
  const n = prompts('A').length;
  await h.cmd({ type: 'move_chat_account', chatId: id('A'), accountId: h.account(there).id });
  await wait();
  expect([h.chat('A').state, h.chat('A').limitResetsAt, prompts('A').length]).toEqual(['idle', null, n]);
  full = {};
  used = {};
  await rule('off');
  await send('A', 'go on');
  await h.waitFor(() => done('A'), 'its turn');
  expect(prompts('A').at(-1)).toMatch(/the job[^]*go on$/);
  expect(prompts('A')).toHaveLength(n + 1);
});

it('while it waits: a limit without a reset time is forgotten by a quit: the user hears once what waits, nothing starts, and messages go in front of the next one', async () => {
  await h.close();
  await start();
  h.claude.readLimits = async () => null; // nothing says when
  await h.setup({ A: 'Work', B: 'Work', C: 'Work', D: 'Work' });
  await rule('off');
  h.claude.silent = true;
  full = { Work: null };
  for (const name of ['A', 'D']) limited(name); // cut after some work
  h.scripts.set('B', (_p, ctx) => (ctx.emit({ type: 'account_limit', resetsAt: null }), ''));
  h.scripts.set('C', (_p, ctx) => (ctx.emit({ type: 'works' }), ctx.emit({ type: 'account_limit', resetsAt: null, model: 'sonnet' }), ''));
  const held = ['A', 'B', 'C', 'D'];
  for (const name of held) {
    await send(name, 'the job');
    await h.waitFor(() => h.chat(name).state === 'account_limit' && h.turns.at(-1)!.result === '', 'it waits');
  }
  await again();
  expect(held.map((n) => h.chat(n).state)).toEqual(held.map(() => 'idle'));
  await send('D', 'go on'); // so the user need not hear of it
  await h.waitFor(() => told().some((t) => t.startsWith('C ')), 'the word');
  await wait();
  expect(told().filter((t) => !t.startsWith('D '))).toEqual([
    '2 chats wait at their limit | Work does not say when it can work again. Work waits in A (cut off in its turn), B (1 message). Write to them to go on.',
    'C waits at its limit | Sonnet on Work does not say when it can work again. Work waits in C (cut off in its turn). Write to it to go on.',
  ]);
  expect(h.turns.map((t) => t.chat)).toEqual(['D']);
  await again();
  await wait(1_200);
  expect([told(), h.turns]).toEqual([[], []]);
  await send('B', 'go on');
  await h.waitFor(() => prompts('B').length, 'its turn');
  expect(prompts('B')).toEqual([expect.stringMatching(/^the job\n\ngo on$/)]);
});

// Without the rules, on accounts that say nothing by themselves: A's turn is cut after some work, B's before any.
async function bothWait(resetsAt: string | null, opts: Parameters<typeof startHarness>[0] = {}, atNight = false): Promise<void> {
  await h.close();
  await start(opts);
  if (!resetsAt) h.claude.readLimits = async () => null; // nothing says when
  await h.setup({ A: 'Work', B: 'Work' });
  await rule('off');
  if (atNight) await night(true);
  used = { Work: 100 };
  full = { Work: resetsAt };
  limited('A');
  h.scripts.set('B', (_p, ctx) => (at('B') in full ? (ctx.emit({ type: 'account_limit', resetsAt }), '') : 'done'));
  h.claude.silent = true;
  await Promise.all(['A', 'B'].map((n) => send(n, 'the job')));
  await h.waitFor(() => ['A', 'B'].every((n) => h.chat(n).state === 'account_limit') && h.turns.every((t) => t.result === ''), 'both wait');
}

it('while a cut turn waits without the rules and without a reset time: it starts nothing, and the user hears once how to go on', async () => {
  await bothWait(null, { limitRetryMs: 100 });
  await h.waitFor(() => prompts('B').length > 2, 'the tries of the message');
  expect(prompts('A')).toHaveLength(1);
  expect(told().filter((t) => t.startsWith('A '))).toEqual(['A hit the account limit | Work is at its limit.', 'A waits at its limit | Work does not say when it can work again. Work waits in A (cut off in its turn). Write to it to go on.']);
  full = {};
  await send('A', 'go on');
  await h.waitFor(() => done('A'), 'it goes on');
  expect(prompts('A')).toHaveLength(2);
});

it('one model is full and nobody says until when: a reading that does not name the model makes no reset time of the next try, and no news of room', async () => {
  await h.close();
  await start({ limitRetryMs: 500 });
  await h.setup({ A: 'Work' });
  await rule('off');
  h.claude.silent = true;
  h.scripts.set('A', (_p, ctx) => (ctx.emit({ type: 'works' }), ctx.emit({ type: 'account_limit', resetsAt: null, model: 'sonnet' }), ''));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit' && h.turns[0]?.result === '', 'it waits');
  await read('Work');
  expect(h.chat('A').limitResetsAt).toBeNull();
  await h.waitFor(() => told().length > 1, 'the word');
  expect(told()[1]).toMatch(/^A waits at its limit \| Sonnet on Work does not say when it can work again/);
});

it.each(['a new setting starts its CLI again', 'a new setting does, and the CLI is slow to start', 'the user has it go on with another model, and that is full too'])('while a cut turn waits without the rules and without a reset time: the user hears how to go on, also when %s', async (which) => {
  await h.close();
  await start({ limitRetryMs: 150 });
  h.claude.readLimits = async () => null; // nothing says when
  await h.setup({ A: 'Work' });
  await rule('off');
  const resume = which.includes('another model');
  h.scripts.set('A', async (_p, ctx) => {
    if (prompts('A').length === 1) ctx.emit({ type: 'works' });
    ctx.emit({ type: 'account_limit', resetsAt: null, ...(resume ? { model: h.chat('A').model! } : {}) });
    return '';
  });
  await send('A', 'the job');
  await h.waitFor(() => h.turns[0]?.result === '', 'the cut');
  await wait(10);
  const slow = gate();
  if (which.includes('slow')) h.claude.startGate = slow.promise;
  if (!resume) h.proc('A').setModel = (async () => 'restart') as never; // as Gemini's does
  await h.cmd({ type: 'set_model', chatId: id('A'), model: 'haiku', resume });
  const how = () => told().filter((t) => t.endsWith('Work waits in A (cut off in its turn). Write to it to go on.'));
  await h.waitFor(() => how().length, 'the word');
  slow.open();
  await wait(200);
  expect([prompts('A').slice(1), how().length]).toEqual([resume ? [GO_ON] : [], 1]);
});

it('without the rules: who asked hears of the limit, also when the reset time that it names has passed already', async () => {
  await rule('off');
  full = { Work: '2020-01-01T00:00:00Z' };
  limited('A');
  const answer = await h.engine.toolAsk(id('Other'), { chat: 'A', message: 'the job', reason: 'test' }).then((r) => r.text, (e: Error) => e.message);
  expect(answer).toBe("A's account (Work) is at its limit; when it resets is not known. Ask another chat."); // no text names a time that has passed
});

it.each(['a reading shows it', 'it is signed in again'])('while work waits without the rules: room before the reset time is told as a reset is, and starts nothing (%s)', async (how) => {
  await bothWait(FAR);
  const n = told().length;
  used = {};
  if (how === 'a reading shows it') {
    await wait(5); // a reading counts when it began after the rejection
    await read('Work');
  } else {
    for (const signedIn of [false, true]) {
      h.claude.probeAs.Work = { signedIn };
      await h.cmd({ type: 'rescan_accounts' });
    }
  }
  await h.waitFor(() => h.chat('A').state !== 'account_limit' && h.chat('B').state !== 'account_limit', 'the limit is off');
  await wait();
  expect(told().slice(n)).toEqual(['Work can work again | Work waits in A (cut off in its turn), B (1 message). Write to them to go on.']);
  expect(h.turns).toHaveLength(2);
});

it('while it waits: a reading that names one limit wipes nothing of the other, and frees the account only where no other can hold it', async () => {
  await h.close();
  let now = Date.parse('2026-12-20T12:00:00Z');
  await start({ now: () => now });
  h.claude.readLimits = async () => null;
  h.claude.silent = true;
  await h.setup({ A: 'Work', B: 'Work', Other: 'Personal' });
  await rule('order', ['Work']);
  const window = (usedPct: number, hours: number) => ({ usedPct, resetsAt: new Date(now + hours * 3_600_000).toISOString() });
  const reads = async (chat: string, fiveHour: LimitWindow | null, weekly: LimitWindow | null) => {
    now += 60_000;
    h.proc(chat).emit({ type: 'limits', fiveHour, weekly });
    await wait();
  };
  const known = (name: string) => h.engine.snapshot().limits.find((l) => l.accountId === h.account(name).id)!;
  const isFull = (name: string) => (h.engine as unknown as { readings: { accountFull(id: string): { full: boolean } } }).readings.accountFull(h.account(name).id).full;

  // The week is full: readings of the five hours alone leave it so, until it resets.
  const five = window(30, 72);
  const week = window(100, 60);
  full = { Work: week.resetsAt };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  await reads('B', five, week);
  full = {};
  for (const usedPct of [31, 32]) await reads('B', { ...five, usedPct }, null);
  expect(known('Work')).toMatchObject({ fiveHour: { usedPct: 32 }, weekly: week, blockedUntil: week.resetsAt });
  expect([isFull('Work'), prompts('A').length]).toEqual([true, 1]);
  now = Date.parse(week.resetsAt);
  await reads('B', { ...five, usedPct: 33 }, null);
  await h.waitFor(() => done('A'), 'it goes on');
  expect([known('Work').weekly, isFull('Work'), prompts('A').length]).toEqual([null, false, 2]);

  // Refused, and nobody knows by which limit: such readings do not say that it has room.
  h.proc('Other').emit({ type: 'account_limit', resetsAt: null });
  for (const usedPct of [30, 31]) await reads('Other', { ...five, usedPct }, null);
  expect(isFull('Personal')).toBe(true);
  now += 5 * 60_000;
  expect(isFull('Personal')).toBe(false);

  // Only ever one limit named, and that was the full one: room in it frees the account.
  await reads('Other', window(100, 4), null);
  expect(isFull('Personal')).toBe(true);
  await reads('Other', window(5, 5), null);
  expect(isFull('Personal')).toBe(false);
});

it('an account that is signed in again while its limits are read: they are read anew, and go on being read', async () => {
  await h.close();
  await start({ limitsPoll: { intervalMs: 20 } });
  const old = gate();
  let reads = 0;
  h.claude.readLimits = async (a) => {
    if (a.name !== 'Work') return null;
    if (++reads === 1) await old.promise;
    return { fiveHour: { usedPct: reads === 1 ? 90 : 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } };
  };
  void read('Work');
  await h.waitFor(() => reads === 1, 'the reading');
  for (const signedIn of [false, true]) {
    h.claude.probeAs.Work = { signedIn };
    await h.cmd({ type: 'rescan_accounts' });
  }
  await wait();
  old.open();
  await h.waitFor(() => reads > 3, 'the poll');
  expect(h.engine.snapshot().limits.find((l) => l.accountId === h.account('Work').id)?.fiveHour?.usedPct).toBe(5);
});

it('while it waits: a sign-out of its account that stops it names the work that is not done', async () => {
  await bothWait(FAR);
  const n = told().length;
  await h.cmd({ type: 'sign_out_account', accountId: h.account('Work').id, stopRunning: true });
  expect(['A', 'B'].map((x) => h.chat(x).state)).toEqual(['stopped', 'stopped']);
  expect(told().slice(n)).toEqual(['Signing out of Work stopped 2 chats with work waiting | Not done yet: A (cut off in its turn), B (1 message). Sign in to Work again or move them to another account, then write to them to go on.']);
  await wait();
  expect(h.turns).toHaveLength(2);
});

it('while it waits: nothing goes on by itself on an account that is signed out, and at its sign-in the work does', async () => {
  full = { Work: FAR, Personal: FAR };
  used = { Personal: 100 };
  looked.open();
  await read('Personal');
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  expect(at('A')).toBe('Work');
  full = {};
  h.claude.probeAs.Work = { signedIn: false };
  await h.cmd({ type: 'rescan_accounts' });
  await read('Personal');
  await wait();
  expect([h.chat('A').state, prompts('A').length]).toEqual(['account_limit', 1]);
  delete h.claude.probeAs.Work;
  await h.cmd({ type: 'rescan_accounts' });
  await h.waitFor(() => done('A'), 'it goes on');
  await wait();
  expect([at('A'), prompts('A')]).toEqual(['Work', ['the job', GO_ON]]);
});

it('while it waits, and the app looks where there is room again: the user moves it elsewhere, and hears that its work waits, not that it goes on', async () => {
  await h.close();
  let now = 0;
  await start({ now: () => Date.now() + now, accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  h.claude.silent = true;
  looked.open();
  await h.setup({ A: 'Work' });
  await rule('order', ['Work', 'Personal', 'Third']);
  limited('A', async () => {
    used = { Work: 100, Personal: 100, Third: 100 };
    await Promise.all(['Personal', 'Third'].map(read));
  });
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  now = 6 * 60_000; // the readings are old by now
  const third = gate();
  h.claude.readLimits = async (a) => (a.name === 'Third' && (await third.promise), { fiveHour: { usedPct: a.name === 'Personal' ? 5 : 100, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
  const n = told().length;
  await read('Personal');
  await wait();
  await h.cmd({ type: 'move_chat_account', chatId: id('A'), accountId: h.account('Third').id });
  third.open();
  await h.waitFor(() => told().length > n, 'the word');
  await wait();
  expect([at('A'), prompts('A').length]).toEqual(['Third', 1]);
  expect(told().slice(n)).toEqual(['A did not go on by itself | Work waits in A (cut off in its turn). Write to it to go on.']);
});

it('while it goes on by itself, and looks for an account once more: does its turn begin and end at the limit meanwhile, it waits there, and does not move without going on', async () => {
  await h.close();
  let now = 0;
  await start({ now: () => Date.now() + now });
  looked.open();
  await h.setup({ A: 'Work', B: 'Work', Other: 'Personal' });
  await rule('order');
  h.claude.silent = true;
  used = { Work: 100, Personal: 100 };
  h.scripts.set('A', (_p, ctx) => {
    if (prompts('A').length === 1) ctx.emit({ type: 'works' });
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
    return '';
  });
  await read('Personal');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  now = 6 * 60_000; // the readings are old by now
  looked = gate();
  used = { Personal: 5 };
  await read('Work');
  h.proc('B').emit({ type: 'account_limit', resetsAt: FAR }); // just before A's turn
  await wait();
  expect(prompts('A')).toHaveLength(1);
  await read('Work');
  await tell('Other', 'A', 'some news');
  await h.waitFor(() => h.turns.filter((t) => t.chat === 'A' && t.result === '').length === 2, 'its turn');
  await wait();
  looked.open();
  await wait(100);
  expect([at('A'), h.chat('A').state, prompts('A').length]).toEqual(['Work', 'account_limit', 2]);
});

it('while it waits: opened in a terminal, it is at no limit any more, and room starts nothing', async () => {
  full = { Work: FAR, Personal: FAR };
  used = { Personal: 100 };
  looked.open();
  await read('Personal');
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  h.claude.existing = [{ accountId: h.account('Work').id, sessionId: h.chat('A').sessionId!, cwd: path.dirname(h.repo), title: 'A', model: null, lastUsedAt: FAR, openElsewhere: true }];
  await h.waitFor(() => h.chat('A').openElsewhere, 'it is open there');
  expect(h.chat('A')).toMatchObject({ limitResetsAt: null });
  full = {};
  used = {};
  await Promise.all([read('Work'), read('Personal')]);
  await wait();
  expect(prompts('A')).toHaveLength(1);
});

it('Keep separate: a cut turn passes over such an account, and does not leave one, also not for another one of its group', async () => {
  await h.close();
  const more = ['Third', 'Fourth'].map((name) => ({ ...ACCOUNTS[1]!, name, configDir: `~/.claude-${name}` }));
  await start({ accounts: [...ACCOUNTS, ...more] });
  await h.setup({ A: 'Work', B: 'Personal' });
  separate('Personal', 'Third');
  await rule('order', ['Personal', 'Third', 'Fourth']);
  looked.open();
  full = { Work: FAR, Personal: FAR };
  for (const name of ['A', 'B']) limited(name);
  await Promise.all([send('A', 'the job'), send('B', 'the job')]);
  await h.waitFor(() => h.chat('B').state === 'account_limit' && ['finished_unread', 'account_limit'].includes(h.chat('A').state), 'both ends');
  await wait();
  expect([at('A'), done('A'), at('B'), prompts('B').length]).toEqual(['Fourth', 1, 'Personal', 1]);
});

it('Keep separate: a tell that waits for the move of a chat is refused without the name of its task, when that finishes meanwhile and a chat across the wall is in it', async () => {
  await h.close();
  await start({ accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  const { projectId } = await h.setup({ Lead: 'Work' });
  const task = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'Pay' });
  for (const [name, account] of [['W', 'Work'], ['Far', 'Personal']] as const) {
    await h.cmd({ type: 'open_chat', projectId, taskId: task.id, parentId: null, name, accountId: h.account(account).id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  }
  await h.waitFor(() => h.chats().every((c) => c.state === 'idle'), 'their CLIs');
  separate('Personal');
  const ends = slowEnd('W');
  const moved = failure(h.cmd({ type: 'move_chat_account', chatId: id('W'), accountId: h.account('Third').id }));
  await wait();
  const said = tell('Lead', 'W', 'the job');
  await wait();
  const finished = h.cmd({ type: 'finish_task', taskId: task.id, anyway: true });
  await wait();
  ends.open();
  await Promise.all([moved, finished]);
  expect(await said).toMatch(/^Its task is (finishing|done)\.$/);
});

it('with the rule off, a chat on an account that reads as full still gets a message: only the account itself says no', async () => {
  await rule('off');
  used = { Work: 100 };
  await read('Work');
  await send('A', 'one');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'its turn');
  expect(await tell('Other', 'A', 'two')).toMatch(/^Delivered/);
  await h.waitFor(() => prompts('A').length === 2, 'both turns');
  expect(at('A')).toBe('Work');
});

// The app with a clock of its own. begin: it starts, also again; work: Work uses 3 points in 5 minutes for so long.
function byTheClock() {
  const { dataDir } = h;
  let now = Date.now();
  const resets = new Date(now + 300 * 60_000).toISOString();
  used = { Work: 50 };
  const begin = async (between: (kept: Store) => void = () => {}): Promise<void> => {
    await h.close(true);
    const kept = new Store(dataDir);
    between(kept);
    kept.close();
    await start({ dataDir, now: () => now });
    h.claude.readLimits = async (a) => ({ fiveHour: { usedPct: used[a.name] ?? 5, resetsAt: resets }, weekly: { usedPct: 5, resetsAt: FAR } });
  };
  const work = async (minutes: number): Promise<void> => {
    for (let m = 0; m < minutes; m += 5) {
      now += 5 * 60_000;
      used.Work! += 3;
      await read('Work');
    }
  };
  return { begin, work, resets };
}
const warned = () => told().filter((t) => t.startsWith('Work will be used up at about '));

it('a limit that will be used up before it resets: said once, to who has a chat at work that stops there, and kept over a restart', async () => {
  const { begin, work, resets } = byTheClock();
  const pace = () => h.engine.snapshot().limits.find((l) => l.accountId === h.account('Work').id)!.pace;
  const listed = () => JSON.parse(h.engine.toolListChats(id('Other')).text).limitsLeft.map((l: { fullAtThisPace?: string }) => l.fullAtThisPace);
  await begin();
  const turn = gate();
  h.scripts.set('A', () => turn.promise.then(() => 'done'));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'working', 'its turn');

  await work(40); // the rule moves A to Personal then
  expect(pace()).toMatchObject([{ window: 'fiveHour', model: null, resetsAt: resets }]);
  expect(listed()).toEqual([expect.stringMatching(/^fiveHour at \S+Z, in \d+ min$/), undefined]);
  expect(warned()).toEqual([]);
  await rule('off');
  await work(10);
  expect(warned()).toEqual([expect.stringMatching(/A works on it\./)]);
  await work(10);
  expect(warned()).toHaveLength(1);
  turn.open();
  await h.waitFor(() => done('A'), 'its end');

  await begin();
  h.scripts.set('A', () => new Promise(() => {}));
  await send('A', 'more');
  await h.waitFor(() => h.chat('A').state === 'working', 'its turn');
  await work(10);
  expect(pace()).toHaveLength(1);
  expect(warned()).toEqual([]);
  // At the limit it is no forecast any more.
  used.Work = 97;
  await work(5);
  expect(pace()).toBeUndefined();
});

it.each(['another account has room at once', 'it waits for the reset'])('a message typed during a turn that hits the limit before any work shows once in the transcript (%s)', async (then) => {
  const waits = then !== 'another account has room at once';
  if (waits) {
    full.Personal = FAR;
    used = { Work: 100, Personal: 100 };
  }
  looked.open();
  h.claude.silent = true; // no work before the limit
  const hits = gate();
  h.scripts.set('A', async (_p, ctx) => {
    if (!(at('A') in full)) return 'done';
    await hits.promise;
    ctx.emit({ type: 'account_limit', resetsAt: full[at('A')]! });
    return '';
  });
  await send('A', 'the job');
  await h.waitFor(() => prompts('A').length, 'its turn');
  h.proc('A').emit({ type: 'typed', text: 'typed here' });
  hits.open();
  if (waits) {
    await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
    full = {};
    used = {};
    await wait(5); // a reading counts when it began after the rejection
    await read('Work');
  }
  await h.waitFor(() => done('A'), 'it goes on');
  expect(prompts('A').at(-1)).toMatch(/the job\n\ntyped here$/);
  expect((await transcript('A')).flatMap((i) => (i.type === 'user_text' ? [i.text] : []))).toEqual(['the job', 'typed here']);
});

it.each(['order', 'off'] as const)('a second message to a chat at its limit gives no second notification of the same limit, but a new limit does (rule: %s)', async (mode) => {
  await rule(mode);
  full = { Work: FAR, Personal: FAR };
  used = { Personal: 100 };
  looked.open();
  await read('Personal');
  const refuses = () => {
    h.claude.silent = true; // no work before the limit
    h.scripts.set('A', (_p, ctx) => (at('A') in full ? (ctx.emit({ type: 'account_limit', resetsAt: FAR }), '') : 'done'));
  };
  refuses();
  const hits = () => told().filter((t) => t.startsWith('A hit')).length;
  for (const text of ['one', 'two', 'three', 'four']) {
    if (text === 'four') {
      await again();
      refuses();
    }
    await send('A', text);
    await wait();
    await h.waitFor(() => h.chat('A').state === 'account_limit', text);
    expect(hits(), text).toBe(text === 'four' ? 0 : 1);
  }
  full = {};
  used = {};
  await wait(5); // a reading counts when it began after the rejection
  await read(at('A'));
  await send('A', 'five');
  await h.waitFor(() => done('A') && row('five').status === 'delivered' && h.chat('A').state === 'finished_unread', 'room');
  full = { Work: FAR, Personal: FAR };
  used = { Work: 100, Personal: 100 };
  await send('A', 'six');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'full again');
  await wait();
  expect(hits()).toBe(1);
});

it('a turn that did some work and is cut by the same limit as before is told', async () => {
  await rule('off');
  limited('A');
  await send('A', 'one');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
  await wait();
  const n = told().length;
  await send('A', 'go on');
  await h.waitFor(() => prompts('A').length === 2 && h.chat('A').state === 'account_limit', 'the limit again');
  await wait();
  expect(told().slice(n)).toEqual([expect.stringMatching(/^A hit the account limit/)]);
});

it('no text names a reset time that has passed', async () => {
  await h.close();
  const now = { ms: Date.now() };
  await start({ now: () => now.ms });
  looked.open();
  await h.setup({ A: 'Work', Other: 'Personal' });
  await rule('off');
  h.claude.readLimits = async () => null; // nothing else says when
  const reset = new Date(now.ms + 60_000).toISOString();
  full = { Work: reset, Personal: reset };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit' && h.turns.at(-1)!.result === '', 'the limit');
  now.ms += 62_000; // it is over, but the CLI still says so
  const [n, before] = [told().length, prompts('A').length];
  const asked = h.engine.toolAsk(id('Other'), { chat: 'A', message: 'a question', reason: 'test' }).then((r) => r.text);
  await h.waitFor(() => prompts('A').length > before && h.turns.at(-1)!.result === '', 'refused again');
  expect(await asked).toContain('is at its limit; when it resets is not known');
  await wait();
  const texts = [...told().slice(n), await asked, String(h.chat('A').limitResetsAt)].join('\n');
  for (const passed of [reset, dayClock(Date.parse(reset))]) expect(texts).not.toContain(passed);
});

it('when the app closes after a chat has read a tell: who sent it reads that no reply comes, once, and nothing starts', async () => {
  h.scripts.set('A', async (_p, ctx) => {
    ctx.emit({ type: 'works' });
    await new Promise(() => {}); // still at it when the app closes
    return '';
  });
  expect(await tell('Other', 'A', 'the job')).toMatch(/^Delivered/);
  await h.waitFor(() => h.engine.snapshot().messages.some((m) => m.text === 'the job' && m.status === 'delivered'), 'read');
  await again();
  await wait();
  expect(h.turns).toEqual([]);
  await send('Other', 'go on');
  await h.waitFor(() => done('Other') || prompts('Other').length, 'its turn');
  expect(prompts('Other')[0]).toMatch(/\[Note from the app\] The app closed before "A"[^]*It said: the job[^]*go on$/);
  await again();
  await send('Other', 'and on');
  await h.waitFor(() => prompts('Other').length, 'its next turn');
  expect(prompts('Other')[0]).toBe('and on');
});

// Lead, on an account of its own, has work for A, which stands at its limit without any.
async function fullChat(resetsAt: string | null, mode: 'order' | 'off' = 'order', opts: Parameters<typeof startHarness>[0] = {}, model?: string): Promise<void> {
  await h.close();
  await start({ accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }], ...opts });
  h.claude.readLimits = async (a) => (a.name in full ? null : { fiveHour: { usedPct: 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR } });
  full = { Work: resetsAt, Personal: resetsAt };
  if (!opts.dataDir) await h.setup({ A: 'Work', Lead: 'Third', P: 'Personal' });
  await rule(mode);
  h.claude.silent = true;
  for (const name of ['A', 'P']) h.scripts.set(name, (_p, ctx) => (at(name) in full ? (ctx.emit({ type: 'account_limit', resetsAt: full[at(name)]!, model }), '') : 'done'));
  h.scripts.set('Lead', () => 'read');
  for (const name of ['A', 'P']) h.proc(name).emit({ type: 'account_limit', resetsAt, model });
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
}
const heard = () => [...prompts('Lead'), ...h.proc('Lead').sentNow].join('\n');
const row = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text)!;

it.each(['a reading shows room', 'the same after the user started it fresh', 'the reset passes', 'the user moves it', 'the user gives it another model', 'another chat asks it later'])('a tell to a chat at its limit waits, goes in once, and its reply comes back: %s', async (how) => {
  const now = { ms: Date.now() }; // a clock that only this test moves; the timers run on
  const reset = new Date(now.ms + 400).toISOString();
  await fullChat(reset, 'order', { now: () => now.ms }, how === 'the user gives it another model' ? 'sonnet' : undefined);
  const [n, hits] = [h.turns.length, told().length];
  expect(await tell('Lead', 'A', 'the job')).toMatch(new RegExp(`is at its limit until ${reset}\\. Your message waits there and goes in by itself as soon as an account has room\\.`));
  await wait();
  if (how.includes('fresh')) await h.cmd({ type: 'start_fresh_chat', chatId: id('A') });
  await wait();
  expect([h.chat('A').state, row('the job').status, h.turns.length, told().length]).toEqual(['account_limit', 'queued', n, hits]);
  full = {};
  now.ms += how === 'the reset passes' || how === 'another chat asks it later' ? 1_500 : 10; // a reading counts when it began after the rejection
  if (how === 'a reading shows room' || how.includes('fresh')) await read('Work');
  else if (how === 'the user moves it') await h.cmd({ type: 'move_chat_account', chatId: id('A'), accountId: h.account('Third').id });
  else if (how === 'the user gives it another model') await h.cmd({ type: 'set_model', chatId: id('A'), model: 'haiku' });
  else if (how === 'another chat asks it later') await h.engine.toolAsk(id('P'), { chat: 'A', message: 'a question', reason: 'test' });
  await h.waitFor(() => /\[Reply to your message\][^]*done/.test(heard()), 'the reply');
  await wait();
  expect(prompts('A').filter((p) => p.includes('the job'))).toHaveLength(1);
  expect((await transcript('A')).filter((i) => i.type === 'user_text' && i.text.includes('the job'))).toHaveLength(1);
  expect(row('the job').status).toBe('answered');
  expect(prompts('Lead')).toHaveLength(1);
});

it.each([
  ['with the rules, and nobody says when', 'order', null, /is at its limit; when it resets is not known\. Your message waits there and goes in by itself/],
  ['without the rules', 'off', FAR, /is at its limit until 2099-01-01T00:00:00Z\. Your message waits there and goes in with the next message that "A" gets once it has room/],
] as const)('a tell to a chat at its limit says the truth about its wait: %s', async (_which, mode, resetsAt, says) => {
  await fullChat(resetsAt, mode);
  const text = await tell('Lead', 'A', 'the job');
  expect(text).toMatch(says);
  const asked = await h.engine.toolAsk(id('Lead'), { chat: 'A', message: 'a question', reason: 'test' });
  expect(asked).toMatchObject({ isError: true, text: `${text.split('. Your message')[0]}. Ask another chat.` });
  expect(row('a question').status).toBe('failed');
  if (mode === 'order') return;
  const n = told().length;
  full = {};
  await read('Work');
  await h.waitFor(() => told().length > n, 'the word');
  await wait();
  expect(told().slice(n)).toEqual(['Work can work again | Work waits in A (1 message). Write to it to go on.']);
  expect(prompts('A')).toEqual([]);
  await send('A', 'go on');
  await h.waitFor(() => /\[Reply to your message\]/.test(heard()), 'the reply');
  expect(prompts('A')).toEqual([expect.stringMatching(/the job\n\ngo on$/)]);
});

it.each(['with the app open', 'while it is closed'])('a tell that waits at a limit survives a restart, which starts nothing by itself: the reset passes %s', async (when) => {
  const now = { ms: Date.now() };
  const reset = new Date(now.ms + 400).toISOString();
  await fullChat(reset, 'order', { now: () => now.ms });
  await tell('Lead', 'A', 'the job');
  const { dataDir } = h;
  await h.close(true);
  if (when === 'while it is closed') now.ms += 1_500;
  await start({ dataDir, now: () => now.ms, accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  await wait(60);
  expect([h.turns, row('the job').status]).toEqual([[], 'queued']);
  if (when === 'while it is closed') {
    await h.waitFor(() => told().length, 'the word');
    expect(told()).toEqual(['Work can work again | Work waits in A (1 message). Write to it to go on.']);
    await wait();
    expect(h.turns).toEqual([]);
    return;
  }
  now.ms += 1_500;
  await h.waitFor(() => row('the job').status === 'answered' && prompts('Lead').length, 'it goes in, and the reply comes back');
  expect([prompts('A').length, prompts('Lead')]).toEqual([1, [expect.stringMatching(/^\[Reply to your message\]/)]]);
});

it.each(['has room by then', 'is still full'])('a tell that waited over a restart goes in when the user starts the chat, whose account %s', async (which) => {
  await fullChat(FAR, 'off');
  await tell('Lead', 'A', 'the job');
  const { dataDir } = h;
  await h.close(true);
  await start({ dataDir, accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  if (which === 'has room by then') full = {};
  h.claude.silent = true;
  h.scripts.set('A', (_p, ctx) => (at('A') in full ? (ctx.emit({ type: 'account_limit', resetsAt: FAR }), '') : 'done'));
  await h.cmd({ type: 'restart_chat', chatId: id('A') });
  await h.waitFor(() => prompts('A').length === 1, 'its turn');
  if (which === 'is still full') {
    await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
    expect(row('the job').status).toBe('queued');
    full = {};
    await wait(5); // a reading counts when it began after the rejection
    await read('Work');
    await h.waitFor(() => told().includes('Work can work again | Work waits in A (1 message). Write to it to go on.'), 'the word');
    expect(prompts('A')).toHaveLength(1);
    await send('A', 'go on');
  }
  await h.waitFor(() => row('the job').status === 'answered', 'the reply');
});

it.each([
  ['the chat is removed', /not delivered: The user removed "A" from the app\. It said: the job/, 'failed'],
  ['its project closes', /not delivered: .*project.* It said: the job/, 'failed'],
  ['its task is finished', /not delivered: The user stopped "W" to finish the task "Pay"\. It said: the job/, 'failed'],
  ['a wall goes up between the accounts', /not delivered: .*separate.* It said: the job/i, 'failed'],
  ['the user stops the chat', /\[No reply to your message to "A"\] The user stopped "A"\. It had not begun with your message, which waits for its next turn/, 'queued'],
])('a tell that waits at a limit does not go in, and who sent it hears why, when %s', async (what, note, status) => {
  await fullChat(FAR);
  if (what === 'its project closes') {
    const side = path.join(path.dirname(h.repo), 'side');
    git(path.dirname(h.repo), 'clone', '--quiet', h.origin, side);
    const other = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Side', repoPath: side, baseBranch: 'main' });
    await h.cmd({ type: 'open_chat', projectId: other.id, taskId: null, parentId: null, name: 'Boss', accountId: h.account('Third').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    h.scripts.set('Boss', () => 'read');
  }
  const task = what === 'its task is finished' ? await h.cmd<{ id: string }>({ type: 'create_task', projectId: h.chat('A').projectId, name: 'Pay' }) : null;
  if (task) {
    await h.cmd({ type: 'open_chat', projectId: h.chat('P').projectId, taskId: task.id, parentId: null, name: 'W', accountId: h.account('Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    limited('W');
    await h.waitFor(() => h.chat('W').state === 'idle', 'its CLI');
    h.proc('W').emit({ type: 'account_limit', resetsAt: FAR });
  }
  const [from, to] = [what === 'its project closes' ? 'Boss' : 'Lead', task ? 'W' : 'A'];
  expect(await tell(from, id(to), 'the job')).toContain('Your message waits there');
  if (what === 'the chat is removed') await h.cmd({ type: 'remove_chat', chatId: id('A') });
  else if (what === 'its project closes') await h.cmd({ type: 'remove_project', projectId: h.chat('A').projectId });
  else if (task) await h.cmd({ type: 'finish_task', taskId: task.id, anyway: true });
  else if (what === 'the user stops the chat') await h.cmd({ type: 'stop_chat', chatId: id('A') });
  else {
    // Seen only when the message is about to go in: nothing looks through the queues here, as the app does when Setup saves this.
    const lead = h.account('Third');
    const consent = { accountId: lead.id, decidedAt: FAR, choices: {}, separate: true, group: `separate:${lead.id}` };
    (h.engine as unknown as { sharingConsent: unknown }).sharingConsent = parseSharingConsent(JSON.stringify({ accounts: { [normalizedAccountKey(lead, h.dataDir)]: consent } }));
  }
  full = {};
  await read('Work');
  await wait();
  expect(row('the job').status).toBe(status);
  await send(from, 'go on');
  await h.waitFor(() => prompts(from).at(-1)?.endsWith('go on'), 'its next turn');
  expect(prompts(from).join('\n')).toMatch(note);
  expect(prompts(to).join()).not.toContain('the job');
});

it.each(['with the rules', 'without the rules', 'without the rules, and nobody says when'])('two chats at their limit that tell each other start nothing again and again: %s', async (which) => {
  // Every account refuses each turn after some work, in which the chat tells the other one, and says that it has room.
  const on = which === 'with the rules';
  await fullChat(which === 'without the rules' ? FAR : null, on ? 'order' : 'off', { limitRetryMs: 400, loopMessages: 6 });
  const begun: Record<string, number[]> = { A: [], P: [] };
  for (const [name, other] of [['A', 'P'], ['P', 'A']] as const) {
    h.scripts.set(name, async (_p, ctx) => {
      begun[name]!.push(Date.now());
      ctx.emit({ type: 'works' });
      if (at(name) in full) {
        void tell(name, other, `news of ${name}`); // the call may wait for the user in the end
        await wait(5);
        ctx.emit({ type: 'account_limit', resetsAt: full[at(name)]! });
        return '';
      }
      return 'done';
    });
  }
  h.claude.readLimits = async () => ({ fiveHour: { usedPct: 1, resetsAt: FAR }, weekly: { usedPct: 1, resetsAt: FAR } });
  expect(await tell('A', 'P', 'news of A')).toContain('Your message waits there');
  expect(await tell('P', 'A', 'news of P')).toContain('Your message waits there');
  if (!on) {
    await wait(900);
    expect(h.turns).toEqual([]);
    if (which !== 'without the rules') expect(told().filter((t) => t.includes('Work waits in'))).toHaveLength(2); // the user hears of each, once
    return;
  }
  for (const until = Date.now() + 2_500; Date.now() < until; await wait(10)) await Promise.all(['Work', 'Personal'].map(read));
  const news = h.engine.snapshot().messages.filter((m) => m.kind === 'tell').length;
  // In any limitRetryMs the app starts a chat once, and has its cut turn go on once on each of the two accounts.
  for (const times of Object.values(begun)) expect(Math.max(...times.map((t) => times.filter((x) => x >= t && x < t + 380).length))).toBeLessThanOrEqual(3);
  expect(begun.A!.length).toBeGreaterThan(1);
  expect(news).toBeLessThanOrEqual(6); // then the user is asked whether they may go on
  // With room at last each reads what waits, and the replies: all of it ends.
  full = {};
  await h.waitFor(() => done('A') && done('P'), 'both go on');
  await wait(600);
  const n = h.turns.length;
  await wait(900);
  expect(h.turns).toHaveLength(n);
});

it.each([
  ['has room', async () => {}, ' Start new chats on another account, or move one between two turns.'],
  ['is full too', async () => void ((used.Personal = 100), await read('Personal')), ''],
  ['is not allowed by the rules of the chat', () => rule('off', ACCOUNTS.map((a) => a.name), ['Work']), ''],
  ['is kept separate', async () => separate('Personal'), ' Start new chats on another account.'],
])('the warning says only what can be done: the other account %s', async (_, given, advice) => {
  const { begin, work } = byTheClock();
  await begin();
  await rule('off');
  await given();
  h.scripts.set('A', () => new Promise(() => {}));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'working', 'its turn');
  await work(40);
  expect(warned().map((t) => t.split('A works on it.')[1])).toEqual([advice]);
});

it.each(['{"cut', 'null', `{"Work":{"fiveHour":{"resetsAt":${Date.parse(FAR)}}}}`])('settings of the app that are damaged (%s) count as missing: it starts, and reads limits', async (damaged) => {
  const { begin, work } = byTheClock();
  const account = h.account('Work').id;
  await begin((kept) => {
    for (const key of ['limitCuts', 'limitEnded', 'contextWindows', 'startedRuns', 'limitPace', 'owedTells', 'same-work', 'claudeAppEarlier', 'useCut', 'useLate x']) kept.putSetting(key, damaged.replace('Work', account));
  });
  await work(5);
  expect(h.engine.snapshot().limits.find((l) => l.accountId === account)!.fiveHour!.usedPct).toBe(53);
});

const HOUR = 3_600_000;
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
// What a reading says of an account from here on: how full its 5 hours are, and until when Sonnet is full there.
function reads(says: Record<string, { fiveHour?: number; sonnetUntil?: string }>, resetsAt = FAR): void {
  h.claude.readLimits = async ({ name }) => {
    const { fiveHour = 5, sonnetUntil } = says[name] ?? {};
    return { fiveHour: { usedPct: fiveHour, resetsAt }, weekly: { usedPct: 5, resetsAt: FAR }, ...(sonnetUntil ? { models: { sonnet: { usedPct: 100, resetsAt: sonnetUntil } } } : {}) };
  };
}

it.each([['with a reset time', FAR], ['without one', null]])('while it waits, and no account has room by what is known: what the user writes is tried, once, and nothing again before they write or a reading comes (refused %s)', async (_how, resetsAt) => {
  await h.close();
  await start({ limitRetryMs: 100 });
  await h.setup({ A: 'Work', Other: 'Personal' });
  await rule('order');
  h.claude.silent = true;
  looked.open();
  reads({ Work: { fiveHour: 100 }, Personal: { fiveHour: 100 } });
  await Promise.all([read('Work'), read('Personal')]);
  expect(await failure(send('A', 'one'))).toMatch(/^No allowed account has limit left/);
  h.scripts.set('A', (_p, ctx) => ('Work' in full ? (ctx.emit({ type: 'account_limit', resetsAt }), '') : 'done'));
  for (const [i, text] of ['two', 'three'].entries()) {
    await send('A', text);
    await h.waitFor(() => prompts('A').length === i + 1 && h.chat('A').state === 'account_limit', 'the try, refused');
    await wait(600); // six times as long as the app waits between its own tries
    expect(prompts('A')).toHaveLength(i + 1);
  }
  full = {}; // it answers again, and no reading says so
  for (const [i, text] of ['four', 'five'].entries()) {
    await send('A', text);
    await h.waitFor(() => done('A') === i + 1, 'its turn');
    await wait();
  }
  expect(await tell('Other', 'A', 'some news')).toMatch(/is at its limit|No allowed account/); // only the user's word is a try
  await wait(300);
  expect([at('A'), prompts('A').length]).toEqual(['Work', 4]);
  expect((await transcript('A')).filter((i) => i.type === 'note' && /^Work reads as full until .* may use paid extra usage/.test(i.text))).toHaveLength(1);
});

it('a try that worked counts for that limit only: at the next one the user first hears that there is no room', async () => {
  await h.close();
  let shift = 0;
  await start({ now: () => Date.now() + shift });
  await h.setup({ A: 'Work', Other: 'Personal' });
  await rule('order');
  looked.open();
  full = {};
  limited('A');
  const both = async (fiveHour: number, resetsAt: string) => {
    reads({ Work: { fiveHour }, Personal: { fiveHour } }, resetsAt);
    await Promise.all([read('Work'), read('Personal')]);
  };
  const goesIn = async (text: string, n: number) => {
    await send('A', text);
    await h.waitFor(() => done('A') === n, 'its turn');
    await wait();
  };
  await both(100, soon(HOUR));
  await failure(send('A', 'one'));
  await goesIn('two', 1);
  shift = 2 * HOUR; // that limit is over
  await both(5, soon(4 * HOUR));
  await goesIn('three', 2);
  shift = 3 * HOUR;
  await both(100, soon(4 * HOUR));
  expect(await failure(send('A', 'four'))).toMatch(/^No allowed account has limit left/);
  await wait();
  expect(done('A')).toBe(2);
});

it.each(['written in the app', 'typed on its screen', 'typed, and only a refusal says that it is full'])("a user's try that works at the limit of a model starts nothing that waits in another chat, and is no word of room (%s)", async (how) => {
  looked.open();
  const until = soon(50 * HOUR);
  const refusal = how.includes('refusal');
  reads({ Work: refusal ? {} : { sonnetUntil: until }, Personal: { sonnetUntil: until } });
  await Promise.all(['Work', 'Personal'].map(read));
  h.scripts.set('A', (_p, ctx) => (prompts('A').length > 1 ? 'done' : (ctx.emit({ type: 'works' }), ctx.emit({ type: 'account_limit', resetsAt: until, model: 'sonnet' }), '')));
  if (!refusal) await failure(send('A', 'one'));
  await send('A', 'the job');
  await h.waitFor(() => prompts('A').length === 1 && h.chat('A').state === 'account_limit', 'its cut turn waits');
  if (how.startsWith('typed')) {
    h.proc('B').emit({ type: 'typed', text: 'only B may spend' });
    await wait();
    h.proc('B').emit({ type: 'works' });
    h.proc('B').emit({ type: 'turn_end', resultText: 'done', usage: { costUsd: 0, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, contextTokens: null, contextWindow: null } });
    await h.waitFor(() => h.chat('B').state === 'finished_unread', 'the try');
  } else {
    h.scripts.set('B', () => 'done');
    await failure(send('B', 'one'));
    await send('B', 'only B may spend');
    await h.waitFor(() => done('B') === 1, 'the try');
  }
  await wait(300);
  expect([h.chat('A').state, prompts('A').length]).toEqual(['account_limit', 1]);
  expect(told().filter((t) => t.includes('can work again'))).toEqual([]);
});

it('does not go to an account where its own model is full: not with a cut turn, which waits for the first one with room for it, and not as a new chat', async () => {
  await h.close();
  await start({ accounts: [...ACCOUNTS, { ...ACCOUNTS[1]!, name: 'Third', configDir: '~/.claude-third' }] });
  await h.setup({ A: 'Work', B: 'Work' });
  const [hour, days] = [soon(HOUR), soon(72 * HOUR)];
  reads({ Personal: { sonnetUntil: days } });
  await Promise.all(['Work', 'Personal', 'Third'].map(read));
  full = { Work: hour };
  for (const name of ['A', 'B']) limited(name);
  await rule('order', ['Personal']);
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  expect([at('A'), h.chat('A').limitResetsAt]).toEqual(['Work', hour]);
  await rule('order', ['Personal', 'Third']);
  await send('B', 'the job');
  await h.waitFor(() => done('B'), 'it goes on');
  expect([at('B'), told().filter((t) => t.startsWith('B moved to ')).length]).toEqual(['Third', 1]);
  const rules = h.engine.snapshot().rules.find((r) => r.scope.level === 'app')!;
  await h.cmd({ type: 'set_rules', rules: { ...rules, defaults: { ...rules.defaults, accountId: h.account('Work').id } } });
  h.engine.toolOpenChat(id('A'), { name: 'New', purpose: 'helps', reason: 'test' });
  expect(at('New')).toBe('Third');
  h.engine.toolOpenChat(id('A'), { name: 'Named', purpose: 'helps', reason: 'test', model: 'haiku' });
  expect(at('Named')).toBe('Personal'); // only Sonnet is full there
});

it('names the reset of another account as that, not as the reset of its own', async () => {
  looked.open();
  const [work, personal] = [soon(117 * HOUR), soon(25 * HOUR)];
  reads({ Work: { sonnetUntil: work }, Personal: { sonnetUntil: personal } });
  await Promise.all(['Work', 'Personal'].map(read));
  const when = dayClock(Date.parse(personal));
  expect(await failure(send('A', 'the job'))).toBe(`No allowed account has room for Sonnet (earliest reset ${when}). Switch to another model on Work to continue.`);
  expect(await tell('Other', 'A', 'some news')).toContain(`A's model (Sonnet) on Work is at its limit; the first account that it may use has room again at ${personal}`);
});

it('names no reset of an account that may never take the chat, and goes on when one that may has room', async () => {
  await h.close();
  const [work, gem] = [soon(1_500), soon(500)];
  await start({
    accounts: [...ACCOUNTS, { name: 'Gem', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } }],
    geminiLimits: async () => ({ fiveHour: { usedPct: 100, resetsAt: gem }, weekly: { usedPct: 5, resetsAt: FAR } }),
  });
  looked.open();
  await h.setup({ A: 'Work' });
  await rule('order', ['Work', 'Gem']); // for a limit of Sonnet only an account with Sonnet will do
  await read('Gem');
  h.scripts.set('A', (_p, ctx) => (Date.now() < Date.parse(work) ? (ctx.emit({ type: 'works' }), ctx.emit({ type: 'account_limit', resetsAt: work, model: 'sonnet' }), '') : 'done'));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  expect(h.chat('A').limitResetsAt).toBe(work);
  expect(told().at(-1)).toContain(`(earliest reset ${dayClock(Date.parse(work))})`);
  await h.waitFor(() => done('A') === 1, 'it goes on');
  expect([at('A'), prompts('A').length]).toEqual(['Work', 2]);
});

it('at the limit of its account it names and waits for the reset of that, though its model is full there for longer', async () => {
  looked.open();
  const reset = soon(1_500);
  reads({ Work: { fiveHour: 100, sonnetUntil: soon(120 * HOUR) } }, reset);
  await read('Work');
  h.claude.readLimits = async () => null; // no reading wakes it
  await rule('order', ['Work']);
  expect(await failure(send('A', 'the job'))).toBe(`No allowed account has limit left (earliest reset ${dayClock(Date.parse(reset))}).`);
  expect(h.chat('A')).toMatchObject({ limitModel: null, limitResetsAt: reset });
  await tell('Other', 'A', 'some news');
  await h.cmd({ type: 'set_model', chatId: id('A'), model: 'haiku' });
  await h.waitFor(() => prompts('A').some((p) => p.includes('some news')), 'it goes on');
  expect(Date.now()).toBeGreaterThan(Date.parse(reset));
});

it('a chat whose account is gone from accounts.json does not keep the others at their limit', async () => {
  looked.open();
  h.claude.readLimits = async () => null;
  await rule('off');
  full = { Work: soon(3_000), Personal: soon(3_000) };
  for (const name of ['A', 'Other']) {
    limited(name);
    await send(name, 'the job');
    await h.waitFor(() => h.chat(name).state === 'account_limit', 'it waits');
  }
  await rule('order', ['Personal']);
  const { dataDir } = h;
  await h.close(true);
  h = await startHarness({ accounts: [ACCOUNTS[1]!], askWaitMs: 100, dataDir });
  await h.waitFor(() => prompts('Other').length > 0, 'the other one goes on'); // an error in its timer would fail this run
});

it('marks a time that is only its own next try, as nobody has named the reset, also after a restart', async () => {
  looked.open();
  h.claude.readLimits = async () => null;
  await rule('order', ['Work']);
  const of = (name: string) => h.engine.snapshot().limits.find((l) => l.accountId === h.account(name).id)!;
  h.proc('Other').emit({ type: 'account_limit', resetsAt: FAR });
  expect(of('Personal')).not.toHaveProperty('blockedGuess');
  full = { Work: null };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  h.proc('B').emit({ type: 'account_limit', resetsAt: null, model: 'sonnet' });
  h.proc('B').emit({ type: 'limits', fiveHour: { usedPct: 100, resetsAt: null }, weekly: null }); // it is full, and does not say until when
  const marked = () => expect([of('Work').blockedGuess, of('Work').models?.sonnet?.blockedGuess, h.chat('A').limitGuess]).toEqual([true, true, true]);
  marked();
  const { dataDir } = h;
  await h.close(true);
  h = await startHarness({ accounts: ACCOUNTS, askWaitMs: 100, dataDir });
  marked();
  expect(await tell('Other', 'A', 'some news')).toMatch(/^(?!.*(until|earliest)).*(limit)/);
});

it.each(['its model, and the account is full by now', 'the 5 hours, and the week is full too'])('without the rules: a reset gives no word that it can work again while something else there is still full (%s)', async (which) => {
  await rule('off');
  const [reset, later] = [soon(500), soon(HOUR)];
  h.scripts.set('A', (_p, ctx) => {
    ctx.emit({ type: 'works' });
    if (which.startsWith('its model')) ctx.emit({ type: 'account_limit', resetsAt: reset, model: 'sonnet' });
    else {
      ctx.emit({ type: 'limits', fiveHour: { usedPct: 100, resetsAt: reset }, weekly: { usedPct: 100, resetsAt: later } });
      ctx.emit({ type: 'account_limit', resetsAt: reset });
    }
    return '';
  });
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  if (which.startsWith('its model')) h.proc('B').emit({ type: 'account_limit', resetsAt: later });
  await wait(1_800);
  expect(h.chat('A')).toMatchObject({ state: 'account_limit', limitResetsAt: later, limitModel: null });
  expect(told().filter((t) => t.includes('can work again'))).toEqual([]);
});

it('while it waits: a clock that is set back does not leave it at its limit after the reset', async () => {
  await h.close();
  let shift = 0;
  await start({ now: () => Date.now() + shift });
  await h.setup({ A: 'Work' });
  await rule('off');
  full = { Work: soon(200) };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  shift = -1_200;
  await h.waitFor(() => told().some((t) => t.startsWith('Work can work again')), 'the word');
  expect(h.chat('A').state).not.toBe('account_limit');
});

it('while chats work on an account, the limits of its models are read as often as else, and count as old until then', async () => {
  await h.close();
  let shift = 0;
  await start({ now: () => Date.now() + shift });
  await h.setup({ A: 'Work', Busy: 'Personal' });
  const says = (sonnet: number) => (h.claude.readLimits = async () => ({ fiveHour: { usedPct: 5, resetsAt: FAR }, weekly: { usedPct: 5, resetsAt: FAR }, models: { sonnet: { usedPct: sonnet, resetsAt: FAR } } }));
  const sonnet = () => h.engine.snapshot().limits.find((l) => l.accountId === h.account('Personal').id)!.models!.sonnet!.usedPct;
  const turn = () => h.proc('Busy').emit({ type: 'limits', fiveHour: { usedPct: 6, resetsAt: FAR }, weekly: { usedPct: 6, resetsAt: FAR } });
  says(10);
  await read('Personal');
  shift = 120_000;
  turn();
  await wait();
  expect(sonnet()).toBe(10); // not yet
  says(100);
  await rule('order');
  h.scripts.set('A', (_p, ctx) => (ctx.emit({ type: 'account_limit', resetsAt: FAR, model: 'sonnet' }), ''));
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  expect([at('A'), prompts('A').length]).toEqual(['Work', 1]); // it asked Personal before it moved there
  says(20);
  shift += 5 * 60_000;
  turn();
  await h.waitFor(() => sonnet() === 20, 'the reading that is due');
});

// Night mode, with the rule off: what a limit cut goes on by itself, on its own account. The clock is moved by the test; the timers run on.
const night = (on: boolean) => h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on }, {} as never); // from the window
const HAS_ROOM = /^\[From the app\] Your account \(Work\) hit its limit in the middle of your turn, and has room again\. Continue from where you left off/;
const GOES_ON = 'Work can work again | A (cut off in its turn), B (1 message) go on by themselves on Work.';

it.each([
  ['it was on before, and the reset passes', 'before', 'reset'],
  ['it was on before, and a reading shows room', 'before', 'reading'],
  ['he turns it on while they stand there', 'there', 'reset'],
  ['he turns it on once there is room', 'room', 'reset'],
] as const)('Night mode: a cut turn and a message that a limit holds go on by themselves on their own account, once: %s', async (_how, on, how) => {
  const now = { ms: Date.now() };
  const reset = new Date(now.ms + 60_000).toISOString();
  looked.open(); // Personal has room all the time
  await bothWait(reset, { now: () => now.ms }, on === 'before');
  if (on === 'there') await night(true);
  await wait();
  expect([h.turns.length, told()]).toEqual([2, expect.not.arrayContaining([expect.stringContaining('No allowed account')])]);
  const n = told().length;
  full = {};
  used = {};
  now.ms += how === 'reset' ? 61_500 : 10;
  if (on === 'room') await night(true);
  else await read('Work');
  await h.waitFor(() => done('A') && done('B'), 'both go on');
  await Promise.all([read('Work'), read('Personal')]);
  await wait();
  expect([prompts('A'), prompts('B'), at('A'), at('B')]).toEqual([['the job', expect.stringMatching(HAS_ROOM)], ['the job', 'the job'], 'Work', 'Work']);
  expect(told().slice(n).filter((t) => !t.includes('finished'))).toEqual([GOES_ON]);
});

it('Night mode: who told a chat that a limit cut gets its reply once it is done, and who asked it hears that the answer does not come', async () => {
  const now = { ms: Date.now() };
  await h.close();
  await start({ now: () => now.ms });
  await h.setup({ A: 'Work', B: 'Work', Lead: 'Personal', Other: 'Personal' });
  await night(true);
  h.claude.silent = true;
  h.scripts.set('Lead', () => 'read');
  full = { Work: new Date(now.ms + 60_000).toISOString() };
  for (const name of ['A', 'B']) limited(name);
  await tell('Lead', 'A', 'the job');
  const asked = await h.engine.toolAsk(id('Other'), { chat: 'B', message: 'a question', reason: 'test' }).then((r) => r.text, (e: Error) => e.message);
  expect(asked).toMatch(/Work is at its limit until .+\. It goes on with this work by itself when its account has room, but that answer does not come to you/);
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  expect(await tell('Lead', 'A', 'some news')).toMatch(/Your message waits there and goes in by itself as soon as its account has room\./);
  full = {};
  now.ms += 61_500;
  await read('Work');
  await h.waitFor(() => /\[Reply to your message\][^]*done/.test(heard()), 'the reply');
  expect(prompts('A').filter((p) => p.includes('Continue from where you left off'))).toHaveLength(1);
});

it.each([
  ['he stopped it', 'stopped', 0],
  ['it is open in a terminal', 'terminal', 0],
  ['its task is finished', 'task', 0],
  ['his rules refuse the account', 'rules', 0],
  ['it is on a local model', 'local', 0],
  ['the app is closed when the reset passes', 'closed', 0],
  ['he turned Night mode off again', 'off', 0],
  ['he turned it off, and nobody had said when the account resets', 'off, no reset', 0],
  ['its task is being merged: once that is over', 'merge', 1],
  ['the app starts again before the reset', 'restart', 1],
] as const)('Night mode starts nothing where something else holds the work: %s', async (_what, what, starts) => {
  const now = { ms: Date.now() };
  const noReset = what === 'off, no reset';
  const accounts = [...ACCOUNTS, ...WITH_OLLAMA.filter((a) => a.provider === 'local')];
  const opts = { now: () => now.ms, accounts, ...(noReset ? { limitRetryMs: 300 } : {}) };
  await h.close();
  await start(opts);
  h.claude.silent = h.local.silent = true;
  if (noReset) h.claude.readLimits = async () => null; // nothing says when
  const mine = what === 'local' ? accounts.at(-1)!.name : 'Work';
  await h.setup({ A: mine });
  await night(true);
  full = { [mine]: noReset ? null : new Date(now.ms + 60_000).toISOString() };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit' && h.turns[0]?.result === '', 'it waits');
  const n = told().length;
  const merged = gate();
  const inside = h.engine as unknown as { chats: Map<string, { taskId: string | null; isCoder: boolean }>; tasks: Map<string, object>; land(task: object, what: 'merge', run: () => Promise<null>): Promise<unknown> };
  const inTask = (status: 'open' | 'done') => {
    const task = { id: 't', projectId: h.chat('A').projectId, name: 'Pay', status, baseBranch: 'main', worktreePath: h.repo, branch: 'task/pay', codeBranch: 'task/pay', codeWorktreePath: h.repo, coderChatId: id('A'), suggestedBy: null, reason: null, log: [], createdAt: FAR };
    inside.tasks.set('t', task);
    Object.assign(inside.chats.get(id('A'))!, { taskId: 't', isCoder: true });
    return task;
  };
  if (what === 'stopped') await h.cmd({ type: 'stop_chat', chatId: id('A') });
  else if (what === 'terminal') {
    h.claude.existing = [{ accountId: h.account('Work').id, sessionId: h.chat('A').sessionId!, cwd: path.dirname(h.repo), title: 'A', model: null, lastUsedAt: FAR, openElsewhere: true }];
    await h.waitFor(() => h.chat('A').openElsewhere, 'it is open there');
  } else if (what === 'task') inTask('done');
  else if (what === 'rules') await rule('off', [], ['Personal']);
  else if (what === 'closed' || what === 'restart') {
    const { dataDir } = h;
    await h.close(true);
    if (what === 'closed') now.ms += 61_500;
    await start({ ...opts, dataDir });
    limited('A');
  } else if (what.startsWith('off')) await night(false);
  else if (what === 'merge') void inside.land(inTask('open'), 'merge', () => merged.promise.then(() => null)).catch(() => {}); // with git left out
  const turns = h.turns.length;
  full = {};
  now.ms += what === 'restart' || what === 'local' ? 61_500 : 10;
  await wait(what === 'closed' ? 1_100 : 60);
  if (!noReset) await read('Work'); // it has room
  await wait(noReset ? 700 : 60);
  if (what === 'merge') {
    expect(h.turns).toHaveLength(turns);
    merged.open();
  }
  if (starts) await h.waitFor(() => done('A'), 'it goes on');
  await wait();
  expect(h.turns.length - turns).toBe(starts);
  if (what === 'closed' || what === 'off') expect(told().slice(what === 'off' ? n : 0)).toEqual(['Work can work again | Work waits in A (cut off in its turn). Write to it to go on.']);
  if (noReset) expect(told().slice(n)).toEqual(['A waits at its limit | Work does not say when it can work again. Work waits in A (cut off in its turn). Write to it to go on.']);
});

it.each([
  ['no reset, and readings say that it has room', () => null, 1],
  ['a reset that soon passes', (now: number) => new Date(now + 2_000).toISOString(), 2],
] as const)('Night mode is no loop: refused again after a little work, with %s, a chat starts no more often than the brake says', async (_what, says, most) => {
  const now = { ms: Date.now() };
  await h.close();
  await start({ now: () => now.ms, limitRetryMs: 60_000 });
  h.claude.silent = true;
  await h.setup({ A: 'Work' });
  await night(true);
  full = { Work: says(now.ms) };
  limited('A');
  await send('A', 'the job');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'it waits');
  const starts: number[] = [];
  const refuses = h.scripts.get('A')!;
  h.scripts.set('A', (p, ctx) => (starts.push(now.ms), refuses(p, ctx)));
  const began = now.ms;
  for (; now.ms < began + 170_000; now.ms += 1_000) {
    full.Work = says(now.ms);
    await read('Work');
    await wait(6);
  }
  const inOne = starts.map((t) => starts.filter((x) => x >= t && x < t + 60_000).length);
  expect(starts.length).toBeGreaterThan(1); // it does go on trying
  expect(Math.max(...inOne)).toBeLessThanOrEqual(most);
  expect(told().filter((t) => t.startsWith('A hit')).length).toBeLessThanOrEqual(starts.length + 1);
}, 20_000);

it.each([false, true])('the user\'s correction to a chat that he did not tick starts no turn when the limit ends, though other work goes on then (after a restart: %s)', async (restart) => {
  used = { Work: 100 };
  await h.close();
  await start();
  await h.setup({ A: 'Work', B: 'Work' });
  await rule('order', ['Work']);
  await send('A', 'the job');
  await h.waitFor(() => done('A') || h.chat('A').state === 'finished_unread', 'its turn');
  full = { Work: new Date(Date.now() + 1_500).toISOString() };
  h.scripts.set('B', (_p, ctx) => (at('B') in full ? (ctx.emit({ type: 'account_limit', resetsAt: full.Work! }), '') : 'done'));
  await send('B', 'other work');
  h.proc('A').emit({ type: 'account_limit', resetsAt: full.Work! }); // with nothing cut in it
  await h.waitFor(() => ['A', 'B'].every((n) => h.chat(n).state === 'account_limit'), 'both at the limit');
  const tellHeard = { id: 'x', type: 'tell_heard', of: { chatId: id('A'), seq: 1, text: 'the job' }, text: 'Another one', to: [{ chatId: id('A') }] };
  expect(await h.engine.handleCommand(tellHeard as never, {} as never)).toEqual({ chats: [{ chatId: id('A'), did: 'next' }] });
  if (restart) await again();
  const before = restart ? 0 : 1;
  full = used = {};
  await h.waitFor(() => prompts('B').length > before, 'the other work');
  await h.waitFor(() => h.chat('A').state !== 'account_limit', 'its limit is over');
  await wait(300);
  expect(prompts('A')).toHaveLength(before);
  await send('A', 'go on');
  await h.waitFor(() => prompts('A').length > before, 'its next turn');
  expect(prompts('A').at(-1)).toMatch(/This corrects what I said before: "the job"\n\nAnother one\n\ngo on$/);
});
