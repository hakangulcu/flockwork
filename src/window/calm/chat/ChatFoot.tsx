// The foot of an open chat: what it does now with Stop, and where he writes. A question or a request takes the place of the
// field, whole, with its answers; what he was typing waits in the field and is there again after it.
import { useRef, useState } from 'react';
import { BothActs, BothRow, Ticks, useBoth } from '../../both/Both';
import { askedOf } from '../../both/words';
import type { Chat } from '../../../shared/protocol';
import { doingNow, stopOf } from '../../chatNow';
import { settingsOf } from '../../chatSettings';
import { ownWords, useDraft } from '../../state/drafts';
import { awaitsAnswer, type Model, type OpenQuestion } from '../../model';
import { Asks, Took, type ChatFootProps } from '../../components/ChatFoot';
import { ContinueHere } from '../../components/Found';
import { RequestButton } from '../../components/AllowButton';
import { Choose } from '../../components/choose';
import { Composer, EndCommand, OnlyShown, type Run } from '../../components/chat';
import { Button, Textarea } from '../../components/parts';
import { vendorOf } from '../../side/parts';
import './chat.css';

// own: the terminal above has the questions and the prompt itself.
export function ChatFoot({ own, ...props }: ChatFootProps & { own: boolean }) {
  const { model, c, run, onAnswered } = props;
  const { open, asks } = model.infoOf(c);
  const [q] = asks;
  const there = !!c.found || c.openElsewhere;
  const waits = !own && !c.found && (open.length > 0 || !!q);
  const [beside, setBeside] = useState(false); // he writes to it while a request still waits
  const one = !open.length && q?.questions.length === 1 && !q.questions[0]!.multiSelect ? q : null;
  return (
    <div className="k-foot">
      {waits &&
        (one ? (
          <Question key={one.requestId} model={model} c={c} q={one} of={asks.length} run={run} onAnswered={() => onAnswered(c.id, one.requestId)} />
        ) : (
          <div className="k-asks">
            <Asks {...props} whole />
          </div>
        ))}
      {!(c.found && c.words?.asks) && <Now model={model} c={c} run={run} own={own} waits={waits} onWrite={open.length && !beside ? () => setBeside(true) : undefined} />}
      {there ? (
        <OnlyShown model={model} c={c}>
          {c.found && <ContinueHere model={model} c={c} goOn={props.goOn} />}
        </OnlyShown>
      ) : (
        !own &&
        (!waits || (beside && open.length > 0)) && <Composer files model={model} c={c} run={run} drafted={props.draft} onDrafted={props.onDrafted} onApp={props.onApp} placeholder={c.state === 'stopped' ? 'Stopped. Write to start it again.' : `Write to ${c.name.length > 40 ? 'this chat' : c.name}`} footer={<How model={model} c={c} run={run} />} />
      )}
    </div>
  );
}

