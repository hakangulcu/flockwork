// The lines of one changed file, on which he writes comments: a press on a line, or a drag over the numbers for several. For the
// keys all of it is one stop of Tab: the arrows go from line to line, Shift with them takes several, Enter writes. Only the block
// of lines in which something changes is drawn again, so that a file of thousands of lines stays as fast as one of ten.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { FileDiff, MergeCommits, MergeFile } from '../../../shared/protocol';
import { DIFF_LINES, useUnfolded } from '../../components/chat';
import { Button } from '../../components/parts';
import { commentOn, isOf, picked, placeOf, rowsOf, type Comment, type Range, type Row } from './comments';
import { focusNote, holding, intoView, Loose, Note } from './Note';
import { newId, type Acts } from './useComments';

const BLOCK = 50;

export interface ChangeLinesProps {
  id: string; // what he unfolded is kept by it
  diff: FileDiff;
  file: MergeFile;
  at: MergeCommits;
  into?: string;
  comments: readonly Comment[]; // of this file, also the one he writes now
  writing: string | null;
  acts: Acts;
}

export const ChangeLines = memo(function ChangeLines({ id, diff, file, at, into, comments, writing, acts }: ChangeLinesProps) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(diff), [diff]);
  const [unfolded, unfold] = useUnfolded(id);
  const [stands, setCur] = useState(0); // the line that has the keys
  const [mark, setMark] = useState<{ from: number; to: number } | null>(null); // several, before he writes on them
  const drags = useRef(false);
  const reads = useRef(false); // letters were marked: this press only takes that away

  // Not again for each letter that he types.
  const spots = comments.map((c) => `${c.id} ${c.side} ${c.line} ${c.code.length}`).join('\n');
  const places = useMemo(() => new Map(comments.map((c) => [c.id, placeOf(rows, c, at)])), [rows, at, spots]); // eslint-disable-line react-hooks/exhaustive-deps
  const below = Math.max(-1, ...[...places.values()].map((p) => p?.to ?? -1));
  const all = unfolded || below >= DIFF_LINES;
  useEffect(() => {
    if (all && !unfolded) unfold(true); // it stays so when that comment is taken away
  }, [all, unfolded, unfold]);
  const blocks = useMemo(() => blocksOf(all ? rows : rows.slice(0, DIFF_LINES)), [rows, all]);
  const end = (all ? rows.length : Math.min(rows.length, DIFF_LINES)) - 1;
  const cur = Math.min(stands, end);
  useEffect(() => setMark(null), [rows]); // other lines now
  const loose = comments.filter((c) => !places.get(c.id));
  const chosen = mark && rows[mark.from] ? picked(rows, mark.from, mark.to) : null;

  const rowAt = (i: number) => box.current?.querySelector<HTMLElement>(`[data-i="${i}"]`);
  const hold = (i: number, change: () => void) => holding(() => rowAt(i), change);
  const now = useRef({ places, comments, writing, rows });
  now.current = { places, comments, writing, rows };
  const write = (r: Range, pressed = false) => {
    const { places, comments } = now.current;
    const there = comments.find((c) => ((p) => p && p.side === r.side && p.from === r.from && p.to === r.to)(places.get(c.id)));
    const c = there ?? { ...commentOn(rows, r, file, at, into), id: newId(), text: '' };
    hold(r.to, () => {
      setMark(null);
      setCur(r.to);
      acts.write(c);
    });
    focusNote(c.id, pressed);
  };
  const go = (i: number, several: boolean) => {
    const to = Math.min(Math.max(i, 0), end);
    flushSync(() => {
      setMark(several ? { from: mark?.from ?? cur, to } : null);
      setCur(to);
    });
    const el = rowAt(to);
    el?.focus({ preventScroll: true });
    if (el) intoView(el);
  };
  // The field that is open takes more lines, and what he wrote in it stays.
  const stretch = (i: number) => {
    const c = comments.find((x) => x.id === writing);
    const p = c && places.get(c.id);
    if (!c || !p) return write(picked(rows, cur, i));
    const r = picked(rows, i < p.from ? p.to : p.from, i);
    const next = { ...c, ...commentOn(rows, r, file, at, into) };
    hold(i, () => {
      setCur(r.to);
      acts.write(next);
      acts.put(next);
    });
    focusNote(c.id);
  };

  const target = (e: { target: EventTarget }) => {
    const el = (e.target as Element).closest?.('[data-i], .t-note');
    return el instanceof HTMLElement && el.dataset.i !== undefined ? Number(el.dataset.i) : null;
  };
  const isNumber = (e: MouseEvent) => !!(e.target as Element).closest('i, span');
  const down = (e: MouseEvent) => {
    const i = target(e);
    if (i === null || e.button !== 0) return;
    if (e.shiftKey) return e.preventDefault(); // it takes lines, not letters
    reads.current = !getSelection()?.isCollapsed;
    if (!isNumber(e)) return; // here he can mark and copy the code
    e.preventDefault();
    drags.current = true;
    setMark({ from: i, to: i });
  };
  const over = (e: MouseEvent) => {
    if (!drags.current) return;
    const i = target(e);
    if (i !== null) setMark((m) => m && { ...m, to: i });
  };
  const up = useRef(write);
  up.current = write;
  const marked = useRef(chosen);
  marked.current = chosen;
  useEffect(() => {
    const letGo = () => {
      if (!drags.current) return;
      drags.current = false;
      if (marked.current) up.current(marked.current, true);
    };
    document.addEventListener('mouseup', letGo);
    return () => document.removeEventListener('mouseup', letGo);
  }, []);
  const click = (e: MouseEvent) => {
    const i = target(e);
    if (i === null) return;
    if (e.shiftKey) return stretch(i);
    if (isNumber(e)) return; // done as he let go
    if (e.detail > 1 || reads.current || !getSelection()?.isCollapsed) return; // the field of a first press goes by itself (Note)
    write(picked(rows, i, i), true);
  };
  const keys = (e: KeyboardEvent) => {
    if (target(e) === null || e.altKey || e.metaKey || e.ctrlKey) return;
    const to = { ArrowDown: cur + 1, ArrowUp: cur - 1, PageDown: cur + 20, PageUp: cur - 20, Home: 0, End: Infinity }[e.key];
    if (to !== undefined) go(to, e.shiftKey);
    else if (e.key === 'Enter' || e.key === ' ') write(chosen ?? picked(rows, cur, cur));
    else if (e.key === 'Escape' && mark) setMark(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Stable, so that a block is drawn again only for what is in it.
  const leave = useCallback((c: Comment) => {
    const p = now.current.places.get(c.id);
    const el = p && box.current?.querySelector<HTMLElement>(`[data-i="${p.to}"]`);
    if (!p || !el) return;
    setCur(p.to);
    el.focus({ preventScroll: true });
  }, []);

  return (
    <div className="diff t-change" ref={box}>
      {loose.map((c) => (
        <Loose key={c.id} c={c} why={`Its lines changed since, or are not in ${diff.truncated ? 'what shows of the change' : 'the change'} any more. This is the code you wrote it on.`} writing={writing === c.id} acts={acts} />
      ))}
      {rows.length > 0 && <p className="t-hint">Press a line to comment on it, or drag over the numbers for several.</p>}
      <div className="dl" role="group" aria-label={`Lines of ${file.path}. The arrows go from line to line, with Shift they take several, Enter writes a comment.`} data-drags={!!mark || undefined} onMouseDown={down} onMouseOver={over} onClick={click} onFocus={(e) => setCur((was) => target(e) ?? was)} onKeyDown={keys}>
        {blocks.map(({ first, gap, rows: own }) => {
          const last = first + own.length - 1;
          const inIt = (p: { from: number; to: number } | null | undefined) => !!p && p.from <= last && p.to >= first;
          const notes = comments.filter((c) => ((p) => p && p.to >= first && p.to <= last)(places.get(c.id)));
          const lines = [...places.values()].filter(inIt).map((p) => `${p!.from} ${p!.to} ${p!.side}`);
          return (
            <Block
              key={first}
              rows={own}
              first={first}
              gap={gap}
              cur={cur >= first && cur <= last ? cur : -1}
              mark={inIt(chosen) ? `${chosen!.from} ${chosen!.to} ${chosen!.side}` : ''}
              lines={lines.join()}
              notes={notes.length ? notes : NONE}
              places={notes.length ? places : null}
              writing={notes.some((c) => c.id === writing) ? writing : null}
              acts={acts}
              onLeave={leave}
            />
          );
        })}
      </div>
      {!all && rows.length > DIFF_LINES && (
        <Button small className="more" onClick={() => unfold(true)}>
          Show all {rows.length} lines
        </Button>
      )}
      {diff.truncated && <p className="note">The rest of this diff was too long to keep.</p>}
    </div>
  );
});
const NONE: readonly Comment[] = [];

