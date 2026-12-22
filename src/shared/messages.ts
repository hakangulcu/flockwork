// Which messages the window gets with the engine's state, and keeps.
import type { Message } from './protocol.js';

// The newest ones; the user reads older ones on demand.
export const NEWEST_MESSAGES = 500;

// It waits for a chat's answer, or for the next turn of the chat it is to. The window keeps it however old it is. The app's
// own notes wait too, but nobody waits for them.
export const stillWaits = (m: Message): boolean => m.from !== 'app' && ((m.kind === 'ask' && m.status === 'delivered') || (m.kind !== 'shell' && m.status === 'queued'));
