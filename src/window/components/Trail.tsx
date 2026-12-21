// What happened between an order and its result. Left the tree of who worked on it and what each did, right the chosen step
// in full. It lies over the window, which stays as it was beneath: closing it goes back to where the user was.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EngineEvent, Id, Trail, TrailDetail, TrailOf, TrailStep } from '../../shared/protocol';
import { appWords, readIncoming } from '../exchanges';
import { preview } from '../markdown';
import { Model, askedTo, clock, shortPath, tok } from '../model';
import { buildRows, diffStats, windowRange, type Row, type ToolCall } from '../rows';
import type { Connection } from '../state/client';
import { FILTERS, STATE_DOT, STATE_WORDS, didOf, inFolder, isPart, opensAt, took, trailLines, verbOf, type TrailFilter, type TrailLine } from '../trail';
import { DiffView, Img, Long, type Run } from './chat';
import { Markdown } from './Markdown';
import { Who } from './messages';
import { Tool } from './Terminal';
import './trail.css';

/* ---------- the view ---------- */

const ROW = 28; // px, as in trail.css
const OVER = 400;
const known = (s: TrailStep) => Date.parse(s.at) > 0; // a chat that never had an order has a step without a time
const AGAIN_MS = 1_000; // the least time between two looks while the order goes on
const FULL_MS = 3_000; // and between two looks at the chosen step in full

export function TrailView(props: { model: Model; conn: Connection; run: Run; of: TrailOf; at?: string; onBack(): void; onHistory(): void; onOpenChat(id: Id, seq: number, at: string): void; onFrom(of: TrailOf, at: string): void }) {
  const { model, conn, of, onBack } = props;
  const [trail, setTrail] = useState<Trail | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<TrailFilter>('all');
  const [picked, setPicked] = useState<string | null>(props.at ?? null);
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [now, setNow] = useState(Date.now);
  const box = useRef<HTMLElement>(null);
  const tree = useRef<HTMLDivElement>(null);

  // Read again after something happened in one of its chats; slower when the engine needs long for it.
  const chats = useRef(new Set<Id>());
  useEffect(() => {
    let [gone, busy, dirty, wait] = [false, false, false, AGAIN_MS];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      timer = undefined;
      if (document.visibilityState === 'hidden' && chats.current.size) return void (dirty = true);
      [busy, dirty] = [true, false];
      const began = performance.now();
      conn.send({ type: 'get_trail', of }).then(
        (data) => {
          if (gone) return;
          const next = data as Trail;
          chats.current = new Set(next.steps.map((s) => s.chatId));
          const opens = opensAt(next, props.at);
          // A step keeps the fold it came with, or was given: nothing folds by itself when somebody is done.
          setFolds((was) => new Map(next.steps.map((s) => [s.id, was.get(s.id) ?? opens(s)])));
          setTrail(next);
          setPicked((p) => p ?? next.at);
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
      const id = e.type === 'transcript' ? e.event.chatId : e.type === 'chat' ? e.chat.id : e.type === 'message' ? e.message.from : null;
      if (e.type === 'snapshot' || (id && chats.current.has(id))) soon();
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
  }, [conn, of, props.at]);

  // What lies beneath takes no key and no click meanwhile, and has the focus again after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const beneath = [...(box.current?.parentElement?.children ?? [])].filter((x) => x !== box.current && !x.hasAttribute('inert'));
    for (const x of beneath) x.setAttribute('inert', '');
    return () => {
      for (const x of beneath) x.removeAttribute('inert');
      before?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!trail?.live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [trail?.live]);
  const loaded = !!trail;
  useEffect(() => tree.current?.focus({ preventScroll: true }), [loaded]);

  const lines = useMemo(() => (trail ? trailLines(trail, filter, folds) : []), [trail, filter, folds]);
  const at = lines.findIndex((l) => l.step.id === picked);
  const step = trail?.steps.find((s) => s.id === picked) ?? trail?.steps[0];
  const root = trail?.steps[0];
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
      else if (line.step.parentId) setPicked(line.step.parentId);
    } else return;
    e.preventDefault();
  };

  return (
    <section className="trail" ref={box} aria-label="What happened">
      <header className="cvh">
        <button className="mini" title="Back to where you were (Esc)" onClick={onBack}>
          ← Back
        </button>
        <div>
          <h2>What happened</h2>
          <p>
            {root ? (
              <>
                {(known(root) ? [STATE_WORDS[root.state], took(root.ms ?? (trail!.live ? now - Date.parse(root.at) : null)), `since ${clock(root.at)}`, preview(root.text)] : (root.notes ?? [])).filter(Boolean).join(' · ')}
              </>
            ) : (
              'Reading…'
            )}
          </p>
        </div>
        <div className="seg" role="group" aria-label="Show">
          {FILTERS.map((f) => {
            const n = f.id === 'all' ? 0 : (trail?.steps.filter((s) => s.tags?.includes(f.id as never)).length ?? 0);
            return (
              <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
                {n > 0 && ` ${n}`}
              </button>
            );
          })}
        </div>
      </header>
      {error && !trail && (
        <div className="empty">
          <h2>The app could not read this</h2>
          <p>{error}</p>
        </div>
      )}
      {trail && step && (
        <div className="trail-b">
          <div className="trail-l">
            {trail.notes.map((n) => (
              <p key={n} className="note trail-n">
                {n}
              </p>
            ))}
            <TreeOf key={filter} box={tree} model={model} lines={lines} at={at} picked={picked} now={now} onPick={setPicked} onFold={fold} onKeyDown={keys} none={FILTERS.find((f) => f.id === filter)!.none} found={filter === 'all' || trail.steps.some((s) => s.tags?.includes(filter))} />
          </div>
          <Detail key={step.id} {...props} trail={trail} step={step} now={now} />
        </div>
      )}
    </section>
  );
}

