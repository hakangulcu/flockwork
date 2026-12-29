// The list folded: one sign for each row of it, in its order, with a thin line where another head begins. The name of the one that he
// points at, or that has the keys, stands beside it; it is said to VoiceOver as the name of the button.
import { useState, type ReactNode } from 'react';
import type { Account, Provider } from '../../../shared/protocol';
import { Icon } from '../../components/icons';
import { Sign } from '../parts';
import { WorkSign, type WorkIs } from '../work';
import type { Head } from './pieces';

export interface StripItem {
  key: string;
  part: string; // its project and its head: a line stands where another one begins
  head?: Head; // a project that is shut has one only while nothing calls him there
  is: WorkIs;
  sign?: string; // what its ring stands for
  by?: Provider | null; // whose colour it has at work
  name: string;
  project?: string;
  says: string; // how it stands
  lit?: boolean; // it is open at the right
  gone?: true; // it has left while he points at the strip
  onPress(): void;
  onFull?(): void;
}

export function Strip({ items, only, onAll, onUnfold }: { items: readonly StripItem[]; only?: Account; onAll(): void; onUnfold(byKeys: boolean): void }) {
  const [at, setAt] = useState<{ key: string; left: number; top: number } | null>(null);
  const names = (key: string) => {
    const show = (e: { currentTarget: HTMLElement }) => {
      const box = e.currentTarget.getBoundingClientRect();
      setAt({ key, left: box.right + 10, top: box.top + box.height / 2 });
    };
    const hide = () => setAt((x) => (x?.key === key ? null : x));
    return { onPointerEnter: show, onPointerLeave: hide, onFocus: (e: React.FocusEvent<HTMLElement>) => e.currentTarget.matches(':focus-visible') && show(e), onBlur: hide };
  };
  const tip = (key: string, name: string, says?: ReactNode) =>
    at?.key === key && (
      <span className="wl-tip" aria-hidden="true" style={{ left: at.left, top: at.top }}>
        <b>{name}</b>
        {says && <span>{says}</span>}
      </span>
    );
  return (
    <>
      <div className="wl-pull">
        <button type="button" aria-label="Show the names" aria-expanded={false} onClick={(e) => onUnfold(!e.detail)} {...names('>')}>
          <Icon name="chevron" />
        </button>
        {tip('>', 'Show the names')}
      </div>
      {only && (
        <>
          <button type="button" className="wl-mark" aria-label={`Only the chats on ${only.name}. Show all`} onClick={onAll} {...names('only')}>
            <Sign vendor={only.provider} />
          </button>
          {tip('only', `Only the chats on ${only.name}`, 'Press to show all')}
          <hr />
        </>
      )}
      {items.map((x, i) => (
        <span key={x.key} className="wl-each">
          {i > 0 && items[i - 1]!.part !== x.part && <hr />}
          <button type="button" className="wl-mark" data-tree-row="" data-tree-id={x.key} data-head={x.head} data-is={x.is} data-lit={x.lit || undefined} data-gone={x.gone} aria-disabled={x.gone || undefined} aria-label={[x.name, x.project, x.says].filter(Boolean).join(', ')} onClick={x.gone ? undefined : x.onPress} onDoubleClick={x.gone ? undefined : x.onFull} {...names(x.key)}>
            <WorkSign is={x.is} says={x.sign} vendor={x.by} />
          </button>
          {tip(x.key, x.name, [x.project, x.says].filter(Boolean).join(' · '))}
        </span>
      ))}
    </>
  );
}
