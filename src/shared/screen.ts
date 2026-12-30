// Which chats run on a screen of their own. The engine asks at each start, the window for a chat that does not run.
import type { AppState, Chat, Project, Provider } from './protocol.js';

// agy asks in each folder it does not know whether the user trusts it. A Gemini chat in a task's worktree, which is new each
// time, would wait for the user there: only one in the project's own folder gets a screen.
export const startsOnScreen = (own: AppState['ownScreen'], provider: Provider, chat: Pick<Chat, 'cwd'>, project: Pick<Project, 'repoPath'> | undefined): boolean =>
  provider !== 'local' && own[provider] && (provider !== 'gemini' || chat.cwd === project?.repoPath);

// The user's own terminal that this chat runs in, as far as he lets the app show it. Only to look at.
export const hisTerminal = (c: Pick<Chat, 'terminal' | 'found' | 'openElsewhere' | 'closedAt'>): Chat['terminal'] => ((c.found || c.openElsewhere) && !c.closedAt ? c.terminal : undefined);

// Does this chat show on a screen of its own? One that does not run would get one when it starts.
export function hasOwnScreen(app: Pick<AppState, 'ownScreen' | 'accounts' | 'removedAccounts' | 'projects'>, c: Chat): boolean {
  if (hisTerminal(c)) return true;
  if (c.openElsewhere || c.found) return false;
  if (c.runs) return c.runs === 'screen';
  const its = (a: { id: string }) => a.id === c.accountId;
  return startsOnScreen(app.ownScreen, (app.accounts.find(its) ?? app.removedAccounts?.find(its))?.provider ?? 'claude', c, app.projects.find((p) => p.id === c.projectId));
}
