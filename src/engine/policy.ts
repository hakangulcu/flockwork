// The company's rules: one file that only an administrator can write and this app only reads. It lies over the user's own
// rules (rules.ts) and can only make them tighter: nothing in the app's data, its settings or its window can loosen it.
// Without the file nothing changes for anybody. docs/company-rules.md says what it can hold, and what it cannot do.

import { lstatSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appError } from '../shared/clean.js';
import { permissionLabel, permissionRank } from '../shared/local.js';
import type { Account, Chat, Id, PermissionMode, PolicyState, Provider, RuleSet, WindowCommandBody } from '../shared/protocol.js';
import { expandHome, realPath } from './adapters/common.js';
import { nameKey } from './letters.js';
import { readPlain } from './plain-file.js';

export const POLICY_FILE = '/Library/Application Support/Orchestrator/policy.json';
const POLICY_VERSION = 1;
const LOOK_MS = 15_000; // how often the file is read again
const SIGN_IN_MS = 60_000; // who is signed in counts this long, before a chat starts
const KINDS: Record<Provider, string> = { claude: 'Claude', gemini: 'Gemini', grok: 'Grok', codex: 'Codex', local: 'local models' };
const MODES: PermissionMode[] = ['auto', 'accept_edits', 'manual']; // the one that asks least first
// Claude would work with these, and not with the sign-in that the app knows of.
const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const ANTHROPIC = 'https://api.anthropic.com';
const OTHER_MODEL = /^(ANTHROPIC_(\w+_)?|CLAUDE_CODE_SUBAGENT_)MODEL$/; // these put another model behind a name, or behind its agents

// What is set in the environment that takes Claude past its sign-in, or takes the sign-in to another server.
function pastSignIn(): string | null {
  const key = KEYS.find((k) => process.env[k]);
  if (key) return `${key} is set where this app was started, which Claude uses in place of the sign-in`;
  const url = process.env.ANTHROPIC_BASE_URL;
  return !url || (URL.canParse(url) && new URL(url).origin === ANTHROPIC) ? null : 'ANTHROPIC_BASE_URL is set where this app was started, which sends Claude to another server';
}

/* ---------- the file ---------- */

// An account fits when all that is given here is true of it.
interface AccountMatch {
  vendor?: Provider;
  emailDomain?: string;
  organisation?: string;
  plan?: string;
  server?: string; // of a local account: the host of its address
  name?: string;
}

interface Layer {
  folder: string | null; // null: everywhere
  vendors: Provider[] | null; // null: no rule here
  accounts: AccountMatch[] | null;
  models: string[] | null;
  modes: PermissionMode[] | null; // "Ask first" is always allowed
  push: boolean;
}

interface CompanyRules {
  note: string | null;
  layers: Layer[];
  acrossAccounts: boolean;
  moveToOtherAccount: boolean;
  moveToOtherVendor: boolean;
  keepRecord: boolean;
  compareReports: boolean;
}

// The rules for one place. problem: the file cannot be used, so no new work starts.
export interface PlacedPolicy {
  problem: string | null;
  note: string | null; // the administrator's words, such as whom to ask
  layers: Layer[];
}

type Json = Record<string, unknown>;
const PLACED = ['vendors', 'accounts', 'models', 'permissionModes', 'askNothing', 'push'];
const EVERYWHERE = ['version', 'note', 'acrossAccounts', 'moveToOtherAccount', 'moveToOtherVendor', 'keepRecord', 'compareReports', 'folders'];
const MATCHES = ['vendor', 'emailDomain', 'organisation', 'plan', 'server', 'name'];

