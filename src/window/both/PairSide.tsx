// Two tasks that build two answers to one question, as one place with three faces: each one is the page of its task, and here both
// stand side by side. Four rows go through both columns, so that the same thing stands at the same height. Nothing here says which
// one is better. In the foot he keeps one: what that closes stands there before the press.
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { FinishResult, Id, Task, TaskPair, Trail } from '../../shared/protocol';
import { limitSays } from '../accountWords';
import { clockOf, lasted } from '../calm/parts';
import { Mark } from '../calm/task/Mark';
import type { Going } from '../calm/task/Meanwhile';
import { useDetail } from '../calm/task/Proof';
import { useComments } from '../calm/task/useComments';
import { openOf } from '../calm/task/unheardLines';
import { testsOf } from '../calm/task/words';
import { RequestButton } from '../components/AllowButton';
import { Markdown } from '../components/Markdown';
import { useTrail } from '../components/Trail';
import { useOpenTrail } from '../components/TrailButton';
import { Long } from '../components/chat';
import { Button, IconButton } from '../components/parts';
import { mergeAsk, needCards } from '../home';
import { endsAsking } from '../../shared/says';
import { literal } from '../literal';
import { saysOf } from '../map/scene';
import type { Model } from '../model';
import { Body, Frame, Named, type SideProps } from '../side/parts';
import type { Thing } from '../side/thing';
import { useMerges } from '../state/merges';
import { switchesOn } from '../switches/on';
import { took } from '../trail';
import { BothDoing, inSight, type Keeps } from './acts';
import { called, closes, closing, NO_RUN, otherOf, pairThing, refusal, saidSince, sinceThen, standsOf, stoppedToo, warned, whoBuilds, type Stands } from './words';
import './both.css';

type Half = Task & { pair: TaskPair };
type Two = readonly [Half, Half];
export type Face = 'one' | 'two' | 'both';
const FACES: readonly Face[] = ['one', 'two', 'both'];

/* ---------- its head: the same in all three faces, so that only the line below the words moves ---------- */

const last = new Map<Id, 'one' | 'two'>(); // the one that he saw last, by the first task
let byKeys = false; // he went to this face with the keys, and they stay on it

export const pairHead = (s: SideProps, two: Two, face: Face) => {
  const [one] = two;
  const question = literal(one.pair.question);
  return {
    name: literal(one.name),
    who: <span className="t-kind">{`Two branches in ${s.model.project(one.projectId)?.name ?? 'a removed project'}, since ${clockOf(one.pair.since)}`}</span>,
    about: (
      <p className="b-asked" title={question}>
        {question}
      </p>
    ),
    below: <Faces s={s} two={two} face={face} />,
  };
};

function Faces({ s, two, face }: { s: SideProps; two: Two; face: Face }) {
  const [one, other] = two;
  const box = useRef<HTMLDivElement>(null);
  const go = (to: Face, keys = false) => {
    if (to === face) return;
    byKeys = keys;
    s.onTurn(to === 'both' ? pairThing(one) : { kind: 'task', id: (to === 'one' ? one : other).id });
  };
  useLayoutEffect(() => {
    if (byKeys) box.current!.querySelector<HTMLElement>('[aria-selected=true]')?.focus({ preventScroll: true });
    byKeys = false;
    if (face !== 'both') last.set(one.id, face);
  }, [face, one.id]);
  const flip = useRef(() => {});
  flip.current = () => go(face === 'one' ? 'two' : face === 'two' ? 'one' : (last.get(one.id) ?? 'one'));
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 't' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector('dialog[open]') || box.current?.closest('[inert]')) return;
      e.preventDefault();
      e.stopPropagation();
      flip.current();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = by && !e.metaKey && !e.altKey && !e.ctrlKey && FACES[FACES.indexOf(face) + by];
    if (!to) return;
    e.preventDefault();
    go(to, true);
  };
  const label: Record<Face, string> = { one: called(one.pair.here), two: called(other.pair.here), both: 'Side by side' };
  return (
    <div className="s-faces b-faces" role="tablist" aria-label="Which of the two" ref={box} onKeyDown={onKeyDown}>
      {FACES.map((f) => (
        <button key={f} type="button" role="tab" aria-selected={f === face} tabIndex={f === face ? 0 : -1} title={f === face || f === 'both' ? label[f] : `${label[f]} (⌘T)`} onClick={() => go(f)}>
          {f !== 'both' && <Dot model={s.model} t={f === 'one' ? one : other} />}
          <span>{label[f]}</span>
        </button>
      ))}
    </div>
  );
}
// Which of the two needs him, or is at work, also while he looks at the other one.
const DOTS: Partial<Record<Stands, { is: string; says: string }>> = { asks: { is: 'asks', says: 'asks you' }, failed: { is: 'failed', says: 'failed' }, works: { is: 'works', says: 'at work' } };
function Dot({ model, t }: { model: Model; t: Half }) {
  const dot = !model.offline && DOTS[standsOf(model.chat(whoBuilds(t)))];
  return dot ? <i data-is={dot.is} role="img" aria-label={dot.says} /> : null;
}

