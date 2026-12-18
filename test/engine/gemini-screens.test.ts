// Gemini chats on a screen of their own: the engine and the real adapter with a fake interactive agy in a pseudo-terminal.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/shared/protocol.js';
import { isPidAlive } from '../../src/engine/adapters/common.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import { scenario, tempDir } from '../../src/engine/adapters/__fixtures__/harness.js';
import { startHarness, type Harness } from './harness.js';

const FAKE = path.join(import.meta.dirname, '../../src/engine/adapters/__fixtures__/fake-agy-screen.mjs');
let h: Harness;
let records: () => any[];
afterEach(() => h.close());

async function begin(chats: string[] = ['A'], cli: Record<string, unknown> = {}, settings: object = {}): Promise<void> {
  h = await startHarness({ quietCheckMs: 200 });
  const home = path.join(tempDir(), "the user's home");
  mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
  mkdirSync(path.join(home, '.gemini/config'), { recursive: true });
  writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify(settings));
  writeFileSync(path.join(home, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { theirs: {} } }));
  const s = scenario(home, { home, ...cli });
  records = s.records;
  const real = createGeminiAdapter({ command: process.execPath, commandArgs: [FAKE, s.file], home, configDir: path.join(home, 'chats') });
  h.gemini.start = (o) => real.start({ ...o, model: 'gemini-4-neon', effort: o.effort ?? 'high' }) as never;
  await h.setup(Object.fromEntries(chats.map((c) => [c, 'Gemini'])));
  if (!cli.trust) await ready(chats.length);
}
// The app has opened /mcp and closed it again.
const ready = (n: number) => h.waitFor(() => records().filter((r) => r.kind === 'keys' && r.data === '\x1b').length >= n, 'the screens');
const keys = (data: string, chat = 'A') => h.cmd({ type: 'type_screen', chatId: h.chat(chat).id, data });
const send = (text: string, chat = 'A') => h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
const prompts = () => records().flatMap((r) => (r.kind === 'prompt' ? [r.prompt.trim()] : []));
const times = (word: string) => prompts().join('\n').split(word).length - 1; // that agy read it
const starts = () => records().filter((r) => r.kind === 'start');
const items = async (chat = 'A') =>
  ((await h.engine.handleCommand({ id: 'x', type: 'get_transcript', chatId: h.chat(chat).id, afterSeq: 0 })) as { item: TranscriptItem }[]).map((e) => e.item);
const said = async (chat = 'A') => (await items(chat)).flatMap((i) => (i.type === 'assistant_text' ? [i.text.trim()] : []));
const usersWords = async () => (await items()).flatMap((i) => (i.type === 'user_text' && i.from === 'user' ? [i.text] : []));
const until = async (what: string, test: () => Promise<boolean>) => {
  const end = Date.now() + 12_000;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify([records().filter((r) => r.kind !== 'start').slice(-12), h.chat('A'), (await items()).slice(-6)])}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const answered = (text: string, chat = 'A') => until(text, async () => (await said(chat)).includes(text) && h.chat(chat).state === 'finished_unread');
const holds = (text = 'HOLD on') => h.waitFor(() => prompts().at(-1) === text && h.chat('A').step?.text.includes('sleep 99'), 'its command');
const waitsFor = (words: string) => h.waitFor(() => h.chat('A').screenWaits?.includes(words), words);
const status = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text)?.status;
const tell = (message: string) => h.engine.toolTell(h.chat('Boss').id, { chat: 'A', message, reason: 'news' });
const beMaster = () => void (h.chat('A').parentId = h.chat('Boss').id);

