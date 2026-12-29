// One task, near, for the one who has to judge it in a minute: whether it is ready, with the one button that is next (Verdict.tsx), what weighs
// (Points.tsx), what came out, what he asked for and what changed. How it came about stands in shut lines. In its foot the field that sends it back
// (End.tsx). In the whole window the same in two columns.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { hisOwn } from '../../../shared/app-requests';
import type { Chat, Id, MergeChanges, Task, Trail, TrailStep } from '../../../shared/protocol';
import { nameOf, onlyReady } from '../../../shared/says';
import { RequestButton } from '../../components/AllowButton';
import { KeepFoot, pairHead, takeHeard } from '../../both/PairSide';
import { called, leftWords, pairOf } from '../../both/words';
import { Changes } from '../../components/MergeBox';
import { RecordDialog } from '../../components/Record';
import { useTrail } from '../../components/Trail';
import { useOpenTrail } from '../../components/TrailButton';
import { Lines } from '../../components/TrailSummary';
import { Long } from '../../components/chat';
import { Icon } from '../../components/icons';
import { Markdown, useCopy } from '../../components/Markdown';
import { Button, IconButton, MenuButton, Sign, type MenuItem } from '../../components/parts';
import { limitWords } from '../../accountWords';
import { isSilent, pieceAtWork, waitsForHim } from '../../counts';
import { needCards, type NeedCard } from '../../home';
import { stillWords } from '../../listWords';
import { literal } from '../../literal';
import { saysOf } from '../../map/scene';
import { clock, lastStep, shortPath } from '../../model';
import { notStarted } from '../../night';
import { openLines, useLink, withOpen } from '../../openIn';
import { Body, Frame, Named, type SideProps } from '../../side/parts';
import type { Thing } from '../../side/thing';
import { isOpened } from '../../state/opened';
import { chatUrgency } from '../../taskFold';
import { progressText, useText } from '../../taskUse';
import { checkRows, inFolder, noTest, took } from '../../trail';
import { Said, Card } from '../parts';
import { SeeTogether } from '../../switches/ways';
import { taskAsk } from '../../trust';
import { verdictIn } from '../../verdict';
import { SendBack, Steps } from './End';
import { Lookers } from './Lookers';
import { Mark } from './Mark';
import { headOf } from './head';
import { useMeanwhile, type Going } from './Meanwhile';
import { lookedLine } from './meanwhileLines';
import { Points } from './Points';
import { pointsOf } from './weighs';
import { foldChange, foldLine, uncheckedLine } from './unheardLines';
import { Anyway, Verdict, type VerdictProps } from './Verdict';
import { More, Proof, useDetail, type Read } from './Proof';
import { linesOf, Way, Wrong } from './Way';
import { useFinish } from './useFinish';
import { Loose } from './Note';
import { useComments } from './useComments';
import { hasMerge, useMerge, useMergeAgain, type Merging } from './useMerge';
import { usePull } from './usePull';
import { cameOf, claimOf, lastWork, leadOf, takerOf, testsOf, wantedOf, type Is } from './words';
import './task.css';

type Of = Extract<Thing, { kind: 'task' }>;
const FEW = 5;
// "19 steps, 1 question to you"
const wayLine = (trail: Trail): string => {
  const [steps, asked] = [linesOf(trail).length, trail.summary.decisions.filter((d) => d.kind !== 'allowed' && d.kind !== 'refused').length];
  return [steps && `${steps} ${steps === 1 ? 'step' : 'steps'}`, asked && `${asked} ${asked === 1 ? 'question' : 'questions'} to you`].filter(Boolean).join(', ');
};

