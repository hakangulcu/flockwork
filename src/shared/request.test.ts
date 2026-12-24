import { expect, it } from 'vitest';
import { commandIn, fileIn, readRequest } from './request.js';

const CLAUDE = { old_string: 'a', new_string: 'b' };
const AGY = { Target: 'a', Replacement: 'b' };
// Each tool as its CLI calls it, with the text that stands for the request, and another name for the same thing beside it.
const TOOLS: [string, Record<string, unknown>, string, Record<string, unknown>][] = [
  ['Bash', { command: 'npm test', description: 'Test', timeout: 1000, run_in_background: true, dangerouslyDisableSandbox: false }, 'npm test', { CommandLine: 'other' }],
  ['run_command', { CommandLine: 'npm test', toolSummary: 'Test', WaitMsBeforeAsync: 5000 }, 'npm test', { command: 'other' }],
  ['run_command', { CommandLine: 'npm start', toolSummary: 'Start', WaitMsBeforeAsync: 500, BypassSandbox: true, NotificationTimeoutSeconds: 60, IsDaemon: true, Cwd: '/r' }, 'npm start', { command: 'other' }],
  ['Write', { file_path: '/r/a.ts', content: '', description: 'Start it' }, '/r/a.ts', { path: '/r/b.ts' }],
  ['Edit', { file_path: '/r/a.ts', ...CLAUDE, replace_all: true }, '/r/a.ts', { TargetFile: '/r/b.ts' }],
  ['MultiEdit', { file_path: '/r/a.ts', edits: [CLAUDE, { ...CLAUDE, replace_all: true }] }, '/r/a.ts', CLAUDE],
  ['write_file', { Path: '/r/a.ts', Content: 'x', Overwrite: true }, '/r/a.ts', { path: '/r/b.ts', content: 'y' }],
  ['edit_file', { Path: '/r/a.ts', ...AGY }, '/r/a.ts', { TargetFile: '/r/b.ts' }],
  ['edit_file', { Path: '/r/a.ts', Edits: [AGY] }, '/r/a.ts', AGY],
];

it.each(TOOLS)('%s: its own field stands for the request, and nothing does once there is another one', (tool, input, text, second) => {
  expect(readRequest(tool, input)).toMatchObject({ whole: true, text });
  expect([commandIn(tool, { ...second, ...input }), fileIn(tool, { ...second, ...input })]).toContain(text);
  const unread = (x: unknown) => expect(readRequest(tool, x)).toEqual({ whole: false, text: JSON.stringify(x), command: null, file: null, writes: null, changes: null });
  unread({ ...second, ...input });
  unread({ ...input, someday: 1 });
  // A field that is missing, or holds something else than it should.
  for (const field of Object.keys(input)) unread({ ...input, [field]: { x: 1 } });
  unread(second);
});

it('one change of several that cannot be read, a tool that is not known, and no input at all', () => {
  for (const [tool, input] of [
    ['MultiEdit', { file_path: 'a', edits: [CLAUDE, { old_string: 'a', insert: 'b' }] }],
    ['MultiEdit', { file_path: 'a', edits: [{ ...CLAUDE, path: 'b' }] }],
    ['replace_file_content', { TargetFile: 'a', ReplacementContent: 'b' }],
    ['NotebookEdit', { notebook_path: 'a.ipynb', new_source: 'b' }],
    ['mcp__ssh__run', { host: 'prod', command: 'ls' }],
    ['go_on', { question: 'Let them go on?', command: 'ls' }],
    ['constructor', { command: 'ls' }],
  ] as const)
    expect(readRequest(tool, input)).toMatchObject({ whole: false, text: JSON.stringify(input) });
  expect([null, undefined, 'ls', ['ls']].map((x) => readRequest('Bash', x).whole)).toEqual([false, false, false, false]);
  expect(readRequest('go_on', { question: 'Let them go on?', more: ['The last one'] })).toMatchObject({ whole: true, text: 'Let them go on?' });
});
