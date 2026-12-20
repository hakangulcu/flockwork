// What the CLIs draw on their own screens, on its way from the engine to the terminal that shows it: no part of the app's
// state, as it comes many times a second and only the terminal can read it.
// Also holds ephemeral sign-in URLs in memory only while sign-in runs (never stored or logged).
import type { EngineEvent, Id } from '../../shared/protocol';

export type Drawn = Extract<EngineEvent, { type: 'screen' }>;
export type AuthDrawn = Extract<EngineEvent, { type: 'auth_screen' }>;

// null: the window was connected anew, so the screen has to be opened again.
const listeners = new Map<Id, Set<(drawn: Drawn | null) => void>>();
const authListeners = new Map<Id, Set<(drawn: AuthDrawn | null) => void>>();
const authUrls = new Map<Id, string>();
const authUrlListeners = new Map<Id, Set<(url: string | null) => void>>();

const notifyAuthUrl = (accountId: Id, url: string | null) => {
  for (const l of authUrlListeners.get(accountId) ?? []) l(url);
};

// Takes every event of the engine.
export function takeScreen(e: EngineEvent): void {
  if (e.type === 'screen') for (const l of listeners.get(e.chatId) ?? []) l(e);
  else if (e.type === 'auth_screen') for (const l of authListeners.get(e.accountId) ?? []) l(e);
  else if (e.type === 'auth_url') {
    authUrls.set(e.accountId, e.url);
    notifyAuthUrl(e.accountId, e.url);
  } else if (e.type === 'account_auth_done') {
    if (authUrls.delete(e.accountId)) notifyAuthUrl(e.accountId, null);
  } else if (e.type === 'account' && e.account.auth?.kind !== 'signing_in') {
    if (authUrls.delete(e.account.id)) notifyAuthUrl(e.account.id, null);
  } else if (e.type === 'snapshot') {
    for (const all of listeners.values()) for (const l of all) l(null);
    for (const all of authListeners.values()) for (const l of all) l(null);
    const active = new Set(e.state.accounts.filter((a) => a.auth?.kind === 'signing_in').map((a) => a.id));
    for (const id of [...authUrls.keys()]) {
      if (!active.has(id)) {
        authUrls.delete(id);
        notifyAuthUrl(id, null);
      }
    }
  }
}

export function currentAuthUrl(accountId: Id): string | null {
  return authUrls.get(accountId) ?? null;
}

export function onAuthUrl(accountId: Id, listener: (url: string | null) => void): () => void {
  const all = authUrlListeners.get(accountId) ?? new Set();
  authUrlListeners.set(accountId, all.add(listener));
  return () => void all.delete(listener);
}

export function onScreen(chatId: Id, listener: (drawn: Drawn | null) => void): () => void {
  const all = listeners.get(chatId) ?? new Set();
  listeners.set(chatId, all.add(listener));
  return () => void all.delete(listener);
}

export function onAuthScreen(accountId: Id, listener: (drawn: AuthDrawn | null) => void): () => void {
  const all = authListeners.get(accountId) ?? new Set();
  authListeners.set(accountId, all.add(listener));
  return () => void all.delete(listener);
}
