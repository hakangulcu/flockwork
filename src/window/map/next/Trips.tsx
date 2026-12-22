// What is on its way along the lines. It goes along the line as it is drawn: when that gets another way, it goes on from where
// it is; when the line leaves, so does it. The same news on the same line while one is still on its way is counted on that one.
import { memo, use, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { Pt } from '../geometry/types';
import type { Way } from '../geometry/travel';
import { travel, type Trip } from '../stage/travel';
import { LookContext } from './looks';
import type { Move } from './scene';

const MOST = 24; // at once: more than that nobody can follow, and what they did shows anyway
const STEPS = 40;
const [LEAST_MS, MOST_MS, PX_PER_MS] = [450, 1200, 0.8];

export interface Going extends Move {
  n: number;
}
export function sent(going: readonly Going[], moves: readonly Move[]): Going[] {
  const out = [...going];
  for (const m of moves) {
    const i = out.findIndex((g) => g.line === m.line && g.back === m.back && g.is === m.is);
    if (i >= 0) out[i] = { ...out[i]!, n: out[i]!.n + 1 };
    else if (out.length < MOST) out.push({ ...m, n: 1 });
  }
  return out;
}

export interface TripsHandle {
  go(moves: readonly Move[]): void;
}

export const Trips = memo(function Trips({ ref, ways }: { ref?: Ref<TripsHandle>; ways: ReadonlyMap<string, Way> }) {
  const [going, setGoing] = useState<Going[]>([]);
  useImperativeHandle(ref, () => ({ go: (moves) => setGoing((g) => sent(g, moves)) }), []);
  const end = useCallback((key: string) => setGoing((g) => g.filter((x) => x.key !== key)), []);
  return going.map((g) => <One key={g.key} going={g} way={ways.get(g.line)} onEnd={end} />);
});

function One({ going, way, onEnd }: { going: Going; way: Way | undefined; onEnd(key: string): void }) {
  const { Mover } = use(LookContext);
  const el = useRef<HTMLDivElement>(null);
  const trip = useRef<Trip | null>(null);
  const until = useRef(0);
  useLayoutEffect(() => {
    const was = trip.current;
    if (!way) {
      was?.stop();
      return onEnd(going.key);
    }
    const pts = Array.from({ length: STEPS + 1 }, (_, i): Pt => {
      const { x, y } = way.at(going.back ? 1 - i / STEPS : i / STEPS);
      return [x, y];
    });
    if (was) {
      const [x, y] = was.at();
      const far = (p: Pt) => Math.hypot(p[0] - x, p[1] - y);
      const next = pts.reduce((best, p, i) => (far(p) < far(pts[best]!) ? i : best), 0);
      trip.current = was.turn(pts.slice(Math.min(next + 1, STEPS)), Math.max(150, until.current - performance.now()));
    } else {
      const ms = Math.min(MOST_MS, Math.max(LEAST_MS, way.length / PX_PER_MS));
      until.current = performance.now() + ms;
      trip.current = travel(el.current!, pts, ms);
    }
    const mine = trip.current;
    void mine.done.then((there) => there && trip.current === mine && onEnd(going.key));
  }, [way]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => trip.current?.stop(), []);
  return (
    <div ref={el} className="nx-trip" aria-hidden="true">
      <Mover is={going.is} n={going.n} />
    </div>
  );
}
