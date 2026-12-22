// On the card of a chat that asks him, is at its limit, failed or was stopped: the words and the buttons, as HTML over the
// canvas. The map puts it into the card and keeps the room for it (wings/index.tsx, `wants`). Words let a press through to the
// card, which opens the chat; only what can be used takes it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Said } from '../../../calm/parts';
import type { Chat, Id } from '../../../../shared/protocol';
import { AllowButton, RequestButton } from '../../../components/AllowButton';
import { QuestionCard } from '../../../components/chat';
import { IconButton, Menu, type MenuItem } from '../../../components/parts';
import { useOpenTrail } from '../../../components/TrailButton';
import { ToolInput } from '../../../components/writePreview';
import { chatItems } from '../../chatItems';
import { nameIn } from '../../../../shared/says';
import { overOf, type Over, type OverActs } from './state';
import './over.css';

// What he answered: it stands on the card until the chat goes on.
const told = new Map<Id, { text: string; at: number }>();
const TAKES = 5_000; // ms: an answer that was not taken by then gives the buttons back

// For `wants` of the map; null: the chat simply works or rests.
export function overChat(acts: OverActs, id: Id): ReactNode {
  const c = acts.model.chat(id);
  const over = c && overOf(acts, c);
  if (!over) {
    told.delete(id);
    return null;
  }
  const said = told.get(id);
  const open = over.pending?.requestId ?? over.ask?.requestId;
  if (said && !open && (c.state === 'needs_permission' || c.state === 'asked_you') && Date.now() - said.at < 6 * TAKES) return <Told>{said.text}</Told>;
  return <State key={open ?? over.key} c={c} over={over} acts={acts} />;
}

const Told = ({ children }: { children: string }) => (
  <div className="ov" role="status">
    <p>You said: {children}</p>
  </div>
);
const Note = ({ children }: { children: string }) => <p className="ov-note">{children}</p>;
const SAYS = { asks: 'asks you', limit: 'is at its limit', failed: 'has a problem', stopped: 'was stopped' };

function State({ c, over, acts }: { c: Chat; over: Over; acts: OverActs }) {
  const { tone, word, said, text, place, pending, facts, ask, of, notes, presses } = over;
  const [seen, setSeen] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    if (answer === null) return;
    const timer = setTimeout(() => setAnswer(null), TAKES);
    return () => clearTimeout(timer);
  }, [answer]);
  const says = (words: string, go: () => void) => {
    told.set(c.id, { text: words, at: Date.now() });
    setAnswer(words);
    go();
  };
  const key = `${c.id}:${over.key}`;
  const reply = (answers: Record<string, string> | null) => says(answers ? Object.values(answers).join(', ') : 'Go on without an answer', () => acts.onReply(c.id, ask!.requestId, answers));
  if (answer !== null) return <Told>{answer}</Told>;
  return (
    <div className="ov" data-is={tone} role="group" aria-label={`${nameIn(c, acts.model.task(c.taskId))} ${SAYS[tone]}`}>
      {said && <Said old>{said}</Said>}
      {word && <p className="ov-word">{word}</p>}
      {text && <p className="ov-text">{text}</p>}
      {pending && (
        <Whole onSeen={setSeen}>
          <ToolInput tool={pending.tool} input={pending.input} all />
        </Whole>
      )}
      {place && <p className="ov-note literal">{place}</p>}
      {facts.map((f) => (
        <p key={f} className="literal">
          {f}
        </p>
      ))}
      {notes.map((n) => (
        <Note key={n}>{n}</Note>
      ))}
      {ask && <QuestionCard id={key} questions={ask.questions} raw={ask.raw} of={of} onAnswer={reply} />}
      {(ask || presses.length > 0) && (
        <div className="ov-acts">
          {presses.map((p) =>
            p.is === 'allow' ? (
              <AllowButton key={p.label} requestKey={key} disabled={!seen} onAllow={() => says(p.label, p.go)} />
            ) : (
              <RequestButton key={p.label} requestKey={`${key}:${p.label}`} title={p.title} onPress={pending ? () => says(p.label, p.go) : p.go}>
                {p.label}
              </RequestButton>
            ),
          )}
          {of > 1 && (
            <span>
              1 of {of}
            </span>
          )}
          <More acts={acts} c={c} />
        </div>
      )}
    </div>
  );
}

// The menu of the chat. It stands outside the card, which is scaled and cut.
function More({ acts, c }: { acts: OverActs; c: Chat }) {
  const openTrail = useOpenTrail();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  return (
    <>
      <IconButton
        small
        type="button"
        icon="more"
        label="What else can be done"
        title="More"
        aria-haspopup="menu"
        onClick={(e) => {
          const { left, bottom } = e.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom, items: chatItems(acts, c, openTrail) });
        }}
      />
      {menu && createPortal(<Menu label={`More of ${c.name}`} at={menu} items={menu.items} onClose={() => setMenu(null)} />, document.body)}
    </>
  );
}

// All of what it asks for. A long one scrolls, and Allow takes a press only once he has seen its end, and only while it is in
// sight. The map gives the card its width a frame after it was made (wings/index.tsx): before that the lines are not yet broken.
function Whole({ onSeen, children }: { onSeen(on: boolean): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const look = () => {
    const el = box.current!;
    const wide = !!el.closest<HTMLElement>('.wings-ask')?.style.width;
    onSeen(wide && el.clientHeight > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 8);
  };
  useLayoutEffect(() => {
    look();
    const ro = new ResizeObserver(look);
    ro.observe(box.current!);
    ro.observe(box.current!.firstElementChild!);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="ov-whole" ref={box} tabIndex={0} role="region" aria-label="All that it asks for" onScroll={look}>
      <div>{children}</div>
    </div>
  );
}