function TreeOf(props: { box: React.RefObject<HTMLDivElement | null>; model: Model; lines: TrailLine[]; at: number; picked: string | null; now: number; none: string; found: boolean; onPick(id: string): void; onFold(id: string, open: boolean): void; onKeyDown(e: React.KeyboardEvent): void }) {
  const { box, lines, at } = props;
  const [view, setView] = useState({ top: 0, height: 800 });
  const { start, end, before, after } = windowRange(lines.map(() => ROW), view.top, view.height, OVER);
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
    if (at * ROW < b.scrollTop) b.scrollTop = at * ROW;
    else if ((at + 1) * ROW > b.scrollTop + b.clientHeight) b.scrollTop = (at + 1) * ROW - b.clientHeight;
  }, [props.picked]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="trail-t" role="tree" aria-label="Steps" tabIndex={0} ref={box} aria-activedescendant={at < 0 ? undefined : `tr-${lines[at]!.step.id}`} onKeyDown={props.onKeyDown} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: before }} aria-hidden="true" />
      {lines.slice(start, end).map((l) => (
        <Line key={l.step.id} {...props} l={l} on={l.step.id === props.picked} />
      ))}
      <div style={{ height: after }} aria-hidden="true" />
      {!props.found && <p className="note trail-n">{props.none}</p>}
    </div>
  );
}

