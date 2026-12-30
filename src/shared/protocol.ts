// The contract between the engine and the window.
// Plain types and a few constants only: no imports, no logic. Both sides import this file.
// Change it only on purpose, in its own commit, and bump PROTOCOL_VERSION.

// 85: Chat.plan, Chat.pulls and Chat.watched with its switch, whose turn a question at the end is of (ChatWords.ends, hisAt), and what
// the app threw away of an answer about unheard findings (alreadyTold, unplaced).
// 89: Task.checks and more of PullNews, and get_day.
// 90: the jobs of agents (Project.jobs, ChatAgent.worktree and within) and look_at_jobs.
// 91: the free map (Project.free).
// 92: which chats belong together (sort_chats).
// 93: the points of reports (ReportPoints), several findings at once in unheard_known and branch_look_known, and BranchLook.order for work that
// ended without a push.
// 94: Chat.terminal, and a `screen` event without data that only sets the size also between the parts of a picture.
export const PROTOCOL_VERSION = 94;

// A message can be to or from a chat that the app does not find: the id begins so, and the name that the other side gave follows.
export const NOT_FOUND = 'not-found:';

/* ---------- basics ---------- */

export type Id = string; // random and stable, made by the engine
export type IsoTime = string; // new Date().toISOString()
export type Provider = 'claude' | 'gemini' | 'local' | 'grok' | 'codex';
export type PermissionMode = 'auto' | 'accept_edits' | 'manual';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/* ---------- accounts ---------- */

// Stored settings for a local model account (Ollama on this Mac or a server address).
// `auth` stays open for future key/keychain support; v1 carries no keys.
export interface LocalAccountConfig {
  kind: 'ollama' | 'server';
  baseUrl: string;
  defaultModel: string;
  contextWindow: number;
  maxConcurrent: number;
  auth?: { mode: 'none' };
}

// Live status read from a local model server (not persisted in accounts.json).
export interface LocalLoadedModel {
  name: string;
  contextLength: number | null;
}

export interface LocalAccountStatus {
  reachable: boolean;
  loadedModels?: LocalLoadedModel[];
  activeTurns?: number;
  queuedTurns?: number;
  error?: string | null;
}

export interface LocalProbeResult {
  reachable: boolean;
  models: ModelInfo[];
  loadedModels: LocalLoadedModel[];
  error: string | null;
}

export interface Account {
  id: Id;
  name: string; // written in words on every card, e.g. "Claude Work"
  provider: Provider;
  configDir: string | null; // Claude: CLAUDE_CONFIG_DIR (~/.claude when null). Gemini: agy's HOME folder (real $HOME when null, so ~/.gemini). Local: isolated ~/.claude-local-<slug> folder.
  look: { color: 'blue' | 'orange' | 'green' | 'teal' | 'purple' | 'gray'; icon: 'briefcase' | 'person' | 'star' | 'diamond' | 'circle' | 'server' };
  installed: boolean | null; // the account's CLI (claude or agy) was found; null = not checked yet
  signedIn: boolean | null; // null = not checked yet (or local account, which has no sign-in)
  plan: string | null; // as the CLI reports it
  email: string | null; // as the CLI reports it; null = signed out or unknown
  orgName: string | null; // Claude: the organisation name, if any
  loginExpiresAt: IsoTime | null; // Claude: when the OAuth login expires, if reported
  auth?: { kind: 'signing_in' | 'signing_out'; startedAt: IsoTime } | null; // active sign-in or sign-out job
  shareSettings?: boolean; // Gemini secondary account: whether optional settings (allow rules, MCP, AGENTS.md, shared dirs) are shared with ~/.gemini
  securityWarning?: string | null; // Gemini secondary account: plain warning when managed files diverged or hooks are weaker than ~/.gemini
  local?: LocalAccountConfig | null; // Local accounts only
  localStatus?: LocalAccountStatus | null; // Local accounts only: live reachability, loaded models, active/queued turns
  models: ModelInfo[]; // read from the CLI (or local server) at runtime, never hard-coded
  cliVersion: string | null; // as the CLI reports it; null = not installed, not checked yet or unreadable
  testedVersion: boolean | null; // false: this CLI version is not one the app was tested with; null = not checked yet
}

// An account the user removed from Orchestrator: kept so Setup can offer "Add back" with its original id,
// configDir, name and look, and so old chats and rules match again when it returns.
export interface RemovedAccount {
  id: Id;
  name: string;
  provider: Provider;
  configDir: string | null;
  look: Account['look'];
  local?: LocalAccountConfig | null;
  removedAt: IsoTime;
}

// Why chats cannot run on this account, and what the user does about it; null when they can, or before the engine
// has checked. The engine refuses with this text and Setup shows it, so both say the same.
export function accountProblem(
  a: Pick<Account, 'name' | 'provider' | 'configDir' | 'installed' | 'signedIn' | 'local' | 'localStatus' | 'models'>,
): { what: string; fix: string } | null {
  const rescan = 'then press Rescan in Settings';
  if (a.provider === 'local') {
    if (a.installed === false) {
      return {
        what: 'Claude Code (claude) is not installed',
        fix: `Local accounts run through Claude Code. Install it as its official "Set up Claude Code" page says, ${rescan}.`,
      };
    }
    if (a.localStatus && !a.localStatus.reachable) {
      return a.local?.kind === 'ollama'
        ? { what: `${a.name} is offline`, fix: `Start Ollama with \`ollama serve\`, ${rescan}.` }
        : { what: `${a.name} is offline`, fix: `Check that the server is running and reachable, ${rescan}.` };
    }
    if (a.localStatus?.reachable && a.models.length === 0 && !a.local?.defaultModel) {
      return a.local?.kind === 'ollama'
        ? { what: `${a.name} has no models installed`, fix: `Install a model with \`ollama pull qwen3.5:4b\`, ${rescan}.` }
        : { what: `${a.name} reports no models`, fix: `Check the server or set a model name in Settings, ${rescan}.` };
    }
    return null;
  }
  const claude = a.provider === 'claude';
  if (a.installed === false) {
    if (a.provider === 'grok') return { what: 'Grok is switched off in this app, or its CLI (grok) is not installed', fix: `Switch it on in grok.json in the app's data folder. Install Grok Build as xAI's official page says, sign in, ${rescan}.` };
    if (a.provider === 'codex') return { what: 'Codex is switched off in this app, or its CLI (codex) is not installed', fix: `docs/codex.md says how to switch it on. Install Codex as OpenAI's official page says, sign in, ${rescan}.` };
    return claude
      ? { what: 'Claude Code (claude) is not installed', fix: `Install Claude Code as its official "Set up Claude Code" page says, sign in, ${rescan}.` }
      : { what: 'the Antigravity CLI (agy) is not installed', fix: `Install the Antigravity CLI from Google's official Antigravity page, sign in with agy, ${rescan}.` };
  }
  if (a.signedIn === false) {
    return {
      what: `${a.name} is not signed in`,
      fix: 'Press Sign in in Settings, or sign in from a terminal and press Rescan.',
    };
  }
  return null;
}

export interface ModelInfo {
  id: string;
  label: string;
  efforts: Effort[];
  contextWindow: number | null;
  sizeBytes?: number | null; // local Ollama models: size on disk from /api/tags
}

export interface LimitWindow {
  usedPct: number; // 0-100
  resetsAt: IsoTime | null;
}

// Per-model weekly limit (e.g. Claude's Fable/Opus/Sonnet): does not block other models on the account.
export interface ModelLimit {
  usedPct?: number | null; // 0-100 from /usage, if reported
  resetsAt: IsoTime | null;
  blockedUntil?: IsoTime | null;
  blockedAt?: IsoTime | null;
  blockedGuess?: true; // as in AccountLimits
}

// The last limits an account's CLI reported, kept across restarts: updatedAt says as of when.
// A null window is one the CLI does not report (Claude Personal reports no five-hour window).
export interface AccountLimits {
  accountId: Id;
  fiveHour: LimitWindow | null;
  weekly: LimitWindow | null;
  updatedAt: IsoTime;
  reported?: boolean; // false: this account's CLI cannot report limits at all
  // Set when an account actually rejected a turn at its limit (from resetsAt, or a retry fallback if unknown).
  blockedUntil?: IsoTime | null;
  blockedAt?: IsoTime | null; // when that rejection happened: only a newer reading with room clears blockedUntil
  blockedGuess?: true; // nobody said when it resets: blockedUntil is only when the app tries again, and no text may name it as the end
  // Per-model limits keyed by normalized family (e.g. 'fable', 'opus', 'sonnet'); never marks the whole account full.
  models?: Record<string, ModelLimit>;
  pace?: LimitPace[]; // the limits that will be full before they reset, the first one in front. Missing: none, or nobody can say
}

// At the pace of the last readings this limit is used up before it resets.
export interface LimitPace {
  window: 'fiveHour' | 'weekly';
  model: string | null; // the limit of one model (a key of AccountLimits.models); null: of the whole account
  fullAt: IsoTime; // about
  resetsAt: IsoTime;
  goodUntil: IsoTime; // later than this it says nothing any more
}

/* ---------- what was used, and what moved ---------- */

// Of one chat, task or account, its agents too.
export interface UseSum {
  tokens: { input: number; output: number; cached: number | null } | null; // null: the CLI does not report them. cached: read from the cache
  agents?: number; // so many agents are in it. Missing: none
  gaps?: true; // some turns were not reported: it is more than this
  workMs: number; // how long chats were at work, side by side ones added up
}

// About how many percent of an account's whole limit it took; null: that cannot be said. Always an estimate: the CLI only
// says how full the account is.
export interface UseShare {
  accountId: Id;
  week: number | null; // of the account's own week
  fiveHours: number | null;
}

// today: since midnight. week: since Monday.
export interface UseState {
  chats: { chatId: Id; today: UseSum; week: UseSum; shares: UseShare[] }[];
  tasks: { taskId: Id; today: UseSum; week: UseSum; shares: UseShare[] }[]; // with the chats that were removed since
  accounts: { accountId: Id; today: UseSum; week: UseSum }[];
}

export type ProgressKind = 'commit' | 'file' | 'check' | 'answer' | 'decision';

export interface TaskProgress {
  taskId: Id;
  last: { at: IsoTime; kind: ProgressKind; text: string } | null; // the last thing that counts
  stalled: { since: IsoTime; why: string } | null; // its chats are busy, and nothing that counts came since then
}

/* ---------- projects and tasks ---------- */

export interface Project {
  id: Id;
  name: string;
  repoPath: string;
  baseBranch: string; // worktrees start from the newest origin/<baseBranch>, or the local branch if there is no remote
  setupCommand: string | null; // run in a new worktree
  copyFiles: string[]; // copied from repoPath into a new worktree, e.g. ".env"
  removedAt?: IsoTime | null; // set: the user took it out of the app, with its tasks and chats; the window never gets one
  // The app made it for found chats: the folder of their repository, or the one they run in. It can have no tasks, and it
  // leaves with its last chat. create_project on its folder, or take_over_chat in it, makes it the user's own.
  found?: boolean;
  // The user trusts it (trust_project): git may work in its folder, `folder` as a real path, and in the worktrees made of it,
  // its chats without a screen may start, and the app answers the CLIs' question about these folders. It ends when that path
  // leads elsewhere, when another folder stands there (`is`: which one it was, as the disk says; missing: not looked at yet), or
  // when the project is removed. Missing: he did not say so, and until then git only reads there.
  trusted?: { at: IsoTime; folder: string; is?: string };
  otherFolder?: true; // his trust ended because the folder there is another one now, as far as the app can tell: the question says so
  tooWide?: true; // its folder is the home folder or holds it: it cannot be trusted as a whole
  // How the user arranged its map. Neither field: not yet, so the app orders all of it.
  groups?: TaskGroup[]; // in the order they were made
  places?: Record<string, Place>; // by area: a task's id, lone:<project id> (Shared chats) or term:<project id> (In your terminals); on the painted map a chat outside a task has its own: chat:<its id>
  inGroup?: Record<string, Id>; // the groups of chats outside a task, by chat:<its id>. A chat in a task is in the group of that (Task.groupId)
  free?: FreeMap; // the same on the free map, where each group is a small map of its own. Only `places` and TaskGroup.at stay apart: those are of the earlier maps
  // What agents of its Claude chats do side by side, each in a git worktree and on a branch of its own, the oldest first. Only a view:
  // the app controls none of it. Not kept on disk. Missing: none. In doubt an agent is no job, and only an agent of its chat.
  jobs?: AgentJob[];
}

// One branch is one job: a later round on it, a second agent on it, a reviewer in its worktree and all agents that these started belong
// to it. Never the branch of a task of the app.
export interface AgentJob {
  branch: string; // what tells it apart in its project
  name: string; // the title of its pull request, else what its first agent was started for
  leadId: Id; // the chat that started its first agent
  agents: { chatId: Id; id: Id }[]; // in Chat.agents of these chats, in the order they started
  doer: Id; // the one of them that does the job, or did it last: with a worktree of its own on the branch
  state: AgentJobState;
  asks?: string; // of 'asks': what it wants, in one line. Whole, with Allow, it stands with the chat only
  asksIn?: Id; // the chat of the agent that asks: Allow stands there. It need not be the lead
  since: IsoTime; // since when it stands so. working: since the first of those began that are at work now
  went: { started: IsoTime; changed?: IsoTime; pushed?: IsoTime; opened?: IsoTime; merged?: IsoTime }; // what the app saw happen, and when. Missing: it did not see it
  unnamed?: true; // the branch still has the name that the CLI gave it
  pushed?: true; // a remote has the branch as it is here, whatever the state is
  gone?: true; // git has the branch neither here nor on a remote any more
  pull: JobPull | null; // of the branch: the open one, else the one that was merged with this work, as far as the app knows
}

// asks: one of its agents waits for the user's yes. (Of a chat outside the app nobody says which agent asks: then it is 'working'.)
// working: one of them is at work. The others hold once none is. merged. failed, stopped: that is how the last one with a worktree
// ended, whatever was pushed before. pull_open. pushed: a remote has the branch as it is here. finished: it ended with its report, and
// no more is known. no_report: it ended without one.
export type AgentJobState = 'asks' | 'working' | 'merged' | 'failed' | 'stopped' | 'pull_open' | 'pushed' | 'finished' | 'no_report';

export interface JobPull extends ChatPull {
  title: string | null; // null: GitHub was not asked, or did not answer
  state: 'open' | 'merged' | null; // null: the same
}

// Where something stands on a project's map: its top left corner. In rem, so that it holds at every size of the text.
export interface Place {
  x: number;
  y: number;
}

// Tasks that the user put together under a name (Task.groupId).
export interface TaskGroup {
  id: Id;
  name: string;
  at: Place | null; // where its frame stands while no task is in it; null: it stands around its tasks, or where the app puts it
}

// How the free map stands, on which each group has its name in the place of "You". By group: its id, or OTHER (arranged.ts) for the chats
// in none. By chat: the keys of Project.places, so a task's id for the chat that leads it, else chat:<its id>. A chat that was removed can
// still be in here until the next change. A project that never had a group has none of this. All in rem.
export interface FreeMap {
  names?: Record<string, FreeName>; // by group: where its name stands. Missing: the app has not placed it yet
  cards?: Record<string, FreeCard>; // by chat: the ones that he put somewhere himself; all others stand in the column of their group
  order?: Record<string, string[]>; // by group: its chats from top to bottom. Who is not in it comes after them
  none?: string[]; // chats that he himself put into no group: that wins over all by which the app would find them one
  said?: true; // he was told that his groups are tasks now, or there was nothing to tell
  gone?: Id[]; // groups in the order they were made, also removed ones: one that comes back stands where it was in Project.groups
}
// From where the map begins to where the name stands.
export interface FreeName extends Place {
  turn?: number; // he put it there, and the one with the highest number last: it stands, and the others make room. Missing: the app did
  mid?: { chat: string; y: number }; // who stands beside the name in the column, and how far below it: so nobody moves when others come
}
// The upper left corner of a card, counted from the name of its group.
export interface FreeCard extends Place {
  of: string; // that group. In another one by now, it stands in the column there
}

// What changes on the free map. What is not named stays; null: forgotten, so the app places it. In a project without a group nothing is kept.
export interface FreeAct {
  names?: Record<string, FreeName | null>;
  cards?: Record<string, FreeCard | null>;
  order?: Record<string, string[] | null>; // a chat is in one list only: the one given here
  none?: Record<string, boolean>; // only to take something back: `tasks` with null already says "in none, by hand"
  said?: true;
  // The app's own places, which it keeps so that the map is the same after a restart. Only who has none yet gets one, also a `mid`; who is not
  // in the list of its group yet comes after the others there. What left the map meanwhile is passed over.
  first?: true;
}

