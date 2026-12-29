// Who needs him: a lane for each request, open from the start, with the whole request and its buttons. Which ones there are and where
// each stands: lanesOf in places.ts. One that he answered keeps its place and its height, and says what became of it.
import { useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { BothDoing, type BothDoes } from '../both/acts';
import { MAKING, rowOf } from '../both/words';
import { WorkRow } from '../calm/work';
import { RequestButton } from '../components/AllowButton';
import type { HomeAct } from '../components/Home';
import { Trust } from '../components/Trust';
import { useCut } from '../components/useCut';
import { AllowRead, WholeRequest, fits, useRead } from '../components/WholeRequest';
import { QuestionCard } from '../components/chat';
import { Textarea } from '../components/parts';
import { isTold } from '../../shared/request';
import type { UserQuestion } from '../../shared/protocol';
import { answersTo } from '../model';
import type { Thing } from '../side/thing';
import { ownWords, useDraft } from '../state/drafts';
import { openTerminal } from '../state/opened';
import { inOneLine, type Answer, type Asking, type Offer, type Piece, type Waiting } from './brought';
import type { PieceRow } from './places';
import { ageOf, atClock, Far, hasFar, Heard, howFar, joined, type Does } from './rows';

export interface LaneProps {
  p: Piece;
  w: Waiting;
  row: PieceRow | null; // what else there is to say of its piece; null: it is there no more
  over: boolean;
  said: Answer | null;
  height: number | undefined; // it is never lower than it was
  restarting: boolean;
  starting: boolean;
  lit: boolean;
  jobs: ReactNode; // one line for those of its agents, the last one
  does: Does;
}

export function LaneRow({ p, w, row, over, said, height, restarting, starting, lit, jobs, does }: LaneProps) {
  const cut = w.card?.kind === 'cut';
  const age = w.at ? ageOf(w.at, does.now) : '';
  const state = w.is === 'failed' ? atClock('Failed', w.at, does.now) : w.is === 'silent' ? 'Silent' : cut ? atClock('Cut off', w.at, does.now) : [w.offer ? 'Suggested' : 'Asks you', age].filter(Boolean).join(', ');
  const open = () => does.open(w.offer ? { kind: 'task', id: w.offer.taskId } : { kind: 'chat', id: w.card.id });
  const more = row && <Heard looks={row.looks} does={does} />;
  const far = row && hasFar({ p, found: row.found }) ? <Far p={p} found={row.found} does={does} short /> : null;
  const base = { height, item: `lane:${w.key}`, name: p.name, project: p.project.name, onProject: () => does.map(p.project.id), lane: true, lit, onOpen: open };
  if (over) {
    const now = !row ? '' : p.is === 'works' ? [p.by, p.says].filter(Boolean).join(': ') : said?.is === 'restart' && p.is === 'rests' ? 'It is open again. Write to it to go on.' : p.is === 'rests' && p.out && !p.failed ? p.out.text : '';
    return (
      <WorkRow {...base} is={!row || p.is === 'rests' ? (p.out?.is === 'came' ? 'done' : 'stopped') : p.is === 'works' ? 'works' : 'open'} over still={!!row && !['works', 'rests'].includes(p.is)} text={now} far={far}>
        <p className="hn-said">{said ? atClock(`${said.text.replace(/\.$/, '')},`, new Date(said.at).toISOString(), does.now) : 'It does not wait for you any more.'}</p>
        {more}
        {jobs}
      </WorkRow>
    );
  }
  return (
    <WorkRow {...base} is={w.is === 'failed' ? 'failed' : w.is === 'silent' ? 'open' : 'asks'} still={w.is === 'silent'} state={state} at={w.at} far={far}>
      {w.offer ? <Suggested offer={w.offer} starting={starting} does={does} /> : <Asks p={p} w={w} restarting={restarting} does={does} />}
      {more}
      {jobs}
    </WorkRow>
  );
}

// A suggested task: it waits for his Start.
function Suggested({ offer: { taskId, by, why, base, night }, starting, does }: { offer: Offer; starting: boolean; does: Does }) {
  const [words, cut] = useCut<HTMLParagraphElement>(why);
  return (
    <>
      <p className="hn-what">{by}</p>
      <p className="hn-why" ref={words}>
        {why}
      </p>
      {cut && (
        <button type="button" className="c-link hn-all" onClick={() => does.open({ kind: 'task', id: taskId })}>
          Read all of it
        </button>
      )}
      <p className="hn-small">{night || `It gets its own copy of the code, on a new branch from the newest ${base}.`}</p>
      <div className="hn-buttons">
        <RequestButton requestKey={`${taskId}:start`} kind="filled" disabled={starting} onPress={() => does.act({ do: 'start_task', taskId }, { key: `t:${taskId}`, text: 'You started it' })}>
          {starting ? 'Starting…' : 'Start'}
        </RequestButton>
        <RequestButton requestKey={`${taskId}:dismiss`} disabled={starting} onPress={() => does.act({ do: 'dismiss_task', taskId }, { key: `t:${taskId}`, text: 'You dismissed it' })}>
          Dismiss
        </RequestButton>
      </div>
    </>
  );
}

const lower = (x: string) => x.replace(/^./, (y) => y.toLowerCase());

function Asks({ p, w, restarting, does }: { p: Piece; w: Asking; restarting: boolean; does: Does }) {
  const { card } = w;
  // A question says itself what it is, and what failed says why.
  const word = card.head || card.word;
  const quiet = card.kind === 'question' || !!card.trust;
  const what = w.is === 'failed' || card.kind === 'cut' ? '' : quiet ? w.who && `${w.who} asks` : w.job ? `${w.who ? `${w.who}: its` : 'Its'} job ${w.job} ${lower(word)}` : w.who ? `${w.who} ${lower(word)}` : word;
  return (
    <>
      {what && <p className="hn-what">{what}</p>}
      <Ask p={p} w={w} restarting={restarting} does={does} />
      {card.waits && <p className="hn-small">{card.waits}</p>}
    </>
  );
}

// The way to answer it.
function Ask({ p, w, restarting, does }: { p: Piece; w: Asking; restarting: boolean; does: Does }) {
  const { card, question } = w;
  const { ask, pending } = card;
  const about = w.about ?? undefined;
  const reading = useRead(pending && { ...pending, about });
  const outer = useContext(BothDoing);
  const both = useMemo<BothDoes>(() => ({ ...outer, go: (...x) => does.both(w, ...x) }), [outer, does, w]);
  if (ask) {
    const answer = (answers: Record<string, string> | null) => does.answer(w, answers ? `You answered: ${Object.values(answers).join(', ')}` : 'You let it go on without an answer', { do: 'answer', chatId: card.id, requestId: ask.requestId, answers });
    const [one, second] = ask.questions;
    const plain = one && !second && !one.multiSelect && !(w.both && rowOf(ask.questions, w.both, null)); // with Build both it needs the card for that
    return (
      <div className="hn-ask">
        {plain ? (
          <OneQuestion key={ask.requestId} id={`${card.id}:${ask.requestId}`} chatId={card.id} q={one} onAnswer={answer} />
        ) : (
          <BothDoing value={both}>
            <QuestionCard atOnce both={w.both} id={`${card.id}:${ask.requestId}`} questions={ask.questions} raw={ask.raw} onAnswer={answer} />
            {w.both?.both?.making && <p className="hn-small">{MAKING}</p>}
          </BothDoing>
        )}
      </div>
    );
  }
  if (pending) {
    const key = `${card.id}:${pending.requestId}`;
    const all = fits(reading) || !isTold(pending.input);
    const says = answersTo(pending.tool);
    return (
      <div className="hn-ask">
        <WholeRequest first className="hn-whole" reading={reading} tool={pending.tool} input={pending.input} about={about} />
        <div className="hn-buttons">
          {all ? (
            <AllowRead reading={reading} tool={pending.tool} input={pending.input} requestKey={key} onAllow={() => does.answer(w, SAID[says.yes] ?? `You answered: ${says.yes}`, { do: 'allow', chatId: card.id, requestId: pending.requestId })} />
          ) : (
            <RequestButton requestKey={`${key}:read`} kind="filled" title={`All of it opens at the right, with ${says.yes} below its last line`} onPress={() => does.open({ kind: 'chat', id: card.id })}>
              Read all of it
            </RequestButton>
          )}
          <RequestButton requestKey={key} onPress={() => does.answer(w, SAID[says.no] ?? `You answered: ${says.no}`, { do: 'deny', chatId: card.id, requestId: pending.requestId })}>
            {all || says.no !== 'Deny' ? says.no : 'Do not allow'}
          </RequestButton>
          {howFar(p, 'rest', 'jobs').length > 0 && <span className="hn-end">{joined(howFar(p, 'rest', 'jobs'))}</span>}
        </div>
      </div>
    );
  }
  if (card.trust) {
    const { trust } = card;
    return <Trust ask={trust} acts="hn-buttons" onTrust={() => does.answer(w, 'You trusted it', { do: 'trust', ask: trust })} onLook={() => does.open({ kind: 'chat', id: card.id })} />;
  }
  const { name } = card;
  const chat: Thing = { kind: 'chat', id: card.id };
  const failed = w.is === 'failed';
  const text = failed || card.kind === 'cut' ? (p.pair ? p.says : w.who ? `${w.who}: ${question}` : question) : '';
  const acts: ReactNode[] = [
    card.move && (
      <RequestButton key="move" requestKey={`${card.id}:move:${card.move.id}`} onPress={() => does.act({ do: 'move', chatId: card.id, accountId: card.move!.id, to: card.move!.name, name })}>
        Move to {card.move.name}
      </RequestButton>
    ),
    card.can === 'restart' && (
      <RequestButton key="restart" requestKey={`${card.id}:restart`} disabled={restarting} title="Starts its CLI again. The chat keeps what it knew." onPress={() => does.restart(w, { do: 'restart', chatId: card.id, name })}>
        {restarting ? 'Restarting…' : 'Restart'}
      </RequestButton>
    ),
    card.can === 'stop' && (
      <RequestButton key="stop" requestKey={`${card.id}:stop`} title="Ends its turn and stops it. It goes on when you write to it." onPress={() => does.act({ do: 'stop', chatId: card.id, name })}>
        Stop
      </RequestButton>
    ),
    card.screen && (
      <RequestButton
        key="terminal"
        requestKey={`${card.id}:terminal`}
        onPress={() => {
          openTerminal(card.id);
          does.open(chat);
        }}
      >
        Open its terminal
      </RequestButton>
    ),
    !card.can && !card.move && !card.screen && !w.where && (
      <button key="open" type="button" className="c-link" onClick={() => does.open(chat)}>
        {card.kind === 'question' ? 'Write the answer' : 'Open the chat'}
      </button>
    ),
    failed && (
      <RequestButton key="seen" requestKey={`${card.id}:seen`} className="c-link" title="It stands under From before then, and counts nowhere any more" onPress={() => does.saw(w)}>
        Seen
      </RequestButton>
    ),
  ];
  return (
    <>
      {text ? <p className="cw-text">{text}</p> : w.choices.length > 1 ? w.choices.map((q) => <Choices key={q.question} q={q} />) : (
        <>
          <p className="hn-question">{inOneLine(w)}</p>
          {w.choices[0] && <Choices q={{ ...w.choices[0], question: '' }} />}
        </>
      )}
      {w.where && <p className="hn-small">It waits in {w.where}. Answer it there.</p>}
      {acts.some(Boolean) && <div className="hn-buttons">{acts}</div>}
    </>
  );
}

const SAID: Record<string, string> = { Allow: 'You allowed it', Deny: 'You denied it' };

// One question with one answer: a press on a choice is the answer. His own words have their field in the place of the button that opens it, and it
// scrolls inside, so nothing below it moves. They stay there as he left them (drafts.ts).
function OneQuestion({ id, chatId, q, onAnswer }: { id: string; chatId: string; q: UserQuestion; onAnswer(answers: Record<string, string> | null): void | Promise<boolean> }) {
  const [own, setOwn] = useDraft<Record<number, string>>(ownWords(chatId, [q]), {});
  const words = own[0] ?? '';
  const [writes, setWrites] = useState(!!words);
  const sent = useRef(false); // a second Return while the engine takes the first sends nothing
  const send = () => {
    if (!words.trim() || sent.current) return;
    sent.current = true;
    void Promise.resolve(onAnswer({ [q.question]: words.trim() })).finally(() => (sent.current = false));
  };
  return (
    <div role="group" aria-label="Question for you">
      <p className="hn-question">{q.question}</p>
      <div className="hn-options">
        {q.options.map((o) => (
          <RequestButton key={o.label} className="hn-option" requestKey={`${id}:${o.label}`} onPress={() => void onAnswer({ [q.question]: o.label })}>
            {o.label}
            {o.description && <small>{o.description}</small>}
          </RequestButton>
        ))}
        {writes ? (
          <Textarea
            aria-label="Your own answer"
            className="hn-own"
            placeholder="Your answer, then Return"
            rows={1}
            autoFocus={!words}
            value={words}
            onChange={(e) => setOwn((x) => ({ ...x, 0: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !words) return e.stopPropagation(), setWrites(false);
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (!e.repeat) send();
            }}
          />
        ) : (
          <button type="button" className="hn-write" onClick={() => setWrites(true)}>
            Write an answer
          </button>
        )}
        {writes ? (
          <RequestButton requestKey={`${id}:own`} className="c-link" disabled={!words.trim()} onPress={send}>
            Answer
          </RequestButton>
        ) : (
          <RequestButton requestKey={id} className="c-link" title="Tell the chat you will not answer, so it goes on" onPress={() => void onAnswer(null)}>
            Skip
          </RequestButton>
        )}
      </div>
    </div>
  );
}

// Of a question that is answered elsewhere: only to be read.
const Choices = ({ q }: { q: Waiting['choices'][number] }) => (
  <>
    {q.question && <p className="hn-question">{q.question}</p>}
    <ol className="hn-choices">
      {q.options.map((o) => (
        <li key={o.label}>
          {o.label}
          {o.description && <small>{o.description}</small>}
        </li>
      ))}
    </ol>
  </>
);