function Line({ model, l, on, now, onPick, onFold }: { model: Model; l: TrailLine; on: boolean; now: number; onPick(id: string): void; onFold(id: string, open: boolean): void }) {
  const { step: s } = l;
  const part = isPart(s);
  const verb = verbOf(s);
  const time = s.state === 'working' || s.state === 'waiting' ? took(now - Date.parse(s.at)) : took(s.ms);
  const mono = ['command', 'commit', 'file', 'tool', 'permission', 'refused'].includes(s.kind);
  const chat = model.named(s.chatId);
  // Waiting for another chat is not waiting for the user.
  const dot = s.state === 'waiting' && isPart(s) && chat?.state === 'waiting_for_chat' ? 'blocked' : STATE_DOT[s.state];
  const text = mono && s.kind !== 'file' ? s.text : s.kind === 'file' ? shortPath(inFolder(s.text, chat?.cwd)) : preview(s.text) || (s.kind === 'order' ? 'The order is not in the app' : '');
  const tokens = s.tokens && s.tokens.input + s.tokens.output;
  return (
    <div
      id={`tr-${s.id}`}
      className={'trail-r' + (on ? ' on' : '') + (l.now ? ' now' : '') + (part ? ' part' : '')}
      role="treeitem"
      aria-level={l.depth + 1}
      aria-selected={on}
      aria-expanded={l.kids ? l.open : undefined}
      style={{ '--d': Math.min(l.depth, 10) } as React.CSSProperties}
      onClick={() => onPick(s.id)}
      onDoubleClick={() => l.kids && onFold(s.id, !l.open)}
    >
      <span
        className="chev"
        aria-hidden="true"
        onClick={(e) => {
          if (!l.kids) return;
          e.stopPropagation();
          onFold(s.id, !l.open);
        }}
      >
        {l.kids ? (l.open ? '▾' : '▸') : ''}
      </span>
      {part || !['done', 'stopped'].includes(s.state) ? <i className={'st ' + dot} title={STATE_WORDS[s.state]} /> : <i className="trail-dot" />}
      {s.kind === 'said' && s.by !== 'user' && <Who model={model} id={s.by} />}
      {verb && <span className="verb">{verb}</span>}
      {s.kind === 'agent' ? <b className="whom">{s.name}</b> : (part || s.kind === 'opened' || s.kind === 'interrupt') && <Who model={model} id={s.chatId} />}
      {s.agentKind && s.agentKind !== s.name && <span className="tag">{s.agentKind}</span>}
      <span className={'gist' + (mono ? ' code' : '')} title={s.kind === 'agent' ? s.name : text}>
        {l.now && s.now ? s.now : s.kind === 'agent' ? '' : text}
      </span>
      {s.lines && (
        <span className="trail-m">
          <span className="add">+{s.lines.added}</span> <span className="del">−{s.lines.removed}</span>
        </span>
      )}
      {s.count && <span className="trail-m">{s.kind === 'file' ? `${s.count} edits` : `${s.count} times`}</span>}
      {!!tokens && tokens >= 1000 && <span className="trail-m">{tok(tokens)} tokens</span>}
      {time && <time>{time}</time>}
    </div>
  );
}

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
  }, [conn, of, rows, growing, whole]);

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
  const did = useMemo(() => didOf(calls), [calls]);
  const others = drawn.filter((r) => !['tool', 'group', 'turn', 'text', 'thinking'].includes(r.kind));
  const nobody = part && got && !calls.length && !others.length;
  const facts = [
    !known(step) ? '' : step.now && live ? step.now : STATE_WORDS[step.state],
    live ? `for ${took(now - Date.parse(step.at)) || 'a moment'}` : step.ms !== null && took(step.ms) && `in ${took(step.ms)}`,
    known(step) && `at ${clock(step.at)}`,
    step.tokens && `${tok(step.tokens.input)} tokens in, ${tok(step.tokens.output)} out`,
    step.count && (step.kind === 'file' ? `${step.count} edits` : `${step.count} times`),
  ].filter(Boolean);
  return (
    <div className="trail-d scroll" tabIndex={0} aria-label="The chosen step">
      <header>
        <h3>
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
              {step.by !== 'user' || !verbOf(step).startsWith('you') ? <span className="verb">{step.kind === 'reads' ? 'only read' : verbOf(step)}</span> : <b>{verbOf(step).replace('you', 'You')}</b>}
              {(part || step.kind === 'opened' || step.kind === 'interrupt') && <Who model={model} id={step.chatId} />}
            </>
          )}
        </h3>
        {left && (
          <button className="mini" title={`${left.name} was closed and is off the map. History can go on with it here.`} onClick={onHistory}>
            Find it in History
          </button>
        )}
        {place && !left && (
          <button className="mini" disabled={!target} title={target ? `Open ${target.name} at this place` : 'This chat is not in the app any more: Import can bring it back.'} onClick={() => onOpenChat(place.chatId, place.seq, step.id)}>
            {target ? 'Open the chat here' : 'The chat was removed'}
          </button>
        )}
        {step.more && step.parentId && step.id.startsWith('m:') && (
          <button className="mini" title="A trail of its own that begins at this step" onClick={() => onFrom({ messageId: step.id.slice(2), only: true }, step.id)}>
            Show what it did
          </button>
        )}
        {letter && step.rows?.messageId && (
          <button className="mini" title="What the chat that wrote this was doing" onClick={() => onFrom({ messageId: step.rows!.messageId! }, step.id)}>
            Show its own trail
          </button>
        )}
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
            <Section title="Files changed" n={did.files.length}>
              {did.files.map((f) => (
                <Changed key={f.path} id={step.id} {...f} name={shortPath(inFolder(f.path, cwd))} run={run} open={!part} />
              ))}
            </Section>
          )}
          <Calls title="Commands" id={step.id} calls={did.commands} run={run} />
          <Calls title="Other tools" id={step.id} calls={did.tools} run={run} />
          {others.length > 0 && (
            <Section title="Asked and noted" n={others.length}>
              {others.map((r) => (
                <p key={r.key} className={r.kind === 'error' ? 'trail-o bad' : 'trail-o'}>
                  {said(r)}
                </p>
              ))}
            </Section>
          )}
          {did.reads.length > 0 && <Reads reads={did.reads.map((r) => ({ ...r, text: shortPath(inFolder(r.text, cwd)) }))} all={!part} />}
          {got.cut && (
            <p className="note">
              Long texts are cut here.{' '}
              {whole ? (
                'Open the chat to see them whole.'
              ) : (
                <button className="more" onClick={() => setWhole(true)}>
                  Show all
                </button>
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

function Section({ title, n, children }: { title: string; n?: number; children: React.ReactNode }) {
  return (
    <section>
      <h4>
        {title}
        {!!n && <span>{n}</span>}
      </h4>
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
      <button className="tl" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chev">{open ? '▾' : '▸'}</span>
        <span className="arg" title={path}>
          {name}
        </span>
        {failed > 0 && <span className="bad">{failed === calls.length ? 'failed' : `${failed} failed`}</span>}
        <span className="add">+{sum.added}</span>
        <span className="del">−{sum.removed}</span>
      </button>
      {open && (
        <div className="term">
          {calls.map((c) => (c.diffs.length ? c.diffs.map((d, i) => <DiffView key={c.key + i} id={`${id}:${c.key}:d${i}`} diff={d} />) : <Tool key={c.key} t={c} run={run} />))}
        </div>
      )}
    </div>
  );
}

const FIRST = 12; // calls and files of a long list, until the user asks for all
function Calls({ title, id, calls, run }: { title: string; id: string; calls: ToolCall[]; run: Run }) {
  const [all, setAll] = useState(false);
  if (!calls.length) return null;
  const hidden = all ? 0 : Math.max(0, calls.length - FIRST);
  return (
    <Section title={title} n={calls.length}>
      <div className="term">
        {hidden > 0 && (
          <button className="more" onClick={() => setAll(true)}>
            Show {hidden} earlier
          </button>
        )}
        {calls.slice(hidden).map((t) => (
          <Tool key={`${id}:${t.key}`} t={t} run={run} />
        ))}
      </div>
    </Section>
  );
}

function Reads({ reads, all: first }: { reads: { text: string; times: number }[]; all: boolean }) {
  const [all, setAll] = useState(first);
  return (
    <Section title="Pages and files read" n={reads.length}>
      <ul className="trail-e">
        {(all ? reads : reads.slice(0, FIRST)).map((r) => (
          <li key={r.text} title={r.text}>
            {r.text}
            {r.times > 1 && <span> {r.times} times</span>}
          </li>
        ))}
      </ul>
      {!all && reads.length > FIRST && (
        <button className="more" onClick={() => setAll(true)}>
          Show {reads.length - FIRST} more
        </button>
      )}
    </Section>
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
