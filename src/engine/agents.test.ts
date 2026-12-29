import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat, ChatAgent, TranscriptItem } from '../shared/protocol.js';
import { tempDir } from './adapters/__fixtures__/harness.js';
import { ClaudeAgents } from './adapters/claude-agents.js';
import { ClaudeOutsideAgents, type End } from './adapters/claude-outside-agents.js';
import { GeminiAgents } from './adapters/gemini-agents.js';
import { logOf } from './adapters/gemini-log.js';
import { AgentTree } from './agents.js';
import { BLANK, parseClaudeLines } from './adapters/claude-history.js';
import { presentAgents } from '../shared/says.js';

const call = (callId: string, name: string, input: object, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const started = (callId: string, agentId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description: '', agentId });

function tree(...items: TranscriptItem[]) {
  const t = new AgentTree(() => '2026-12-19T00:00:00.000Z');
  for (const i of items) t.follow(i);
  return t;
}
const states = (t: AgentTree) => (t.shown ?? []).map((a) => `${a.parentId ?? '-'} > ${a.id} (${a.name}): ${a.state}`);

it('keeps the agents that ended past the next message, and says which are of an earlier order: none, as long as one of them works', () => {
  const t = tree(
    started('c1', 'a'), // the CLI can tell of an agent before its call
    call('c1', 'Agent', { description: 'top', subagent_type: 'Plan' }),
    call('c2', 'Agent', { description: 'under' }, 'c1'),
    started('c2', 'b'),
    call('c3', 'Agent', { description: 'other' }),
    started('c3', 'c'),
    { type: 'subagent', callId: 'c1', status: 'done', description: '' },
    { type: 'subagent', callId: 'c3', status: 'done', description: '' },
  );
  t.nextMessage();
  expect(states(t)).toEqual(['- > a (top): done', 'a > b (under): working', '- > c (other): done']);
  const chat = {} as Chat;
  t.on(chat);
  expect(chat.agentsFrom).toBeUndefined();
  t.follow({ type: 'subagent', callId: 'c2', status: 'done', description: '' });
  t.nextMessage();
  t.on(chat);
  expect(states(t)).toEqual(['- > a (top): done', 'a > b (under): done', '- > c (other): done']);
  expect(presentAgents(chat)).toEqual([]);
});

it('keeps those that ended for a day, the newest three hundred, and counts the others', () => {
  let now = Date.parse('2026-12-19T00:00:00Z');
  const t = new AgentTree(() => new Date(now).toISOString());
  const chat = {} as Chat;
  for (let i = 0; i < 310; i++) {
    now += 60_000;
    t.follow(started(`c${i}`, `a${i}`));
    t.follow({ type: 'subagent', callId: `c${i}`, status: 'done', description: '' });
  }
  t.nextMessage();
  t.on(chat);
  expect([chat.agents!.length, chat.agents![0]!.id, chat.agentsMore]).toEqual([300, 'a10', 10]);
  now += 24 * 3_600_000 - 100 * 60_000; // of the last hundred minutes
  t.nextMessage();
  t.on(chat);
  expect([chat.agents!.length, chat.agents![0]!.id, chat.agentsMore]).toEqual([101, 'a209', undefined]);
});

it('an agent whose call failed has failed, and one that is written to again works again', () => {
  const t = tree(call('c1', 'Task', { description: 'top' }), started('c1', 'a'), { type: 'tool_result', callId: 'c1', ok: false, text: 'interrupted' });
  expect(states(t)).toEqual(['- > a (top): failed']);
  t.follow(started('c1', 'a'));
  t.follow(call('x', 'Bash', { command: 'ls' }, 'c1'));
  expect(t.shown).toMatchObject([{ state: 'working', step: 'Running ls', endedAt: null }]);
  t.follow({ type: 'tool_result', callId: 'x', ok: true, text: '' });
  expect(t.shown).toMatchObject([{ step: 'Thinking' }]);
});

it('one agent is one entry, also when the CLI wakes it under another call', () => {
  const t = tree(call('c1', 'Agent', { description: 'top' }), started('c1', 'a'), { type: 'subagent', callId: 'c1', status: 'done', description: '' }, started('c2', 'a'), call('x', 'Bash', { command: 'ls' }, 'c2'));
  expect(t.shown).toMatchObject([{ id: 'a', callId: 'c1', name: 'top', state: 'working', step: 'Running ls' }]);
  t.follow({ type: 'subagent', callId: 'c2', status: 'done', description: '' });
  expect(states(t)).toEqual(['- > a (top): done']);
});

