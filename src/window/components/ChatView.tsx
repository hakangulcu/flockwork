// The full-size chat view: one chat over the whole middle of the window, to work in it as in the CLI.
// Tool calls are one line each (expandable), edits show as diffs, images inline, and the composer has the
// chat's slash commands. The transcript is windowed: only the rows in view are drawn.
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { RemoveButton } from '../map/MapView';
import { Model, awaitsAnswer, clock, inputText, isRunning, shortPath } from '../model';
import { buildRows, duration, groupLabel, mainArg, toolName, windowRange, type Row, type ToolCall, type ToolItem } from '../rows';
import { ChatMemory, ChatSettings, Composer, ComposerFooter, DiffView, Folded, HandOver, Img, FromChat, PermissionCard, QuestionCard, type Run } from './chat';
import { Icon, accColor } from './icons';
import { Markdown } from './Markdown';

const ROW_GUESS = 34; // height of a row not measured yet
const OVERSCAN = 900;

export function ChatView(props: {
  model: Model;
  c: Chat;
  run: Run;
  onBack(): void;
  onOpenChat(id: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  draft: string; // text to put in the composer once
  onDrafted(): void;
  toast?: React.ReactNode;
}) {
  const { model, c, run, onAnswered } = props;
  const a = model.account(c.accountId);
  const info = model.infoOf(c);
  const events = model.transcripts[c.id];
  // A chat between turns, stopped or crashed runs no tool: a call left without a result shows as stopped.
  const live = isRunning(c) || awaitsAnswer(c);
  const rows = useMemo(() => buildRows(events ?? [], live), [events, live]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback(
    (key: string) =>
      setOpen((s) => {
        const n = new Set(s);
        if (n.has(key)) n.delete(key);
        else n.add(key);
        return n;
      }),
    [],
  );
  const stoppable = c.state !== 'stopped' && c.state !== 'crashed';
  const answer = (requestId: string, allow: boolean) =>
    void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId));
  const answerQuestion = (requestId: string, answers: Record<string, string> | null) =>
    void run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId));

  const draw = (row: Row): React.ReactNode => {
    switch (row.kind) {
      case 'user':
        if (row.from !== 'user') return <FromChat id={row.key} model={model} c={c} from={row.from} text={row.text} onOpen={props.onOpenChat} />;
        return (
          <div className="row you">
            <div className="who">
              <b>You</b>
            </div>
            {row.text && <div className="txt">{row.text}</div>}
            {row.images.length > 0 && (
              <div className="imgs">
                {row.images.map((i) => (
                  <Img key={i.id} image={i} run={run} />
                ))}
              </div>
            )}
          </div>
        );
      case 'text':
        return (
          <div className="row said">
            <Markdown text={row.text} />
          </div>
        );
      case 'thinking':
        return (
          <div className="row think">
            <button className="tl" aria-expanded={open.has(row.key)} onClick={() => toggle(row.key)}>
              <Chevron open={open.has(row.key)} />
              <span className="arg">Thinking</span>
            </button>
            {open.has(row.key) && <Folded id={row.key} className="out" text={row.text} lines={40} />}
          </div>
        );
      case 'tool':
      case 'group':
        return <ToolRow item={row} depth={0} open={open} toggle={toggle} run={run} />;
      case 'permission':
        return info.open.some((o) => o.requestId === row.requestId) ? (
          <PermissionCard tool={row.tool} input={row.input} onAnswer={(allow) => answer(row.requestId, allow)} />
        ) : (
          <div className="row tool">
            Asked to {row.tool === 'Bash' ? 'run' : 'use'} {inputText(row.input)}
          </div>
        );
      case 'question':
        return info.asks.some((q) => q.requestId === row.requestId) ? (
          <QuestionCard id={`${c.id}:${row.requestId}`} questions={row.questions} raw={row.raw} onAnswer={(answers) => answerQuestion(row.requestId, answers)} />
        ) : (
          <div className="row tool">Asked you: {row.questions.length ? row.questions.map((q) => q.question).join(' ') : 'a question it could not show'}</div>
        );
      case 'answered':
        return <div className="row tool">You answered: {row.text}</div>;
      case 'error':
        return <div className="row err">{row.text}</div>;
      case 'note':
        return <div className="row tool">{row.text}</div>;
      case 'turn':
        return (
          <div className="turn">
            <span>
              {clock(row.at)}
              {row.costUsd != null ? ` · $${row.costUsd.toFixed(3)}` : ''}
              {row.outputTokens != null ? ` · ${row.outputTokens.toLocaleString()} tokens out` : ''}
            </span>
          </div>
        );
    }
  };

  return (
    <section className="cv" aria-label={`Chat ${c.name}, full size`}>
      <div className="acc" style={{ '--c': accColor(a) } as React.CSSProperties}>
        <Icon name={a.look.icon} />
        {a.name}
        <span className="m">{a.plan ?? ''}</span>
      </div>
      <header className="cvh">
        <button className="mini" title="Back to the map (Esc)" onClick={props.onBack}>
          ← Map
        </button>
        <i className={'st ' + model.dot(c)} title={model.label(c)} />
        <div>
          <h2>{c.name}</h2>
          <p>{info.doing.startsWith(model.label(c)) ? info.doing : `${model.label(c)} · ${info.doing}`}</p>
        </div>
        {stoppable && (
          <button className="mini" title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
            Stop
          </button>
        )}
        <RemoveButton c={c} onRemove={props.onRemove} />
      </header>
      {c.openElsewhere && <div className="ro">Open in another window. Read only here until you close it there.</div>}
      <ChatSettings model={model} c={c} run={run}>
        <HandOver model={model} c={c} run={run} />
      </ChatSettings>
      <ChatMemory model={model} c={c} onMerge={props.onMerge} />
      <Transcript rows={rows} draw={draw} empty={!events ? 'Loading the chat…' : 'No messages yet.'} />
      <Composer
        big
        model={model}
        c={c}
        run={run}
        drafted={props.draft}
        onDrafted={props.onDrafted}
        footer={<ComposerFooter model={model} c={c} />}
        placeholder={
          c.openElsewhere
            ? 'Read only while it is open elsewhere'
            : info.asks.length
              ? 'Your answer to its question, in your own words'
              : `Message ${c.name}. "/" for its commands; paste or drop images.`
        }
      />
      {props.toast}
    </section>
  );
}

