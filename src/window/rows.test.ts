import { describe, expect, it } from 'vitest';
import { describeTool } from '../shared/describe';
import type { ChatAgent, TranscriptEvent, TranscriptItem } from '../shared/protocol';
import { agentAnswers, agentRows, buildRows, groupLabel, mainArg, windowRange, type Row } from './rows';

const t0 = Date.parse('2026-12-18T10:00:00Z');
const events = (items: TranscriptItem[]): TranscriptEvent[] =>
  items.map((item, i) => ({ chatId: 'c', seq: i + 1, at: new Date(t0 + i * 1500).toISOString(), item }));
const call = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const done = (callId: string, text = 'ok', extra: object = {}): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text, ...extra });

describe('chat view rows', () => {
  it('makes one row per tool call with its result, puts a subagent’s calls under it, and collapses runs of reads', () => {
    const diff = { path: '/r/a.ts', created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }] };
    const rows = buildRows(
      events([
        { type: 'user_text', text: 'Fix it', from: 'user' },
        call('r1', 'Read', { file_path: '/r/a.ts' }),
        done('r1'),
        call('g1', 'Grep', { pattern: 'foo', path: 'src' }),
        done('g1'),
        call('r2', 'Read', { file_path: '/r/b.ts' }),
        done('r2'),
        call('e1', 'Edit', { file_path: '/r/a.ts' }),
        done('e1', 'updated', { diffs: [diff] }),
        call('a1', 'Agent', { description: 'Check the tests' }),
        { type: 'subagent', callId: 'a1', status: 'started', description: 'Check the tests' },
        call('s1', 'Read', { file_path: '/r/t1.ts' }, 'a1'),
        call('s2', 'Read', { file_path: '/r/t2.ts' }, 'a1'),
        call('s3', 'Bash', { command: 'npm test\nmore' }, 'a1'),
        { type: 'tool_result', callId: 's3', ok: false, text: 'failed' },
        { type: 'subagent', callId: 'a1', status: 'done', description: 'Check the tests' },
        done('a1', 'all good'),
        call('b1', 'Bash', { command: 'ls' }), // no result yet: still running
      ]),
    );
    const shape = (r: Row): unknown =>
      r.kind === 'tool'
        ? [r.tool.callId, r.tool.status, r.tool.children.map(shape)]
        : r.kind === 'group'
          ? ['group', r.tools.map((x) => x.callId)]
          : r.kind;
    expect(rows.map(shape)).toEqual([
      'user',
      ['group', ['r1', 'g1', 'r2']],
      ['e1', 'ok', []],
      ['a1', 'ok', [['group', ['s1', 's2']], ['s3', 'failed', []]]],
      ['b1', 'running', []],
    ]);
    const edit = rows[2]!.kind === 'tool' ? rows[2]!.tool : null;
    expect(edit?.diffs).toEqual([diff]);
    const agent = rows[3]!.kind === 'tool' ? rows[3]!.tool : null;
    expect(agent?.subagent).toEqual({ description: 'Check the tests', done: true });
    expect(rows[1]!.kind === 'group' && groupLabel(rows[1]!.tools)).toBe('Read 2 files, searched 1 time');
    expect(mainArg('Grep', { pattern: 'foo', path: 'src' })).toBe('foo in src');
    expect(mainArg('Bash', { command: 'npm test\nmore' })).toBe('npm test');
    expect(mainArg('mcp__orchestrator__ask', { chat: 'Skeptic', message: 'q', summary: 'Check **the** `plan`' })).toBe('Skeptic: Check the plan');
    expect(mainArg('mcp__orchestrator__ask_many', { asks: [{ chat: 'Red', message: 'q', summary: 'One' }, { chat: 'Blue', message: 'q' }] })).toBe('Red: One; Blue');
    // agy wraps an MCP call's arguments.
    expect(mainArg('mcp__orchestrator__ask', { ServerName: 'orchestrator', ToolName: 'ask', Arguments: { chat: 'Red', message: 'q', summary: 'One' } })).toBe('Red: One');
    expect(mainArg('mcp__orchestrator__ask', { tool_name: 'orchestrator-0a1b2c3d__ask', tool_input: { chat: 'Red', message: 'q', summary: 'One' } })).toBe('Red: One');
    expect(describeTool('mcp__orchestrator__ask_many', { ServerName: 'orchestrator', ToolName: 'ask_many', Arguments: { asks: [{ chat: 'Red' }, { chat: 'Blue' }] } })).toBe('Asking Red, Blue');
    expect(describeTool('mcp__orchestrator__list_chats', {})).toBe('Looking up the other chats');
    expect(mainArg('Read', { file_path: '/Users/me/r/a.ts' }, '/Users/me')).toBe('~/r/a.ts');
    // The field that ran, whatever stands beside it.
    expect(['run_command', 'write_to_file'].map((name) => mainArg(name, { command: 'ls', file_path: 'a', CommandLine: 'make', TargetFile: 'b' }))).toEqual(['make', 'b']);
  });

  it('shows one agent by itself: its job, its calls with those of the agents under it, and its answer', () => {
    const agent = (state: ChatAgent['state']): ChatAgent => ({ id: 'x1', parentId: null, callId: 'a1', name: 'Lead', kind: 'Explore', state, step: null, startedAt: '', endedAt: null });
    const said = events([
      call('a1', 'Agent', { description: 'Lead', prompt: 'Look around' }),
      done('a1', 'Async agent launched successfully.'),
      call('other', 'Read', {}),
      call('s1', 'Bash', { command: 'ls' }, 'a1'),
      { type: 'turn_end', usage: null }, // the chat's turn: a background agent works on
      call('a2', 'Agent', { description: 'Deep' }, 'a1'),
      call('s2', 'Grep', { pattern: 'x' }, 'a2'),
    ] as TranscriptItem[]);
    const shape = (rows: Row[]): unknown => rows.map((r) => r.kind === 'tool' && [r.tool.callId, r.tool.status, shape(r.tool.children)]);
    const live = agentRows(said, agent('working'), new Set(['a1', 'a2']));
    expect([live.job, live.answer]).toEqual(['Look around', '']);
    expect(shape(live.rows)).toEqual([['s1', 'running', []], ['a2', 'running', [['s2', 'running', []]]]]);
    // The chat's own view: what its agents do is not stopped by the end of its turn.
    expect(shape(buildRows(said, false, [], new Set(['a1', 'a2'])).filter((r) => r.kind === 'tool' && r.tool.callId === 'a1'))).toEqual([['a1', 'ok', shape(live.rows)]]);

    const end = events([...said.map((e) => e.item), call('h', 'SubagentHandback', { message: 'All fine' }, 'a1'), { type: 'subagent', callId: 'a1', status: 'done', description: 'Lead', text: 'All fine' }]);
    const ended = agentRows(end, agent('done'), new Set());
    expect(ended.answer).toBe('All fine');
    // Its end can hold a note about the answer instead of the answer; without the call there is none to show.
    const note = { type: 'subagent', callId: 'a1', status: 'done', description: 'Lead', text: "This agent's report was delivered to you as a message. It is not repeated here." } as TranscriptItem;
    expect(agentRows(events([...end.slice(0, -1).map((e) => e.item), note]), agent('done'), new Set()).answer).toBe('All fine');
    const unknown = events([...said.map((e) => e.item), note, done('a1', '\nThis agent\'s report was delivered to you as a message from "x1".')]);
    expect(agentRows(unknown, agent('done'), new Set()).answer).toBe('');
    expect([agentAnswers(end).get('a1'), agentAnswers(unknown).get('a1')]).toEqual(['All fine', undefined]);
    expect(shape(ended.rows)).toEqual([['s1', 'stopped', []], ['a2', 'stopped', [['s2', 'stopped', []]]]]);
  });

  it('keys rows per chat, and keeps a tool call id that a new agy process uses again apart from the old call', () => {
    const items: TranscriptItem[] = [
      call('1', 'run_command', { CommandLine: 'ls' }),
      done('1', 'first'),
      { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null },
      { type: 'user_text', text: 'again', from: 'user' },
      call('1', 'run_command', { CommandLine: 'pwd' }),
      done('1', 'second'),
    ];
    const rows = buildRows(events(items));
    const tools = rows.flatMap((r) => (r.kind === 'tool' ? [r] : []));
    expect(tools.map((r) => r.tool.result)).toEqual(['first', 'second']);
    expect(new Set(tools.map((r) => r.key)).size).toBe(2);
    // The same transcript in another chat: no key in common, so unfolding a row there unfolds nothing here.
    const other = buildRows(events(items).map((e) => ({ ...e, chatId: 'd' })));
    expect(other.some((r) => rows.some((x) => x.key === r.key))).toBe(false);
  });

  it('shows the app\'s notes, and a call whose turn ended without its result as stopped, never running', () => {
    const items: TranscriptItem[] = [
      { type: 'user_text', text: 'go', from: 'user' },
      call('a', 'Bash', { command: 'sleep 400' }),
      call('s', 'Agent', { description: 'Look around' }),
      call('s1', 'Read', { file_path: '/r/a.ts' }, 's'),
      { type: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' },
      { type: 'user_text', text: 'go on', from: 'user' },
      call('b', 'Bash', { command: 'make' }),
      { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null },
      { type: 'user_text', text: 'again', from: 'user' },
      call('c', 'Bash', { command: 'make test' }),
    ];
    const status = (rows: Row[]) => rows.flatMap((r) => (r.kind === 'tool' ? [[r.tool.callId, r.tool.status, r.tool.children.map((k) => k.kind === 'tool' && k.tool.status)]] : []));
    const rows = buildRows(events(items));
    expect(rows.map((r) => r.kind)).toEqual(['user', 'tool', 'tool', 'note', 'user', 'tool', 'turn', 'user', 'tool']);
    expect(rows[3]).toMatchObject({ kind: 'note', text: 'Stopped when the app quit; your last message may not have been handled.' });
    expect(status(rows)).toEqual([
      ['a', 'stopped', []],
      ['s', 'stopped', ['stopped']],
      ['b', 'stopped', []],
      ['c', 'running', []],
    ]);
    // A note that tells of something else stops nothing.
    const told = buildRows(events([...items, { type: 'note', text: 'The new model counts from the next message on.' }]));
    expect(status(told).at(-1)).toEqual(['c', 'running', []]);
    // A chat that does not run (stopped, crashed, quit) has no call running either.
    expect(status(buildRows(events(items), false)).at(-1)).toEqual(['c', 'stopped', []]);
  });

  it('shows an API error that came as text and as error once, a shell command with its end, and the terminal\'s own lines in place', () => {
    const rows = buildRows(
      events([
        { type: 'assistant_text', text: 'API Error: overloaded' },
        { type: 'error', text: 'API Error: overloaded' },
        { type: 'shell', id: 'a', command: 'npm test' },
        { type: 'assistant_text', text: 'Meanwhile.' },
        { type: 'shell_end', id: 'a', exitCode: 1, ended: null, text: 'failed' },
        { type: 'shell', id: 'b', command: 'sleep 9' },
      ]),
      true,
      [{ after: 4, command: '/effort high', text: 'Effort is now high.' }],
    );
    expect(rows.map((r) => r.kind)).toEqual(['error', 'shell', 'text', 'said', 'shell']);
    expect(rows[1]).toMatchObject({ command: 'npm test', end: { exitCode: 1, text: 'failed' } });
    expect(rows[4]).toMatchObject({ command: 'sleep 9', end: null });
  });

  it('shows where lines are missing, and says nothing of what they may hold', () => {
    const at = (from: number, items: TranscriptItem[]) => events(items).map((e, i) => ({ ...e, seq: from + i }));
    const list = [
      ...at(1, [{ type: 'user_text', text: 'go', from: 'user' }, call('1', 'Bash', { command: 'first' }), done('1'), call('2', 'Bash', { command: 'cut here' })]),
      // Another process gave the same ids; the call of the first result is among the missing lines.
      ...at(50, [done('3', 'late'), call('1', 'Bash', { command: 'second' }), done('1', 'second result'), call('k', 'Read', {}, 'agent'), done('k'), { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }]),
    ];
    const lead = at(20, [call('agent', 'Agent', { prompt: 'look' }), { type: 'subagent', callId: 'agent', status: 'started', description: 'Look' }]);
    const show = (l: TranscriptEvent[], older = lead) => buildRows(l, true, [], new Set(), older).map((r) => (r.kind === 'gap' ? `gap ${r.after}-${r.before}` : r.kind === 'tool' ? `${r.tool.callId}:${r.tool.result ?? r.tool.children.length}` : r.kind));
    expect(show(list)).toEqual(['user', '1:ok', 'gap 4-50', '1:second result', 'agent:1', 'turn']);
    expect(show(list.slice(4), [])[0]).toBe('gap 0-50');
    // Each row is named after the line where it stands, so that a line is found by its number.
    expect(buildRows(list, true, [], new Set(), lead).map((r) => Number(/\d+$/.exec(r.key)![0]))).toEqual([1, 2, 50, 51, 53, 55]);
    // Once they are all there, each stands in its place.
    const between = [...at(5, [done('2', 'mine'), { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }, call('3', 'Bash', { command: 'long' })]), ...at(8, Array.from({ length: 12 }, () => ({ type: 'assistant_text', text: 'x' }) as TranscriptItem)), ...lead, ...at(22, Array.from({ length: 28 }, () => ({ type: 'assistant_text', text: 'x' }) as TranscriptItem))];
    const whole = show([...list.slice(0, 4), ...between, ...list.slice(4)]).filter((r) => r !== 'text');
    expect(whole).toEqual(['user', '1:ok', '2:mine', 'turn', '3:late', 'agent:1', '1:second result', 'turn']);
  });

  it('draws only the rows in view of a 5,000-row transcript, keeping the space of the others', () => {
    const heights = Array.from({ length: 5000 }, (_, i) => (i % 7 === 0 ? 120 : 28));
    const total = heights.reduce((a, b) => a + b, 0);
    const r = windowRange(heights, total / 2, 800, 400);
    expect(r.end - r.start).toBeLessThan(80);
    const drawn = heights.slice(r.start, r.end).reduce((a, b) => a + b, 0);
    expect(r.before + drawn + r.after).toBe(total);
    expect(r.before).toBeLessThanOrEqual(total / 2 - 400);
    expect(r.before + drawn).toBeGreaterThanOrEqual(total / 2 + 800 + 400);
    expect(windowRange(heights, total - 800, 800, 400).end).toBe(5000);
  });
});
