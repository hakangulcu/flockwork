// What the user can do for a chat that wants something, on its card.
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import type { Chat } from '../../shared/protocol';
import { RequestButton } from '../components/AllowButton';
import { shortName } from '../components/icons';
import { IconButton } from '../components/parts';
import { Model, alternateModel, freeMoveAccount, modelLimitLabel } from '../model';
import { Asks } from './Asks';
import type { MapActs } from './MapView';
import { fitsIn } from './card';
import { wantOf } from './scene';

export function Wants({ model, c, act }: { model: Model; c: Chat; act: Pick<MapActs, 'open' | 'menu' | 'answer' | 'stop' | 'restart' | 'move' | 'switchModel' | 'rules'> }) {
  const want = wantOf(model, c);
  const onMore = (e: MouseEvent) => act.menu(e, c);
  const button = (label: string, onPress: () => void, title?: string) => (
    <RequestButton small key={label} requestKey={`${c.id}:${want}`} title={title} onPress={onPress}>
      {label}
    </RequestButton>
  );
  const look = button(want === 'question' && !c.found && !c.openElsewhere ? 'Answer' : 'Look', () => act.open(c));
  const p = want === 'permission' && model.infoOf(c).open[0];
  if (p) return <Asks key={p.requestId} id={c.id} cwd={c.cwd} p={p} of={model.infoOf(c).open.length} onMore={onMore} onAnswer={(allow) => act.answer(c, p.requestId, allow)} />;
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
    if (next) buttons.push(button(`Move to ${shortName(next, model.accounts)}`, () => act.move(c, next.id), `Moves this chat to ${next.name}${what ? `, where ${what} still has room` : ''}`));
    if (!buttons.length) says = 'No other account free';
    buttons.push(button('Settings', () => act.rules(c), 'Choose what chats do when an account is used up'));
  }
  return (
    <Acts buttons={buttons} onMore={onMore}>
      {says && <span className="none">{says}</span>}
    </Acts>
  );
}

// The buttons for one chat, the most useful first. They start at the left, so that they do not slide under the mouse, and none
// takes a press just after it came. Those without room are in "…", the menu of the chat.
export function Acts({ buttons, onMore, children }: { buttons: ReactElement[]; onMore(e: MouseEvent): void; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(buttons.length);
  const all = buttons.map((b) => b.key).join();
  useLayoutEffect(() => {
    const el = ref.current!;
    const spans = [...el.querySelectorAll<HTMLElement>(':scope>span:not(.none)')];
    const look = () => setFits(fitsIn(spans.map((x) => x.firstElementChild!.scrollWidth), el.clientWidth));
    look();
    const ro = new ResizeObserver(look);
    for (const x of [el, ...spans]) ro.observe(x);
    return () => ro.disconnect();
  }, [all]);
  return (
    <div className="acts" ref={ref}>
      {buttons.map((b, i) => (
        <span key={b.key} inert={i >= fits}>
          {b}
        </span>
      ))}
      {fits < buttons.length && <IconButton small icon="more" label="What else can be done" title="More" aria-haspopup="menu" onClick={onMore} />}
      {children}
    </div>
  );
}
