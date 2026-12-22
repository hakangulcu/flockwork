// The small parts of the new language, for the map, Home and All projects. Values: values.css. No state, no data of the app.
import { useEffect, useRef, type ReactNode } from 'react';
import type { Provider } from '../../shared/protocol';
import './values.css';
import './parts.css';

export type Vendor = Provider | null;

// Who it is: three plain shapes of our own, no maker's logo. In a box of 2 x 2 around the middle; the map draws the same ones.
export const SIGNS: Record<string, { d: string; line: number }> = {
  claude: { d: [0, 1, 2, 3].map((i) => (i * Math.PI) / 4 + 0.2).map((a) => `M${-Math.cos(a)} ${-Math.sin(a)}L${Math.cos(a)} ${Math.sin(a)}`).join(''), line: 0.3 },
  gemini: { d: 'M0-1.15Q0 0 1.15 0Q0 0 0 1.15Q0 0-1.15 0Q0 0 0-1.15Z', line: 0 },
  codex: { d: `M${[0, 1, 2, 3, 4, 5].map((i) => (i * Math.PI) / 3 + Math.PI / 6).map((a) => `${Math.cos(a) * 0.95} ${Math.sin(a) * 0.95}`).join('L')}Z`, line: 0.32 },
};
export const signOf = (vendor: Vendor) => SIGNS[vendor ?? ''] ?? { d: 'M1 0A1 1 0 1 1-1 0A1 1 0 1 1 1 0Z', line: 0.3 };

export function Sign({ vendor, size = 13 }: { vendor: Vendor; size?: number }) {
  const { d, line } = signOf(vendor);
  return (
    <svg className="c-sign" data-vendor={vendor ?? undefined} width={size} height={size} viewBox="-1 -1 2 2" aria-hidden="true">
      <path d={d} fill={line ? 'none' : 'currentColor'} stroke={line ? 'currentColor' : 'none'} strokeWidth={line} strokeLinecap="round" />
    </svg>
  );
}

// The sign and the name of the account, in the vendor's colour.
export function Who({ vendor, children }: { vendor: Vendor; children: ReactNode }) {
  return (
    <span className="c-who" data-vendor={vendor ?? undefined}>
      <Sign vendor={vendor} />
      {children}
    </span>
  );
}

// asks: it waits for him, the only yellow there is.
export function Card({ asks, onOpen, label, children }: { asks?: boolean; onOpen?: () => void; label?: string; children: ReactNode }) {
  const all = { className: 'c-card', 'data-asks': asks || undefined, 'aria-label': label };
  return onOpen ? (
    <button {...all} onClick={onOpen}>
      {children}
    </button>
  ) : (
    <div {...all}>{children}</div>
  );
}

// What somebody said, in at most so many lines. old: nothing goes on there any more.
export function Said({ lines = 3, old, asks, children }: { lines?: number; old?: boolean; asks?: boolean; children: ReactNode }) {
  return (
    <p className="c-said" data-old={old || undefined} data-asks={asks || undefined} style={{ WebkitLineClamp: lines }}>
      {children}
    </p>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
// 14:05, in the time of this Mac.
export function clockOf(at: string | number): string {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}
// "7 min", "2 h 5 min", "3 days"
export function lasted(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  if (m >= 48 * 60) return `${Math.round(m / 1440)} days`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
export const Time = ({ at, children }: { at: string | number; children?: ReactNode }) => (
  <time className="c-time" dateTime={new Date(at).toISOString()}>
    {children ?? clockOf(at)}
  </time>
);

/* ---------- the side that opens at the right ---------- */

export function Side({ who, title, about, onShut, children }: { who?: ReactNode; title: string; about?: ReactNode; onShut(): void; children?: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => void body.current?.scrollTo(0, 0), [title]);
  return (
    <aside className="c-side" aria-label={title}>
      <header>
        <button className="c-shut" onClick={onShut} aria-label="Close">
          ×
        </button>
        {who}
        <h2>{title}</h2>
        {about && <p>{about}</p>}
      </header>
      <div className="c-side-body" ref={body}>
        {children}
      </div>
    </aside>
  );
}

// A line of a list with its time. more: what stands under it, quieter.
export function Row({ at, by, more, onOpen, children }: { at: string | number; by?: ReactNode; more?: ReactNode; onOpen?: () => void; children: ReactNode }) {
  const inside = (
    <>
      <Time at={at} />
      <div>
        {by}
        <p>{children}</p>
        {more && <p className="c-more">{more}</p>}
      </div>
    </>
  );
  return onOpen ? (
    <button className="c-row" onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <div className="c-row">{inside}</div>
  );
}
