// A chat, near: its real terminal, where it has one, and its conversation behind it; what presses; where he writes. In the whole
// window both faces stand side by side. All parts are those that the app had: only the frame is new.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { hisTerminal } from '../../shared/screen';
import { ChatFoot } from '../calm/chat/ChatFoot';
import { Conversation } from '../calm/chat/Conversation';
import { ChatMenu } from '../calm/find/ChatMenu';
import { Know } from '../components/ChatView';
import { Screen, hasScreen, isEnded, useFollowed } from '../components/Screen';
import { IconButton } from '../components/parts';
import { AsksTrust } from '../components/Trust';
import { asksOnScreen, mayAsk } from '../counts';
import { ago } from '../model';
import { writesTo } from '../state/drafts';
import { isOpened, openedByHim, wantsTerminal } from '../state/opened';
import { THEMES, useLook } from '../state/look';
import { useSession } from '../state/session';
import { trustsHere } from '../trust';
import { aroundOf, placeOf } from './around';
import { Frame, OnAccount, Words, type SideProps } from './parts';
import { lineIn } from './places';
import type { Thing } from './thing';
import { ToldLine } from './ToldSide';
import { UNTURNED, turnOf } from './turn';
import { WatchedLines } from './WatchedLines';

type Face = 'chat' | 'terminal';

