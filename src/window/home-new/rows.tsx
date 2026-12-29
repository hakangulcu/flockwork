// The rows of Home: one for each piece of work (calm/work.tsx), with the words that its place needs. places.ts says which stands where.
import { Fragment, memo, type ReactNode } from 'react';
import type { Id } from '../../shared/protocol';
import type { BothDoes } from '../both/acts';
import { JobRows } from '../calm/jobRows';
import { goesOn } from '../calm/jobs';
import { Sign, lasted } from '../calm/parts';
import { WorkRow, type WorkIs } from '../calm/work';
import { RequestButton } from '../components/AllowButton';
import type { HomeAct } from '../components/Home';
import { CUT_OFF, clock } from '../model';
import type { JobNow } from '../../shared/jobs';
import { namesAgents } from '../../shared/verdict';
import type { Thing } from '../side/thing';
import { besideOf, heardOf, signOf, whenOf, type Out, type Piece, type Waiting } from './brought';
import type { Ended } from './ended';
import type { LookRow } from './looks';
import type { Noticed } from './noticed';
import type { EndedRow, PieceRow, ResultRow } from './places';

// said: what stands in the lane then, by the key of its request.
export interface Does {
  now: number;
  open(thing: Thing): void;
  job(j: JobNow): void;
  result(r: ResultRow): void;
  looks(all: readonly LookRow[]): void; // opens the page of them
  noticed(x: Noticed): void;
  away(x: Noticed): void;
  known(x: NonNullable<Noticed['watched']>): void; // he knows these: the engine leaves them out from now on
  map(projectId: Id): void;
  all(): void;
  act(a: HomeAct, said?: { key: string; text: string }): void;
  answer(w: Waiting, said: string, a: HomeAct): Promise<boolean>;
  both(w: Waiting, ...x: Parameters<BothDoes['go']>): Promise<boolean>;
  restart(w: Waiting, a: HomeAct): void;
  saw(w: Waiting): void; // Seen at one that failed
  seen(x: Ended): void; // at a question that ended a turn
}

// "4 min", "19 h", "2 days"; '' for less than a minute
export function ageOf(at: string, now: number): string {
  const ms = now - Date.parse(at);
  if (ms < 60_000) return '';
  return ms < 3_600_000 || ms >= 48 * 3_600_000 ? lasted(ms) : `${Math.floor((ms + 60_000) / 3_600_000)} h`;
}

// What nobody told him of the branches of this work, the newest first. Each opens the page of what it speaks of. More than two branches
// would push the other pieces out of sight: a line says how much that is, and opens the page with all of them.
const BRANCHES = 2;
export function Heard({ looks, does }: { looks: readonly LookRow[]; does: Does }) {
  const more = looks.slice(BRANCHES).reduce((n, l) => n + 1 + l.more, 0);
  return (
    <>
      {looks.slice(0, BRANCHES).map((l) => (
        <button key={l.id} type="button" className="cw-more" title={l.whole} onClick={() => does.looks([l])}>
          <b>You may not have heard:</b> {l.text}
          {l.more > 0 && ` · ${l.more} more`}
        </button>
      ))}
      {more > 0 && (
        <button type="button" className="cw-more" onClick={() => does.looks(looks)}>
          {more === 1 ? '1 more thing' : `${more} more things`} you may not have heard
        </button>
      )}
    </>
  );
}

const MOVED = 'It does not stand here any more.';
export const OVER = 'It does not wait for you any more.';
const SeenEnded = ({ x, does }: { x: Ended; does: Does }) => (
  <button type="button" className="c-link" title="Answered, or not needed any more" onClick={() => does.seen(x)}>
    Seen
  </button>
);

// The verdict on a task can say of the checks already that they failed on GitHub.
const saysChecks = ({ verdict }: Piece): boolean => verdict?.kind === 'hubFailed';
// what: only that checks failed, or all but that. without: what stands elsewhere there.
export const howFar = (p: Piece, what: 'all' | 'checks' | 'rest' = 'all', without?: 'jobs' | 'agents'): ReactNode[] =>
  p.far.more
    .filter((x) => (x.checks ? what !== 'rest' && !saysChecks(p) : what !== 'checks') && (!x.is || x.is !== without))
    .map((x) => (x.failed ? <em key={x.says}>{x.says}</em> : x.bad ? <Fragment key={x.bad}>{x.says}<em>{x.bad}</em></Fragment> : x.says));
