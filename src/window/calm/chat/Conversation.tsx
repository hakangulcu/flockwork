// What was said in a chat, as one reads it: its words at the left, his at the right on a ground of their own, and all that the
// machine did as one line each at its time (story.ts). A line goes to its thing, or opens where it stands. Only the rows in
// view are drawn (Transcript.tsx).
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { asksFor, nameOf } from '../../../shared/says';
import type { Chat, Id } from '../../../shared/protocol';
import { workingAgents } from '../../agents';
import { withoutStop } from '../../said';
import { firstSentence, preview } from '../../markdown';
import { appWords, readIncoming, writtenIn } from '../../exchanges';
import { awaitsAnswer, isRunning, shortPath, type Model } from '../../model';
import { buildRows } from '../../rows';
import { alone, sayOf, seqOf, type Steps } from '../../steps';
import { FirstMessage, Img, Long, ShellRow, setUnfolded, useUnfolded, isUnfolded, type Run } from '../../components/chat';
import { AskWho, markedIn, rangeOf } from '../../components/AskWho';
import { Gap, useLines } from '../../components/Gap';
import { Icon } from '../../components/icons';
import { Markdown } from '../../components/Markdown';
import { Button } from '../../components/parts';
import { StepRow, namesOf, openAt, opened } from '../../components/Talk';
import { TrailButton } from '../../components/TrailButton';
import { Transcript } from '../../components/Transcript';
import type { Mem } from '../../side/places';
import type { Thing } from '../../side/thing';
import { useBeside } from '../../state/live';
import { clockOf } from '../parts';
import { lastOrder, storyOf, type Did, type StoryRow } from './story';
import './chat.css';

