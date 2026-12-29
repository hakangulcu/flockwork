// A line of the task with its time, that opens to what it rests on: the command and what it printed, or the edits of a file.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Trail, TrailDetail, TrailOf } from '../../../shared/protocol';
import type { Run } from '../../components/chat';
import { Tool } from '../../components/Terminal';
import { buildRows } from '../../rows';
import type { Connection } from '../../state/client';
import { when } from '../../trail';
import { whenOf } from '../parts';
import { Mark } from './Mark';
import type { Is } from './words';

export interface Read {
  conn: Connection;
  run: Run;
  of: TrailOf;
  trail: Trail;
  onStep(step: string): void; // the same step among all of them
}

// One step in full, read when it is asked for and again when it went on.
export function useDetail(conn: Connection, of: TrailOf | undefined, trail: Trail | null, step: string | undefined): { got: TrailDetail | null; error: string } {
  const [got, setGot] = useState<TrailDetail | null>(null);
  const [error, setError] = useState('');
  const rows = trail?.steps.find((s) => s.id === step)?.rows;
  const key = rows ? JSON.stringify(rows) : '';
  useEffect(() => {
    if (!key || !of) return setGot(null);
    let gone = false;
    conn.send({ type: 'get_trail', of, rows: JSON.parse(key) }).then(
      (r) => {
        if (gone) return;
        setGot(r as TrailDetail);
        setError('');
      },
      (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => void (gone = true);
  }, [conn, of, key]);
  return { got: key ? got : null, error: rows || !trail ? error : 'The app has no lines of it.' }; // the effect forgets it only after a drawing
}

export function Proof({ r, at, step, is, more, warn, code, end, children }: { r: Read; at: string; step: string; is?: Is; more?: ReactNode; warn?: string; code?: boolean; end?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="t-claim">
      <button className="c-row" aria-expanded={open} title={open ? 'Less' : 'What this rests on'} onClick={() => setOpen(!open)}>
        <time className="c-time" dateTime={at} title={when(at)}>
          {whenOf(at)}
        </time>
        <div className="t-line">
          {is && <Mark is={is} />}
          <div>
            <p className={code ? 't-code' : undefined}>{children}</p>
            {more && <p className="c-more">{more}</p>}
            {warn && <p className="t-but">{warn}</p>}
          </div>
          {end}
        </div>
      </button>
      {open && <Rests r={r} step={step} />}
    </div>
  );
}

const MOST = 6;
export function Rests({ r, step }: { r: Read; step: string }) {
  const { got, error } = useDetail(r.conn, r.of, r.trail, step);
  const calls = useMemo(() => buildRows(got?.events ?? [], false).flatMap((x) => (x.kind === 'tool' ? [x.tool] : x.kind === 'group' ? x.tools : [])), [got]);
  return (
    <div className="t-rests">
      {!got && <p className="t-quiet">{error || 'Reading…'}</p>}
      {calls.length > 0 && (
        <div className="term">
          {calls.slice(-MOST).map((t) => (
            <Tool key={t.key} t={t} run={r.run} />
          ))}
        </div>
      )}
      <button className="s-link" onClick={() => r.onStep(step)}>
        {calls.length > MOST ? `All ${calls.length} of them, among all steps` : 'See it among all steps'}
      </button>
    </div>
  );
}

// The rest of a list that shows only its first lines.
export function More({ of, few, all, onAll }: { of: number; few: number; all: boolean; onAll(on: boolean): void }) {
  if (of <= few) return null;
  return (
    <button className="s-link t-more" aria-expanded={all} onClick={() => onAll(!all)}>
      {all ? 'Show fewer' : `${of - few} more`}
    </button>
  );
}
