// What happened between an order and its result. Left the tree of who worked on it and what each did, right the chosen step
// in full. It lies over the window, which stays as it was beneath: closing it goes back to where the user was.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Chat, type EngineEvent, type Id, NOT_FOUND, type Task, type Trail, type TrailDetail, type TrailOf, type TrailStep } from '../../shared/protocol';
import { appWords, gist, readIncoming } from '../exchanges';
import { keysInto } from '../focus';
import { firstSentence, preview } from '../markdown';
import { Model, askedTo, clock, foundPlace, shortPath, tok } from '../model';
import { buildRows, diffStats, toolName, unfinished, went, windowRange, type Row, type ToolCall } from '../rows';
import { callKind } from '../../shared/trail';
import { WAITS_FOR_USER } from '../../shared/describe';
import { mergeAsks, readyTasks } from '../home';
import type { Connection } from '../state/client';
import { useMerges } from '../state/merges';
import { FILTERS, courseOf, didOf, foldsAfter, foundBy, headOf, inFolder, isHalted, isHisNo, isPart, isRun, isSilent, lineOf, opensAt, took, trailLines, unsure, verbOf, when, whyFailed, wholeTask, wordOf, workText, type CourseLine, type TrailFilter, type TrailLine } from '../trail';
import { DiffView, Img, Long, type Run } from './chat';
import { useAnswers, useEnds } from './Gap';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { Who } from './messages';
import { Actions, Button, Chip, Empty, MessageBar, Segments, Select, Sign, Word } from './parts';
import { Tool } from './Terminal';
import { useOpenTrail } from './TrailButton';
import { Lines, ShortSummary, Summary } from './TrailSummary';
import './trail.css';

/* ---------- reading it ---------- */

const AGAIN_MS = 1_000; // the least time between two looks while the order goes on