/* ---------- keep one ---------- */

interface Keeping {
  busy: Id | null; // the one that he keeps, while the other one is closed
  refused: { id: Id; result: FinishResult } | null;
  keep(id: Id, how?: Keeps): void;
  cancel(): void;
  foot: RefObject<HTMLDivElement | null>; // where he pressed, and where it says why nothing was closed
}
function useKeep(): Keeping {
  const does = useContext(BothDoing);
  const [busy, setBusy] = useState<Id | null>(null);
  const [refused, setRefused] = useState<Keeping['refused']>(null);
  const foot = useRef<HTMLDivElement>(null);
  const keep = (id: Id, how: Keeps = {}) => {
    if (busy) return;
    setBusy(id);
    void does
      .keep(id, how, () => inSight(foot.current))
      .then((result) => result && setRefused(result.blockers.length ? { id, result } : null))
      .finally(() => setBusy(null));
  };
  return { busy, refused, keep, cancel: () => setRefused(null), foot };
}

// The buttons stand at the left: Merge comes at the right afterwards, never under the pointer.
function Keep({ s, t, other, keeping, onOver }: { s: SideProps; t: Half; other: Half; keeping: Keeping; onOver?(id: Id | null): void }) {
  const { model } = s;
  const its = otherOf(model, other);
  const words = closes(its);
  const { busy, keep } = keeping;
  return (
    <>
      <span className="b-keep" onPointerEnter={() => onOver?.(t.id)} onPointerLeave={() => onOver?.(null)} onFocus={() => onOver?.(t.id)} onBlur={() => onOver?.(null)}>
        <RequestButton requestKey={`keep:${t.id}:${words}:${[t, other].flatMap((x) => openOf(x.unheard)).map((f) => f.id)}`} label={`Keep ${called(t.pair.here)}`} disabled={!!busy || model.offline} onPress={() => keep(t.id)}>
          Keep this one
        </RequestButton>
      </span>
      <SeeRunning s={s} t={t} />
      <p className="t-quiet literal" role="status">
        {busy === t.id ? closing(its.name) : words}
      </p>
    </>
  );
}

// Of one that rests, with all that it changed since the question on its branch: else he would see the product without this answer.
function SeeRunning({ s: { model, conn }, t }: { s: SideProps; t: Half }) {
  const { see } = useContext(BothDoing);
  const project = model.project(t.projectId);
  const may = !!project?.trusted && !!t.pair.changed?.files.length && switchesOn(model, t.projectId) && t.baseBranch === project.baseBranch && standsOf(model.chat(whoBuilds(t))) === 'rests';
  const asks = useMemo(() => (may ? mergeAsk(model, t) : []), [may, model, t]);
  const merges = useMerges(conn, asks, may && !model.offline, '');
  if (!asks.some((a) => ['ready', 'pushed'].includes(merges.get(a.key)?.step ?? ''))) return null;
  return (
    <button type="button" className="s-link b-see" title="On the page of Switches" onClick={() => see(t.id)}>
      See it running
    </button>
  );
}

