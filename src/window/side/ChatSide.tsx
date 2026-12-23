// A chat, near: its conversation and, behind it, its real terminal; what presses; where he writes. In the whole window both faces
// stand side by side. All parts are those that the app had: only the frame is new.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat } from '../../shared/protocol';
import { nameOf } from '../../shared/says';
import { ChatFoot } from '../calm/chat/ChatFoot';
import { Conversation } from '../calm/chat/Conversation';
import { ChatMenu } from '../calm/find/ChatMenu';
import { Know } from '../components/ChatView';
import { Screen, hasScreen, useFollowed } from '../components/Screen';
import { IconButton } from '../components/parts';
import { AsksTrust } from '../components/Trust';
import { ago } from '../model';
import { openedByHim } from '../state/opened';
import { useSession } from '../state/session';
import { aroundOf, placeOf } from './around';
import { Frame, OnAccount, Words, type SideProps } from './parts';
import { lineIn } from './places';
import type { Thing } from './thing';

type Face = 'chat' | 'terminal';

export function ChatSide({ s, thing, c }: { s: SideProps; thing: Extract<Thing, { kind: 'chat' }>; c: Chat }) {
  const { model, run } = s;
  const [chosen, setChosen] = useSession<Face>('side:face', 'chat'); // what he chose last holds for the next chat
  const screen = hasScreen(model, c);
  // One that asks for his trust opens on its screen: there he sees what it asks. Until he turns it.
  const [shown, setShown] = useState({ id: c.id, asks: !!c.asksTrust });
  if (shown.id !== c.id) setShown({ id: c.id, asks: !!c.asksTrust });
  const face: Face = screen && thing.seq === undefined ? (shown.asks ? 'terminal' : chosen) : 'chat';
  const both = s.whole && screen;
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
    setShown({ id: c.id, asks: false });
    if (thing.seq !== undefined) s.onGo({ kind: 'chat', id: c.id });
  };

  // The face that he turned to has the keys, except when it opened with this chat: then its own field takes them.
  const was = useRef(face);
  useLayoutEffect(() => {
    if (was.current === face) return;
    was.current = face;
    box.current?.querySelector<HTMLElement>(face === 'terminal' ? '.xterm-helper-textarea' : '.say textarea')?.focus({ preventScroll: true });
  }, [face]);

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
      if (e.key.toLowerCase() !== 't' || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      e.stopPropagation();
      flip.current();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [screen]);

  const own = face === 'terminal' && !both; // the terminal has the questions and the prompt itself
  const draft = s.draft?.chatId === c.id ? s.draft.text : '';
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
      about={<Words words={aroundOf(model, c)} onGo={s.onGo} />}
      below={screen && !both && <Faces face={face} onTurn={turn} />}
    >
      <div className="s-chat cp" ref={box} data-both={both || undefined} style={both ? ({ '--term': `${s.width}px` } as React.CSSProperties) : undefined}>
        <div className="s-said" data-led={thing.seq !== undefined || undefined} hidden={own} role="log" aria-live="off" aria-label={`What ${nameOf(c)} and you wrote`}>
          <Conversation key={thing.seq ?? ''} model={model} c={c} run={run} place={thing.seq} mem={lineIn({ kind: 'chat', id: c.id })} onGo={s.onGo} />
        </div>
        {terminal && (
          <div className="s-term" hidden={!own && !both} aria-label={`The terminal of ${nameOf(c)}`}>
            <Screen model={model} c={c} run={run} rests={rests} draft={own ? draft : ''} onDrafted={s.onDrafted} onAnswered={s.onAnswered}>
              <p className="s-none">What it said and did stands in the chat.</p>
            </Screen>
          </div>
        )}
        <Know model={model} c={c} run={run} goOn={s.goOn} />
        <AskedThere {...{ s, c }} />
        {!own && !both && c.asksTrust && (
          <div className="s-asks">
            <AsksTrust model={model} c={c} run={run} />
          </div>
        )}
        <div className="s-write">
          <ChatFoot model={model} c={c} run={run} goOn={s.goOn} draft={own ? '' : draft} onDrafted={s.onDrafted} onAnswered={s.onAnswered} onApp={s.onApp} own={own} />
        </div>
      </div>
    </Frame>
  );
}

function Faces({ face, onTurn }: { face: Face; onTurn(to: Face): void }) {
  return (
    <div className="s-faces" role="group" aria-label="Show as">
      {(['chat', 'terminal'] as const).map((f) => (
        <button key={f} type="button" aria-pressed={f === face} title={f === face ? undefined : `${f === 'chat' ? 'What was said' : 'Its real terminal'} (⌘T)`} onClick={() => onTurn(f)}>
          {f === 'chat' ? 'Chat' : 'Terminal'}
          {f === 'chat' && face === 'terminal' && <kbd>⌘T</kbd>}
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
