// The base branch, picked from the repository's own branches instead of typed.
import { useEffect, useId, useRef, useState } from 'react';
import type { BranchList, Id, WindowCommandBody } from '../../shared/protocol';
import { FilterList } from './FilterList';
import { Icon } from './icons';
import { Field, Input } from './parts';

type Run = (body: WindowCommandBody) => Promise<unknown>;

// The branches git knows here show first; the remote's answer, with branches never fetched, follows when it comes.
function useBranches(run: Run, from: { projectId: Id } | { repoPath: string }): BranchList | null {
  const key = JSON.stringify(from);
  const [got, setGot] = useState<{ key: string; list: BranchList } | null>(null);
  useEffect(() => {
    let live = true;
    const ask = async (remote: boolean) => {
      const list = (await run({ type: 'list_branches', from: JSON.parse(key), remote })) as BranchList;
      if (live) setGot({ key, list });
    };
    ask(false)
      .then(() => ask(true))
      .catch((e: unknown) => {
        const problem = `The branches could not be read: ${e instanceof Error ? e.message : String(e)}`;
        if (live) setGot((g) => (g?.key === key ? g : { key, list: { branches: [], base: null, problem } }));
      });
    return () => {
      live = false;
    };
  }, [run, key]);
  return got?.key === key ? got.list : null;
}

export function BranchPicker({ run, from, value, onChange, start }: {
  run: Run;
  from: { projectId: Id } | { repoPath: string };
  value: string; // '' until chosen: the repository's own base is filled in when it is known
  onChange(branch: string): void;
  start?: boolean; // the list opens to the right, from where the words start
}) {
  const id = useId();
  const list = useBranches(run, from);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const emptied = useRef(false); // by the user, who is typing another name: not filled again
  const key = JSON.stringify(from);
  useEffect(() => {
    emptied.current = false;
  }, [key]);
  useEffect(() => {
    if (value || !list || (emptied.current && !list.branches.length)) return;
    onChange(list.base ?? 'main');
  });

  const close = () => {
    pop.current?.hidePopover();
    button.current?.focus();
  };

  if (list && !list.branches.length)
    return (
      <Field>
        <Input
          required
          aria-label="Base branch"
          maxLength={100}
          value={value}
          onChange={(e) => {
            emptied.current = !e.target.value;
            onChange(e.target.value);
          }}
        />
        <small>{list.problem}</small>
      </Field>
    );
  return (
    <div className="pick-branch">
      <span id={id + 'l'} hidden>
        Base branch
      </span>
      <button
        ref={button}
        id={id + 'b'}
        type="button"
        className="ui-button text pick"
        popoverTarget={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}l ${id}b`}
        title={value}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          pop.current?.showPopover();
        }}
      >
        <span className="cut">{value || 'Reading the branches…'}</span>
        <Icon name="down" />
      </button>
      <div
        ref={pop}
        id={id}
        popover="auto"
        className={start ? 'pick-pop branches start' : 'pick-pop branches'}
        onToggle={(e) => setOpen(e.newState === 'open')}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault(); // closes the list only, not the dialog or panel it is in
          e.stopPropagation();
          close();
        }}
      >
        {open && (
          <FilterList
            items={list?.branches ?? []}
            idOf={(b) => b}
            textOf={(b) => b}
            label="Branches"
            placeholder="Find a branch"
            selected={value}
            onChoose={(b) => {
              onChange(b);
              close();
            }}
            row={(b) => <code>{b}</code>}
          >
            {!list && <p className="note">Reading the branches…</p>}
          </FilterList>
        )}
      </div>
    </div>
  );
}