// The trail of an order, read again after something happened in one of its chats; slower when the engine needs long for it.
// brief: only who worked on it, with the summary. inIt: a chat that belongs to it, also before it has a step there.
// onRead: what else changes with it.
export function useTrail(conn: Connection, of: TrailOf, { brief, inIt, onRead }: { brief?: boolean; inIt?: (id: Id) => boolean; onRead?: (trail: Trail) => void } = {}): { trail: Trail | null; error: string; now: number } {
  const [trail, setTrail] = useState<Trail | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const came = useRef(onRead);
  came.current = onRead;
  const theirs = useRef(inIt);
  theirs.current = inIt;
  const chats = useRef(new Set<Id>());
  useEffect(() => {
    let [gone, busy, dirty, wait] = [false, false, false, AGAIN_MS];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      timer = undefined;
      if (document.visibilityState === 'hidden' && chats.current.size) return void (dirty = true);
      [busy, dirty] = [true, false];
      const began = performance.now();
      conn.send({ type: 'get_trail', of, ...(brief ? { brief } : {}) }).then(
        (data) => {
          if (gone) return;
          const next = data as Trail;
          chats.current = new Set(next.steps.map((s) => s.chatId));
          came.current?.(next);
          setTrail(next);
          setError('');
        },
        (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)),
      ).finally(() => {
        busy = false;
        wait = Math.max(AGAIN_MS, 10 * (performance.now() - began));
        if (dirty && !gone) soon();
      });
    };
    const soon = () => {
      dirty = true;
      if (!busy) timer ??= setTimeout(load, wait);
    };
    const off = conn.subscribe((e: EngineEvent) => {
      const id = e.type === 'transcript' ? e.event.chatId : e.type === 'chat' ? e.chat.id : e.type === 'agents' ? e.chatId : e.type === 'message' ? e.message.from : null;
      if (e.type === 'snapshot' || (id && (chats.current.has(id) || theirs.current?.(id)))) soon();
    });
    const seen = () => dirty && soon();
    document.addEventListener('visibilitychange', seen);
    load();
    return () => {
      gone = true;
      clearTimeout(timer);
      off();
      document.removeEventListener('visibilitychange', seen);
    };
  }, [conn, of, brief]);

  useEffect(() => {
    if (!trail?.live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [trail?.live]);
  return { trail, error, now };
}

/* ---------- the view ---------- */

// px, as in trail.css: somebody who worked on it takes two lines, a step of theirs one.
const heightOf = (l: TrailLine) => (isPart(l.step) ? 64 : 32);
const OVER = 400;
const DEEPEST = 8; // steps further in stand no further in
const EDGE = 16; // above the first line and below the last
const known = (s: TrailStep) => Date.parse(s.at) > 0; // a chat that never had an order has a step without a time
const FULL_MS = 3_000; // the least time between two looks at the chosen step in full

export function TrailView(props: { model: Model; conn: Connection; run: Run; of: TrailOf; at?: string; onBack(): void; onHistory(): void; onOpenChat(id: Id, seq: number, at: string): void; onFrom(of: TrailOf, at: string): void; onScope(of: TrailOf): void; onReview(t: Task): void }) {
  const { model, conn, of, onBack } = props;
  const [filter, setFilter] = useState<TrailFilter>('all');
  const [picked, setPicked] = useState<string | null>(props.at ?? null);
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const taskId = 'taskId' in of ? of.taskId : null;
  const { trail, error, now } = useTrail(conn, of, {
    inIt: (id) => !!taskId && model.chat(id)?.taskId === taskId,
    onRead: (next) => {
      const opens = opensAt(next, props.at);
      setFolds((was) => foldsAfter(was, next.steps, opens));
      setPicked((p) => p ?? next.at);
    },
  });
  const box = useRef<HTMLElement>(null);
  const tree = useRef<HTMLDivElement>(null);

  // What lies beneath takes no key and no click meanwhile, and has the focus again after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const beneath = [...(box.current?.parentElement?.children ?? [])].filter((x) => x !== box.current && !x.hasAttribute('inert'));
    for (const x of beneath) x.setAttribute('inert', '');
    return () => {
      for (const x of beneath) x.removeAttribute('inert');
      if (before) keysInto(before);
    };
  }, []);
  const loaded = !!trail;
  useEffect(() => tree.current?.focus({ preventScroll: true }), [loaded]);

  const lines = useMemo(() => (trail ? trailLines(trail, filter, folds, picked) : []), [trail, filter, folds, picked]);
  const at = lines.findIndex((l) => l.step.id === picked);
  const step = lines[at]?.step ?? trail?.steps.find((s) => s.id === picked) ?? trail?.steps[0];
  const root = trail?.steps[0];
  const whose = model.named(taskId && !('only' in of) ? null : 'chatId' in of ? of.chatId : root?.chatId); // null: all of a task
  const whole = whose ? wholeTask(model, { chatId: whose.id }) : of;
  const task = 'taskId' in whole ? model.task(whole.taskId) : undefined;
  const place = [whose && task?.name, model.project((whose ?? task)?.projectId)?.name].filter(Boolean).join(', ');
  // One order, or a task: how its newest one stands, and since when it goes.
  const newest = trail?.steps.findLast((s) => !s.parentId);
  const facts = !trail || !root || !newest
    ? []
    : !known(root)
      ? (root.notes ?? [])
      : [wordOf(model, headOf(model, trail.steps, !!taskId, trail.summary.decisions), trail.summary.decisions)[0], ...(root === newest ? [took(root.ms ?? (trail.live ? now - Date.parse(root.at) : null)), `since ${when(root.at)}`, preview(root.text)] : [`${trail.steps.filter((s) => !s.parentId).length} orders`, `since ${when(root.at)}`])];
  const merges = useMerges(conn, useMemo(() => mergeAsks(model).filter((a) => a.taskId === task?.id), [model, task?.id]), !model.offline, '');
  const ready = readyTasks(model, merges).find((t) => t.taskId === task?.id);
  // Shows a step of the summary in the tree, whatever is folded or filtered.
  const show = (id: string) => {
    const byId = new Map(trail?.steps.map((s) => [s.id, s]));
    const above: string[] = [];
    for (let up = byId.get(id)?.parentId; up; up = byId.get(up)?.parentId) above.push(up);
    setFilter('all');
    setFolds((f) => new Map([...f, ...above.map((x) => [x, true] as const)]));
    setPicked(id);
  };
  const fold = (id: string, open: boolean) => setFolds((f) => new Map(f).set(id, open));

  const keys = (e: React.KeyboardEvent) => {
    const line = lines[at];
    const go = (i: number) => lines[i] && setPicked(lines[i].step.id);
    const all = filter !== 'all'; // a filter shows all it finds
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown') go(Math.min(lines.length - 1, at + 1));
    else if (e.key === 'ArrowUp') go(Math.max(0, at - 1));
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(lines.length - 1);
    else if (e.key === 'ArrowRight' && line?.kids) line.open || all ? go(at + 1) : fold(line.step.id, true);
    else if (e.key === 'ArrowLeft' && line) {
      if (line.kids && line.open && !all) fold(line.step.id, false);
      else go(lines.findLastIndex((l, i) => i < at && l.depth < line.depth));
    } else return;
    e.preventDefault();
  };

  return (
    <section className="trail" ref={box} aria-label="What happened">
      <header className="trail-h">
        <h1 title={(whose ?? task)?.name}>What happened{whose || task ? ` in ${(whose ?? task)!.name}` : ''}</h1>
        {place && <b>{place}</b>}
        <p>{trail ? facts.filter(Boolean).join(' · ') : !error && 'Reading…'}</p>
        {task && <Scope model={model} task={task} of={of} onScope={props.onScope} />}
        {ready && (
          <Button kind="filled" title={`${ready.name} is ready to ${ready.push ? 'push' : 'merge'}: see its changes`} onClick={() => props.onReview(task!)}>
            Review
          </Button>
        )}
        <Button title="Back to where you were (Esc)" onClick={onBack}>
          Close
        </Button>
      </header>
      {error && !trail && <Empty title="The app could not read this">{error}</Empty>}
      {trail && !step && <Empty title="Nothing yet">Nobody in this branch has an order that the app knows of.</Empty>}
      {trail && step && root && known(root) && <Summary model={model} trail={trail} onStep={show} />}
      {trail && step && (
        <div className="trail-b">
          <div className="trail-l">
            <Segments
              label="Show"
              value={filter}
              onChoose={setFilter}
              options={FILTERS.map((f) => {
                const n = f.id === 'all' ? 0 : foundBy(trail, f.id);
                return { value: f.id, label: n > 0 ? `${f.label} ${n}` : f.label };
              })}
            />
            {trail.notes.map((n) => (
              <MessageBar key={n}>{n}</MessageBar>
            ))}
            <TreeOf key={filter} box={tree} model={model} lines={lines} at={at} picked={picked} now={now} decisions={trail.summary.decisions} onPick={setPicked} onFold={fold} onKeyDown={keys} none={FILTERS.find((f) => f.id === filter)!.none} found={filter === 'all' || foundBy(trail, filter) > 0} />
          </div>
          <Detail key={step.id} {...props} trail={trail} step={step} now={now} />
        </div>
      )}
    </section>
  );
}