export function TaskSide({ s, thing, t }: { s: SideProps; thing: Of; t: Task }) {
  const { model, run, conn } = s;
  const started = t.status === 'open' || t.status === 'done';
  const chats = model.chats.filter((c) => c.taskId === t.id).sort((a, b) => chatUrgency(model, a) - chatUrgency(model, b));
  const coder = model.chat(t.coderChatId);
  const [recording, setRecording] = useState(false);
  const link = useLink(run, t, coder?.state);
  const finishing = useFinish(t, run);
  const two = pairOf(model, t); // it is one of two: Keep ends that before it is merged or finished
  const opens: MenuItem[] = openLines(model.app.openWith, run, { taskId: t.id }, t.worktreePath, link);
  const own: MenuItem[] = [
    ...(t.status === 'open'
      ? [
          { label: 'Stop everyone', title: 'Stops every chat in this task', disabled: !chats.some((c) => !['stopped', 'idle', 'finished_unread', 'crashed'].includes(c.state)), onPick: () => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`) },
          ...(two ? [] : [{ label: 'Finish task', title: 'Asks first, and checks that nothing would be lost', disabled: finishing.asking || !!finishing.kept, onPick: () => finishing.setAsking(true) }]),
          'line' as const,
        ]
      : []),
    ...(started ? [{ label: 'Write a record…', title: 'Who gave which work to whom, and what came of it, as two files', onPick: () => setRecording(true) }] : []),
  ];
  if (t.status === 'done' && t.worktreePath) own.unshift({ label: 'Reopen task', title: 'Its worktree is still there', disabled: finishing.busy, onPick: finishing.reopen }, 'line');
  const items = withOpen(own, opens);
  const kind = { open: 'Task', done: 'Finished task', suggested: 'Suggested task', dismissed: 'Dismissed task' }[t.status];
  const head = two ? pairHead(s, two, t.pair!.made ? 'two' : 'one') : { name: t.name, who: <span className="t-kind">{`${kind} in ${model.project(t.projectId)?.name ?? 'a removed project'}`}</span> };
  return (
    <Frame
      s={s}
      thing={thing}
      {...head}
      ways={
        <>
          {items.length > 0 && <MenuButton icon="more" label={`More of ${t.name}`} items={items} />}
          <IconButton icon="full" aria-pressed={s.whole} label={s.whole ? 'Beside the page' : 'Whole window'} title={s.whole ? 'Beside the page (Esc)' : 'Whole window'} onClick={() => s.onWhole(!s.whole)} />
        </>
      }
    >
      {recording && <RecordDialog of={{ taskId: t.id }} name={t.name} run={run} onClose={() => setRecording(false)} />}
      {started ? <Work {...{ s, thing, t, chats, coder, conn, finishing }} /> : <Suggested s={s} thing={thing} t={t} />}
    </Frame>
  );
}

function Suggested({ s, thing, t }: { s: SideProps; thing: Of; t: Task }) {
  const by = s.model.named(t.suggestedBy);
  const starts = s.tasks.starting.has(t.id);
  return (
    <>
      <Body thing={thing}>
        <section>
          <h3>Why</h3>
          {by && <Named model={s.model} c={by} onGo={s.onGo} />}
          <Reason t={t} />
        </section>
      </Body>
      {t.status === 'suggested' && (
        <div className="t-foot">
          <div className="t-ends">
            <section className="t-end">
              <div className="t-where">
                <p className="t-name">Start it?</p>
                <div className="t-words">
                  <p className="t-quiet">{notStarted(t) || `It gets its own copy of the code, on a new branch from the newest ${t.baseBranch}.`}</p>
                </div>
              </div>
              <div className="t-do">
                <RequestButton requestKey={`${t.id}:dismiss`} disabled={starts} onPress={() => s.tasks.onDismiss(t.id)}>
                  Dismiss
                </RequestButton>
                <RequestButton requestKey={`${t.id}:start`} kind="filled" disabled={starts} onPress={() => s.tasks.onStart(t.id)}>
                  {starts ? 'Starting…' : 'Start'}
                </RequestButton>
              </div>
            </section>
          </div>
        </div>
      )}
    </>
  );
}

interface Work {
  s: SideProps;
  thing: Of;
  t: Task;
  chats: readonly Chat[];
  coder: Chat | undefined;
}

function Work({ s, thing, t, chats, coder, conn, finishing }: Work & { conn: SideProps['conn']; finishing: ReturnType<typeof useFinish> }) {
  const { model, run } = s;
  const two = pairOf(model, t);
  const of = useMemo(() => ({ taskId: t.id }), [t.id]);
  // Its summary counts what others did in the same folder too.
  const inIt = (id: Id) => {
    const c = model.chat(id);
    return !!c && (c.taskId === t.id || [t.worktreePath, t.codeWorktreePath].some((f) => !!f && (c.cwd === f || c.cwd.startsWith(`${f}/`))));
  };
  const { trail: read, error } = useTrail(conn, of, { inIt });
  const old = !!read && (!!error || model.offline); // it may have gone on since: nothing in it is certain now
  const trail = useMemo(() => (read && old ? { ...read, summary: { ...read.summary, partial: true as const } } : read), [read, old]);
  const trusted = !taskAsk(model, model.project(t.projectId));
  const merging = useMerge(t, coder, run, trusted);
  useMergeAgain(merging, model, t, trusted);
  useMeanwhile(t, run, trusted);
  // `thing` is another one with each press. One that only stands there again after a restart asks no model.
  useEffect(() => {
    if (isOpened(t.id)) void run({ type: 'unheard_open', taskId: t.id }, false).catch(() => {});
  }, [thing, run, t.id]);
  const [going, setGoing] = useState<Going | null>(null); // another one with each press
  const [way, setWay] = useState<object | null>(null);
  // He comes from the line above Keep of the other one.
  useEffect(() => {
    const to = takeHeard(t.id);
    if (to) setGoing(to);
  }, [t.id]);
  const [changes, setChanges] = useState<MergeChanges | null>(null);
  const [giving, setGiving] = useState(false);
  const [writing, setWriting] = useState(false);
  const written = useCallback(() => setWriting(false), []);
  const pulling = usePull(t, merging.m, run);
  const openTrail = useOpenTrail();
  const onStep = (step?: string) => openTrail(of, step || undefined);
  const r: Read | null = trail && { conn, run, of, trail, onStep };
  const lead = leadOf(chats);
  const taker = coder ?? lead; // as in the field at the foot
  const live = chats.some((c) => ['working', 'starting'].includes(c.state));
  const busy = chats.filter((c) => ['working', 'starting', 'waiting_for_chat'].includes(c.state) && !isSilent(c));
  const asks = chats.filter((c) => model.live(c) && waitsForHim(model, c));
  const stopped = chats.filter((c) => model.live(c) && stillWords(model, c)); // silent or used up: he sees why nothing moves
  const work = r && lastWork(r.trail.steps, t.coderChatId, (id) => model.named(id)?.taskId === t.id);
  const empty = !!trail && !trail.steps.some((x) => Date.parse(x.at) > 0);
  const summary = empty ? null : (trail?.summary ?? null);
  const back = t.status === 'open' ? takerOf(taker, taker ? model.infoOf(taker) : null).to : null;
  const m = t.pair || t.status !== 'open' ? null : merging.m; // nothing here merges one of two that build both answers, nor what is finished
  const { error: gone, doing } = merging;
  const { pull } = pulling;
  const running = doing === 'merge' || doing === 'push' ? doing : (merging.m?.running ?? null);
  const known = t.pull || !pull ? t : { ...t, pull };
  const verdict = verdictIn(model, known, merging.m ? { ...merging.m, running } : gone ? 'error' : null);
  const { adds } = verdict;
  const may = !!m && ['conflict', 'ready', 'pushed'].includes(m.step) && !pull?.merged; // then what was not read stands there too
  const { unheard: setting } = model.app;
  const points = pointsOf({ model, t: known, coder, m, summary, said: pulling.said, late: pulling.late, why: pulling.why, unchecked: may ? uncheckedLine(t.unheard, !lead && !!setting && (setting.on || !!setting.fixed)) : null, adds: t.pair ? [] : adds });
  const trust = t.status === 'open' && !merging.m ? taskAsk(model, model.project(t.projectId)) : null;
  const ended = work && !live ? `Finished ${clock(new Date(Date.parse(work.last.at) + (work.last.ms ?? 0)).toISOString(), model.now)}` : '';
  const head = headOf({ model, t, chats, coder, verdict, merging, pulling, asking: t.status !== 'done' && finishing.asking && !finishing.kept, ended, two });
  const onBack = () => {
    finishing.setAsking(false); // while that asks, the field is not there
    setWriting(true);
  };
  const says: VerdictProps = { model, run, t, coder, back, head, lit: pieceAtWork(model, lead ? [lead, ...chats.filter((c) => c !== lead)] : chats), points, merging, pulling, finishing, changes, claim: claimOf(summary && testsOf(summary)), giving, onGiving: setGiving, onOpen: (id) => s.onGo({ kind: 'chat', id }), onBack };
  return (
    <>
      <Verdict {...says} />
      <Body thing={thing}>
        <div className="t-ends">
          <Steps {...{ t, finishing, trust, run }} />
        </div>
        {asks.length + stopped.length > 0 && (
          <section className="t-asks">
            {needCards(model, asks).map((n) => (
              <Card key={n.id} asks={n.kind !== 'crashed'} onOpen={() => s.onGo({ kind: 'chat', id: n.id })}>
                <Named model={model} c={model.chat(n.id)!} />
                <p className="t-word" data-failed={n.kind === 'crashed' || undefined}>{n.word}</p>
                <Said lines={5}>{n.text}</Said>
                <span className="t-quiet">{[n.kind !== 'crashed' && 'Press to answer it.', n.waits].filter(Boolean).join(' ')}</span>
              </Card>
            ))}
            {needCards(model, stopped).map((n) => (
              <Stopped key={n.id} s={s} c={model.chat(n.id)!} card={n} />
            ))}
          </section>
        )}
        {error && !trail && <p className="s-none">The app could not read what happened: {error}</p>}
        {error && trail && <p className="s-none">The app could not read it again, so this can be old: {error}</p>}
        {!trail && !error && <p className="s-none">Reading what happened…</p>}
        <div className="t-two">
          <div>
            {m && (m.step === 'waits' || m.step === 'ready') && <Lookers model={model} m={m} coderId={t.coderChatId} onChat={(id) => s.onGo({ kind: 'chat', id })} />}
            <Points
              {...{ points, model, t, coder, back, run, r, merging, going, onBack }}
              said={pulling.said}
              shown={showsChange(t, merging.m)}
              looks={t.status === 'open' && !t.merged && !!lead}
              together={m?.step === 'ready' && <SeeTogether task={t.id} />}
              after={<Anyway {...says} />}
              onGive={coder && back === coder && !t.pair ? () => setGiving(true) : null}
              onWay={() => setWay({})}
              onPoint={(key) => setGoing({ key })}
              onGo={s.onGo}
            />
            {!t.pair && <Notes {...{ t, m, pulling }} />}
            {live && busy.length > 0 && <Now s={s} chats={busy} />}
            {r && work && <Came key={work.last.id} {...{ s, r, live, t }} {...work} />}
          </div>
          <div>
            {t.night?.did === 'started' && <ByNight s={s} t={t} at={t.night.at} />}
            {r && <Asked s={s} r={r} t={t} />}
            {empty && !!chats.length && <p className="s-none">The app knows of no order in this task yet.</p>}
            {!empty && <Changed s={s} t={t} r={r} merging={merging} onRead={setChanges} />}
            <div className="t-folds">
              {r && !empty && (
                <Fold id={`${t.id} way`} title="On the way" end={wayLine(r.trail)} going={way}>
                  <Way s={s} r={r} />
                  <Checked r={r} s={s} />
                  <Wrong r={r} s={s} />
                  {r.trail.notes.length > 0 && (
                    <section>
                      <h3>What is not here</h3>
                      {r.trail.notes.map((n) => (
                        <p key={n} className="t-quiet">
                          {n}
                        </p>
                      ))}
                    </section>
                  )}
                </Fold>
              )}
              <Who s={s} t={t} chats={chats} />
              <Where s={s} t={t} coder={coder} hasLead={!!lead} />
            </div>
          </div>
        </div>
      </Body>
      {(two || (t.status !== 'done' && !(finishing.asking && !finishing.kept))) && (
        <div className="t-foot">
          {two && (
            <div className="t-ends">
              <KeepFoot s={s} two={two} t={t} onHeard={setGoing} />
            </div>
          )}
          {t.status !== 'done' && <SendBack {...{ model, run, t, coder, lead, merging, summary, writing }} onWriting={written} />}
        </div>
      )}
    </>
  );
}

// What the app says of the branch and of its pull request, beside what weighs.
function Notes({ t, m, pulling: { pull, mine, why } }: { t: Task; m: Merging['m']; pulling: ReturnType<typeof usePull> }) {
  if (m?.step === 'ready' && m.way === 'push')
    return <p className="t-by">{`${m.commits ? '' : 'Its branch is not on the remote yet. '}Only this branch is pushed, never by force.${pull && !pull.merged ? ` It adds to pull request ${pull.number}.` : ''}`}</p>;
  if (m?.step !== 'pushed') return null;
  const sent = mine ? '' : mine === false ? 'The pull request was open already, so yours was not sent. ' : 'The pull request may not have the last title and text that you wrote here. ';
  return (
    <div className="t-by">
      <p>{pull?.merged ? `When it is found in ${t.baseBranch} there, you can finish the task.` : `All of it is on the remote. ${sent}Its chats stay for changes; push again after them.`}</p>
      {!m.link && !pull && <CopyBranch name={m.branch} />}
      {!pull && why && <p>{why}</p>}
    </div>
  );
}

function CopyBranch({ name }: { name: string }) {
  const { said, click } = useCopy(name);
  return (
    <p>
      Start the pull request from <code>{name}</code>{' '}
      <button className="s-link" onClick={click}>
        {said || 'Copy'}
      </button>
    </p>
  );
}

const unfolded = new Map<string, boolean>(); // what he opened of a task stays open, also when he comes back to it
// A shut line. going: he is led to it.
function Fold({ id, title, end, going, open: first = false, children }: { id: string; title: string; end?: string; going?: object | null; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(unfolded.get(id) ?? first);
  const head = useRef<HTMLButtonElement>(null);
  const show = (on: boolean) => (unfolded.set(id, on), setOpen(on));
  useLayoutEffect(() => {
    if (!going) return;
    show(true);
    head.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    head.current?.focus({ preventScroll: true });
  }, [going]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <button ref={head} className="t-fold" aria-expanded={open} onClick={() => show(!open)}>
        <Icon name="chevron" />
        <span>{title}</span>
        {end && <span className="literal">{end}</span>}
      </button>
      {open && <div className="t-in">{children}</div>}
    </>
  );
}

function Part({ title, end, children }: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="t-h">
        <h3>{title}</h3>
        {end}
      </div>
      {children}
    </section>
  );
}

const Reason = ({ t }: { t: Task }) => (t.reason ? <Markdown text={t.reason} /> : <p>It gave no reason.</p>);

// Night mode started it, so no order of his says what it is for: the chat that suggested it does.
function ByNight({ s, t, at }: { s: SideProps; t: Task; at: string }) {
  const by = s.model.named(t.suggestedBy);
  return (
    <Part title="Why">
      <Long id={`${t.id}/why`} height={132}>
        <Reason t={t} />
      </Long>
      <p className="t-quiet">
        {by ? (
          <button className="s-link" onClick={() => s.onGo({ kind: 'chat', id: by.id })}>
            {nameOf(by)}
          </button>
        ) : (
          'A chat that is gone'
        )}{' '}
        suggested it, and Night mode started it at {clock(at)}.
      </p>
    </Part>
  );
}

// What the task is for: his first own words, whole, and what he added after. Has he written none, the same of the chat that gave
// its implementer the work. A task that builds the other answer to a question began with a message of the app: there stands what the
// first one is for.
function Asked({ s, r, t }: { s: SideProps; r: Read; t: Task }) {
  const first = t.pair?.made ? t.pair.other : null;
  const from = useMemo(() => ({ taskId: first ?? t.id }), [first, t.id]);
  return first ? <AskedFirst s={s} t={t} of={from} onStep={r.onStep} /> : <Orders s={s} t={t} of={r.of} trail={r.trail} coder={t.coderChatId} onStep={r.onStep} />;
}
function AskedFirst({ s, t, of, onStep }: { s: SideProps; t: Task; of: { taskId: Id }; onStep: Read['onStep'] }) {
  const { trail } = useTrail(s.conn, of, { brief: true });
  return <Orders s={s} t={t} of={of} trail={trail} coder={s.model.task(of.taskId)?.coderChatId ?? null} onStep={onStep} />;
}
function Orders({ s, t, of, trail, coder, onStep }: { s: SideProps; t: Task; of: Read['of']; trail: Read['trail'] | null; coder: Id | null; onStep: Read['onStep'] }) {
  const { pair } = t;
  const until = pair?.made ? Date.parse(pair.since) : Infinity; // what he wrote to the other one afterwards is not about this one
  const steps = (trail?.steps ?? []).filter((x) => Date.parse(x.at) <= until);
  const { own, given } = wantedOf(steps, coder);
  const first = own[0]?.step ?? given[0] ?? steps.find((x) => x.kind === 'order' && x.by === 'user' && hisOwn(x.text)); // the last: only a bare "yes"
  const { got } = useDetail(s.conn, of, trail, first?.id);
  if (!first && !pair) return null;
  const his = first?.kind === 'order';
  const text = got?.order?.text ?? first?.text ?? '';
  const words = his ? hisOwn(text) : '';
  const more = !first || pair?.made ? [] : (his ? steps.filter((x) => x.kind === 'order' && x.by === 'user') : given).filter((x) => x.at > first.at).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const by = first && s.model.named(first.by);
  const left = pair ? leftWords(pair) : '';
  return (
    <Part title={first ? `${his ? 'You' : by ? nameOf(by) : 'A closed chat'} asked, ${clock(first.at)}` : 'You asked'}>
      {first && (
        <Long id={`${first.id}/asked`} height={132}>
          {/* As he wrote it, unless words of the app stand in it. */}
          <p className="t-order">{words && words !== text.replace(/\s+/g, ' ').trim() ? words : text}</p>
        </Long>
      )}
      {pair && <p className="t-quiet b-got literal">{`At ${clock(pair.since)} you let both be built. This one got the answer “${called(pair.here)}”.`}</p>}
      {left && (
        <p className="t-quiet literal" title={[...(pair!.left ?? []).map((x) => literal(x)), ...(pair!.leftMore ? [`and ${pair!.leftMore} more`] : [])].join('\n') || undefined}>
          {left}
        </p>
      )}
      {more.length > 0 && (
        <button className="s-link t-more" onClick={() => onStep(more.at(-1)!.id)}>
          and {more.length} more, the last at {clock(more.at(-1)!.at)}
        </button>
      )}
    </Part>
  );
}

const SHORT = 160;
// What came back for the work that ended last, in the words of who gave it. When the lead says little, what it had from
// the one who wrote the code stands there too; when it only says that it is ready, that stands there alone.
function Came({ s, r, t, live, last, newer }: { s: SideProps; r: Read; t: Task; live: boolean; last: TrailStep; newer: boolean }) {
  const { got, error } = useDetail(s.conn, r.of, r.trail, last.id);
  const text = got?.answer ?? '';
  const from = got && text.length < SHORT && last.chatId !== t.coderChatId ? r.trail.steps.findLast((x) => x.kind === 'ask' && x.chatId === t.coderChatId && ['done', 'failed', 'stopped'].includes(x.state) && Date.parse(x.at) > 0) : undefined;
  const { got: his, error: none } = useDetail(s.conn, r.of, r.trail, from?.id);
  const alone = last.kind === 'order' ? undefined : s.model.named(last.chatId); // another chat asked the implementer: its words, with its name
  const coder = alone ?? (his?.answer ? s.model.named(t.coderChatId) : undefined);
  const came = alone ? { lead: '', coder: text } : cameOf(text, coder ? his!.answer! : '');
  const comes = !!from && !his && !none && onlyReady(text); // the words of the coder are on their way: "ready" does not stand there before them
  return (
    <Part title={['What came out', newer && clock(new Date(Date.parse(last.at) + (last.ms ?? 0)).toISOString()), took(last.ms) && `after ${took(last.ms)}`].filter(Boolean).join(', ')}>
      {last.state !== 'done' && (
        <p className={`t-line ${last.state === 'failed' ? 't-bad' : 't-none'}`}>
          <Mark is={last.state === 'failed' ? 'bad' : 'open'} />
          <span>{last.state === 'failed' ? 'It ended with an error.' : 'It was stopped before it was finished.'}</span>
        </p>
      )}
      {came.lead && !comes ? (
        <Long id={`${last.id}/came`} height={live ? 88 : 220}>
          <Markdown text={came.lead} />
        </Long>
      ) : came.coder ? null : (
        <p className="t-quiet">{error || (got && !comes ? 'It ended without a word.' : 'Reading…')}</p>
      )}
      {coder && came.coder && (
        <div className="t-from">
          <Named model={s.model} c={coder} onGo={s.onGo} />
          <Long id={`${(from ?? last).id}/came`} height={live ? 88 : 220}>
            <Markdown text={came.coder} />
          </Long>
        </div>
      )}
    </Part>
  );
}

// It is silent or used up: white, and in no number. There is nothing to answer.
function Stopped({ s, c, card }: { s: SideProps; c: Chat; card: NeedCard }) {
  const { model } = s;
  const { sign, full } = stillWords(model, c)!;
  const { says, next } = limitWords(model, c);
  const text = c.state !== 'account_limit' ? lastStep(c) : c.limitModel ? `${says} ${next}` : next; // only one model of it: it says which
  const { move } = card;
  return (
    <Card>
      <Named model={model} c={c} onGo={s.onGo} />
      <p className="t-word" data-still="">
        <Sign is={sign} /> {full}
      </p>
      {text && <Said lines={5}>{text}</Said>}
      {card.waits && <span className="t-quiet">{card.waits}</span>}
      {move && (
        <RequestButton requestKey={`${c.id}:move:${move.id}`} className="c-link" onPress={() => void s.run({ type: 'move_chat_account', chatId: c.id, accountId: move.id }, `Moved ${c.name} to ${move.name}`).catch(() => {})}>
          Move to {move.name}
        </RequestButton>
      )}
    </Card>
  );
}

function Now({ s, chats }: { s: SideProps; chats: readonly Chat[] }) {
  const { model } = s;
  return (
    <Part title="Now">
      {chats.map((c) => {
        const line = saysOf(model, c);
        const said = c.words?.said?.text;
        const same = !!said && line.includes(said); // the line is what it said: once is enough
        return (
          <div key={c.id} className="t-now">
            <Named model={model} c={c} onGo={s.onGo} />
            {!same && <span>{line}</span>}
            {said && <p>{same ? line : said}</p>}
          </div>
        );
      })}
    </Part>
  );
}

function Checked({ r, s }: { r: Read; s: SideProps }) {
  const { summary } = r.trail;
  const [all, setAll] = useState(false);
  const rows = checkRows(summary);
  const shown = all ? rows : rows.slice(0, FEW);
  const name = (id: string) => (id === 'user' ? 'You' : (s.model.named(id)?.name ?? 'A closed chat'));
  const signs: Record<string, Is> = { done: 'good', crashed: 'bad', working: 'open', paused: 'unknown' };
  return (
    <Part title="All checks">
      {!summary.checks.some((c) => c.kind === 'test') && (
        <p className="t-line t-none">
          <Mark is="open" />
          <span>{noTest(summary)}.</span>
        </p>
      )}
      {shown.map((c, i) => (
        <Proof
          key={`${i} ${c.words}`}
          r={r}
          at={c.at}
          step={c.step}
          is={c.covered || (c.is === 'done' && (c.after || summary.partial)) ? 'open' : signs[c.is]}
          more={
            <>
              <code>{c.text}</code> · {name(c.by)}
            </>
          }
          warn={[c.after && `${c.after}.`, c.covered && `A later “${c.covered}” passed.`].filter(Boolean).join(' ')}
        >
          {c.words}
        </Proof>
      ))}
      <More of={rows.length} few={FEW} all={all} onAll={setAll} />
      {summary.partial && <p className="t-quiet">Not all of the work was read.</p>}
    </Part>
  );
}

const showsChange = (t: Task, m: Merging['m']): m is NonNullable<Merging['m']> => t.status === 'open' && !!m && ['ready', 'waits', 'pushed'].includes(m.step) && !!m.at.base;
// What git says the merge brings, with his comments on its lines, once there is something to merge and after the push; before that
// and after the merge, what was edited.
function Changed({ s, t, r, merging: { m, error, look }, onRead }: { s: SideProps; t: Task; r: Read | null; merging: Merging; onRead(c: MergeChanges): void }) {
  const comments = useComments(t.id);
  if (showsChange(t, m))
    return (
      <Part title="Changed">
        <Changes t={t} m={m} run={s.run} openWith={s.model.app.openWith} stale={look} comments={comments} onRead={onRead} />
      </Part>
    );
  const known = !!m || !!error || !hasMerge(t); // a moment later they can stand at their lines
  return (
    <>
      {known && comments.all.length > 0 && (
        <Part title="Your comments, not sent yet">
          {comments.all.map((c) => (
            <Loose key={c.id} c={c} file writing={comments.writing?.id === c.id} acts={comments.acts} />
          ))}
        </Part>
      )}
      {r && <Edited s={s} t={t} r={r} />}
    </>
  );
}

function Edited({ s, t, r }: { s: SideProps; t: Task; r: Read }) {
  const [all, setAll] = useState(false);
  const { files, changed: sum } = r.trail.summary;
  const at = (step: string) => r.trail.steps.find((x) => x.id === step)?.at ?? t.createdAt;
  const folder = (step: string) => s.model.named(step.slice(2, step.lastIndexOf(':')))?.cwd; // a step's id names its chat
  return (
    <Part
      title="Changed"
      end={
        sum.files > 0 && (
          <span className="t-sum" title="Counted over all edits: a line that was changed twice counts twice. What a command changed is not in it.">
            {sum.files} {sum.files === 1 ? 'file' : 'files'} <Lines {...sum} />
          </span>
        )
      }
    >
      {!files.length && <p className="t-quiet">No file was changed with an edit tool.</p>}
      {(all ? files : files.slice(0, FEW)).map((f) => (
        <Proof key={f.path} r={r} at={at(f.step)} step={f.step} code more={f.away ? 'Outside its folder' : undefined} end={<Lines {...f} />}>
          {shortPath(inFolder(f.path, folder(f.step)))}
        </Proof>
      ))}
      <More of={files.length} few={FEW} all={all} onAll={setAll} />
    </Part>
  );
}

function Who({ s, t, chats }: { s: SideProps; t: Task; chats: readonly Chat[] }) {
  const { model } = s;
  const names = chats.slice(0, 3).map(nameOf).join(', ');
  return (
    <Fold id={`${t.id} who`} title={t.status === 'done' ? 'Who worked on it' : 'Who works on it'} end={chats.length ? `${names}${chats.length > 3 ? ` and ${chats.length - 3} more` : ''}` : 'No chats yet'} open={!chats.length}>
      {chats.map((c) => (
        <button key={c.id} className="t-who" title={`Open ${nameOf(c)}`} onClick={() => s.onGo({ kind: 'chat', id: c.id })}>
          <Named model={model} c={c} />
          <span>
            {c.isCoder && 'writes the code · '}
            {saysOf(model, c)}
          </span>
        </button>
      ))}
      {t.status === 'open' && (
        <Button small onClick={() => s.tasks.onNewChat(t.id)}>
          New chat
        </Button>
      )}
    </Fold>
  );
}

function Where({ s, t, coder, hasLead }: { s: SideProps; t: Task; coder: Chat | undefined; hasLead: boolean }) {
  const { model } = s;
  const norm = (p: string) => p.replace(/^\/private(?=\/)/, '');
  const elsewhere = !!t.codeWorktreePath && !!t.worktreePath && norm(t.codeWorktreePath) !== norm(t.worktreePath);
  const other = elsewhere || (!!t.codeBranch && t.codeBranch !== t.branch);
  const looks = t.status === 'open' && !t.merged && hasLead;
  const [compared, read] = [foldLine(t.unheard, model, looks), foldChange(t.unheard, model, looks)];
  const [use, progress] = [useText(model, t.id), t.status === 'open' ? progressText(model, t.id) : null];
  return (
    <>
      {other && (
        <p className="t-line t-none">
          <Mark is="open" />
          <span>
            Its code is on {t.codeBranch ?? t.branch ?? 'a branch that is not known'}
            {elsewhere ? ` in ${shortPath(t.codeWorktreePath!)}` : ''}, not in its own worktree.
          </span>
        </p>
      )}
      {progress?.stalled && (
        <p className="t-line t-none" title={progress.more}>
          <Mark is="open" />
          <span>{progress.text}.</span>
        </p>
      )}
      <Fold id={`${t.id} where`} title="Where its code is, and what it used" end={t.branch ?? undefined}>
        <dl className="t-dl">
          <dt>Branch</dt>
          <dd>{t.branch ? `${t.branch}, from ${t.baseBranch}` : 'none'}</dd>
          <dt>Worktree</dt>
          <dd>{t.worktreePath ? shortPath(t.worktreePath) : t.status === 'done' ? 'removed' : 'none'}</dd>
          <dt>Implementer</dt>
          <dd>{coder ? coder.name : 'nobody yet'}</dd>
          {t.meanwhile && (
            <>
              <dt>Open pull requests</dt>
              <dd>{lookedLine(t.meanwhile)}</dd>
            </>
          )}
          {compared && (
            <>
              <dt>Reports compared</dt>
              <dd>{compared}</dd>
            </>
          )}
          {read && (
            <>
              <dt>Change looked at</dt>
              <dd>{read}</dd>
            </>
          )}
          {use && (
            <>
              <dt>Used</dt>
              <dd title={use.more}>{use.text}</dd>
            </>
          )}
          {progress && !progress.stalled && (
            <>
              <dt>Moved</dt>
              <dd title={progress.more}>{progress.text}</dd>
            </>
          )}
        </dl>
        {t.log.length > 0 && (
          <section>
            <h3>What the app did for it</h3>
            <ul className="t-log">
              {t.log.slice(-12).map((l, i) => (
                <li key={i}>
                  <time className="c-time">{clock(l.at)}</time>
                  <span>{l.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </Fold>
    </>
  );
}
