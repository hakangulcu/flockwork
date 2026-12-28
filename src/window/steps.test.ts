import { expect, it } from 'vitest';
import type { TranscriptEvent, TranscriptItem } from '../shared/protocol';
import { buildRows } from './rows';
import { sayOf, talkRows, type Steps } from './steps';

const events = (...items: TranscriptItem[]): TranscriptEvent[] => items.map((item, i) => ({ chatId: 'c', seq: i + 1, at: '2026-12-22T01:00:00Z', item }));
const call = (callId: string, name: string, input: unknown): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf: null });
const back = (callId: string, ok = true): TranscriptItem => ({ type: 'tool_result', callId, ok, text: 'x' });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const lines = (list: TranscriptEvent[], live = false) =>
  talkRows(buildRows(list, live)).map((r) => {
    if (r.kind !== 'steps') return r.kind;
    const { text, state, failed } = sayOf(r.steps);
    return [text, state, failed].filter(Boolean).join(' | ');
  });

const work = events(
  { type: 'user_text', text: 'Fix it', from: 'user' },
  { type: 'thinking', text: 'Hm' },
  call('1', 'Read', { file_path: '/a/one.ts' }),
  back('1'),
  call('2', 'Read', { file_path: '/a/one.ts' }),
  back('2'),
  call('3', 'Read', { file_path: '/a/two.ts' }),
  back('3'),
  call('4', 'Edit', { file_path: '/a/one.ts' }),
  back('4'),
  call('5', 'Bash', { command: 'ls' }),
  back('5'),
  call('6', 'Bash', { command: 'npm test' }),
  back('6', false),
  says('Fixed.'),
);

it('folds all steps between two texts to one line that counts each file once, and says what failed', () => {
  expect(lines(work)).toEqual(['user', 'Read 2 files, changed 1, ran 2 commands | ok | 1 failed', 'text']);
});

it('says of a step alone what it was, and of one at work what it does', () => {
  expect(lines(events(call('1', 'Bash', { command: 'npm test' }), back('1', false), says('No.'), call('2', 'mcp__db__get_rows', { table: 'orders' }), back('2'), says('So.')))).toEqual([
    'Ran npm test | failed | failed',
    'text',
    'Used get_rows (db): orders | ok',
    'text',
  ]);
  expect(lines(events(call('1', 'Edit', { file_path: '/a/one.ts' })), true)).toEqual(['Editing one.ts | running']);
  const gemini = call('1', 'edit_file', { Path: '/a/one.ts', Target: 'a', Replacement: 'b' });
  expect([lines(events(gemini), true), lines(events(gemini, back('1')))]).toEqual([['Editing one.ts | running'], ['Changed one.ts | ok']]);
});

