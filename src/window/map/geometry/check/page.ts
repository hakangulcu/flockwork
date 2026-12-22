// Draws ten invented maps, each with what `judge` says about it. `#seed` in the address shows that one alone.
import { draw } from '../lines';
import { settle } from '../places';
import { wayOf } from '../travel';
import type { Rect } from '../types';
import { invent, linesOf } from './invented';
import { judge } from './measure';

const SEEDS = [0, 1, 2, 3, 4, 5, 9, 10, 11, 17];

const box = (r: Rect, name: string, round: number) => `<rect class="${name}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${round}"/>`;

function picture(seed: number): string {
  const map = invent(seed);
  const lines = linesOf(map);
  const places = settle(map.bodies, map);
  const drawing = draw(places, lines);
  const v = judge(places, lines, drawing);
  const all = Object.values(places);
  const [x, y] = [Math.min(...all.map((r) => r.x)) - 70, Math.min(...all.map((r) => r.y)) - 70];
  const [w, h] = [Math.max(...all.map((r) => r.x + r.w)) + 70 - x, Math.max(...all.map((r) => r.y + r.h)) + 70 - y];
  const ways = lines.flatMap((l) => {
    const d = drawing[l.id];
    return d ? [{ l, way: wayOf(d.pts, 10), words: d.words }] : [];
  });
  return `<figure><figcaption>${map.name}: ${all.length} bodies, ${lines.length} lines, ${v.crossings} crossings, smallest gap ${v.gap}, ${v.wordless} without room for all their words</figcaption>
    <svg viewBox="${x} ${y} ${w} ${h}" width="${w}">
      ${ways.map(({ l, way }) => `<path class="${l.kind}" d="${way.d}"/>`).join('')}
      ${Object.entries(places).map(([id, r]) => box(r, 'body', 8) + `<text x="${r.x + 10}" y="${r.y + 20}">${id}</text>`).join('')}
      ${ways.map(({ words }) => (words ? box(words, words.whole ? 'words' : 'words short', 4) : '')).join('')}
      ${ways.map(({ l, way }) => (l.kind === 'talks' ? [0.25, 0.75] : []).map((s) => {
        const { x, y, dx, dy } = way.at(s);
        return `<path class="goes" d="M${x + dx * 6} ${y + dy * 6}L${x - dx * 5 - dy * 4} ${y - dy * 5 + dx * 4}L${x - dx * 5 + dy * 4} ${y - dy * 5 - dx * 4}Z"/>`;
      }).join('')).join('')}
    </svg></figure>`;
}

const show = () => {
  const one = location.hash.slice(1);
  document.body.innerHTML = (one ? one.split(',').map(Number) : SEEDS).map(picture).join('');
};
addEventListener('hashchange', show);
show();
