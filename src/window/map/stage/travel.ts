// One thing on its way over the map: a message along a line, a result back to the one who asked. The browser moves it beside the
// script, so it stays smooth while the window works, and nothing runs once it has arrived. It can be stopped where it is, or
// sent on from there. Who asked for less motion sees it at its end at once.
import type { Pt } from '../layout';

export interface Trip {
  readonly done: Promise<boolean>; // true: it arrived. false: it was stopped or sent elsewhere
  at(): Pt;
  stop(): void; // it stays where it is
  turn(way: readonly Pt[], ms?: number): Trip; // from where it is, along another way
}

const FRAMES = 32; // enough for a curve; the browser goes evenly from one to the next

// Where on a way one is after `q` of its length.
export function along(way: readonly Pt[], q: number): Pt {
  const far = way.slice(1).map((p, i) => Math.hypot(p[0] - way[i]![0], p[1] - way[i]![1]));
  let left = Math.max(0, Math.min(1, q)) * far.reduce((a, b) => a + b, 0);
  for (const [i, d] of far.entries()) {
    if (left <= d && d > 0) {
      const [a, b, u] = [way[i]!, way[i + 1]!, left / d];
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    }
    left -= d;
  }
  return way.at(-1)!;
}

// Slow away, slow in.
export const swing = (q: number) => (q < 0.5 ? 4 * q ** 3 : 1 - (2 - 2 * q) ** 3 / 2);

// The way of a drawn line, back to front for an answer.
export function wayOf(path: SVGPathElement, back = false): Pt[] {
  const long = path.getTotalLength();
  const all = Array.from({ length: FRAMES + 1 }, (_, i): Pt => {
    const { x, y } = path.getPointAtLength((long * i) / FRAMES);
    return [x, y];
  });
  return back ? all.reverse() : all;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)');

// `el` stands at the corner of the world (position: absolute; left, top: 0) and is moved with its transform.
export function travel(el: HTMLElement | SVGElement, way: readonly Pt[], ms = 900): Trip {
  const place = ([x, y]: Pt) => `translate(${x}px,${y}px)`;
  const end = way.at(-1)!;
  const quiet = calm();
  if (quiet.matches || ms <= 0) {
    el.style.transform = place(end);
    return { done: Promise.resolve(true), at: () => end, stop() {}, turn: (to, t = ms) => travel(el, [end, ...to], t) };
  }
  const spots = Array.from({ length: FRAMES + 1 }, (_, i) => along(way, swing(i / FRAMES)));
  const run = el.animate(spots.map((p) => ({ transform: place(p) })), { duration: ms, fill: 'both' });
  let rest: Pt | null = null;
  const now = (): Pt => {
    if (rest) return rest;
    const f = Math.max(0, Math.min(1, Number(run.currentTime ?? 0) / ms)) * FRAMES;
    const i = Math.min(FRAMES - 1, Math.floor(f));
    return along([spots[i]!, spots[i + 1]!], f - i);
  };
  let tell!: (arrived: boolean) => void;
  const done = new Promise<boolean>((ok) => (tell = ok));
  const settle = (at: Pt, arrived: boolean) => {
    if (rest) return;
    rest = at;
    el.style.transform = place(at);
    run.cancel();
    quiet.removeEventListener('change', hush);
    tell(arrived);
  };
  const hush = () => settle(end, true);
  quiet.addEventListener('change', hush);
  run.onfinish = () => settle(end, true);
  return {
    done,
    at: now,
    stop: () => settle(now(), false),
    turn(to, t = ms) {
      settle(now(), false);
      return travel(el, [rest!, ...to], t);
    },
  };
}
