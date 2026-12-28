// What the panel of a chat says and offers whatever tab is open: what the user must know, the one thing to do now, and what
// runs, with Stop. And whose words the text field takes. Pure.
import { span } from '../shared/describe';
import type { Account, Chat, ModelInfo } from '../shared/protocol';
import { Model, ago, alternateModel, asksThere, awaitsAnswer, freeMoveAccount, isQuiet, isRunning, stepText, type ChatInfo } from './model';
import { BEHIND, canceledThere, failedFor, silentFor } from '../shared/says';
import { limitSays, limitWords } from './accountWords';
import { asSettings } from './settingsName';
import { NEXT } from './state/pages';

export type Now =
  | { do: 'restart' | 'go_on' }
  | { do: 'move'; to: Account }
  | { do: 'model'; to: ModelInfo };

// Stop is there only while something runs that the app can end. urgent: nothing came from it for long.
export function stopOf(c: Chat): { urgent: boolean } | null {
  if (c.closedAt || c.found || c.openElsewhere || !(isRunning(c) || awaitsAnswer(c))) return null;
  return { urgent: isQuiet(c) && !awaitsAnswer(c) };
}

// Null: nothing presses.
export function nowOf(model: Model, c: Chat): Now | null {
  if (c.found) return { do: 'go_on' };
  if (c.openElsewhere) return null;
  if (c.state === 'crashed') return { do: 'restart' };
  if (c.state === 'account_limit') {
    const to = freeMoveAccount(model, c);
    if (to) return { do: 'move', to };
    const other = alternateModel(model, c);
    if (other) return { do: 'model', to: other };
  }
  return null;
}

// While the chat asks the user something, the engine takes what they write as the answer to its oldest question. What is
// asked shows one at a time, requests first: a question that a request still hides gets no answer from the text field.
export function answerTo(info: Pick<ChatInfo, 'open' | 'asks'>): { requestId: string; hidden: boolean; says: string } | null {
  const [ask] = info.asks;
  if (!ask) return null;
  if (info.open.length) return { requestId: ask.requestId, hidden: true, says: 'Allow or deny the request first' };
  const [q, more] = ask.questions;
  const says = !q ? 'Or write your own answer' : more ? `Or answer all ${ask.questions.length} questions here in your own words` : `Or write your own answer to “${q.question.length > 80 ? `${q.question.slice(0, 80)}…` : q.question}”`;
  return { requestId: ask.requestId, hidden: false, says };
}

export interface Alert {
  key: 'quiet' | 'crashed' | 'limit' | 'screen' | 'cut';
  tone?: 'needs' | 'stuck'; // none: nothing waits for him
  text: string;
  model?: ModelInfo; // go on with this one, beside the thing to do now
}

// A chat whose CLI asks something in its terminal. Whether its project is trusted has words of its own (Trust.tsx).
export const IN_TERMINAL = 'Waits in its terminal';
export const OPEN_TERMINAL = 'Open its terminal';
const HERE = 'Waits for you here. Click the terminal to answer.'; // the keys stand beside it
export const asksInTerminal = (c: Chat): c is Chat & { screenWaits: string } => !!c.screenWaits && !c.asksTrust;

const ended = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);

// Silent and used up: red in the earlier look only. There is nothing to answer.
const STILL: Pick<Alert, 'tone'> = NEXT ? {} : { tone: 'stuck' };

export function alertsOf(model: Model, c: Chat): Alert[] {
  if (model.offline) return [];
  const out: Alert[] = [];
  if (isQuiet(c)) out.push({ key: 'quiet', ...STILL, text: `${silentFor(span(model.now - Date.parse(c.quietSince!)).replace(/ min$/, ' minutes'))}.${c.step ? ` Last step: ${stepText(c)}` : ''}` });
  if (c.found) return out; // the rest it says where it is open
  if (c.state === 'crashed') {
    const why = model.linesOf(c.id).findLast((e) => e.item.type === 'error')?.item;
    out.push({ key: 'crashed', tone: 'stuck', text: `${why?.type === 'error' ? ended(failedFor(asSettings(why.text))) : failedFor(null)} After a restart it still knows what it knew.` });
  }
  if (c.state === 'account_limit') {
    const { says, next } = limitWords(model, c);
    const other = alternateModel(model, c);
    const now = nowOf(model, c);
    out.push({
      key: 'limit',
      ...STILL,
      text: `${says} ${next}`,
      ...(other && now?.do === 'move' ? { model: other } : {}),
    });
  }
  if (asksInTerminal(c)) out.push({ key: 'screen', tone: 'needs', text: asSettings(c.screenWaits) });
  const cut = /Cut off when the app quit[^·]*/.exec(model.infoOf(c).doing);
  if (cut) out.push({ key: 'cut', ...(model.cutOff(c) ? { tone: 'needs' as const } : {}), text: ended(cut[0]) });
  return out;
}

// What it does now, or how it rests, above the text field. own: its terminal shows, and the bar with what it waits for does not:
// then the line says it, after `word`.
export function doingNow(model: Model, c: Chat, own = false): { word?: string; text: string; since: string | null } {
  if (model.offline) return { text: model.label(c), since: null };
  if (asksInTerminal(c)) return own ? { word: HERE, text: asSettings(c.screenWaits), since: null } : { text: IN_TERMINAL, since: null };
  if (own && c.runs === 'screen' && awaitsAnswer(c)) return { word: HERE, text: model.infoOf(c).doing, since: null };
  const waits = /^(\d+) messages? waits?/.exec(model.infoOf(c).doing);
  if (waits) return { text: `${waits[0]} for its next turn`, since: null };
  if (c.asksTrust) return { text: BEHIND, since: null }; // the question stands above it (Trust.tsx)
  switch (model.sign(c)) {
    case 'working':
    case 'quiet':
      return { text: stepText(c) ?? (c.state === 'working' ? model.label(c) : model.infoOf(c).doing), since: c.step?.since ?? null };
    case 'you': // also one at its limit that nothing ends
      return { text: c.state === 'account_limit' && !asksThere(c) ? limitSays(model, c) : model.infoOf(c).doing, since: null };
    case 'done':
    case 'unread': {
      const when = c.lastTurnAt && ago(c.lastTurnAt, model.now);
      return { text: `Finished${when ? (when === 'now' ? ' just now' : ` ${when} ago`) : ''}${c.state === 'finished_unread' ? ', not read yet' : ''}`, since: null };
    }
    case 'cut': // what became of his message stands above it
      return { text: model.word(c), since: null };
    case 'limit': // which model, where only that is used up, stands above it
      return { text: limitSays(model, c), since: null };
    case 'stopped': {
      const at = canceledThere(c);
      const when = at && ago(at, model.now);
      return { text: !when ? model.label(c) : when === 'now' ? 'Stopped just now' : `Stopped ${when} ago`, since: null };
    }
    default:
      return { text: model.label(c), since: null };
  }
}
