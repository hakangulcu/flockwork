// A list with a filter box on top: type to narrow it, arrow keys to move, Enter or a click to choose.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Input } from './parts';

const SHOWN = 200; // rows drawn at once; typing finds the rest

export function FilterList<T>({ items, idOf, textOf, label, placeholder, selected, onChoose, row, children }: {
  items: T[];
  idOf(item: T): string;
  textOf(item: T): string; // what the filter looks in
  label: string;
  placeholder: string;
  selected: string;
  onChoose(item: T, byKey: boolean): void;
  row(item: T): ReactNode;
  children?: ReactNode; // a line under the rows, or instead of them
}) {
  const id = useId();
  const [filter, setFilter] = useState('');
  const [at, setAt] = useState(selected); // the row the keys are on
  const list = useRef<HTMLDivElement>(null);
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? items.filter((x) => words.every((w) => textOf(x).toLowerCase().includes(w))) : items;
  const shown = found.slice(0, SHOWN);
  const index = Math.max(0, shown.findIndex((x) => idOf(x) === at));
  const current = shown[index];

  useEffect(() => {
    list.current?.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  }, [at, filter]);

  return (
    <>
      <Input
        className="filter"
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={current ? `${id}-${index}` : undefined}
        aria-label={`Filter: ${label}`}
        placeholder={placeholder}
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          setAt('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = shown[Math.min(shown.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)))];
            if (next) setAt(idOf(next));
          } else if (e.key === 'Enter') {
            e.preventDefault(); // not the form's submit
            if (current) onChoose(current, true);
          }
        }}
      />
      <div ref={list} id={id} className="pickl" role="listbox" aria-label={label}>
        {shown.map((x, i) => (
          <button
            key={idOf(x)}
            id={`${id}-${i}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={idOf(x) === selected}
            aria-pressed={idOf(x) === selected}
            className={i === index ? 'at' : undefined}
            onClick={(e) => {
              setAt(idOf(x));
              onChoose(x, e.detail === 0); // 0: Enter or Space on the row a click left the focus on
            }}
          >
            {row(x)}
          </button>
        ))}
        {found.length > SHOWN && <p className="note">{found.length - SHOWN} more: type to find them.</p>}
        {!found.length && words.length > 0 && <p className="note">Nothing matches “{filter.trim()}”.</p>}
        {children}
      </div>
    </>
  );
}
