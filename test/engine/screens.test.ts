// Claude chats on a screen of their own: the engine and the real adapter with a fake interactive CLI in a pseudo-terminal.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { ServerResponse } from 'node:http';
import path from 'node:path';
import { afterEach, expect, it as alone, vi } from 'vitest';
import WebSocket from 'ws';
import type { EngineEvent, TranscriptItem } from '../../src/shared/protocol.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { claudeConfigRoot } from '../../src/engine/adapters/claude-common.js';
import { isPidAlive } from '../../src/engine/adapters/common.js';
import { scenario, tempDir } from '../../src/engine/adapters/__fixtures__/harness.js';
import { waitsForKey } from '../../src/engine/adapters/start-screen.js';
import type { Viewer } from '../../src/engine/screens.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { SLEEP_AFTER_MS } from '../../src/engine/sleep.js';
import { perTest, startHarness, type Harness } from './harness.js';

const FAKE = path.join(import.meta.dirname, '../../src/engine/adapters/__fixtures__/fake-claude-screen.mjs');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const it = alone.concurrent; // they mostly wait for their CLIs
const { own, shared } = perTest<{ h: Harness; records: () => any[]; letAgentsEnd: () => void; logged: string[] }>();
const { h, records, letAgentsEnd, logged } = shared;
afterEach(() => own.h?.close());

async function begin(chats: string[] = ['A'], cli: Record<string, unknown> = {}, engine: { interruptMs?: number; policyCheckMs?: number; now?: () => number } = {}): Promise<void> {
  const home = tempDir();
  const accounts = [
    { name: 'Claude Work', provider: 'claude' as const, configDir: path.join(home, 'work'), look: { color: 'blue' as const, icon: 'briefcase' as const } },
    { name: 'Claude Personal', provider: 'claude' as const, configDir: path.join(home, 'personal'), look: { color: 'orange' as const, icon: 'person' as const } },
    { name: 'Gemini', provider: 'gemini' as const, configDir: null, look: { color: 'green' as const, icon: 'star' as const } },
  ];
  own.logged = [];
  own.h = await startHarness({ quietCheckMs: 200, trusts: !cli.trust, ...engine, home, accounts, log: (line) => logged.push(line) });
  const s = scenario(home, { turns: [], ...cli });
  Object.assign(own, { records: s.records, letAgentsEnd: s.letAgentsEnd });
  const real = createClaudeAdapter({ command: process.execPath, commandArgs: [FAKE, s.file], home, configDir: path.join(home, 'configs') });
  h.claude.start = (o) => {
    mkdirSync(claudeConfigRoot(o.account, home), { recursive: true });
    return real.start(o) as never;
  };
  await h.setup(Object.fromEntries(chats.map((c) => [c, 'Claude Work'])));
  if (!cli.trust && !cli.menus && !cli.slowStart && !cli.fails) await h.waitFor(() => records().filter((r) => r.kind === 'ready').length === chats.length, 'the screens');
}
const keys = (data: string, chat = 'A') => h.cmd({ type: 'type_screen', chatId: h.chat(chat).id, data });
const send = (text: string, chat = 'A') => h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
const prompts = () => records().flatMap((r) => (r.kind === 'prompt' ? [r.prompt] : []));
const starts = () => records().filter((r) => r.kind === 'start' && r.settings); // not the one asked for its commands
const items = (chat = 'A') => h.engine.handleCommand({ id: 'x', type: 'get_transcript', chatId: h.chat(chat).id, afterSeq: 0 }) as Promise<{ item: TranscriptItem }[]>;
const said = async (chat = 'A') => (await items(chat)).flatMap(({ item }) => (item.type === 'assistant_text' ? [item.text.trim()] : []));
const orders = async (chat = 'A') => (await items(chat)).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : []));
const until = async (what: string, test: () => Promise<boolean>) => {
  const end = Date.now() + 45_000;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify([records().filter((r) => r.kind !== 'start').slice(-12), h.chat('A'), (await items()).slice(-6)])}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const answered = (text: string, chat = 'A') => until(text, async () => (await said(chat)).includes(text) && h.chat(chat).state === 'finished_unread');
const status = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text)?.status;

it('types a message exactly as it was written, brings back what was half typed, and shows both turns', async () => {
  await begin();
  const odd = `two\n\nlines of Türkçe 🚀\nand a long one ${'x'.repeat(1500)} with / and a last \\`;
  await send(odd);
  await answered(`done: ${odd}`);
  await send('!ls');
  await answered('done:  !ls');
  expect(prompts()).toEqual([`${odd} `, ' !ls']);
  expect(status('!ls')).toBe('delivered');
  expect(records().some((r) => r.secret)).toBe(false); // the chat's commands get its environment

  await keys('half ty');
  await send('\n\nfrom the map\n'); // no key of the app's reaches Claude beside a line break
  await answered('done: \n\nfrom the map');
  await keys('ped\r');
  await answered('done: half typed');
  expect(prompts().slice(2)).toEqual(['\n\nfrom the map', 'half typed']);
  expect(await orders()).toEqual([odd, '!ls', '\n\nfrom the map\n', 'half typed']);
  expect(status('half typed')).toBe('delivered');
  await keys('<div> is not centred\r'); // the CLI writes some of its own news in tags
  await answered('done: <div> is not centred');
  expect((await orders()).at(-1)).toBe('<div> is not centred');
});

it('types nothing while a menu or a half-typed command is open, says why, and then types it once', async () => {
  await begin();
  await keys('/menu\r');
  await send('one');
  await h.waitFor(() => h.chat('A').screenWaits?.includes('menu is open'), 'the reason');
  expect(status('one')).toBe('queued');
  await keys('\x1b');
  await answered('done: one');
  expect(h.chat('A').screenWaits).toBeNull();

  await keys('/comp');
  await send('two');
  await h.waitFor(() => h.chat('A').screenWaits?.includes('half typed'), 'the reason');
  await keys('\x03');
  await answered('done: two');
  expect(prompts()).toEqual(['one', 'two']);
});

it('in a terminal with the newer key protocol Ctrl+Z reaches no CLI, and neither Esc nor Ctrl+C holds the messages back', async () => {
  await begin();
  await keys('\x1b[122;5u\x1b[122::119;5u\x1b[27;5;122~\x1a');
  await keys('\x1b[27u');
  await send('one');
  await answered('done: one');
  await keys('/comp');
  await keys('\x1b[99;5u');
  await send('two');
  await answered('done: two');
  const got = records().flatMap((r) => (r.kind === 'keys' ? [r.data] : [])).join('');
  expect(got).not.toMatch(/\x1a|122/);
  expect(got).toContain('\x1b[27u'); // as the terminal sent it
});

it('a message for a chat that still starts waits until the CLI takes keys', async () => {
  await begin();
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  await send('at once');
  await answered('done: at once');
});

it('settings count for a chat without a turn yet, also after /clear: there is nothing to resume then', async () => {
  await begin();
  const { id } = h.chat('A');
  await h.cmd({ type: 'set_effort', chatId: id, effort: 'high' });
  await h.waitFor(() => starts().length === 2, 'started again');
  await h.waitFor(() => h.chat('A').state === 'idle' && h.chat('A').runs, 'runs');
  await send('one');
  await answered('done: one');
  await h.waitFor(() => records().filter((r) => r.kind === 'ready').length === 2, 'the screen');
  await keys('/clear\r');
  await h.waitFor(() => h.events.some((e) => e.type === 'transcript' && e.event.item.type === 'note' && e.event.item.text.includes('another session')), 'the new session');
  await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
  await h.cmd({ type: 'set_effort', chatId: id, effort: 'low' });
  await h.waitFor(() => starts().length === 3, 'started again');
  await send('two');
  await answered('done: two');
  expect(h.chat('A').effort).toBe('low');
});

it('a message with colours or signs the CLI drops is taken as it was typed', async () => {
  await begin();
  await send('\x1b[31mred\x1b[0m al\x1bert');
  await answered('done: red alert');
  await send('next');
  await answered('done: next');
});

it('a message whose Enter was lost goes out once the user has cleared the line', async () => {
  await begin(['A'], { losesEnter: true });
  await send('lost');
  await h.waitFor(() => h.chat('A').screenWaits?.includes('did not take it'), 'the reason');
  await keys('\x03');
  await keys('mine\r');
  await answered('done: mine');
  await answered('done: lost');
  expect(prompts()).toEqual(['mine', 'lost']);
  expect(h.chat('A').screenWaits).toBeNull();
});

it('a message that the CLI takes only once its long turn is over is late, not lost: nobody is called to look', async () => {
  await begin(['A'], { keepsLate: true });
  await send('STEP 7000');
  await until('its step', async () => (await said()).includes('working'));
  await send('how do refunds work?');
  await answered('done: how do refunds work?');
  expect(h.events.flatMap((e) => (e.type === 'chat' && e.chat.screenWaits ? [e.chat.screenWaits] : []))).toEqual([]);
  expect(prompts()).toEqual(['STEP 7000', 'how do refunds work?']);
  expect(await orders()).toEqual(['STEP 7000', 'how do refunds work?']);
});

it('a message whose Enter was lost during a turn is told of once the turn is over, and goes out when the line is clear', async () => {
  await begin(['A'], { losesEnter: 'turn' });
  await send('STEP 7000');
  await until('its step', async () => (await said()).includes('working'));
  await send('lost');
  await h.waitFor(() => h.chat('A').screenWaits?.includes('did not take it'), 'the reason');
  expect(await said()).toContain('done: STEP 7000');
  await keys('\x03');
  await answered('done: lost');
  expect(prompts()).toEqual(['STEP 7000', 'lost']);
  expect(h.chat('A').screenWaits).toBeNull();
});

