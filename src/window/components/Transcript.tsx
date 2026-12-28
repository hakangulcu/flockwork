// The scrolling list of rows that a chat's messages and the drawn terminal share.
import { Component, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Follow } from '../follow';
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
// off: that line began so far below the top of the view. to: the words in it that he came for: when they would stand below the view, they show
// and not its beginning. mem: told the line at the top, null at the bottom.
export function Transcript<R extends { key: string }>({ rows, draw, empty, after: tail, place, off = 12, to, mem, times = 0, end: atEnd }: { rows: readonly R[]; draw(row: R): React.ReactNode; empty: React.ReactNode; after?: React.ReactNode; place?: number; off?: number; to?(row: Element): Range | null; mem?: Mem; times?: number; end?: { current: boolean } }) {
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [view, setView] = useState<View>({ top: 0, height: 800, at: [] });
  const [, measured] = useReducer((n: number) => n + 1, 0);
  const [stick] = useState(() => new Follow(measured)); // stick.current: at the bottom, new rows keep it there
  const touched = (up: boolean) => {
    anchor.current = null;
    if (stick.touched(up) && box.current) look(box.current);
  };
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
    if (Math.abs(delta) >= 1) stick.to(b, b.scrollTop + delta);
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
    if (!b || stick.current || stick.coming || anchor.current) return [];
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
    if (Math.abs(moved) >= 1) stick.to(b, b.scrollTop + moved);
  };

  useLayoutEffect(() => {
    const b = box.current;
    if (anchor.current) hold();
    else if (b) stick.drawn(b);
    // After a jump the rows at the top come only now: the line is taken from what stands there, not from what did.
    // Until the rows of `place` are here, the line that he left stays the one to keep.
    if (mem && b?.clientHeight && !(stick.current && place !== undefined && goal < 0)) mem.current = stick.current ? null : lineAt(b);
    if (atEnd) atEnd.current = stick.current;
  });
  const goal = place === undefined ? -1 : rows.findLastIndex((r) => seqOf(r.key) <= place);
  const went = useRef('');
  useLayoutEffect(() => {
    if (goal < 0 || went.current === `${place} ${times}`) return;
    went.current = `${place} ${times}`;
    const b = box.current!;
    stick.come(b, () => {
      const el = b.querySelector('.here');
      if (!el) {
        const at = now.current.rows.findLastIndex((r) => seqOf(r.key) <= place!);
        return at < 0 ? 0 : now.current.sizes.slice(0, at).reduce((y, h) => y + h, 0) - b.scrollTop;
      }
      const { top, height } = b.getBoundingClientRect();
      const begins = el.getBoundingClientRect().top;
      const words = to?.(el)?.getBoundingClientRect();
      return words && words.bottom - begins + off > height ? words.top - top - height / 3 : begins - top - off;
    });
    look(b);
  }, [goal, place, times]);
  // Wherever he types: he goes on with the chat then, and at its end it follows.
  useEffect(() => {
    const typed = () => box.current && stick.his(box.current);
    addEventListener('keydown', typed, true);
    return () => removeEventListener('keydown', typed, true);
  }, [stick]);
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
        stick.leave();
        anchor.current = { el, top: el.getBoundingClientRect().top, until: performance.now() + 1000 };
      }}
      onWheel={(e) => (stick.his(e.currentTarget), touched(e.deltaY < 0))}
      onKeyDown={(e) => touched(/^(PageUp|ArrowUp|Home)$/.test(e.key) || (e.key === ' ' && e.shiftKey))}
      onTouchMove={(e) => (stick.his(e.currentTarget), stick.touched(false))}
      onPointerMove={(e) => (pointer.current = e.clientY)}
      onPointerLeave={() => (pointer.current = null)}
      onPointerDownCapture={(e) => (stick.his(e.currentTarget), (stick.dragging = true))}
      onPointerUp={() => (stick.dragging = false)}
      onPointerCancel={() => (stick.dragging = false)}
      onLoadCapture={(e) => {
        // An image that loads after the bottom was reached keeps the view at the bottom.
        const b = box.current;
        if (b && !anchor.current && (e.target as Element).tagName === 'IMG') stick.drawn(b);
      }}
      onScroll={(e) => {
        const b = e.currentTarget;
        stick.scrolled(b);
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