// gap: lines of the file are left out in front of it.
function blocksOf(rows: readonly Row[]): { first: number; gap: boolean; rows: Row[] }[] {
  const out: ReturnType<typeof blocksOf> = [];
  rows.forEach((r, i) => {
    const last = out.at(-1);
    if (last && last.rows.length < BLOCK && last.rows[0]!.hunk === r.hunk) last.rows.push(r);
    else out.push({ first: i, gap: !!last && last.rows[0]!.hunk !== r.hunk, rows: [r] });
  });
  return out;
}

// mark, lines: "from to side" of what he marks now, and of what has a comment; as text, so that the same is the same.
interface BlockProps {
  rows: readonly Row[];
  first: number;
  gap: boolean;
  cur: number;
  mark: string;
  lines: string;
  notes: readonly Comment[];
  places: ReadonlyMap<string, Range | null> | null;
  writing: string | null;
  acts: Acts;
  onLeave(c: Comment): void;
}
const holds = (all: string) => {
  const ranges = all.split(',').filter(Boolean).map((x) => x.split(' '));
  return (r: Row, i: number) => ranges.some(([from, to, side]) => i >= Number(from) && i <= Number(to) && isOf(r, side as Range['side']));
};
const SAYS = { ' ': 'Line', '+': 'Added line', '-': 'Removed line' };