export function ChatSide({ s, thing, c }: { s: SideProps; thing: Extract<Thing, { kind: 'chat' }>; c: Chat }) {
  const { model, run } = s;
  // The terminal comes first, unless its CLI has ended, or words of his stand in the field: they would be out of sight. What he chose
  // last holds for the next chat.
  const [chosen, setChosen] = useSession<Face | null>('side:face', null);
  const [first] = useState<Face>(() => (isEnded(c) || writesTo(c.id) ? 'chat' : 'terminal'));
  const screen = hasScreen(model, c);
  // One that waits in its terminal shows that by itself (turn.ts). No terminal that may show a question gets the keys with it, also
  // not as it opens: his next Enter would answer what he has not read. They go there when he turns to it, or presses "Open its terminal".
  const waits = screen && !!(c.screenWaits || c.asksTrust);
  const trusts = screen && trustsHere(model, c); // the app's own question comes before that of the CLI
  const may = mayAsk(model, c);
  const both = s.whole && screen;
  const his = !!hisTerminal(c);
  const [wide, setWide] = useState(0); // what his own terminal needs in the whole window
  const draft = s.draft?.chatId === c.id ? s.draft.text : '';
  const [, draw] = useState(0);
  // keys: he gave them to the terminal, at what it may ask now. asked: for his trust; the CLI may show that still as its terminal comes.
  const state = useRef({ id: c.id, turn: UNTURNED, keys: false, may, asked: false });
  const line = thing.seq !== undefined; // led to a line of the conversation
  const look = () => {
    if (state.current.id !== c.id || (both && state.current.turn.by === 'app')) state.current = { id: c.id, turn: UNTURNED, keys: false, may, asked: false };
    const now = state.current;
    const { by } = now.turn;
    now.turn = turnOf(now.turn, { waits, trusts, writes: both || line || !!draft || writesTo(c.id), now: Date.now() });
    if ((now.turn.by && now.turn.by !== by) || (may && !now.may)) now.keys = false;
    now.asked ||= trusts;
    now.may = may;
    return now.turn.by !== by;
  };
  look();
  const { by } = state.current.turn;
  // Or to the field below it, by his press: until the chat waits in its terminal and nothing stands in the field any more.
  const field = !!thing.field && isOpened(c.id);
  const led = line || (field && by !== 'app');
  const face: Face = screen && !led ? (by === 'app' ? 'terminal' : by === 'trust' ? 'chat' : (chosen ?? first)) : 'chat';
  // The terminal starts when he turns to it, and then goes on behind the conversation.
  const [met, setMet] = useState(false);
  const terminal = screen && (met || both || face === 'terminal');
  useEffect(() => {
    if (terminal) setMet(true);
  }, [terminal]);
  const rests = useFollowed(model, c);
  const box = useRef<HTMLDivElement>(null);
  const turn = (to: Face) => {
    if (to === 'terminal') openedByHim(c.id);
    setChosen(to);
    Object.assign(state.current, { turn: { by: waits || by ? 'him' : null, at: Date.now() }, keys: to === 'terminal' });
    keysTo.current = to;
    draw((n) => n + 1);
    if (led || field) s.onGo({ kind: 'chat', id: c.id });
  };

  // To answer there: what he chose for the next chat stays, and the side goes back after it.
  const toTerminal = () => {
    openedByHim(c.id);
    if (both) return box.current!.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus({ preventScroll: true });
    Object.assign(state.current, { turn: { by: 'app', at: Date.now() }, keys: true });
    keysTo.current = 'terminal';
    draw((n) => n + 1);
    if (led || field) s.onGo({ kind: 'chat', id: c.id });
  };
  useEffect(() => {
    const again = () => {
      if (wantsTerminal(c.id)) toTerminal();
      else if (look()) draw((n) => n + 1);
    };
    again();
    if (!waits && !by) return;
    const timer = setInterval(again, 250);
    return () => clearInterval(timer);
  });

  // The face that he turned to has the keys, except when it opened with this chat: then its own field takes them. When it turned by
  // itself, only what had them here and is hidden now gives them on: beside the terminal, not into it.
  const keysTo = useRef<Face | null>(null);
  const was = useRef(face);
  useLayoutEffect(() => {
    const turned = was.current !== face;
    was.current = face;
    const byHim = keysTo.current === face;
    keysTo.current = null;
    const at = document.activeElement;
    if (!byHim && (!turned || both || !(!at || at === document.body || box.current!.contains(at)))) return;
    box.current!.querySelector<HTMLElement>(face === 'chat' ? '.say textarea' : byHim ? '.xterm-helper-textarea' : '.s-term')?.focus({ preventScroll: true });
  });

  useEffect(() => {
    const at = field && box.current!.querySelector<HTMLTextAreaElement>('.say textarea');
    if (!at) return;
    at.focus({ preventScroll: true });
    at.setSelectionRange(at.value.length, at.value.length);
  }, [thing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cmd+T turns it, also from inside the CLI: the one key that the window takes from it.
  const flip = useRef(() => {});
  flip.current = () => {
    if (!both) return turn(face === 'chat' ? 'terminal' : 'chat');
    const inside = document.activeElement?.closest('.s-term');
    box.current?.querySelector<HTMLElement>(inside ? '.say textarea' : '.xterm-helper-textarea')?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!screen) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 't' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector('dialog[open]') || box.current?.closest('[inert]')) return;
      e.preventDefault();
      e.stopPropagation();
      flip.current();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [screen]);

  const asks = waits || by === 'app' || asksOnScreen(c); // nothing of the app's goes into its line
  const own = face === 'terminal' && !both; // the terminal has the questions and the prompt itself
  const ground = THEMES[useLook().theme].background; // goes on below it, where nothing is said
  return (
    <Frame
      s={s}
      thing={thing}
      name={nameOf(c)}
      who={
        <>
          <OnAccount model={model} c={c} />
          <span title={c.cwd}>{placeOf(model, c)}</span>
        </>
      }
      ways={
        <>
          <ChatMenu model={model} c={c} run={run} onMerge={s.onMerge} onRemove={s.onRemove} />
          <IconButton icon="full" aria-pressed={s.whole} label={s.whole ? 'Beside the page' : 'Whole window'} title={s.whole ? 'Beside the page (Esc)' : 'Whole window'} onClick={() => (openedByHim(c.id), s.onWhole(!s.whole))} />
        </>
      }
      about={
        <>
          {!own && <Words words={aroundOf(model, c)} onGo={s.onGo} />}
          <ToldLine s={s} c={c} />
          <WatchedLines s={s} c={c} />
        </>
      }
      below={screen && !both && <Faces face={face} onTurn={turn} />}
    >
      <div className="s-chat cp" ref={box} data-both={both ? (his ? 'his' : true) : undefined} style={both ? ({ '--term': `${his ? Math.max(s.width, wide) : s.width}px` } as React.CSSProperties) : undefined}>
        <div className="s-said" data-led={thing.seq !== undefined || undefined} hidden={own} role="log" aria-live="off" aria-label={`What ${nameOf(c)} and you wrote`}>
          <Conversation key={thing.seq ?? ''} model={model} c={c} run={run} place={thing.seq} words={thing.words} mem={lineIn({ kind: 'chat', id: c.id })} onGo={s.onGo} />
        </div>
        {terminal && (
          <div className="s-term" tabIndex={-1} hidden={!own && !both} data-waits={asks || may || undefined} aria-label={`The terminal of ${nameOf(c)}`} onKeyDownCapture={() => (state.current.turn = { ...state.current.turn, at: Date.now() })}>
            <Screen model={model} c={c} run={run} rests={rests} draft={own && !asks ? draft : ''} onDrafted={s.onDrafted} onAnswered={s.onAnswered} onWide={setWide} mayTakeKeys={() => state.current.keys || !(asks || may || state.current.asked)}>
              <p className="s-none">What it said and did stands in the chat.</p>
            </Screen>
          </div>
        )}
        <Know model={model} c={c} run={run} goOn={s.goOn} inTerminal={own} onTerminal={toTerminal} />
        {!own && <AskedThere {...{ s, c }} />}
        {!own && !both && c.asksTrust && (
          <div className="s-asks">
            <AsksTrust model={model} c={c} run={run} />
          </div>
        )}
        <div className="s-write" style={own && c.runs === 'screen' ? { background: ground } : undefined}>
          <ChatFoot model={model} c={c} run={run} goOn={s.goOn} draft={own ? '' : draft} onDrafted={s.onDrafted} onAnswered={s.onAnswered} onApp={s.onApp} own={own} />
        </div>
      </div>
    </Frame>
  );
}

function Faces({ face, onTurn }: { face: Face; onTurn(to: Face): void }) {
  return (
    <div className="s-views" role="group" aria-label="Show as">
      {(['terminal', 'chat'] as const).map((f) => (
        <button key={f} type="button" aria-pressed={f === face} title={f === face ? undefined : `${f === 'chat' ? 'What was said' : 'Its real terminal'} (⌘T)`} onClick={() => onTurn(f)}>
          {f === 'chat' ? 'Chat' : 'Terminal'}
        </button>
      ))}
    </div>
  );
}

// What a chat asks that runs outside the app: the same question, to be answered there.
function AskedThere({ s, c }: { s: SideProps; c: Chat }) {
  const asks = c.words?.asks;
  if (!asks || c.closedAt || !(c.found || c.openElsewhere) || s.model.offline) return null;
  const since = ago(asks.at, s.model.now);
  return (
    <section className="s-asks" aria-label="It asks you">
      <div className="k-ask">
        <p className="k-top">
          <b>It asks you</b>
          <span>{since === 'now' ? 'just now' : `${since} ago`}</span>
        </p>
        <h3>{asks.text}</h3>
      </div>
    </section>
  );
}