// All of a task, or one of its chats. An order that was opened by itself is a third choice while it shows.
function Scope({ model, task, of, onScope }: { model: Model; task: Task; of: TrailOf; onScope(of: TrailOf): void }) {
  const one = 'taskId' in of ? (of.only ? of.chatId! : '') : null;
  const chats = [...model.chats, ...model.app.removedChats].filter((c) => c.taskId === task.id || c.id === one);
  if (one !== null && chats.length < 2) return null;
  return (
    <Select aria-label="Whose steps to show" value={one ?? 'order'} onChange={({ target: { value } }) => onScope(value ? { taskId: task.id, chatId: value, only: true } : { taskId: task.id })}>
      {one === null && <option value="order" disabled>Only this order</option>}
      <option value="">The whole branch</option>
      {chats.map((c) => (
        <option key={c.id} value={c.id}>
          Only {c.name}
        </option>
      ))}
    </Select>
  );
}

function TreeOf(props: { box: React.RefObject<HTMLDivElement | null>; model: Model; lines: TrailLine[]; at: number; picked: string | null; now: number; decisions: Trail['summary']['decisions']; none: string; found: boolean; onPick(id: string): void; onFold(id: string, open: boolean): void; onKeyDown(e: React.KeyboardEvent): void }) {
  const { box, lines, at } = props;
  const [view, setView] = useState({ top: 0, height: 800 });
  const { start, end, before, after } = windowRange(lines.map(heightOf), view.top, view.height, OVER);
  useLayoutEffect(() => {
    const b = box.current!;
    const ro = new ResizeObserver(() => setView({ top: b.scrollTop, height: b.clientHeight }));
    ro.observe(b);
    return () => ro.disconnect();
  }, [box]);
  // The chosen step stays in view when it is chosen; not each time the trail grows.
  useLayoutEffect(() => {
    const b = box.current!;
    if (at < 0) return;
    const top = lines.slice(0, at).reduce((y, l) => y + heightOf(l), 0);
    const bottom = top + heightOf(lines[at]!) + 2 * EDGE;
    if (top < b.scrollTop) b.scrollTop = top;
    else if (bottom > b.scrollTop + b.clientHeight) b.scrollTop = bottom - b.clientHeight;
  }, [props.picked]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="trail-t" role="tree" aria-label="Steps" tabIndex={0} ref={box} aria-activedescendant={at < 0 ? undefined : `tr-${lines[at]!.step.id}`} onKeyDown={props.onKeyDown} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: before }} aria-hidden="true" />
      {lines.slice(start, end).map((l) => (
        <Line key={l.step.id} {...props} l={l} on={l.step.id === props.picked} />
      ))}
      <div style={{ height: after }} aria-hidden="true" />
      {!props.found && <p className="trail-none">{props.none}</p>}
    </div>
  );
}

// Where a chat asks that is open outside the app, with the words of the other pages.
const asksWhere = (model: Model, s: TrailStep): string => {
  const c = s.state === 'waiting' && s.now === WAITS_FOR_USER ? model.named(s.chatId) : undefined;
  return c ? `Waiting for your answer in ${foundPlace(c)}` : '';
};

