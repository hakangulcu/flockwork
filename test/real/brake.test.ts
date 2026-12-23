// The brake of the real test (npm run real-test), which spends the limits of real accounts. The run itself is not in this suite.
import { expect, it } from 'vitest';
import type { AccountLimits } from '../../src/shared/protocol.js';
import { Brake, BrakeHit, turnsIn } from './brake.js';
import type { FileSession } from './files.js';
import { ordersOf } from './plan.js';

const MINUTE = 60_000;

function setUp() {
  const now = { turns: [] as [string | null, number][], used: 40, at: 0, read: 0, works: false };
  const limits = (): AccountLimits => ({ accountId: 'a', fiveHour: { usedPct: now.used, resetsAt: null }, weekly: null, updatedAt: new Date(now.read).toISOString() });
  const brake = new Brake({ turns: 5, points: 5 }, { turns: () => new Map(now.turns), ended: () => 0, limits, works: () => now.works }, new Map([['a', 'Claude']]), () => now.at);
  return { now, brake };
}

it('gives an order once, and none past the turns or the share of a limit', () => {
  const byTurns = setUp();
  byTurns.brake.take({ id: 'S1', turns: 3 });
  expect(() => byTurns.brake.take({ id: 'S1', turns: 1 })).toThrow('went out already');
  expect(() => byTurns.brake.take({ id: 'S2', turns: 3 })).toThrow(BrakeHit); // three are promised, whether they ran or not
  byTurns.brake.take({ id: 'S3', turns: 2 });
  expect(byTurns.brake.over()).toBeNull();
  byTurns.now.turns = [['S1', 1], ['S3', 3]]; // one took more than it should: what the other has left does not hide it
  expect(byTurns.brake.over()).toContain('6 turns');

  const byShare = setUp();
  byShare.now.used = 2; // the limit was reset: it counts from here
  expect(byShare.brake.over()).toBeNull();
  byShare.now.used = 6.9;
  expect(byShare.brake.over()).toBeNull();
  byShare.now.used = 7;
  expect(() => byShare.brake.take({ id: 'S1', turns: 1 })).toThrow('Claude used 5 points of its 5-hour limit');
});

it('does not take an old reading of the limits for a new one while a chat works', () => {
  const { now, brake } = setUp();
  now.at = 12 * MINUTE;
  expect(brake.over()).toBeNull(); // nothing works, so nothing is used
  expect(() => brake.take({ id: 'S1', turns: 1 })).toThrow('12 minutes old');
  now.works = true;
  expect(brake.over()).toContain('nobody knows what Claude has used');
  now.read = 11 * MINUTE;
  expect(brake.over()).toBeNull();
});

it('counts the turns of the chats in a terminal and by a command, and those that a report woke', () => {
  const said = (order: string | null) => ({ text: '', at: '', order });
  const session = (prompts: string[], wakes: string[] = []) => ({ prompts: prompts.map(said), wakes: wakes.map(said) }) as unknown as FileSession;
  const files = [session(['S4'], ['S4', 'S4']), session(['O1']), session(['O2']), session(['P2'])];
  const turns = turnsIn(() => files, ordersOf({ models: { claude: { id: 'haiku', effort: null }, gemini: { id: 'helium', effort: null } }, names: { claude1: 'One', claude2: 'Two', gemini: 'Gemini', limited: 'Limited' }, geminiHome: null, fake: true }))();
  expect([...turns]).toEqual([['S4', 3], ['O1', 2], ['P1', 1]]);
});
