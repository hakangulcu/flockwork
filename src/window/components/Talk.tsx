// A chat as messages: what the user wrote in a bubble at the right, what the chat says as plain text, and its steps folded to
// one line that opens (steps.ts). Only the rows in view are drawn. What it asks, and the text field, stand below (ChatFoot.tsx).
import { useMemo, useReducer, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { Model, askedTo, awaitsAnswer, clock, isRunning, shortPath } from '../model';
import { buildRows, duration, fold, groupLabel, mainArg, toolName, unfinished, type ToolCall, type ToolItem } from '../rows';
import { shownAt } from '../said';
import { alone, sayOf, seqOf, talkRows, type Step, type Steps, type TalkRow } from '../steps';
import { DiffView, FirstMessage, Folded, FromChat, Img, ShellRow, inputOf, isUnfolded, setUnfolded, useUnfolded, type Run } from './chat';
import { useBeside } from '../state/live';
import type { Mem } from '../side/places';
import { Gap, useLines } from './Gap';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { Sign } from './parts';
import { TrailButton } from './TrailButton';
import { Transcript } from './Transcript';

// place: the line to show first. mem: where he left it, when there is no such line, and where he is now. writes: what is being
// written shows behind the rest.
export function Talk({ model, c, run, place: from, mem, writes, onOpenChat }: { model: Model; c: Chat; run: Run; place?: number; mem?: Mem; writes?: boolean; onOpenChat(id: Id): void }) {
  const [left] = useState(() => (from === undefined ? mem?.current : null) ?? null);
  const { events, lead, place, end, begin, fill, times } = useLines(model, c, from ?? left?.seq);
  const there = useRef(!left);
  if (place !== undefined) there.current = true; // until its lines are here, the place that he left is still the one to keep
  const writing = useBeside(c.id).live.assistant_text;
  // A chat between turns, stopped or crashed runs no tool: a call left without a result shows as stopped.
  const live = isRunning(c) || awaitsAnswer(c) || (c.openElsewhere && c.state === 'working');
  const agents = workingAgents(c).map((x) => x.callId).join('\n');
  const built = useMemo(() => buildRows(events ?? [], live, [], new Set(agents.split('\n')), lead), [events, live, agents, lead]);
  const info = model.infoOf(c);
  const waiting = [...info.open, ...info.asks].map((x) => x.requestId).join('\n');
  const [folds, folded] = useReducer((n: number) => n + 1, 0);
  const [came, setCame] = useState(!left); // the steps that the user came for show, until they fold them
  const { rows, goal } = useMemo(() => {
    const wait = new Set(waiting.split('\n'));
    const goal = place !== undefined && came ? talkRows(built, wait).findLast((r) => seqOf(r.key) <= place)?.key : undefined;
    return { goal, rows: talkRows(built, wait, (r) => r.key === goal || opened(r)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, waiting, folds, place, came]);

  const all = useMemo<TalkRow[]>(() => (writes && writing ? [...rows, { kind: 'text', key: `${c.id}/live:text`, text: writing }] : rows), [rows, writes, writing, c.id]);

  const unfold = (row: Steps, on: boolean) => {
    if (!on) setCame(false);
    if (on) setUnfolded(namesOf(row)[0]!, true);
    else for (const key of namesOf(row)) setUnfolded(key, false);
    folded();
  };
  const draw = (row: TalkRow): React.ReactNode => {
    switch (row.kind) {
      case 'steps':
        return <StepsRow row={row} run={run} open={row.key === goal || opened(row)} onOpen={(on) => unfold(row, on)} />;
      case 'step':
        return (
          <div className={row.last ? 'step last' : 'step'}>
            <StepRow step={row.step} run={run} />
          </div>
        );
      case 'user':
        if (row.from !== 'user') return <FromChat id={row.key} model={model} c={c} from={row.from} text={row.text} onOpen={onOpenChat} />;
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
        return <ShellRow c={c} row={row} run={run} />;
      case 'gap':
        return <Gap gap={row} fill={fill} onBegin={begin} />;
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
  return <Transcript rows={all} draw={draw} place={place} off={times ? undefined : left?.off} mem={there.current ? mem : undefined} times={times} end={end} empty={<FirstMessage model={model} c={c} loading={!events} />} />;
}

/* ---------- its steps ---------- */

// Steps are named after the first one, and older lines can put more in front of it.
export const namesOf = (row: Steps) => row.steps.map((s) => `st:${s.kind === 'tool' ? s.tool.key : s.key}`);
export const opened = (row: Steps) => namesOf(row).some(isUnfolded);

const SIGN = { running: ['working', 'Running'], ok: ['done', 'Done'], failed: ['crashed', 'Failed'], stopped: ['new', 'Did not finish'], held: ['new', 'Held back once by the app'] } as const;
const Status = ({ status }: { status: ToolCall['status'] }) => <Sign says is={SIGN[status][0]} title={SIGN[status][1]} />;

export function StepsRow({ row, run, open, onOpen }: { row: Steps; run: Run; open: boolean; onOpen(open: boolean): void }) {
  const { text, state, failed } = sayOf(row.steps);
  const one = alone(row);
  return (
    <div className={open ? 'steps open' : 'steps'}>
      <button className="steps-line" aria-expanded={open} title={one ? shortPath(text) : undefined} onClick={() => onOpen(!open)}>
        <Status status={state} />
        <span>{shortPath(text)}</span>
        {failed && <em>{failed}</em>}
        <Icon name="chevron" />
      </button>
      {open && one && (
        <div className="step last">
          <Detail id={row.key} t={one} run={run} />
        </div>
      )}
    </div>
  );
}

export function StepRow({ step, run }: { step: Step; run: Run }) {
  const [open, setOpen] = useUnfolded(step.key);
  if (step.kind === 'tool') return <ToolRow item={step} run={run} />;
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
        <span className="dur">{t.status === 'running' ? 'running' : t.status === 'stopped' ? unfinished(t).toLowerCase() : duration(t.at, t.endAt)}</span>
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

const LINES = { in: 16, out: 14 }; // of what it ran and what that printed, before "Show all"

// Opens a step so far that these words of it show, also when they stand below its first lines.
export function openAt(step: Step, words: string): void {
  setUnfolded(step.key, true);
  if (step.kind !== 'tool') return;
  const parts = [{ id: `${step.key}:in`, text: inputOf(step.tool), lines: LINES.in }, { id: `${step.key}:out`, text: step.tool.result ?? '', lines: LINES.out }];
  const has = parts.find((x) => shownAt(x.text, words));
  if (has && !shownAt(fold(has.text, has.lines).shown, words)) setUnfolded(has.id, true);
}

function InOut({ id, t, run }: { id: string; t: ToolCall; run: Run }) {
  return (
    <div className="detail">
      <p className="lbl">Input</p>
      <Folded id={`${id}:in`} className="out" text={inputOf(t)} lines={LINES.in} />
      {t.result !== null && (
        <>
          <p className="lbl">{t.status === 'failed' ? 'Error' : 'Result'}</p>
          {t.result ? <Folded id={`${id}:out`} className={'out' + (t.status === 'failed' ? ' bad' : '')} text={t.result} lines={LINES.out} /> : <p className="note">No text.</p>}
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