function Line({ model, l, on, now, decisions, onPick, onFold }: { model: Model; l: TrailLine; decisions: Trail['summary']['decisions']; on: boolean; now: number; onPick(id: string): void; onFold(id: string, open: boolean): void }) {
  const { step: s } = l;
  const part = isPart(s);
  const run = isRun(s);
  const verb = run || s.kind === 'ask' || s.kind === 'agent' || s.kind === 'order' ? '' : verbOf(s);
  const time = s.state === 'working' || s.state === 'waiting' ? took(now - Date.parse(s.at)) : took(s.ms);
  const mono = !run && ['command', 'commit', 'file', 'tool', 'permission', 'refused'].includes(s.kind);
  const chat = model.named(s.chatId);
  const [word, dot] = wordOf(model, s, decisions);
  const open = s.state === 'waiting' && dot === 'paused'; // nobody knows more of it
  const text = mono && s.kind !== 'file' ? s.text : s.kind === 'file' ? shortPath(inFolder(s.text, chat?.cwd)) : preview(s.text) || (s.kind === 'order' ? 'The order is not in the app' : '');
  const who = s.kind === 'agent' ? <b className="whom"><span>{s.name}</span></b> : (part || s.kind === 'opened' || s.kind === 'interrupt') && <Who model={model} id={s.chatId} />;
  const gist = (
    <span className={'gist' + (mono ? ' code' : '')} title={s.kind === 'agent' ? s.name : text}>
      {l.now && s.now ? s.now : s.kind === 'agent' ? `Agent of ${chat?.name ?? 'a closed chat'}` : text}
    </span>
  );
  const kind = s.agentKind && s.agentKind !== s.name && <Chip small>{s.agentKind}</Chip>;
  const words = s.kind === 'permission' || s.kind === 'question' ? 'user' : ''; // what the user decided
  // A failed one says so in a word, but for those whose verb does.
  const bad = s.state === 'failed' && ['order', 'agent', 'ask', 'tell', 'started', 'command', 'commit', 'tool'].includes(s.kind);
  return (
    <div
      id={`tr-${s.id}`}
      className={'trail-r' + (on ? ' on' : '') + (l.now ? ' now' : '') + (part ? ' part' : '')}
      role="treeitem"
      aria-level={l.depth + 1}
      aria-selected={on}
      aria-expanded={l.kids ? l.open : undefined}
      style={{ '--d': Math.min(l.depth, DEEPEST) } as React.CSSProperties}
      onClick={() => onPick(s.id)}
      onDoubleClick={() => l.kids && onFold(s.id, !l.open)}
    >
      {l.rails.slice(0, DEEPEST).map((on, k) => on && <i key={k} className="rail" style={{ '--k': k } as React.CSSProperties} />)}
      {l.depth > 0 && <i className="rail turn" style={{ '--k': Math.min(l.depth, DEEPEST) - 1 } as React.CSSProperties} />}
      {l.kids && l.open && <i className="rail down" style={{ '--k': Math.min(l.depth, DEEPEST) } as React.CSSProperties} />}
      <div className="box">
        {part || isSilent(s) || isHalted(s) || (!open && !['done', 'stopped'].includes(s.state)) ? <Sign is={dot} title={word} /> : words ? <Icon name="person" /> : <i className="trail-dot" />}
        {part ? (
          <div className="two">
            <div>
              {verb && <span className="verb">{verb}</span>}
              {who}
              {kind}
            </div>
            {gist}
          </div>
        ) : (
          <>
            {s.kind === 'said' && s.by !== 'user' && <Who model={model} id={s.by} />}
            {verb && <span className="verb">{verb}</span>}
            {who}
            {gist}
          </>
        )}
        {s.lines && <Lines {...s.lines} />}
        {s.count && <span className="trail-m">{s.kind === 'file' ? `${s.count} edits` : `${s.count} times`}</span>}
        {bad && <Word is="crashed">Failed</Word>}
        {(isHisNo(s) || isSilent(s)) && <span className="trail-m">{word}</span>}
        {time && <time>{time}</time>}
        <span
          className={'fold-at' + (l.open ? ' open' : '')}
          aria-hidden="true"
          onClick={(e) => {
            if (!l.kids) return;
            e.stopPropagation();
            onFold(s.id, !l.open);
          }}
        >
          {l.kids && <Icon name="chevron" />}
        </span>
      </div>
    </div>
  );
}

/* ---------- the course of one chat's job, in its panel ---------- */

