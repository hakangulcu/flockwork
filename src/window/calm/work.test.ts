import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { breatheTogether } from './breath';
import { widthsOf } from './widths';
import { WorkRow } from './work';

describe('a row for each piece of work', () => {
  it('says its state in words too, and what he may press in it stands beside the press on the row', () => {
    const html = renderToStaticMarkup(createElement(WorkRow, { item: 'a', is: 'failed', name: 'Nightly import', project: 'web-shop', state: 'Failed 11:58 AM', text: 'The connection was lost.', far: 'Work', onOpen: vi.fn(), onProject: vi.fn() }));
    expect(html).toMatch(/aria-label="Failed"/);
    expect(html.replace(/<[^>]+>/g, '|').split('|').filter(Boolean)).toEqual(['Nightly import', 'web-shop', 'Failed 11:58 AM', 'The connection was lost.', 'Work']);
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/); // no button in a button
  });
});

describe('the dots of who works', () => {
  it('breathe together whenever they came, and leave every other movement its own start', () => {
    const page = new EventTarget();
    breatheTogether(page as Document);
    const comes = (animationName: string, startTime: number) => {
      const movement = { animationName, startTime };
      const target = { getAnimations: () => [movement] };
      page.dispatchEvent(Object.defineProperty(Object.assign(new Event('animationstart'), { animationName }), 'target', { value: target }));
      return movement;
    };
    const [ring, later, chat, side] = [comes('cw-breathes', 1200), comes('cw-breathes', 3710), comes('k-on', 9050), comes('side-in', 9100)];
    expect(new Set([ring, later, chat].map((m) => m.startTime)).size).toBe(1);
    expect(side.startTime).toBe(9100);
  });
});

describe('the places of a page', () => {
  // His window at zoom 16/14, a smaller one, a tablet's width; the side is 460 or 660 wide.
  it.each([
    [2102, 700, 3],
    [2102, 460, 3],
    [1440, 460, 2],
    [1000, 460, 2],
    [999, 460, 1],
  ])('%i px with a side of %i have %i columns, which fit and do not change when the side opens', (size, side, columns) => {
    const [shut, open] = [widthsOf(size, side, 0), widthsOf(size, side, side)];
    expect([shut.columns, open.columns]).toEqual([columns, columns]);
    const sum = shut.first * Math.min(2, columns) + shut.last + shut.gap * (columns - 1) + 64;
    expect(sum).toBeLessThanOrEqual(size);
    if (columns !== 3) return;
    expect(open).toEqual(shut);
    expect(32 + 2 * shut.first + shut.gap).toBeLessThanOrEqual(size - side); // the side lies over the right one only
  });

  it('gives the room of the second column to the side, and puts that below the first', () => {
    expect(widthsOf(1440, 460, 460)).toMatchObject({ under: true, first: widthsOf(1440, 460, 0).first });
  });
});
