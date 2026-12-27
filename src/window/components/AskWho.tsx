// The way to "Who heard this?" from the lines of a chat, or the letters of two: a right click on one, and Cmd+K while words of one are
// marked. A line is an element with `data-key`, and what stands in the record of it is in its parts with `data-said`: names, times and
// buttons are never asked with. He asks with the words that he marked there, else with the sentence that he points at: that is marked
// then, so that he sees what he asks.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canHear } from '../../shared/heard';
import { askedIn, sentenceAt, shownAt, wholeWord, withoutStop } from '../said';
import { seqOf } from '../steps';
import { Menu } from './parts';

export const TOO_FEW = 'Mark a little more: with so few letters it would be found everywhere.';

interface Place {
  el: HTMLElement;
  textOf(key: string): string | null;
  onAsk(key: string, text: string): void;
}
const places = new Set<Place>();

// textOf: what stands in that line in the record; null: nobody said it, so there is nothing to ask. mark: words that are marked in a line,
// where he came for them.
export function AskWho({ textOf, onAsk, mark, children }: { textOf(key: string): string | null; onAsk(key: string, text: string): void; mark?: { seq: number; words: string }; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const now = useRef({ textOf, onAsk });
  now.current = { textOf, onAsk };
  const [menu, setMenu] = useState<{ x: number; y: number; key: string; text: string | null; seen: string } | null>(null);
  useEffect(() => {
    const me: Place = { el: box.current!, textOf: (k) => now.current.textOf(k), onAsk: (k, t) => now.current.onAsk(k, t) };
    places.add(me);
    return () => void places.delete(me);
  }, []);
  // As the browser marks words, but it is no mark of his: the keys and what he marks himself stay his.
  useEffect(() => {
    if (!mark || !('highlights' in CSS)) return;
    let had: Range | null = null;
    const look = () => {
      if (had && !had.collapsed && had.startContainer.isConnected) return;
      had = null;
      for (const el of box.current!.querySelectorAll<HTMLElement>('[data-key]')) if (seqOf(el.dataset.key!) === mark.seq) had ??= rangeOf(el, mark.words);
      if (had) CSS.highlights.set('heard', new Highlight(had));
    };
    look();
    const watch = new MutationObserver(look); // only the lines in sight are drawn
    watch.observe(box.current!, { childList: true, subtree: true });
    return () => {
      watch.disconnect();
      CSS.highlights.delete('heard');
    };
  }, [mark?.seq, mark?.words]); // eslint-disable-line react-hooks/exhaustive-deps
  const right = (e: MouseEvent) => {
    const at = e.target as HTMLElement;
    const row = at.closest<HTMLElement>('[data-key]');
    // A letter is a line also where a press on it opens it.
    const record = row && !at.closest('button:not(.k-line, .s-letter, .ref), a, input, textarea, img') ? textOf(row.dataset.key!) : null;
    if (!row || !record) return;
    const mark = markOf(row);
    const means = mark ?? pointedAt(row, e.clientX, e.clientY);
    if (!means) return;
    // Words that cannot be found in the record for sure are not asked. Where he only pointed, or marked all that shows of the line, he
    // means the line: all of it is marked then, and asked.
    const found = askedIn(record, means.all, means.from, means.to);
    const line = found === null && (!mark || (means.from === 0 && means.to === means.all.length)) ? lineIn(row) : null;
    (line ?? means).show(); // he sees what it is asked with
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, key: row.dataset.key!, text: line ? withoutStop(record) : found, seen: line ? line.seen : means.all.slice(means.from, means.to) });
  };
  const text = menu?.text;
  const few = !!text && !canHear(text);
  return (
    <div style={{ display: 'contents' }} ref={box} onContextMenu={right}>
      {children}
      {menu &&
        createPortal(
          <Menu
            label="More of these words"
            at={menu}
            items={[...(text ? [{ label: 'Who heard this?', disabled: few, title: few ? TOO_FEW : undefined, onPick: () => onAsk(menu.key, text) }, 'line' as const] : []), { label: 'Copy', keys: '⌘C', onPick: () => void navigator.clipboard.writeText(menu.seen).catch(() => {}) }]}
            onClose={() => setMenu(null)}
          />,
          document.body,
        )}
    </div>
  );
}

// Words in one part of a line that is said: all that shows of it, and from where to where they stand there.
interface Means {
  all: string;
  from: number;
  to: number;
  show(): void; // marks them
}
const SAID = '[data-said]';

