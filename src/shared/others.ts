// What others wrote, for a message to a CLI and for the place where the user reads it before: the same words in both. Besides what
// cannot be seen (literal.ts) it marks, with a sign that can be seen, what the CLI on its own screen takes for a wish of the user.
// Claude Code puts a file's content in place of an `@path` in a prompt, without a tool call and so without asking: at the beginning,
// after a space and after some signs, which differ from place to place in it. So here after everything but a letter or a digit.
// And some words choose how it works, wherever they stand.
import { literal } from './literal.js';

const HIDDEN = '(?:(?![\\n\\r\\t])[\\p{C}\\p{Default_Ignorable_Code_Point}])*'; // the CLI drops these
const word = (letters: string): string => [...letters].join(HIDDEN);
const WISH = new RegExp(`(?<!\\w)${word('ultra')}(?=${HIDDEN}(?:${['code', 'think', 'review'].map(word).join('|')})(?!\\w))`, 'giu');
const marked = (text: string): string => text.replace(/(?<![\p{L}\p{N}])@/gu, '\\@').replace(WISH, '$&\\');

export const othersWords = (text: string): string => marked(literal(text));

// The same for what another chat, or the app, wrote. Its signs stay as they are, so that a colour of an emoji or a space that does
// not break reads as before. Only one that begins a colour code is written out: the app would take such a code out of the text later.
export const chatsWords = (text: string): string => marked(text.replace(/[\x1b\x9b]/g, literal));

// A name, which is one line.
export const othersName = (name: string): string => othersWords(name.replace(/\s+/g, ' '));
