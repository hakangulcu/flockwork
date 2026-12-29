// The requests of a Claude chat on a screen, straight from its hooks: whose they are, and what closes them.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { PermissionMode } from '../../shared/protocol.js';
import { ScreenChat, type ScreenChatOptions } from './claude-screen.js';
import { recorder, tempDir } from './__fixtures__/harness.js';

let end: () => void;
afterEach(() => (end(), vi.useRealTimers()));

function begin(permissionMode: PermissionMode = 'manual', more: Partial<ScreenChatOptions> = {}) {
  const dir = tempDir();
  let ended: (e: { exitCode: number }) => void = () => {};
  const none = { dispose() {} };
  const wrote: string[] = [];
  const pty = { pid: 999_999, cols: 80, rows: 24, write: (data: string) => void wrote.push(data), resize() {}, pause() {}, resume() {}, kill() {}, onData: () => none, onExit: (f: typeof ended) => ((ended = f), none) };
  const chat = new ScreenChat({ pty: pty as never, sessionId: 's', resumed: false, configRoot: dir, dir, permissionMode, costSoFar: 0, stopGraceMs: 10, saveImage: () => null, commands: async () => [], onExit: () => {}, ...more });
  end = () => ended({ exitCode: 0 });
  const { events } = recorder(chat);
  // What the CLI gets back from the hook, once it does.
  const hook = (event: string, body: Record<string, unknown> = {}) => {
    const replies: unknown[] = [];
    chat.onHook({ event, body: { session_id: 's', permission_mode: permissionMode === 'auto' ? 'auto' : 'default', ...body }, reply: (a: unknown) => void replies.push(a ?? 'nothing'), onDropped: () => {} } as never);
    return replies;
  };
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'go' });
  const requests = () => events.flatMap((e) => (e.type === 'item' && e.item.type === 'permission_request' ? [e.item.requestId] : []));
  const closed = () => events.flatMap((e) => (e.type === 'request_closed' ? [requests().indexOf(e.requestId)] : []));
  const state = () => events.flatMap((e) => (e.type === 'state' ? [e.state] : [])).at(-1);
  // What the CLI says of itself, as its session file does.
  const says = (status: string) => {
    mkdirSync(path.join(dir, 'sessions'), { recursive: true });
    writeFileSync(path.join(dir, 'sessions', `${pty.pid}.json`), JSON.stringify({ status }));
  };
  const ends = () => events.flatMap((e) => (e.type === 'turn_end' ? [e.open?.map((id) => requests().indexOf(id))] : []));
  const modes = () => events.flatMap((e) => (e.type === 'settings' && e.permissionMode ? [e.permissionMode] : []));
  return { chat, events, modes, hook, requests, closed, state, ends, says, wrote };
}
const test = { tool_name: 'Bash', tool_input: { command: 'npm test' } };
const agent = (id: string) => ({ agent_id: id, agent_type: 'general-purpose' });

it('a command that ran after Allow closes no other request for the same: not of another agent, nor of the same one', () => {
  const { chat, hook, requests, closed, state } = begin();
  hook('PermissionRequest', { ...test, ...agent('one') });
  const others = [hook('PermissionRequest', { ...test, ...agent('two') }), hook('PermissionRequest', { ...test, ...agent('one') })];
  chat.answerPermission(requests()[0]!, true);
  hook('PostToolUse', { ...test, ...agent('one'), tool_use_id: 't1', tool_response: 'ok' });
  expect([state(), others, closed()]).toEqual(['needs_permission', [[], []], []]);
  hook('PostToolUse', { ...test, ...agent('one'), tool_use_id: 't2', tool_response: 'ok' }); // this one was allowed on the screen
  expect([state(), others, closed()]).toEqual(['needs_permission', [[], ['nothing']], [2]]);
});

it('the request of an agent that works on stays open when the main turn ends, until that agent ends', async () => {
  const { hook, closed, state, ends } = begin();
  const two = hook('PermissionRequest', { ...test, ...agent('two') });
  hook('PermissionRequest', { ...test, ...agent('gone') });
  hook('Stop', { last_assistant_message: 'It works in the background.', background_tasks: [{ id: 'two', type: 'subagent', status: 'running' }] });
  await new Promise((r) => setTimeout(r, 1_000)); // its last lines
  expect([state(), two, closed(), ends()]).toEqual(['needs_permission', [], [1], [[0]]]);
  hook('SubagentStop', agent('two'));
  expect([state(), closed()]).toEqual(['idle', [1, 0]]);
});

