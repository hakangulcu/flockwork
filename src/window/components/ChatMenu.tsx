// The band on top of a chat, with its account and its model: a click opens one menu with all that is seldom used. How it works,
// its memory, and what else can be done with it. A line with an arrow opens its choices in the same place; Escape goes back, then shuts it.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usedAccount, type Chat, type Id } from '../../shared/protocol';
import { stopOf } from '../chatNow';
import { heirsOf, keptLines, memoryOf, mergeTarget, settingsOf, type Setting } from '../chatSettings';
import { useEscape } from '../escape';
import { accountText } from '../accountWords';
import { Model, isWorking, knowsParts } from '../model';
import { openLines, useLink } from '../openIn';
import { HandOver, type Handing } from '../calm/dialogs/HandOver';
import { NEXT } from '../state/pages';
import type { Run } from './chat';
import { Icon, Mark, accColor } from './icons';
import { IconButton } from './parts';

type Page = Setting['name'] | 'fresh' | 'heir';

export function ChatMenu(props: {
  model: Model;
  c: Chat;
  run: Run;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onUnfoldTask?(): void; // its task is folded on the map
  small?: boolean; // three dots in place of the band
}) {
  const { model, c, run } = props;
  const a = model.accountOf(c);
  const link = useLink(run, model.task(c.taskId), c.state);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [handing, setHanding] = useState<Handing | null>(null); // asked in a dialog, in the new look
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const from = useRef<Page | null>(null); // the line that opened the page: back on it afterwards
  const shut = (back: boolean) => {
    setOpen(false);
    setPage(null);
    from.current = null;
    if (back) box.current?.querySelector('button')?.focus();
  };
  const go = (to: Page | null) => {
    if (NEXT && (to === 'Account' || to === 'heir')) {
      shut(true); // the focus comes back to the button after the dialog
      return setHanding(to === 'heir' ? 'chats' : 'account');
    }
    if (to) from.current = to;
    setPage(to);
  };
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
  useLayoutEffect(() => {
    if (!open) return;
    const all = items();
    const at = page ? all.findIndex((x) => x.ariaChecked === 'true') : all.findIndex((x) => x.dataset.page === from.current);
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
      setPage(null);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, page]);
  useEscape(open, box, () => (page ? setPage(null) : shut(true)));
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
  const uses = model.modelLabel(c);
  return (
    <div className={props.small ? 'ui-drop' : 'ui-drop cp-drop'} ref={box}>
      {props.small ? (
        <IconButton type="button" icon="more" label={`Settings of ${c.name}, and more`} title="Model, effort, permissions, memory, and what else can be done with this chat" aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? shut(false) : setOpen(true))} />
      ) : (
      <button type="button" className="cp-band" style={{ '--c': accColor(a) } as React.CSSProperties} aria-haspopup="menu" aria-expanded={open} aria-label={`${a.name}, ${uses}: settings of ${c.name}, and more`} title={`${usedAccount(c) ? '' : `${accountText(model, c)}. `}Account, model, memory, and what else can be done with this chat`} onClick={() => (open ? shut(false) : setOpen(true))}>
        <Mark account={a} />
        <b>{a.name}</b>
        <span>{uses}</span>
        <Icon name={open ? 'up' : 'down'} />
      </button>
      )}
      {open && (
        <div
          className="ui-menu cp-menu"
          role="menu"
          aria-label={`More of ${c.name}`}
          ref={list}
          onKeyDown={onKeyDown}
          onClickCapture={(e) => e.detail > 1 && e.stopPropagation()} // the second click of a double one is not for the page it opened
        >
          {page ? <Choices {...props} page={page} onBack={() => setPage(null)} onShut={() => shut(true)} /> : <All {...props} link={link} onPage={go} onShut={() => shut(false)} />}
        </div>
      )}
      {handing && createPortal(<HandOver model={model} c={c} what={handing} run={run} onClose={() => setHanding(null)} />, document.body)}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </div>
  );
}

interface Line {
  key: string;
  label: string;
  page?: Page;
  title?: string;
  off?: boolean;
  onPick(): void;
}

const Item = ({ line: x, value }: { line: Line; value?: string }) => (
  <button type="button" role="menuitem" aria-haspopup={x.page ? 'menu' : undefined} data-page={x.page} title={x.off ? 'Not now' : x.title} disabled={x.off} onClick={x.onPick}>
    <span>{x.label}</span>
    {value !== undefined && <span className="v">{value}</span>}
  </button>
);

type MenuProps = Parameters<typeof ChatMenu>[0];

