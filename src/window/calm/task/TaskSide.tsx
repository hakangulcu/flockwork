// One task, near, for the one who has to judge it in a minute: what he asked for, what came out, what was checked and how it
// ended, what changed, what happened on the way; each claim opens to what it rests on. In its foot the end: merge, push, finish, or
// back with a sentence (End.tsx). In the whole window the same in two columns.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { hisOwn } from '../../../shared/app-requests';
import type { Chat, Id, Task, TrailStep } from '../../../shared/protocol';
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
import { Markdown } from '../../components/Markdown';
import { Button, IconButton, MenuButton, Sign, type MenuItem } from '../../components/parts';
import { limitWords } from '../../accountWords';
import { isSilent, waitsForHim } from '../../counts';
import { needCards, type NeedCard } from '../../home';
import { listWords } from '../../listWords';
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
import { taskAsk } from '../../trust';
import { End } from './End';
import { Mark } from './Mark';
import { Meanwhile, useMeanwhile, type Going } from './Meanwhile';
import { lookedLine } from './meanwhileLines';
import { Unheard } from './Unheard';
import { foldChange, foldLine } from './unheardLines';
import { More, Proof, useDetail, type Read } from './Proof';
import { Way, Wrong } from './Way';
import { useFinish } from './useFinish';
import { Loose } from './Note';
import { useComments } from './useComments';
import { hasMerge, useMerge, useMergeAgain, type Merging } from './useMerge';
import { usePull } from './usePull';
import { cameOf, lastWork, leadOf, takerOf, wantedOf, type Is } from './words';
import './task.css';

