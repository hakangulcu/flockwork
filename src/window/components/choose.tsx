// What a sentence ends in: a choice of a few, a switch, or something that opens under its words. They open over everything,
// also over the edge of a dialog. In a Line (Settings) the sentence is their name; elsewhere `label` is.
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { FilterList } from './FilterList';
import { Icon } from './icons';

// Escape shuts what is open, and only that: not the page or the dialog it is in. Also after a click on an empty spot of it,
// which leaves the focus nowhere.
export function useEscape(open: boolean, shut: () => void) {
  const now = useRef(shut);
  now.current = shut;
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      now.current();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [open]);
}

export const LineName = createContext(''); // the id of the sentence it belongs to

// Words that open something. `children` gets what shuts it again and gives the focus back.
export function Drop({ shown, label, title, start, quiet, disabled, arrows, children }: {
  shown: ReactNode;
  label?: string;
  title?: string;
  start?: boolean; // it opens to the right, from where the words start
  quiet?: boolean; // its words are not the thing to click here
  disabled?: boolean;
  arrows?: boolean; // the arrow keys open it too
  children(close: () => void): ReactNode;
}) {
  const id = useId();
  const name = useContext(LineName);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = () => {
    pop.current?.hidePopover();
    button.current?.focus();
  };
  useEscape(open, close);
  return (
    <span className="pick-at">
      <button
        ref={button}
        id={id + 'b'}
        type="button"
        className={quiet ? 'ui-button text pick quiet' : 'ui-button text pick'}
        popoverTarget={id}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={label && typeof shown === 'string' ? `${label} ${shown}` : undefined}
        aria-labelledby={!label && name ? `${name} ${id}b` : undefined}
        title={title}
        disabled={disabled}
        onKeyDown={(e) => {
          if (!arrows || open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          pop.current?.showPopover();
        }}
      >
        <span className="cut">{shown}</span>
        <Icon name="down" />
      </button>
      <div ref={pop} id={id} popover="auto" className={start ? 'pick-pop start' : 'pick-pop'} onToggle={(e) => setOpen(e.newState === 'open')}>
        {open && children(close)}
      </div>
    </span>
  );
}

export interface Option<T> {
  value: T;
  label: string;
  note?: string; // at the right: what it means
  lead?: ReactNode;
  line?: boolean; // a line above it
}

const MANY = 10; // from here on one finds by typing

export function Choose<T extends string | number | boolean | null>({ value, options, onChoose, shown, menu, ...rest }: {
  value: T | undefined;
  options: readonly Option<T>[];
  onChoose(value: NoInfer<T>): void;
  shown?: ReactNode; // else the label of the chosen one
  menu: string; // what a screen reader calls the list
  label?: string;
  title?: string;
  start?: boolean;
  quiet?: boolean;
  disabled?: boolean;
}) {
  const chosen = options.find((o) => o.value === value);
  const row = (o: Option<T>) => (
    <>
      {o.lead}
      <span className="cut">{o.label}</span>
      {o.note && <small>{o.note}</small>}
    </>
  );
  return (
    <Drop shown={shown ?? chosen?.label ?? ''} arrows {...rest}>
      {(close) => {
        const pick = (o: Option<T>) => {
          close();
          onChoose(o.value);
        };
        if (options.length > MANY)
          return (
            <div className="pick-find">
              <FilterList items={[...options]} idOf={(o) => String(o.value)} textOf={(o) => `${o.label} ${o.note ?? ''}`} label={menu} placeholder="Find" selected={String(value)} onChoose={pick} row={row} />
            </div>
          );
        return <Options label={menu} chosen={value} options={options} row={row} onPick={pick} onLeave={close} />;
      }}
    </Drop>
  );
}

function Options<T>({ label, chosen, options, row, onPick, onLeave }: { label: string; chosen: T | undefined; options: readonly Option<T>[]; row(o: Option<T>): ReactNode; onPick(o: Option<T>): void; onLeave(): void }) {
  const list = useRef<HTMLDivElement>(null);
  const all = () => [...(list.current?.querySelectorAll('button') ?? [])];
  useEffect(() => (all().find((b) => b.ariaChecked === 'true') ?? all()[0])?.focus(), []);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') return onLeave();
    const at = all().indexOf(document.activeElement as HTMLButtonElement);
    const n = options.length;
    // A letter goes to the next one that starts with it, as in a menu of the Mac.
    const byLetter = e.key.length === 1 && e.key !== ' ' && !e.metaKey ? options.map((_, i) => (at + 1 + i) % n).find((i) => options[i]!.label.toLowerCase().startsWith(e.key.toLowerCase())) : undefined;
    const to = { ArrowDown: (at + 1) % n, ArrowUp: (at - 1 + n) % n, Home: 0, End: n - 1 }[e.key] ?? byLetter;
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    all()[to]?.focus();
  };
  return (
    <div ref={list} role="menu" aria-label={label} className="pick-list" onKeyDown={keys}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="menuitemradio" aria-checked={o.value === chosen} className={o.line ? 'after-line' : undefined} onClick={() => onPick(o)}>
          {row(o)}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, label, onSwitch, disabled, title }: { on: boolean; label?: string; onSwitch(on: boolean): void; disabled?: boolean; title?: string }) {
  const name = useContext(LineName);
  return (
    <button type="button" role="switch" className="ui-switch" aria-checked={on} aria-label={label} aria-labelledby={!label && name ? name : undefined} disabled={disabled} title={title} onClick={() => onSwitch(!on)}>
      <i />
    </button>
  );
}
