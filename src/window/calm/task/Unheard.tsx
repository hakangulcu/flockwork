// What an agent of the task warned of and the user may not have heard: a line or two in its end (End.tsx), beside Merge or Push, and
// the section that they lead to, with the words whole and what he can do. Nothing here sends: words go into a field, and he sends them.
import { useRef, useState, type ReactNode } from 'react';
import { outsideSaid } from '../../../shared/describe';
import { literal } from '../../../shared/literal';
import type { Chat, Id, Task, UnheardFinding } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import { RequestButton } from '../../components/AllowButton';
import type { Run } from '../../components/chat';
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
import { askWords, backWords, footLine, KIND, knownOf, openOf, reportStep, rowsOf, underIt } from './unheardLines';
import { backDraft, takerOf } from './words';
import './unheard.css';

// His words, as he wrote them, with what he wrote bold or as code shown so, as in a chat. A link, a heading or a picture stays the text
// that it is, and nothing hides in it.
const Words = ({ text }: { text: string }) => <>{parseInline(text, false).map(drawn)}</>;
function drawn(x: Inline, key: number): ReactNode {
  if (typeof x === 'string') return literal(x);
  if (x.t === 'code') return <code key={key}>{literal(x.s)}</code>;
  const Tag = x.t === 'b' ? 'strong' : x.t === 's' ? 's' : x.t === 'i' ? 'em' : 'span';
  return <Tag key={key}>{x.c.map(drawn)}</Tag>;
}

// One row for each, and his words lighter than those of the app: whatever he wrote, none of it reads as a line of the app.
export function HeardLines({ model, t, onGo }: { model: Model; t: Task; onGo(finding: string): void }) {
  const open = openOf(t.unheard);
  const says = footLine(t.unheard, model);
  return (
    <>
      {open.map((f) => (
        <button key={f.id} className="t-tests t-un" data-one={open.length > 1 || undefined} title="See it whole, and what you were told" onClick={() => onGo(f.id)}>
          <Mark is="open" />
          <span>
            <b>{KIND[f.kind]}:</b>{' '}
            <span className="literal">
              “<Words text={f.text.replace(/\s+/g, ' ')} />”
            </span>
          </span>
        </button>
      ))}
      {says && <p className="t-quiet t-un-by">{says}</p>}
    </>
  );
}

interface HeardProps {
  model: Model;
  t: Task;
  coder: Chat | undefined;
  back: Chat | null; // who has the field below; null: nobody can take words now
  run: Run;
  r: Read | null;
  going: Going | null;
  onBack(): void; // words stand in the field below
  onGo(t: Thing): void;
}

export function Unheard({ model, t, coder, back, run, r, going, onBack, onGo }: HeardProps) {
  const ref = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  const known = knownOf(t.unheard);
  const rows = rowsOf(t.unheard);
  useGoing(ref, going);
  // The row that he pressed in goes, or moves: the keys go on with the next one, or with the head.
  const next = (id: Id) => {
    const after = rows[rows.findIndex((f) => f.id === id) + 1];
    ref.current?.querySelector<HTMLElement>(after ? `[data-key="${CSS.escape(after.id)}"]` : 'h3')?.focus({ preventScroll: true });
  };
  if (!rows.length && !known.length) return null;
  const row = (f: UnheardFinding) => (
    <Row
      key={f.id}
      {...{ f, model, t, coder, back, r, onBack, onGo }}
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
      {rows.map(row)}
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
const Act = ({ of, ...rest }: { of: string; title?: string; onPress(): void; children: ReactNode }) => <RequestButton className="s-link" requestKey={of} {...rest} />;

export function Row({ f, model, t, coder, back, r, onBack, onGo, onKnow }: Omit<HeardProps, 'run' | 'going'> & { f: UnheardFinding; onKnow(on: boolean): void }) {
  const { by, told, did, place } = f;
  const name = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? nameOf(c) : 'a closed chat';
  };
  const who = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? <Named model={model} c={c} /> : <span>A closed chat</span>;
  };
  const { leadId, toldSince, answer } = t.unheard!;
  // Of an earlier answer: the engine could not put it back, and nobody knows what the lead told him of it since.
  const old = !answer?.findings.some((x) => x.id === f.id);
  // Who told him, else who leads it, else the one who writes the code; and only one that takes the words as his.
  const asked = model.chat(told?.chatId ?? null) ?? model.chat(leadId ?? null) ?? coder;
  const ask = takerOf(asked, asked ? model.infoOf(asked) : null).to;
  const step = r && reportStep(r.trail.steps, f);
  const there = model.chat(place.chatId);
  const key = (what: string) => `${t.id}:${f.id}:${what}`;
  return (
    <div className="t-claim" data-key={f.id} tabIndex={-1} role="group" aria-label={KIND[f.kind]}>
      <div className="c-row">
        <time className="c-time" dateTime={f.at} title={when(f.at)}>
          {whenOf(f.at)}
        </time>
        <div>
          <p>
            <b>{KIND[f.kind]}</b>
          </p>
          <div className="t-pair">
            <p className="t-quiet">
              {by.agent && <span className="literal">{literal(by.agent)}, an agent of</span>}
              {who(by.chatId)}
              <span>wrote</span>
            </p>
            <p className="literal">
              “<Words text={f.text} />”
            </p>
            {f.outside && <p className="t-quiet">{outsideSaid(f.outside)}</p>}
            {!old && (
              <p className="t-quiet">
                {!told && !leadId ? <span>No chat</span> : who(told?.chatId ?? leadId)}
                <span>{told ? `told you, ${clock(told.at, model.now)}` : toldSince ? `told you more at ${clock(toldSince, model.now)}, and that was not compared` : 'told you nothing of it, as far as the app can see'}</span>
              </p>
            )}
            {told && !old && (
              <p className="literal t-told">
                “<Words text={told.text} />”
              </p>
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
                      addToDraft(backDraft(t.id, back.id), backWords(f, back.id, name(by.chatId)));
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
                      addToDraft(composerOf(ask.id), askWords(f, ask.id, name(by.chatId), !!toldSince));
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
            {(step || there) && (
              <button className="s-link t-un-all" onClick={() => (step ? r!.onStep(step) : onGo({ kind: 'chat', id: place.chatId, seq: place.seq }))}>
                The whole report
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
