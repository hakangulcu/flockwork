// What nobody told him about a branch that a chat pushed without a task: the rows and words of a task's section "You may not have heard"
// (calm/task/Unheard.tsx), with the branch in the head and what he was told below. It stands also after the merge, and when the chat is
// closed. Nothing here sends anything and nothing asks a model: words go into a field, or into the clipboard, and he sends them.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { outsideSaid } from '../../shared/describe';
import { literal } from '../../shared/literal';
import type { BranchFinding, BranchLook, Chat, DoneFinding, Id, UnheardFinding } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { mayBeTold, UNPLACED } from '../../shared/unheard';
import { whenOf } from '../calm/parts';
import { Mark } from '../calm/task/Mark';
import { Act, By, KnownPoints, Proves, Untold, Words } from '../calm/task/Unheard';
import { askDone, askWords, isDone, KIND, lineOf, proofFor, smaller, underLook, whyQuiet } from '../calm/task/unheardLines';
import { takerOf } from '../calm/task/words';
import { Long } from '../components/chat';
import { clock, foundPlace, type Model } from '../model';
import { addToDraft, composerOf } from '../state/drafts';
import { lookOpened } from '../state/opened';
import { knownIn, looksOf, loudIn, NOT_HEARD, quietIn, untoldOf, workOf } from '../told';
import { when } from '../trail';
import { placeOf } from './around';
import { Body, Frame, Named, type SideProps } from './parts';
import { looksIn, type Thing } from './thing';
import '../calm/task/task.css';
import './told.css';

const things = (n: number) => `${n === 1 ? '1 thing' : `${n} things`} that you may not have heard`;
const capital = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;
const small = (all: readonly BranchFinding[]) => (all.every((f) => f.kind === 'open') ? `${all.length} that can still go wrong` : smaller(all.length));
// What is behind a line on its page, said in one.
const less = (l: BranchLook) => (untoldOf(l).his.length ? `${smaller(quietIn(l).length + untoldOf(l).his.length)} that you may not have heard` : small(quietIn(l)));

/* ---------- in the open chat ---------- */

const MOST = 3; // looks

// Under the head of the chat, until he said "I know" to all of it: the only place that still names it once he opened the page.
export function ToldLine({ s, c }: { s: SideProps; c: Chat }) {
  const own = looksOf(s.model).filter((l) => l.chatId === c.id);
  const loud = own.filter((l) => loudIn(l).length);
  const looks = loud.length ? loud : own.filter((l) => quietIn(l).length || untoldOf(l).his.length).slice(0, 1);
  if (!looks.length) return null;
  return looks.slice(0, MOST).map((l, i) => (
    <p key={l.id} className="s-words s-told">
      <button className="s-link" onClick={() => s.onGo({ kind: 'told', chatId: c.id, look: l.id })}>
        <Mark is="open" />
        {loud.length ? things(loudIn(l).length) : less(l)}
        {looks.length > 1 && <span className="literal">{literal(`, ${workOf(l, s.model.now)}`)}</span>}
      </button>
      {i === MOST - 1 && looks.length > MOST && <span>and {looks.length - MOST} more</span>}
    </p>
  ));
}

/* ---------- its page ---------- */

// Of several branches it shows what was found, one below the other; what he was told of one stands on the page of that one.
export function ToldSide({ s, thing }: { s: SideProps; thing: Extract<Thing, { kind: 'told' }> }) {
  const { model } = s;
  const looks = looksIn(thing).flatMap((id) => model.look(id) ?? []);
  const [l] = looks;
  if (!l) return null; // isThere (thing.ts) shuts it
  const c = model.named(l.chatId);
  const several = !!thing.with;
  const one = looks.every((x) => x.chatId === l.chatId); // else each says whose it is
  return (
    <Frame
      s={model.chat(l.chatId) ? s : { ...s, onMap: undefined }} // a closed chat has no place there
      thing={thing}
      name={NOT_HEARD}
      who={
        one && (
          <>
            {c ? <Named model={model} c={c} onGo={s.onGo} /> : <span className="c-who literal">{literal(l.chatName)}</span>}
            <span>{c ? placeOf(model, c) : [model.project(l.projectId)?.name, 'closed'].filter(Boolean).join(' · ')}</span>
          </>
        )
      }
      about={several ? <p className="s-words">{looks.some((x) => x.order) ? `In ${looks.length} pieces of work` : looks.length === 1 ? 'In 1 branch' : `In ${looks.length} branches`}</p> : <OfBranch l={l} model={model} named />}
    >
      <Body thing={thing}>
        {looks.map((x) => (
          <Look key={x.id} s={s} l={x}>
            {several && (
              <div className="t-h t-branch">
                <h3 className="literal">
                  <button className="s-link" title="Its own page, with what you were told" onClick={() => s.onGo({ kind: 'told', chatId: x.chatId, look: x.id })}>
                    {literal(one ? capital(workOf(x, model.now)) : `${nameIn(model, x)}, ${workOf(x, model.now)}`)}
                  </button>
                </h3>
                <OfBranch l={x} model={model} />
              </div>
            )}
          </Look>
        ))}
      </Body>
    </Frame>
  );
}

