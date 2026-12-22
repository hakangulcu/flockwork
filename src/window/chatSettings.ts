// What can be set on a chat, for the menu in its head: each setting with its choices, what a choice sends, and why it cannot
// be changed now. Pure.
import { permissionLabel } from '../shared/local';
import { usedAccount, type AppState, type Chat } from '../shared/protocol';
import { accountText } from './accountWords';
import { onlyAnswers } from '../shared/ranks';
import { Model, accountBlocked, effectiveRules, isWorking, jobsText, tok } from './model';
import type { Choice } from './slash';

// agy 1.6.0 has no mode that asks before every shell command: its strictest ("default") asks before edits, and runs the
// commands the user's own agy permission settings allow (git add and commit ran unasked for tester E).
export const GEMINI_ASK_FIRST = 'Gemini asks before file edits; shell commands your agy settings allow run without asking.';
// "It runs in Auto, …", where the company's rules do not forbid that. Else nothing.
export const inAuto = (says: string, policy: AppState['policy']): string => (policy?.noAuto ? '' : `${says} in Auto, so it does not ask you before each command.`);
export const ACCEPT_EDITS_NOTE = 'Accept edits lets Claude Code edit files and run simple file commands inside the folder without asking; other shell commands still ask.';

export interface Setting {
  name: 'Account' | 'Model' | 'Effort' | 'Permissions';
  value: string;
  choices: (Omit<Choice, 'done'> & { done?: string })[]; // done: what to say then
  off: string | null; // why it cannot be changed now
  note: string | null; // what a change means
}

export function settingsOf(model: Model, c: Chat): Setting[] {
  const a = model.account(c.accountId);
  const readOnly = c.found || c.openElsewhere ? 'Read only while it is open elsewhere.' : null;
  return [accountOf(model, c, readOnly), modelOf(model, c, readOnly), effortOf(model, c, readOnly), permissionsOf(c, a.provider, readOnly)];
}

function accountOf(model: Model, c: Chat, readOnly: string | null): Setting {
  const a = model.account(c.accountId);
  const rules = effectiveRules(model.app.rules, c.projectId, c.taskId);
  const offered = model.usableAccounts.filter((x) => !accountBlocked(rules, x));
  const manages = model.managed(c.id).length > 0;
  const allowed = offered.filter((x) => !manages || !onlyAnswers(x));
  const accounts = allowed.some((x) => x.id === a.id) ? allowed : [a, ...allowed];
  const others = accounts.filter((x) => x.id !== a.id);
  const isLocal = a.provider === 'local';
  const alone = a.provider === 'grok' || a.provider === 'codex'; // no chat moves by itself between two accounts of these
  const hasSame = !isLocal && !alone && others.some((x) => x.provider === a.provider);
  const hasOther = isLocal || alone ? others.length > 0 : others.some((x) => x.provider !== a.provider);
  const hint = !others.length
    ? null
    : hasSame && hasOther
      ? `Another ${a.provider === 'claude' ? 'Claude' : 'Gemini'} account copies the session, with the whole conversation and the files read in it; switching providers starts fresh with a summary.`
      : hasSame
        ? 'Copies the session to the new account, with the whole conversation and the files read in it.'
        : 'Starts fresh on the new account with a summary of this chat.';
  const local = allowed.length < offered.length ? 'It manages chats, so it cannot move to a local model: hand over its master role first.' : null;
  return {
    name: 'Account',
    value: accountText(model, c),
    choices: accounts.map((x) => ({ value: x.id, label: x.name, note: x.plan && x.plan !== x.name ? x.plan : undefined, now: x.id === usedAccount(c), body: { type: 'move_chat_account', chatId: c.id, accountId: x.id }, done: `Moved ${c.name} to ${x.name}` })),
    off: readOnly ?? (isWorking(c) || c.state === 'asked_you' ? 'Wait for its turn to end, or stop it first.' : !others.length ? 'No other allowed account is available.' : null),
    note: [hint, local].filter(Boolean).join(' ') || null,
  };
}

