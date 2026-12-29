// The strip of the day (day.ts), drawn. room: how many lines on top of each other it is high (roomOf), also before there are any. It is hidden from screen readers: the words above it say the same.
import { memo } from 'react';
import { clock } from '../model';
import type { Axis, Bar } from './day';

export const Strip = memo(function Strip({ bars, room, axis, over, onOver, onOpen }: { bars: readonly Bar[]; room: number; axis: Axis; over: string | null; onOver(key: string | null): void; onOpen(bar: Bar): void }) {
  const x = (t: number) => `${(100 * (t - axis.from)) / (axis.to - axis.from)}%`;
  const at = (t: number) => clock(new Date(t).toISOString(), axis.to);
  const some = over !== null && bars.some((b) => b.key === over);
  return (
    <div className="pj-day" aria-hidden="true">
      <div className="pj-bars" style={{ height: room * 8 + 9 }} data-over={some || undefined} onPointerLeave={() => onOver(null)}>
        {axis.hours.map((h) => (
          <i key={h.at} style={{ left: x(h.at) }} />
        ))}
        {bars.map((b) => (
          <b
            key={`${b.key} ${b.is} ${b.from}`}
            data-is={b.is}
            data-lit={b.key === over || undefined}
            style={{ left: x(b.from), right: `calc(100% - ${x(b.to)})`, top: 6 + b.lane * 8 }}
            title={`${b.name}\n${b.is === 'failed' ? `Failed ${at(b.since)}` : b.is === 'asks' ? `Asks you since ${at(b.since)}` : b.is === 'works' ? `At work since ${at(b.since)}` : `${at(b.since)} to ${at(b.until)}`}`}
            onPointerEnter={() => onOver(b.key)}
            onClick={() => onOpen(b)}
          />
        ))}
      </div>
      <div className="pj-hours">
        {axis.hours.map((h) => (
          <span key={h.at} data-first={h.at - axis.from < 0.03 * (axis.to - axis.from) || undefined} style={{ left: x(h.at) }}>
            {h.says}
          </span>
        ))}
        <span className="pj-now">now</span>
      </div>
    </div>
  );
});
