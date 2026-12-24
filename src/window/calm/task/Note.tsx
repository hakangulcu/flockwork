// One comment of his on lines of a change: its field while he writes, and his words as they will go. Both take the same room, so
// that nothing moves between them. And one whose lines are not to be shown: with the code that it was written on.
import { useLayoutEffect, useRef, useState, type FocusEvent } from 'react';
import { flushSync } from 'react-dom';
import { linesOf, quoteOf, type Comment } from './comments';
import type { Acts } from './useComments';

// Just into sight, and no further: what he reads stays where it is when there is room.
export function intoView(el: Element): void {
  const box = el.closest('.scroll');
  if (!box) return;
  const [a, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
  if (a.bottom + 12 > b.bottom) box.scrollTop += Math.min(a.bottom + 12 - b.bottom, a.top - b.top);
  else if (a.top < b.top) box.scrollTop += a.top - b.top;
}

// What he pressed stays under his pointer, whatever shuts above it. of: also when it was drawn anew.
export function holding(of: () => Element | null | undefined, change: () => void): void {
  const was = of()?.getBoundingClientRect().top;
  const box = of()?.closest('.scroll');
  flushSync(change);
  const now = of()?.getBoundingClientRect().top;
  if (box && was !== undefined && now !== undefined && Math.abs(now - was) >= 1) box.scrollTop += now - was;
}

// The page moves for it only when no second press can follow: the line would not lie under the pointer any more.
const SECOND_PRESS = 500;
export function focusNote(id: string, pressed = false): void {
  const el = document.querySelector<HTMLElement>(`[data-note="${id}"] textarea`);
  if (!el) return;
  el.focus({ preventScroll: true });
  const show = () => document.activeElement === el && intoView(el.closest('[data-note]')!);
  if (pressed) setTimeout(show, SECOND_PRESS);
  else show();
}

// bare: its lines are named above it. onLeave: its field shut or it is gone, and the keys go back to its lines.
export function Note({ c, writing, acts, bare, onLeave }: { c: Comment; writing: boolean; acts: Acts; bare?: boolean; onLeave?(): void }) {
  const box = useRef<HTMLElement>(null);
  const on = linesOf(c);
  const leave = (gone: boolean) => {
    if (gone) acts.drop(c.id);
    acts.write(null);
    if (onLeave) onLeave();
    else box.current?.closest<HTMLElement>('.scroll')?.focus({ preventScroll: true });
  };
  // An empty field, as after a press by mistake, goes when he does: after his press has ended, so that nothing moves under it.
  const blur = (e: FocusEvent) => {
    if (!writing || c.text.trim() || box.current!.contains(e.relatedTarget) || document.activeElement === e.target) return; // the last: another app is in front
    const pressed = [...document.querySelectorAll(':active')].at(-1);
    const back = () => document.activeElement?.closest('[data-note]')?.getAttribute('data-note') === c.id; // his press led into it again, as when it takes more lines
    const shut = () => setTimeout(() => back() || holding(() => pressed, () => void acts.shut(c.id)));
    if (pressed) document.addEventListener('mouseup', shut, { once: true });
    else shut();
  };
  return (
    <section ref={box} className="t-note" role="group" aria-label={`Your comment on ${on}`} data-note={c.id} onBlur={blur}>
      {!bare && c.code.length > 1 && <p className="t-quiet">{on[0]!.toUpperCase() + on.slice(1)}</p>}
      {writing ? <Field c={c} label={`What should change at ${on}`} acts={acts} onDone={() => leave(false)} /> : <p className="t-noted">{c.text}</p>}
      <div className="t-acts">
        {writing ? (
          <button title="Enter does the same; Shift+Enter begins a new line" onClick={() => leave(false)}>
            Done
          </button>
        ) : (
          <button
            aria-label={`Change your comment on ${on}`}
            onClick={() => {
              acts.write(c);
              requestAnimationFrame(() => focusNote(c.id));
            }}
          >
            Change
          </button>
        )}
        <button aria-label={`Remove your comment on ${on}`} onClick={() => leave(true)}>
          Remove
        </button>
      </div>
    </section>
  );
}

function Field({ c, label, acts, onDone }: { c: Comment; label: string; acts: Acts; onDone(): void }) {
  const [text, setText] = useState(c.text);
  const box = useRef<HTMLTextAreaElement>(null);
  // The list was made anew under him: he writes on in it. Not when he is in another field by now.
  useLayoutEffect(() => {
    const el = box.current!;
    el.setSelectionRange(el.value.length, el.value.length);
    if (!document.activeElement?.matches('input, textarea, select, [contenteditable]')) el.focus({ preventScroll: true });
  }, []);
  // It grows as he writes: its end stays in sight.
  const first = useRef(text);
  useLayoutEffect(() => {
    if (first.current !== text) intoView(box.current!.closest('[data-note]')!);
    first.current = text;
  }, [text]);
  return (
    <textarea
      ref={box}
      rows={1}
      value={text}
      aria-label={label}
      placeholder="What should change here?"
      onChange={(e) => {
        setText(e.target.value);
        acts.put({ ...c, text: e.target.value });
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !(e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey))) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) onDone();
      }}
    />
  );
}

// why: what became of its lines, or nothing where no line shows at all.
export function Loose({ c, why, file, writing, acts }: { c: Comment; why?: string; file?: boolean; writing: boolean; acts: Acts }) {
  const { lines, more } = quoteOf(c.code);
  const on = linesOf(c);
  return (
    <div className="t-loose">
      {file && <code>{c.path}</code>}
      {why && <p className="t-quiet">{why}</p>}
      <p className="t-quiet">{on[0]!.toUpperCase() + on.slice(1)}</p>
      <pre tabIndex={0} aria-label={`The code that you wrote it on, ${on}`}>
        {lines.join('\n')}
        {more > 0 && `\n… ${more} more lines`}
      </pre>
      <Note c={c} writing={writing} acts={acts} bare />
    </div>
  );
}
