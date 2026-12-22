// A chat as messages: what the user wrote in a bubble at the right, what the chat says as plain text, and its steps folded to
// one line that opens (steps.ts). Only the rows in view are drawn. What it asks stands in one card above the text field.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { doingNow } from '../chatNow';
import { Model, askedTo, awaitsAnswer, clock, isRunning, shortPath } from '../model';
import { buildRows, duration, groupLabel, mainArg, toolName, type ToolCall, type ToolItem } from '../rows';
import { callsOf, sayOf, talkRows, type Step, type Steps, type TalkRow } from '../steps';
import { Composer, DiffView, FirstMessage, Folded, FromChat, Img, PermissionCard, QuestionCard, ShellRow, inputOf, useUnfolded, writeTo, type Run } from './chat';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { Sign } from './parts';
import { TrailButton } from './TrailButton';
import { Transcript } from './Transcript';

export function Talk(props: {
  model: Model;
  c: Chat;
  run: Run;
  place?: number; // the line to show first
  draft: string;
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  onOpenChat(id: Id): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
}) {
  const { model, c, run, place, onAnswered } = props;
  const events = model.transcripts[c.id];
  // A chat between turns, stopped or crashed runs no tool: a call left without a result shows as stopped.
  const live = isRunning(c) || awaitsAnswer(c) || (c.openElsewhere && c.state === 'working');
  const agents = workingAgents(c).map((x) => x.callId).join('\n');
  const built = useMemo(() => buildRows(events ?? [], live, [], new Set(agents.split('\n'))), [events, live, agents]);
  const { open, asks } = model.infoOf(c);
  const waiting = [...open, ...asks].map((x) => x.requestId).join('\n');
  const rows = useMemo(() => talkRows(built, new Set(waiting.split('\n'))), [built, waiting]);
  const goal = place === undefined ? undefined : rows.findLast((r) => Number(/\d+$/.exec(r.key)?.[0]) <= place)?.key;

  // The step at work says itself what it does: no second line for it, only its time.
  const now = doingNow(model, c);
  const last = rows.at(-1);
  const saidBy = now && last?.kind === 'steps' && sayOf(last.steps).text === now.text ? last.key : null;

  const draw = (row: TalkRow): React.ReactNode => {
    switch (row.kind) {
      case 'steps':
        return <StepsRow row={row} run={run} start={row.key === goal} since={row.key === saidBy ? now!.since : null} />;
      case 'user':
        if (row.from !== 'user') return <FromChat id={row.key} model={model} c={c} from={row.from} text={row.text} onOpen={props.onOpenChat} />;
        return (
          <div className="row mine">
            <div className="row you">
              {row.text && <div className="txt">{row.text}</div>}
              {row.images.length > 0 && (
                <div className="imgs">
                  {row.images.map((i) => (
                    <Img key={i.id} image={i} run={run} />
                  ))}
                </div>
              )}
            </div>
            <p className="aside">
              <TrailButton of={{ chatId: c.id }} row={row.key} />
              {clock(row.at)}
            </p>
          </div>
        );
      case 'text':
        return (
          <div className="row said">
            <Markdown text={row.text} />
          </div>
        );
      case 'question':
        return <p className="row told">Asked you: {row.questions.length ? row.questions.map((q) => q.question).join(' ') : 'a question it could not show'}</p>;
      case 'answered':
        return (
          <div className="row mine">
            <div className="row you">
              <div className="txt">{row.text}</div>
            </div>
          </div>
        );
      case 'shell':
        return <ShellRow c={c} row={row} />;
      case 'error':
        return (
          <p className="row wrong">
            <Sign is="crashed" />
            <span>{row.text}</span>
          </p>
        );
      case 'note':
        return <p className="row told">{row.text}</p>;
      case 'turn':
        return (
          <p className="aside turn">
            {[clock(row.at), row.costUsd != null && `$${row.costUsd.toFixed(3)}`, row.outputTokens != null && `${row.outputTokens.toLocaleString()} tokens out`].filter(Boolean).join(' · ')}
            <TrailButton of={{ chatId: c.id }} row={row.key} />
          </p>
        );
    }
  };
  const up = model.chat(c.parentId);
  return (
    <>
      <Transcript rows={rows} draw={draw} place={place} empty={<FirstMessage model={model} c={c} loading={!events} />} after={now && !saidBy && <Doing model={model} c={c} now={now} />} />
      <Asks
        model={model}
        c={c}
        onAllow={(requestId, allow) => void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId))}
        onAnswer={(requestId, answers) => void run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId))}
      />
      <Composer model={model} c={c} run={run} drafted={props.draft} onDrafted={props.onDrafted} onApp={props.onApp} placeholder={writeTo(c, asks.length, up && !up.found ? `. ${up.name} is told what you write` : ', / for commands')} />
    </>
  );
}

// What waits for the user's word: one at a time, right above the text field.
function Asks({ model, c, onAllow, onAnswer }: { model: Model; c: Chat; onAllow(requestId: string, allow: boolean): void; onAnswer(requestId: string, answers: Record<string, string> | null): void }) {
  const { open, asks } = model.infoOf(c);
  const [p, q] = [open[0], asks[0]];
  if (p) return <PermissionCard requestId={`${c.id}:${p.requestId}`} tool={p.tool} input={p.input} of={open.length + asks.length} onAnswer={(allow) => onAllow(p.requestId, allow)} />;
  return q ? <QuestionCard field id={`${c.id}:${q.requestId}`} questions={q.questions} raw={q.raw} onAnswer={(answers) => onAnswer(q.requestId, answers)} /> : null;
}

