// What the user or an agent wrote, without what Claude Code puts around it for the model. Pure.
// - A paste stands in <pasted_content id="1">…</pasted_content id="1">: its text stays, behind the words that they typed beside it.
// - A line typed with "!" (<bash-input>), and what it printed, is no order to the chat: '' when there is nothing else.
const SHELL = /^\s*<bash-(input|stdout|stderr)>[^]*?(?:<\/bash-\1>|$)/;
const PASTE = /(?:^|\n)[^\S\n]*<pasted_content id="([^"\n]*)">\n?([^]*?)(?:\n?[^\S\n]*<\/pasted_content(?: id="\1")?>|$)/g; // a long text can be cut before its end

export function withoutShell(text: string): string {
  let rest = text;
  while (SHELL.test(rest)) rest = rest.replace(SHELL, '');
  return rest;
}

export function ownWords(text: string): string {
  const rest = withoutShell(text);
  const pasted: string[] = [];
  const typed = rest.replace(PASTE, (_all, _id, inside: string) => (pasted.push(inside.trim()), '\n'));
  if (!pasted.length) return rest === text ? text : rest.trim();
  return [typed.trim(), ...pasted].filter(Boolean).join('\n\n');
}

// An answer without the note that somebody else's text may be in it: a tag, and mostly one paragraph for the model that reads it.
const NOTE = /(?:^|\n)[^\S\n]*(?:<|&lt;)artifact-content-authored-by-others\/(?:>|&gt;)(?:\s*(?:This agent read|The (?:result|summary) (?:below|above) may relay|The summarized conversation included|The session that sent this message has handled) Artifact content[^\n]*)?/g;
export const withoutNote = (text: string): string => (text.includes('artifact-content-authored-by-others') ? text.replace(NOTE, '').trim() : text);

// Words that were kept before the tags were known.
export const hasTags = (text: string): boolean => /<(?:bash-(?:input|stdout|stderr)|pasted_content|artifact-content-authored-by-others)\b/.test(text);
