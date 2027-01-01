// The change of one task that is worth reading (?task=ready): a lander that loses an engine. Files of every kind, and a line that is
// longer than any window. Every name in it is made up.
import type { FileDiff, MergeFile } from '../../shared/protocol';

const engines = `@@ 1 1
 import { MAX } from '../lander.js';
 
 // How hard each engine pushes in this step, from 0 to 1.
 export function share(engines, wanted) {
-  const each = wanted / engines.length / MAX;
-  return engines.map((e) => ({ id: e.id, push: Math.min(1, each) }));
+  const dead = engines.filter((e) => e.dead);
+  if (!dead.length) return engines.map((e) => push(e, wanted / engines.length));
+
+  // The engine across from the dead one goes off too, so that the lander does not turn over.
+  const across = dead.map((e) => (e.at + engines.length / 2) % engines.length);
+  const left = engines.filter((e) => !e.dead && !across.includes(e.at));
+
+  if (dead.length > 1) return [];
+  return left.map((e) => push(e, wanted / left.length));
 }
 
+const push = (e, force) => ({ id: e.id, push: Math.min(1, force / MAX) });
+
 // What the page says about the engines.
 export function describe(engines) {
   const names = engines.filter((e) => e.dead).map((e) => e.id);
-  return names[0] ?? 'all on';
+  if (names.length < 2) return names[0] ?? 'all on';
+  return \`\${names.slice(0, -1).join(', ')} and \${names.at(-1)}\`;
 }`;
const test = `@@ 1 1
 import { expect, it } from 'vitest';
-import { land } from '../sim/land.js';
+import { kill, land } from '../sim/land.js';
+
+it('lands with one engine out', () => {
+  expect(land('tycho', kill(2, { at: 300 }))).toMatchObject({ ended: 'landed', upright: true });
+});
+
+it('stays level when the engine dies late', () => {
+  expect(land('plato', kill(4, { at: 20 })).tilt).toBeLessThan(3);
+});
 
 it('lands in every crater', () => {
@@ 28 36
   expect(land('copernicus').speed).toBeLessThan(2);
 });
 
-it('lands on a slope of 12 degrees', () => {
-  expect(land('tycho', { slope: 12 }).upright).toBe(true);
-});
-
 it('stops the engines on the ground', () => {`;
const docs = `@@ 12 12
 ## When an engine dies
 
-All other engines go on as before.
+The engine across from it goes off too, and the others push harder. So the lander stays level, and it needs more fuel for the rest of the way.
 
 An engine that is off does not start again.`;
const old = `@@ 1 0
-// The earlier way: a dead engine ends the landing.
-export const giveUp = (engines) => engines.some((e) => e.dead);
-
-export const canLand = (engines) => !giveUp(engines);`;
const moved = `@@ 3 3
 export const ENGINES = [
-  { id: 1 },
-  { id: 2 },
-  { id: 3 },
-  { id: 4 },
+  { id: 1, at: 0, dead: false },
+  { id: 2, at: 1, dead: false },
+  { id: 3, at: 2, dead: false },
+  { id: 4, at: 3, dead: false },
 ];`;
const heights = ['@@ 0 1', '+spot,metres_east,height,slope', ...Array.from({ length: 186 }, (_, i) => `+S-${String(i + 1).padStart(3, '0')},${i * 2},${((i * 37) % 9000) / 100 - 45},${i % 13}`)].join('\n');

const FILES: [Pick<MergeFile, 'path' | 'kind'> & { from?: string }, string | null][] = [
  [{ path: 'docs/engine-out.png', kind: 'new' }, null],
  [{ path: 'docs/engines.md', kind: 'changed' }, docs],
  [{ path: 'src/lander.js', kind: 'renamed', from: 'src/parts/lander.js' }, moved],
  [{ path: 'src/control/give-up.js', kind: 'deleted' }, old],
  [{ path: 'src/control/engines.js', kind: 'changed' }, engines],
  [{ path: 'test/tycho-heights.csv', kind: 'new' }, heights],
  [{ path: 'test/engines.test.js', kind: 'changed' }, test],
];
const count = (text: string, sign: string) => text.split('\n').filter((l) => l.startsWith(sign)).length;
export const ENGINE_OUT: MergeFile[] = FILES.map(([f, text]) => ({ from: null, ...f, lines: text === null ? null : { added: count(text, '+'), removed: count(text, '-') } }));

export function engineOutDiff(path: string): FileDiff | null {
  const found = FILES.find(([f]) => f.path === path);
  if (!found?.[1]) return null;
  const hunks: FileDiff['hunks'] = [];
  for (const line of found[1].split('\n')) {
    const head = /^@@ (\d+) (\d+)$/.exec(line);
    if (head) hunks.push({ oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] });
    else hunks.at(-1)!.lines.push(line);
  }
  return { path, created: found[0].kind === 'new', hunks, truncated: false };
}
