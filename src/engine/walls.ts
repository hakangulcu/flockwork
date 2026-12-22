// Between which accounts a wall (Keep separate) has to be open for a chat.
import { usedAccount, type Account, type Chat, type Id } from '../shared/protocol.js';

const UNKNOWN = ''; // an account that the app does not have

// The account whose folder holds its session, and the one that it uses. Where nobody knows that one: every account of the
// same provider, and one that is not in the app.
export function accountsBehind(side: Chat | Id, accounts: Iterable<Account>): Id[] {
  if (typeof side === 'string') return [side];
  const used = usedAccount(side);
  if (used) return [...new Set([side.accountId, used])];
  const all = [...accounts];
  const provider = all.find((a) => a.id === side.accountId)?.provider;
  return [...new Set([side.accountId, ...all.filter((a) => a.provider === provider).map((a) => a.id), UNKNOWN])];
}