it('says what an agent brought back in one line, when it last did something, and since when it works when it was called again', () => {
  let min = 0;
  const at = () => new Date(Date.parse('2026-12-19T00:00:00Z') + min * 60_000).toISOString();
  const t = new AgentTree(at);
  const say = (after: number, item: TranscriptItem) => ((min += after), t.follow(item), t.shown?.[0] as ChatAgent);
  say(0, call('c1', 'Agent', { description: 'top', model: 'opus' }));
  say(0, started('c1', 'a'));
  expect(say(3, call('x', 'Bash', { command: 'npm test' }, 'c1'))).toMatchObject({ step: 'Running npm test', model: 'opus', startedAt: '2026-12-19T00:00:00.000Z', lastAt: '2026-12-19T00:03:00.000Z' });
  const done = { type: 'subagent', callId: 'c1', status: 'done', description: '' } as const;
  expect(say(1, { ...done, text: '## Result\n\n**Three** places read it, e.g. `a.ts`. The rest is fine.' })).toMatchObject({ state: 'done', result: 'Three places read it, e.g. a.ts.' });
  // An end that came too early: it goes on. Long after its end it was called again.
  expect(say(0, call('y', 'Bash', { command: 'ls' }, 'c1'))).not.toHaveProperty('wokenAt');
  say(0, done);
  const again = say(30, { ...started('c2', 'a') });
  expect(again).toMatchObject({ state: 'working', wokenAt: '2026-12-19T00:34:00.000Z', startedAt: '2026-12-19T00:00:00.000Z', endedAt: null });
  expect(again.result).toBeUndefined();
  // Of a workflow the answer has fields; one that somebody ended has none.
  expect(say(1, { ...done, text: '{"findings":[{"title":"x"},{"title":"y"}],"notes":[]}' }).result).toBe('2 findings, no notes');
  say(5, started('c2', 'a'));
  expect(say(1, { ...done, status: 'failed', stopped: true })).toMatchObject({ state: 'stopped', step: null });
  // An answer that only looks like fields.
  say(5, started('c2', 'a'));
  expect(say(1, { ...done, text: String.raw`{"pattern": "matches \d{4}-\d{2} in all of the files"}` })).toMatchObject({ state: 'done', result: String.raw`matches \d{4}-\d{2} in all of the files` });
  // Esc while a call waits for it: the call has failed, but the agent was stopped, whichever of the two comes first.
  for (const text of ['[Request interrupted by user for tool use]', 'Cancelled']) {
    say(5, started('c1', 'a'));
    say(1, { type: 'tool_result', callId: 'c1', ok: false, text });
    const cut = say(0, { ...done, status: 'failed', stopped: true });
    expect(cut.state).toBe('stopped');
    expect(cut.result).toBeUndefined();
  }
});

it('says what an agent reported, and never the note about it that the call has, whichever of them comes first', () => {
  const note = { type: 'tool_result', callId: 'c1', ok: true, text: `\nThis agent's report was delivered to you as a message from "a" (its SubagentHandback call).` } as const;
  const done = { type: 'subagent', callId: 'c1', status: 'done', description: '' } as const;
  const begin = [call('c1', 'Agent', { description: 'top' }), started('c1', 'a')];
  const result = (...items: TranscriptItem[]) => tree(...begin, ...items).shown![0]!.result;
  expect(result(note, { ...done, text: 'All fine.' })).toBe('All fine.');
  expect(result({ ...done, text: 'All fine.' }, note)).toBe('All fine.');
  expect([result(note, done), result(done, note)]).toEqual([undefined, undefined]);
});

