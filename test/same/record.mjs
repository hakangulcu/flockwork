// The record of a played day: one line for everything that leaves the engine, in the order it left, and how two are compared.
//   <seconds since the morning> <where to> <what>
// Where to: window (its events), view (what one window's open screens get), db (each write), cli (what a chat's CLI is told),
// tool (what an MCP call returned), reply (of a window command), runs (git that changes something, shells, signals), log.
// Not compared: how ids and tokens look (they are named in the order they come), the order of the fields in an object, and the
// lines of the code that an error in the log names.
import fs from 'node:fs';

export const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

// Where in the code an error came from, as the log says it: that moves with every line.
const FRAMES = /(?: \||\\n) +at (?:[^|(\n"]*\([^)]*\)|(?:async )?(?:file|node):[^ |"\\]*)/g;

export class Recorder {
  lines = [];
  ids = new Map();
  constructor(clock, dirs) {
    Object.assign(this, { clock, began: clock.now(), dirs: dirs.flatMap(([dir, name]) => [[dir, name], [dir.replace(/[^a-zA-Z0-9]/g, '-'), name]]) });
  }
  plain(text) {
    for (const [dir, name] of this.dirs) if (text.includes(dir)) text = text.replaceAll(dir, name);
    const named = (id) => {
      if (!this.ids.has(id)) this.ids.set(id, `#${this.ids.size + 1}`).set(id.slice(0, 8), this.ids.get(id));
      return this.ids.get(id);
    };
    return text
      .replace(/(ends at the line with|End of output) [0-9a-f]{6}\b/g, '$1 <mark>')
      .replace(/"ino":\d+/g, '"ino":0')
      .replace(FRAMES, '')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, named)
      .replace(/\b[0-9a-f]{48}\b/g, '<token>')
      .replace(/\b[0-9a-f]{8}\b/g, (id) => this.ids.get(id) ?? id);
  }
  say(where, what) {
    const at = ((this.clock.now() - this.began) / 1000).toFixed(3);
    this.lines.push(`${at} ${where} ${this.plain(typeof what === 'string' ? what : JSON.stringify(sorted(what))).replaceAll('\n', '⏎')}`);
  }
  // Every write of every database that is opened from here on, and where a transaction begins and ends.
  tapDatabase({ DatabaseSync, StatementSync }) {
    const me = this;
    const { run } = StatementSync.prototype;
    StatementSync.prototype.run = function (...values) {
      const changed = run.apply(this, values);
      me.say('db', `${this.sourceSQL.replace(/\s+/g, ' ')} <- ${JSON.stringify(values.map(parsed))}${Number(changed.changes) === 1 ? '' : ` (${changed.changes} rows)`}`);
      return changed;
    };
    const { exec } = DatabaseSync.prototype;
    DatabaseSync.prototype.exec = function (sql) {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) me.say('db', sql);
      return exec.call(this, sql);
    };
  }
}

// JSON in a column, with its fields in order.
export function parsed(v) {
  if (typeof v !== 'string' || !/^[[{]/.test(v)) return v;
  try {
    return sorted(JSON.parse(v));
  } catch {
    return v;
  }
}

/* ---------- comparing two ---------- */

const BEFORE = 12; // lines shown before the difference
const WIDTH = 260;
const at = (line) => line.slice(0, line.indexOf(' '));
const isReply = (line) => /^\S+ (reply|tool) /.test(line);

// The lines with each reply at the end of its moment, in the order the commands and calls were made: who asked cannot tell the
// difference, for each has a connection of its own.
function repliesLast(lines) {
  const out = [];
  let replies = [];
  const over = () => out.push(...replies.splice(0).sort((a, b) => Number(a.split(' ')[2]) - Number(b.split(' ')[2])));
  let moment;
  for (const line of lines) {
    if (at(line) !== moment) over();
    moment = at(line);
    (isReply(line) ? replies : out).push(line);
  }
  over();
  return out;
}

// Null: the same. Else what a person needs to find it. replies: only a reply came earlier or later within its moment.
export function difference(fileA, fileB) {
  const [bytesA, bytesB] = [fileA, fileB].map((f) => fs.readFileSync(f));
  if (bytesA.equals(bytesB)) return null;
  const both = [bytesA, bytesB].map((x) => x.toString('utf8').split('\n'));
  const last = both.map(repliesLast);
  const replies = last[0].length === last[1].length && last[0].every((l, i) => l === last[1][i]);
  const [a, b] = replies ? both : last;
  const n = a.findIndex((line, i) => line !== b[i]);
  const i = n < 0 ? a.length : n;
  // Only another order? Then the same lines stand in this moment on both sides.
  const moment = (list) => list.filter((l) => at(l) === at(a[i] ?? '')).sort().join('\n');
  return {
    replies,
    order: moment(a) === moment(b),
    step: a.slice(0, i).findLast((l) => l.includes(' step ')) ?? '',
    before: a.slice(Math.max(0, i - BEFORE), i).map((l) => cut(l, 0)),
    here: window(a[i], b[i]),
    there: window(b[i], a[i]),
  };
}
const cut = (line, from) => `${from ? '…' : ''}${line.slice(from, from + WIDTH)}${line.length > from + WIDTH ? '…' : ''}`;
// The part of a line where it stops being like the other one.
function window(line, other) {
  if (line === undefined) return '(nothing more)';
  let i = 0;
  while (i < line.length && line[i] === other?.[i]) i++;
  return i <= WIDTH - 60 ? cut(line, 0) : `${line.slice(0, 80)} ${cut(line, i - 60)}`;
}