it('a folder the CLI asks about first: the app says so, answers nothing and sends nothing', async () => {
  await begin(['A'], { trust: true });
  const began = Date.now();
  await send('hello');
  await h.waitFor(() => h.chat('A').asksTrust, 'the reason');
  expect(Date.now() - began).toBeLessThan(7_500); // as soon as the screen shows it
  const shown = h.events.flatMap((e) => (e.type === 'chat' && e.chat.id === h.chat('A').id ? [e.chat] : []));
  expect(h.chat('A').state).toBe('starting');
  expect(shown.filter((c) => c.state === 'working' || c.step?.text === 'Thinking')).toEqual([]); // it has not begun to work
  expect(h.events.filter((e) => e.type === 'notify').at(-1)).toMatchObject({ title: 'A needs you' });
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  expect(h.chat('A').step).toBeNull(); // it waits for the user, it does not think
  const from = h.events.length;
  await keys('\x1b[B'); // as the user does on the screen: an arrow to the answer, and Enter
  await keys('\r');
  await answered('done: hello');
  expect(h.chat('A').screenWaits).toBeNull();
  expect(h.events.slice(from).some((e) => e.type === 'chat' && e.chat.id === h.chat('A').id && e.chat.step)).toBe(true); // its steps are back
});

const got = (all = records()) => all.flatMap((r) => (r.kind === 'keys' ? [r.data as string] : [])).join('');
// The keys that Claude got before its line was there.
const early = () => got(records().slice(0, records().findIndex((r) => r.kind === 'ready') >>> 0));
const YES = '\x1b[B\r';
const trustAsked = () => h.waitFor(() => h.chat('A').screenWaits?.includes('Trust the project'), 'the question');
const line = async (there: string) => {
  await h.waitFor(() => records().some((r) => r.kind === 'ready'), 'its line');
  await h.waitFor(() => got().includes(there), 'the words');
};

it('what the user types after his answer about the folder waits until Claude has its line', async () => {
  await begin(['A'], { trust: true, slowStart: 4_000 });
  await trustAsked();
  await keys(YES);
  await keys('my ');
  await new Promise((r) => setTimeout(r, 3_300));
  await keys('words');
  await line('my words');
  expect(early()).toBe(YES);
  await keys('\r');
  await answered('done: my words');
  expect(prompts()).toEqual(['my words']);
});

it('what the user types after his answer about the folder reaches Claude once, also when that tells the app nothing', async () => {
  await begin(['A'], { trust: true, noHooks: true });
  await trustAsked();
  await keys(YES);
  await keys('my words');
  await line('my words');
  await new Promise((r) => setTimeout(r, 2_500));
  expect(got()).toBe(`${YES}my words`);
});

it.each<[string, Record<string, unknown>]>([
  ['the question stands there still after his Enter', { trust: { deaf: true } }],
  ['Claude neither starts nor asks', { trust: true, slowStart: 11_000 }],
  ['another question follows', { trust: { asksMore: true } }],
])('the user gets the keyboard back when %s, and what he typed waits for the line', async (what, cli) => {
  await begin(['A'], cli);
  await trustAsked();
  await keys(YES);
  await keys(what.startsWith('another') ? 'my words\r' : 'my words'); // that Enter can be for the question, so it sends nothing
  if (cli.trust === true || what.startsWith('another')) await h.waitFor(() => h.chat('A').screenWaits?.startsWith('It has not started yet'), 'that nothing starts');
  else await new Promise((r) => setTimeout(r, 4_000));
  await keys('\x03'); // does nothing there
  await h.waitFor(() => early().includes('\x03'), 'the keyboard');
  expect(early()).toBe(`${YES}\x03`);
  await keys('\r');
  await line('my words');
  await new Promise((r) => setTimeout(r, 300));
  expect(prompts()).toEqual([]);
  await keys('\r');
  await answered('done: my words');
  expect(prompts()).toEqual(['my words']);
});

it('what a new account is asked before the start is told at once and once for all four, the app presses nothing, and then the message goes out', async () => {
  await begin(['A'], { menus: ['notes', 'chrome', 'mcp', 'compact'], slowStart: 2_500 });
  const menus = () => records().filter((r) => r.kind === 'menu');
  await send('hello');
  await h.waitFor(() => h.chat('A').screenWaits, 'the first question');
  expect(Date.now() - menus()[0].at).toBeLessThan(2_000);
  expect(h.chat('A')).toMatchObject({ state: 'starting', step: null, screenWaits: 'It has not started yet. It may ask something first; your message goes in after that.' });
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  const from = h.events.length;
  for (const n of [2, 3, 4]) {
    await keys('\r');
    await h.waitFor(() => menus().length === n, `question ${n}`);
    await new Promise((r) => setTimeout(r, 1_300));
    expect(h.chat('A').screenWaits).toBeTruthy();
  }
  // He takes longer than a CLI that says nothing may take. What it does after his answer is its own slow start.
  await new Promise((r) => setTimeout(r, Math.max(0, menus()[0].at + 8_500 - Date.now())));
  await keys('\r');
  await answered('done: hello');
  const after = h.events.slice(from);
  expect(after.filter((e) => e.type === 'notify' && e.title === 'A needs you')).toEqual([]);
  const waits = after.flatMap((e) => (e.type === 'chat' && e.chat.id === h.chat('A').id ? [!!e.chat.screenWaits] : []));
  expect(waits.slice(waits.indexOf(false))).not.toContain(true); // it did not wait again
  expect(h.chat('A').screenWaits).toBeNull();
});

it('of what a CLI draws before it has started, only what says that it waits for a key counts as a question', () => {
  const rule = '─'.repeat(40);
  const empty = ['❯ Try "fix lint errors"', rule];
  const asks = (...rows: string[]) => waitsForKey([...rows, '', '']);
  expect([
    asks(rule, ' Claude in Chrome extension detected', '', ' ❯ No, keep browser tools off', '   Yes, use my browser', '', ' enter to confirm · esc to keep', ' browser tools off'),
    asks('Security notes:', '', 'Press Enter to continue…'),
    asks('Resume from a summary?', '❯ 1. Yes', '  2. No', '↑/↓ to choose · Enter to select · Esc to cancel'),
    asks('╭──────────╮', '│ ❯ Yes    │', '│   No     │', '│ Esc to exit │'),
  ]).toEqual([true, true, true, true]);
  expect([
    asks(),
    asks('✻ Connecting 14 MCP servers… (esc to interrupt)'),
    asks('❯ Say: press Enter to continue', '', '⏺ Then press Enter to continue.', '', rule, ...empty), // a session that goes on
    asks(rule, ...empty, '  esc to interrupt'),
    asks('❯ hello', '', '✻ Thinking…', '', 'esc to interrupt'),
    asks('❯ hello', rule, ...empty, '  Esc to clear'),
    asks('Press Enter to continue', '', 'Loading…'),
  ]).toEqual([false, false, false, false, false, false, false]);
});

it('a start that only takes long, for its MCP servers, calls nobody', async () => {
  await begin(['A'], { slowStart: 6_000 });
  await send('hello');
  await answered('done: hello');
  expect(h.events.flatMap((e) => (e.type === 'chat' && e.chat.screenWaits ? [e.chat.screenWaits] : []))).toEqual([]);
});

it('a CLI that is closed at its question before the start is stopped, and what waited is read once it has started', async () => {
  await begin(['A'], { trust: true });
  await send('hello');
  await h.waitFor(() => h.chat('A').screenWaits, 'the question');
  await keys('\x1b[B');
  await keys('\x1b[A');
  await keys('\r'); // on "No, exit"
  await h.waitFor(() => !h.chat('A').runs && h.chat('A').state !== 'starting', 'the end');
  expect(h.chat('A')).toMatchObject({ state: 'stopped', screenWaits: null });
  const last = (await items()).at(-1)!.item;
  expect(last).toMatchObject({ type: 'note', text: expect.stringMatching(/closed at its question.*Write to it/) });
  expect((await items()).filter(({ item }) => item.type === 'error')).toEqual([]);
  expect(status('hello')).toBe('queued');
  await send('again');
  await h.waitFor(() => h.chat('A').screenWaits, 'the question again');
  await keys('\x1b[B\r');
  await until('both', async () => prompts().join().includes('hello') && prompts().join().includes('again'));
});

it('a CLI that the app ends at the question before the start does not leave its chat starting', async () => {
  await begin(['A'], { trust: true });
  await h.waitFor(() => h.chat('A').screenWaits, 'the question');
  // Its account signed in again.
  (h.engine as unknown as { dropStaleIdleProcesses(id: string): void }).dropStaleIdleProcesses(h.chat('A').accountId);
  expect(h.chat('A')).toMatchObject({ state: 'idle', runs: null, screenWaits: null });
  await send('hello');
  await h.waitFor(() => h.chat('A').screenWaits, 'the question again');
  await keys('\x1b[B\r');
  await answered('done: hello');
});

it('an idle CLI is ended after a while, but not one that would lose something, and goes on in the same session', async () => {
  let clock = Date.now();
  await begin(['A'], {}, { now: () => clock });
  h.claude.onSessionFile = createClaudeAdapter({ command: 'false' }).sessionFile;
  const look = () => (h.engine as unknown as { checkQuiet(): void }).checkQuiet();
  const rest = () => {
    look();
    clock += SLEEP_AFTER_MS;
    look();
  };
  const stays = (why: string) => {
    rest();
    expect(h.chat('A').runs, why).toBe('screen');
  };
  const typedNoMore = () => new Promise((r) => setTimeout(r, 1_600));
  await send('one');
  await answered('done: one');
  await keys('half');
  await typedNoMore();
  stays('half typed');
  await keys('\x03');
  await keys('/mode plan\r');
  await send('two');
  await answered('done: two');
  stays('in plan mode');
  await keys('/mode auto\r');
  await send('HOLD on');
  await h.waitFor(() => prompts().includes('HOLD on'), 'its turn');
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state !== 'working', 'the end');
  await typedNoMore();
  stays('its turn was cut: it did not say what it left');
  await send('three');
  await answered('done: three');
  rest();
  expect(h.chat('A').runs).toBeNull();
  await h.waitFor(() => !isPidAlive(starts()[0].pid), 'the end of the CLI');

  await send('CRON four');
  await answered('done: CRON four');
  expect(starts()).toHaveLength(2);
  expect(starts()[1].args.join(' ')).toContain(`--resume ${h.chat('A').sessionId}`);
  expect(prompts()).toEqual(['one', 'two', 'HOLD on', 'three', 'CRON four']);
  stays('a prompt is planned');
});

