import { expect, it } from 'vitest';
import { mayTakeKeys, readable } from './Screen';

const el = (is: string) => ({ matches: (s: string) => s.split(', ').includes(is) }) as unknown as Element;

it('a CLI that starts takes the keys only while the user is still where the chat was opened, and types nowhere', () => {
  const [row, field, body] = [el('div'), el('input'), el('body')];
  expect([mayTakeKeys(row, row), mayTakeKeys(body, row), mayTakeKeys(el('section.cp *'), row)]).toEqual([true, true, true]);
  expect([mayTakeKeys(field, row), mayTakeKeys(field, field), mayTakeKeys(el('div'), row)]).toEqual([false, false, false]);
});

it("the signs of the user's own terminal get smaller until its columns fit, but stay readable", () => {
  const at = (size: number, columns: number, place: number) => readable(size, columns, size * 0.6, place);
  expect([at(12, 80, 612), at(12, 120, 1000)]).toEqual([12, 12]); // all of it has room
  expect(at(12, 256, 1650)).toBe(10.5);
  expect([at(12, 256, 612), at(14, 256, 612)]).toEqual([9, 11]); // the rest by scrolling; he made them larger
  expect(at(8, 256, 612)).toBe(8); // his own word
});
