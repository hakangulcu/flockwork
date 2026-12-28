// What stands on the card of a chat that does not simply work or rest: it asks him, is at its limit, failed, is stuck or was
// stopped. The words, and what each button does. Pure; Over.tsx draws it.
import type { Chat, Id } from '../../../../shared/protocol';
import { IN_TERMINAL, OPEN_TERMINAL, asksInTerminal } from '../../../chatNow';
import { openTerminal } from '../../../state/opened';
import { clockOf } from '../../../calm/parts';
import { MAKING } from '../../../both/words';
import { limitWords } from '../../../accountWords';
import { waitsForHim } from '../../../counts';
import { needCards } from '../../../home';
import { Model, alternateModel, answersTo, freeMoveAccount, lastStep, type OpenQuestion, type Pending } from '../../../model';
import { readWith } from '../../../requestAbout';
import type { ChatActs } from '../../chatItems';
import type { TrustAsk } from '../../../trust';
import { wantOf } from '../../scene';
import { clean } from '../wings/text';

export type OverActs = ChatActs & {
  onReply(id: Id, requestId: string, answers: Record<string, string> | null): void | Promise<boolean>; // to a question; null: he skips it
  onTrust(ask: TrustAsk): void | Promise<boolean>; // he trusts the project
};

export interface Press {
  is: 'allow' | 'main' | 'other';
  filled?: true;
  label: string;
  title?: string;
  go(): void | Promise<boolean>; // false: the engine did not take it
}
// What he answered: it stands on the card until the chat goes on.
export interface Told {
  text: string;
  at: number;
  of: string; // the request
  state: Chat['state']; // of the chat then
}
// Not once something else is asked there.
export const stillTold = (told: Told, c: Chat, open: string | undefined, now: number): boolean => (open ? open === told.of : c.state === told.state && !c.screenWaits) && now - told.at < 30_000;

export interface Over {
  tone: 'asks' | 'limit' | 'failed' | 'silent' | 'stopped';
  key: string; // of what is asked or wrong: a press that was meant for something else does nothing
  word: string; // what it wants, in a few words
  said: string; // what the chat said last, when it asks nothing
  text: string; // the whole question, the words of the error
  place: string; // where a request runs
  pending: Pending | null; // what it asks to do, to be shown whole
  facts: readonly string[]; // what the app knows that it does: all of them stand there before Allow
  ask: OpenQuestion | null;
  trust: TrustAsk | null; // whether its project is trusted: the card says all of it (Trust.tsx)
  of: number; // so many requests wait, this one first
  beside: string; // what the button does, where there is room for it
  notes: string[]; // quieter: what the app does by itself, who else waits
  presses: Press[]; // when all of it can be read on the card
  cut: Press[]; // when it cannot: the first one opens the side, where all of it stands
}

// "at 16:46", "on Thursday at 09:00", "on 3 Jan at 09:00"
export function whenOf(iso: string, now: number): string {
  const at = new Date(iso);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = !days ? '' : days > 0 && days < 7 ? `on ${at.toLocaleDateString('en', { weekday: 'long' })} ` : `on ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} `;
  return `${day}at ${clockOf(iso)}`;
}

const NONE = { word: '', said: '', text: '', place: '', pending: null, facts: [], ask: null, trust: null, of: 1, beside: '', notes: [], presses: [], cut: [] };

// Up to two answers that stand beside each other in one row of a card: a press on one is the answer. More or longer ones, those
// with a second line, for which a card has no room, and several questions stand in the side.
export function shortAnswers({ questions: [q, ...more] }: OpenQuestion): readonly { label: string }[] {
  if (!q || more.length || q.multiSelect || q.options.length > 2 || q.options.some((o) => o.description.trim())) return [];
  return q.options.reduce((n, o) => n + o.label.length, 0) <= 30 ? q.options : [];
}

export function lastSaid(model: Model, id: Id): string {
  const last = model.linesOf(id).findLast((e) => e.item.type === 'assistant_text')?.item;
  return last?.type === 'assistant_text' ? clean(last.text.slice(0, 4000)) : '';
}

// What stands on its card while another chat waits longer and there is no room for both: what it asks in few words, no button.
export function foldedOf({ model }: OverActs, c: Chat): string {
  const card = needCards(model, [c])[0];
  if (!card) return '';
  const about = card.pending?.input as { description?: unknown } | undefined;
  const what = typeof about?.description === 'string' && about.description.trim() ? about.description : card.text;
  return clean([!card.ask && !card.trust && (card.kind === 'permission' && !card.pending && asksInTerminal(c) ? IN_TERMINAL : card.kind !== 'cut' && card.word), what].filter(Boolean).join(': '));
}

