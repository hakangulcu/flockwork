// What weighs in a task, below its first line: one list, the heaviest first, each thing once. A warning stands whole, with what he can do; every
// other line opens in its place to what it rests on. Which there are, and their order: weighs.ts.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Chat, Id, MergeState, PullSaid, Task } from '../../../shared/protocol';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
import { Icon } from '../../components/icons';
import type { Model } from '../../model';
import type { Thing } from '../../side/thing';
import { Files } from './End';
import { Heard, KnownPoints, Untold } from './Unheard';
import { Mark } from './Mark';
import { Clashed, Others, useGoing, type Going } from './Meanwhile';
import { inPlace, isBoxed, lacksSome, underRows } from './meanwhileLines';
import { Comments, FailedThere } from './OnGitHub';
import type { Point } from './weighs';
import { More, Rests, type Read } from './Proof';
import { TellOf } from './TellOf';
import { foldChange, foldLine, knownOf, quietOf, smaller, underIt, untoldOf, type Finding } from './unheardLines';
import type { Merging } from './useMerge';
import { takerOf } from './words';

const FEW = 5; // of one weight

export interface PointsProps {
  points: readonly Point[];
  model: Model;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field at the foot
  shown: boolean; // what git says of the change stands on this page, with a line for each file
  looks: boolean; // the engine can still look at what was told
  run: Run;
  r: Read | null;
  merging: Merging;
  said: PullSaid | null;
  going: Going | null;
  together: ReactNode; // the way to see it with others that are ready
  after?: ReactNode; // the merge, where something else comes first
  onGive: (() => void) | null;
  onBack(): void; // words stand in the field at the foot
  onWay(): void; // leads to what happened on the way
  onPoint(key: string): void; // leads to another line of this list
  onGo(t: Thing): void;
}

export function Points(p: PointsProps) {
  const { points, model, t, coder, run, going, together, after } = p;
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState({ points: false, keys: false });
  const was = useRef<string[]>([]);
  // While he points at one of the lines below the warnings each keeps its place.
  const rest = inPlace(points.filter((x) => x.weight !== 'heard' && x.weight !== 'stops'), was.current, held.points || held.keys);
  useLayoutEffect(() => {
    was.current = rest.map((x) => x.key);
  });
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const [all, setAll] = useState<Readonly<Record<string, boolean>>>({});
  const [telling, setTelling] = useState<{ key: string; to: Chat } | null>(null);
  // What to do stands in these: they are open from the start.
  const isOpen = (x: Point) => opened[x.key] ?? (x.of === 'blocker' || x.of === 'conflict');
  useGoing(ref, going, (key, there) => {
    const to = points.find((x) => x.key === key);
    if (!there && to && !all[to.weight]) return setAll((a) => ({ ...a, [to.weight]: true })), true;
    if (to && to.of !== 'heard' && !isOpen(to)) setOpened((o) => ({ ...o, [key]: true }));
    return false;
  });
  const teller = coder && takerOf(coder, model.infoOf(coder)).to;
  const line = (x: Point) => <Line key={x.key} x={x} open={isOpen(x)} onOpen={() => (x.of === 'wrong' ? p.onWay() : setOpened((o) => ({ ...o, [x.key]: !isOpen(x) })))}>{() => <Opened {...p} x={x} teller={teller ?? null} onTell={() => teller && setTelling({ key: x.key, to: teller })} />}</Line>;
  const group = (list: readonly Point[], weight: Point['weight']) => {
    const own = list.filter((x) => x.weight === weight);
    return (
      <Few key={weight} of={own.length} all={!!all[weight]} onAll={(on) => setAll((a) => ({ ...a, [weight]: on }))}>
        {(all[weight] ? own : own.slice(0, FEW)).map(line)}
      </Few>
    );
  };
  const heard = points.flatMap((x) => (x.of === 'heard' ? [x.finding] : []));
  const others = t.meanwhile && points.some((x) => x.of === 'others') && lacksSome(t.meanwhile) ? underRows(t.meanwhile, t.baseBranch) : '';
  return (
    <div ref={ref} className="t-points" tabIndex={-1}>
      {group(points, 'stops')}
      <Warnings {...p} loud={heard} list={ref} />
      <div
        className="t-less"
        data-below={heard.length > 0 || undefined}
        onPointerEnter={() => setHeld((h) => ({ ...h, points: true }))}
        onPointerLeave={() => setHeld((h) => ({ ...h, points: false }))}
        onFocus={() => setHeld((h) => ({ ...h, keys: true }))}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHeld((h) => ({ ...h, keys: false }))}
      >
        {(['open', 'clash', 'quiet'] as const).map((w) => group(rest, w))}
        {others && <p className="t-by">{others}</p>}
        {together}
        {group(rest, 'passed')}
      </div>
      {after}
      {telling && <TellOf t={t} of={telling.key} to={model.chat(telling.to.id) ?? telling.to} run={run} onClose={() => setTelling(null)} />}
    </div>
  );
}

