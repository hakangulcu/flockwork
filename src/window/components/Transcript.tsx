// The scrolling list of rows that a chat's messages and the drawn terminal share.
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { windowRange } from '../rows';
import { seqOf } from '../steps';

const ROW_GUESS = 34; // height of a row not measured yet
const OVERSCAN = 900;

// The rows of a long transcript, drawn only where they can be seen. Heights are measured as rows appear (each
// row wrapper contains its children's margins); the browser's scroll anchoring keeps the view still when a row
// above it changes height. At the bottom, new rows keep the view there; but when the user opens or unfolds
// something, the line they clicked stays where it was.
// place: the line of the chat to show first, when the user came for it.
export function Transcript<R extends { key: string }>({ rows, draw, empty, after: tail, place }: { rows: readonly R[]; draw(row: R): React.ReactNode; empty: React.ReactNode; after?: React.ReactNode; place?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [view, setView] = useState({ top: 0, height: 800 });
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
  const { start, end, before, after } = windowRange(sizes, view.top, view.height, OVERSCAN);

  useLayoutEffect(() => {
    const b = box.current;
    if (anchor.current) hold();
    else if (b && stick.current) b.scrollTop = b.scrollHeight;
  });
  const goal = place === undefined ? -1 : rows.findLastIndex((r) => seqOf(r.key) <= place);
  const went = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (goal < 0 || went.current === place) return;
    went.current = place;
    stick.current = false;
    let [tries, next] = [0, 0];
    // More than once: rows get their height only when they are drawn.
    const go = () => {
      const b = box.current;
      if (!b) return;
      const el = b.querySelector('.here');
      if (el) b.scrollTop += el.getBoundingClientRect().top - b.getBoundingClientRect().top - 12;
      else b.scrollTop = goal * ROW_GUESS;
      setView({ top: b.scrollTop, height: b.clientHeight });
      if (++tries < 12) next = requestAnimationFrame(go);
    };
    go();
    return () => cancelAnimationFrame(next);
  }, [goal, place]);
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    setView({ top: b.scrollTop, height: b.clientHeight });
    const ro = new ResizeObserver(() => setView({ top: b.scrollTop, height: b.clientHeight }));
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
        frame.current = requestAnimationFrame(() => setView({ top: b.scrollTop, height: b.clientHeight }));
      }}
    >
      <div className="cvw">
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
