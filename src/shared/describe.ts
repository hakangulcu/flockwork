// What a tool call does, in a few words: on the cards, and in what chats are told about a chat that gives no sign.
import type { OutsideText } from './protocol.js';

const basename = (p: unknown): string => (typeof p === 'string' ? (p.split('/').pop() ?? p) : 'a file');
const oneLine = (text: string): string => text.replace(/[\s\x85]+/g, ' ').trim();

// A command without what stands before it: where it runs, variables, comments, and what only wraps it. The step in full has it.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s;&|"'()])*`;
const BEFORE = [
  /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:;|&&|\n)\s*/,
  new RegExp(String.raw`^(?:export\s+)?[A-Za-z_]\w*=${VALUE}(?:\s*(?:;|&&|\n)\s*|[ \t]+)`),
  /^set\s+[-+][\w \t-]*(?:;|&&|\n)\s*/,
  /^#[^\n]*\n\s*/,
  /^(?:env|time|nohup|nice(?:\s+-n\s*-?\d+|\s+-\d+)?|timeout(?:\s+(?:-[ks]\s+\S+|-\S+))*\s+[\d.]+[smhd]?|npx(?:\s+(?:-y|--yes|--no-install))*)\s+(?=[^\s-])/,
];
export function bareCommand(command: string): string {
  let left = command.trim();
  for (let was = ''; was !== left; ) {
    was = left;
    for (const before of BEFORE) left = left.replace(before, '') || left;
  }
  return left;
}

// Of a long path its last two parts say the most.
const shortPaths = (text: string): string =>
  text.replace(/(^|[\s"'=(:])((?:~|\$\w+|\$\{\w+\})?(?:\/[^\s"'`;|&<>(),:/]+){3,}\/?)/g, (all: string, sign: string, path: string) => (path.length > 32 ? `${sign}…/${path.split('/').filter(Boolean).slice(-2).join('/')}` : all));

// A tool call's arguments: agy and Grok wrap those of an MCP tool.
export function toolArgs(input: unknown): Record<string, unknown> {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.tool_name === 'string' && i.tool_input && typeof i.tool_input === 'object') return i.tool_input as Record<string, unknown>;
  return typeof i.ToolName === 'string' && i.Arguments && typeof i.Arguments === 'object' ? (i.Arguments as Record<string, unknown>) : i;
}

// `line` shortens a message's summary to one line (the window also drops its Markdown signs).
// Always one line: it stands in the app's own lines, and a command or a name can hold line breaks.
export const describeTool = (name: string, input: unknown, line: (text: string) => string = oneLine): string => oneLine(describe(name, input, line));

function describe(name: string, input: unknown, line: (text: string) => string): string {
  const i = toolArgs(input);
  // Claude's names, then agy's.
  if (name === 'Bash' || name === 'run_command') {
    const command = i.command ?? i.CommandLine;
    if (name === 'Bash' && typeof i.description === 'string' && i.description.trim()) return i.description;
    return typeof command === 'string' ? `Running ${shortPaths(bareCommand(command))}` : 'Running a command';
  }
  if (name === 'Read' || name === 'view_file') return `Reading ${basename(i.file_path ?? i.AbsolutePath)}`;
  if (['Edit', 'Write', 'MultiEdit', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'].includes(name)) return `Editing ${basename(i.file_path ?? i.TargetFile)}`;
  if (['Grep', 'Glob', 'grep_search', 'find_by_name', 'codebase_search'].includes(name)) return 'Searching the code';
  if (name === 'Task' || name === 'Agent' || name === 'invoke_subagent') return 'Running a subagent';
  if (name === 'SubagentHandback') return 'Giving its answer';
  if (name === 'send_message') return 'Writing to another agent'; // agy's
  const wants = typeof i.summary === 'string' ? line(i.summary) : '';
  const about = wants && `: ${wants}`;
  const who = (known: unknown, other: string) => (typeof known === 'string' && known.length <= 60 && !/\b[0-9a-f-]{36}\b/.test(known) ? known : other) + about;
  if (name.endsWith('__ask')) return `Asking ${who(i.chat, 'another chat')}`;
  if (name.endsWith('__ask_many')) {
    const asked = Array.isArray(i.asks) ? (i.asks as ({ chat?: unknown } | null)[]).map((a) => a?.chat) : [];
    return `Asking ${who(asked.join(', ') || null, 'several chats')}`;
  }
  if (name.endsWith('__tell')) return `Writing to ${who(i.chat, 'another chat')}`;
  if (name.endsWith('__open_chat')) return `Opening ${who(i.name, 'a chat')}`;
  if (name.endsWith('__interrupt')) return `Interrupting ${who(i.chat, 'another chat')}`;
  if (name.endsWith('__list_chats')) return 'Looking up the other chats';
  if (name.endsWith('__need_user')) return typeof i.what === 'string' ? `Asking you: ${line(i.what)}` : 'Asking you';
  if (name.startsWith('mcp__')) return `Using ${name.split('__')[1] ?? name}`;
  return `Using ${name}`;
}

// How long something took, in words: "40 seconds", "4 min".
export const span = (ms: number): string => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} ${s === 1 ? 'second' : 'seconds'}` : s < 3600 ? `${Math.round(s / 60)} min` : s < 48 * 3600 ? `${Math.round(s / 3600)} h` : `${Math.floor(s / 86_400)} days`;
};

// Of a message whose sender had text from outside in its work, for the user.
export const outsideSaid = ({ what }: OutsideText): string => `Its sender had read text from outside before: ${what}.`;

// The step of a chat outside the app that asks the user something there.
export const WAITS_FOR_USER = 'Waiting for your answer in its terminal window';

// What a chat does whose own turn is over while its agents go on.
export const agentsAtWork = (n: number): string => `${n} agent${n === 1 ? '' : 's'} at work`;