// What he marked in this line, whole words of it. A mark over two lines counts for the one where it begins, and one that runs over a
// name, a time or a button ends there.
function markOf(row: Element): Means | null {
  const mark = getSelection();
  if (!mark?.rangeCount || mark.isCollapsed) return null;
  const range = mark.getRangeAt(0);
  if (!row.contains(range.startContainer)) return null;
  for (const part of partsOf(row)) {
    const { text, all } = textIn(part);
    const his = all.filter((t) => range.intersectsNode(t.node)).map((t) => [t.from + (t.node === range.startContainer ? range.startOffset : 0), t.from + (t.node === range.endContainer ? range.endOffset : t.node.length)] as const);
    if (!his.length) continue;
    const [first, last] = [his[0]![0], his.at(-1)![1]];
    const words = text.slice(first, last);
    if (!words.trim()) continue;
    const from = first + words.length - words.trimStart().length;
    const to = first + words.trimEnd().length;
    return meansOf(part, wholeWord(text, from)[0], wholeWord(text, to)[1]);
  }
  return null;
}
const partsOf = (row: Element): Element[] => [...row.querySelectorAll(SAID)];
function meansOf(part: Element, from: number, to: number): Means {
  const { text, range } = textIn(part);
  const show = () => {
    const r = range(from, to);
    getSelection()!.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
  };
  return { all: text, from, to, show };
}

// All that shows of what was said in this line.
function lineIn(row: Element): { seen: string; show(): void } {
  const parts = partsOf(row).map(textIn).filter((p) => p.text.trim());
  const show = () => {
    const [a, b] = [parts[0]!.all[0]!.node, parts.at(-1)!.all.at(-1)!.node];
    getSelection()!.setBaseAndExtent(a, 0, b, b.length);
  };
  return { seen: parts.map((p) => p.text).join('\n'), show };
}

// With what he marked in this line of the record; null: nothing, or it cannot be found there for sure.
export function markedIn(row: Element, record: string): string | null {
  const means = markOf(row);
  return means && askedIn(record, means.all, means.from, means.to);
}

// What he can ask with now, wherever words are marked: for Cmd+K.
export function markedNow(): { text: string; ask(): void } | null {
  const mark = getSelection();
  const from = mark?.rangeCount && !mark.isCollapsed ? mark.getRangeAt(0).startContainer : null;
  const row = (from instanceof Element ? from : from?.parentElement)?.closest<HTMLElement>('[data-key]');
  const place = row && [...places].find((p) => p.el.contains(row));
  const record = place && place.textOf(row.dataset.key!);
  const text = record && markedIn(row, record);
  return text && canHear(text) ? { text, ask: () => place!.onAsk(row!.dataset.key!, text) } : null;
}

// The sentence at this place of the page.
function pointedAt(row: Element, x: number, y: number): Means | null {
  const at = document.caretPositionFromPoint(x, y);
  const part = at?.offsetNode.parentElement?.closest(SAID);
  if (!at || !part || !row.contains(part)) return null;
  const { text, all } = textIn(part);
  const here = all.find((t) => t.node === at.offsetNode);
  if (!here) return null;
  const [from, to] = sentenceAt(text, here.from + at.offset);
  return to > from ? meansOf(part, from, to) : null;
}

// The text of an element without what the app writes into it, each paragraph, cell and line of code on a line of its own, and a part
// of it as a range of the page.
function textIn(el: Element) {
  const all: { node: Text; from: number }[] = [];
  let text = '';
  let block: Element | null = null;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => (n instanceof Element ? (n.matches('.cbh, .box, .said') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT));
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const own = blockOf(el, n);
    if (block && own !== block) text += '\n';
    block = own;
    all.push({ node: n, from: text.length });
    text += n.data;
  }
  const range = (from: number, to: number): Range => {
    const [a, b] = [all.findLast((t) => t.from <= from)!, all.findLast((t) => t.from < to)!];
    const r = document.createRange();
    r.setStart(a.node, from - a.from);
    r.setEnd(b.node, Math.min(to - b.from, b.node.length));
    return r;
  };
  return { text, all, range };
}
function blockOf(el: Element, node: Node): Element {
  let block = node.parentElement!;
  while (block !== el && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement!;
  return block;
}
// Where these words stand in a line: in what was said, or in a command and what it printed, once that is open.
export function rangeOf(row: Element, words: string): Range | null {
  for (const part of [...partsOf(row), ...row.querySelectorAll('.detail pre')]) {
    const { text, range } = textIn(part);
    const at = shownAt(text, words);
    if (at) return range(...at);
  }
  return null;
}