const Block = memo(function Block({ rows, first, gap, cur, mark, lines, notes, places, writing, acts, onLeave }: BlockProps) {
  const [marked, noted] = [holds(mark), holds(lines)];
  return (
    <div>
      {gap && <div className="gap">⋯</div>}
      {rows.flatMap((r, j) => {
        const i = first + j;
        const is = [r.k === '+' ? 'a' : r.k === '-' ? 'd' : '', marked(r, i) ? 'on' : '', noted(r, i) ? 'noted' : ''].filter(Boolean).join(' ');
        const under = notes.filter((c) => places!.get(c.id)!.to === i);
        // One flat list: a line stays the same one, with the letters marked in it, when a comment comes or goes below it.
        return [
          <div key={i} data-i={i} className={is || undefined} role="button" tabIndex={i === cur ? 0 : -1} aria-label={`${SAYS[r.k]} ${r.k === '-' ? r.o : r.n}: ${r.text.trim() || 'empty'}`}>
            <i>{r.k === '+' ? '' : r.o}</i>
            <i>{r.k === '-' ? '' : r.n}</i>
            <span>{r.k}</span>
            <pre>{r.text}</pre>
          </div>,
          ...under.map((c) => <Note key={c.id} c={c} writing={writing === c.id} acts={acts} onLeave={() => onLeave(c)} />),
        ];
      })}
    </div>
  );
});
