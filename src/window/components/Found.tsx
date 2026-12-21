// The chats that the app shows because they were open on this Mac (Chat.found): how one goes on here, the list of the
// closed ones, and what the window says on the first start.
import { useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { Model, ago, clock, foundPlace, shortPath } from '../model';
import { chatsText } from '../taskFold';
import { AccountIcon, Button, IconButton, Input, MessageBar } from './parts';

export interface GoOn {
  waits: boolean; // the open chat goes on here once it is closed where it is open
  busy: boolean;
  onWait(on: boolean): void;
  onContinue(chatId: Id, copy?: boolean): void;
}

// Above a found chat, in its panel and full size.
export function ContinueHere({ model, c, goOn }: { model: Model; c: Chat; goOn: GoOn }) {
  const copies = model.account(c.accountId).provider === 'claude';
  const runs = c.found === 'command'; // no window to close: it ends by itself
  const reads = ' Here it reads only: code is written by the coder of a task.';
  if (c.closedAt) {
    return (
      <MessageBar
        className="goon"
        actions={
          <Button kind="filled" disabled={goOn.busy} onClick={() => goOn.onContinue(c.id)}>
            {goOn.busy ? 'Opening…' : 'Continue here'}
          </Button>
        }
      >
        <b>{model.whereFound(c)}.</b> Go on with it here, on its real screen and with all that was said.{reads}
      </MessageBar>
    );
  }
  const copy = copies && (
    <Button disabled={goOn.busy} title="The one that is open stays as it is, and the two know nothing of each other" onClick={() => goOn.onContinue(c.id, true)}>
      Continue in a copy
    </Button>
  );
  return goOn.waits ? (
    <MessageBar
      className="goon"
      actions={
        <>
          <Button onClick={() => goOn.onWait(false)}>Do not wait</Button>
          {copy}
        </>
      }
    >
      <b>{runs ? `${model.whereFound(c)}.` : `Close it in ${foundPlace(c, 'its')} now.`}</b> It goes on here by itself a few seconds {runs ? 'after that ends' : 'later'}, while this stays open.
    </MessageBar>
  ) : (
    <MessageBar
      className="goon"
      actions={
        <>
          <Button kind="filled" disabled={goOn.busy} onClick={() => goOn.onWait(true)}>
            Continue here once {runs ? 'it ends' : 'closed'}
          </Button>
          {copy}
        </>
      }
    >
      {runs ? (
        <>
          <b>{model.whereFound(c)}.</b> To go on here, wait until that run ends
        </>
      ) : (
        <>
          <b>Still open in {foundPlace(c)}</b>, with its real screen. To go on here, close it there first
        </>
      )}
      {copies ? ', or go on in a copy' : ''}.{reads}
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

// On the first start, above the map: what the app found, and the guided setup for who wants it.
export function FirstStart({ chats, onGuide, onDismiss }: { chats: Chat[]; onGuide(): void; onDismiss(): void }) {
  const accounts = new Set(chats.map((c) => c.accountId)).size;
  return (
    <MessageBar
      className="found-line"
      actions={
        <>
          <Button small title="Sign in to more accounts and choose what they share. Nothing changes before you apply it." onClick={onGuide}>
            Guided setup
          </Button>
          <IconButton small icon="close" label="Dismiss" title="The guided setup stays in Setup" onClick={onDismiss} />
        </>
      }
    >
      Found {chatsText(chats.length)} on {accounts} {accounts === 1 ? 'account' : 'accounts'}.
    </MessageBar>
  );
}
