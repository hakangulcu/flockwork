// A chat as its terminal: what it wrote, ran and changed, line by line and as it happens, with a prompt to steer it. Drawn
// from the same transcript and rows as the full-size chat; the side panel and the full size show this one component.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { permissionLabel } from '../../shared/local';
import type { Chat, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { appWords, readIncoming } from '../exchanges';
import { preview } from '../markdown';
import { Model, askedTo, awaitsAnswer, clock, isRunning, shortPath, stepText } from '../model';
import { buildRows, duration, mainArg, onlyLooks, todosOf, toolName, type Row, type ToolCall, type ToolItem } from '../rows';
import { sayIn, useBeside } from '../state/live';
import type { Tab } from '../state/tab';
import { taken } from '../allowGuard';
import { Composer, DiffView, FirstMessage, Folded, Img, Long, PermissionCard, QuestionCard, ShellRow, inputOf, useUnfolded, writeTo, type Run } from './chat';
import { Gap, useLines } from './Gap';
import { accColor } from './icons';
import { Markdown } from './Markdown';
import { TrailButton } from './TrailButton';
import { Transcript } from './Transcript';

const OUT_LINES = 4;
const SUB_CALLS = 4; // of a subagent: the last ones, until the user asks for all

export const TABS: Record<Tab, string> = { chat: 'Chat', terminal: 'Terminal', agents: 'Agents', happened: 'What happened' };

// Agents only while it has some. The arrow keys go from one to the next; Enter shows it.
export function ViewTabs({ c, tab, onTab }: { c: Chat; tab: Tab; onTab(tab: Tab): void }) {
  const tabs = (Object.keys(TABS) as Tab[]).filter((t) => t !== 'agents' || c.agents?.length);
  return (
    <div
      className="cp-tabs"
      role="tablist"
      aria-label="Show as"
      onKeyDown={(e) => {
        const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!by) return;
        const all = [...e.currentTarget.children] as HTMLElement[];
        all[(all.indexOf(e.target as HTMLElement) + by + all.length) % all.length]?.focus();
        e.preventDefault();
      }}
    >
      {tabs.map((t) => (
        <button key={t} type="button" role="tab" aria-selected={t === tab} data-out={t === tab || undefined} title={t === 'terminal' ? '⌘T leaves it, to here' : undefined} aria-controls={`view-${c.id}`} tabIndex={t === tab ? 0 : -1} onClick={() => onTab(t)}>
          {TABS[t]}
          {t === 'agents' && <span className="n"> {c.agents!.length}</span>}
        </button>
      ))}
    </div>
  );
}