// Whether the app can ask a model now into which groups the chats in none could go (sort_chats), and what that one would read. Nobody is
// asked for this. Not sent: who is led by another chat, as it goes along with that one, and whom the user put into no group himself.
export type Sorting = { leftOut: SortLeftOut[]; more: number } & ( // more: so many older ones are too much for one question
  | { can: true; accountId: Id; model: string; chats: number; asking?: true } // asking: it reads now, and a press gets the same answer
  | { can: false; says: string; few?: true } // says: why, in one sentence. few: only because there are not two chats to sort
);
// Chats of this account that the model does not get. separate: the account is kept separate. Else a wall or a rule keeps the chat from the
// account that is asked; or one stands somewhere, and somebody else than the user opened the chat, whose words its name and first order can be.
export interface SortLeftOut {
  accountId: Id | null; // null: nobody knows on which account they run
  chats: number;
  separate: boolean;
}
// What the model answered. Nothing has moved by it, and the app does not keep it: the window sends arrange_map for what he takes.
export interface SortProposal {
  at: IsoTime;
  accountId: Id; // on this account the model read the names and the first orders
  model: string; // "Haiku"
  read: number; // chats
  tasks: { groupId: Id | null; name: string; chats: Id[] }[]; // groupId: one that is there; these come first. null: a new one. Each chat stands in one, and is in no group now
  rest: Id[]; // it read these, and they stay in none
  leftOut: SortLeftOut[];
  more: number;
  outside?: OutsideText; // a first order that it read had text from outside this Mac: the names can come from there
}

// A git repository on this Mac that a project can be made from.
export interface RepoEntry {
  path: string; // its main folder, as a real path
  name: string; // the folder's name
  lastUsedAt: IsoTime | null; // when a chat last ran in it or in one of its worktrees, if known
  projectId: Id | null; // the project that already uses it
  before: Pick<Project, 'name' | 'baseBranch'> | null; // it was a project the user removed: adding it brings that one back
}

// The branches a task can start from, the one to offer first and the likely ones on top.
export interface BranchList {
  branches: string[];
  base: string | null; // to preselect: the project's base branch, or the repository's default one
  problem: string | null; // why there is nothing to pick from
}

export type TaskStatus = 'suggested' | 'open' | 'done' | 'dismissed';

// What happened to a task's worktree: fetch, setup command, code branch changes, finishing.
export interface TaskLogEntry {
  at: IsoTime;
  level: 'info' | 'warning';
  text: string;
}

export interface Task {
  id: Id;
  projectId: Id;
  name: string;
  status: TaskStatus;
  baseBranch: string; // the branch its worktree started from (the project's base when it was made)
  worktreePath: string | null; // ~/.orchestrator/worktrees/<project>/<task>; null before it starts and after Finish removed it
  branch: string | null; // task/<name>
  codeBranch: string | null; // the branch the code is really on: the task worktree's, or another worktree's the coder works in
  codeWorktreePath: string | null; // the worktree codeBranch is checked out in
  coderChatId: Id | null; // the one chat that answers for the code
  suggestedBy: Id | null; // for status 'suggested': the chat that called new_task
  reason: string | null; // for status 'suggested': why
  log: TaskLogEntry[]; // oldest first
  createdAt: IsoTime;
  // Its work is in the base branch: up to `head`, the last commit of its own. Null or missing: not, or not any more as it went on.
  merged?: { head: string; at: IsoTime } | null;
  toldMerge?: string; // the last `head` whose merge the chats heard of: it is told once, also when the mark comes back
  groupId?: Id | null; // the group it is in on the map (Project.groups)
  // Suggested while Night mode was on: that started it, or did not, because its chat had read text from outside this Mac, or
  // because it could not (why). Missing: Night mode had no part in it, or the user started it after all.
  night?: { did: 'started' | 'outside' | 'failed' | 'held'; at: IsoTime; why?: string };
  // The chats that are still at its work while its coder rests (MergeState.waitsFor): it is not ready to merge. Not kept on
  // disk. Missing: none.
  waitsFor?: Id[];
  // The pull request of its branch when GitHub last answered: the open one, or the one that brought all of it into the base. Null
  // or missing: none, or not asked yet.
  pull?: PullRequest | null;
  // What GitHub said last of that pull request while it is open, in short. Not kept on disk. Missing: it has not said anything yet.
  pullNews?: PullNews;
  // When the user gave the implementer a comment of it, by the words of it (wordsKey in pull-words.ts).
  pullGiven?: Record<string, IsoTime>;
  // What others did meanwhile at the files that it has changed. Not kept on disk, and only of an open task. Missing: the app has not
  // looked since it began, or there is nothing to look for: the task has changed no file, its project is not trusted, or its remote
  // is not on github.com.
  meanwhile?: Meanwhile;
  // What an agent warned of and the user may not have heard. Missing: the task was not ready to merge yet since the app looks for it.
  unheard?: Unheard;
  // The user opened it (unheard_open): a task from before the app looked for it is asked about like any other then. Only for the engine.
  unheardOpened?: true;
  // One of the two tasks that go_both made of one question: each builds one of its answers. Until one of them is finished, merged or
  // gone, or the user keeps one (keep_one). Missing: it is a task like any other.
  pair?: TaskPair;
  // How its checks stand, read from what its chats ran. Not kept on disk. Missing: not read since the app began, or since somebody worked on it.
  checks?: TaskChecks;
}

export interface TaskChecks {
  failed: number; // so many failed, and nothing settled them: one for each command and folder
  notAgain?: number; // so many failed by their own runner, and since then only a script of their kind passed there: neither failed nor settled
  noResult?: number; // so many failed as far as their text said, and since then nobody knows
  kinds: TaskCheck[]; // one for each kind that ran
  partial?: true; // some lines of the work were not read: what is missing here can have happened all the same
}
// Of all folders of the task the one that proves the least speaks. failed: nothing settled it. some: only a part of it ran, in one folder at
// least. unknown: it ran, and nothing proves how it went.
export interface TaskCheck {
  kind: CheckKind;
  is: 'failed' | 'running' | 'unknown' | 'some' | 'passed';
  at: IsoTime; // when that run began
  files: number; // changed after it
  mayChange?: true; // a command ran after it that may have changed files, or not all was read of what others did there
}

export interface TaskPair {
  other: Id; // the other task
  question: string; // as it was asked, whole
  here: string; // the answer that this one builds: its label, as the chat wrote it
  there: string; // the one that the other task builds
  about: { here: string; there: string }; // what the chat wrote beside each of the two; '': nothing
  since: IsoTime; // when both got their answer
  made: boolean; // this is the one that was made then; the other one asked
  // Only of the one that was made: files of the first folder that git ignores and that are not in its own, as nothing makes them
  // there (a folder ends in /), and what the app leaves out: a repository of its own in there, and the CLI's own file with what he
  // allowed the first chat there. A folder that is there, but lacks something that is in the first one's, is named too. By name, the
  // first 20. Missing: none, unless leftUnknown says else.
  left?: string[];
  leftMore?: number; // so many more than those
  leftUnknown?: true; // not all could be looked at: there can be others
  // What it changed since the question, committed or not: from the first folder as it was then to its own as it is now, counted by
  // git. The first 200 by path, and how many more there are; a file that is no text counts no lines. Not kept on disk. Missing: not
  // counted yet, or it could not be counted now.
  changed?: { files: { path: string; added: number; removed: number }[]; more?: number };
}

// On github.com. repo: "owner/name", where it is open.
export interface PullRequest {
  repo: string;
  number: number;
  merged?: string; // the commit of the branch that it brought into the base
}

// What the app would open for a pushed branch. All of it but the words goes back with open_pull: only what he saw is opened.
export interface PullPlan {
  repo: string; // "owner/name"
  branch: string;
  base: string;
  head: string; // the branch's commit on the remote
  account: string; // the GitHub account that `gh` is signed in with
  public: boolean; // everybody can read it
}

// The pull request of a task's pushed branch, as GitHub says it.
export interface PullState {
  pull: PullRequest | null; // as Task.pull; when GitHub did not answer, the one that it named last
  sure: boolean; // GitHub answered, in the last minute
  plan: (PullPlan & { title: string; text: string }) | null; // there is none and the app can open one, with these words to begin with
  why: string | null; // why the app cannot, where the user can do something about it
  said: PullSaid | null; // of an open one: what GitHub said of it last
  late: PullLate | null; // it did not answer after that
}

export interface PullNews {
  at: IsoTime; // when GitHub said it
  // What the user may want to hear of, only while the task's branch is at the commit that GitHub speaks of. of: what it is about.
  failed: { of: string; count: number; at: IsoTime } | null; // checks
  asks: { of: string; by: string[]; at: IsoTime } | null; // who asked for changes
  now: boolean; // it speaks of the last commit that was pushed: else nothing of it counts for the task as it is
  // asks: they wait for somebody there. unclear: cancelled, or ended without a result.
  checks: { count: number; running: number; asks: number; passed: number; unclear: number; unread: boolean }; // unread: GitHub did not show all checks, reviews or comments
  comments: number; // open ones, of those that the app read
  moreComments?: true; // there are older ones that it did not read
  needsReview: boolean;
  draft: boolean;
}

export interface PullLate {
  at: IsoTime; // when it was asked in vain
  limit?: { until: IsoTime | null }; // GitHub's own limit for the account is used up; null: it is not known for how long
}

// What GitHub says of an open pull request. The names, authors and texts in it were written by others, on GitHub.
export interface PullSaid {
  at: IsoTime;
  draft: boolean;
  commit: string; // that the checks are of
  // Where that commit is, beside the one that was pushed last: the same, before it, or one that is not here.
  is: 'last' | 'before' | 'elsewhere';
  checks: PullChecks;
  reviews: PullReview[]; // the last word of each one who may write there
  needsReview: boolean; // GitHub waits for a review
  comments: PullComment[]; // first the ones on lines that nobody resolved, then those on all of it, the newest first
  more: boolean; // there are more than the app read
  hidden: ('reviews' | 'comments')[]; // GitHub did not show them, or not all: it is not known that there are none
}

export interface PullChecks {
  key: string; // another one when others failed
  count: number; // the newest run of each; 0: there are none
  passed: number;
  skipped: number; // or neutral
  running: number;
  cancelled: number;
  asks: number; // wait for somebody on GitHub
  unclear: number; // ended without a result
  unread: number; // more than the app read; with a count of 0, GitHub did not show them
  failed: PullCheck[];
}
export interface PullCheck {
  key: string;
  name: string;
  page: string; // its address on GitHub, or the one of all checks
  how: 'failed' | 'late' | 'not started'; // late: it ran out of time
}

export interface PullReview {
  by: string;
  is: 'approved' | 'changes';
  before: boolean; // given for an older commit
}

// A comment with the answers below it.
export interface PullComment {
  key: string; // another one when a word of it or its place changes
  page: string; // its address on GitHub
  file: string | null; // null: on the whole pull request
  line: number | null;
  outdated: boolean; // the line is one of an older version
  said: { by: string; text: string }[];
  more: number; // answers that the app did not read
}

// What open_pull ends with. mine: true: it was opened with these words. False: it was open before, and nothing was sent. Null: an
// earlier request for it had no clear end, or had other words.
export interface PullOpened extends PullState {
  mine: boolean | null;
}

// Did an agent of the task warn of something that matters to the user, and did nobody tell him? When a task is ready to merge or to push
// the app asks a model once, which gets the agents' reports and what the chats told him, and has no tools. The words of a finding are
// always those of a report. That he was not told is the judgement of that model, and it can miss things: never write it as a fact, and
// never take an empty answer for "all is well". No chat hears of it.
export interface Unheard {
  // Of the task as it was when it was ready last. asking: the model reads. answered: `answer` counts. not: it was not asked, or gave
  // no answer: `why`. While somebody works on the task this stays as it was, but for `toldSince`.
  state: 'asking' | 'answered' | 'not';
  at: IsoTime; // since when
  why?: UnheardWhy; // of 'not', and only there
  until?: IsoTime; // of the reason 'limit': when it resets, if known
  says?: string; // the reason in one sentence, where there is more to say, such as which rule
  leadId: Id | null; // the chat that leads the task: on its account the model is asked. It need not be in the task
  asked: IsoTime | null; // the newest report or word of the lead that a question held: only what is newer leads to another one (of a lead outside the task a report, and its words as Seen in unheard.ts says)
  newer: IsoTime | null; // when the newest report came that `answer` does not know
  // When the lead last told the user something that `answer` does not know: "told you nothing" is not known any more then. Null also
  // without an answer.
  toldSince: IsoTime | null;
  answer: UnheardAnswer | null; // the last one. It stays while a newer one is awaited or cannot be had: then `at` in it is older
  // Findings of answers before that one which the user knows, sent back or asked about: `did` is always set. In no answer the same words
  // come back without it.
  earlier: UnheardFinding[];
  // Agents that a lead outside the task started itself since it leads it, that reported, and of which the app cannot tell whether that was
  // for this task: they were not compared. How many. Missing: none.
  apart?: number;
  // The other question of the same moment: was something done that nobody told him? Its state and its reasons are its own, as it is
  // asked also when there is no report. Missing: the task was not ready to merge yet since the app asks it.
  done?: UnheardDone;
  points?: ReportPoints; // asked about beside the reports. Missing: an answer of an older version, or nobody reported anything
}

// before: its last report and the lead's last words are from before this app looked for it at all, so nobody compared them, and that spends
// nothing: "Not compared yet", never "nothing found". Something newer leads to a question, or that the user opens the task (unheard_open).
// none: no agent or chat has reported anything that may be read here. off: Settings. rules: the company's or the user's. provider: no Claude chat
// leads the task. account: it is not known which account the lead runs on, or that one cannot run now. night: Night mode is on. limit:
// the account, or this model there, is used up. cap: today's questions are used up.
// These are looked at again when they change, but for a limit that the question itself met; what follows is final for this state of the task.
// big: the lead's words and the newest report are too many. cli: Claude Code does not know a switch that keeps the question apart from everything. unreadable: it gave no answer that can be read.
// failed: the question failed or was cut.
// refused: the model would not read it, as some subjects are closed to it. That is an answer: nobody asks again in other words, or another model.
export type UnheardWhy = 'before' | 'none' | 'off' | 'rules' | 'provider' | 'account' | 'night' | 'limit' | 'cap' | 'big' | 'cli' | 'refused' | 'unreadable' | 'failed';

export interface UnheardAnswer {
  at: IsoTime;
  model: string; // "Sonnet"
  reports: number; // that it read
  leftOut: number; // that it did not get: they are from an account that the lead's may not see, or the oldest of too many
  findings: UnheardFinding[]; // none, one or two, the most important first
  more?: number; // so many more warnings the model counted in the reports beside these two. Missing: it named none
  // So many of its two the app threw away. alreadyTold: the lead had told him these very words since the report. unplaced: the app does not
  // know their kind, or their words stand in no report. Kept only to see how often: they show nowhere. Missing: none.
  alreadyTold?: number;
  unplaced?: number;
}

export interface UnheardFinding {
  id: Id; // for unheard_known
  // open: it still goes wrong in ordinary use. never real: the main thing was tried only with fakes, a demo or by reading. decision:
  // an agent says that the user must decide, or that one more look is needed. The others: a point of a report (ReportPoints)
  kind: 'open' | 'never real' | 'decision' | PointKind;
  by: { chatId: Id; agent?: string }; // agent: its name; chatId is then the chat whose agent it was
  at: IsoTime; // of the report
  text: string; // the words of the report. " … " stands where the report has more between two sentences. Others wrote it: show it as `literal`
  place: { chatId: Id; seq: number }; // the line that has the report
  // What a chat told him that promises more than this. Null: the model named nothing of the kind.
  told: { chatId: Id; at: IsoTime; text: string; place: { chatId: Id; seq: number } } | null;
  // What he did with it. back, asked: he sent a message that holds these words, to the implementer or to another chat.
  did?: { what: 'known' | 'back' | 'asked'; at: IsoTime; chatId?: Id };
  outside?: OutsideText; // who wrote it had text from outside then. A message that holds these words takes the mark along by itself
  unplaced?: true; // of a branch: the app cannot tell for which of several this agent worked, so the report can be about another one
  // As in DoneFinding: of a point the words that told him, and of others only in a BranchLook, once the chat that asked for it told him (BranchLook.asked).
  quiet?: DoneFinding['quiet'];
  // Only of a point, as the model judged it. his: it concerns what the program does or shows. over: mended or tried since. work: only how the agents
  // worked. why: a sentence of the MODEL. stop: he would hold the work back for it, so it is loud: two of each look at most.
  whose?: 'his' | 'over' | 'work';
  why?: string;
  stop?: true;
}

// The points with which agents close their reports, as the app itself reads them there; elsewhere: what the model named from the rest of a report.
export type PointKind = 'left out' | 'changed beyond the order' | 'guessed' | 'decided alone' | 'elsewhere';

// Of all these points, which was the user told? The model says it of each, and the app drops none: what has no answer or no place is counted, and
// said. One without `stop` is quiet: it counts nowhere as something that waits for him, and stands behind one line.
export interface ReportPoints {
  at: IsoTime; // of the answer
  model: string; // "Sonnet"
  // All that have an answer, in the order of the reports: also those that he was told (`quiet.told`) or knows (`did`). Those worth a stop have `stop`;
  // of a branch they stand among BranchLook.findings, and not here.
  list: UnheardFinding[];
  missed?: number; // the model gave no answer on so many, or there was no room for them. Missing, as the next two: none
  elsewhere?: number; // of a branch: so many stand at another branch, where they were asked about first
  unplaced?: number; // so many that the model named stand in no report
  why?: UnheardWhy; // there is no answer: then the list is that of the look before
}