// The other one holds something that would be lost, or cannot go now. Nothing was closed.
function Refused({ foot, model, two, keeping }: { foot?: Keeping['foot']; model: Model; two: Two; keeping: Keeping & { refused: NonNullable<Keeping['refused']> } }) {
  const { refused: { id, result }, busy, keep, cancel } = keeping;
  const t = two.find((x) => x.id === id)!;
  const its = otherOf(model, two.find((x) => x.id !== id)!);
  const name = called(t.pair.here);
  const says = refusal({ name }, its, result.blockers);
  const words = useRef<HTMLDivElement>(null);
  useEffect(() => words.current?.focus({ preventScroll: true }), []);
  const key = `keep:${id}:${result.checkedAt}`;
  return (
    <section className="t-end b-refused" data-waits ref={foot}>
      <div className="t-where literal" tabIndex={-1} ref={words} role="status">
        <p className="t-name">{says.title}</p>
        {result.blockers.map((b, i) => (
          <div key={i}>
            <p>
              {literal(b.text.replace(/^the /, 'The '))}
              {b.items.length ? ':' : '.'}
            </p>
            {b.items.length > 0 && (
              <ul>
                {b.items.map((x) => (
                  <li key={x}>
                    <code>{literal(x)}</code>
                  </li>
                ))}
              </ul>
            )}
            <p className="t-quiet">{literal(b.fix)}</p>
          </div>
        ))}
        {stoppedToo(result) && <p>{stoppedToo(result)}</p>}
        <p className="t-quiet">{busy ? closing(its.name) : says.says}</p>
      </div>
      <div className="t-do">
        <RequestButton requestKey={`${key}:cancel`} disabled={!!busy} onPress={cancel}>
          Cancel
        </RequestButton>
        <RequestButton requestKey={`${key}:again`} disabled={!!busy} onPress={() => keep(id)}>
          Check again
        </RequestButton>
        {result.ignored.length > 0 && (
          <RequestButton requestKey={`${key}:delete`} kind="danger" disabled={!!busy} onPress={() => keep(id, { deleteIgnored: { entries: result.ignored, listedAt: result.checkedAt } })}>
            {says.deletes}
          </RequestButton>
        )}
        <RequestButton requestKey={`${key}:anyway:${says.says}`} disabled={!!busy} onPress={() => keep(id, { anyway: true })}>
          {says.anyway}
        </RequestButton>
      </div>
    </section>
  );
}

// In the foot of one of the two, where Merge and Finish stand for any other task.
export function KeepFoot({ s, two, t, onHeard }: { s: SideProps; two: Two; t: Task; onHeard(to: Going): void }) {
  const keeping = useKeep();
  const [mine, other] = two[0].id === t.id ? two : [two[1], two[0]];
  if (keeping.refused) return <Refused key={keeping.refused.result.checkedAt} foot={keeping.foot} model={s.model} two={two} keeping={{ ...keeping, refused: keeping.refused }} />;
  return (
    <section className="t-end b-keepfoot" ref={keeping.foot}>
      <Warned s={s} two={two} here={t.id} onHeard={onHeard} />
      <Keep s={s} t={mine} other={other} keeping={keeping} />
    </section>
  );
}

// What an agent warned of in one of the two stands on the page of that one. Who keeps the other one has to know of it too.
let toHeard: { id: Id; to: Going } | null = null;
export function takeHeard(id: Id): Going | null {
  const to = toHeard?.id === id ? toHeard.to : null;
  toHeard = null;
  return to;
}
function Warned({ s, two, here, onHeard }: { s: SideProps; two: Two; here?: Id; onHeard?(to: Going): void }) {
  return two.map((t) => {
    const found = openOf(t.unheard);
    if (!found.length) return null;
    const go = () => {
      const to = { key: found[0]!.id };
      if (t.id === here) return onHeard!(to);
      toHeard = { id: t.id, to };
      s.onTurn({ kind: 'task', id: t.id });
    };
    return (
      <button key={t.id} type="button" className="t-tests t-un b-warned" title="See it whole, and what you were told" onClick={go}>
        <Mark is="open" />
        <span className="literal">{warned(called(t.pair.here), found, t.pair.since)}</span>
      </button>
    );
  });
}

/* ---------- side by side ---------- */