it('Ask first chosen in the app is not undone by plan mode, which goes back to Auto by itself, but by a mode the user goes to on the screen', async () => {
  const { chat, hook, modes } = begin('auto');
  await chat.setPermissionMode('manual');
  const says = (permission_mode: string) => hook('PreToolUse', { ...test, permission_mode });
  chat.screen.type('\x1b[Z');
  says('plan');
  says('auto');
  says('default');
  says('auto');
  expect([modes(), chat.runsIn]).toEqual([[], 'auto']);
  chat.screen.type('\x1b[Z');
  says('acceptEdits');
  expect([modes(), chat.runsIn]).toEqual([['accept_edits'], 'accept_edits']);
});

// An agent's own file can name a mode. Claude Code takes it only while the chat itself is in Ask first (or in dontAsk).
it.each<[string, PermissionMode, object, string[], PermissionMode[]]>([
  ['goes on in the mode that the user chose on the screen', 'manual', {}, ['default', 'acceptEdits', 'default'], ['accept_edits', 'manual']],
  ['asks from now on', 'auto', {}, ['auto', 'default'], ['manual']],
  ['began in another mode, which can be its own', 'manual', {}, ['acceptEdits', 'acceptEdits'], []],
  ['goes back to a mode that can be its own', 'auto', {}, ['auto', 'acceptEdits'], []],
  ['has a name, so that it can be a teammate, whose mode is changed alone', 'manual', { name: 'tester' }, ['default', 'acceptEdits'], []],
])('while only an agent works, the chat shows the mode of its tools where that is the chat\'s for certain: it %s', async (_what, from, named, says, shown) => {
  const { chat, hook, modes } = begin(from);
  hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'look', ...named }, tool_use_id: 'c1' });
  hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
  for (const permission_mode of says) {
    chat.screen.type('\x1b[Z');
    await new Promise((r) => setTimeout(r, 2)); // the key comes first
    hook('PreToolUse', { ...test, agent_id: 'a1', agent_type: 'Explore', permission_mode });
  }
  expect(modes()).toEqual(shown);
});

it('an agent whose tools say that nothing asks any more changes nothing without a key of the user', () => {
  const { hook, modes } = begin('manual');
  hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'look' }, tool_use_id: 'c1' });
  hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
  for (const permission_mode of ['default', 'auto']) hook('PreToolUse', { ...test, agent_id: 'a1', agent_type: 'Explore', permission_mode });
  expect(modes()).toEqual([]);
});

it('a yes on the screen while an agent asks too: each request closes for its own yes, also the one that outlives the turn', async () => {
  const { chat, hook, closed, state, ends, says } = begin();
  const looks = () => new Promise((r) => setTimeout(r, 1_300));
  says('waiting');
  const own = hook('PermissionRequest', test);
  const agents = hook('PermissionRequest', { ...test, ...agent('two') });
  chat.screen.type('y'); // to the chat's own; now the CLI shows the agent's
  await looks();
  expect([state(), own, agents, closed()]).toEqual(['needs_permission', [], [], []]);
  hook('PostToolUse', { ...test, tool_use_id: 't1', tool_response: 'ok' });
  hook('Stop', { last_assistant_message: 'It works in the background.', background_tasks: [{ id: 'two', type: 'subagent', status: 'running' }] });
  await vi.waitFor(() => expect(ends()).toEqual([[1]]), 5_000);
  expect([state(), own, agents, closed()]).toEqual(['needs_permission', ['nothing'], [], [0]]);
  chat.screen.type('y');
  says('shell'); // its command runs, and no hook tells of it yet
  await vi.waitFor(() => expect([state(), agents, closed()]).toEqual(['idle', ['nothing'], [0, 1]]), 5_000);
});

it('a yes on the screen closes its request at once, and the end of that command closes no later request for the same', async () => {
  const { chat, hook, closed, state, says } = begin();
  says('waiting');
  hook('PermissionRequest', test);
  chat.screen.type('y');
  says('busy');
  await vi.waitFor(() => expect(closed()).toEqual([0]), 5_000);
  says('waiting');
  const second = hook('PermissionRequest', test);
  hook('PostToolUse', { ...test, tool_use_id: 't1', tool_response: 'ok' }); // of the first
  expect([state(), second, closed()]).toEqual(['needs_permission', [], [0]]);
});

