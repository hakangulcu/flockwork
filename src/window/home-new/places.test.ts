// The rules that keep Home still, each with the clock given in.
import { describe, expect, it } from 'vitest';
import type { Piece, Waiting } from './brought';
import { heldRows, holds, lanesOf, nextSpot, rowsOf, type Lanes, type ResultRow } from './places';

const HOUR = 3_600_000;
const T = Date.parse('2026-12-29T08:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();

describe('the lanes', () => {
  // "r1" is a request of chat "a" where it is said as "a:r1".
  const asks = (...keys: string[]) => keys.map((key) => ({ p: { key: key.split(':')[0] } as Piece, w: { key, chat: key.split(':')[0] } as Waiting }));
  const show = (x: Lanes) => x.all.map((l) => (l.over === null ? l.key : `(${l.key})`));
  // He comes, and then one thing after the other happens.
  const day = (first: string[]) => {
    let now = lanesOf(null, asks(...first), { at: 0, held: false, left: 0 });
    return (s: number, keys: string[], { held = false, left = 0 } = {}) => {
      now = lanesOf(now, asks(...keys), { at: s * 1000, held, left: left * 1000 });
      return show(now);
    };
  };

  it('a lane that asks keeps its place when another chat asks, also one that comes first in turn, and when one above it is answered', () => {
    const then = day(['a:1', 'b:1']);
    expect(then(1, ['c:1', 'a:1', 'b:1'])).toEqual(['a:1', 'b:1', 'c:1']);
    expect(then(2, ['c:1', 'b:1'])).toEqual(['(a:1)', 'b:1', 'c:1']);
    expect(then(9999, ['c:1', 'b:1'])).toEqual(['(a:1)', 'b:1', 'c:1']); // as long as one below it asks
    expect(then(10_000, ['b:1'])).toEqual(['(a:1)', 'b:1', '(c:1)']);
  });

  it('one that he answered goes ten seconds after he left the column, and not while he points at it', () => {
    const then = day(['a:1']);
    expect(then(5, [], { held: true })).toEqual(['(a:1)']);
    expect(then(60, [], { held: true })).toEqual(['(a:1)']);
    expect(then(69, [], { left: 60 })).toEqual(['(a:1)']);
    expect(then(70, [], { left: 60 })).toEqual([]);
  });

  it('one that asks while he points at the column waits until he leaves it, at most ten seconds', () => {
    const [stays, leaves] = [day(['a:1']), day(['a:1'])];
    const on = { held: true };
    expect(stays(1, ['a:1', 'b:1'], on)).toEqual(['a:1']);
    expect(stays(10, ['a:1', 'b:1'], on)).toEqual(['a:1']);
    expect(stays(11, ['a:1', 'b:1'], on)).toEqual(['a:1', 'b:1']);
    expect(leaves(1, ['a:1', 'b:1'], on)).toEqual(['a:1']);
    expect(leaves(2, ['a:1', 'b:1'], { left: 2 })).toEqual(['a:1', 'b:1']);
  });

  it('one that asks while he points at the rows below the lanes waits as long as he looks there', () => {
    const was = lanesOf(null, asks('a:1'), { at: 0, held: false, left: 0 });
    const then = (at: number, rowsUntil?: number) => lanesOf(was, asks('a:1', 'b:1'), { at, held: true, left: 0, rowsUntil });
    expect([show(then(30_000, 61_000)), then(30_000, 61_000).next, show(then(61_000, 61_000))]).toEqual([['a:1'], 61_000, ['a:1', 'b:1']]);
  });

  it('the next request of the same chat stands where he answered the last one, unless one below it asks', () => {
    const [alone, above] = [day(['b:1', 'a:1']), day(['a:1', 'b:1'])];
    expect(alone(1, ['b:1', 'a:2'], { held: true })).toEqual(['b:1', 'a:2']);
    expect(above(1, ['a:2', 'b:1'])).toEqual(['(a:1)', 'b:1', 'a:2']);
  });

  it('says when it has to be asked again though nothing happens', () => {
    const all = lanesOf(null, asks('a:1'), { at: 0, held: false, left: 0 });
    const over = lanesOf(all, [], { at: 3000, held: false, left: 0 });
    expect([all.next, over.next]).toEqual([null, 13_000]);
    expect(lanesOf(all, asks('a:1', 'b:1'), { at: 3000, held: true, left: 0 }).next).toBe(13_000);
  });

  it('stands still while what is above it gets lower and higher: free room first, then the page, and that comes back first', () => {
    let now = { down: 0, up: 0 };
    const above = (by: number, scrolled = now.up) => (now = holds(now, now.down - by, scrolled)); // by: so much lower the lane would stand
    expect(above(-20)).toEqual({ down: 20, up: 0 });
    expect(above(20)).toEqual({ down: 0, up: 0 });
    expect(above(23)).toEqual({ down: 0, up: 23 });
    expect(above(-23)).toEqual({ down: 0, up: 0 });
    // He has scrolled up himself: the page has nothing to give back.
    above(23);
    expect(above(-23, 0)).toEqual({ down: 23, up: 23 });
  });
});

it('while he points at the questions none changes its place: one that is over keeps it and has nothing to press, and a new one waits', () => {
  const list = (...keys: string[]) => keys.map((key) => ({ key }));
  const show = (x: ReturnType<typeof heldRows>) => x.map((r) => (r.gone ? `(${r.row.key})` : r.row.key)).join(' ');
  expect(show(heldRows(list('c', 'b', 'a'), list('d', 'c', 'a'), true))).toBe('c (b) a');
  expect(show(heldRows(list('c', 'b', 'a'), list('d', 'c', 'a'), false))).toBe('d c a');
});

it('a new result comes in on top, but not while he points at the list; what stands there keeps its place', () => {
  const list = (...keys: string[]) => keys.map((key) => ({ key }) as ResultRow);
  const show = (x: { rows: ResultRow[]; more: number }) => [x.rows.map((r) => r.key).join(''), x.more];
  const was = list('b', 'a');
  expect(show(rowsOf(was, list('c', 'a', 'b'), true))).toEqual(['ba', 1]);
  expect(show(rowsOf(was, list('c', 'a', 'b'), false))).toEqual(['cba', 0]);
});

it('the arrows go up and down in a column, and to the row at the same height in the next one', () => {
  // Two columns of three rows, the right one with higher rows. The second one at the left is a job, further in than its chat.
  const all = [...[0, 100, 200].map((y) => ({ x: y === 100 ? 339 : 300, y, h: 90 })), ...[0, 150, 300].map((y) => ({ x: 1000, y, h: 140 }))];
  const go = (from: number, key: 'Up' | 'Down' | 'Left' | 'Right') => nextSpot(all, from, `Arrow${key}`);
  expect([go(0, 'Down'), go(1, 'Up'), go(2, 'Down'), go(0, 'Up')]).toEqual([1, 0, null, null]);
  expect([go(0, 'Right'), go(1, 'Right'), go(2, 'Right'), go(4, 'Left'), go(3, 'Right')]).toEqual([3, 3, 4, 1, null]);
});
