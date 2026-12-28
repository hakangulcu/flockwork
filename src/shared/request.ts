// What a tool call does with its input, read once for the window and the engine: which field the CLI runs or writes, and
// whether the app knows every field of it. Only that field stands for the call; a chat can fill in others beside it, which
// the CLI passes over. A field stands in the list only where the place named beside it shows that the CLI has it; of any other
// one, all of the input shows.
import { OWN_REQUESTS } from './protocol.js';

type Kind = 'string' | 'number' | 'boolean';
interface Change {
  was: string;
  now: string;
  all?: string; // the flag that takes every place
}
interface Tool {
  command?: string; // the field that runs
  folder?: string; // where
  anew?: true; // each command starts in that folder, or else in the chat's: no earlier one has moved it
  unboxed?: string; // the flag that takes it out of the CLI's sandbox: said beside every Allow (leavesSandbox)
  behind?: string; // the flag that lets it go on after the call, and after the turn: said beside every Allow (goesOn)
  file?: string; // the file that it changes
  writes?: string; // all that the file holds then
  replaces?: string; // the flag that lets it write over a file that is there: said beside every Allow (replacesFile)
  change?: Change; // one, beside the file
  changes?: { in: string; each: Change }; // a list of them
  more?: Record<string, Kind>; // what the app says elsewhere (why), or what changes nothing about what it does
}

const CLAUDE_CHANGE: Change = { was: 'old_string', now: 'new_string', all: 'replace_all' };
const AGY_CHANGE: Change = { was: 'Target', now: 'Replacement' };
const TOOLS = new Map<string, Tool>([
  // Claude Code: the shapes of its session files (test/real/cli-shapes.ts), and claude-common.ts for MultiEdit.
  ['Bash', { command: 'command', unboxed: 'dangerouslyDisableSandbox', behind: 'run_in_background', more: { description: 'string', timeout: 'number' } }],
  ['Write', { file: 'file_path', writes: 'content', more: { description: 'string' } }],
  ['Edit', { file: 'file_path', change: CLAUDE_CHANGE }],
  ['MultiEdit', { file: 'file_path', changes: { in: 'edits', each: CLAUDE_CHANGE } }],
  // agy: run_command, write_file and edit_file as real calls of agy 1.6 have them, December 2026. No call seen had a Cwd; if
  // one comes, it is taken for the folder (request-about.ts), and shown. toolSummary is its reason. The two numbers say how
  // long agy waits for the command, and when it tells of it. Each command is a shell of its own: agy 1.6.4 tells its model that
  // not even those of one terminal share the folder, and a `pwd` after `cd src && pwd` was back in the chat's.
  ['run_command', { command: 'CommandLine', folder: 'Cwd', anew: true, unboxed: 'BypassSandbox', behind: 'IsDaemon', more: { toolSummary: 'string', WaitMsBeforeAsync: 'number', NotificationTimeoutSeconds: 'number' } }],
  ['write_file', { file: 'Path', writes: 'Content', replaces: 'Overwrite' }],
  ['edit_file', { file: 'Path', change: AGY_CHANGE, changes: { in: 'Edits', each: AGY_CHANGE } }],
  // Of these only the file is known, not how they name what they write: their input always shows whole.
  ['replace_file_content', { file: 'TargetFile' }],
  ['multi_replace_file_content', { file: 'TargetFile' }],
  ['NotebookEdit', { file: 'notebook_path' }],
]);

type Fields = Record<string, unknown>;
const fieldsOf = (input: unknown): Fields | null => (input && typeof input === 'object' && !Array.isArray(input) ? (input as Fields) : null);
const textIn = (input: unknown, field: string | undefined): string | null => {
  const text = field && fieldsOf(input)?.[field];
  return typeof text === 'string' && text ? text : null;
};

const flagIn = (tool: string, input: unknown, flag: 'unboxed' | 'behind' | 'replaces'): unknown => {
  const field = TOOLS.get(tool)?.[flag];
  return field && fieldsOf(input)?.[field];
};

// The command that the CLI runs, or the file that it changes, whatever else the call holds. Null: none, or not known.
export const commandIn = (tool: string, input: unknown): string | null => textIn(input, TOOLS.get(tool)?.command);
export const fileIn = (tool: string, input: unknown): string | null => textIn(input, TOOLS.get(tool)?.file);
// The folder that it names for its command. Who shows the command says this too: `text` does not hold it.
export const folderIn = (tool: string, input: unknown): string | null => textIn(input, TOOLS.get(tool)?.folder);
// A `place` (RequestAbout), beside NO_PLACE: agy can give a subagent a copy of the workspace, and does not say so in its request.
export const NO_PLACE_OF_AGENT = 'The app cannot tell in which folder: a subagent can have one of its own';
export const startsAnew = (tool: string): boolean => !!TOOLS.get(tool)?.anew;
// Also when the flag holds something else than yes or no: then the whole input shows too.
export const leavesSandbox = (tool: string, input: unknown): boolean => !!flagIn(tool, input, 'unboxed');
export const replacesFile = (tool: string, input: unknown): boolean => !!flagIn(tool, input, 'replaces');
export const goesOn = (tool: string, input: unknown): boolean => !!flagIn(tool, input, 'behind');
// How a command runs that it does not show itself, for every short line that names it. In front of it, so that a cut end cannot
// hide it. '': as any other.
export const howItRuns = (tool: string, input: unknown): string =>
  [...(leavesSandbox(tool, input) ? ['outside the sandbox'] : []), ...(goesOn(tool, input) ? ['in the background'] : [])].join(' and ');
