// Unified diffs of the files a chat changes, for the full-size chat view.
// Claude sends its own patch (tool_use_result.structuredPatch), Codex a unified diff; agy sends old and new text, diffed here.

import type { FileDiff } from '../../shared/protocol.js';

const CONTEXT = 3;
// A diff keeps at most this many lines; the rest is left out and marked truncated.
export const MAX_DIFF_LINES = 2000;
// Above this many cells the middle part is shown as removed then added, without a line-by-line match.
const MAX_MATCH_CELLS = 4_000_000;

type Op = { k: ' ' | '+' | '-'; line: string };

const splitLines = (text: string): string[] => {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop(); // a final newline ends the last line
  return lines;
};

// The diff from oldText to newText. A null or missing oldText is a new file.
export function lineDiff(path: string, oldText: string | null, newText: string): FileDiff {
  const created = oldText === null;
  const a = splitLines(oldText ?? '');
  const b = splitLines(newText);
  if (created) return capped({ path, created, truncated: false, hunks: b.length ? [{ oldStart: 0, newStart: 1, lines: b.map((l) => '+' + l) }] : [] });
  return capped({ path, created, truncated: false, hunks: toHunks(diffOps(a, b)) });
}

// Claude's structuredPatch: [{ oldStart, newStart, lines: [' x', '-y', '+z'] }].
export function fromStructuredPatch(path: string, patch: unknown, created: boolean): FileDiff | null {
  if (!Array.isArray(patch)) return null;
  const hunks = patch
    .filter((h): h is Record<string, unknown> => !!h && typeof h === 'object' && Array.isArray((h as Record<string, unknown>).lines))
    .map((h) => ({
      oldStart: typeof h.oldStart === 'number' ? h.oldStart : 0,
      newStart: typeof h.newStart === 'number' ? h.newStart : 0,
      lines: (h.lines as unknown[]).filter((l): l is string => typeof l === 'string' && /^[ +\-\\]/.test(l)).filter((l) => !l.startsWith('\\')),
    }));
  if (!hunks.length) return null;
  return capped({ path, created, truncated: false, hunks });
}

// Codex's text of a changed file: hunks that begin "@@ -<old start>,<n> +<new start>,<n> @@".
export function fromUnified(path: string, text: string): FileDiff {
  const hunks: FileDiff['hunks'] = [];
  for (const line of text.split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (head) hunks.push({ oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] });
    else if (hunks.length && /^[ +-]/.test(line)) hunks.at(-1)!.lines.push(line);
  }
  return capped({ path, created: false, truncated: false, hunks });
}

function capped(diff: FileDiff): FileDiff {
  let left = MAX_DIFF_LINES;
  const hunks: FileDiff['hunks'] = [];
  for (const h of diff.hunks) {
    if (left <= 0) return { ...diff, hunks, truncated: true };
    if (h.lines.length > left) {
      hunks.push({ ...h, lines: h.lines.slice(0, left) });
      return { ...diff, hunks, truncated: true };
    }
    hunks.push(h);
    left -= h.lines.length;
  }
  return { ...diff, hunks };
}

function diffOps(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  const ops: Op[] = a.slice(0, pre).map((line) => ({ k: ' ', line }));
  if (ma.length * mb.length > MAX_MATCH_CELLS) {
    for (const line of ma) ops.push({ k: '-', line });
    for (const line of mb) ops.push({ k: '+', line });
  } else {
    ops.push(...lcsOps(ma, mb));
  }
  for (const line of a.slice(a.length - suf)) ops.push({ k: ' ', line });
  return ops;
}

// Longest common subsequence, removed lines before added ones in each changed run.
function lcsOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ k: ' ', line: a[i]! });
      i++;
      j++;
    } else if (j >= m || (i < n && len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) {
      ops.push({ k: '-', line: a[i]! });
      i++;
    } else {
      ops.push({ k: '+', line: b[j]! });
      j++;
    }
  }
  return ops;
}

// Groups the operations into hunks with a few lines of context around each change.
function toHunks(ops: Op[]): FileDiff['hunks'] {
  const hunks: FileDiff['hunks'] = [];
  const changed = ops.map((o, i) => (o.k === ' ' ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return hunks;
  // Old and new line numbers before each op.
  const oldNo: number[] = [];
  const newNo: number[] = [];
  let o = 1;
  let n = 1;
  for (const op of ops) {
    oldNo.push(o);
    newNo.push(n);
    if (op.k !== '+') o++;
    if (op.k !== '-') n++;
  }
  let start = Math.max(0, changed[0]! - CONTEXT);
  let end = Math.min(ops.length, changed[0]! + 1 + CONTEXT);
  const flush = () => hunks.push({ oldStart: oldNo[start]!, newStart: newNo[start]!, lines: ops.slice(start, end).map((x) => x.k + x.line) });
  for (const i of changed.slice(1)) {
    if (i - CONTEXT <= end) {
      end = Math.min(ops.length, i + 1 + CONTEXT);
    } else {
      flush();
      start = i - CONTEXT;
      end = Math.min(ops.length, i + 1 + CONTEXT);
    }
  }
  flush();
  return hunks;
}
