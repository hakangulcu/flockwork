// Gemini chats on a screen of their own, with the engine and a fake agy.
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it as alone, vi } from 'vitest';
import { isPidAlive } from '../../src/engine/adapters/common.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import { geminiBrainDir } from '../../src/engine/adapters/gemini-common.js';
import { logOf } from '../../src/engine/adapters/gemini-log.js';
import { h, records, begin, beginPlain, keys, send, prompts, times, answers, typedAndSent, starts, items, said, usersWords, until, answered, holds, letAgentsEnd, home, waitsFor, status, tell, beMaster, escs, sleep } from './agy-screen.js';
import { SLEEP_AFTER_MS } from '../../src/engine/sleep.js';

const it = alone.concurrent; // they mostly wait for their CLIs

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
  await begin(['A'], {}, { permissions: theirs, title: { type: 'command', command: 'cat > /dev/null' } }, { policyCheckMs: 100 });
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
  await answered('It ran in its terminal: what it says is there.');
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' });
  await h.waitFor(() => starts().length === 2, 'started again');
  expect(starts()[1]!.args).not.toContain('--mode');
  expect(starts()[1]!.args.join(' ')).toContain(`--conversation ${h.chat('A').sessionId}`);
  expect(agentMode).toBe(''); // asks first: agy would start in auto
  expect(starts()[1]!.settings.permissions.deny).toContain('write_file(*)');

  // Under company's rules that forbid it, agy itself refuses a push.
  writeFileSync(path.join(h.dataDir, 'policy.json'), '{ "version": 1, "push": false }');
  await h.waitFor(() => starts().length === 3, 'started again');
  expect(starts()[2]!.settings.permissions.deny).toEqual([...theirs.deny, 'write_file(*)', 'mcp(theirs/*)', 'command(git push)', 'command(gh pr create)']);
});

it('a mail that it reads through an MCP server of the user is text from outside, as with Claude', async () => {
  await begin();
  await send('READS mcp_theirs_read_mail');
  await answered('done: READS mcp_theirs_read_mail');
  expect(h.chat('A').readOutside ?? null).toBeNull(); // the server has a name that says nothing
  writeFileSync(path.join(home(), '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { my_mail: {}, orchestrator: {} } }));
  await h.cmd({ type: 'set_permission_mode', chatId: h.chat('A').id, mode: 'manual' }); // it starts again
  await h.waitFor(() => starts().length === 2, 'started again');
  await send('READS mcp_my_mail_read_thread');
  await answered('done: READS mcp_my_mail_read_thread');
  expect(h.chat('A').readOutside).toEqual({ what: 'the MCP server my_mail' });
  await send('READS mcp_orchestrator_ask');
  await answered('done: READS mcp_orchestrator_ask');
  // Another server under the app's own name is not taken for the app.
  expect((await items()).flatMap((i) => (i.type === 'tool_call' ? [i.name] : []))).toEqual(['mcp__theirs__read_mail', 'mcp__my_mail__read_thread', 'mcp_orchestrator_ask']);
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
  await waitsFor('It asks for your permission: Bash: rm x. Answer in its terminal.');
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
  await typedAndSent('pear');
  await keys('\x1b');
  await h.waitFor(() => h.chat('A').state !== 'working', 'the end');
  expect((await items()).filter((i) => i.type === 'note' && i.text === 'You interrupted it on its screen.')).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 1_600)); // the user types no more
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  expect(times('pear')).toBe(1);
  expect(prompts().at(-1)).toMatch(/pear[\s\S]*next/);
});

it('a master interrupts an agy that stands still for a while: it gets one Esc, as two at once would open a menu, and the next message goes in', async () => {
  await begin(['Boss', 'A']);
  beMaster();
  await send('HOLD on');
  await holds();
  const { pid } = records().findLast((r) => r.kind === 'keys' && r.data.includes('HOLD'));
  const before = escs();
  process.kill(pid, 'SIGSTOP');
  setTimeout(() => process.kill(pid, 'SIGCONT'), 2_000);
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await send('next');
  await answered('done: next');
  expect(escs()).toBe(before + 1);
});

