import { expect, it } from 'vitest';
import type { TrailStep } from '../shared/protocol';
import { courseOf, foldsAfter, opensAt, trailLines, workText } from './trail';

const step = (id: string, parentId: string | null, x: Partial<TrailStep> = {}): TrailStep => ({ id, parentId, kind: 'command', chatId: 'c', by: 'c', text: id, state: 'done', at: '', ms: null, ...x });

it('lists the steps that a filter finds with everybody above them, else what is unfolded, and marks the lowest that works', () => {
  const steps = [
    step('root', null, { kind: 'order', state: 'working' }),
    step('done', 'root', { kind: 'ask' }),
    step('failed', 'done', { state: 'failed', tags: ['problem'] }),
    step('busy', 'root', { kind: 'agent', state: 'working' }),
    step('running', 'busy', { state: 'working' }),
    ...Array.from({ length: 100 }, (_, i) => step(`more${i}`, 'done')),
  ];
  const trail = { steps, at: 'root', live: true, notes: [] };
  const open = new Map(steps.map((s) => [s.id, opensAt(trail)(s)]));
  const drawn = (...x: Parameters<typeof trailLines>) => trailLines(...x).map((l) => `${'  '.repeat(l.depth)}${l.step.id}${l.now ? ' *' : ''}`);
  expect(drawn(trail, 'all', open)).toEqual(['root', '  done', '  busy', '    running *']);
  expect(drawn(trail, 'problem', open)).toEqual(['root *', '  done', '    failed']);
  // Many commands in a row are one line. What failed, a commit, what the user ran and the chosen one stay in sight.
  const run = [...Array.from({ length: 6 }, (_, i) => step(`c${i}`, 'root')), step('bad', 'root', { state: 'failed' }), step('push', 'root', { kind: 'commit' }), step('mine', 'root', { by: 'user' }), step('c6', 'root')];
  const long = { ...trail, steps: [steps[0]!, ...run] };
  expect(drawn(long, 'all', new Map([['root', true]]), 'c2')).toEqual(['root *', '  g:c0', '    c2', '    bad', '    push', '  mine', '  c6']);
  expect(trailLines(long, 'all', new Map([['root', true]]))[1]!.step.text).toBe('Ran 8 commands, 1 failed');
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
  const course = courseOf({ steps, at: 'mine', live: false, notes: [] });
  expect(course.map((l) => (l.work.length ? workText(l.work) : l.step.id))).toEqual(['mine', '2 files read, 1 file changed, 3 commands run', 'agent', 'bad', '1 command run', 'push']);
});
