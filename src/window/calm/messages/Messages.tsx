// What the chats write to each other: one line at the foot with the newest message, and the panel that a press on it opens above
// it. The same place closes it. Many short questions of one chat to chats that a command started are one row that opens.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, Id, Message } from '../../../shared/protocol';
import { nameIn } from '../../../shared/says';
import { VERB, saidIn, waiting } from '../../components/messages';
import { Icon } from '../../components/icons';
import { Button } from '../../components/parts';
import { Splitter } from '../../components/Splitter';
import { gist, senderOf, together, type Exchange } from '../../exchanges';
import { listWords } from '../../listWords';
import { firstSentence } from '../../markdown';
import { ago, clock, type Model } from '../../model';
import { PROVIDERS } from '../../ruleDraft';
import { vendorOf } from '../../side/parts';
import type { Limits } from '../../state/sizes';
import { Sign, whenOf } from '../parts';
import { shownIn, type Shown } from './room';
import './messages.css';

const ROWS = 40; // drawn at once; "Show older" adds as many

const waitWords = (n: number) => `${n} ${n === 1 ? 'waits' : 'wait'} for an answer`;

type Side = Id | 'user' | 'app';

// How a chat is called. view: the project of the page, whose name is not said; null: none is. after: the chat that was named just
// before, whose project and task are not said again.
function called(model: Model, id: Side, view: string | null, after?: Chat) {
  const c = id === 'user' || id === 'app' ? undefined : model.named(id);
  if (!c) return { place: '', task: '', name: id === 'user' ? 'You' : id === 'app' ? 'App' : 'A closed chat' };
  const task = model.task(c.taskId);
  const whole = nameIn(c, task);
  const own = task && whole.startsWith(`${task.name} · `) ? whole.slice(task.name.length + 3) : '';
  const place = model.project(c.projectId)?.name ?? '';
  const known = after ? after.projectId : view;
  return {
    c,
    place: known !== null && known !== c.projectId ? place : '',
    task: own && !(after && after.taskId === c.taskId) ? task!.name : '',
    name: own || whole,
    title: `${whole}, ${model.accountOf(c).name}${place && `, in ${place}`}`,
  };
}

// "web-shop / Delivery page · Lead".
function Whom({ model, id, view, after }: { model: Model; id: Side; view: string | null; after?: Chat }) {
  const { c, place, task, name, title } = called(model, id, view, after);
  return (
    <b className="mg-whom" title={title}>
      {c && <Sign vendor={vendorOf(model, c)} size={11} />}
      {place && <i>{place} / </i>}
      {task && <span className="mg-task">{task} · </span>}
      {name}
    </b>
  );
}

// "Lead asked UI engineer"; an answer: "UI engineer answered Lead".
function Names({ model, m, view, to }: { model: Model; m: Message; view: string | null; to?: ReactNode }) {
  const by = senderOf(m);
  return (
    <>
      <Whom model={model} id={by} view={view} /> <i>{VERB[m.kind]}</i> {to ?? (m.kind !== 'new_task' && <Whom model={model} id={m.to} view={view} after={model.named(by)} />)}
    </>
  );
}

/* ---------- the line ---------- */

