// The page of Switches, in the place of a project's map: each task that has something of its own gets a switch, what is on runs
// together as one product, and is merged as it was seen. What it says stands in words.ts, what the engine does in engine/mix.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Id, MixState, MixTask, WindowCommandBody } from '../../shared/protocol';
import type { ProductPlace } from '../../main/bridge';
import { footLines, openOf } from '../calm/task/unheardLines';
import { RequestButton } from '../components/AllowButton';
import type { Run } from '../components/chat';
import { IconButton } from '../components/parts';
import { TaskTrust } from '../components/Trust';
import { useEscape } from '../escape';
import { called } from '../both/words';
import { literal } from '../literal';
import { awaitsAnswer, clock, type Model } from '../model';
import type { Connection } from '../state/client';
import { taskAsk } from '../trust';
import { About } from './About';
import { Parts, Say, switchOf } from './parts';
import { Product } from './Product';
import { NOTHING, Row, type Said } from './Row';
import { Presses, foldedTo, placesOf, seesAlone, staysOut, type Places } from './rows';
import { TakeAway } from './TakeAway';
import { footOf, headOf, isReady, lineOf, wordsOf, type Facts, type Foot, type Line } from './words';

const WIDE = 1000; // from here the product stands beside the list
const LATE_MS = 600; // a switch that is on its way for longer says so
const SOON_MS = 400;

export interface Sees {
  id: Id;
  other: Id;
}
export interface SwitchesPageProps {
  model: Model;
  conn: Connection;
  run: Run;
  projectId: Id;
  covered: number; // the width that what is open at the right takes
  sees?: Sees | null; // he came to see this one of two running
  onSees?(): void; // that is taken up, and is not done a second time
  onOpen(task: Id): void;
  onBack(task: Id): void; // to where he sends it back
  onMap(): void;
  onSetting(): void;
  onPlace?(what: ProductPlace): void;
  children?: ReactNode;
}

export function SwitchesPage(props: SwitchesPageProps) {
  const { model, run, projectId } = props;
  const project = model.project(projectId);
  const ask = taskAsk(model, project, 'its branches');
  const mix = model.app.mixes?.find((m) => m.projectId === projectId && !m.off) ?? null;
  const asked = useAsked(props, !ask);
  const shown = useRef(false); // from then on no answer of git moves a row, or shuts what he opened
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), SOON_MS);
    return () => clearTimeout(t);
  }, []);
  if (!project) return null;
  shown.current ||= asked.done || ((late || model.offline || !!asked.error) && !!mix?.at);
  if (ask || !mix || !shown.current)
    return (
      <Frame {...props} title={ask ? 'Switches wait for your trust' : 'Switches'} line={ask ? `The app reads no branch of ${literal(ask.name)} before you trust it` : asked.error ? '' : 'Asking git what is there…'}>
        <div className="mx-list mx-trust">
          {ask && <TaskTrust ask={ask} run={run} />}
          {!ask && asked.error && <p className="mx-none">{asked.error}</p>}
        </div>
      </Frame>
    );
  return <Page key={projectId} {...props} mix={mix} product={project.name} />;
}

// Git is asked when the page opens, when a task of the project changes, and when he comes back to the window.
function useAsked({ model, conn, projectId }: SwitchesPageProps, may: boolean): { done: boolean; error: string } {
  const [is, setIs] = useState({ done: false, error: '' });
  const on = may && !model.offline;
  const key = model.tasks
    .filter((t) => t.projectId === projectId)
    .map((t) => [t.id, t.status, t.merged?.at, t.codeBranch, t.waitsFor?.length, t.log.length, ...model.chats.filter((c) => c.taskId === t.id).map((c) => `${c.state} ${c.lastTurnAt}`)].join(' '))
    .join('\n');
  const first = useRef(true);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const ask = () => {
      if (document.visibilityState === 'hidden') return;
      conn.send({ type: 'get_mix', projectId }).then(
        () => gone || setIs({ done: true, error: '' }),
        (e: unknown) => gone || setIs((was) => ({ ...was, error: e instanceof Error ? e.message : String(e) })),
      );
    };
    const t = setTimeout(ask, first.current ? 0 : SOON_MS);
    first.current = false;
    addEventListener('focus', ask);
    document.addEventListener('visibilitychange', ask);
    return () => {
      gone = true;
      clearTimeout(t);
      removeEventListener('focus', ask);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [conn, projectId, key, on]);
  return is;
}

