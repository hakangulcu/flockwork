// THE LOOK GOES HERE, and into looks.css. One component per kind of thing: props in, markup out. No state, no effects, no
// places; what stands here now is plain on purpose.
//
// - Things (You, Lead, Chat, Team, Agent, Older) are HTML. Their size `near` is measured off the screen and gives the box, with
//   the width that their CSS says; `middle` and `far` have to fit into that box. The box can be a little larger than asked for.
// - Text that must be readable from far takes calc(13px * var(--k)), only in `middle` and `far`.
// - Lines are SVG, in px of the map. Words stand on them in HTML, measured too; `short`: there was no room for all of them.
// - [data-touch] on what surrounds each of these says on, near or off (touch.ts): fade and lift with CSS alone.
// - [data-grip] is where a thing is taken to be carried. Buttons in a thing work as buttons.
import type { ReactNode } from 'react';
import { ago } from '../../model';
import type { Way } from '../geometry/travel';
import type { Size } from '../stage/sight';
import { useClock } from './clock';
import type { AgentThing, ChatThing, LeadLine, Move, OlderThing, Result, TalkLine, TeamThing, Thing, Tie, You } from './scene';
import './looks.css';

export const RADIUS = 10; // of the corners of a line, also for what travels along it

interface Look<T> {
  thing: T;
  size: Size;
}

function YouLook({ thing }: Look<You>) {
  return (
    <div className="nx-you" data-grip>
      <b>You</b>
      {thing.asks.length > 0 && <span>{thing.asks.length} waiting</span>}
    </div>
  );
}

function LeadLook({ thing: c, size }: Look<ChatThing>) {
  return (
    <ChatBox chat={c} size={size}>
      <p>
        Leads {c.chats} chats, {c.agents.working} agents at work, {c.agents.done} done
      </p>
    </ChatBox>
  );
}

function ChatLook({ thing, size }: Look<ChatThing>) {
  return <ChatBox chat={thing} size={size} />;
}

function ChatBox({ chat: c, size, children }: { chat: ChatThing; size: Size; children?: ReactNode }) {
  return (
    <div className="nx-chat" data-is={c.is}>
      <b data-grip>{c.title}</b>
      {size !== 'far' && (
        <small>
          {c.account} · {c.is}
          {c.waitsFor && ` for ${c.waitsFor.name}`}
          {c.by && ` · by ${c.by}`} <Age at={c.quiet ?? c.since} />
        </small>
      )}
      {size === 'near' && c.does && <p>{c.does}</p>}
      {size === 'near' && c.said && (c.is === 'gave' || c.is === 'rests' ? <ResultLook result={{ id: c.id, by: '', text: c.said, at: c.since ?? '' }} /> : <p>{c.said}</p>)}
      {size === 'near' && children}
    </div>
  );
}

const MOST = 6; // names in a team
function TeamLook({ thing: { team, results }, size }: Look<TeamThing>) {
  // Those to look at first, then who is at work.
  const names = [...new Set([...team.odd, ...team.agents.filter((a) => a.state === 'working')])];
  return (
    <div className="nx-team">
      <b data-grip>{team.name}</b>
      <small>
        {team.working} at work, {team.done} done{team.failed > 0 && `, ${team.failed} failed`}
        {team.stopped > 0 && `, ${team.stopped} stopped`}
      </small>
      {size === 'near' && (
        <ul>
          {names.slice(0, MOST).map((a) => (
            <li key={a.id} data-is={team.odd.includes(a) ? 'odd' : undefined}>
              {a.name}
            </li>
          ))}
          {names.length > MOST && <li>{names.length - MOST} more</li>}
        </ul>
      )}
      {size === 'near' && results[0] && <ResultLook result={results[0]} />}
    </div>
  );
}

