import { expect, it, vi } from 'vitest';
import { takesEscape } from './escape';
import { focusBack } from './focus';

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

it('what Escape shut gives the keys back to what had them; when that was nothing, as after a press on the map, to the place it is told, and never away from something else', () => {
  class El {
    constructor(readonly name: string, readonly isConnected = true) {}
    focus = () => void (page.activeElement = this);
    closest = () => null;
    checkVisibility = () => true;
  }
  const [body, button, other] = [new El('body'), new El('button'), new El('other')];
  const page = { body, activeElement: body };
  vi.stubGlobal('document', page);
  vi.stubGlobal('HTMLElement', El);
  vi.useFakeTimers();
  const card = vi.fn();
  const back = (to: El | null, now = body) => {
    card.mockClear();
    page.activeElement = now;
    focusBack(to as unknown as Element, card);
    vi.runAllTimers();
    return [page.activeElement.name, card.mock.calls.length];
  };
  expect(back(button)).toEqual(['button', 0]);
  expect(back(body)).toEqual(['body', 1]);
  expect(back(new El('gone', false))).toEqual(['body', 1]);
  expect(back(body, other)).toEqual(['other', 0]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