// Its present or its last job, the newest at the bottom, where it stays while more comes.
export function Course({ model, c, conn }: { model: Model; c: Chat; conn: Connection }) {
  const of = useMemo(() => ({ chatId: c.id }), [c.id]);
  const { trail, error } = useTrail(conn, of);
  const taskId = model.task(c.taskId)?.id;
  const openTrail = useOpenTrail();
  const lines = useMemo(() => (trail ? courseOf(trail) : []), [trail]);
  const steps = lines.map((l) => l.step);
  const answers = useAnswers(model, c, steps.flatMap((s) => (s.kind === 'agent' && s.state !== 'working' ? (s.rows?.agent ?? []) : [])));
  const said = useEnds(model, c, [], steps.flatMap((s) => (s.kind === 'question' ? (s.rows?.ranges[1]?.slice(0, 1) ?? []) : [])));
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  });
  if (!trail) return <div className="scroll">{error ? <Empty title="The app could not read this">{error}</Empty> : <p className="note">Reading…</p>}</div>;
  const order = lines[0]!.step;
  if (!known(order)) return <div className="scroll"><Empty title="Nothing yet">{order.notes?.join(' ')}</Empty></div>;
  // What came back: the answer of a chat, of the user, or of an agent.
  const back = (s: TrailStep): string => {
    if (s.kind === 'ask' || s.kind === 'tell' || s.kind === 'started') {
      const m = s === order ? null : model.exchange(s.id.slice(2))?.answer;
      return m ? gist(m) : '';
    }
    if (s.kind === 'agent') return firstSentence(s.rows?.agent?.map((id) => answers.get(id)).findLast(Boolean) ?? '');
    const seq = s.kind === 'question' ? s.rows?.ranges[1]?.[0] : undefined;
    const e = seq === undefined ? undefined : said.find((x) => x.seq === seq)?.item;
    return e?.type === 'question_answered' ? preview(e.text) : '';
  };
  return (
    <>
      {taskId ? <TaskShort model={model} taskId={taskId} conn={conn} /> : <ShortSummary trail={trail} onStep={(id) => openTrail(of, id)} />}
      <div className="scroll course" ref={box} tabIndex={0} aria-label="What happened" onScroll={(e) => (stick.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}>
        <ol>
          {lines.map((l) => (
            <CourseRow key={l.step.id} model={model} l={l} first={l.step === order} back={back(l.step)} onOpen={() => openTrail(of, l.step.id)} />
          ))}
          {!trail.live && order.state !== 'queued' && (
            <li className={order.state === 'failed' ? 'bad' : undefined}>
              <time>{c.lastTurnAt && clock(c.lastTurnAt)}</time>
              <div>
                <b>{wordOf(model, order, trail.summary.decisions)[0]}</b>
                {took(order.ms) && <small>after {took(order.ms)}</small>}
              </div>
            </li>
          )}
        </ol>
        <Button small title="Every chat and agent that worked on it, and each step in full" onClick={() => openTrail(of)}>
          Open all of it
        </Button>
      </div>
    </>
  );
}

// In short what happened in the whole task of the chat.
function TaskShort({ model, taskId, conn }: { model: Model; taskId: Id; conn: Connection }) {
  const of = useMemo(() => ({ taskId }), [taskId]);
  const { trail } = useTrail(conn, of, { brief: true, inIt: (id) => model.chat(id)?.taskId === taskId });
  const openTrail = useOpenTrail();
  return trail && <ShortSummary trail={trail} onStep={(id) => openTrail(of, id)} />;
}

function CourseRow({ model, l: { step: s, work }, first, back, onOpen }: { model: Model; l: CourseLine; first: boolean; back: string; onOpen(): void }) {
  const users = s.by === 'user' || s.kind === 'question' || s.kind === 'permission'; // his word, also when it was no
  const bad = !work.length && (s.kind === 'command' ? s.state === 'failed' || !users : s.state === 'failed' && !users);
  const waits = s.kind !== 'order' && s.kind !== 'ask' && users && s.state === 'waiting'; // for his answer; an order waits for other chats
  const code = !work.length && ['command', 'commit', 'permission', 'refused', 'file'].includes(s.kind);
  const cwd = model.named(s.chatId)?.cwd;
  const text = s.kind === 'file' ? shortPath(inFolder(s.text, cwd)) : code ? s.text : preview(s.text);
  const said = verbOf(s);
  const title = (): React.ReactNode => {
    if (work.length) return null;
    if (first) return s.by === 'user' ? 'You asked' : <><Who model={model} id={s.by} /> {s.kind === 'tell' ? 'told it' : 'asked'}</>;
    switch (s.kind) {
      case 'ask':
      case 'tell':
      case 'started':
      case 'opened':
      case 'interrupt':
        return <>{upper(said)} <Who model={model} id={s.chatId} /></>;
      case 'agent':
        return s.name;
      case 'said':
        return s.by === 'user' ? 'You added' : <><Who model={model} id={s.by} /> wrote</>;
      case 'command':
        return s.by === 'user' ? 'You ran' : s.state === 'failed' ? 'A command failed' : 'A command failed, then worked';
      case 'tool':
        return 'A tool failed';
      case 'note':
        return null;
      default:
        return upper(said);
    }
  };
  const under = work.length ? workText(work) : s.kind === 'agent' ? (s.state === 'working' ? (s.now ?? 'At work') : back || wordOf(model, s)[0]) : text;
  const time = s.kind === 'agent' || s.kind === 'ask' ? took(s.ms) : '';
  const name = title();
  return (
    <li className={[work.length ? 'work' : '', bad ? 'bad' : waits ? 'waits' : s.state === 'working' ? 'works' : users ? 'yours' : ''].filter(Boolean).join(' ') || undefined}>
      <time>{clock(s.at)}</time>
      <button title={text} onClick={onOpen}>
        {name && <b>{name}</b>}
        <small className={code ? 'code' : undefined}>
          {under}
          {time && <i> · {time}</i>}
        </small>
        {back && s.kind !== 'agent' && <small className="back">{back}</small>}
        {!back && !first && s.kind === 'ask' && <small className="back">{s.state === 'failed' ? 'It did not get there' : s.state === 'done' ? 'Answered' : 'No answer yet'}</small>}
      </button>
    </li>
  );
}
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---------- the chosen step ---------- */

