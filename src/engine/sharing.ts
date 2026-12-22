// One planner and one writer for account sharing (Claude & Gemini), plus consent storage and crash recovery.
// Never writes before applySharing(plan), never overwrites existing files (sets aside to *.pre-share),
// never touches projects/, history.jsonl, .claude.json, credentials, conversations/ or brain/,
// and never logs account names or emails.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Account,
  AccountSharingChoices,
  AccountSharingState,
  CapabilityDiskState,
  Id,
  IsoTime,
  OtherChatsRuleState,
  Provider,
  SharingCapability,
  SharingPlan,
  SharingPlanOp,
  SharingPlanWarning,
} from '../shared/protocol.js';
import { CLAUDE_SETTINGS_ITEMS, CLAUDE_TOOLS_ITEMS, normalizedAccountKey } from './accounts.js';
import { expandHome, isPidAlive, realPath } from './adapters/common.js';
import { readRuleFile, readRuleText, withRule, withoutRule } from './other-chats-rule.js';
import { OTHER_CHATS_RULE_BLOCK } from '../shared/other-chats-rule.js';
import {
  GEMINI_HOOK_DIRS,
  GEMINI_RULE_DIRS,
  GEMINI_TOOL_DIRS,
  ZSHENV_SHIM,
  buildSafeGitConfigContent,
  geminiHome,
  isCircularSharePath,
  isEmptyManagedContent,
  isSecondaryGemini,
  ownsAllLinks,
  planSecondarySettingsJson,
  readManagedManifestState,
  resolvedGeminiSharing,
  transformHooksConfig,
  transformMcpConfig,
  writeAtomic0600,
  writeManagedManifest,
  type AppliedSettingsRecord,
  type AsideItem,
  type GeminiManagedKey,
  type ManagedManifest,
} from './adapters/gemini-common.js';

const MANAGED_MANIFEST = '.orchestrator-managed.json';
const CLAUDE_SESSIONS_ITEMS = ['sessions'] as const;

export const APP_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

/* ---------- consent record & capability diff (stored in orchestrator.db settings table) ---------- */

export interface AccountConsentRecord {
  accountId: Id;
  decidedAt: IsoTime;
  appVersion: string;
  choices: {
    settings: boolean;
    tools: boolean;
    sessions: boolean;
    chatsCrossAccount: boolean;
    handover: boolean;
    otherChats: boolean; // the "My other chats" rule in the account's own CLAUDE.md (Claude only)
  };
  separate: boolean;
  group: string; // 'default' or `separate:${accountId}` (v1 internal group field)
  decidedItems: SharingCapability[];
}

export interface SharingConsentStore {
  version: 1;
  accounts: Record<string, AccountConsentRecord>; // keyed by normalizedAccountKey(account, home)
}

export function emptyConsentStore(): SharingConsentStore {
  return { version: 1, accounts: {} };
}

export function parseSharingConsent(raw: string | undefined): SharingConsentStore {
  if (!raw) return emptyConsentStore();
  try {
    const parsed = JSON.parse(raw) as Partial<SharingConsentStore>;
    if (!parsed || typeof parsed !== 'object' || !parsed.accounts || typeof parsed.accounts !== 'object') {
      return emptyConsentStore();
    }
    const accounts: Record<string, AccountConsentRecord> = {};
    for (const [key, val] of Object.entries(parsed.accounts)) {
      if (!val || typeof val !== 'object') continue;
      const r = val as Partial<AccountConsentRecord>;
      if (typeof r.accountId !== 'string' || typeof r.decidedAt !== 'string') continue;
      const c = (r.choices ?? {}) as Partial<AccountConsentRecord['choices']>;
      accounts[key] = {
        accountId: r.accountId,
        decidedAt: r.decidedAt,
        appVersion: typeof r.appVersion === 'string' ? r.appVersion : '0.0.0',
        choices: {
          settings: c.settings === true,
          tools: c.tools === true,
          sessions: c.sessions === true,
          chatsCrossAccount: c.chatsCrossAccount !== false,
          handover: c.handover === true,
          otherChats: c.otherChats === true,
        },
        separate: r.separate === true,
        group: typeof r.group === 'string' && r.group ? r.group : r.separate === true ? `separate:${r.accountId}` : 'default',
        decidedItems: Array.isArray(r.decidedItems) ? r.decidedItems.filter((x): x is SharingCapability => typeof x === 'string') : [],
      };
    }
    return { version: 1, accounts };
  } catch {
    return emptyConsentStore();
  }
}

export function serializeSharingConsent(store: SharingConsentStore): string {
  return JSON.stringify(store);
}

export function isSecondaryAccount(account: Pick<Account, 'provider' | 'configDir'>, home: string): boolean {
  if (account.provider === 'local' || account.provider === 'grok' || account.provider === 'codex' || !account.configDir) return false; // Grok and Codex accounts share no files
  if (account.provider === 'gemini') return isSecondaryGemini(account, home);
  const full = path.resolve(expandHome(account.configDir, home));
  return realPath(full) !== realPath(path.join(home, '.claude'));
}

export function applicableCapabilities(account: Pick<Account, 'provider' | 'configDir'>, home: string): SharingCapability[] {
  if (account.provider === 'local') return ['chatsCrossAccount'];
  if (!isSecondaryAccount(account, home)) {
    return account.provider === 'claude' ? ['chatsCrossAccount', 'handover', 'otherChats'] : ['chatsCrossAccount', 'handover'];
  }
  return account.provider === 'claude'
    ? ['settings', 'tools', 'sessions', 'chatsCrossAccount', 'handover', 'otherChats']
    : ['settings', 'tools', 'chatsCrossAccount', 'handover'];
}

export function unansweredCapabilities(
  account: Pick<Account, 'provider' | 'configDir'>,
  consent: AccountConsentRecord | undefined,
  home: string,
  capabilities: readonly SharingCapability[] = applicableCapabilities(account, home),
): SharingCapability[] {
  if (!consent) return [];
  const answered = new Set(consent.decidedItems);
  return capabilities.filter((cap) => !answered.has(cap));
}

// What the user decided for an account. Its folder can move behind a link, which gives it another key, and its ID can
// change: "Keep separate" holds by either one, until the user turns it off.
export function consentOf(store: SharingConsentStore, accountId: Id, key: string | null): AccountConsentRecord | undefined {
  const byKey = key === null ? undefined : store.accounts[key];
  if (byKey?.separate) return byKey;
  const own = Object.values(store.accounts).filter((r) => r.accountId === accountId);
  return own.find((r) => r.separate) ?? byKey ?? own.at(-1);
}

// A wall whose account's folder has another key now is kept by the account's ID: the key may come to be another login's.
// It stays at the other accounts that had this folder too, each by its own ID.
// `keys`: the key that each account has now, of those that the app knew before it looked for new ones.
export function wallsByAccount(store: SharingConsentStore, keys: ReadonlyMap<Id, string>): SharingConsentStore {
  const accounts = { ...store.accounts };
  for (const [key, r] of Object.entries(store.accounts)) {
    if (!r.separate || key.startsWith('id:') || (keys.get(r.accountId) ?? key) === key) continue;
    delete accounts[key];
    for (const [id, now] of keys) if (id === r.accountId || now === key) accounts[`id:${id}`] = { ...r, accountId: id, group: `separate:${id}` };
  }
  return { version: 1, accounts };
}

export function recordAccountConsent(
  store: SharingConsentStore,
  account: Pick<Account, 'id' | 'provider' | 'configDir'>,
  home: string,
  choices: AccountSharingChoices,
  chatsCrossAccount: boolean,
  decidedAt: IsoTime,
  appVersion = APP_VERSION,
  capabilities: readonly SharingCapability[] = applicableCapabilities(account, home),
): SharingConsentStore {
  const key = normalizedAccountKey(account, home);
  const prev = consentOf(store, account.id, key);
  const decidedItems = [...new Set([...(prev?.decidedItems ?? []), ...capabilities])];
  const separate = choices.separate === true;
  const isLocal = account.provider === 'local';
  const record: AccountConsentRecord = {
    accountId: account.id,
    decidedAt,
    appVersion,
    choices: {
      settings: separate || isLocal ? false : choices.settings === true,
      tools: separate || isLocal ? false : choices.tools === true,
      sessions: separate || isLocal ? false : account.provider === 'claude' && choices.sessions === true,
      chatsCrossAccount,
      handover: separate || isLocal ? false : choices.handover ?? prev?.choices.handover ?? false,
      otherChats: account.provider === 'claude' ? choices.otherChats ?? prev?.choices.otherChats ?? false : false,
    },
    separate,
    group: separate ? `separate:${account.id}` : 'default',
    decidedItems,
  };
  // It takes the place of all that was decided for this account, under whatever key. A wall of another account that had
  // this key stays, by that account's ID.
  const others = Object.entries(store.accounts).filter(([, r]) => r.accountId !== account.id);
  return { version: 1, accounts: { ...Object.fromEntries(others.map(([k, r]) => [k === key && r.separate ? `id:${r.accountId}` : k, r])), [key]: record } };
}

export function accountGroupOf(accountId: Id, consent: AccountConsentRecord | undefined): string {
  if (!consent?.separate) return 'default';
  return consent.group || `separate:${accountId}`;
}

export function accountsCanTalk(
  aId: Id,
  bId: Id,
  chatsCrossAccount: boolean,
  groupOf: (id: Id) => string,
): boolean {
  if (aId === bId) return true;
  if (!chatsCrossAccount) return false;
  return groupOf(aId) === groupOf(bId);
}

export function accountsCanMove(aId: Id, bId: Id, groupOf: (id: Id) => string): boolean {
  if (aId === bId) return true;
  return groupOf(aId) === groupOf(bId);
}

/* ---------- path, stat & manifest helpers ---------- */

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

export function displayPath(full: string, home: string): string {
  const normHome = path.resolve(home);
  const normFull = path.resolve(full);
  if (normFull === normHome) return '~';
  if (normFull.startsWith(normHome + path.sep)) return `~/${normFull.slice(normHome.length + 1)}`;
  return normFull;
}

function lstatSafe(p: string): { stat: fs.Stats | null; error: NodeJS.ErrnoException | null } {
  try {
    return { stat: fs.lstatSync(p), error: null };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT') return { stat: null, error: null };
    return { stat: null, error: e };
  }
}

function lstatOrNull(p: string): fs.Stats | null {
  const { stat, error } = lstatSafe(p);
  if (error) throw error;
  return stat;
}

function existsLstat(p: string): boolean {
  return lstatOrNull(p) !== null;
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function folderAccessError(dir: string, label: string): string | null {
  const { stat, error } = lstatSafe(dir);
  if (error) return `Cannot inspect ${label} (${error.code ?? 'error'}).`;
  if (!stat) return null;
  if (!isDir(dir)) return `${label} is not a folder.`;
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return `Cannot read ${label}${code ? ` (${code})` : ''}.`;
  }
  return null;
}

function findLastAsideIndex(list: readonly AsideItem[], origPath: string): number {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.origPath === origPath) return i;
  }
  return -1;
}

// True when `dst` is a symlink whose target resolves to `expectedTarget`.
function isSymlinkTo(dst: string, expectedTarget: string): boolean {
  const st = lstatOrNull(dst);
  if (!st?.isSymbolicLink()) return false;
  let raw: string;
  try {
    raw = fs.readlinkSync(dst);
  } catch {
    return false;
  }
  const resolved = path.resolve(path.dirname(dst), raw);
  return realPath(resolved) === realPath(path.resolve(expectedTarget));
}