it('tells the windows only of the agents that changed, however many there are, and of the whole chat when some left', () => {
  const t = new AgentTree(() => '2026-12-19T00:00:00.000Z');
  const chat = { id: 'chat' } as Chat;
  for (let i = 0; i < 1_000; i++) t.follow(started(`c${i}`, `a${i}`));
  // The first of a new list, for example after /clear: those of the one before go.
  expect(t.news(chat).type).toBe('chat');
  t.follow(call('x', 'Bash', { command: 'ls' }, 'c7'));
  expect(t.news(chat)).toEqual({ type: 'agents', chatId: 'chat', agents: [t.shown![7]] });
  t.follow({ type: 'subagent', callId: 'c7', status: 'done', description: '' });
  expect(t.working).toBe(999);
  t.stop();
  t.nextMessage();
  expect(t.news(chat).type).toBe('chat');
});

// An end that came too early, then more work, then the real end: the tree hears of all three.
describe('an agent is at work only while its CLI says so', () => {
  afterEach(() => void vi.useRealTimers());

  const claude = () => {
    const t = new AgentTree(() => new Date().toISOString());
    const items: TranscriptItem[] = [];
    const a = new ClaudeAgents((item) => void (items.push(item), t.follow(item)));
    const session = path.join(tempDir(), 's.jsonl');
    const hook = (id: string) => ({ agent_id: id, agent_type: 'Plan', transcript_path: session, last_assistant_message: `${id} said` });
    return {
      t,
      a,
      items,
      hook,
      calls: (callId: string) => {
        a.called(callId, { subagent_type: 'Plan', description: callId }, null);
        t.follow(call(callId, 'Agent', { subagent_type: 'Plan', description: callId }));
      },
      file: (id: string, toolUseId: string, more = {}) => {
        fs.mkdirSync(path.join(session.replace('.jsonl', ''), 'subagents'), { recursive: true });
        fs.writeFileSync(path.join(session.replace('.jsonl', ''), 'subagents', `agent-${id}.meta.json`), JSON.stringify({ toolUseId, ...more }));
      },
    };
  };

  it('Claude: a hook of the user sends it back to work', () => {
    const { t, a, hook, calls } = claude();
    calls('c1');
    a.started(hook('x'));
    a.returned('c1', { isAsync: true, agentId: 'x' });
    a.stopped(hook('x'));
    a.report('x', (by) => call('b1', 'Bash', { command: 'npm test' }, by));
    expect(states(t)).toEqual(['- > x (c1): working']);
    a.stopped(hook('x'));
    expect(states(t)).toEqual(['- > x (c1): done']);
  });

  it('Claude: those of a workflow come without a call, with its name and phase, and work on past the turn until their task ends', () => {
    const { t, a, hook } = claude();
    const session = hook('w').transcript_path.replace('.jsonl', '');
    const put = (file: string, text: string) => (fs.mkdirSync(path.dirname(path.join(session, file)), { recursive: true }), fs.writeFileSync(path.join(session, file), text));
    put('workflows/scripts/hunt-faults-wf_1.js', '');
    put('subagents/workflows/wf_1/agent-w.meta.json', JSON.stringify({ agentType: 'workflow-subagent', description: 'find:limits', workflowPhase: 'Find', model: 'claude-opus-5-5' }));
    a.started({ ...hook('w'), agent_type: 'workflow-subagent' });
    a.promptEnded(['task-of-the-workflow']);
    expect(t.shown).toMatchObject([{ id: 'w', name: 'find:limits', state: 'working', model: 'claude-opus-5-5', run: { id: 'wf_1', name: 'hunt-faults', phase: 'Find' } }]);
    a.promptEnded([]);
    expect(states(t)).toEqual(['- > w (find:limits): failed']);
  });

  it('Claude: Esc, or the word that nothing runs, comes before the files that name their calls', async () => {
    for (const end of [null, []]) {
      const { t, a, hook, calls, file } = claude();
      for (const id of ['x', 'y']) calls(`call-${id}`);
      for (const id of ['x', 'y']) a.started(hook(id));
      a.promptEnded(end);
      for (const id of ['x', 'y']) file(id, `call-${id}`);
      await vi.waitFor(() => expect(states(t)).toEqual(['- > x (call-x): failed', '- > y (call-y): failed']));
      a.close();
    }
  });

  it('Claude: the files that name their calls come late, and each stands under the agent that started it', async () => {
    vi.useFakeTimers();
    const { t, a, hook, calls, file } = claude();
    calls('c1');
    file('p', 'c1');
    a.started(hook('p'));
    for (const [callId, by] of [['c2', null], ['c3', 'p']] as const) {
      a.called(callId, { subagent_type: 'Plan', description: callId }, by);
      t.follow(call(callId, 'Agent', { subagent_type: 'Plan', description: callId }, by && 'c1'));
    }
    a.started(hook('x')); // of c3
    a.started(hook('y')); // of c2
    await vi.advanceTimersByTimeAsync(5_000);
    file('x', 'c3');
    file('y', 'c2', { worktreePath: '/shop/.claude/worktrees/agent-y', worktreeBranch: 'worktree-agent-y', spawnDepth: 1 });
    await vi.advanceTimersByTimeAsync(100);
    expect(states(t).sort()).toEqual(['- > p (c1): working', '- > y (c2): working', 'p > x (c3): working']);
    expect(t.shown!.flatMap((x) => x.worktree ?? [])).toEqual([{ path: '/shop/.claude/worktrees/agent-y', branch: 'worktree-agent-y', depth: 1 }]);
    a.close();
  });

  // With one open call the start needs no file: the CLI writes it some 40 ms later, and only there stands the worktree.
  it.each(['a moment later', 'with its first step', 'with its end'])('Claude: the worktree of an agent is known %s when its file comes after its start', async (when) => {
    vi.useFakeTimers();
    const { t, a, items, hook, calls, file } = claude();
    const worktree = { path: '/shop/.claude/worktrees/agent-x', branch: 'worktree-agent-x', depth: 1 };
    calls('c1');
    a.started(hook('x'));
    expect(states(t)).toEqual(['- > x (c1): working']);
    if (when === 'a moment later') await vi.advanceTimersByTimeAsync(3_000);
    file('x', 'c1', { worktreePath: worktree.path, worktreeBranch: worktree.branch, spawnDepth: 1, model: 'claude-opus-5-5' });
    if (when === 'a moment later') await vi.advanceTimersByTimeAsync(100);
    else if (when === 'with its end') a.stopped(hook('x'));
    a.report('x', (by) => call('b1', 'Edit', { file_path: `${worktree.path}/a.ts` }, by));
    t.follow({ type: 'tool_result', callId: 'b1', ok: true, text: '' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.shown).toMatchObject([{ id: 'x', model: 'claude-opus-5-5', worktree: { ...worktree, changedAt: expect.any(String) } }]);
    expect(items.filter((i) => 'worktree' in i)).toEqual([{ type: 'subagent', callId: 'c1', status: 'progress', description: '', agentId: 'x', model: 'claude-opus-5-5', worktree }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Claude outside the app: the user writes between the call of an agent and the start of the one it called', async () => {
    const session = path.join(tempDir(), 's.jsonl');
    const dir = path.join(session.replace('.jsonl', ''), 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const line = (l: object) => `${JSON.stringify({ timestamp: new Date().toISOString(), uuid: String(Math.random()), ...l })}\n`;
    const starts = (id: string, about: object) => {
      fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), line({ type: 'user', isSidechain: true, message: { role: 'user', content: 'look' } }));
      fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'Plan', spawnDepth: 1, ...about }));
    };
    fs.writeFileSync(session, '');
    const o = new ClaudeOutsideAgents(session, () => ({ calls: new Set(), agents: new Map(), ends: new Map() }));
    let { offsets } = await o.look(0, {}, null);
    starts('p', { toolUseId: 'c1', description: 'top' });
    fs.appendFileSync(path.join(dir, 'agent-p.jsonl'), line({ type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c2', name: 'Agent', input: { description: 'under', subagent_type: 'Plan' } }] } }));
    ({ offsets } = await o.look(0, offsets, null));
    o.heard([], [{ at: new Date(Date.now() + 1_000).toISOString(), item: { type: 'user_text', text: 'and the tests?', from: 'user' } }] as never);
    ({ offsets } = await o.look(0, offsets, null));
    starts('k', { toolUseId: 'c2', parentAgentId: 'p', description: 'under', spawnDepth: 2, worktreePath: '/shop/k' });
    await o.look(0, offsets, null);
    expect(states(o.tree)).toEqual(['- > p (top): working', 'p > k (under): working']);
    expect(o.tree.shown![1]!.worktree).toEqual({ path: '/shop/k', branch: null, depth: 2 });
  });

  it('Claude outside the app: one that somebody stopped stays so when the CLI writes its file about it again a moment later', async () => {
    const session = path.join(tempDir(), 's.jsonl');
    const base = path.join(session.replace('.jsonl', ''), 'subagents/agent-p');
    fs.mkdirSync(path.dirname(base), { recursive: true });
    const about = (at: number) => {
      fs.writeFileSync(`${base}.meta.tmp`, JSON.stringify({ agentType: 'Plan', description: 'top', spawnDepth: 1, toolUseId: 'c1' }));
      fs.utimesSync(`${base}.meta.tmp`, at / 1000, at / 1000);
      fs.renameSync(`${base}.meta.tmp`, `${base}.meta.json`);
    };
    const [began, cut] = [Date.now() - 600_000, Date.now() - 60_000];
    fs.writeFileSync(session, '');
    fs.writeFileSync(`${base}.jsonl`, `${JSON.stringify({ timestamp: new Date(began).toISOString(), type: 'user', isSidechain: true, message: { role: 'user', content: 'look' } })}\n`);
    about(began);
    const o = new ClaudeOutsideAgents(session, () => ({ calls: new Set(), agents: new Map(), ends: new Map() }));
    let { offsets } = await o.look(0, {}, null);
    const { startedAt } = o.tree.shown![0]!;
    o.heard([JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(cut).toISOString(), content: '<task-notification><task-id>p</task-id><status>killed</status></task-notification>' })], []);
    ({ offsets } = await o.look(0, offsets, null));
    about(cut + 1_360);
    for (let i = 0; i < 2; i++) ({ offsets } = await o.look(0, offsets, null));
    expect(o.tree.shown).toMatchObject([{ state: 'stopped', startedAt, endedAt: new Date(cut).toISOString() }]);
  });

  // The files of a chat that runs outside, with times of their own: minutes ago.
  const outside = () => {
    const session = path.join(tempDir(), 's.jsonl');
    const T = Date.now();
    const at = (min: number) => new Date(T - min * 60_000);
    const iso = (min: number) => at(min).toISOString();
    const put = (file: string, min: number, text: string, more = false) => {
      const to = file ? path.join(session.replace('.jsonl', ''), file) : session;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs[more ? 'appendFileSync' : 'writeFileSync'](to, text);
      fs.utimesSync(to, at(min), at(min));
    };
    const line = (min: number, l: object) => `${JSON.stringify({ timestamp: iso(min), uuid: `${min}-${JSON.stringify(l).length}`, ...l })}\n`;
    const user = (content: unknown) => ({ type: 'user', message: { role: 'user', content } });
    const uses = (id: string, name: string, input: object) => ({ type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
    const gave = (id: string, content: string) => user([{ type: 'tool_result', tool_use_id: id, content }]);
    const says = (text: string) => ({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
    const over = (id: string, status: string) => ({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${id}</task-id><status>${status}</status><result>Fine.</result></task-notification>` });
    const does = (id: string, min: number, l: object, sub = '') => put(`subagents/${sub}agent-${id}.jsonl`, min, line(min, { isSidechain: true, ...l }), true);
    const about = (id: string, min: number, x: object, sub = '') => put(`subagents/${sub}agent-${id}.meta.json`, min, JSON.stringify({ agentType: 'Plan', description: id, spawnDepth: 1, ...x }));
    const chat = (min: number, l: object) => put('', min, line(min, l), true);
    const first = (ends: Record<string, End> = {}) => new ClaudeOutsideAgents(session, () => ({ calls: new Set(), agents: new Map(), ends: new Map(Object.entries(ends)) }));
    const end = (o: ClaudeOutsideAgents, id: string) => o.tree.shown?.find((x) => x.id === id);
    return { T, iso, put, line, user, uses, gave, says, over, does, about, chat, first, end };
  };

  it('Claude outside the app: one that ended in the millisecond in which one that still works began is there after a restart', async () => {
    const { T, user, does, about, chat, first, end } = outside();
    chat(3, user('Now the docs'));
    does('works', 5, user('dig'));
    about('works', 5, { toolUseId: 'c1' });
    does('bad', 5, user('look'));
    about('bad', 5, { toolUseId: 'c2', finished: true });
    const began = T - 5 * 60_000; // the time of a file has parts of a millisecond, the line with the end has none
    const folder = path.join(first().file.replace('.jsonl', ''), 'subagents');
    for (const f of ['agent-works.jsonl', 'agent-works.meta.json']) fs.utimesSync(path.join(folder, f), (began + 0.7) / 1000, (began + 0.7) / 1000);
    const o = first({ c2: { at: began, status: 'failed', text: 'no network' } });
    await o.look(0, {}, null);
    expect(end(o, 'works')).toMatchObject({ state: 'working' });
    expect(end(o, 'bad')).toMatchObject({ state: 'failed', result: 'no network' });
  });

  it('Claude outside the app: one that somebody stopped is no ghost at the first look after a restart', async () => {
    const { iso, user, uses, over, does, about, chat, first, end } = outside();
    chat(30, user('Go'));
    does('p', 20, user('look'));
    does('p', 19, uses('c2', 'Agent', { description: 'k' }));
    does('p', 10, user([{ type: 'text', text: '[Request interrupted by user]' }]));
    about('p', 10 - 1.4 / 60, { toolUseId: 'c1' });
    does('k', 1, user('dig')); // one that it started works on, so it stays in the list
    about('k', 18, { toolUseId: 'c2', parentAgentId: 'p', spawnDepth: 2 });
    chat(9.9, over('p', 'killed'));
    chat(5, user('And now the docs'));
    const o = first();
    await o.look(0, undefined, null);
    expect(states(o.tree)).toEqual(['- > p (p): stopped', 'p > k (k): working']);
    expect(end(o, 'p')!.endedAt).toBe(iso(10));
  });

  it('Claude outside the app: Esc while the chat waits for its agent stops the agent, and one that waits for its own says so', async () => {
    const { iso, user, uses, says, does, about, chat, first, end } = outside();
    chat(30, user('Go'));
    chat(29, uses('c1', 'Agent', { description: 'p' }));
    does('p', 28, user('look'));
    does('p', 10, user([{ type: 'text', text: '[Request interrupted by user]' }]));
    about('p', 10, { toolUseId: 'c1' });
    chat(9.99, user([{ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: '[Request interrupted by user for tool use]' }]));
    does('lead', 20, user('ask others'));
    does('lead', 19, uses('c3', 'Agent', { description: 'k', run_in_background: true }));
    does('lead', 19, user([{ type: 'tool_result', tool_use_id: 'c3', content: 'Async agent launched' }]));
    does('lead', 18, says('I wait for it.'));
    about('lead', 20, { toolUseId: 'c2' });
    does('k', 1, user('dig'));
    about('k', 19, { toolUseId: 'c3', parentAgentId: 'lead', spawnDepth: 2 });
    const o = first();
    await o.look(0, undefined, null);
    expect(end(o, 'p')).toMatchObject({ state: 'stopped', endedAt: iso(10) });
    expect(end(o, 'p')!.result).toBeUndefined();
    expect(end(o, 'lead')).toMatchObject({ state: 'working', step: '1 agent at work' });
  });

  it('Claude outside the app: after a restart those that ended since the work began are there again, as the app knew them', async () => {
    const { T, user, does, about, chat, first } = outside();
    chat(60, user('Go'));
    for (const [id, min, x] of [['before', 50, { finished: true }], ['works', 40, {}], ['broke', 30, { finished: true }], ['told', 20, { finished: true }]] as const) {
      does(id, min, user('look'));
      about(id, min, { toolUseId: `c-${id}`, ...x });
    }
    does('works', 1, user('go on'));
    chat(5, user('And now the docs'));
    const o = first({ 'c-broke': { at: T - 30 * 60_000, status: 'failed', text: 'No network.' } });
    await o.look(0, undefined, null);
    expect(states(o.tree)).toEqual(['- > works (works): working', '- > broke (broke): failed', '- > told (told): done']);
    expect(o.tree.shown![1]).toMatchObject({ result: 'No network.' });
  });

  it('Claude outside the app: each agent of a workflow ended when it last wrote, not when the last of them did', async () => {
    const { iso, put, line, user, gave, does, about, chat, first, end } = outside();
    const run = 'workflows/wf_1/';
    chat(30, user('Go'));
    // It read a file that names the tool for reports, which it does not have, and left a server on.
    does('early', 25, gave('g', "const TOOL = 'SubagentHandback';"), run);
    does('early', 24, gave('b', 'Command running in background with ID: b1. Output is being written to: /tmp/b1.output'), run);
    for (const [id, min] of [['early', 20], ['late', 8]] as const) {
      does(id, min, user('look'), run);
      about(id, 29, { workflowPhase: 'Find' }, run);
    }
    put(`subagents/${run}journal.jsonl`, 8, ['early', 'late'].map((agentId) => line(8, { type: 'result', agentId, result: 'Fine.' })).join(''));
    const o = first();
    await o.look(0, undefined, null);
    expect(['early', 'late'].map((id) => end(o, id)?.endedAt)).toEqual([iso(20), iso(8)]);
    expect(end(o, 'early')).toMatchObject({ state: 'done' });
    chat(12, user('And now the docs'));
    const again = first();
    await again.look(0, undefined, null);
    expect(states(again.tree)).toEqual(['- > late (late): done']);
  });

  it('Claude outside the app: one that ends its turn to wait for its own command works on, until it hands over', async () => {
    const { user, uses, gave, says, over, does, about, chat, first, end } = outside();
    chat(30, user('Go'));
    about('p', 29, { toolUseId: 'c1' });
    does('p', 29, user('look'));
    does('p', 29, { type: 'attachment', attachment: { type: 'prompt_snapshot', tools: [{ name: 'Bash' }, { name: 'SubagentHandback' }] } });
    does('p', 20, uses('b', 'Bash', { command: 'npm test', run_in_background: true }));
    does('p', 20, gave('b', 'Command running in background with ID: b1. Output is being written to: /tmp/b1.output'));
    does('p', 19, says('I wait for the tests.'));
    about('p', 19, { toolUseId: 'c1', finished: true });
    chat(19, over('p', 'completed'));
    const o = first();
    let { offsets } = await o.look(0, undefined, null);
    expect(end(o, 'p')).toMatchObject({ state: 'working', step: 'Waiting for its own command' });
    chat(10, user('And now the docs'));
    const again = first();
    await again.look(0, undefined, null);
    expect(end(again, 'p')).toMatchObject({ state: 'working', step: 'Waiting for its own command' });
    does('p', 5, user('<task-notification><task-id>b1</task-id><status>completed</status></task-notification>'));
    about('p', 5, { toolUseId: 'c1' });
    does('p', 4, uses('h', 'SubagentHandback', { message: 'All tests pass.' }));
    about('p', 4, { toolUseId: 'c1', finished: true });
    chat(4, over('p', 'completed'));
    ({ offsets } = await o.look(0, offsets, null));
    expect(end(o, 'p')).toMatchObject({ state: 'done', result: 'All tests pass.' });
  });

  it('Claude outside the app: the call that waited has a note about the report, which stands in the file of the agent', async () => {
    const { line, says, user, uses, gave, does, about, chat, first, end } = outside();
    const note = (from = '') => `\n\nThis agent's report was delivered to you as a message${from} (its SubagentHandback call). Read it there; it is not repeated here.`;
    chat(30, user('Go'));
    const ends = { named: note(' from "named"'), plain: note(), silent: note(), lost: note(), older: 'Two of the parser tests fail. The rest is fine.' };
    for (const id of Object.keys(ends)) {
      chat(29, uses(`c-${id}`, 'Agent', { description: id }));
      about(id, 28, { toolUseId: `c-${id}` });
      if (id !== 'lost') does(id, 28, user('look'));
    }
    const o = first();
    const { offsets } = await o.look(0, undefined, null);
    for (const id of ['named', 'plain']) does(id, 10, uses(`h-${id}`, 'SubagentHandback', { message: `The ${id} fault is in the parser. All tests pass.` }));
    does('silent', 10, says('I look at it now.'));
    does('older', 10, says(ends.older));
    for (const [id, text] of Object.entries(ends)) {
      const l = gave(`c-${id}`, text);
      chat(9, l);
      o.heard([], parseClaudeLines([line(9, l)], BLANK, 'append').entries);
    }
    const { entries } = await o.look(0, offsets, null);
    const again = first(); // the app starts again
    await again.look(0, undefined, null);
    const reports = { named: 'The named fault is in the parser.', plain: 'The plain fault is in the parser.', silent: undefined, lost: undefined, older: 'Two of the parser tests fail.' };
    for (const tree of [o, again]) expect(Object.fromEntries(Object.keys(ends).map((id) => [id, end(tree, id)?.result]))).toEqual(reports);
    expect(o.tree.shown!.map((a) => a.state)).toEqual(Object.keys(ends).map(() => 'done'));
    // The windows show what stands in the transcript.
    const texts = Object.fromEntries(entries.flatMap(({ item }) => (item.type === 'subagent' && item.status === 'done' ? [[item.callId, item.text]] : [])));
    expect(texts).toEqual({ 'c-named': 'The named fault is in the parser. All tests pass.', 'c-plain': 'The plain fault is in the parser. All tests pass.', 'c-silent': undefined, 'c-lost': undefined, 'c-older': ends.older });
  });

  const agy = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dir = tempDir();
    const t = new AgentTree(() => new Date().toISOString());
    const g = new GeminiAgents(dir, 'orchestrator', (item) => void t.follow(item), () => {}, () => {});
    g.started('me', { callId: 'c1', name: 'invoke_subagent', args: { Role: 'Kid' } }, '{"conversationId": "kid"}');
    const after = (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      g.look();
    };
    let n = 0;
    const log = (line: object) => {
      fs.mkdirSync(path.dirname(logOf(dir, 'kid')), { recursive: true });
      fs.appendFileSync(logOf(dir, 'kid'), JSON.stringify({ step_index: n++, status: 'DONE', ...line }) + '\n');
    };
    return { t, g, after, log };
  };

  it('agy: its own retry goes through after an error that seemed to be the end', () => {
    const { t, g, after, log } = agy();
    log({ type: 'USER_INPUT', content: 'do it' });
    log({ type: 'PLANNER_RESPONSE', status: 'ERROR', error: '429' });
    after(0);
    after(11_000);
    expect(states(t)).toEqual(['- > kid (Kid): failed']);
    log({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] });
    after(0);
    expect(states(t)).toEqual(['- > kid (Kid): working']);
    log({ type: 'GENERIC', content: 'ok' });
    log({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: 'me', Message: 'all good' } }] });
    log({ type: 'GENERIC', content: 'sent' });
    log({ type: 'PLANNER_RESPONSE', content: 'told' });
    after(0);
    expect(states(t)).toEqual(['- > kid (Kid): done']);
    g.close();
  });

  it('agy: its long command goes to the background, and it has not ended while it waits for that', () => {
    const { t, g, after, log } = agy();
    log({ type: 'USER_INPUT', content: 'do it' });
    log({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] });
    log({ type: 'GENERIC', status: 'RUNNING', content: 'Created At: now\nTool is running as a background task with task id: kid/task-2\nTask Description: npm test' });
    log({ type: 'PLANNER_RESPONSE', content: 'Waiting for npm test to complete.' });
    after(0);
    after(80_000);
    expect(states(t)).toEqual(['- > kid (Kid): working']);
    log({ type: 'SYSTEM_MESSAGE', content: '[Message] timestamp=now sender=kid/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task finished' });
    log({ type: 'PLANNER_RESPONSE', content: 'all green' });
    after(0);
    after(4_000);
    expect(states(t)).toEqual(['- > kid (Kid): done']);
    g.close();
  });

  it('agy: one that the user canceled, of which only its parent gets word', () => {
    const { t, g, after, log } = agy();
    log({ type: 'USER_INPUT', content: 'do it' });
    after(0);
    expect(g.told('me', '[Message] timestamp=now sender=system priority=MESSAGE_PRIORITY_LOW content=Subagent "kid" has been explicitly canceled by the user and will be idle')).toBe(true);
    expect(states(t)).toEqual(['- > kid (Kid): stopped']);
    g.close();
  });

  it('agy: one whose log never comes ends', () => {
    const { t, g, after } = agy();
    after(50_000);
    expect(states(t)).toEqual(['- > kid (Kid): working']);
    after(20_000);
    expect(states(t)).toEqual(['- > kid (Kid): failed']);
    g.close();
  });
});