it('an agent whose start the user is asked about waits, and is on nobody\'s list until then; a no refuses the call, and of a workflow, whose agents start without one, each agent', async () => {
  const waiting: { inside: boolean; say(word: string | null): void }[] = [];
  const { hook, events } = begin('auto', { mayStartAgent: (inside) => new Promise((say) => waiting.push({ inside, say })) });
  const started = () => events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' && e.item.status === 'started' ? [e.item.agentId] : []));
  const call = (id: string, by = {}) => hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'look' }, tool_use_id: id, ...by });
  const calls = [call('c1'), call('c2', agent('one'))];
  expect([calls, waiting.map((w) => w.inside), hook('PreToolUse', { ...test, tool_use_id: 't1' })]).toEqual([[[], []], [false, true], ['nothing']]);
  waiting[0]!.say(null);
  waiting[1]!.say('Refused: no more.');
  await vi.waitFor(() => expect(calls).toEqual([['nothing'], [{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Refused: no more.' } }]]));
  expect(hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' })).toEqual(['nothing']); // it was asked about with its call
  await vi.waitFor(() => expect(started()).toEqual(['a1']));

  const flow = { agent_id: 'w1', agent_type: 'workflow-subagent' };
  const start = hook('SubagentStart', flow);
  expect([start, waiting.length, started()]).toEqual([[], 3, ['a1']]);
  waiting[2]!.say('Refused: no more.');
  await vi.waitFor(() => expect(start).toEqual([{ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: 'Refused: no more.' } }]));
  expect(hook('PreToolUse', { ...test, tool_use_id: 't2', ...flow })).toEqual([{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Refused: no more.' } }]);
});

it.each([['SubagentStart', 'PostToolUse'], ['PostToolUse', 'SubagentStart']])('an agent in the background counts once, also when %s comes before %s', async (...order) => {
  let asked = 0;
  const { hook, events } = begin('auto', { mayStartAgent: () => (asked++, null) });
  hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'look' }, tool_use_id: 'c1' });
  const bodies: Record<string, Record<string, unknown>> = {
    SubagentStart: { agent_id: 'a1', agent_type: 'Explore' },
    PostToolUse: { tool_name: 'Agent', tool_input: {}, tool_use_id: 'c1', tool_response: { status: 'async_launched', agentId: 'a1' } },
  };
  for (const event of order) hook(event, bodies[event]!);
  const started = () => events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' && e.item.status === 'started' ? [[e.item.agentId, e.item.callId, e.item.description]] : []));
  await vi.waitFor(() => expect(started()).toEqual([['a1', 'c1', 'look']]));
  expect(asked).toBe(1);
});

// At 0 ms the app lets a tool go, and a message of another chat comes. What happens later, by its time.
it.each<[string, PermissionMode, Record<number, string>, object, number]>([
  ['asks a second later: only behind the answer', 'manual', { 1_000: 'PermissionRequest', 3_000: 'answer' }, {}, 3_000],
  ['of a subagent ends', 'accept_edits', { 1_000: 'PostToolUse' }, agent('one'), 1_000],
  ['runs long: 5 s after it was let go', 'manual', {}, {}, 5_000],
  ['runs long, in Auto', 'auto', {}, {}, 300],
  ['of a subagent asks by now, though the chat last said Auto', 'auto', {}, { ...agent('one'), permission_mode: 'default' }, 5_000],
])('a message to a chat whose tool %s (%s)', async (_what, mode, later, by, at) => {
  vi.useFakeTimers();
  const { chat, hook, requests, wrote } = begin(mode);
  hook('StatusLine'); // it takes keys
  const call = { ...test, ...by, tool_use_id: 't1' };
  const from = Date.now();
  expect(hook('PreToolUse', call)).toEqual(['nothing']);
  chat.sendNow('from another chat');
  let typed: number | null = null;
  for (let ms = 0; ms < 7_000 && typed === null; ms += 50) {
    if (later[ms] === 'answer') chat.answerPermission(requests()[0]!, true);
    else if (later[ms]) hook(later[ms]!, call);
    await vi.advanceTimersByTimeAsync(50);
    if (wrote.some((w) => w.includes('from another chat'))) typed = Date.now() - from;
  }
  expect(typed).toBeGreaterThanOrEqual(at);
  expect(typed).toBeLessThan(at + 300);
});

it('a message waits for each tool that was let go, and meanwhile the keys of the user and the next tool go on at once', async () => {
  vi.useFakeTimers();
  const { chat, hook, wrote } = begin();
  hook('StatusLine');
  hook('PreToolUse', { ...test, tool_use_id: 't1' });
  hook('PreToolUse', { ...test, ...agent('one'), tool_use_id: 't2' });
  chat.sendNow('from another chat');
  await vi.advanceTimersByTimeAsync(1_000);
  chat.screen.type('h');
  expect([wrote, hook('PreToolUse', { ...test, tool_use_id: 't3' })]).toEqual([['h'], ['nothing']]);
  for (const tool_use_id of ['t1', 't3']) hook('PostToolUse', { ...test, tool_use_id });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(wrote).toEqual(['h']);
  hook('PostToolUse', { ...test, ...agent('one'), tool_use_id: 't2' });
  await vi.advanceTimersByTimeAsync(300);
  expect(wrote.slice(1)).toEqual([expect.stringContaining('from another chat')]);
});

it('a message waits 10 s at most while agents begin one tool after the other, also one behind another; a question that stands open does not count', async () => {
  vi.useFakeTimers();
  const { chat, hook, requests, wrote } = begin();
  hook('StatusLine');
  let n = 0;
  const begins = () => hook('PreToolUse', { ...test, ...agent(`a${++n}`), tool_use_id: `t${n}` });
  const typed = (text: string) => wrote.some((w) => w.includes(text));
  const secondsUntil = async (text: string) => {
    for (let s = 0; s < 30; s++) {
      if (typed(text)) return s;
      begins();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    return null;
  };
  begins();
  chat.sendNow('the first');
  chat.sendNow('the second');
  const first = await secondsUntil('the first');
  hook('UserPromptSubmit', { prompt: 'the first' });
  expect([first, await secondsUntil('the second')]).toEqual([10, 1]);
  hook('UserPromptSubmit', { prompt: 'the second' });

  begins();
  chat.sendNow('the third');
  hook('PermissionRequest', { ...test, ...agent(`a${n}`) });
  await vi.advanceTimersByTimeAsync(60_000);
  begins();
  chat.answerPermission(requests()[0]!, true);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(typed('the third')).toBe(false);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(typed('the third')).toBe(true);
});

// An API error ends an agent's turn. The chat goes on, and is not used up.
it.each<[string, (x: ReturnType<typeof begin>, write: (l: object) => void) => void]>([
  ['the hook names it', ({ hook }) => void hook('StopFailure', { ...agent('one'), error: 'rate_limit', last_assistant_message: 'API Error: 429' })],
  ['only the session file does', (_x, write) => write(notice)],
  ['the hook names nobody, and the session file does', ({ hook }, write) => (hook('StopFailure', { error: 'rate_limit', last_assistant_message: 'API Error: 429' }), write(notice))],
])('an agent that an API error ended has failed, with its reason, and nothing happens to its chat: %s', async (_what, fails) => {
  const x = begin();
  const file = path.join(tempDir(), 's.jsonl');
  writeFileSync(file, '');
  const write = (l: object) => appendFileSync(file, `${JSON.stringify(l)}\n`);
  const call = { tool_name: 'Agent', tool_input: { description: 'Shelf counter', subagent_type: 'general-purpose' }, tool_use_id: 'c1', transcript_path: file };
  x.hook('PreToolUse', call);
  x.hook('SubagentStart', { ...agent('one'), transcript_path: file });
  x.hook('PostToolUse', { ...call, tool_response: { agentId: 'one' } });
  fails(x, write);
  x.hook('PreToolUse', { ...test, tool_use_id: 't1', transcript_path: file });
  await new Promise((r) => setTimeout(r, 1_000));
  const ends = x.events.flatMap((e) => (e.type === 'item' && e.item.type === 'subagent' && e.item.status !== 'started' ? [[e.item.status, e.item.text]] : []));
  expect(ends).toEqual([['failed', expect.stringContaining('API ')]]);
  expect([x.ends(), x.state(), x.events.filter((e) => e.type === 'account_limit' || (e.type === 'item' && e.item.type === 'error'))]).toEqual([[], 'working', []]);
});
const notice = { type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: '<task-notification>\n<task-id>one</task-id>\n<tool-use-id>c1</tool-use-id>\n<status>failed</status>\n<summary>Agent "Shelf counter" failed: Agent terminated early due to an API error: rate_limit</summary>\n</task-notification>' };

it('a turn of the chat that an API error ended ends so, also when one of its agents fails with it', async () => {
  const { hook, events, ends } = begin();
  const file = path.join(tempDir(), 's.jsonl');
  writeFileSync(file, '');
  hook('SubagentStart', { ...agent('one'), transcript_path: file });
  const own = { type: 'assistant', isApiErrorMessage: true, message: { id: 'm', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 429' }] } };
  appendFileSync(file, `${JSON.stringify(own)}\n`);
  hook('StopFailure', { error: 'server_error', last_assistant_message: 'API Error: 429', transcript_path: file });
  appendFileSync(file, `${JSON.stringify(notice)}\n`);
  await vi.waitFor(() => expect(ends()).toHaveLength(1), 3_000);
  expect(events.filter((e) => e.type === 'turn_end')).toMatchObject([{ error: 'API Error: 429' }]);
});
