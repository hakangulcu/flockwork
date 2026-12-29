// What the strips of the day show: asked of the engine when the page opens, and when a chat of these projects begins or ends its work,
// and every few minutes while one works, as the Mac can sleep meanwhile; not at each event, as each answer reads the lines of a whole day.
// The answer of each project counts as soon as it is there, and the last ones stand until then, also when he comes back to the page.
import { useEffect, useRef, useState } from 'react';
import type { Id, ProjectDay } from '../../shared/protocol';
import { atWork } from '../../shared/map-data';
import type { Model } from '../model';
import type { Connection } from '../state/client';
import { useInFront } from '../state/looks';
import { READ_MS, askedSince } from './day';

const CALM_MS = 1_500; // several that end together are one reason
const AT_ONCE = 2; // so that one with a long day holds nobody back, and the engine still has time for the rest

export type DaysRead = ReadonlyMap<Id, ProjectDay>;
type Asks = Pick<Connection, 'send'>;
const before = new WeakMap<Asks, DaysRead>();

// known: what the window knows itself of these projects.
export function useDays(conn: Asks, model: Model, ids: readonly Id[], known: readonly ProjectDay[]): DaysRead {
  const [read, setRead] = useState<DaysRead>(() => before.get(conn) ?? new Map());
  const shows = useInFront('all');
  const works = model.chats.filter((c) => ids.includes(c.projectId) && atWork(c)).map((c) => c.id).sort().join();
  const again = works && Math.floor(model.now / READ_MS); // a sleep changes it too, once the clock of the window goes on
  const today = new Date(model.now).toDateString();
  const latest = useRef({ known, now: model.now });
  latest.current = { known, now: model.now };
  const had = useRef(new Set<Id>()); // since the page opened
  useEffect(() => {
    if (!shows || model.offline || !ids.length) return;
    let off = false;
    const look = async () => {
      const since = new Date(askedSince([...(before.get(conn)?.values() ?? []), ...latest.current.known], latest.current.now)).toISOString();
      const left = ids.values();
      const next = async () => {
        for (const projectId of left) {
          if (off) return;
          const day = (await conn.send({ type: 'get_day', projectId, since }).catch(() => null)) as ProjectDay | null;
          if (off || !day) continue;
          had.current.add(projectId);
          before.set(conn, new Map(before.get(conn)).set(projectId, day));
          setRead(before.get(conn)!);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
    };
    const timer = setTimeout(() => void look(), ids.every((id) => had.current.has(id)) ? CALM_MS : 0); // what was read before still stands then
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [conn, shows, model.offline, ids.join(), works, again, today]); // eslint-disable-line react-hooks/exhaustive-deps
  return read;
}
