// What chats say to each other: the Messages panel under the map, where an ask and its answer are one entry, and the
// side panel that shows one exchange as a short conversation; and, in the bottom line, the ones that wait for an answer.
import { useLayoutEffect, useRef, useState } from 'react';
import type { Id, Message, MessageKind } from '../../shared/protocol';
import { outsideSaid } from '../../shared/describe';
import { nameIn } from '../../shared/says';
import { gist, senderOf, type Exchange, type ExchangeState } from '../exchanges';
import { firstSentence, preview } from '../markdown';
import { Model, ago, clock, span } from '../model';
import { listWords } from '../listWords';
import { NEXT } from '../state/pages';
import type { Limits } from '../state/sizes';
import { Long } from './chat';
import { Icon, Mark, accColor } from './icons';
import { Markdown } from './Markdown';
import { Splitter } from './Splitter';
import { AccountIcon, Actions, Button, IconButton, Sign, Word, useDrop } from './parts';
import { TrailButton } from './TrailButton';

type Side = Id | 'user' | 'app';

const VERB: Record<MessageKind, string> = {
  ask: 'asked',
  answer: 'answered',
  tell: 'told',
  interrupt: 'interrupted',
  open_chat: 'opened',
  new_task: 'suggested a task',
  user: 'wrote to',
  note: 'noted to',
  shell: '', // never sent to the window
};
const STATE: Record<ExchangeState, string> = { waiting: 'Waiting', answered: 'Answered', failed: 'Failed', queued: 'Queued', sent: '' };
const WHY: Partial<Record<MessageKind, string>> = { ask: 'Why this chat', tell: 'Why this chat', open_chat: 'Why a new chat', new_task: 'Why' };

// A chat by its name, in its account's colour and with its icon, as on the map. withTask: where several tasks stand below each other also
// the task, "Price rounding · Implementer": in Messages that goes on in a second row where room is missing, and nothing of it is cut.
export function Who({ model, id, view, withTask = false }: { model: Model; id: Side; view?: string; withTask?: boolean }) {
  if (id === 'user' || id === 'app') return <b className="whom">{id === 'user' ? 'You' : 'App'}</b>;
  const c = model.named(id);
  if (!c) return <b className="whom">A closed chat</b>;
  const a = model.accountOf(c);
  const where = view !== undefined && c.projectId !== view ? (model.project(c.projectId)?.name ?? '') : '';
  const task = withTask ? model.task(c.taskId) : undefined;
  const name = withTask ? nameIn(c, task) : c.name;
  const own = task && name.startsWith(`${task.name} · `) ? name.slice(task.name.length + 1) : '';
  return (
    <b className="whom" style={{ '--c': accColor(a) } as React.CSSProperties} title={`${name}, ${a.name}${where && `, in ${where}`}`}>
      <Mark account={a} />
      <span>
        {where && <i>{where} / </i>}
        {own ? task!.name : name}
      </span>{' '}
      {own && <span className="whom-own">{own}</span>}
    </b>
  );
}

// "Docs lead asked Skeptic", for an answer alone "Skeptic answered Docs lead".
function Title({ model, m, view }: { model: Model; m: Message; view?: string }) {
  return (
    <>
      <Who model={model} id={senderOf(m)} view={view} withTask={NEXT} />
      <span className="verb">{VERB[m.kind]}</span>
      {m.kind !== 'new_task' && <Who model={model} id={m.to} view={view} withTask={NEXT} />}
    </>
  );
}

/* ---------- the Messages panel ---------- */

const ROWS = 40; // drawn at once; "Show older" adds as many

// What was said here, the newest first: in all projects, or to or from a chat of this one.
function saidIn(model: Model, view: string): Exchange[] {
  const proj = (id: Side) => (id === 'user' ? null : (model.named(id)?.projectId ?? null));
  return model.exchanges.filter((e) => {
    const m = (e.ask ?? e.answer)!;
    const a = proj(m.from);
    const b = proj(m.to);
    return view === 'all' ? a !== null || b !== null : a === view || b === view;
  });
}
/* ---------- the ones that wait ---------- */

// A question between two chats that has no answer yet, the oldest first. One whose chat has left the app gets none any more.
export const waiting = (model: Model): Exchange[] =>
  model.offline ? [] : saidIn(model, 'all').filter((e) => e.state === 'waiting' && !!model.chat(e.ask!.to) && !!model.chat(e.ask!.from)).reverse();

// "Coder in Refund flow", or a chat outside tasks by its name alone.
const inTask = (model: Model, id: Side): string => {
  const c = model.named(id);
  const task = model.task(c?.taskId);
  return c ? (task ? `${c.name} in ${task.name}` : c.name) : 'a closed chat';
};

