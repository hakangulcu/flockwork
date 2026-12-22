// Made-up curves: what the app would have said of a limit at each reading.
import { describe, expect, it } from 'vitest';
import { follow, forecast, type Track } from './pace.js';

const MIN = 60_000;
const HOUR = 60;
const START = Date.UTC(2026, 11, 22, 10);
const iso = (min: number) => new Date(START + min * MIN).toISOString();

interface Said {
  at: number; // minutes since the start, as all times here
  full: number | null;
}
interface Curve {
  rate(min: number): number; // points an hour
  until: number;
  resets?: number;
  every?: number;
  window?: 'fiveHour' | 'weekly';
  // What chats report beside the readings that the app asks for: [used, when it resets].
  chats?(min: number, used: number): [number, number][];
}

function live({ rate, until, resets = 5 * HOUR, every = 5, window = 'fiveHour', chats = () => [] }: Curve): Said[] {
  let t: Track | null = null;
  let used = 0;
  const said: Said[] = [];
  const read = (pct: number, reset: number, min: number, asked: boolean) => {
    t = follow(t, window, { usedPct: Math.round(pct), resetsAt: iso(reset) }, START + min * MIN, asked);
    const f = t && forecast(t, window, null, START + min * MIN);
    if (t) t.said = f;
    said.push({ at: min, full: f && (Date.parse(f.fullAt) - START) / MIN });
  };
  for (let min = 0; min <= until; min++) {
    if (min > 0) used = Math.min(100, used + rate(min) / 60);
    if (min % every === 0) read(used, resets, min, true);
    for (const [pct, reset] of chats(min, used)) read(pct, reset, min, false);
  }
  return said;
}
const switches = (said: Said[]) => said.filter((s, i) => !!s.full !== !!said[i - 1]?.full).length;
const first = (said: Said[]) => said.find((s) => s.full !== null);
const at = (said: Said[], min: number) => said.findLast((s) => s.at <= min)!.full;

describe('a five-hour limit', () => {
  it('at a steady pace: silent at first, then the right time, once and without wavering', () => {
    const said = live({ rate: () => 30, until: 195 }); // full after 200 minutes
    expect(at(said, 10)).toBeNull();
    expect(first(said)!.at).toBeLessThanOrEqual(60);
    expect(switches(said)).toBe(1);
    for (const s of said.filter((x) => x.full)) expect(Math.abs(s.full! - 200)).toBeLessThanOrEqual(10);
  });

  it('that resets before it is full: nothing', () => {
    expect(first(live({ rate: () => 18, until: 299 }))).toBeUndefined();
    expect(first(live({ rate: () => 19.5, until: 299 }))).toBeUndefined(); // 97% at the reset
  });

  it('a pace that goes up and down a little around the edge does not switch it on and off', () => {
    const said = live({ rate: (m) => (m % 40 < 20 ? 27 : 23), until: 235 }); // 25 an hour: full after 240 minutes
    expect(switches(said)).toBe(1);
  });

  it('in bursts: it stays while they go on', () => {
    const said = live({ rate: (m) => (m % 20 < 10 ? 60 : 0), until: 195 });
    expect(switches(said)).toBe(1);
    expect(Math.abs(at(said, 180)! - 200)).toBeLessThanOrEqual(20);
  });

  it('idle for an hour: it goes, and comes back with the work', () => {
    const said = live({ rate: (m) => (m < 60 ? 40 : m < 120 ? 0 : 40), until: 200 }); // full after 210 minutes
    expect(at(said, 55)).not.toBeNull();
    expect(at(said, 120)).toBeNull();
    expect(Math.abs(at(said, 200)! - 210)).toBeLessThanOrEqual(10);
    expect(switches(said)).toBe(3);
  });

  it('one jump is a level, not a pace', () => {
    expect(first(live({ rate: (m) => (m === 90 ? 40 * 60 : 3), until: 200 }))).toBeUndefined(); // another machine used 40 points
    const said = live({ rate: (m) => (m === 90 ? 20 * 60 : 24), until: 195 }); // 44 used at 60, 24 an hour, 20 more at once: full after 200
    expect(Math.abs(at(said, 100)! - 200)).toBeLessThanOrEqual(10);
  });
});