// A word that is not known must not pass in silence: the administrator would think that it holds.
function known(o: Json, keys: string[], where: string): void {
  const odd = Object.keys(o).find((k) => !keys.includes(k));
  if (odd === undefined) return;
  throw new Error(EVERYWHERE.includes(odd) ? `"${odd}" holds for the whole app, so it cannot stand in ${where}` : `${where} has "${odd}", which this version of the app does not know`);
}
const object = (v: unknown, what: string): Json => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json;
  throw new Error(`${what} must be written in { }`);
};
const yesNo = (o: Json, key: string, unset: boolean): boolean => {
  if (o[key] === undefined) return unset;
  if (typeof o[key] === 'boolean') return o[key];
  throw new Error(`"${key}" must be true or false`);
};
const word = (v: unknown, what: string): string => {
  if (typeof v === 'string' && v.trim()) return v.trim();
  throw new Error(`${what} must be a text in quotes`);
};
function list<T>(o: Json, key: string, read: (v: unknown) => T): T[] | null {
  if (o[key] === undefined) return null;
  if (!Array.isArray(o[key])) throw new Error(`"${key}" must be a list in [ ]`);
  return o[key].map(read);
}
const oneOf = <T extends string>(v: unknown, of: readonly T[], what: string): T => {
  if (of.includes(v as T)) return v as T;
  throw new Error(`${what} can be ${of.map((x) => `"${x}"`).join(', ')}, not ${JSON.stringify(v)}`);
};

function readMatch(v: unknown): AccountMatch {
  const o = object(v, 'Each entry of "accounts"');
  known(o, MATCHES, 'an entry of "accounts"');
  if (!Object.keys(o).length) throw new Error('an entry of "accounts" is empty');
  const m = Object.fromEntries(Object.entries(o).map(([k, x]) => [k, word(x, `"${k}"`)])) as AccountMatch;
  if (m.vendor) oneOf(m.vendor, Object.keys(KINDS), '"vendor"');
  if (m.emailDomain) m.emailDomain = m.emailDomain.replace(/^@/, '').toLowerCase();
  return m;
}

function readLayer(o: Json, folder: string | null): Layer {
  const modes = list(o, 'permissionModes', (v) => oneOf(v, MODES, '"permissionModes"'));
  const quiet = yesNo(o, 'askNothing', true);
  return {
    folder,
    vendors: list(o, 'vendors', (v) => oneOf(v, Object.keys(KINDS) as Provider[], '"vendors"')),
    accounts: list(o, 'accounts', readMatch),
    models: list(o, 'models', (v) => word(v, 'Each entry of "models"')),
    modes: modes || !quiet ? (modes ?? MODES).filter((m) => quiet || m !== 'auto') : null,
    push: yesNo(o, 'push', true),
  };
}

export function parsePolicy(text: string, home: string): CompanyRules {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('it is not valid JSON');
  }
  const o = object(raw, 'The rules');
  if (typeof o.version !== 'number') throw new Error('it has no "version"');
  if (o.version > POLICY_VERSION) throw new Error('it is written for a newer version of the app, so update the app');
  if (o.version !== POLICY_VERSION) throw new Error(`"version" must be ${POLICY_VERSION}`);
  known(o, [...EVERYWHERE, ...PLACED], 'it');
  const folders = list(o, 'folders', (v) => {
    const f = object(v, 'Each entry of "folders"');
    known(f, ['path', ...PLACED], 'an entry of "folders"');
    const folder = expandHome(word(f.path, '"path"'), home);
    if (!path.isAbsolute(folder)) throw new Error('"path" must begin with / or ~/');
    return readLayer(f, path.resolve(folder));
  });
  return {
    note: o.note === undefined ? null : word(o.note, '"note"'),
    layers: [readLayer(o, null), ...(folders ?? [])],
    acrossAccounts: yesNo(o, 'acrossAccounts', true),
    moveToOtherAccount: yesNo(o, 'moveToOtherAccount', true),
    moveToOtherVendor: yesNo(o, 'moveToOtherVendor', true),
    keepRecord: yesNo(o, 'keepRecord', false),
    compareReports: yesNo(o, 'compareReports', true),
  };
}

/* ---------- where a rule holds ---------- */

