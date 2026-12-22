// The three dots of a chat: at most eight entries. One with an arrow opens its choices in the same place; Escape or the left
// arrow goes back, then shuts it. While it is open its lines stay in their places (keptLines).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Chat, Id } from '../../../shared/protocol';
import { keptLines, mergeTarget, settingsOf } from '../../chatSettings';
import type { Run } from '../../components/chat';
import { Icon } from '../../components/icons';
import { IconButton } from '../../components/parts';
import { useEscape } from '../../escape';
import { isWorking, type Model } from '../../model';
import { openLines, useLink } from '../../openIn';
import { HandOver, type Handing } from '../dialogs/HandOver';
import { chatEntries, knownOf, roleOf, workEntries, type Entry, type Page } from './menu';
import './find.css';

interface MenuProps {
  model: Model;
  c: Chat;
  run: Run;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onUnfoldTask?(): void;
}
interface Pick {
  key: string;
  label: string;
  note?: string;
  page?: Page;
  off?: boolean;
  now?: boolean; // one of a few: how it is set
  onPick(): void;
}

export function ChatMenu(props: MenuProps) {
  const { model, c, run } = props;
  const link = useLink(run, model.task(c.taskId), c.state);
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<readonly Page[]>([]);
  const page = path.at(-1);
  const [handing, setHanding] = useState<Handing | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const from = useRef<Page | null>(null); // the entry that opened the page: back on it afterwards
  const shut = (back: boolean) => {
    setOpen(false);
    setPath([]);
    from.current = null;
    if (back) box.current?.querySelector('button')?.focus();
  };
  const go = (to: Page) => {
    // Who takes over is asked in a dialog, which says what is left there and what goes with it.
    if (to === 'Account' || to === 'heir') {
      shut(true); // the focus comes back to the button after it
      return setHanding(to === 'heir' ? 'chats' : 'account');
    }
    from.current = null;
    setPath((p) => [...p, to]);
  };
  const back = () => {
    from.current = page ?? null;
    setPath((p) => p.slice(0, -1));
  };
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
  useLayoutEffect(() => {
    if (!open) return;
    const all = items();
    const at = from.current ? all.findIndex((x) => x.dataset.page === from.current) : all.findIndex((x) => x.ariaChecked === 'true');
    (all[at] ?? all[page && all.length > 1 ? 1 : 0])?.focus();
  }, [open, page]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => box.current?.contains(e.target as Node) || shut(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab') return shut(true);
      if (e.key !== 'ArrowLeft' || !page) return;
      e.preventDefault();
      e.stopPropagation();
      back();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEscape(open, box, () => (page ? back() : shut(true)));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) all[to]?.focus();
    else if (e.key === 'ArrowRight' && all[at]?.dataset.page) go(all[at].dataset.page as Page);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="ui-drop" ref={box}>
      <IconButton type="button" icon="more" label={`Settings of ${c.name}, and more`} title="Its account, model and permissions, and what else can be done with it" aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? shut(false) : setOpen(true))} />
      {open && (
        <div
          className="ui-menu cf-menu"
          role="menu"
          aria-label={`More of ${c.name}`}
          ref={list}
          onKeyDown={onKeyDown}
          onClickCapture={(e) => e.detail > 1 && e.stopPropagation()} // the second click of a double one is not for the page it opened
        >
          {page ? <Choices key={page} {...props} link={link} page={page} onPage={go} onBack={back} onShut={shut} /> : <All {...props} link={link} onPage={go} onShut={shut} />}
        </div>
      )}
      {handing && createPortal(<HandOver model={model} c={c} what={handing} run={run} onClose={() => setHanding(null)} />, document.body)}
    </div>
  );
}

type Inside = MenuProps & { link: string | null; onPage(page: Page): void; onShut(back: boolean): void };
const opensOf = ({ model, c, run, link }: Inside) => openLines(model.app.openWith, run, { chatId: c.id }, c.cwd, link);

const HINT: Record<string, string> = {
  memory: 'How full it is, what it knows, and a fresh start with a summary',
  folder: 'In your editor, in Finder, in a terminal, or on GitHub',
  work: 'Who leads it, who takes over, and its CLI',
};