// With jobs it is one line. What has no room goes: first how many agents are at work beside them, then the end of the account.
export const inOneRow = (p: Piece, parts: readonly ReactNode[]): ReactNode => {
  const beside = p.far.more.find((x) => x.is === 'agents');
  return (
    <span className="cw-one">
      <span>
        {parts.map((x, i) => (
          <span key={i}>
            {i > 0 && ' · '}
            {x}
          </span>
        ))}
      </span>
      {beside && <span> · {beside.says}</span>}
    </span>
  );
};
export const joined = (parts: readonly ReactNode[]): ReactNode =>
  parts.map((x, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {x}
    </Fragment>
  ));

// The third line. short: only what he can open, and what failed on GitHub. null: nothing to say.
export function Far({ p, found, does, short }: { p: Piece; found: number; does: Does; short?: boolean }) {
  const { far, verdict, way, out } = p;
  const task = (says: string, failed?: boolean) =>
    says && p.taskId && (
      <button type="button" className="c-link" data-is={failed ? 'failed' : undefined} onClick={() => does.act({ do: 'task', taskId: p.taskId!, projectId: p.project.id })}>
        {says}
      </button>
    );
  const oneRow = !!p.jobs && !short && !way; // a button to press is never cut
  const parts: ReactNode[] = [
    !short && far.at && (
      <span className="cw-by">
        {far.vendor && <Sign vendor={far.vendor} size={11} />}
        {far.at}
      </span>
    ),
    ...howFar(p, short ? 'checks' : 'all', oneRow ? 'agents' : undefined),
    far.agents && !namesAgents(verdict) && (
      <button type="button" className="c-link" data-is="failed" onClick={() => does.open(far.agents!.thing)}>
        {far.agents.says}
      </button>
    ),
    p.is === 'rests' && out?.both && (
      <button type="button" className="c-link" onClick={() => does.open(out.thing)}>
        Look at both
      </button>
    ),
    way && (
      <RequestButton requestKey={`${way.chatId}:move:${way.to.id}`} className="c-link" onPress={() => does.act({ do: 'move', chatId: way.chatId, accountId: way.to.id, to: way.to.name, name: way.name })}>
        Move to {way.to.name}
      </RequestButton>
    ),
    verdict && task(verdict.words, verdict.colour === 'failed'),
    task(besideOf(verdict, found)),
  ].filter(Boolean);
  return oneRow ? inOneRow(p, parts) : joined(parts);
}
export const hasFar = ({ p, found }: { p: Piece; found: number }) => !!p.far.agents || howFar(p, 'checks').length > 0 || !!p.way || !!p.verdict || found > 0 || (p.is === 'rests' && !!p.out?.both);

// What a press on such a row opens: of a task at work its page, where all of its chats stand.
export const opensAt = (p: Piece): Thing => p.pair ?? (p.is === 'works' && p.taskId ? { kind: 'task', id: p.taskId } : { kind: 'chat', id: p.chatId });

// One that goes on, or that nobody can say more of now.
// gone: it stands elsewhere by now, and keeps its place here until he looks away.
export const PieceLine = memo(function PieceLine({ row, gone, lit, job, does }: { row: PieceRow; gone: boolean; lit: boolean; job: string | null; does: Does }) {
  const { p } = row;
  return (
    <>
      <WorkRow
        item={`piece:${p.key}`}
        is={gone ? 'stopped' : p.is === 'works' ? 'works' : 'open'}
        says={gone ? MOVED : undefined}
        dim={gone}
        still={!gone && p.is !== 'works'}
        vendor={p.lit}
        name={p.name}
        project={p.project.name}
        onProject={() => does.map(p.project.id)}
        state={p.is === 'works' && p.saysAt && whenOf(p.saysAt, does.now)} // of the others it would read as how long they stand there
        at={p.saysAt}
        text={[p.by, p.says].filter(Boolean).join(': ')}
        title={p.says}
        far={gone ? MOVED : <Far p={p} found={row.found} does={does} />}
        lit={lit}
        onOpen={() => does.open(opensAt(p))}
      >
        <Heard looks={row.looks} does={does} />
      </WorkRow>
      <JobRows of={p.key} vendor={p.lit} jobs={p.jobs} shut={p.is !== 'works' && !p.jobs?.some(goesOn)} now={does.now} lit={job} onOpen={does.job} />
    </>
  );
});

const SIGN: Record<Out['is'], WorkIs> = { came: 'done', failed: 'failed', stopped: 'stopped', made: 'stopped', unknown: 'unknown' };
const WORD: Partial<Record<Out['is'], string>> = { failed: 'Failed', stopped: 'Stopped', made: 'New' };