it('types a message as it was written, shows the turn, and has the app\'s tools and its instructions from the first turn on', async () => {
  await begin();
  await send('TOOL now');
  await until('the call', async () => (await said()).some((t) => t.startsWith('called: ') && !t.includes('no tool')));
  expect((await items()).find((i) => i.type === 'tool_call')).toMatchObject({ name: 'mcp__orchestrator__list_chats' });
  const odd = `two\n\nlines of Türkçe 🚀\n/and a long one ${'x'.repeat(1500)} with @name`;
  await send(odd);
  await answered(`done: ${odd}`);
  await send('!ls');
  await answered('done:  !ls');
  expect(status('!ls')).toBe('delivered');
  expect((await items()).at(-1)).toMatchObject({ type: 'turn_end', inputTokens: 10, outputTokens: 5 });
  expect(h.chat('A')).toMatchObject({ contextTokens: 123, contextWindow: 1_000_000, imageInput: true });
  expect(h.engine.snapshot().limits.find((l) => l.accountId === h.chat('A').accountId)).toMatchObject({ fiveHour: { usedPct: 25 }, weekly: { usedPct: 50 } });

  const start = starts()[0]!;
  expect(start.args.join(' ')).toContain('--no-server --model gemini-4-neon-high');
  expect(start.rules.join('')).toContain('You are "A"');
  expect(start.secret).toBe(false); // the chat's commands get its environment, and the model can see its folder
});

it('a reader cannot change files, and "Ask first" and "Auto" are agy\'s own modes; the user\'s rules stay', async () => {
  const theirs = { allow: ['command(git status)', 'mcp(*)'], deny: ['read_file(/secret)'], ask: ['command(rm)'] };
  await begin(['A'], {}, { permissions: theirs, title: { type: 'command', command: 'cat > /dev/null' } });
  await send('EDIT it');
  await answered('refused');
  const { permissions, agentMode } = starts()[0]!.settings;
  expect(permissions).toEqual({
    allow: ['command(git status)', 'mcp(orchestrator_orchestrator/*)'],
    deny: ['read_file(/secret)', 'write_file(*)', 'mcp(theirs/*)'],
    ask: ['command(rm)'],
  });
  expect(starts()[0]!.args.join(' ')).toContain('--mode auto');
  expect(h.chat('A')).toMatchObject({ permissionMode: 'auto', model: 'sonnet' }); // as it was set: agy names others while it starts

  await send('/usage'); // the menu that it opens there is in nobody's way
  await answered('It ran on its screen: what it says is there.');
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await h.waitFor(() => starts().length === 2, 'started again');
  expect(starts()[1]!.args).not.toContain('--mode');
  expect(starts()[1]!.args.join(' ')).toContain(`--conversation ${h.chat('A').sessionId}`);
  expect(agentMode).toBe(''); // asks first: agy would start in auto
  expect(starts()[1]!.settings.permissions.deny).toContain('write_file(*)');
});

it('types only into an empty line, says what the message waits for, and then types it once', async () => {
  await begin();
  await keys('half ty');
  await send('one');
  await waitsFor('half typed');
  expect(status('one')).toBe('queued');
  await keys('ped\r');
  await answered('done: half typed');
  await answered('done: one');
  expect(h.chat('A').screenWaits).toBeNull();

  await keys('/usage\r');
  await send('two');
  await waitsFor('a menu may be open');
  await keys('\x1b');
  await answered('done: two');
  expect(prompts()).toEqual(['half typed', 'one', 'two']);
  expect((await usersWords()).sort()).toEqual(['half typed', 'one', 'two']);
});

it('a message whose Enter was lost is typed again only when the line is surely empty', async () => {
  await begin(['A'], { losesEnter: true });
  await send('lost');
  await waitsFor('did not take it');
  await keys('\x15');
  await new Promise((r) => setTimeout(r, 1_800)); // the user types no more
  expect(prompts()).toEqual([]);
  await keys('\x15'.repeat(21));
  await answered('done: lost');
  expect(prompts()).toEqual(['lost']);
});