function All(p: Inside) {
  const { model, c } = p;
  const now = chatEntries(model, c, { opens: opensOf(p).length, unfold: !!p.onUnfoldTask });
  const [first] = useState(now); // as they were when it opened
  const all = now.flat();
  const line = (e: Entry) => {
    const x = all.find((y) => y.key === e.key);
    const { page, value } = x ?? e;
    if (!page && e.key !== 'remove')
      return (
        <p key={e.key} className="row">
          <span>{e.label}</span>
          <span>{value}</span>
        </p>
      );
    return (
      <button
        key={e.key}
        type="button"
        role="menuitem"
        aria-haspopup={page ? 'menu' : undefined}
        data-page={page}
        disabled={!x}
        title={e.key === 'remove' ? `Take it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.` : x ? HINT[e.key] : 'Not now'}
        onClick={() => (page ? p.onPage(page) : (p.onShut(true), p.onRemove(c.id)))}
      >
        <span>{e.label}</span>
        <span className="v">
          {value}
          {page && <Icon name="chevron" />}
        </span>
      </button>
    );
  };
  return (
    <>
      {first.map((group, i) => (
        <div key={i} role="group">
          {i > 0 && <hr />}
          {group.map(line)}
        </div>
      ))}
    </>
  );
}

// The choices of one entry. A setting goes back for the next one; what is done once shuts the menu.
function Choices(p: Inside & { page: Page; onBack(): void }) {
  const { model, c, run, page, onBack, onShut } = p;
  const send = (...a: Parameters<Run>) => void run(...a).catch(() => {}); // said by run
  const once = (f: () => void) => () => {
    onShut(true); // the entry goes away, and its button has the keys
    f();
  };
  let [title, note, off]: [string, string | null, string | null] = [page, null, null];
  let more = '';
  let picks: Pick[] = [];
  if (page === 'fresh') {
    title = c.found ? 'Memory' : 'Start fresh with a summary';
    more = knownOf(model, c);
    if (!c.found) {
      note = 'Its CLI starts anew with an empty memory and a summary of this chat. What was said stays here to read.';
      off = c.openElsewhere ? 'Read only while it is open elsewhere.' : isWorking(c) || c.state === 'asked_you' || c.state === 'needs_permission' ? 'Wait for its turn to end, or stop it first.' : null;
      picks = [{ key: 'fresh', label: 'Start fresh', onPick: once(() => send({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)) }];
    }
  } else if (page === 'folder') {
    title = 'Open its folder';
    picks = opensOf(p).map((x) => ({ key: x.key, label: x.label, note: x.title, onPick: once(x.onPick) }));
  } else if (page === 'work') {
    title = 'Its role and its chats';
    note = roleOf(model, c);
    const target = mergeTarget(model, c);
    const does: Record<string, Partial<Pick>> = {
      unfold: { onPick: once(() => p.onUnfoldTask?.()) },
      merge: { note: 'It gets the work, and this chat stops', onPick: once(() => target && p.onMerge(c.id, target.id)) },
      heir: { note: 'Another chat leads them from then on', onPick: () => p.onPage('heir') },
      end: { note: 'It does nothing now, but its CLI still runs. It starts again when you write to it.', onPick: once(() => send({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)) },
    };
    picks = workEntries(model, c, !!p.onUnfoldTask).map((e) => ({ onPick: () => {}, ...e, ...does[e.key] }));
  } else {
    const s = settingsOf(model, c).find((x) => x.name === page)!;
    ({ note, off } = s);
    picks = s.choices.map((x) => ({
      key: x.value,
      label: x.label,
      note: x.note,
      now: x.now,
      onPick: () => {
        if (!x.now) send(x.body, x.done);
        onBack();
      },
    }));
  }
  const [first] = useState(picks);
  return (
    <div role="group" aria-label={title}>
      <button type="button" role="menuitem" className="back" aria-label={`Back from ${title}`} onClick={onBack}>
        <Icon name="back" />
        <b>{title}</b>
      </button>
      {keptLines(first, picks).map((x) => (
        <button key={x.key} type="button" role={x.now === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={x.now} data-page={x.page} disabled={!!off || x.off} className="pick" onClick={x.onPick}>
          <span>
            {x.label}
            {x.note && <small>{x.note}</small>}
          </span>
          {x.now && <span className="on">✓</span>}
          {x.page && <Icon name="chevron" />}
        </button>
      ))}
      {off && <p className="why">{off}</p>}
      {note && <p>{note}</p>}
      {more && <p>{more}</p>}
    </div>
  );
}