// In the bottom line. view: whose messages the page has, a project or 'all'. children: what stands behind it. The box around them
// takes the room that the limits at the right leave free, so it says how much there is.
export function MessagesLine({ model, view, on, onLog, children }: { model: Model; view: string; on: boolean; onLog(on: boolean): void; children?: ReactNode }) {
  const newest = on ? undefined : saidIn(model, view)[0];
  const waits = on ? 0 : waiting(model, view).length;
  const m = newest && (newest.answer?.at === newest.at ? newest.answer : (newest.ask ?? newest.answer))!;
  const of = view === 'all' ? null : view;
  const words = m && (m.kind === 'answer' ? firstSentence(m.text) : gist(m, model.app.messages));
  const text = (id: Side, after?: Chat) => (({ place, task, name }) => `${place && `${place} / `}${task && `${task} · `}${name}`)(called(model, id, of, after));
  const whole =
    m && `${clock(m.at, model.now)}, ${text(senderOf(m))} ${VERB[m.kind]}${m.kind === 'new_task' ? '' : ` ${text(m.to, model.named(senderOf(m)))}`}: ${words}${waits ? ` · ${waitWords(waits)}` : ''}`;

  const box = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<Shown>('time');
  // All its parts are in the page, also those that do not show, so each can be measured.
  const fit = () => {
    if (!box.current || !line.current) return;
    const { left, width } = box.current.getBoundingClientRect();
    const others = box.current.lastElementChild!.getBoundingClientRect().right - left - line.current.getBoundingClientRect().width;
    const wide = (part: string) => Math.ceil(line.current!.querySelector(`[data-part=${part}]`)?.getBoundingClientRect().width ?? 0);
    setShown(shownIn(Math.floor(width - others), { time: wide('time'), both: wide('both'), one: wide('one'), words: line.current.querySelector('.mg-what')!.scrollWidth }));
  };
  useLayoutEffect(fit, [whole, on]);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(fit);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="mg-foot" ref={box}>
      <button type="button" className="mg-line" aria-expanded={on} aria-label={whole && `Messages, ${whole}`} title={whole || (on ? undefined : 'What the chats wrote to each other')} onClick={() => onLog(!on)}>
        <span className="mg-head">
          Messages <Icon name={on ? 'down' : 'up'} />
        </span>
        {m && (
          <span className="mg-new" ref={line}>
            <time data-part="time" data-off={shown !== 'time' || undefined} dateTime={m.at}>
              {whenOf(m.at)}
            </time>
            <span className="mg-names" data-part="both" data-off={(shown !== 'time' && shown !== 'both') || undefined}>
              <Names model={model} m={m} view={of} />
            </span>
            {/* without who asked: "to UI engineer", and at an answer "UI engineer answered" */}
            {m.kind !== 'new_task' && (
              <span className="mg-names" data-part="one" data-off={shown !== 'one' || undefined}>
                {m.kind === 'answer' ? (
                  <>
                    <Whom model={model} id={senderOf(m)} view={of} /> <i>{VERB.answer}</i>
                  </>
                ) : (
                  <>
                    <i>to</i> <Whom model={model} id={m.to} view={of} />
                  </>
                )}
              </span>
            )}
            <span className="mg-what">{words}</span>
          </span>
        )}
        {waits > 0 && <span className="mg-wait">{waitWords(waits)}</span>}
      </button>
      {children}
    </div>
  );
}

/* ---------- the panel ---------- */

const opened = new Set<Id>(); // the questions whose group he opened, for as long as the window is open: a group can get more of them

