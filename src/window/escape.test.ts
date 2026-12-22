import { expect, it } from 'vitest';
import { takesEscape } from './escape';

const named = (name: string) => ({ name, el: { current: { name } as unknown as Element } });
const inside = (...sel: string[]) => ({ closest: (s: string) => (sel.includes(s) ? { querySelector: () => (sel.includes('.cmds') ? {} : null) } : null) }) as unknown as Element;

it('Escape goes to what was opened last and is not covered, and never away from a CLI or an open list of commands', () => {
  const [request, menu] = [named('request'), named('menu')];
  const under = (...names: string[]) => (el: Element | null) => names.includes((el as unknown as { name: string }).name);
  expect(takesEscape([request, menu], null, under())?.name).toBe('menu');
  expect(takesEscape([request, menu], null, under('menu'))?.name).toBe('request');
  expect(takesEscape([request, menu], null, under('request', 'menu'))).toBeUndefined(); // the dialog or Settings over them shuts
  expect(takesEscape([request], inside('.say'), under())?.name).toBe('request');
  expect(takesEscape([request], inside('.say', '.cmds'), under())).toBeUndefined();
  expect(takesEscape([request], inside('.xterm'), under())).toBeUndefined();
});