function Frame({ title, line, end, onMap, onSetting, covered, children, below, onKeyDown }: Pick<SwitchesPageProps, 'onMap' | 'onSetting' | 'covered' | 'children'> & { title: string; line: ReactNode; end?: ReactNode; below?: ReactNode; onKeyDown?(e: KeyboardEvent): void }) {
  const box = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(innerWidth - covered >= WIDE);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => e!.contentRect.width && setWide(e!.contentRect.width >= WIDE));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <main className="mx" ref={box} data-wide={wide || undefined} aria-label="Switches" onKeyDown={onKeyDown} style={covered && innerWidth - covered >= 300 ? { marginRight: covered } : undefined}>
      <header className="mx-head">
        <h1>
          {title}
          <What onSetting={onSetting} />
        </h1>
        <button type="button" className="mx-map" onClick={onMap}>
          Map
        </button>
        <p>{line}</p>
        {end}
      </header>
      {children}
      {below}
    </main>
  );
}

// What Switches are: over the list, so that no switch moves.
function What({ onSetting }: { onSetting(): void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const shut = useCallback(() => {
    setOpen(false);
    ref.current?.querySelector('button')?.focus();
  }, []);
  useEscape(open, ref, shut);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current?.contains(e.target as Node) || setOpen(false);
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open]);
  return (
    <span className="mx-sign" ref={ref}>
      <IconButton small type="button" icon="info" label={open ? 'Hide what this is' : 'What this is'} aria-expanded={open} onClick={() => (open ? shut() : setOpen(true))} />
      {open && (
        <div className="mx-what" role="dialog" aria-label="Switches">
          <b>Switches</b>
          <About />
          <button type="button" className="s-link" onClick={() => (setOpen(false), onSetting())}>
            Turn them off in Settings
          </button>
        </div>
      )}
    </span>
  );
}