function All({ model, c, run, link, onMerge, onRemove, onUnfoldTask, onPage, onShut }: MenuProps & { link: string | null; onPage(page: Page): void; onShut(): void }) {
  const memory = memoryOf(model, c);
  const up = model.chat(c.parentId);
  const target = mergeTarget(model, c);
  const does = (f: () => void) => () => {
    onShut();
    f();
  };
  const lines: Line[] = [
    ...(c.found ? [] : [{ key: 'fresh', page: 'fresh' as const, label: 'Start fresh with a summary', onPick: () => onPage('fresh') }]),
    ...(onUnfoldTask ? [{ key: 'unfold', label: 'Unfold its task on the map', onPick: does(onUnfoldTask) }] : []),
    ...(target ? [{ key: `merge ${target.id}`, label: `Use ${target.name} instead`, title: `${target.name} takes over its work, and it stops`, onPick: does(() => onMerge(c.id, target.id)) }] : []),
    ...(!c.found && heirsOf(model, c) ? [{ key: 'heir', page: 'heir' as const, label: 'Hand over its chats', onPick: () => onPage('heir') }] : []),
    ...(c.runs && !stopOf(c) && !c.found && !c.openElsewhere ? [{ key: 'end', label: 'End its CLI', title: 'It does nothing now, but its CLI still runs. It starts again when you write to it.', onPick: does(() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`).catch(() => {})) }] : []),
    {
      key: 'remove',
      label: 'Remove from the map',
      title: `Take it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.`,
      onPick: does(() => onRemove(c.id)),
    },
  ];
  const opens: Line[] = openLines(model.app.openWith, run, { chatId: c.id }, c.cwd, link).map((x) => ({ ...x, onPick: does(x.onPick) }));
  // As they were when it opened, the texts too: a longer one would push the lines under it.
  const [first] = useState(() => {
    const kids = model.managed(c.id).length;
    const knows = knowsParts(c.card?.knows ?? '');
    return {
      lines,
      opens,
      found: !!c.found,
      memory: `${memory.more}${knows.length ? ` It knows: ${knows.join(', ')}.` : ''}${c.card?.asksUserFirst ? ` It asks you first: ${c.card.asksUserFirst}` : ''}`,
      role: [
        up && `${c.found || up.found ? 'Started' : 'Managed'} by ${up.name}.`,
        kids > 0 && `Manages ${kids} ${kids === 1 ? 'chat' : 'chats'}.`,
        c.found ? null : c.isCoder ? 'Answers for the code.' : 'Reads only.',
        c.openReason && `New chat${up ? `, opened by ${up.name}` : ''}: ${c.openReason}`,
      ].filter(Boolean).join(' '),
    };
  });
  const [fresh, others] = [(x: Line) => x.key === 'fresh', (x: Line) => x.key !== 'fresh'];
  const kept = keptLines(first.lines, lines);
  return (
    <>
      <Group title="How it works">
        {settingsOf(model, c).map((s) =>
          first.found ? (
            <p key={s.name} className="row-like">
              <span>{s.name}</span>
              <span className="v">{s.value}</span>
            </p>
          ) : (
            <Item key={s.name} line={{ key: s.name, page: s.name, label: s.name, onPick: () => onPage(s.name) }} value={s.value} />
          ),
        )}
      </Group>
      <Group title="Its memory">
        <p className="row-like" title={memory.more}>
          <span>{memory.text}</span>
          {memory.pct !== null && (
            <u className={memory.pct > 80 ? 'full' : undefined}>
              <i style={{ width: `${memory.pct}%` }} />
            </u>
          )}
        </p>
        <p className="say-small">{first.memory}</p>
        {kept.filter(fresh).map((x) => (
          <Item key={x.key} line={x} />
        ))}
      </Group>
      {first.opens.length > 0 && (
        <Group title="Its folder">
          {keptLines(first.opens, opens).map((x) => (
            <Item key={x.key} line={x} />
          ))}
        </Group>
      )}
      <Group title="This chat">
        {first.role && <p className="say-small">{first.role}</p>}
        {kept.filter(others).map((x) => (
          <Item key={x.key} line={x} />
        ))}
      </Group>
    </>
  );
}

interface Pick {
  key: string;
  label: string;
  note?: string;
  off?: boolean;
  now?: boolean; // one of a few: how it is set
  onPick(): void;
}

// The choices of one line. A setting stays open for the next one; what is done once shuts the menu.
function Choices({ model, c, run, page, onBack, onShut }: MenuProps & { page: Page; onBack(): void; onShut(): void }) {
  const send = (...a: Parameters<Run>) => void run(...a).catch(() => {}); // said by run
  let [title, note, off, none]: [string, string | null, string | null, string] = [page, null, null, ''];
  let picks: Pick[] = [];
  if (page === 'fresh') {
    title = 'Start fresh with a summary';
    note = 'Its CLI starts anew with an empty memory and a summary of this chat. What was said stays here to read.';
    off = c.openElsewhere ? 'Read only while it is open elsewhere.' : isWorking(c) || c.state === 'asked_you' || c.state === 'needs_permission' ? 'Wait for its turn to end, or stop it first.' : null;
    picks = [{ key: 'fresh', label: 'Start fresh', onPick: () => (onShut(), send({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)) }];
  } else if (page === 'heir') {
    title = 'Hand over its chats';
    note = 'Another chat manages them from then on. Its open questions move too.';
    none = 'No other chat in the same place can take them.';
    picks = (heirsOf(model, c) ?? []).map((x) => ({
      key: x.id,
      label: x.name,
      note: model.account(x.accountId).name,
      onPick: () => (onShut(), send({ type: 'hand_over_master', fromChatId: c.id, toChatId: x.id }, `${x.name} now manages the chats of ${c.name}`)),
    }));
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
        <button key={x.key} type="button" role={x.now === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={x.now} disabled={!!off || x.off} className="pick" onClick={x.onPick}>
          <span>
            {x.label}
            {x.note && <small>{x.note}</small>}
          </span>
          {x.now && <i className="ui-sign done" />}
        </button>
      ))}
      {!first.length && <p className="say-small">{none}</p>}
      {off && <p className="say-small why">{off}</p>}
      {note && <p className="say-small">{note}</p>}
    </div>
  );
}