export function PairSide({ s, thing, two }: { s: SideProps; thing: Thing; two: Two }) {
  const { model, conn } = s;
  const [a, b] = two;
  const [ofA, ofB] = [useMemo(() => ({ taskId: a.id }), [a.id]), useMemo(() => ({ taskId: b.id }), [b.id])];
  const trails = [useTrail(conn, ofA), useTrail(conn, ofB)];
  const keeping = useKeep();
  const [over, setOver] = useState<Id | null>(null); // he points at the one that he would keep
  const cells = (draw: (t: Half, no: 0 | 1) => ReactNode) =>
    two.map((t, no) => (
      <div key={t.id} className="b-cell" data-goes={(over && over !== t.id && !keeping.refused) || undefined} role="group" aria-label={called(t.pair.here)}>
        {draw(t, no as 0 | 1)}
      </div>
    ));
  const counted = two.every((t) => t.pair.changed);
  return (
    <Frame
      s={s}
      thing={thing}
      {...pairHead(s, two, 'both')}
      ways={<IconButton icon="full" aria-pressed={s.whole} label={s.whole ? 'Beside the page' : 'Whole window'} title={s.whole ? 'Beside the page (Esc)' : 'Whole window'} onClick={() => s.onWhole(!s.whole)} />}
    >
      <Body thing={thing}>
        <div className="b-two">
          {cells((t) => <Head s={s} t={t} />)}
          <h3>What came out</h3>
          {cells((t, no) => <Came s={s} t={t} trail={trails[no]!.trail} />)}
          <h3>Checked</h3>
          {cells((t, no) => <Checked model={model} t={t} {...trails[no]!} />)}
          <h3>{counted ? 'Changed since the question' : 'Changed'}</h3>
          {cells((t, no) => <Changed s={s} t={t} trail={trails[no]!.trail} counted={counted} />)}
        </div>
      </Body>
      <div className="t-foot b-foot" ref={keeping.foot}>
        {keeping.refused ? (
          <div className="t-ends">
            <Refused key={keeping.refused.result.checkedAt} model={model} two={two} keeping={{ ...keeping, refused: keeping.refused }} />
          </div>
        ) : (
          <div className="b-two">
            <Warned s={s} two={two} />
            {cells((t, no) => <Keep s={s} t={t} other={two[1 - no]!} keeping={keeping} onOver={setOver} />)}
          </div>
        )}
      </div>
    </Frame>
  );
}

function Head({ s, t }: { s: SideProps; t: Half }) {
  const { model } = s;
  const c = model.chat(whoBuilds(t));
  const is = standsOf(c);
  const from = Date.parse(t.pair.since);
  const end = Math.max(from, Date.parse((is === 'failed' && c?.words?.failed?.at) || c?.lastTurnAt || t.pair.since));
  const long = end - from;
  const after = long < 1000 ? '' : `, after ${long < 60_000 ? took(long) : lasted(long)}`;
  const says = model.offline || !c ? 'Not known' : { asks: 'Asks you', failed: `Failed ${clockOf(end)}`, works: `At work${model.now - from < 60_000 ? '' : ` for ${lasted(model.now - from)}`}`, rests: endsAsking(c) ? `Ended with a question, ${clockOf(end)}` : `Finished ${clockOf(end)}${after}`, limit: c ? limitSays(model, c) : '', stopped: '' }[is] || saysOf(model, c);
  const name = called(t.pair.here);
  return (
    <>
      <h4 title={[name, t.pair.about.here && literal(t.pair.about.here)].filter(Boolean).join('\n')}>{name}</h4>
      <p className="b-state" data-is={model.offline ? undefined : is}>
        {says}
      </p>
      {c && (
        <p className="b-by">
          <Named model={model} c={c} onGo={s.onGo} />
        </p>
      )}
    </>
  );
}

