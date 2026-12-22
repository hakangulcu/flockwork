import { expect, it } from 'vitest';
import { asked, begins, calls, completed, ends, event, gave, line, runs, says, starts } from './__fixtures__/codex-files.js';
import { BLANK, parseCodexLines, type CodexParseState } from './codex-log.js';

const START = '2026-12-22T10:00:00.000Z';
const read = (lines: unknown[], state: CodexParseState = BLANK(START), mode: 'append' | 'replace' = 'append') =>
  parseCodexLines(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))), state, mode, '/repo');
const short = (r: ReturnType<typeof read>) =>
  r.entries.map(({ item: i }) =>
    i.type === 'tool_call' ? `${i.callId} ${i.name} ${JSON.stringify(i.input)}` : i.type === 'tool_result' ? `${i.callId} ${i.ok ? 'ok' : 'failed'}: ${i.text}` : `${i.type}: ${'text' in i ? i.text : ''}`,
  );

it('reads a turn of the older files: words, commands with how they ended, a change with its diff, one that runs on, and the tokens', () => {
  const r = read([
    line('turn_context', { cwd: '/repo', model: 'gpt-6-codex' }),
    begins(),
    asked('Fix the login'),
    event('agent_reasoning', { text: 'Look at the tests first' }),
    runs('c1', 'npm test'),
    gave('c1', 'Chunk ID: 1\nWall time: 2 seconds\nProcess exited with code 1\nOutput:\n1 failed'),
    line('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n*** End Patch', call_id: 'c2' }),
    event('patch_apply_end', { call_id: 'c2', success: true, status: 'completed', changes: { '/repo/src/a.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: null } } }),
    line('response_item', { type: 'custom_tool_call_output', call_id: 'c2', output: 'Success' }),
    runs('c3', 'npm run dev'),
    gave('c3', 'Process running with session ID 7\nOutput:\nready'),
    says('Fixed.'),
    event('token_count', { info: { last_token_usage: { total_tokens: 4200 } } }),
    ends('Fixed.'),
  ]);
  expect(short(r)).toEqual([
    'user_text: Fix the login',
    'thinking: Look at the tests first',
    'c1 Bash {"command":"npm test"}',
    'c1 failed: Chunk ID: 1\nWall time: 2 seconds\nProcess exited with code 1\nOutput:\n1 failed',
    expect.stringMatching(/^c2 Edit .*\/repo\/src\/a\.ts/),
    expect.stringMatching(/^c2 ok/),
    'c3 Bash {"command":"npm run dev"}',
    'c3 ok: It runs on in the background.',
    'assistant_text: Fixed.',
  ]);
  expect(r.entries[3]!.item).toMatchObject({ callId: 'c1', exitCode: 1 });
  expect(r).toMatchObject({ model: 'gpt-6-codex', contextTokens: 4200, unreadable: [], userPrompts: ['Fix the login'], state: { inTurn: false, step: null } });
});

it('reads the newer files, where each step stands there twice, once', () => {
  const r = read([
    begins(),
    completed({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'Go' }] }),
    runs('c1', 'ls'),
    completed({ type: 'CommandExecution', id: 'c1', command: ['/bin/zsh', '-lc', 'ls'], cwd: '/repo', status: 'completed', aggregated_output: 'a.ts', exit_code: 0 }),
    gave('c1', 'a.ts'),
    completed({ type: 'McpToolCall', id: 'm1', server: 'docs', tool: 'find', arguments: { q: 'x' }, status: 'completed', result: { content: [{ type: 'text', text: 'found' }] } }),
    completed({ type: 'AgentMessage', id: 'a', content: [{ type: 'Text', text: 'One file.' }], phase: null }),
    ends('One file.'),
  ]);
  expect(short(r)).toEqual(['user_text: Go', 'c1 Bash {"command":"ls"}', 'c1 ok: a.ts', 'm1 mcp__docs__find {"q":"x"}', 'm1 ok: found', 'assistant_text: One file.']);
  expect(r.unreadable).toEqual([]);
});

it('goes on where it was, knows what runs now, and reads nothing twice', () => {
  const all = [begins(), asked('Go'), runs('c1', 'npm test')];
  const first = read(all);
  expect(first.state).toMatchObject({ inTurn: true, step: { text: 'Running npm test' } });
  const gone = gave('c1', 'ok'); // the same line both times: a line is known by its words and its time
  const next = read([gone], first.state);
  expect(short(next)).toEqual(['c1 ok: ok']);
  expect(next.state.step?.text).toBe('Thinking');
  // The file was written anew: what was read before only brings the state up to date.
  expect(short(read([...all, gone, says('Done.')], next.state, 'replace'))).toEqual(['assistant_text: Done.']);
  expect(read([event('turn_aborted', { reason: 'interrupted' })], next.state).state).toMatchObject({ inTurn: false, step: null });
});

it('names the agents that a chat starts, and counts what it cannot read', () => {
  const r = read([
    begins(),
    calls('s1', 'spawn_agent', { task_name: 'look_at_tests', message: 'Look at the tests' }),
    starts('s1', '019b0000-0000-7000-8000-000000000001', 'look_at_tests'),
    '{"half": ',
    event('something_new', { a: 1 }),
    says('Done.'),
    ends('Done.'),
  ]);
  expect(r.spawns).toMatchObject([{ id: '019b0000-0000-7000-8000-000000000001', callId: 's1', name: 'look at tests' }]);
  expect(r.unreadable.map((u) => u.line.why)).toEqual(['not JSON']); // the model spoke: what the app does not know took nothing away
  expect(short(r)).toContain('assistant_text: Done.');
  expect(read([begins(), event('something_new', { a: 1 }), ends(null)]).unreadable.map((u) => u.line.type)).toEqual(['something_new']);
});