export function Terminal(props: {
  model: Model;
  c: Chat;
  run: Run;
  draft: string;
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  onOpenChat(id: Id): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
}) {
  const { model, c, run, onAnswered } = props;
  const info = model.infoOf(c);
  const { events, lead, place, end, begin, fill, times } = useLines(model, c);
  const running = isRunning(c) || awaitsAnswer(c) || (c.openElsewhere && c.state === 'working');
  const { live, said } = useBeside(c.id);
  const agents = workingAgents(c).map((a) => a.callId).join('\n');
  const done = useMemo(() => buildRows(events ?? [], running, said, new Set(agents.split('\n')), lead), [events, running, said, agents, lead]);
  // What is being written stands behind the rest, until its finished text comes there.
  const rows = useMemo(
    () => [
      ...done,
      ...(live.thinking ? [{ kind: 'thinking' as const, key: `${c.id}/live:thinking`, text: live.thinking }] : []),
      ...(live.assistant_text ? [{ kind: 'text' as const, key: `${c.id}/live:text`, text: live.assistant_text }] : []),
    ],
    [done, live, c.id],
  );
  const answer = (requestId: string, allow: boolean) =>
    void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId));
  const answerQuestion = (requestId: string, answers: Record<string, string> | null) =>
    taken(run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId)));
  const last = events?.at(-1)?.seq ?? 0;
  const say = useCallback((command: string, text: string) => sayIn(c.id, { after: last, command, text }), [c.id, last]);
  const stops = c.state === 'working' || c.state === 'waiting_for_chat';
  const box = useRef<HTMLDivElement>(null);

  const draw = (row: Row): React.ReactNode => {
    switch (row.kind) {
      case 'user':
        return row.from === 'user' ? (
          <Line sign=">" className="mine">
            {row.text}
            {row.images.length > 0 && (
              <div className="imgs">
                {row.images.map((i) => (
                  <Img key={i.id} image={i} run={run} />
                ))}
              </div>
            )}
            <TrailButton of={{ chatId: c.id }} row={row.key} />
          </Line>
        ) : (
          <From model={model} from={row.from} text={row.text} id={row.key} onOpen={props.onOpenChat} />
        );
      case 'text':
        return (
          <Line sign="●">
            <Markdown text={row.text} />
          </Line>
        );
      case 'thinking':
        return <Thinking row={row} live={row.key.endsWith('/live:thinking')} />;
      case 'tool':
        return <Tool t={row.tool} run={run} />;
      case 'group':
        return row.tools.map((t) => <Tool key={t.key} t={t} run={run} />);
      case 'permission':
        return info.open.some((o) => o.requestId === row.requestId) ? (
          <PermissionCard model={model} about={info.open.find((o) => o.requestId === row.requestId)!.about} requestId={`${c.id}:${row.requestId}`} tool={row.tool} input={row.input} onAnswer={(allow) => answer(row.requestId, allow)} />
        ) : (
          <Line sign="?" className="dim">
            {askedTo(row.tool, row.input)}
          </Line>
        );
      case 'question':
        return info.asks.some((q) => q.requestId === row.requestId) ? (
          <QuestionCard id={`${c.id}:${row.requestId}`} questions={row.questions} raw={row.raw} onAnswer={(answers) => answerQuestion(row.requestId, answers)} />
        ) : (
          <Line sign="?" className="dim">
            Asked you: {row.questions.length ? row.questions.map((q) => q.question).join(' ') : 'a question it could not show'}
          </Line>
        );
      case 'answered':
        return (
          <Line sign=">" className="mine">
            {row.text}
          </Line>
        );
      case 'shell':
        return <ShellRow c={c} row={row} run={run} />;
      case 'gap':
        return <Gap gap={row} fill={fill} onBegin={begin} />;
      case 'said':
        return (
          <Line sign=">" className="mine">
            {row.command}
            <Out>{row.text}</Out>
          </Line>
        );
      case 'error':
        return (
          <Line sign="●" className="bad">
            {row.text}
          </Line>
        );
      case 'note':
        return <p className="dim">{row.text}</p>;
      case 'turn':
        return (
          <p className="dim end">
            {[clock(row.at), row.costUsd != null && `$${row.costUsd.toFixed(3)}`, row.outputTokens != null && `${row.outputTokens.toLocaleString()} tokens out`].filter(Boolean).join(' · ')}
            <TrailButton of={{ chatId: c.id }} row={row.key} />
          </p>
        );
    }
  };

  const up = model.chat(c.parentId);
  return (
    <div
      className="term"
      ref={box}
      onKeyDown={(e) => {
        // What the prompt left of Esc: the command, then the turn.
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || (!c.shell && (!stops || c.openElsewhere || c.found))) return;
        e.preventDefault();
        e.stopPropagation();
        void run({ type: c.shell ? 'stop_shell' : 'stop_chat', chatId: c.id }).catch(() => {});
      }}
      onClick={(e) => {
        // As in a terminal, a click anywhere is a click into the prompt; not one that marks text or presses something.
        if (getSelection()?.isCollapsed === false || (e.target as Element).closest('button, a, input, select, textarea, summary, [role=listbox]')) return;
        box.current?.querySelector<HTMLElement>('.say textarea')?.focus({ preventScroll: true });
      }}
    >
      <Transcript rows={rows} draw={draw} place={place} times={times} end={end} empty={<FirstMessage model={model} c={c} loading={!events} />} after={(stops || c.openElsewhere) && <Working key={c.id} model={model} c={c} />} />
      {!c.found && !c.openElsewhere && (
        <Composer
          term
          model={model}
          c={c}
          run={run}
          drafted={props.draft}
          onDrafted={props.onDrafted}
          onSay={say}
          onApp={props.onApp}
          placeholder={info.asks.length || c.state === 'stopped' ? writeTo(c, info) : 'Message, / for commands, ! to run one in the shell'}
          footer={
            <p>
              {[permissionLabel(c.permissionMode), [model.modelLabel(c), c.effort].filter(Boolean).join(' '), model.ctxText(c), up && `${up.name} is told what you write`].filter(Boolean).join(' · ')}
            </p>
          }
        />
      )}
    </div>
  );
}

