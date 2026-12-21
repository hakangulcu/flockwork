// Reads, adds and removes the app's marked "My other chats" block in a Claude account's CLAUDE.md.
// Never touches a line outside the markers, and writes nothing when the user wrote their own "## My other chats".

import fs from 'node:fs';
import { OTHER_CHATS_END, OTHER_CHATS_RULE_BLOCK } from '../shared/other-chats-rule.js';

// The start marker without its note, so a later wording of the note is still found.
const START_PREFIX = '<!-- orchestrator:other-chats';
const USER_HEADING = /^##[ \t]+My other chats[ \t]*$/m;

export type RuleText =
  | { ok: true; block: { start: number; end: number; current: boolean } | null; userRule: boolean }
  | { ok: false };

// Where the app's block is ([start, end) covers its lines and their last newline), and whether the user has their own rule.
export function readRuleText(content: string): RuleText {
  const s = content.indexOf(START_PREFIX);
  const e = content.indexOf(OTHER_CHATS_END);
  if (s < 0 && e < 0) return { ok: true, block: null, userRule: USER_HEADING.test(content) };
  if (s < 0 || e < 0 || e < s || content.indexOf(START_PREFIX, s + 1) >= 0 || content.indexOf(OTHER_CHATS_END, e + 1) >= 0) {
    return { ok: false };
  }
  if (s > 0 && content[s - 1] !== '\n') return { ok: false };
  let end = e + OTHER_CHATS_END.length;
  if (content[end] === '\n') end++;
  const outside = content.slice(0, s) + content.slice(end);
  return {
    ok: true,
    block: { start: s, end, current: content.slice(s, end) === OTHER_CHATS_RULE_BLOCK },
    userRule: USER_HEADING.test(outside),
  };
}

// The block goes at the end, after one blank line.
export function withRule(content: string, text: RuleText & { ok: true }): string {
  if (text.block) return content.slice(0, text.block.start) + OTHER_CHATS_RULE_BLOCK + content.slice(text.block.end);
  if (content === '') return OTHER_CHATS_RULE_BLOCK;
  return content + (content.endsWith('\n') ? '\n' : '\n\n') + OTHER_CHATS_RULE_BLOCK;
}

// Takes out the block and the one blank line withRule put before it.
export function withoutRule(content: string, text: RuleText & { ok: true }): string {
  if (!text.block) return content;
  let start = text.block.start;
  if (start >= 2 && content[start - 1] === '\n' && content[start - 2] === '\n') start--;
  return content.slice(0, start) + content.slice(text.block.end);
}

export type RuleFile =
  | { ok: true; file: string; content: string | null; mode: number }
  | { ok: false; file: string; message: string };

// The file the rule goes in: `<dir>/CLAUDE.md`, or the file it links to. content null: there is none yet.
export function readRuleFile(md: string, show: (p: string) => string = (p) => p): RuleFile {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(md);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: true, file: md, content: null, mode: 0o644 };
    return { ok: false, file: md, message: `Cannot inspect ${show(md)} (${code ?? 'error'}).` };
  }
  let file = md;
  if (st.isSymbolicLink()) {
    try {
      file = fs.realpathSync.native(md);
      st = fs.statSync(file);
    } catch {
      return { ok: false, file: md, message: `${show(md)} links to a file that is not there.` };
    }
  }
  if (!st.isFile()) return { ok: false, file, message: `${show(file)} is not a file.` };
  try {
    return { ok: true, file, content: fs.readFileSync(file, 'utf8'), mode: st.mode & 0o777 };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, file, message: `Cannot read ${show(file)}${code ? ` (${code})` : ''}.` };
  }
}
