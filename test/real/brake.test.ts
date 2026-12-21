// The brake of the real test (npm run real-test), which spends the limits of real accounts. The run itself is not in this suite.
import { expect, it } from 'vitest';
import type { AccountLimits } from '../../src/shared/protocol.js';
import { Brake, BrakeHit } from './brake.js';

it('gives an order once, and none past the turns or the share of a limit', () => {
  let turns = 0;
  let used = 40;
  const limits = (): AccountLimits => ({ accountId: 'a', fiveHour: { usedPct: used, resetsAt: null }, weekly: null, updatedAt: '' });
  const start = () => new Brake({ turns: 5, points: 5 }, { turns: () => turns, limits }, new Map([['a', 'Claude']]));

  const byTurns = start();
  byTurns.take({ id: 'S1', turns: 3 });
  expect(() => byTurns.take({ id: 'S1', turns: 1 })).toThrow('went out already');
  expect(() => byTurns.take({ id: 'S2', turns: 3 })).toThrow(BrakeHit); // three are promised, whether they ran or not
  byTurns.take({ id: 'S3', turns: 2 });
  expect(byTurns.over()).toBeNull();
  turns = 6; // the chats took more than they should
  expect(byTurns.over()).toContain('6 turns');

  turns = 0;
  const byShare = start();
  used = 2; // the limit was reset: it counts from here
  expect(byShare.over()).toBeNull();
  used = 6.9;
  expect(byShare.over()).toBeNull();
  used = 7;
  expect(() => byShare.take({ id: 'S1', turns: 1 })).toThrow('Claude used 5 points of its 5-hour limit');
});