// Without regard to case, as the disk of a Mac has none.
const placeKey = (folder: string): string => `${realPath(folder).normalize('NFC').toLowerCase().replace(/\/+$/, '')}/`;

// The repository that a linked git worktree belongs to: its folder can be anywhere.
function repositoryOf(folder: string): string | null {
  for (let dir = realPath(folder); ; dir = path.dirname(dir)) {
    try {
      const at = /^gitdir: (.*)$/m.exec(readPlain(path.join(dir, '.git')))?.[1];
      return at ? path.resolve(dir, at).replace(/\/worktrees\/[^/]*$/, '').replace(/\/\.git$/, '') : null;
    } catch {
      if (dir === path.dirname(dir)) return null; // no worktree: .git is a folder, or not there
    }
  }
}

// Also when the place holds the folder: a chat that works there reaches it.
function holdsAt(folder: string, places: readonly string[]): boolean {
  const f = placeKey(folder);
  return places.some((p) => p.startsWith(f) || f.startsWith(p));
}

/* ---------- what may be ---------- */

const RULES = "the company's rules";
const UNUSABLE = `${RULES} cannot be used, so no new work starts: the window says why`; // for the log, as the reason can have words of the file
const noted = (why: string | null, note: string | null | undefined): string | null => (why && note ? `${why} (${note.replace(/\.$/, '')})` : why);
const inFolder = (l: Layer): string => (l.folder ? ` for ${l.folder}` : '');
const signInFields = (m: AccountMatch): boolean => !!(m.emailDomain || m.organisation || m.plan);
const planKey = (plan: string): string => plan.toLowerCase().replace(/^claude\s+/, '');
type Known = Pick<Account, 'id' | 'name' | 'provider'> & Partial<Pick<Account, 'email' | 'orgName' | 'plan' | 'models' | 'local'>>;

function fits(m: AccountMatch, a: Known): boolean {
  const server = a.local && URL.canParse(a.local.baseUrl) ? new URL(a.local.baseUrl).hostname : null;
  return (
    (!m.vendor || m.vendor === a.provider) &&
    (!m.emailDomain || a.email?.toLowerCase().split('@').at(-1) === m.emailDomain) &&
    (!m.organisation || a.orgName?.trim().toLowerCase() === m.organisation.toLowerCase()) &&
    (!m.plan || (!!a.plan && planKey(a.plan) === planKey(m.plan))) &&
    (!m.server || server?.toLowerCase() === m.server.toLowerCase()) &&
    (!m.name || nameKey(a.name) === nameKey(m.name))
  );
}

const describeMatch = (m: AccountMatch): string =>
  [
    m.vendor && KINDS[m.vendor],
    m.emailDomain && `a sign-in at ${m.emailDomain}`,
    m.organisation && `the organisation ${m.organisation}`,
    m.plan && `the plan ${m.plan}`,
    m.server && `the server ${m.server}`,
    m.name && `the name "${m.name}"`,
  ]
    .filter(Boolean)
    .join(' and ');
const describeAccounts = (all: AccountMatch[]): string => all.map(describeMatch).join(', or ') || 'none';

function accountIn(l: Layer, a: Known): string | null {
  if (l.vendors && !l.vendors.includes(a.provider)) return `${RULES}${inFolder(l)} allow only ${l.vendors.map((v) => KINDS[v]).join(', ') || 'no vendor'}, not ${KINDS[a.provider]}`;
  if (l.accounts) {
    const fitting = l.accounts.filter((m) => fits(m, a));
    const only = `${RULES}${inFolder(l)} allow only accounts with ${describeAccounts(l.accounts)}`;
    if (!fitting.length) {
      const unknown = a.provider !== 'local' && !a.email && l.accounts.some(signInFields);
      return `${only}, and ${unknown ? `the app does not know who is signed in on "${a.name}"` : `"${a.name}" is not one`}`;
    }
    const past = a.provider === 'claude' && fitting.every(signInFields) ? pastSignIn() : null;
    if (past) return `${only}, and ${past}`;
  }
  const other = l.models && a.provider === 'claude' ? Object.keys(process.env).find((k) => OTHER_MODEL.test(k) && process.env[k] && !modelIn(l, a, process.env[k]!)) : undefined;
  if (other) return `${RULES}${inFolder(l)} allow only the models ${l.models!.join(', ') || '(none)'}, and ${other} is set where this app was started, which gives Claude another one`;
  if (l.models && a.models?.length && !a.models.some((m) => modelIn(l, a, m.id))) return `${RULES}${inFolder(l)} allow only the models ${l.models.join(', ') || '(none)'}, and "${a.name}" has none of them`;
  return null;
}