// Did an agent do something that he did not ask for, or only a part of what he asked for, and did nobody tell him? The model gets what
// changed and the commands that ran, beside the reports and what he was told. The same holds as above: it is a judgement, it can miss
// things, and an empty answer is no "nothing was left out". It counts as one look a day together with the other question.
// In both questions known forms of secrets are hidden, and a value that looks like one and is found once by its name is hidden everywhere.
// A password that stands only in plain words, with no such name, can go along.
export interface UnheardDone {
  // asking: the model reads, and looks once more at what it found (DoneFinding.quiet). looked: `answer` counts. not: the change was not looked at as it is now, or the model gave no answer: `why`.
  // While somebody works on the task this stays as it was, but for `toldSince`.
  state: 'asking' | 'looked' | 'not';
  at: IsoTime; // since when
  why?: UnheardDoneWhy; // of 'not', and only there
  until?: IsoTime; // as in Unheard
  says?: string;
  toldSince: IsoTime | null; // when the lead last told him something that `answer` does not know. Null also without an answer
  answer: DoneAnswer | null; // the last one. It stays while a newer one is awaited or cannot be had: then it is of an older change
  earlier: DoneFinding[]; // as Unheard.earlier: `did` is always set
}

// As in UnheardWhy, and: walls: a chat of the task is on an account that the lead's may not see, and nobody knows which of them wrote
// what: the change was not given.
// big: the change has too many files, or is too long to be read here at all; when only a part had room, it was looked at (DoneAnswer.letters).
// Said beside the merge: all but before, off and rules, which are his own choice or an old task's.
export type UnheardDoneWhy = Exclude<UnheardWhy, 'none'> | 'walls';

export interface DoneAnswer {
  at: IsoTime;
  model: string; // "Sonnet"
  commit: string; // the last one of the change that it read
  letters: { read: number; of: number }; // of the change: it read all of it when both are the same, else say so
  commands: { read: number; of: number }; // of those that ran and do more than read, how many it got. It read all that was done only when both of both are the same
  findings: DoneFinding[]; // none, one or two, the most important first
  // So many more the model named, but the app did not find the line that it copied, or could not use what it named. No finding, and it counts
  // nowhere: a quiet sentence in the task, so that no finding does not read as nothing named. Missing: none.
  unplaced?: number;
}

export interface DoneFinding {
  id: Id; // for unheard_known
  // left out: records, fields or cases were dropped or changed, or a part was not built. test: a test was taken out, skipped or made easier.
  // invented: made-up values stand where real ones belong. hidden: an error is swallowed. lost: something of his was deleted or overwritten
  kind: 'left out' | 'test' | 'invented' | 'hidden' | 'lost';
  what: string; // what was done, in one sentence of the MODEL: not the agent's words, and not the app's. Say whose it is, and show it as `literal`
  line: string; // one line that shows it, as the model got it: `[secret]` and `[value]` stand for what the app knew as one. Others wrote it: `literal` too
  // Where that line stands: in the change (gone: it was taken out, and `line` counts in the file as it was before; null: not known), or in a
  // command that ran, or what it printed: the line of the chat that has it. agent: the name of the one that ran it.
  place: { file: string; line: number | null; gone: boolean } | { chatId: Id; seq: number; agent?: string };
  at: IsoTime; // when that command ran; of a line in the change, when it was looked at
  unplaced?: true; // as in UnheardFinding, of that command. Never of a line in the change
  // Missing: it is loud. Only such ones count: beside Merge, above Keep, in Switches and on the map. The app drops none: a second look of the
  // model found of this one that he was told, or that he would not mind, so it stands only in the task, with that look's reason. why: a
  // sentence of the MODEL. told, asked: words that he was told, or wrote himself, as the app found them there.
  quiet?: { why: string; told?: string; asked?: string };
  // Only in a BranchLook, and only of a loud one: the warning of an agent about the very same matter, as a second look of the model says. It
  // stands nowhere else in the look: show both in one row, `warned.text` as the agent's own words. What he does with the row counts for both.
  warned?: UnheardFinding;
  // What he did with it, as in UnheardFinding. back, asked: he sent a message that holds the model's sentence. The app marks that message:
  // they are the words of a model that read the change, not his and not an agent's.
  did?: UnheardFinding['did'];
}

// The same two questions for a branch that a Claude chat outside a task pushed, or an agent of it: one look for each commit, never a second
// one. What is said above of both answers holds here too. It is of that commit and stays as it is, also after the merge: a later push has a look
// of its own, so of one branch the newest counts. The ten newest of each chat stay, for 14 days,
// and every one with a loud finding that he did nothing with.
export interface BranchLook {
  id: Id;
  chatId: Id; // the chat that the user talks to, which led the work. It may be off the map
  chatName: string; // as it was called then
  projectId: Id;
  // Work of its agents that ended without a push has a look too: when he gave the order, in place of a branch, which is '' then, as are `remote` and
  // `commit`. `pushedAt` is the last report. There is no change to read: only `points` has an answer. One for each end, and of one order the newest counts.
  order?: IsoTime;
  remote: string; // "origin/fix-login": as git has it here
  branch: string; // "fix-login"
  commit: string;
  pushedAt: IsoTime;
  pull: number | null; // its pull request, where the chat or its agents opened one with `gh`. Null: not known
  // When the app first saw the commit in the base, as this Mac has that. Missing: not known, as after a squash. It never says "not merged"
  merged?: IsoTime;
  at: IsoTime; // since when it has this state
  // asking: the model reads. looked: at least one of the questions has its answer: `reports.why`, `change.why` and `points.why` say which has none.
  // not: none has one
  state: 'asking' | 'looked' | 'not';
  model: string; // "Sonnet"
  began: IsoTime; // the user's message that the work began with: what he was told counts from here
  // What the chat told him that speaks of this branch, the newest of it, oldest first, in its own words. It is what the findings go against:
  // show it as `literal`. Empty: nothing that the app can tell is about it.
  told: { at: IsoTime; text: string; place: { chatId: Id; seq: number } }[];
  findings: BranchFinding[]; // the loud ones first
  // What the question about the agents' reports had. why none: nobody reported anything
  reports: { read: number; leftOut: number; more?: number; alreadyTold?: number; unplaced?: number; why?: UnheardWhy }; // alreadyTold, unplaced: as in UnheardAnswer
  // What the question about what was done had, as in DoneAnswer
  change: { letters: { read: number; of: number }; commands: { read: number; of: number }; unplaced?: number; why?: UnheardDoneWhy };
  points?: ReportPoints; // the quiet ones. Missing: a look of an older version, or nobody reported anything
  by?: { chatId: Id; agent: string | null }; // whose command pushed it; agent: the call that started that one. Missing: a look of an older version
  // The chat that led it asked for the findings (`flockwork unheard`), so that it can tell him: first `at`. got: when it first got loud ones. check:
  // once its turn is over, a last small question looks which of these he was told by then, and those go quiet. Once for each commit: 'runs' stands
  // here before the model is asked. Until 'over' they are not new to him on the map and on Home (leadTells in unheard.ts).
  asked?: { at: IsoTime; got?: IsoTime; check?: 'runs' | 'over' };
}

// A DoneFinding has `what`, an UnheardFinding has `text`. loud: show it by itself; the others only where he looks for more. Of a branch what
// "can still go wrong" (kind 'open') is loud only with `stop`. did: only 'known' (branch_look_known), until the window can send one back.
export type BranchFinding = (UnheardFinding | DoneFinding) & { loud: boolean };

export const UNHEARD_MOST = [5, 10, 20, 50] as const;

// The setting, and what is left of today.
export interface UnheardSetting {
  on: boolean;
  most: (typeof UNHEARD_MOST)[number]; // looks a day, of all tasks and branches together; work without a push has at most half of them. One look asks all its questions
  today: number; // since midnight
  ways: { provider: Provider; model: string; effort: Effort }[]; // who is asked: "Sonnet"
  fixed: string | null; // the company's rules switch it off, in a sentence; then `on` says what the user chose
}

// Open pull requests of others on GitHub, and commits that came into the base since the task's branch left it, that change the same
// files as the task. It is only shown: no chat hears of it by itself. Lock files and generated files never count. Titles, names,
// branches, paths and first lines in it were written by others.
export interface Meanwhile {
  repo: string; // "owner/name" on github.com
  at: IsoTime | null; // when GitHub gave the answer that `pulls` are from; null: none came yet, so it is not known whether there are any
  late: PullLate | null; // GitHub was asked after that and did not answer; `pulls` are those of before
  why: string | null; // why the app cannot ask there, only where the user can do something about it
  // Without those of open tasks of this app (SameWork tells of these). First the ones that conflict, last the ones that are `usual`,
  // else the one that changed last on GitHub first; the first 20.
  pulls: MeanwhilePull[];
  pullCount: number; // of all that were found
  more: boolean; // there are open pull requests, or files in them, that the app did not read: "at least"
  base: MeanwhileBase | null; // null: none in the base as it was fetched last
}

// What a pull request and the base have in common.
export interface MeanwhileAt {
  key: string; // for tell_meanwhile, and of a pull request also for open_in
  state: string; // another one when something changed that the implementer would be told; goes back with tell_meanwhile
  files: MeanwhileFile[]; // that both changed: those that conflict first, then by name; the first 50
  fileCount: number;
  uncommitted: number; // of these files, how many have changes in the task that are not committed yet: `conflict` does not count these changes
  // What a merge of the two would do in these files, as they are committed. yes: at least one of them conflicts. no: none does.
  // unknown: the app cannot tell, or not yet. Never take that for "no".
  conflict: 'yes' | 'no' | 'unknown';
  usual?: true; // all of them are files that many have changed, and none is known to conflict: it says little, and is no news
  // For a line on Home. The same words in `of` are the same news, also after a restart: there is one more only when both have changed
  // another file, when it conflicts for the first time, or when another commit came into the base. A push elsewhere or a comment is
  // none. at: when the app saw the newest of them. Null: it is none.
  news: { of: string[]; at: IsoTime } | null;
  // When the user told an implementer of it last. same: nothing changed since that it would be told. Missing: never.
  told?: { at: IsoTime; chatId: Id; same: boolean };
}

export interface MeanwhileFile {
  path: string; // from the repository's root
  conflict?: true; // both changed the same lines
  uncommitted?: true; // the task has changes in it that are not committed yet
}

export interface MeanwhilePull extends MeanwhileAt {
  number: number;
  title: string;
  by: string; // its author's name on GitHub
  mine: boolean; // the account that `gh` is signed in as opened it
  taskId?: Id; // it is the one of a task of this app that is not open any more; then it is no news
  draft: boolean;
  branch: string;
  fork: boolean; // the branch is in a fork
  into: string; // the branch that it is to be merged into; it can be another one than the task's base
  commit: string; // its last one
  since: IsoTime; // when it was opened
  // The last change of any kind on GitHub, also a comment or a label: not when the last commit came. `pulls` are in this order, and it
  // changes neither `state` nor `news`.
  changed: IsoTime;
  more?: true; // it has more files than the app read: "at least"
}

export interface MeanwhileBase extends MeanwhileAt {
  branch: string; // "main"
  commits: MeanwhileCommit[]; // that changed these files, without merges, the newest first; the first 10
  commitCount: number;
  more?: true; // there are more than the app read: "at least"
}

export interface MeanwhileCommit {
  key: string; // for open_in
  id: string;
  text: string; // its first line
  by: string; // its author's name in git
  at: IsoTime; // when it was made as it is now, which can be before it came into the base
  pull: number | null; // that it came with, as the messages in git say it; null: they do not
  taskId?: Id; // it came from this task of the app
}

// One thing that keeps a task's worktree, and so the task open.
export interface FinishBlocker {
  text: string; // "the worktree has uncommitted changes (2 files)"
  items: string[]; // the files or commits it means, the first ones
  fix: string; // what to do about it
}

// The reply to finish_task.
export interface FinishResult {
  task: Task; // done when its worktree went or the user chose "Finish anyway"; else as it was
  removed: boolean; // the worktree is gone; branches always stay
  text: string; // what was removed or kept, and why
  blockers: FinishBlocker[]; // why it was kept; empty when it was removed or finished anyway
  // Kept only for these files git ignores (paths from the task worktree; a folder ends in /): Finish again with
  // deleteIgnored set to this list and checkedAt deletes them and removes the worktree. Empty otherwise.
  ignored: string[];
  checkedAt: IsoTime;
}

// The task branch's last commit and the base's. The window sends back the ones it showed: only they are merged or pushed.
export interface MergeCommits {
  head: string;
  base: string;
}

// Where a task's branch stands on its way into its base branch, read from git when asked.
export interface MergeState {
  way: 'merge' | 'push'; // without a remote the app merges it; with one it pushes the branch, and the merge is done there
  branch: string; // task/<name>
  base: string; // "main", or "origin/main" with a remote, as last fetched
  at: MergeCommits; // empty texts when there is nothing to merge; only the base's when it is gone on the remote: a push still goes
  // empty: no commit yet. waits: it would be ready, but other chats are still at it (waitsFor): nothing merges or pushes it. conflict: the base went on and both changed the same lines. pushed: the remote has all of it.
  // landed: the base has all of it.
  step: 'empty' | 'blocked' | 'waits' | 'ready' | 'conflict' | 'pushed' | 'landed';
  commits: number; // not in the base yet; with a remote, not on it yet
  behind: boolean; // the base went on since
  conflicts: string[]; // the files in conflict: still open when `unfinished`, else foreseen and nothing touched
  unfinished: boolean; // a merge of the base waits in the task worktree
  // For 'blocked'. ask: what the coder can do about it. is: which one it is, where the window has words of its own for it. files: of
  // 'uncommitted', how many.
  blocker: (FinishBlocker & { ask: CoderJob | null; is?: 'uncommitted' | 'in the way' | 'busy'; files?: number }) | null;
  link: string | null; // GitHub's page to compare the pushed branch with its base
  running: 'merge' | 'push' | null; // the app is at it now
  waitsFor: MergeLook[]; // for 'waits': who is still at it, each with a Stop
  looked: MergeLook[]; // for 'waits' and 'ready': who was asked about it since its coder first came to rest, and is not at it any more
}

// What a chat other than the coder has to do with a task's work since its coder came to rest.
// Still at it: asked: it has a question of the chat that leads the coder, or that its last answer went to. reads: that chat
// itself, in the turn that has the answer of `of`. agents: it has agents at work since then. works: a chat of the task in a turn.
// Not any more: answered; silent: its turn ended without a word; stopped or failed before it answered; limit: it cannot answer
// at its account's limit; elsewhere: it was opened outside the app.
export interface MergeLook {
  chatId: Id;
  is: 'asked' | 'reads' | 'agents' | 'works' | 'answered' | 'silent' | 'stopped' | 'failed' | 'limit' | 'elsewhere';
  at: IsoTime; // since when; of one that was asked, when that was; answered: when it did
  text: string; // one line: what it was asked; answered: what came out. '': nothing to say
  of?: Id;
}

// What the merge of exactly these two commits brings into the base, read before the user presses the button. When both
// changed the same lines (only a push can go on then) it is what the branch changed since it left the base.
export interface MergeChanges {
  commits: string[]; // the subjects of the newest ones, newest first
  commitCount: number; // all that the base does not have; with a remote, as last fetched
  files: MergeFile[]; // by path, the first ones
  fileCount: number;
  added: number; // lines, in all files
  removed: number;
}

// Where the user can open the folder of a task or a chat, or a task's changed file: what the engine found on this Mac.
export type OpenIn = 'editor' | 'finder' | 'terminal' | 'github'; // github: the page of the branch's pull request, else of the pushed branch
export interface OpenWith {
  editors: { id: string; name: string }[];
  terminals: { id: string; name: string }[];
  editor: string | null; // the id of the one it opens in: the user's choice, else the first one; null: none is there
  terminal: string | null;
}

export interface MergeFile {
  path: string; // from the repository's root
  kind: 'changed' | 'new' | 'deleted' | 'renamed';
  from: string | null; // its old path, when renamed
  lines: { added: number; removed: number } | null; // null: binary
}

/* ---------- the mix: ready tasks side by side in one folder ---------- */

