// Did the app show the truth while the show ran? The check of the real test (test/real/check.ts) compares what a window has with the
// files of the CLIs: chats, accounts, who works for whom, subagents, messages, answers, steps and states. Here comes what a show
// has besides: the user's own messages, how each command ended, and the commits and merges, which git knows.
import { execFileSync } from 'node:child_process';
import type { Id, Task } from '../../src/shared/protocol.js';
import type { Seen, WindowView } from '../real/app.js';
import { check, type Fault, type Truth } from '../real/check.js';
import type { FileSession } from '../real/files.js';
import type { Show } from './show.js';

export interface Given {
  chat: string;
  chatId: Id;
  text: string;
  at: string;
}
export interface ShowFacts {
  given: Given[]; // what the script wrote to the chats as the user
  tasks: ReadonlyMap<string, Task>;
  heads: ReadonlyMap<string, string>; // where each branch began
  ids: ReadonlyMap<string, Id>; // of the chats, by name
  merged(task: string): boolean; // pressed by the script
  commits(task: string): number; // that the app's window was told of: the merge state
}
export interface Checked {
  faults: Fault[];
  compared: string; // how much of it: a check of nothing finds no fault
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const holds = (text: string, part: string): boolean => squash(text).includes(squash(part));
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// fake: the fake CLI of the local model keeps no file, so nothing can be compared for that chat.
export function checkShow(show: Show, truth: Truth, seen: Seen, window: WindowView, facts: ShowFacts, fake: boolean): Checked {
  const { given, tasks, heads, ids } = facts;
  const quiet = new Set(fake ? show.chats.filter((c) => c.slot === 'local').map((c) => c.name) : []);
  const faults = check(truth, seen, window, [], (chat) => ids.get(show.chats.find((c) => c.name === chat && !c.opened)?.under ?? '')).filter((f) => !(fake && [...quiet, 'a chat that is not of this run'].some((name) => f.chat === name || f.proof.includes(`"${name}"`))));
  const add = (kind: Fault['kind'], what: string, chat: string, at: string, proof: string) => {
    if (!truth.stopped || !['missing', 'unanswered', 'wrong state'].includes(kind)) faults.push({ kind, what, chat, at, order: null, proof });
  };
  const sessionsOf = (id: Id): FileSession[] => truth.sessions.filter((s) => seen.sessions.get(id)?.some((h) => h.sessionId === s.sessionId));
  const nameOf = (id: Id): string => window.state.chats.find((c) => c.id === id)?.name ?? id;

  /* what the user wrote: once in the chat's files and once in the window, and the chat's last words are the same in both */
  for (const { chat, chatId, text, at } of given) {
    if (quiet.has(chat)) continue;
    const what = `message of the user "${squash(text).slice(0, 60)}…"`;
    const own = sessionsOf(chatId);
    const got = own.flatMap((s) => (s.end === 'limit' ? s.prompts.slice(0, -1) : s.prompts)).filter((p) => holds(p.text, text)).length;
    const shown = (window.transcripts.get(chatId) ?? []).filter(({ item }) => item.type === 'user_text' && holds(item.text, text)).length;
    if (got !== 1) add(got ? 'doubled' : 'missing', what, chat, at, `the files of the chat have it ${got} times`);
    if (shown !== 1) add(shown ? 'doubled' : 'missing', what, chat, at, `the window shows it ${shown} times`);
  }
  let words = 0;
  for (const [id, rows] of window.transcripts) {
    const last = sessionsOf(id).flatMap((s) => s.words).filter((w) => w.text.trim()).at(-1);
    if (!last) continue;
    words++;
    if (!rows.some(({ item }) => item.type === 'assistant_text' && holds(item.text, last.text))) add('missing', 'its last words', nameOf(id), last.at, `the files have "${squash(last.text).slice(0, 90)}", and the window does not show it`);
  }

  /* how each step ended: "failed" in the window only where the file says so */
  let steps = 0;
  for (const s of truth.sessions) {
    const id = [...seen.sessions].find(([, had]) => had.some((h) => h.sessionId === s.sessionId))?.[0];
    const ends = new Map((window.transcripts.get(id ?? '') ?? []).flatMap(({ item }) => (item.type === 'tool_result' ? [[item.callId, item] as const] : [])));
    for (const c of s.calls) {
      const end = c.id && c.result !== null ? ends.get(c.id) : undefined; // agy gives a call no id
      if (!end) continue;
      steps++;
      if (end.ok === c.failed) add('wrong state', `step ${c.name}`, nameOf(id!), c.at, `the window says that it ${end.ok ? 'went well' : 'failed'}, the file that it ${c.failed ? 'failed' : 'went well'}: ${squash(c.text).slice(0, 90)}`);
    }
  }

  /* commits and merges: what the app says of a branch, and what git does */
  for (const [key, was] of tasks) {
    const now = window.state.tasks.find((t) => t.id === was.id);
    const coder = show.chats.find((c) => c.task === key && c.coder)?.name ?? was.name;
    const at = now?.merged?.at ?? new Date().toISOString();
    const cwd = window.state.projects.find((p) => p.id === was.projectId)!.repoPath;
    const own = git(cwd, 'rev-list', '--no-merges', `${heads.get(key)}..${was.branch}`).split('\n').filter(Boolean);
    const inMain = own.length > 0 && own.every((c) => git(cwd, 'branch', '--contains', c, '--list', 'main') !== '');
    if (!!now?.merged !== inMain) add('wrong state', `task "${was.name}"`, coder, at, `the app says ${now?.merged ? 'merged' : 'not merged'}, and main has ${inMain ? 'all' : 'not all'} of its ${own.length} commits`);
    if (facts.commits(key) !== own.length) add('wrong state', `commits of "${was.name}"`, coder, at, `the run counted ${facts.commits(key)}, git has ${own.length}`);
    if (facts.merged(key) && !inMain) add('missing', `merge of "${was.name}"`, coder, at, 'the app said that it landed, and main does not have it');
  }

  const agents = truth.sessions.reduce((n, s) => n + s.agents.length, 0);
  const wrote = window.messages.filter((m) => ['ask', 'tell', 'answer'].includes(m.kind)).length;
  const calls = truth.sessions.reduce((n, s) => n + s.calls.length, 0);
  const seats = new Set(truth.sessions.flatMap((s) => [...seen.sessions].flatMap(([id, had]) => (had.some((h) => h.sessionId === s.sessionId) ? [id] : [])))).size;
  return { faults, compared: `${seats} chats, ${agents} subagents, ${wrote} messages, ${calls} steps (${steps} with their end), ${words} last words, ${given.length} messages of the user, ${tasks.size} tasks with git` };
}
