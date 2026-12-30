// What can be done with a chat, in the menu of its card.
import type { Chat, TrailOf } from '../../shared/protocol';
import type { MenuItem } from '../components/parts';
import { alternateModel, answersTo, freeMoveAccount, wantsTo } from '../model';
import { inAuto } from '../chatSettings';
import { NEXT } from '../state/pages';
import type { MapProps } from './MapView';
import { wantOf } from './scene';

export type ChatActs = Pick<MapProps, 'model' | 'onOpenChat' | 'onFullChat' | 'onOpenAgent' | 'onAnswer' | 'onStop' | 'onRestart' | 'onMove' | 'onSwitchModel' | 'onRules' | 'onRemove' | 'onContinue'>;

export function chatItems(p: ChatActs, c: Chat, openTrail: (of: TrailOf) => void): MenuItem[] {
  const next = c.state === 'account_limit' ? freeMoveAccount(p.model, c) : null;
  const alt = c.state === 'account_limit' && c.limitModel ? alternateModel(p.model, c) : null;
  const asks = (!c.found && p.model.infoOf(c).open[0]) || null;
  const items: (MenuItem | false | null | undefined)[] = [
    { label: 'Open', onPick: () => p.onOpenChat(c.id) },
    asks && { label: answersTo(asks.tool).no, title: `Wants to ${wantsTo(asks.tool, asks.input)}`, onPick: () => p.onAnswer(c.id, asks.requestId, false) },
    { label: 'Full size', title: NEXT ? undefined : 'Or a double click on its card', onPick: () => p.onFullChat(c.id) },
    { label: 'What happened', title: `What happened ${NEXT ? 'on its branch, or, without one' : 'in its task, or, outside a task'}, between its last order and the result`, onPick: () => openTrail({ chatId: c.id }) },
    !!c.agents?.length && { label: 'Its agents', onPick: () => p.onOpenAgent(c.id, null) },
    c.found ? { label: c.closedAt ? 'Continue here' : 'Continue here…', title: c.closedAt ? `Goes on with it in the app, on its real screen. ${inAuto('It then runs', p.model.app.policy)}`.trim() : 'Shows the ways to go on here', onPick: () => (c.closedAt ? p.onContinue(c.id) : p.onOpenChat(c.id)) } : null,
    wantOf(p.model, c) === 'stuck' && !c.found && !c.openElsewhere && { label: 'Stop', title: 'Ends its turn. It keeps what it knew: write to it to go on.', onPick: () => p.onStop(c.id) },
    c.state === 'crashed' && { label: 'Restart', title: 'Starts its CLI again; the chat keeps what it knew', onPick: () => p.onRestart(c.id) },
    alt && { label: `Use ${alt.label}`, onPick: () => p.onSwitchModel(c.id, alt.id) },
    next && { label: `Move to ${next.name}`, onPick: () => p.onMove(c.id, next.id) },
    c.state === 'account_limit' && { label: 'Settings for limits', title: 'Choose what chats do when an account is used up', onPick: () => p.onRules(c.id) },
    'line',
    { label: 'Remove', title: `Takes it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.`, onPick: () => p.onRemove(c.id) },
  ];
  return items.filter((x): x is MenuItem => !!x);
}
