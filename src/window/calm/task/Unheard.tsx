// What an agent of the task warned of, or did, and the user may not have heard: a few lines in its end (End.tsx), beside Merge or Push,
// and the section that they lead to, with the words whole, the line that shows it and what he can do. Nothing here sends: words go into a
// field, and he sends them.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { outsideSaid } from '../../../shared/describe';
import { literal } from '../../../shared/literal';
import type { Chat, DoneFinding, Id, Task, Unheard as Found, UnheardFinding } from '../../../shared/protocol';
import { holdsQuote } from '../../../shared/quote';
import { nameOf } from '../../../shared/says';
import { RequestButton } from '../../components/AllowButton';
import { Long, type Run } from '../../components/chat';
import { parseInline, type Inline } from '../../markdown';
import { clock, type Model } from '../../model';
import { Named } from '../../side/parts';
import type { Thing } from '../../side/thing';
import { addToDraft, composerOf } from '../../state/drafts';
import { when } from '../../trail';
import { whenOf } from '../parts';
import { Mark } from './Mark';
import { useGoing, type Going } from './Meanwhile';
import type { Read } from './Proof';
import { askDone, askWords, backDone, backWords, isDone, isOld, KIND, knownOf, lineOf, moreLine, openOf, proofOf, quietOf, reportStep, rowsOf, smaller, uncheckedLine, underIt, whyQuiet, type Finding } from './unheardLines';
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
const MOST = 3; // beside the button: so many lines, and a way to the rest

// uncheckedLine, for as long as he points at the place of the button as it was when he came there: so nothing moves away under him.
export function useUnchecked(u: Found | undefined, held: boolean, never = false): string | null {
  const now = uncheckedLine(u, never);
  const was = useRef(now);
  const shown = held ? was.current : now;
  useLayoutEffect(() => {
    was.current = shown;
  });
  return shown;
}

// Two rows for each at most, and his words lighter than those of the app: whatever he wrote, none of it reads as a line of the app. What
// was done is a sentence of the model, and says so before it begins: the end of it can be cut.
// onWhy: opens the fold, where it stands what was not read, and why.
export function HeardLines({ t, held = false, never, onGo, onWhy }: { t: Task; held?: boolean; never?: boolean; onGo(finding: string): void; onWhy?(): void }) {
  const open = openOf(t.unheard);
  const rest = open.slice(MOST);
  const more = moreLine(t.unheard);
  const unchecked = useUnchecked(t.unheard, held, never);
  return (
    <>
      {open.slice(0, MOST).map((f) => (
        <button key={f.id} className="t-tests t-un" title={isDone(f) ? 'See it whole, and the line that shows it' : 'See it whole, and what you were told'} onClick={() => onGo(f.id)}>
          <Mark is="open" />
          <span>
            {isDone(f) ? (
              <>
                <b>{KIND[f.kind]}</b>, as {readerOf(t.unheard!)} read it: <span className="literal">{literal(f.what.replace(/\s+/g, ' '))}</span>
              </>
            ) : (
              <>
                <b>{KIND[f.kind]}:</b>{' '}
                <span className="literal">
                  “<Words text={f.text.replace(/\s+/g, ' ')} />”
                </span>
              </>
            )}
          </span>
        </button>
      ))}
      {rest.length > 0 && (
        <button className="s-link t-un-more" onClick={() => onGo(rest[0]!.id)}>
          and {rest.length} more
        </button>
      )}
      {(more || unchecked) && (
        <p className="t-quiet t-un-by">
          {more && unchecked ? `${more}. ` : more}
          {unchecked && (
            <button className="s-link" title="What was not read, and why" onClick={onWhy}>
              {unchecked}
            </button>
          )}
        </p>
      )}
    </>
  );
}

interface HeardProps {
  model: Model;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field below; null: nobody can take words now
  shown: boolean; // what git says of the change stands on this page, with a line for each file
  run: Run;
  r: Read | null;
  going: Going | null;
  above?: string; // what an agent wrote that stands whole in "What came out"
  onBack(): void; // words stand in the field below
  onGo(t: Thing): void;
}