it('a message goes into the running turn at once; what the user sends there waits, as agy does it, and is the user\'s word', async () => {
  await begin(['Boss', 'A']);
  beMaster();
  await send('HOLD on');
  await holds();
  await tell('pear');
  await until('pear', async () => (await said()).some((t) => t.startsWith('done: ') && t.includes('pear')));
  expect(prompts()).toHaveLength(2);

  await send('HOLD on');
  await holds();
  const spoke = h.chat('A').userSpokeAt!;
  await keys('mine\r');
  await new Promise((r) => setTimeout(r, 300));
  expect(h.chat('A').userSpokeAt).toBe(spoke);
  await tell('plum');
  await answered('done: mine');
  expect(Date.parse(h.chat('A').userSpokeAt!)).toBeGreaterThan(Date.parse(spoke));
  expect(await usersWords()).toEqual(['HOLD on', 'HOLD on', 'mine']); // never the words of a chat
});

it('a command that prints agy\'s states, and writes to its log, ends no turn, answers nothing and speaks for nobody', async () => {
  await begin(['Boss', 'A']);
  beMaster();
  await send('FORGE');
  await h.waitFor(() => records().some((r) => r.kind === 'forged'), 'printed');
  const spoke = h.chat('A').userSpokeAt;
  expect(h.chat('A').state).toBe('working');
  expect((await items()).filter((i) => i.type === 'turn_end' || i.type === 'permission_request')).toEqual([]);
  expect(h.chat('A').userSpokeAt).toBe(spoke);
  expect(await usersWords()).toEqual(['FORGE']);
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await send('next');
  await answered('done: next');
});

it('the map shows what agy waits for; only its screen answers, and nothing is typed meanwhile', async () => {
  await begin();
  await send('ASK rm x');
  await waitsFor('It asks for your permission: Bash: rm x. Answer on its screen.');
  expect((await items()).some((i) => i.type === 'permission_request')).toBe(false); // no Allow that could hit another question
  await send('read later');
  await new Promise((r) => setTimeout(r, 400));
  expect(records().some((r) => r.kind === 'keys' && r.data.includes('read later'))).toBe(false);
  await keys('1');
  await answered('done: read later');
  expect(await said()).toContain('allowed');
  expect(h.chat('A').screenWaits).toBeNull();

  await send('QUESTION');
  await waitsFor('It asks you: Tea?');
  await keys('green\r');
  await answered('answer: green');
  await send('free again'); // the user's answer did not go into the line
  await answered('done: free again');
});

it('Esc ends the turn; a message that had not reached the model is the chat\'s next turn, and goes out once', async () => {
  await begin(['Boss', 'A'], { slowStep: true });
  beMaster();
  await send('HOLD on');
  await holds();
  await tell('pear');
  await h.waitFor(() => records().some((r) => r.kind === 'keys' && r.data === '\x1bm'), 'sent');
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state !== 'working', 'the end');
  expect((await items()).filter((i) => i.type === 'note' && i.text === 'You interrupted it on its screen.')).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  expect(times('pear')).toBe(1);
  expect(prompts().at(-1)).toMatch(/pear[\s\S]*next/);
});

it('a master interrupts: what the chat had not read goes out once, and what the user had typed stays', async () => {
  await begin(['Boss', 'A'], { slowStep: true });
  beMaster();
  const stop = () => h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  const sentNow = (n: number) => h.waitFor(() => records().filter((r) => r.kind === 'keys' && r.data === '\x1bm').length === n, 'sent');
  await send('HOLD on');
  await holds();
  await tell('pear');
  await sentNow(1);
  await stop();
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  expect(times('pear')).toBe(1);

  await send('HOLD on');
  await holds();
  await tell('plum');
  await sentNow(2);
  await new Promise((r) => setTimeout(r, 1_100));
  await keys('my draft');
  await stop();
  expect((await items()).some((i) => i.type === 'error' && i.text.includes('stands in the line'))).toBe(true);
  await keys('\r');
  await until('both', async () => prompts().at(-1)!.includes('my draft'));
  await send('last');
  await until('last', async () => (await said()).some((t) => t.includes('last')));
  expect(times('plum')).toBe(1);
});