// A line with its sign in front; what wraps stays right of the sign.
export function Line({ sign, className = '', children }: { sign: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`ln1 ${className}`}>
      <span className="sign">{sign}</span>
      <div>{children}</div>
    </div>
  );
}

function Out({ children, bad }: { children: React.ReactNode; bad?: boolean }) {
  return <div className={bad ? 'got bad' : 'got'}>{children}</div>;
}

// "Lead > ...", in its account's colour: what it wrote for the user first, the letter to the chat folded.
function From({ model, from, text, id, onOpen }: { model: Model; from: Id; text: string; id: string; onOpen(id: Id): void }) {
  const f = model.named(from);
  const a = f && model.accountOf(f);
  const m = useMemo(() => readIncoming(from === 'app' ? appWords(text) : text, f?.name), [text, from, f?.name]);
  return (
    <div className="ln1 from" style={{ '--c': a && accColor(a) } as React.CSSProperties}>
      <span className="sign">
        {f && model.chat(from) ? (
          <button title={`Open ${f.name}${a ? ` (${a.name})` : ''}`} onClick={() => onOpen(f.id)}>
            {f.name}
          </button>
        ) : (
          (f?.name ?? (from === 'app' ? 'App' : 'A closed chat'))
        )}{' '}
        &gt;
      </span>
      <div>
        {m.notes && <p className="dim">{m.notes}</p>}
        {m.summary && <p>{preview(m.summary)}</p>}
        <Long id={id} height={m.summary ? 90 : 260}>
          <div className={m.summary ? 'dim' : undefined}>
            <Markdown text={m.text} />
          </div>
        </Long>
      </div>
    </div>
  );
}

// One line in both states, so the finished thought takes the place of the live one without a jump.
function Thinking({ row, live }: { row: Extract<Row, { kind: 'thinking' }>; live: boolean }) {
  const [open, setOpen] = useUnfolded(row.key);
  return (
    <Line sign="✻" className="dim">
      <button className="one" aria-expanded={open} onClick={() => setOpen(!open)}>
        Thinking{live ? `… ${row.text.trimEnd().split('\n').at(-1)}` : ''}
      </button>
      {open && !live && <p>{row.text}</p>}
    </Line>
  );
}

