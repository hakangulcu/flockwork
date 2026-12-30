// The panel of "Sort into tasks…": who reads what, the answer as he changes it, and one button that does all of it. Nothing moves before that.
import { useState, useSyncExternalStore } from 'react';
import { OTHER } from '../../shared/arranged';
import type { Id, Sorting, SortLeftOut, TaskGroup } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { Sign } from '../calm/parts';
import { Button, Menu, type MenuItem } from '../components/parts';
import { literal } from '../literal';
import { ledBy, looseIn } from '../map/next/hands/inNone';
import type { Model } from '../model';
import { Body, Frame, vendorOf, type SideProps } from './parts';
import { called, makes, moved, onSorts, setSort, sortNow, sortOf, stillOf, type Answer, type Part } from './sorting';
import type { Thing } from './thing';

type Of = Extract<Thing, { kind: 'sort' }>;
const plural = (n: number, one = 'chat') => `${n} ${one}${n === 1 ? '' : 's'}`;

export function SortSide({ s, thing }: { s: SideProps; thing: Of }) {
  const { model } = s;
  const { projectId } = thing;
  const sort = useSyncExternalStore(onSorts, () => sortOf(projectId), () => sortOf(projectId));
  if (!sort) return null;
  const project = model.project(projectId);
  const groups = project?.groups ?? [];
  const loose = project ? looseIn(model, project, model.tasks) : [];
  const drop = () => {
    setSort(projectId, null);
    s.onShut();
  };
  const now = sort.is === 'answer' ? stillOf(sort.answer, new Set(loose.map((c) => c.id)), groups) : null;
  const change = (to: (a: Answer) => Answer) => sort.is === 'answer' && setSort(projectId, { ...sort, answer: to(sort.answer) });
  return (
    <Frame s={s} thing={thing} name="Sort into tasks" about={<p className="s-words s-sort-who" role="status">{whoReads(model, sort.sorting, sort.is, now?.from.read)}</p>}>
      <Body thing={thing}>
        {sort.is === 'reads' && sort.sorting && <p className="s-none">It reads them now.</p>}
        {sort.is === 'no' && <p className="s-none" role="status">{sort.says}</p>}
        {now && <Parts s={s} now={now} groups={groups} onChange={change} />}
        <Left model={model} left={now ? now.from.leftOut : (sort.sorting?.leftOut ?? [])} more={now ? now.from.more : (sort.sorting?.more ?? 0)} gone={now?.gone ?? 0} />
      </Body>
      <footer className="s-foot s-sort-foot">
        {now && (
          <Button kind="filled" disabled={!now.tasks.length || model.offline || !!s.onMap} onClick={() => s.onSort(projectId)}>
            {makes(now.tasks)}
          </Button>
        )}
        {sort.is === 'no' && sort.again && (
          <Button kind="filled" disabled={model.offline} onClick={() => void sortNow(s.conn, projectId, loose.map((c) => c.id), true)}>
            Ask again
          </Button>
        )}
        <Button onClick={drop}>{sort.is === 'no' ? 'Close' : 'Cancel'}</Button>
        <p>{now && now.tasks.length > 0 && '⌘Z takes it back'}</p>
      </footer>
    </Frame>
  );
}

function whoReads(model: Model, sorting: Sorting | null, is: 'reads' | 'no' | 'answer', read = 0): string {
  if (!sorting) return is === 'reads' ? 'Looking who may read these chats…' : 'Nobody was asked.';
  if (!sorting.can) return 'Nobody was asked.';
  const who = `${sorting.model} on ${model.account(sorting.accountId).name}`;
  if (is === 'answer') return `${who} read the names and first orders of ${plural(read)}. Nothing moves until you say so.`;
  return is === 'reads' ? `${who} reads the names and first orders of ${plural(sorting.chats)}. You can go on meanwhile.` : `${who} was asked about ${plural(sorting.chats)}.`;
}

