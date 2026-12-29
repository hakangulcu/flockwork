import { expect, it } from 'vitest';
import { WAITS_FOR_USER } from '../shared/describe';
import type { Chat, TrailStep, TrailSummary, TranscriptEvent } from '../shared/protocol';
import type { Model } from './model';
import { buildRows, type ToolCall } from './rows';
import { checkRows, courseOf, didOf, foldsAfter, foundBy, headOf, opensAt, sumLines, trailLines, unsure, verbOf, whyFailed, wordOf, workText } from './trail';

const step = (id: string, parentId: string | null, x: Partial<TrailStep> = {}): TrailStep => ({ id, parentId, kind: 'command', chatId: 'c', by: 'c', text: id, state: 'done', at: '', ms: null, ...x });
const summary: TrailSummary = { checks: [], files: [], changed: { files: 0, added: 0, removed: 0 }, problems: [], counts: { open: 0, maybe: 0, settled: 0 }, decisions: [] };

it('lists the steps that a filter finds with everybody above them, else what is unfolded, and marks the lowest that works', () => {
  const steps = [
    step('root', null, { kind: 'order', state: 'working' }),
    step('done', 'root', { kind: 'ask' }),
    step('failed', 'done', { state: 'failed', tags: ['problem'] }),
    step('busy', 'root', { kind: 'agent', state: 'working' }),
    step('running', 'busy', { state: 'working' }),
    ...Array.from({ length: 100 }, (_, i) => step(`more${i}`, 'done')),
  ];
  const trail = { steps, at: 'root', live: true, notes: [], summary: { ...summary, problems: [{ kind: 'command' as const, text: 'failed', chatId: 'c', at: '', step: 'failed' }] } };
  const open = new Map(steps.map((s) => [s.id, opensAt(trail)(s)]));
  const drawn = (...x: Parameters<typeof trailLines>) => trailLines(...x).map((l) => `${'  '.repeat(l.depth)}${l.step.id}${l.now ? ' *' : ''}`);
  expect(drawn(trail, 'all', open)).toEqual(['root', '  done', '  busy', '    running *']);
  expect(drawn(trail, 'problem', open)).toEqual(['root *', '  done', '    failed']);
  // A filter finds what the top of the page lists, and has its number: a No is a decision, and a cut that the chat got over is a problem.
  const [no, cut, added] = [step('no', 'root', { kind: 'refused', state: 'failed', tags: ['decision', 'problem'] }), step('cut', 'root', { kind: 'note', tags: ['problem'] }), step('added', 'root', { kind: 'said', by: 'user', tags: ['decision'] })];
  const of = { chatId: 'c', at: '', text: '' };
  const judged = { ...trail, steps: [steps[0]!, no, cut, added], summary: { ...summary, problems: [{ ...of, kind: 'note' as const, settled: true as const, step: 'cut' }], counts: { open: 0, maybe: 0, settled: 1 }, decisions: [{ ...of, kind: 'refused' as const, step: 'no' }] } };
  expect((['decision', 'problem', 'change'] as const).map((f) => [foundBy(judged, f), drawn(judged, f, open)])).toEqual([[1, ['root *', '  no']], [1, ['root *', '  cut']], [0, []]]);
  // Many commands in a row are one line. What failed or did not finish, a commit, what the user ran and the chosen one stay in sight.
  const run = [...Array.from({ length: 6 }, (_, i) => step(`c${i}`, 'root', i === 5 ? { state: 'stopped' } : {})), step('bad', 'root', { state: 'failed' }), step('push', 'root', { kind: 'commit' }), step('mine', 'root', { by: 'user' }), step('c6', 'root')];
  const long = { ...trail, steps: [steps[0]!, ...run] };
  expect(drawn(long, 'all', new Map([['root', true]]), 'c2')).toEqual(['root *', '  g:c0', '    c2', '    c5', '    bad', '    push', '  mine', '  c6']);
  expect(trailLines(long, 'all', new Map([['root', true]]))[1]!.step.text).toBe('Ran 7 commands, 1 failed, 1 did not finish');
  expect(drawn(long, 'all', new Map([['root', true], ['g:c0', true]]))).toHaveLength(12);
  // What the user unfolded stays so when the trail is read again, also such a line, which is no step.
  const kept = foldsAfter(new Map([['g:c0', true], ['done', true], ['busy', false]]), [...steps, step('new', 'root', { state: 'working' })], () => false);
  expect(['g:c0', 'done', 'busy', 'new'].map((id) => kept.get(id))).toEqual([true, true, false, false]);
  // The one the user came for is unfolded down to it.
  expect(opensAt({ ...trail, at: 'failed' })(steps[1]!)).toBe(true);
});