function Chevron({ open }: { open: boolean }) {
  return <span className="chev">{open ? '▾' : '▸'}</span>;
}

function ToolRow(props: { item: ToolItem; depth: number; open: ReadonlySet<string>; toggle(key: string): void; run: Run }) {
  const { item, open, toggle } = props;
  const isOpen = open.has(item.key);
  if (item.kind === 'group') {
    const running = item.tools.some((t) => t.status === 'running');
    const failed = item.tools.filter((t) => t.status === 'failed').length;
    const stopped = item.tools.some((t) => t.status === 'stopped');
    return (
      <div className="tool-row">
        <button className="tl" aria-expanded={isOpen} onClick={() => toggle(item.key)}>
          <Chevron open={isOpen} />
          <Status status={running ? 'running' : failed ? 'failed' : stopped ? 'stopped' : 'ok'} />
          <span className="arg">{groupLabel(item.tools)}</span>
          <span className="n">{item.tools.length}</span>
        </button>
        {isOpen && (
          <div className="kids">
            {item.tools.map((t) => (
              <ToolRow key={t.callId} {...props} item={{ kind: 'tool', key: 't:' + t.callId, tool: t }} depth={props.depth + 1} />
            ))}
          </div>
        )}
      </div>
    );
  }
  const t = item.tool;
  const calls = countCalls(t.children);
  const arg = shortPath(mainArg(t.name, t.input));
  return (
    <div className="tool-row">
      <button className="tl" aria-expanded={isOpen} onClick={() => toggle(item.key)}>
        <Chevron open={isOpen} />
        <Status status={t.status} />
        <b>{t.subagent ? 'Subagent' : toolName(t.name)}</b>
        <span className="arg" title={arg}>
          {t.subagent?.description || arg}
        </span>
        {t.subagent && <span className="n">{calls === 1 ? '1 tool call' : `${calls} tool calls`}</span>}
        <span className="dur">{t.status === 'running' ? 'running' : t.status === 'stopped' ? 'stopped' : duration(t.at, t.endAt)}</span>
      </button>
      {t.diffs.map((d, i) => (
        <DiffView key={d.path + i} id={`${item.key}:d${i}`} diff={d} />
      ))}
      {t.images.length > 0 && (
        <div className="imgs">
          {t.images.map((i) => (
            <Img key={i.id} image={i} run={props.run} />
          ))}
        </div>
      )}
      {isOpen && (
        <div className="detail">
          <p className="lbl">Input</p>
          <Folded id={`${item.key}:in`} className="out" text={inputOf(t)} lines={16} />
          {t.result !== null && (
            <>
              <p className="lbl">{t.status === 'failed' ? 'Error' : 'Result'}</p>
              {t.result ? <Folded id={`${item.key}:out`} className={'out' + (t.status === 'failed' ? ' bad' : '')} text={t.result} lines={14} /> : <p className="note">No text.</p>}
            </>
          )}
          {t.children.length > 0 && (
            <div className="kids">
              {t.children.map((k) => (
                <ToolRow key={k.key} {...props} item={k} depth={props.depth + 1} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function countCalls(items: ToolItem[]): number {
  return items.reduce((n, k) => n + (k.kind === 'group' ? k.tools.length : 1 + countCalls(k.tool.children)), 0);
}

function inputOf(t: ToolCall): string {
  const i = t.input as Record<string, unknown> | null;
  if (i && typeof i === 'object' && typeof i.command === 'string') return i.command;
  try {
    return JSON.stringify(t.input, null, 2) ?? '';
  } catch {
    return String(t.input);
  }
}

function Status({ status }: { status: ToolCall['status'] }) {
  if (status === 'running') return <i className="st working" title="Running" />;
  if (status === 'stopped') return <i className="st" title="Stopped before it finished" />;
  return status === 'ok' ? (
    <span className="ok" title="Done">
      ✓
    </span>
  ) : (
    <span className="bad" title="Failed">
      ✕
    </span>
  );
}

// The rows of a long transcript, drawn only where they can be seen. Heights are measured as rows appear (each
// row wrapper contains its children's margins); the browser's scroll anchoring keeps the view still when a row
// above it changes height. At the bottom, new rows keep the view there; but when the user opens or unfolds
// something, the line they clicked stays where it was.
function Transcript({ rows, draw, empty }: { rows: Row[]; draw(row: Row): React.ReactNode; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [view, setView] = useState({ top: 0, height: 800 });
  const [, measured] = useReducer((n: number) => n + 1, 0);
  const stick = useRef(true); // at the bottom: new rows keep it there
  // Only the user's own scrolling leaves the bottom: a row that grows later (an image that loads) or the browser's
  // scroll anchoring also scroll the box, and must not unstick it.
  const user = useRef({ at: 0, dragging: false });
  const touched = () => (user.current.at = performance.now());
  const frame = useRef(0);
  const anchor = useRef<{ el: Element; top: number; until: number } | null>(null);
  // Puts the line the user clicked back where it was, for a moment after the click (heights settle late).
  const hold = () => {
    const a = anchor.current;
    const b = box.current;
    if (!a || !b) return;
    if (!a.el.isConnected || performance.now() > a.until) {
      anchor.current = null;
      return;
    }
    const delta = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(delta) >= 1) b.scrollTop += delta;
  };
  const observer = useMemo(
    () =>
      new ResizeObserver((entries) => {
        let changed = false;
        for (const e of entries) {
          const el = e.target as HTMLElement;
          const key = el.dataset.key;
          if (!key || !el.isConnected) continue;
          const h = e.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height; // not rounded: no drift
          if (heights.current.get(key) !== h) {
            heights.current.set(key, h);
            changed = true;
          }
        }
        if (changed) measured();
        hold();
      }),
    [],
  );
  const sizes = rows.map((r) => heights.current.get(r.key) ?? ROW_GUESS);
  const { start, end, before, after } = windowRange(sizes, view.top, view.height, OVERSCAN);

  useLayoutEffect(() => {
    const b = box.current;
    if (anchor.current) hold();
    else if (b && stick.current) b.scrollTop = b.scrollHeight;
  });
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    setView({ top: b.scrollTop, height: b.clientHeight });
    const ro = new ResizeObserver(() => setView({ top: b.scrollTop, height: b.clientHeight }));
    ro.observe(b);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      className="scroll cvs"
      tabIndex={0}
      ref={box}
      onClickCapture={(e) => {
        // Opening a line or "show all": the view follows the clicked line, not the bottom.
        const el = (e.target as Element).closest('[aria-expanded], .more');
        if (!el) return;
        stick.current = false;
        anchor.current = { el, top: el.getBoundingClientRect().top, until: performance.now() + 1000 };
      }}
      onWheel={() => {
        anchor.current = null;
        touched();
      }}
      onKeyDown={() => {
        anchor.current = null;
        touched();
      }}
      onTouchMove={touched}
      onPointerDown={() => (user.current.dragging = true)}
      onPointerUp={() => (user.current.dragging = false)}
      onPointerCancel={() => (user.current.dragging = false)}
      onLoadCapture={(e) => {
        // An image that loads after the bottom was reached keeps the view at the bottom.
        const b = box.current;
        if (b && stick.current && !anchor.current && (e.target as Element).tagName === 'IMG') b.scrollTop = b.scrollHeight;
      }}
      onScroll={(e) => {
        const b = e.currentTarget;
        const atBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
        if (atBottom) stick.current = true;
        else if (user.current.dragging || performance.now() - user.current.at < 600) stick.current = false;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => setView({ top: b.scrollTop, height: b.clientHeight }));
      }}
    >
      <div className="cvw">
        <div style={{ height: before }} aria-hidden="true" />
        {rows.slice(start, end).map((row) => (
          <div
            key={row.key}
            data-key={row.key}
            ref={(el) => {
              if (!el) return;
              observer.observe(el);
              return () => observer.unobserve(el);
            }}
          >
            {draw(row)}
          </div>
        ))}
        <div style={{ height: after }} aria-hidden="true" />
        {!rows.length && <p className="note">{empty}</p>}
      </div>
    </div>
  );
}