export function Unheard({ model, t, coder, back, shown, run, r, going, above, onBack, onGo }: HeardProps) {
  const ref = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  const [small, setSmall] = useState(false);
  const known = knownOf(t.unheard);
  const quiet = quietOf(t.unheard);
  const opens = quiet.length < 2 || small; // one stands there by itself
  const rows = [...rowsOf(t.unheard), ...(opens ? quiet : [])];
  useGoing(ref, going);
  // The row that he pressed in goes, or moves: the keys go on with the next one, or with the head.
  const next = (id: Id) => {
    const after = rows[rows.findIndex((f) => f.id === id) + 1];
    ref.current?.querySelector<HTMLElement>(after ? `[data-key="${CSS.escape(after.id)}"]` : 'h3')?.focus({ preventScroll: true });
  };
  if (!rows.length && !quiet.length && !known.length && !t.unheard?.done?.answer?.unplaced) return null;
  const row = (f: Finding) => (
    <Row
      key={f.id}
      {...{ f, model, t, coder, back, shown, r, above, onBack, onGo }}
      onKnow={(on) => {
        next(f.id);
        void run({ type: 'unheard_known', taskId: t.id, finding: f.id, on }).catch(() => {});
      }}
    />
  );
  return (
    <section ref={ref} className="t-unheard">
      <div className="t-h">
        <h3 tabIndex={-1}>You may not have heard</h3>
      </div>
      {rowsOf(t.unheard).map(row)}
      {quiet.length > 1 && (
        <button className="s-link t-more" aria-expanded={small} onClick={() => setSmall(!small)}>
          {small ? 'Show fewer' : `${smaller(quiet.length)} that were done`}
        </button>
      )}
      {opens && quiet.map(row)}
      {known.length > 0 && (
        <button className="s-link t-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${known.length} that you know`}
        </button>
      )}
      {all && known.map(row)}
      <p className="t-quiet t-when">{underIt(t.unheard!, model, t.status === 'open')}</p>
    </section>
  );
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

export function Row({ f, model, t, coder, back, shown, r, above, onBack, onGo, onKnow }: Omit<HeardProps, 'run' | 'going'> & { f: Finding; onKnow(on: boolean): void }) {
  const { did, place } = f;
  const row = useRef<HTMLDivElement>(null);
  const { acts } = useComments(t.id);
  const name = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? nameOf(c) : 'a closed chat';
  };
  const { leadId, done } = t.unheard!;
  const told = isDone(f) ? null : f.told;
  const since = (isDone(f) ? done?.toldSince : t.unheard!.toldSince) ?? null;
  // Of an earlier answer: the engine could not put it back, and nobody knows what the lead told him of it since.
  const old = isOld(t.unheard!, f);
  const read = upper(readerOf(t.unheard!));
  const proof = isDone(f) ? undefined : proofOf(t.unheard!, f);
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
  const way = 'file' in place ? shown && { says: 'See it in the change', go: () => (acts.show(place.file, true), requestAnimationFrame(() => goToFile(row.current?.closest('.t-two'), place))) }
    : step ? { says: 'The whole report', go: () => r!.onStep(step) }
    : model.chat(place.chatId) && { says: isDone(f) ? 'See it in the chat' : 'The whole report', go: () => onGo({ kind: 'chat', id: place.chatId, seq: place.seq, ...(isDone(f) && lineOf(f) ? { words: lineOf(f)! } : {}) }) };
  return (
    <div ref={row} className="t-claim" data-quiet={(isDone(f) && !!f.quiet) || undefined} data-key={f.id} tabIndex={-1} role="group" aria-label={KIND[f.kind]}>
      <div className="c-row">
        <time className="c-time" dateTime={f.at} title={when(f.at)}>
          {whenOf(f.at)}
        </time>
        <div>
          <p>
            <b>{KIND[f.kind]}</b>
          </p>
          <div className="t-pair">
            {isDone(f) ? (
              <>
                <p className="literal">{literal(f.what)}</p>
                <p className="t-quiet">{`${read} read it so.${old || f.quiet ? '' : since ? ` ${upper(name(leadId))} told you more at ${clock(since, model.now)}, and that was not compared.` : ' Nobody told you, as far as it can see.'}`}</p>
                <Proves model={model} f={f} />
                {f.quiet && <p className="t-quiet t-un-why literal">{whyQuiet(f, read)}</p>}
              </>
            ) : (
              <>
                {above && holdsQuote(above, f.text) ? (
                  <p className="t-quiet">It stands above.</p>
                ) : (
                  <>
                    <p className="t-quiet">
                      <By model={model} id={f.by.chatId} agent={f.by.agent} />
                      <span>wrote</span>
                    </p>
                    <p className="literal">
                      “<Words text={f.text} />”
                    </p>
                  </>
                )}
                {f.outside && <p className="t-quiet">{outsideSaid(f.outside)}</p>}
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
          <div className="t-ways">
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
                    {f.kind === 'decision' ? 'Decide…' : 'Send back…'}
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
            {way && (
              <button className="s-link t-un-all" onClick={way.go}>
                {way.says}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
const upper = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}`;