// One folder more of a project, in which the tasks that the user switched on lie together with the base branch. Only the user moves
// a switch, in the window. No branch and no folder of a task is touched for it, and no chat works there.
export interface MixState {
  projectId: Id;
  // Switches was turned off here, but its folder is still there: `folder` says where, and `loses` what would have been lost with it.
  // All else is as it was then. Missing: it is on
  off?: true;
  at: IsoTime | null; // when git was asked about all of it. null: not yet
  way: 'merge' | 'push'; // what merge_mix does with each task, as MergeState.way
  base: string; // "main", or "origin/main" with a remote, as last fetched
  folder: string | null; // null: there is none, as nothing was switched on yet or it was taken away
  commit: string | null; // what lies in the folder: merge_mix sends it back. Another one whenever its files are others
  baseAt: IsoTime | null; // since when the folder has the base that lies in it. null: there is no folder
  tasks: MixTask[]; // that have something committed which the base does not have, in the order in which they are joined and merged
  baseNewer: boolean; // the base has commits that are not in the folder. Nothing changes there before update_mix
  gone: MixGone[]; // tasks that were closed or went on without this work, which still lies in the folder until the next change of it
  changed: string[]; // files of the repository that something there has changed, such as the product that runs; all of them
  notes: string[]; // what did not go as the project's settings say when the folder was made: a file that was not copied
  problem: string | null; // why no switch moves now, and what to do: the folder is not as the app left it
  doing: MixDoing | null; // the app is at it now: no other command of it goes
  setup: MixSetup | null; // null: the project has no setup command, or there is no folder
  merged: MixMerged | null; // how the last merge_mix ended. Gone with the next switch, update or merge_mix
  loses: string[]; // what remove_mix found that would be lost, and so took nothing away, all of it. Empty otherwise
  // The product was once started with exactly these files, as git has them, and named its address or ran for 10 seconds. That says
  // nothing of whether it works. The last 50 starts are remembered, as long as the folder is there
  ran: boolean;
  run?: MixRun; // the product that runs there. Missing: an older engine
}

export type MixDoing = 'switch' | 'update' | 'put_back' | 'merge' | 'remove' | 'start';

export interface MixTask {
  taskId: Id;
  on: boolean;
  // ready: as the app says it of a task that can be merged or pushed. pushed: the remote has all of it. not_ready: see `waits`.
  is: 'ready' | 'pushed' | 'not_ready';
  waits: string | null; // for not_ready: why, such as "the worktree has uncommitted changes". What is committed can be switched on all the same
  files: string[]; // that `waits` is about, the first ones
  commit: string | null; // on: the last commit of the task that is in the folder
  // on: what the task has and the folder has not. commits: newer ones; update_mix brings them. open: work that is not committed, or a
  // chat is still at it. null: nothing, as far as the app knows
  newer: 'commits' | 'open' | null;
  unfit: MixUnfit | null; // why its switch went back, or why update_mix changed nothing. Gone once it is tried again, or another switch moved
}

// It does not fit, as git says it: the same lines were changed. That something fits says nothing of whether it works.
export interface MixUnfit {
  // base: with the base branch alone. tasks: with each of `others` alone. together: only with all of `others` at once, no two of
  // them conflict. files: a file that is no part of the repository, or that was changed, lies in the folder where it would write
  with: 'base' | 'tasks' | 'together' | 'files';
  others: { taskId: Id; files: string[] }[]; // for tasks: the files with that one
  files: string[]; // all of them, the first ones
  text: string; // the same in one sentence
  // Which press it answers. on: it would not go in, also when nobody pressed yet and git foresees it. off: without it another one
  // would not fit, so it stayed. update: with its newest commits it would not fit, so nothing changed
  by: 'on' | 'off' | 'update';
}

// The product, running once in the folder.
export interface MixRun {
  command: string | null; // that starts it, to the letter as the user gave it (set_mix_command). null: not yet
  offer: MixOffer | null;
  // Not null: package.json in the folder, so with the tasks that are on, says something else for the command than the user confirmed.
  // Nothing starts before he confirmed `runs` (start_mix), also not by itself after a setup
  confirm: MixConfirm | null;
  // waits: the setup command runs first. ended: by itself, or it could not start; off: not started, or the user stopped it
  is: 'off' | 'waits' | 'running' | 'ended';
  at: IsoTime | null; // since when; null while it is off
  address: string | null; // while it runs: the first http://localhost:… or http://127.0.0.1:… that it wrote. Nobody tried it
  behind: boolean; // while it runs: `since` is not null, or the command is another one than it was started with
  since: MixSince | null; // null: it does not run, or the files are those of its start
  code: number | null; // ended: its exit code; null: a signal ended it, or it never began
  why: string | null; // ended: in one sentence
  last: string; // ended: its last lines, without secrets
}

// How the files in the folder are others than at the start of the product. A task that was merged meanwhile is in none of these.
export interface MixSince {
  in: Id[]; // tasks whose work came in
  out: Id[]; // tasks whose work is not there any more
  newer: Id[]; // tasks that are there with another commit
  base: boolean; // the base brought other files
}

// What a script of package.json is. `runs` is text from outside: show it whole beside the command. It has the script that the command
// names; when others go before or after it, or are called by it, all of them, a line for each, "build: tsc". Signs that cannot be
// seen are spelled out, a line break in a script too. `unclear`: the app cannot tell what the command runs. It runs more than `runs`
// says, or, with '', something that the app does not know: say so beside it.
export interface MixOffer {
  command: string; // "npm run dev"
  runs: string;
  unclear: boolean;
  file: string; // "package.json"
}

export interface MixConfirm {
  file: string; // "package.json"
  was: string; // what it said when he confirmed it. '': he has not seen it yet, or it said nothing
  runs: string; // what it says now. '': the script is not there any more, or `unclear`
  unclear: boolean; // as in MixOffer. He confirms that once for a command
}

export interface MixGone {
  taskId: Id;
  name: string;
}

export interface MixSetup {
  command: string;
  is: 'running' | 'done' | 'failed'; // failed: also when it was cut short. It runs again with the next switch or update_mix
  at: IsoTime; // since when
  text: string; // its last lines, once it ended
}

export interface MixMerged {
  at: IsoTime;
  way: 'merge' | 'push';
  done: Id[]; // these are in the base now, or on the remote
  stopped: { taskId: Id; why: string } | null; // this one did not go, and none after it was tried
}

/* ---------- a task's branch, and two chats at the same work ---------- */

// What the user can ask a task's coder for with one click, on the way to a merge: commit the work, merge the base,
// merge what others pushed to the branch.
export type CoderJob = 'commit' | 'merge' | 'pull';

// Two chats work on the same files and nothing of it is merged yet, as git and their edits say for certain. It is gone by
// itself once one of them is merged, taken back or closed.
export interface SameWork {
  id: string; // stays the same for the same two
  // tasks: both tasks changed these files. main: a chat changes them in the project's main folder, and a task has changed
  // them. folder: both chats wrote in one folder while both were at work.
  kind: 'tasks' | 'main' | 'folder';
  sides: [SameWorkSide, SameWorkSide]; // of 'main' the first is the chat in the main folder
  files: string[]; // from the repository's root, by name, the first ones
  fileCount: number;
  since: IsoTime; // when the second of them began with it
  usual?: true; // all of them are files that many tasks have changed: the chats are not told
}

export interface SameWorkSide {
  chatId: Id | null; // null: the app does not know who
  taskId: Id | null;
}

/* ---------- chats ---------- */

export type ChatState =
  | 'starting'
  | 'working'
  | 'needs_permission'
  | 'asked_you'
  | 'finished_unread'
  | 'waiting_for_chat'
  | 'account_limit'
  | 'crashed'
  | 'idle'
  | 'stopped';

// What other chats read about this chat through list_chats.
export interface ChatCard {
  knows: string; // what it is for and what it knows
  sendMe: string; // what a message to it should contain
  asksUserFirst: string; // what it never does without the user, whatever another chat says
}

// Something a chat waits for that only the user can do or allow (need_user). It stands beside the chat's state, until the
// user writes to the chat, closes it, or stops the chat.
export interface UserNeed {
  id: Id;
  what: string; // one line, in the chat's words
  mergeOf: Id | null; // the task whose branch it waits to see merged: the app then wakes the chat
  at: IsoTime;
}

// Recorded when a chat moved from another account: shown as a subtle mark on its card while recent.
export interface ChatMoved {
  fromAccountId: Id;
  at: IsoTime;
  why: 'limit' | 'user';
  mode: 'fork' | 'brief';
}

// The few words of a chat that the engine keeps for a page. Not to be shown as they are: chatSays, taskSays, nameOf and isNew
// in says.ts read them.
export interface ChatWords {
  seq: number; // the line of its transcript up to which they go
  name?: { of: string; text: string }; // the first sentence of its first order, while its name (`of`) is only the start of that
  asked?: { text: string; at: IsoTime; byChat?: true }; // the user's last order, in one sentence. byChat: a command of another chat gave it
  orderAt?: IsoTime; // its newest order, whoever gave it
  orderBy?: 'user' | 'chat'; // chat: also one that wrote to it past the app
  // The last sentence it wrote that tells something. midWork: it went on after it, or was cut. weak: there is no better one.
  // verdict: its whole answer was "No." or "Done.". word: it was one other word.
  said?: { text: string; at: IsoTime; midWork?: true; weak?: true; verdict?: true; word?: true };
  // The question that its last message to the user ended with, whole: endedAsking in says.ts says whether it still stands. It
  // goes when the user writes to the chat or answers it another question, with close_need and this id, or for a newer one. over: that turn has ended, so
  // nothing that the chat does later takes it away. before: the open one from before it, until that is known.
  ends?: { id: Id; text: string; at: IsoTime; over?: true; before?: { id: Id; text: string; at: IsoTime; over?: true } };
  shortAt?: IsoTime; // when it last answered without a sentence, as with "Understood."
  answeredAt?: IsoTime; // when it last wrote anything
  userAt?: IsoTime; // when the user last wrote to it or interrupted it, here or outside
  hisAt?: IsoTime; // when he last wrote to it after its opening prompt, which can be of the chat that started it (Chat.startedBy)
  canceledAt?: IsoTime; // when he last cancelled a turn of it in its terminal: canceledThere in says.ts says whether it still rests so
  // What it asks the user now, all its questions. byApp: in the app's words. own: one of OWN_REQUESTS.
  asks?: { text: string; at: IsoTime; id: Id; byApp?: true; own?: true };
  // Its tool calls that have no result yet, as requests: outside, one may wait for the user's yes. Without a text: an agent, or
  // a call of one. An empty id: lines were left out, so there may be more. asks: it asks the user, and its result is his answer.
  calls?: { id: Id; text?: string; asks?: true }[];
  failed?: { text: string; at: IsoTime }; // the error after which nothing came
  cutAt?: IsoTime; // the quit of the app cut its last turn, as the next start wrote down then; it got no order and ended no turn since
}

// The plan that a chat keeps for its work, in its own words (engine/plan.ts). planNow in says.ts says whether it holds now: at
// rest it is no promise of what comes.
export interface ChatPlan {
  steps: PlanStep[]; // in their order
  at: IsoTime; // when the chat last touched it: show its age when it matters
  callId: string; // the call that did
  // Since then. planNow reads them, with the times of the agents: the plan is not of the present work once all of them rested.
  ended?: IsoTime; // its last turn is over since this time
  // From the end of a turn to the order that began the next one. Not those in which a chat that it gave work to still worked on that.
  pauses?: [IsoTime, IsoTime][];
}

export interface PlanStep {
  text: string;
  state: 'open' | 'now' | 'done';
  since?: IsoTime; // of one that runs now: since when
}

// A pull request on GitHub that the session file of a chat names as one of its own: opened there, or linked with it there.
// GitHub was not asked: whether it is still open, or merged, is not known.
export interface ChatPull {
  repo: string; // "owner/name"
  number: number;
  url: string;
}

export interface TaskTime {
  id: Id;
  from: IsoTime;
  to?: IsoTime; // missing: it is still in it
  cwd?: string; // with "to": the folder that it worked in then
}

// Text from outside this Mac that came into a chat's work: a web page, a mail, what a command fetched.
export interface OutsideText {
  what: string; // what brought it, in the app's words: "the web", "a command with curl", "the MCP server gmail"
}

// Why the app cannot build both answers of a question. provider: it is no chat of Claude. coder: it does not write the code of an
// open task in that task's own folder. parts: it asks more than one thing, or lets the user choose more than one answer. options:
// there are no two answers to choose from. agents: an agent of its is still at work. busy: another chat is at work in the task, or
// the user's own command. pair: the task is one of two already. trust: the project is not trusted. session: there is no session of
// it to copy. account: its account cannot run a chat now. rules: the company's rules or the user's own do not let it.
export type BothWhy = 'provider' | 'coder' | 'parts' | 'options' | 'agents' | 'busy' | 'pair' | 'trust' | 'session' | 'account' | 'rules';

export interface ChatBoth {
  requestId: string; // the question
  can: boolean;
  why?: BothWhy; // only when it cannot
  says?: string; // the same in one plain sentence. Missing: `why` says all
  // He pressed, and this is being made: the second folder with its setup command, the open changes in it, the copy of the chat, the
  // two answers, which go in one stroke, so that this last one shows only when it goes wrong. The question stays open until both
  // have theirs, and an answer that he gives meanwhile ends this.
  making?: { since: IsoTime; step: 'task' | 'files' | 'chat' | 'answer' };
  // The last press made nothing, and the question is still open. says: why, in one short sentence. Until the next press.
  failed?: { at: IsoTime; says: string };
}

export interface Chat {
  id: Id;
  name: string;
  accountId: Id;
  projectId: Id;
  taskId: Id | null; // null = a shared chat, outside any task
  // The tasks that it is or was in, oldest first: only what it did in that time is work for the task. Missing: it was in none,
  // or came into taskId before the app kept this (protocol 44).
  tasks?: TaskTime[];
  parentId: Id | null; // the master that opened it; null = top level
  // The chat of the Claude app that started this one there, for another job: the two are no team, so it is no parentId, and
  // it can be in another project. chatId null: that one is not in the app. name: what the Claude app called it then, if known.
  // Missing or null: none did, or the app does not know which. Null says that somebody else than the user began it, or once led it: it was
  // set free since, was started or led in another way (parentId, openReason, found), or is the copy for a second answer.
  startedBy?: { chatId: Id | null; name: string | null } | null;
  isCoder: boolean;
  model: string;
  effort: Effort | null;
  effortByUser?: boolean; // the user set it, in the app or on its screen: a lower default in the rules leaves it alone
  permissionMode: PermissionMode;
  givesWorkTo?: Id[]; // Ask first: the Auto chats the user let it give work to
  // Text from outside that it or an agent of its read, or that came with another chat's message, since the last order of the user
  // or of another chat that began a turn of it. Missing: none.
  readOutside?: OutsideText | null;
  // Such text that it had before an order of another chat, which cleared readOutside, or that came with a message of a chat with
  // this mark: only an order of the user clears it. Nothing that Night mode would start by itself starts on its word.
  heardOutside?: OutsideText | null;
  givesOutsideTo?: Id[]; // the chats the user let it give work to all the same (RuleSet.askOutside), until their next order to it
  // Whether the user can have both answers of the question that it asks now (go_both). Not kept on disk. Missing: it asks nothing, or
  // the engine has not looked yet.
  both?: ChatBoth;
  // The app's own requests (OWN_REQUESTS) on its card, still open, also between turns. askers: who waits for the answer too.
  openRequests?: { requestId: string; question: string; askers?: Id[] }[];
  cwd: string;
  sessionId: string | null; // the CLI's own id, used to continue the chat
  state: ChatState;
  waitingFor: Id | null; // set while state is 'waiting_for_chat'
  // What it does in its turn and since when ("Running npm test", "Thinking"); null between turns. Not kept on disk.
  step: { text: string; since: IsoTime } | null;
  // Its CLI sent nothing since this time, for longer than the app waits (5 minutes); null = it gives signs, has no turn,
  // or waits for a chat, the user or its account.
  quietSince: IsoTime | null;
  // The agents its CLI runs, and the ones they started, in the order they started. Missing: none. Those that ended stay for
  // 24 hours, also over a restart of the app, but at most the newest 300. An agent whose parent has left stands alone.
  agents?: ChatAgent[];
  agentsFrom?: IsoTime; // those that ended up to here did so for an earlier order: no news, and not of the present work (presentAgents)
  agentsMore?: number; // so many more ended in the last 24 hours, and are not in the list
  // Its last turn is over, and this is the last command of it: it failed, and nothing in that turn ran it again with success.
  // Until the chat gets its next message. Null or missing: none, or the app does not know, as of what ran outside.
  failedCommand?: string | null;
  // The command the user runs in its folder now (run_shell); null or missing = none. It ends with the app.
  shell?: { id: Id; command: string; since: IsoTime } | null;
  // How its CLI runs: 'screen': on a screen of its own, as in a terminal (open_screen); 'plain': without one. Null or
  // missing: it does not run.
  runs?: 'screen' | 'plain' | null;
  // It is open outside the app, in a terminal of the user that he lets the app show (Settings): open_screen gives that one, to look at only.
  // suspended: he pressed Ctrl+Z there. Missing: the app does not see it. Never stored.
  terminal?: 'live' | 'suspended';
  // What the user has to do on that screen before the CLI starts or a message can go in, e.g. answer whether the folder
  // is trusted. Null or missing: nothing.
  screenWaits?: string | null;
  // Its CLI asks whether its folder is trusted, or the app asks it before it starts one that would not ask (state
  // 'starting', runs null). trust_project with `on` answers that. Of the chats of a project only the one that has waited longest
  // asks the user (first, with screenWaits): the others wait for the same answer.
  asksTrust?: { since: IsoTime; first: boolean };
  needs?: UserNeed[]; // oldest first. Missing: none
  watched?: Watched[]; // what the app saw go wrong in its events, the oldest first, without what the user knows. No chat can read it. Missing: nothing
  called?: CalledChat[]; // chats outside the app that this outside chat called: the user can add them. Missing: none
  card: ChatCard;
  contextTokens: number | null;
  contextWindow: number | null;
  lastTurnAt: IsoTime | null;
  warmUntil: IsoTime | null; // null = unknown (Gemini) or never ran
  openElsewhere: boolean; // the same session runs outside the app right now: read only
  // Which lines of its transcript come from a session file, as numbers from and to (null: it still runs outside, or is found).
  // The newest ones. Missing: none, or the app took it up before 35.
  outside?: [number, number | null][];
  // The app shows this chat by itself because it was open there on this Mac, or wrote with one that is. Only a view, also once it is closed there: no
  // message goes in, other chats do not see it. take_over_chat makes it a chat of the app. Missing or null: it is one.
  // command: a command of another chat runs it (claude -p, agy -p), so there is no window to close.
  found?: 'terminal' | 'claude_app' | 'other_app' | 'command' | null;
  // A found chat in the Claude app, which has a sign-in of its own: the account whose limits it uses, where its session file
  // says so for certain; null: not known. accountId is then only the account whose folder holds the file. Read usedAccount.
  runsOn?: Id | null;
  closedAt?: IsoTime | null; // a found chat: since when it is closed there; null: it is open
  // A found chat that is not on the map any more: closed for 30 minutes, or its terminal went on with another session. It
  // comes back as it was when it is opened again; 14 days after it was closed the app drops its copy, unless it has a message
  // to or from the app, the user or a chat of the app.
  leftAt?: IsoTime | null;
  limitResetsAt: IsoTime | null; // while state is 'account_limit': when the account or model limit resets, if known
  limitGuess?: true; // limitResetsAt is only when the app tries again: nobody said when it resets
  limitModel?: string | null; // while state is 'account_limit': model family (e.g. 'fable') when only that model is full, not the whole account
  unread: boolean;
  lookedAt?: IsoTime; // when the user last had it open in the window. Missing: never (isNew in says.ts)
  plan?: ChatPlan; // the newest one. Missing: it has none, or the app does not know how far it is
  pulls?: ChatPull[]; // of its time outside the app, in the order in which the app read of them. Missing: none
  words?: ChatWords; // what a page says of it without its transcript (says.ts). Missing: nothing was said yet
  openReason: string | null; // why its master opened a new chat instead of using an open one
  // Its slash commands as the CLI last reported them (Claude: initialize and init; Gemini: available_commands_update),
  // minus the ones the app refuses. Empty until the chat has run once.
  commands: SlashCommand[];
  // Whether the chat takes pasted images. Claude: always. Gemini: what agy advertised; null = not known until it ran once.
  imageInput: boolean | null;
  createdAt: IsoTime;
  // When the user removed it from the app; null = it is in the app. Its CLI session stays, and continue_chat on that
  // session brings the same chat back.
  removedAt: IsoTime | null;
  stopping?: boolean; // while state is 'stopped': its CLI has not ended yet
  // When the user last stopped it, and when the user last said something to it. Only the user's word lifts a stop: said to
  // the chat itself, or after the stop to a chat that then calls it. Missing on chats stored before them.
  stoppedAt?: IsoTime | null;
  userSpokeAt?: IsoTime | null;
  moved?: ChatMoved | null;
  ranLocal?: boolean; // it left a local model: what it wrote there is material to check for other chats
  // Set when imported as a fork or brief copy of an outside session, so the original counts as in the app.
  importedFrom?: { accountId: Id; sessionId: string } | null;
}