function Detail({ model, conn, run, of, trail, step, now, onHistory, onOpenChat, onFrom }: { model: Model; conn: Connection; run: Run; of: TrailOf; trail: Trail; step: TrailStep; now: number; onHistory(): void; onOpenChat(id: Id, seq: number, at: string): void; onFrom(of: TrailOf, at: string): void }) {
  const [got, setGot] = useState<TrailDetail | null>(null);
  const [error, setError] = useState('');
  const [whole, setWhole] = useState(false); // the user wants its long texts too
  const rows = JSON.stringify(step.rows); // changes when it grows
  const last = useRef(0);
  const growing = step.state === 'working';
  useEffect(() => {
    if (!rows) return;
    let gone = false;
    const load = () => {
      last.current = Date.now();
      conn.send({ type: 'get_trail', of, rows: JSON.parse(rows), ...(whole ? { whole } : {}) }).then(
        (d) => !gone && setGot(d as TrailDetail),
        (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e)),
      );
    };
    const timer = setTimeout(load, growing ? Math.max(0, last.current + FULL_MS - Date.now()) : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
    // Its state: the answer to a question comes without another line of the step.
  }, [conn, of, rows, step.state, whole]);

  const part = isPart(step);
  const letter = step.kind === 'said' && step.by !== 'user'; // words of another chat
  const up = trail.steps.find((s) => s.id === step.parentId);
  const seq = step.rows?.ranges[0]?.[0];
  // Steps without lines of their own (a chat that was opened) stand in the lines of the one above.
  const place = seq !== undefined ? { chatId: step.rows!.chatId, seq } : up?.rows?.ranges[0] && step.rows ? { chatId: up.rows.chatId, seq: up.rows.ranges[0][0] } : null;
  const target = place && model.chat(place.chatId);
  const left = place && !target ? model.leftChat(place.chatId) : undefined;
  const cwd = model.named(step.rows?.chatId)?.cwd;
  const live = step.state === 'working' || step.state === 'waiting';
  const drawn = useMemo(() => buildRows(got?.events ?? [], live), [got, live]);
  const calls = useMemo(() => drawn.flatMap((r) => (r.kind === 'tool' ? [r.tool] : r.kind === 'group' ? r.tools : [])), [drawn]);
  const did = useMemo(() => didOf(calls, unsure(trail.steps, step)), [calls, trail, step]);
  const others = drawn.filter((r) => !['tool', 'group', 'turn', 'text', 'thinking'].includes(r.kind));
  const nobody = part && got && !calls.length && !others.length;
  const facts = [
    known(step) && (step.state === 'working' && step.now ? step.now : wordOf(model, step, trail.summary.decisions)[0]),
    asksWhere(model, step),
    live ? `for ${took(now - Date.parse(step.at)) || 'a moment'}` : step.ms !== null && took(step.ms) && `in ${took(step.ms)}`,
    known(step) && `at ${clock(step.at)}`,
    step.tokens && `${tok(step.tokens.input)} tokens in, ${tok(step.tokens.output)} out`,
    step.count && (step.kind === 'file' ? `${step.count} edits` : `${step.count} times`),
  ].filter(Boolean);
  return (
    <div className="trail-d" tabIndex={0} aria-label="The chosen step">
      <header>
        <div>
          <h2>
            {step.kind === 'agent' ? (
              <>
                <span className="verb">Agent</span>
                <b>{step.name}</b>
                <span className="verb">of</span>
                <Who model={model} id={step.chatId} />
              </>
            ) : step.kind === 'order' ? (
              <>
                <Who model={model} id={step.by} />
                <span className="verb">gave an order to</span>
                <Who model={model} id={step.chatId} />
              </>
            ) : (
              <>
                {step.by !== 'user' && <Who model={model} id={step.by} />}
                {step.by !== 'user' || !verbOf(step).startsWith('you') ? <span className="verb">{isRun(step) ? step.text.replace('Ran', 'ran') : step.state === 'waiting' && ONE[step.kind] ? 'has no result yet of this step' : step.kind === 'reads' ? 'only read' : ONE[step.kind] && step.by !== 'user' ? (isHalted(step) ? ONE[step.kind]!.replace(/^\S+/, verbOf(step)) : ONE[step.kind]) : verbOf(step)}</span> : <b>{verbOf(step).replace('you', 'You')}</b>}
                {(part || step.kind === 'opened' || step.kind === 'interrupt') && <Who model={model} id={step.chatId} />}
              </>
            )}
          </h2>
          <Actions>
            {left && (
              <Button small title={`${left.name} was closed and is off the map. History can go on with it here.`} onClick={onHistory}>
                Find it in History
              </Button>
            )}
            {place && !left && !place.chatId.startsWith(NOT_FOUND) && (
              <Button small disabled={!target} title={target ? `Open ${target.name} at this place` : 'This chat is not in the app any more: Import can bring it back.'} onClick={() => onOpenChat(place.chatId, place.seq, step.id)}>
                {target ? 'Open the chat here' : 'The chat was removed'}
              </Button>
            )}
            {step.more && step.parentId && step.id.startsWith('m:') && (
              <Button small title="A trail of its own that begins at this step" onClick={() => onFrom({ messageId: step.id.slice(2), only: true }, step.id)}>
                Show what it did
              </Button>
            )}
            {letter && step.rows?.messageId && (
              <Button small title="What the chat that wrote this was doing" onClick={() => onFrom({ messageId: step.rows!.messageId! }, step.id)}>
                Show its own trail
              </Button>
            )}
          </Actions>
        </div>
        <p>{facts.join(' · ')}</p>
        {step.fromFile && <p>Read from its session file: this ran outside the app.</p>}
        {step.why && <p>Why this chat: {step.why}</p>}
        {step.notes?.map((n) => (
          <p key={n} className="trail-w">
            {n}
          </p>
        ))}
      </header>
      {error && <p className="err">{error}</p>}
      {!got && !error && rows && <p className="note">Reading…</p>}
      {!part && !letter && <Words step={step} />}
      {(part || letter) && got?.order && (
        <Section title={letter ? 'Message' : 'Order'}>
          <Letter id={`${step.id}/order`} model={model} step={step} text={got.order.text} height={260} />
          {got.order.images?.map((i) => <Img key={i.id} image={i} run={run} />)}
        </Section>
      )}
      {got && (
        <>
          {did.files.length > 0 && (
            <Section title={`Changed ${many(did.files.length, 'file')}`}>
              {did.files.map((f) => (
                <Changed key={f.path} id={step.id} {...f} name={shortPath(inFolder(f.path, cwd))} run={run} open={!part} />
              ))}
            </Section>
          )}
          <Calls title={`Ran ${many(did.commands.length, 'command')}`} id={step.id} calls={did.commands} run={run} open={!part} />
          <Calls title={`Used ${many(did.tools.length, 'other tool')}`} id={step.id} calls={did.tools} run={run} open={!part} />
          <Calls title="Did not run" id={step.id} calls={did.never} run={run} open={!part} />
          <Calls title="Did not finish" id={step.id} calls={did.broke} run={run} open={!part} />
          <Calls title="No result yet" id={step.id} calls={did.open} run={run} open={!part} unsure />
          {others.length > 0 && (
            <Section title="Asked and noted">
              {others.map((r) => (
                <p key={r.key} className={r.kind === 'error' ? 'trail-o bad' : 'trail-o'}>
                  {said(r)}
                </p>
              ))}
            </Section>
          )}
          {did.reads.length > 0 && <Reads reads={did.reads.map((r) => ({ ...r, text: shortPath(inFolder(r.text, cwd)) }))} open={!part} />}
          {got.cut && (
            <p className="note">
              Long texts are cut here.{' '}
              {whole ? (
                'Open the chat to see them whole.'
              ) : (
                <Button small onClick={() => setWhole(true)}>
                  Show all
                </Button>
              )}
            </p>
          )}
          {got.hidden > 0 && <p className="note">{got.hidden.toLocaleString()} later lines are left out here. Open the chat to see them.</p>}
          {nobody && !step.notes?.length && <p className="note">It used no tools for this.</p>}
          {part && (
            <Section title="Answer">
              {got.answer ? <Letter id={`${step.id}/answer`} model={model} step={step} text={got.answer} height={600} /> : <p className="note">{live || step.state === 'queued' ? 'Not there yet.' : step.kind === 'tell' ? 'A message like this needs none.' : 'The app has none.'}</p>}
            </Section>
          )}
        </>
      )}
    </div>
  );
}

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const ONE: Partial<Record<TrailStep['kind'], string>> = { command: 'ran a command', commit: 'ran a command', tool: 'used a tool', file: 'changed a file' };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