it('tells the course of one chat by time: its work between two other things is one line, what failed and commits stand alone', () => {
  const at = (n: number) => ({ at: `2026-12-17T10:0${n}:00Z` });
  const steps = [
    step('root', null, { kind: 'order' }),
    step('mine', 'root', { kind: 'ask', ...at(0) }),
    step('edit', 'mine', { kind: 'file', ...at(2) }),
    step('test', 'mine', { count: 3, ...at(3) }),
    step('agent', 'mine', { kind: 'agent', ...at(4) }),
    step('its', 'agent', at(5)),
    step('bad', 'mine', { tags: ['problem'], ...at(6) }),
    step('build', 'mine', at(7)),
    step('push', 'mine', { kind: 'commit', ...at(8) }),
    step('reads', 'mine', { kind: 'reads', text: '2 files read', ...at(1) }), // the tree has it last
    step('other', 'root', { kind: 'ask', ...at(9) }),
  ];
  const course = courseOf({ steps, at: 'mine', live: false, notes: [], summary });
  expect(course.map((l) => (l.work.length ? workText(l.work) : l.step.id))).toEqual(['mine', '2 files read, 1 file changed, 3 commands run', 'agent', 'bad', '1 command run', 'push']);
});

it('says in two to four lines whether the tests passed, what changed, what is open and what the user decided', () => {
  const of = { chatId: 'c', at: '2026-12-17T10:00:00Z', step: 's' };
  const check = { ...of, by: 'c', name: '', text: 'npm run typecheck && npm test', after: { files: 1, commands: 0 } };
  const full: TrailSummary = {
    ...summary,
    checks: [{ ...check, kind: 'build', end: 'failed', step: 'b' }, { ...check, kind: 'test', end: 'passed' }, { ...check, kind: 'types', end: 'passed' }, { ...check, kind: 'test', name: 'src/a.test.ts', end: 'failed', covered: 'npm test' }],
    files: [{ path: '/tmp/x', added: 9, removed: 9, step: 'x', away: true }, { path: 'a.ts', added: 4, removed: 1, step: 'a' }, { path: 'b.ts', added: 1, removed: 0, step: 'b' }],
    changed: { files: 2, added: 5, removed: 1 },
    problems: [{ ...of, kind: 'command', text: 'make', step: 'open' }, { ...of, kind: 'command', text: 'lint', settled: true }],
    counts: { open: 1, maybe: 0, settled: 1 },
    decisions: [{ ...of, kind: 'question', text: 'Which?', answer: 'This' }, { ...of, kind: 'allowed', text: 'ls' }, { ...of, kind: 'refused', text: 'git push', step: 'no' }],
  };
  expect(checkRows(full).map((c) => c.words)).toEqual(['Build failed', 'Tests and types passed', 'src/a.test.ts failed']);
  expect(sumLines(full).map((l) => `${l.text} > ${l.step}`)).toEqual(['Tests passed, 1 file changed after it > s', '2 files changed, +5 −1 > a', '1 problem is open > open', 'You answered 1 question and refused 1 command > no']);
  expect(sumLines(summary).map((l) => l.text)).toEqual(['No test run was seen', 'No file was changed with an edit tool']);
  expect(sumLines({ ...full, counts: { open: 0, maybe: 0, settled: 1 }, decisions: [{ ...of, kind: 'waiting', text: 'Which?' }] }).slice(2).map((l) => l.text)).toEqual(['1 problem, settled', 'It waits for your answer']);
  // What was not read can hold a test or a problem all the same.
  expect(sumLines({ ...summary, partial: true }).map((l) => l.text)).toEqual(['No test run was seen, but not all of the work was read', 'No file was changed with an edit tool', 'Not all of the work was read']);
});

