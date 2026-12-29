// What a command calls the conversation that it starts with a CLI: the name behind `--name`, the word that a script gets with
// `new`, or the file that the prompt comes from or the answer goes to. Only a name that says something of this one conversation:
// not "prompt.md", nothing that only the shell knows, and none where the command starts two. Pure.
import { RUNS_CLI, runsIn } from './called.js';
import { commandIn } from './started.js';

export const SHELL = /^\S*sh\s+(?:-\w+\s+)*-\w*c\s/;
const HEREDOC = /(<<-?\s*(['"\\]?)(\w+)\2[^\n]*)\n(?:[^]*?\n)??\s*\3(?=\s*(?:\n|$))/g;
const TOKENS = /(?:"(?:\\[^]|[^"\\])*"|'[^']*'|\\[^]|[^\s"'\\])+/g;
const PROMPT = /^(?:-p|--print|--prompt|-m|--message)(?:=|$)/;
const NAMES = /^--(?:name|label|title)(?:=([^]*))?$/;
const FROM = /^(?:-f|--file|--prompt-file|--input)(?:=([^]*))?$/;
const TO = /^(?:-o|--output)(?:=([^]*))?$/;
const VERB = /^(?:new|start|open|create|ask|continue|resume)$/;
const SCRIPT = /\.(?:py|[cm]?[jt]s|sh|rb|pl)$|(?:^|\/)[\w.-]*(?:agy|claude)[\w.-]*$/;
const WORD = /^\p{L}[\p{L}\p{N}._-]{1,59}$/u;
// What many such files are called.
const COMMON = /^(?:prompts?|questions?|answers?|asks?|briefs?|messages?|msg|inputs?|out|outputs?|in|results?|responses?|repl(?:y|ies)|tasks?|te?mp|texts?|files?|logs?|drafts?|final|new|my|the|notes?|gemini|agy|claude|models?|rounds?|turns?|runs?|tests?|first|second|third|last)$/i;

const bare = (token: string): string => token.replace(/^(['"])([^]*)\1$/, '$2');
const known = (value: string | undefined): string | null => {
  const name = bare(value ?? '').trim();
  return name && name.length <= 60 && !/[$`*{}\n]/.test(name) ? name : null;
};
// A file whose name has two words, and one of them of its own.
const fileName = (value: string | undefined): string | null => {
  const name = known(value)?.split('/').at(-1)!.replace(/\.\w{1,5}$/, '');
  const words = name?.split(/[-_.\s]+/).filter((w) => /\p{L}{2}/u.test(w)) ?? [];
  return words.length > 1 && words.some((w) => !COMMON.test(w.replace(/\d+$/, ''))) ? name! : null;
};

// One run of a CLI or of a script around it. quoted: as a shell reads it, so that a prompt is one word; in the list of processes
// it ends nowhere.
function nameIn(run: string, quoted: boolean): string | null {
  const words = run.match(TOKENS) ?? [];
  const files: { in?: string; out?: string } = {};
  for (let i = 0; i < words.length; i++) {
    const [word, next] = [words[i]!, words[i + 1]];
    if (PROMPT.test(word)) {
      if (!quoted) break;
      const text = word.includes('=') ? word.slice(word.indexOf('=') + 1) : words[++i];
      files.in ??= /^"?\$\((?:cat\s+|<\s*)([^\s)]+)\s*\)"?$/.exec(text ?? '')?.[1];
      continue;
    }
    const named = NAMES.exec(word);
    const name = named ? known(named[1] ?? next) : VERB.test(word) && i && SCRIPT.test(words[i - 1]!) && WORD.test(next ?? '') ? next! : null;
    if (name) return name;
    const [from, to] = [FROM.exec(word), TO.exec(word)];
    if (from) files.in ??= from[1] ?? next;
    else if (to) files.out ??= to[1] ?? next;
    else if (quoted && /^1?>{1,2}[^&]|^1?>{1,2}$/.test(word)) files.out ??= word.replace(/^1?>{1,2}/, '') || next;
    else if (quoted && /^<(?!<)/.test(word)) files.in ??= word.slice(1) || next;
  }
  return fileName(files.in) ?? fileName(files.out);
}

// In a command as a chat ran it. In a shell only what runs a CLI counts, not what it writes to a file before.
export function nameInShell(command: string): string | null {
  const runs = runsIn(command.replace(HEREDOC, '$1')).filter((run) => RUNS_CLI.test(run) && !/^[\s({]*cd\s/.test(run)); // a folder can be called so too
  const names = new Set(runs.map((run) => nameIn(run, true)));
  return names.size === 1 ? [...names][0]! : null;
}

// The command that a shell of a CLI runs, from its line in the list of processes. Claude Code puts it in single quotes.
export const shellText = (line: string): string => commandIn(line).replace(/^'([^]*)'\s*$/, '$1').replace(/'(?:"'"|\\')'/g, "'");

// Does it say which conversation it is for: by a name, or by the file of the prompt? null: a word that only the shell knows.
export const tellsWhich = (words: readonly (string | null)[]): boolean =>
  words.some((word, i) => {
    const next = words[i + 1];
    if (!word) return false;
    const of = NAMES.exec(word) ?? FROM.exec(word);
    return of ? !!(of[1] || next) : VERB.test(word) && SCRIPT.test(words[i - 1] ?? '') && WORD.test(next ?? '');
  });

// commands: those that stand above the CLI as the list of processes shows them, the nearest first.
export function nameOfRun(commands: readonly string[]): string | null {
  for (const command of commands) {
    const shown = command.replaceAll('\\012', '\n').replaceAll('\\011', '\t');
    const name = SHELL.test(shown) ? nameInShell(shellText(shown)) : nameIn(shown, false);
    if (name) return name;
  }
  return null;
}