// place: the line to show first. words: those that get marked in it. mem: where he left it, and where he is now. onGo: opens one thing further.
export function Conversation({ model, c, run, place: from, words, mem, onGo }: { model: Model; c: Chat; run: Run; place?: number; words?: string; mem?: Mem; onGo(t: Thing): void }) {
  const [left] = useState(() => (from === undefined ? mem?.current : null) ?? null);
  const { events, lead, place, end, begin, fill, times } = useLines(model, c, from ?? left?.seq);
  const there = useRef(!left);
  if (place !== undefined) there.current = true; // until its lines are here, the place that he left is still the one to keep
  const writing = useBeside(c.id).live.assistant_text;
  // A chat between turns, stopped or crashed runs no tool: a call left without a result shows as stopped.
  const live = isRunning(c) || awaitsAnswer(c) || (c.openElsewhere && c.state === 'working');
  const working = workingAgents(c).map((x) => x.callId).join('\n');
  const asked = asksFor(c)?.id;
  const built = useMemo(() => buildRows(events ?? [], live, [], new Set(working.split('\n')), lead, asked), [events, live, working, lead, asked]);
  const info = model.infoOf(c);
  const waiting = [...info.open, ...info.asks].map((x) => x.requestId).join('\n');
  const [folds, folded] = useReducer((n: number) => n + 1, 0);

  // Orders fold when he comes back to the chat, or while he stands at its end: never above the line that he reads.
  const [since, setSince] = useState<string>();
  // What he came for shows, until he folds it.
  const [came, setCame] = useState(true);
  const isOpen = (row: Steps) => {
    const at = row.steps.map((x) => seqOf(x.key));
    return opened(row) || (came && from !== undefined && !alone(row) && Math.min(...at) <= from && from <= Math.max(...at));
  };
  // By its name or id; what a letter calls by an id of the Claude app, by the message that the app has of it.
  const named = (name: string, text: string) =>
    model.chats.find((x) => x.name === name || x.id === name || x.sessionId === name)?.id ?? (text && name.startsWith('local_') ? model.messages.findLast((m) => m.from === c.id && m.to !== 'user' && m.text.trim() === text.trim())?.to : undefined);
  const nameById = (id: Id) => {
    const x = model.named(id);
    return x && nameOf(x);
  };
  const rows = useMemo(
    () => storyOf({ c, rows: built, events: events ?? [], lead, waits: new Set(waiting.split('\n')), chatNamed: named, nameOf: nameById, unfolded: isOpen, open: isUnfolded, place: came ? place : undefined, since }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [built, waiting, folds, place, came, since, c.agents, c.parentId, model.chats.length, model.messages.length],
  );
  // A letter or a step with the words that he came for is open.
  const cameTo = useRef(false);
  const seen = words && !cameTo.current ? rows.findLast((r) => seqOf(r.key) === from) : undefined;
  if (seen) {
    cameTo.current = true;
    if (seen.kind === 'did') setUnfolded(`${seen.key}:did`, true);
    if (seen.kind === 'step') openAt(seen.step, words!);
    if (seen.kind === 'steps') {
      setUnfolded(namesOf(seen)[0]!, true);
      openAt(seen.steps[0]!, words!);
    }
  }
  const order = lastOrder(rows);
  useEffect(() => {
    if (order && (end.current || !since)) setSince(order);
  }, [order]); // eslint-disable-line react-hooks/exhaustive-deps
  // What a chat asks elsewhere stands under the conversation while it waits (ChatSide.tsx), not twice.
  const asksThere = (!!c.found || c.openElsewhere) && !c.closedAt && !!c.words?.asks;
  const all = useMemo<StoryRow[]>(() => {
    const last = rows.at(-1);
    if (asksThere && last?.kind === 'did' && last.what === 'asked') return rows.slice(0, -1);
    return writing ? [...rows, { kind: 'said', key: `${c.id}/live:text`, text: writing }] : rows;
  }, [rows, writing, c.id, asksThere]);

  const unfold = (row: Steps, on: boolean) => {
    if (on) setUnfolded(namesOf(row)[0]!, true);
    else {
      for (const key of namesOf(row)) setUnfolded(key, false);
      setCame(false);
    }
    if (on && alone(row)) setUnfolded(row.steps[0]!.key, true); // a step alone opens straight to what it did
    folded();
  };
  const fold = (id: string, on: boolean) => {
    setUnfolded(id, on);
    if (!on) setCame(false);
    folded();
  };
  const draw = (row: StoryRow): ReactNode => {
    switch (row.kind) {
      case 'said':
        return (
          <div className="k-said">
            <Markdown text={row.text} />
            <At at={row.at} day />
          </div>
        );
      case 'mine':
        return <Mine row={row} c={c} run={run} who={row.by ? nameOf(model.named(row.by) ?? { name: 'A closed chat' } as Chat) : 'You'} onWho={(line) => who(row.key, markedIn(line, row.text) ?? withoutStop(row.text))} />;
      case 'did':
        return row.what === 'from' ? <Letter row={row} model={model} c={c} onGo={onGo} /> : <DidLine row={row} c={c} run={run} onGo={onGo} />;
      case 'fold':
        return (
          <button className="k-fold" aria-expanded={row.open} onClick={() => fold(row.id, !row.open)}>
            <Icon name="chevron" />
            {row.open ? `Hide ${row.n} lines` : `Show ${row.n} lines${row.from && row.to ? `, ${when(row.from)}${clockOf(row.from) === clockOf(row.to) ? '' : ` to ${clockOf(row.to)}`}` : ''}`}
          </button>
        );
      case 'steps':
        return <StepsLine row={row} run={run} open={isOpen(row)} onOpen={(on) => unfold(row, on)} />;
      case 'step':
        return (
          <div className={row.last ? 'k-in last' : 'k-in'}>
            <StepRow step={row.step} run={run} />
          </div>
        );
      case 'shell':
        return <ShellRow c={c} row={row} run={run} />;
      case 'gap':
        return <Gap gap={row} fill={fill} onBegin={begin} />;
      case 'error':
        return (
          <Line sign="×" is="failed" at={row.at}>
            {row.text}
          </Line>
        );
      case 'note':
        return (
          <Line sign="·" at={row.at}>
            {row.text}
          </Line>
        );
      case 'turn':
        return (
          <p className="k-turn">
            {[row.costUsd != null && `$${row.costUsd.toFixed(3)}`, row.outputTokens != null && `${row.outputTokens.toLocaleString()} tokens written`].filter(Boolean).join(' · ')}
            <TrailButton of={{ chatId: c.id }} row={row.key} />
          </p>
        );
    }
  };
  const who = (key: string, text: string) => onGo({ kind: 'heard', of: { chatId: c.id, seq: seqOf(key), text } });
  return (
    <AskWho textOf={(key) => saidIn(model, all.find((r) => r.key === key))} onAsk={who} mark={words && place !== undefined ? { seq: place, words } : undefined}>
      <Transcript rows={all} draw={draw} place={place} off={times ? undefined : left?.off} to={words ? (row) => rangeOf(row, words) : undefined} mem={there.current ? mem : undefined} times={times} end={end} empty={<FirstMessage model={model} c={c} loading={!events} />} />
    </AskWho>
  );
}
// What somebody said in this line; null: nobody did, or it is still being written, or it is his answer to a question.
const saidIn = (model: Model, row: StoryRow | undefined): string | null => {
  if (!row || !seqOf(row.key)) return null;
  if (row.kind === 'said' || (row.kind === 'mine' && !row.answer)) return row.kind === 'mine' && row.by ? writtenIn(row.text, readIncoming(row.text)) || null : row.text;
  if (row.kind === 'did' && row.what === 'from') return writtenIn(row.text, letterIn(model, row)) || null;
  return row.kind === 'did' && ['to', 'opened', 'back'].includes(row.what) ? row.text || null : null;
};

// 14:05 today, "12 Dec, 14:05" else.
const when = (at: string) => (new Date(at).toDateString() === new Date().toDateString() ? clockOf(at) : `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${clockOf(at)}`);
// day: with its day, when that is not today.
const At = ({ at, day }: { at?: string; day?: boolean }) =>
  at ? (
    <time dateTime={at} title={when(at)}>
      {day ? when(at) : clockOf(at)}
    </time>
  ) : null;

function Mine({ row, c, run, who, onWho }: { row: Extract<StoryRow, { kind: 'mine' }>; c: Chat; run: Run; who: string; onWho(line: Element): void }) {
  const m = useMemo(() => (row.by ? readIncoming(row.text) : null), [row.by, row.text]);
  return (
    <div className="k-mine">
      <div className="k-his">
        {m ? (
          <>
            {m.summary && <p data-said>{preview(m.summary)}</p>}
            <Long id={row.key} height={m.summary ? 66 : 240}>
              <div className={m.summary ? 'k-rest' : undefined}>
                <Markdown text={m.text} />
              </div>
            </Long>
          </>
        ) : (
          row.text && (
            <Long id={row.key} height={320}>
              <p data-said>{row.text}</p>
            </Long>
          )
        )}
        {row.images.length > 0 && (
          <div className="imgs">
            {row.images.map((i) => (
              <Img key={i.id} image={i} run={run} />
            ))}
          </div>
        )}
      </div>
      <p className="k-by">
        {!row.answer && !row.by && row.text && (
          <Button small title="Which chats have these words, or those that you mark in them" onClick={(e) => onWho(e.currentTarget.closest('.k-mine')!)}>
            Who heard this?
          </Button>
        )}
        {!row.answer && <TrailButton of={{ chatId: c.id }} row={row.key} />}
        <span>
          {row.answer ? 'You answered' : who}
          {row.at && `, ${when(row.at)}`}
        </span>
      </p>
    </div>
  );
}

/* ---------- one line of what the machine did ---------- */

function Line({ sign, is, at, title, open, onClick, children }: { sign: ReactNode; is?: 'failed' | 'own' | 'dot'; at?: string; title?: string; open?: boolean; onClick?(): void; children: ReactNode }) {
  const inside = (
    <>
      <i data-is={is}>{sign}</i>
      <span>{children}</span>
      <At at={at} />
    </>
  );
  return onClick ? (
    <button className="k-line" title={title} aria-expanded={open} onClick={onClick}>
      {inside}
    </button>
  ) : (
    <div className="k-line">{inside}</div>
  );
}

function StepsLine({ row, run, open, onOpen }: { row: Steps & { at?: string }; run: Run; open: boolean; onOpen(open: boolean): void }) {
  const { text, state, failed } = sayOf(row.steps);
  const one = alone(row);
  return (
    <>
      <Line sign={state === 'running' ? <u /> : <Icon name="chevron" />} at={row.at} open={open} title={one ? shortPath(text) : undefined} onClick={() => onOpen(!open)}>
        <span className="k-one">{shortPath(text)}</span>
        {failed && <em>{failed}</em>}
      </Line>
      {open && one && (
        <div className="k-in last">
          <StepRow step={row.steps[0]!} run={run} />
        </div>
      )}
    </>
  );
}

const SIGNS = { to: '→', from: '←', called: '●', opened: '●', back: '✓', failed: '×', stopped: '–', asked: '?', held: '·' } as const;
// "Look at refunds: every place that reads a date" is "Look at refunds" where many stand together.
const cut = (name: string, most = 48) => {
  if (name.length <= most) return name;
  const head = /^.{8,48}?(?=[:;,.] )/.exec(name)?.[0];
  return head ?? `${name.slice(0, most).replace(/\s+\S*$/, '')}…`;
};
const some = (names: string[], n = 3) => (names.length > n + 1 ? `${names.slice(0, n).map((x) => cut(x)).join(' · ')} · ${names.length - n} more` : names.map((x) => cut(x)).join(' · '));
const list = (names: string[]) => (names.length > 3 ? [...names.slice(0, 2).map((x) => cut(x)), ''].join(', ').replace(/, $/, ` and ${names.length - 2} more`) : names.map((x) => cut(x)).join(', '));

function headOf({ what, names, tried }: Did): [string, string] {
  const n = names.length;
  switch (what) {
    case 'to':
      return [`To ${list(names)}`, ''];
    case 'opened':
      return [`Opened ${names[0]}`, ''];
    case 'called':
      return [n > 1 ? `Called ${n} agents` : 'Called an agent', some(names)];
    case 'stopped':
      return [n > 1 ? `Stopped ${n} agents` : 'Stopped', some(names)];
    case 'back':
      return n > 1 ? [`${n} agents finished`, some(names)] : [cut(names[0]!), ''];
    case 'failed':
      return tried ? [`${{ to: 'Not sent to', opened: 'Could not open', called: 'Could not start' }[tried]} ${list(names)}`, ''] : [cut(names[0]!), 'failed'];
    case 'held':
      return ['Held back once', `${cut(names[0]!)}:`];
    default:
      return ['It asked you', ''];
  }
}

// To the talk of the two, the agent or the team. What can be opened nowhere else shows under its line.
function DidLine({ row, c, run, onGo }: { row: Did; c: Chat; run: Run; onGo(t: Thing): void }) {
  const [open, setOpen] = useUnfolded(`${row.key}:did`);
  const [head, more] = headOf(row);
  const text = useMemo(() => (row.what === 'asked' ? row.text : row.text ? firstSentence(row.text) : ''), [row.text]);
  const [first] = row.agents;
  const go: Thing | null = row.chat ? { kind: 'talk', a: c.id, b: row.chat } : !first ? null : row.agents.length > 1 ? { kind: 'team', chatId: c.id, name: head, agentIds: row.agents } : { kind: 'agent', chatId: c.id, agentId: first };
  const longer = row.what === 'back' && row.text.trim() !== text;
  const unfolds = !go && (row.tools.length > 0 || longer);
  return (
    <>
      <Line sign={SIGNS[row.what]} is={row.what === 'failed' ? 'failed' : row.what === 'to' ? 'own' : row.what === 'called' || row.what === 'opened' ? 'dot' : undefined} at={row.at} title={row.names.length === 1 && row.names[0]!.length > 48 ? row.names[0] : undefined} open={unfolds ? open : undefined} onClick={go ? () => onGo(go) : unfolds ? () => setOpen(!open) : undefined}>
        <b>{head}</b>
        {more && `${more} `}
        <span data-said>{text}</span>
      </Line>
      {unfolds && open && (
        <div className="k-in last">
          {row.tools.map((tool) => (
            <StepRow key={tool.key} step={{ kind: 'tool', key: tool.key, tool }} run={run} />
          ))}
          {!row.tools.length && <Markdown text={row.text} />}
        </div>
      )}
    </>
  );
}

const letterIn = (model: Model, row: Did) => readIncoming(row.chat === 'app' ? appWords(row.text) : row.text, model.named(row.chat!)?.name);
// From another chat, or from the app itself.
function Letter({ row, model, c, onGo }: { row: Did; model: Model; c: Chat; onGo(t: Thing): void }) {
  const [open, setOpen] = useUnfolded(`${row.key}:did`);
  const f = model.named(row.chat!);
  const app = row.chat === 'app';
  const m = useMemo(() => letterIn(model, row), [row.text, app, f?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const gist = m.summary ? preview(m.summary) : firstSentence(m.text);
  const longer = !!m.notes || m.text.trim() !== gist;
  return (
    <>
      <Line sign={app ? '·' : '←'} is={app ? undefined : 'own'} at={row.at} open={longer ? open : undefined} onClick={longer ? () => setOpen(!open) : undefined}>
        <b>{app ? 'The app' : `${m.how === 'answer' ? 'Answer from' : 'From'} ${f ? nameOf(f) : 'a closed chat'}`}</b>
        <span data-said>{gist}</span>
        {f && f.projectId !== c.projectId && ` (${model.project(f.projectId)?.name ?? 'another project'})`}
      </Line>
      {longer && open && (
        <div className="k-in last">
          {m.notes && <p className="note">{m.notes}</p>}
          <Markdown text={m.text} />
          {f && (
            <button className="s-link" onClick={() => onGo({ kind: 'talk', a: c.id, b: f.id })}>
              All messages between the two
            </button>
          )}
        </div>
      )}
    </>
  );
}
