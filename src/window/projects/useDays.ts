// What the strips of the day show: asked of the engine when the page opens, and when a chat of these projects begins or ends its work,
// and every few minutes while one works, as the Mac can sleep meanwhile; not at each event, as each answer reads the lines of a whole day. One project after the other.
import { useEffect, useRef, useState } from 'react';
import type { Id, ProjectDay } from '../../shared/protocol';
import { atWork } from '../../shared/map-data';
import type { Model } from '../model';
import type { Connection } from '../state/client';
import { useInFront } from '../state/looks';
import { READ_MS, askedSince } from './day';

const CALM_MS = 1_500; // several that end together are one reason

export interface DaysRead {
  since: number;
  of: ReadonlyMap<Id, ProjectDay>;
}

export function useDays(conn: Pick<Connection, 'send'>, model: Model, ids: readonly Id[]): DaysRead | null {
  const [read, setRead] = useState<DaysRead | null>(null);
  const shows = useInFront('all');
  const works = model.chats.filter((c) => ids.includes(c.projectId) && atWork(c)).map((c) => c.id).sort().join();
  const again = works && Math.floor(model.now / READ_MS); // a sleep changes it too, once the clock of the window goes on
  const today = new Date(model.now).toDateString();
  const now = useRef(model.now);
  now.current = model.now;
  const had = useRef(false);
  useEffect(() => {
    if (!shows || model.offline || !ids.length) return;
    let off = false;
    const all = async (since: number): Promise<ProjectDay[]> => {
      const days: ProjectDay[] = [];
      for (const projectId of ids) if (!off) days.push((await conn.send({ type: 'get_day', projectId, since: new Date(since).toISOString() })) as ProjectDay);
      return days;
    };
    const look = async () => {
      const midnight = askedSince(null, now.current);
      let days = await all(midnight);
      const since = askedSince(days, now.current);
      if (since !== midnight) days = await all(since);
      if (off) return;
      had.current = true;
      setRead({ since, of: new Map(days.map((d) => [d.projectId, d])) });
    };
    const timer = setTimeout(() => void look().catch(() => {}), had.current ? CALM_MS : 0); // what was read before still stands then
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [conn, shows, model.offline, ids.join(), works, again, today]); // eslint-disable-line react-hooks/exhaustive-deps
  return read;
}
