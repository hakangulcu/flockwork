// The app's own hint "ask it first", which holds a chat's subagent back once (Engine.nudge). It comes back as the result of a
// call that failed, but nothing went wrong: no page shows or counts it as a failure.

// How the hint begins. Lines of older versions are known by the same words: change them only together with what reads them.
export const heldFor = (chat: string): string => `[From the app] Not started yet. "${chat}" seems to know this already, ask it first:\n`;
const HELD = /^(?:PreToolUse:(?:Agent|Task) hook error: )?\[From the app\] Not started yet\. "(.+)" seems to know this already, ask it first:\n/; // Claude writes its own words before it

// Of the result of a call that starts a subagent: who may know it, when the app held it back. Null: it did not.
export function heldBack({ ok, text }: { ok: boolean; text: string }): string | null {
  const chat = ok ? undefined : HELD.exec(text)?.[1];
  if (!chat) return null;
  return `${/^[0-9a-f-]{36}$/.test(chat) ? 'Another chat' : `"${chat}"`} may know it already`; // two chats with one name are told apart by their ids
}
