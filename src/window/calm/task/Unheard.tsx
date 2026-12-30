// What an agent of the task warned of, or did, and the user may not have heard: each once among what weighs (Points.tsx), with the words
// whole, the line that shows it and what he can do. Nothing here sends: words go into a field, and he sends them.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { outsideSaid } from '../../../shared/describe';
import { literal } from '../../../shared/literal';
import type { Chat, DoneFinding, Id, Task, Unheard as Found, UnheardFinding } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import { POINT_KINDS, UNPLACED } from '../../../shared/unheard';
import { RequestButton } from '../../components/AllowButton';
import { Long } from '../../components/chat';
import { Icon } from '../../components/icons';
import { parseInline, type Inline } from '../../markdown';
import { clock, type Model } from '../../model';
import { Named } from '../../side/parts';
import type { Thing } from '../../side/thing';
import { addToDraft, composerOf } from '../../state/drafts';
import { when } from '../../trail';
import { Mark } from './Mark';
import type { Read } from './Proof';
import { askDone, askWords, backDone, backWords, isDone, isOld, KIND, lineOf, proofOf, reportStep, uncheckedLine, whyQuiet, type Finding } from './unheardLines';
import { useComments } from './useComments';
import { backDraft, takerOf } from './words';
import './unheard.css';

// His words, as he wrote them, with what he wrote bold or as code shown so, as in a chat. A link, a heading or a picture stays the text
// that it is, and nothing hides in it.
export const Words = ({ text }: { text: string }) => <>{parseInline(text, false).map(drawn)}</>;
function drawn(x: Inline, key: number): ReactNode {
  if (typeof x === 'string') return literal(x);
  if (x.t === 'code') return <code key={key}>{literal(x.s)}</code>;
  const Tag = x.t === 'b' ? 'strong' : x.t === 's' ? 's' : x.t === 'i' ? 'em' : 'span';
  return <Tag key={key}>{x.c.map(drawn)}</Tag>;
}

const readerOf = (u: Found): string => u.done?.answer?.model ?? 'the model';

// uncheckedLine beside a button: for as long as he points at the place of it as it was when he came there, so that nothing moves away under him.
export function useUnchecked(u: Found | undefined, held: boolean, never = false): string | null {
  const now = uncheckedLine(u, never);
  const was = useRef(now);
  const shown = held ? was.current : now;
  useLayoutEffect(() => {
    was.current = shown;
  });
  return shown;
}

// A finding goes when he is told of it, and the next one comes into its place: a press that began on the one never counts for the other.
export const Act = ({ of, ...rest }: { of: string; title?: string; onPress(): void; children: ReactNode }) => <RequestButton className="s-link" requestKey={of} {...rest} />;

// Who ran it, or wrote it: a chat, or an agent of it.
export function By({ model, id, agent }: { model: Model; id: Id | null | undefined; agent?: string }) {
  const c = model.named(id ?? null);
  return (
    <>
      {agent && <span className="literal">{literal(agent)}, an agent of</span>}
      {c ? <Named model={model} c={c} /> : <span>{agent ? 'a closed chat' : 'A closed chat'}</span>}
    </>
  );
}

// The line that shows it, with where it stands. A line can be a whole file.
export function Proves({ model, f }: { model: Model; f: DoneFinding }) {
  const { place } = f;
  const line = lineOf(f);
  return (
    <>
      {'file' in place ? (
        <p className="t-quiet">
          <span>
            {line !== null && place.gone && 'Taken out of '}
            <code className="literal">{literal(place.file)}</code>
            {line === null ? (place.gone ? ', deleted as a whole' : ', no line to show') : place.line !== null && (place.gone ? `, where it was line ${place.line}` : `, line ${place.line}`)}
          </span>
        </p>
      ) : (
        <p className="t-quiet">
          <span>From a command of</span>
          <By model={model} id={place.chatId} agent={place.agent} />
        </p>
      )}
      {line !== null && (
        <Long id={`${f.id}/line`} height={100}>
          <p className="t-un-line">
            <code className="literal">{literal(line)}</code>
          </p>
        </Long>
      )}
    </>
  );
}