export function overOf(acts: OverActs, c: Chat): Over | null {
  const { model } = acts;
  if (model.offline) return null;
  const ours = !c.found && !c.openElsewhere; // what runs outside the app is only shown
  const said = lastSaid(model, c.id);
  if (c.state === 'stopped' && ours) return { ...NONE, said, tone: 'stopped', key: 'stopped', notes: [c.stopping ? 'It is stopping.' : 'It keeps what it knew. Write to it to go on.'] };
  const card = wantOf(model, c) && needCards(model, [c])[0];
  if (!card) return null;
  const over: Over = { ...NONE, tone: 'asks', key: card.kind, word: card.word, text: card.text };
  const waits = card.waits ? [card.waits] : [];
  const { open, asks } = model.infoOf(c);
  const [request] = open;

  if (card.pending && request) {
    const { requestId } = request;
    const { place, facts } = readWith(c.cwd, request);
    const no = () => acts.onAnswer(c.id, requestId, false);
    const says = answersTo(request.tool);
    return {
      ...over,
      word: ['Bash', 'run_command'].includes(request.tool) ? '' : card.word, // a command says itself what it is
      key: [requestId, place, ...facts].join(' '), // git may answer while it is open: then he reads again
      text: '',
      place,
      facts,
      pending: request,
      of: open.length,
      notes: open.length > 1 ? [] : waits,
      presses: [
        { is: 'allow', label: says.yes, go: () => acts.onAnswer(c.id, requestId, true) },
        { is: 'other', label: says.no, go: no },
      ],
      cut: [
        { is: 'main', label: 'Read all of it', go: () => acts.onOpenChat(c.id) },
        { is: 'other', label: says.no === 'Deny' ? 'Do not allow' : says.no, go: no },
      ],
    };
  }
  if (card.ask) {
    const { requestId, questions } = card.ask;
    const all: Press = { is: 'main', label: 'Answer', go: () => acts.onOpenChat(c.id) };
    // It still asks, until both have their answer. A press here would end what is being made, and he has not read that it does.
    if (c.both?.requestId === requestId && c.both.making) return { ...over, key: requestId, word: '', ask: card.ask, of: asks.length, notes: [MAKING] };
    const short = shortAnswers(card.ask).map(({ label }): Press => ({ is: 'other', label, go: () => acts.onReply(c.id, requestId, { [questions[0]!.question]: label }) }));
    return { ...over, key: requestId, word: '', ask: card.ask, of: asks.length, notes: asks.length > 1 ? [] : waits, presses: short.length ? short : [all], cut: [all] };
  }
  if (card.kind === 'permission' && asksInTerminal(c)) return { ...over, word: IN_TERMINAL, notes: waits, presses: [{ is: 'main', filled: true, label: OPEN_TERMINAL, go: () => (openTerminal(c.id), acts.onOpenChat(c.id)) }] };
  if (card.trust) return { ...over, key: card.trust.key, word: '', text: '', trust: card.trust };
  const look: Press = { is: 'main', label: ours && card.kind === 'question' ? 'Answer' : 'See what it asks', go: () => acts.onOpenChat(c.id) };
  switch (card.kind) {
    case 'crashed':
      return { ...over, tone: 'failed', word: '', beside: card.can ? `keeps its work${waitsForHim(model, c) ? ', waits for you' : ''}` : '', notes: waits, presses: card.can ? [{ is: 'main', label: 'Restart', title: 'Starts its CLI again', go: () => acts.onRestart(c.id) }] : [] };
    case 'stuck': {
      // For how long stands on the card, in its first row (wings/world.ts); where he cannot stop it the card says all of it.
      if (!card.can && !waits.length) return null;
      return { ...over, tone: 'silent', word: '', text: lastStep(c), notes: waits, presses: card.can ? [{ is: 'main', label: 'Stop', title: 'Ends its turn. It keeps what it knew: write to it to go on.', go: () => acts.onStop(c.id) }] : [] };
    }
    case 'limit': {
      const limit = limitOf(acts, c, ours);
      return { ...over, said, tone: 'limit', word: '', ...limit, notes: [...limit.notes, ...waits] };
    }
    case 'cut': // the app quit in the middle of its turn: the word stands at the top of the card
      return { ...over, word: '', notes: waits, presses: [{ ...look, label: 'Open the chat' }] };
    default:
      return { ...over, word: card.kind === 'question' && ours ? '' : card.word, notes: waits, presses: [look] };
  }
}

// What waits in it, what the app does by itself, and what he can do now.
function limitOf({ model, ...acts }: OverActs, c: Chat, ours: boolean): Pick<Over, 'text' | 'notes' | 'presses'> {
  const { says, next } = limitWords(model, c);
  const presses: Press[] = [];
  const to = ours ? freeMoveAccount(model, c) : null;
  const alt = ours ? alternateModel(model, c) : null;
  if (to) presses.push({ is: 'main', label: `Move to ${to.name}`, title: `Goes on now on ${to.name}`, go: () => acts.onMove(c.id, to.id) });
  if (alt) presses.push({ is: to ? 'other' : 'main', label: `Use ${alt.label}`, title: `Goes on now with ${alt.label} on ${model.account(c.accountId).name}`, go: () => acts.onSwitchModel(c.id, alt.id) });
  if (ours && !presses.length) presses.push({ is: 'other', label: 'Open limit settings', title: 'Choose what chats do when an account is used up', go: () => acts.onRules(c.id) });
  const n = model.app.messages.filter((m) => m.to === c.id && m.status === 'queued').length;
  const notes = [n > 0 && `${n === 1 ? 'One message waits' : `${n} messages wait`} for it.`, ours && !to && !alt && 'No other account is free now.'].filter((x): x is string => !!x);
  return { text: `${says} ${next}`, notes, presses };
}