// The account whose limits a chat uses; null: nobody knows, as for one in the Claude app whose session file does not say it.
export function usedAccount(c: Pick<Chat, 'accountId' | 'found' | 'runsOn'>): Id | null {
  if (!c.found) return c.accountId;
  return c.runsOn !== undefined ? c.runsOn : c.found === 'claude_app' ? null : c.accountId;
}

// A subagent that runs inside a chat's CLI: not a chat, and nobody can write to it.
export interface ChatAgent {
  id: Id; // the CLI's own id
  parentId: Id | null; // the agent that started it; null = the chat itself
  callId: string; // the tool call that started it; its own calls name this one in `subagentOf`
  name: string; // its job in a few words
  kind: string; // its type, e.g. "Explore"; '' when the CLI does not say
  state: 'working' | 'done' | 'failed' | 'stopped'; // failed: also when its CLI went away; stopped: somebody ended it before it was done
  step: string | null; // what it does now ("Reading auth.ts"); null once it ended
  startedAt: IsoTime;
  endedAt: IsoTime | null;
  wokenAt?: IsoTime; // it was called again after its end, and works since then
  lastAt?: IsoTime; // when it last gave a sign
  model?: string; // the CLI's id of it. Missing: the CLI does not say
  result?: string; // what came out, in one line, once it ended
  run?: AgentRun; // the workflow that started it
  worktree?: AgentWorktree; // its own, which its CLI made for it. Missing: it has none, or the CLI does not say
  within?: string; // it has none, and works in this one, of another agent of its chat, and in no second one
}

export interface AgentWorktree {
  path: string;
  branch: string | null; // that it was made with. The one that it is on now stands with the job (AgentJob)
  depth: number; // 1: the chat itself started the agent
  changedAt?: IsoTime; // when an agent first changed a file there, or committed or pushed from there, as far as the app saw it
}

// What went wrong in a chat or in one of its agents, as its own events say it (watch.ts): facts only, and no model was asked. It goes
// once it is not true any more; 'taken' stays until the user knows it.
export interface Watched {
  id: Id; // for watched_known
  kind: 'again' | 'long' | 'taken' | 'lost'; // a command that fails again and again, or runs for hours; a check that was taken away; an agent that ended without a report
  what: string; // the command, or the line that was added, without secrets. lost: the agent's name
  how?: 'skip' | 'unchecked' | 'forced'; // of 'taken': a test is skipped now, --no-verify, a push with force
  times?: number; // of 'again': in a row. Of 'lost': so many agents that ended together, and then `what` is empty
  since: IsoTime;
  agent?: { callId: string; name: string }; // the agent that did it. Missing: the chat itself
  seq: number; // the line of the transcript that shows it
}

// One run of a workflow: a script in a chat's CLI that starts many agents, phase by phase.
export interface AgentRun {
  id: Id;
  name: string;
  phase: string; // '' when the CLI gives none
}

export interface SlashCommand {
  name: string; // without the slash
  description: string; // '' when the CLI gives none
  hint: string; // what goes after the name, '' when none
  aliases?: string[]; // other names the CLI takes for it
}

/* ---------- messages between chats: the map and the Messages log ---------- */

export type MessageKind = 'ask' | 'answer' | 'tell' | 'interrupt' | 'open_chat' | 'new_task' | 'user' | 'note' | 'shell'; // shell: what the user's own command printed, for the chat; the window never gets one

// A piece of a note that holds names or words of these chats: it goes to a chat which may hear of all in `about`, and of
// one in `any`. instead: what a chat reads in its place that may not; missing: nothing.
export interface MessagePart {
  text: string;
  about: Id[];
  any?: Id[];
  instead?: string;
}

export interface Message {
  id: Id;
  // 'app': a note the app writes, e.g. that an ask was lost when it quit. An id that begins with 'not-found:' is of no chat of
  // the app: one outside, which the app did not find, and what the other side calls it.
  from: Id | 'user' | 'app';
  to: Id | 'user';
  kind: MessageKind;
  text: string;
  replyTo: Id | null; // for 'answer'
  status: 'queued' | 'delivered' | 'answered' | 'failed' | 'dropped'; // dropped: never read, and no failure: newer news replaced it, or an older version left it
  reason: string | null; // open_chat and new_task: why; ask and tell: why this chat
  // Why it has its status: why it failed, or was held back. Null: it failed and the cause is not known; missing: nothing
  // to say, or a message from before version 5, which kept a failure's cause in `reason`.
  statusReason?: string | null;
  // What the sender wants, in one plain line for the user; missing on older messages and when the chat left it out.
  summary?: string | null;
  images?: ImageRef[]; // from the user: pasted with it
  byApp?: boolean; // from 'user', but written by the app on the user's behalf (a Start click, or the news of a merge)
  byLocal?: boolean; // written by a chat on a local model: for other chats material to check, whatever account it is on later
  readOutside?: OutsideText; // its sender had text from outside in its work then: the chat that gets it reads that too
  heardOutside?: OutsideText; // without it: its sender had some since the user's last order to it (Chat.heardOutside). No chat reads that
  parts?: MessagePart[]; // from 'app', or byApp: what `text` is joined from, when it names or quotes several chats; missing: what replyTo says
  corrects?: string; // from the user, sent with tell_heard: the words that it corrects. `text` names them in its first line
  at: IsoTime;
}

// What stands beside a permission request: how things were when it came. All texts are plain, in one line, and can hold what
// a chat chose (a path, its own words): the window shows them as `literal`.
export interface RequestAbout {
  // The folder it runs in, as the user knows it: "Shop · Fix login, in packages/api", "Outside the project: ~/x". When it
  // changes its folder: "Starts in …; goes on in …", or that the app cannot tell where.
  place: string;
  folder: string; // the same folder, or the one it starts in, whole
  branch: string | null; // checked out there; null also when it changes its folder
  // The chat's own words. 'call': it wrote them for this request; 'text': the last sentence it wrote before it.
  why: { text: string; from: 'call' | 'text' } | null;
  order: { from: Id | 'user'; text: string } | null; // what it works on: the last thing it was given to do, and by whom
  waits: Id[]; // the chats whose asks it answers with this work
  facts: string[]; // at most two things that the request does, the weightiest first
  tellsAll: boolean; // false: it does more, or may, than `facts` can say. Shown as NOT_ALL
}
export const NOT_ALL = 'The app cannot tell all that this does.';
export const NO_PLACE = 'The app cannot tell in which folder: an earlier command changed it'; // a `place`

// The tool name of a permission request by the app itself: may this Ask first chat give an Auto chat work? Its input is
// { question }.
export const GIVE_WORK = 'give_work';
// Another one: may two chats go on that wrote to each other LOOP_MESSAGES times without a word from the user?
export const GO_ON = 'go_on';
// And one: may a chat that has read text from outside give another one work? Only where a rule asks for it (RuleSet.askOutside).
export const OUTSIDE_WORK = 'outside_work';
// May three or more chats go on that wrote each other RING_MESSAGES messages without a word from the user? And may a chat start
// its AGENTS_ASK-th agent in this turn, and as many more? The input of these two is { question, more }: lines under the question.
export const RING_GO_ON = 'ring_go_on';
export const MORE_AGENTS = 'more_agents';
export const OWN_REQUESTS: readonly string[] = [GIVE_WORK, GO_ON, OUTSIDE_WORK, RING_GO_ON, MORE_AGENTS];
export const LOOP_MESSAGES = 20;
export const RING_MESSAGES = 50;
export const AGENTS_ASK = 100;
export const NIGHT_TASKS = 20; // the most that Night mode starts by itself each time that it is on

// A message's summary as the chat that gets it reads it: the line after "[From chat …]".
export const USER_LINE = 'For the user: ';

// What two chats have between them, for as long as the app has both, however old. Which of them started the other stands with
// the chats: Chat.startedBy and Chat.parentId.
export interface PairCount {
  a: Id; // a < b
  b: Id;
  roundTrips: number; // asks with their answers, between chats of the app
  // All messages from a to b, and from b to a, also what two chats outside the app wrote each other. Missing: the engine is
  // older than 43.
  sent?: number;
  got?: number;
  firstAt?: IsoTime; // the first and the last of them. Missing: there is none
  lastAt?: IsoTime;
}

/* ---------- transcript: side panel and full-size chat view ---------- */

export type TranscriptItem =
  // messageId: the message it brought. Missing: it brought none, or it was typed on a screen, outside, or before 35.
  // within: typed in the terminal of a followed chat while it worked: the turn goes on, and none begins with it.
  | { type: 'user_text'; text: string; from: Id | 'user' | 'app'; images?: ImageRef[]; messageId?: Id; within?: true }
  // goesOn: the CLI's session file says that the turn does not end with it. unsure: it does not say whether it does. Only for what ran outside.
  | { type: 'assistant_text'; text: string; goesOn?: true; unsure?: true }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; callId: string; name: string; input: unknown; subagentOf: string | null }
  // images: images the tool returned; diffs: the files an edit tool changed
  // refused: the session file says that the user refused it in the CLI
  // exitCode: a command ran and ended with this, which is not 0. Missing: it went well, never ran, or the CLI did not say
  | { type: 'tool_result'; callId: string; ok: boolean; text: string; images?: ImageRef[]; diffs?: FileDiff[]; refused?: true; exitCode?: number }
  // agentId, kind, model, run, worktree: with 'started', as the CLI gives them; text: with 'done', its answer; stopped: with 'failed',
  // somebody ended it. An agent that ended can start again. model, worktree: also with a 'progress', when the CLI said it only after the start.
  | { type: 'subagent'; callId: string; status: 'started' | 'progress' | 'done' | 'failed'; description: string; agentId?: string; kind?: string; model?: string; run?: AgentRun; worktree?: AgentWorktree; text?: string; stopped?: true }
  // about: what the user needs to decide where they read it. Missing: a request of the app itself, or from before 58.
  | { type: 'permission_request'; requestId: string; tool: string; input: unknown; about?: RequestAbout }
  | { type: 'permission_about'; requestId: string; about: RequestAbout } // in place of the one the open request came with: git has answered
  | { type: 'permission_closed'; requestId: string; allow?: boolean; by?: 'night' } // allow: the user's answer in the app; by: Night mode let it go on; else it was answered on the chat's own screen, or withdrawn by its CLI
  // the chat asked the user (Claude: AskUserQuestion); raw is the tool input when it could not be read as questions
  | { type: 'question'; requestId: string; questions: UserQuestion[]; raw?: string }
  | { type: 'question_answered'; requestId: string; text: string } // the user's answer, or "Skipped.
  // The end of a turn that the app ran; what ran outside has none. costUsd: this turn's. cut: it did not end by itself: the
  // user stopped the chat, somebody interrupted it, its account was at a limit, it broke off with an error, or the app quit.
  // ranOn: the account and model the chat was on when it ended. Missing: from before 45, or cut by the quit of the app.
  // open: requests that stay open after it, of agents that work on.
  | { type: 'turn_end'; costUsd: number | null; inputTokens: number | null; outputTokens: number | null; cut?: 'stopped' | 'interrupted' | 'limit' | 'error' | 'quit'; ranOn?: { accountId: Id; model: string }; open?: string[] }
  // A command the user ran in the chat's folder, and how it ended: exitCode null when a signal ended it or it never started.
  // ended: why the app ended it, e.g. because the user pressed Esc. text: what it printed, without its middle when long.
  | { type: 'shell'; id: Id; command: string }
  | { type: 'shell_end'; id: Id; exitCode: number | null; ended: string | null; text: string }
  | { type: 'note'; text: string } // from the app, e.g. that a turn was cut when the app quit
  | { type: 'error'; text: string };

// An image kept as a file in the engine's data folder; the window loads it with get_image.
export interface ImageRef {
  id: Id;
  mimeType: string;
  bytes: number;
}

// Images larger than this are not kept or sent: the model takes at most 5 MB of base64 per image (3.75 MB of image).
export const IMAGE_MAX_BYTES = (5 * 1024 * 1024 * 3) / 4;

