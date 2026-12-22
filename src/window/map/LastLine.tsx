// The last line of an area: what the user can do for the chat that wants something, else what a chat of it wrote to another,
// and how many chats are not shown.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { RequestButton } from '../components/AllowButton';
import { Button, IconButton } from '../components/parts';
import { Model, alternateModel, freeMoveAccount, modelLimitLabel } from '../model';
import { Asks } from './Asks';
import type { MapActs } from './MapView';
import { NAME_W, fitsIn } from './layout';
import { saysOf, wantOf, type AreaData, type AreaState, type Talk } from './scene';

export function LastLine({ model, a, state, hidden, talk, talks, showAll, act }: { model: Model; a: AreaData; state: AreaState; hidden: readonly Id[]; talk: Talk | undefined; talks: number; showAll: boolean; act: MapActs }) {
  // The chat that has the line keeps it while it wants something: no button changes under the mouse.
  const [at, setAt] = useState<Id | null>(null);
  const c = state.wants.find((x) => x.id === at) ?? state.wants[0];
  const now = c?.id ?? null;
  useEffect(() => setAt(now), [now]);
  const more = state.wants.length - 1;
  return (
    <footer>
      {c ? (
        <>
          <Wants key={c.id} model={model} c={c} name={more > 0 ? c.name : null} act={act} />
          {more > 0 && (
            <Button title={state.wants.map((x) => `${x.name}: ${saysOf(model, x)}`).join('\n')} onClick={() => setAt(state.wants[(state.wants.indexOf(c) + 1) % state.wants.length]!.id)}>
              {more} more
            </Button>
          )}
        </>
      ) : talk ? (
        <button className="talk" title={`${talk.text}${talks ? `\nAnd ${talks} more: choose a chat to see its own` : ''}\nClick to read it`} onClick={() => act.message(talk.message.id)}>
          {talk.text}
        </button>
      ) : !a.chats.length ? (
        <>
          <span className="none">No chats yet</span>
          <Button kind="filled" onClick={() => act.newChat(a.task!.id)}>
            New chat
          </Button>
        </>
      ) : null}
      {a.kind === 'loose' && (hidden.length > 0 || showAll) && (
        <button className="lnk quiet" title={showAll ? 'Only those in which something happens' : hidden.map((id) => model.chat(id)?.name).join('\n')} onClick={() => act.showAll(a.key)}>
          {showAll ? 'Fewer' : `${hidden.length} ${state.wants.length || state.since === null ? 'more' : 'quiet'}`}
        </button>
      )}
    </footer>
  );
}

// The buttons for one chat, the most useful first, then its name when others want something too, and what else there is to
// say. The buttons start at the left whoever they are for, so that they do not slide under the mouse, and none takes a press
// just after it came. Those without room are in "…", the menu of the chat.
export function Acts({ buttons, name, onMore, children }: { buttons: ReactElement[]; name: string | null; onMore(e: MouseEvent): void; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(buttons.length);
  const all = buttons.map((b) => b.key).join();
  useLayoutEffect(() => {
    const el = ref.current!;
    const spans = [...el.querySelectorAll<HTMLElement>(':scope>span:not(.none)')];
    const b = el.querySelector<HTMLElement>(':scope>b');
    const look = () => {
      const least = b ? Math.min(b.scrollWidth, NAME_W) : 0; // so much of the name always shows
      if (b) b.style.minWidth = `${least}px`;
      setFits(fitsIn(spans.map((x) => x.firstElementChild!.scrollWidth), el.clientWidth - 8, least));
    };
    look();
    const ro = new ResizeObserver(look);
    for (const x of [el, ...spans]) ro.observe(x);
    return () => ro.disconnect();
  }, [all, name]);
  return (
    <div className="acts" ref={ref}>
      {buttons.map((b, i) => (
        <span key={b.key} inert={i >= fits}>
          {b}
        </span>
      ))}
      {fits < buttons.length && <IconButton icon="more" label="What else can be done" title="More" aria-haspopup="menu" onClick={onMore} />}
      {name && <b key={name}>{name}</b>}
      {children}
    </div>
  );
}

function Wants({ model, c, name, act }: { model: Model; c: Chat; name: string | null; act: MapActs }) {
  const want = wantOf(model, c);
  const onMore = (e: MouseEvent) => act.menu(e, c);
  const button = (label: string, onPress: () => void, title?: string) => (
    <RequestButton key={label} requestKey={`${c.id}:${want}`} title={title} onPress={onPress}>
      {label}
    </RequestButton>
  );
  const look = button(want === 'question' && !c.found && !c.openElsewhere ? 'Answer' : 'Look', () => act.open(c));
  const p = want === 'permission' && model.infoOf(c).open[0];
  if (p) return <Asks key={p.requestId} id={c.id} p={p} of={model.infoOf(c).open.length} name={name} onMore={onMore} onAnswer={(allow) => act.answer(c, p.requestId, allow)} />;
  const buttons = [look];
  let says = '';
  if (want === 'stuck' && !c.found && !c.openElsewhere) buttons.push(button('Stop', () => act.stop(c), 'Ends its turn. It keeps what it knew: write to it to go on.'));
  if (want === 'crashed') buttons.unshift(button('Restart', () => act.restart(c), 'Starts its CLI again; the chat keeps what it knew'));
  if (want === 'limit') {
    const next = freeMoveAccount(model, c);
    const alt = c.limitModel ? alternateModel(model, c) : null;
    const what = c.limitModel ? modelLimitLabel(c.limitModel) : null;
    buttons.pop();
    if (alt) buttons.push(button(`Use ${alt.label}`, () => act.switchModel(c, alt.id), `Goes on with ${alt.label} on ${model.account(c.accountId).name}`));
    if (next) buttons.push(button(`Move to ${next.name}`, () => act.move(c, next.id), `Moves this chat to ${next.name}${what ? `, where ${what} still has room` : ''}`));
    if (!buttons.length) says = 'No other account free';
    buttons.push(button('Settings', () => act.rules(c), 'Choose what chats do when an account is full'));
  }
  return (
    <Acts buttons={buttons} name={name} onMore={onMore}>
      {says && <span className="none">{says}</span>}
    </Acts>
  );
}
