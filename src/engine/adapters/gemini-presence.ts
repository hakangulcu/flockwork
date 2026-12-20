// Detects Gemini (`agy`) conversations running outside Orchestrator. Read only.
//
// A running `agy` holds <antigravity-cli>/presence/<conversationId>.lock open (a 0-byte file that stays
// after exit, so its existence proves nothing). We inspect open descriptors with a single read-only `lsof`
// call: it works regardless of lock type (flock, fcntl, or plain open fd), never contests the lock, and
// reports the holder's PID so Orchestrator's own `agy` processes are excluded. If `lsof` cannot run or no
// lock file exists for a session, we fall back to checking recent writes (mtime) on the session's log/DB
// files. Never reads any key, token or credential file.

import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '../../shared/protocol.js';
import { checkOpenFilesWithLsof, realPath } from './common.js';
import { geminiBrainDir, geminiCliDir, geminiConversationsDir } from './gemini-common.js';
import { logOf } from './gemini-log.js';

export const GEMINI_RECENT_WRITE_MS = 60_000;
const LSOF_MAX_EXPLICIT = 64;

// Process ids of `agy` instances started by this app: they are not "open elsewhere".
export const ownGeminiPids = new Set<number>();

export interface GeminiPresenceOptions {
  lsofCommand?: string;
  timeoutMs?: number;
  now?: () => number;
  recentWriteMs?: number;
  ownPids?: ReadonlySet<number>;
}

const isValidSessionId = (id: string): boolean =>
  !!id && !id.includes('/') && !id.includes('\\') && id !== '.' && id !== '..' && path.basename(id) === id;

export function geminiPresenceDir(account: Pick<Account, 'configDir'>, realHome: string): string {
  return path.join(geminiCliDir(account, realHome), 'presence');
}

export function geminiLockFile(account: Pick<Account, 'configDir'>, realHome: string, sessionId: string): string | null {
  if (!isValidSessionId(sessionId)) return null;
  return path.join(geminiPresenceDir(account, realHome), `${sessionId}.lock`);
}

// Fallback when lock inspection cannot tell: stat only the session's transcript and DB files (read only).
export async function hasRecentGeminiWrites(
  account: Pick<Account, 'configDir'>,
  realHome: string,
  sessionId: string,
  nowMs = Date.now(),
  recentWriteMs = GEMINI_RECENT_WRITE_MS,
): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  const brain = geminiBrainDir(account, realHome);
  const convDir = geminiConversationsDir(account, realHome);
  const candidates = [
    logOf(brain, sessionId),
    path.join(brain, sessionId, '.system_generated/logs/transcript.jsonl'),
    path.join(convDir, `${sessionId}.db`),
    path.join(convDir, `${sessionId}.db-wal`),
  ];
  const stats = await Promise.all(candidates.map((f) => fs.promises.stat(f).catch(() => null)));
  return stats.some((st) => st !== null && nowMs - st.mtimeMs < recentWriteMs);
}

// Returns the subset of `sessionIds` currently open in an outside `agy` process.
export async function geminiOpenElsewhereIds(
  account: Pick<Account, 'configDir'>,
  realHome: string,
  sessionIds: readonly string[],
  opts: GeminiPresenceOptions = {},
): Promise<Set<string>> {
  const unique = [...new Set(sessionIds.filter(isValidSessionId))];
  const open = new Set<string>();
  if (!unique.length) return open;

  const presenceDir = geminiPresenceDir(account, realHome);
  const checks = await Promise.all(
    unique.map(async (sessionId) => {
      const lockPath = path.join(presenceDir, `${sessionId}.lock`);
      const st = await fs.promises.stat(lockPath).catch(() => null);
      return st?.isFile() ? { sessionId, lockPath, realLockPath: realPath(lockPath) } : { sessionId, lockPath: null, realLockPath: null };
    }),
  );

  const withLock = checks.filter((c): c is { sessionId: string; lockPath: string; realLockPath: string } => c.lockPath !== null);
  const fallbackIds = checks.filter((c) => c.lockPath === null).map((c) => c.sessionId);

  if (withLock.length > 0) {
    const target =
      withLock.length <= LSOF_MAX_EXPLICIT
        ? ({ kind: 'files', files: withLock.map((c) => c.lockPath) } as const)
        : ({ kind: 'dir', dir: presenceDir } as const);
    const held = await checkOpenFilesWithLsof(target, { ...opts, ownPids: opts.ownPids ?? ownGeminiPids });
    if (held !== null) {
      for (const c of withLock) {
        if (held.has(c.realLockPath)) open.add(c.sessionId);
      }
    } else {
      for (const c of withLock) fallbackIds.push(c.sessionId);
    }
  }

  if (fallbackIds.length > 0) {
    const nowMs = (opts.now ?? Date.now)();
    const recentWriteMs = opts.recentWriteMs ?? GEMINI_RECENT_WRITE_MS;
    const recent = await Promise.all(
      fallbackIds.map(async (sessionId) => ({
        sessionId,
        active: await hasRecentGeminiWrites(account, realHome, sessionId, nowMs, recentWriteMs),
      })),
    );
    for (const r of recent) if (r.active) open.add(r.sessionId);
  }

  return open;
}
