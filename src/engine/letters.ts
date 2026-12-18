// What keeps a chat from writing as the app. The app marks what it puts into a chat with lines like "[Note from the app]"
// and "[From chat ...]", and chats are told that those count: a name or a message must not be able to hold one.

const ODD = /[\p{Cc}\u2028\u2029[\]]+/gu;

// Why a chat, task, project or account cannot have this name, or null.
export function nameProblem(name: string): string | null {
  return name.search(ODD) < 0 ? null : 'A name cannot hold line breaks, other control characters or square brackets.';
}

// A name from elsewhere (a session's title, accounts.json, from before names were checked), safe inside a marker line.
export const plainName = (name: string): string => name.replace(ODD, ' ').replace(/ +/g, ' ').trim();

// A line that opens like one of the app's markers, whatever signs stand before it. One already quoted is left alone.
const MARKER = /(?<=^|[\n\r\v\f\x85\u2028\u2029])(?=[^\p{L}\p{N}[>\n\r\v\f\x85\u2028\u2029]*\[\s*(?:from chat|note from the app|from the app|answer to your ask|your ask, ticket|for the user)\b)/giu;

// A chat's own text as another chat gets it: such a line becomes a quote, the rest stays as it is.
export const quoteMarkers = (text: string): string => text.replace(MARKER, '> ');
