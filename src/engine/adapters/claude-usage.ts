// Parses the JSON output of `claude -p --output-format json --tools "" --no-session-persistence` prompted with `/usage`.
// Never keeps or logs any advice text from `result`: it describes the user's work.

import type { LimitWindow } from '../../shared/protocol.js';
import { realPath } from './common.js';
import type { LimitsRead, LoneAnswer, LoneUsage } from './types.js';

export const UNSUPPORTED_CLAUDE_USAGE =
  /unknown\s+(?:slash\s+)?(?:command|skill)[:\s]+["'`]?\/?usage\b|command\s+not\s+found[:\s]+["'`]?\/?usage\b|unknown\s+(?:option|flag)\s+['"`]?(?:--tools|--no-session-persistence|--output-format)\b/i;

export const UNKNOWN_SWITCH = /\bunknown\s+(?:option|flag|argument)\b|^error: (?:option|argument)\b/im;
export const NO_SANDBOX = /sandbox_apply|sandbox-exec: |sandbox-exec ENOENT/;
const LIMIT_REACHED = /\b(?:hit|reached) your\b.*\blimit\b|\blimit reached\b/i;

// Before it says the limits the CLI reads the transcripts of the last seven days, to tell what they were used for: seconds of CPU and
// gigabytes for somebody with many chats, for a paragraph that nobody reads here. So this one run cannot open them; it leaves the
// paragraph out then. Nor does it start the plugins, hooks and MCP servers of the user, which have no part in the answer.
export function withoutTranscripts(folder: string, command: string, args: readonly string[]): [command: string, args: string[]] {
  return ['/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny file-read* (subpath ${JSON.stringify(realPath(folder))}))`, command, ...args]];
}

const SESSION_LINE = /^\s*Current session:\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i;
// Matches "Current week (all models):" or bare "Current week:".
const WEEKLY_LINE = /^\s*Current week(?:\s*\(all models\))?:\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i;
// Matches per-model weekly lines such as "Current week (Fable): 3% used · resets ...".
const MODEL_WEEKLY_LINE = /^\s*Current week\s*\(([^()]+)\):\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i;
const KNOWN_CLAUDE_MODELS = /^(opus|sonnet|haiku|fable)$/i;
const RATE_LIMIT_TYPE_MODEL: Record<string, string> = {
  seven_day_opus: 'opus',
  seven_day_sonnet: 'sonnet',
  seven_day_haiku: 'haiku',
  seven_day_fable: 'fable',
};
const HIT_MODEL_LIMIT = /\bYou've hit your (opus|sonnet|haiku|fable) limit\b/i;
const LIMIT_RESETS_PART = /\bresets\s+([^.\n]+?\([^)]+\))/i;
const RESETS_PART = /\bresets\s+(.+?)\s*$/i;
const TZ_PART = /^(.*?)\s*\(([^()]+)\)\s*$/;
const DATE_TIME = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s*(\d{4}))?\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i;
const TIME_ONLY = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i;

const JUST_PASSED = 5 * 60_000;
const SESSION = 5 * 3600_000 + JUST_PASSED; // a session's limit resets within its 5 hours

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function to24Hour(hourStr: string, minStr: string | undefined, meridiem: string | undefined): { hour: number; minute: number } | null {
  let hour = Number(hourStr);
  const minute = minStr !== undefined ? Number(minStr) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase() === 'pm';
    hour = hour === 12 ? (pm ? 12 : 0) : pm ? hour + 12 : hour;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return { hour, minute };
}

function zonedParts(ms: number, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } | null {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }
  const map: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return {
    year: map.year!,
    month: map.month!,
    day: map.day!,
    hour: map.hour === 24 ? 0 : map.hour!,
    minute: map.minute!,
    second: map.second!,
  };
}

function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number | null {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, timeZone);
    if (!p) return null;
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = shown - target;
    if (diff === 0) break;
    guess -= diff;
  }
  const check = zonedParts(guess, timeZone);
  if (!check || check.year !== year || check.month !== month || check.day !== day) return null;
  return guess;
}

