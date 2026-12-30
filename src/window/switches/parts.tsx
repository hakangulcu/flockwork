// The small parts of the page of Switches: a sentence with its buttons, and words with a way to a switch in them.
import type { ReactNode } from 'react';
import type { Id } from '../../shared/protocol';
import type { Part } from './words';

export const switchOf = (id: Id): HTMLElement | null => document.querySelector<HTMLElement>(`.mx [data-switch="${CSS.escape(id)}"]`);

export function Say({ name, bad, children, acts }: { name: ReactNode; bad?: boolean; children?: ReactNode; acts?: ReactNode }) {
  return (
    <>
      <div className="mx-say">
        <p className="mx-title" data-bad={bad || undefined}>
          {name}
        </p>
        {children}
      </div>
      {acts && <div className="mx-acts">{acts}</div>}
    </>
  );
}

export const Parts = ({ of, onTo, onOpen }: { of: readonly Part[]; onTo?(id: Id): void; onOpen?(id: Id): void }) =>
  of.map((x, i) =>
    typeof x === 'string' ? (
      x
    ) : 'to' in x ? (
      <button key={i} type="button" className="mx-to" title="To its switch" onClick={() => onTo?.(x.to)}>
        {x.name}
      </button>
    ) : 'open' in x ? (
      <button key={i} type="button" className="mx-to" title={x.keeps ? 'Opens the branch: you keep one there' : 'Opens the branch: the words stand there'} onClick={() => onOpen?.(x.open)}>
        {x.name}
      </button>
    ) : 'b' in x ? (
      <b key={i}>{x.b}</b>
    ) : (
      <code key={i}>{x.code}</code>
    ),
  );
