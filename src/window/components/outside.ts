// The chats of this Mac that Import can bring in, asked for account by account: one that does not answer is named, and the
// others still show.
import type { Account, ExistingChat } from '../../shared/protocol';
import type { Run } from './chat';

export interface Outside {
  chats: ExistingChat[]; // the last used first
  unread: { account: Account; why: string }[];
}

export async function outsideChats(run: Run, accounts: readonly Account[]): Promise<Outside> {
  const unread: Outside['unread'] = [];
  const lists = await Promise.all(
    accounts
      .filter((a) => a.installed !== false)
      .map((account) =>
        run({ type: 'list_existing_chats', accountId: account.id }, false).then(
          (data) => (Array.isArray(data) ? (data as ExistingChat[]) : []),
          (e: unknown) => {
            unread.push({ account, why: e instanceof Error ? e.message : String(e) });
            return [];
          },
        ),
      ),
  );
  return { chats: lists.flat().sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)), unread };
}