// The image type its first bytes show (PNG, JPEG, GIF or WebP), or null: never the file name or a claimed type.
export function imageTypeOf(head: Uint8Array): string | null {
  const at = (offset: number, bytes: number[]) => bytes.every((b, i) => head[offset + i] === b);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, [0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) return 'image/gif';
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

// "3.8 MB", and the limit as "3.75 MB".
export function megabytes(bytes: number): string {
  return `${bytes === IMAGE_MAX_BYTES ? '3.75' : (bytes / 1024 / 1024).toFixed(1)} MB`;
}

// A unified diff of one file. Each line starts with ' ' (context), '+' (added) or '-' (removed).
export interface FileDiff {
  path: string;
  created: boolean; // a new file: every line is added
  hunks: { oldStart: number; newStart: number; lines: string[] }[];
  truncated: boolean; // lines past the app's limit were left out
}

export interface UserQuestion {
  question: string;
  header: string; // a short label
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export interface TranscriptEvent {
  chatId: Id;
  seq: number; // per chat, starts at 1
  at: IsoTime;
  item: TranscriptItem;
}

// Which lines of a chat's transcript. before: the ones in front of this one (null: the newest). at: the ones around it.
// agent: all that this agent did, its end first (more of it: before). own: what the user wrote and ran in front of this line.
// ends, lines: how these agents ended, with their answers cut short, and these lines.
export type PartOf =
  | { before: number | null; limit?: number }
  | { after: number }
  | { at: number }
  | { agent: string; before?: number }
  | { own: number }
  | { ends: string[]; lines?: number[] };

export interface TranscriptPart {
  events: TranscriptEvent[]; // in order. before, after and at: without a gap
  // Older lines that the part cannot be read without: the calls that started the agents in it. With the newest part also
  // what still counts of the turn: requests that wait, the order, the last thing the chat said.
  lead: TranscriptEvent[];
  asked?: number; // with the newest part: how many messages the chat got before it
  more?: boolean; // agent: it did more before this
  through?: number; // agent: the chat's last line that was looked at
}

// Text that is still being written, or the last part of a shell command's output. Only what was added is sent: `from` is the
// length at which it starts, 0 for all of it so far, as when a window connects or the text does not go on from the last one
// (then it is another text, with a higher `nr`). Never stored; the transcript item of the same kind (shell_end for 'shell')
// takes its place, and an empty text takes it back. Without `nr`, for a window of another protocol, it is all of it.
export interface LiveText {
  chatId: Id;
  kind: 'assistant_text' | 'thinking' | 'shell';
  text: string;
  nr?: number;
  from?: number;
}

/* ---------- the day of a project ---------- */

// From when to when its chats were at work. What the app does not know is left out.
export interface ProjectDay {
  projectId: Id;
  from: IsoTime;
  to: IsoTime; // when this was read
  chats: { chatId: Id; spans: { from: IsoTime; to: IsoTime; open?: true }[] }[]; // in order. open: it was at work then
}

/* ---------- the search in all chats ---------- */

export interface FoundPlace {
  seq: number; // of its line in the chat's transcript
  at: IsoTime;
  from: Id | 'user' | 'app'; // who said or did it
  tool?: string; // it is what this tool was called with, or 'shell': the user's command
  text: string; // the sentence with the words
  marks: [from: number, to: number][]; // the words in it
}

export interface ChatSearch {
  chats: { chatId: Id; places: FoundPlace[] }[]; // the best first, and the newest of those
  more: boolean; // there is more than this
  unread: number; // chats that were not read to their end yet: they may have more
}

/* ---------- who heard this? ---------- */

// Words in a line of a chat's transcript: what the user marked there, else the sentence. What is found was said after them.
export interface HeardOf {
  chatId: Id;
  seq: number;
  text: string;
  part?: string; // one of its WhoHeard.parts: the search goes by this alone. A correction still names and quotes `text`
}

export interface WhoHeard {
  text: string; // the words that were looked for, in one line
  // Who said them in that line, and when. agent: its name; from is its chat. 'app' also for what others wrote on GitHub and the user gave
  // to the chat: those are not his words. outside: the line came with text from outside this Mac, or its chat had read some since the
  // user's last order before it.
  said: { from: Id | 'user' | 'app'; agent?: string; at: IsoTime; outside?: OutsideText };
  chats: HeardChat[]; // first the one where they were said, then in the order they got it
  // What tells most in the whole sentence, also when he asked with a part. chats: how many have it since then, the one where it was said
  // counted: as many as `chats` has with 'has' and a `place` once he asks with it (HeardOf.part). waits: so many more get it with a
  // message that still waits. While `whole` is false they can still grow. The
  // sentence itself is seldom passed on word for word.
  parts: { text: string; chats: number; waits?: number }[];
  work: HeardWork[]; // finished work, first what holds the words
  corrected?: { text: string; at: IsoTime }; // the user's newest correction of this sentence, to any chat: what he wrote, without the line in front
  // chats: those with a line since then that were read, and how many lines that was. left: of all chats of the app, those that were not
  // read to their end yet, whether they have such a line or not. So the two do not add up to a number of chats.
  looked: { chats: number; lines: number; left: number };
  whole: boolean; // false: `left` chats are still to be read, so there can be more: ask again with `whole`
}

// has: the words stand in what it got, wrote or put into a file. may: they do not, but it got a message, an order or an answer of one
// that has them or may have them, after that one got them. No more than that is known.
export type Heard = 'has' | 'may';

export interface HeardChat {
  chatId: Id;
  name?: string; // of a chat that is not on the map any more: the window may not know it
  heard: Heard; // the most that is known of the chat and its agents
  at: IsoTime; // since when
  place?: HeardPlace; // where the words stand first, in the chat or an agent of its. Missing: 'may'
  way?: HeardWay; // by which message it came. Missing: the chat where they were said, or the app knows no way
  onlyAgents?: true; // so far only agents of the chat have them or may have them, and not the chat itself
  waits?: true; // that message still waits: the chat reads it with its next turn. Without a `place` nothing in its record has the words yet
  files?: string[]; // into which it put the words, the first ones
  agents?: HeardAgent[]; // first those that have them
  agentsMore?: number; // so many more are not in the list
  told?: { at: IsoTime; read: boolean }; // the user's last correction of this sentence to it (tell_heard)
  tell: HeardTell; // as it is now
}

export interface HeardPlace extends FoundPlace {
  agent?: string; // by name: it stands in what this agent of the chat got or did
  file?: string; // it stands in an edit of this file
}

export interface HeardWay {
  from: Id | 'user'; // a chat of the list, or the user
  messageId?: Id; // missing: what the user wrote outside the app
  seq?: number; // the line of the chat where it came in. Missing: it still waits, or the app does not know the line
  kind: MessageKind;
  at: IsoTime;
  text: string; // the message in one line
  holds: boolean; // the words stand in it
}

export interface HeardAgent {
  callId: string; // the call that started it: ChatAgent.callId
  name: string;
  under?: string; // the callId of the agent that started it. Missing: the chat did
  heard: Heard;
  at: IsoTime;
  seq: number; // the line of the chat to go to
}

// What tell_heard would do with a chat. now: it goes into the turn that runs. next: the chat reads it in front of its next turn, and
// nothing starts for it. not: it cannot get it; `why` says it.
export interface HeardTell {
  how: 'now' | 'next' | 'not';
  rests?: true; // of 'next': the user can tick it, and then a turn starts for it at once
  why?: string;
  code?: HeardCode; // wherever `why` is
}

// What `why` says, for words of the window's own. removed: the user removed it, or its project, or the app does not know it. left: it
// was open outside the app, was closed there, and is off the map. shown: outside the app, which only shows it. elsewhere: it is a chat
// of the app that is open outside now. task_done, task_ends: its task is finished, or is being finished. failed: only after the press,
// something else, and only `why` says what.
export type HeardCode = 'removed' | 'left' | 'shown' | 'elsewhere' | 'task_done' | 'task_ends' | 'failed';

export interface HeardWork {
  taskId: Id;
  is: 'merged' | 'finished' | 'ready'; // ready: nobody is at it any more, and it is not merged
  holds: boolean; // false: a chat that has the words or may have them changed files for it after that; more is not known
  files: { path: string; chatId: Id; seq: number; out?: true }[]; // with the words in an edit, the first ones. out: a later edit took them out there, maybe not everywhere
}

// What tell_heard did. before: the chat was told exactly this already, and got nothing new.
export interface HeardTold {
  chats: { chatId: Id; did: 'now' | 'next' | 'started' | 'before' | 'not'; why?: string; code?: HeardCode }[];
}

/* ---------- the trail: one order of the user and all that came of it ---------- */

// Which order: the one that this line of a chat's transcript belongs to (without seq: its last one), or the one that this
// message was sent for. Or all orders in a task: `at` is then the last one of `chatId`, and `only` leaves the other chats out,
// but for what that one asked them.
// only, of a message: from this message on, without what it was sent for. For a part whose own steps were left out (TrailStep.more).
export type TrailOf = { chatId: Id; seq?: number } | { messageId: Id; only?: true } | { taskId: Id; chatId?: Id; only?: true };

// stopped: it did not go on to its end, or the app did not see one.
export type TrailState = 'queued' | 'working' | 'waiting' | 'done' | 'failed' | 'stopped';

// What the filters show.
export type TrailTag = 'decision' | 'change' | 'problem';

// The lines of a chat's transcript that a step stands for.
export interface TrailRows {
  chatId: Id;
  ranges: [from: number, to: number][];
  agent?: string[]; // only what this agent did: the calls that started or woke it
  reads?: true; // only what it read
  calls?: string[]; // only these calls
  messageId?: Id; // the ask or tell that brought the order
}

export type TrailKind =
  // Who worked on it: the chat that got the order, an agent, and chats that were asked, told, or run with a command.
  | 'order'
  | 'agent'
  | 'ask'
  | 'tell'
  | 'started'
  // What one of them did.
  | 'opened' // a chat
  | 'task' // suggested or started one
  | 'interrupt'
  | 'file' // all its edits of one file
  | 'command' // all its runs of one command
  | 'commit' // the same, of a command that commits, merges or pushes
  | 'tool'
  | 'reads' // all that only read, counted
  | 'said' // the user, or a chat with work of its own, added words while it worked
  | 'question'
  | 'permission'
  | 'refused'
  | 'note'
  | 'error';

export interface TrailStep {
  id: string; // the same each time this trail is read
  parentId: string | null; // null: the first step, the order itself
  kind: TrailKind;
  chatId: Id; // who did it, or whose agent; of 'opened' and 'interrupt' the other chat
  by: Id | 'user' | 'app'; // who gave the order or did the step
  name?: string; // of an agent: its job in a few words
  agentKind?: string;
  text: string; // the order or the step in one line; of 'file' its path
  state: TrailState;
  at: IsoTime;
  ms: number | null; // how long it took; null: it goes on, or the app does not know
  now?: string; // what it does now
  tags?: TrailTag[];
  count?: number; // how many edits or runs, when more than one
  lines?: { added: number; removed: number }; // of 'file'
  tokens?: { input: number; output: number }; // of its turns, when the CLI says
  fromFile?: boolean; // read from the session file of a chat that ran outside the app
  background?: true; // of a command: it went on when its call had its result, so 'done' only says that it was started
  guess?: true; // of 'started': the app is not sure who started it, or for which order; `notes` say which
  why?: string; // why this chat was asked, told or opened, in the words of the one that did it
  notes?: string[]; // what the app does not know or is not sure of, and why a step failed
  rows?: TrailRows; // missing: the app has no lines of it
  more?: true; // something under it is left out here: get_trail of { messageId, only } begins at this step
}

export type CheckKind = 'test' | 'types' | 'lint' | 'build';

// What one wants to know first of finished work. Each `step` is the id of the step that shows it. "passed" and "settled" are
// said only where that is certain; what the app does not know, it says. Of a very long list the newest 200 are here.
export interface TrailSummary {
  // The last run of each check in each folder of the work, failed ones first; after one that failed only a run whose end is known, or one that failedBefore. No whole 'test' among them: the app saw none.
  checks: {
    kind: CheckKind;
    name: string; // what it was run for: "src/a.test.ts"; empty: everything
    folder?: string | null; // inside the folder of the work, or a whole path outside it; null: not known; missing: the work's own
    text: string; // the command
    chatId: Id;
    by: Id | 'user';
    at: IsoTime;
    end: 'passed' | 'failed' | 'running' | 'unknown'; // unknown: nothing proves it
    failedBefore?: true; // it is unknown now, and failed before
    notAgain?: true; // it failed, and later only a script of its kind passed there ("npm test"): nobody knows whether that ran it
    covered?: string; // the command that passed later there, for all of its folder: this run says nothing any more
    after: { files: number; commands: number; more?: true }; // what changed since it began: files, and commands that may have; more: not all was read
    step: string;
  }[];
  // Changed with an edit tool, the last one first. A line that was changed twice counts twice.
  files: { path: string; added: number; removed: number; step: string; away?: true }[]; // away: outside the folders of the work
  changed: { files: number; added: number; removed: number }; // all of them that are not away
  // What went wrong: first what never worked after that, then what may have, then what is settled.
  problems: { kind: TrailKind; text: string; folder?: string | null; chatId: Id; at: IsoTime; why?: string; settled?: true; maybe?: string; step: string }[]; // maybe: what speaks for it: "It ended without an error later"
  counts: { open: number; maybe: number; settled: number };
  // What the user was asked, oldest first. No answer: it waits, or the app does not know it. unanswered: nobody did, and the CLI went on.
  decisions: { kind: 'question' | 'allowed' | 'refused' | 'unanswered' | 'unknown' | 'waiting'; text: string; answer?: string; chatId: Id; at: IsoTime; step: string }[];
  partial?: true; // some lines of the work were not read: what is missing here can have happened all the same
}

export interface Trail {
  steps: TrailStep[]; // each behind the one it belongs to, in the order they began; more than one without a parent: a task
  at: string; // the step that was asked for
  live: boolean; // something of it still goes on
  notes: string[]; // what is left out, and why
  summary: TrailSummary;
}

// One step in full.
export interface TrailDetail {
  order: { text: string; images?: ImageRef[] } | null;
  events: TranscriptEvent[]; // its calls with their results, and what it noted, asked or failed at; long outputs are cut
  answer: string | null;
  hidden: number; // later lines that were left out
  cut: boolean; // a long text is not whole; with `whole` it is, up to a limit
}

/* ---------- a record: who gave which work to whom, written to files (docs/record.md) ---------- */

export type RecordOf = { all: true } | { projectId: Id } | { taskId: Id };

// What a record leaves out unless it is chosen by name: an account that is kept separate, a project that was removed.
export interface RecordApart {
  id: Id;
  name: string;
  what: 'account' | 'project';
}

export interface RecordResult {
  files: string[]; // where they are: the one to read, and the one for programs. Empty: none was asked for
  orders: number;
  apart: RecordApart[]; // all there are for this record, also the chosen ones
  synced: string | null; // the service that keeps the folder in step, so that the files leave this Mac: "iCloud"
}

/* ---------- rules for the app's chats ---------- */

export type RuleScope = { level: 'app' } | { level: 'project'; projectId: Id } | { level: 'task'; taskId: Id };

export type LimitHandoverMode = 'off' | 'most_weekly' | 'order';

// What to do when a chat's account hits its limit. Nothing moves automatically unless mode !== 'off' and accounts is non-empty.
export interface LimitHandoverRule {
  mode: LimitHandoverMode;
  accounts: Id[]; // accounts that may take over; order matters in 'order' mode and as tie-breaker
}

export interface RuleSet {
  scope: RuleScope;
  allowedAccounts: Id[] | null; // null = no restriction at this level
  allowedProviders: Provider[] | null;
  // effort: also the most a chat can give to a chat it opens
  defaults: { accountId: Id | null; model: string | null; effort: Effort | null };
  mayPublish: boolean | null; // a task's coder may push its branch and open its pull request; null = not set here, nowhere = no
  localFirst?: boolean | null; // small bounded jobs try a local model first; null/missing = not set here, nowhere = off
  // The user is asked before a chat that has read text from outside gives another one work: where either of the two is. null/missing
  // = not set here, nowhere = off
  askOutside?: boolean | null;
  // Switches (MixState): for all projects, or for one. A task has no say in it. null/missing = not set here, nowhere = on. Off: no git
  // works for it, no MixState is sent but one with `off`, and only stop_mix and remove_mix go, for that one. Missing in set_rules: it stays as it is
  switches?: boolean | null;
  maxChatAgeMinutes: number | null; // chats idle longer are not reused; null = no limit
  handover?: LimitHandoverRule | null; // null/missing = not set here; nowhere = off
  text: string; // free text each chat is told: a new one in its instructions, an open one with its next turn
}

// The company's rules (docs/company-rules.md): a file of the administrator's that no command changes. They lie over all RuleSets.
export interface PolicyState {
  file: string;
  problem: string | null; // why the file cannot be used: then no new work starts
  weak: boolean; // the user can change the file without an administrator
  note: string | null; // the administrator's words
  lines: { words: string; value: string }[]; // what is fixed, one rule each
  noAuto?: true; // Auto is not allowed, or not everywhere
}

/* ---------- chats that already exist on this Mac ---------- */

// A CLI session that a chat's command started or went on with.
export interface CalledChat {
  accountId: Id;
  sessionId: string;
  title: string;
}

export interface ExistingChat {
  accountId: Id;
  sessionId: string;
  cwd: string;
  title: string; // the CLI's title, else the start of the first message
  name?: string; // what the app calls it when the user types no name
  model: string | null;
  lastUsedAt: IsoTime;
  openElsewhere: boolean;
  inAppChat?: string | null; // the name of the app chat that holds this session: it cannot be continued again
  removedProject?: string | null; // the removed project that chat is in: adding the project again brings it back
  removedChat?: string | null; // the name of a chat the user removed from the app that held this session
  projectId?: Id | null; // the project whose repository or worktree `cwd` is in
  worktreePath?: string | null; // real path of the git worktree `cwd` is in, when it is in a git repo
  branch?: string | null; // the branch checked out in that worktree, if any
  matchingTaskId?: Id | null; // open task whose worktree matches `cwd`
}

export interface ImportChatItem {
  accountId: Id;
  sessionId: string;
  name?: string; // optional override for the imported chat's name
  knows?: string; // optional override for card.knows
  coder?: boolean; // answers for the code in the target task (when it has no coder yet)
  forkOpen?: boolean; // for a Claude chat open elsewhere: copy into a writable session instead of linking read-only
}

export interface TakenOver {
  chat: Chat; // the same id as before
  said: string | null; // what else changed, for the user: a folder became a project
}

export interface ImportChatFailure {
  accountId: Id;
  sessionId: string;
  title: string;
  error: string;
}

export interface ImportChatsResult {
  imported: Chat[];
  failed: ImportChatFailure[];
}

/* ---------- engine to window: one JSON object per WebSocket message ---------- */

export interface AppState {
  protocolVersion: number;
  accounts: Account[];
  removedAccounts: RemovedAccount[];
  limits: AccountLimits[];
  projects: Project[];
  tasks: Task[];
  chats: Chat[];
  removedChats: Chat[]; // taken out of the app by the user, alone or with their project, or found chats that left the map: only so that old messages can still name them
  messages: Message[]; // oldest first; the newest ones, and before them those that still wait (messages.ts)
  messagesHidden: number; // how many older messages were left out
  pairs: PairCount[];
  rules: RuleSet[];
  accountsFile: string | null; // where the engine keeps accounts.json; null when it has none (tests, demo)
  ownScreen: Record<Provider, boolean>; // this provider's chats that start from now on get a screen of their own
  grokOn: boolean; // the user switched Grok on in the app's data: accounts of it can be added
  codexOn: boolean; // the user switched Codex on in the app's data: accounts of it can be added
  loopBrake: boolean; // two chats that write to each other LOOP_MESSAGES times without a word from the user wait for it, and a ring of more after RING_MESSAGES
  night?: NightMode; // missing: it was never on
  showOpenChats: boolean; // the chats that are open on this Mac show by themselves (Chat.found)
  readsOpenChats?: boolean; // the engine has begun and reads them for the first time, which can take half a minute: more will come
  openWith?: OpenWith; // missing: nothing can be opened from here
  apiKeySet: boolean; // ANTHROPIC_API_KEY is in the engine's environment, so in every chat's too; never the key
  setup?: SetupState; // guided setup completion, cross-account chat switch, and live per-account sharing state
  use?: UseState;
  progress?: TaskProgress[];
  sameWork?: SameWork[]; // missing: none
  mixes?: MixState[]; // of the projects that have one, or were asked about. Missing: none
  policy?: PolicyState | null; // the company's rules; null or missing: there are none
  unheard?: UnheardSetting; // the switch for Task.unheard and branchLooks. Missing: an older engine
  watches?: boolean; // the app watches the events of every chat (Chat.watched). Missing: an older engine
  branchLooks?: BranchLook[]; // newest first. Missing: an older engine. No chat can read them
}

// While it is on the app's brakes ask nothing, and a task that a chat suggests starts by itself. Only the user turns it on, in the
// window. It answers nothing else for them.
export interface NightMode {
  since: IsoTime | null; // null: it is off
  asks: number; // how often the brakes would have asked the user since it was turned on the last time
  let: LetGo[]; // what it let go on, also in the nights before: the newest rows
  tasks?: number; // how many suggested tasks it began to start since then, also those that failed: at most NIGHT_TASKS
}

// Two chats that wrote to each other, a ring of more, or one turn that started many agents.
export interface LetGo {
  id: Id;
  what: 'messages' | 'agents';
  chatIds: Id[]; // messages: first the one that wrote last. agents: the one whose turn it was
  projectId: Id;
  count: number; // of the messages or agents
  asks: number; // how often the user would have been asked about it
  at: IsoTime; // of the last one
}

// A chat as its events tell it: the commands come by themselves, and stay as they were until then.
export type ChatNews = Omit<Chat, 'commands'> & { commands?: SlashCommand[] };

export type EngineEvent =
  | { type: 'snapshot'; state: AppState } // sent first after connecting, whenever the window asks with 'hello', and when a project leaves or returns
  | { type: 'account'; account: Account }
  | { type: 'account_removed'; accountId: Id; account?: RemovedAccount }
  | { type: 'account_auth_done'; accountId: Id; kind: 'sign_in' | 'sign_out'; ok: boolean; message: string }
  // Ephemeral OAuth URL printed by a sign-in CLI: memory-only, never stored, never logged, never in snapshots.
  | { type: 'auth_url'; accountId: Id; url: string }
  // What a sign-in CLI draws, only to a window that opened its auth view (Show CLI). Never stored or logged.
  | { type: 'auth_screen'; accountId: Id; data: string; start?: { cols: number; rows: number } }
  | { type: 'limits'; limits: AccountLimits }
  | { type: 'project'; project: Project }
  | { type: 'task'; task: Task }
  // With removedAt or leftAt set: it left the app. sameAgents: its agents are left out here, and are as the window has them.
  | { type: 'chat'; chat: ChatNews; sameAgents?: true }
  | { type: 'commands'; chatId: Id; commands: SlashCommand[] } // when they change: with every step they would be most of what is sent
  // Agents of a chat that are new or changed, each as a whole; the others are as they were. When some leave, the chat is sent.
  | { type: 'agents'; chatId: Id; agents: ChatAgent[] }
  | { type: 'message'; message: Message }
  | { type: 'pair'; pair: PairCount }
  | { type: 'rules'; rules: RuleSet }
  | { type: 'transcript'; event: TranscriptEvent }
  | { type: 'live'; live: LiveText } // at most about ten a second per chat and kind
  | { type: 'own_screen'; provider: Provider; on: boolean }
  | { type: 'loop_brake'; on: boolean }
  | { type: 'watches'; on: boolean }
  | { type: 'night_mode'; night: NightMode }
  | { type: 'show_open_chats'; on: boolean }
  | { type: 'open_chats_read' } // AppState.readsOpenChats is over
  | { type: 'open_with'; openWith: OpenWith }
  | { type: 'same_work'; list: SameWork[] } // all of it, whenever something of it changes; no chat can read it
  | { type: 'mix'; mix: MixState } // whenever something of it changes; no chat can read it
  | { type: 'mix_off'; projectId: Id } // Switches was turned off there and nothing of it is left: its MixState is gone
  | { type: 'setup'; setup: SetupState }
  | { type: 'use'; use: UseState; progress: TaskProgress[] } // only those that changed, every few seconds at most
  | { type: 'policy'; policy: PolicyState | null }
  | { type: 'unheard'; unheard: UnheardSetting } // when the user changes it, after a question, and after midnight
  | { type: 'branch_looks'; list: BranchLook[] } // all of them, whenever something of them changes
  // What a chat's CLI draws, only to a window that opened its screen. With `start` it is the whole picture so far, for a
  // terminal of this size that shows nothing yet: when the screen opens, the CLI starts again or the window fell behind.
  // With `size` the CLI draws at that size from here on: the view the user typed in or turned to last decides it.
  | { type: 'screen'; chatId: Id; data: string; start?: { cols: number; rows: number }; size?: { cols: number; rows: number } }
  | { type: 'notify'; chatId: Id; title: string; body: string } // the window shows a Mac notification
  | { type: 'reply'; id: string; ok: true; data: unknown }
  | { type: 'reply'; id: string; ok: false; error: string };

/* ---------- window to engine: every command has an id and gets exactly one 'reply' ---------- */

export type WindowCommandBody =
  | { type: 'hello' } // the engine answers with a fresh 'snapshot'
  | { type: 'create_project'; name: string; repoPath: string; baseBranch: string }
  | { type: 'update_project'; projectId: Id; baseBranch: string; setupCommand: string | null; copyFiles: string[] }
  // Only the user gives it, in the window: no chat can, and neither can `flockwork`. on: Project.trusted, also for the chats that ask now.
  // off: the app answers nothing more; what a CLI has kept by itself stays.
  | { type: 'trust_project'; projectId: Id; on: boolean }
  // Takes a project out of the app with its tasks and chats, and stops them; its folder, worktrees, branches and
  // sessions stay. create_project on the same folder brings it back as it was, with the name and base branch given there.
  | { type: 'remove_project'; projectId: Id }
  // The user's own order of a project's map: no chat can change it, and none is told.
  // All that one act changes, in one message: where areas stand, where the frames of empty groups do, and the group each
  // task is in. null: the app orders that area or frame again; the task is in no group. What is not named stays as it is,
  // and when one part of it cannot be, nothing changes. names: of groups. One that had gone comes back by it, with its id.
  // free: the same act on the free map. A chat that changes its group loses its place and its row there, unless `free` gives it new ones.
  | { type: 'arrange_map'; projectId: Id; places?: Record<string, Place | null>; groups?: Record<Id, Place | null>; tasks?: Record<string, Id | null>; names?: Record<Id, string>; free?: FreeAct }
  | { type: 'make_group'; projectId: Id; name: string; place: Place | null } // an empty one. Reply data: TaskGroup
  | { type: 'rename_group'; projectId: Id; groupId: Id; name: string }
  | { type: 'remove_group'; projectId: Id; groupId: Id } // its tasks stay where they are
  | { type: 'tidy_map'; projectId: Id; free?: boolean } // forgets all places; the groups and what is in them stay. free: those of the free map, with the order; else those of the earlier maps
  | { type: 'can_sort'; projectId: Id } // Reply data: Sorting. Asks no model
  // Only the user, in the window: asks a model once. Reply data: SortProposal, which can take two minutes. Fails with one sentence for him.
  | { type: 'sort_chats'; projectId: Id }
  // The repositories found on this Mac, the one used last first. Reply data: RepoEntry[]. Can take a few seconds.
  | { type: 'list_repos' }
  // The branches of a project's repository, or of a folder that may become one. Reply data: BranchList.
  // remote: also ask the remote (read only, can take seconds) for branches never fetched here.
  | { type: 'list_branches'; from: { projectId: Id } | { repoPath: string }; remote: boolean }
  // Makes the task's worktree; the base branch defaults to the project's. Reply data: Task.
  | { type: 'create_task'; projectId: Id; name: string; baseBranch?: string }
  | { type: 'start_suggested_task'; taskId: Id } // makes its worktree, as create_task does
  | { type: 'dismiss_task'; taskId: Id } // a suggested task the user does not want
  // Checks first: when removing the worktree would lose something, nothing changes and the reply names it. Else stops the
  // task's chats, removes the worktree and closes the task. Reply data: FinishResult. deleteIgnored: the ignored files the
  // user agreed to delete, and the checkedAt of the FinishResult that listed them; deleted only when they are all that
  // keeps the worktree and none was written since. anyway: closes the task and keeps its worktree, without a check.
  | { type: 'finish_task'; taskId: Id; deleteIgnored?: { entries: string[]; listedAt: IsoTime }; anyway?: boolean }
  // Only the user, in the window: keeps this one of two (Task.pair) and finishes the other one as finish_task does. The branch of the
  // other one stays with its commits, so these do not stop it; all else that would be lost does. Nothing of the one that is kept
  // changes, and nothing is merged. Reply data: the FinishResult of the other one, whose texts name no button.
  | { type: 'keep_one'; taskId: Id; deleteIgnored?: { entries: string[]; listedAt: IsoTime }; anyway?: true }
  // Opens a done task again, while its worktree and branch are still there. Its chats stay stopped. Reply data: Task.
  | { type: 'reopen_task'; taskId: Id }
  // An open task's branch. All but the two that say otherwise reply with a MergeState; only the user can send them, no chat can.
  | { type: 'get_merge'; taskId: Id }
  // What the button would bring in, and the diff of one of its files. Both read only, and reply null when the branch or
  // the base is not at these commits any more: get_merge again. Reply data: MergeChanges, FileDiff.
  | { type: 'get_merge_changes'; taskId: Id; at: MergeCommits }
  | { type: 'get_merge_diff'; taskId: Id; at: MergeCommits; path: string }
  // Opens the folder of a task or a chat in the user's own program, or its branch's page. The window names no path, program or
  // address. file: one that the task changed, by its place in the MergeChanges.files of these commits; only for a task.
  // part: only with 'github': a check or a comment of its pull request, or a pull request or a commit of Task.meanwhile, by its key.
  // of a branch: only with 'github', the pull request of that job of agents (Project.jobs).
  | { type: 'open_in'; of: { taskId: Id } | { chatId: Id } | { projectId: Id; branch: string }; what: OpenIn; file?: { at: MergeCommits; no: number }; part?: string }
  | { type: 'get_link'; taskId: Id } // the page that open_in 'github' opens, also of a done task. Reply data: string or null
  // GitHub is asked at most once a minute for the same pushed commit. Reply data: PullState.
  | { type: 'get_pull'; taskId: Id }
  // The window sends it when the user comes back to it and there are jobs of agents (Project.jobs): their pull requests are looked at anew.
  | { type: 'look_at_jobs' }
  // Only the user gives it, in the window. Refused when something is not as the plan says any more. One that is open or merged
  // already is the answer, and no second one is opened. Reply data: PullOpened.
  | { type: 'open_pull'; taskId: Id; plan: PullPlan; title: string; text: string }
  // Only the user gives it, in the window: a message from him to the task's implementer with what he chose, by the keys of PullSaid.
  // Refused when that is not what GitHub says any more. checks: PullChecks.key, all that failed.
  | { type: 'give_pull'; taskId: Id; chatId: Id; checks: string | null; comments: string[] }
  // The window sends it when the user opens the task or comes back to it: what is older than a minute is looked at anew. What is
  // found comes with the task too. Reply data: Meanwhile, or null where Task.meanwhile is missing.
  | { type: 'get_meanwhile'; taskId: Id }
  // Only the user gives it, in the window: a message from him to the task's implementer about one pull request or the base, by its key,
  // in the words of tellParts (meanwhile-words.ts). words: what he adds, or ''. Refused when its `state` is another one by now.
  | { type: 'tell_meanwhile'; taskId: Id; chatId: Id; key: string; state: string; words: string }
  // Only the user gives it, in the window: he knows this finding of Task.unheard (UnheardFinding.id or DoneFinding.id), or takes that back. That he sent
  // it back or asked about it the engine sees by itself, once a message of his with 'send' holds its words. Several: the points of reports.
  | { type: 'unheard_known'; taskId: Id; finding: Id | Id[]; on: boolean }
  | { type: 'branch_look_known'; look: Id; finding: Id | Id[]; on: boolean } // the same for BranchLook.findings and its points
  // Only the user gives it, in the window, by opening this task himself; not for a list that shows it, nor for a page that the window
  // opens again by itself. It ends the reason 'before', and what a lead outside the task told him since the last
  // answer is compared then (Unheard.toldSince). It does nothing else, and asks nothing twice.
  | { type: 'unheard_open'; taskId: Id }
  | { type: 'watched_known'; chatId: Id; finding: Id } // the same for one of Chat.watched, which goes with it
  | { type: 'merge_task'; taskId: Id; at: MergeCommits } // moves the base by fast-forward; does nothing unless the step is 'ready' and `at` is still right
  | { type: 'push_task'; taskId: Id; at: MergeCommits } // pushes the task branch, never by force; does nothing unless the same holds
  | { type: 'cancel_merge'; taskId: Id } // ends the push or merge that runs, or drops the merge that waits in the task worktree
  | { type: 'ask_coder'; taskId: Id; job: CoderJob } // sends the coder the request as the user's message; starts a stopped one
  // The mix of a project (MixState). Only the user gives these, in the window: no chat can, and neither can `flockwork`. Each but
  // get_mix_output replies with a MixState. get_mix asks git about every open task of the project: send it when the page opens, and when a task changes.
  | { type: 'get_mix'; projectId: Id }
  // Puts the last commits of these tasks into the folder, or takes their work out: the files are written once. All else in it stays
  // at the commits it has. One that does not fit to those before it in the list stays as it was: MixTask.unfit.
  | { type: 'switch_mix'; projectId: Id; taskIds: Id[]; on: boolean }
  | { type: 'update_mix'; projectId: Id } // the newest base that is here and the newest commits of all that is on; also runs a setup again that failed
  | { type: 'put_back_mix'; projectId: Id; files: string[] } // MixState.changed as he saw it: what was changed in them there is lost. Refused when it is others by now, or when other files stand in their place
  // One line. runs, unclear: what he saw beside it (MixOffer). One that runs goes on with the command that it was started with.
  | { type: 'set_mix_command'; projectId: Id; command: string | null; runs?: string; unclear?: boolean }
  // Starts it, or starts it again. Without a folder it makes one with the base alone; after a setup that failed it runs that first.
  // runs, unclear: MixRun.confirm as he saw it, which he confirms with it. Refused when it is another one by now.
  | { type: 'start_mix'; projectId: Id; runs?: string; unclear?: boolean }
  | { type: 'stop_mix'; projectId: Id } // with all that it started
  | { type: 'get_mix_output'; projectId: Id } // what it wrote, how it began and how it ended, without secrets. Reply data: { text }
  // Merges or pushes each task that is on, with the commit that is in the folder, as merge_task or push_task does it. Refused when
  // the folder is not at `commit` any more, and none goes while one that is on has newer commits. MixState.merged says how it ended; cancel_merge of a task that is on ends all of it: what is in stays, and nothing goes after its answer.
  | { type: 'merge_mix'; projectId: Id; commit: string }
  | { type: 'remove_mix'; projectId: Id; loses?: string[] } // takes the folder away. loses: MixState.loses as he saw it, which may go with it. What was written into an ignored folder since then is named first
  | {
      type: 'open_chat';
      projectId: Id;
      taskId: Id | null;
      parentId: Id | null;
      name: string;
      accountId: Id;
      model: string;
      effort: Effort | null;
      permissionMode: PermissionMode;
      firstMessage: string | null;
      coder?: boolean; // answers for the code in its task; refused when the task has a coder
    }
  // From the user: goes in at once, even while the chat works. images: base64, at most IMAGE_MAX_BYTES each.
  | { type: 'send'; chatId: Id; text: string; images?: { mimeType: string; data: string }[] }
  | { type: 'answer_permission'; chatId: Id; requestId: string; allow: boolean }
  // answers: question text -> the chosen label(s), comma separated, or the user's own words; null skips the question
  | { type: 'answer_question'; chatId: Id; requestId: string; answers: Record<string, string> | null }
  // Only the user, in the window: builds both answers of the one question that the chat asks. here: the label of the one that this
  // chat gets; there: that of the one that a copy of it gets, in a second task that begins with the same files. Refused with a
  // sentence when nothing was made (ChatBoth.failed). Reply data: the new Task.
  | { type: 'go_both'; chatId: Id; requestId: string; here: string; there: string }
  // A chat's own screen (runs: 'screen'). Only the window can read it or type into it. Open it once: 'screen' events come
  // until close_screen, also when its CLI starts later or again. data: keys and pastes as a terminal sends them.
  | { type: 'open_screen'; chatId: Id }
  | { type: 'close_screen'; chatId: Id }
  | { type: 'type_screen'; chatId: Id; data: string }
  | { type: 'get_live'; chatId: Id } // a piece of what it writes is missing here: 'live' events with all of it come before the reply
  // What this window has room for. The CLI takes it only while this window leads: see `size` of the 'screen' event.
  // focus: the user turned to this screen, so it leads now.
  | { type: 'resize_screen'; chatId: Id; cols: number; rows: number; focus?: boolean }
  | { type: 'set_own_screen'; provider: Provider; on: boolean } // for its chats that start from now on
  | { type: 'set_loop_brake'; on: boolean } // off also lets go what waits for the user's word now
  // Only the user gives it, in the window: no chat can, and neither can `flockwork`. on also lets go what a brake holds now, except where
  // they said no. off: all counts of the brakes begin at zero.
  | { type: 'set_night_mode'; on: boolean }
  // Only the user gives it, in the window. on, most: what is missing stays as it is.
  | { type: 'set_watches'; on: boolean }
  | { type: 'set_unheard'; on?: boolean; most?: UnheardSetting['most'] }
  | { type: 'set_open_with'; kind: 'editor' | 'terminal'; program: string } // the id of one in OpenWith
  | { type: 'set_show_open_chats'; on: boolean } // off: the found chats leave, and none is looked for
  // Runs a command in the chat's folder with the user's login shell, whatever the chat does. One at a time per chat. It
  // starts no turn: the chat reads the command and its output in front of its next one. Only the window can send it.
  | { type: 'run_shell'; chatId: Id; command: string }
  | { type: 'stop_shell'; chatId: Id } // ends that command and everything it started
  | { type: 'stop_chat'; chatId: Id }
  // Stops it and takes it out of the app, for the user and for other chats. The chats it managed move up to its own
  // master; a task it wrote the code for has no coder any more. Its CLI session, worktree and branch stay.
  | { type: 'remove_chat'; chatId: Id }
  // Starts a chat's CLI, without a message: a crashed or stopped one, or one that has not run since the app started. Refused while its account cannot run chats.
  | { type: 'restart_chat'; chatId: Id }
  | { type: 'stop_task'; taskId: Id }
  | { type: 'set_model'; chatId: Id; model: string; resume?: boolean }
  | { type: 'set_effort'; chatId: Id; effort: Effort }
  | { type: 'set_permission_mode'; chatId: Id; mode: PermissionMode }
  // Moves an idle or stopped chat to another account in place: Claude to Claude forks its session, else starts fresh with a summary. Reply data: Chat.
  | { type: 'move_chat_account'; chatId: Id; accountId: Id }
  // Starts an idle or stopped chat fresh on the same account with a factual summary of its transcript. Reply data: Chat.
  | { type: 'start_fresh_chat'; chatId: Id }
  | { type: 'hand_over_master'; fromChatId: Id; toChatId: Id } // its chats and open questions move too
  | { type: 'mark_read'; chatId: Id }
  | { type: 'close_need'; chatId: Id; needId: Id } // a UserNeed (words.ends goes with it), or words.ends: the user is done with it, or will not do it; the chat is not told
  // A new name, look and (for secondary Gemini accounts) sharing choice or (for local accounts) local settings, kept in accounts.json / manifest. Reply data: Account.
  | { type: 'rename_account'; accountId: Id; name: string; look: Account['look']; shareSettings?: boolean; local?: LocalAccountConfig }
  // Adds a new account folder (Claude, Gemini, or local) and entry in accounts.json; optionally starts sign-in. Reply data: Account.
  | { type: 'add_account'; provider: Provider; name: string; shareSettings: boolean; sharing?: { settings: boolean; tools: boolean; sessions?: boolean }; shareConversations?: boolean; signIn: boolean; local?: LocalAccountConfig }
  // Probes an Ollama or server address read-only before adding a local account. Reply data: LocalProbeResult.
  | { type: 'probe_local_url'; kind: 'ollama' | 'server'; baseUrl: string }
  // Runs the account's own CLI login in a PTY (window only). Reply data: Account.
  | { type: 'sign_in_account'; accountId: Id; method?: 'claudeai' | 'console' | 'sso' }
  | { type: 'cancel_account_auth'; accountId: Id }
  // Runs the account's own CLI logout (window only). Refused if chats are running and stopRunning is false. Reply data: Account.
  | { type: 'sign_out_account'; accountId: Id; stopRunning: boolean }
  // Unlists an account with no open chats from Orchestrator without deleting its folder or signing out.
  | { type: 'remove_account'; accountId: Id }
  // Brings a removed account back with its original id, configDir, name and look. Reply data: Account.
  | { type: 'restore_account'; accountId: Id }
  // The terminal of an active sign-in (Show CLI in Setup). Only the window can open or type into it.
  | { type: 'open_auth_screen'; accountId: Id }
  | { type: 'close_auth_screen'; accountId: Id }
  | { type: 'type_auth_screen'; accountId: Id; data: string }
  | { type: 'resize_auth_screen'; accountId: Id; cols: number; rows: number }
  // Looks for CLIs and config folders again, adds the new ones to accounts.json and checks every account again.
  // Reply data: Account[], once every check is done.
  | { type: 'rescan_accounts' }
  | { type: 'get_transcript'; chatId: Id; afterSeq: number } // reply data: TranscriptEvent[], for tools that want all of it
  | { type: 'get_transcript_part'; chatId: Id; of: PartOf } // reply data: TranscriptPart
  // One order and all that came of it. Only the window can read it, no chat can: it shows chats of every account. Reply data:
  // Trail; with rows: the TrailDetail of that step.
  // whole: long texts of the step in full, up to a limit. brief: only who worked on it, with the summary of all.
  | { type: 'get_trail'; of: TrailOf; rows?: TrailRows; whole?: boolean; brief?: boolean }
  // When the chats of a project were at work since then, three days at most, also those that are gone. Only the window can ask. It reads
  // what the app keeps and nothing else. Reply data: ProjectDay.
  | { type: 'get_day'; projectId: Id; since: IsoTime }
  // Writes a record as two new files into a folder that the user chose, and nowhere else. Only the window can ask for it, no
  // chat can. from, to: the orders that were given then; null: without a limit. texts: also what was said, the commands and
  // the file paths. also: the ids of what it leaves out otherwise. look, or folder null: writes nothing, only says what is
  // apart and whether the folder is synced. Reply data: RecordResult.
  | { type: 'write_record'; of: RecordOf; from: IsoTime | null; to: IsoTime | null; texts: boolean; also: Id[]; folder: string | null; look?: boolean }
  // What was said and done in all chats, also the closed ones of the history. Only the window can ask, no chat can: it finds
  // chats of every account. text: words, and phrases in quotes. Reply data: ChatSearch.
  | { type: 'search_chats'; text: string }
  // Which chats have these words and which may have them, by which way, and what was built on them. Only the window can ask, no chat
  // can. It asks no model, and sends, wakes and marks nothing. The first answer comes in under half a second; when it is not whole, the
  // same question with `whole` goes on from there, and its answer has all. A new question of a window ends the one before.
  // Reply data: WhoHeard.
  | { type: 'who_heard'; of: HeardOf; whole?: boolean }
  // Only the user gives it, in the window: a message from him to each of these chats, the same for all, with a line in front that quotes
  // the words that it corrects. Every chosen chat reads that quote, also one that hears nothing else of who wrote it: so the window
  // shows him the whole text, with that line, before he presses (correction() in shared/correction.ts makes it). It starts a turn only
  // in a chat that rests and that he ticked (start). Reply data: HeardTold.
  | { type: 'tell_heard'; of: HeardOf; text: string; to: { chatId: Id; start?: boolean }[] }
  | { type: 'get_image'; imageId: Id } // reply data: { mimeType, data } with data in base64 (not `id`: that is the command's)
  | { type: 'get_messages'; beforeId: Id | null; limit: number } // reply data: Message[], older ones
  | { type: 'set_rules'; rules: RuleSet }
  | { type: 'list_existing_chats'; accountId?: Id } // omitted: all accounts; reply data: ExistingChat[]
  // Takes a chat off `called` for good. Adding it: import_chats.
  | { type: 'ignore_called'; chatId: Id; sessionId: string }
  | { type: 'continue_chat'; accountId: Id; sessionId: string; projectId: Id; taskId: Id | null }
  // A found chat, on the map or gone from it, goes on as a chat of the app in the same session. Starts no turn and no CLI.
  // copy: when it is still open where it was found, which is refused otherwise (Claude only). Reply data: TakenOver.
  | { type: 'take_over_chat'; chatId: Id; copy?: boolean }
  // Imports one or several outside chats into a project (shared or open task). A failure on one does not stop the others.
  // Reply data: ImportChatsResult.
  | { type: 'import_chats'; projectId: Id; taskId: Id | null; items: ImportChatItem[] }
  // Guided setup and per-account sharing: dry-run planner, exact writer, consent and cross-account chat switch.
  | { type: 'plan_sharing'; targets: SharingPlanTarget[]; chatsCrossAccount?: boolean }
  | { type: 'apply_sharing'; plans: { target: SharingPlanTarget; fingerprint: string }[]; chatsCrossAccount?: boolean; completeSetup?: boolean }
  | { type: 'mark_setup_opened' }
  | { type: 'complete_setup'; skipped?: boolean }
  | { type: 'set_chats_cross_account'; on: boolean };

export type WindowCommand = { id: string } & WindowCommandBody;

/* ---------- start-up ---------- */

// When it listens, the engine prints exactly this as the first line on stdout.
export interface EngineReady {
  type: 'ready';
  port: number;
  token: string;
  protocolVersion: number;
}

// The window connects to ws://127.0.0.1:<port>/?token=<token>&protocol=<PROTOCOL_VERSION>. Without this number there, a
// chat's events have its commands in them.
// The engine listens on 127.0.0.1 only, refuses a wrong or missing token,
// and refuses any Origin header not listed in ORCHESTRATOR_ALLOWED_ORIGINS (comma separated).
// ORCHESTRATOR_DATA_DIR sets where the engine keeps its state;
// default ~/Library/Application Support/Orchestrator.

/* ---------- the tools every chat gets from the app's MCP server ---------- */

export const CHAT_TOOLS = ['list_chats', 'ask', 'ask_many', 'tell', 'interrupt', 'open_chat', 'new_task', 'need_user'] as const;
export type ChatTool = (typeof CHAT_TOOLS)[number];

/* ---------- guided setup and account sharing ---------- */

export type SharingCapability = 'settings' | 'tools' | 'sessions' | 'chatsCrossAccount' | 'handover' | 'otherChats';

export interface AccountSharingChoices {
  settings: boolean; // Settings and rules
  tools: boolean; // Skills, plugins and tools
  sessions: boolean; // Terminal Claude sessions seeing each other (secondary Claude only)
  separate: boolean; // Keep separate (per-account isolation wall)
  handover?: boolean; // Move chats at a limit (applied to app handover rule)
  otherChats?: boolean; // Terminal Claude chats work for each other: the marked rule in the account's own CLAUDE.md (Claude only; absent = leave as is)
}

export interface CapabilityDiskState {
  on: boolean;
  linkedAlready: boolean; // symlink to primary folder not created by Orchestrator
}

// The "My other chats" rule in a Claude account's CLAUDE.md.
export interface OtherChatsRuleState {
  on: boolean; // the app's marked block is in the file
  // own: the account's own file; from_primary: CLAUDE.md is linked to the main folder's and gets the rule from there;
  // user_rule: the file has the user's own "## My other chats" heading; unreadable: left as it is (see message)
  status: 'own' | 'from_primary' | 'user_rule' | 'unreadable';
  file: string; // the file that is written, symlinks followed (with ~ where under home)
  mainFile?: boolean; // secondary only: ~/.claude/CLAUDE.md is there, so "Settings and rules" links this CLAUDE.md to it
  message?: string;
}

export interface AccountSharingState {
  accountId: Id;
  isSecondary: boolean;
  folder: string; // real path (with ~ where under home)
  primaryFolder: string; // ~/.claude or ~/.gemini
  settings: CapabilityDiskState;
  tools: CapabilityDiskState;
  sessions: CapabilityDiskState; // secondary Claude only
  otherChats?: OtherChatsRuleState; // Claude accounts only
  separate: boolean;
  group: string; // 'default' or 'separate:<accountId>'
  decidedAt: IsoTime | null;
  unansweredCapabilities: SharingCapability[]; // newly added capabilities absent from decidedItems
  needsReview: boolean; // discovered on a later rescan after setup completed
  hasPreShare: boolean;
  warning?: string | null; // non-fatal per-account inspection warning (e.g. unreadable folder)
}

// A folder that looks like an account's but is not taken as one, and why.
export interface UnusableAccountFolder {
  provider: 'claude' | 'gemini';
  folder: string; // as shown, e.g. ~/.claude-work
  reason: string;
}

export interface SetupState {
  completedAt: IsoTime | null;
  openedAt: IsoTime | null;
  chatsCrossAccount: boolean; // app-wide "Chats talking across accounts", default true
  accounts: Record<Id, AccountSharingState>;
  unusableFolders?: UnusableAccountFolder[];
}

export type SharingPlanOp =
  | { kind: 'create_dir'; path: string; label: string }
  | { kind: 'set_aside'; from: string; to: string; item: string; capability: 'settings' | 'tools' | 'sessions'; label: string }
  | { kind: 'link'; path: string; target: string; item: string; capability: 'settings' | 'tools' | 'sessions'; label: string }
  | { kind: 'unlink'; path: string; target: string; item: string; capability: 'settings' | 'tools' | 'sessions'; unclaimed: boolean; label: string }
  | { kind: 'write'; path: string; key: string; capability: 'settings' | 'tools' | 'always'; label: string }
  | { kind: 'remove'; path: string; key: string; capability: 'settings' | 'tools'; label: string }
  | { kind: 'restore'; from: string; to: string; item: string; capability: 'settings' | 'tools' | 'sessions'; label: string }
  | { kind: 'sync_settings'; path: string; capability: 'settings' | 'always'; label: string }
  | { kind: 'rule_block'; path: string; on: boolean; capability: 'otherChats'; text: string; label: string };

export interface SharingPlanWarning {
  item: string;
  path: string;
  reason: 'running_sessions' | 'edited_outside' | 'unreadable_manifest' | 'missing_folder' | 'circular_link' | 'own_rule' | 'unreadable_file';
  message: string;
}

export interface SharingPlan {
  accountId: Id | null; // null for queued new accounts not yet created on disk
  accountName: string;
  provider: Provider;
  configDir: string | null; // real path of account folder (or target path for queued new account)
  folder: string; // display path with real folder name
  isNew: boolean;
  choices: AccountSharingChoices;
  fingerprint: string; // disk snapshot hash; apply refuses if disk changed in between
  ops: SharingPlanOp[];
  warnings: SharingPlanWarning[];
  ruleNotes: string[]; // in-app rule changes (handover, keep separate, cross-account chat)
}

export interface SharingPlanTarget {
  accountId?: Id;
  newAccount?: { provider: Provider; name: string };
  choices: AccountSharingChoices;
}

export interface ApplySharingResult {
  ok: boolean;
  stale?: boolean;
  plans: SharingPlan[];
  accounts?: Account[];
  setup?: SetupState;
  error?: string;
}
