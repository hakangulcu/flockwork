// The way to "Who heard this?" from the lines of a chat, or the letters of two: a right click on one, and Cmd+K while words of one are
// marked. A line is an element with `data-key`. He asks with the words that he marked in it, else with the sentence that he points at:
// that is marked then, so that he sees what he asks.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canHear } from '../../shared/heard';
import { askedWith, placeOf, sentenceAt } from '../heard';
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
  const [menu, setMenu] = useState<{ x: number; y: number; key: string; text: string; seen: string } | null>(null);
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
      const row = [...box.current!.querySelectorAll<HTMLElement>('[data-key]')].find((el) => seqOf(el.dataset.key!) === mark.seq);
      had = row ? rangeOf(row, mark.words) : null;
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
    const record = row && !at.closest('button:not(.k-line, .s-letter), a, input, textarea, img, time, .k-by') ? textOf(row.dataset.key!) : null;
    if (!row || !record) return;
    const marked = markedIn(row);
    const sentence = marked ? '' : markSentence(row, e.clientX, e.clientY);
    if (!marked && !sentence) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, key: row.dataset.key!, text: askedWith(record, { marked, sentence }), seen: marked || sentence });
  };
  const few = !!menu && !canHear(menu.text);
  return (
    <div style={{ display: 'contents' }} ref={box} onContextMenu={right}>
      {children}
      {menu &&
        createPortal(
          <Menu
            label="More of these words"
            at={menu}
            items={[{ label: 'Who heard this?', disabled: few, title: few ? TOO_FEW : undefined, onPick: () => onAsk(menu.key, menu.text) }, 'line', { label: 'Copy', keys: '⌘C', onPick: () => void navigator.clipboard.writeText(menu.seen).catch(() => {}) }]}
            onClose={() => setMenu(null)}
          />,
          document.body,
        )}
    </div>
  );
}

// The words that he marked in this line. A mark over two lines counts for the one where it begins.
export function markedIn(row: Element): string {
  const mark = getSelection();
  if (!mark?.rangeCount || mark.isCollapsed) return '';
  const range = mark.getRangeAt(0).cloneRange();
  if (!row.contains(range.startContainer)) return '';
  if (!row.contains(range.endContainer)) range.setEndAfter(row.lastChild!);
  return range.toString().trim();
}

// What he can ask with now, wherever words are marked: for Cmd+K.
export function markedNow(): { text: string; ask(): void } | null {
  const mark = getSelection();
  const from = mark?.rangeCount && !mark.isCollapsed ? mark.getRangeAt(0).startContainer : null;
  const row = (from instanceof Element ? from : from?.parentElement)?.closest<HTMLElement>('[data-key]');
  const place = row && [...places].find((p) => p.el.contains(row));
  const marked = place ? markedIn(row) : '';
  const record = marked && place!.textOf(row!.dataset.key!);
  const text = record ? askedWith(record, { marked }) : '';
  return text && canHear(text) ? { text, ask: () => place!.onAsk(row!.dataset.key!, text) } : null;
}

function markSentence(row: HTMLElement, x: number, y: number): string {
  const at = document.caretPositionFromPoint(x, y);
  const node = at?.offsetNode;
  if (!node || node.nodeType !== Node.TEXT_NODE || !row.contains(node)) return '';
  // The paragraph, the cell or the line that it stands in: never two of them.
  let block = node.parentElement!;
  while (block !== row && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement!;
  const { text, all, range } = textIn(block);
  const here = all.find((t) => t.node === node);
  if (!here) return '';
  const [from, to] = sentenceAt(text, here.from + at!.offset);
  if (to <= from) return '';
  const r = range(from, to);
  getSelection()!.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
  return text.slice(from, to);
}

// The text of an element, and a part of it as a range of the page.
function textIn(el: Element) {
  const all: { node: Text; from: number }[] = [];
  let text = '';
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    all.push({ node: n, from: text.length });
    text += n.data;
  }
  const range = (from: number, to: number): Range => {
    const [a, b] = [all.findLast((t) => t.from <= from)!, all.findLast((t) => t.from < to)!];
    const r = document.createRange();
    r.setStart(a.node, from - a.from);
    r.setEnd(b.node, to - b.from);
    return r;
  };
  return { text, all, range };
}
function rangeOf(row: Element, words: string): Range | null {
  const { text, range } = textIn(row);
  const at = placeOf(text, words);
  return at && range(...at);
}