// The line of a step that is no part, whole: what the list cuts.
function Words({ step }: { step: TrailStep }) {
  if (['file', 'reads', 'command', 'commit', 'question'].includes(step.kind)) return null;
  return <p className="trail-o">{step.text}</p>;
}

// A letter between chats shows as it was written, without the app's frame around it.
function Letter({ id, model, step, text, height }: { id: string; model: Model; step: TrailStep; text: string; height: number }) {
  const from = model.named(step.by)?.name;
  const plain = step.by === 'app' ? appWords(text) : readIncoming(text, from).text || text;
  return (
    <Long id={id} height={height}>
      {step.by === 'user' && id.endsWith('/order') ? <div className="txt">{plain}</div> : <Markdown text={plain} />}
    </Long>
  );
}

function Changed({ id, path, name, calls, run, open: first }: { id: string; path: string; name: string; calls: ToolCall[]; run: Run; open: boolean }) {
  const [open, setOpen] = useState(first);
  const diffs = calls.flatMap((c) => c.diffs);
  const sum = diffs.map(diffStats).reduce((a, d) => ({ added: a.added + d.added, removed: a.removed + d.removed }), { added: 0, removed: 0 });
  const failed = calls.filter((c) => c.status === 'failed').length;
  return (
    <div className="trail-f">
      <button className="trail-c" aria-expanded={open} onClick={() => setOpen(!open)}>
        <code title={path}>{name}</code>
        {failed > 0 && <Word is="crashed">{failed === calls.length ? 'Failed' : `${failed} failed`}</Word>}
        <Lines {...sum} />
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="term">
          {calls.map((c) => (c.diffs.length ? c.diffs.map((d, i) => <DiffView key={c.key + i} id={`${id}:${c.key}:d${i}`} diff={d} />) : <Tool key={c.key} t={c} run={run} />))}
        </div>
      )}
    </div>
  );
}

