// Which chats run on a screen of their own. The engine asks at each start, the window for a chat that does not run.
import type { AppState, Chat, Project, Provider } from './protocol.js';

// agy asks in each folder it does not know whether the user trusts it. A Gemini chat in a task's worktree, which is new each
// time, would wait for the user there: only one in the project's own folder gets a screen.
export const startsOnScreen = (own: AppState['ownScreen'], provider: Provider, chat: Pick<Chat, 'cwd'>, project: Pick<Project, 'repoPath'> | undefined): boolean =>
  provider !== 'local' && own[provider] && (provider !== 'gemini' || chat.cwd === project?.repoPath);
