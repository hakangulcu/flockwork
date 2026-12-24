// What an agent of the task warned of and the user may not have heard: a line or two in its end (End.tsx), beside Merge or Push, and
// the section that they lead to, with the words whole and what he can do. Nothing here sends: words go into a field, and he sends them.
import { useRef, useState } from 'react';
import { literal } from '../../../shared/literal';
import type { Chat, Id, Task, UnheardFinding } from '../../../shared/protocol';
import { nameOf } from '../../../shared/says';
import type { Run } from '../../components/chat';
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

export function HeardLines({ model, t, onGo }: { model: Model; t: Task; onGo(finding: string): void }) {
  const open = openOf(t.unheard);
  const says = footLine(t.unheard, model);
  return (
    <>
      {open.map((f) => (
        <button key={f.id} className="t-tests t-un" data-one={open.length > 1 || undefined} title="See it whole, and what you were told" onClick={() => onGo(f.id)}>
          <Mark is="open" />
          <span>
            <b>{KIND[f.kind]}:</b> “{literal(f.text)}”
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
      <p className="t-quiet t-when">{underIt(t.unheard!, model)}</p>
    </section>
  );
}

function Row({ f, model, t, coder, back, r, onBack, onGo, onKnow }: Omit<HeardProps, 'run' | 'going'> & { f: UnheardFinding; onKnow(on: boolean): void }) {
  const { by, told, did, place } = f;
  const name = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? nameOf(c) : 'a closed chat';
  };
  const who = (id: Id | null | undefined) => {
    const c = model.named(id ?? null);
    return c ? <Named model={model} c={c} /> : <span>A closed chat</span>;
  };
  const { leadId, toldSince } = t.unheard!;
  // Who told him, else who leads it, else the one who writes the code; and only one that takes the words as his.
  const asked = model.chat(told?.chatId ?? null) ?? model.chat(leadId ?? null) ?? coder;
  const ask = takerOf(asked, asked ? model.infoOf(asked) : null).to;
  const step = r && reportStep(r.trail.steps, f);
  const there = model.chat(place.chatId);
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
            <p className="literal">“{literal(f.text)}”</p>
            <p className="t-quiet">
              {!told && !leadId ? <span>No chat</span> : who(told?.chatId ?? leadId)}
              <span>{told ? `told you, ${clock(told.at, model.now)}` : toldSince ? `told you more at ${clock(toldSince, model.now)}, and that was not compared` : 'told you nothing of it, as far as the app can see'}</span>
            </p>
            {told && <p className="literal t-told">“{literal(told.text)}”</p>}
          </div>
          <div className="t-ways">
            {did ? (
              <span>{did.what === 'known' ? 'You know this' : `You ${did.what === 'back' ? 'sent it back' : `asked ${name(did.chatId)}`} at ${clock(did.at, model.now)}`}</span>
            ) : (
              <>
                {back && (
                  <button
                    className="s-link"
                    title={`Puts it into the field below, to ${back.name}. You send it.`}
                    onClick={() => {
                      addToDraft(backDraft(t.id, back.id), backWords(f, back.id, name(by.chatId)));
                      onBack();
                    }}
                  >
                    {f.kind === 'decision' ? 'Decide…' : 'Send back…'}
                  </button>
                )}
                {ask && (
                  <button
                    className="s-link"
                    title={`Opens ${ask.name} with the question in its field. You send it.`}
                    onClick={() => {
                      addToDraft(composerOf(ask.id), askWords(f, ask.id, name(by.chatId), !!toldSince));
                      onGo({ kind: 'chat', id: ask.id, field: true });
                    }}
                  >
                    Ask {ask.name}…
                  </button>
                )}
              </>
            )}
            {(!did || did.what === 'known') && t.status === 'open' && (
              <button className="s-link" onClick={() => onKnow(!did)}>
                {did ? 'Take that back' : 'I know'}
              </button>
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
