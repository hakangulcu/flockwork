import type { Drawing, Line, Pen, Places } from './types';

export const PEN: Pen = { clear: 12, apart: 8, flow: 'down', least: 48, air: 6 };

export function draw(places: Places, lines: readonly Line[], before: Drawing = {}, pen: Partial<Pen> = {}): Drawing {
  throw new Error('not yet');
}