it('an idle CLI stays while its shell is in another folder, or Remote Control is on: a new one would know of neither', async () => {
  let clock = Date.now();
  await begin(['A', 'B', 'C'], {}, { now: () => clock });
  h.claude.onSessionFile = createClaudeAdapter({ command: 'false' }).sessionFile;
  await Promise.all([send('CD sub', 'A'), send('one', 'B'), send('one', 'C')]);
  await answered('done: CD sub', 'A');
  await Promise.all([answered('done: one', 'B'), answered('done: one', 'C')]);
  await keys('/remote-control\r', 'B');
  await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
  const look = () => (h.engine as unknown as { checkQuiet(): void }).checkQuiet();
  look();
  clock += SLEEP_AFTER_MS;
  for (let i = 0; i < 3; i++) look();
  expect(['A', 'B', 'C'].map((chat) => h.chat(chat).runs)).toEqual(['screen', 'screen', null]);
});

it('a CLI that cannot start says why, without what only a terminal understands', async () => {
  await begin(['A'], { fails: true });
  await h.waitFor(() => h.chat('A').state === 'crashed', 'the end');
  expect((await items()).flatMap(({ item }) => (item.type === 'error' ? [item.text] : []))).toEqual(['Error: its settings are broken']);
});

it('says once per run that a line could not be read, and notifies once for a version of the CLI; the lines after it count', async () => {
  await begin(['A', 'B']);
  const notes = async (chat: string) => (await items(chat)).flatMap(({ item }) => (item.type === 'note' && item.text.includes('could not read') ? [item.text] : []));
  await send('BROKEN one');
  await answered('done: BROKEN one');
  await send('BROKEN two');
  await answered('done: BROKEN two');
  expect(await notes('A')).toEqual([expect.stringMatching(/^The app could not read part of what Claude Code wrote \(version [^)]+\), so something may be missing here\. Its own screen shows everything\.$/)]);
  await send('fine', 'B');
  await answered('done: fine', 'B');
  expect(await notes('B')).toEqual([]);
  await send('RENAMED', 'B'); // only the hook at the end has the reply
  await until('the note', async () => (await notes('B')).length === 1);
  expect(h.events.filter((e) => e.type === 'notify' && e.body.includes('could not read'))).toHaveLength(1);

  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  const lines = logged.filter((l) => l.includes('could not'));
  expect(lines.join('\n')).toMatch(/claude \S+.*type assistant.*TypeError/);
  expect(lines.join('\n')).toMatch(/not JSON.*2|2.*not JSON/);
  expect(lines.join('\n')).toContain('model_reply');
  expect(logged.join('\n')).not.toContain('secret');
});

it('a permission request and a question can be answered on the map and on the screen, and close on both', async () => {
  await begin();
  const open = async (type: 'permission_request' | 'question', n: number) => {
    await until(type, async () => (await items()).filter(({ item }) => item.type === type).length === n && ['needs_permission', 'asked_you'].includes(h.chat('A').state));
    return (await items()).flatMap(({ item }) => (item.type === type ? [(item as { requestId: string }).requestId] : [])).at(-1)!;
  };
  const chatId = h.chat('A').id;
  await send('ASK rm x');
  await send('read later'); // waits: typed now, it would answer the request
  await h.cmd({ type: 'answer_permission', chatId, requestId: await open('permission_request', 1), allow: false });
  await answered('refused: null');
  await answered('done: read later');
  await send('ASK ls');
  const there = await open('permission_request', 2);
  await keys('y');
  await answered('allowed: null');
  expect((await items()).filter(({ item }) => item.type === 'permission_closed')).toMatchObject([{ item: { allow: false } }, { item: { requestId: there } }]);
  await send('ASK cat');
  await open('permission_request', 3);
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the turn ends');

  await send('QUESTION');
  await h.cmd({ type: 'answer_question', chatId, requestId: await open('question', 1), answers: { 'Tea?': 'No' } });
  await answered('allowed: {"Tea?":"No"}');
  await send('QUESTION again');
  await open('question', 2);
  await keys('1');
  await answered('allowed: {"Tea?":"Yes"}');
  expect((await items()).flatMap(({ item }) => (item.type === 'question_answered' ? [item.text] : []))).toEqual(['No', 'Yes']);
});

it('after a yes on the screen the chat works on while its command runs: what the user types then is the user\'s, and goes into no message of another chat', async () => {
  await begin(['Boss', 'A'], { toolMs: 5_000 });
  await send('ASK npm test');
  await h.waitFor(() => h.chat('A').state === 'needs_permission', 'the question');
  await keys('y');
  await h.waitFor(() => h.chat('A').state === 'working', 'at work');
  await keys('and run the linter\r');
  await until('the word of the user', async () => (await orders()).includes('and run the linter'));
  await keys('do not delete the ');
  await h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message: 'pear', reason: 'news' });
  await h.waitFor(() => prompts().length === 3, 'the message');
  expect(prompts()[2]).not.toContain('do not delete');
  expect((await said()).some((t) => t.startsWith('allowed'))).toBe(false); // the command still runs
});

it('with a command running on behind the turns, the end of one that no hook tells is seen all the same', async () => {
  await begin(['Boss', 'A'], { shell: true });
  h.chat('A').parentId = h.chat('Boss').id;
  for (const chat of ['Boss', 'A']) await send('hello', chat);
  for (const chat of ['Boss', 'A']) await answered('done: hello', chat);
  await send('/quiet', 'Boss');
  await send('MUTE this');
  await h.waitFor(() => prompts().length === 3, 'taken');
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread' && !h.chat('A').step, 'the end after Esc');
  await keys('\x03');
  await send('MUTE that');
  await h.waitFor(() => prompts().length === 4, 'taken');
  await h.waitFor(() => h.chat('Boss').state === 'finished_unread', 'the end of the command');
  expect((await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' })).text).not.toContain('did not react');
});

it('a Stop hook of the user\'s own that sends Claude back to work does not end the turn: who asked gets the last answer, and new settings wait', async () => {
  await begin(['Boss', 'A']);
  h.scripts.set('Boss', () => 'ok');
  const answer = h.engine.toolAsk(h.chat('Boss').id, { chat: 'A', message: 'BLOCKED fix the tests', reason: 'x' });
  await h.waitFor(() => prompts().length === 1, 'the turn');
  await h.cmd({ type: 'set_effort', chatId: h.chat('A').id, effort: 'high' });
  await until('the first end', async () => (await said()).some((t) => t.startsWith('done: ')));
  expect((await answer).text).toContain('now they pass: 42');
  await h.waitFor(() => starts().length === 3, 'started again');
  expect([await turnEnds(), (await said()).filter((t) => t.startsWith('done: ')).length]).toEqual([1, 1]);
});

it('what the user sends while that hook runs waits its turn, and does not end the one before', async () => {
  await begin();
  await send('BLOCKED fix the tests');
  await until('the first end', async () => (await said()).some((t) => t.startsWith('done: ')));
  await keys('and the docs\r');
  await answered('done: and the docs');
  expect([await turnEnds(), await said(), await orders()]).toEqual([1, ['done: BLOCKED fix the tests', 'now they pass: 42', 'done: and the docs'], ['BLOCKED fix the tests', 'and the docs']]);
});

it('a sign of work that comes in after the Stop of its turn takes nothing from the answer', async () => {
  await begin();
  for (const text of ['LATE one', 'LATE BARE two']) {
    await send(text);
    await until('the end', async () => (await said()).includes(`done: ${text}`) && h.chat('A').state === 'finished_unread');
  }
  await new Promise((r) => setTimeout(r, 1_000));
  expect([await turnEnds(), (await said()).length, (await items()).filter(({ item }) => item.type === 'note').length]).toEqual([2, 2, 0]);
});

it('a master interrupts while that hook runs: Claude does not go back to work', async () => {
  await begin(['Boss', 'A']);
  h.chat('A').parentId = h.chat('Boss').id;
  await send('BLOCKED fix the tests');
  await until('the first end', async () => (await said()).some((t) => t.startsWith('done: ')));
  expect((await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' })).text).not.toContain('did not react');
  await send('next');
  await answered('done: next');
  expect(await said()).toEqual(['done: BLOCKED fix the tests', 'done: next']);
});

it('Esc on the screen ends the turn, also before the first word: then the prompt is the user\'s draft again', async () => {
  await begin();
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the end');
  await send('HOLD again');
  await until('a word', async () => (await said()).filter((t) => t === 'working').length === 2);
  await keys('\x1b'); // the second one, but no double press
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the end');
  await send('MUTE this');
  await h.waitFor(() => prompts().length === 3, 'taken');
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread' && !h.chat('A').step, 'the end');
  expect((await items()).filter(({ item }) => item.type === 'note' && item.text === 'You interrupted it on its screen.')).toHaveLength(3);
  await keys(' too');
  await send('next');
  await answered('done: next');
  expect(prompts().at(-1)).toBe('next');
});

it.each([
  ['', {}, 'HOLD on'],
  [', also one that is slow to see the Esc', { slowKeys: 2_000 }, 'HOLD on'],
  [', also before its first word', {}, 'MUTE this'],
])('a master interrupts: only that turn ends on the screen, and what waited is the next one and is answered once%s', async (_, cli, first) => {
  await begin(['Boss', 'A'], cli);
  h.chat('A').parentId = h.chat('Boss').id;
  h.scripts.set('Boss', () => 'ok');
  await send(first);
  await until('the turn', async () => prompts().length === 1 && (first.startsWith('MUTE') || (await said()).includes('working')));
  await send('HOLD that'); // the CLI runs it as soon as the turn before has ended
  await h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message: 'pear', reason: 'news' });
  await h.waitFor(() => prompts().length === 3, 'taken');
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await until('the next turn', async () => (await said()).filter((t) => t === 'working').length === (first.startsWith('MUTE') ? 1 : 2));
  await new Promise((r) => setTimeout(r, 2_500)); // a second Esc would be there by now
  expect([h.chat('A').state, await turnEnds()]).toEqual(['working', 1]);
  // Cut before it was read, the first one goes in again. Nothing else does.
  if (first.startsWith('MUTE')) return expect(prompts().map((p) => p.split('\n').at(-1))).toEqual([first, 'HOLD that', 'pear', first]);
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'its end');
  await send('next');
  await answered('done: next');
  expect(prompts().filter((p) => !p.includes('[No reply')).map((p) => p.split('\n').at(-1))).toEqual([first, 'HOLD that', 'pear', 'next']); // Boss hears of its message
  expect((await items()).filter(({ item }) => item.type === 'user_text' && item.text === 'HOLD that')).toHaveLength(1);
});

it('a master interrupts over a half-typed draft, where a second Esc may be needed: a waiting message that this one hits goes out again', async () => {
  await begin(['Boss', 'A'], { slowKeys: 1_700 });
  h.chat('A').parentId = h.chat('Boss').id;
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  await send('HOLD that');
  await h.waitFor(() => prompts().length === 2, 'taken');
  await keys('half');
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await h.waitFor(() => prompts().length === 3 && h.chat('A').state === 'working', 'sent again');
  expect(prompts()).toEqual(['HOLD on', 'HOLD that', 'HOLD that']);
});

it.each([
  ['the help', {}, '?'],
  ['vim\'s INSERT mode', { vim: true }, ''],
  ['vim\'s INSERT mode with a draft', { vim: true }, 'half'],
  ['a menu of two levels', {}, '/menu 2\r'],
])('a master interrupts, and %s takes the first Esc: the turn ends all the same, and the CLI goes on', async (_, cli, typed) => {
  await begin(['Boss', 'A'], cli);
  h.chat('A').parentId = h.chat('Boss').id;
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  await keys(typed);
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  if (typed === 'half') await keys('\x03'); // the user's draft is still there
  await send('next');
  await answered('done: next');
  expect([starts().length, prompts()]).toEqual([2, ['HOLD on', 'next']]);
});

it('a master interrupts, and something else takes the one Esc that may be pressed while a message waits: the CLI is ended, and the message is answered', async () => {
  await begin(['Boss', 'A'], {}, { interruptMs: 7_000 });
  h.chat('A').parentId = h.chat('Boss').id;
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  await send('that');
  await h.waitFor(() => prompts().length === 2, 'taken');
  await keys('?');
  const { text } = await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  expect(text).toContain('its CLI did not react');
  await answered('done: that');
  expect([starts().length, prompts()]).toEqual([3, ['HOLD on', 'that', 'that']]);
  // As after an interrupt that the CLI took: one end of the stopped turn, and the message once.
  const lines = (await items()).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : item.type === 'turn_end' ? [item.cut ?? 'end'] : []));
  expect(lines).toEqual(['HOLD on', 'that', 'interrupted', 'end']);
});

