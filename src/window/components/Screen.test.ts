import { expect, it } from 'vitest';
import { mayTakeKeys } from './Screen';

const el = (is: string) => ({ matches: (s: string) => s.split(', ').includes(is) }) as unknown as Element;

it('a CLI that starts takes the keys only while the user is still where the chat was opened, and types nowhere', () => {
  const [row, field, body] = [el('div'), el('input'), el('body')];
  expect([mayTakeKeys(row, row), mayTakeKeys(body, row), mayTakeKeys(el('section.cp *'), row)]).toEqual([true, true, true]);
  expect([mayTakeKeys(field, row), mayTakeKeys(field, field), mayTakeKeys(el('div'), row)]).toEqual([false, false, false]);
});
