// The trail of an order as the window lists it: which steps show with this filter and these folds, and the words for them.
// Pure: no React, no I/O.
import type { Trail, TrailKind, TrailStep, TrailTag } from '../shared/protocol';
import { callKind, editedFile, isReading, readOf } from '../shared/trail';
import { toolName, type ToolCall } from './rows';

export type TrailFilter = 'all' | TrailTag;
export const FILTERS: { id: TrailFilter; label: string; none: string }[] = [
  { id: 'all', label: 'Everything', none: '' },
  { id: 'decision', label: 'Decisions', none: 'Nobody was asked for anything, and nothing was refused or moved.' },
  { id: 'change', label: 'Changes', none: 'No file was changed with an edit tool, and nothing was committed or merged. A command can still have changed files.' },
  { id: 'problem', label: 'Problems', none: 'Nothing failed or was refused, and every question was answered, as far as the app knows.' },
];
const ALL_OPEN = 60; // a trail with no more steps than this shows unfolded

export interface TrailLine {
  step: TrailStep;
  depth: number;
  kids: boolean;
  open: boolean;
  now: boolean; // at work, and no step below it in the list is
}

// Somebody who worked on the order, not a step of theirs.
export const isPart = (s: TrailStep): boolean => ['order', 'agent', 'ask', 'tell', 'started'].includes(s.kind);

// Which steps show their own at first: down to `at`, the one asked for, and whoever is at work.
export function opensAt(trail: Trail, at: string | null = trail.at): (s: TrailStep) => boolean {
  const path = new Set<string | null>();
  const byId = new Map(trail.steps.map((s) => [s.id, s]));
  for (let id: string | null = at; id && !path.has(id); id = byId.get(id)?.parentId ?? null) path.add(id);
  return (s) => trail.steps.length <= ALL_OPEN || !s.parentId || path.has(s.id) || s.state === 'working' || s.state === 'waiting';
}

export function trailLines(trail: Trail, filter: TrailFilter, open: ReadonlyMap<string, boolean>): TrailLine[] {
  const byId = new Map(trail.steps.map((s) => [s.id, s]));
  let keep: Set<string> | null = null;
  if (filter !== 'all') {
    keep = new Set();
    for (const s of trail.steps) if (s.tags?.includes(filter)) for (let at: TrailStep | undefined = s; at && !keep.has(at.id); at = byId.get(at.parentId ?? '')) keep.add(at.id);
  }
  const parents = new Set(trail.steps.flatMap((s) => (!keep || keep.has(s.id) ? (s.parentId ?? []) : [])));
  const depth = new Map<string, number>();
  const lines: TrailLine[] = [];
  for (const step of trail.steps) {
    if (keep && !keep.has(step.id)) continue;
    const up = step.parentId;
    // Under a folded step nothing shows. With a filter all that it finds does.
    if (up !== null && (!depth.has(up) || (!keep && !open.get(up)))) continue;
    depth.set(step.id, up === null ? 0 : depth.get(up)! + 1);
    const kids = parents.has(step.id);
    lines.push({ step, depth: depth.get(step.id)!, kids, open: kids && (!!keep || !!open.get(step.id)), now: step.state === 'working' });
  }
  for (const [i, l] of lines.entries()) if (l.now) for (let k = i + 1; k < lines.length && lines[k]!.depth > l.depth; k++) if (lines[k]!.now) l.now = false;
  return lines;
}

const VERB: Partial<Record<TrailKind, string>> = { ask: 'asked', tell: 'told', started: 'ran', opened: 'opened', interrupt: 'interrupted', task: 'suggested a task', command: 'ran', commit: 'ran', tool: 'used', said: 'you added', refused: 'not allowed', note: 'noted', error: 'failed' };
export function verbOf(s: TrailStep): string {
  if (s.kind === 'file') return s.state === 'failed' ? 'could not change' : 'changed';
  if (s.kind === 'command' && s.by === 'user') return 'you ran';
  if (s.kind === 'said' && s.by !== 'user') return 'wrote';
  if (s.kind === 'question') return s.state === 'waiting' ? 'asks you' : 'asked you';
  if (s.kind === 'permission') return { done: 'you allowed', failed: 'you refused', waiting: 'asks to allow' }[s.state as string] ?? 'asked to allow';
  return VERB[s.kind] ?? '';
}

export const STATE_WORDS: Record<TrailStep['state'], string> = { queued: 'Not read yet', working: 'Working', waiting: 'Waiting', done: 'Finished', failed: 'Failed', stopped: 'Not finished' };
// The dot of a step, as chats have them.
export const STATE_DOT: Record<TrailStep['state'], string> = { queued: 'starting', working: 'working', waiting: 'waiting', done: 'done', failed: 'crashed', stopped: 'paused' };

// "8 s", "4 min", "1 h 20 min"; nothing for less than a second.
export function took(ms: number | null): string {
  if (ms === null || !(ms >= 1000)) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

// A path as the chat sees it: from its own folder on.
export const inFolder = (path: string, cwd: string | undefined): string => (cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);

export interface Did {
  files: { path: string; calls: ToolCall[] }[];
  commands: ToolCall[];
  tools: ToolCall[];
  reads: { text: string; times: number }[];
}

// What the calls of one step come to: the files they changed, the commands, other tools, and what was only read.
export function didOf(calls: readonly ToolCall[]): Did {
  const files = new Map<string, ToolCall[]>();
  const reads = new Map<string, number>();
  const did: Did = { files: [], commands: [], tools: [], reads: [] };
  for (const t of calls) {
    const kind = callKind(t.name, t.input);
    if (kind === 'file') {
      const path = editedFile(t.input, t.diffs);
      files.set(path, [...(files.get(path) ?? []), t]);
    } else if (kind === 'command' || kind === 'commit') did.commands.push(t);
    else if (isReading(kind)) {
      const text = `${kind === 'search' ? 'Searched for ' : ''}${t.name.startsWith('mcp__') ? toolName(t.name) : readOf(t.name, t.input)}`;
      reads.set(text, (reads.get(text) ?? 0) + 1);
    } else if (kind === 'tool' || (kind === 'message' && t.status === 'failed')) did.tools.push(t); // the others are steps of their own
  }
  did.files = [...files].map(([path, list]) => ({ path, calls: list }));
  did.reads = [...reads].map(([text, times]) => ({ text, times }));
  return did;
}