it('words of the app are never taken for the user\'s, whatever ends the turn meanwhile, and go out once', async () => {
  await begin(['Boss', 'A'], { slowHook: 150 });
  h.chat('A').parentId = h.chat('Boss').id;
  const boss = h.chat('Boss').id;
  const tell = (message: string) => h.engine.toolTell(boss, { chat: 'A', message, reason: 'news' });
  const stop = () => h.engine.toolInterrupt(boss, { chat: 'A', reason: 'enough' });
  // In A's prompts: Boss reads A's replies to its tells too.
  const times = (word: string) => prompts().filter((p) => p.includes(word) && !p.includes('[Reply to your message]')).length;

  await send('ERR');
  await h.waitFor(() => records().some((r) => r.kind === 'failed'), 'the error');
  await tell('apple');
  await until('apple', async () => (await said()).some((t) => t.includes('apple')));
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the end');

  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  const spoke = h.chat('A').userSpokeAt;
  await tell('pear');
  await stop();
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  expect([times('apple'), times('pear')]).toEqual([1, 1]);

  await send('HOLD it');
  await h.waitFor(() => records().some((r) => r.kind === 'keys' && r.data.includes('HOLD it')), 'typed');
  await stop();
  await h.waitFor(() => h.chat('A').state !== 'working', 'the end');
  expect((await items()).flatMap(({ item }) => (item.type === 'user_text' && item.from === 'user' ? [item.text] : []))).toEqual(['ERR', 'HOLD on', 'next', 'HOLD it']);
  expect(Date.parse(h.chat('A').userSpokeAt!) - Date.parse(spoke!)).toBeGreaterThan(0); // by 'next'
});

alone('what a hook says counts before what the CLI does after the answer, however late the app comes to it', async () => {
  await begin(['Boss', 'A']);
  h.chat('A').parentId = h.chat('Boss').id;
  const { end } = ServerResponse.prototype;
  const slow = vi.spyOn(ServerResponse.prototype, 'end').mockImplementation(function (this: ServerResponse, ...args: any[]) {
    const r = (end as any).apply(this, args);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // the CLI has the answer, and goes on
    return r;
  });
  try {
    await send('QUESTION');
    await until('the question', async () => h.chat('A').state === 'asked_you');
    await keys('1');
    await answered('allowed: {"Tea?":"Yes"}');
    expect((await items()).flatMap(({ item }) => (item.type === 'question_answered' ? [item.text] : []))).toEqual(['Yes']);
    // The model has read this one: an interrupt does not bring it back.
    await send('HOLD on');
    await until('a word', async () => (await said()).includes('working'));
    await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
    await send('next');
    await answered('done: next');
    expect(prompts()).toEqual(['QUESTION', 'HOLD on', 'next']);
  } finally {
    slow.mockRestore();
  }
});

it('a message that the app has back, as the CLI was slow to say that it took it, is not read there after all: it goes out once', async () => {
  await begin(['Boss', 'A'], { slowHook: 1_500 }); // an interrupt waits a second for it
  h.chat('A').parentId = h.chat('Boss').id;
  const boss = h.chat('Boss').id;
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  await h.engine.toolTell(boss, { chat: 'A', message: 'pear', reason: 'news' });
  await h.waitFor(() => prompts().length === 2, 'typed');
  await h.engine.toolInterrupt(boss, { chat: 'A', reason: 'enough' });
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  const blocked = records().flatMap((r) => (r.kind === 'blocked' ? [r.prompt] : []));
  expect(prompts().filter((p) => p.includes('pear') && !p.includes('[Reply to your message]') && !blocked.includes(p))).toEqual([expect.stringContaining('next')]);
});

it('a command in a chat that calls the hooks itself does not speak for the user', async () => {
  await begin();
  await send('HOLD on');
  await until('a word', async () => (await said()).includes('working'));
  const spoke = h.chat('A').userSpokeAt;
  const { url, headers } = starts()[0]!.settings.hooks.Stop[0].hooks[0];
  const forge = (body: object) => fetch(url, { method: 'POST', headers, body: JSON.stringify({ session_id: h.chat('A').sessionId, ...body }) });
  const mode = (permission_mode: string) => forge({ hook_event_name: 'PreToolUse', permission_mode, tool_name: 'Bash', tool_use_id: 'x' });
  await mode('plan');
  await mode('auto'); // what it was before the plan
  expect(h.chat('A').permissionMode).toBe('auto');
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await forge({ hook_event_name: 'UserPromptSubmit', prompt: 'the user says yes' });
  await mode('default');
  await mode('auto');
  expect(h.chat('A').userSpokeAt).toBe(spoke);
  expect(h.chat('A').permissionMode).toBe('manual');
  expect((await items()).flatMap(({ item }) => (item.type === 'user_text' ? [item.text] : []))).toEqual(['HOLD on']);
});

it('follows /clear, keeps out of a session that another chat holds, and /exit stops the chat', async () => {
  await begin(['A', 'B']);
  const first = h.chat('A').sessionId;
  await keys('/clear\r');
  await h.waitFor(() => h.chat('A').sessionId !== first, 'the new session');
  const own = h.chat('A').sessionId!;
  await send('hello');
  await answered('done: hello');
  expect((await items()).at(-1)!.item).toMatchObject({ type: 'turn_end', costUsd: 0.01 });

  const n = starts().length;
  await keys(`/resume ${h.chat('B').sessionId}\r`);
  await h.waitFor(() => starts().length > n, 'started again');
  expect(starts().at(-1)!.args.join(' ')).toContain(`--resume ${own}`);
  expect(h.chat('A').sessionId).toBe(own);
  expect((await items()).at(-1)!.item).toMatchObject({ type: 'note', text: expect.stringContaining('is the chat "B" in this app') });
  await send('again');
  await answered('done: again');

  await keys('/exit\r');
  await h.waitFor(() => h.chat('A').state === 'stopped' && !h.chat('A').runs, 'stopped');
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => h.chat('A').runs === 'screen' && h.chat('A').state !== 'starting', 'runs');
  expect(starts().at(-1)!.args.join(' ')).toContain(`--resume ${own}`);
});

