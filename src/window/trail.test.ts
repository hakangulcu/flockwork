import { expect, it } from 'vitest';
import type { TrailStep } from '../shared/protocol';
import { opensAt, trailLines } from './trail';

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
  // The one the user came for is unfolded down to it.
  expect(opensAt({ ...trail, at: 'failed' })(steps[1]!)).toBe(true);
});
