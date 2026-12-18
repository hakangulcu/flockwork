// What the CLIs draw on their own screens, on its way from the engine to the terminal that shows it: no part of the app's
// state, as it comes many times a second and only the terminal can read it.
import type { EngineEvent, Id } from '../../shared/protocol';

export type Drawn = Extract<EngineEvent, { type: 'screen' }>;

// null: the window was connected anew, so the screen has to be opened again.
const listeners = new Map<Id, Set<(drawn: Drawn | null) => void>>();

// Takes every event of the engine.
export function takeScreen(e: EngineEvent): void {
  if (e.type === 'screen') for (const l of listeners.get(e.chatId) ?? []) l(e);
  else if (e.type === 'snapshot') for (const all of listeners.values()) for (const l of all) l(null);
}

export function onScreen(chatId: Id, listener: (drawn: Drawn | null) => void): () => void {
  const all = listeners.get(chatId) ?? new Set();
  listeners.set(chatId, all.add(listener));
  return () => void all.delete(listener);
}
