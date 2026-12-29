import { expect, it, vi } from 'vitest';
import { treeKeys } from './treeKeys';

it('goes over a row that has left, also from one that left while he was on it', () => {
  const row = (gone: boolean) => {
    const at = { focus: vi.fn(), dataset: {}, previousElementSibling: null, matches: () => false, getAttribute: (name: string) => (name === 'aria-disabled' && gone ? 'true' : null), closest: () => at };
    return at as typeof at & HTMLElement;
  };
  const rows = [row(false), row(true), row(false), row(true)];
  const nav = { querySelectorAll: () => rows } as unknown as HTMLElement;
  const press = (on: number, key: string) => {
    rows.forEach((r) => vi.mocked(r.focus).mockClear());
    treeKeys({ key, target: rows[on], preventDefault: () => {} } as unknown as React.KeyboardEvent<HTMLElement>, nav, null);
    return rows.findIndex((r) => vi.mocked(r.focus).mock.calls.length);
  };
  expect([press(0, 'ArrowDown'), press(2, 'ArrowUp'), press(1, 'ArrowDown'), press(1, 'ArrowUp'), press(0, 'End')]).toEqual([2, 0, 2, 0, 2]);
});