function Parts({ s, now, groups, onChange }: { s: SideProps; now: Answer; groups: readonly TaskGroup[]; onChange(to: (a: Answer) => Answer): void }) {
  const { model } = s;
  const [naming, setNaming] = useState<Id | null>(null);
  const [menu, setMenu] = useState<{ chat: Id; x: number; y: number } | null>(null);
  const targets = (chat: Id): MenuItem[] => {
    const own = now.tasks.find((t) => t.chats.includes(chat))?.id ?? OTHER;
    const to = [...now.tasks, ...groups.filter((g) => !now.tasks.some((t) => t.id === g.id)), { id: OTHER, name: 'Other chats' }].filter((t) => t.id !== own);
    const go = (id: Id | null, made = { id: '', name: '' }) => onChange((a) => moved(a, chat, id, made, groups));
    const make = () => {
      const taken = new Set([...now.tasks, ...groups].map((t) => t.name));
      let n = 1;
      while (taken.has(n === 1 ? 'New task' : `New task ${n}`)) n++;
      const made = { id: crypto.randomUUID(), name: n === 1 ? 'New task' : `New task ${n}` };
      go(null, made);
      setNaming(made.id);
    };
    return [...to.map((t) => ({ label: t.name, onPick: () => go(t.id) })), 'line', { label: 'New task', onPick: make }];
  };
  const row = (id: Id) => {
    const c = model.chat(id);
    if (!c) return null;
    const led = ledBy(model, id).length;
    return (
      <li key={id} className="s-sort-row">
        <Sign vendor={vendorOf(model, c)} />
        <button className="s-to" onClick={() => s.onGo({ kind: 'chat', id })}>
          {nameOf(c)}
        </button>
        {led > 0 && <span className="s-sort-led">with the {plural(led)} it leads</span>}
        <button
          className="s-sort-move"
          aria-haspopup="menu"
          aria-label={`Move ${nameOf(c)} to…`}
          onClick={(e) => {
            const at = e.currentTarget.getBoundingClientRect();
            setMenu({ chat: id, x: at.left, y: at.bottom + 4 });
          }}
        >
          Move to…
        </button>
      </li>
    );
  };
  return (
    <>
      {now.from.outside && <p className="s-words s-sort-note">A first order holds text from outside ({literal(now.from.outside.what)}): names can come from there.</p>}
      {!now.tasks.length && <p className="s-none">Nothing here belongs together. You can still move a chat into a new task.</p>}
      {now.tasks.map((t) => (
        <section key={t.id} className="s-sort-task" aria-label={t.name}>
          {naming === t.id ? <NameOf t={t} onDone={(name) => (setNaming(null), name && onChange((a) => called(a, t.id, name)))} /> : (
            <h3>
              <button title="Rename" onClick={() => setNaming(t.id)}>
                {t.name}
              </button>
              {!t.isNew && <span className="s-sort-led">is there already</span>}
            </h3>
          )}
          <ul>{t.chats.map(row)}</ul>
        </section>
      ))}
      {now.stays.length > 0 && (
        <section className="s-sort-task" data-stays aria-label="Stays in Other chats">
          <h3>Stays in Other chats</h3>
          <ul>{now.stays.map(row)}</ul>
        </section>
      )}
      {menu && <Menu key={menu.chat} label={`A task for ${nameOf(model.chat(menu.chat) ?? { name: '' })}`} at={menu} items={targets(menu.chat)} onClose={() => setMenu(null)} />}
    </>
  );
}

function NameOf({ t, onDone }: { t: Part; onDone(name: string): void }) {
  return (
    <input
      className="s-sort-name"
      aria-label="Name of the task"
      defaultValue={t.name}
      maxLength={60}
      autoFocus
      onFocus={(e) => e.target.select()}
      onBlur={(e) => onDone(e.target.value.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') e.currentTarget.value = t.name;
        onDone(e.currentTarget.value.trim());
      }}
    />
  );
}

// Who was not read, and why.
function Left({ model, left, more, gone }: { model: Model; left: readonly SortLeftOut[]; more: number; gone: number }) {
  const on = (x: SortLeftOut) => (x.accountId ? `on ${model.account(x.accountId).name}` : 'on an account that the app does not know');
  const lines = [
    ...left.map((x) => `Not read: ${plural(x.chats)} ${on(x)}, ${x.separate ? 'kept separate' : 'as the accounts are kept apart, a rule forbids it, or another chat opened them'}.`),
    ...(more ? [`Not read: ${plural(more, 'older chat')}, too many for one question.`] : []),
    ...(gone ? [`${plural(gone)} went elsewhere since. ${gone === 1 ? 'It stays' : 'They stay'} where ${gone === 1 ? 'it is' : 'they are'}.`] : []),
  ];
  return lines.length > 0 && (
    <div className="s-sort-left">
      {lines.map((x) => (
        <p key={x}>{x}</p>
      ))}
    </div>
  );
}
