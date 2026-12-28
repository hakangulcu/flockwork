// A chat as a conversation: what was said stays in sight, and the steps between fold to one line, "Read 4 files, changed 2,
// ran 2 commands". Unfolded, each step is a row of its own, so that a list of a thousand draws only what is seen. Pure: made
// from the rows of rows.ts.
import { describeTool } from '../shared/describe';
import { callKind, editedFile, readOf } from '../shared/trail';
import { askedTo } from './model';
import { preview } from './markdown';
import { mainArg, toolName, went, type Row, type ToolCall } from './rows';

export type Step = Extract<Row, { kind: 'tool' | 'thinking' | 'permission' }>;
export interface Steps {
  kind: 'steps';
  key: string;
  steps: Step[];
}
export interface OneStep {
  kind: 'step';
  key: string;
  step: Step;
  last: boolean;
}
export type TalkRow = Exclude<Row, Step | { kind: 'group' | 'said' }> | Steps | OneStep;

// A step alone needs no list: its line opens straight to what it did.
export const alone = (s: Steps): ToolCall | null => (s.steps.length === 1 && s.steps[0]!.kind === 'tool' ? s.steps[0]!.tool : null);

// The place of a row in the chat: rows are named after their first item.
export const seqOf = (key: string): number => Number(/\d+$/.exec(key)?.[0]);

// open: the requests that still wait. They stand above the text field, not here. unfolded: whether these steps show.
export function talkRows(rows: readonly Row[], open: ReadonlySet<string> = new Set(), unfolded: (steps: Steps) => boolean = () => false): TalkRow[] {
  const folded = fold(rows, open);
  return folded.flatMap((r): TalkRow[] =>
    r.kind === 'steps' && !alone(r) && unfolded(r) ? [r, ...r.steps.map((step, i) => ({ kind: 'step' as const, key: step.key, step, last: i === r.steps.length - 1 }))] : [r],
  );
}

function fold(rows: readonly Row[], open: ReadonlySet<string>): Exclude<TalkRow, OneStep>[] {
  const out: Exclude<TalkRow, OneStep>[] = [];
  for (const row of rows) {
    if ((row.kind === 'permission' || row.kind === 'question') && open.has(row.requestId)) continue;
    if (row.kind === 'said') continue; // the terminal's own lines
    if (row.kind !== 'tool' && row.kind !== 'group' && row.kind !== 'thinking' && row.kind !== 'permission') {
      out.push(row);
      continue;
    }
    const steps: Step[] = row.kind === 'group' ? row.tools.map((tool) => ({ kind: 'tool', key: tool.key, tool })) : [row];
    const last = out.at(-1);
    if (last?.kind === 'steps') last.steps.push(...steps);
    else out.push({ kind: 'steps', key: `st:${steps[0]!.key}`, steps }); // the first step names it: more of them keep it open
  }
  return out;
}

export const callsOf = (steps: readonly Step[]): ToolCall[] => steps.flatMap((s) => (s.kind === 'tool' ? [s.tool] : []));

const base = (path: string) => path.split('/').at(-1) || path;
const times = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface StepsSay {
  text: string;
  state: 'running' | 'ok' | 'failed' | 'stopped';
  failed: string; // "2 failed", or nothing
}

export function sayOf(steps: readonly Step[]): StepsSay {
  const calls = callsOf(steps);
  const wrong = calls.filter((t) => t.status === 'failed' && went(t) === 'ran').length;
  const state = calls.some((t) => t.status === 'running') ? 'running' : wrong && wrong === calls.length ? 'failed' : calls.length && calls.every((t) => t.status === 'stopped' || went(t) === 'never') ? 'stopped' : 'ok';
  const failed = !wrong ? '' : calls.length === 1 ? 'failed' : `${wrong} failed`;
  if (!calls.length) {
    const asked = steps.find((s) => s.kind === 'permission');
    return { text: asked ? askedTo(asked.tool, asked.input) : 'Thinking', state, failed };
  }
  return { text: calls.length === 1 ? oneCall(calls[0]!) : counted(calls), state, failed };
}

