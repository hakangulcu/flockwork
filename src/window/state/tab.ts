// What of a chat shows: the tab that the user chose last, also in the next chat, when that chat has it.
import type { Chat, Id } from '../../shared/protocol';

export type Tab = 'chat' | 'terminal' | 'agents' | 'happened';

// without: the chat that had no agents while they were the choice. It stays on its terminal when some come: nothing turns
// under the user's hands.
export const tabOf = (chosen: Tab, c: Pick<Chat, 'id' | 'agents'> | undefined, without: Id | null): Tab => (chosen === 'agents' && (!c?.agents?.length || c.id === without) ? 'terminal' : chosen);