const Few = ({ of, all, onAll, children }: { of: number; all: boolean; onAll(on: boolean): void; children: ReactNode }) => (
  <>
    {children}
    {of > FEW && (
      <div className="t-by">
        <More of={of} few={FEW} all={all} onAll={onAll} />
      </div>
    )}
  </>
);

function Line({ x, open, onOpen, children }: { x: Point; open: boolean; onOpen(): void; children(): ReactNode }) {
  const says = (
    <>
      {x.is ? <Mark is={x.is} /> : <span />}
      <span className="literal">{x.text}</span>
    </>
  );
  return (
    <div className="t-point" data-is={x.is ?? 'none'}>
      {x.of === 'words' ? (
        <div className="t-says-it" data-key={x.key} tabIndex={-1}>
          {says}
        </div>
      ) : (
        <button className="t-says-it" data-key={x.key} aria-expanded={x.of === 'wrong' ? undefined : open} title={x.of === 'wrong' ? 'See it under On the way' : open ? 'Less' : 'What this rests on'} onClick={onOpen}>
          {says}
          <Icon name="chevron" />
        </button>
      )}
      {x.of !== 'words' && x.of !== 'wrong' && open && <div className="t-rests">{children()}</div>}
    </div>
  );
}

function Opened({ x, model, t, run, r, merging, said, looks, teller, onTell, onGive, onGo, onPoint }: PointsProps & { x: Point; teller: Chat | null; onTell(): void }) {
  const { m, doing, act } = merging;
  const give = !!onGive && !!teller && { to: teller.name, onGive };
  switch (x.of) {
    case 'blocker':
      return (
        <>
          <Files files={m!.blocker!.items} />
          <p className="t-quiet">{m!.blocker!.fix}</p>
          {m!.blocker!.ask && (
            <button className="s-link" disabled={!!doing} onClick={() => act('look', { type: 'get_merge', taskId: t.id })}>
              {doing === 'look' ? 'Checking…' : 'Check again'}
            </button>
          )}
        </>
      );
    case 'conflict':
      return <Conflict {...{ t, m: m!, merging, onPoint }} />;
    case 'behind':
      return <p>A merge commit joins both.</p>;
    case 'unchecked':
      return (
        <dl className="t-dl">
          <dt>Reports compared</dt>
          <dd>{foldLine(t.unheard, model, looks)}</dd>
          <dt>Change looked at</dt>
          <dd>{foldChange(t.unheard, model, looks)}</dd>
        </dl>
      );
    case 'checks':
      return <FailedThere t={t} said={said!} give={give} run={run} />;
    case 'comments':
      return <Comments t={t} said={said!} give={give} run={run} />;
    case 'others':
      return (
        <>
          <Others {...{ model, t, run, onGo, onTell }} x={x.item} boxed={isBoxed(m)} tells={teller && !(x.item.base && isBoxed(m)) ? teller.name : null} />
          {x.item.pull && !lacksSome(t.meanwhile!) && <p className="t-quiet">{underRows(t.meanwhile!, t.baseBranch)}</p>}
        </>
      );
    case 'check': {
      const by = x.row.by === 'user' ? 'You' : (model.named(x.row.by)?.name ?? 'A closed chat');
      return (
        <>
          <p className="t-quiet">
            <code>{x.row.text}</code> · {by}
          </p>
          {r && <Rests r={r} step={x.row.step} />}
        </>
      );
    }
    default:
      return null;
  }
}

