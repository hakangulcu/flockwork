// Who may give work: the user and chats on frontier models. A chat on a local model only answers, and manages no chat.

import type { Provider } from './protocol.js';

export const onlyAnswers = (account: { provider: Provider } | undefined): boolean => account?.provider === 'local';

export const RANKS_RULE = 'Local models only answer. They give no work to Claude, Gemini or each other.';