// By the id or the label of the model; * stands for any letters.
function modelIn(l: Layer, a: Known, model: string): boolean {
  const names = [model, a.models?.find((m) => m.id === model)?.label].flatMap((x) => (x ? [x.toLowerCase()] : []));
  return !l.models || l.models.some((want) => {
    const like = new RegExp(`^${want.toLowerCase().split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return names.some((n) => like.test(n));
  });
}

// Each of these says why not, as part of a sentence, or null.
export function policyAccount(p: PlacedPolicy | null | undefined, account: Known): string | null {
  if (!p) return null;
  return noted(p.problem ?? p.layers.map((l) => accountIn(l, account)).find(Boolean) ?? null, p.note);
}

export function policyModel(p: PlacedPolicy | null | undefined, account: Known, model: string): string | null {
  if (!p) return null;
  const l = p.layers.find((x) => !modelIn(x, account, model));
  return noted(p.problem ?? (l ? `${RULES}${inFolder(l)} allow only the models ${l.models!.join(', ') || '(none)'}, not "${model}"` : null), p.note);
}

function policyMode(p: PlacedPolicy | null | undefined, mode: PermissionMode): string | null {
  const l = mode === 'manual' ? undefined : p?.layers.find((x) => x.modes && !x.modes.includes(mode));
  return noted(l ? `${RULES}${inFolder(l)} do not allow the permission mode ${permissionLabel(mode)}` : null, p?.note);
}

// The model to use where nobody named one, or the one that was named is not allowed: as it is, or the first that may be.
export function allowedModel(p: PlacedPolicy | null | undefined, account: Known, model: string): string {
  return policyModel(p, account, model) ? (account.models?.find((m) => !policyModel(p, account, m.id))?.id ?? model) : model;
}

// The mode itself, or the next one that asks more.
export function allowedMode(p: PlacedPolicy | null | undefined, provider: Provider, mode: PermissionMode): PermissionMode {
  return MODES.slice(MODES.indexOf(mode)).find((m) => !policyMode(p, m) && !(m === 'accept_edits' && provider === 'gemini' && mode !== m)) ?? 'manual';
}

/* ---------- in the engine ---------- */

export interface PolicyHost {
  chats(): Iterable<Chat>;
  account(id: Id): Account | undefined;
  folders(projectId: Id, taskId: Id | null): (string | null | undefined)[]; // of the repository and of the task
  from(chat: Chat): string[]; // the folders that it came from, when it was taken into another one
  runs(chat: Chat): boolean; // its CLI
  // As when the user changes it.
  set(chat: Chat, change: Extract<WindowCommandBody, { type: 'set_model' | 'set_permission_mode' }>): Promise<void>;
  save(chat: Chat): void;
  restart(chat: Chat): void; // its CLI, once it is free
  probe(account: Account): Promise<void>;
  note(chat: Chat, text: string): void;
  notify(chat: Chat, title: string, body: string): void;
  changed(): void; // the rules are other ones now
  log(line: string): void;
}

export class Policy {
  private rules: CompanyRules | null = null; // as last understood: they hold on while the file cannot be used
  private problem: string | null = null;
  private weak = false; // the user can write the file too
  private last = '';
  private timer: NodeJS.Timeout | null = null;
  private readonly home = os.userInfo().homedir; // not from the environment, which the user sets
  private readonly told = new Map<Id, string>();
  private readonly real = new Map<Id, { model: string; mode: PermissionMode; without: string }>(); // what each chat's CLI runs on, which may be behind what the chat is set to
  private readonly checked = new Map<Id, { at: number; run: Promise<void> }>(); // when it was last asked who is signed in, by account

  constructor(
    private readonly file: string,
    private readonly host: PolicyHost,
  ) {
    this.read();
  }

  start(everyMs = LOOK_MS): void {
    if (this.problem) this.host.log(UNUSABLE);
    if (this.on) this.apply();
    this.timer = setInterval(() => {
      if (!this.read()) return;
      this.host.log(this.problem ? UNUSABLE : this.on ? 'the company\'s rules changed' : 'there are no company\'s rules any more');
      this.host.changed();
      this.apply();
    }, everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // Are there any? Without them no check costs anything.
  get on(): boolean {
    return !!this.rules || !!this.problem;
  }

  private get note(): string | null {
    return this.rules?.note ?? null;
  }

  get broken(): string | null {
    return this.problem;
  }

  // What cannot be read allows nothing, unless it was read before.
  private whole(key: 'moveToOtherAccount' | 'moveToOtherVendor'): boolean {
    return this.rules ? this.rules[key] : !this.problem;
  }

  // Not taken away by a file that was never understood: no new work starts then, and the asks that are under way go on.
  get acrossAccounts(): boolean {
    return this.rules?.acrossAccounts ?? true;
  }

  get keepRecord(): boolean {
    return this.rules ? this.rules.keepRecord : !!this.problem;
  }

  // Why the app may not ask a model by itself whether an agent's warning reached the user (unheard.ts); null: it may.
  get noComparing(): string | null {
    return this.problem ?? (this.rules?.compareReports === false ? noted(`${RULES} do not let the app ask a model by itself`, this.note) : null);
  }

  // Does it differ from what was there before?
  private read(): boolean {
    let text: string | null = null;
    let why: string | null = null;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      // A link to nowhere is a file that cannot be read, and not the absence of one.
      if (code !== 'ENOENT' || lstatSync(this.file, { throwIfNoEntry: false })) why = `it cannot be read (${code ?? 'unknown'})`;
    }
    const now = `${text === null ? '' : `=${text}`}${why ?? ''}`;
    if (now === this.last) return false;
    this.last = now;
    this.weak = text !== null && [this.file, path.dirname(this.file)].some((f) => {
      const s = statSync(f, { throwIfNoEntry: false });
      return !!s && (s.uid !== 0 || (s.mode & 0o022) !== 0);
    });
    try {
      if (why) throw new Error(why);
      this.rules = text === null ? null : parsePolicy(text, this.home);
      this.problem = null;
    } catch (err) {
      this.problem = `${RULES} in ${this.file} cannot be used, so no new work starts: ${(err as Error).message}`;
    }
    return true;
  }

  at(projectId: Id, taskId: Id | null, ...cwds: (string | undefined)[]): PlacedPolicy | null {
    if (!this.on) return null;
    const layers = this.rules?.layers ?? [];
    if (!layers.some((l) => l.folder)) return { problem: this.problem, note: this.note, layers };
    const folders = [...cwds, ...this.host.folders(projectId, taskId)].flatMap((f) => (f ? [f] : []));
    const places = [...new Set(folders.flatMap((f) => [f, repositoryOf(f) ?? f]).map(placeKey))];
    return { problem: this.problem, note: this.note, layers: layers.filter((l) => !l.folder || holdsAt(l.folder, places)) };
  }

  private of(chat: Chat): PlacedPolicy | null {
    return this.at(chat.projectId, chat.taskId, chat.cwd, ...this.host.from(chat));
  }

  mayPush(p: PlacedPolicy | null): boolean {
    return !p || (p.layers.length > 0 && p.layers.every((l) => l.push));
  }

  // Why this chat may do no new work, or null. One without a CLI first gets the mode it may have. starts: its CLI starts
  // now, so its model must be known.
  refusal(chat: Chat, starts = false): string | null {
    const p = this.of(chat);
    const account = p && this.host.account(chat.accountId);
    if (!p || !account) return null;
    if (!this.host.runs(chat) && !chat.openElsewhere) this.tighten(chat, account, p);
    const mode = chat.openElsewhere ? null : policyMode(p, chat.permissionMode); // it gets one that may be when it is closed there
    const unknown = !starts && !account.models.length; // the account is still being asked for its models
    return policyAccount(p, account) ?? (unknown ? null : policyModel(p, account, chat.model)) ?? mode;
  }

  // The same for work that has arrived: the user hears of it, once for each reason.
  holds(chat: Chat): string | null {
    const why = this.refusal(chat);
    if (!why) return null;
    if (this.told.get(chat.id) !== why) {
      this.told.set(chat.id, why);
      const text = `Did not start: ${why}. Messages that wait are kept for its next turn.`;
      this.host.note(chat, text);
      this.host.notify(chat, `${chat.name} did not start`, text);
    }
    return `Refused: ${why}.`;
  }

  // Before a chat's CLI starts. Someone may have signed in as another user since the app last looked.
  async mayStart(chat: Chat, account: Account): Promise<string | null> {
    const asks = this.of(chat)?.layers.some((l) => l.accounts?.some(signInFields));
    if (asks && account.provider !== 'local') {
      await this.ask(account);
      // The CLI gave no answer: who it was before says nothing about now.
      const no = account.signedIn === null ? policyAccount(this.of(chat), { ...account, email: null, orgName: null, plan: null }) : null;
      if (no) return no;
    }
    return this.refusal(chat, true);
  }

  // Who is signed in there, asked at most once a minute.
  private ask(account: Account): Promise<void> {
    const last = this.checked.get(account.id);
    if (last && Date.now() - last.at <= SIGN_IN_MS) return last.run;
    const run = this.host.probe(account);
    this.checked.set(account.id, { at: Date.now(), run });
    return run;
  }

  // Before a refusal that rests on who was signed in: they may have signed in with the right account since.
  async askAgain(account: Account): Promise<void> {
    const layers = this.rules?.layers ?? [];
    if (account.provider === 'local' || !layers.some((l) => l.accounts?.some(signInFields))) return;
    if (layers.some((l) => l.accounts && accountIn({ ...l, vendors: null, models: null }, account))) await this.ask(account);
  }

  // Its CLI starts, with what the chat is set to. Returns what the CLI itself is told to refuse.
  starting(chat: Chat): { push?: true; auto?: true } {
    const forbids = this.forbids(chat);
    this.real.set(chat.id, { model: chat.model, mode: chat.permissionMode, without: JSON.stringify(forbids) });
    return forbids;
  }

  // Its CLI has these now.
  took(chat: Chat, now: { model?: string; mode?: PermissionMode }): void {
    const real = this.real.get(chat.id);
    if (real) Object.assign(real, now);
  }

  // Why no turn may start in the CLI as it runs, though the chat's settings are fine: it must start again first. Or null.
  stale(chat: Chat): string | null {
    const p = this.of(chat);
    const real = this.real.get(chat.id);
    const account = this.host.account(chat.accountId);
    if (!p || !real || !account || chat.openElsewhere || !this.host.runs(chat)) return null;
    return (
      (real.model === chat.model ? null : policyModel({ ...p, problem: null }, account, real.model)) ??
      (real.mode === chat.permissionMode ? null : policyMode(p, real.mode)) ??
      (!p.problem && real.without !== JSON.stringify(this.forbids(chat)) ? `${RULES} changed since it started` : null)
    );
  }

  private forbids(chat: Chat): { push?: true; auto?: true } {
    const p = this.of(chat);
    return p ? { ...(this.mayPush(p) ? {} : { push: true }), ...(policyMode(p, 'auto') ? { auto: true } : {}) } : {};
  }

  private modeNote(to: PermissionMode, p: PlacedPolicy, was: PermissionMode): string {
    return `${permissionLabel(to)} instead of ${permissionLabel(was)}: ${policyMode(p, was)}.`;
  }

  private tighten(chat: Chat, account: Account, p: PlacedPolicy): void {
    const was = chat.permissionMode;
    const to = allowedMode(p, account.provider, was);
    if (to === was) return;
    chat.permissionMode = to;
    this.host.save(chat);
    if (!chat.found) this.host.note(chat, this.modeNote(to, p, was));
  }

  // A chat whose CLI runs, after the rules or its settings changed. model: the one it had before.
  obey(chat: Chat, model?: string): void {
    const p = this.of(chat);
    const account = p && this.host.account(chat.accountId);
    if (!p || !account || chat.openElsewhere) return;
    if (!this.host.runs(chat)) return this.tighten(chat, account, p);
    const was = chat.permissionMode;
    const mode = allowedMode(p, account.provider, was);
    const back = async () => {
      if (mode !== was) {
        await this.host.set(chat, { type: 'set_permission_mode', chatId: chat.id, mode });
        this.host.note(chat, this.modeNote(mode, p, was));
      }
      const no = model && model !== chat.model && !p.problem ? policyModel(p, account, chat.model) : null;
      if (no && !policyModel(p, account, model!)) {
        await this.host.set(chat, { type: 'set_model', chatId: chat.id, model: model! });
        this.host.note(chat, `Back on ${model}: ${no}.`);
      }
    };
    // Where it fails the chat keeps what it may not have, so it gets no new turn (refusal).
    back().catch((err: unknown) => this.host.log(`holding a chat to the company's rules failed: ${appError(err)}`));
  }

  private apply(): void {
    this.told.clear();
    for (const chat of this.host.chats()) {
      if (chat.found) continue;
      this.obey(chat);
      if (this.stale(chat)) this.host.restart(chat); // now or once it is free, and at the latest before its next turn
    }
  }

  /* ---------- the user's settings ---------- */

  // Why chats may not write between these accounts, whatever the user has set; null: they may.
  crossing(a: Id, b: Id): string | null {
    return a === b ? null : this.noCrossing;
  }

  get noCrossing(): string | null {
    return this.acrossAccounts ? null : noted(`${RULES} do not let chats write to chats on another account`, this.note);
  }

  moving(a: Id, b: Id): string | null {
    if (a === b) return null;
    if (!this.whole('moveToOtherAccount')) return noted(`${RULES} do not let work move to another account`, this.note);
    const [from, to] = [a, b].map((id) => this.host.account(id)?.provider);
    const other = from && to && from !== to;
    return other && !this.whole('moveToOtherVendor') ? noted(`${RULES} do not let work move to another vendor`, this.note) : null;
  }

  // What the user chooses for a chat. A mode that asks more is always theirs to take.
  choice(p: PlacedPolicy | null | undefined, account: Account, want: { model?: string; mode?: PermissionMode; was?: PermissionMode }): void {
    const model = want.model === undefined ? null : policyModel(p, account, want.model);
    const stricter = want.mode && want.was && permissionRank(want.mode) <= permissionRank(want.was);
    const why = model ?? (want.mode && !stricter ? policyMode(p, want.mode) : null);
    if (why) throw new Error(`Refused: ${why}.`);
  }

  setting(chat: Chat, cmd: { type: string; model?: string; mode?: PermissionMode }): void {
    const p = this.of(chat);
    const account = p && this.host.account(chat.accountId);
    if (account && cmd.type !== 'set_effort') this.choice(p, account, { model: cmd.model, mode: cmd.mode, was: chat.permissionMode });
  }

  // A rule of the user's that would say yes where the company says no. What stood there before stays: it counts for nothing.
  userRules(next: RuleSet, was: RuleSet | undefined, projectId: Id, taskId: Id | null): void {
    const p = this.at(projectId, taskId);
    if (!p) return;
    const { accountId, model } = next.defaults;
    const account = accountId ? this.host.account(accountId) : undefined;
    const moves = next.handover && next.handover.mode !== 'off' && (was?.handover?.mode ?? 'off') === 'off' && !this.whole('moveToOtherAccount');
    const why =
      p.problem ??
      (next.mayPublish && !was?.mayPublish && !this.mayPush(p) ? noted(`${RULES} do not let chats push`, p.note) : null) ??
      (moves ? noted(`${RULES} do not let work move to another account`, p.note) : null) ??
      (account && accountId !== was?.defaults.accountId ? policyAccount(p, account) : null) ??
      (account && model && model !== was?.defaults.model ? policyModel(p, account, model) : null);
    if (why) throw new Error(`Refused: ${why}.`);
  }

  // An account that is named in the file must not be had by giving another one its name.
  accountName(name: string, was: string | null, provider: Provider): void {
    if (was !== null && nameKey(was) === nameKey(name)) return;
    const all = (this.rules?.layers ?? []).flatMap((l) => l.accounts ?? []);
    const vendor = this.rules?.layers.find((l) => !l.folder)?.vendors;
    const why =
      this.problem ??
      (was === null && vendor && !vendor.includes(provider) ? `${RULES} allow only ${vendor.map((v) => KINDS[v]).join(', ') || 'no vendor'}, not ${KINDS[provider]}` : null) ??
      (all.some((m) => m.name && nameKey(m.name) === nameKey(name))
        ? `${RULES} allow an account by the name "${name.trim()}", so the app gives that name to no other one`
        : null);
    if (why) throw new Error(`Refused: ${noted(why, this.note)}.`);
  }

  // For Settings: what is fixed, in plain lines.
  state(): PolicyState | null {
    if (!this.on) return null;
    const { rules } = this;
    const lines = (rules?.layers ?? []).flatMap((l) => {
      const at = l.folder ? ` in ${l.folder}` : '';
      return [
        ...(l.vendors ? [{ words: `Chats may run on${at}`, value: l.vendors.map((v) => KINDS[v]).join(', ') || 'nothing' }] : []),
        ...(l.accounts ? [{ words: `Chats may use accounts with${at}`, value: describeAccounts(l.accounts) }] : []),
        ...(l.models ? [{ words: `Chats may use the models${at}`, value: l.models.join(', ') || 'none' }] : []),
        ...(l.modes ? [{ words: `Chats may have the permissions${at}`, value: MODES.filter((m) => m === 'manual' || l.modes!.includes(m)).map(permissionLabel).join(', ') }] : []),
        ...(l.push ? [] : [{ words: `Chats may push${at}`, value: 'no' }]),
      ];
    });
    const no = (allowed: boolean | undefined, words: string) => (allowed === false ? [{ words, value: 'no' }] : []);
    return {
      file: this.file,
      problem: this.problem,
      weak: this.weak,
      note: rules?.note ?? null,
      ...((rules?.layers ?? []).some((l) => l.modes && !l.modes.includes('auto')) ? { noAuto: true as const } : {}),
      lines: [
        ...lines,
        ...no(rules?.acrossAccounts, 'Chats may write to chats on another account'),
        ...no(rules?.moveToOtherAccount, 'Work may move to another account'),
        ...no(rules?.moveToOtherVendor, 'Work may move to another vendor'),
        ...no(rules?.compareReports, 'The app asks a model by itself what the reports of a branch say'),
        ...(rules?.keepRecord ? [{ words: 'The app keeps its record of every chat', value: 'yes' }] : []),
      ],
    };
  }
}