export const isShell = (tool: string): boolean => !!TOOLS.get(tool)?.command;
export const changesFile = (tool: string): boolean => !!TOOLS.get(tool)?.file;

// Whether the app was told what a call gets. Not of a request that came without it, and whose call was never seen: nobody can
// allow what nobody showed them. {} is told: a tool without arguments.
export const isTold = (input: unknown): boolean => input !== null && input !== undefined;

// A tool call's arguments: agy and Grok wrap those of an MCP tool.
export function toolArgs(input: unknown): Record<string, unknown> {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.tool_name === 'string' && i.tool_input && typeof i.tool_input === 'object') return i.tool_input as Record<string, unknown>;
  return typeof i.ToolName === 'string' && i.Arguments && typeof i.Arguments === 'object' ? (i.Arguments as Record<string, unknown>) : i;
}

// The same of a call that was made, for the records: also of a tool that is not in the list, by the names that such fields have.
export function ranIn(tool: string, input: unknown): string {
  const i = isShell(tool) ? {} : toolArgs(input);
  const command = commandIn(tool, input) ?? i.command ?? i.CommandLine;
  return typeof command === 'string' ? command.trim() : '';
}
export function changedIn(tool: string, input: unknown): string | null {
  const i = changesFile(tool) ? {} : toolArgs(input);
  const file = fileIn(tool, input) ?? i.file_path ?? i.TargetFile ?? i.notebook_path;
  return typeof file === 'string' && file ? file : null;
}

export interface Reading {
  // Every field is known, each thing has one, and each is what it should be. Else the others are null, and `text` is the
  // whole input: nothing shorter may stand for it.
  whole: boolean;
  text: string; // the question, the command or the file
  command: string | null;
  file: string | null;
  writes: string | null;
  changes: { was: string; now: string }[] | null;
}

export function readRequest(tool: string, input: unknown): Reading {
  const all: Reading = { whole: false, text: allOf(input), command: null, file: null, writes: null, changes: null };
  const i = fieldsOf(input);
  if (!i) return all;
  if (OWN_REQUESTS.includes(tool)) {
    const known = only(i, ['question', 'more']) && typeof i.question === 'string' && (i.more === undefined || (Array.isArray(i.more) && i.more.every((x) => typeof x === 'string')));
    return known ? { ...all, whole: true, text: i.question as string } : all;
  }
  const t = TOOLS.get(tool);
  if (!t) return all;
  const more = Object.entries(t.more ?? {}).flatMap(([name, kind]) => (typeof i[name] === kind ? [name] : []));
  for (const flag of [t.unboxed, t.behind, t.replaces]) if (flag && typeof i[flag] === 'boolean') more.push(flag);
  const command = commandIn(tool, i);
  if (command !== null) return only(i, [t.command!, ...(folderIn(tool, i) ? [t.folder!] : []), ...more]) ? { ...all, whole: true, text: command, command } : all;
  const file = fileIn(tool, i);
  if (file === null) return all;
  const known = { ...all, whole: true, text: file, file };
  if (t.writes) return typeof i[t.writes] === 'string' && only(i, [t.file!, t.writes, ...more]) ? { ...known, writes: i[t.writes] as string } : all;
  const several = t.changes && i[t.changes.in];
  if (Array.isArray(several)) {
    const changes = several.map((x) => changeIn(x, t.changes!.each));
    return changes.length && changes.every((c) => c !== null) && only(i, [t.file!, t.changes!.in, ...more]) ? { ...known, changes } : all;
  }
  const one = t.change && changeIn(i, t.change, [t.file!, ...more]);
  return one ? { ...known, changes: [one] } : all;
}

const only = (i: Fields, names: readonly string[]): boolean => Object.keys(i).every((k) => names.includes(k));

function changeIn(x: unknown, { was, now, all }: Change, beside: readonly string[] = []): { was: string; now: string } | null {
  const i = fieldsOf(x);
  if (!i || typeof i[was] !== 'string' || typeof i[now] !== 'string') return null;
  const flag = all !== undefined && typeof i[all] === 'boolean' ? [all] : [];
  return only(i, [was, now, ...flag, ...beside]) ? { was: i[was], now: i[now] } : null;
}

export function allOf(input: unknown): string {
  try {
    return JSON.stringify(input) ?? String(input);
  } catch {
    return String(input);
  }
}
