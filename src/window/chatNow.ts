// What the head of a chat offers and what stands under it, whatever view is open: the one thing to do now, and what the user
// must know. Pure.
import { span } from '../shared/describe';
import type { Account, Chat, ModelInfo } from '../shared/protocol';
import { Model, alternateModel, awaitsAnswer, freeMoveAccount, isQuiet, isRunning, modelLimitLabel, resetTime, stepText } from './model';

export type Now =
  | { do: 'stop'; filled: boolean }
  | { do: 'restart' | 'go_on' }
  | { do: 'move'; to: Account }
  | { do: 'model'; to: ModelInfo };

export const canStop = (c: Chat): boolean => !c.openElsewhere && !c.found && c.state !== 'stopped' && c.state !== 'crashed';

// Null: nothing presses. A chat at rest can still be stopped, in the menu.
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
  if (!canStop(c)) return null;
  if (isQuiet(c)) return { do: 'stop', filled: !awaitsAnswer(c) };
  return isRunning(c) || awaitsAnswer(c) || c.screenWaits ? { do: 'stop', filled: false } : null;
}

export interface Alert {
  key: 'quiet' | 'crashed' | 'limit' | 'screen' | 'cut';
  tone: 'needs' | 'stuck';
  text: string;
  model?: ModelInfo; // go on with this one, beside what the head offers
}

const ended = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);

export function alertsOf(model: Model, c: Chat): Alert[] {
  if (model.offline) return [];
  const out: Alert[] = [];
  if (isQuiet(c)) out.push({ key: 'quiet', tone: 'stuck', text: `Nothing new for ${span(model.now - Date.parse(c.quietSince!)).replace(/ min$/, ' minutes')}.${c.step ? ` Last step: ${stepText(c)}` : ''}` });
  if (c.found) return out; // the rest it says where it is open
  if (c.state === 'crashed') {
    const why = model.transcripts[c.id]?.findLast((e) => e.item.type === 'error')?.item;
    out.push({ key: 'crashed', tone: 'stuck', text: `${why?.type === 'error' ? ended(`Crashed: ${why.text}`) : 'It crashed.'} After a restart it still knows what it knew.` });
  }
  if (c.state === 'account_limit') {
    const at = model.limitReset(c);
    const name = model.account(c.accountId).name;
    const other = alternateModel(model, c);
    const now = nowOf(model, c);
    out.push({
      key: 'limit',
      tone: 'stuck',
      text: `${c.limitModel ? `${modelLimitLabel(c.limitModel)} on ${name}` : name} is at its limit${at ? `, resets ${resetTime(at, model.now)}` : ', and nobody has said until when'}.`,
      ...(other && now?.do === 'move' ? { model: other } : {}),
    });
  }
  if (c.screenWaits) out.push({ key: 'screen', tone: 'needs', text: c.screenWaits });
  const cut = /Cut off when the app quit[^·]*/.exec(model.infoOf(c).doing);
  if (cut) out.push({ key: 'cut', tone: 'needs', text: ended(cut[0]) });
  return out;
}

// What it does now, at the end of the conversation: nothing for a chat at rest.
export function doingNow(model: Model, c: Chat): { text: string; since: string | null } | null {
  if (model.offline) return null;
  const waits = /^(\d+) messages? waits?/.exec(model.infoOf(c).doing);
  if (waits) return { text: `${waits[0]} for its next turn`, since: null };
  switch (model.sign(c)) {
    case 'working':
      return { text: stepText(c) ?? (c.state === 'working' ? model.label(c) : model.infoOf(c).doing), since: c.step?.since ?? null };
    case 'chat':
    case 'starting':
    case 'stopping':
      return { text: model.label(c), since: null };
    default:
      return null;
  }
}