export function MessagesPanel(props: {
  model: Model;
  view: string;
  asked?: object | null; // he pressed the questions in the list, and the model has only those: another object at each press
  height: number;
  limits: Limits;
  onHeight(height: number | null): void;
  loadingOlder: boolean;
  onPick(id: Id): void;
  onOlder(): void;
}) {
  const { model, view, onPick } = props;
  const [rows, setRows] = useState({ view, n: ROWS });
  const [onlyWaits, setOnlyWaits] = useState(false);
  const [, draw] = useState(0);
  const n = rows.view === view ? rows.n : ROWS;
  const waits = waiting(model, view);
  if (onlyWaits && !waits.length) setOnlyWaits(false); // the last one was answered: all of them, also when another one comes
  const all = together(saidIn(model, view), (id) => {
    const c = model.named(id);
    return c?.found === 'command' ? vendorOf(model, c) : null;
  });
  // What he asked for stands open at once; then he can shut it as any other.
  const [asked, setAsked] = useState<object | null>(null);
  if (props.asked !== undefined && props.asked !== asked) {
    setAsked(props.asked);
    if (props.asked) for (const group of all) if (group.length > 1) for (const e of group) opened.add(e.id);
  }
  const hidden = model.app.messagesHidden;
  const turn = (group: Exchange[], open: boolean) => {
    for (const e of group) open ? opened.add(e.id) : opened.delete(e.id);
    draw((x) => x + 1);
  };
  return (
    <section className="mg" style={{ height: props.height }} aria-label="Messages">
      <Splitter edge="top" label="Height of the Messages panel" size={props.height} limits={props.limits} onSize={props.onHeight} />
      <header>
        <strong>Messages</strong>
        <span className="mg-where">
          {view === 'all' ? 'In all projects' : `In ${model.project(view)?.name ?? ''}`}
          {hidden > 0 && ` · ${hidden} older ${hidden === 1 ? 'message is' : 'messages are'} hidden`}
        </span>
        {waits.length > 0 && (
          <span className="mg-pick">
            <button type="button" aria-pressed={!onlyWaits} onClick={() => setOnlyWaits(false)}>
              All
            </button>
            <button type="button" aria-pressed={onlyWaits} onClick={() => setOnlyWaits(true)}>
              {waitWords(waits.length)}
            </button>
          </span>
        )}
      </header>
      {onlyWaits ? (
        <div className="mg-rows" data-only-waits>
          {waits.map((e) => (
            <Row key={e.id} model={model} e={e} view={view} does onPick={onPick} />
          ))}
        </div>
      ) : (
        <div className="mg-rows">
          {all.slice(0, n).map((group) =>
            group.length === 1 ? (
              <Row key={group[0]!.id} model={model} e={group[0]!} view={view} onPick={onPick} />
            ) : (
              <Group key={group.at(-1)!.id} model={model} group={group} view={view} open={group.some((e) => opened.has(e.id))} onOpen={(open) => turn(group, open)} onPick={onPick} />
            ),
          )}
          {!all.length && (
            <p className="mg-none">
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
      )}
    </section>
  );
}

const STATE = { answered: 'Answered', failed: 'Failed', queued: 'Queued', sent: '' };

// does: also what the chat that was asked does now. inGroup: the group says whose it is.
function Row({ model, e, view, does, inGroup, onPick }: { model: Model; e: Exchange; view: string; does?: boolean; inGroup?: boolean; onPick(id: Id): void }) {
  const m = (e.ask ?? e.answer)!;
  const since = ago(m.at, model.now);
  const asked = does ? model.chat(m.to) : undefined;
  const state = e.state === 'waiting' ? `Waits${since === 'now' ? '' : `, ${since}`}${asked ? ` · ${listWords(model, asked).short}` : ''}` : STATE[e.state];
  const times = [e.ask && `${VERB[e.ask.kind]} at ${clock(e.ask.at)}`, e.answer && `answered at ${clock(e.answer.at)}`].filter(Boolean).join(', ');
  return (
    <button type="button" className="mg-row" data-is={e.state} data-in-group={inGroup || undefined} onClick={() => onPick(e.id)}>
      <time dateTime={e.at} title={times.charAt(0).toUpperCase() + times.slice(1)}>
        {whenOf(e.at)}
      </time>
      <span className="mg-from">{!inGroup && <Names model={model} m={m} view={view} />}</span>
      <span className="mg-ask">{e.ask ? gist(e.ask, model.app.messages) : firstSentence(m.text)}</span>
      <span className="mg-answer">{e.state === 'failed' ? e.ask?.statusReason : e.ask && e.answer && firstSentence(e.answer.text)}</span>
      <span className="mg-state">{state}</span>
    </button>
  );
}

function Group({ model, group, view, open, onOpen, onPick }: { model: Model; group: Exchange[]; view: string; open: boolean; onOpen(open: boolean): void; onPick(id: Id): void }) {
  const [newest] = group;
  const m = newest!.ask!;
  const vendor = vendorOf(model, model.named(m.to)!);
  const count = (state: Exchange['state']) => group.filter((e) => e.state === state).length;
  const [answered, failed, waits] = [count('answered'), count('failed'), count('waiting')];
  return (
    <>
      <button type="button" className="mg-row" aria-expanded={open} onClick={() => onOpen(!open)}>
        <time dateTime={newest!.at}>{whenOf(newest!.at)}</time>
        <span className="mg-from">
          <Names
            model={model}
            m={m}
            view={view}
            to={
              <b className="mg-whom">
                <Sign vendor={vendor} size={11} />
                          {PROVIDERS.find((p) => p.id === vendor)!.name}
              </b>
            }
          />
        </span>
        <span className="mg-ask">
          <b>
            {group.length} questions
            {answered === group.length ? ', all answered' : answered > 0 && `, ${answered} answered`}
            {failed > 0 && (
              <>
                , <em>{failed} failed</em>
              </>
            )}
          </b>{' '}
          <Icon name={open ? 'down' : 'chevron'} />
        </span>
        <span className="mg-answer" />
        <span className="mg-state">{waits > 0 && `${waits} ${waits === 1 ? 'waits' : 'wait'}`}</span>
      </button>
      {open && group.map((e) => <Row key={e.id} model={model} e={e} view={view} inGroup onPick={onPick} />)}
    </>
  );
}