type Of = Extract<Thing, { kind: 'task' }>;
const FEW = 5;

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
  const [going, setGoing] = useState<Going | null>(null);
  const [heard, setHeard] = useState<Going | null>(null);
  const [facts, setFacts] = useState<object | null>(null); // another one with each press that leads to the fold
  // He comes from the line above Keep of the other one.
  useEffect(() => {
    const to = takeHeard(t.id);
    if (to) setHeard(to);
  }, [t.id]);
  const [above, setAbove] = useState('');
  const [writing, setWriting] = useState(false);
  const written = useCallback(() => setWriting(false), []);
  const [atEnd, setAtEnd] = useState(false);
  const pulling = usePull(t, merging.m, run);
  const openTrail = useOpenTrail();
  const onStep = (step?: string) => openTrail(of, step || undefined);
  const r: Read | null = trail && { conn, run, of, trail, onStep };
  const lead = leadOf(chats);
  const taker = coder ?? lead; // as in the field of the end
  const live = chats.some((c) => ['working', 'starting'].includes(c.state));
  const busy = chats.filter((c) => ['working', 'starting', 'waiting_for_chat'].includes(c.state) && !isSilent(c));
  const asks = chats.filter((c) => model.live(c) && waitsForHim(model, c));
  const stopped = chats.filter((c) => model.live(c) && listWords(model, c).still); // silent or used up: he sees why nothing moves
  const work = r && lastWork(r.trail.steps, t.coderChatId, (id) => model.named(id)?.taskId === t.id);
  const empty = !!trail && !trail.steps.some((x) => Date.parse(x.at) > 0);
  return (
    <>
      <Body thing={thing}>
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
            {t.night?.did === 'started' && <ByNight s={s} t={t} at={t.night.at} />}
            {r && <Asked s={s} r={r} t={t} />}
            {live && busy.length > 0 && <Now s={s} chats={busy} />}
            {r && work && <Came key={work.last.id} {...{ s, r, live, t }} {...work} onWhole={setAbove} />}
            <Unheard
              {...{ model, t, coder, run, r, above }}
              back={t.status === 'open' ? takerOf(taker, taker ? model.infoOf(taker) : null).to : null}
              shown={showsChange(t, merging.m)}
              going={heard}
              onBack={() => {
                finishing.setAsking(false); // while that asks, the field is not there
                setWriting(true);
              }}
              onGo={s.onGo}
            />
            {r && !empty && <Checked r={r} s={s} />}
            {r && !empty && <Wrong r={r} s={s} />}
            <Meanwhile {...{ model, t, coder, run, going }} m={merging.m} onGo={s.onGo} />
            {!empty && <Changed s={s} t={t} r={r} merging={merging} />}
          </div>
          <div>
            {r && !empty && <Way s={s} r={r} />}
            {empty && !!chats.length && <p className="s-none">The app knows of no order in this task yet.</p>}
            {!!trail?.notes.length && (
              <section>
                <h3>What is not here</h3>
                {trail.notes.map((n) => (
                  <p key={n} className="t-quiet">
                    {n}
                  </p>
                ))}
              </section>
            )}
            <Who s={s} t={t} chats={chats} />
            <Where s={s} t={t} coder={coder} hasLead={!!lead} going={facts} />
          </div>
        </div>
      </Body>
      <div className="t-foot" onPointerEnter={() => setAtEnd(true)} onPointerLeave={() => setAtEnd(false)}>
        {two && (
          <div className="t-ends">
            <KeepFoot s={s} two={two} t={t} onHeard={setHeard} />
          </div>
        )}
        <End {...{ model, run, t, coder, lead, merging, pulling, finishing, onStep }} held={atEnd} onOthers={(key) => setGoing({ key })} onHeard={(key) => setHeard({ key })} onWhy={() => setFacts({})} writing={writing} onWriting={written} onChat={(id) => s.onGo({ kind: 'chat', id })} summary={empty ? null : (trail?.summary ?? null)} />
      </div>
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
// the one who wrote the code stands there too; when it only says that it is ready, that stands there alone. onWhole: his words, once they
// stand here to their end.
function Came({ s, r, t, live, last, newer, onWhole }: { s: SideProps; r: Read; t: Task; live: boolean; last: TrailStep; newer: boolean; onWhole(text: string): void }) {
  const { got, error } = useDetail(s.conn, r.of, r.trail, last.id);
  const text = got?.answer ?? '';
  const from = got && text.length < SHORT && last.chatId !== t.coderChatId ? r.trail.steps.findLast((x) => x.kind === 'ask' && x.chatId === t.coderChatId && ['done', 'failed', 'stopped'].includes(x.state) && Date.parse(x.at) > 0) : undefined;
  const { got: his, error: none } = useDetail(s.conn, r.of, r.trail, from?.id);
  const alone = last.kind === 'order' ? undefined : s.model.named(last.chatId); // another chat asked the implementer: its words, with its name
  const coder = alone ?? (his?.answer ? s.model.named(t.coderChatId) : undefined);
  const came = alone ? { lead: '', coder: text } : cameOf(text, coder ? his!.answer! : '');
  const comes = !!from && !his && !none && onlyReady(text); // the words of the coder are on their way: "ready" does not stand there before them
  const [cut, setCut] = useState(true);
  const whole = coder && !cut ? came.coder : '';
  useEffect(() => {
    onWhole(whole);
    return () => onWhole('');
  }, [whole, onWhole]);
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
          <Long id={`${(from ?? last).id}/came`} height={live ? 88 : 220} onCut={setCut}>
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
  const { sign, full } = listWords(model, c);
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
    <Part title="Checked">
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
          warn={[c.after && `${c.after}.`, c.covered && 'All tests of its folder passed later.'].filter(Boolean).join(' ')}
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
function Changed({ s, t, r, merging: { m, error, look } }: { s: SideProps; t: Task; r: Read | null; merging: Merging }) {
  const comments = useComments(t.id);
  if (showsChange(t, m))
    return (
      <Part title="Changed">
        <Changes t={t} m={m} run={s.run} openWith={s.model.app.openWith} stale={look} comments={comments} />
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
  return (
    <Part
      title={!chats.length ? 'No chats yet' : t.status === 'done' ? 'Who worked on it' : 'Who works on it'}
      end={
        t.status === 'open' && (
          <Button small onClick={() => s.tasks.onNewChat(t.id)}>
            New chat
          </Button>
        )
      }
    >
      {chats.map((c) => (
        <button key={c.id} className="t-who" title={`Open ${nameOf(c)}`} onClick={() => s.onGo({ kind: 'chat', id: c.id })}>
          <Named model={model} c={c} />
          <span>
            {c.isCoder && 'writes the code · '}
            {saysOf(model, c)}
          </span>
        </button>
      ))}
    </Part>
  );
}

function Where({ s, t, coder, hasLead, going }: { s: SideProps; t: Task; coder: Chat | undefined; hasLead: boolean; going: object | null }) {
  const { model } = s;
  const norm = (p: string) => p.replace(/^\/private(?=\/)/, '');
  const elsewhere = !!t.codeWorktreePath && !!t.worktreePath && norm(t.codeWorktreePath) !== norm(t.worktreePath);
  const other = elsewhere || (!!t.codeBranch && t.codeBranch !== t.branch);
  const looks = t.status === 'open' && !t.merged && hasLead;
  const [compared, read] = [foldLine(t.unheard, model, looks), foldChange(t.unheard, model, looks)];
  const fold = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const at = fold.current;
    if (!going || !at) return;
    at.open = true;
    at.scrollIntoView({ block: 'start', behavior: 'instant' });
    at.querySelector('summary')!.focus({ preventScroll: true });
  }, [going]);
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
      <details ref={fold} className="t-facts">
        <summary>Where its code is, and what it used</summary>
        <dl>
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
      </details>
      {t.log.length > 0 && (
        <details className="t-facts">
          <summary>What the app did for it</summary>
          <ul>
            {t.log.slice(-12).map((l, i) => (
              <li key={i}>
                <time className="c-time">{clock(l.at)}</time>
                <span>{l.text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