const nameIn = (model: Model, l: BranchLook): string => {
  const c = model.named(l.chatId);
  return c ? nameOf(c) : l.chatName;
};

const OfBranch = ({ l, model, named }: { l: BranchLook; model: Model; named?: boolean }) => (
  <p className="s-words">
    {named && <span className="literal">{literal(capital(workOf(l, model.now)))}</span>}
    {l.pull !== null && <span>pull request #{l.pull}</span>}
    <span>
      {l.order ? 'last report' : 'pushed'} {clock(l.pushedAt, model.now)}
    </span>
    {l.merged && <span>merged {clock(l.merged, model.now)}</span>}
  </p>
);

// What was found about one branch. children: its head, where it is one of several.
function Look({ s, l, children }: { s: SideProps; l: BranchLook; children?: ReactNode }) {
  const { model } = s;
  const name = nameIn(model, l);
  const [fold, setFold] = useState({ small: false, known: false });
  const box = useRef<HTMLElement>(null);
  useEffect(() => lookOpened(l.id), [l.id]);
  const [loud, quiet, known, untold] = [loudIn(l), quietIn(l), knownIn(l), untoldOf(l)];
  const knows = known.length + untold.known.length;
  const know = (finding: Id | Id[], on: boolean) => void s.run({ type: 'branch_look_known', look: l.id, finding, on }).catch(() => {});
  const head = () => {
    const to = box.current?.closest('.c-side')?.querySelector<HTMLElement>('h2');
    if (to) (to.tabIndex = -1), to.focus({ preventScroll: true });
  };
  // The row that he pressed in goes: the keys go on with the next one, or with the name of the page.
  const next = (id: Id) => {
    const page = box.current?.closest('.c-side');
    const rows = [...(page?.querySelectorAll<HTMLElement>('[data-key]') ?? [])];
    const to = rows[rows.findIndex((x) => x.dataset.key === id) + 1] ?? page?.querySelector<HTMLElement>('h2');
    if (to) (to.tabIndex = -1), to.focus({ preventScroll: true });
  };
  const row = (f: BranchFinding) => (
    <Row
      key={f.id}
      {...{ s, f, l, name }}
      onKnow={(on) => {
        next(`${l.id} ${f.id}`);
        know(f.id, on);
      }}
    />
  );
  const more = (which: keyof typeof fold, says: string) => (
    <button className="s-link t-more" aria-expanded={fold[which]} onClick={() => setFold({ ...fold, [which]: !fold[which] })}>
      {fold[which] ? 'Show fewer' : says}
    </button>
  );
  return (
    <section ref={box} className="t-unheard t-told-page">
      {children}
      {loud.map(row)}
      <Untold {...{ model, his: untold.his, rest: untold.rest }} alone={!loud.length} onGo={s.onGo} onKnow={(ids) => (head(), know(ids, true))} />
      {quiet.length > 0 && more('small', small(quiet))}
      {fold.small && quiet.map(row)}
      {knows > 0 && more('known', `${knows} that you know`)}
      {fold.known && known.map(row)}
      {fold.known && <KnownPoints {...{ model, points: untold.known }} onGo={s.onGo} onBack={(ids) => know(ids, false)} />}
      {!children && l.told.length > 0 && (
        <div className="t-told-you">
          <div className="t-h">
            <h3>What you were told</h3>
          </div>
          {l.told.map((x) => (
            <div key={`${x.place.chatId} ${x.place.seq}`} className="c-row">
              <time className="c-time" dateTime={x.at} title={when(x.at)}>
                {whenOf(x.at)}
              </time>
              <Long id={`${l.id}/${x.place.seq}`} height={100}>
                <p className="literal">
                  “<Words text={x.text} />”
                </p>
              </Long>
            </div>
          ))}
        </div>
      )}
      <p className="t-quiet t-when">{underLook(l, literal(name), model)}</p>
    </section>
  );
}

// The question for the chat that led the work. It marks what it quotes, as in a task.
export function questionOf(model: Model, l: BranchLook, f: BranchFinding): string {
  const by = (id: Id) => nameOf(model.named(id) ?? ({ name: id === l.chatId ? l.chatName : 'a closed chat' } as Chat));
  const words = isDone(f) ? askDone(f, l.model, l.chatId, 'chatId' in f.place ? by(f.place.chatId) : '', !!f.quiet?.told, f.warned && by(f.warned.by.chatId)) : askWords(f, l.chatId, by(f.by.chatId), !!f.told || !!f.quiet?.told || mayBeTold(l, f));
  if (!l.merged) return words;
  const asks = words.lastIndexOf('Is it '); // the last sentence of it
  return `${words.slice(0, asks)}The branch is merged already. ${words.slice(asks)}`;
}

function Row({ s, f, l, name, onKnow }: { s: SideProps; f: BranchFinding; l: BranchLook; name: string; onKnow(on: boolean): void }) {
  const { model } = s;
  const c = model.chat(l.chatId);
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('');
  // The app writes into no chat that runs outside it, and into none that is closed.
  const copies = !c || !!c.found || c.openElsewhere || !!c.closedAt;
  const ask = copies ? null : takerOf(c, model.infoOf(c)).to;
  const warned = isDone(f) ? f.warned : undefined;
  const kind = `${KIND[f.kind]}${warned?.kind === 'decision' ? ` · ${KIND.decision}` : ''}`; // that he has to decide matters most to him
  const { place } = f;
  const from = 'chatId' in place ? model.chat(place.chatId) : undefined;
  const report = isDone(f) ? warned : f;
  const words = isDone(f) ? lineOf(f) : null;
  const key = (what: string) => `${l.id}:${f.id}:${what}`;
  const copy = () =>
    void navigator.clipboard.writeText(questionOf(model, l, f)).then(
      () => setCopied('yes'),
      () => setCopied('no'),
    );
  return (
    <div className="t-claim" data-quiet={!f.loud || undefined} data-key={`${l.id} ${f.id}`} tabIndex={-1} role="group" aria-label={kind}>
      <div className="c-row">
        <time className="c-time" dateTime={f.at} title={when(f.at)}>
          {whenOf(f.at)}
        </time>
        <div>
          <p>
            <b>{kind}</b>
          </p>
          <div className="t-pair">{isDone(f) ? <Done {...{ model, f, l, name }} /> : <Reported {...{ model, f, l }} />}</div>
          <div className="t-ways">
            {f.did && <span>You know this</span>}
            {!f.did && ask && (
              <Act
                of={key('ask')}
                title={`Opens ${ask.name} with the question in its field. You send it.`}
                onPress={() => {
                  addToDraft(composerOf(ask.id), questionOf(model, l, f));
                  s.onGo({ kind: 'chat', id: ask.id, field: true });
                }}
              >
                Ask {ask.name}…
              </Act>
            )}
            {!f.did && copies && copied !== 'yes' && (
              <Act of={key('copy')} title={`A question to ${name} with these words. You paste it and send it.`} onPress={copy}>
                Copy a question
              </Act>
            )}
            {!f.did && copied && <span role="status">{copied === 'no' ? 'It could not be copied.' : c?.found || c?.openElsewhere ? `Copied. Paste it in ${foundPlace(c)}.` : 'Copied.'}</span>}
            <Act of={key('know')} onPress={() => onKnow(!f.did)}>
              {f.did ? 'Take that back' : 'I know'}
            </Act>
            <span className="t-un-all">
              {isDone(f) && from && 'chatId' in place && (
                <button className="s-link" onClick={() => s.onGo({ kind: 'chat', id: place.chatId, seq: place.seq, ...(words ? { words } : {}) })}>
                  See it in the chat
                </button>
              )}
              {report && model.chat(report.place.chatId) && (
                <button className="s-link" onClick={() => s.onGo({ kind: 'chat', id: report.place.chatId, seq: report.place.seq })}>
                  The whole report
                </button>
              )}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// What was done, in a sentence of the model: whose it is, where it read it, and the line that shows it.
function Done({ model, f, l, name }: { model: Model; f: DoneFinding & BranchFinding; l: BranchLook; name: string }) {
  const { place } = f;
  const line = lineOf(f);
  return (
    <>
      <p className="literal">{literal(f.what)}</p>
      <p className="t-quiet">
        <span>
          {l.model} read it in {'file' in place ? <InFile place={place} whole={line === null} /> : <>a command of {place.chatId === l.chatId ? <span className="literal">{literal(place.agent ?? name)}</span> : <By model={model} id={place.chatId} agent={place.agent} />}</>}{f.unplaced && ` (${UNPLACED})`}.
          {f.quiet ? '' : ' Nobody told you, as far as it can see.'}
        </span>
      </p>
      {line !== null && (
        <Long id={`${f.id}/line`} height={100}>
          <p className="t-un-line">
            <code className="literal">{literal(line)}</code>
          </p>
        </Long>
      )}
      {f.quiet && <p className="t-quiet t-un-why literal">{whyQuiet(f, l.model)}</p>}
      {f.warned && <Wrote model={model} f={f.warned} l={l} />}
      {f.warned?.told && <WasTold model={model} told={f.warned.told} />}
    </>
  );
}

// whole: the file went as a whole, or has no line to show.
function InFile({ place, whole }: { place: Extract<DoneFinding['place'], { file: string }>; whole: boolean }) {
  const file = <code className="literal">{literal(place.file)}</code>;
  if (whole) return <>{file}{place.gone ? ', which was deleted as a whole' : ''}</>;
  if (place.gone) return <>what was taken out of {file}{place.line !== null && `, where it was line ${place.line}`}</>;
  return <>{file}{place.line !== null && `, line ${place.line}`}</>;
}

// What an agent wrote, in his own words.
function Wrote({ model, f, l }: { model: Model; f: UnheardFinding; l: BranchLook }) {
  return (
    <>
      <p className="t-quiet">
        {f.by.chatId === l.chatId && (f.by.agent || !model.named(l.chatId)) ? (
          <span className="literal">{literal(f.by.agent ?? l.chatName)} wrote</span>
        ) : (
          <>
            <By model={model} id={f.by.chatId} agent={f.by.agent} />
            <span>wrote</span>
          </>
        )}
        {f.unplaced && <span> ({UNPLACED})</span>}
      </p>
      <p className="literal">
        “<Words text={f.text} />”
      </p>
      {f.outside && <p className="t-quiet">{outsideSaid(f.outside)}</p>}
    </>
  );
}

// What he was told that promises more.
const WasTold = ({ model, told }: { model: Model; told: NonNullable<UnheardFinding['told']> }) => (
  <>
    <p className="t-quiet">
      <span>You were told, {clock(told.at, model.now)}</span>
    </p>
    <p className="literal t-told">
      “<Words text={told.text} />”
    </p>
  </>
);

function Reported({ model, f, l }: { model: Model; f: Exclude<BranchFinding, DoneFinding>; l: BranchLook }) {
  const proof = proofFor(l, f);
  return (
    <>
      <Wrote model={model} f={f} l={l} />
      {f.told ? (
        <WasTold model={model} told={f.told} />
      ) : (
        !f.quiet && !mayBeTold(l, f) && (
          <p className="t-quiet">
            <span>Nobody told you, as far as the app can see</span>
          </p>
        )
      )}
      {f.quiet && <p className="t-quiet t-un-why literal">{whyQuiet(f, l.model)}</p>}
      {proof && <Proves model={model} f={proof} />}
    </>
  );
}
