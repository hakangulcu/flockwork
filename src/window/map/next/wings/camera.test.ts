import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { dayOf, type Case } from '../../../demo/next-day';
import { fit, look, settle, show, unreveal } from './camera';
import { layout, sized } from './layout';
import { newModel, valuesOf, type Chat, type Model } from './model';
import { half } from './paths';
import { joinedTo, sync } from './world';

const css = readFileSync(new URL('./values.css', import.meta.url), 'utf8');
const values = valuesOf((name) => new RegExp(`${name}:([^;}]+)`).exec(css)![1]!);
function mapOf(which: Case, width: number, height: number): Model {
  const m = newModel(values, (s, f) => s.length * parseFloat(/[\d.]+(?=px)/.exec(f)![0]) * 0.5, Date.now());
  sync(m, { ...dayOf(which), project: 'shop' }, m.now);
  resize(m, width, height);
  return m;
}
const resize = (m: Model, width: number, height: number) => (sized(m, width, height), settle(m));
function rest(m: Model): void {
  m.alive = true;
  m.dt = 1 / 30;
  for (let i = 0; i < 400; i++) (layout(m), look(m));
}
const view = (m: Model) => [m.k, m.tx, m.ty].map((n) => Math.round(n * 100) / 100);
function open(m: Model, id: string, covered: number): [left: number, right: number] {
  const c = m.byId.get(id) as Chat;
  if (c.agents.length) m.unfolded = id;
  show(m, id, covered);
  rest(m);
  return [(c.x - half(m)) * m.k + m.tx, (c.x + half(m)) * m.k + m.tx];
}

it.each([[1728, 1117], [1440, 900], [1020, 700]])('brings what was opened clear of the side, also when it unfolds there: %i x %i', (width, height) => {
  for (const id of ['l', 'p', 'q', 'u']) {
    const m = mapOf('led', width, height);
    rest(m);
    const before = view(m);
    const [left, right] = open(m, id, 700);
    expect([id, left >= 23]).toEqual([id, true]);
    if (width > 1020) expect([id, right <= width - 700 - 23]).toEqual([id, true]); // else the card is wider than the room
    unreveal(m);
    rest(m);
    if (id === 'p') expect(view(m)).toEqual(before); // the one that was unfolded already
  }
});

it('fits anew once the side is shut in a window of another size', () => {
  for (const [from, to] of [[[1728, 1117], [1100, 700]], [[1100, 700], [1728, 1117]]] as const) {
    const m = mapOf('led', ...from);
    fit(m);
    rest(m);
    open(m, 'p', 700);
    resize(m, ...to);
    const [left] = open(m, 'p', 700);
    expect(left).toBeGreaterThanOrEqual(23);
    unreveal(m);
    rest(m);
    const shut = view(m);
    fit(m);
    rest(m);
    expect(shut).toEqual(view(m));
  }
});

it('leaves the map lit when a chat is open that is not on it', () => {
  const m = mapOf('led', 1440, 900);
  expect(joinedTo(m, 'gone')).toBeNull();
  expect(joinedTo(m, 'p')).toContain('l');
});
