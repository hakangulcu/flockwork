// Between which accounts a wall (Keep separate) has to be open for a chat.
import { usedAccount, type Account, type Chat, type Id, type RemovedAccount } from '../shared/protocol.js';

export type Side = Id | Pick<Chat, 'accountId' | 'found' | 'runsOn'>;

const UNKNOWN = ''; // an account that the app does not have

// The account whose folder holds its session, and the one that it uses. Where nobody knows that one: every account of the
// same provider, also those that the user took out of the app, and one that it never had.
export function accountsBehind(side: Side, accounts: Iterable<Account | RemovedAccount>): Id[] {
  if (typeof side === 'string') return [side];
  const used = usedAccount(side);
  if (used) return [...new Set([side.accountId, used])];
  const all = [...accounts];
  const provider = all.find((a) => a.id === side.accountId)?.provider;
  return [...new Set([side.accountId, ...all.filter((a) => a.provider === provider).map((a) => a.id), UNKNOWN])];
}