// One call in one line; a click shows its whole text and what it printed.
const CALL_SIGN = { running: 'working', ok: 'done', failed: 'crashed', stopped: 'paused', held: 'paused' } as const;
// unsure: the chat asks him, so nobody knows whether this one runs.
function Call({ t, run, open: first, unsure }: { t: ToolCall; run: Run; open: boolean; unsure?: boolean }) {
  const [open, setOpen] = useState(first);
  const { text, more, whole } = lineOf(t);
  const never = went(t) === 'never';
  const time = t.endAt ? took(Date.parse(t.endAt) - Date.parse(t.at)) : '';
  return (
    <div className="trail-f">
      <button className="trail-c" aria-expanded={open} title={text} onClick={() => setOpen(!open)}>
        {!unsure && <Sign says is={never ? 'paused' : CALL_SIGN[t.status]} title={never ? 'Did not run' : { running: 'Running', ok: 'Done', failed: 'Failed', stopped: unfinished(t), held: 'Held back once by the app' }[t.status]} />}
        <code>
          {callKind(t.name, t.input) === 'tool' && `${toolName(t.name)} `}
          {text}
        </code>
        {more > 0 && <span className="trail-m">{more} more {more === 1 ? 'line' : 'lines'}</span>}
        {t.status === 'failed' ? <span className={never ? 'trail-m' : 'bad'}>{whyFailed(t)}</span> : <span className="trail-m">{unsure ? '' : t.status === 'running' ? 'Running' : t.status === 'stopped' ? unfinished(t) : time}</span>}
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="term">
          {unsure ? <pre className="dim">{whole}</pre> : <Tool t={t} run={run} />}
        </div>
      )}
    </div>
  );
}

const FEW = 6; // calls of a long list, until the user asks for all: what went wrong or goes on, and the last ones
function Calls({ title, id, calls, run, open, unsure }: { title: string; id: string; calls: ToolCall[]; run: Run; open: boolean; unsure?: boolean }) {
  const [all, setAll] = useState(false);
  if (!calls.length) return null;
  const loud = calls.filter((t) => t.status !== 'ok');
  const rest = calls.filter((t) => t.status === 'ok');
  const shown = new Set(all || calls.length <= FEW + 1 ? calls : [...loud, ...rest.slice(Math.min(rest.length, Math.max(0, rest.length - Math.max(0, FEW - loud.length))))]);
  const hidden = calls.length - shown.size;
  return (
    <Section title={title}>
      {calls.map((t) => shown.has(t) && <Call key={`${id}:${t.key}`} t={t} run={run} open={open && calls.length === 1} unsure={unsure} />)}
      {hidden > 0 && (
        <Button small className="more" onClick={() => setAll(true)}>
          {hidden} more, all of them finished
        </Button>
      )}
    </Section>
  );
}

function Reads({ reads, open: first }: { reads: { text: string; times: number }[]; open: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <section>
      <button className="trail-o-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h3>Read {many(reads.length, 'page or file').replace('page or files', 'pages and files')}</h3>
        <Icon name="chevron" />
      </button>
      {open && (
        <ul className="trail-e">
          {reads.map((r) => (
            <li key={r.text} title={r.text}>
              {r.text}
              {r.times > 1 && <span> {r.times} times</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function said(r: Row): string {
  switch (r.kind) {
    case 'user':
      return `You added: ${r.text}`;
    case 'permission':
      return askedTo(r.tool, r.input);
    case 'question':
      return `Asked you: ${r.questions.map((q) => `${q.question}${q.options.length ? ` (${q.options.map((o) => o.label).join(', ')})` : ''}`).join(' ') || 'a question the app could not show'}`;
    case 'answered':
      return `You answered: ${r.text}`;
    case 'shell':
      return `You ran: ${r.command}${r.end?.exitCode ? `, which ended with code ${r.end.exitCode}` : ''}`;
    case 'note':
    case 'error':
      return r.text;
    default:
      return '';
  }
}