// The last line while something goes on: what, and for how long.
const Doing = ({ model, c, now }: { model: Model; c: Chat; now: { text: string; since: string | null } }) => (
  <p className="doing">
    <Sign is={model.dot(c)} />
    <span>{now.text}</span>
    {now.since && <Took since={now.since} />}
  </p>
);

function Took({ since }: { since: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <small>{duration(since, new Date().toISOString()).replace(/\.\d/, '')}</small>;
}

/* ---------- its steps ---------- */

const SIGN = { running: ['working', 'Running'], ok: ['done', 'Done'], failed: ['crashed', 'Failed'], stopped: ['new', 'Stopped before it finished'] } as const;
const Status = ({ status }: { status: ToolCall['status'] }) => <Sign is={SIGN[status][0]} title={SIGN[status][1]} />;

// start: the user came for something in it, so it shows open. since: it is at work since then.
function StepsRow({ row, run, start, since }: { row: Steps; run: Run; start: boolean; since: string | null }) {
  const [kept, setKept] = useUnfolded(row.key);
  const [begin, setBegin] = useState(start);
  const open = kept || begin;
  const { text, state, failed } = sayOf(row.steps);
  const [one] = callsOf(row.steps);
  const alone = row.steps.length === 1 && row.steps[0]!.kind === 'tool' ? one : undefined;
  return (
    <div className="steps">
      <button
        className="steps-line"
        aria-expanded={open}
        title={alone ? shortPath(text) : undefined}
        onClick={() => {
          setBegin(false);
          setKept(!open);
        }}
      >
        <Status status={state} />
        <span>{shortPath(text)}</span>
        {failed && <em>{failed}</em>}
        {since && <Took since={since} />}
        <Icon name="chevron" />
      </button>
      {open && <div className="steps-all">{alone ? <Detail id={row.key} t={alone} run={run} /> : row.steps.map((s) => <OneStep key={s.key} step={s} run={run} />)}</div>}
    </div>
  );
}

function OneStep({ step, run }: { step: Step; run: Run }) {
  const [open, setOpen] = useUnfolded(step.key);
  if (step.kind === 'tool' || step.kind === 'group') return <ToolRow item={step} run={run} />;
  if (step.kind === 'permission') return <p className="told">{askedTo(step.tool, step.input)}</p>;
  return (
    <>
      <button className="tl" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" />
        <span className="arg">Thinking</span>
      </button>
      {open && <Folded id={step.key + ':all'} className="out" text={step.text} lines={40} />}
    </>
  );
}

function ToolRow({ item, run }: { item: ToolItem; run: Run }) {
  const [open, setOpen] = useUnfolded(item.key);
  if (item.kind === 'group') {
    const failed = item.tools.some((t) => t.status === 'failed');
    const status = item.tools.some((t) => t.status === 'running') ? 'running' : failed ? 'failed' : item.tools.some((t) => t.status === 'stopped') ? 'stopped' : 'ok';
    return (
      <div className="tool-row">
        <button className="tl" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" />
          <Status status={status} />
          <span className="arg">{groupLabel(item.tools)}</span>
        </button>
        {open && (
          <div className="kids">
            {item.tools.map((t) => (
              <ToolRow key={t.key} item={{ kind: 'tool', key: t.key, tool: t }} run={run} />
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
      <button className="tl" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" />
        <Status status={t.status} />
        <b>{t.subagent ? 'Agent' : toolName(t.name)}</b>
        <span className="arg" title={arg}>
          {t.subagent?.description || arg}
        </span>
        {t.subagent && <span className="n">{calls === 1 ? '1 step' : `${calls} steps`}</span>}
        <span className="dur">{t.status === 'running' ? 'running' : t.status === 'stopped' ? 'stopped' : duration(t.at, t.endAt)}</span>
      </button>
      <Shown id={item.key} t={t} run={run} />
      {open && <InOut id={item.key} t={t} run={run} />}
    </div>
  );
}

// What a call changed and the pictures it gave show with it; its input and result are one click further.
const Shown = ({ id, t, run }: { id: string; t: ToolCall; run: Run }) => (
  <>
    {t.diffs.map((d, i) => (
      <DiffView key={d.path + i} id={`${id}:d${i}`} diff={d} />
    ))}
    {t.images.length > 0 && (
      <div className="imgs">
        {t.images.map((i) => (
          <Img key={i.id} image={i} run={run} />
        ))}
      </div>
    )}
  </>
);

const Detail = (props: { id: string; t: ToolCall; run: Run }) => (
  <>
    <Shown {...props} />
    <InOut {...props} />
  </>
);

function InOut({ id, t, run }: { id: string; t: ToolCall; run: Run }) {
  return (
    <div className="detail">
      <p className="lbl">Input</p>
      <Folded id={`${id}:in`} className="out" text={inputOf(t)} lines={16} />
      {t.result !== null && (
        <>
          <p className="lbl">{t.status === 'failed' ? 'Error' : 'Result'}</p>
          {t.result ? <Folded id={`${id}:out`} className={'out' + (t.status === 'failed' ? ' bad' : '')} text={t.result} lines={14} /> : <p className="note">No text.</p>}
        </>
      )}
      {t.children.length > 0 && (
        <div className="kids">
          {t.children.map((k) => (
            <ToolRow key={k.key} item={k} run={run} />
          ))}
        </div>
      )}
    </div>
  );
}

function countCalls(items: ToolItem[]): number {
  return items.reduce((n, k) => n + (k.kind === 'group' ? k.tools.length : 1 + countCalls(k.tool.children)), 0);
}