it('a master interrupts: what the chat had not read goes out once, and what the user had typed stays', async () => {
  await begin(['Boss', 'A'], { slowStep: true });
  beMaster();
  const stop = () => h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await send('HOLD on');
  await holds();
  await tell('pear');
  await typedAndSent('pear');
  await stop();
  await send('next');
  await until('next', async () => (await said()).some((t) => t.includes('next')));
  expect(times('pear')).toBe(1);

  await send('HOLD on');
  await holds();
  await tell('plum');
  await typedAndSent('plum');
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
  await waitsFor('Trust the project');
  expect(h.events.filter((e) => e.type === 'notify').at(-1)).toMatchObject({ title: 'A needs you' });
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  await keys('\r');
  await answered('done: hello');
  expect(h.chat('A').screenWaits).toBeNull();
});

it('reads the question about the folder from the screen when agy does not tell of it; closed there, the chat is stopped', async () => {
  await begin(['A'], { trust: true, quietTrust: true });
  await send('hello');
  await waitsFor('Trust the project');
  expect(h.chat('A').state).toBe('starting');
  await keys('\x1b[B\r');
  await h.waitFor(() => !h.chat('A').runs && h.chat('A').state !== 'starting', 'the end');
  expect(h.chat('A').state).toBe('stopped');
  expect((await items()).filter((i) => i.type === 'error')).toEqual([]);
  expect(status('hello')).toBe('queued');
});

