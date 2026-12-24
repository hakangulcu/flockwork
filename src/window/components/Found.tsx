// The chats that the app shows because they were open on this Mac (Chat.found): how one goes on here, and the list of
// the closed ones.
import { useEffect, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { holds } from '../../shared/text';
import { BEAT_MS } from '../allowGuard';
import { inAuto } from '../chatSettings';
import { useEscape } from '../escape';
import { focusBack } from '../focus';
import { Model, ago, clock, foundPlace, shortPath } from '../model';
import { chatsText } from '../taskFold';
import { RequestButton } from './AllowButton';
import { AccountIcon, Button, Input, MenuButton, MessageBar } from './parts';

export interface GoOn {
  waits: boolean; // the open chat goes on here once it is closed where it is open
  busy: boolean;
  onWait(on: boolean): void;
  onContinue(chatId: Id, copy?: boolean): void;
}

// In the head of a found chat: go on with it here. One that is still open has two ways.
export function ContinueHere({ model, c, goOn }: { model: Model; c: Chat; goOn: GoOn }) {
  const copies = model.account(c.accountId).provider === 'claude';
  const reads = `With all that was said, on its real screen. Here it reads only: code is written by the implementer of a task. ${inAuto('It runs', model.app.policy)}`.trim();
  if (c.closedAt) {
    return (
      <RequestButton key="here" requestKey={`${c.id}:here`} kind="filled" disabled={goOn.busy} title={reads} onPress={() => goOn.onContinue(c.id)}>
        {goOn.busy ? 'Opening…' : 'Continue here'}
      </RequestButton>
    );
  }
  const once = c.found === 'command' ? 'Once its run ends' : 'Once it is closed there';
  const copy = { label: 'In a copy, now', title: `The one that is open stays as it is, and the two know nothing of each other. ${reads}`, disabled: goOn.busy, onPick: () => goOn.onContinue(c.id, true) };
  if (goOn.waits)
    return copies ? (
      <RequestButton key="copy" requestKey={`${c.id}:copy`} disabled={goOn.busy} title={copy.title} onPress={copy.onPick}>
        Continue in a copy
      </RequestButton>
    ) : null;
  if (!copies)
    return (
      <RequestButton key="wait" requestKey={`${c.id}:wait`} kind="filled" disabled={goOn.busy} title={`${once}. ${reads}`} onPress={() => goOn.onWait(true)}>
        Continue here
      </RequestButton>
    );
  return <MenuButton kind="filled" label="Continue here" title={reads} items={[{ label: once, title: reads, onPick: () => goOn.onWait(true) }, copy]} />;
}

// While it waits to go on here.
export function Waiting({ model, c, goOn }: { model: Model; c: Chat; goOn: GoOn }) {
  if (!goOn.waits || c.closedAt) return null;
  const runs = c.found === 'command'; // no window to close: it ends by itself
  return (
    <MessageBar
      actions={
        <RequestButton requestKey={`${c.id}:no-wait`} small onPress={() => goOn.onWait(false)}>
          Do not wait
        </RequestButton>
      }
    >
      <b>{runs ? `${model.whereFound(c)}.` : `Close it in ${foundPlace(c, 'its')} now.`}</b> It goes on here by itself a few seconds {runs ? 'after that ends' : 'later'}, while this stays open.
    </MessageBar>
  );
}

// Several at once are asked about first. What goes is fixed at the press that asks.
interface Asks {
  ids: Id[];
  filter: string; // what the search was then
  key: string; // the group
  run?: string; // and in it those that this chat started
  over?: Said; // answered: the foot stays for a beat, so that a second press meets nothing
}
interface Said {
  n: number;
  asks: string;
  more: string;
}
// Of these, what still stands in the list; nothing once the search is another one, so nothing goes that it hides.
export function whatGoes(asks: Pick<Asks, 'ids' | 'filter'> | null, filter: string, listed: readonly Id[]): Id[] {
  return asks?.filter === filter ? asks.ids.filter((id) => listed.includes(id)) : [];
}

const SEVERAL = 3; // fewer have their own Remove near enough

// Closed found chats, by project: the ones that left the map too, until the app drops its copy.
export function History({ model, view, busy, onContinue, onRemove, onRemoveAll, onUndo, onImport, close }: {
  model: Model;
  view: string;
  busy: boolean;
  onContinue(chatId: Id): void;
  onRemove(chatId: Id): void;
  onRemoveAll(chatIds: Id[]): void;
  onUndo?(): void;
  onImport(): void;
  close: React.ReactNode;
}) {
  const [filter, setFilter] = useState('');
  const typed = holds(filter);
  const all = model.history(view);
  const fits = (name: string) => (c: Chat) => !typed || typed(`${c.name} ${name} ${c.cwd} ${model.accountOf(c).name}`);
  const groups = all
    .map((g) => ({ ...g, chats: g.chats.filter(fits(g.name)), started: g.started.map((x) => ({ ...x, chats: x.chats.filter(fits(`${g.name} ${x.by}`)) })).filter((x) => x.chats.length) }))
    .filter((g) => g.chats.length || g.started.length);

  const [asks, setAsks] = useState<Asks | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const from = useRef<HTMLElement | null>(null); // the button that asked
  const next = useRef<HTMLElement | null>(null); // what has the keys after the answer
  const justRemoved = useRef(false); // and nothing typed since: Cmd+Z in the search field is the Undo of the note
  const goes = whatGoes(asks, filter, groups.flatMap((g) => [g.chats, ...g.started.map((x) => x.chats)]).flat().map((c) => c.id));
  const open = !!asks && asks.filter === filter && (!!asks.over || goes.length > 0);
  useEffect(() => {
    if (asks && !open) setAsks(null);
  }, [asks, open]);
  useEffect(() => {
    if (!asks) return;
    if (!asks.over) return keep.current?.focus({ preventScroll: true });
    const t = setTimeout(() => {
      setAsks(null);
      focusBack(next.current); // a second click took the keys from there
    }, BEAT_MS);
    return () => clearTimeout(t);
  }, [asks]);
  const said = (): Said => {
    const n = goes.length;
    const group = all.find((g) => g.key === asks!.key)!; // it holds those that go
    const run = asks!.run === undefined ? undefined : group.started.find((x) => x.chats.some((c) => c.id === goes[0])); // it may stand under another chat by now
    const started = group.started.flatMap((x) => x.chats).length;
    const others = (run ? run.chats.length : group.chats.length + started) - n;
    const these = typed || run ? 'these' : 'all';
    const of = run ? `started by ${run.by}` : `of ${group.name}`;
    const stay = n === 1 ? 'Its session stays on this Mac.' : 'Their sessions stay on this Mac.';
    const found = typed && others > 0 ? `Only those that “${filter.trim()}” finds; the other ${others === 1 ? 'one stays' : `${others} stay`}. ` : '';
    const kept = !typed && !run && started ? (started === 1 ? ' The one that another chat started stays in the list.' : ` The ${started} that other chats started stay in the list.`) : '';
    return { n, asks: `Remove ${these} ${chatsText(n)} ${of}?`, more: found + stay + kept };
  };
  const shows = open ? (asks.over ?? said()) : null;
  const answered = (to: HTMLElement | null) => {
    setAsks({ ...asks!, over: shows! });
    next.current = to;
    to?.focus({ preventScroll: true }); // at once: a second Enter must not meet a button of a row
  };
  const shut = () => {
    if (asks?.over) return;
    setAsks(null);
    focusBack(from.current, () => search.current?.focus());
  };
  useEscape(open, foot, shut, true);
  const removeAll = () => {
    justRemoved.current = true;
    const left = all.some((g) => [g.chats, ...g.started.map((x) => x.chats)].flat().some((c) => !goes.includes(c.id)));
    answered(left ? search.current : head.current);
    onRemoveAll(goes);
  };
  const several = (key: string, chats: Chat[], run?: string) =>
    chats.length >= SEVERAL && (
      <Button
        small
        disabled={busy}
        aria-expanded={open && asks.key === key && asks.run === run}
        onClick={(e) => {
          if (asks?.over) return;
          from.current = e.currentTarget;
          setAsks({ ids: chats.map((c) => c.id), filter, key, run });
        }}
      >
        {typed ? 'Remove these' : 'Remove all'} {chats.length}
      </Button>
    );
  const row = (c: Chat) => (
    <div key={c.id} className="hrow">
      <div>
        <strong title={c.name}>{c.name}</strong>
        <span>
          <AccountIcon account={model.accountOf(c)} />
          <i title={shortPath(c.cwd)}>closed {agoText(c.closedAt ?? c.leftAt!, model.now)}</i>
        </span>
      </div>
      <Button small disabled={busy} title="Opens it in the app on its real screen, with all that was said" onClick={() => onContinue(c.id)}>
        Continue here
      </Button>
      <Button small aria-label={`Remove ${c.name}`} title="It does not come back by itself. Its session stays on this Mac." onClick={() => onRemove(c.id)}>
        Remove
      </Button>
    </div>
  );
  return (
    <>
      <header>
        <div>
          <h2 ref={head} tabIndex={-1}>History</h2>
          <p>Chats that were open on this Mac and are closed now</p>
        </div>
        {close}
      </header>
      {all.length > 0 && (
        <Input
          ref={search}
          type="search"
          className="filter"
          autoFocus
          aria-label="Find a closed chat"
          placeholder="Find by name, project, folder or account"
          value={filter}
          onChange={(e) => {
            justRemoved.current = false;
            setFilter(e.target.value);
          }}
          onKeyDown={(e) => {
            if (!justRemoved.current || !onUndo || e.key.toLowerCase() !== 'z' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            e.preventDefault();
            onUndo();
          }}
        />
      )}
      <div className="scroll hist">
        {groups.map((g) => (
          <section key={g.key} aria-label={g.name}>
            <div className="hist-h">
              <h3 title={shortPath(g.folder)}>{g.name}</h3>
              {several(g.key, g.chats)}
            </div>
            {g.chats.map(row)}
            {g.started.map((x) => (
              <details key={x.key} open={!!typed || undefined}>
                <summary>
                  {chatsText(x.chats.length)} started by {x.by}
                </summary>
                {several(g.key, x.chats, x.key)}
                {x.chats.map(row)}
              </details>
            ))}
          </section>
        ))}
        {!groups.length && <p className="note">{typed ? `No closed chat matches “${filter.trim()}”.` : 'None yet. A chat that you close in a terminal is listed here for 14 days.'}</p>}
        <p className="note">
          Kept for 14 days.{' '}
          <button className="lnk" onClick={onImport}>
            Import chats
          </button>{' '}
          has the older ones too, and can put several into a task at once.
        </p>
      </div>
      {shows && (
        <div ref={foot} className="hist-ask" role="group" aria-label="Remove several chats">
          <div>
            <b>{shows.asks}</b>
            <p>{shows.more}</p>
          </div>
          <div className="hist-do">
            <Button ref={keep} disabled={!!asks?.over} onClick={() => answered(from.current)}>
              Keep them
            </Button>
            <RequestButton requestKey={`history:${goes.join()}`} kind="filled" disabled={busy || !!asks?.over} onPress={removeAll}>
              Remove {shows.n}
            </RequestButton>
          </div>
        </div>
      )}
    </>
  );
}

const agoText = (iso: string, now: number) => (ago(iso, now) === 'now' ? 'just now' : `${ago(iso, now)} ago`);