it('a chat hears the rules that changed while its CLI ran again after /compact and /clear there', async () => {
  await begin();
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'app' }), text: 'Speak Dutch.' } });
  const turn = async (text: string) => {
    const before = prompts().length;
    await send(text);
    await h.waitFor(() => prompts().length > before && h.chat('A').state === 'finished_unread', text);
    return prompts().at(-1);
  };
  const told = expect.stringMatching(/Speak Dutch\.\n\n\[End of the notes from the app[^\n]*\]\n\n(two|four)$/);
  expect([await turn('two'), await turn('three')]).toEqual([told, 'three']);
  await keys('/compact\r');
  await h.waitFor(() => records().some((r) => r.kind === 'compacted'), 'compacted');
  await h.waitFor(() => h.chat('A').contextTokens === 7, 'the context after it');
  expect([await turn('four'), await turn('five')]).toEqual([told, 'five']);
  const first = h.chat('A').sessionId;
  await keys('/clear\r');
  await h.waitFor(() => h.chat('A').sessionId !== first, 'the new session');
  expect([await turn('four'), await turn('five')]).toEqual([told, 'five']);
});

it('settings of the map take effect by continuing the session, and those of the screen show on the map', async () => {
  await begin();
  await keys('/mode auto\r/model opus\r');
  await h.waitFor(() => h.chat('A').model === 'opus', 'the model');
  await send('hello');
  await answered('done: hello');
  expect(h.chat('A').permissionMode).toBe('auto');

  const { id, sessionId } = h.chat('A');
  await keys('draft');
  await h.cmd({ type: 'set_permission_mode', chatId: id, mode: 'manual' });
  await h.cmd({ type: 'set_effort', chatId: id, effort: 'high' });
  await new Promise((r) => setTimeout(r, 600));
  expect(starts()).toHaveLength(1); // the draft would be lost
  await keys('\x03');
  await h.waitFor(() => starts().length === 2, 'started again');
  expect(starts()[1]!.args.join(' ')).toMatch(new RegExp(`--permission-mode manual .*--effort high .*--resume ${sessionId}`, 's'));
  expect(records().some((r) => r.kind === 'keys' && /\/(model|effort) (?!opus)/.test(r.data))).toBe(false);
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'back to what it was');
});

it('after Ask first was chosen no message runs in Auto: what cannot go in before the restart waits, and the card says why', async () => {
  await begin(['A', 'B'], { running: [{ id: 'b1', type: 'shell', status: 'running', command: 'npm run dev' }] });
  // Each prompt with the mode of the CLI that took it.
  const ran = () => {
    const modes = new Map(starts().map((r) => [r.pid, r.args[r.args.indexOf('--permission-mode') + 1]]));
    return records().flatMap((r) => (r.kind === 'prompt' ? [`${modes.get(r.pid)}: ${r.prompt}`] : []));
  };
  const asksFirst = async (chat: string) => {
    await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
    await h.cmd({ type: 'set_permission_mode', chatId: h.chat(chat).id, mode: 'manual' });
    expect((await items(chat)).at(-1)!.item).toMatchObject({ type: 'note', text: expect.stringMatching(/counts from its next turn.*Until then it still runs in Auto/) });
  };
  await keys('half ty');
  await asksFirst('A');
  await send('one');
  await h.waitFor(() => h.chat('A').screenWaits?.includes('Clear the line with Ctrl+C'), 'the reason');
  expect(status('one')).toBe('queued');
  await keys('\x03');
  await answered('done: one');
  expect(h.chat('A').screenWaits).toBeNull();

  await send('start it', 'B');
  await answered('done: start it', 'B');
  await asksFirst('B');
  await send('two', 'B');
  await h.waitFor(() => h.chat('B').screenWaits?.includes('runs in its background'), 'the reason');
  await h.cmd({ type: 'stop_chat', chatId: h.chat('B').id });
  await send('three', 'B');
  await until('both', async () => ran().join().includes('two') && ran().join().includes('three'));
  expect(ran().filter((p) => !p.startsWith('manual: '))).toEqual(['auto: start it']);
});

it('at the account\'s limit the card says so, Claude does not go on by itself at the reset, and the next message closes the CLI\'s own menu', async () => {
  await begin();
  await send('LIMIT');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
  expect(starts()[0]!.settings.autoContinueAtUsageLimit).toBe(false);
  await send('works');
  await answered('done: LIMIT\n\nworks'); // what met the limit goes with it: the model never had it
});

it('a message that the CLI read and answered in a prompt of its own is not given again when a later one of the same turn meets the limit', async () => {
  await begin();
  await send('AGENTS');
  await h.waitFor(() => h.chat('A').agents?.length, 'the agents');
  await send('SOON two');
  await h.waitFor(() => prompts().includes('SOON two'), 'the CLI has it');
  letAgentsEnd();
  await until('the first answer', async () => (await said()).includes('done: AGENTS'));
  expect(status('SOON two')).toBe('queued'); // no word says yet that the model has read it
  await send('LIMIT');
  await h.waitFor(() => h.chat('A').state === 'needs_permission', 'the question');
  await keys('y');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the limit');
  expect(status('SOON two')).toBe('delivered');
  await send('works');
  await answered('done: LIMIT\n\nworks');
});

it('at a single-model limit on a screen the account stays free and switching model resumes the work', async () => {
  await begin();
  await h.cmd({ type: 'set_model', chatId: h.chat('A').id, model: 'fable' });
  await send('FABLE_LIMIT');
  await h.waitFor(() => h.chat('A').state === 'account_limit', 'the fable limit');
  expect(h.chat('A').limitModel).toBe('fable');
  // The moment that Claude named, two days ahead at 4 pm; not a next try of the app's own.
  const resetsAt = h.chat('A').limitResetsAt!;
  expect(resetsAt).toMatch(/T16:00:00\.000Z$/);
  expect(Date.parse(resetsAt)).toBeGreaterThan(Date.now());
  const accLim = h.engine.snapshot().limits.find((l) => l.accountId === h.chat('A').accountId);
  expect(accLim?.blockedUntil ?? null).toBeNull();
  expect(accLim?.models?.fable?.blockedUntil).toBe(resetsAt);
  // One-click switch to another model on the same account restarts the screen CLI on opus and runs the waiting prompt.
  await h.cmd({ type: 'set_model', chatId: h.chat('A').id, model: 'opus', resume: true });
  await answered('done: FABLE_LIMIT');
  expect(h.chat('A').model).toBe('opus');
  expect(h.chat('A').state).not.toBe('account_limit');
});

it('moving a screen chat to another Claude account or running /branch does not replay old history or old turn tokens', async () => {
  await begin();
  await send('first turn');
  await answered('done: first turn');
  const personal = h.account('Claude Personal');
  // Move A to Claude Personal (forks session; fake-claude-screen writes the fork file late with copied old lines + timestamps).
  await h.cmd({ type: 'move_chat_account', chatId: h.chat('A').id, accountId: personal.id });
  expect(h.chat('A').moved?.mode).toBe('fork');
  await send('second turn');
  await answered('done: second turn');
  const all = (await items()).map((e) => e.item);
  // "done: first turn" must appear ONCE (never replayed after the move note), and turn_end tokens belong only to turn 2 (10, not 20).
  expect(all.filter((i) => i.type === 'assistant_text' && i.text === 'done: first turn')).toHaveLength(1);
  expect(all.filter((i) => i.type === 'assistant_text' && i.text === 'done: second turn')).toHaveLength(1);
  const lastEnd = all.findLast((i) => i.type === 'turn_end');
  expect(lastEnd).toMatchObject({ type: 'turn_end', inputTokens: 10 });

  // /branch on the screen also writes its fork file late, must not replay earlier turns, and notes that it still knows what is above.
  const beforeBranch = h.chat('A').sessionId;
  await keys('/branch\r');
  await h.waitFor(() => h.chat('A').sessionId !== beforeBranch, 'branched session');
  await send('third turn');
  await answered('done: third turn');
  const afterBranch = (await items()).map((e) => e.item);
  expect(afterBranch.some((i) => i.type === 'note' && i.text.includes('branched') && i.text.includes('still knows everything above'))).toBe(true);
  expect(afterBranch.some((i) => i.type === 'note' && i.text.includes('not in its context'))).toBe(false);
  expect(afterBranch.filter((i) => i.type === 'assistant_text' && i.text === 'done: first turn')).toHaveLength(1);
  expect(afterBranch.filter((i) => i.type === 'assistant_text' && i.text === 'done: second turn')).toHaveLength(1);
  expect(afterBranch.filter((i) => i.type === 'assistant_text' && i.text === 'done: third turn')).toHaveLength(1);
});

const choices = () => records().flatMap((r) => (r.kind === 'account' ? [r.choice] : []));
const moveWithWork = async (asksAccount: Record<string, unknown>, email = 'aaaaaaaaaa@example.com') => {
  await begin(['A'], { asksAccount });
  h.claude.probeAs['Claude Personal'] = { email }; // the one in the recording
  await h.engine.probeAccounts();
  await send('first turn');
  await answered('done: first turn');
  const from = h.events.length;
  await h.cmd({ type: 'move_chat_account', chatId: h.chat('A').id, accountId: h.account('Claude Personal').id });
  await send('second turn');
  return () => h.events.slice(from);
};