function AgentLook({ thing: { agent, late, result }, size }: Look<AgentThing>) {
  return (
    <div className="nx-agent" data-is={late ? 'odd' : agent.state}>
      <b data-grip>{agent.name}</b>
      {size === 'near' && <small>{agent.step ?? agent.state}</small>}
      {size === 'near' && result && <ResultLook result={result} />}
    </div>
  );
}

function OlderLook({ thing }: Look<OlderThing>) {
  return (
    <div className="nx-older" data-grip>
      {thing.chats.length} older
    </div>
  );
}

// What came out: of a chat, an agent or a team. by: '' when it stands in the one who gave it.
function ResultLook({ result }: { result: Result }) {
  return (
    <p className="nx-result">
      {result.by && <i>{result.by}: </i>}
      {result.text}
    </p>
  );
}

export function LookOf({ thing: t, size }: Look<Thing>): ReactNode {
  switch (t.kind) {
    case 'you':
      return <YouLook thing={t} size={size} />;
    case 'lead':
      return <LeadLook thing={t} size={size} />;
    case 'chat':
      return <ChatLook thing={t} size={size} />;
    case 'team':
      return <TeamLook thing={t} size={size} />;
    case 'agent':
      return <AgentLook thing={t} size={size} />;
    case 'older':
      return <OlderLook thing={t} size={size} />;
  }
}

/* ---------- lines, in SVG ---------- */

interface OnWay<T> {
  tie: T;
  way: Way; // `d` for a path, at(share) for a point on it with its direction
  size: Size;
}

function LeadLineLook({ tie, way }: OnWay<LeadLine>) {
  return <path className="nx-lead" d={way.d} data-works={tie.works || undefined} />;
}

function TalkLineLook({ tie, way }: OnWay<TalkLine>) {
  const { x, y, dx, dy } = way.at(tie.back ? 0 : 1);
  const s = tie.back ? -1 : 1;
  const [ax, ay] = [dx * s * 8, dy * s * 8]; // to the one who got the last word
  return (
    <>
      <path className="nx-talk" d={way.d} data-fresh={tie.fresh || undefined} />
      <path className="nx-arrow" d={`M${x} ${y}L${x - ax - ay / 2} ${y - ay + ax / 2}L${x - ax + ay / 2} ${y - ay - ax / 2}Z`} />
    </>
  );
}

export function LineLookOf({ tie, way, size }: OnWay<Tie>): ReactNode {
  return tie.kind === 'leads' ? <LeadLineLook tie={tie} way={way} size={size} /> : <TalkLineLook tie={tie} way={way} size={size} />;
}

// In what is a button around it, when it is a talk. They stand there at every size: .stage-world[data-size=far] hides them.
export function WordsLook({ tie, short }: { tie: Tie; short: boolean }) {
  return (
    <span className="nx-words" data-short={short || undefined}>
      {tie.kind === 'talks' && tie.count > 1 && <b>{tie.count} </b>}
      {tie.words || (tie.kind === 'talks' ? 'messages' : '')}
    </span>
  );
}

/* ---------- on its way, and the tools ---------- */

// What moves along a line. Its middle is on the line. n: so many at once.
export function MoverLook({ is, n }: { is: Move['is']; n: number }) {
  return (
    <span className="nx-mover" data-is={is}>
      {n > 1 && n}
    </span>
  );
}

export function ToolsLook({ fit, zoom, tidy }: { fit(): void; zoom(by: number): void; tidy(): void }) {
  return (
    <div className="nx-tools">
      <button onClick={tidy}>Tidy up</button>
      <button onClick={() => zoom(0.8)} aria-label="Zoom out">
        −
      </button>
      <button onClick={fit}>Fit</button>
      <button onClick={() => zoom(1.25)} aria-label="Zoom in">
        +
      </button>
    </div>
  );
}

// Goes on by itself, and draws nothing else again.
export function Age({ at }: { at: string | null }) {
  const now = useClock();
  return at ? <time dateTime={at}>{ago(at, now)}</time> : null;
}
