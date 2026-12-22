// Can the colours of the new look be read, in light and in dark? Reads the values themselves and names each pair that is too faint.
// CONTRAST=1 prints them all.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Rgba = [number, number, number, number];
const names = new Map<string, string>();
for (const file of ['./values.css', '../map/next/wings/values.css']) {
  const css = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '').replace(/@property[^}]*\}/g, '');
  for (const [, name, value] of css.matchAll(/(--[\w-]+):([^;}]+)/g)) names.set(name!, value!.trim());
}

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
const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const light = ([r, g, b]: Rgba) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [light(a) + 0.05, light(b) + 0.05];
  return Math.max(x, y) / Math.min(x, y);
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
    const surfaces: [string, Rgba][] = ['--c-ground', '--c-bar', '--c-card', '--c-soft', '--c-well', '--c-float', '--c-screen'].map((n) => [n, of(n)]);
    surfaces.push(['a card that asks', over(of('--c-waits-tint'), card)], ['a row under the pointer', over(of('--c-hover'), of('--c-ground'))]);
    const pairs = surfaces.flatMap(([s, on]) => WORDS.map((w): [string, Rgba, string, Rgba] => [w, of(w), s, on]));
    pairs.push(['--c-on-waits', of('--c-on-waits'), '--c-waits-fill', of('--c-waits-fill')]);
    for (const s of ['--c-added', '--c-removed']) pairs.push(['--c-ink', of('--c-ink'), s, of(s)], ['--c-ink2', of('--c-ink2'), s, of(s)]);
    expect(faint(4.5, pairs)).toEqual([]);
  });

  it('lines and signs that say something can be seen', () => {
    const ground = of('--c-ground');
    const drawn = (name: string, strength: string): Rgba => {
      const [r, g, b] = of(name);
      return over([r, g, b, parseFloat(names.get(dark ? strength : `${strength}-light`)!)], ground);
    };
    const pairs = ['--c-ground', '--c-card'].flatMap((s) => [...WHO, '--c-failed', '--c-waits-edge', '--c-ink3'].map((w): [string, Rgba, string, Rgba] => [w, of(w), s, of(s)]));
    // As the map draws them: who leads whom, and who works for whom.
    pairs.push(['the line of a lead', drawn('--c-ink', '--m-ink-lead'), '--c-ground', ground]);
    for (const w of WHO) pairs.push([`the line of an agent in ${w}`, drawn(w, '--m-ink-agent'), '--c-ground', ground]);
    expect(faint(3, pairs)).toEqual([]);
  });

  it('a card lies apart from the ground, its edge from both, and the words step down evenly', () => {
    const [ground, card] = [of('--c-ground'), of('--c-card')];
    expect(contrast(card, ground)).toBeGreaterThan(1.1);
    const [line, edge] = [contrast(over(of('--c-line'), card), card), contrast(over(of('--c-edge'), card), card)];
    expect(line).toBeGreaterThan(1.2);
    expect(edge).toBeGreaterThan(line * 1.25);
    const steps = ['--c-ink', '--c-ink1', '--c-ink2', '--c-ink3'].map((n) => contrast(of(n), card));
    for (let i = 1; i < steps.length; i++) expect(steps[i - 1]! / steps[i]!).toBeGreaterThan(1.25);
  });
});

it('no other file of the new look has a colour of its own', () => {
  const files = ['.', '../side', '../projects', '../home-new', '../map/next/wings'].flatMap((dir) => {
    const at = new URL(`${dir}/`, import.meta.url);
    return readdirSync(at, { recursive: true, encoding: 'utf8' }).map((f) => new URL(f, at));
  });
  const own = files // a mask has no colour, only what it lets through
    .filter((f) => /\.css$|\/paint\.ts$/.test(f.pathname) && !f.pathname.endsWith('/calm/values.css'))
    .flatMap((f) => (readFileSync(f, 'utf8').replace(/mask-image:[^;}]+/g, '').match(/#[\da-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/gi) ?? []).map((c) => `${f.pathname.split('/window/')[1]}: ${c}`));
  expect(own).toEqual([]);
});
