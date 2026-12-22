// Can the colours of the new look be read, in light and in dark? Reads the values themselves and names each pair that is too faint.
// CONTRAST=1 prints them all.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Rgba = [number, number, number, number];
const names = new Map<string, string>();
const css = readFileSync(new URL('./values.css', import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '').replace(/@property[^}]*\}/g, '');
for (const [, name, value] of css.matchAll(/(--[\w-]+):([^;}]+)/g)) names.set(name!, value!.trim());

// #rrggbb, rgb(r g b/a), light-dark(a,b): all that values.css uses.
function colour(name: string, dark: boolean): Rgba {
  let value = names.get(name) ?? '';
  const two = /^light-dark\((.+),([^,]+)\)$/.exec(value);
  if (two) value = two[dark ? 2 : 1]!;
  const hex = /^#(..)(..)(..)$/.exec(value);
  if (hex) return [...hex.slice(1).map((x) => parseInt(x, 16)), 1] as Rgba;
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?:\/([\d.]+))?\)$/.exec(value);
  if (!rgb) throw new Error(`${name} is not a colour that can be measured: "${value}"`);
  return [+rgb[1]!, +rgb[2]!, +rgb[3]!, +(rgb[4] ?? 1)];
}
const over = ([r, g, b, a]: Rgba, on: Rgba): Rgba => [r, g, b].map((v, i) => v * a + on[i]! * (1 - a)).concat(1) as Rgba;
function light([r, g, b]: Rgba): number {
  const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}
function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const WHO = ['--c-claude', '--c-gemini', '--c-codex'];
const WORDS = ['--c-ink', '--c-ink1', '--c-ink2', '--c-ink3', ...WHO, '--c-failed', '--c-waits'];

describe.each([
  ['light', false],
  ['dark', true],
])('%s', (_, dark) => {
  const of = (name: string) => colour(name, dark);
  // Every pair that is fainter than it must be: [what, on what, measured].
  function faint(least: number, pairs: [string, Rgba, string, Rgba][]): string[] {
    const all = pairs.map(([a, x, b, y]) => ({ says: `${a} on ${b}: ${contrast(over(x, y), y).toFixed(2)}`, ok: contrast(over(x, y), y) >= least }));
    if (process.env.CONTRAST) console.log(all.map((p) => p.says).join('\n'));
    return all.filter((p) => !p.ok).map((p) => p.says);
  }

  it('words can be read on every surface they stand on', () => {
    const card = of('--c-card');
    const surfaces: [string, Rgba][] = ['--c-ground', '--c-bar', '--c-card', '--c-soft', '--c-float', '--c-screen'].map((n) => [n, of(n)]);
    surfaces.push(['a card that asks', over(of('--c-waits-tint'), card)], ['a row under the pointer', over(of('--c-hover'), of('--c-ground'))]);
    const pairs = surfaces.flatMap(([s, on]) => WORDS.map((w): [string, Rgba, string, Rgba] => [w, of(w), s, on]));
    pairs.push(['--c-on-waits', of('--c-on-waits'), '--c-waits-fill', of('--c-waits-fill')]);
    for (const s of ['--c-added', '--c-removed']) pairs.push(['--c-ink', of('--c-ink'), s, of(s)], ['--c-ink2', of('--c-ink2'), s, of(s)]);
    expect(faint(4.5, pairs)).toEqual([]);
  });

  it('lines and signs that say something can be seen', () => {
    const pairs = ['--c-ground', '--c-card'].flatMap((s) => [...WHO, '--c-failed', '--c-waits-edge', '--c-ink3'].map((w): [string, Rgba, string, Rgba] => [w, of(w), s, of(s)]));
    expect(faint(3, pairs)).toEqual([]);
  });

  it('a card lies apart from the ground, its edge from both, and the words step down evenly', () => {
    const [ground, card] = [of('--c-ground'), of('--c-card')];
    expect(contrast(card, ground)).toBeGreaterThan(1.1);
    const [line, edge] = ['--c-line', '--c-edge'].map((n) => contrast(over(of(n), card), card)) as [number, number];
    expect(line).toBeGreaterThan(1.2);
    expect(edge).toBeGreaterThan(line * 1.25);
    const steps = ['--c-ink', '--c-ink1', '--c-ink2', '--c-ink3'].map((n) => contrast(of(n), card));
    for (let i = 1; i < steps.length; i++) expect(steps[i - 1]! / steps[i]!).toBeGreaterThan(1.25);
  });
});