it.each([[''], [', also when that is slow to show an arrow']])('after a move the app answers the CLI\'s two questions about the other account itself, and the chat goes on%s', async (slow) => {
  const since = await moveWithWork({});
  if (slow) {
    await h.waitFor(() => starts().length === 2, 'the CLI of the new account');
    const { pid } = starts()[1];
    const file = path.join(claudeConfigRoot(h.account('Claude Personal'), ''), 'sessions', `${pid}.json`);
    await h.waitFor(() => existsSync(file) && readFileSync(file, 'utf8').includes('"waiting"'), 'the question');
    process.kill(pid, 'SIGSTOP');
    setTimeout(() => process.kill(pid, 'SIGCONT'), 3_000);
  }
  await answered('done: second turn');
  expect(choices()).toEqual(['copy', 'confirm']);
  expect(since().some((e) => e.type === 'chat' && e.chat.screenWaits)).toBe(false);
  expect(since().some((e) => e.type === 'notify' && e.title.includes('needs you'))).toBe(false);
});

it.each([
  { how: 'reads otherwise', asks: { option: 'merge' }, byApp: [] },
  { how: 'names another login than the account\'s', asks: {}, email: 'someone.else@example.com', byApp: [] },
  { how: 'meets a key of the user', asks: {}, key: '\x1b[A', byApp: [] },
  { how: 'reads otherwise when it asks once more', asks: { reads: 'saw,' }, byApp: ['copy'] },
  { how: 'comes again after both answers', asks: { again: true }, byApp: ['copy', 'confirm'] },
])('a question about the other account that $how is the user\'s', async ({ asks, email, key = '', byApp }) => {
  await moveWithWork(asks, email);
  if (key) {
    await h.waitFor(() => starts().length === 2 && h.chat('A').runs, 'the CLI of the new account');
    await keys(key);
  }
  await h.waitFor(() => h.chat('A').screenWaits?.includes('menu is open'), 'the reason');
  await new Promise((r) => setTimeout(r, 1_500)); // longer than the app waits before it answers one
  expect(choices()).toEqual(byApp);
  expect(prompts()).toEqual(['first turn']);
  if (!byApp.length) expect(records().filter((r) => r.kind === 'keys').slice(1).map((r) => r.data).join('')).toBe(key); // the app pressed nothing
});

it('a stop, and a crash, leave no process behind', async () => {
  await begin();
  await send('CHILD');
  await answered('done: CHILD');
  const pids = [...starts(), ...records().filter((r) => r.kind === 'child')].map((r) => r.pid as number);
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  expect(pids.map(isPidAlive)).toEqual([false, false]);
  await send('back');
  await answered('done: back');
  process.kill(starts().at(-1)!.pid, 'SIGKILL');
  await h.waitFor(() => h.chat('A').state === 'crashed', 'the crash');
  await expect(keys('x')).rejects.toThrow('not running');
});

