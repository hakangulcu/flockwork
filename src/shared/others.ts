// What others wrote, for a message to a CLI and for the place where the user reads it before: the same words in both. Besides what
// cannot be seen (literal.ts) it marks, with a sign that can be seen, what the CLI on its own screen takes for a wish of the user.
// Claude Code puts a file's content in place of an `@path` in a prompt, without a tool call and so without asking: at the beginning,
// after a space and after some signs, which differ from place to place in it. So here after everything but a letter or a digit.
// And some words choose how it works, wherever they stand.
import { literal } from './literal.js';

export const othersWords = (text: string): string =>
  literal(text)
    .replace(/(?<![\p{L}\p{N}])@/gu, '\\@')
    .replace(/\bultra(?=(?:code|think|review)\b)/gi, '$&\\');

// The same for a name, which is one line.
export const othersName = (name: string): string => othersWords(name.replace(/\s+/g, ' '));