// Next unused `<dst>.pre-share`, `<dst>.pre-share.2`, ... so unrecorded .pre-share files/dirs are never overwritten.
export function nextPreSharePath(dst: string): string {
  const first = `${dst}.pre-share`;
  if (!existsLstat(first)) return first;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${dst}.pre-share.${n}`;
    if (!existsLstat(candidate)) return candidate;
  }
  throw new Error(`Could not find a free .pre-share name for ${dst}`);
}

// True when `<claudeDir>/sessions` is a real directory holding a live session socket or live pid entry.
export function hasRunningClaudeSessions(sessionsDir: string): boolean {
  const st = lstatOrNull(sessionsDir);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  let names: string[];
  try {
    names = fs.readdirSync(sessionsDir);
  } catch {
    return false;
  }
  for (const name of names) {
    const full = path.join(sessionsDir, name);
    const entryStat = lstatOrNull(full);
    if (!entryStat) continue;
    if (entryStat.isSocket()) return true;
    if (name.endsWith('.json') && entryStat.isFile()) {
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as { pid?: unknown };
        if (typeof parsed.pid === 'number' && parsed.pid > 0 && isPidAlive(parsed.pid)) return true;
      } catch {
        // unreadable or partial file: ignore
      }
    }
  }
  return false;
}

/* ---------- Claude manifest (.orchestrator-managed.json) ---------- */

interface ClaudeManagedManifest {
  version: 1;
  choices: { settings: boolean; tools: boolean; sessions: boolean };
  links: string[];
  setAside: AsideItem[];
  pending?: PendingSharingRecord;
}

type ClaudeManifestState =
  | { status: 'ok'; manifest: ClaudeManagedManifest }
  | { status: 'missing' }
  | { status: 'unreadable' };

function readClaudeManifestState(dir: string): ClaudeManifestState {
  const file = path.join(dir, MANAGED_MANIFEST);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'unreadable' };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ClaudeManagedManifest>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { status: 'unreadable' };
    const c = (parsed.choices ?? {}) as Partial<ClaudeManagedManifest['choices']>;
    const links = Array.isArray(parsed.links) ? parsed.links.filter((x): x is string => typeof x === 'string') : [];
    const setAside = Array.isArray(parsed.setAside)
      ? parsed.setAside.filter(
          (x): x is AsideItem => !!x && typeof x === 'object' && typeof x.origPath === 'string' && typeof x.asidePath === 'string',
        )
      : [];
    return {
      status: 'ok',
      manifest: {
        version: 1,
        choices: { settings: c.settings === true, tools: c.tools === true, sessions: c.sessions === true },
        links,
        setAside,
        ...(parsed.pending && typeof parsed.pending === 'object' ? { pending: parsed.pending as PendingSharingRecord } : {}),
      },
    };
  } catch {
    return { status: 'unreadable' };
  }
}

function writeClaudeManifest(dir: string, manifest: ClaudeManagedManifest): void {
  writeAtomic0600(path.join(dir, MANAGED_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 0o600);
}

/* ---------- executable ops & write-ahead pending record ---------- */

type ExecOp =
  | { kind: 'create_dir'; path: string }
  | { kind: 'set_aside'; from: string; to: string }
  | { kind: 'link'; path: string; target: string }
  | { kind: 'unlink'; path: string; target: string }
  | { kind: 'write'; path: string; key?: GeminiManagedKey; content: string; hash: string; prevHash: string | null }
  | { kind: 'remove'; path: string; expectedHash: string }
  | { kind: 'restore'; from: string; to: string }
  | { kind: 'sync_settings'; path: string; content: string; nextHash: string; prevHash: string | null };

interface PendingSharingRecord {
  version: 1;
  provider: Provider;
  ops: ExecOp[];
  finalClaudeManifest?: ClaudeManagedManifest;
  finalGeminiManifest?: ManagedManifest;
  prevAppliedSettings?: AppliedSettingsRecord;
  prevCreatedSettingsJson?: boolean;
  deleteManifestWhenDone: boolean;
}

/* ---------- live disk inspection (read-only) ---------- */

export function inspectAccountSharing(
  account: Pick<Account, 'id' | 'provider' | 'configDir'>,
  home: string,
  consent: AccountConsentRecord | undefined,
  setupCompletedAt: IsoTime | null,
): AccountSharingState {
  const isLocal = account.provider === 'local';
  const isSecondary = isSecondaryAccount(account, home);
  const primaryRoot = path.join(home, account.provider === 'local' ? '.gemini' : `.${account.provider}`);
  const fullDir = account.configDir ? path.resolve(expandHome(account.configDir, home)) : primaryRoot;
  const folder = isLocal && !account.configDir ? '~/.claude-local' : displayPath(fullDir, home);
  const primaryFolder = isLocal ? '' : displayPath(primaryRoot, home);
  const separate = consent?.separate === true;
  const group = accountGroupOf(account.id, consent);
  const unanswered = unansweredCapabilities(account, consent, home);
  const needsReview = !isLocal && !consent && setupCompletedAt !== null && isSecondary;

  const off: CapabilityDiskState = { on: false, linkedAlready: false };
  if (!isSecondary) {
    return {
      accountId: account.id,
      isSecondary: false,
      folder,
      primaryFolder,
      settings: off,
      tools: off,
      sessions: off,
      ...(account.provider === 'claude' ? { otherChats: inspectOtherChatsRule(fullDir, primaryRoot, false, home) } : {}),
      separate,
      group,
      decidedAt: consent?.decidedAt ?? null,
      unansweredCapabilities: unanswered,
      needsReview: false,
      hasPreShare: false,
    };
  }

  const makeWarnState = (warning: string): AccountSharingState => ({
    accountId: account.id,
    isSecondary: true,
    folder,
    primaryFolder,
    settings: off,
    tools: off,
    sessions: off,
    separate,
    group,
    decidedAt: consent?.decidedAt ?? null,
    unansweredCapabilities: unanswered,
    needsReview,
    hasPreShare: false,
    warning,
  });

  if (account.provider === 'claude') {
    const accessErr = folderAccessError(fullDir, folder);
    if (accessErr) return makeWarnState(accessErr);
    try {
      const mState = readClaudeManifestState(fullDir);
      const manifest = mState.status === 'ok' ? mState.manifest : null;
      const ownedLinks = new Set(manifest?.links ?? []);

      const inspectGroup = (items: readonly string[], cap: 'settings' | 'tools' | 'sessions'): CapabilityDiskState => {
        let anyLinked = false;
        let anyUnclaimed = false;
        let anyPrimaryExists = false;
        for (const item of items) {
          const src = path.join(primaryRoot, item);
          const dst = path.join(fullDir, item);
          if (existsLstat(src)) anyPrimaryExists = true;
          if (isSymlinkTo(dst, src)) {
            anyLinked = true;
            if (!ownedLinks.has(item)) anyUnclaimed = true;
          }
        }
        if (anyLinked) return { on: true, linkedAlready: anyUnclaimed };
        if (!anyPrimaryExists && manifest?.choices[cap] === true) return { on: true, linkedAlready: false };
        return { on: false, linkedAlready: false };
      };

      const hasPreShare = (manifest?.setAside ?? []).some((a) => existsLstat(a.asidePath));
      return {
        accountId: account.id,
        isSecondary: true,
        folder,
        primaryFolder,
        settings: inspectGroup(CLAUDE_SETTINGS_ITEMS, 'settings'),
        tools: inspectGroup(CLAUDE_TOOLS_ITEMS, 'tools'),
        sessions: inspectGroup(CLAUDE_SESSIONS_ITEMS, 'sessions'),
        otherChats: inspectOtherChatsRule(fullDir, primaryRoot, true, home),
        separate,
        group,
        decidedAt: consent?.decidedAt ?? null,
        unansweredCapabilities: unanswered,
        needsReview,
        hasPreShare,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return makeWarnState(`Cannot inspect ${folder}${code ? ` (${code})` : ''}.`);
    }
  }

  // Secondary Gemini
  const agyHome = geminiHome(account, home);
  const dotGemini = path.join(agyHome, '.gemini');
  const gemAccessErr =
    folderAccessError(agyHome, folder) ??
    folderAccessError(dotGemini, displayPath(dotGemini, home)) ??
    folderAccessError(path.join(dotGemini, 'config'), displayPath(path.join(dotGemini, 'config'), home)) ??
    folderAccessError(path.join(dotGemini, 'antigravity-cli'), displayPath(path.join(dotGemini, 'antigravity-cli'), home));
  if (gemAccessErr) return makeWarnState(gemAccessErr);

  try {
    const mState = readManagedManifestState(agyHome);
    const manifest = mState.status === 'ok' ? mState.manifest : null;
    const resolved = resolvedGeminiSharing(manifest);
    const ownedLinks = new Set(manifest?.links ?? []);
    const legacyShared = manifest !== null && ownsAllLinks(manifest);

    const inspectGeminiGroup = (
      dirs: readonly string[],
      managedFile: 'AGENTS.md' | 'mcp_config.json',
      cap: 'settings' | 'tools',
    ): CapabilityDiskState => {
      let anyActive = false;
      let anyUnclaimed = false;
      let anyPrimaryExists = false;

      for (const rel of dirs) {
        const src = path.join(primaryRoot, rel);
        const dst = path.join(dotGemini, rel);
        if (isDir(src)) anyPrimaryExists = true;
        if (isSymlinkTo(dst, src)) {
          anyActive = true;
          if (!ownedLinks.has(rel) && !legacyShared) anyUnclaimed = true;
        }
      }

      const srcFile = path.join(primaryRoot, 'config', managedFile);
      const dstFile = path.join(dotGemini, 'config', managedFile);
      if (existsLstat(srcFile)) anyPrimaryExists = true;
      if (isSymlinkTo(dstFile, srcFile)) {
        anyActive = true;
        anyUnclaimed = true;
      } else if (manifest?.hashes[managedFile]) {
        const st = lstatOrNull(dstFile);
        if (st && !st.isSymbolicLink() && st.isFile()) {
          try {
            if (sha256(fs.readFileSync(dstFile, 'utf8')) === manifest.hashes[managedFile]) anyActive = true;
          } catch {
            // ignore unreadable
          }
        }
      }

      if (cap === 'settings') {
        const primarySettingsPath = path.join(primaryRoot, 'antigravity-cli', 'settings.json');
        const secSettingsPath = path.join(dotGemini, 'antigravity-cli', 'settings.json');
        try {
          if (existsLstat(primarySettingsPath)) {
            const parsed = JSON.parse(fs.readFileSync(primarySettingsPath, 'utf8')) as { permissions?: { allow?: unknown[] } };
            if (Array.isArray(parsed?.permissions?.allow) && parsed.permissions.allow.length > 0) anyPrimaryExists = true;
          }
        } catch {
          // ignore invalid json during read-only status
        }
        const secSt = lstatOrNull(secSettingsPath);
        if ((manifest?.appliedSettings?.allow?.length ?? 0) > 0 && secSt && !secSt.isSymbolicLink() && secSt.isFile()) {
          try {
            const parsed = JSON.parse(fs.readFileSync(secSettingsPath, 'utf8')) as { permissions?: { allow?: unknown[] } };
            const secAllow = new Set(Array.isArray(parsed?.permissions?.allow) ? parsed.permissions.allow : []);
            if (manifest!.appliedSettings!.allow.some((r) => secAllow.has(r))) anyActive = true;
          } catch {
            // ignore
          }
        }
      }

      if (anyActive) return { on: true, linkedAlready: anyUnclaimed };
      if (!anyPrimaryExists && (cap === 'settings' ? resolved.settings : resolved.tools)) {
        return { on: true, linkedAlready: false };
      }
      return { on: false, linkedAlready: false };
    };

    const hasPreShare = (manifest?.setAside ?? []).some((a) => existsLstat(a.asidePath));
    return {
      accountId: account.id,
      isSecondary: true,
      folder,
      primaryFolder,
      settings: inspectGeminiGroup(GEMINI_RULE_DIRS, 'AGENTS.md', 'settings'),
      tools: inspectGeminiGroup(GEMINI_TOOL_DIRS, 'mcp_config.json', 'tools'),
      sessions: off,
      separate,
      group,
      decidedAt: consent?.decidedAt ?? null,
      unansweredCapabilities: unanswered,
      needsReview,
      hasPreShare,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return makeWarnState(`Cannot inspect ${folder}${code ? ` (${code})` : ''}.`);
  }
}

/* ---------- disk fingerprinting (drift detection between plan and apply) ---------- */

// Fingerprints only what the plan depends on: existence, kind, symlink target, and content hash ONLY for files
// that will be written, removed, or compared. Never records directory mtime or directory contents.
function fingerprintPath(p: string, includeHash: boolean): string {
  const { stat: st, error } = lstatSafe(p);
  if (error) return `${p}:err:${error.code ?? 'unknown'}`;
  if (!st) return `${p}:missing`;
  if (st.isSymbolicLink()) {
    let target = '';
    try {
      target = fs.readlinkSync(p);
    } catch {
      target = '?';
    }
    return `${p}:link:${target}`;
  }
  if (st.isDirectory()) return `${p}:dir`;
  if (st.isFile()) {
    if (includeHash) {
      try {
        return `${p}:file:${sha256(fs.readFileSync(p))}`;
      } catch {
        return `${p}:file:unreadable`;
      }
    }
    return `${p}:file`;
  }
  return `${p}:other`;
}

/* ---------- the "My other chats" rule in a Claude account's CLAUDE.md ---------- */

// One whole-file write, made atomically (temp file and rename): a crash leaves the old file or the new one.
interface RuleEdit {
  file: string; // real path: a CLAUDE.md that is a symlink is written at its target
  prevHash: string | null; // null: the file is created
  nextHash: string;
  content: string;
  mode: number;
}

interface RulePlan {
  state: OtherChatsRuleState; // what is on disk now
  fp: string; // what the plan depends on; ignores the app's own block, so two accounts sharing one file apply together
  op: SharingPlanOp | null;
  edit: RuleEdit | null;
  warning: SharingPlanWarning | null;
  note: string | null;
}

const RULE_NAME = 'the "My other chats" rule';
const RULE_NAME_START = 'The "My other chats" rule';

function isWritable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// want undefined: leave the rule as it is. settings: the secondary account's "Settings and rules" choice in this plan
// (undefined: as on disk), which decides whether CLAUDE.md is linked to the main folder's. baseOps: the plan's other
// ops, run first, which can set CLAUDE.md aside or bring it back.
function planOtherChatsRule(
  dir: string,
  primaryRoot: string,
  isSecondary: boolean,
  home: string,
  want: boolean | undefined,
  settings: boolean | undefined,
  baseOps: readonly SharingPlanOp[] = [],
): RulePlan {
  const realHome = realPath(home);
  const show = (p: string) => {
    const shown = displayPath(p, home);
    return shown.startsWith('~') ? shown : displayPath(p, realHome);
  };
  const md = path.join(dir, 'CLAUDE.md');
  const none = { op: null, edit: null, warning: null, note: null };
  const warn = (file: string, message: string): SharingPlanWarning => ({ item: 'CLAUDE.md', path: file, reason: 'unreadable_file', message: `${message} ${RULE_NAME_START} is left as it is.` });
  const unreadable = (file: string, message: string, fp: string): RulePlan => ({
    ...none,
    state: { on: false, status: 'unreadable', file: show(file), message },
    fp,
    warning: want !== true ? null : warn(file, message),
  });
  const restartNote = () =>
    hasRunningClaudeSessions(realPath(path.join(dir, 'sessions')))
      ? 'Claude chats are running on this account: they read the change only after they restart.'
      : 'Terminal Claude chats that are already open read the change only after they restart.';
  // Takes the block out of a CLAUDE.md that the plan's other ops move: read at `readPath` now, written where it is after
  // them (`movedTo`, or the file a symlink points to, which does not move).
  const removalAcrossMove = (readPath: string, movedTo: string): Pick<RulePlan, 'fp' | 'op' | 'edit' | 'warning'> | null => {
    const rf = readRuleFile(readPath, show);
    if (!rf.ok || rf.content === null) return null;
    const text = readRuleText(rf.content);
    if (!text.ok || !text.block) return null;
    const file = rf.file === readPath ? movedTo : rf.file;
    const fp = `rule-move:${rf.file}:${sha256(rf.content)}`;
    if (!isWritable(rf.file)) return { fp, op: null, edit: null, warning: warn(rf.file, `${show(rf.file)} is read-only.`) };
    const next = withoutRule(rf.content, text);
    return {
      fp,
      op: { kind: 'rule_block', path: file, on: false, capability: 'otherChats', text: OTHER_CHATS_RULE_BLOCK, label: `Remove ${RULE_NAME} from ${show(file)} (only its marked lines)` },
      edit: { file, prevHash: sha256(rf.content), nextHash: sha256(next), content: next, mode: rf.mode },
      warning: null,
    };
  };
  const claudeMdOp = <K extends 'set_aside' | 'restore'>(kind: K) =>
    baseOps.find((o): o is Extract<SharingPlanOp, { kind: K }> => o.kind === kind && 'item' in o && o.item === 'CLAUDE.md');
  try {
    const linkFp = fingerprintPath(md, false);
    let mainFile: boolean | undefined;
    if (isSecondary) {
      const src = path.join(primaryRoot, 'CLAUDE.md');
      const linkedNow = isSymlinkTo(md, src);
      const willLink = existsLstat(src) && !isCircularSharePath(src, md, dir);
      mainFile = willLink;
      if (settings === undefined ? linkedNow : settings && (linkedNow || willLink)) {
        const primary = readRuleFile(src, show);
        const text = primary.ok ? readRuleText(primary.content ?? '') : null;
        const state: OtherChatsRuleState = { on: !!(text?.ok && text.block), status: 'from_primary', file: show(primary.file), mainFile };
        // Turned off while CLAUDE.md is set aside for the link: the set-aside copy loses the block, so it cannot come back.
        const aside = want === false ? claudeMdOp('set_aside') : undefined;
        const removal = aside ? removalAcrossMove(md, aside.to) : null;
        if (removal) return { ...none, ...removal, state, fp: `rule:${linkFp}:from_primary:${removal.fp}`, note: removal.op ? restartNote() : null };
        return { ...none, state, fp: `rule:${linkFp}:from_primary` };
      }
      if (settings === false && linkedNow) {
        // CLAUDE.md stops being the main folder's in this Apply. Unless the rule is wanted, a block in the file that
        // comes back is taken out; adding it waits for the next review.
        const state: OtherChatsRuleState = { on: false, status: 'from_primary', file: show(src), mainFile };
        const restore = want !== true ? claudeMdOp('restore') : undefined;
        const removal = restore ? removalAcrossMove(restore.from, md) : null;
        if (removal) return { ...none, ...removal, state, fp: `rule:${linkFp}:unlinking:${removal.fp}`, note: removal.op ? restartNote() : null };
        return {
          ...none,
          state,
          fp: `rule:${linkFp}:unlinking`,
          note: want ? `${RULE_NAME_START} is not written this time, because ${show(md)} changes in this Apply. Review again afterwards to add it.` : null,
        };
      }
    }
    const rf = readRuleFile(md, show);
    if (!rf.ok) return unreadable(rf.file, rf.message, `rule:${linkFp}:unreadable`);
    const content = rf.content ?? '';
    const text = readRuleText(content);
    if (!text.ok) {
      return unreadable(rf.file, `The Orchestrator markers in ${show(rf.file)} were changed by hand.`, `rule:${linkFp}:${rf.file}:${sha256(content)}`);
    }
    const outside = text.block ? content.slice(0, text.block.start) + content.slice(text.block.end) : content;
    const state: OtherChatsRuleState = {
      on: !!text.block,
      status: text.userRule && !text.block ? 'user_rule' : 'own',
      file: show(rf.file),
      ...(mainFile !== undefined ? { mainFile } : {}),
    };
    const fp = `rule:${linkFp}:${rf.file}:${rf.content === null ? 'missing' : sha256(outside)}`;
    const file = show(rf.file);
    if (want === true && text.userRule) {
      return {
        ...none,
        state,
        fp,
        warning: {
          item: 'CLAUDE.md',
          path: rf.file,
          reason: 'own_rule',
          message: `You have your own rule: ${file} already has a "My other chats" heading, so nothing is written.`,
        },
      };
    }
    let next: string | null = null;
    let label = '';
    if (want === true && !text.block?.current) {
      next = withRule(content, text);
      label = text.block ? `Update ${RULE_NAME} in ${file}` : rf.content === null ? `Create ${file} with ${RULE_NAME}` : `Add ${RULE_NAME} to ${file}`;
    } else if (want === false && text.block) {
      next = withoutRule(content, text);
      label = `Remove ${RULE_NAME} from ${file} (only its marked lines)`;
    }
    if (next === null) return { ...none, state, fp };
    if (rf.content !== null && !isWritable(rf.file)) return { ...none, state, fp, warning: warn(rf.file, `${file} is read-only.`) };
    const written = readRuleText(next);
    const blockText = written.ok && written.block ? next.slice(written.block.start, written.block.end) : OTHER_CHATS_RULE_BLOCK;
    return {
      state,
      fp,
      op: { kind: 'rule_block', path: rf.file, on: want === true, capability: 'otherChats', text: blockText, label },
      edit: { file: rf.file, prevHash: rf.content === null ? null : sha256(content), nextHash: sha256(next), content: next, mode: rf.mode },
      warning: null,
      note: restartNote(),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return unreadable(md, `Cannot inspect ${show(md)}${code ? ` (${code})` : ''}.`, `rule:${md}:err:${code ?? 'unknown'}`);
  }
}

function inspectOtherChatsRule(dir: string, primaryRoot: string, isSecondary: boolean, home: string): OtherChatsRuleState {
  return planOtherChatsRule(dir, primaryRoot, isSecondary, home, undefined, undefined).state;
}

// The file changed between the preview and the write: the Apply is undone and reported as stale.
class RuleFileMoved extends Error {}

// Writes the planned file only while it still holds what the plan read; never overwrites anything else.
function executeRuleEdit(edit: RuleEdit, rollback?: (() => void)[]): void {
  const st = lstatOrNull(edit.file);
  if (!st) {
    if (edit.prevHash !== null) throw new RuleFileMoved();
    writeAtomic0600(edit.file, edit.content, edit.mode);
    rollback?.push(() => fs.rmSync(edit.file, { force: true }));
    return;
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new RuleFileMoved();
  const prev = fs.readFileSync(edit.file);
  const hash = sha256(prev);
  if (hash === edit.nextHash) return; // another account's Apply wrote the same file a moment ago
  if (hash !== edit.prevHash) throw new RuleFileMoved();
  const mode = st.mode & 0o777;
  writeAtomic0600(edit.file, edit.content, mode);
  rollback?.push(() => writeAtomic0600(edit.file, prev, mode));
}

/* ---------- internal planner (shared by planSharing and applySharing) ---------- */

export interface PlanSharingAccount {
  id: Id | null;
  name: string;
  provider: Provider;
  configDir: string | null;
}

export interface PlanSharingOptions {
  chatsCrossAccount?: boolean;
  isNew?: boolean; // true when folder does not exist yet (queued in step 2)
  current?: {
    separate?: boolean;
    handover?: boolean;
    chatsCrossAccount?: boolean;
  };
  acrossWall?: string | null; // filesAcrossWall()
}

export interface AccountFiles {
  account: PlanSharingAccount;
  choices: Pick<AccountSharingChoices, 'settings' | 'tools' | 'sessions' | 'separate'>; // as they are once the plans are applied
}

// What the review says of files that go across "Keep separate": the accounts that use those of a separate main account,
// or null. The app does not cut their links by itself: they belong to other accounts, and the user may have made them.
export function filesAcrossWall(account: PlanSharingAccount, all: readonly AccountFiles[], home: string): string | null {
  const main = all.find((x) => x.account.provider === account.provider && x.account.provider !== 'local' && !isSecondaryAccount(x.account, home));
  if (!main?.choices.separate) return null;
  const list = (words: string[]) => words.join(', ').replace(/, ([^,]*)$/, ' and $1');
  const uses = ({ choices: c }: AccountFiles) =>
    [c.settings && 'its settings and rules', c.tools && 'its skills, plugins and tools', c.sessions && 'its open sessions'].filter((x) => x !== false).join(' and ');
  const users = all.filter((x) => x.account.provider === account.provider && x !== main && uses(x));
  if (isSecondaryAccount(account, home)) {
    const own = users.find((x) => x.account.id === account.id && x.account.name === account.name);
    return own ? `${main.account.name} is kept separate, but this account uses ${uses(own)}.` : null;
  }
  if (!users.length) return null;
  return `Its files are not walled off: ${list(users.map((x) => `${x.account.name} uses ${uses(x)}`))}. To end that, turn it off at ${users.length > 1 ? 'these accounts' : 'that account'}.`;
}

interface InternalPlanResult {
  plan: SharingPlan;
  pending: PendingSharingRecord | null;
  manifestDir: string | null;
  rule?: RuleEdit | null;
}

function buildRuleNotes(provider: Provider, choices: AccountSharingChoices, opts: PlanSharingOptions): string[] {
  const notes: string[] = [];
  const prevSeparate = opts.current?.separate === true;
  const prevHandover = opts.current?.handover === true;
  const prevCross = opts.current?.chatsCrossAccount ?? true;

  if (choices.separate !== prevSeparate) {
    notes.push(
      choices.separate
        ? provider === 'local'
          ? 'Keep separate: messages, opening chats, moving chats and the small-jobs rule are walled off from other accounts.'
          : `Keep separate: ${opts.acrossWall ? '' : 'files, '}messages, opening chats and handover are walled off from other accounts.`
        : 'Keep separate: off (account can talk to other non-separate accounts).',
    );
  }
  if (opts.acrossWall) notes.push(opts.acrossWall);
  if (opts.chatsCrossAccount !== undefined && opts.chatsCrossAccount !== prevCross) {
    notes.push(
      opts.chatsCrossAccount
        ? 'Chats talking across accounts: on for the whole app.'
        : 'Chats talking across accounts: off for the whole app.',
    );
  }
  if (provider !== 'local' && choices.handover !== undefined) {
    const nextHandover = choices.separate ? false : choices.handover;
    if (nextHandover !== prevHandover) {
      if (nextHandover) {
        notes.push('Move chats at a limit: included in automatic handover.');
      } else if (!choices.separate) {
        notes.push('Move chats at a limit: excluded from automatic handover.');
      }
    }
  }
  return notes;
}

// The plan for links and synced files, plus the "My other chats" rule of a Claude account.
function planSharingInternal(
  account: PlanSharingAccount,
  rawChoices: AccountSharingChoices,
  home: string,
  opts: PlanSharingOptions = {},
): InternalPlanResult {
  const base = planSharingBase(account, rawChoices, home, opts);
  if (account.provider !== 'claude' || sharingBlocked(base.plan)) return base;
  const primaryRoot = path.join(home, '.claude');
  const isSecondary = isSecondaryAccount(account, home);
  const dir = account.configDir ? path.resolve(expandHome(account.configDir, home)) : primaryRoot;
  const rule = planOtherChatsRule(
    dir,
    primaryRoot,
    isSecondary,
    home,
    base.plan.choices.otherChats,
    isSecondary ? base.plan.choices.settings : undefined,
    base.plan.ops,
  );
  return {
    ...base,
    plan: {
      ...base.plan,
      fingerprint: sha256(`${base.plan.fingerprint}\n${rule.fp}`),
      ops: rule.op ? [...base.plan.ops, rule.op] : base.plan.ops,
      warnings: rule.warning ? [...base.plan.warnings, rule.warning] : base.plan.warnings,
      ruleNotes: rule.note ? [...base.plan.ruleNotes, rule.note] : base.plan.ruleNotes,
    },
    rule: rule.edit,
  };
}

function planSharingBase(
  account: PlanSharingAccount,
  rawChoices: AccountSharingChoices,
  home: string,
  opts: PlanSharingOptions = {},
): InternalPlanResult {
  const separate = rawChoices.separate === true;
  const isLocal = account.provider === 'local';
  const choices: AccountSharingChoices = {
    settings: separate || isLocal ? false : rawChoices.settings === true,
    tools: separate || isLocal ? false : rawChoices.tools === true,
    sessions: separate || isLocal ? false : account.provider === 'claude' && rawChoices.sessions === true,
    separate,
    ...(!isLocal && rawChoices.handover !== undefined ? { handover: separate ? false : rawChoices.handover } : {}),
    ...(account.provider === 'claude' && rawChoices.otherChats !== undefined ? { otherChats: rawChoices.otherChats } : {}),
  };

  const primaryRoot = path.join(home, account.provider === 'local' ? '.gemini' : `.${account.provider}`);
  const isSecondary = isSecondaryAccount(account, home);
  const fullDir = account.configDir ? path.resolve(expandHome(account.configDir, home)) : primaryRoot;
  const folder = isLocal && !account.configDir ? '~/.claude-local' : displayPath(fullDir, home);
  const ruleNotes = buildRuleNotes(account.provider, choices, opts);

  if (isLocal || !isSecondary) {
    const fp = sha256(`${isLocal ? 'local' : 'primary'}:${account.provider}:${fullDir}:${JSON.stringify(choices)}`);
    return {
      plan: {
        accountId: account.id,
        accountName: account.name,
        provider: account.provider,
        configDir: account.configDir,
        folder,
        isNew: false,
        choices,
        fingerprint: fp,
        ops: [],
        warnings: [],
        ruleNotes,
      },
      pending: null,
      manifestDir: null,
    };
  }

  const makePlanError = (message: string, reason: SharingPlanWarning['reason'] = 'missing_folder'): InternalPlanResult => ({
    plan: {
      accountId: account.id,
      accountName: account.name,
      provider: account.provider,
      configDir: fullDir,
      folder,
      isNew: false,
      choices,
      fingerprint: sha256(`err:${account.provider}:${fullDir}:${message}`),
      ops: [],
      warnings: [{ item: folder, path: fullDir, reason, message }],
      ruleNotes:
        account.provider === 'gemini'
          ? [...ruleNotes, 'Before each chat the safety rules, hooks, .zshenv and .gitconfig are brought up to date from ~/.gemini.']
          : ruleNotes,
    },
    pending: null,
    manifestDir: null,
  });

  try {
    if (account.provider === 'claude') {
      return planClaudeInternal(account, choices, fullDir, primaryRoot, home, opts, ruleNotes);
    }
    return planGeminiInternal(account, choices, fullDir, primaryRoot, home, opts, ruleNotes);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return makePlanError(`Cannot inspect ${folder}${code ? ` (${code})` : ''}. Existing files are left untouched.`);
  }
}

function addAsideIfMissing(list: AsideItem[], item: AsideItem): void {
  if (!list.some((a) => a.origPath === item.origPath && a.asidePath === item.asidePath)) {
    list.push(item);
  }
}

function removeAsideEntry(list: AsideItem[], origPath: string, asidePath: string): void {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!.origPath === origPath && list[i]!.asidePath === asidePath) {
      list.splice(i, 1);
    }
  }
}

function planClaudeInternal(
  account: PlanSharingAccount,
  choices: AccountSharingChoices,
  dir: string,
  primaryRoot: string,
  home: string,
  opts: PlanSharingOptions,
  ruleNotes: string[],
): InternalPlanResult {
  const folder = displayPath(dir, home);
  const { stat: dirStat, error: dirErr } = lstatSafe(dir);
  const isNew = opts.isNew === true || (!dirStat && !dirErr);
  const ops: SharingPlanOp[] = [];
  const execOps: ExecOp[] = [];
  const warnings: SharingPlanWarning[] = [];
  const manifestPath = path.join(dir, MANAGED_MANIFEST);
  const fpEntries: string[] = [fingerprintPath(dir, false), fingerprintPath(manifestPath, true)];

  const accessErr = folderAccessError(dir, folder);
  if (accessErr) {
    return {
      plan: {
        accountId: account.id,
        accountName: account.name,
        provider: 'claude',
        configDir: dir,
        folder,
        isNew: false,
        choices,
        fingerprint: sha256(fpEntries.sort().join('\n')),
        ops: [],
        warnings: [{ item: folder, path: dir, reason: 'missing_folder', message: accessErr }],
        ruleNotes,
      },
      pending: null,
      manifestDir: null,
    };
  }

  if (!dirStat) {
    ops.push({ kind: 'create_dir', path: dir, label: `Create folder ${folder}` });
    execOps.push({ kind: 'create_dir', path: dir });
    execOps.push({ kind: 'create_dir', path: path.join(dir, 'projects') });
  }

  const mState = dirStat ? readClaudeManifestState(dir) : { status: 'missing' as const };
  if (mState.status === 'unreadable') {
    return {
      plan: {
        accountId: account.id,
        accountName: account.name,
        provider: 'claude',
        configDir: dir,
        folder,
        isNew: false,
        choices,
        fingerprint: sha256(fpEntries.sort().join('\n')),
        ops: [],
        warnings: [
          {
            item: MANAGED_MANIFEST,
            path: manifestPath,
            reason: 'unreadable_manifest',
            message: `Cannot read ${displayPath(manifestPath, home)}. Existing files are left untouched.`,
          },
        ],
        ruleNotes,
      },
      pending: null,
      manifestDir: null,
    };
  }
  const prevManifest: ClaudeManagedManifest =
    mState.status === 'ok'
      ? mState.manifest
      : { version: 1, choices: { settings: false, tools: false, sessions: false }, links: [], setAside: [] };

  const hasStalePending = prevManifest.pending !== undefined;
  const prevPending =
    prevManifest.pending && typeof prevManifest.pending === 'object' && Array.isArray(prevManifest.pending.ops)
      ? prevManifest.pending
      : null;

  const ownedLinks = new Set(prevManifest.links);
  const nextLinks = new Set(prevManifest.links);
  const nextSetAside: AsideItem[] = [...prevManifest.setAside];
  const findAside = (origPath: string) => findLastAsideIndex(nextSetAside, origPath);
  const pendingTouchedItems = new Set<string>();

  if (prevPending) {
    fpEntries.push(`pending:${sha256(JSON.stringify(prevPending))}`);
    for (const op of prevPending.ops) {
      if (op.kind === 'set_aside') {
        pendingTouchedItems.add(path.basename(op.from));
        if (existsLstat(op.to)) addAsideIfMissing(nextSetAside, { origPath: op.from, asidePath: op.to });
      } else if (op.kind === 'link') {
        const item = path.basename(op.path);
        pendingTouchedItems.add(item);
        if (isSymlinkTo(op.path, op.target)) {
          ownedLinks.add(item);
          nextLinks.add(item);
        }
      } else if (op.kind === 'unlink') {
        pendingTouchedItems.add(path.basename(op.path));
      } else if (op.kind === 'restore') {
        pendingTouchedItems.add(path.basename(op.to));
        if (!existsLstat(op.from) && existsLstat(op.to)) {
          removeAsideEntry(nextSetAside, op.to, op.from);
        }
      }
    }
    for (const a of prevPending.finalClaudeManifest?.setAside ?? []) {
      if (existsLstat(a.asidePath)) {
        addAsideIfMissing(nextSetAside, a);
        pendingTouchedItems.add(path.basename(a.origPath));
      }
    }
  }

  const allItems: { cap: 'settings' | 'tools' | 'sessions'; on: boolean; item: string }[] = [
    ...CLAUDE_SETTINGS_ITEMS.map((item) => ({ cap: 'settings' as const, on: choices.settings, item })),
    ...CLAUDE_TOOLS_ITEMS.map((item) => ({ cap: 'tools' as const, on: choices.tools, item })),
    ...CLAUDE_SESSIONS_ITEMS.map((item) => ({ cap: 'sessions' as const, on: choices.sessions, item })),
  ];
  // Process any items left half-done by a previous pending record FIRST so finishing/undoing them leads the list.
  const orderedItems = [
    ...allItems.filter((x) => pendingTouchedItems.has(x.item)),
    ...allItems.filter((x) => !pendingTouchedItems.has(x.item)),
  ];

  // Track effective choices (if sessions is blocked by running sessions, keep its choice false until closed).
  const effectiveChoices = { settings: choices.settings, tools: choices.tools, sessions: choices.sessions };

  for (const { cap, on, item } of orderedItems) {
    const src = path.join(primaryRoot, item);
    const dst = path.join(dir, item);
    const srcLabel = displayPath(src, home);
    const dstLabel = displayPath(dst, home);
    fpEntries.push(fingerprintPath(src, false));
    fpEntries.push(fingerprintPath(dst, false));
    const asideIdx = findAside(dst);
    if (asideIdx >= 0) fpEntries.push(fingerprintPath(nextSetAside[asideIdx]!.asidePath, false));

    if (on) {
      if (!existsLstat(src)) {
        // If a previous interrupted apply set aside dst and primary has since vanished, restore dst instead of stranding it.
        if (pendingTouchedItems.has(item) && !existsLstat(dst) && asideIdx >= 0) {
          const recorded = nextSetAside[asideIdx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(asideIdx, 1);
        }
        continue;
      }
      if (isCircularSharePath(src, dst, dir)) {
        warnings.push({
          item,
          path: dst,
          reason: 'circular_link',
          message: `${srcLabel} points into ${folder} and is left untouched.`,
        });
        continue;
      }
      const dstStat = lstatOrNull(dst);
      if (!dstStat) {
        ops.push({ kind: 'link', path: dst, target: src, item, capability: cap, label: `Link ${dstLabel} to ${srcLabel}` });
        execOps.push({ kind: 'link', path: dst, target: src });
        nextLinks.add(item);
      } else if (isSymlinkTo(dst, src)) {
        // Already linked to primary: leave untouched and unclaimed if we did not create it.
      } else {
        // Special guard for Claude `sessions`: refuse to set aside a real sessions folder holding running sessions.
        if (cap === 'sessions' && hasRunningClaudeSessions(dst)) {
          fpEntries.push(`running-sessions:${dst}:true`);
          effectiveChoices.sessions = false;
          warnings.push({
            item: 'sessions',
            path: dst,
            reason: 'running_sessions',
            message: `Close running Claude sessions in ${dstLabel} first. Apply leaves sessions out until they are closed.`,
          });
          continue;
        }
        if (cap === 'sessions') fpEntries.push(`running-sessions:${dst}:false`);
        const asidePath = nextPreSharePath(dst);
        fpEntries.push(fingerprintPath(asidePath, false));
        const asideLabel = displayPath(asidePath, home);
        ops.push({
          kind: 'set_aside',
          from: dst,
          to: asidePath,
          item,
          capability: cap,
          label: `Set aside ${dstLabel} to ${asideLabel}`,
        });
        execOps.push({ kind: 'set_aside', from: dst, to: asidePath });
        ops.push({ kind: 'link', path: dst, target: src, item, capability: cap, label: `Link ${dstLabel} to ${srcLabel}` });
        execOps.push({ kind: 'link', path: dst, target: src });
        nextLinks.add(item);
        nextSetAside.push({ origPath: dst, asidePath });
      }
    } else {
      const dstStat = lstatOrNull(dst);
      if (dstStat && isSymlinkTo(dst, src)) {
        const unclaimed = !ownedLinks.has(item);
        ops.push({
          kind: 'unlink',
          path: dst,
          target: src,
          item,
          capability: cap,
          unclaimed,
          label: unclaimed ? `Remove link ${dstLabel} (linked already)` : `Remove link ${dstLabel}`,
        });
        execOps.push({ kind: 'unlink', path: dst, target: src });
        nextLinks.delete(item);
        const idx = findAside(dst);
        if (idx >= 0) {
          const recorded = nextSetAside[idx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(idx, 1);
        }
      } else if (!dstStat) {
        nextLinks.delete(item);
        const idx = findAside(dst);
        if (idx >= 0) {
          const recorded = nextSetAside[idx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(idx, 1);
        }
      } else if (ownedLinks.has(item)) {
        // User replaced our symlink with a real file/folder: leave it untouched with a note.
        nextLinks.delete(item);
        warnings.push({
          item,
          path: dst,
          reason: 'edited_outside',
          message: `${dstLabel} was changed outside Orchestrator and is kept as it is.`,
        });
      }
    }
  }

  const finalManifest: ClaudeManagedManifest = {
    version: 1,
    choices: effectiveChoices,
    links: [...nextLinks].sort(),
    setAside: nextSetAside,
  };
  const deleteManifestWhenDone =
    finalManifest.links.length === 0 &&
    finalManifest.setAside.length === 0 &&
    !effectiveChoices.settings &&
    !effectiveChoices.tools &&
    (!effectiveChoices.sessions || isSymlinkTo(path.join(dir, 'sessions'), path.join(primaryRoot, 'sessions')));

  const hasManifestChange =
    hasStalePending ||
    (mState.status === 'ok'
      ? JSON.stringify({ ...prevManifest, pending: undefined }) !== JSON.stringify(finalManifest) || deleteManifestWhenDone
      : !deleteManifestWhenDone);

  const fingerprint = sha256(fpEntries.sort().join('\n'));
  const pending: PendingSharingRecord | null =
    execOps.length > 0 || hasManifestChange
      ? {
          version: 1,
          provider: 'claude',
          ops: execOps,
          finalClaudeManifest: finalManifest,
          deleteManifestWhenDone,
        }
      : null;

  return {
    plan: {
      accountId: account.id,
      accountName: account.name,
      provider: 'claude',
      configDir: dir,
      folder,
      isNew,
      choices,
      fingerprint,
      ops,
      warnings,
      ruleNotes,
    },
    pending,
    manifestDir: dir,
  };
}

function planGeminiInternal(
  account: PlanSharingAccount,
  choices: AccountSharingChoices,
  agyHome: string,
  primaryRoot: string,
  home: string,
  opts: PlanSharingOptions,
  ruleNotes: string[],
): InternalPlanResult {
  const folder = displayPath(agyHome, home);
  const dotGemini = path.join(agyHome, '.gemini');
  const secCfg = path.join(dotGemini, 'config');
  const secCli = path.join(dotGemini, 'antigravity-cli');
  const primaryCfg = path.join(primaryRoot, 'config');
  const { stat: dirStat, error: dirErr } = lstatSafe(agyHome);
  const isNew = opts.isNew === true || (!dirStat && !dirErr);

  const ops: SharingPlanOp[] = [];
  const execOps: ExecOp[] = [];
  const warnings: SharingPlanWarning[] = [];
  const manifestPath = path.join(secCfg, MANAGED_MANIFEST);
  const geminiRuleNotes = [
    ...ruleNotes,
    'Before each chat the safety rules, hooks, .zshenv and .gitconfig are brought up to date from ~/.gemini.',
  ];
  const fpEntries: string[] = [
    fingerprintPath(agyHome, false),
    fingerprintPath(manifestPath, true),
  ];

  const accessErr =
    folderAccessError(agyHome, folder) ??
    folderAccessError(dotGemini, displayPath(dotGemini, home)) ??
    folderAccessError(secCfg, displayPath(secCfg, home)) ??
    folderAccessError(secCli, displayPath(secCli, home));
  if (accessErr) {
    return {
      plan: {
        accountId: account.id,
        accountName: account.name,
        provider: 'gemini',
        configDir: agyHome,
        folder,
        isNew: false,
        choices,
        fingerprint: sha256(fpEntries.sort().join('\n')),
        ops: [],
        warnings: [{ item: folder, path: agyHome, reason: 'missing_folder', message: accessErr }],
        ruleNotes: geminiRuleNotes,
      },
      pending: null,
      manifestDir: null,
    };
  }

  if (!dirStat) {
    ops.push({ kind: 'create_dir', path: agyHome, label: `Create folder ${folder}` });
    execOps.push({ kind: 'create_dir', path: agyHome });
    execOps.push({ kind: 'create_dir', path: dotGemini });
    execOps.push({ kind: 'create_dir', path: secCli });
    execOps.push({ kind: 'create_dir', path: secCfg });
  }

  const mState = dirStat ? readManagedManifestState(agyHome) : { status: 'missing' as const };
  if (mState.status === 'unreadable') {
    return {
      plan: {
        accountId: account.id,
        accountName: account.name,
        provider: 'gemini',
        configDir: agyHome,
        folder,
        isNew: false,
        choices,
        fingerprint: sha256(fpEntries.sort().join('\n')),
        ops: [],
        warnings: [
          {
            item: MANAGED_MANIFEST,
            path: manifestPath,
            reason: 'unreadable_manifest',
            message: `Cannot read ${displayPath(manifestPath, home)}. Existing files are left untouched.`,
          },
        ],
        ruleNotes: geminiRuleNotes,
      },
      pending: null,
      manifestDir: null,
    };
  }

  const primarySettingsPath = path.join(primaryRoot, 'antigravity-cli', 'settings.json');
  const secSettingsPath = path.join(secCli, 'settings.json');
  fpEntries.push(fingerprintPath(primarySettingsPath, true));
  fpEntries.push(fingerprintPath(secSettingsPath, true));
  const prevManifest: ManagedManifest =
    mState.status === 'ok'
      ? mState.manifest
      : { shareSettings: false, shareRules: false, shareTools: false, hashes: {} };

  const hasStalePending = prevManifest.pending !== undefined;
  const rawPending = prevManifest.pending;
  const prevPending: PendingSharingRecord | null =
    rawPending &&
    typeof rawPending === 'object' &&
    (rawPending as PendingSharingRecord).version === 1 &&
    Array.isArray((rawPending as PendingSharingRecord).ops)
      ? (rawPending as PendingSharingRecord)
      : null;

  const ownedLinks = new Set(prevManifest.links ?? []);
  const legacyShared = mState.status === 'ok' && ownsAllLinks(prevManifest);
  const nextLinks = new Set(prevManifest.links ?? []);
  const effectivePrevHashes: Partial<Record<GeminiManagedKey, string>> = { ...prevManifest.hashes };
  const nextHashes: Partial<Record<GeminiManagedKey, string>> = { ...prevManifest.hashes };
  const nextSetAside: AsideItem[] = [...(prevManifest.setAside ?? [])];
  const findAside = (origPath: string) => findLastAsideIndex(nextSetAside, origPath);

  let effectivePrevApplied: AppliedSettingsRecord | undefined = prevManifest.appliedSettings;
  let createdSettingsJson = prevManifest.createdSettingsJson === true;
  const pendingTouchedDirs = new Set<string>();
  const pendingTouchedFiles = new Set<string>();

  if (hasStalePending) {
    fpEntries.push(`pending:${sha256(JSON.stringify(rawPending))}`);
  }
  if (prevPending) {
    const relUnderDotGemini = (p: string): string | null => {
      const rel = path.relative(dotGemini, p);
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
    };
    for (const op of prevPending.ops) {
      if (op.kind === 'set_aside') {
        const rel = relUnderDotGemini(op.from);
        if (rel) pendingTouchedDirs.add(rel);
        if (path.dirname(op.from) === secCfg) pendingTouchedFiles.add(path.basename(op.from));
        if (existsLstat(op.to)) addAsideIfMissing(nextSetAside, { origPath: op.from, asidePath: op.to });
      } else if (op.kind === 'link') {
        const rel = relUnderDotGemini(op.path);
        if (rel) {
          pendingTouchedDirs.add(rel);
          if (isSymlinkTo(op.path, op.target)) {
            ownedLinks.add(rel);
            nextLinks.add(rel);
          }
        }
      } else if (op.kind === 'unlink') {
        const rel = relUnderDotGemini(op.path);
        if (rel) pendingTouchedDirs.add(rel);
        if (path.dirname(op.path) === secCfg) pendingTouchedFiles.add(path.basename(op.path));
      } else if (op.kind === 'write' && op.key) {
        pendingTouchedFiles.add(op.key);
        const st = lstatOrNull(op.path);
        if (st && !st.isSymbolicLink() && st.isFile()) {
          try {
            if (sha256(fs.readFileSync(op.path, 'utf8')) === op.hash) {
              effectivePrevHashes[op.key] = op.hash;
              nextHashes[op.key] = op.hash;
            }
          } catch {
            // ignore unreadable
          }
        }
      } else if (op.kind === 'sync_settings') {
        const st = lstatOrNull(op.path);
        if (st && !st.isSymbolicLink() && st.isFile()) {
          try {
            if (sha256(fs.readFileSync(op.path, 'utf8')) === op.nextHash) {
              effectivePrevApplied = prevPending.finalGeminiManifest?.appliedSettings ?? effectivePrevApplied;
              createdSettingsJson = prevPending.finalGeminiManifest?.createdSettingsJson === true || createdSettingsJson;
            }
          } catch {
            // ignore
          }
        }
      } else if (op.kind === 'restore') {
        const rel = relUnderDotGemini(op.to);
        if (rel) pendingTouchedDirs.add(rel);
        if (path.dirname(op.to) === secCfg) pendingTouchedFiles.add(path.basename(op.to));
        if (!existsLstat(op.from) && existsLstat(op.to)) {
          removeAsideEntry(nextSetAside, op.to, op.from);
        }
      }
    }
    for (const a of prevPending.finalGeminiManifest?.setAside ?? []) {
      if (existsLstat(a.asidePath)) {
        addAsideIfMissing(nextSetAside, a);
        const rel = relUnderDotGemini(a.origPath);
        if (rel) pendingTouchedDirs.add(rel);
        if (path.dirname(a.origPath) === secCfg) pendingTouchedFiles.add(path.basename(a.origPath));
      }
    }
  }

  // Helper to plan one optional Gemini shared dir (used so pending-touched items can run FIRST).
  const planGeminiDir = (cap: 'settings' | 'tools', on: boolean, rel: string) => {
    const src = path.join(primaryRoot, rel);
    const dst = path.join(dotGemini, rel);
    const srcLabel = displayPath(src, home);
    const dstLabel = displayPath(dst, home);
    fpEntries.push(fingerprintPath(src, false));
    fpEntries.push(fingerprintPath(dst, false));
    const asideIdx = findAside(dst);
    if (asideIdx >= 0) fpEntries.push(fingerprintPath(nextSetAside[asideIdx]!.asidePath, false));

    if (on) {
      if (!isDir(src)) {
        if (pendingTouchedDirs.has(rel) && !existsLstat(dst) && asideIdx >= 0) {
          const recorded = nextSetAside[asideIdx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item: rel,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(asideIdx, 1);
        }
        return;
      }
      if (isCircularSharePath(src, dst, agyHome)) {
        warnings.push({
          item: rel,
          path: dst,
          reason: 'circular_link',
          message: `${srcLabel} points into ${folder} and is left untouched.`,
        });
        return;
      }
      const dstStat = lstatOrNull(dst);
      if (!dstStat) {
        ops.push({ kind: 'link', path: dst, target: src, item: rel, capability: cap, label: `Link ${dstLabel} to ${srcLabel}` });
        execOps.push({ kind: 'link', path: dst, target: src });
        nextLinks.add(rel);
      } else if (isSymlinkTo(dst, src)) {
        // Leave existing symlink to primary untouched (and unclaimed if we did not create it).
      } else {
        const asidePath = nextPreSharePath(dst);
        fpEntries.push(fingerprintPath(asidePath, false));
        ops.push({
          kind: 'set_aside',
          from: dst,
          to: asidePath,
          item: rel,
          capability: cap,
          label: `Set aside ${dstLabel} to ${displayPath(asidePath, home)}`,
        });
        execOps.push({ kind: 'set_aside', from: dst, to: asidePath });
        ops.push({ kind: 'link', path: dst, target: src, item: rel, capability: cap, label: `Link ${dstLabel} to ${srcLabel}` });
        execOps.push({ kind: 'link', path: dst, target: src });
        nextLinks.add(rel);
        nextSetAside.push({ origPath: dst, asidePath });
      }
    } else {
      const dstStat = lstatOrNull(dst);
      if (dstStat && isSymlinkTo(dst, src)) {
        const unclaimed = !ownedLinks.has(rel) && !legacyShared;
        ops.push({
          kind: 'unlink',
          path: dst,
          target: src,
          item: rel,
          capability: cap,
          unclaimed,
          label: unclaimed ? `Remove link ${dstLabel} (linked already)` : `Remove link ${dstLabel}`,
        });
        execOps.push({ kind: 'unlink', path: dst, target: src });
        nextLinks.delete(rel);
        const idx = findAside(dst);
        if (idx >= 0) {
          const recorded = nextSetAside[idx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item: rel,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(idx, 1);
        }
      } else if (!dstStat) {
        nextLinks.delete(rel);
        const idx = findAside(dst);
        if (idx >= 0) {
          const recorded = nextSetAside[idx]!;
          if (existsLstat(recorded.asidePath)) {
            ops.push({
              kind: 'restore',
              from: recorded.asidePath,
              to: dst,
              item: rel,
              capability: cap,
              label: `Restore ${displayPath(recorded.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: recorded.asidePath, to: dst });
          }
          nextSetAside.splice(idx, 1);
        }
      } else if (ownedLinks.has(rel)) {
        nextLinks.delete(rel);
        warnings.push({
          item: rel,
          path: dst,
          reason: 'edited_outside',
          message: `${dstLabel} was changed outside Orchestrator and is kept as it is.`,
        });
      }
    }
  };

  // Helper to plan one optional Gemini managed file (AGENTS.md or mcp_config.json).
  const planGeminiFile = (cap: 'settings' | 'tools', on: boolean, name: 'AGENTS.md' | 'mcp_config.json') => {
    const src = path.join(primaryCfg, name);
    const dst = path.join(secCfg, name);
    const srcLabel = displayPath(src, home);
    const dstLabel = displayPath(dst, home);
    if (on) fpEntries.push(fingerprintPath(src, true));
    fpEntries.push(fingerprintPath(dst, on || !!effectivePrevHashes[name]));
    const asideIdx = findAside(dst);
    if (asideIdx >= 0) fpEntries.push(fingerprintPath(nextSetAside[asideIdx]!.asidePath, false));

    if (on) {
      if (!existsLstat(src)) {
        if (pendingTouchedFiles.has(name) && !existsLstat(dst) && asideIdx >= 0) {
          const r = nextSetAside[asideIdx]!;
          if (existsLstat(r.asidePath)) {
            ops.push({
              kind: 'restore',
              from: r.asidePath,
              to: dst,
              item: name,
              capability: cap,
              label: `Restore ${displayPath(r.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: r.asidePath, to: dst });
          }
          nextSetAside.splice(asideIdx, 1);
        }
        return;
      }
      if (isCircularSharePath(src, dst, agyHome)) {
        warnings.push({
          item: name,
          path: dst,
          reason: 'circular_link',
          message: `${srcLabel} points into ${folder} and is left untouched.`,
        });
        return;
      }
      let desired: string;
      try {
        const raw = fs.readFileSync(src, 'utf8');
        desired = name === 'mcp_config.json' ? transformMcpConfig(raw, home, srcLabel) : raw;
      } catch (err) {
        warnings.push({
          item: name,
          path: src,
          reason: 'edited_outside',
          message: err instanceof Error ? err.message : `Cannot read ${srcLabel}.`,
        });
        return;
      }
      const desiredHash = sha256(desired);
      const dstStat = lstatOrNull(dst);
      if (!dstStat) {
        ops.push({ kind: 'write', path: dst, key: name, capability: cap, label: `Write ${dstLabel} from ${srcLabel}` });
        execOps.push({ kind: 'write', path: dst, key: name, content: desired, hash: desiredHash, prevHash: null });
        nextHashes[name] = desiredHash;
      } else if (isSymlinkTo(dst, src)) {
        // Leave existing symlink to primary untouched and unclaimed.
      } else if (!dstStat.isSymbolicLink() && dstStat.isFile()) {
        const curRaw = fs.readFileSync(dst, 'utf8');
        const curHash = sha256(curRaw);
        const recorded = effectivePrevHashes[name];
        const isOurs = !!recorded && curHash === recorded;
        const isFillable = !recorded && isEmptyManagedContent(name, curRaw);
        if (isOurs || isFillable) {
          if (curHash !== desiredHash) {
            ops.push({ kind: 'write', path: dst, key: name, capability: cap, label: `Update ${dstLabel} from ${srcLabel}` });
            execOps.push({ kind: 'write', path: dst, key: name, content: desired, hash: desiredHash, prevHash: curHash });
          }
          nextHashes[name] = desiredHash;
        } else {
          // Existing real file: set aside to .pre-share before writing!
          const asidePath = nextPreSharePath(dst);
          fpEntries.push(fingerprintPath(asidePath, false));
          ops.push({
            kind: 'set_aside',
            from: dst,
            to: asidePath,
            item: name,
            capability: cap,
            label: `Set aside ${dstLabel} to ${displayPath(asidePath, home)}`,
          });
          execOps.push({ kind: 'set_aside', from: dst, to: asidePath });
          ops.push({ kind: 'write', path: dst, key: name, capability: cap, label: `Write ${dstLabel} from ${srcLabel}` });
          execOps.push({ kind: 'write', path: dst, key: name, content: desired, hash: desiredHash, prevHash: null });
          nextHashes[name] = desiredHash;
          nextSetAside.push({ origPath: dst, asidePath });
        }
      } else {
        const asidePath = nextPreSharePath(dst);
        fpEntries.push(fingerprintPath(asidePath, false));
        ops.push({
          kind: 'set_aside',
          from: dst,
          to: asidePath,
          item: name,
          capability: cap,
          label: `Set aside ${dstLabel} to ${displayPath(asidePath, home)}`,
        });
        execOps.push({ kind: 'set_aside', from: dst, to: asidePath });
        ops.push({ kind: 'write', path: dst, key: name, capability: cap, label: `Write ${dstLabel} from ${srcLabel}` });
        execOps.push({ kind: 'write', path: dst, key: name, content: desired, hash: desiredHash, prevHash: null });
        nextHashes[name] = desiredHash;
        nextSetAside.push({ origPath: dst, asidePath });
      }
    } else {
      const dstStat = lstatOrNull(dst);
      const recorded = effectivePrevHashes[name];
      if (dstStat && isSymlinkTo(dst, src)) {
        ops.push({
          kind: 'unlink',
          path: dst,
          target: src,
          item: name,
          capability: cap,
          unclaimed: true,
          label: `Remove link ${dstLabel} (linked already)`,
        });
        execOps.push({ kind: 'unlink', path: dst, target: src });
        delete nextHashes[name];
      } else if (recorded && dstStat && !dstStat.isSymbolicLink() && dstStat.isFile()) {
        const curRaw = fs.readFileSync(dst, 'utf8');
        if (sha256(curRaw) === recorded) {
          ops.push({ kind: 'remove', path: dst, key: name, capability: cap, label: `Remove managed ${dstLabel}` });
          execOps.push({ kind: 'remove', path: dst, expectedHash: recorded });
          delete nextHashes[name];
          const idx = findAside(dst);
          if (idx >= 0) {
            const r = nextSetAside[idx]!;
            if (existsLstat(r.asidePath)) {
              ops.push({
                kind: 'restore',
                from: r.asidePath,
                to: dst,
                item: name,
                capability: cap,
                label: `Restore ${displayPath(r.asidePath, home)} to ${dstLabel}`,
              });
              execOps.push({ kind: 'restore', from: r.asidePath, to: dst });
            }
            nextSetAside.splice(idx, 1);
          }
        } else {
          delete nextHashes[name];
          warnings.push({
            item: name,
            path: dst,
            reason: 'edited_outside',
            message: `${dstLabel} was edited outside Orchestrator and is kept as it is.`,
          });
        }
      } else if (!dstStat) {
        delete nextHashes[name];
        const idx = findAside(dst);
        if (idx >= 0) {
          const r = nextSetAside[idx]!;
          if (existsLstat(r.asidePath)) {
            ops.push({
              kind: 'restore',
              from: r.asidePath,
              to: dst,
              item: name,
              capability: cap,
              label: `Restore ${displayPath(r.asidePath, home)} to ${dstLabel}`,
            });
            execOps.push({ kind: 'restore', from: r.asidePath, to: dst });
          }
          nextSetAside.splice(idx, 1);
        }
      }
    }
  };

  // 0. If a previous apply left a `pending` record, finish or undo its optional items FIRST as visible lines of the list.
  const allDirs: { cap: 'settings' | 'tools'; on: boolean; rel: string }[] = [
    ...GEMINI_RULE_DIRS.map((rel) => ({ cap: 'settings' as const, on: choices.settings, rel })),
    ...GEMINI_TOOL_DIRS.map((rel) => ({ cap: 'tools' as const, on: choices.tools, rel })),
  ];
  const allFiles: { cap: 'settings' | 'tools'; on: boolean; name: 'AGENTS.md' | 'mcp_config.json' }[] = [
    { cap: 'settings', on: choices.settings, name: 'AGENTS.md' },
    { cap: 'tools', on: choices.tools, name: 'mcp_config.json' },
  ];
  for (const d of allDirs) if (pendingTouchedDirs.has(d.rel)) planGeminiDir(d.cap, d.on, d.rel);
  for (const f of allFiles) if (pendingTouchedFiles.has(f.name)) planGeminiFile(f.cap, f.on, f.name);

  // 1. Always-on hooks dirs (only when missing and primary has them; never touch existing user hooks).
  for (const rel of GEMINI_HOOK_DIRS) {
    const src = path.join(primaryRoot, rel);
    const dst = path.join(dotGemini, rel);
    fpEntries.push(fingerprintPath(src, false));
    fpEntries.push(fingerprintPath(dst, false));
    if (isDir(src) && !existsLstat(dst)) {
      if (isCircularSharePath(src, dst, agyHome)) {
        warnings.push({
          item: rel,
          path: dst,
          reason: 'circular_link',
          message: `${displayPath(src, home)} points into ${folder} and is left untouched.`,
        });
        continue;
      }
      ops.push({
        kind: 'link',
        path: dst,
        target: src,
        item: rel,
        capability: 'settings',
        label: `Link hooks ${displayPath(dst, home)} to ${displayPath(src, home)}`,
      });
      execOps.push({ kind: 'link', path: dst, target: src });
    }
  }

  // Always-on hooks.json (when primary has it and secondary has none or ours).
  const primaryHooks = path.join(primaryCfg, 'hooks.json');
  const secondaryHooks = path.join(secCfg, 'hooks.json');
  fpEntries.push(fingerprintPath(primaryHooks, existsLstat(primaryHooks)));
  fpEntries.push(fingerprintPath(secondaryHooks, existsLstat(primaryHooks)));
  if (existsLstat(primaryHooks)) {
    if (isCircularSharePath(primaryHooks, secondaryHooks, agyHome)) {
      warnings.push({
        item: 'hooks.json',
        path: secondaryHooks,
        reason: 'circular_link',
        message: `${displayPath(primaryHooks, home)} points into ${folder} and is left untouched.`,
      });
    } else {
      try {
        const rawHooks = fs.readFileSync(primaryHooks, 'utf8');
        const desiredHooks = transformHooksConfig(rawHooks, home, displayPath(primaryHooks, home));
        const desiredHash = sha256(desiredHooks);
        const dstStat = lstatOrNull(secondaryHooks);
        if (!dstStat) {
          ops.push({
            kind: 'write',
            path: secondaryHooks,
            key: 'hooks.json',
            capability: 'always',
            label: `Write ${displayPath(secondaryHooks, home)} from ${displayPath(primaryHooks, home)}`,
          });
          execOps.push({ kind: 'write', path: secondaryHooks, key: 'hooks.json', content: desiredHooks, hash: desiredHash, prevHash: null });
          nextHashes['hooks.json'] = desiredHash;
        } else if (!dstStat.isSymbolicLink() && dstStat.isFile()) {
          const curRaw = fs.readFileSync(secondaryHooks, 'utf8');
          const curHash = sha256(curRaw);
          const isOurs = !!effectivePrevHashes['hooks.json'] && curHash === effectivePrevHashes['hooks.json'];
          const isFillable = !effectivePrevHashes['hooks.json'] && isEmptyManagedContent('hooks.json', curRaw);
          if ((isOurs || isFillable) && curHash !== desiredHash) {
            ops.push({
              kind: 'write',
              path: secondaryHooks,
              key: 'hooks.json',
              capability: 'always',
              label: `Update ${displayPath(secondaryHooks, home)} from ${displayPath(primaryHooks, home)}`,
            });
            execOps.push({ kind: 'write', path: secondaryHooks, key: 'hooks.json', content: desiredHooks, hash: desiredHash, prevHash: curHash });
            nextHashes['hooks.json'] = desiredHash;
          }
        }
      } catch {
        // leave invalid hooks.json for inspectSecondaryGemini warning
      }
    }
  }

  // Always-on shell shim (.zshenv) and safe sandbox gitconfig (.gitconfig) when creating a new folder or updating existing managed ones.
  const homeFiles: { key: '.zshenv' | '.gitconfig'; desired: string | null }[] = [
    { key: '.zshenv', desired: ZSHENV_SHIM },
    { key: '.gitconfig', desired: buildSafeGitConfigContent(home, isDir(agyHome) ? agyHome : home) },
  ];
  for (const { key, desired } of homeFiles) {
    if (desired === null) continue;
    const dst = path.join(agyHome, key);
    const shouldPlan = isNew || !!effectivePrevHashes[key];
    if (!shouldPlan) continue;
    fpEntries.push(fingerprintPath(dst, true));
    const desiredHash = sha256(desired);
    const dstStat = lstatOrNull(dst);
    if (!dstStat) {
      ops.push({
        kind: 'write',
        path: dst,
        key,
        capability: 'always',
        label: `Write ${displayPath(dst, home)}`,
      });
      execOps.push({ kind: 'write', path: dst, key, content: desired, hash: desiredHash, prevHash: null });
      nextHashes[key] = desiredHash;
    } else if (!dstStat.isSymbolicLink() && dstStat.isFile()) {
      const curRaw = fs.readFileSync(dst, 'utf8');
      const curHash = sha256(curRaw);
      const isOurs = !!effectivePrevHashes[key] && curHash === effectivePrevHashes[key];
      const isFillable = !effectivePrevHashes[key] && isEmptyManagedContent(key, curRaw);
      if ((isOurs || isFillable) && curHash !== desiredHash) {
        ops.push({
          kind: 'write',
          path: dst,
          key,
          capability: 'always',
          label: `Update ${displayPath(dst, home)}`,
        });
        execOps.push({ kind: 'write', path: dst, key, content: desired, hash: desiredHash, prevHash: curHash });
        nextHashes[key] = desiredHash;
      }
    }
  }

  // 2. settings.json (deny/ask/sandbox always on; allow rules controlled by choices.settings). Reuses planSecondarySettingsJson!
  let nextApplied: AppliedSettingsRecord | undefined = effectivePrevApplied;
  const secSettingsStat = lstatOrNull(secSettingsPath);
  if (secSettingsStat?.isSymbolicLink()) {
    warnings.push({
      item: 'settings.json',
      path: secSettingsPath,
      reason: 'edited_outside',
      message: `${displayPath(secSettingsPath, home)} is a symlink and is left untouched.`,
    });
  } else if (isCircularSharePath(primarySettingsPath, secSettingsPath, agyHome)) {
    warnings.push({
      item: 'settings.json',
      path: secSettingsPath,
      reason: 'circular_link',
      message: `${displayPath(primarySettingsPath, home)} points into ${folder} and is left untouched.`,
    });
  } else {
    try {
      const plannedSettings = planSecondarySettingsJson(agyHome, home, choices.settings, effectivePrevApplied);
      nextApplied = plannedSettings.nextApplied;
      const secSettingsExisted = existsLstat(secSettingsPath);
      const prevRaw = secSettingsExisted ? fs.readFileSync(secSettingsPath, 'utf8') : null;
      const prevHash = prevRaw !== null ? sha256(prevRaw) : null;
      if (plannedSettings.settingsChanged) {
        if (createdSettingsJson && Object.keys(plannedSettings.next).length === 0 && prevHash !== null) {
          ops.push({
            kind: 'remove',
            path: secSettingsPath,
            key: 'settings.json',
            capability: 'settings',
            label: `Remove generated ${displayPath(secSettingsPath, home)}`,
          });
          execOps.push({ kind: 'remove', path: secSettingsPath, expectedHash: prevHash });
          createdSettingsJson = false;
        } else {
          if (!secSettingsExisted) createdSettingsJson = true;
          const nextContent = JSON.stringify(plannedSettings.next, null, 2) + '\n';
          const nextHash = sha256(nextContent);
          const allowCount = plannedSettings.nextApplied?.allow.length ?? 0;
          const hadAllow = (effectivePrevApplied?.allow.length ?? 0) > 0;
          const label =
            choices.settings && allowCount > 0
              ? `Sync rules (including allow rules) in ${displayPath(secSettingsPath, home)}`
              : !choices.settings && hadAllow
                ? `Remove shared allow rules from ${displayPath(secSettingsPath, home)}`
                : `Sync safety rules and sandbox switches in ${displayPath(secSettingsPath, home)}`;
          ops.push({
            kind: 'sync_settings',
            path: secSettingsPath,
            capability: choices.settings || hadAllow ? 'settings' : 'always',
            label,
          });
          execOps.push({ kind: 'sync_settings', path: secSettingsPath, content: nextContent, nextHash, prevHash });
        }
      }
    } catch (err) {
      warnings.push({
        item: 'settings.json',
        path: secSettingsPath,
        reason: 'edited_outside',
        message: err instanceof Error ? err.message : `Cannot read ${displayPath(secSettingsPath, home)}.`,
      });
    }
  }

  // 3. Remaining optional shared directories and managed files (not already handled in step 0).
  for (const d of allDirs) if (!pendingTouchedDirs.has(d.rel)) planGeminiDir(d.cap, d.on, d.rel);
  for (const f of allFiles) if (!pendingTouchedFiles.has(f.name)) planGeminiFile(f.cap, f.on, f.name);

  const shareSettings = choices.settings || choices.tools;
  const finalManifest: ManagedManifest = {
    shareSettings,
    shareRules: choices.settings,
    shareTools: choices.tools,
    hashes: nextHashes,
    ...(nextApplied ? { appliedSettings: nextApplied } : {}),
    ...(createdSettingsJson ? { createdSettingsJson: true } : {}),
    links: [...nextLinks].sort(),
    ...(nextSetAside.length > 0 ? { setAside: nextSetAside } : {}),
  };
  const deleteManifestWhenDone =
    !shareSettings &&
    Object.keys(nextHashes).length === 0 &&
    !nextApplied &&
    nextLinks.size === 0 &&
    nextSetAside.length === 0;

  const hasManifestChange =
    hasStalePending ||
    (mState.status === 'ok'
      ? JSON.stringify({ ...prevManifest, pending: undefined }) !== JSON.stringify(finalManifest) || deleteManifestWhenDone
      : !deleteManifestWhenDone);

  const fingerprint = sha256(fpEntries.sort().join('\n'));
  const pending: PendingSharingRecord | null =
    execOps.length > 0 || hasManifestChange
      ? {
          version: 1,
          provider: 'gemini',
          ops: execOps,
          finalGeminiManifest: finalManifest,
          ...(effectivePrevApplied ? { prevAppliedSettings: effectivePrevApplied } : {}),
          ...(prevManifest.createdSettingsJson ? { prevCreatedSettingsJson: true } : {}),
          deleteManifestWhenDone,
        }
      : null;

  return {
    plan: {
      accountId: account.id,
      accountName: account.name,
      provider: 'gemini',
      configDir: agyHome,
      folder,
      isNew,
      choices,
      fingerprint,
      ops,
      warnings,
      ruleNotes: geminiRuleNotes,
    },
    pending,
    manifestDir: agyHome,
  };
}

/* ---------- public planner, writer, and crash recovery ---------- */

// Pure dry-run planner: inspects disk, never writes anything.
export function planSharing(
  account: PlanSharingAccount,
  choices: AccountSharingChoices,
  home: string,
  opts: PlanSharingOptions = {},
): SharingPlan {
  return planSharingInternal(account, choices, home, opts).plan;
}

interface ExecOutcome {
  skippedKeys: Set<GeminiManagedKey>;
  skippedSettings: boolean;
}

function mkdirTracking(dirPath: string): string[] {
  const missing: string[] = [];
  let cur = path.resolve(dirPath);
  while (!existsLstat(cur)) {
    missing.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (missing.length > 0) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  return missing; // innermost first -> reverse order for creation, direct order for rmdir rollback
}

function executePendingOps(pending: PendingSharingRecord, rollback?: (() => void)[]): ExecOutcome {
  const skippedKeys = new Set<GeminiManagedKey>();
  let skippedSettings = false;
  const pushRollback = (fn: () => void) => {
    if (rollback) rollback.push(fn);
  };

  for (const op of pending.ops) {
    if (op.kind === 'create_dir') {
      const created = mkdirTracking(op.path);
      for (let i = created.length - 1; i >= 0; i--) {
        const d = created[i]!;
        pushRollback(() => fs.rmdirSync(d));
      }
    } else if (op.kind === 'set_aside') {
      if (existsLstat(op.from) && !existsLstat(op.to)) {
        fs.renameSync(op.from, op.to);
        pushRollback(() => fs.renameSync(op.to, op.from));
      }
    } else if (op.kind === 'link') {
      if (!existsLstat(op.path)) {
        const created = mkdirTracking(path.dirname(op.path));
        for (let i = created.length - 1; i >= 0; i--) {
          const d = created[i]!;
          pushRollback(() => fs.rmdirSync(d));
        }
        fs.symlinkSync(op.target, op.path);
        pushRollback(() => fs.unlinkSync(op.path));
      }
    } else if (op.kind === 'unlink') {
      if (isSymlinkTo(op.path, op.target)) {
        const rawTarget = fs.readlinkSync(op.path);
        fs.unlinkSync(op.path);
        pushRollback(() => fs.symlinkSync(rawTarget, op.path));
      }
    } else if (op.kind === 'write') {
      const st = lstatOrNull(op.path);
      if (!st) {
        const created = mkdirTracking(path.dirname(op.path));
        for (let i = created.length - 1; i >= 0; i--) {
          const d = created[i]!;
          pushRollback(() => fs.rmdirSync(d));
        }
        writeAtomic0600(op.path, op.content, 0o600);
        pushRollback(() => fs.rmSync(op.path, { force: true }));
      } else if (!st.isSymbolicLink() && st.isFile()) {
        const prevBytes = fs.readFileSync(op.path);
        const curHash = sha256(prevBytes);
        if (curHash === op.hash) {
          // already written before crash
        } else if (op.prevHash !== null && curHash === op.prevHash) {
          const prevMode = st.mode & 0o777;
          writeAtomic0600(op.path, op.content, 0o600);
          pushRollback(() => writeAtomic0600(op.path, prevBytes, prevMode || 0o600));
        } else if (op.key) {
          // Never overwrite an unexpected file (e.g. created by owner after a crash); keep it out of the manifest.
          skippedKeys.add(op.key);
        }
      } else if (op.key) {
        skippedKeys.add(op.key);
      }
    } else if (op.kind === 'remove') {
      const st = lstatOrNull(op.path);
      if (st && !st.isSymbolicLink() && st.isFile()) {
        const prevBytes = fs.readFileSync(op.path);
        if (sha256(prevBytes) === op.expectedHash) {
          const prevMode = st.mode & 0o777;
          fs.rmSync(op.path, { force: true });
          pushRollback(() => writeAtomic0600(op.path, prevBytes, prevMode || 0o600));
        }
      }
    } else if (op.kind === 'restore') {
      if (existsLstat(op.from) && !existsLstat(op.to)) {
        fs.renameSync(op.from, op.to);
        pushRollback(() => fs.renameSync(op.to, op.from));
      }
    } else if (op.kind === 'sync_settings') {
      const st = lstatOrNull(op.path);
      if (!st) {
        const created = mkdirTracking(path.dirname(op.path));
        for (let i = created.length - 1; i >= 0; i--) {
          const d = created[i]!;
          pushRollback(() => fs.rmdirSync(d));
        }
        writeAtomic0600(op.path, op.content, 0o600);
        pushRollback(() => fs.rmSync(op.path, { force: true }));
      } else if (!st.isSymbolicLink() && st.isFile()) {
        const prevBytes = fs.readFileSync(op.path);
        const curHash = sha256(prevBytes);
        if (curHash === op.nextHash) {
          // already written before crash
        } else if (op.prevHash !== null && curHash === op.prevHash) {
          const prevMode = st.mode & 0o777;
          writeAtomic0600(op.path, op.content, 0o600);
          pushRollback(() => writeAtomic0600(op.path, prevBytes, prevMode || 0o600));
        } else {
          // Never overwrite an unexpected settings.json; keep unapplied settings out of the manifest.
          skippedSettings = true;
        }
      } else {
        skippedSettings = true;
      }
    }
  }

  return { skippedKeys, skippedSettings };
}

function finalizeManifest(provider: Provider, manifestDir: string, pending: PendingSharingRecord, outcome: ExecOutcome): void {
  if (provider === 'claude') {
    const file = path.join(manifestDir, MANAGED_MANIFEST);
    if (pending.deleteManifestWhenDone) {
      fs.rmSync(file, { force: true });
    } else if (pending.finalClaudeManifest) {
      writeClaudeManifest(manifestDir, pending.finalClaudeManifest);
    }
  } else {
    const file = path.join(manifestDir, '.gemini', 'config', MANAGED_MANIFEST);
    if (!pending.finalGeminiManifest) {
      if (pending.deleteManifestWhenDone) fs.rmSync(file, { force: true });
      return;
    }
    const finalManifest: ManagedManifest = {
      ...pending.finalGeminiManifest,
      hashes: { ...pending.finalGeminiManifest.hashes },
    };
    for (const key of outcome.skippedKeys) delete finalManifest.hashes[key];
    // A chat that started meanwhile wrote the files every account gets, and recorded them: they stay the app's while they
    // hold what it wrote.
    const now = readManagedManifestState(manifestDir);
    for (const key of ['.zshenv', '.gitconfig', 'hooks.json'] as const) {
      const hash = now.status === 'ok' ? now.manifest.hashes[key] : undefined;
      const target = key === 'hooks.json' ? path.join(manifestDir, '.gemini', 'config', key) : path.join(manifestDir, key);
      if (hash && lstatOrNull(target)?.isFile() && sha256(fs.readFileSync(target)) === hash) finalManifest.hashes[key] = hash;
    }
    if (outcome.skippedSettings) {
      if (pending.prevAppliedSettings) finalManifest.appliedSettings = pending.prevAppliedSettings;
      else delete finalManifest.appliedSettings;
      if (pending.prevCreatedSettingsJson) finalManifest.createdSettingsJson = true;
      else delete finalManifest.createdSettingsJson;
    }
    const empty =
      !finalManifest.shareSettings &&
      Object.keys(finalManifest.hashes).length === 0 &&
      !finalManifest.appliedSettings &&
      (finalManifest.links?.length ?? 0) === 0 &&
      (finalManifest.setAside?.length ?? 0) === 0;
    if (pending.deleteManifestWhenDone && empty) {
      fs.rmSync(file, { force: true });
    } else {
      writeManagedManifest(manifestDir, finalManifest);
    }
  }
}

export type ApplySharingOutcome =
  | { ok: true; plan: SharingPlan }
  | { ok: false; stale: true; freshPlan: SharingPlan; error: string }
  | { ok: false; stale: false; error: string };

// Why a plan cannot be applied although nothing changed since the preview: the folder cannot be read or written safely.
export const sharingBlocked = (plan: SharingPlan): string | null =>
  plan.warnings.find((w) => w.reason === 'unreadable_manifest' || w.reason === 'missing_folder')?.message ?? null;

// Executes the exact list from planSharing(), refusing without writing if disk changed in between.
// Writes the manifest with a write-ahead `pending` record BEFORE mutating target files/links.
// If any step throws, rolls back completed steps newest-first; if rollback also fails, `pending` stays on disk.
export function applySharing(plan: SharingPlan, home: string): ApplySharingOutcome {
  const account: PlanSharingAccount = {
    id: plan.accountId,
    name: plan.accountName,
    provider: plan.provider,
    configDir: plan.configDir,
  };
  const fresh = planSharingInternal(account, plan.choices, home, { isNew: plan.isNew });
  if (fresh.plan.fingerprint !== plan.fingerprint) {
    return {
      ok: false,
      stale: true,
      freshPlan: fresh.plan,
      error: 'Files on disk changed since the preview. Review the updated list and apply again.',
    };
  }
  const blocked = sharingBlocked(fresh.plan);
  if (blocked) return { ok: false, stale: false, error: blocked };
  const rule = fresh.rule ?? null;
  const ruleMoved = (): ApplySharingOutcome => ({
    ok: false,
    stale: true,
    freshPlan: planSharingInternal(account, plan.choices, home, { isNew: plan.isNew }).plan,
    error: 'Files on disk changed since the preview. Review the updated list and apply again.',
  });
  if (!fresh.pending || !fresh.manifestDir) {
    try {
      if (rule) executeRuleEdit(rule);
    } catch (err) {
      if (err instanceof RuleFileMoved) return ruleMoved();
      throw err;
    }
    return { ok: true, plan: fresh.plan };
  }

  const pending = fresh.pending;
  const dir = fresh.manifestDir;

  // Manifest-only update (e.g. clearing a stale `pending` on an empty plan): finalize directly without writing a new pending.
  if (pending.ops.length === 0) {
    try {
      if (rule) executeRuleEdit(rule);
    } catch (err) {
      if (err instanceof RuleFileMoved) return ruleMoved();
      throw err;
    }
    finalizeManifest(plan.provider, dir, pending, { skippedKeys: new Set(), skippedSettings: false });
    return { ok: true, plan: fresh.plan };
  }

  const createdDirs: string[] = [];
  const rollbackSteps: (() => void)[] = [];
  let restoreManifest = () => {};
  try {
    // The account folder comes before the write-ahead manifest in it.
    if (plan.provider === 'claude') {
      if (!existsLstat(dir)) for (const d of [dir, path.join(dir, 'projects')]) createdDirs.push(...mkdirTracking(d));
      const prevState = readClaudeManifestState(dir);
      const prev = prevState.status === 'ok' ? prevState.manifest : null;
      restoreManifest = () => (prev ? writeClaudeManifest(dir, prev) : fs.rmSync(path.join(dir, MANAGED_MANIFEST), { force: true }));
      writeClaudeManifest(dir, { ...(prev ?? { version: 1, choices: { settings: false, tools: false, sessions: false }, links: [], setAside: [] }), pending });
    } else {
      for (const sub of existsLstat(dir) ? ['config'] : ['antigravity-cli', 'config']) createdDirs.push(...mkdirTracking(path.join(dir, '.gemini', sub)));
      const prevState = readManagedManifestState(dir);
      const prev = prevState.status === 'ok' ? prevState.manifest : null;
      restoreManifest = () => (prev ? writeManagedManifest(dir, prev) : fs.rmSync(path.join(dir, '.gemini', 'config', MANAGED_MANIFEST), { force: true }));
      writeManagedManifest(dir, { ...(prev ?? { shareSettings: false, shareRules: false, shareTools: false, hashes: {} }), pending });
    }
    const outcome = executePendingOps(pending, rollbackSteps);
    if (rule) executeRuleEdit(rule, rollbackSteps);
    finalizeManifest(plan.provider, dir, pending, outcome);
    return { ok: true, plan: fresh.plan };
  } catch (err) {
    let undone = true;
    for (const step of rollbackSteps.reverse()) {
      try {
        step();
      } catch {
        undone = false; // `pending` stays, for the recovery
      }
    }
    if (undone) {
      try {
        restoreManifest();
        // A folder goes once it is empty: the manifest first, then the innermost.
        for (const d of createdDirs.sort((x, y) => y.length - x.length)) fs.rmdirSync(d);
      } catch {
        // what cannot be removed stays
      }
      if (err instanceof RuleFileMoved) return ruleMoved();
    }
    throw err;
  }
}

// Finishes any sharing change left half-done by a crash between write-ahead manifest and completion.
export function recoverPendingSharing(account: Pick<Account, 'provider' | 'configDir'>, home: string): boolean {
  if (!isSecondaryAccount(account, home)) return false;
  try {
    if (account.provider === 'claude') {
      const dir = path.resolve(expandHome(account.configDir!, home));
      const state = readClaudeManifestState(dir);
      if (state.status !== 'ok' || !state.manifest.pending) return false;
      const pending = state.manifest.pending;
      const execOutcome = executePendingOps(pending);
      finalizeManifest('claude', dir, pending, execOutcome);
      return true;
    }
    const agyHome = geminiHome(account, home);
    const state = readManagedManifestState(agyHome);
    if (state.status !== 'ok' || !state.manifest.pending || typeof state.manifest.pending !== 'object') return false;
    const pending = state.manifest.pending as PendingSharingRecord;
    if (pending.version !== 1 || !Array.isArray(pending.ops)) return false;
    const execOutcome = executePendingOps(pending);
    finalizeManifest('gemini', agyHome, pending, execOutcome);
    return true;
  } catch {
    return false;
  }
}
