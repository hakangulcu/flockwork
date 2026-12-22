// On the card of a chat that asks him, is at its limit, failed or was stopped: the words and the buttons, as HTML over the
// canvas. The map puts it into the card and keeps the room for it (wings/index.tsx, `wants`). Words let a press through to the
// card, which opens the chat; only what can be used takes it.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Said } from '../../../calm/parts';
import type { Chat, Id } from '../../../../shared/protocol';
import { AllowButton, RequestButton } from '../../../components/AllowButton';
import { QuestionCard } from '../../../components/chat';
import { IconButton, Menu, type MenuItem } from '../../../components/parts';
import { useOpenTrail } from '../../../components/TrailButton';
import { ToolInput } from '../../../components/writePreview';
import { chatItems } from '../../chatItems';
import { overOf, type Over, type OverActs } from './state';
import './over.css';

// For `wants` of the map; null: the chat simply works or rests.
export function overChat(acts: OverActs, id: Id): ReactNode {
  const c = acts.model.chat(id);
  const over = c && overOf(acts, c);
  return over ? <State key={over.pending?.requestId ?? over.key} c={c} over={over} acts={acts} /> : null;
}

const Note = ({ children }: { children: string }) => <p className="ov-note">{children}</p>;
const SAYS = { asks: 'asks you', limit: 'is at its limit', failed: 'has a problem', stopped: 'was stopped' };

function State({ c, over, acts }: { c: Chat; over: Over; acts: OverActs }) {
  const { tone, word, said, text, place, pending, facts, ask, of, notes, presses } = over;
  const [seen, setSeen] = useState(false);
  const openTrail = useOpenTrail();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const key = `${c.id}:${over.key}`;
  return (
    <div className="ov" data-is={tone} role="group" aria-label={`${c.name} ${SAYS[tone]}`}>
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
      {ask && notes.map((n) => <Note key={n}>{n}</Note>)}
      {ask && <QuestionCard id={key} questions={ask.questions} raw={ask.raw} of={of} onAnswer={(answers) => acts.onReply(c.id, ask.requestId, answers)} />}
      {!ask && notes.map((n) => <Note key={n}>{n}</Note>)}
      {(ask || presses.length > 0) && (
        <div className="ov-acts">
          {presses.map((p) =>
            p.is === 'allow' ? (
              <AllowButton key={p.label} requestKey={key} disabled={!seen} onAllow={p.go} />
            ) : (
              <RequestButton key={p.label} requestKey={`${key}:${p.label}`} kind={p.is === 'main' ? 'filled' : 'text'} title={p.title} onPress={p.go}>
                {p.label}
              </RequestButton>
            ),
          )}
          {of > 1 && (
            <span>
              1 of {of}
            </span>
          )}
          <IconButton
            small
            icon="more"
            label="What else can be done"
            title="More"
            aria-haspopup="menu"
            onClick={(e) => {
              const { left, bottom } = e.currentTarget.getBoundingClientRect();
              setMenu({ x: left, y: bottom, items: chatItems(acts, c, openTrail) });
            }}
          />
        </div>
      )}
      {menu && createPortal(<Menu label={`More of ${c.name}`} at={menu} items={menu.items} onClose={() => setMenu(null)} />, document.body)}
    </div>
  );
}

// All of what it asks for. A long one scrolls, and Allow takes a press only once he has seen its end.
function Whole({ onSeen, children }: { onSeen(on: boolean): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const look = () => {
    const el = box.current!;
    if (el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 8) onSeen(true);
  };
  useLayoutEffect(() => {
    look();
    const ro = new ResizeObserver(look);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="ov-whole" ref={box} tabIndex={0} role="region" aria-label="All that it asks for" onScroll={look}>
      {children}
    </div>
  );
}