// Parses reset strings like "Dec 20 at 7:20pm (Europe/Brussels)" or "Dec 22 at 9pm (Europe/Brussels)" into ISO UTC.
// Returns null when the date, time or time zone cannot be parsed (nothing guessed).
// A time without a date is the next such time, or the one that has just passed. withinMs: a limit that cannot last longer than
// this has reset already when the next such time is further away.
export function parseClaudeReset(text: string, nowMs: number = Date.now(), withinMs = Infinity): string | null {
  const tzMatch = TZ_PART.exec(text.trim());
  if (!tzMatch) return null;
  const body = tzMatch[1]!.trim();
  const timeZone = tzMatch[2]!.trim();
  const nowParts = zonedParts(nowMs, timeZone);
  if (!nowParts) return null;

  const dm = DATE_TIME.exec(body);
  if (dm) {
    const month = MONTHS[dm[1]!.slice(0, 3).toLowerCase()];
    const day = Number(dm[2]);
    const explicitYear = dm[3] ? Number(dm[3]) : null;
    const hm = to24Hour(dm[4]!, dm[5], dm[6]);
    if (!month || !hm || day < 1 || day > 31) return null;
    if (explicitYear !== null) {
      const ms = zonedToUtc(explicitYear, month, day, hm.hour, hm.minute, timeZone);
      return ms === null ? null : new Date(ms).toISOString();
    }
    // No year in output (handle Dec -> Jan rollover): pick the earliest year whose timestamp is at least now - 6h.
    const floor = nowMs - 6 * 3600_000;
    for (const year of [nowParts.year - 1, nowParts.year, nowParts.year + 1]) {
      const ms = zonedToUtc(year, month, day, hm.hour, hm.minute, timeZone);
      if (ms !== null && ms >= floor) return new Date(ms).toISOString();
    }
    return null;
  }

  const tm = TIME_ONLY.exec(body);
  if (tm) {
    const hm = to24Hour(tm[1]!, tm[2], tm[3]);
    if (!hm) return null;
    let before: number | null = null;
    for (const dayOffset of [-1, 0, 1]) {
      const day = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + dayOffset)); // not 24 hours on: a day can have 23
      const ms = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hm.hour, hm.minute, timeZone);
      if (ms !== null && ms >= nowMs - JUST_PASSED) return new Date(ms - nowMs > withinMs ? (before ?? ms) : ms).toISOString();
      before = ms;
    }
  }
  return null;
}

function parseWindow(pctStr: string, rest: string, nowMs: number, withinMs?: number): LimitWindow | null {
  const pct = Number(pctStr);
  if (!Number.isFinite(pct) || pct < 0) return null;
  const resetMatch = RESETS_PART.exec(rest);
  const resetsAt = resetMatch ? parseClaudeReset(resetMatch[1]!, nowMs, withinMs) : null;
  return { usedPct: Math.round(pct * 10) / 10, resetsAt };
}

// A 429 of the server that says nothing about the account's own limits: the turn failed like at any other error, and no other
// account would do better. Every other text of a 429 counts as a limit.
export function isClaudeThrottle(message: string): boolean {
  return /not your usage limit|Request rejected \(429\)/i.test(message);
}

// Classifies a Claude rate-limit rejection into a single-model limit (strict allowlist) vs a whole-account limit,
// and parses a reset timestamp from the CLI sentence when present. Unknown limit kinds always stay whole-account (model: null).
export function parseClaudeLimit(
  rateLimitType?: string | null,
  message?: string | null,
  nowMs: number = Date.now(),
): { model: string | null; resetsAt: string | null } {
  const text = message ?? '';
  const resetMatch = LIMIT_RESETS_PART.exec(text);
  const session = rateLimitType === 'five_hour' || /\b(?:session|5[- ]hour) limit\b/i.test(text);
  const resetsAt = resetMatch ? parseClaudeReset(resetMatch[1]!, nowMs, session ? SESSION : undefined) : null;

  if (rateLimitType === 'five_hour' || rateLimitType === 'seven_day') {
    return { model: null, resetsAt };
  }
  const byType = rateLimitType ? (RATE_LIMIT_TYPE_MODEL[rateLimitType] ?? null) : null;
  if (byType) return { model: byType, resetsAt };
  const textModel = HIT_MODEL_LIMIT.exec(text)?.[1]?.toLowerCase() ?? null;
  if (textModel) return { model: textModel, resetsAt };
  if (rateLimitType === 'seven_day_overage_included') return { model: 'fable', resetsAt };
  return { model: null, resetsAt };
}

