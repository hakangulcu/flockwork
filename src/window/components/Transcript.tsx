// The scrolling list of rows that a chat's messages and the drawn terminal share.
import { Component, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { windowRange } from '../rows';
import type { Mem } from '../side/places';
import { seqOf } from '../steps';

const ROW_GUESS = 34; // height of a row not measured yet
const OVERSCAN = 900;

// The rows of a long transcript, drawn only where they can be seen. Heights are measured as rows appear (each
// row wrapper contains its children's margins); the browser's scroll anchoring keeps the view still when a row
// above it changes height, and Still when rows come in above it. At the bottom, new rows keep the view there; but when the
// user opens or unfolds something, the line they clicked stays where it was.
// place: the line of the chat to show first, when the user came for it; times: again when this changes. end: told whether the view stands at the bottom.
// off: that line began so far below the top of the view. mem: told the line at the top, null at the bottom.
export function Transcript<R extends { key: string }>({ rows, draw, empty, after: tail, place, off = 12, mem, times = 0, end: atEnd }: { rows: readonly R[]; draw(row: R): React.ReactNode; empty: React.ReactNode; after?: React.ReactNode; place?: number; off?: number; mem?: Mem; times?: number; end?: { current: boolean } }) {
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [view, setView] = useState<View>({ top: 0, height: 800, at: [] });
  const [, measured] = useReducer((n: number) => n + 1, 0);
  const stick = useRef(true); // at the bottom: new rows keep it there
  // Only the user's own scrolling leaves the bottom: a row that grows later (an image that loads) or the browser's
  // scroll anchoring also scroll the box, and must not unstick it.
  const user = useRef({ at: 0, dragging: false });
  const touched = () => (user.current.at = performance.now());
  const frame = useRef(0);
  const anchor = useRef<{ el: Element; top: number; until: number } | null>(null);
  // Puts the line the user clicked back where it was, for a moment after the click (heights settle late).
  const hold = () => {
    const a = anchor.current;
    const b = box.current;
    if (!a || !b) return;
    if (!a.el.isConnected || performance.now() > a.until) {
      anchor.current = null;
      return;
    }
    const delta = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(delta) >= 1) b.scrollTop += delta;
  };
  const observer = useMemo(
    () =>
      new ResizeObserver((entries) => {
        let changed = false;
        for (const e of entries) {
          const el = e.target as HTMLElement;
          const key = el.dataset.key;
          if (!key || !el.isConnected) continue;
          const h = e.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height; // not rounded: no drift
          if (heights.current.get(key) !== h) {
            heights.current.set(key, h);
            changed = true;
          }
        }
        if (changed) measured();
        hold();
      }),
    [],
  );
  const sizes = rows.map((r) => heights.current.get(r.key) ?? ROW_GUESS);
  // Where the view is among the rows of now: at its bottom, or where the rows went that it showed.
  const topOf = (i: number) => sizes.slice(0, i).reduce((y, h) => y + h, 0);
  let top = stick.current ? Math.max(0, topOf(rows.length) - view.height) : view.top;
  for (const { key, y } of stick.current ? [] : view.at) {
    const i = rows.findIndex((r) => r.key === key);
    if (i < 0) continue;
    top += topOf(i) - y;
    break;
  }
  const { start, end, before, after } = windowRange(sizes, top, view.height, OVERSCAN);
  const now = useRef({ rows, sizes });
  now.current = { rows, sizes };
  const look = (b: HTMLElement) => {
    const at: View['at'] = [];
    const { rows, sizes } = now.current;
    for (let i = 0, y = 0; i < rows.length && at.length < 20; y += sizes[i++]!) if (y + sizes[i]! > b.scrollTop && stays(rows[i]!.key)) at.push({ key: rows[i]!.key, y });
    setView({ top: b.scrollTop, height: b.clientHeight, at });
    if (mem && b.clientHeight) mem.current = stick.current ? null : lineAt(b);
  };
  // The rows from the one under the pointer on, else from the first in view: the first of them that is still there after the
  // change stays where it was.
  const pointer = useRef<number | null>(null);
  const spots = (): Spot[] => {
    const b = box.current;
    if (anchor.current && performance.now() > anchor.current.until) anchor.current = null;
    if (!b || stick.current || anchor.current) return [];
    const { top, bottom } = b.getBoundingClientRect();
    const all = [...b.querySelectorAll<HTMLElement>('[data-key]')].map((el) => ({ key: el.dataset.key!, top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }));
    const seen = all.filter((r) => r.bottom > top && r.top < bottom && stays(r.key));
    const y = pointer.current;
    const under = y === null ? 0 : seen.findIndex((r) => r.bottom > y);
    return [...seen.slice(Math.max(0, under)), ...seen.slice(0, Math.max(0, under)).reverse()];
  };
  const back = (was: Spot[]) => {
    const b = box.current;
    if (!b || !was.length) return;
    const els = new Map([...b.querySelectorAll<HTMLElement>('[data-key]')].map((el) => [el.dataset.key, el]));
    const spot = was.find((s) => els.has(s.key));
    const moved = spot ? els.get(spot.key)!.getBoundingClientRect().top - spot.top : 0;
    if (Math.abs(moved) >= 1) b.scrollTop += moved;
  };

  useLayoutEffect(() => {
    const b = box.current;
    if (anchor.current) hold();
    else if (b && stick.current) b.scrollTop = b.scrollHeight;
    // After a jump the rows at the top come only now: the line is taken from what stands there, not from what did.
    if (mem && b?.clientHeight && !stick.current) mem.current = lineAt(b);
    if (atEnd) atEnd.current = stick.current;
  });
  const goal = place === undefined ? -1 : rows.findLastIndex((r) => seqOf(r.key) <= place);
  const went = useRef('');
  useLayoutEffect(() => {
    if (goal < 0 || went.current === `${place} ${times}`) return;
    went.current = `${place} ${times}`;
    stick.current = false;
    let [tries, next] = [0, 0];
    // More than once: rows get their height only when they are drawn.
    const go = () => {
      const b = box.current;
      if (!b) return;
      const el = b.querySelector('.here');
      if (el) b.scrollTop += el.getBoundingClientRect().top - b.getBoundingClientRect().top - off;
      else b.scrollTop = now.current.sizes.slice(0, now.current.rows.findLastIndex((r) => seqOf(r.key) <= place!)).reduce((y, h) => y + h, 0);
      look(b);
      if (++tries < 12) next = requestAnimationFrame(go);
    };
    go();
    return () => cancelAnimationFrame(next);
  }, [goal, place, times]);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    look(b);
    const ro = new ResizeObserver(() => look(b));
    ro.observe(b);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      className="scroll cvs"
      tabIndex={0}
      ref={box}
      onClickCapture={(e) => {
        // Opening a line or "show all": the view follows the clicked line, not the bottom.
        const el = (e.target as Element).closest('[aria-expanded], .more');
        if (!el) return;
        stick.current = false;
        anchor.current = { el, top: el.getBoundingClientRect().top, until: performance.now() + 1000 };
      }}
      onWheel={() => {
        anchor.current = null;
        touched();
      }}
      onKeyDown={() => {
        anchor.current = null;
        touched();
      }}
      onTouchMove={touched}
      onPointerMove={(e) => (pointer.current = e.clientY)}
      onPointerLeave={() => (pointer.current = null)}
      onPointerDown={() => (user.current.dragging = true)}
      onPointerUp={() => (user.current.dragging = false)}
      onPointerCancel={() => (user.current.dragging = false)}
      onLoadCapture={(e) => {
        // An image that loads after the bottom was reached keeps the view at the bottom.
        const b = box.current;
        if (b && stick.current && !anchor.current && (e.target as Element).tagName === 'IMG') b.scrollTop = b.scrollHeight;
      }}
      onScroll={(e) => {
        const b = e.currentTarget;
        const atBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
        if (atBottom) stick.current = true;
        else if (user.current.dragging || performance.now() - user.current.at < 600) stick.current = false;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => look(b));
      }}
    >
      <div className="cvw">
        <Still before={spots} after={back} />
        <div style={{ height: before }} aria-hidden="true" />
        {rows.slice(start, end).map((row, i) => (
          <div
            key={row.key}
            className={start + i === goal ? 'here' : undefined}
            data-key={row.key}
            ref={(el) => {
              if (!el) return;
              observer.observe(el);
              return () => observer.unobserve(el);
            }}
          >
            {draw(row)}
          </div>
        ))}
        <div style={{ height: after }} aria-hidden="true" />
        {!rows.length && empty}
        {tail}
      </div>
    </div>
  );
}

// The line at the top of the view, as it stands on the page: the heights of rows that have just come in are still guesses.
function lineAt(b: HTMLElement): Mem['current'] {
  const { top } = b.getBoundingClientRect();
  for (const el of b.querySelectorAll<HTMLElement>('[data-key]')) {
    const r = el.getBoundingClientRect();
    if (r.bottom > top && stays(el.dataset.key!) && seqOf(el.dataset.key!)) return { seq: seqOf(el.dataset.key!), off: r.top - top };
  }
  return null;
}

// The place of missing lines (Gap.tsx) moves with them.
const stays = (key: string) => !key.includes('/gap:');

interface View {
  top: number;
  height: number;
  at: { key: string; y: number }[]; // the rows from the top of it on, and where they began
}
interface Spot {
  key: string;
  top: number;
}

// Measures right before React changes the page, and right after it.
class Still extends Component<{ before(): Spot[]; after(was: Spot[]): void }> {
  override getSnapshotBeforeUpdate(): Spot[] {
    return this.props.before();
  }
  override componentDidUpdate(_props: unknown, _state: unknown, was: Spot[]): void {
    this.props.after(was);
  }
  override render(): null {
    return null;
  }
}
