// What the user typed and has not sent yet, under a name for each field: it stands there again after a restart. It goes when it was
// sent and the engine took it, when he empties the field, and 14 days after his last word in it. It may hold anything he pastes, so
// it is only in the window's own storage and never in a line of a log. Pasted images are not kept.
import { useCallback, useSyncExternalStore } from 'react';
import type { Id, UserQuestion } from '../../shared/protocol';
import { namesOf, read, write } from './sizes';

const PREFIX = 'draft:';
const LASTS = 14 * 24 * 3600_000;
const EVERY = 1000; // at most one time to write in this

const shown = new Map<string, unknown>(); // what the fields on screen have
const waits = new Map<string, unknown>(); // to be written; null: to be dropped
const away = new Map<string, { text: unknown }>(); // sent, and the engine has not said yet that it has it
const fields = new Map<string, Set<() => void>>();

const isEmpty = (v: unknown): boolean => v === '' || v === null || v === undefined || v === false || (typeof v === 'object' && Object.values(v).every(isEmpty));

function stored(key: string): unknown {
  if (waits.has(key)) return waits.get(key);
  const was = read(PREFIX + key) as { at?: unknown; value?: unknown } | null;
  return typeof was?.at === 'number' && Date.now() - was.at < LASTS ? was.value : null;
}
const valueOf = (key: string): unknown => (shown.has(key) ? shown.get(key) : away.has(key) ? '' : stored(key));

let last = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let composed: EventTarget | null = null; // the field in which letters are being put together (Japanese, an accent)
const composing = () => !!composed && (composed as Node).isConnected && document.activeElement === composed;

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!waits.size) return;
  last = Date.now();
  for (const [key, value] of waits) write(PREFIX + key, isEmpty(value) ? null : { at: last, value });
  waits.clear();
}
function later(): void {
  if (timer || !waits.size || composing()) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (!composing()) flush();
  }, Math.max(0, last + EVERY - Date.now()));
}

function show(key: string, value: unknown): void {
  shown.set(key, value);
  fields.get(key)?.forEach((f) => f());
  if (!fields.get(key)?.size) shown.delete(key);
}
// What stands in a field of words now.
export const draftOf = (key: string): string => {
  const value = valueOf(key);
  return typeof value === 'string' ? value : '';
};
export function setDraft(key: string, value: unknown): void {
  away.delete(key);
  waits.set(key, value);
  show(key, value);
  later();
}

// What the field of a chat takes as more than a message: a line for his shell, or a command of the chat's CLI or of the app.
export const forShell = (draft: string): boolean => draft.startsWith('!');
export const isCommand = (draft: string): boolean => forShell(draft.trimStart()) || draft.trimStart().startsWith('/');

// Words that the app puts there for him, below what stands there already, and once. They can be those of an agent, so they never go into
// his shell or behind a command: before one of those they stand first, and all of it is a message.
export function addToDraft(key: string, words: string): void {
  const now = valueOf(key);
  const was = typeof now === 'string' && now.trim() ? now : '';
  if (was.includes(words.trimEnd()) && !isCommand(was)) return;
  setDraft(key, !was ? words : isCommand(was) ? `${words.trimEnd()}\n\n${was}` : `${was.trimEnd()}\n\n${words}`);
}

// It is on its way: the field is empty at once, but the text stays kept until the engine has taken it. Refused: it is in the field
// again, unless he has written something else there since.
export function sendDraft(key: string): { taken(): void; refused(): void } {
  const sent = { text: valueOf(key) };
  away.set(key, sent);
  show(key, '');
  return {
    taken: () => {
      if (away.get(key) !== sent) return;
      away.delete(key);
      waits.set(key, null);
      later();
    },
    refused: () => {
      if (away.get(key) === sent || isEmpty(valueOf(key))) setDraft(key, sent.text);
    },
  };
}

// Every draft whose name begins so (the fields of a dialog that was closed), but for those in `keep`.
export function forgetDrafts(prefix: string, keep: readonly string[] = []): void {
  const all = [...namesOf(PREFIX).map((k) => k.slice(PREFIX.length)), ...waits.keys(), ...shown.keys()];
  for (const key of new Set(all)) if (key.startsWith(prefix) && !keep.includes(key)) setDraft(key, null);
}

// These words went out from a field that stayed as it was: their drafts go, unless he has written something else there since.
export function forgetSent(sent: Readonly<Record<string, string>>): void {
  const all = Object.keys(sent);
  if (all.every((key) => [null, undefined, sent[key]].includes(valueOf(key) as string))) for (const key of all) setDraft(key, null);
}

export function useDraft<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const subscribe = useCallback(
    (f: () => void) => {
      const all = fields.get(key) ?? new Set();
      fields.set(key, all.add(f));
      return () => {
        all.delete(f);
        if (all.size) return;
        fields.delete(key);
        shown.delete(key);
        later(); // the letters that were being put together went with the field
      };
    },
    [key],
  );
  // The same object each time, as React asks for it: of a field on screen.
  const now = () => {
    if (!shown.has(key)) shown.set(key, valueOf(key));
    return shown.get(key);
  };
  const value = useSyncExternalStore(subscribe, now, () => valueOf(key));
  const set = useCallback((next: T | ((prev: T) => T)) => setDraft(key, typeof next === 'function' ? (next as (p: T) => T)((valueOf(key) ?? initial) as T) : next), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [(value ?? initial) as T, set];
}

export const composerOf = (chatId: Id): string => `composer:${chatId}`;
// His own words to a question. By what it asks, not by its number: a chat that went on after a restart asks anew.
export const ownWords = (chatId: Id, questions: readonly Pick<UserQuestion, 'question'>[]): string => `own:${chatId}:${questions.map((q) => q.question).join('\n')}`;

// Do words of his stand in the field of this chat, or in his own answer to what it asks?
export const writesTo = (chatId: Id): boolean => !isEmpty(valueOf(composerOf(chatId))) || [...shown].some(([key, value]) => key.startsWith(`own:${chatId}:`) && !isEmpty(value));

// Once, as the window opens. A draft of a chat that is gone waits here too, and nothing offers it.
for (const key of namesOf(PREFIX)) if (stored(key.slice(PREFIX.length)) === null) write(key, null);
if (globalThis.document) {
  document.addEventListener('compositionstart', (e) => (composed = e.target), true);
  document.addEventListener('compositionend', () => ((composed = null), later()), true);
  addEventListener('pagehide', flush);
  // The app ends without a word to the page: before Cmd+Q comes the Cmd, and before the Dock's menu another window.
  addEventListener('keydown', (e) => e.key === 'Meta' && !composing() && flush(), true);
  addEventListener('blur', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}