const waits = (t: ToolCall): boolean => t.status === 'running' && t.asked === 'open';

// One step says what it was about.
function oneCall(t: ToolCall): string {
  if (t.status === 'running' && !waits(t)) return t.subagent?.description ? `Agent at work: ${t.subagent.description}` : describeTool(t.name, t.input, preview);
  const how = waits(t) ? 'waits' : went(t);
  const did = (ran: string, run: string, running: string, what: string) => `${{ ran, waits: 'Waits for your answer:', never: `Did not ${run}`, cut: `Stopped${running}`, unsure: `Did not finish${running}` }[how]} ${what}`;
  if (t.name === 'Bash' || t.name === 'run_command') return did('Ran', 'run', '', mainArg(t.name, t.input));
  switch (callKind(t.name, t.input)) {
    case 'file':
      return did('Changed', 'change', ' changing', base(editedFile(t.name, t.input, t.diffs)));
    case 'read':
      return did('Read', 'read', ' reading', base(readOf(t.name, t.input)));
    case 'search':
      return did('Searched for', 'search for', ' searching for', mainArg(t.name, t.input));
    case 'page':
      return did('Looked up', 'look up', ' looking up', mainArg(t.name, t.input));
    case 'agent':
      return `${t.status === 'held' ? 'Held back once' : how === 'waits' ? 'Waits for your answer' : how === 'never' ? 'Did not start an agent' : 'Agent'}: ${t.subagent?.description || mainArg(t.name, t.input)}`;
    default: {
      const arg = mainArg(t.name, t.input);
      return did('Used', 'use', ' using', `${toolName(t.name)}${arg ? `: ${arg}` : ''}`);
    }
  }
}

function counted(calls: readonly ToolCall[]): string {
  const read = new Set<string>();
  const changed = new Set<string>();
  const used = new Map<string, number>();
  let [searches, pages, commands, agents, images, never, cut, waiting, on] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const t of calls) {
    if (t.status === 'running' && !t.subagent) {
      waits(t) ? waiting++ : on++;
      continue;
    }
    const how = t.subagent ? 'ran' : went(t); // an agent has started, whatever became of it
    if (how !== 'ran') {
      how === 'never' ? never++ : cut++;
      continue;
    }
    images += t.images.length;
    const kind = callKind(t.name, t.input);
    if (t.name === 'Bash' || t.name === 'run_command') commands++;
    else if (kind === 'file' || t.diffs.length) changed.add(editedFile(t.name, t.input, t.diffs));
    else if (kind === 'read') read.add(readOf(t.name, t.input));
    else if (kind === 'search') searches++;
    else if (kind === 'page') pages++;
    else if (kind === 'agent') agents += Number(t.status !== 'held'); // the app held it back: it started none
    else used.set(toolName(t.name), (used.get(toolName(t.name)) ?? 0) + 1);
  }
  const parts = [
    read.size && `read ${times(read.size, 'file')}`,
    changed.size && `changed ${read.size ? changed.size : times(changed.size, 'file')}`,
    commands && `ran ${times(commands, 'command')}`,
    searches && `searched ${times(searches, 'time')}`,
    pages && `looked up ${times(pages, 'page')}`,
    agents && `started ${times(agents, 'agent')}`,
    used.size === 1 ? [...used].map(([name, n]) => `used ${name}${n > 1 ? ` ${n} times` : ''}`)[0] : used.size && `used ${used.size} other tools`,
    images && `got ${times(images, 'image')}`,
    never && `${times(never, 'step')} did not run`,
    cut && `${never ? cut : times(cut, 'step')} did not finish`,
    waiting && `${times(waiting, 'step waits', 'steps wait')} for your answer`,
    on && `${times(on, 'step has', 'steps have')} not ended`,
  ].filter((x): x is string => !!x);
  const text = parts.join(', ');
  return text[0]!.toUpperCase() + text.slice(1);
}