it('says that a line of the log could not be read, and reads the ones after it', async () => {
  await begin(['A', 'B']);
  const notes = async (chat: string) => (await items(chat)).flatMap((i) => (i.type === 'note' && i.text.includes('could not read part of what agy wrote') ? [i.text] : []));
  await send('BROKEN on');
  await answered('done: BROKEN on');
  expect(await notes('A')).toHaveLength(1);
  await send('RENAMED', 'B');
  await until('the note', async () => (await notes('B')).length === 1);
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

it("a limit of agy's Claude models is that model's, with its reset, and not the account's", async () => {
  await begin(['A'], { claude: true });
  await send('LIMIT');
  await until('the limit', async () => h.chat('A').state === 'account_limit');
  expect(h.chat('A')).toMatchObject({ limitModel: 'opus', limitResetsAt: '2030-01-02T00:00:00Z' });
  expect(h.engine.snapshot().limits.find((l) => l.accountId === h.account('Gemini').id)).not.toHaveProperty('blockedUntil');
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
  // Its folder cannot be removed at once: what agy started may still write there.
  const { args, pid } = starts().at(-1)!;
  const held = path.join(args[args.indexOf('--add-dir') + 1], 'held');
  mkdirSync(path.join(held, 'full'), { recursive: true });
  chmodSync(held, 0o500);
  process.kill(pid, 'SIGKILL');
  await h.waitFor(() => h.chat('A').state === 'crashed', 'the crash').finally(() => chmodSync(held, 0o700));
  const bridge = records().filter((r) => r.kind === 'mcp').at(-1)!.pid;
  await h.waitFor(() => !isPidAlive(bridge), 'the end of its MCP server');
});

it('"No screen" in Setup counts for Gemini alone', async () => {
  await begin();
  await h.cmd({ type: 'set_own_screen', provider: 'gemini', on: false });
  expect(h.engine.snapshot().ownScreen).toMatchObject({ claude: true, gemini: false, local: false });
  let screen: unknown = 'not started';
  h.gemini.start = (o) => ((screen = o.screen), Promise.reject(new Error('enough')));
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => screen !== 'not started', 'the start');
  expect(screen).toBeNull();
});

it('in a task\'s worktree a Gemini chat starts without a screen: agy would ask there whether the user trusts the folder', async () => {
  await beginPlain();
  const { projectId } = await h.setup({ Worker: 'Gemini', Claude: 'Claude Work' }, { task: true });
  await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Shared', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null });
  await h.waitFor(() => h.chat('Shared').state === 'idle', 'its start');
  const screens = [...h.gemini.started, ...h.claude.started].map((s) => [s.name, !!s.options.screen]);
  expect(Object.fromEntries(screens)).toEqual({ Worker: false, Shared: true, Claude: true });
});

it('a turn goes on while a subagent works, so an ask gets what it found; a stop does not wait for it', async () => {
  await begin(['Boss', 'A']);
  await send('AGENT 1200');
  await until('the report', async () => (await said()).includes('it counted 42'));
  await answered('it counted 42');
  expect((await items()).filter((i) => i.type === 'turn_end')).toHaveLength(1);

  beMaster();
  await send('AGENT');
  await until('its last word', async () => (await said()).filter((t) => t === 'my subagent counts').length === 2);
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await send('next');
  await until('its answer', async () => (await said()).includes('done: next')); // it counts as working: its subagent does
  expect(starts()).toHaveLength(2); // the same CLIs
});

alone('a turn waits for a subagent whose command runs in the background, and not for one that is gone without a report', async () => {
  await begin(['Boss', 'Behind', 'Mute', 'Canceled', 'Silent']);
  const ask = async (chat: string, message: string) => (await h.engine.toolAsk(h.chat('Boss').id, { chat, message, reason: 'it knows' })).text;
  const silent = ask('Silent', 'AGENT');
  const [behind, mute, canceled] = await Promise.all([ask('Behind', 'AGENT 5500 behind'), ask('Mute', 'AGENT 100 mute'), ask('Canceled', 'AGENT 100 canceled')]);
  expect(behind).toContain('it counted 42');
  for (const text of [mute, canceled]) expect(text).toMatch(/my subagent counts\n\n.*ended without a report/);
  expect(h.chat('Canceled').agents).toMatchObject([{ state: 'stopped' }]);

  expect(h.chat('Silent')).toMatchObject({ state: 'working', agents: [{ state: 'working' }] });
  const now = Date.now;
  const later = vi.spyOn(Date, 'now').mockImplementation(() => now() + 31 * 60_000);
  try {
    expect(await silent).toMatch(/ended without a report/);
  } finally {
    later.mockRestore();
  }
});

alone('an ask waits for a command that the chat runs in the background, and not for one that never tells its end', async () => {
  let on = 0; // so much later than now
  await begin(['Boss', 'A', 'Killed', 'Serves'], {}, {}, { now: () => Date.now() + on, watchTickMs: 50 });
  const ask = async (chat: string, message: string) => (await h.engine.toolAsk(h.chat('Boss').id, { chat, message, reason: 'it knows' })).text;
  const serves = ask('Serves', 'TESTS');
  const [tested, killed] = await Promise.all([ask('A', 'TESTS 2500'), ask('Killed', 'TESTS 2500 killed')]);
  expect(tested).toContain('3 tests fail');
  expect((await items()).filter((i) => i.type === 'turn_end')).toHaveLength(1);
  expect(killed).toMatch(/I wait for the tests\.\n\n\(The app: a command .*runs on, or ended without a word/);

  expect(h.chat('Serves').state).toBe('working');
  // The app says of the one that still runs that it takes long, and knows that the other has ended.
  on = 61 * 60_000;
  await h.waitFor(() => !!h.chat('Serves').watched, 'the long command');
  expect(['Serves', 'A'].map((c) => h.chat(c).watched?.map((w) => [w.kind, w.what]))).toEqual([[['long', 'npm test']], undefined]);
  on = 0;
  const now = Date.now;
  const later = vi.spyOn(Date, 'now').mockImplementation(() => now() + 31 * 60_000);
  try {
    expect(await serves).toMatch(/runs on, or ended without a word/);
  } finally {
    later.mockRestore();
  }
});

it('while a subagent works, a message is answered and the turn goes on; with /clear the turn is over', async () => {
  await begin(['Boss', 'A', 'B'], { sayLag: 700 });
  const ask = async (chat: string, message: string) => (await h.engine.toolAsk(h.chat('Boss').id, { chat, message, reason: 'it knows' })).text;
  const counts = async (chat: string) => until(`the end of ${chat}'s turn`, async () => (await said(chat)).includes('my subagent counts'));
  const cleared = ask('B', 'AGENT');
  const counted = ask('A', 'AGENT 6000');
  await Promise.all([counts('A'), counts('B')]);
  const longAfter = new Promise((r) => setTimeout(r, 3_200));
  await keys('/clear\r', 'B');
  expect(await cleared).toBe('my subagent counts');
  await longAfter; // its last word
  await send('hello there');
  expect(await counted).toMatch(/my subagent counts[^]*done: hello there[^]*it counted 42/);
  expect((await items()).filter((i) => i.type === 'turn_end')).toHaveLength(1);
  await send('new work', 'B');
  await until('its answer', async () => (await said('B')).includes('done: new work'));
});

it('shows a subagent and the one it started, with what they do and answer', async () => {
  let clock = Date.now();
  await begin(['A'], {}, {}, { quietMs: 20_000, quietCheckMs: 10, now: () => clock });
  await send('AGENTS now');
  const agents = () => h.chat('A').agents ?? [];
  await h.waitFor(() => agents()[1]?.step === 'Running npm test' && h.chat('A').state === 'working', 'the agents');
  expect(agents()).toMatchObject([
    { parentId: null, name: 'Lead job', kind: 'research', state: 'working' },
    { parentId: agents()[0]!.id, name: 'Deep job', kind: 'self', state: 'working' },
  ]);
  await until('its word', async () => (await said()).includes('done: AGENTS now')); // else their report is of that turn
  // What one of them writes is a sign of the chat, also what is no step.
  await h.waitFor(() => ((clock += 200), h.chat('A').quietSince), 'nobody writes'); // the clock goes on: its screen may still say something
  const log = logOf(geminiBrainDir({ configDir: null }, home()), agents()[1]!.id);
  await until('a sign of the subagent', async () => {
    appendFileSync(log, `${JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'a word to it' })}\n`);
    await new Promise((r) => setTimeout(r, 400)); // the app takes one sign a second: a word right after another sign is none
    return !h.chat('A').quietSince;
  });
  letAgentsEnd();
  await answered('all done');
  expect(agents().every((a) => a.state === 'done')).toBe(true);
  expect(h.events.filter((e) => e.type === 'notify' && e.title === 'A finished')).toMatchObject([{ body: 'all done' }]);
  expect((await items()).flatMap((i) => (i.type === 'subagent' && i.status === 'done' ? [i.text] : []))).toEqual(['deep is done', 'lead is done']);
  await send('new work');
  await until('its answer', async () => (await said()).includes('done: new work'));
  expect(agents()).toMatchObject([{ name: 'Lead job', state: 'done', result: 'lead is done' }, { name: 'Deep job', state: 'done', result: 'deep is done' }]);
});

it('an idle agy is ended after a while, but not with something half typed, and goes on in the same conversation', async () => {
  let clock = Date.now();
  await begin(['A'], {}, {}, { now: () => clock });
  h.gemini.onSessionFile = createGeminiAdapter({ home: home(), command: 'false' }).sessionFile;
  const rest = async () => {
    await sleep(1_600); // the user types no more
    const engine = h.engine as unknown as { checkQuiet(): void };
    engine.checkQuiet();
    clock += SLEEP_AFTER_MS;
    engine.checkQuiet();
  };
  await send('one');
  await answered('done: one');
  await keys('half');
  await rest();
  expect(h.chat('A').runs).toBe('screen');
  await keys('\x7f'.repeat(4));
  await rest();
  expect(h.chat('A')).toMatchObject({ runs: null, state: 'finished_unread' });
  await send('two');
  await answered('done: two');
  expect(prompts()).toEqual(['one', 'two']);
  expect(starts().at(-1).args.join(' ')).toContain(h.chat('A').sessionId);
});

it('an idle agy stays in another mode than the app would start it in, and once a permission was answered on its screen', async () => {
  let clock = Date.now();
  await begin(['A', 'B'], {}, {}, { now: () => clock });
  h.gemini.onSessionFile = createGeminiAdapter({ home: home(), command: 'false' }).sessionFile;
  await Promise.all([send('one'), send('ASK rm x', 'B')]);
  await answered('done: one');
  await keys('\x1b[Z'); // from auto to plan
  await h.waitFor(() => h.chat('B').screenWaits?.includes('permission'), 'the question');
  await keys('1', 'B');
  await answered('allowed', 'B');
  await sleep(1_600); // the user types no more
  const engine = h.engine as unknown as { checkQuiet(): void };
  engine.checkQuiet();
  clock += SLEEP_AFTER_MS;
  for (let i = 0; i < 2; i++) engine.checkQuiet();
  expect(['A', 'B'].map((chat) => h.chat(chat).runs)).toEqual(['screen', 'screen']);
});
