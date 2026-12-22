// The chats that the app shows because they were open on this Mac (Chat.found): how one goes on here, and the list of
// the closed ones.
import { useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { IN_AUTO } from '../chatSettings';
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
  const reads = `With all that was said, on its real screen. Here it reads only: code is written by the coder of a task. It runs ${IN_AUTO}`;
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

// Closed found chats, by project: the ones that left the map too, until the app drops its copy.
export function History({ model, view, busy, onContinue, onRemove, onImport, close }: {
  model: Model;
  view: string;
  busy: boolean;
  onContinue(chatId: Id): void;
  onRemove(chatId: Id): void;
  onImport(): void;
  close: React.ReactNode;
}) {
  const [filter, setFilter] = useState('');
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const all = model.history(view);
  const fits = (name: string) => (c: Chat) => words.every((w) => `${c.name} ${name} ${c.cwd} ${model.account(c.accountId).name}`.toLowerCase().includes(w));
  const groups = all
    .map((g) => ({ ...g, chats: g.chats.filter(fits(g.name)), started: g.started.map((x) => ({ ...x, chats: x.chats.filter(fits(`${g.name} ${x.by}`)) })).filter((x) => x.chats.length) }))
    .filter((g) => g.chats.length || g.started.length);
  const row = (c: Chat) => (
    <div key={c.id} className="hrow">
      <div>
        <strong title={c.name}>{c.name}</strong>
        <span>
          <AccountIcon account={model.account(c.accountId)} />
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
          <h2>History</h2>
          <p>Chats that were open on this Mac and are closed now</p>
        </div>
        {close}
      </header>
      {all.length > 0 && <Input type="search" className="filter" autoFocus aria-label="Find a closed chat" placeholder="Find by name, project, folder or account" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className="scroll hist">
        {groups.map((g) => (
          <section key={g.key} aria-label={g.name}>
            <h3 title={shortPath(g.folder)}>{g.name}</h3>
            {g.chats.map(row)}
            {g.started.map((x) => (
              <details key={x.key} open={words.length > 0 || undefined}>
                <summary>
                  {chatsText(x.chats.length)} started by {x.by}
                </summary>
                {x.chats.map(row)}
              </details>
            ))}
          </section>
        ))}
        {!groups.length && <p className="note">{words.length ? `No closed chat matches “${filter.trim()}”.` : 'None yet. A chat that you close in a terminal is listed here for 14 days.'}</p>}
        <p className="note">
          Kept for 14 days.{' '}
          <button className="lnk" onClick={onImport}>
            Import chats
          </button>{' '}
          has the older ones too, and can put several into a task at once.
        </p>
      </div>
    </>
  );
}

const agoText = (iso: string, now: number) => (ago(iso, now) === 'now' ? 'just now' : `${ago(iso, now)} ago`);