// One question: a press on a choice answers it, and so does Enter behind his own words.
function Question({ model, c, q: { requestId, questions }, of, run, onAnswered }: { model: Model; c: Chat; q: OpenQuestion; of: number; run: Run; onAnswered(): void }) {
  const { header, question, options } = questions[0]!;
  const [own, setOwn] = useDraft<Record<number, string>>(ownWords(c.id, questions), {}); // App lets go of it once it is answered
  const words = own[0] ?? '';
  const id = `${c.id}:${requestId}`;
  const sent = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const both = useBoth(c.id, requestId, questions, askedOf(model, c, requestId), card);
  const shut = !!both.row?.shut;
  const answer = (text: string | null) => {
    if (sent.current || shut) return;
    sent.current = true;
    void run({ type: 'answer_question', chatId: c.id, requestId, answers: text === null ? null : { [question]: text } })
      .then(onAnswered)
      .catch(() => {}) // said by run
      .finally(() => (sent.current = false));
  };
  return (
    <div className="k-ask" role="group" aria-label="Question for you" ref={card}>
      <p className="k-top">
        <b>It asks you</b>
        <span>{[header, of > 1 && `1 of ${of}`].filter(Boolean).join(' · ')}</span>
      </p>
      <div className="k-read" tabIndex={0} data-two={both.chooses || undefined}>
        <h3>{question}</h3>
        <div className="k-ops">
          {both.chooses ? (
            <Ticks way={both} options={options} />
          ) : (
            options.map((o, i) => (
              <RequestButton key={o.label} requestKey={`${id}:${o.label}`} disabled={shut} onPress={() => answer(o.label)}>
                <b>{i + 1}</b>
                <span>
                  {o.label}
                  {o.description && <small>{o.description}</small>}
                </span>
              </RequestButton>
            ))
          )}
        </div>
      </div>
      <BothRow way={both} />
      {both.chooses ? (
        <div className="k-own b-last">
          <BothActs way={both} />
        </div>
      ) : (
        <div className="k-own">
          <Textarea
            rows={1}
            aria-label="Your own answer"
            placeholder={options.length ? 'Or write your own answer' : 'Write your answer'}
            value={words}
            onChange={(e) => setOwn({ 0: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (!e.repeat && words.trim()) answer(words.trim());
            }}
          />
          {words.trim() && (
            <RequestButton requestKey={`${id}:own`} kind="filled" disabled={shut} onPress={() => answer(words.trim())}>
              Answer
            </RequestButton>
          )}
          <RequestButton requestKey={`${id}:skip`} title="Tell the chat you will not answer, so it goes on" disabled={shut} onPress={() => answer(null)}>
            Skip
          </RequestButton>
        </div>
      )}
    </div>
  );
}

// Always of one height: the real terminal above keeps its size when a turn begins or ends, or something is asked in it. What is asked
// there has two small lines in it, so that a cut end takes only the command, not how it would run. What a live terminal says itself, that
// it works, does not stand below it once more.
function Now({ model, c, run, own, waits, onWrite }: { model: Model; c: Chat; run: Run; own: boolean; waits: boolean; onWrite?(): void }) {
  const { word, text, since } = doingNow(model, c, own);
  const works = !waits && ['working', 'quiet'].includes(model.sign(c));
  const said = own && c.runs === 'screen' && !word && !c.shell && !model.offline && model.sign(c) === 'working';
  const stop = !said && stopOf(c);
  const says = waits ? 'It goes on when you have answered.' : text;
  return (
    <div className="cp-now k-now" data-own={own ? (said ? 'bare' : 'says') : undefined}>
      {works && !said && <i data-vendor={vendorOf(model, c) ?? undefined} />}
      {said ? null : word && !waits ? (
        <span className="k-there" title={says}>
          <b>{word}</b> {says}
        </span>
      ) : (
        <span title={says}>{says}</span>
      )}
      {since && !said && !awaitsAnswer(c) && <Took since={since} />}
      {waits && onWrite && (
        <Button small onClick={onWrite}>
          Write to it
        </Button>
      )}
      {c.shell && !model.offline && <EndCommand c={c} run={run} />}
      {stop && !model.offline && (
        <RequestButton requestKey={`${c.id}:stop`} small title="End its turn and stop it. It can be continued later." onPress={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
          Stop
        </RequestButton>
      )}
    </div>
  );
}

// How it works, under the field: its model and what it may do without asking. The menu in the head has the rest.
function How({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  return (
    <div className="k-how">
      {settingsOf(model, c).map(
        ({ name, value, choices, off, note }) =>
          (name === 'Model' || name === 'Permissions') && (
            <Choose
              key={name}
              start
              quiet
              label={`${name}:`}
              menu={name}
              title={off ?? [name, note].filter(Boolean).join('. ')}
              disabled={!!off}
              shown={value}
              value={choices.find((x) => x.now)?.value}
              options={choices.map((x) => ({ value: x.value, label: x.label }))}
              onChoose={(v) => {
                const x = choices.find((y) => y.value === v);
                if (x && !x.now) void run(x.body, x.done).catch(() => {});
              }}
            />
          ),
      )}
    </div>
  );
}