// Always from the one who writes the code, on both sides: a lead speaks only for the first.
function Came({ s, t, trail }: { s: SideProps; t: Half; trail: Trail | null }) {
  const { model } = s;
  const c = model.chat(whoBuilds(t));
  const is = standsOf(c);
  const of = useMemo(() => ({ taskId: t.id }), [t.id]);
  const step = is === 'rests' ? trail?.steps.findLast((x) => (x.kind === 'order' || x.kind === 'ask') && x.chatId === whoBuilds(t) && ['done', 'failed', 'stopped'].includes(x.state)) : undefined;
  const { got } = useDetail(s.conn, of, trail, step?.id);
  if (!c) return <p className="t-quiet">{whoBuilds(t) ? 'Its chat is gone.' : 'No chat writes its code now.'}</p>;
  const said = saidSince(c, t.pair.since);
  if (is === 'failed')
    return (
      <>
        <p className="b-bad literal">{literal(c.words?.failed?.text ?? saysOf(model, c))}</p>
        {said && <p className="b-now literal">Before that: {said}</p>}
      </>
    );
  if (is === 'asks')
    return (
      <>
        <p className="b-q literal">{literal(needCards(model, [c])[0]?.text ?? saysOf(model, c))}</p>
        <Button className="b-answer" onClick={() => s.onGo({ kind: 'chat', id: c.id })}>
          Answer it
        </Button>
      </>
    );
  if (is !== 'rests')
    return (
      <>
        <p className="t-quiet">{said ? 'Nothing yet. Its last words:' : 'Nothing yet.'}</p>
        {said && <p className="b-now literal">{said}</p>}
      </>
    );
  const text = got?.answer || said;
  return text ? (
    <Long id={`${t.id}/both`} height={264}>
      <Markdown text={text} />
    </Long>
  ) : (
    <p className="t-quiet">{trail && (!step || got) ? 'It ended without a word.' : 'Reading…'}</p>
  );
}

function Checked({ model, t, trail, error }: { model: Model; t: Half; trail: Trail | null; error: string }) {
  const open = useOpenTrail();
  if (standsOf(model.chat(whoBuilds(t))) === 'works') return <p className="t-quiet">It is still at work.</p>;
  if (!trail) return <p className="t-quiet literal">{error ? `The app could not read what happened: ${literal(error)}` : 'Reading what happened…'}</p>;
  const all = sinceThen(trail.summary, t.pair.since);
  const summary = error || model.offline ? { ...all, partial: true as const } : all; // it may have gone on since
  if (!summary.checks.length && !summary.partial) return <p className="t-quiet">{NO_RUN}</p>;
  const { text, is, step } = testsOf(summary);
  return (
    <button className="t-tests" data-is={is} disabled={!step} title={step ? 'See the step' : undefined} onClick={() => step && open({ taskId: t.id }, step)}>
      <Mark is={is} />
      <span className="literal">{literal(text)}</span>
    </button>
  );
}

const FEW = 5;
// In the order of git. What it changed since the question, or, while git has not counted that of both, all that the task says it changed.
function Changed({ s, t, trail, counted }: { s: SideProps; t: Half; trail: Trail | null; counted: boolean }) {
  const [all, setAll] = useState(false);
  const { acts } = useComments(t.id);
  const { changed } = t.pair;
  if (!counted && !trail) return <p className="t-quiet">Reading what it changed…</p>;
  const files = counted ? changed!.files : trail!.summary.files.filter((f) => !f.away);
  const more = (counted && changed!.more) || 0;
  const n = files.length + more;
  const sum = (of: 'added' | 'removed') => files.reduce((x, f) => x + f[of], 0);
  return (
    <>
      <p className="b-sum">
        <b>{n ? `${n.toLocaleString('en')} ${n === 1 ? 'file' : 'files'}` : 'No file'}</b> {n > 0 && !more && <Lines added={sum('added')} removed={sum('removed')} />}
      </p>
      {(all ? files : files.slice(0, FEW)).map((f) => (
        <button
          key={f.path}
          className="b-file"
          title={literal(f.path)}
          onClick={() => {
            acts.show(f.path, true);
            s.onTurn({ kind: 'task', id: t.id });
          }}
        >
          <span className="literal">{literal(f.path.split('/').slice(-2).join('/'))}</span>
          <Lines {...f} />
        </button>
      ))}
      {files.length > FEW && (
        <button className="s-link t-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${files.length - FEW} more`}
        </button>
      )}
      {more > 0 && (all || files.length <= FEW) && <p className="t-quiet">{`And ${more.toLocaleString('en')} more, too many to list here.`}</p>}
      {!counted && <p className="t-quiet">With what was there before the question.</p>}
    </>
  );
}
const Lines = ({ added, removed }: { added: number; removed: number }) => (
  <small className="b-lines">
    +{added} −{removed}
  </small>
);