it('has one word for how a step stands, the one of the other pages, and for a call without a result of a chat that asks only that', () => {
  const chats = new Map<string, Partial<Chat>>([
    ['there', { state: 'working', found: 'terminal', step: { text: WAITS_FOR_USER, since: '' } }],
    ['asks', { state: 'needs_permission' }],
    ['lead', { state: 'waiting_for_chat' }],
    ['full', { state: 'account_limit' }],
    ['busy', { state: 'working', name: 'Keeper' }],
  ]);
  const model = { named: (id: string) => chats.get(id), label: () => 'Waits for Keeper' } as unknown as Model;
  const order = (chatId: string, x: Partial<TrailStep> = {}) => step(chatId, null, { kind: 'order', chatId, state: 'waiting', ...x });
  const words = (...steps: TrailStep[]) => steps.map((s) => wordOf(model, s));
  expect(words(order('there'), order('asks'), order('lead'), order('full'), order('busy', { kind: 'ask' }))).toEqual([['Asks you', 'waiting'], ['Asks you', 'waiting'], ['Waits for Keeper', 'blocked'], ['Used up', 'limit'], ['Waits for Keeper', 'blocked']]);
  expect(words(order('busy', { state: 'working' }), order('busy', { state: 'done' }), order('busy', { state: 'failed' })).map(([word]) => word)).toEqual(['At work', 'Finished', 'Failed']);
  // His No is no failure: the same words as beside the command at the right.
  const no = (x: Partial<TrailStep>) => { const s = step('no', 'there', { state: 'failed', ...x }); return [verbOf(s), ...wordOf(model, s)]; };
  // Nor is a question that nobody answered.
  const silent = step('x', 'there', { kind: 'permission', state: 'stopped', notes: ['Not answered.'] });
  expect([verbOf(silent), wordOf(model, silent)]).toEqual(['did not run', ['Not answered', 'paused']]);
  // A call that was cut reads as at the right.
  const halted = step('make', 'there', { state: 'stopped' });
  expect([verbOf(halted), wordOf(model, halted), workText([step('c0', 'there'), halted])]).toEqual(['did not finish', ['Did not finish', 'paused'], '1 command run, 1 step did not finish']);
  expect([no({ kind: 'refused', by: 'user' }), no({ kind: 'permission' })]).toEqual(Array(2).fill(['did not run', 'You refused it', 'paused']));
  expect(no({ kind: 'refused' })).toEqual(['not allowed', 'Failed', 'crashed']); // by the app
  const cut = (...notes: string[]) => wordOf(model, order('busy', { state: 'stopped', notes }))[0];
  expect([cut('It was stopped before it was done.'), cut('It was interrupted.'), cut('The app quit before it was done.'), cut('The app did not see it end.')]).toEqual(['Stopped', 'Stopped', 'Cut off', 'Not finished']);
  // One that ended and said what it needs: its answer stays, and it asks.
  const needs = [{ kind: 'waiting' as const, text: 'Sign in', chatId: 'busy', at: '', step: 'busy' }];
  expect(wordOf(model, order('busy', { state: 'done' }), needs)).toEqual(['Asks you', 'waiting']);
  expect(headOf(model, [order('busy', { state: 'done' }), order('there', { state: 'working' })], true, needs).chatId).toBe('busy');
  // Of a task the one that asks him goes before those at work.
  const task = [order('busy', { state: 'done' }), order('asks'), order('busy', { state: 'working' })];
  expect([headOf(model, task, true).chatId, headOf(model, [task[0]!, task[2]!, order('lead')], true).state, headOf(model, task, false)]).toEqual(['asks', 'working', task[2]]);

  const open = step('c1', 'there', { state: 'waiting' });
  expect([wordOf(model, open)[0], verbOf(open), verbOf({ ...open, kind: 'file' })]).toEqual(['No result yet', 'no result yet', 'no result yet']);
  expect(workText([step('c0', 'there'), open])).toBe('1 command run, 1 step without a result yet');
  const run = trailLines({ steps: [order('there'), ...Array.from({ length: 7 }, (_, i) => step(`d${i}`, 'there', i === 6 ? { state: 'waiting' } : {}))], at: 'there', live: true, notes: [], summary }, 'all', new Map([['there', true]]));
  expect(run.slice(1).map((l) => l.step.text)).toEqual(['Ran 6 commands, 1 without a result yet', 'd6']);
  const calls = (['ok', 'running'] as const).map((status) => ({ key: status, name: 'Bash', input: { command: 'make' }, status, diffs: [] }) as unknown as ToolCall);
  const did = (steps: TrailStep[]) => { const d = didOf(calls, unsure(steps, steps[0]!)); return [d.commands.length, d.open.length]; };
  // What he refused, or a rule did, and what he cancelled in agy's terminal: none of these is told as run.
  const call = (name: string, result: string, x: object = {}): ToolCall => ({ key: result, name, input: { command: 'make', file_path: 'a.ts' }, status: 'failed', result, diffs: [], children: [], ...x }) as unknown as ToolCall;
  const denied = [call('Bash', "The user doesn't want to proceed with this tool use. The tool use was rejected."), call('Bash', 'x', { asked: 'no' }), call('run_command', 'permission check failed for make: user denied permission'), call('Edit', 'The user refused this in Flockwork.'), call('Bash', 'Permission to use Bash with command make has been denied.'), call('run_command', 'permission check failed for command "make": Permission prompt for action \'command\' on target \'make\' timed out waiting for user response after 60s; the user did not respond')];
  const ran = call('Bash', 'make: *** Error 1');
  const [canceled] = buildRows([{ type: 'tool_call', callId: 'x', name: 'run_command', input: { CommandLine: 'make' }, subagentOf: null }, { type: 'tool_result', callId: 'x', ok: false, text: 'Step was canceled' }].map((item, i) => ({ chatId: 'c', seq: i + 1, at: '2026-12-17T10:00:00Z', item }) as TranscriptEvent)).flatMap((r) => (r.kind === 'tool' ? [r.tool] : []));
  const { never, broke, commands, files } = didOf([...denied, canceled!, ran]);
  expect([never, broke, commands, files]).toEqual([denied, [canceled], [ran], []]);
  expect([...denied, ran].map(whyFailed)).toEqual([...Array(4).fill('You refused it'), 'Permission to use Bash with command make has been denied.', 'Not answered', expect.stringMatching(/^Failed: /)]);
  expect([did([order('there'), open]), did([open]), did([order('busy', { state: 'working' }), step('c1', 'busy', { state: 'working' })])]).toEqual([[1, 1], [1, 1], [2, 0]]);
});