it('says that a command ran only when it did: not of one that was refused or never answered, nor of one that was cut', () => {
  const [one, two] = [{ command: 'touch u.txt' }, { command: 'npm test' }];
  const asks = (requestId: string, input: unknown): TranscriptItem => ({ type: 'permission_request', requestId, tool: 'Bash', input });
  const closed = (requestId: string, allow?: boolean): TranscriptItem => ({ type: 'permission_closed', requestId, ...(allow === undefined ? {} : { allow }) });
  const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut: 'quit' };
  const alone = (...items: TranscriptItem[]) => {
    const rows = buildRows(events(...items), false).flatMap((r) => (r.kind === 'tool' ? [r] : []));
    const { text, state, failed } = sayOf(rows);
    return [text, state, failed].filter(Boolean).join(' | ');
  };
  // Refused, whichever of the two lines comes first; open when the app quit; given up by agy.
  expect(alone(call('1', 'Bash', one), asks('p', one), closed('p', false), back('1', false), end)).toBe('Did not run touch u.txt | stopped');
  expect(alone(asks('p', one), call('1', 'Bash', one), closed('p', false), back('1', false), end)).toBe('Did not run touch u.txt | stopped');
  expect(alone(call('1', 'Bash', one), asks('p', one), end, closed('p'))).toBe('Did not run touch u.txt | stopped');
  const timedOut: TranscriptItem = { type: 'tool_result', callId: '1', ok: false, text: 'permission check failed for command "touch u.txt": Permission prompt timed out' };
  expect(alone(call('1', 'run_command', { CommandLine: 'touch u.txt' }), timedOut, end)).toBe('Did not run touch u.txt | stopped');
  // Allowed and then cut; answered on its own screen, or never asked for: the app does not know whether it began.
  expect(alone(call('1', 'Bash', one), asks('p', one), closed('p', true), end)).toBe('Stopped touch u.txt | stopped');
  expect(alone(call('1', 'Bash', one), asks('p', one), closed('p'), end)).toBe('Did not finish touch u.txt | stopped');
  expect(alone(call('1', 'Edit', { file_path: '/a/one.ts' }), end)).toBe('Did not finish changing one.ts | stopped');
  // Allowed, it ran, whatever it printed.
  expect(alone(call('1', 'Bash', one), asks('p', one), closed('p', true), back('1', false), end)).toBe('Ran touch u.txt | failed | failed');
  // A refusal is of its own call, not of the same command later.
  expect(alone(call('1', 'Bash', two), back('1'), call('2', 'Bash', one), asks('p', one), closed('p', false), back('2', false), call('3', 'Bash', one), back('3'), call('4', 'Bash', two), end)).toBe('Ran 2 commands, 1 step did not run, 1 did not finish | ok');
});

it('counts as done only what has ended: not what waits for an answer, nor what still runs', () => {
  const edit = { file_path: '/a/one.ts' };
  const asks: TranscriptItem = { type: 'permission_request', requestId: 'p', tool: 'Edit', input: edit };
  const list = [call('1', 'Bash', { command: 'ls' }), back('1'), call('2', 'Edit', edit), asks];
  const now = (...items: TranscriptItem[]) => talkRows(buildRows(events(...items), true), new Set(['p'])).flatMap((r) => (r.kind === 'steps' ? [sayOf(r.steps).text] : []));
  expect(now(...list)).toEqual(['Ran 1 command, 1 step waits for your answer']);
  expect(now(...list.slice(2))).toEqual(['Waits for your answer: one.ts']);
  // Outside the app no line says that it asks, but the chat does, and which call that is.
  const there = buildRows(events(...list.slice(0, 3)), true, [], undefined, undefined, '2');
  expect(talkRows(there).flatMap((r) => (r.kind === 'steps' ? [sayOf(r.steps).text] : []))).toEqual(['Ran 1 command, 1 step waits for your answer']);
  expect(now(...list, { type: 'permission_closed', requestId: 'p', allow: true })).toEqual(['Ran 1 command, 1 step has not ended']);
  expect(now(...list, { type: 'permission_closed', requestId: 'p', allow: true }, back('2'))).toEqual(['Changed 1 file, ran 1 command']);
});

it('keeps its key while steps are added, so that an opened line stays open', () => {
  const keys = (from: number, to: number) => talkRows(buildRows(work.slice(from, to))).flatMap((r) => (r.kind === 'steps' ? [r.key] : []));
  expect(keys(0, 3)).toEqual(keys(0, 14));
  expect(keys(2, 4)).toEqual(keys(2, 14)); // one that reads alone becomes one of a group
});

it('leaves out only the requests that still wait: they stand above the text field', () => {
  const list = events(
    { type: 'permission_request', requestId: 'p1', tool: 'Bash', input: { command: 'npm ci' } },
    says('Installed.'),
    { type: 'question', requestId: 'q1', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] },
  );
  const kinds = (open: string[]) => talkRows(buildRows(list), new Set(open)).map((r) => (r.kind === 'steps' ? sayOf((r as Steps).steps).text : r.kind));
  expect(kinds(['q1'])).toEqual(['Asked to run npm ci', 'text']);
  expect(kinds(['p1'])).toEqual(['text', 'question']);
});
