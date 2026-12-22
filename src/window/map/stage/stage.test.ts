import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Pt } from '../layout';
import type { View } from '../view';
import { Camera } from './camera';
import { hold, inkAt, sizeAt, toDraw, zoomAt } from './sight';
import { travel } from './travel';

const limits = { least: 0.1, most: 2 };
const room = { width: 1000, height: 600 };

/* ---------- zoom ---------- */

it('keeps the point under the pointer where it is, also when the zoom comes to its end', () => {
  const under = (v: View) => [(700 - v.tx) / v.scale, (200 - v.ty) / v.scale];
  let v: View = { scale: 0.4, tx: -130, ty: 77 };
  const at = under(v);
  for (const by of [1.3, 1.07, 4, 0.5, 0.01]) {
    v = zoomAt(v, by, 700, 200, limits);
    expect(under(v)[0]).toBeCloseTo(at[0]!, 6);
    expect(under(v)[1]).toBeCloseTo(at[1]!, 6);
  }
  expect(v.scale).toBe(limits.least);
});

it('never loses the map, however far one pans', () => {
  const map = { x: 100, y: 50, w: 400, h: 300 };
  const pad = { left: 0, top: 0, right: 200, bottom: 0 }; // a panel covers the right
  const right = hold({ scale: 1, tx: 9999, ty: 0 }, map, room, pad);
  expect(right.tx + map.x).toBeLessThan(800);
  const left = hold({ scale: 1, tx: -9999, ty: 0 }, map, room, pad);
  expect(left.tx + map.x + map.w).toBeGreaterThan(0);
  const fine = { scale: 1, tx: 20, ty: 30 };
  expect(hold(fine, map, room, pad)).toEqual(fine);
});

/* ---------- three sizes ---------- */

it('says far, middle or near, and does not go back and forth at a border', () => {
  expect([0.2, 0.45, 1].map((s) => sizeAt(s, null))).toEqual(['far', 'middle', 'near']);
  expect(sizeAt(0.59, 'near')).toBe('near');
  expect(sizeAt(0.59, 'middle')).toBe('middle');
  expect(sizeAt(0.5, 'near')).toBe('middle');
  expect(sizeAt(0.1, 'near')).toBe('far');
});

it('keeps text that asks for it readable at every zoom', () => {
  for (let s = 0.05; s < 2; s *= 1.01) {
    expect(13 * inkAt(s) * s).toBeGreaterThan(11.9);
    expect(13 * inkAt(s) * s).toBeLessThan(14.3);
  }
});

it('draws what is in view, and nothing anew for a small pan', () => {
  const was = toDraw({ scale: 1, tx: 0, ty: 0 }, room, null);
  expect(toDraw({ scale: 1, tx: -50, ty: 20 }, room, was)).toBe(was);
  const far = toDraw({ scale: 1, tx: -5000, ty: 0 }, room, was);
  expect(far.x).toBeLessThan(5000);
  expect(far.x + far.w).toBeGreaterThan(6000);
  expect(toDraw({ scale: 4, tx: 0, ty: 0 }, room, was).w).toBeLessThan(was.w); // not all of what one saw before
});

/* ---------- interruption ---------- */

it('goes on from where it stands when a glide is interrupted, and asks for no frame at rest', async () => {
  const wants = new Map<number, (now: number) => void>();
  let id = 0;
  const clock = { frame: (f: (now: number) => void) => (wants.set(++id, f), id), cancel: (n: number) => void wants.delete(n) };
  const tick = (now: number) => {
    const all = [...wants.values()];
    wants.clear();
    for (const f of all) f(now);
  };
  const seen: View[] = [];
  const camera = new Camera({ scale: 1, tx: 0, ty: 0 }, (v) => seen.push(v), clock);
  const first = camera.glide({ scale: 1, tx: 1000, ty: 0 }, 100);
  tick(0);
  tick(40);
  const there = camera.view.tx;
  expect(there).toBeGreaterThan(0);
  expect(there).toBeLessThan(1000);
  const second = camera.glide({ scale: 1, tx: 0, ty: 0 }, 100);
  expect(await first).toBe(false);
  tick(50);
  expect(camera.view.tx).toBeCloseTo(there); // no jump
  camera.put({ scale: 1, tx: 5, ty: 5 }); // the hand
  expect(await second).toBe(false);
  expect(wants.size).toBe(0);
  const third = camera.glide({ scale: 2, tx: 7, ty: 7 }, 100);
  tick(100);
  tick(200);
  expect(await third).toBe(true);
  expect(camera.view).toEqual({ scale: 2, tx: 7, ty: 7 });
  expect(wants.size).toBe(0);
});

let less: { matches: boolean; heard: Set<() => void> };
beforeEach(() => {
  less = { matches: false, heard: new Set() };
  vi.stubGlobal('matchMedia', () => ({ matches: less.matches, addEventListener: (_: string, f: () => void) => less.heard.add(f), removeEventListener: (_: string, f: () => void) => less.heard.delete(f) }));
});
afterEach(() => void vi.unstubAllGlobals());

const thing = () => {
  const runs: { currentTime: number; cancel(): void; onfinish?: () => void; gone: boolean; first: string }[] = [];
  const el = {
    style: { transform: '' },
    animate(frames: { transform: string }[]) {
      const run = { currentTime: 0, gone: false, first: frames[0]!.transform, cancel: () => void (run.gone = true) };
      runs.push(run);
      return run;
    },
  };
  return { el: el as unknown as HTMLElement, runs };
};
const way: Pt[] = [
  [0, 0],
  [100, 0],
  [100, 100],
];

it('stops a thing on its way where it is, and sends it on from there', async () => {
  const { el, runs } = thing();
  const trip = travel(el, way, 1000);
  runs[0]!.currentTime = 500;
  expect(trip.at()).toEqual([100, 0]); // half of the way is the corner
  const back = trip.turn([[0, 0]], 1000);
  expect(await trip.done).toBe(false);
  expect(runs[0]!.gone).toBe(true);
  expect(runs[1]!.first).toBe('translate(100px,0px)');
  runs[1]!.onfinish!();
  expect(await back.done).toBe(true);
  expect(el.style.transform).toBe('translate(0px,0px)');
  expect(less.heard.size).toBe(0);
});

it('is at its end at once for who wants less motion, also when that is switched on meanwhile', async () => {
  const one = thing();
  const trip = travel(one.el, way, 1000);
  for (const f of [...less.heard]) f();
  expect(await trip.done).toBe(true);
  expect(one.el.style.transform).toBe('translate(100px,100px)');
  less.matches = true;
  const two = thing();
  expect(await travel(two.el, way, 1000).done).toBe(true);
  expect(two.runs).toHaveLength(0);
  expect(two.el.style.transform).toBe('translate(100px,100px)');
});