// In the bottom line: how many wait in all projects, and under it a list of only those, each with what the chat that is
// asked does now; a click opens that chat. log: the list of all messages shows.
export function Waiting({ model, log, onOpenChat, onLog }: { model: Model; log: boolean; onOpenChat(id: Id): void; onLog(on: boolean): void }) {
  const { ref, open, setOpen } = useDrop();
  const list = waiting(model);
  const toLog = (
    <Button
      small
      aria-pressed={list.length ? undefined : log}
      title="What the chats wrote to each other"
      onClick={() => {
        setOpen(false);
        onLog(!log);
      }}
    >
      {list.length ? (log ? 'Hide all messages' : 'Show all messages') : 'Messages'}
    </Button>
  );
  if (!list.length) return toLog;
  const says = `${list.length} ${list.length === 1 ? 'message waits' : 'messages wait'} for an answer`;
  return (
    <div className="ui-drop start up" ref={ref}>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        {says}
      </button>
      {open && (
        <div className="ui-pop waits" role="dialog" aria-label={says}>
          <h2>{says}</h2>
          <ul>
            {list.map((e) => {
              const m = e.ask!;
              const from = model.chat(m.from)!;
              const to = model.chat(m.to)!;
              const does = NEXT ? listWords(model, to) : { sign: model.dot(to), full: model.label(to), short: model.word(to), still: false };
              const [here, there] = [from, to].map((c) => model.project(c.projectId)?.name ?? '');
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    title={`Open ${to.name}`}
                    onClick={() => {
                      setOpen(false);
                      onOpenChat(to.id);
                    }}
                  >
                    <AccountIcon account={model.accountOf(from)} tile />
                    <span>
                      <b>{gist(m, model.app.messages)}</b>
                      <small>
                        {inTask(model, m.from)} asks {inTask(model, m.to)}
                        {there !== here ? ` in ${there}` : ''}{' '}
                        <span data-still={does.still ? '' : undefined}>
                          <Sign is={does.sign} title={does.full} /> <Word is={does.sign}>{does.short}</Word>
                        </span>
                      </small>
                      <small>
                        {here}, {ago(m.at, model.now) === 'now' ? 'just now' : `for ${ago(m.at, model.now)}`}
                      </small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {toLog}
        </div>
      )}
    </div>
  );
}

/* ---------- all of them ---------- */

export function Log(props: {
  model: Model;
  view: string;
  picked: Id | null; // the exchange open in the side panel
  height: number;
  limits: Limits;
  onHeight(height: number | null): void;
  loadingOlder: boolean;
  onPick(id: Id): void;
  onToggle(): void;
  onOlder(): void;
}) {
  const { model, view } = props;
  const [rows, setRows] = useState({ view, n: ROWS });
  const n = rows.view === view ? rows.n : ROWS;
  const all = saidIn(model, view);
  const list = all.slice(0, n);
  const hidden = model.app.messagesHidden;
  return (
    <section className="log" style={{ height: props.height }} aria-label="Messages">
      <Splitter edge="top" label="Height of the Messages panel" size={props.height} limits={props.limits} onSize={props.onHeight} />
      <header onClick={props.onToggle} title="Hide messages">
        <strong>Messages</strong>
        <span className="where">
          {view === 'all' ? 'In all projects' : 'In ' + (model.project(view)?.name ?? '')}
          {hidden > 0 && ` · ${hidden} older ${hidden === 1 ? 'message is' : 'messages are'} hidden`}
        </span>
        <IconButton small icon="down" aria-expanded label="Hide messages" />
      </header>
      <div className="rows">
        {list.map((e) => (
          <Entry key={e.id} model={model} e={e} view={view} on={props.picked === e.id} onPick={() => props.onPick(e.id)} />
        ))}
        {!list.length && (
          <p className="note">
            {hidden > 0 ? 'None of the newest messages is from here.' : 'No messages yet. When chats write to each other, you see it here and on the map.'}
          </p>
        )}
        {(all.length > n || hidden > 0) && (
          <Button
            small
            disabled={props.loadingOlder}
            onClick={() => {
              setRows({ view, n: n + ROWS });
              if (all.length < n + ROWS && hidden > 0) props.onOlder(); // the rest is still with the engine
            }}
          >
            {props.loadingOlder ? 'Reading older messages…' : 'Show older'}
          </Button>
        )}
      </div>
    </section>
  );
}

function Entry({ model, e, view, on, onPick }: { model: Model; e: Exchange; view: string; on: boolean; onPick(): void }) {
  const m = (e.ask ?? e.answer)!;
  const times = [e.ask && `${VERB[e.ask.kind]} at ${clock(e.ask.at)}`, e.answer && `answered at ${clock(e.answer.at)}`].filter(Boolean).join(', ');
  return (
    <button className={'lr' + (on ? ' on' : '')} aria-pressed={on} onClick={onPick}>
      <time dateTime={e.at} title={times.charAt(0).toUpperCase() + times.slice(1)}>
        {ago(e.at, model.now)}
      </time>
      <span className="who">
        <Title model={model} m={m} view={view === 'all' ? '' : view} />
      </span>
      <span className="gist">
        {e.ask && <span>{gist(e.ask, model.app.messages)}</span>}
        {e.answer && (
          <span className={e.ask ? 'ans' : ''}>
            {e.ask && <b aria-label="Answer">↳</b>}
            {firstSentence(e.answer.text)}
          </span>
        )}
        {e.state === 'failed' && e.ask?.statusReason && (
          <span className="ans">
            <b aria-hidden="true">↳</b>
            {e.ask.statusReason}
          </span>
        )}
      </span>
      <span className={'state ' + e.state}>{STATE[e.state]}</span>
    </button>
  );
}

/* ---------- one exchange, in the side panel ---------- */

export function ExchangePanel({ model, e, onOpenChat, close }: { model: Model; e: Exchange; onOpenChat(id: Id): void; close: React.ReactNode }) {
  const { ask, answer } = e;
  const m = (ask ?? answer)!;
  const chats = [...new Set([m.from, m.to])].flatMap((id) => model.chat(id) ?? []);
  const other = model.named(m.to);
  const how =
    e.state === 'answered' && ask && answer
      ? `Answered in ${span(Date.parse(answer.at) - Date.parse(ask.at))}`
      : e.state === 'waiting'
        ? 'Waiting for the answer'
        : e.state === 'queued'
          ? `Queued until ${other?.name ?? 'the chat'} is free`
          : STATE[e.state];
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, 0); // in braces: it may return a promise, which React would take for a clean-up
  }, [e.id]);
  return (
    <>
      <header className="xh">
        <div>
          <h2>
            <Title model={model} m={m} />
          </h2>
          <p>{[ago(e.at, model.now) === 'now' ? 'Just now' : `${ago(e.at, model.now)} ago`, how].filter(Boolean).join(' · ')}</p>
        </div>
        {close}
      </header>
      <div className="scroll" tabIndex={0} ref={scroll}>
        {ask ? (
          <Said model={model} m={ask} fold={200} />
        ) : (
          <p className="note xn">The question is older than the messages loaded here. "Show older" in the Messages panel brings it back.</p>
        )}
        {answer && <Said model={model} m={answer} fold={520} />}
        {e.state === 'answered' && !answer && <p className="note xn">It was answered, but the answer is not loaded here.</p>}
        {e.state === 'waiting' && (
          <p className="note xn">
            <Sign is="working" /> {other?.name ?? 'The other chat'} has not answered yet.
          </p>
        )}
        {e.state === 'failed' && (
          <p className="note xn">
            {m.kind === 'ask' ? 'The question failed' : 'The message failed'}
            {m.statusReason ? `: ${m.statusReason}` : '.'}
          </p>
        )}
        {e.state !== 'failed' && m.statusReason && <p className="note xn">{m.statusReason}</p>}
        {m.reason && (
          <p className="note xw">
            {/* Failed messages from an older version hold one of the two here, and do not say which. */}
            <b>{e.state === 'failed' && m.statusReason === undefined ? 'Reason' : (WHY[m.kind] ?? 'Reason')}</b> {m.reason}
          </p>
        )}
        <Actions>
          <TrailButton of={{ messageId: m.id }} large />
          {chats.map((c) => (
            <Button key={c.id} onClick={() => onOpenChat(c.id)}>
              Open {c.name}
            </Button>
          ))}
        </Actions>
      </div>
    </>
  );
}

// One side of the conversation, in its sender's colour.
function Said({ model, m, fold }: { model: Model; m: Message; fold: number }) {
  const c = model.named(m.from);
  const color = c ? accColor(model.accountOf(c)) : undefined;
  return (
    <section className={'said-by' + (senderOf(m) === 'user' ? ' me' : '')} style={{ '--c': color } as React.CSSProperties}>
      <div className="who">
        <Who model={model} id={senderOf(m)} />
        <span>{m.kind === 'answer' ? 'answered' : m.kind === 'ask' ? 'asked' : ''}</span>
        <time dateTime={m.at}>{clock(m.at)}</time>
      </div>
      {m.summary && <p className="sum">{preview(m.summary)}</p>}
      <Long key={m.id} id={'m:' + m.id} height={fold}>
        {m.from === 'user' ? <div className="txt">{m.text}</div> : <Markdown text={m.text} />}
      </Long>
      {m.readOutside && <p className="note">{m.from === 'user' ? `With text from outside in it: ${m.readOutside.what}.` : outsideSaid(m.readOutside)}</p>}
    </section>
  );
}
