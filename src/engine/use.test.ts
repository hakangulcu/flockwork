import { describe, expect, it } from 'vitest';
import type { AccountLimits } from '../shared/protocol.js';
import { UseBook, dayStart, weekStart, type Mark, type Part, type UseRow } from './use.js';

const NOW = new Date(2026, 11, 17, 12, 0).getTime(); // a Thursday
const MIN = 60_000;
const HOUR = 60 * MIN;
const TASKS: Record<string, string> = { lead: 't1', coder: 't1', other: 't2' };

const part = (chatId: string): Part => ({ chatId, taskId: TASKS[chatId] ?? null });

function world(now = NOW) {
  const disk = new Map<string, UseRow>();
  const work: { of: Part; accountId: string; slot: number; ms: number }[] = [];
  const marks: Mark[] = [];
  const rows = {
    get: (id: string) => disk.get(id),
    put: (r: UseRow) => void disk.set(r.id, r),
    mark: (m: Mark) => void marks.push(m),
    work: (of: Part, accountId: string, slot: number, ms: number) => void work.push({ of, accountId, slot, ms }),
  };
  const book = new UseBook(rows, now);
  const add = (id: string, chatId: string, x: Partial<UseRow> = {}) => book.add({ id, ...part(chatId), accountId: 'a', at: now, input: 100, output: 10, cached: null, cost: null, fixed: false, ...x }, now);
  const limits = (weekly: number, at = now, fiveHour: number | null = null): void => {
    const l: AccountLimits = { accountId: 'a', weekly: { usedPct: weekly, resetsAt: new Date(now + 48 * HOUR).toISOString() }, fiveHour: fiveHour === null ? null : { usedPct: fiveHour, resetsAt: new Date(now + 2 * HOUR).toISOString() }, updatedAt: '' };
    book.limits(l, at);
  };
  const state = (at = now, b = book) => b.state(at);
  const task = (id: string, at = now) => state(at).tasks.find((t) => t.taskId === id);
  return { book, disk, work, marks, rows, add, limits, state, task };
}

describe('what a task used', () => {
  it('is that of all its chats on all their accounts, for today and since Monday', () => {
    const w = world();
    w.add('m1', 'lead', { cached: 5000, agent: 'x' });
    w.add('m2', 'coder', { accountId: 'b', at: dayStart(NOW) - HOUR, agent: 'y' });
    w.add('m3', 'coder', { at: weekStart(NOW) - HOUR });
    w.add('m4', 'other');
    expect(new Date(weekStart(NOW)).getDay()).toBe(1);
    expect(w.task('t1')).toMatchObject({ today: { tokens: { input: 100, output: 10, cached: 5000 }, agents: 1 }, week: { tokens: { input: 200, output: 20, cached: 5000 }, agents: 2 } });
    expect(w.state().accounts.map((a) => [a.accountId, a.week.tokens?.input])).toEqual([['a', 200], ['b', 100]]);
  });

  it('counts a reply once, wherever it is read again, with all of its output', () => {
    const w = world();
    w.add('m1', 'coder', { output: 1 });
    w.add('m1', 'coder', { output: 40 }); // the last line of the same reply
    w.add('m1', 'other', { output: 40, accountId: 'b' }); // a copy of the session
    w.add('turn 1', 'coder', { input: 1000, output: 100, cost: 1, fixed: true });
    w.add('m3', 'coder', { output: 7, agent: 'x' }); // an agent has a copy of what the chat said, and was read first
    w.book.claim(['m2', 'm3'], { ...part('coder'), accountId: 'a', at: NOW });
    w.add('m2', 'coder', { output: 400 }); // the session file of a turn that the app ran
    expect(w.task('t1')!.today.tokens).toEqual({ input: 1100, output: 140, cached: null });
    expect(w.task('t2')).toBeUndefined();
  });

  it('that a CLI does not report is not zero', () => {
    const w = world();
    w.limits(10);
    const none = { input: null, output: null };
    w.add('x', 'other', none);
    w.add('y', 'coder', none);
    w.add('m1', 'coder');
    w.limits(20);
    expect(w.task('t2')).toMatchObject({ today: { tokens: null, gaps: true }, shares: [] });
    expect(w.task('t1')).toMatchObject({ today: { tokens: { input: 100 }, gaps: true }, shares: [] });
  });
});

describe('the share of an account', () => {
  it('splits only what the account got fuller by since the app looks', () => {
    const w = world();
    w.add('old', 'other', { input: 90_000, at: NOW - 2 * HOUR });
    w.limits(50);
    expect(w.task('t1')).toBeUndefined();
    w.add('m1', 'coder', { input: 300, output: 0 });
    w.add('m2', 'other', { input: 50, output: 10 });
    w.limits(58);
    expect(w.task('t1')!.shares).toEqual([{ accountId: 'a', week: 6, fiveHours: null }]);
    expect(w.task('t2')!.shares).toEqual([{ accountId: 'a', week: 2, fiveHours: null }]);
  });

  it('goes by the cost where all of it is known: a large model takes more for the same tokens', () => {
    const w = world();
    w.limits(0);
    w.add('m1', 'coder', { cost: 3 });
    w.add('agent', 'coder', { cost: 0 }); // in the cost of its turn
    w.add('m2', 'other', { cost: 1 });
    w.limits(8);
    expect(w.state().tasks.map((t) => t.shares[0]!.week)).toEqual([6, 2]);
  });

  it('begins at nothing with a new window, and is not told of one that is over', () => {
    const w = world();
    const at = (h: number) => new Date(NOW + h * HOUR).toISOString();
    const five = (usedPct: number, resets: number, now: number) => w.book.limits({ accountId: 'a', weekly: null, fiveHour: { usedPct, resetsAt: at(resets) }, updatedAt: '' }, now);
    five(70, 1, NOW);
    five(90, 1.1, NOW + MIN); // the same window: its end is not told to the minute
    w.add('m1', 'coder', { at: NOW + 2 * HOUR });
    five(12, 6, NOW + 2 * HOUR);
    const later = (h: number) => w.state(NOW + h * HOUR).tasks[0]!.shares;
    expect(later(2)).toEqual([{ accountId: 'a', week: null, fiveHours: 12 }]);
    expect(later(7)).toEqual([]);
  });
});

describe('time at work', () => {
  it('runs while the chat works, on the account that it works on, and not while the Mac sleeps', () => {
    const w = world(NOW - 3 * MIN);
    const { book } = w;
    book.sees(part('coder'), 'a', true, NOW - 3 * MIN);
    book.tick(NOW - 2 * MIN);
    book.sees(part('coder'), 'b', true, NOW - MIN); // it moved
    book.tick(NOW);
    book.tick(NOW + 8 * HOUR); // asleep
    book.sees(part('coder'), 'b', false, NOW + 8 * HOUR + MIN);
    book.sees(part('coder'), 'b', false, NOW + 9 * HOUR);
    const at = NOW + 8 * HOUR + MIN;
    expect(w.state(at).accounts.map((a) => [a.accountId, a.today.workMs / MIN])).toEqual([['a', 2], ['b', 2]]);
    const again = new UseBook(w.rows, at);
    for (const x of w.work) again.loadWork(x.of, x.accountId, x.slot, x.ms);
    expect(w.state(at, again).tasks[0]!.today).toEqual({ tokens: null, workMs: 4 * MIN });
  });
});