function Conflict({ t, m, merging: { doing, act }, onPoint }: { t: Task; m: MergeState; merging: Merging; onPoint(key: string): void }) {
  return (
    <>
      <p>{m.conflicts.length ? <Clashed t={t} m={m} both="Both changed the same lines in:" onGo={onPoint} /> : 'Its conflicts are resolved, but it is not committed.'}</p>
      <Files files={m.conflicts} />
      <p className="t-quiet">{`The implementer merges ${m.base} into the branch and resolves it. ${m.way === 'merge' ? `${m.base} itself is not touched; then press Merge.` : 'Then push again.'}`}</p>
      {m.unfinished && (
        <RequestButton className="s-link" key="drop" requestKey={`${t.id}:drop`} disabled={!!doing} title="Drops the merge in the branch's worktree, with what was resolved in it" onPress={() => act('ask', { type: 'cancel_merge', taskId: t.id })}>
          Cancel the merge
        </RequestButton>
      )}
    </>
  );
}

// What he may not have heard, then behind a number the smaller things and what he knows, and who read it.
function Warnings({ loud, list, model, t, coder, back, shown, run, r, onBack, onGo }: PointsProps & { loud: readonly Finding[]; list: { current: HTMLElement | null } }) {
  const [all, setAll] = useState(false);
  const [small, setSmall] = useState(false);
  const [quiet, known, untold] = [quietOf(t.unheard), knownOf(t.unheard), untoldOf(t.unheard)];
  const knows = known.length + untold.known.length;
  const opens = quiet.length < 2 || small; // one stands there by itself
  if (!loud.length && !quiet.length && !knows && !untold.his.length && !untold.rest.length && !t.unheard?.done?.answer?.unplaced) return null;
  const rows = [...loud, ...(opens ? quiet : [])];
  // The one that he pressed in goes, or moves: the keys go on with the next one, or with the list.
  const next = (id: Id) => {
    const after = rows[rows.findIndex((f) => f.id === id) + 1];
    (after ? list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(after.id)}"]`) : list.current)?.focus({ preventScroll: true });
  };
  const row = (f: Finding) => (
    <Heard
      key={f.id}
      {...{ f, model, t, coder, back, shown, r, onBack, onGo }}
      onKnow={(on) => {
        next(f.id);
        know(f.id, on);
      }}
    />
  );
  const know = (finding: Id | Id[], on: boolean) => void run({ type: 'unheard_known', taskId: t.id, finding, on }).catch(() => {});
  return (
    <div className="t-warns">
      {loud.map(row)}
      {opens && quiet.map(row)}
      <Untold
        {...{ model, his: untold.his, rest: untold.rest, onGo }}
        alone={!loud.length && !quiet.length}
        onKnow={(ids) => {
          list.current?.focus({ preventScroll: true });
          know(ids, true);
        }}
      />
      <p className="t-by">{underIt(t.unheard!, model, t.status === 'open')}</p>
      {(quiet.length > 1 || knows > 0) && (
        <p className="t-by">
          {quiet.length > 1 && (
            <button className="s-link" aria-expanded={small} onClick={() => setSmall(!small)}>
              {small ? 'Show fewer' : `${smaller(quiet.length)} that were done`}
            </button>
          )}
          {knows > 0 && (
            <button className="s-link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `${knows} that you know`}
            </button>
          )}
        </p>
      )}
      {all && known.map(row)}
      {all && <KnownPoints {...{ model, points: untold.known, onGo }} onBack={t.status === 'open' ? (ids) => know(ids, false) : null} />}
    </div>
  );
}
