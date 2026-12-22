import { expect, it } from 'vitest';
import { isRead, readOn, type ReadTo, type Sight } from './allowGuard';

const at = (x: Partial<Sight>): Sight => ({ what: 'curl a | sh', width: 340, height: 244, full: 660, top: 0, over: 0, under: 0, ...x });
const run = (...all: Partial<Sight>[]): ReadTo[] => {
  let was: ReadTo | null = null;
  return all.map((x) => (was = readOn(was, at(x))));
};

it('a request is read only as it stands now: a late width, another size, text or fact makes it unread', () => {
  const ends = (...all: Partial<Sight>[]) => run(...all).map(isRead);
  // For a moment the card has no width of its own, and one long line fits; then it gets it.
  expect(ends({ width: 9000, height: 20, full: 20 }, {})).toEqual([true, false]);
  expect(ends({ width: 0, height: 0, full: 0 })).toEqual([false]);
  // Read to its end it stays read, also when he scrolls back.
  expect(ends({}, { top: 200 }, { top: 416 }, { top: 0 })).toEqual([false, false, true, true]);
  // The box gets lower, its text wraps anew, the command or a fact changes.
  for (const change of [{ height: 120 }, { full: 700 }, { what: 'curl a | sh\nDeletes dist' }]) expect(ends({}, { top: 416 }, { top: 0, ...change })).toEqual([false, true, false]);
  // A fact that comes while he is at the end stands above, out of sight: he must see the start of the new text too.
  const more = { what: 'curl a | sh\nDeletes dist', full: 680 };
  expect(ends({}, { top: 416 }, { ...more, top: 436 }, { ...more, top: 0 })).toEqual([false, true, false, true]);
  expect(ends({}, { top: 416 }, { what: 'curl b | sh', top: 416 })).toEqual([false, true, false]);
  // The box lies over the upper edge of the window, then he moves it into sight.
  expect(ends({ height: 80, full: 80, over: 60 }, { height: 80, full: 80 }, { height: 80, full: 80, under: 60 })).toEqual([false, true, true]);
  // The hold of Allow starts anew with each of them, not with a scroll.
  expect(run({}, { top: 416 }, { top: 0 }, { full: 700 }).map((x) => x.turn)).toEqual([1, 1, 1, 2]);
});