// before: under Earlier results. dim: he opened it since he came, and it keeps its place and its height.
export const ResultLine = memo(function ResultLine({ row, before, dim, lit, job, does }: { row: ResultRow; before?: boolean; dim?: boolean; lit: boolean; job: string | null; does: Does }) {
  const { p, out, looks, found, project } = row;
  const merged = [out?.merged && out.at, ...looks.map((l) => l.merged)].flatMap((x) => (x && x >= (out?.at ?? '') ? [x] : [])).sort().at(-1);
  const cut = out?.is === 'stopped' && out.text === `${CUT_OFF}.`;
  const word = merged ? 'Merged' : cut ? 'Cut off' : out && WORD[out.is];
  const at = merged ?? row.at;
  // Another chat of the piece has its own state: how the task stands is on the row that says it.
  const is: WorkIs = out && (row.inside || out.is !== 'came') ? SIGN[out.is] : p?.verdict?.sign === 'cross' ? 'failed' : found || looks.length ? 'open' : p?.verdict ? signOf(p.verdict) : 'done';
  const words = !out ? '' : cut ? '' : out.merged ? out.text.replace(/^Merged into /, 'Into ') : out.text;
  const far = row.inside ? null : p ? hasFar({ p, found }) && <Far p={p} found={found} does={does} short /> : row.taskId && (
    <button type="button" className="c-link" onClick={() => does.act({ do: 'task', taskId: row.taskId!, projectId: project.id })}>
      {heardOf(found)}
    </button>
  );
  return (
    <>
      <WorkRow
        item={`row:${row.key}`}
        is={is}
        name={row.name}
        project={project.name}
        onProject={() => does.map(project.id)}
        state={[word, whenOf(at, does.now)].filter(Boolean).join(' ')}
        at={at}
        text={!row.inside && out?.by && words ? `${out.by}: ${words}` : words}
        title={out?.text}
        far={far}
        before={before}
        dim={dim}
        lit={lit}
        onOpen={() => does.result(row)}
      >
        <Heard looks={looks} does={does} />
      </WorkRow>
      {!row.inside && <JobRows of={p?.key ?? ''} vendor={p?.lit} jobs={p?.jobs} shut now={does.now} lit={job} onOpen={does.job} />}
    </>
  );
});

// gone: he answered it or put it away while he pointed there: it keeps its place until he looks away, and has nothing to press.
export const EndedLine = memo(function EndedLine({ row, gone, lit, job, does }: { row: EndedRow; gone: boolean; lit: boolean; job: string | null; does: Does }) {
  const { x, p } = row;
  return (
    <>
      <WorkRow item={row.key} is={gone ? 'done' : 'ended'} dim={gone} name={row.name} project={row.project.name} onProject={() => does.map(row.project.id)} state={ageOf(x.at, does.now)} at={x.at} text={row.who ? `${row.who}: ${x.text}` : x.text} most={3} title={x.text} lit={lit} onOpen={() => does.open({ kind: 'chat', id: x.chatId })}
        far={<>{p && row.only && hasFar({ p, found: row.found }) && <><Far p={p} found={row.found} does={does} short /> · </>}{gone ? OVER : <SeenEnded x={x} does={does} />}</>}
      >
        <Heard looks={row.looks} does={does} />
      </WorkRow>
      {row.only && <JobRows of={p!.key} vendor={p!.lit} jobs={p!.jobs} shut now={does.now} lit={job} onOpen={does.job} />}
    </>
  );
});

export const NoticedLine = memo(function NoticedLine({ x, lit, does }: { x: Noticed; lit: boolean; does: Does }) {
  return (
    <WorkRow item={`noticed:${x.key}`} is="open" still name={x.name} project={x.project} onProject={() => x.projectId && does.map(x.projectId)} state={whenOf(x.since, does.now)} at={x.since} text={x.says} most={x.watched && 3} title={x.says} lit={lit} onOpen={() => does.noticed(x)}
      far={
        x.watched ? (
          <button type="button" className="c-link" onClick={() => does.known(x.watched!)}>
            I know
          </button>
        ) : (
          <button type="button" className="c-link" title="It does not come back for the same matter" onClick={() => does.away(x)}>
            Seen
          </button>
        )
      }
    />
  );
});

// "Failed 11:58 AM" and the like, as in the lists.
export const atClock = (word: string, at: string | null, now: number): string => (at ? `${word} ${clock(at, now)}` : word);
