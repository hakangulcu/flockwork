// On the card of a chat that asks him, is at its limit, failed or was stopped: the words and the buttons, as HTML over the
// canvas. The map puts it into the card and keeps the room for it (wings/index.tsx, `wants`). Words let a press through to the
// card, which opens the chat; only what can be used takes it.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Said } from '../../../calm/parts';
import type { Chat, Id } from '../../../../shared/protocol';
import { RequestButton } from '../../../components/AllowButton';
import { IN_TERMINAL } from '../../../chatNow';
import { YOUR_TERMINAL } from '../../../model';
import { IconButton, Menu, type MenuItem } from '../../../components/parts';
import { useOpenTrail } from '../../../components/TrailButton';
import { Trust } from '../../../components/Trust';
import { useCut } from '../../../components/useCut';
import { AllowRead, WholeRequest, fits, useRead } from '../../../components/WholeRequest';
import { chatItems } from '../../chatItems';
import { startsNow } from '../../../../shared/map-data';
import { isTold } from '../../../../shared/request';
import { nameIn } from '../../../../shared/says';
import { LET_GO_ON, letGoOn } from '../../../night';
import { clean } from '../wings/text';
import { foldedOf, lastSaid, overOf, stillTold, type Over, type OverActs, type Press, type Told as Answered } from './state';
import './over.css';

const told = new Map<Id, Answered>(); // by chat
const LET_MS = 30_000; // how long it says that Night mode let a chat go on, when nothing comes from it
const TAKES = 5_000; // ms: an answer that was not taken by then gives the buttons back

const requestOf = ({ pending, ask, trust }: Over): string | undefined => pending?.requestId ?? ask?.requestId ?? trust?.key;

// For `wants` of the map; null: the chat simply works or rests. folded: only what it asks, to be opened at the side.
export function overChat(acts: OverActs, id: Id, folded = false): ReactNode {
  const c = acts.model.chat(id);
  const over = c && overOf(acts, c);
  const said = told.get(id);
  if (!over) {
    // With his trust the question is gone at once, and its CLI starts only now.
    if (said && c && said.of.startsWith('trust:') && startsNow(c) && stillTold(said, c, undefined, Date.now())) return <Told>{said.text}</Told>;
    told.delete(id);
    const at = c && letGoOn(acts.model, id);
    return at && Date.now() - Date.parse(at) < LET_MS ? <Let /> : null;
  }
  const open = requestOf(over);
  if (said && !stillTold(said, c, open, Date.now())) told.delete(id);
  else if (said && !open) return <Told>{said.text}</Told>;
  if (folded && over.tone === 'asks')
    return (
      <div className="ov" data-is="asks">
        <p className="ov-text ov-folded">{foldedOf(acts, c)}</p>
      </div>
    );
  return <State key={open ?? over.key} c={c} over={over} acts={acts} />;
}

// The same in few words, for a card at the edge of the window, where nothing of it can be pressed. Asked after overChat.
export function inShort(acts: OverActs, id: Id): string {
  const c = acts.model.chat(id);
  const over = c && overOf(acts, c);
  const said = told.get(id);
  if (over && said) return `You said: ${said.text}`;
  return over?.tone === 'asks' ? foldedOf(acts, c!) : clean(over?.text || over?.said || lastSaid(acts.model, id));
}

const Told = ({ children }: { children: string }) => (
  <div className="ov" role="status">
    <p>You said: {children}</p>
  </div>
);
const Let = () => (
  <div className="ov" role="status">
    <p>{LET_GO_ON}</p>
  </div>
);
const Note = ({ children }: { children: string }) => <p className="ov-note">{children}</p>;
const SAYS = { asks: 'asks you', limit: 'is at its limit', failed: 'has a problem', silent: 'gives no sign', stopped: 'was stopped' };

function State({ c, over, acts }: { c: Chat; over: Over; acts: OverActs }) {
  const { tone, word, said, text, place, pending, facts, ask, trust, of, beside, notes, presses, cut } = over;
  const about = { place, facts };
  const reading = useRead(pending && { ...pending, about });
  const [question, unread] = useCut<HTMLParagraphElement>(text);
  const all = pending ? fits(reading) || !isTold(pending.input) : !ask || !unread; // whether all that he answers can be read here
  const [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    if (answer === null) return;
    const timer = setTimeout(() => setAnswer(null), TAKES);
    return () => clearTimeout(timer);
  }, [answer]);
  const says = (words: string, go: Press['go']) => {
    const mine = { text: words, at: Date.now(), of: requestOf(over)!, state: c.state };
    told.set(c.id, mine);
    setAnswer(words);
    void Promise.resolve(go()).then((ok) => {
      if (ok !== false || told.get(c.id) !== mine) return;
      told.delete(c.id);
      setAnswer(null);
    });
  };
  const key = `${c.id}:${over.key}`;
  if (answer !== null) return <Told>{answer}</Told>;
  return (
    <div className="ov" data-is={tone} role="group" aria-label={`${nameIn(c, acts.model.task(c.taskId))} ${over.key === 'cut' ? 'was cut off' : SAYS[tone]}`}>
      {said && <Said old lines={1}>{said}</Said>}
      {word && <p className={word === IN_TERMINAL || word === `Waits in ${YOUR_TERMINAL}` ? 'ov-word ov-waits' : 'ov-word'}>{word}</p>}
      {text && (
        <p className={ask ? 'ov-text ov-question' : c.screenWaits ? 'ov-text ov-all' : 'ov-text'} ref={question} title={unread ? text : undefined}>
          {text}
        </p>
      )}
      {trust && <Trust ask={trust} acts="ov-acts" onTrust={() => says('Trust', () => acts.onTrust(trust))} onLook={() => acts.onOpenChat(c.id)} />}
      {pending && <WholeRequest first className="ov-whole" reading={reading} tool={pending.tool} input={pending.input} about={about} />}
      {notes.map((n) => (
        <Note key={n}>{n}</Note>
      ))}
      {presses.length > 0 && (
        <div className="ov-acts" data-answers={(ask && all) || undefined}>
          {(all || !cut.length ? presses : cut).map((p) =>
            p.is === 'allow' ? (
              <AllowRead key={p.label} reading={reading} tool={pending!.tool} input={pending!.input} requestKey={key} onAllow={() => says(p.label, p.go)} />
            ) : (
              <RequestButton key={p.label} requestKey={`${key}:${p.label}`} kind={p.filled && 'filled'} title={p.title} onPress={p.is === 'other' && (pending || ask) ? () => says(p.label, p.go) : p.go}>
                {p.label}
              </RequestButton>
            ),
          )}
          {beside && (
            <span className="ov-beside">
              <span>{beside}</span>
            </span>
          )}
          {of > 1 && (
            <span>
              1 of {of}
            </span>
          )}
          {!pending && !ask && <More acts={acts} c={c} />}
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