function modelOf(model: Model, c: Chat, readOnly: string | null): Setting {
  const a = model.account(c.accountId);
  // A model read from disk ("claude-opus-5-5") shows by its label.
  const models = a.models.some((m) => m.id === c.model) ? a.models : [{ id: c.model, label: model.modelLabel(c) }, ...a.models];
  return {
    name: 'Model',
    value: model.modelLabel(c),
    choices: models.map((m) => ({ value: m.id, label: m.label, now: m.id === c.model, body: { type: 'set_model', chatId: c.id, model: m.id } })),
    off: readOnly,
    note: 'A new model re-reads the whole chat.',
  };
}

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function effortOf(model: Model, c: Chat, readOnly: string | null): Setting {
  const offered = model.modelInfo(c)?.efforts ?? [];
  const efforts = offered.length && c.effort && !offered.includes(c.effort) ? [c.effort, ...offered] : offered;
  return {
    name: 'Effort',
    value: c.effort ? capital(c.effort) : offered.length ? 'Default' : 'Not offered',
    choices: efforts.map((x) => ({ value: x, label: capital(x), now: x === c.effort, body: { type: 'set_effort', chatId: c.id, effort: x } })),
    off: readOnly ?? (offered.length ? null : `${model.modelLabel(c)} has no effort to set.`),
    note: null,
  };
}

function permissionsOf(c: Chat, provider: string, readOnly: string | null): Setting {
  const modes = [provider !== 'local' && 'auto', provider !== 'gemini' && 'accept_edits', 'manual'].filter((x) => x !== false) as Chat['permissionMode'][];
  const notes = { auto: 'It works on its own.', accept_edits: ACCEPT_EDITS_NOTE, manual: provider === 'gemini' ? GEMINI_ASK_FIRST : 'It asks before it changes something.' };
  return {
    name: 'Permissions',
    value: permissionLabel(c.permissionMode),
    choices: modes.map((mode) => ({ value: mode, label: permissionLabel(mode), note: notes[mode], now: mode === c.permissionMode, body: { type: 'set_permission_mode', chatId: c.id, mode } })),
    off: readOnly,
    note: null,
  };
}

// While a menu is open its lines never move: one that no longer applies stays in its place, greyed, and one that is new comes
// when the menu opens again.
export const keptLines = <T extends { key: string; off?: boolean }>(first: readonly T[], now: readonly T[]): T[] => first.map((x) => now.find((y) => y.key === x.key) ?? { ...x, off: true });

// How full its memory is. Nobody knows how much fits of a model that no chat of the app has run on yet: then only what it holds.
export function memoryOf(model: Model, c: Chat): { text: string; pct: number | null; more: string } {
  const pct = model.ctxPct(c);
  const heat = model.heat(c);
  return {
    pct,
    text: pct !== null ? `${pct}% full` : c.contextTokens ? `Holds ${tok(c.contextTokens)} tokens` : 'Not known yet',
    more: [
      `${jobsText(model.infoOf(c).jobs)} so far.`,
      heat === 'warm' ? 'The next message is cheap: its cache still holds.' : heat === 'cold' ? 'The next message reads the whole chat again at full price.' : '',
    ].filter(Boolean).join(' '),
  };
}

// The chat that should take over work a master gave to a new chat: another chat under the same master, preferably on
// another account.
export function mergeTarget(model: Model, c: Chat): Chat | undefined {
  if (!c.parentId || !c.openReason) return undefined;
  const sibs = model.kids(c.parentId).filter((k) => k.id !== c.id && k.state !== 'stopped' && model.live(k));
  return sibs.find((k) => k.accountId !== c.accountId) ?? sibs[0];
}

// Who can take over the chats that it manages: one in the same place, in the same task, or another shared chat for a shared
// one. The engine refuses any other. Null: it manages none.
export function heirsOf(model: Model, c: Chat): Chat[] | null {
  if (!model.kids(c.id).some((x) => model.live(x))) return null;
  return model.chats.filter(
    (x) => x.projectId === c.projectId && x.taskId === c.taskId && x.id !== c.id && model.live(x) && x.state !== 'stopped' && x.state !== 'crashed' && !onlyAnswers(model.account(x.accountId)),
  );
}