// "● Bash(npm test)" and under it what came back: the first lines, the diff, or a subagent's own calls.
export function Tool({ t, run }: { t: ToolCall; run: Run }) {
  const [open, setOpen] = useUnfolded(`${t.key}:input`);
  const arg = shortPath(mainArg(t.name, t.input));
  const took = t.subagent || Date.parse(t.endAt ?? t.at) - Date.parse(t.at) >= 10_000 ? duration(t.at, t.endAt) : '';
  const todos = todosOf(t.name, t.input);
  const lines = t.result ? t.result.trimEnd().split('\n').length : 0;
  // What a file holds or a search found is for the chat; the user sees how much it was.
  const quiet = t.status === 'ok' && (t.diffs.length > 0 || (onlyLooks(t.name) && lines > 2));
  return (
    <div className={`ln1 tool ${t.status}`}>
      <span className="sign" title={{ running: 'Running', ok: 'Done', failed: 'Failed', stopped: 'Stopped before it finished', held: 'Held back once by the app' }[t.status]}>
        ●
      </span>
      <div>
        <button className="one" aria-expanded={open} title={open ? 'Less' : 'The whole input'} onClick={() => setOpen(!open)}>
          {todos ? (
            <b>Update Todos</b>
          ) : (
            <>
              <b>{t.subagent ? 'Agent' : toolName(t.name)}</b>({t.subagent?.description || arg})
            </>
          )}
        </button>
        {open && <pre className="dim">{inputOf(t)}</pre>}
        {todos && (
          <Out>
            {todos.map((d, i) => (
              <div key={i} className={`todo ${d.status}`}>
                <span>{d.status === 'completed' ? '☒' : '☐'}</span>
                {d.text}
              </div>
            ))}
          </Out>
        )}
        {t.children.length > 0 && <Calls id={t.key} items={t.children} run={run} />}
        {t.diffs.map((d, i) => (
          <DiffView key={d.path + i} id={`${t.key}:d${i}`} diff={d} />
        ))}
        {t.images.length > 0 && (
          <div className="imgs">
            {t.images.map((i) => (
              <Img key={i.id} image={i} run={run} />
            ))}
          </div>
        )}
        {t.result && !(quiet && t.diffs.length > 0) && !(todos && t.status === 'ok') && (
          <Out bad={t.status === 'failed'}>
            <Folded plus id={`${t.key}:out`} text={t.result.trimEnd()} lines={quiet ? 0 : OUT_LINES} />
          </Out>
        )}
        {t.status === 'stopped' && <Out>Stopped before it finished</Out>}
        {(t.status === 'ok' || t.status === 'failed') && !t.result && !t.diffs.length && !t.images.length && <Out>No output</Out>}
        {took && <Out>{took}</Out>}
      </div>
    </div>
  );
}

// A subagent's own calls, under the call that started it.
function Calls({ id, items, run }: { id: string; items: ToolItem[]; run: Run }) {
  const [all, setAll] = useUnfolded(`${id}:calls`);
  const calls = items.flatMap((k) => (k.kind === 'group' ? k.tools : [k.tool]));
  const hidden = all ? 0 : Math.max(0, calls.length - SUB_CALLS);
  return (
    <div className="got">
      {hidden > 0 && (
        <button className="more" onClick={() => setAll(true)}>
          … +{hidden} earlier {hidden === 1 ? 'call' : 'calls'}
        </button>
      )}
      {calls.slice(hidden).map((t) => (
        <Tool key={t.key} t={t} run={run} />
      ))}
    </div>
  );
}

// "✻ Running npm test… 42 s · esc to stop", at the end while the chat is in a turn; of an outside chat always.
function Working({ model, c }: { model: Model; c: Chat }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const events = model.linesOf(c.id);
  // An outside CLI writes no line for what it does now: its step says what, and since when.
  const since = c.openElsewhere ? c.step?.since : (events[events.findLastIndex((e) => e.item.type === 'turn_end') + 1]?.at ?? c.step?.since);
  const waits = c.waitingFor && model.chat(c.waitingFor);
  const what = c.quietSince ? model.longStep(c) : waits ? `Waiting for ${waits.name}` : (stepText(c) ?? 'Working');
  const shown = since && duration(since, new Date().toISOString()).replace(/\.\d/, '');
  if ((c.openElsewhere && c.state !== 'working') || c.screenWaits) {
    // It waits for the user on its screen, as its card says, and does nothing meanwhile.
    return (
      <div className="ln1 dim" role="status">
        <span className="sign">✻</span>
        <div>{c.screenWaits ? model.infoOf(c).doing : 'At rest'}</div>
      </div>
    );
  }
  return (
    <div className="ln1 busy" role="status">
      <span className="sign">✻</span>
      <div>
        {what}…{' '}
        <span aria-hidden="true">
          {shown /* a new time each second is not said each second */}
          {!c.shell && !c.openElsewhere && ' · esc to stop'}
        </span>
      </div>
    </div>
  );
}