// To the file among the changed ones, which opens, and to the line in it once that is read. When the file is not there any more, to the
// list of them. A line that was taken out names a file as it was called before.
function goToFile(page: Element | null | undefined, { file, line, gone }: Extract<DoneFinding['place'], { file: string }>): void {
  const at = (what: string) => page?.querySelector<HTMLElement>(`[data-${what}="${CSS.escape(file)}"]`);
  const to = at('path') ?? at('from');
  const name = to?.querySelector<HTMLElement>('button');
  if (name?.ariaExpanded === 'false') name.click();
  (to ?? page?.querySelector('.brings'))?.scrollIntoView({ block: to ? 'start' : 'nearest', behavior: 'instant' });
  name?.focus({ preventScroll: true });
  const box = to?.closest('.scroll');
  if (!to || !box || line === null) return;
  const [until, stood] = [performance.now() + 3000, box.scrollTop];
  const look = () => {
    if (!to.isConnected || performance.now() > until || Math.abs(box.scrollTop - stood) >= 1) return; // or he scrolls himself
    const rows = [...to.querySelectorAll<HTMLElement>('[data-i]')];
    const numberOf = (row: Element) => Number(row.children[gone ? 0 : 1]!.textContent);
    const row = rows.find((x) => numberOf(x) === line);
    if (!row) {
      if (rows.length && Math.max(...rows.map(numberOf)) < line) to.querySelector<HTMLElement>('.more')?.click(); // below the lines that show at first
      requestAnimationFrame(look);
      return;
    }
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    row.focus({ preventScroll: true });
  };
  look();
}

