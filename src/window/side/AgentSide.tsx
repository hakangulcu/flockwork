// One agent of a chat, near: what came out, or what it does now; what it was asked; then all that it said and did, the newest
// first. To look at only: nobody writes to an agent but the one that called it.
import { useMemo, useRef, useState } from 'react';
import type { Chat, ChatAgent, TranscriptEvent } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { startedBy, workingAgents } from '../agents';
import type { Model } from '../model';
import { AgentMenu } from '../calm/find/ThingMenus';
import { resultLine } from '../../shared/result';
import { Row, Sign, Time, lasted } from '../calm/parts';
import { Long, setUnfolded, type Run } from '../components/chat';
import { useAgentLines } from '../components/Gap';
import { Markdown } from '../components/Markdown';
import { StepRow, StepsRow, namesOf, opened } from '../components/Talk';
import { agentRows } from '../rows';
import { seqOf, talkRows, type Steps, type TalkRow } from '../steps';
import { isSilent, lastSign, standsOf, whenAt } from './around';
import { Body, Foot, Frame, Go, vendorOf, type SideProps } from './parts';
import type { Thing } from './thing';

const FIRST = 12;
const MORE = 60;
const LATE_MS = 3 * 60_000; // an agent does something sooner: then what came before is missing, a long one is read from near its end

export function AgentSide({ s, thing, c }: { s: SideProps; thing: Extract<Thing, { kind: 'agent' }>; c: Chat }) {
  const { model } = s;
  // It goes with the next message to its chat: what he reads stays until he leaves it.
  const seen = useRef<ChatAgent | undefined>(undefined);
  seen.current = c.agents?.find((a) => a.id === thing.agentId) ?? seen.current;
  const a = seen.current;
  const up = a && startedBy(c, a);
  const who = (
    <span className="c-who">
      <Sign vendor={vendorOf(model, c)} />
      Agent of
      <button className="s-to" onClick={() => s.onGo(up && 'callId' in up ? { kind: 'agent', chatId: c.id, agentId: up.id } : { kind: 'chat', id: c.id })}>
        {up && 'callId' in up ? up.name : nameOf(c)}
      </button>
    </span>
  );
  const foot = <Foot to={<Go onClick={() => s.onGo({ kind: 'chat', id: c.id })}>{goTo(c)}</Go>}>Only {nameOf(c)} can write to it.</Foot>;
  if (!a)
    return (
      <Frame s={s} thing={thing} name="This agent is no longer listed" who={who}>
        <Body thing={thing}>
          <p className="s-none">What it brought is in the chat.</p>
        </Body>
        {foot}
      </Frame>
    );
  return (
    <Frame s={s} thing={thing} name={a.name} who={who} ways={<AgentMenu c={c} a={a} onGo={s.onGo} />} about={<p className="s-words" data-silent={isSilent(a, model.now, c.agents) || undefined}>{[standsOf(a, model.now, c.agents), a.run?.name].filter(Boolean).join(' · ')}</p>}>
      <Did s={s} thing={thing} c={c} a={a} by={up && 'callId' in up ? up.name : nameOf(c)} />
      {foot}
    </Frame>
  );
}

export const short = (name: string) => (name.length > 28 ? `${name.slice(0, 26).trimEnd()}…` : name);
// One outside the app, or closed, takes no message here.
export const goTo = (c: Chat) => `${c.found || c.openElsewhere || c.closedAt ? 'Open' : 'Write to'} ${short(nameOf(c))}`;