it('a reset starts anew: nothing of the pace before it counts', () => {
  let t: Track | null = null;
  for (let min = 0; min <= 60; min += 5) t = follow(t, 'fiveHour', { usedPct: 30 + min / 2, resetsAt: iso(65) }, START + min * MIN, true);
  t!.told = true;
  for (let min = 70; min <= 80; min += 5) t = follow(t, 'fiveHour', { usedPct: min - 70, resetsAt: iso(370) }, START + min * MIN, true);
  expect(t).toMatchObject({ told: false, seen: [{ used: 0 }, { used: 5 }, { used: 10 }] });
  expect(forecast(t!, 'fiveHour', null, START + 80 * MIN)).toBeNull();
  // No window runs any more.
  expect(follow(t, 'fiveHour', { usedPct: 0, resetsAt: null }, START + 85 * MIN, true)).toBeNull();
});

it('several chats at once, some of which report what they heard long ago: it says the same as without them', () => {
  const alone = live({ rate: () => 30, until: 195 });
  const many = live({ rate: () => 30, until: 195, chats: (m, used) => [[used, 300], [Math.max(0, used - 12), 300], ...(m > 30 ? [[95, 20] as [number, number]] : [])] });
  expect(switches(many)).toBe(1);
  for (const min of [70, 120, 180]) expect(Math.abs(at(many, min)! - at(alone, min)!)).toBeLessThanOrEqual(10);
});

it('a limit given back early: a reading that goes down ends it, at once when the app asked, else once it stays down', () => {
  const steady = (): Track => {
    let t: Track | null = null;
    for (let min = 0; min <= 100; min += 5) {
      t = follow(t, 'fiveHour', { usedPct: min / 2, resetsAt: iso(300) }, START + min * MIN, true)!;
      t.said = forecast(t, 'fiveHour', null, START + min * MIN);
    }
    return t!;
  };
  const down = { usedPct: 3, resetsAt: iso(300) };
  const now = START + 101 * MIN;
  expect(steady().said).not.toBeNull();
  expect(forecast(follow(steady(), 'fiveHour', down, now, true)!, 'fiveHour', null, now)).toBeNull();
  const heard = follow(steady(), 'fiveHour', down, now, false)!;
  expect(forecast(heard, 'fiveHour', null, now)).not.toBeNull();
  expect(follow(heard, 'fiveHour', down, now + 11 * MIN, false)!.seen).toEqual([{ at: now + 11 * MIN, used: 3 }]);
});

it('readings that are too old say nothing', () => {
  let t: Track | null = null;
  for (let min = 0; min <= 100; min += 5) t = follow(t, 'fiveHour', { usedPct: min / 2, resetsAt: iso(300) }, START + min * MIN, true);
  const said = forecast(t!, 'fiveHour', null, START + 100 * MIN)!;
  expect(said.goodUntil).toBe(iso(120));
  expect(forecast(t!, 'fiveHour', null, START + 121 * MIN)).toBeNull();
});

describe('a week', () => {
  const week = { window: 'weekly' as const, resets: 7 * 24 * HOUR };
  it('worked ten hours a day: the nights count, so it does not say tomorrow for what lasts five days', () => {
    const said = live({ ...week, rate: (m) => (m % (24 * HOUR) < 10 * HOUR ? 2 : 0), until: 119 * HOUR }); // full after 106 hours
    expect(first(said)!.at).toBeGreaterThan(10 * HOUR);
    for (const s of said.filter((x) => x.full && x.at < 48 * HOUR)) expect(s.full!).toBeGreaterThan(80 * HOUR);
  });
  it('burnt in one afternoon: it says so within three hours', () => {
    const said = live({ ...week, rate: () => 12, until: 8 * HOUR }); // full after 500 minutes
    expect(first(said)!.at).toBeLessThanOrEqual(3 * HOUR);
    expect(Math.abs(first(said)!.full! - 500)).toBeLessThanOrEqual(30);
  });
});
