// The percent among the tools of the map. A press on it opens the ways to look at the map at once.
import { useEffect, useRef, type Ref } from 'react';
import { useDrop } from '../../../components/parts';
import type { Fits } from './model';

const WAYS: readonly { way: Fits | 'full'; words: string; keys?: string }[] = [
  { way: 'all', words: 'Fit all', keys: '⌘0' },
  { way: 'width', words: 'Fit width', keys: '⇧⌘0' },
  { way: 'open', words: 'Fit the open one', keys: '⌥⌘0' },
  { way: 'full', words: '100 %' },
];

// size: the map writes the percent into it itself, in each frame. on: the way that stays on; hasOpen: something is open at the side.
export function Sizes({ size, on, hasOpen, onPick }: { size: Ref<HTMLButtonElement>; on(): Fits | null; hasOpen: boolean; onPick(way: Fits | 'full'): void }) {
  const { ref, open, setOpen } = useDrop<HTMLSpanElement>();
  const list = useRef<HTMLDivElement>(null);
  const all = () => [...(list.current?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
  useEffect(() => void (open && (all().find((b) => b.ariaChecked === 'true') ?? all()[0])?.focus()), [open]);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false);
    const at = all().indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    all().at(to % all().length)?.focus();
  };
  const now = open ? on() : null;
  return (
    <span className="wings-sizes" ref={ref}>
      <button ref={size} className="wings-size" title="Ways to fit the map" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="ui-menu" role="menu" aria-label="Size of the map" ref={list} onKeyDown={keys}>
          {WAYS.map(({ way, words, keys }) => (
            <button
              key={way}
              type="button"
              role="menuitemradio"
              aria-checked={way === now}
              disabled={way === 'open' && !hasOpen}
              onClick={() => {
                setOpen(false);
                ref.current?.querySelector('button')?.focus();
                onPick(way);
              }}
            >
              <i>{way === now && '✓'}</i>
              <span>{words}</span>
              {keys && <kbd>{keys}</kbd>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