it('a folder that agy asks about first: the app says so, answers nothing and sends nothing', async () => {
  await begin(['A'], { trust: true });
  await send('hello');
  await waitsFor('trust this folder');
  expect(h.events.filter((e) => e.type === 'notify').at(-1)).toMatchObject({ title: 'A needs you' });
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  await keys('\r');
  await answered('done: hello');
  expect(h.chat('A').screenWaits).toBeNull();
});

it('follows /clear, the model and the mode of the screen; /exit stops the chat, which continues its session later', async () => {
  await begin();
  await send('one');
  await answered('done: one');
  const first = h.chat('A').sessionId;
  await keys('/clear\r');
  await h.waitFor(() => h.chat('A').sessionId !== first, 'the new session');
  await send('two');
  await answered('done: two');
  await keys('/model low\r');
  await h.waitFor(() => h.chat('A').effort === 'low', 'the level');
  const shiftTab = '\x1b[Z';
  await keys(shiftTab + shiftTab); // plan, and what asks for all
  await h.waitFor(() => h.chat('A').permissionMode === 'manual', 'the mode');
  await keys(shiftTab);
  await until('the note', async () => (await items()).some((i) => i.type === 'note' && i.text.includes('accept-edits')));
  expect(h.chat('A').permissionMode).toBe('manual'); // more than that is the user's choice
  await keys(shiftTab);
  await h.waitFor(() => h.chat('A').permissionMode === 'auto', 'the mode');

  const own = h.chat('A').sessionId;
  await keys('/exit\r');
  await h.waitFor(() => h.chat('A').state === 'stopped' && !h.chat('A').runs, 'stopped');
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => starts().length === 2, 'started again');
  expect(starts()[1]!.args.join(' ')).toContain(`--conversation ${own}`);
  await send('three');
  await answered('done: three');
  expect(await said()).toEqual(['done: one', 'done: two', 'done: three']); // what was there before is not shown twice
});

it('an error and the account\'s limit end the turn and say so', async () => {
  await begin();
  await send('ERR');
  await until('the error', async () => (await items()).some((i) => i.type === 'error' && i.text === 'the service is unavailable') && h.chat('A').state === 'finished_unread');
  await send('LIMIT'); // agy gets it after the one that failed
  await until('the limit', async () => h.chat('A').state === 'account_limit');
});

it('a stop, and a crash, leave no process behind', async () => {
  await begin();
  await send('CHILD');
  await answered('done: CHILD');
  const pids = records().flatMap((r) => (['start', 'mcp', 'child'].includes(r.kind) ? [r.pid as number] : []));
  expect(pids.map(isPidAlive)).toEqual([true, true, true]);
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  expect(pids.map(isPidAlive)).toEqual([false, false, false]);
  await send('back');
  await answered('done: back');
  process.kill(starts().at(-1)!.pid, 'SIGKILL');
  await h.waitFor(() => h.chat('A').state === 'crashed', 'the crash');
  const bridge = records().filter((r) => r.kind === 'mcp').at(-1)!.pid;
  await h.waitFor(() => !isPidAlive(bridge), 'the end of its MCP server');
});

it('"No screen" in Setup counts for Gemini alone', async () => {
  await begin();
  await h.cmd({ type: 'set_own_screen', provider: 'gemini', on: false });
  expect(h.engine.snapshot().ownScreen).toEqual({ claude: true, gemini: false });
  let screen: unknown = 'not started';
  h.gemini.start = (o) => ((screen = o.screen), Promise.reject(new Error('enough')));
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => screen !== 'not started', 'the start');
  expect(screen).toBeNull();
});

it('in a task\'s worktree a Gemini chat starts without a screen: agy would ask there whether the user trusts the folder', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ Worker: 'Gemini', Claude: 'Claude Work' }, { task: true });
  await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Shared', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null });
  await h.waitFor(() => h.chat('Shared').state === 'idle', 'its start');
  const screens = [...h.gemini.started, ...h.claude.started].map((s) => [s.name, !!s.options.screen]);
  expect(Object.fromEntries(screens)).toEqual({ Worker: false, Shared: true, Claude: true });
});