// The model's safeguards, or the provider's, stopped it. Only the first of these words were seen; the others are a guess. One that is not
// known here counts as an answer that cannot be read, and is not asked again either.
const REFUSED = /safeguards? (?:\w+ )?flagged|unable to respond to this request|violates? (?:our|the) usage policy/i;

// What `claude -p --output-format json` printed for one question. failed: it ended with an error, and this can be what it said of it.
export function parseLoneAnswer(printed: string, failed = false): LoneAnswer {
  let r: Record<string, any> | null = null;
  try {
    r = JSON.parse(printed.slice(printed.indexOf('{'), printed.lastIndexOf('}') + 1)) as Record<string, any>;
  } catch {
    // not JSON, or cut
  }
  const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const u = r?.usage;
  const usage: LoneUsage | null = u && n(u.input_tokens) !== null ? { input: u.input_tokens + (n(u.cache_creation_input_tokens) ?? 0), output: n(u.output_tokens), cached: n(u.cache_read_input_tokens), costUsd: n(r?.total_cost_usd) } : null;
  const said = typeof r?.result === 'string' ? r.result : '';
  // Also when the CLI takes it for an answer. One in the asked form is an answer, whatever it speaks of.
  if (r?.stop_reason === 'refusal' || (REFUSED.test(said || printed) && !said.includes('{'))) return { why: 'refused', ...(usage ? { usage } : {}) };
  if (!failed && r && r.is_error !== true && typeof r.result === 'string') return { text: said, usage: usage ?? { input: null, output: null, cached: null, costUsd: null } };
  if (!r && UNKNOWN_SWITCH.test(printed)) return { why: 'cli' };
  const words = said || printed;
  if (LIMIT_REACHED.test(words) && !isClaudeThrottle(words)) return { why: 'limit', resetsAt: parseClaudeLimit(null, words).resetsAt, ...(usage ? { usage } : {}) };
  return { why: 'failed', ...(usage ? { usage } : {}) };
}

export function parseClaudeUsageJson(stdout: string, nowMs: number = Date.now()): LimitsRead {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  let parsed: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(trimmed);
    if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
  } catch {
    const last = trimmed.split('\n').filter((l) => l.trim()).at(-1);
    if (last) {
      try {
        const v: unknown = JSON.parse(last);
        if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
  if (!parsed || typeof parsed.result !== 'string') return null;

  let fiveHour: LimitWindow | null = null;
  let weekly: LimitWindow | null = null;
  const models: Record<string, LimitWindow> = {};
  for (const line of parsed.result.split(/\r?\n/)) {
    const sm = SESSION_LINE.exec(line);
    if (sm) {
      fiveHour = parseWindow(sm[1]!, sm[2]!, nowMs, SESSION);
      continue;
    }
    const wm = WEEKLY_LINE.exec(line);
    if (wm) {
      weekly = parseWindow(wm[1]!, wm[2]!, nowMs);
      continue;
    }
    const mm = MODEL_WEEKLY_LINE.exec(line);
    if (mm) {
      const name = mm[1]!.trim();
      const known = KNOWN_CLAUDE_MODELS.exec(name)?.[1]?.toLowerCase();
      if (known) {
        const win = parseWindow(mm[2]!, mm[3]!, nowMs);
        if (win) models[known] = win;
      }
    }
  }

  if (!fiveHour && !weekly) {
    return UNSUPPORTED_CLAUDE_USAGE.test(parsed.result) ? 'unsupported' : null;
  }
  // An account without a running 5-hour session omits the "Current session" line (then 0% used).
  if (!fiveHour && weekly) {
    fiveHour = { usedPct: 0, resetsAt: null };
  }
  return Object.keys(models).length ? { fiveHour, weekly, models } : { fiveHour, weekly };
}
