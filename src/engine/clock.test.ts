import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { every } from './clock.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('runs every look as often as it asks to, all that is due in one wakeup, and has no timer when nobody asks for a look', async () => {
  const wakeups = new Set<number>();
  const ends: (() => void)[] = [];
  const ran: number[] = [];
  const chat = async (n: number, ms: number) => {
    await vi.advanceTimersByTimeAsync(37); // each chat was opened at another moment
    ran[n] = 0;
    ends.push(every(ms, () => (ran[n]!++, wakeups.add(performance.now()))));
  };
  for (const [n, ms] of [500, 500, 250, 1_000, 2_000].entries()) await chat(n, ms);
  expect(vi.getTimerCount()).toBe(1);
  ran.fill(0);
  wakeups.clear();
  await vi.advanceTimersByTimeAsync(10_000);
  expect([ran, wakeups.size]).toEqual([[20, 20, 40, 10, 5], 40]);
  for (const end of ends) end();
  expect(vi.getTimerCount()).toBe(0);
});

it('a look that throws stops no other one, nor its own next time, and a look that another one ended does not run any more', async () => {
  const ran: string[] = [];
  const threw: unknown[] = [];
  const listeners = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', (err) => threw.push(err.message));
  const ends = [
    every(500, () => {
      ran.push('bad');
      throw new Error('broken');
    }),
    every(500, () => (ran.push('ends the next'), ends[2]!())),
    every(500, () => ran.push('ended')),
    every(500, () => ran.push('good')),
  ];
  await vi.advanceTimersByTimeAsync(1_000);
  for (const end of ends) end();
  process.removeAllListeners('uncaughtException');
  for (const l of listeners) process.on('uncaughtException', l);
  expect(ran).toEqual(['bad', 'ends the next', 'good', 'bad', 'ends the next', 'good']);
  expect(threw).toEqual(['broken', 'broken']);
});