export function Page(props: SwitchesPageProps & { mix: MixState; product: string }) {
  const { model, conn, run, projectId, onOpen, onBack, onPlace, onMap, onSetting, covered, children } = props;
  const now = model.now;
  const product = literal(props.product);
  const mix = useMemo(() => ({ ...props.mix, base: literal(props.mix.base) }), [props.mix]); // both only stand in words here
  const [says, setSays] = useState<ReadonlyMap<Id, Said>>(new Map());
  const onSaid = useCallback((id: Id, of: Partial<Said>) => {
    setSays((all) => {
      const was = all.get(id) ?? NOTHING;
      const next = { ...was, ...of };
      return (Object.keys(next) as (keyof Said)[]).every((k) => next[k] === was[k]) ? all : new Map(all).set(id, next);
    });
  }, []);
  const facts = useMemo<Facts>(() => {
    const gone = new Map(mix.gone.map((g) => [g.taskId, g.name]));
    return {
      mix,
      product,
      name: (id) => literal(model.task(id)?.name ?? gone.get(id) ?? 'a branch that is not in the app any more'),
      asked: (id) => says.get(id)?.asked || model.task(id)?.reason || says.get(id)?.given || '',
      pair: (id) => called(model.task(id)?.pair?.here ?? ''),
      asks: (id) => literal(model.chats.find((c) => c.taskId === id && !c.closedAt && awaitsAnswer(c))?.name ?? ''),
      failed: (id) => says.get(id)?.failed ?? '',
      comments: (id) => says.get(id)?.comments ?? 0,
      unheard: (id) => openOf(model.task(id)?.unheard).length,
      tests: (id) => says.get(id)?.tests ?? 'reading',
      compared: (id) => footLines(model.task(id)?.unheard, model).join('. ').replace('….', '…'),
    };
  }, [mix, product, model, says]);

  // A row stays where it is, with what it was, until the page opens anew.
  const places = useRef<Places | null>(null);
  places.current = placesOf(places.current, mix.tasks, (t) => isReady(t, facts));
  const { ready, not } = places.current;
  const taskOf = (id: Id): MixTask | undefined => mix.tasks.find((t) => t.taskId === id);
  // The tick stands while nothing of the task is new. Until a merge is over the engine lists what is in already.
  const merged = useRef(new Map<Id, { at: string; words: string }>());
  const back = useRef(new Set<string>());
  if (mix.merged?.way === 'merge') for (const id of mix.merged.done) if (!back.current.has(`${id} ${mix.merged.at}`)) merged.current.set(id, { at: mix.merged.at, words: `Merged into ${mix.base} at ${clock(mix.merged.at, now)}` });
  if (mix.doing !== 'merge')
    for (const [id, { at }] of merged.current)
      if (taskOf(id)) {
        merged.current.delete(id);
        back.current.add(`${id} ${at}`);
      }

  /* what he does */
  const [, drawn] = useState(0);
  const again = useCallback(() => drawn((n) => n + 1), []);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ ids: readonly Id[]; on: boolean } | null>(null); // to his last press, for a screen reader
  const runs = useRef(run);
  runs.current = run;
  const presses = useMemo(
    () => new Presses((p) => runs.current({ type: 'switch_mix', projectId, taskIds: [...p.ids], on: p.on }).then(() => setAnswer({ ids: p.ids, on: p.on })), again),
    [projectId, again],
  );
  const held = !!mix.doing || busy;
  useEffect(() => presses.hold(held), [presses, held]);
  useEffect(() => () => presses.hold(false), [presses]); // he leaves: what he pressed still goes
  const oldest = presses.goes?.at ?? presses.waits[0]?.at;
  useEffect(() => {
    if (oldest === undefined) return;
    const t = setTimeout(again, Math.max(0, oldest + LATE_MS - Date.now()) + 5);
    return () => clearTimeout(t);
  }, [oldest, again]);
  const send = useCallback((body: WindowCommandBody) => conn.send(body), [conn]);
  const act = useCallback(async (body: WindowCommandBody): Promise<MixState | null> => {
    setBusy(true);
    try {
      return (await runs.current(body)) as MixState;
    } catch {
      return null; // run said why
    } finally {
      setBusy(false);
    }
  }, []);
  const off = held || presses.any || model.offline;
  const still = !!mix.problem || mix.doing === 'merge' || model.offline; // no switch moves
  const [away, setAway] = useState(false);
  const [stopping, setStopping] = useState(false); // his Cancel is on its way
  useEffect(() => void (mix.doing !== 'merge' && setStopping(false)), [mix.doing]);

  /* the keyboard: the list is one stop */
  const [stop, setStop] = useState<Id | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const wasOn = useRef(new Set<Id>());
  for (const t of mix.tasks) if (t.on) wasOn.current.add(t.taskId);
  const folded = unfolded ? not : foldedTo(not, (id) => wasOn.current.has(id));
  const can = [...ready, ...folded].filter((id) => !merged.current.has(id) && taskOf(id));
  const at = stop && can.includes(stop) ? stop : can[0];
  const keys = (e: KeyboardEvent) => {
    const from = (e.target as Element).closest<HTMLElement>('[data-switch]')?.dataset.switch;
    const i = from ? can.indexOf(from) : -1;
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: can.length - 1 }[e.key];
    if (to === undefined || i < 0) return;
    e.preventDefault();
    switchOf(can[Math.max(0, Math.min(can.length - 1, to))]!)?.focus();
  };
  const toSwitch = (id: Id) => {
    if (not.includes(id) && !folded.includes(id)) setUnfolded(true);
    setTimeout(() => {
      const el = switchOf(id);
      el?.closest('li')?.scrollIntoView({ block: 'nearest' });
      el?.focus({ preventScroll: true });
    });
  };

  /* he came to see one of two */
  const { sees, onSees } = props;
  const [goTo, setGoTo] = useState<Id | null>(null);
  const onNow = useRef('');
  onNow.current = JSON.stringify(mix.tasks.flatMap((t) => (t.on ? [t.taskId] : [])));
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  useEffect(() => {
    if (!sees) return;
    onSees?.();
    setGoTo(sees.id);
    // By what git says now: what the page knew before can be old. When he moved a switch himself meanwhile, his hand counts.
    const was = onNow.current;
    conn.send({ type: 'get_mix', projectId }).then(
      (m) => {
        if (!here.current || presses.any || onNow.current !== was) return;
        for (const p of seesAlone(m as MixState, sees.id, sees.other)) presses.press(p.ids, p.on, Date.now());
      },
      () => {}, // nothing is switched, and he has the switch before him
    );
  }, [sees]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = !!goTo && !!taskOf(goTo);
  useEffect(() => {
    if (!listed) return;
    toSwitch(goTo!);
    setGoTo(null);
  }, [listed]); // eslint-disable-line react-hooks/exhaustive-deps

  const row = (id: Id) => {
    const t = taskOf(id);
    const press = presses.of(id);
    const task = model.task(id);
    const isMerged = merged.current.get(id)?.words;
    const line: Line = isMerged
      ? { is: 'over', text: isMerged }
      : t
        ? lineOf(t, facts, press && Date.now() - press.at >= LATE_MS ? (press.on ? 'in' : 'out') : null)
        : { is: 'over', text: task?.merged ? `Merged into ${mix.base}` : task?.status === 'open' ? `Has nothing that ${mix.base} does not have` : 'Closed' };
    return (
      <Row
        key={id}
        id={id}
        coder={model.task(id)?.coderChatId ?? null}
        name={facts.name(id)}
        on={!!t?.on && !isMerged}
        line={line}
        over={isMerged ? 'merged' : t ? null : 'gone'}
        waits={!!press}
        still={still}
        stop={id === at}
        conn={conn}
        onSaid={onSaid}
        onStop={() => setStop(id)}
        onPress={() => t && presses.press([id], !t.on, Date.now())}
        onOpen={() => onOpen(id)}
        onBack={() => onBack(id)}
      />
    );
  };

  const on = mix.tasks.filter((t) => t.on);
  const first = ready.flatMap((id) => (merged.current.has(id) ? [] : (taskOf(id) ?? [])));
  const toPut = first.filter((t) => !t.on && isReady(t, facts) && !presses.of(t.taskId) && !staysOut(t, mix)).map((t) => t.taskId);
  const all = toPut.length ? { words: 'Switch all on', ids: toPut, on: true } : on.length > 1 ? { words: 'Switch all off', ids: on.map((t) => t.taskId), on: false } : null;
  const head = headOf(facts, now, true);
  const foot = footOf(facts, now, stopping);
  const spoken = !answer || presses.any ? [] : answer.ids.flatMap((id) => {
    const t = taskOf(id);
    return t?.unfit && t.on !== answer.on ? [`${facts.name(id)}: ${wordsOf(lineOf(t, facts))}`] : [];
  });
  return (
    <Frame
      onMap={onMap}
      onSetting={onSetting}
      covered={covered}
      title={head.title}
      line={<Parts of={head.line} />}
      end={
        head.update && (
          <RequestButton className="mx-update" requestKey={`mix:update:${projectId}`} disabled={off || !!mix.problem} onPress={() => void act({ type: 'update_mix', projectId })}>
            Update
          </RequestButton>
        )
      }
      onKeyDown={keys}
      below={
        <>
          {mix.run && <Product mix={mix} run={mix.run} product={product} name={facts.name} busy={off || !!mix.problem} act={act} conn={conn} now={now} setupCommand={model.project(projectId)?.setupCommand?.trim() ?? ''} onPlace={onPlace} onAway={() => setAway(true)} />}
          {ready.length + not.length > 0 && (
            <End
              foot={foot}
              busy={off}
              requestKey={JSON.stringify(['mix', mix.way, mix.commit, on.map((t) => [t.taskId, ...openOf(model.task(t.taskId)?.unheard).map((f) => f.id)]), foot.lines, foot.quiet, foot.also])} // all that stands beside it
              onTo={toSwitch}
              onOpen={onOpen}
              onDo={(what) => {
                if (what === 'away') setAway(true);
                else if (what === 'cancel') {
                  setStopping(true);
                  run({ type: 'cancel_merge', taskId: foot.act!.now! }).catch(() => setStopping(false)); // it goes on, and run said why
                }
                else if (mix.commit) void act({ type: 'merge_mix', projectId, commit: mix.commit });
              }}
            />
          )}
          <p className="mx-spoken" aria-live="polite">
            {spoken.join('. ')}
          </p>
          {away && <TakeAway mix={mix} product={product} send={send} onClose={() => setAway(false)} />}
          {children}
        </>
      }
    >
      <div className="mx-list">
        {ready.length > 0 && (
          <>
            <div className="mx-h">
              <h2>{ready.length > 1 ? 'Ready, joined in this order' : 'Ready'}</h2>
              {all && first.length > 1 && !still && (
                <RequestButton className="mx-inline mx-all" requestKey={`mix:all:${all.on}:${all.ids.join(' ')}`} onPress={() => presses.press(all.ids, all.on, Date.now())}>
                  {all.words}
                </RequestButton>
              )}
            </div>
            <ul>{ready.map(row)}</ul>
          </>
        )}
        {!ready.length && (
          <p className="mx-none">
            {not.length ? `No branch is ready to ${mix.way}. You can switch on what is committed all the same.` : `No branch in ${product} has work that ${mix.base} does not have. When one is ready, it stands here with a switch.`}
          </p>
        )}
        {not.length > 0 && (
          <>
            <div className="mx-h">
              <h2>Not ready yet</h2>
            </div>
            <ul>{folded.map(row)}</ul>
            {folded.length < not.length && (
              <button type="button" className="s-link mx-rest" onClick={() => setUnfolded(true)}>
                {not.length - folded.length} more
              </button>
            )}
          </>
        )}
      </div>
    </Frame>
  );
}

/* ---------- merge what is on ---------- */

function End({ foot, busy, requestKey, onTo, onOpen, onDo }: { foot: Foot; busy: boolean; requestKey: string; onTo(id: Id): void; onOpen(id: Id): void; onDo(what: 'away' | 'cancel' | 'merge'): void }) {
  const { act } = foot;
  return (
    <section className="mx-end" aria-label="Merge what is on">
      <Say
        name={foot.title}
        acts={
          act && (
            <RequestButton key={act.does} requestKey={act.does === 'merge' ? requestKey : act.does} kind={act.does === 'merge' && !act.quiet ? 'filled' : 'text'} disabled={act.does === 'merge' && busy} onPress={() => onDo(act.does)}>
              {act.label}
            </RequestButton>
          )
        }
      >
        {foot.lines.map((l, i) => (
          <p key={i}>
            <Parts of={l} onTo={onTo} onOpen={onOpen} />
          </p>
        ))}
        {foot.quiet && <p className="mx-quiet">{foot.quiet}</p>}
        {foot.also.map((l, i) => (
          <p key={i} className="mx-quiet">
            <Parts of={l} onTo={onTo} onOpen={onOpen} />
          </p>
        ))}
      </Say>
    </section>
  );
}