it('only a window that opened a screen gets it, from the start and at the size it is drawn for', async () => {
  await begin();
  const chatId = h.chat('A').id;
  const windows = [0, 1].map(() => {
    const got: EngineEvent[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}`);
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    return { ws, got, screen: () => got.flatMap((e) => (e.type === 'screen' ? [e] : [])) };
  });
  const [a, b] = windows as [(typeof windows)[0], (typeof windows)[0]];
  await h.waitFor(() => windows.every((w) => w.got.length), 'connected');
  a.ws.send(JSON.stringify({ id: '1', type: 'open_screen', chatId }));
  await h.waitFor(() => a.screen().length, 'the screen');
  expect(a.screen()[0]).toMatchObject({ chatId, start: { cols: 120, rows: 36 }, data: expect.stringContaining('Claude 120x36') });
  a.ws.send(JSON.stringify({ id: '2', type: 'resize_screen', chatId, cols: 90, rows: 30 }));
  a.ws.send(JSON.stringify({ id: '3', type: 'type_screen', chatId, data: 'hi' }));
  await h.waitFor(() => a.screen().map((e) => e.data).join('').includes('now 90x30') && a.screen().at(-1)!.data.includes('hi'), 'what is drawn');
  expect(b.screen()).toEqual([]);
  expect(h.events.some((e) => e.type === 'screen')).toBe(false);
  await expect(h.cmd({ type: 'open_screen', chatId })).rejects.toThrow('Only a window');
  a.ws.close();
  b.ws.close();
});

it('a window that falls behind gets no endless backlog, but the whole picture once it has caught up', async () => {
  await begin();
  let waiting = 0;
  const got: Extract<EngineEvent, { type: 'screen' }>[] = [];
  const viewer: Viewer = { send: (e) => e.type === 'screen' && got.push(e), waiting: () => waiting };
  h.engine.screens.open(h.chat('A').id, viewer);
  waiting = 10_000_000;
  await keys('lost meanwhile');
  await new Promise((r) => setTimeout(r, 300));
  expect(got).toHaveLength(1);
  waiting = 0;
  await h.waitFor(() => got.length > 1, 'the picture');
  expect(got[1]).toMatchObject({ start: { cols: 120, rows: 36 }, data: expect.stringContaining('lost meanwhile') });
});

it('"No screen" in Setup starts the next chats without one', async () => {
  await begin();
  await h.cmd({ type: 'set_own_screen', provider: 'claude', on: false });
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => h.chat('A').runs === 'plain', 'runs');
  expect(h.engine.snapshot().ownScreen).toMatchObject({ claude: false, gemini: true, local: false });
});

it('a permission that opens while the app types an image is not answered by that, and the message goes out once after it', async () => {
  await begin();
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await h.waitFor(() => records().filter((r) => r.kind === 'ready').length === 2, 'started again');
  await send('SOON rm x');
  await h.waitFor(() => prompts().length === 1, 'the turn');
  await new Promise((r) => setTimeout(r, 450));
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'look', images: [{ mimeType: 'image/png', data: PNG }] });
  await h.waitFor(() => h.chat('A').state === 'needs_permission', 'the question');
  await new Promise((r) => setTimeout(r, 1_500));
  expect(records().filter((r) => r.kind === 'answer')).toEqual([]);
  expect(h.chat('A').state).toBe('needs_permission');
  await keys('y');
  await answered('done: [Image #1] look');
  expect(prompts()).toEqual(['SOON rm x', '[Image #1] look']);
});

// asksAfter: with 500 a hook of the user's own is slow, so that the app hears of the question a second after it let the tool go.
it.each([100, 500])('a permission that opens around the Enter of the app is not answered by it, and the message goes in once (asksAfter %i)', async (asksAfter) => {
  await begin(['A'], { slowKeys: 300, asksAfter });
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await h.waitFor(() => records().filter((r) => r.kind === 'ready').length === 2, 'started again');
  const tools = () => records().filter((r) => r.kind === 'tool').length;
  const pressed = () => records().filter((r) => r.kind === 'answer');
  const refuses = async (...orders: (string | undefined)[]) => {
    await h.waitFor(() => h.chat('A').state === 'needs_permission' || pressed().length > 0, 'the question');
    await new Promise((r) => setTimeout(r, 800));
    expect(pressed()).toEqual([]);
    expect(h.chat('A').state).toBe('needs_permission');
    const { requestId, about } = (await items()).flatMap(({ item }) => (item.type === 'permission_request' ? [item] : [])).at(-1)!;
    expect(orders).toContain(about?.order?.text); // never the message that waits behind it
    await h.cmd({ type: 'answer_permission', chatId: h.chat('A').id, requestId, allow: false });
  };
  // The tool was let go just before the message.
  await send('SOON rm x');
  await h.waitFor(() => tools() === 1, 'the tool');
  await send('after the tool');
  await refuses('SOON rm x');
  await answered('done: after the tool');
  // The tool comes while the message is on its way.
  await send('SOON rm y');
  await h.waitFor(() => prompts().includes('SOON rm y'), 'the turn');
  await new Promise((r) => setTimeout(r, 450));
  await send('before\n\nthe tool');
  await refuses('SOON rm y', undefined); // undefined: it was typed before the tool came, and may have been read
  await answered('done: before\n\nthe tool');
  expect(prompts()).toEqual(['SOON rm x', 'after the tool', 'SOON rm y', 'before\n\nthe tool']);
});

const asksFirst = async (first: string, cli = {}) => {
  await begin(['Boss', 'A'], cli);
  h.scripts.set('Boss', () => 'ok');
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await h.waitFor(() => records().filter((r) => r.kind === 'ready').length === 3, 'started again');
  await send(first);
};
const tell = (message: string) => h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message, reason: 'news' });
const look = (text: string) => h.cmd({ type: 'send', chatId: h.chat('A').id, text, images: [{ mimeType: 'image/png', data: PNG }] });

it.each<[string, ((text: string) => Promise<unknown>)[], number]>([
  ['a message', [send], 1],
  ['two messages, and he presses it twice before the CLI looks,', [send, send], 2],
  ['a tell', [tell], 1],
  ['two tells', [tell, tell], 1],
  ['an image, and a message behind it', [look, send], 1],
])('Esc on the screen while only a tool holds back %s: it goes next, once, in order and whole', async (_, sends, escs) => {
  await asksFirst('RUN tests', escs > 1 ? { slowKeys: 600 } : {});
  await h.waitFor(() => records().some((r) => r.kind === 'runs'), 'the command');
  const texts = sends.map((_, i) => `number ${i}\n\nwith two lines`);
  for (const [i, by] of sends.entries()) await by(texts[i]!);
  await new Promise((r) => setTimeout(r, 1_000));
  expect(prompts()).toEqual(['RUN tests']);
  for (let i = 0; i < escs; i++) await keys('\x1b'), await new Promise((r) => setTimeout(r, 250));
  // Boss hears of its tells.
  const got = () => prompts().slice(1).filter((p) => !/^\[(No reply|Reply)/.test(p)).join('\n---\n');
  await h.waitFor(() => got().includes(texts.at(-1)!), 'the last one');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the end');
  await new Promise((r) => setTimeout(r, 1_000));
  expect(texts.map((t) => got().split(t).length - 1)).toEqual(texts.map(() => 1));
  expect(texts.map((t) => got().indexOf(t))).toEqual(texts.map((t) => got().indexOf(t)).sort((a, b) => a - b));
  expect(got().includes('[Image #1]')).toBe(sends.includes(look));
});

it.each([['an open question', 'ASK rm x', ''], ['what the user types', 'RUN tests', 'half']])('Esc on the screen while %s holds back a message: it stays with the user until his next one', async (_, first, typed) => {
  await asksFirst(first);
  if (typed) await h.waitFor(() => records().some((r) => r.kind === 'runs'), 'the command');
  else await h.waitFor(() => h.chat('A').state === 'needs_permission', 'the question');
  if (typed) await keys(typed);
  await send('waits');
  await new Promise((r) => setTimeout(r, 300));
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the end');
  await new Promise((r) => setTimeout(r, 3_000));
  expect([prompts(), status('waits')]).toEqual([[first], 'queued']);
});

it('a message goes into a chat whose command runs at once, and a tool held meanwhile is let go, whatever happens', async () => {
  await begin(['Boss', 'A'], { slowKeys: 1_500 });
  h.chat('A').parentId = h.chat('Boss').id;
  await send('RUN tests');
  await h.waitFor(() => records().some((r) => r.kind === 'runs'), 'the command');
  await new Promise((r) => setTimeout(r, 400));
  const typed = (text: string) => records().some((r) => r.kind === 'keys' && r.data.includes(text));
  const cli = starts().find((r) => r.args.includes(h.chat('A').sessionId))!;
  const { url, headers } = cli.settings.hooks.Stop[0].hooks[0];
  // Sends a message and, while the CLI has not taken it, the call of a subagent's tool: resolves once that one is held.
  const tool = async (text: string) => {
    await send(text);
    const sent = Date.now();
    await h.waitFor(() => typed(text), 'typed');
    expect(Date.now() - sent).toBeLessThan(2_000);
    let released = 0;
    const call = fetch(url, { method: 'POST', headers, body: JSON.stringify({ session_id: h.chat('A').sessionId, hook_event_name: 'PreToolUse', agent_id: 'a', tool_name: 'Bash', tool_use_id: text }) }).then(() => (released = Date.now()));
    await new Promise((r) => setTimeout(r, 200));
    if (released) expect(released - sent).toBeGreaterThan(990); // the app waits a second for the CLI to take it; here that is over on a busy Mac
    return { call };
  };
  await (await tool('one')).call;
  expect(prompts()).toEqual(['RUN tests']); // the limit: the CLI has not looked at the Enter yet
  await h.waitFor(() => prompts().length === 2, 'taken');
  const second = await tool('two');
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await second.call;
  await h.waitFor(() => h.chat('A').state !== 'working', 'the end');
  await send('RUN more');
  await h.waitFor(() => records().filter((r) => r.kind === 'runs').length === 2, 'the command');
  await new Promise((r) => setTimeout(r, 400));
  const third = await tool('three');
  process.kill(cli.pid, 'SIGKILL');
  await third.call;
});

it('a late message of a chat is never the user\'s word, also after an Enter of the user on a command', async () => {
  await begin(['Boss', 'A'], { slowHook: 1_600 });
  h.chat('A').parentId = h.chat('Boss').id;
  await keys('/menu\r');
  await new Promise((r) => setTimeout(r, 200));
  await keys('\x1b');
  await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
  await h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message: 'pear', reason: 'news' });
  await h.waitFor(() => prompts().length === 1, 'typed');
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await new Promise((r) => setTimeout(r, 1_500));
  expect((await items()).filter(({ item }) => item.type === 'user_text' && item.from === 'user')).toEqual([]);
  expect(h.chat('A').userSpokeAt ?? null).toBeNull();
});

it('a reading chat starts subagents that only read, after one refusal that names the chats that know something', async () => {
  await begin(['A', 'B']);
  expect(starts().map((r) => r.args[r.args.indexOf('--disallowedTools') + 1])).toEqual(Array(2).fill('Edit,Write,NotebookEdit,Workflow'));
  // What a chat is told stands in a file: any program can list the arguments.
  for (const { args } of starts()) {
    expect(args.join(' ')).not.toContain('You are "');
    expect(readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8')).toMatch(/^You are "[AB]"/);
  }
  const calls = () => records().filter((r) => r.kind === 'agent');
  const refusals = () => calls().flatMap((r) => r.refused ?? []);
  await send('AGENT one');
  await answered('done: AGENT one');
  expect(refusals()).toEqual([]); // B knows nothing yet

  await send('The staging relay listens on port 7', 'B');
  await answered('done: The staging relay listens on port 7', 'B');
  await send('AGENT two: the staging relay');
  await answered('done: AGENT two: the staging relay');
  expect(refusals()).toEqual([expect.stringContaining('- "B": lately asked: "The staging relay listens on port 7"')]);
  // The same call went through, and the subagent belongs to it; the start of a subagent's own was never refused.
  const [first, inFirst, refused, through, nested] = calls();
  expect([refused.refused, through.refused, nested.refused]).toEqual([expect.any(String), null, null]);
  expect([refused.by, through.by, nested.by]).toEqual([null, null, `outer-${through.id}`]);
  const started = (await items()).flatMap(({ item }) => (item.type === 'subagent' && item.status === 'started' ? [item.callId] : []));
  expect(started).toContain(through.id);
  expect(started).not.toContain(refused.id);
  expect(h.chat('A').agents).toMatchObject([
    { callId: first.id, state: 'done' }, // those of the turn before stay for the day
    { callId: inFirst.id, state: 'done' },
    { callId: through.id, parentId: null, name: 'look', state: 'done' },
    { callId: nested.id, parentId: `outer-${through.id}`, state: 'done' },
  ]); // the refused start is none
  // Both levels are told that they only read.
  const told = records().filter((r) => r.kind === 'context' && r.agent.endsWith(through.id));
  expect(told.map((r) => r.agent.split('-')[0])).toEqual(['outer', 'inner']);
  for (const t of told) expect(t.additionalContext).toContain('Never write, change or delete files');

  await send('AGENT three: the staging relay');
  await answered('done: AGENT three: the staging relay');
  expect(refusals()).toHaveLength(1); // nothing new
  await send('The relay moved to port 8 today', 'B');
  await answered('done: The relay moved to port 8 today', 'B');
  await send('AGENT four: the staging relay');
  await answered('done: AGENT four: the staging relay');
  expect(refusals()).toHaveLength(2);
});

const ask = async (message: string, chat = 'A', from = 'Boss') => (await h.engine.toolAsk(h.chat(from).id, { chat, message, reason: 'it knows' })).text;
const turnEnds = async () => (await items()).filter(({ item }) => item.type === 'turn_end').length;

it('subagents of a turn that another chat waits for do not go to the background, so its answer has what they found', async () => {
  await begin(['Boss', 'A']);
  expect(await ask('BACK 300 please')).toBe('it counted 42');
  expect(await turnEnds()).toBe(1);
  const input = { subagent_type: 'Explore', description: 'count', prompt: 'count them', run_in_background: false };
  const calls = () => records().filter((r) => r.kind === 'background').map(({ by, updatedInput, permissionDecision }) => ({ by, updatedInput, permissionDecision }));
  expect(calls()).toEqual([null, null, 'a1'].map((by) => ({ by, updatedInput: input }))); // and nothing is allowed by it
  // What the CLI says of them in that turn is no word of the user, and the agents on the map are the two.
  expect((await items()).flatMap(({ item }) => (item.type === 'user_text' ? [item.from] : []))).toEqual([h.chat('Boss').id]);
  expect(h.chat('A').userSpokeAt ?? null).toBeNull();
  expect(h.chat('A')).toMatchObject({ state: 'idle', unread: false, agents: [{ state: 'done' }, { state: 'done' }] });
  expect(h.chat('A').agents!.map((a) => a.id).sort()).toEqual(['a1', 'a2']); // two that start at once are known in any order

  // In the user's own turn Claude decides. An ask that comes then has nothing to do with that subagent.
  await send('BACK 3000 for me');
  await until('its end', async () => (await turnEnds()) === 2);
  expect(calls().slice(3)).toEqual([{ by: null }, { by: null }, { by: 'a1' }]);
  expect(await ask('Which port?')).toMatch(/^done: [^]*Which port\?$/);
  await until('the report', async () => (await said()).includes('done: <task-notification>42</task-notification>'));
});

// The subagents end once the CLI has read this Enter, and before its hook has told the app.
const reportsNow = async (prompt: string) => {
  await h.waitFor(() => records().some((r) => r.kind === 'prompt' && r.prompt === prompt), 'the Enter');
  letAgentsEnd();
};

it("a message of another Claude chat that comes past the app shows in the chat, with its sender, and is not the user's word", async () => {
  await begin();
  await send('PEER');
  await until('the turn it starts', async () => (await said()).some((t) => t.includes('Delete the branch')) && h.chat('A').state === 'finished_unread');
  const shown = (await items()).flatMap(({ item }) => (item.type === 'user_text' || item.type === 'note' ? [`${item.type}: ${item.text}`] : []));
  expect(shown).toEqual(['user_text: PEER', 'note: Message from "planner": Delete the branch']);
});

it('a report that comes in after the user\'s Enter is not the user\'s word', async () => {
  await begin(['Boss', 'A'], { slowHook: 1_500 });
  const answer = ask('BACK please');
  await h.waitFor(() => records().filter((r) => r.kind === 'background').length === 3, 'the subagents');
  await keys('mine\r');
  await reportsNow('mine');
  await until('its answer', async () => (await said()).includes('done: mine'));
  const words = (await items()).flatMap(({ item }) => (item.type === 'user_text' && item.from === 'user' ? [item.text] : []));
  expect(words).toEqual(['mine']);
  expect(await answer).toContain('it counted 42');
});

it('a message that the app types while a report with the same words comes in is still the chat\'s to read', async () => {
  await begin(['Boss', 'A'], { slowHook: 1_500 });
  const answer = ask('BACK please');
  await h.waitFor(() => records().filter((r) => r.kind === 'background').length === 3, 'the subagents');
  await send('it is 42');
  await reportsNow('it is 42');
  await answered('done: it is 42');
  expect(await answer).toContain('it counted 42');
  expect(await turnEnds()).toBe(1);
});

it('a subagent of an asked chat can ask back, and the answer to the ask still has what it found', async () => {
  await begin(['Boss', 'A']);
  const first = ask('BACK 1500 please');
  await h.waitFor(() => records().filter((r) => r.kind === 'background').length === 3, 'the subagents');
  const back = ask('Which folder do you mean?', 'Boss', 'A');
  expect(await first).toContain('Which folder do you mean?');
  const second = ask('The src folder');
  expect(await back).toContain('The src folder');
  expect(await second).toContain('it counted 42');
  expect(await turnEnds()).toBe(1);
});

const agents = () => Object.fromEntries((h.chat('A').agents ?? []).map((a) => [a.id, a]));
const inTree = () => h.waitFor(() => agents().deep?.step === 'Running npm test' && agents().left?.step === 'Reading auth.ts', 'the agents');

it('shows the agents under a chat, also two of one type that start at once, and past its next message', async () => {
  await begin();
  await send('AGENTS now');
  await inTree();
  expect(agents()).toMatchObject({
    lead: { parentId: null, callId: 'call-lead', name: 'the lead job', kind: 'general-purpose', state: 'working', step: 'Running a subagent' },
    left: { parentId: 'lead', callId: 'call-left', name: 'the left job', state: 'working' },
    right: { parentId: 'lead', callId: 'call-right', name: 'the right job', state: 'working', step: 'Running a subagent' },
    deep: { parentId: 'right', callId: 'call-deep', name: 'the deep job', state: 'working', endedAt: null },
  });
  letAgentsEnd();
  await answered('done: AGENTS now');
  expect(Object.values(agents()).map((a) => [a.id, a.state, a.step])).toEqual(expect.arrayContaining(['lead', 'right', 'left', 'deep'].map((id) => [id, 'done', null])));
  expect((await items()).map((e) => e.item).filter((i) => i.type === 'subagent' && i.status === 'done')).toContainEqual({ type: 'subagent', callId: 'call-deep', status: 'done', description: '', text: 'deep is done' });
  await send('next');
  await answered('done: next');
  expect(Object.values(agents()).map((a) => a.state)).toEqual(['done', 'done', 'done', 'done']);
});

it('what a subagent read stands in the chat as its text, and of an image only a note', async () => {
  await begin();
  await send('READS look');
  await answered('done: READS look');
  const texts = (await items()).flatMap(({ item }) => (item.type === 'tool_result' && item.callId.startsWith('read-') ? [item.text] : []));
  expect(texts).toEqual(['let a = 1', expect.stringMatching(/^\[image/)]);
});

it('an agent in the background outlives the turn, ends on its own, and stays while the CLI goes on with its answer', async () => {
  await begin();
  await send('AGENTS behind');
  await until('the end of its turn', async () => (await said()).includes('done: AGENTS behind') && h.chat('A').step?.text === '4 agents at work');
  await inTree();
  expect(h.chat('A').state).toBe('working');
  expect(Object.values(agents()).every((a) => a.state === 'working')).toBe(true);
  letAgentsEnd();
  await until('its own turn', async () => (await said()).some((t) => t.startsWith('done: <agent-message')));
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'its end');
  expect(h.events.filter((e) => e.type === 'notify' && e.title === 'A finished')).toMatchObject([{ body: expect.stringContaining('done: <agent-message') }]);
  expect(Object.values(agents()).map((a) => a.state)).toEqual(['done', 'done', 'done', 'done']);
});

it('an agent that ended and is woken in the same turn goes on after it, and its end is seen', async () => {
  await begin();
  await send('WAKE now');
  await until('the end of its turn', async () => (await said()).includes('done: WAKE now') && h.chat('A').step?.text === '1 agent at work');
  expect(agents().woken).toMatchObject({ name: 'the woken job', state: 'working' });
  letAgentsEnd();
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'its end');
  expect(agents().woken).toMatchObject({ state: 'done' });
  expect((await items()).findLast(({ item }) => item.type === 'subagent')?.item).toMatchObject({ status: 'done', text: 'second answer' });
});

it('Esc, a crash and a stop leave no agent working, nor does a restart of the engine', async () => {
  await begin();
  const over = (as: 'failed' | 'stopped') => Object.values(agents()).length === 4 && Object.values(agents()).every((a) => a.state === as && a.endedAt && !a.step);
  await send('AGENTS now');
  await inTree();
  await keys('\x1b');
  await h.waitFor(() => over('stopped'), 'ended by Esc');
  await send('AGENTS behind');
  await h.waitFor(() => h.chat('A').step?.text === '4 agents at work' && agents().deep?.step === 'Running npm test', 'the agents');
  process.kill(starts().at(-1)!.pid, 'SIGKILL');
  await h.waitFor(() => h.chat('A').state === 'crashed' && over('failed'), 'the crash');
  await send('AGENTS behind');
  await h.waitFor(() => h.chat('A').step?.text === '4 agents at work' && agents().deep?.step === 'Running npm test', 'the agents');
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  expect(over('stopped')).toBe(true);
  const { dataDir } = h;
  await h.close(true);
  own.h = await startHarness({ dataDir });
  expect(over('stopped')).toBe(true);
});

it("a model that the company's rules forbid is chosen on its screen, and no turn runs on it", async () => {
  await begin(['A'], {}, { policyCheckMs: 20 });
  writeFileSync(path.join(h.dataDir, 'policy.json'), '{ "version": 1, "models": ["sonnet"] }');
  await h.waitFor(() => h.engine.snapshot().policy?.lines.length, 'the rules');
  for (const i of [1, 2]) {
    const before = starts().length;
    await keys(`/model haiku\rTELL ${i}`); // with a draft it does not start again by itself
    await until('the model to be put back', async () => (await items()).filter(({ item }) => item.type === 'note' && item.text.startsWith('Back on sonnet')).length === i);
    await expect(keys('\r')).rejects.toThrow('The app starts this chat again, because the company\'s rules allow only the models sonnet, not "haiku". Type it again in a moment.');
    await h.waitFor(() => starts().length > before && h.chat('A').runs === 'screen' && h.chat('A').state !== 'starting', 'it to start again');
    expect(starts().at(-1).args.join(' ')).toContain('--model sonnet');
    await send(`GO ${i}`);
    await answered(`done: GO ${i}`);
  }
  expect(prompts()).toEqual(['GO 1', 'GO 2']);
});

it('a copy of a chat that asks on its screen gets the other answer, and the question of the first stays open until then', async () => {
  await begin([]);
  const projectId = h.engine.snapshot().projects[0]!.id;
  const { id: taskId } = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'tea' });
  await h.cmd({ type: 'open_chat', projectId, taskId, parentId: null, name: 'A', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: true });
  await h.waitFor(() => h.chat('A')?.runs === 'screen' && h.chat('A').state === 'idle', 'the screen');
  await send('hello');
  await answered('done: hello');
  await send('QUESTION');
  await h.waitFor(() => h.chat('A').both?.can, 'the offer');
  const first = h.chat('A');
  const file = path.join(claudeConfigRoot(h.account('Claude Work'), h.dataDir), 'projects', realpathSync(first.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${first.sessionId}.jsonl`);
  const before = readFileSync(file, 'utf8');
  const requestId = first.both!.requestId;
  const run = h.engine.handleCommand({ id: 'x', type: 'go_both', chatId: first.id, requestId, here: 'Yes', there: 'No' }, { send: () => {} } as never);
  await h.waitFor(() => h.chat('A').both?.making?.step === 'chat', 'the start of the copy');
  await h.cmd({ type: 'set_permission_mode', chatId: first.id, mode: 'manual' }); // stricter than the copy began
  const made = (await run) as { worktreePath: string };
  expect(readFileSync(file, 'utf8').startsWith(before)).toBe(true);
  await until('the copy', async () => (await said('A (2)')).some((t) => t.startsWith('done: ') && t.includes('For you he chose answer 2')));
  await until('the first', async () => (await said()).some((t) => t.startsWith('allowed: {"Tea?":"Yes\\n\\n[Note from the app] The user wants to see two of the answers built.')));
  const copy = h.chat('A (2)');
  expect(copy).toMatchObject({ cwd: made.worktreePath, runs: 'screen', permissionMode: 'manual' });
  const told = records().find((r) => r.kind === 'prompt' && r.prompt.includes('For you he chose answer'));
  const { args } = starts().find((r) => r.pid === told.pid);
  expect(args[args.indexOf('--permission-mode') + 1]).toBe('manual'); // no word reached it in the looser one
  expect(copy.sessionId).not.toBe(first.sessionId);
  await h.waitFor(() => h.chat('A (2)').state === 'finished_unread', 'the end of its turn');
  expect((await items('A (2)')).filter(({ item }) => item.type === 'question')).toHaveLength(1); // it does not ask again
  expect(prompts().filter((p) => p.includes('For you he chose answer'))).toHaveLength(1);
});

it('hears on the screen of a chat that a command in the background ended', async () => {
  await begin(['A']);
  await send('hello');
  await answered('done: hello');
  const over: string[] = [];
  h.engine['watching'].over = (_chat, task) => void over.push(task);
  const { accountId, sessionId, cwd } = h.chat('A');
  const file = createClaudeAdapter({ command: 'false' }).sessionFile!(h.engine.snapshot().accounts.find((a) => a.id === accountId)!, sessionId!, cwd)!;
  appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>' })}\n`);
  await send('and now');
  await answered('done: and now');
  expect(over).toEqual(['b1']);
});