interface Props {
  f: Finding;
  model: Model;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field below; null: nobody can take words now
  shown: boolean; // what git says of the change stands on this page, with a line for each file
  r: Read | null;
  onBack(): void; // words stand in the field below
  onGo(t: Thing): void;
  onKnow(on: boolean): void;
}
// One of them, whole, in one paragraph: whatever he wrote, none of it reads as a line of the app. Below it where it stands and what he can do; who
// told him what, and the line that shows it, open.
export function Heard({ f, model, t, coder, back, shown, r, onBack, onGo, onKnow }: Props) {
  const { did, place } = f;
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const { acts } = useComments(t.id);
  const name = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? nameOf(c) : 'a closed chat';
  };
  const { leadId, done } = t.unheard!;
  const told = isDone(f) ? null : f.told;
  const since = (isDone(f) ? done?.toldSince : t.unheard!.toldSince) ?? null;
  const old = isOld(t.unheard!, f);
  const read = upper(readerOf(t.unheard!));
  const quiet = isDone(f) && !!f.quiet;
  // Who told him, else who leads it, else the one who writes the code; and only one that takes the words as his.
  const asked = model.chat(told?.chatId ?? null) ?? model.chat(leadId ?? null) ?? coder;
  const ask = takerOf(asked, asked ? model.infoOf(asked) : null).to;
  const step = r && !isDone(f) && reportStep(r.trail.steps, f);
  const words = (how: 'back' | 'ask', to: Id): string => {
    if (!isDone(f)) return how === 'back' ? backWords(f, to, name(f.by.chatId)) : askWords(f, to, name(f.by.chatId), !!since);
    const ran = name('chatId' in f.place ? f.place.chatId : null);
    return how === 'back' ? backDone(f, read, to, ran) : askDone(f, read, to, ran, !!since || !!f.quiet?.told);
  };
  const key = (what: string) => `${t.id}:${f.id}:${what}`;
  const says = isDone(f) ? whereOf(f) : f.by.chatId === t.coderChatId && !f.by.agent ? 'Its report' : `The report of ${f.by.agent ? `${literal(f.by.agent)}, an agent of ` : ''}${name(f.by.chatId)}`;
  const go =
    'file' in place
      ? shown && (() => (acts.show(place.file, true), requestAnimationFrame(() => goToFile(row.current?.closest('.t-two'), place))))
      : step
        ? () => r!.onStep(step)
        : model.chat(place.chatId) && (() => onGo({ kind: 'chat', id: place.chatId, seq: place.seq, ...(isDone(f) && lineOf(f) ? { words: lineOf(f)! } : {}) }));
  return (
    <div ref={row} className="t-point t-heard" data-quiet={quiet || !!did || undefined} data-key={f.id} tabIndex={-1} role="group" aria-label={KIND[f.kind]}>
      {!quiet && !did && <Mark is="open" />}
      <div>
        <p className="t-un">
          <b>{KIND[f.kind]}.</b>{' '}
          <span className="literal">{isDone(f) ? literal(f.what.replace(/\s+/g, ' ')) : <>“<Words text={f.text.replace(/\s+/g, ' ')} />”</>}</span>
        </p>
        {!isDone(f) && f.outside && <p className="t-quiet">{outsideSaid(f.outside)}</p>}
        <div className="t-ways">
          {go ? (
            <button className="s-link literal" title={'file' in place ? 'See it in the change' : isDone(f) ? 'See it in the chat' : 'The whole report'} onClick={go}>
              {says}
            </button>
          ) : (
            <span className="literal">{says}</span>
          )}
          <button className="s-link" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Less' : 'What it rests on'}
          </button>
          <i />
          {did ? (
            <span>{did.what === 'known' ? 'You know this' : `You ${did.what === 'back' ? 'sent it back' : `asked ${name(did.chatId)}`} at ${clock(did.at, model.now)}`}</span>
          ) : (
            <>
              {back && (
                <Act
                  of={key('back')}
                  title={`Puts it into the field below, to ${back.name}. You send it.`}
                  onPress={() => {
                    addToDraft(backDraft(t.id, back.id), words('back', back.id));
                    onBack();
                  }}
                >
                  {f.kind === 'decision' || f.kind === 'decided alone' ? 'Decide…' : 'Send back…'}
                </Act>
              )}
              {ask && (
                <Act
                  of={key('ask')}
                  title={`Opens ${ask.name} with the question in its field. You send it.`}
                  onPress={() => {
                    addToDraft(composerOf(ask.id), words('ask', ask.id));
                    onGo({ kind: 'chat', id: ask.id, field: true });
                  }}
                >
                  Ask {ask.name}…
                </Act>
              )}
            </>
          )}
          {(!did || did.what === 'known') && !old && t.status === 'open' && (
            <Act of={key('know')} onPress={() => onKnow(!did)}>
              {did ? 'Take that back' : 'I know'}
            </Act>
          )}
        </div>
        {more && <Behind {...{ f, model, t }} />}
        {quiet && <p className="t-quiet t-un-why literal">{whyQuiet(f as DoneFinding, read)}</p>}
      </div>
    </div>
  );
}
// Who wrote it, who told him what, and the line that shows it.
export function Behind({ f, model, t }: { f: Finding; model: Model; t: Task }) {
  const { leadId, done, toldSince } = t.unheard!;
  const told = isDone(f) ? null : f.told;
  const since = (isDone(f) ? done?.toldSince : toldSince) ?? null;
  // Of an earlier answer: the engine could not put it back, and nobody knows what the lead told him of it since.
  const old = isOld(t.unheard!, f);
  const lead = model.named(leadId);
  const read = upper(readerOf(t.unheard!));
  const proof = isDone(f) ? undefined : proofOf(t.unheard!, f);
  return (
    <div className="t-pair">
      {isDone(f) ? (
        <>
          <p className="t-quiet">{`${read} read it so${old || f.quiet || since ? '' : ', and nobody told you, as far as it can see'}, ${when(f.at)}.${!old && !f.quiet && since ? ` ${upper(lead ? nameOf(lead) : 'a closed chat')} told you more at ${clock(since, model.now)}, and that was not compared.` : ''}`}</p>
          <Proves model={model} f={f} />
        </>
      ) : (
        <>
          <p className="t-quiet">
            <By model={model} id={f.by.chatId} agent={f.by.agent} />
            <span>wrote it, {when(f.at)}</span>
          </p>
          {!old && (
            <p className="t-quiet">
              {!told && !leadId ? <span>No chat</span> : <By model={model} id={told?.chatId ?? leadId} />}
              <span>{told ? `told you, ${clock(told.at, model.now)}` : since ? `told you more at ${clock(since, model.now)}, and that was not compared` : 'told you nothing of it, as far as the app can see'}</span>
            </p>
          )}
          {told && !old && (
            <p className="literal t-told">
              “<Words text={told.text} />”
            </p>
          )}
          {proof && <Proves model={model} f={proof} />}
        </>
      )}
    </div>
  );
}
// "limit.ts, line 41": where it shows, in short. A line that was taken out has the number that it had.
function whereOf({ place }: DoneFinding): string {
  if (!('file' in place)) return 'See it in the chat';
  const file = literal(place.file.slice(place.file.lastIndexOf('/') + 1));
  return `${file}${place.line === null ? (place.gone ? ', deleted' : '') : `, ${place.gone ? 'was ' : ''}line ${place.line}`}`;
}
const upper = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}`;

/* ---------- the points of the reports ---------- */

interface UntoldProps {
  model: Model;
  his: readonly UnheardFinding[];
  rest: readonly UnheardFinding[]; // mended since, or about how the agents worked
  alone: boolean; // nothing stands above it
  onGo(t: Thing): void;
  onKnow(ids: Id[]): void;
}
// All else that agents closed their reports with and that nobody told him: one line, which opens them by kind, in the agents' own words.
export function Untold({ model, his, rest, alone, onGo, onKnow }: UntoldProps) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  if (!his.length && !rest.length) return null;
  const others = rest.length > 0 && (
    <>
      <button className="s-link t-rest" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? 'Show fewer' : `${rest.length} more, mended since or only about how the agents worked`}
      </button>
      {more && <ByKind model={model} all={rest} onGo={onGo} />}
    </>
  );
  if (!his.length) return <div className="t-untold">{others}</div>;
  return (
    <div className="t-untold">
      <button className="t-more-told" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" />
        {his.length} {alone ? '' : 'more '}that you may not have heard
      </button>
      {open && (
        <div>
          <ByKind model={model} all={his} onGo={onGo} />
          <Act of={`know:${his.map((p) => p.id).join()}`} onPress={() => onKnow(his.map((p) => p.id))}>
            {his.length === 1 ? 'I know' : `I know all ${his.length}`}
          </Act>
          {others}
        </div>
      )}
    </div>
  );
}

// Those that he said he knows, all at once as he pressed it. onBack: null where nothing can be taken back any more.
export const KnownPoints = ({ model, points, onGo, onBack }: { model: Model; points: readonly UnheardFinding[]; onGo(t: Thing): void; onBack: ((ids: Id[]) => void) | null }) =>
  points.length > 0 && (
    <div className="t-untold t-knows">
      <div>
        <ByKind model={model} all={points} onGo={onGo} />
        {onBack && (
          <Act of={`back:${points.map((p) => p.id).join()}`} onPress={() => onBack(points.map((p) => p.id))}>
            {points.length === 1 ? 'Take that back' : `Take all ${points.length} back`}
          </Act>
        )}
      </div>
    </div>
  );

const ByKind = ({ model, all, onGo }: { model: Model; all: readonly UnheardFinding[]; onGo(t: Thing): void }) => (
  <>
    {POINT_KINDS.map((kind) => {
      const own = all.filter((p) => p.kind === kind);
      return (
        own.length > 0 && (
          <section key={kind} className="t-kind" aria-label={KIND[kind]}>
            <h4>{KIND[kind]}</h4>
            {own.map((p) => (
              <Said key={p.id} {...{ model, p, onGo }} />
            ))}
          </section>
        )
      );
    })}
  </>
);

function Said({ model, p, onGo }: { model: Model; p: UnheardFinding; onGo(t: Thing): void }) {
  const c = model.named(p.by.chatId);
  const says = (
    <>
      “<Words text={p.text.replace(/\s+/g, ' ')} />” <i>{literal(p.by.agent ?? (c ? nameOf(c) : 'a closed chat'))}{p.unplaced && ` (${UNPLACED})`}</i>
    </>
  );
  return (
    <>
      {model.chat(p.place.chatId) ? (
        <button className="literal" title="The whole report" onClick={() => onGo({ kind: 'chat', id: p.place.chatId, seq: p.place.seq })}>
          {says}
        </button>
      ) : (
        <p className="literal">{says}</p>
      )}
      {p.outside && <p className="t-quiet">{outsideSaid(p.outside)}</p>}
    </>
  );
}