const plain = (text: string) => text.replace(/[*`#\s.]+/g, ' ').trim();
const same = (answer: string, line?: string) => !!line && plain(answer) === plain(line);

// What it was asked, what it did, and its answer.
export function useDid(model: Model, c: Chat, a: ChatAgent) {
  const { events, before, fill } = useAgentLines(model, c, a.callId);
  const working = workingAgents(c).map((x) => x.callId).join('\n');
  const { job, rows, answer } = useMemo(() => agentRows(events ?? [], a, new Set(working.split('\n'))), [events, a.callId, a.state, working]); // eslint-disable-line react-hooks/exhaustive-deps
  return { events, before, fill, job, rows, answer };
}

// What came out: its first sentence, then all of it.
export const Came = ({ a, answer, says }: { a: ChatAgent; answer: string; says: string }) => (
  <section className="s-came" aria-label="What came out">
    <p className="s-big">{says}</p>
    {answer && !same(answer, says) && (
      <Long id={`${a.id}/came`} height={360}>
        <Markdown text={answer} />
      </Long>
    )}
  </section>
);

export const Asked = ({ a, job, by, now }: { a: ChatAgent; job: string; by: string; now: number }) => (
  <section className="s-asked" aria-label="What it was asked">
    <Long id={`${a.id}/job`} height={106}>
      <Markdown text={job} />
    </Long>
    <Time at={a.startedAt}>
      {by}, {whenAt(a.startedAt, now)}
    </Time>
  </section>
);

function Did({ s, thing, c, a, by }: { s: SideProps; thing: Thing; c: Chat; a: ChatAgent; by: string }) {
  const { model, run } = s;
  const { events, before, fill, job, rows, answer } = useDid(model, c, a);
  const did = useMemo(() => talkRows(rows).reverse(), [rows]);
  const [shown, setShown] = useState(FIRST);
  const at = useMemo(() => timesOf(events ?? []), [events]);
  const said = did.find((r) => r.kind === 'text');
  const works = a.state === 'working';
  const began = events?.find((e) => 'subagentOf' in e.item && e.item.subagentOf === a.callId)?.at; // its first step that is held
  const late = before === undefined && !!began && Date.parse(began) - Date.parse(a.startedAt) > LATE_MS;
  const list = did.filter((r) => !works || r !== said);
  return (
    <Body thing={thing}>
      {!works && (answer || a.result) && <Came a={a} answer={answer} says={a.result || resultLine(answer)} />}
      {works && (
        <section className="s-now" aria-label="Now">
          <p>{isSilent(a, model.now, c.agents) ? `Silent for ${lasted(model.now - Date.parse(lastSign(a, c.agents)))}${a.step ? `. Last: ${a.step}` : ''}` : (a.step ?? 'It works')}</p>
          {said?.kind === 'text' && (
            <>
              <Markdown text={said.text} />
              {at(said.key) && <Time at={at(said.key)!} />}
            </>
          )}
        </section>
      )}
      {!works && !answer && !a.result && events && <p className="s-none">{late ? 'Only its last steps were read.' : a.state === 'done' ? 'It finished without a written result.' : `It gave nothing back: it ${a.state === 'failed' ? 'did not finish' : 'was stopped'}.`}</p>}
      {job && <Asked a={a} job={job} by={by} now={model.now} />}
      <section>
        {(list.length > 0 || !events) && <h3>{late ? `What it did last, from ${whenAt(began!, model.now)} on` : 'What it did'}</h3>}
        {!events && <p className="s-none">Reading what it did…</p>}
        {list.slice(0, shown).map((r) => (
          <Row key={r.key} at={at(r.kind === 'steps' ? r.steps.at(-1)!.key : r.key) ?? lastSign(a)} plain>
            <DidRow row={r} run={run} />
          </Row>
        ))}
        {(list.length > shown || before !== undefined) && (
          <button
            className="s-link s-more"
            onClick={() => {
              setShown((n) => n + MORE);
              if (list.length <= shown + MORE && before !== undefined) void fill().catch(() => {});
            }}
          >
            {list.length > shown ? `${list.length - shown}${before !== undefined ? ' and more' : ''} earlier` : 'Earlier'}
          </button>
        )}
      </section>
    </Body>
  );
}

function DidRow({ row, run }: { row: TalkRow; run: Run }) {
  const [, again] = useState(0);
  if (row.kind === 'steps') {
    const open = opened(row);
    const unfold = (on: boolean) => {
      for (const key of on ? [namesOf(row)[0]!] : namesOf(row)) setUnfolded(key, on);
      again((n) => n + 1);
    };
    return (
      <>
        <StepsRow row={row} run={run} open={open} onOpen={unfold} />
        {open && <Each row={row} run={run} />}
      </>
    );
  }
  if (row.kind === 'text') return <Markdown text={row.text} />;
  if (row.kind === 'user') return <Markdown text={row.text} />;
  if (row.kind === 'error') return <p className="s-bad">{row.text}</p>;
  return row.kind === 'note' ? <p className="s-none">{row.text}</p> : null;
}
const EACH = 60;
function Each({ row, run }: { row: Steps; run: Run }) {
  const [n, setN] = useState(EACH);
  if (row.steps.length === 1 && row.steps[0]!.kind === 'tool') return null; // its line opened straight to it
  return (
    <div className="s-each">
      {row.steps.slice(0, n).map((step) => (
        <StepRow key={step.key} step={step} run={run} />
      ))}
      {row.steps.length > n && (
        <button className="s-link s-more" onClick={() => setN(n + EACH)}>
          {row.steps.length - n} more
        </button>
      )}
    </div>
  );
}

function timesOf(events: readonly TranscriptEvent[]): (key: string) => string | undefined {
  const at = new Map(events.map((e) => [e.seq, e.at]));
  return (key) => at.get(seqOf(key));
}
