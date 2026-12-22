// The engine core: keeps all state, runs the chats through the adapters, carries messages between chats
// and enforces the app's rules. The window talks to it through handleCommand(); the chats through the tool* methods.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LOCAL_CONTEXT_WINDOW,
  LOCAL_CONTEXT_BLOCK_PCT,
  LOCAL_CONTEXT_WARN_PCT,
  LOCAL_MAX_TURN_REFUSALS,
  contextPct,
  permissionRank,
} from '../shared/local.js';
import {
  PROTOCOL_VERSION,
  GIVE_WORK,
  GO_ON,
  CHAT_TOOLS,
  LOOP_MESSAGES,
  USER_LINE,
  accountProblem,
  type Account,
  type AccountLimits,
  type AccountSharingChoices,
  type AppState,
  type ApplySharingResult,
  type Chat,
  type ChatCard,
  type EngineEvent,
  type ExistingChat,
  type TakenOver,
  type CoderJob,
  type FinishResult,
  type ImportChatFailure,
  type ImportChatItem,
  type ImportChatsResult,
  type IsoTime,
  type LocalAccountConfig,
  type MergeCommits, MergeState,
  type Id,
  type ImageRef,
  type LimitWindow,
  type LiveText,
  type Message,
  type MessagePart,
  type ModelLimit,
  type PermissionMode,
  type Project,
  type Provider,
  type RemovedAccount,
  type RuleSet,
  type SetupState,
  type SharingPlan,
  type SharingPlanTarget,
  type Task,
  type TaskLogEntry,
  type UserNeed,
  type UserQuestion,
  type TranscriptItem,
  type WindowCommand,
  type WindowCommandBody,
  type Effort,
} from '../shared/protocol.js';
import { AgentTree } from './agents.js';
import { agentsAtWork, describeTool, span } from '../shared/describe.js';
import { startsOnScreen } from '../shared/screen.js';
import {
  ASK_PROGRESS_MS,
  ASK_WAIT_MS,
  GEMINI_ASK_WAIT_MS,
  INTERRUPT_MS,
  QUIET_CHECK_MS,
  QUIET_MS,
  isSessionLoadError,
  type Adapters,
  type ChatProcess,
  type ChatProcessEvent,
  type ImportedTranscript,
  type LimitsRead,
  type DescribedSession,
  type OpenSession,
  type PromptImage,
} from './adapters/types.js';
import { commandRefusal, refusals, usableCommands } from './commands.js';
import { claudeConfigRoot, findTranscript, hasTranscript, prepareFork, removeStagedFork } from './adapters/claude-common.js';
import { readClaudeSessionCost } from './adapters/claude-history.js';
import {
  executeGeminiCopy,
  fingerprintGeminiSession,
  geminiBrainDir,
  geminiHome,
  inspectSecondaryGemini,
  isSecondaryGemini,
  planGeminiCopy,
  removeGeminiAside,
  removeGeminiCopy,
  restoreGeminiAside,
  setSecondaryGeminiSharing,
  undoGeminiPlan,
} from './adapters/gemini-common.js';
import { logOf } from './adapters/gemini-log.js';
import { EFFORTS, isPidAlive, killTree, listProcesses, nearest, processStart, realPath, slashName, type Process } from './adapters/common.js';
import { appError, factsIn, isAuthError } from '../shared/clean.js';
import { buildHandoverBrief, claudeModelKey, earliestReset, isAccountFull, isModelFull, mapModelAndEffort, modelLimitLabel, pickHandoverAccount } from './handover.js';
import { ImageStore, inspectImage } from './images.js';
import { Screens, type Viewer } from './screens.js';
import { accountKey, normalizeLocalConfig, normalizedAccountKey, parseHiddenAccounts, parseRemovedAccounts, pickNewAccountLook, sameAccount, unusableAccountFolders, type AccountEntry } from './accounts.js';
import { AccountAuth } from './account-auth.js';
import { claudeAccountSlug, geminiAccountSlug, slug } from '../shared/slug.js';
import {
  APP_VERSION,
  accountGroupOf,
  accountsCanMove,
  accountsCanTalk,
  applySharing,
  emptyConsentStore,
  inspectAccountSharing,
  parseSharingConsent,
  planSharing,
  recordAccountConsent,
  recoverPendingSharing,
  serializeSharingConsent,
  sharingBlocked,
  type AccountConsentRecord,
  type PlanSharingAccount,
  type SharingConsentStore,
} from './sharing.js';
import { accountRefusal, emptyRuleSet, mergeRules, type MergedRules } from './rules.js';
import { nameKey, nameProblem, plainName, quoteMarkers } from './letters.js';
import { ONLY_ANSWERS, ORDER_DROPPED, asMaterial, managerAbove, noManager } from './ranks.js';
import { APP_QUIT, ENDED_HERE, INTERRUPTED_HERE, interruptedBy, type TurnCut } from '../shared/cuts.js';
import { onlyAnswers } from '../shared/ranks.js';
import { scopeKey, type BriefSource, type ChatHandoff, type ChatPid, type ForkHandoff, type Store } from './store.js';
import { buildInstructions, ruleLines, rulesNote } from './instructions.js';
import { defaultBranch, findRepos, gitPlace, inTempFolder, listBranches } from './repos.js';
import { annotateExistingChats, buildImportBrief, contextWindowOf, defaultChatName, defaultImportedCard, modelKey, prepareImportTarget, resolveImportedModel } from './import.js';
import { CalledChats } from './called.js';
import { isRunAsk, probably, StartedChats } from './started.js';
import { readTrail } from './trail.js';
import { ChatFinder } from './finder.js';
import { PeerMessages } from './peers.js';
import { OutsideFollower, ranOutside, filterFreshImportEntries, loadFollowCursor, saveFollowCursor } from './outside.js';
import { ShellOutput, runShell, shellLetter, type ShellRun } from './shell.js';
import { abortMerge, mergeChanges, mergeDiff, mergeState, mergeTask, mergedWork, holds, pushTask, type TaskBranch } from './merge.js';
import { Unreadable } from './unreadable.js';
import {
  baseBranchProblem,
  branchNameProblem,
  canReopen,
  copyIntoWorktree,
  copyProblem,
  findCode,
  finishWorktree,
  makeWorktree,
  nestedWorktrees,
  real,
  refreshBase,
  remoteOf,
  repoKey,
  repoProblem,
  runSetup,
  worktreesRoot,
  type FinishOutcome,
  type FinishSpec,
  type SetupRun,
} from './worktrees.js';

export const MCP_SERVER_NAME = 'orchestrator';
const SNAPSHOT_MESSAGES = 500;
const JOBS = 3; // how many of a chat's last jobs other chats see
const JOB_CHARS = 100;
const cut = (line: string) => (line.length > JOB_CHARS ? `${line.slice(0, JOB_CHARS - 1).trimEnd()}…` : line);
const NUDGE_CHATS = 4; // how many chats a nudge names at most
// Words that nearly every job has. Among few chats one of them would be as rare as the subject itself.
const COMMON = new Set(
  ('about after also answer before chat command commands does each error errors every file files find folder found from have into just line list look make message messages more ' +
    'need only output project read report result results return running search short should task tell text than that them then there these they this user using what when where which will with work write your ' +
    // Short ones, which a job may write in capitals to stress them.
    'all and any are but can do for has how if in is it its may no not now of off on one or our out run so the to use was who why yes you').split(' '),
);
const words = (text: string) => new Set((text.match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((w) => w.toLowerCase()).filter((w) => !COMMON.has(w)));
// Of a job, a word of two or three letters counts only in capitals: it is a name then, like MCP or S3.
const withId = (messageId: Id | null) => (messageId ? { messageId } : {});
const cutAs = (cut: TurnCut | null) => (cut ? { cut } : {});
const jobWords = (text: string) => words(text.replace(/(?<![\p{L}\p{N}])[\p{L}\p{N}]{2,3}(?![\p{L}\p{N}])/gu, (w) => (/\p{Lu}/u.test(w) && w === w.toUpperCase() ? w : ' ')));
const GOES_ON_MS = 2_000; // Claude goes on with what an agent brought back within a tenth of a second
const PAST_MESSAGES_MS = 24 * 60 * 60_000; // how far back the messages between two chats outside the app are read
// What the window may still do with a chat that the app only shows (Chat.found).
const FOUND_MAY = new Set<WindowCommand['type']>(['open_screen', 'close_screen', 'resize_screen', 'remove_chat', 'take_over_chat', 'mark_read', 'close_need', 'get_transcript', 'ignore_called', 'stop_shell']);
const foundId = (folder: string): Id => `found-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`; // one per folder
// The folder of a found project that is gone: one of these, or one above.
const folderOfFound = (id: Id, cwds: string[]): string | null => {
  for (const cwd of cwds) for (let dir = realPath(cwd); ; dir = path.dirname(dir)) {
    if (foundId(dir) === id) return dir;
    if (path.dirname(dir) === dir) break;
  }
  return null;
};
const foundWhere = (s: OpenSession): NonNullable<Chat['found']> => (s.headless ? 'command' : s.where);
const LIVE_MS = 100; // how often text that is being written goes to the window, at most
const NEED_CHARS = 300;
// How often the remote is asked whether a task's branch was merged: the timer, and so a project where a chat waits for a
// merge; any other one; and at most after looks that failed.
const MERGE_LOOK = { firstMs: 15_000, waitingMs: 60_000, usualMs: 5 * 60_000 };
const MERGE_LOOK_MAX_MS = 60 * 60_000;
const WARM_MS = 60 * 60_000; // Claude keeps a main chat's cache one hour
// How often a CLI with standalone limit checks (agy usage --json) is asked: every 5 min (well inside the window's
// 15-min "as of" threshold), 5 s after a turn ends (coalescing bursts), with a 15 s timeout so a slow CLI never sticks.
const LIMITS_POLL = { intervalMs: 5 * 60_000, afterTurnMs: 5_000, timeoutMs: 15_000 };

export interface ToolResult {
  text: string;
  isError?: boolean;
  answer?: Id; // the stored message that the text holds (see handed)
}

export class ToolError extends Error {}
class OpenElsewhere extends Error {} // the chat's session is open outside the app: its CLI does not start here

const HELD_SENT = 'Held back while its sender answered an ask, then sent: no answer came.';

interface AskArgs {
  chat: string;
  message: string;
  reason: string;
  summary?: string | null;
}

// One ask between two chats. Its id is also the ticket id.
interface AskRec {
  id: string;
  from: Id;
  to: Id;
  messageId: Id;
  question: boolean; // a circle question: answered by the receiver asking back, or by the end of its turn
  silent: boolean; // carries an answer back into a circle: its result is no new answer and no round trip
  resumes: AskRec[]; // a question that ended the receiver's waiting calls: its asks in them, which the answering call waits on again
  call: { resolve: (r: ToolResult) => void } | null; // the asker's live tool call; null = a ticket
  turn?: number; // the asker's turn which that call belongs to
  timer: NodeJS.Timeout | null;
  done: boolean;
  said?: string[]; // what the receiver replied in turns that ended before it could answer: in front of the answer
  missing?: string[]; // notes on chats that give no sign, whose answers the receiver's reply lacks
  held?: { text: string; messageId: Id }[]; // tells to the asker held back because this ask's answer would carry them
  late?: boolean; // its asker was stopped or crashed: the answer wakes nobody, its next turn reads it
  parked?: boolean; // waits since before a restart in a chat that nobody started since: its asker does not count as waiting
  joined?: boolean; // its call returns several answers at once: until then this one is not in the asker's hands
  was?: Id[]; // the old leads that handed it over: its receiver still knows the first one's name
  answer?: Id; // the message that holds its answer, while the asker has not read it
}

// A message on its way to a chat. The one rule: its stored message is 'queued' until the chat's own model has said or done
// something after it was handed over (tookUp), or the turn it was sent into ended without an error (onTurnEnd). Everything
// else that ends a turn, the chat or the engine puts it in front of the next turn (restore). Twice, rather than never.
interface Delivery {
  text: string;
  from: Id | 'user';
  waiter: AskRec | null; // answered by the turn this delivery starts
  messageId: Id | null; // null: news on an ask that gives no sign (about), worth nothing later
  images?: { refs: ImageRef[]; data: PromptImage[] }; // pasted by the user: kept in the data folder, sent with the text
  byApp?: boolean; // from 'user' but written by the app on the user's behalf (a Start click): not the user's own words
  restored?: boolean; // it outlived a quit, a stop, a crash, a limit or an interrupt: goes in front of the chat's next turn and starts none
  answerTo?: AskRec; // the late answer to this ask of the chat's own
  about?: AskRec[]; // news on these asks of the chat's own: their target gives no sign
  shown?: boolean; // the transcript has it already, from a try before
  shell?: boolean; // what the user's own shell command printed: always restored, its transcript has it already, and it asks for nothing
}

// Asks a chat could not answer when its turn ended: an ask it made in that turn was still open. The turn which that
// answer starts goes on with the job, and the last such turn answers them.
interface Job {
  askers: AskRec[];
  needs: AskRec[]; // the chat's own asks whose answers it still has to read
  active: boolean; // the current turn goes on with it
  turnFor: TurnFor; // of the turn that left it
}

// Whom a turn works for. 'user': the user started it or wrote during it. 'own': it goes on with its own job, woken by
// the answer to one of its tickets or by another chat's tell (a worker's report). 'chat': it answers another chat's ask.
type TurnFor = 'user' | 'own' | 'chat';
const turnFor = (d: Delivery): TurnFor => (d.from === 'user' ? 'user' : d.waiter ? 'chat' : 'own');

// A chat whose own turn has ended while agents of its went on: it has not finished. Until nothing of it works any more,
// its end for the user is kept here.
interface Over {
  since: string;
  unread: boolean;
  news: string | null; // what the notice will say; null: none is due
  timer: NodeJS.Timeout | null; // nothing works now, but the CLI may go on with what an agent brought back
}

// A request of the app itself, on the card of `from`. GIVE_WORK: may this Ask first chat give an Auto chat work? GO_ON: may
// these two go on writing to each other? The other chat's calls then wait on it too: one question for both.
interface PairRequest {
  id: string;
  from: Chat;
  to: Id;
  tool: typeof GIVE_WORK | typeof GO_ON;
  question: string;
  waiting: Set<{ by: Runtime; answer: (said: boolean | 'later' | 'closed') => void }>; // calls that wait for the answer
  askers: Map<Runtime, Chat>; // who hears the answer: in such a call, else as a message
}

// Work that waited at a limit and goes on by itself. `to`: on which account; null when that failed.
interface GoesOn {
  chat: Chat;
  what: string;
  model: string | null;
  to: Promise<Account | null>;
}

// A turn cut by an account or model limit while automatic handover picks and switches to another account.
interface HeldTurn {
  resetsAt: string | null;
  model: string | null; // non-null when only this model hit its limit, not the whole account
  cut: boolean; // true = model already did work before hitting the limit; false = rejected before work
  given: Id[] | null;
  turnWaiters: AskRec[];
  questions: AskRec[];
  during: { rec: AskRec; d: Delivery }[];
  sentNow: Delivery[];
  activeJobs: Job[];
  turnFor: TurnFor;
  fromAccountName: string;
  failed?: string; // why it did not move
}

interface Runtime {
  token: string;
  oldToken: string | null; // of the process before the last stop: it may still call tools while it ends
  refusedCommands: ReadonlyMap<string, string>; // the CLI's own names for commands the app refuses
  proc: ChatProcess | null;
  starting: boolean;
  startGen: number; // a stop or shutdown bumps it, so a start still in flight is not used
  startPromise: Promise<ChatProcess | null> | null;
  needsPermission: boolean; // shown until the user answers, whatever the chat waits on
  permissionRequests: Set<string>; // open requests; the chat needs permission until the last is answered
  pairs: Map<string, PairRequest>; // of those, the app's own
  userQuestions: Map<string, UserQuestion[]>; // questions to the user (AskUserQuestion) not answered yet, oldest first
  edited: string[]; // files its edit tools touched since its last turn_end: where the task's code is
  // Its account or model hit its limit. `until`: when it resets, or when the next try may go out if the CLI does not say. `cut`: in the
  // middle of a turn. `model`: non-null when only one model hit its limit.
  // `missed`: its time passed while the app was closed.
  limit: { resetsAt: string | null; until: number; cut: boolean; model: string | null; missed: boolean; timer: NodeJS.Timeout } | null;
  limitTold: boolean; // the user knows of a limit that the app cannot say the end of: the tries that hit it again are no news
  limitNamed: number | null; // when its last limit resets, if the CLI or a reading said so
  tryAt: number; // the app let it go on by itself after a limit: not again before this. 0 once it works, or the user writes
  startAt: number; // the same, but work does not clear it: a chat that does a little and is cut again must not go round either
  startEarly: boolean; // its last start by the app came before startAt, as a named reset had passed: the next one does not
  refusedAt: Map<Id, number>; // when an account last hit its limit under this chat
  goingOn: boolean; // a move that then starts what waits in it is under way
  lazyMove: Promise<boolean> | null; // the move off a full account that is under way
  cutWaits: boolean; // the app told it to go on with a turn that a limit cut, and it has not yet
  // Stashed on account_limit until turn_end when automatic handover will take over the cut turn.
  hitLimit: { resetsAt: string | null; model: string | null; cut: boolean; given: Id[] | null } | null;
  heldHandover: HeldTurn | null; // waiters & unread messages held while an async cut-turn handover runs
  afterMove: (() => void)[]; // messages that wait for the end of a move (moveEnds)
  moveAfterMerge: boolean; // a coder hit a limit while its task was being merged; move once the merge ends
  triedAccounts: Set<Id>; // accounts that rejected this chat since its last successful work or user send
  unsubscribe: (() => void) | null;
  inTurn: boolean;
  turnFor: TurnFor;
  userSpokeLast: boolean; // the last message this turn read is the user's own: new_task may start tasks at once
  commandTurn: boolean; // the turn runs a slash command: its output is no news for a Mac notification
  lastStep: { name: string; ok: boolean | null; refused: boolean } | null; // the turn's last tool call, for an empty answer
  toolNames: Map<string, string>; // callId -> tool name, this turn
  turnWaiters: AskRec[];
  queue: Delivery[];
  outgoing: AskRec[]; // this chat's asks that are not answered yet
  left: AskRec[]; // those it left at a stop or a crash (late)
  questions: AskRec[]; // circle questions to this chat that are not answered yet
  opened: AskRec[]; // its own asks made in this turn
  resumes: AskRec[]; // of the last question it got in a turn: a call that was on its way then ends too, and belongs there
  arriving: Promise<unknown>; // its last tool call still being checked: calls of one step go out in their order
  jobs: Job[]; // what it still owes other chats after a turn that ended too early
  during: { rec: AskRec; d: Delivery }[]; // asks it read in the middle of this turn: answered with tell, else its next turn
  sentNow: Delivery[]; // what was given to the CLI during this turn
  toldBy: Map<Id, 'owed' | 'waits'>; // the tells its turns got, until their tellers have a reply; 'waits': a turn that got it did nothing with it, and the teller knows
  given: Id[] | null; // what this turn's prompt and the results of its calls carried; null once the model went on with it
  failed: Set<Id | null>; // messages put back by a turn that ended in an error: they start no other turn before the user writes
  shown: Set<Id>; // messages given to a turn that did nothing with them: the transcript has them already
  telling: string | null; // the rules its running turn got, told once the turn took up what it was given
  sendingBrief: boolean; // the running turn carried a pending handover brief, cleared once the model takes it up
  turn: number; // counts its turns
  cut: number; // the last of them that did not end by itself: a stop, a crash, an interrupt, a limit or an error ended it
  restart: boolean; // the user changed a setting its CLI takes only when it starts
  pendingStart: { model: string | null; effort: Effort | null; fromTool: boolean } | null; // desired model/effort until a probe settles
  lowering: Promise<void>; // the rules' changes to its effort, one after another
  stopping: boolean; // set by a stop or the shutdown until the chat starts again
  interrupting: boolean; // between the interrupt tool and the end of the turn
  turnEnded: (() => void) | null; // what an interrupt waits for
  killed: Promise<unknown>; // the end of its last process: the next one starts after that
  calls: Map<string, NonNullable<Chat['step']>>; // the turn's own tool calls still running (not its subagents')
  agents: AgentTree; // the agents its CLI runs, as `chat.agents` shows them
  over: Over | null;
  aside: boolean; // a CLI without a screen went on by itself: no turn of the engine's
  lastSign: number; // when its CLI last sent anything, or it last waited for someone else
  quietTold: Set<Id>; // who knows of this quiet period: chats that wait on it, or 'user'
  turnRefusals: number; // refused permission prompts in the current turn (local accounts stop after 3)
  refusalStopped: boolean; // current turn was stopped after hitting the refusal cap
  contextWarned75: boolean; // 75% local context warning already posted for the current session
  nudged: { turn: number; knew: Map<Id, string> }; // its last nudge: in which turn, and what it has been told of which chat
  live: Map<LiveText['kind'], { text: string | (() => string); sent: string; timer: NodeJS.Timeout | null }>; // being written now
}

export interface EngineOptions {
  store: Store;
  adapters: Partial<Adapters>;
  accounts: AccountEntry[];
  askWaitMs?: number;
  geminiAskWaitMs?: number; // a Gemini chat's ask gets its ticket after the shorter of the two (agy's 3-minute tool limit)
  // How often a Claude chat's waiting ask reports progress to its CLI, which ends a call silent for 5 minutes.
  askProgressMs?: number;
  quietMs?: number; // a chat in a turn without a sign for this long counts as quiet
  quietCheckMs?: number; // how often that is checked
  interruptMs?: number; // how long an interrupted turn may take to end before its CLI is killed
  limitRetryMs?: number; // how often a chat at a limit without a reset time may try again
  loopMessages?: number; // after how many messages between two chats the user is asked
  stopTimeoutMs?: number; // how long shutdown waits for each chat's stop()
  now?: () => number;
  log?: (line: string) => void;
  worktreesDir?: string; // where task worktrees go; default ORCHESTRATOR_WORKTREES_DIR or ~/.orchestrator/worktrees
  home?: string; // where repositories are looked for; default the user's home folder
  imagesDir?: string; // where transcript images are kept as files; without it no image is kept or sent
  saveAccount?: (entry: AccountEntry) => void; // keeps a renamed account (accounts.json)
  addAccountEntry?: (entry: AccountEntry) => void; // writes a newly added account to accounts.json
  removeAccountEntry?: (entry: Pick<AccountEntry, 'provider' | 'configDir'>) => void; // removes an account from accounts.json
  // Looks for accounts again (Setup's Rescan): accounts.json with the CLIs and folders found since added.
  rescanAccounts?: (hiddenKeys: ReadonlySet<string>) => AccountEntry[];
  authTimeoutMs?: number; // how long a CLI sign-in waits before cancelling (default 5 min)
  accountsFile?: string | null; // shown in Setup
  // How often chats open elsewhere are checked again, so one opened or closed outside the app is noticed (default 2 s).
  openElsewhereCheckMs?: number;
  processes?: () => Promise<Process[]>; // every process on this Mac: where chats that are open outside are looked for
  // How often watched outside session files are stat-polled alongside fs.watch (default 1 s).
  followPollMs?: number;
  mergeLook?: typeof MERGE_LOOK;
  limitsPoll?: Partial<typeof LIMITS_POLL>;
}

// Tools that change files: a path in their input says where a chat works on the code.
const EDIT_TOOL = /^(Edit|Write|MultiEdit|NotebookEdit)$|edit|write|replace|create_file|patch/i;

// agy's default for what a tool call may return is 10 KB (its "tool-output-max-bytes"); what is longer may be cut. Joined
// answers stay below it.
const GEMINI_RESULT_BYTES = 9_000;

export const STOPPED_YOU = 'The user stopped you: nothing you call is carried out any more.';

const newToken = (): string => randomBytes(24).toString('hex');
const sameToken = (mine: string, given: string): boolean => {
  const [a, b] = [Buffer.from(mine), Buffer.from(given)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const PAIR = 'pair-'; // how the ids of the app's own requests start
const PAIR_GO_ON = `${PAIR}go-on-`; // of those, the GO_ON ones
// Of such a request that went away without an answer, which its chat may have been promised: for its next turn.
const closedText = (why: string, requestId: string, question: string): string =>
  `${why} before the user answered: "${question}" Nothing was sent${
    requestId.startsWith(PAIR_GO_ON) ? '. If you still need it, send it again.' : ', and the request is closed. If you still need it, ask or tell that chat again: the user is asked again.'
  }`;
// In place of the rules a chat was told last: its instructions or its context may hold others than the app has written down. Its
// next turn then hears the ones of now, also that there are none. No rules text is just a space.
const RULES_UNSURE = ' ';
const pairKey = (a: Id, b: Id): string => [a, b].sort().join('|');

const isAbove = (a: Effort, b: Effort): boolean => EFFORTS.indexOf(a) > EFFORTS.indexOf(b);
// This level on this model, or the nearest one below it that the model offers; its lowest when it offers none below. Null:
// the model has no levels, or they are not known (agy takes a model by a name with the level in it).
function effortUpTo(level: Effort, account: Account, model: string): Effort | null {
  const offered = account.models.find((m) => m.id === model)?.efforts ?? (account.provider === 'claude' ? EFFORTS : []);
  return nearest(level, offered) ?? offered[0] ?? null;
}

const short = (id: string): string => id.slice(0, 8);
const LOOK_COLORS: Account['look']['color'][] = ['blue', 'orange', 'green', 'teal', 'purple', 'gray'];
const LOOK_ICONS: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'diamond', 'circle', 'server'];

export class Engine {
  private readonly store: Store;
  private readonly adapters: Partial<Adapters>;
  private readonly askWaitMs: number;
  private readonly geminiAskWaitMs: number;
  readonly askProgressMs: number;
  private readonly stopTimeoutMs: number;
  private readonly quietMs: number;
  private readonly quietCheckMs: number;
  private readonly interruptMs: number;
  private readonly limitRetryMs: number;
  private readonly quietTimer: NodeJS.Timeout;
  private quietChecked: number;
  private closing = false;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private mcpBase = '';

  private readonly accounts = new Map<Id, Account>();
  private readonly limits = new Map<Id, AccountLimits>();
  private readonly limitsPoll: typeof LIMITS_POLL;
  private readonly limitReads = new Map<Id, { run: Promise<void>; stop: AbortController; gen: number }>(); // one standalone readLimits in flight per account
  private readonly limitGen = new Map<Id, number>(); // bumped on sign-out/remove so stale readings never write back
  private readonly activeProbes = new Map<Id, { run: Promise<void>; stop: AbortController }>(); // non-forced probes aborted before sign-out
  private readonly probeRuns = new Map<Id, Promise<void>>(); // every in-flight probe (including forced), awaited before starting with no models
  private readonly limitTimers = new Map<Id, { timer: NodeJS.Timeout; kind: 'poll' | 'turn' }>();
  private readonly atStart = new Set<Id>(); // accounts not probed since the app started: room they have then may be hours old
  private readonly cutChats: Set<Id>; // chats held at a limit in the middle of a turn, kept for the next start
  private readonly limitRerun = new Set<Id>(); // a turn ended while a read was in flight
  private readonly limitsUnsupported = new Set<Id>(); // CLI cannot report limits at all; cleared on rescan
  private readonly projects = new Map<Id, Project>();
  private readonly tasks = new Map<Id, Task>();
  private readonly chats = new Map<Id, Chat>(); // the chats in the app; a removed one is only in `removed`
  // Taken out by the user: kept for their names, and to bring back. Without removedAt, a chat is out with its project, or
  // it is a found one that left the map (leftAt).
  private readonly removed = new Map<Id, Chat>();
  private readonly insteadOf = new Map<Id, Id>(); // an answer that a wall dropped, and the letter in its place
  private readonly removedProjects = new Map<Id, Project>();
  private readonly removedTasks = new Map<Id, Task>(); // the tasks of removed projects
  private readonly rules = new Map<string, RuleSet>();
  private readonly runtimes = new Map<Id, Runtime>();
  private readonly worktreesDir: string;
  private readonly home: string;
  private readonly images: ImageStore | null;
  private readonly worktreeQueues = new Map<Id, Promise<unknown>>(); // worktrees are made one at a time per project: free names stay free
  private readonly quitting = new AbortController(); // ends the git commands of tasks when the app closes
  // A task's setup command, until every process it started is gone. Its chats start once the shell ends (`done`).
  private readonly setups = new Map<Id, Pick<SetupRun, 'end'> & { done: Promise<void>; command: string }>();
  // The user's shell commands, by chat, until every process they started is gone and the chat's record has the output.
  private readonly shells = new Map<Id, { run: ShellRun; done: Promise<void> }>();
  private readonly starting = new Set<Id>(); // suggested tasks whose worktree is being made
  private readonly checking = new Set<Id>(); // tasks Finish or Reopen looks at: their chats go on meanwhile
  private readonly finishing = new Set<Id>(); // tasks Finish is closing: nothing starts in them meanwhile
  private readonly moving = new Set<Id>(); // chats moving to another account right now
  // Tasks whose branch is being merged or pushed now. Meanwhile a merge holds back the coder's next turn.
  private readonly landing = new Map<Id, { what: 'merge' | 'push'; stop: AbortController; done: Promise<void> }>();
  private readonly codeChecks = new Map<Id, Promise<void>>(); // one code-branch check at a time per task
  private readonly making = new Set<Id>(); // projects where git makes a worktree now
  private readonly mergeLook: typeof MERGE_LOOK;
  private readonly mergeTimers: NodeJS.Timeout[];
  private readonly looks = new Map<string, { at: number; fails: number }>(); // the last one per project and base branch
  private readonly repoKeys = new Map<string, string>(); // repoKey, by path
  private looking: { stop: AbortController; done: Promise<void> } | null = null; // one at a time, in all projects
  private readonly knownNested = new Map<Id, string[]>(); // worktrees under a task's worktree at its last check
  private readonly saveAccount: (entry: AccountEntry) => void;
  private readonly addAccountFile: (entry: AccountEntry) => void;
  private readonly removeAccountFile: (entry: Pick<AccountEntry, 'provider' | 'configDir'>) => void;
  private readonly rescan: ((hiddenKeys: ReadonlySet<string>) => AccountEntry[]) | null;
  private readonly hiddenAccounts: Set<string>;
  private readonly removedAccounts = new Map<Id, RemovedAccount>();
  private readonly probeGen = new Map<Id, number>(); // per-account probe counter: older probes are dropped
  private readonly accountsFile: string | null;
  readonly screens = new Screens();
  readonly auth: AccountAuth;
  readonly outside: OutsideFollower;
  private readonly unreadable: Unreadable;
  private readonly called: CalledChats;
  private readonly started: StartedChats;
  private readonly peers: PeerMessages;
  private readonly finder: ChatFinder;
  private readonly stoppedOutside = new Set<Id>(); // chats the user had stopped here before they were opened outside
  private readonly ending = new Map<Id, number>(); // how many CLIs of a chat are on their way out
  private ownScreen: Record<Provider, boolean>;
  private loopBrake: boolean;
  private showOpenChats: boolean;
  private readonly contextWindows: Record<string, number>; // by modelKey: the size of its context, as a chat of the app reported last
  private readonly loopMessages: number;
  // Per-local-account concurrency gate: active chat ids and FIFO queue of waiting chat ids.
  private readonly localActive = new Map<Id, Set<Id>>();
  private readonly localQueue = new Map<Id, Id[]>();
  // What two chats sent each other since the user's last word to either, or their last "go on"; no: the user said no. By
  // pairKey. Only in memory: a quit stops every chat, and after it none goes on before the user writes.
  private readonly loops = new Map<string, { sent: number; no: boolean }>();
  private chatsCrossAccount = true;
  private setupCompletedAt: IsoTime | null = null;
  private setupOpenedAt: IsoTime | null = null;
  private sharingConsent: SharingConsentStore = emptyConsentStore();

  constructor(options: EngineOptions) {
    this.store = options.store;
    this.adapters = options.adapters;
    this.askWaitMs = options.askWaitMs ?? ASK_WAIT_MS;
    this.geminiAskWaitMs = Math.min(this.askWaitMs, options.geminiAskWaitMs ?? GEMINI_ASK_WAIT_MS);
    this.askProgressMs = options.askProgressMs ?? ASK_PROGRESS_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    this.worktreesDir = options.worktreesDir ?? worktreesRoot();
    this.home = options.home ?? os.homedir();
    this.images = options.imagesDir ? new ImageStore(options.imagesDir) : null;
    this.saveAccount = options.saveAccount ?? (() => {});
    this.addAccountFile = options.addAccountEntry ?? (() => {});
    this.removeAccountFile = options.removeAccountEntry ?? (() => {});
    this.rescan = options.rescanAccounts ?? null;
    this.hiddenAccounts = parseHiddenAccounts(this.store.setting('hiddenAccounts'));
    for (const r of parseRemovedAccounts(this.store.setting('removedAccounts'))) this.removedAccounts.set(r.id, r);
    this.accountsFile = options.accountsFile ?? null;
    this.auth = new AccountAuth(
      {
        home: this.home,
        quittingSignal: this.quitting.signal,
        closing: () => this.closing,
        iso: () => this.iso(),
        getAccount: (id) => this.accounts.get(id),
        allAccounts: () => [...this.accounts.values()],
        removedAccounts: () => [...this.removedAccounts.values()],
        adapterOf: (p) => this.adapters[p],
        probeAccount: (a, opts) => this.probeAccount(a, opts),
        bumpProbeGen: (id) => {
          this.probeGen.set(id, (this.probeGen.get(id) ?? 0) + 1);
        },
        runningChatsFor: (id) =>
          [...this.chats.values()].filter((c) => {
            if (c.accountId !== id) return false;
            const r = this.runtimes.get(c.id);
            if (c.openElsewhere && !r?.proc && !r?.starting) return false;
            return ['starting', 'working', 'needs_permission', 'waiting_for_chat'].includes(c.state) || !!r?.proc || !!r?.starting;
          }),
        liveChatsFor: (id) =>
          [...this.chats.values()].filter((c) => c.accountId === id && !c.found && (!c.taskId || this.tasks.get(c.taskId)?.status !== 'done')),
        stopChat: (chat, why) => this.stopChat(chat, why),
        abortAccountWork: (id) => this.abortAccountWork(id),
        clearAccountLimits: (id) => this.clearAccountLimitsState(id),
        onSignedIn: (a) => this.dropStaleIdleProcesses(a.id),
        addManagedAccount: (entry) => this.registerManagedAccount(entry),
        restoreManagedAccount: (removed, overrides) => {
          const entry: AccountEntry = {
            name: overrides?.name ?? removed.name,
            provider: removed.provider,
            configDir: removed.configDir,
            look: removed.look,
            ...((overrides?.local ?? removed.local) ? { local: overrides?.local ?? removed.local! } : {}),
          };
          this.removedAccounts.delete(removed.id);
          this.hiddenAccounts.delete(normalizedAccountKey(removed, this.home));
          this.saveRemovedAccounts();
          this.addAccountFile(entry);
          const account = this.addAccount(entry, removed.id) ?? this.accounts.get(removed.id)!;
          this.emit({ type: 'account', account });
          return account;
        },
        removeManagedAccount: (account) => {
          this.probeGen.set(account.id, (this.probeGen.get(account.id) ?? 0) + 1);
          void this.abortAccountWork(account.id);
          this.localActive.delete(account.id);
          this.localQueue.delete(account.id);
          this.accounts.delete(account.id);
          this.removeAccountFile({ provider: account.provider, configDir: account.configDir });
          const removed: RemovedAccount = {
            id: account.id,
            name: account.name,
            provider: account.provider,
            configDir: account.configDir,
            look: account.look,
            ...(account.local ? { local: account.local } : {}),
            removedAt: this.iso(),
          };
          this.removedAccounts.set(removed.id, removed);
          this.hiddenAccounts.add(normalizedAccountKey(account, this.home));
          this.saveRemovedAccounts();
          this.emit({ type: 'account_removed', accountId: account.id, account: removed });
        },
        emit: (event) => this.emit(event),
        log: (line) => this.log(line),
      },
      { authTimeoutMs: options.authTimeoutMs },
    );
    this.ownScreen = { claude: this.store.setting('claudeScreen') !== 'off', gemini: this.store.setting('geminiScreen') !== 'off', local: false };
    this.loopBrake = this.store.setting('loopBrake') !== 'off';
    this.showOpenChats = this.store.setting('showOpenChats') !== 'off';
    this.contextWindows = JSON.parse(this.store.setting('contextWindows') ?? '{}') as Record<string, number>;
    this.chatsCrossAccount = this.store.setting('chatsCrossAccount') !== 'false';
    this.setupCompletedAt = this.store.setting('setupCompletedAt') ?? null;
    this.setupOpenedAt = this.store.setting('setupOpenedAt') ?? null;
    this.sharingConsent = parseSharingConsent(this.store.setting('sharingConsent'));
    this.loopMessages = options.loopMessages ?? LOOP_MESSAGES;
    this.quietMs = options.quietMs ?? QUIET_MS;
    this.quietCheckMs = options.quietCheckMs ?? QUIET_CHECK_MS;
    this.limitRetryMs = options.limitRetryMs ?? 5 * 60_000;
    this.cutChats = new Set(JSON.parse(this.store.setting('limitCuts') ?? '[]') as Id[]);
    this.interruptMs = options.interruptMs ?? INTERRUPT_MS;
    this.started = new StartedChats({
      store: this.store,
      chat: (id) => this.chats.get(id),
      chatWith: (accountId, sessionId) => this.chatWith(accountId, sessionId),
      ownChat: (pid) => [...this.runtimes].find(([, r]) => r.proc?.pid === pid)?.[0],
      canTalk: (a, b) => this.canChatsTalk(a, b),
      saveMessage: (m) => void this.saveMessage(m),
    });
    this.called = new CalledChats(
      {
        started: this.started,
        show: (by, account, sessionId, listed, doubt) => this.showCalled(by, account, sessionId, listed, doubt),
        now: () => this.now(),
        closing: () => this.closing,
        store: this.store,
        chats: () => [...this.chats.values()],
        accounts: () => [...this.accounts.values()].filter((a) => a.provider !== 'local'),
        adapterOf: (a) => this.adapters[a.provider],
        listExisting: (id) => this.listExistingChats(id),
        canTalk: (a, b) => this.canChatsTalk(a, b),
        saveChat: (chat) => this.saveChat(chat),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs,
    );
    this.peers = new PeerMessages({
      home: this.home,
      closing: () => this.closing,
      store: this.store,
      chats: () => [...this.chats.values()],
      accounts: () => [...this.accounts.values()],
      saveMessage: (m) => this.saveMessage(m),
      offer: (chat, sessionId) => this.called.offer(chat, sessionId),
      log: (line) => this.log(line),
    });
    this.unreadable = new Unreadable({
      store: this.store,
      cli: (chat) => {
        const { provider, cliVersion } = this.accountOf(chat);
        return { provider, version: cliVersion };
      },
      who: (chat) => this.who(chat.id, chat),
      note: (chat, text) => this.transcript(chat.id, { type: 'note', text }),
      notify: (chat, title, body) => this.notify(chat, title, body),
      log: (line) => this.log(line),
    });
    this.outside = new OutsideFollower(
      {
        now: () => this.now(),
        closing: () => this.closing,
        store: this.store,
        getChat: (id) => this.chats.get(id),
        allChats: () => [...this.chats.values()],
        isDoneTask: (taskId) => !!taskId && this.tasks.get(taskId)?.status === 'done',
        getAccount: (id) => this.accounts.get(id),
        getAdapter: (p) => this.adapters[p],
        ownCli: (id) => this.ownCli(id),
        endOwnCli: (chat) => {
          const r = this.runtime(chat.id);
          const proc = r.proc!;
          this.letGo(chat, r);
          r.killed = Promise.all([r.killed, this.end(chat.id, proc)]);
          this.saveChat(chat);
        },
        locked: (chat) => {
          if (chat.state === 'stopped') this.stoppedOutside.add(chat.id);
          this.clearLimit(chat, this.runtime(chat.id));
          this.unreadable.ended(chat); // of a run before this one
          if (chat.found) chat.closedAt = null;
        },
        freed: (chat) => {
          this.unreadable.ended(chat);
          this.freed(chat);
        },
        unreadable: (chat, lines) => this.unreadable.got(chat, lines, 'outside'),
        wrote: (chat, entries, model) => {
          const other = !!chat.found && !!model && this.setFoundModel(chat, model);
          const between = !chat.openElsewhere && entries.length > 0; // it ran outside while nobody looked
          if (between) ranOutside(chat, this.store.lastSeq(chat.id) - entries.length + 1, this.store.lastSeq(chat.id));
          if (this.windowFromOthers(chat) || other || between) this.saveChat(chat);
          this.called.seen(chat, entries);
          this.peers.seen(chat, entries);
        },
        saveChat: (chat) => this.saveChat(chat),
        emitChat: (chat) => this.emit({ type: 'chat', chat: { ...chat } }),
        appendTranscriptAt: (chatId, at, item) => this.transcriptAt(chatId, at, item),
        markCompacted: (chatId) => {
          const chat = this.chats.get(chatId);
          if (chat) this.setTold(chat, RULES_UNSURE);
        },
        log: (line) => this.log(line),
      },
      {
        followPollMs: options.followPollMs,
        openElsewhereCheckMs: options.openElsewhereCheckMs,
        quietMs: this.quietMs,
      },
    );
    this.finder = new ChatFinder(
      {
        home: this.home,
        now: () => this.now(),
        closing: () => this.closing,
        on: () => this.showOpenChats,
        busy: () => [...this.chats.values()].some((c) => c.state === 'working' && this.accounts.get(c.accountId)?.provider !== 'local'),
        started: this.started,
        chatWith: (accountId, sessionId) => this.chatWith(accountId, sessionId),
        processes: options.processes ?? listProcesses,
        accounts: () => [...this.accounts.values()].filter((a) => a.provider !== 'local'),
        adapterOf: (a) => this.adapters[a.provider],
        foundChats: () => [...this.chats.values()].filter((c) => c.found),
        leftChats: () => this.leftChats(),
        holds: (_, sessionId) => this.sessionTaken(sessionId),
        goneWorktree: (cwd) => this.goneWorktree(cwd),
        removedProjectAt: (folder) => this.removedProjectAt(folder),
        show: async (session, chat, place) => (typeof place !== 'string' && this.called.ignored(session.sessionId) ? null : this.showFound(session, chat, place)),
        shown: (chat, session) => {
          const where = foundWhere(session);
          if (chat.found !== where || chat.closedAt) {
            chat.found = where;
            if (chat.closedAt) chat.closedAt = this.iso(); // it may be closed again before the follower sees it open
            this.saveChat(chat);
          }
          return this.nameFound(chat, session);
        },
        leave: (chats) => this.leaveMap(chats),
        closed: (chat) => {
          chat.closedAt = this.iso();
          this.saveChat(chat);
        },
        drop: (chat) => {
          // A message to or from anything but another found chat is in no file of a CLI.
          if (this.store.wroteWith(chat.id).some((id) => !(this.chats.get(id) ?? this.removed.get(id))?.found)) return false;
          this.removed.delete(chat.id);
          this.store.deleteChat(chat.id);
          return true;
        },
        pastMessages: (chat) => this.pastMessages(chat),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs,
    );
    this.quietChecked = this.now();
    this.quietTimer = setInterval(() => this.checkQuiet(), this.quietCheckMs);
    this.quietTimer.unref();
    this.mergeLook = options.mergeLook ?? MERGE_LOOK;
    this.limitsPoll = { ...LIMITS_POLL, ...options.limitsPoll };
    this.mergeTimers = [setTimeout(() => this.lookForMerges(), this.mergeLook.firstMs), setInterval(() => this.lookForMerges(), this.mergeLook.waitingMs)];
    for (const t of this.mergeTimers) t.unref();

    for (const entry of options.accounts) {
      const wasRemoved = [...this.removedAccounts.values()].find((r) => sameAccount(r, entry, this.home));
      if (wasRemoved) {
        this.removedAccounts.delete(wasRemoved.id);
        this.hiddenAccounts.delete(normalizedAccountKey(wasRemoved, this.home));
        this.saveRemovedAccounts();
      }
      this.addAccount(entry, wasRemoved?.id);
    }
    for (const id of this.accounts.keys()) this.atStart.add(id);
    for (const acc of this.accounts.values()) {
      try {
        if (recoverPendingSharing(acc, this.home)) {
          this.log(`recovered pending sharing for ${acc.id} (${acc.provider})`);
        }
      } catch (err) {
        this.log(`sharing recovery failed for ${acc.id} (${acc.provider}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const p of this.store.listProjects()) (p.removedAt ? this.removedProjects : this.projects).set(p.id, p);
    for (const t of this.store.listTasks()) {
      // Tasks stored before worktrees existed lack these fields.
      const project = this.projects.get(t.projectId);
      (this.removedProjects.has(t.projectId) ? this.removedTasks : this.tasks).set(t.id, { ...t, baseBranch: t.baseBranch ?? project?.baseBranch ?? 'main', codeWorktreePath: t.codeWorktreePath ?? null, log: t.log ?? [] });
    }
    for (const r of this.store.listRules()) this.rules.set(scopeKey(r.scope), { ...r, mayPublish: r.mayPublish ?? null, localFirst: r.localFirst ?? null, handover: r.handover ?? null }); // stored before these fields
    for (const l of this.store.listLimits()) if (this.accounts.has(l.accountId) && l.reported !== false) this.limits.set(l.accountId, l);
    // After a restart no chat process runs: every chat is loaded as it was left, and nothing is started.
    const stored = this.store.listChats();
    const used = stored.some((c) => c.found) ? this.store.usedChats() : null;
    for (const chat of stored) {
      chat.removedAt ??= null; // chats stored before Remove lack it
      if (chat.found) this.sinceOlderVersion(chat, used!.has(chat.id));
      if (chat.removedAt || chat.leftAt || this.removedProjects.has(chat.projectId)) {
        chat.stopping = false; // its project may come back, with its chats stopped (returnProject)
        chat.stoppedAt ??= new Date(this.now()).toISOString();
        chat.shell = null;
        this.removed.set(chat.id, chat);
        continue;
      }
      // A chat that ended its turn on a ticket waits between turns: nothing of it was cut.
      // So does one whose own request to the user was still open: it reads that the request is closed, and asks again if it must.
      for (const { requestId, question, askers = [] } of chat.openRequests ?? []) {
        const at = new Date(this.now()).toISOString();
        for (const to of this.onlyAnswers(chat) ? askers : [chat.id, ...askers]) {
          this.store.putMessage({ id: randomUUID(), from: 'app', to, kind: 'note', text: closedText('The app closed', requestId, question), replyTo: null, status: 'queued', reason: null, at });
        }
      }
      chat.openRequests = [];
      const between = ['waiting_for_chat', 'needs_permission'].includes(chat.state) && this.store.lastTranscriptItem(chat.id)?.type === 'turn_end';
      if (chat.openElsewhere) {
        // An outside chat kept running when this app quit; the follower catches up its live state next.
        chat.state = 'idle';
      } else if (between) {
        chat.state = chat.unread ? 'finished_unread' : 'idle';
      } else if (['working', 'needs_permission', 'waiting_for_chat', 'asked_you'].includes(chat.state)) {
        // Its turn was cut when the app quit: say so where the user looks.
        this.store.appendTranscript(chat.id, new Date(this.now()).toISOString(), { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut: 'quit' });
        this.store.appendTranscript(chat.id, new Date(this.now()).toISOString(), {
          type: 'note',
          text: APP_QUIT,
        });
        chat.state = 'finished_unread';
        chat.unread = true;
        this.log(`${this.who(chat.id, chat)} was cut off in its turn when the app or its engine ended`);
      } else if ((chat.state === 'account_limit' && !chat.limitResetsAt) || chat.state === 'starting') {
        // Without a reset time the next turn finds out again. A start had no turn yet.
        chat.state = 'idle';
      }
      chat.waitingFor = null;
      if (chat.state !== 'account_limit') {
        chat.limitResetsAt = null;
        chat.limitModel = null;
      }
      chat.step = null;
      delete chat.agents;
      chat.quietSince = null;
      chat.stopping = false;
      chat.runs = chat.screenWaits = null;
      // Stopped before the time was kept: what the user says from now on is after it.
      if (chat.state === 'stopped') chat.stoppedAt ??= new Date(this.now()).toISOString();
      // Chats stored before the full-size view lack these.
      chat.commands ??= [];
      chat.imageInput ??= this.accounts.get(chat.accountId)?.provider === 'claude' ? true : null;
      this.store.putChat(chat);
      this.chats.set(chat.id, chat);
      // The engine was killed while a command ran: what it printed is lost.
      if (chat.shell) this.shellEnded(chat, { exitCode: null, ended: 'The app closed', text: '' });
      if (chat.limitResetsAt) this.holdAtLimit(chat, chat.limitResetsAt, this.cutChats.has(chat.id), chat.limitModel ?? null, { missed: Date.parse(chat.limitResetsAt) <= this.now() });
    }
    this.freeTeams(this.chats.values());
    for (const m of this.store.messagesWithStatus(['queued'])) {
      if ((m.kind === 'ask' || m.kind === 'tell') && this.onlyAnswers(this.chats.get(m.from) ?? this.removed.get(m.from))) this.store.putMessage({ ...m, status: 'failed', statusReason: ORDER_DROPPED });
    }
    for (const left of this.store.listProcesses()) {
      const r = this.runtime(left.chatId);
      r.killed = Promise.all([r.killed, this.whileEnding(left.chatId, this.endLeftover(left))]);
    }
    // What was on its way when the engine stopped. A restart spends no tokens, so nothing is started now: what no chat
    // has read goes in front of its next turn. A delivered ask whose answer never came was cut with its target's turn: it
    // failed, and the asker reads a note on its next turn instead of being woken.
    const note = (m: Message, text: string) =>
      this.store.putMessage({ id: randomUUID(), from: 'app', to: m.from, kind: 'note', text, replyTo: m.id, status: 'queued', reason: null, at: new Date(this.now()).toISOString() });
    for (const chat of [...this.chats.values(), ...this.removed.values()]) {
      this.undoPendingGeminiPlan(chat.id);
    }
    for (const chat of this.chats.values()) {
      this.settleFork(chat);
      const queue = this.waiting(chat.id);
      if (queue.length) this.runtime(chat.id).queue = queue;
      for (const d of queue) {
        const m = this.store.getMessage(d.messageId!)!;
        const from = this.chats.get(m.from) ?? this.removed.get(m.from);
        if (m.kind !== 'ask' || !from) continue;
        // Its answer wakes the asker, as a ticket's does; not one that was stopped or crashed.
        d.waiter = { id: m.id, from: from.id, to: chat.id, messageId: m.id, question: false, silent: false, resumes: [], call: null, timer: null, done: false, parked: true };
        if (from.state === 'stopped' || from.state === 'crashed') d.waiter.late = true;
        this.runtime(from.id)[d.waiter.late ? 'left' : 'outgoing'].push(d.waiter);
        if (d.waiter.late || this.removed.has(from.id) || this.notesOn(m).length) continue;
        note(m, `Your ask to "${chat.name}" still waits: it reads it with its next turn, and the answer then comes to you as a new message. You asked: ${m.text.slice(0, 300)}`);
      }
    }
    for (const m of this.store.messagesWithStatus(['queued', 'delivered'])) {
      if (m.kind !== 'ask' && (m.kind !== 'tell' || m.status === 'delivered')) continue;
      if (isRunAsk(m.id)) continue; // between two CLIs outside the app: started.ts goes on with it
      // The turn that should have answered it is gone: what it told meanwhile goes to the asker after all.
      const held = m.kind === 'ask' && this.chats.has(m.from) && !this.onlyAnswers(this.chats.get(m.to)) ? this.store.messagesTo(m.from, 'tell', 'failed').filter((t) => t.replyTo === m.id) : [];
      for (const t of held) this.store.putMessage({ ...t, status: 'queued', statusReason: HELD_SENT });
      if (held.length) this.restore(this.chats.get(m.from)!);
      if (m.status === 'queued' && this.chats.has(m.to)) continue;
      const to = this.chats.get(m.to) ?? this.removed.get(m.to);
      this.store.atomic(() => {
        const lost: Message = { ...m, status: 'failed', statusReason: 'It was lost when the app closed.' };
        this.store.putMessage(lost);
        this.logFailed(lost);
        if (!this.chats.has(m.from)) return;
        this.dropNotes(m); // one from a stop says that its answer comes
        note(m, `${m.kind === 'ask' ? 'Your ask' : 'Your message'} to ${to ? `"${to.name}"` : 'the user'} was lost when the app closed${this.onlyAnswers(this.chats.get(m.from)) ? '' : '; ask again if you still need it'}. It said: ${m.text.slice(0, 300)}`);
      });
    }
    for (const p of this.emptyFound()) this.dropProject(p);
    this.finder.start(); // first: what it read serves the follower's look too
    this.outside.start();
    this.called.start();
    void this.pastOfEarlierImports();
  }

  /* ---------- wiring ---------- */

  // Ends a CLI or a shell command that an engine which died left running, unless its pid belongs to another process by now.
  // One whose engine still lives is that engine's: this data is a copy of its data. A shell may be gone while what it started
  // in the background runs on in its group; no new process gets that number meanwhile, but after a restart of the Mac
  // another group may have it.
  private async endLeftover({ chatId, pid, startedAt, engine }: ChatPid): Promise<void> {
    if ((await processStart(engine.pid)) === engine.startedAt) return;
    const started = await processStart(pid);
    const sinceBoot = Date.parse(`${engine.startedAt} UTC`) > Date.now() - os.uptime() * 1000;
    if (started ? started === startedAt : !isPidAlive(pid) && isPidAlive(-pid) && sinceBoot) {
      this.log(`ending the CLI or shell command of ${this.who(chatId)} (pid ${pid}), left by an engine that died`);
      await killTree({ pid });
    }
    if (!this.closing) this.store.dropProcess(pid);
  }

  setMcpBase(base: string): void {
    this.mcpBase = base.replace(/\/$/, '');
  }

  onEvent(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: EngineEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch (err) {
        this.log(`event listener failed: ${appError(err)}`);
      }
    }
  }

  // The provider of a chat's account, for the MCP server: only Claude's CLI is known to take progress on an SSE answer.
  providerOf(chatId: string): Provider | null {
    const chat = this.chats.get(chatId);
    return chat ? (this.accounts.get(chat.accountId)?.provider ?? null) : null;
  }

  checkChatToken(chatId: string, token: string): boolean {
    const r = this.runtimes.get(chatId);
    if (!r || !this.chats.has(chatId)) return false;
    return sameToken(r.token, token) || this.isOldCall(chatId, token);
  }

  // A call of a process the user has stopped, while it ends. It is answered, not turned away as unknown: a CLI takes that
  // for a server that wants a sign-in, and may keep it in mind.
  isOldCall(chatId: string, token: string): boolean {
    const old = this.runtimes.get(chatId)?.oldToken;
    return !!old && sameToken(old, token);
  }

  private saveRemovedAccounts(): void {
    this.store.putSetting('removedAccounts', JSON.stringify([...this.removedAccounts.values()]));
    this.store.putSetting('hiddenAccounts', JSON.stringify([...this.hiddenAccountKeys()]));
  }

  private hiddenAccountKeys(): Set<string> {
    const keys = new Set(this.hiddenAccounts);
    for (const r of this.removedAccounts.values()) keys.add(normalizedAccountKey(r, this.home));
    return keys;
  }

  private unhideAccount(normKey: string): void {
    let changed = this.hiddenAccounts.delete(normKey);
    for (const [id, r] of [...this.removedAccounts]) {
      if (normalizedAccountKey(r, this.home) === normKey) {
        this.removedAccounts.delete(id);
        changed = true;
      }
    }
    if (changed) this.saveRemovedAccounts();
  }

  // An account of accounts.json, as the engine keeps it; an account it has already keeps its id, name and look
  // from the entry. Returns it when it is new.
  private addAccount(entry: AccountEntry, preferredId?: Id): Account | null {
    const key = accountKey(entry);
    const id = preferredId ?? this.store.accountIdForKey(key);
    const known = id ? this.accounts.get(id) : undefined;
    if (known) {
      Object.assign(known, { name: entry.name, look: entry.look, ...(entry.local ? { local: entry.local } : {}) });
      return null;
    }
    const isSecGem = entry.provider === 'gemini' && isSecondaryGemini(entry, this.home);
    const gemAudit = isSecGem ? inspectSecondaryGemini(entry, this.home) : null;
    const account: Account = {
      id: id ?? randomUUID(),
      name: entry.name,
      provider: entry.provider,
      configDir: entry.configDir,
      look: entry.look,
      installed: null,
      signedIn: null,
      plan: null,
      email: null,
      orgName: null,
      loginExpiresAt: null,
      auth: null,
      ...(isSecGem ? { shareSettings: gemAudit!.shareSettings } : {}),
      securityWarning: gemAudit?.warning ?? null,
      ...(entry.local ? { local: entry.local } : {}),
      models: [],
      cliVersion: null,
      testedVersion: null,
    };
    this.store.putAccount(key, account);
    this.accounts.set(account.id, account);
    return account;
  }

  // Setup's Rescan: accounts found since the start join, and every account is checked again.
  async rescanAccounts(): Promise<Account[]> {
    if (this.rescan) {
      for (const entry of this.rescan(this.hiddenAccountKeys())) {
        const added = this.addAccount(entry);
        if (added) this.log(`found a new account: ${added.name}`);
      }
      for (const a of this.accounts.values()) this.emit({ type: 'account', account: a });
    }
    await this.probeAccounts();
    this.emitSetup();
    return [...this.accounts.values()];
  }

  /* ---------- guided setup, account sharing and cross-account isolation ---------- */

  private consentFor(account: Pick<Account, 'provider' | 'configDir'>): AccountConsentRecord | undefined {
    return this.sharingConsent.accounts[normalizedAccountKey(account, this.home)];
  }

  private accountGroup(accountId: Id): string {
    const account = this.accounts.get(accountId) ?? this.removedAccounts.get(accountId);
    if (!account) return 'default';
    return accountGroupOf(accountId, this.consentFor(account));
  }

  private isAccountSeparate(accountId: Id): boolean {
    const account = this.accounts.get(accountId) ?? this.removedAccounts.get(accountId);
    return !!account && this.consentFor(account)?.separate === true;
  }

  private canChatsTalk(aId: Id, bId: Id): boolean {
    return accountsCanTalk(aId, bId, this.chatsCrossAccount, (id) => this.accountGroup(id));
  }

  // Single gate for putting any chat's name, text or relationship into another chat (or into a brief for viewerAccountId).
  private visiblePeer(viewerAccountId: Id, peer: Chat | Id | null | undefined): Chat | undefined {
    if (!peer) return undefined;
    const chat = typeof peer === 'string' ? (this.chats.get(peer) ?? this.removed.get(peer)) : peer;
    if (!chat) return undefined;
    return this.canChatsTalk(viewerAccountId, chat.accountId) ? chat : undefined;
  }

  // The chat that manages it, where this account may see that one. One that the app only shows started it, but manages
  // nothing: it takes no messages.
  private masterOf(viewerAccountId: Id, chat: Chat): Chat | undefined {
    const up = this.visiblePeer(viewerAccountId, chat.parentId);
    return up?.found ? undefined : up;
  }

  private visibleParts(viewerAccountId: Id, parts: MessagePart[]): MessagePart[] {
    const sees = (id: Id) => !!this.visiblePeer(viewerAccountId, id);
    return parts.filter((p) => p.about.every(sees) && (!p.any || p.any.some(sees)));
  }

  // Does a wall stand between this account and any other? Then what does not say which chat it came from may be from there.
  private hasWall(accountId: Id): boolean {
    const others = [...this.chats.values(), ...this.removed.values()].map((c) => c.accountId);
    return [...this.accounts.keys(), ...others].some((id) => !this.canChatsTalk(accountId, id));
  }

  private visibleMessage(viewerAccountId: Id, m: Message): boolean {
    if (m.parts) return this.visibleParts(viewerAccountId, m.parts).length > 0;
    if (m.from !== 'user' && m.from !== 'app' && !this.visiblePeer(viewerAccountId, m.from)) return false;
    if (!this.visiblePeer(viewerAccountId, m.to)) return false;
    if (m.replyTo) {
      const orig = this.store.getMessage(m.replyTo);
      if (orig) {
        if (orig.from !== 'user' && orig.from !== 'app' && !this.visiblePeer(viewerAccountId, orig.from)) return false;
        if (!this.visiblePeer(viewerAccountId, orig.to)) return false;
      }
    }
    return true;
  }

  private canAccountsMove(aId: Id, bId: Id): boolean {
    return accountsCanMove(aId, bId, (id) => this.accountGroup(id));
  }

  private chatWallReason(fromAccountId: Id, toAccountId: Id): string | null {
    if (this.canChatsTalk(fromAccountId, toAccountId)) return null;
    if (this.isAccountSeparate(fromAccountId) || this.isAccountSeparate(toAccountId)) {
      return 'one of the accounts is kept separate';
    }
    return 'chats talking across accounts is off';
  }

  private moveWallReason(fromAccountId: Id, toAccountId: Id): string | null {
    if (this.canAccountsMove(fromAccountId, toAccountId)) return null;
    return 'Cannot move chats across a separate account.';
  }

  setupState(): SetupState {
    const accounts: SetupState['accounts'] = {};
    for (const acc of this.accounts.values()) {
      accounts[acc.id] = inspectAccountSharing(acc, this.home, this.consentFor(acc), this.setupCompletedAt);
    }
    return {
      completedAt: this.setupCompletedAt,
      openedAt: this.setupOpenedAt,
      chatsCrossAccount: this.chatsCrossAccount,
      accounts,
      unusableFolders: unusableAccountFolders(
        this.home,
        new Set([...this.hiddenAccountKeys(), ...[...this.accounts.values()].map((a) => normalizedAccountKey(a, this.home))]),
      ),
    };
  }

  private emitSetup(): void {
    this.emit({ type: 'setup', setup: this.setupState() });
  }

  // The chat across the wall whose words this message for `reader` holds. What the app writes on the reader's own message
  // holds only the reader's words.
  private walledIn(reader: Chat, m: Message): Chat | undefined {
    const asked = m.from === 'app' && !m.parts && m.replyTo ? this.store.getMessage(m.replyTo) : undefined;
    const tells = m.from !== 'app' ? [m.from] : (m.parts?.flatMap((p) => p.about) ?? (asked && asked.from !== reader.id ? [asked.from, asked.to] : []));
    for (const id of tells) {
      const chat = this.chats.get(id) ?? this.removed.get(id);
      if (chat && !this.canChatsTalk(reader.accountId, chat.accountId)) return chat;
    }
    return undefined;
  }

  // The one check of the wall: every text for a chat is a stored message until a prompt holds it, so this runs in front of
  // each prompt, and when a wall goes up. What comes from across it is dropped, marked with why. Who waits for an answer
  // reads that none comes. Of a note about several chats the rest stays. What the chat's CLI was given already stays.
  private dropWalled(chat: Chat, why?: string): void {
    const r = this.runtimes.get(chat.id);
    const given = new Set([...(r?.given ?? []), ...(r?.sentNow ?? []).map((d) => d.messageId)]);
    for (const m of this.store.queuedTo(chat.id)) {
      const other = given.has(m.id) ? undefined : this.walledIn(chat, m);
      if (!other) continue;
      const wall = this.chatWallReason(chat.accountId, other.accountId)!;
      const reason = why ?? `${wall[0]!.toUpperCase()}${wall.slice(1)}.`;
      const d = r?.queue.find((q) => q.messageId === m.id);
      this.store.atomic(() => {
        this.undelivered(chat, m.id, reason);
        if (d?.waiter) this.failAsk(d.waiter, `${reason} "${chat.name}" had not received your question yet.`);
        // An answer, or other news on an ask of its own.
        let instead: Delivery | undefined;
        if (m.from !== 'app' && (m.kind === 'answer' || m.kind === 'note')) {
          const ticket = d?.answerTo?.id ?? m.replyTo;
          const lost = m.kind === 'answer' ? `"${other.name}" had already received your question; its answer was not delivered.` : `What came from "${other.name}" was not delivered.`;
          const text = `${ticket ? `[Your ask, ticket ${short(ticket)}, failed] ` : ''}${reason} ${lost}`;
          const { id } = this.newMessage({ from: 'app', to: chat.id, kind: 'note', text, status: 'queued' });
          if (d) instead = { text, from: 'app', waiter: null, messageId: id, restored: d.restored, answerTo: d.answerTo };
          if (d?.answerTo) d.answerTo.answer = id;
          this.insteadOf.set(m.id, id);
        }
        const parts = this.visibleParts(chat.accountId, m.parts ?? []);
        if (parts.length) this.newMessage({ from: 'app', to: chat.id, kind: 'note', status: 'queued', text: parts.map((p) => p.text).join('').trim(), parts });
        if (d) r!.queue = r!.queue.flatMap((q) => (q !== d ? [q] : instead ? [instead] : []));
      });
    }
    // News that a chat gives no sign is not stored.
    if (r) r.queue = r.queue.filter((d) => d.messageId || !this.chats.has(d.from) || !!this.visiblePeer(chat.accountId, d.from));
  }

  // What a tool call holds while it waits for others: a wall may have gone up since it came. `from`: the app, in place of
  // an answer that does not come any more.
  private heldPart<T extends { text: string; answer?: Id }>(caller: Chat, part: T): T & { from?: 'app' } {
    this.dropWalled(caller);
    const letter = part.answer ? this.store.getMessage(this.insteadOf.get(part.answer) ?? '') : undefined;
    return letter ? { ...part, text: letter.text, answer: letter.id, from: 'app' } : part;
  }

  // A wall went up, or a chat moved across one: ends the open asks and requests between chats that can no longer talk, tells
  // both sides, and drops what is on its way.
  private closeWalledAsks(why: string): void {
    this.called.prune();
    for (const target of this.chats.values()) {
      const tr = this.runtimes.get(target.id);
      if (!tr) continue;
      for (const [reqId, pair] of [...tr.pairs]) {
        const peer = this.chats.get(pair.to);
        if (peer && !this.canChatsTalk(target.accountId, peer.accountId)) this.closePair(tr, reqId, why.replace(/\.$/, ''));
      }
      const held = tr.heldHandover;
      const recs = new Set([
        ...[tr, ...(held ? [held] : [])].flatMap((x) => [...x.turnWaiters, ...x.questions, ...x.during.map((y) => y.rec)]),
        ...[...tr.jobs, ...(held?.activeJobs ?? [])].flatMap((j) => j.askers),
        ...tr.queue.flatMap((d) => d.waiter ?? []),
        ...[...this.runtimes.values()].flatMap((x) => [...x.outgoing, ...x.left]).filter((rec) => rec.to === target.id),
      ]);
      for (const rec of recs) {
        const asker = this.chats.get(rec.from);
        if (rec.done || !asker || this.canChatsTalk(asker.accountId, target.accountId)) continue;
        // Queued: no model has taken it up, unless its CLI was given it just now.
        const received = this.store.getMessage(rec.messageId)?.status !== 'queued' || !!tr.given?.includes(rec.messageId) || tr.sentNow.some((d) => d.messageId === rec.messageId);
        for (const x of [tr, ...(held ? [held] : [])]) {
          x.turnWaiters = x.turnWaiters.filter((a) => a !== rec);
          x.questions = x.questions.filter((a) => a !== rec);
          x.during = x.during.filter((y) => y.rec !== rec);
        }
        for (const j of [...tr.jobs, ...(held?.activeJobs ?? [])]) j.askers = j.askers.filter((a) => a !== rec);
        tr.jobs = tr.jobs.filter((j) => j.askers.length > 0);
        // A message that also answers the target's own ask stays until dropWalled puts the news of that in its place.
        tr.queue = tr.queue.flatMap((d) => (d.waiter !== rec ? [d] : d.answerTo || d.from !== rec.from ? [{ ...d, waiter: null }] : []));
        this.failAsk(rec, `${why} "${target.name}" ${received ? 'had already received your question, and can still work on it; its answer does not reach you.' : 'had not received your question yet.'}`);
        // Without replyTo: it holds nothing of the question.
        if (received) this.newMessage({ from: 'app', to: target.id, kind: 'note', text: `The open question from "${asker.name}" ended: ${why}`, status: 'queued' });
      }
    }
    for (const chat of this.chats.values()) this.dropWalled(chat, why);
  }

  private registerManagedAccount(entry: AccountEntry): Account {
    const normKey = normalizedAccountKey(entry, this.home);
    this.unhideAccount(normKey);
    this.addAccountFile(entry);
    const account = this.addAccount(entry) ?? this.accounts.get(this.store.accountIdForKey(accountKey(entry))!)!;
    this.emit({ type: 'account', account });
    return account;
  }

  private resolvePlanTarget(target: SharingPlanTarget): { account: PlanSharingAccount; existing: Account | null; isNew: boolean } {
    if (target.accountId) {
      const existing = this.accounts.get(target.accountId);
      if (!existing) throw new Error(`No account ${target.accountId}`);
      return {
        account: { id: existing.id, name: existing.name, provider: existing.provider, configDir: existing.configDir },
        existing,
        isNew: false,
      };
    }
    if (!target.newAccount) throw new Error('Sharing plan target needs accountId or newAccount.');
    if (target.newAccount.provider === 'local') throw new Error('Local accounts are added directly, not queued for sharing.');
    const name = target.newAccount.name.trim();
    if (!name || name.length > 60) throw new Error('An account needs a name of 1 to 60 characters.');
    const bad = nameProblem(name);
    if (bad) throw new Error(bad);
    const isGemini = target.newAccount.provider === 'gemini';
    const slugName = isGemini ? geminiAccountSlug(name) : claudeAccountSlug(name);
    const dir = path.join(this.home, `${isGemini ? '.gemini-' : '.claude-'}${slugName}`);
    return {
      account: { id: null, name, provider: target.newAccount.provider, configDir: dir },
      existing: null,
      isNew: !existsSync(dir),
    };
  }

  private appHandoverIncludes(accountId: Id): boolean {
    const h = this.rules.get('app')?.handover;
    return !!h && h.mode !== 'off' && h.accounts.includes(accountId);
  }

  private planSharingTargets(targets: SharingPlanTarget[], chatsCrossAccount?: boolean): SharingPlan[] {
    const cross = chatsCrossAccount ?? this.chatsCrossAccount;
    return targets.map((t) => {
      const { account, existing, isNew } = this.resolvePlanTarget(t);
      const current = {
        separate: existing ? this.isAccountSeparate(existing.id) : false,
        handover: existing ? this.appHandoverIncludes(existing.id) : false,
        chatsCrossAccount: this.chatsCrossAccount,
      };
      return planSharing(account, t.choices, this.home, { chatsCrossAccount: cross, isNew, current });
    });
  }

  private applyHandoverChoice(accountId: Id, include: boolean, separate: boolean): void {
    const effective = separate ? false : include;
    if (separate) {
      for (const [key, rule] of this.rules) {
        if (!rule.handover?.accounts.includes(accountId)) continue;
        const nextAccounts = rule.handover.accounts.filter((id) => id !== accountId);
        const nextRule: RuleSet = { ...rule, handover: { ...rule.handover, accounts: nextAccounts } };
        this.rules.set(key, nextRule);
        this.store.putRules(nextRule);
        this.emit({ type: 'rules', rules: nextRule });
      }
      return;
    }
    const appRule = this.rules.get('app') ?? emptyRuleSet({ level: 'app' });
    const prev = appRule.handover;
    if (effective) {
      const accounts = prev?.accounts ? (prev.accounts.includes(accountId) ? prev.accounts : [...prev.accounts, accountId]) : [accountId];
      const mode = prev && prev.mode !== 'off' ? prev.mode : 'most_weekly';
      const nextRule: RuleSet = { ...appRule, handover: { mode, accounts } };
      this.rules.set('app', nextRule);
      this.store.putRules(nextRule);
      this.emit({ type: 'rules', rules: nextRule });
    } else if (prev?.accounts.includes(accountId)) {
      const accounts = prev.accounts.filter((id) => id !== accountId);
      const nextRule: RuleSet = { ...appRule, handover: { ...prev, accounts } };
      this.rules.set('app', nextRule);
      this.store.putRules(nextRule);
      this.emit({ type: 'rules', rules: nextRule });
    }
  }

  private async applySharingTargets(
    requests: { target: SharingPlanTarget; fingerprint: string }[],
    chatsCrossAccount?: boolean,
    completeSetup?: boolean,
  ): Promise<ApplySharingResult> {
    const cross = chatsCrossAccount ?? this.chatsCrossAccount;
    const resolved = requests.map((req) => {
      const info = this.resolvePlanTarget(req.target);
      const current = {
        separate: info.existing ? this.isAccountSeparate(info.existing.id) : false,
        handover: info.existing ? this.appHandoverIncludes(info.existing.id) : false,
        chatsCrossAccount: this.chatsCrossAccount,
      };
      const fresh = planSharing(info.account, req.target.choices, this.home, { chatsCrossAccount: cross, isNew: info.isNew, current });
      return { req, info, fresh };
    });

    // Validate every target (clashes, duplicate names/folders within the batch, and disk drift) BEFORE writing anything.
    const seenNewNames = new Set<string>();
    const seenNewKeys = new Set<string>();
    for (const { info, fresh } of resolved) {
      if (info.existing) continue;
      const name = info.account.name;
      const nk = nameKey(name);
      const clash = [...this.accounts.values()].find((a) => nameKey(a.name) === nk);
      if (clash) throw new Error(`Another account is already called "${clash.name}".`);
      if (seenNewNames.has(nk)) throw new Error(`Two new accounts cannot share the name "${name}".`);
      seenNewNames.add(nk);

      const dir = info.account.configDir!;
      const same = [...this.accounts.values()].find((a) => sameAccount(a, { provider: info.account.provider, configDir: dir }, this.home));
      if (same) throw new Error(`Another account already uses ${fresh.folder}.`);
      const fk = normalizedAccountKey({ provider: info.account.provider, configDir: dir }, this.home);
      if (seenNewKeys.has(fk)) throw new Error(`Two new accounts cannot share the folder ${fresh.folder}.`);
      seenNewKeys.add(fk);
    }

    if (resolved.some((r) => r.fresh.fingerprint !== r.req.fingerprint)) {
      return {
        ok: false,
        stale: true,
        plans: resolved.map((r) => r.fresh),
        error: 'Files on disk changed since the preview. Review the updated list and apply again.',
      };
    }

    const blocked = resolved.map((r) => sharingBlocked(r.fresh)).find(Boolean);
    if (blocked) return { ok: false, stale: false, plans: resolved.map((r) => r.fresh), error: blocked };

    const appliedPlans: SharingPlan[] = [];
    const createdAccounts: Account[] = [];
    let wallTightened = false;
    let anyApplied = false;
    let emitted = false;

    try {
      for (const { req, info, fresh } of resolved) {
        if (info.existing) {
          const wasSeparate = this.isAccountSeparate(info.existing.id);
          const outcome = applySharing(fresh, this.home);
          if (!outcome.ok) {
            return {
              ok: false,
              stale: outcome.stale,
              plans: outcome.stale ? [outcome.freshPlan] : resolved.map((r) => r.fresh),
              error: outcome.error,
            };
          }
          appliedPlans.push(outcome.plan);
          if (info.existing.provider === 'gemini' && isSecondaryGemini(info.existing, this.home)) {
            const audit = inspectSecondaryGemini(info.existing, this.home);
            info.existing.shareSettings = audit.shareSettings;
            info.existing.securityWarning = audit.warning;
            this.store.putAccount(accountKey(info.existing), { ...info.existing, auth: null });
            this.emit({ type: 'account', account: info.existing });
          }
          this.sharingConsent = recordAccountConsent(this.sharingConsent, info.existing, this.home, req.target.choices, cross, this.iso(), APP_VERSION);
          this.store.putSetting('sharingConsent', serializeSharingConsent(this.sharingConsent));
          if (req.target.choices.separate || req.target.choices.handover !== undefined) {
            this.applyHandoverChoice(info.existing.id, req.target.choices.handover === true, req.target.choices.separate === true);
          }
          if (!wasSeparate && req.target.choices.separate) wallTightened = true;
          anyApplied = true;
          this.log(`sharing applied for ${info.existing.id} (${info.existing.provider}): ${outcome.plan.ops.length} changes`);
        } else {
          const name = info.account.name;
          const dir = info.account.configDir!;
          const outcome = applySharing(fresh, this.home);
          if (!outcome.ok) {
            return {
              ok: false,
              stale: outcome.stale,
              plans: outcome.stale ? [outcome.freshPlan] : resolved.map((r) => r.fresh),
              error: outcome.error,
            };
          }
          appliedPlans.push(outcome.plan);
          const look = pickNewAccountLook(info.account.provider, dir, [...this.accounts.values()]);
          const entry: AccountEntry = { name, provider: info.account.provider, configDir: dir, look };
          const created = this.registerManagedAccount(entry);
          createdAccounts.push(created);
          this.sharingConsent = recordAccountConsent(this.sharingConsent, created, this.home, req.target.choices, cross, this.iso(), APP_VERSION);
          this.store.putSetting('sharingConsent', serializeSharingConsent(this.sharingConsent));
          if (req.target.choices.separate || req.target.choices.handover !== undefined) {
            this.applyHandoverChoice(created.id, req.target.choices.handover === true, req.target.choices.separate === true);
          }
          if (req.target.choices.separate) wallTightened = true;
          anyApplied = true;
          this.log(`sharing applied for new ${created.id} (${created.provider}): ${outcome.plan.ops.length} changes`);
        }
      }

      if (chatsCrossAccount !== undefined && chatsCrossAccount !== this.chatsCrossAccount) {
        if (this.chatsCrossAccount && !chatsCrossAccount) wallTightened = true;
        this.chatsCrossAccount = chatsCrossAccount;
        this.store.putSetting('chatsCrossAccount', chatsCrossAccount ? 'true' : 'false');
      }
      if (completeSetup) {
        const nowIso = this.iso();
        this.setupCompletedAt = nowIso;
        this.setupOpenedAt ??= nowIso;
        this.store.putSetting('setupCompletedAt', nowIso);
        this.store.putSetting('setupOpenedAt', this.setupOpenedAt);
      }
      if (wallTightened) {
        this.closeWalledAsks(
          !this.chatsCrossAccount ? 'Chats talking across accounts was turned off.' : 'One of the accounts is now kept separate.',
        );
        wallTightened = false;
      }
      if (createdAccounts.length > 0 && !this.closing) {
        await Promise.all(createdAccounts.map((a) => this.probeAccount(a).catch(() => {})));
      }
      const setup = this.setupState();
      this.emit({ type: 'setup', setup });
      emitted = true;
      return { ok: true, plans: appliedPlans, accounts: [...this.accounts.values()], setup };
    } finally {
      if (wallTightened) {
        this.closeWalledAsks(
          !this.chatsCrossAccount ? 'Chats talking across accounts was turned off.' : 'One of the accounts is now kept separate.',
        );
      }
      if (anyApplied && !emitted) this.emitSetup();
    }
  }

  async probeAccounts(): Promise<void> {
    await Promise.all([...this.accounts.values()].map((account) => this.probeAccount(account)));
  }

  async probeAccount(account: Account, opts?: { force?: boolean; signal?: AbortSignal }): Promise<void> {
    if (!opts?.force && this.auth.stateOf(account.id) === 'signing_out') return;
    const adapter = this.adapters[account.provider];
    if (!adapter) return;
    // Count probes per account so an older probe finishing after sign-out or a newer probe cannot overwrite newer state.
    const gen = (this.probeGen.get(account.id) ?? 0) + 1;
    this.probeGen.set(account.id, gen);
    const wasSignedIn = account.signedIn;
    const prevEmail = account.email;
    const stop = new AbortController();
    const onOuterAbort = () => stop.abort();
    if (opts?.signal?.aborted) stop.abort();
    else opts?.signal?.addEventListener('abort', onOuterAbort, { once: true });

    const run = (async () => {
      try {
        const probe = await adapter.probe(account, { signal: stop.signal });
        if (this.probeGen.get(account.id) !== gen || !this.accounts.has(account.id)) return;
        Object.assign(account, {
          installed: probe.installed,
          signedIn: probe.signedIn,
          plan: probe.plan,
          email: probe.email ?? null,
          orgName: probe.orgName ?? null,
          loginExpiresAt: probe.loginExpiresAt ?? null,
          ...(probe.shareSettings !== undefined ? { shareSettings: probe.shareSettings } : {}),
          securityWarning: probe.securityWarning ?? null,
          ...(probe.localStatus !== undefined
            ? {
                localStatus: probe.localStatus
                  ? {
                      ...probe.localStatus,
                      activeTurns: this.localActive.get(account.id)?.size ?? 0,
                      queuedTurns: this.localQueue.get(account.id)?.length ?? 0,
                    }
                  : null,
              }
            : {}),
          models: probe.models,
          cliVersion: probe.cliVersion,
          testedVersion: probe.installed ? probe.testedVersion : null,
        });
        this.store.putAccount(accountKey(account), { ...account, auth: null });
        const problem = accountProblem(account);
        const version = probe.cliVersion ? `CLI version ${probe.cliVersion} (${probe.testedVersion ? 'tested' : 'untested'})` : 'could not read the CLI version';
        const cli = [version, ...(probe.models.length ? [] : ['it listed no models'])];
        this.log(`${account.name}: ${[...(problem ? [problem.what] : []), ...(probe.installed ? cli : [])].join('; ')}`);
      } catch (err) {
        if (this.probeGen.get(account.id) !== gen || !this.accounts.has(account.id)) return;
        // Says nothing about the sign-in: "could not check", and chats may still start. The adapters answer
        // "not installed" without throwing, so a probe that throws found its CLI.
        this.log(`${account.name}: probe failed: ${factsIn(String(err), 'kept nowhere')}`);
        account.installed = account.installed ?? true;
        account.signedIn = null;
      } finally {
        opts?.signal?.removeEventListener('abort', onOuterAbort);
        if (this.activeProbes.get(account.id)?.stop === stop) this.activeProbes.delete(account.id);
        if (this.probeGen.get(account.id) === gen) this.probeRuns.delete(account.id);
      }
      if (this.probeGen.get(account.id) !== gen || !this.accounts.has(account.id)) return;
      const emailChanged = !!(prevEmail && account.email && prevEmail.toLowerCase() !== account.email.toLowerCase());
      if (wasSignedIn === false && account.signedIn === true) this.dropStaleIdleProcesses(account.id);
      // Clear stale cached limits/blocks when signing in again or switching email before reading fresh limits.
      if (account.signedIn === true && (wasSignedIn === false || emailChanged)) {
        this.clearAccountLimitsState(account.id);
      }
      // Shown as soon as its own probe ends (agy can take a minute); labels it unified on others show again.
      const before = new Map([...this.accounts.values()].map((a) => [a.id, a.models.map((m) => m.label).join('\n')]));
      this.unifyModelLabels();
      this.fillContextWindows(account);
      for (const a of this.accounts.values()) {
        if (a === account || before.get(a.id) !== a.models.map((m) => m.label).join('\n')) this.emit({ type: 'account', account: a });
      }
      this.limitsUnsupported.delete(account.id);
      const atStart = this.atStart.delete(account.id);
      if (account.installed !== false && account.signedIn !== false) {
        const limitsReady = this.refreshLimits(account, atStart);
        if (account.signedIn === true && (wasSignedIn !== true || emailChanged)) {
          void limitsReady.then(() => this.wakeWaitingForAccount(account, atStart));
        }
      } else {
        this.clearLimitsTimer(account.id);
      }
    })();

    this.probeRuns.set(account.id, run);
    if (!opts?.force) this.activeProbes.set(account.id, { run, stop });
    return run;
  }

  private clearAccountLimitsState(accountId: Id): void {
    this.limitGen.set(accountId, (this.limitGen.get(accountId) ?? 0) + 1);
    this.clearLimitsTimer(accountId);
    this.limitRerun.delete(accountId);
    this.limitsUnsupported.delete(accountId);
    this.limits.delete(accountId);
    this.store.deleteLimits(accountId);
  }

  // Aborts and awaits any in-flight /usage or background probe on an account before sign-out or on removal.
  private async abortAccountWork(accountId: Id): Promise<void> {
    this.clearAccountLimitsState(accountId);
    const pending: Promise<void>[] = [];
    const limitRead = this.limitReads.get(accountId);
    if (limitRead) {
      limitRead.stop.abort();
      pending.push(limitRead.run);
    }
    const probe = this.activeProbes.get(accountId);
    if (probe) {
      probe.stop.abort();
      pending.push(Promise.race([probe.run, new Promise<void>((r) => setTimeout(r, 1_000).unref())]));
    }
    if (pending.length) await Promise.all(pending);
  }

  // Wakes chats stuck at account_limit ("no allowed account has limit left") once a newly signed-in account has room.
  private wakeWaitingForAccount(account: Account, atStart: boolean): void {
    if (this.closing || this.accounts.get(account.id) !== account) return;
    if (this.cannotRun(account) || isAccountFull(this.limits.get(account.id), this.now()).full) return;
    this.roomAgain(atStart);
    for (const chat of this.chats.values()) {
      if (chat.state !== 'account_limit' || this.doneText(chat) || this.heldByMerge(chat) || this.moving.has(chat.id)) continue;
      const r = this.runtime(chat.id);
      if (r.stopping || r.heldHandover || this.atWork(r) || r.interrupting) continue;
      if (r.limit?.missed || this.goesOnAlone(chat, r)) continue; // limitOver and roomAgain see to those
      if (chat.accountId === account.id) {
        if (!chat.limitModel || !isModelFull(this.limits.get(account.id), chat.limitModel, this.now()).full) {
          this.clearLimit(chat, r);
        }
        continue;
      }
      const rules = this.rulesFor(chat.projectId, chat.taskId);
      if (!rules.handover || rules.handover.mode === 'off' || !rules.handover.accounts.includes(account.id)) continue;
      if (accountRefusal(rules, account)) continue;
      r.triedAccounts.delete(account.id);
      void this.lazyHandoverAndRun(chat);
    }
  }

  // Ends idle CLI processes on an account that just signed in again so their next turn starts with fresh credentials.
  private dropStaleIdleProcesses(accountId: Id): void {
    for (const chat of this.chats.values()) {
      if (chat.accountId !== accountId) continue;
      const r = this.runtimes.get(chat.id);
      if (!r?.proc || r.inTurn || this.atWork(r) || r.starting) continue;
      const proc = r.proc;
      this.letGo(chat, r);
      r.killed = Promise.all([r.killed, this.end(chat.id, proc)]);
      this.saveChat(chat);
    }
  }

  // One label per model id: CLIs of different accounts name the same model "Sonnet" or "Sonnet 5.5".
  // The fullest label wins when the others are its start; labels that differ otherwise stay.
  private unifyModelLabels(): void {
    const labels = new Map<string, string[]>();
    for (const a of this.accounts.values()) for (const m of a.models) labels.set(m.id, [...(labels.get(m.id) ?? []), m.label]);
    for (const a of this.accounts.values()) {
      for (const m of a.models) {
        const all = labels.get(m.id)!;
        const full = all.reduce((x, y) => (y.length > x.length ? y : x));
        if (all.every((l) => full.toLowerCase().startsWith(l.toLowerCase()))) m.label = full;
      }
    }
  }

  // The CLIs do not list context windows; each turn reports its model's. A chat keeps the last one it saw.
  private fillContextWindows(account: Account, model?: string, window?: number): boolean {
    let changed = false;
    for (const m of account.models) {
      const seen =
        m.id === model
          ? window
          : [...this.chats.values()].find((c) => c.accountId === account.id && c.model === m.id && c.contextWindow)?.contextWindow;
      if (seen && m.contextWindow !== seen && (m.id === model || m.contextWindow === null)) {
        m.contextWindow = seen;
        changed = true;
      }
    }
    for (const c of this.chats.values()) if (this.windowFromOthers(c)) this.saveChat(c);
    return changed;
  }

  // A turn or a screen of the app said how large the context of the chat's model is.
  private reportedWindow(chat: Chat, size: number): void {
    chat.contextWindow = size;
    const account = this.accountOf(chat);
    const key = account.provider === 'local' ? null : modelKey(account, chat.model);
    if (key && this.contextWindows[key] !== size) {
      this.contextWindows[key] = size;
      this.store.putSetting('contextWindows', JSON.stringify(this.contextWindows));
    }
    if (this.fillContextWindows(account, chat.model, size)) this.emit({ type: 'account', account });
  }

  // The files of a chat outside the app do not say it: what the chats of the app reported of its model counts, but not for
  // one that has held more than that. True: it changed.
  private windowFromOthers(chat: Chat): boolean {
    const account = this.accounts.get(chat.accountId);
    if (!account || !(chat.found || chat.openElsewhere)) return false;
    let size = contextWindowOf(account, chat.model, this.contextWindows) ?? (chat.found ? null : chat.contextWindow);
    if (size) {
      const key = `held:${chat.id}`;
      const before = Number(this.store.setting(key) ?? 0);
      const held = Math.max(before, chat.contextTokens ?? 0);
      if (held > size) size = null;
      if (!size && held > before) this.store.putSetting(key, String(held));
    }
    if (chat.contextWindow === size) return false;
    chat.contextWindow = size;
    return true;
  }

  snapshot(): AppState {
    return {
      protocolVersion: PROTOCOL_VERSION,
      accounts: [...this.accounts.values()],
      removedAccounts: [...this.removedAccounts.values()],
      limits: this.allLimits(),
      projects: [...this.projects.values()],
      tasks: [...this.tasks.values()],
      chats: [...this.chats.values()],
      // A found one whose project the user removed only names old messages: the window lists the others as closed.
      removedChats: [...this.removed.values()].map((c) => (c.found && this.removedProjects.has(c.projectId) ? { ...c, found: null } : c)),
      messages: this.store.messagesBefore(null, SNAPSHOT_MESSAGES),
      messagesHidden: Math.max(0, this.store.countMessages() - SNAPSHOT_MESSAGES),
      pairs: this.store.listPairs(),
      rules: [...this.rules.values()],
      accountsFile: this.accountsFile,
      ownScreen: this.ownScreen,
      loopBrake: this.loopBrake,
      showOpenChats: this.showOpenChats,
      apiKeySet: 'ANTHROPIC_API_KEY' in process.env,
      setup: this.setupState(),
    };
  }

  // The last limits each account reported, or a marker when its CLI cannot report them at all.
  private allLimits(): AccountLimits[] {
    return [...this.accounts.values()].flatMap((a): AccountLimits[] => {
      const known = this.limits.get(a.id);
      return known ? [known] : [];
    });
  }

  // Ends every chat process, also those still starting; the sessions can be continued after the next start.
  // Each stop() gets stopTimeoutMs; a stop that hangs is left behind (the contract has no kill).
  async shutdown(): Promise<void> {
    this.closing = true;
    this.outside.shutdown();
    this.called.shutdown();
    this.finder.shutdown();
    clearInterval(this.quietTimer);
    for (const t of this.mergeTimers) clearInterval(t);
    for (const { timer } of this.limitTimers.values()) clearTimeout(timer);
    this.limitTimers.clear();
    this.limitRerun.clear();
    const setupsStopped = Promise.all([this.stopSetups(), this.endShells(() => true, 'The app closed'), this.auth.shutdown()]); // side by side with the chats' stops: both fit the app's shutdown budget
    await Promise.all(
      [...this.runtimes.entries()].map(async ([id, r]) => {
        // Open asks keep their status: the next start fails them and leaves their askers a note.
        for (const rec of r.outgoing) {
          rec.done = true;
          if (rec.timer) clearTimeout(rec.timer);
          const call = rec.call;
          rec.call = null;
          call?.resolve({ text: 'The app is closing.', isError: true });
        }
        r.outgoing = [];
        this.dropLive(id);
        clearTimeout(r.limit?.timer); // it would write to a store that is closed by then
        clearTimeout(r.over?.timer ?? undefined);
        this.moveOver(id);
        r.stopping = true;
        r.startGen++;
        r.unsubscribe?.();
        r.unsubscribe = null;
        let proc = r.proc;
        r.proc = null;
        if (!proc && r.startPromise) proc = (await this.within(r.startPromise)) ?? null;
        r.startPromise = null;
        r.starting = false;
        // One that a stop still ends, too.
        await Promise.all([this.within(r.killed), proc && this.end(id, proc)]);
      }),
    );
    await setupsStopped;
  }

  // The promise's value, or undefined when it takes longer than `ms`.
  private within<T>(promise: Promise<T>, ms = this.stopTimeoutMs): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
      promise,
      new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms))),
    ]).finally(() => clearTimeout(timer));
  }

  // Ends a process the engine no longer uses, with everything it started: killed when its stop fails or takes too long.
  private async end(chatId: Id, proc: ChatProcess): Promise<void> {
    await this.whileEnding(chatId, this.endNow(chatId, proc));
    const chat = this.chats.get(chatId);
    if (chat) this.outside.ownTurnOver(chat);
  }

  private async whileEnding(chatId: Id, ends: Promise<void>): Promise<void> {
    this.ending.set(chatId, (this.ending.get(chatId) ?? 0) + 1);
    await ends.finally(() => this.ending.set(chatId, this.ending.get(chatId)! - 1));
  }

  private ownCli(chatId: Id): 'none' | 'idle' | 'busy' {
    const r = this.runtimes.get(chatId);
    if (this.ending.get(chatId) || this.moving.has(chatId)) return 'busy';
    if (!r) return 'none';
    if (r.starting || r.interrupting || (r.proc && this.atWork(r))) return 'busy';
    return r.proc ? 'idle' : 'none';
  }

  private async endNow(chatId: Id, proc: ChatProcess): Promise<void> {
    const stopped = await this.within(
      proc.stop().then(
        () => true,
        (err: unknown) => {
          this.log(`stopping ${this.who(chatId)} failed: ${appError(err)}`);
          return false;
        },
      ),
    );
    if (!stopped) {
      this.log(`${this.who(chatId)} did not stop within ${this.stopTimeoutMs} ms; ending it and every process below it`);
      await proc.kill().catch((err: unknown) => this.log(`killing ${this.who(chatId)} failed: ${appError(err)}`));
    }
    if (proc.pid) this.store.dropProcess(proc.pid);
  }

  // Kept on disk, so the next engine can end this CLI or shell command if this one dies.
  private async rememberPid(chatId: Id, pid: number | null | undefined, runs: () => boolean): Promise<void> {
    if (!pid) return;
    const [startedAt, engineStart] = await Promise.all([processStart(pid), processStart(process.pid)]);
    if (!engineStart || this.closing || !runs()) return;
    // No start: a shell that is gone already, with what it started still running in its group.
    this.store.putProcess({ chatId, pid, startedAt: startedAt ?? '', engine: { pid: process.pid, startedAt: engineStart } });
  }

  /* ---------- the log ---------- */

  // The app keeps these lines in a file. Never in them: a name of a chat, task or project, and the words of a CLI, a chat or
  // an error (shared/clean.ts says what is known of those).

  private who(id: Id, chat = this.chats.get(id) ?? this.removed.get(id)): string {
    if (!chat) return id === 'user' || id === 'app' ? `the ${id}` : short(id);
    const account = this.accounts.get(chat.accountId);
    return `chat ${short(id)} (${account ? `${account.provider}, ${account.name}` : 'its account is gone'})`;
  }

  // `shown`: the chat says it too.
  private logEnd(chat: Chat, { code, signal, error, byUser, asked }: Extract<ChatProcessEvent, { type: 'exit' }>, shown: boolean): void {
    const how = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
    const why = byUser ? ', by the user on its screen' : asked ? ', at a question on its screen, before it had started' : error === null ? ', as the app asked' : `, not asked for: ${factsIn(error, shown ? 'in the chat' : 'kept nowhere')}`;
    this.log(`${this.who(chat.id, chat)}: its CLI ended (${how})${why}`);
  }

  private logFailed(m: Message): void {
    // Without a reason: an ask that was called off, or a message after the chat's line that it could not take one.
    const why = m.statusReason ? `failed: ${factsIn(m.statusReason, 'with the message')}` : m.kind === 'ask' ? 'was cancelled' : 'failed';
    this.log(`${m.kind} ${short(m.id)} from ${this.who(m.from)} to ${this.who(m.to)} ${why}`);
  }

  /* ---------- records ---------- */

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private saveChat(chat: Chat): void {
    this.store.putChat(chat);
    if (this.chats.has(chat.id) || chat.removedAt || chat.leftAt) this.emit({ type: 'chat', chat: { ...chat } }); // not one out with its project
  }

  private saveTask(task: Task): void {
    this.store.putTask(task);
    if (this.tasks.has(task.id)) this.emit({ type: 'task', task: { ...task } });
  }

  private saveMessage(message: Message): Message {
    this.store.putMessage(message);
    if (message.kind !== 'shell') this.emit({ type: 'message', message: { ...message } });
    if (message.status === 'failed') this.logFailed(message);
    return message;
  }

  private newMessage(m: Omit<Message, 'id' | 'at' | 'replyTo' | 'reason'> & Partial<Pick<Message, 'replyTo' | 'reason'>>): Message {
    const local = m.from !== 'user' && m.from !== 'app' && this.onlyAnswers(this.chats.get(m.from) ?? this.removed.get(m.from));
    return this.saveMessage({ replyTo: null, reason: null, ...m, ...(local ? { byLocal: true } : {}), id: randomUUID(), at: this.iso() });
  }

  // `why` it has this status; a failure without one says that its cause is not known.
  private setMessageStatus(id: Id | null, status: Message['status'], why?: string): void {
    if (!id) return;
    const m = this.store.getMessage(id);
    if (m && (m.status !== status || (why !== undefined && m.statusReason !== why))) {
      this.saveMessage({ ...m, status, ...(why !== undefined || status === 'failed' ? { statusReason: why ?? null } : {}) });
    }
  }

  private transcript(chatId: Id, item: TranscriptItem): void {
    this.transcriptAt(chatId, this.iso(), item);
  }

  // A turn whose CLI cannot say any more that it ended. Goes in front of the note or error that tells the user.
  private endsCut(chatId: Id, cut: TurnCut): void {
    this.transcript(chatId, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut });
  }

  private transcriptAt(chatId: Id, at: string, item: TranscriptItem): void {
    if (item.type === 'permission_request') {
      // agy may give a title where the name is missing, and that can hold the command.
      this.log(`${this.who(chatId)} asks for permission: ${/^[\w.:-]{1,100}$/.test(item.tool) ? item.tool : 'a tool without a name'} (request ${item.requestId.slice(-8)})`);
    } else if (item.type === 'permission_closed') this.log(`${this.who(chatId)}: request ${item.requestId.slice(-8)} was answered on its screen or withdrawn`);
    this.emit({ type: 'transcript', event: this.store.appendTranscript(chatId, at, item) });
  }

  private lastTranscriptAt(chatId: Id): string | null {
    let after = 0;
    let last: string | null = null;
    for (;;) {
      const batch = this.store.transcriptAfter(chatId, after, 2000);
      if (!batch.length) return last;
      const tail = batch[batch.length - 1]!;
      last = tail.at;
      after = tail.seq;
      if (batch.length < 2000) return last;
    }
  }

  private runtime(chatId: Id): Runtime {
    let r = this.runtimes.get(chatId);
    if (!r) {
      r = {
        token: newToken(),
        oldToken: null,
        refusedCommands: new Map(),
        proc: null,
        starting: false,
        startGen: 0,
        startPromise: null,
        needsPermission: false,
        permissionRequests: new Set(),
        pairs: new Map(),
        userQuestions: new Map(),
        edited: [],
        limit: null,
        hitLimit: null,
        heldHandover: null,
        afterMove: [],
        moveAfterMerge: false,
        triedAccounts: new Set(),
        unsubscribe: null,
        inTurn: false,
        turnFor: 'chat',
        userSpokeLast: false,
        limitTold: false,
        limitNamed: null,
        tryAt: 0,
        startAt: 0,
        startEarly: false,
        refusedAt: new Map(),
        goingOn: false,
        lazyMove: null,
        cutWaits: false,
        commandTurn: false,
        lastStep: null,
        toolNames: new Map(),
        turnWaiters: [],
        queue: [],
        outgoing: [],
        left: [],
        questions: [],
        opened: [],
        resumes: [],
        arriving: Promise.resolve(),
        jobs: [],
        during: [],
        sentNow: [],
        toldBy: new Map(),
        given: null,
        failed: new Set(),
        shown: new Set(),
        telling: null,
        sendingBrief: false,
        turn: 0,
        cut: 0,
        restart: false,
        pendingStart: null,
        lowering: Promise.resolve(),
        stopping: false,
        interrupting: false,
        turnEnded: null,
        killed: Promise.resolve(),
        calls: new Map(),
        agents: new AgentTree(() => this.iso()),
        over: null,
        aside: false,
        lastSign: this.now(),
        quietTold: new Set(),
        turnRefusals: 0,
        refusalStopped: false,
        contextWarned75: false,
        nudged: { turn: 0, knew: new Map() },
        live: new Map(),
      };
      this.runtimes.set(chatId, r);
    }
    return r;
  }

  // A chat's name as another chat can use it in ask and tell; its id when the name means another chat there, or several.
  private refFor(reader: Chat, chat: Chat): string {
    try {
      return this.findChat(reader, chat.name).id === chat.id ? chat.name : chat.id;
    } catch {
      return chat.id;
    }
  }

  private chat(id: Id): Chat {
    const c = this.chats.get(id);
    if (c) return c;
    const gone = this.removed.get(id);
    if (gone && !gone.removedAt && gone.leftAt) throw new Error(this.goneText(gone));
    if (gone && !gone.removedAt) this.project(gone.projectId); // throws: it is out with its project
    throw new Error(gone ? `"${gone.name}" was removed from the app. Existing chats can bring it back.` : `No chat ${id}`);
  }

  private project(id: Id): Project {
    const p = this.projects.get(id);
    if (p) return p;
    const gone = this.removedProjects.get(id);
    throw new Error(gone ? `Project "${gone.name}" was removed from the app. Add its repository again to bring it back.` : `No project ${id}`);
  }

  // A project that takes tasks and chats: not one the app made only to show the chats that are open in its folder.
  private ownProject(id: Id): Project {
    const p = this.project(id);
    if (p.found) throw new Error(`"${p.name}" is here only because a chat is open in it. Add its folder as a project first.`);
    return p;
  }

  private task(id: Id): Task {
    const t = this.tasks.get(id);
    if (t) return t;
    const gone = this.removedTasks.get(id);
    if (gone) this.project(gone.projectId); // throws
    throw new Error(`No task ${id}`);
  }

  // What another chat, or a message to a removed one, is told.
  private goneText(chat: Chat): string {
    if (chat.removedAt) return `The user removed "${chat.name}" from the app.`;
    if (chat.leftAt) return this.foundText(chat);
    return `The user removed "${chat.name}" from the app with its project.`;
  }

  // A chat on a local model: it gives no work and manages no chat (shared/ranks.ts). One on an account the app does not
  // know any more counts as local too.
  private onlyAnswers(chat: Pick<Chat, 'accountId'> | undefined): boolean {
    if (!chat) return false;
    const account = this.accountConfig(chat.accountId);
    return !account || onlyAnswers(account);
  }

  // Was it on a local model at some time? Moves before version 28 left only the last account it came from.
  private ranLocal(chat: Chat): boolean {
    return this.onlyAnswers(chat) || !!chat.ranLocal || (!!chat.moved && this.onlyAnswers({ accountId: chat.moved.fromAccountId }));
  }

  // Why this chat may call none of the app's tools, or null.
  toolRefusal(chatId: Id): string | null {
    return this.onlyAnswers(this.chats.get(chatId)) ? ONLY_ANSWERS : null;
  }

  // No chat stays under one that may not manage: it moves up to the next manager above, or stands alone.
  private freeTeams(chats: Iterable<Chat>): void {
    for (const chat of chats) {
      const parentId = managerAbove(chat, this.chats, (c) => !this.onlyAnswers(c));
      if (parentId === chat.parentId) continue;
      this.log(`${this.who(chat.id, chat)} is not managed by a chat on a local model any more`);
      chat.parentId = parentId;
      this.saveChat(chat);
    }
  }

  // The chats it manages that can still get work.
  private teamOf(chat: Chat): Chat[] {
    return [...this.chats.values()].filter((c) => c.parentId === chat.id && !c.found && !this.doneText(c));
  }

  private assertMayMove(chat: Chat, to: Account): void {
    const team = onlyAnswers(to) ? this.teamOf(chat) : [];
    if (team.length) throw new Error(`"${chat.name}" manages ${team.map((c) => `"${c.name}"`).join(', ')}, and a local model cannot manage other chats: hand its master role over first.`);
  }

  // Asks and tells go out by who their sender is now: it may have moved to a local model since it wrote them, or an older
  // version of the app stored them.
  private dropOrders(r: Runtime): void {
    const dropped = r.queue.filter((d) => {
      const m = d.messageId ? this.store.getMessage(d.messageId) : null;
      // An ask the user handed over with a master role is the heir's now.
      const from = d.waiter?.from ?? m?.from;
      return (m?.kind === 'ask' || m?.kind === 'tell') && this.onlyAnswers(this.chats.get(from!) ?? this.removed.get(from!));
    });
    if (!dropped.length) return;
    r.queue = r.queue.filter((d) => !dropped.includes(d));
    for (const d of dropped) {
      if (d.waiter) this.failAsk(d.waiter, ORDER_DROPPED);
      else this.setMessageStatus(d.messageId, 'failed', ORDER_DROPPED);
    }
  }

  // Did a local model write it? Messages from before version 28 have no mark: then by the account it came from.
  private wroteLocally(m: Message, by: Chat): boolean {
    return m.byLocal ?? (by.moved && m.at <= by.moved.at ? this.onlyAnswers({ accountId: by.moved.fromAccountId }) : this.onlyAnswers(by));
  }

  // What a chat does, for other chats: of a local model no words of its own, as a command it runs is.
  private doing(chat: Chat): string | null {
    return chat.step && (this.onlyAnswers(chat) && this.runtimes.get(chat.id)?.calls.size ? 'Using a tool' : chat.step.text);
  }

  // Account config (provider + configDir) for either an active or a removed account whose folder stays on disk.
  private accountConfig(id: Id): Pick<Account, 'id' | 'name' | 'provider' | 'configDir'> | undefined {
    return this.accounts.get(id) ?? this.removedAccounts.get(id);
  }

  private accountOf(chat: Chat): Account {
    const a = this.accounts.get(chat.accountId);
    if (!a) throw new Error(`The account of chat "${chat.name}" is not in accounts.json any more`);
    return a;
  }

  private header(from: Chat): string {
    const project = (this.projects.get(from.projectId) ?? this.removedProjects.get(from.projectId))?.name ?? 'unknown';
    const account = this.accounts.get(from.accountId)?.name ?? 'unknown';
    return `[From chat "${plainName(from.name)}", project ${plainName(project)}, account ${plainName(account)}]`;
  }

  // A message as the other chat reads it: who it is from, the sender's line for the user, the text.
  private letter(from: Chat, text: string, summary?: string | null): string {
    return `${this.header(from)}\n${summary ? `${USER_LINE}${summary}\n` : ''}${text}`;
  }

  rulesFor(projectId: Id, taskId: Id | null): MergedRules {
    return mergeRules([
      this.rules.get('app'),
      this.rules.get(`project:${projectId}`),
      taskId ? this.rules.get(`task:${taskId}`) : undefined,
    ]);
  }

  // Why chats on this account cannot run now, or null: no adapter for its provider, its CLI is missing, signed out, or signing out.
  private cannotRun(account: Account): string | null {
    if (!this.adapters[account.provider]) return `No ${account.provider} adapter is available in this app, so chats on ${account.name} cannot run.`;
    if (account.auth?.kind === 'signing_out') return `Chats on ${account.name} cannot run while it is signing out.`;
    const problem = accountProblem(account);
    return problem ? `Chats on ${account.name} cannot run: ${problem.what}. ${problem.fix}` : null;
  }

  // Throws, before any CLI is started, when chats on this account cannot run.
  private assertRunnable(account: Account, error: (m: string) => Error = (m) => new Error(m)): void {
    const why = this.cannotRun(account);
    if (why) throw error(why);
  }

  private notify(chat: Chat, title: string, body: string): void {
    this.emit({ type: 'notify', chatId: chat.id, title, body });
  }

  /* ---------- chat processes ---------- */

  private instructionsFor(chat: Chat): string {
    const ruled = this.ruledFor(chat);
    const coder = this.visiblePeer(chat.accountId, ruled.task?.coderChatId);
    const parent = this.masterOf(chat.accountId, chat);
    return buildInstructions({
      ...ruled,
      account: this.accountOf(chat),
      project: this.projects.get(chat.projectId),
      parent,
      coder,
      realHome: this.home,
      isolated: !this.chatsCrossAccount || this.isAccountSeparate(chat.accountId),
    });
  }

  private ruledFor(chat: Chat): Parameters<typeof ruleLines>[0] {
    const rules = this.rulesFor(chat.projectId, chat.taskId);
    const canReachLocal = [...this.accounts.values()].some((a) => a.provider === 'local' && this.canChatsTalk(chat.accountId, a.id));
    const localFirst = rules.localFirst && canReachLocal && !this.onlyAnswers(chat);
    return { chat, task: chat.taskId ? this.tasks.get(chat.taskId) : undefined, mayPublish: rules.mayPublish, localFirst, rulesText: rules.text };
  }

  // What the chat's next turn has to hear of the user's rules, or null: they are as it was told last. From here until the
  // turn took them up the chat may have read them or not (RULES_UNSURE).
  private rulesNews(chat: Chat, r: Runtime): string | null {
    const ruled = this.ruledFor(chat);
    r.telling = ruleLines(ruled);
    if (r.telling === this.toldRules(chat)) return null;
    this.store.putToldRules(chat.id, RULES_UNSURE);
    return rulesNote(ruled);
  }

  private toldRules(chat: Chat): string {
    return this.store.toldRules(chat.id) ?? '';
  }

  // Nothing is kept of a chat that never knew of any rules: without it, nothing can be unsure, and no /clear brings a note.
  private setTold(chat: Chat, rules: string): void {
    const never = this.store.toldRules(chat.id) === undefined;
    if (never && (!rules || rules === RULES_UNSURE)) return;
    this.store.putToldRules(chat.id, rules);
  }

  // Starts the chat's process if it has none. Queued deliveries go in once it runs.
  private ensureProcess(chat: Chat): void {
    const r = this.runtime(chat.id);
    if (r.proc || r.starting || r.heldHandover || this.moving.has(chat.id)) return; // the end of a move starts what waits
    if (chat.openElsewhere) return; // what waits goes once it is closed there (freed)
    const account = this.accountOf(chat);
    const adapter = this.adapters[account.provider];
    if (!adapter) throw new Error(`No ${account.provider} adapter is available, so "${chat.name}" cannot run`);
    r.starting = true;
    r.stopping = r.restart = false;
    const gen = ++r.startGen;
    chat.state = 'starting';
    this.saveChat(chat);
    // A chat in a task whose setup command still runs starts when it is done.
    const setup = (chat.taskId && this.setups.get(chat.taskId)?.done) || Promise.resolve();
    const probe = !account.models.length ? (this.probeRuns.get(account.id) ?? Promise.resolve()) : Promise.resolve();
    const runs = { model: chat.model, effort: chat.effort, permissionMode: chat.permissionMode };
    const started = Promise.all([setup, r.killed, probe]).then(async () => {
      if (r.startGen !== gen) throw new Error('Stopped before it started.');
      if (chat.sessionId && (await this.outside.stillOpenElsewhere(chat, true))) throw new OpenElsewhere();
      const blocked = this.cannotRun(account);
      if (blocked) throw new Error(blocked);
      this.settleFork(chat);
      let handoff = this.store.handoff(chat.id);
      let fork = handoff?.fork;
      if (fork) {
        // A prior fork died before writing its own .jsonl: fork again from the source instead of resuming a missing file.
        if (fork.forkedSessionId) {
          chat.sessionId = null;
          this.saveChat(chat);
          const { forkedSessionId: _, ...rest } = fork;
          fork = rest;
          handoff = { ...handoff, fork };
          this.store.putHandoff(chat.id, handoff);
        }
        if (fork.stagedPath && !existsSync(fork.stagedPath)) {
          const srcAccount = this.accountConfig(fork.sourceAccountId);
          const re = srcAccount
            ? prepareFork({
                srcConfigRoot: claudeConfigRoot(srcAccount, this.home),
                dstConfigRoot: claudeConfigRoot(account, this.home),
                sessionId: fork.sourceSessionId,
                srcCwd: chat.cwd,
                dstCwd: chat.cwd,
              })
            : null;
          if (re) {
            fork = { ...fork, sourcePath: re.sourcePath, stagedPath: re.stagedPath };
            handoff = { ...handoff, fork };
            this.store.putHandoff(chat.id, handoff);
          }
        }
      }
      // A new session knows only the rules in its instructions. An old or forked one may have read others before.
      const instructed = ruleLines(this.ruledFor(chat));
      if (!chat.sessionId && !fork) this.setTold(chat, instructed);
      else if (instructed !== this.toldRules(chat)) this.store.putToldRules(chat.id, RULES_UNSURE);
      if (r.pendingStart) {
        const pending = r.pendingStart;
        r.pendingStart = null;
        const rules = this.rulesFor(chat.projectId, chat.taskId);
        const effectiveEffort =
          pending.fromTool && !chat.effortByUser && rules.defaults.effort && pending.effort && isAbove(pending.effort, rules.defaults.effort)
            ? rules.defaults.effort
            : pending.effort;
        const { model, effort } = this.resolveModelAndEffort(account, rules, pending.model, effectiveEffort);
        const modelCtx = chat.contextWindow === null ? (account.models.find((m) => m.id === model)?.contextWindow ?? null) : null;
        if (model !== chat.model || effort !== chat.effort || modelCtx !== null) {
          chat.model = model;
          chat.effort = effort;
          if (modelCtx !== null) chat.contextWindow = modelCtx;
          this.saveChat(chat);
        }
      }
      Object.assign(runs, { model: chat.model, effort: chat.effort, permissionMode: chat.permissionMode });
      const start = adapter.start({
        account,
        cwd: chat.cwd,
        repoPath: this.projects.get(chat.projectId)?.repoPath,
        ...runs,
        readOnly: !chat.isCoder,
        resumeSessionId: fork ? fork.sourceSessionId : chat.sessionId,
        ...(fork ? { forkSession: true, movedHere: fork.sourceAccountId !== account.id } : {}),
        sessionCostUsd: this.sessionCostFor(account, chat, fork),
        instructions: this.instructionsFor(chat),
        screen: startsOnScreen(this.ownScreen, account.provider, chat, this.projects.get(chat.projectId)) ? this.screens.size : null,
        mcp: {
          name: MCP_SERVER_NAME,
          url: `${this.mcpBase}/mcp/${chat.id}`,
          headers: { Authorization: `Bearer ${r.token}` },
        },
        nudge: (title, prompt) => {
          try {
            return this.nudge(chat.id, title, prompt);
          } catch (err) {
            this.log(`naming other chats to ${this.who(chat.id, chat)} failed: ${appError(err)}`);
            return null; // its work goes on
          }
        },
        answersChat: () => r.inTurn && [...r.turnWaiters, ...r.questions, ...r.jobs.filter((j) => j.active).flatMap((j) => j.askers)].some((a) => !a.done),
        saveImage: (_claimedType, base64) => this.images?.trySave(base64) ?? null, // the type comes from the bytes
      });
      r.startPromise = start.catch(() => null);
      return start;
    });
    started.then(
      (proc) => {
        if (r.startGen !== gen) return; // stopped while it started: the stop, or the shutdown, ends it
        r.startPromise = null;
        r.proc = proc;
        chat.runs = proc.screen ? 'screen' : 'plain';
        this.unreadable.ended(chat); // of the run before
        if (proc.screen) this.screens.started(chat.id, proc.screen);
        const startKind = chat.sessionId ? 'resumed' : this.store.handoff(chat.id)?.fork ? 'forked' : 'new';
        this.log(
          `${this.who(chat.id)} started: CLI ${account.cliVersion ?? 'of unknown version'}, project ${short(chat.projectId)}, ${chat.taskId ? `task ${short(chat.taskId)}, ` : ''}` +
            `${proc.screen ? 'on a screen' : 'without a screen'}, ${startKind} (pid ${proc.pid ?? 'unknown'})`,
        );
        let ended = false;
        const onEnd = (event: ChatProcessEvent) => {
          if (event.type !== 'exit' || ended) return;
          ended = true;
          this.outside.ownCliEnded(chat);
          this.logEnd(chat, event, r.proc === proc && !r.stopping);
        };
        void this.rememberPid(chat.id, proc.pid, () => r.proc === proc);
        r.unsubscribe = proc.on((event) => {
          onEnd(event);
          if (event.type === 'partial') {
            if (r.proc === proc) this.showLive(chat.id, event.kind, event.text); // nothing else: it is no sign of work done, and not stored
            return;
          }
          try {
            this.store.atomic(() => this.onProcessEvent(chat.id, proc, event));
            if (event.type === 'turn_end' || event.type === 'exit') this.outside.ownTurnOver(chat);
          } catch (err) {
            this.log(`handling a ${event.type} event of ${this.who(chat.id, chat)} failed: ${appError(err)}`);
          }
        });
        proc.on(onEnd); // also when the engine has let go of it
        const ready = () => {
          r.starting = false;
          if (r.proc !== proc) return; // it ended meanwhile
          this.showStarted(chat, r);
          this.drain(chat.id);
        };
        const late = this.setLate(chat, r, proc, runs);
        if (!late) return ready();
        return late.then(() => {
          if (r.startGen === gen && !this.closing) ready();
        });
      },
      (err: unknown) => {
        if (r.startGen !== gen) return;
        r.starting = false;
        r.startPromise = null;
        if (err instanceof OpenElsewhere) {
          if (chat.state === 'starting') chat.state = 'idle'; // until its card shows what it does there
          this.saveChat(chat);
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (!this.closing && isSessionLoadError(err) && this.fallbackGeminiCopy(chat, r)) {
          this.ensureProcess(chat);
          return;
        }
        const text = `Could not start: ${msg}`;
        this.log(`${this.who(chat.id, chat)} could not start: ${factsIn(String(err), 'in the chat')}`);
        this.transcript(chat.id, { type: 'error', text });
        chat.state = 'crashed';
        this.letGo(chat, r);
        this.saveChat(chat);
        this.notify(chat, `${chat.name} could not start`, text);
        this.failPending(chat.id, `"${chat.name}" could not start.`);
        if (isAuthError(String(err))) this.auth.onAuthError(chat);
      },
    )
      .catch((err: unknown) => this.log(`starting ${this.who(chat.id, chat)} failed: ${appError(err)}`));
  }

  // A CLI on a screen that has not begun may ask something first: its chat only starts until then, whatever waits for it.
  private begun(r: Runtime): boolean {
    return !r.proc?.screen || r.proc.sessionOpened !== false;
  }

  // One that was started again goes back to what it was.
  private showStarted(chat: Chat, r: Runtime): void {
    if (chat.state === 'starting' && this.begun(r)) {
      chat.state = r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : r.inTurn ? 'working' : chat.unread ? 'finished_unread' : 'idle';
      if (r.inTurn) chat.step = this.stepNow(chat, r);
    }
    this.saveChat(chat);
  }

  // Of a chat in a turn. While the user has to act on its screen it does nothing else: no step, so nothing reads "Thinking".
  private stepNow(chat: Chat, r: Runtime): Chat['step'] {
    return chat.screenWaits ? null : ([...r.calls.values()].at(-1) ?? { text: this.begun(r) ? 'Thinking' : 'Starting', since: this.iso() });
  }

  // What was set while the CLI started, which it was not started with. Null: nothing. No turn begins before it counts.
  private setLate(chat: Chat, r: Runtime, proc: ChatProcess, runs: Pick<Chat, 'model' | 'effort' | 'permissionMode'>): Promise<void> | null {
    const { model, effort, permissionMode } = chat;
    const set = [
      ...(model !== runs.model ? [() => proc.setModel(model)] : []),
      ...(effort && effort !== runs.effort ? [() => proc.setEffort(effort)] : []),
      ...(permissionMode !== runs.permissionMode ? [() => proc.setPermissionMode(permissionMode)] : []),
    ];
    if (!set.length) return null;
    return Promise.all(set.map((apply) => apply()))
      .then((done) => {
        if (done.includes('restart')) r.restart = true;
      })
      .catch((err: unknown) => this.log(`setting what changed while ${this.who(chat.id, chat)} started failed: ${appError(err)}`))
      .then(() => (r.proc === proc ? (this.setLate(chat, r, proc, { model, effort, permissionMode }) ?? undefined) : undefined));
  }

  private onProcessEvent(chatId: Id, proc: ChatProcess, event: ChatProcessEvent): void {
    const chat = this.chats.get(chatId);
    const r = this.runtimes.get(chatId);
    if (!chat || !r || r.proc !== proc) return;
    this.sign(chat, r);
    switch (event.type) {
      case 'alive':
        return;
      case 'started':
        if (!r.starting) this.showStarted(chat, r);
        return;
      case 'unreadable':
        this.unreadable.got(chat, event.lines, proc.screen ? 'screen' : 'plain');
        return;
      case 'works':
        this.tookUp(chat, r);
        return;
      case 'compacted':
        this.setTold(chat, RULES_UNSURE);
        return;
      case 'agents_rest':
        if (r.agents.stop()) this.showAgents(chat, r);
        return;
      case 'session':
        if (chat.sessionId !== event.sessionId) this.newSession(chat, r, event.sessionId, !!event.branched);
        return;
      case 'typed':
        this.onTyped(chat, r, event.text);
        return;
      case 'request_closed': {
        if (r.userQuestions.delete(event.requestId)) {
          if (event.answer) this.userSpoke(chat, r);
          this.transcript(chatId, { type: 'question_answered', requestId: event.requestId, text: event.answer || 'Closed on its screen.' });
        }
        if (r.permissionRequests.delete(event.requestId)) this.transcript(chatId, { type: 'permission_closed', requestId: event.requestId });
        this.afterAnswer(chat, r);
        return;
      }
      case 'settings': {
        if (event.model) chat.model = this.modelOf(chat, event.model);
        if (event.effort) Object.assign(chat, { effort: event.effort, effortByUser: true });
        if (event.permissionMode) this.setMode(chat, event.permissionMode);
        this.saveChat(chat);
        return;
      }
      case 'waits':
        // agy's own questions come with what it wants to do.
        if (event.why) this.log(`${this.who(chatId)} waits for the user: ${event.why.replace(/^(It asks (?:you|for your permission)): .*/s, '$1 on its screen.')}`);
        else if (chat.screenWaits) this.log(`${this.who(chatId)} waits for the user no more`);
        chat.screenWaits = event.why;
        // Once the user did it, what the chat does shows again.
        if (event.why) chat.step = null;
        else if (r.inTurn && ['working', 'starting'].includes(chat.state) && !chat.step) chat.step = this.stepNow(chat, r);
        this.saveChat(chat);
        if (event.why) this.notify(chat, `${chat.name} needs you`, event.why);
        return;
      case 'item':
        // The core writes the items it knows better: user_text (with the sender) and turn_end (with usage).
        if (event.item.type === 'user_text' || event.item.type === 'turn_end') return;
        if (event.item.type === 'assistant_text' || event.item.type === 'thinking') this.dropLive(chatId, event.item.type);
        else if (event.item.type === 'tool_call' && !event.item.subagentOf) this.dropLive(chatId);
        this.transcript(chatId, event.item);
        this.followStep(chat, r, event.item);
        if (r.agents.follow(event.item)) this.showAgents(chat, r);
        if (event.item.type === 'tool_call') {
          r.toolNames.set(event.item.callId, event.item.name);
          r.lastStep = { name: event.item.name, ok: null, refused: false };
        } else if (event.item.type === 'tool_result') {
          const name = r.toolNames.get(event.item.callId);
          if (name) {
            const refused = r.lastStep?.name === name && r.lastStep.refused;
            r.lastStep = { name, ok: event.item.ok, refused: refused || (!event.item.ok && /\b(denied|refused|not allowed)\b/i.test(event.item.text)) };
          }
        } else if (event.item.type === 'error' && r.lastStep && event.item.text.startsWith(`Refused ${r.lastStep.name}`)) {
          r.lastStep.refused = true;
        }
        if (event.item.type === 'error' && isAuthError(event.item.text)) this.auth.onAuthError(chat);
        if (event.item.type === 'permission_request') {
          r.permissionRequests.add(event.item.requestId);
          // The adapters report the state first, which shows it already: one notification, not two.
          if (!r.needsPermission) this.showPermission(chat, r);
          else this.syncLocalSlotForTurn(chat, r);
        } else if (event.item.type === 'question') {
          r.userQuestions.set(event.item.requestId, event.item.questions);
          // An open permission request shows first; the question shows once it is answered.
          if (!r.needsPermission) {
            chat.state = 'asked_you';
            this.saveChat(chat);
          }
          this.syncLocalSlotForTurn(chat, r);
          const first = event.item.questions[0]?.question ?? 'It waits for your answer.';
          this.notify(chat, `${chat.name} asked you`, first);
        } else if (event.item.type === 'tool_call' && chat.taskId && EDIT_TOOL.test(event.item.name)) {
          const input = (event.item.input ?? {}) as Record<string, unknown>;
          const file = [input.file_path, input.notebook_path, input.filePath, input.path, input.Path, input.TargetFile, input.AbsolutePath].find(
            (x): x is string => typeof x === 'string' && x.length > 0,
          );
          if (file) r.edited.push(file);
        }
        return;
      case 'state':
        if (event.state === 'needs_permission') {
          if (!r.needsPermission) this.showPermission(chat, r);
          return;
        }
        if (!r.inTurn) {
          // On a screen it says so with 'typed', and that is a turn.
          if (chat.runs !== 'plain') return;
          const ends = r.aside && event.state === 'idle';
          if (ends && r.over?.news) r.over.news = this.store.lastTranscriptItem(chatId, 'assistant_text')?.text ?? r.over.news;
          r.aside = event.state === 'working';
          return this.betweenTurns(chat, r);
        }
        if (event.state === 'idle' || chat.waitingFor || r.needsPermission || r.userQuestions.size || !this.begun(r)) return;
        chat.state = event.state;
        this.saveChat(chat);
        return;
      case 'turn_end':
        // One turn_end per prompt(): a stray one must never answer a waiting ask.
        if (!r.inTurn) {
          this.log(`${this.who(chatId)} sent a turn_end outside a turn; dropped`);
          return;
        }
        if (chat.sessionId && event.usage.sessionCostUsd != null) this.store.putSessionCost(chat.sessionId, event.usage.sessionCostUsd);
        this.dropLive(chatId);
        // The turn's end is written before anything that follows it.
        this.transcript(chatId, {
          type: 'turn_end',
          costUsd: event.usage.costUsd,
          inputTokens: event.usage.inputTokens,
          outputTokens: event.usage.outputTokens,
          ...cutAs(r.hitLimit || chat.state === 'account_limit' ? 'limit' : r.interrupting || event.error === INTERRUPTED_HERE ? 'interrupted' : r.refusalStopped ? 'stopped' : event.error ? 'error' : null),
        });
        this.onTurnEnd(chat, r, event);
        if (chat.taskId) {
          // Only the coder's turns (its subagents' edits come through it) say where the code is.
          const edited = r.edited;
          r.edited = [];
          void this.checkCode(chat.taskId, this.tasks.get(chat.taskId)?.coderChatId === chat.id ? edited : null);
        }
        return;
      case 'commands': {
        r.refusedCommands = refusals(event.commands);
        const commands = usableCommands(event.commands);
        if (JSON.stringify(commands) !== JSON.stringify(chat.commands)) {
          chat.commands = commands;
          this.saveChat(chat);
        }
        return;
      }
      case 'image_input':
        if (chat.imageInput !== event.supported) {
          chat.imageInput = event.supported;
          this.saveChat(chat);
        }
        return;
      case 'limits': {
        this.recordLimits(chat.accountId, event.fiveHour, event.weekly, this.now());
        // Turn readings are the main source for Claude: push back the standalone poll timer when a turn reports limits.
        if (this.adapters[this.accountOf(chat).provider]?.readLimits && !this.limitsUnsupported.has(chat.accountId)) {
          this.armLimitsTimer(chat.accountId, 'poll', this.limitsPoll.intervalMs);
        }
        return;
      }
      case 'account_limit': {
        const limitModel = event.model ?? null;
        const resetsAt = event.resetsAt ?? this.knownLimitReset(chat.accountId, limitModel);
        r.limitNamed = resetsAt && Date.parse(resetsAt) > this.now() ? Date.parse(resetsAt) : null;
        r.refusedAt.set(chat.accountId, this.now());
        if (r.tryAt) r.tryAt = this.now() + this.limitRetryMs; // the app's own try did no work
        else if (r.startAt && r.startAt <= this.now()) r.limitTold = false; // it worked for a while: a new limit is news
        if (limitModel) this.recordModelBlocked(chat.accountId, limitModel, resetsAt);
        else this.recordBlocked(chat.accountId, resetsAt);
        r.triedAccounts.add(chat.accountId);
        if (!resetsAt) {
          const account = this.accounts.get(chat.accountId);
          if (account) void this.refreshLimits(account);
        }
        const canHandover =
          !r.stopping &&
          !r.interrupting &&
          chat.state !== 'stopped' &&
          !chat.openElsewhere &&
          !this.doneText(chat) &&
          this.handoverEnabled(chat);
        if (canHandover && this.heldByMerge(chat)) {
          const msg = `The task is being merged: "${chat.name}" waits to move until the merge is done.`;
          r.moveAfterMerge = true;
          this.setLimit(chat, r, resetsAt, r.inTurn && !r.given, msg, limitModel);
          this.transcript(chatId, { type: 'note', text: 'The task is being merged; waiting to move to another account until the merge is done.' });
          this.failPending(chatId, msg);
          return;
        }
        if (r.inTurn && canHandover) {
          // Hold waiters until turn_end so automatic handover can move the chat without prematurely failing asks.
          r.hitLimit = { resetsAt, model: limitModel, cut: !r.given, given: r.given ? [...r.given] : null };
          return;
        }
        // Handover is off (or not eligible): everything waiting on this chat is answered now, not when the limit resets.
        this.setLimit(chat, r, resetsAt, r.inTurn && !r.given, undefined, limitModel);
        this.failPending(chatId, this.limitText(chat)!);
        return;
      }
      case 'exit': {
        if (proc.pid) this.store.dropProcess(proc.pid);
        this.letGo(chat, r);
        this.settleFork(chat);
        if ((event.byUser || event.asked) && !r.stopping) {
          r.hitLimit = null;
          void this.stopChat(chat, `The user ended "${chat.name}".`); // ends its turn at once
          this.transcript(chatId, { type: 'note', text: event.byUser ? ENDED_HERE : 'It was closed at its question on its screen, before it had started. Write to it to start it again.' });
          return;
        }
        const hitBeforeEnd = !r.stopping ? r.hitLimit : null;
        r.hitLimit = null;
        const wasInTurn = r.inTurn;
        r.inTurn = false;
        r.sendingBrief = false;
        r.lastStep = null;
        r.toolNames.clear();
        this.dropLive(chatId);
        const neverOpened = proc.sessionOpened === false && !event.signal && event.code !== 0;
        if (!r.stopping && !hitBeforeEnd && neverOpened && !isAuthError(event.error ?? '') && this.fallbackGeminiCopy(chat, r)) {
          this.clearPermissions(r);
          this.clearStep(chat, r);
          r.turnEnded?.();
          r.given = null;
          this.restore(chat);
          if (wasInTurn) {
            const last = r.queue.findLast((d) => !d.shell);
            if (last) last.restored = false;
          }
          this.ensureProcess(chat);
          return;
        }
        if (wasInTurn && hitBeforeEnd) this.endsCut(chatId, 'limit');
        if (hitBeforeEnd) {
          // The CLI exited between account_limit and turn_end: still hand over the cut turn cleanly instead of crashing.
          this.clearPermissions(r);
          this.clearStep(chat, r);
          const activeJobs = r.jobs.filter((j) => j.active);
          for (const j of activeJobs) j.active = false;
          const held: HeldTurn = {
            resetsAt: hitBeforeEnd.resetsAt,
            model: hitBeforeEnd.model,
            cut: hitBeforeEnd.cut,
            given: hitBeforeEnd.given,
            turnWaiters: r.turnWaiters.splice(0),
            questions: r.questions.splice(0),
            during: r.during.splice(0),
            sentNow: r.sentNow.splice(0),
            activeJobs,
            turnFor: r.turnFor,
            fromAccountName: this.accountOf(chat).name,
          };
          r.given = null;
          r.heldHandover = held;
          this.saveChat(chat);
          r.turnEnded?.();
          void this.handoverAfterCut(chat, held).catch((err: unknown) => this.handoverBroke(chat, held, err));
          return;
        }
        this.releaseLocalSlot(chat.id, chat.accountId);
        this.clearPermissions(r, 'You crashed');
        this.clearStep(chat, r);
        r.turnEnded?.();
        if (r.stopping) return;
        this.leaveAsks(chat, r, 'crashed');
        chat.state = 'crashed';
        chat.waitingFor = null;
        this.saveChat(chat);
        const text = event.error ?? `The process ended with code ${event.code ?? 'unknown'}.`;
        if (wasInTurn) this.endsCut(chatId, 'error');
        this.transcript(chatId, { type: 'error', text });
        this.notify(chat, `${chat.name} crashed`, text);
        this.failPending(chatId, `"${chat.name}" crashed before it answered.`);
        if (event.error && isAuthError(event.error)) this.auth.onAuthError(chat);
        return;
      }
    }
  }

  // The engine uses this process no more: it has ended, failed to start, or is being ended.
  // Always releases any local concurrency slot or queue entry so no path can strand an account.
  private letGo(chat: Chat, r: Runtime): void {
    r.unsubscribe?.();
    r.unsubscribe = null;
    r.proc = null;
    r.restart = false;
    this.unreadable.ended(chat);
    this.screens.ended(chat.id);
    chat.runs = chat.screenWaits = null;
    // It had not begun: nothing would say any more that it has.
    if (chat.state === 'starting') chat.state = chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
    r.aside = false;
    if (chat.step?.text.startsWith('Waiting for ')) this.showStep(chat, null);
    this.releaseLocalSlot(chat.id);
    if (r.agents.stop()) this.showAgents(chat, r);
    if (r.over) this.settleSoon(chat, r);
  }

  // Ends the chat's CLI and continues its session in a new one, with what the chat's settings say now.
  private restartProcess(chat: Chat, r: Runtime): void {
    const proc = r.proc!;
    this.letGo(chat, r);
    r.killed = Promise.all([r.killed, this.end(chat.id, proc)]);
    this.ensureProcess(chat);
  }

  private restartIfFree(chat: Chat, r: Runtime): boolean {
    if (!r.restart || !r.proc || this.atWork(r) || r.interrupting || this.closing || r.proc.canRestart?.() === false) return false;
    this.restartProcess(chat, r);
    return true;
  }

  private saveHandoff(chatId: Id, handoff: ChatHandoff | null): void {
    if (!handoff) {
      this.store.dropHandoff(chatId);
      return;
    }
    const clean: ChatHandoff = {};
    if (handoff.fork) clean.fork = handoff.fork;
    if (handoff.geminiCopy) clean.geminiCopy = handoff.geminiCopy;
    if (handoff.geminiPlan) clean.geminiPlan = handoff.geminiPlan;
    if (handoff.geminiLeft?.length) clean.geminiLeft = handoff.geminiLeft;
    if (handoff.brief) Object.assign(clean, { brief: handoff.brief, briefSource: handoff.briefSource });
    if (clean.fork || clean.geminiCopy || clean.geminiPlan || clean.geminiLeft || clean.brief) this.store.putHandoff(chatId, clean);
    else this.store.dropHandoff(chatId);
  }

  // Undoes any unfinished write-ahead Gemini copy plan left behind if the engine crashed mid-move.
  private undoPendingGeminiPlan(chatId: Id): void {
    const handoff = this.store.handoff(chatId);
    if (!handoff?.geminiPlan) return;
    undoGeminiPlan(handoff.geminiPlan);
    const { geminiPlan: _dropped, ...rest } = handoff;
    this.saveHandoff(chatId, rest);
  }

  // Falls back from a copied Gemini session to the prebuilt summary when agy cannot open the copied conversation.
  private fallbackGeminiCopy(chat: Chat, r: Runtime): boolean {
    const handoff = this.store.handoff(chat.id);
    const copy = handoff?.geminiCopy;
    if (!copy) return false;
    removeGeminiCopy(copy.copiedDbPath, copy.copiedBrainPath, copy.sourceDbPath);
    restoreGeminiAside(copy.aside);
    this.saveHandoff(chat.id, {
      ...(handoff.geminiLeft?.length ? { geminiLeft: handoff.geminiLeft } : {}),
      ...(copy.fallbackBrief ? { brief: copy.fallbackBrief, briefSource: copy.briefSource } : {}),
    });
    chat.sessionId = null;
    chat.contextTokens = null;
    if (chat.moved) chat.moved = { ...chat.moved, mode: 'brief' };
    r.nudged.knew.clear();
    this.saveChat(chat);
    const targetName = this.accounts.get(chat.accountId)?.name ?? 'the new account';
    this.transcript(chat.id, { type: 'note', text: `Could not open the copied Gemini session on ${targetName}; continuing fresh with a summary.` });
    this.log(`${this.who(chat.id)} fell back from copied Gemini session to summary on ${targetName}`);
    return true;
  }

  // Removes a staged fork copy and clears chat_handoff.fork only once the forked session's own .jsonl is on disk.
  private settleFork(chat: Chat): boolean {
    const handoff = this.store.handoff(chat.id);
    const fork = handoff?.fork;
    if (!handoff || !fork?.forkedSessionId) return false;
    const account = this.accounts.get(chat.accountId);
    if (!account || !hasTranscript(claudeConfigRoot(account, this.home), fork.forkedSessionId)) return false;
    removeStagedFork(fork.stagedPath, fork.sourcePath);
    this.saveHandoff(chat.id, {
      ...(handoff.brief ? { brief: handoff.brief, briefSource: handoff.briefSource } : {}),
      ...(handoff.geminiLeft?.length ? { geminiLeft: handoff.geminiLeft } : {}),
    });
    return true;
  }

  // The first session of a chat, an expected fork, or one the user went to on its screen (/clear, /resume, /branch).
  private newSession(chat: Chat, r: Runtime, sessionId: string, branched = false): void {
    const holder = this.holder(chat.accountId, sessionId);
    const project = this.outWithProject(chat.accountId, sessionId);
    if (holder || project) {
      // Two chats on one session would write over each other.
      const where = holder ? `is the chat "${holder.name}" in this app: open it there` : `belongs to the removed project "${project!.name}": add its repository again to bring it back`;
      this.transcript(chat.id, { type: 'note', text: `That session ${where}. This chat went back to its own.` });
      this.cutTurn(chat, r, `"${chat.name}" was started again.`);
      this.restartProcess(chat, r);
      return;
    }
    const handoff = this.store.handoff(chat.id);
    if (handoff?.fork) {
      // Expected --fork-session: keep the handoff until the new session's .jsonl is actually on disk.
      chat.sessionId = sessionId;
      this.saveChat(chat);
      this.store.putHandoff(chat.id, { ...handoff, fork: { ...handoff.fork, forkedSessionId: sessionId } });
      this.settleFork(chat);
      return;
    }
    if (chat.sessionId) {
      if (branched) {
        this.transcript(chat.id, { type: 'note', text: 'You branched this session on its screen: it still knows everything above.' });
      } else {
        this.transcript(chat.id, { type: 'note', text: 'You went to another session on its screen: what is above is not in its context any more.' });
        chat.contextTokens = null;
        this.setTold(chat, RULES_UNSURE);
      }
    }
    chat.sessionId = sessionId;
    if (!branched) {
      r.nudged.knew.clear(); // nothing of it is in this session
      r.contextWarned75 = false;
    }
    this.saveChat(chat);
  }

  // A turn whose process the app ends itself.
  private cutTurn(chat: Chat, r: Runtime, why: string): void {
    if (!r.inTurn) return;
    r.inTurn = false;
    r.sendingBrief = false;
    r.refusalStopped = false;
    r.cut = r.turn;
    this.releaseLocalSlot(chat.id, chat.accountId);
    this.dropLive(chat.id);
    this.clearPermissions(r);
    this.clearStep(chat, r);
    this.failPending(chat.id, why);
  }

  // The model the CLI names, by the id the app's menus use for it.
  private modelOf(chat: Chat, { id, label }: { id: string; label: string | null }): string {
    const { models } = this.accountOf(chat);
    return (models.find((m) => m.id === id) ?? models.find((m) => label && m.label.toLowerCase() === label.toLowerCase()))?.id ?? id;
  }

  private isOtherProviderModel(account: Account, model: string): boolean {
    if (!model || model === 'default' || account.models.some((m) => m.id === model)) return false;
    for (const other of this.accounts.values()) {
      if (other.provider !== account.provider && other.models.some((m) => m.id === model)) return true;
    }
    return false;
  }

  private defaultModelFor(account: Account, rules: MergedRules): string {
    const listed = account.models;
    if (listed.length) {
      const localDefault =
        account.provider === 'local' && account.local?.defaultModel
          ? listed.find((m) => m.id === account.local!.defaultModel)?.id
          : undefined;
      return rules.defaults.model && listed.some((m) => m.id === rules.defaults.model)
        ? rules.defaults.model
        : (localDefault ?? listed[0]!.id);
    }
    return (account.provider === 'local' ? account.local?.defaultModel : null) || 'default';
  }

  private resolveModelAndEffort(
    account: Account,
    rules: MergedRules,
    wantedModel: string | null,
    wantedEffort: Effort | null,
    checkOtherProviderWhenListed = true,
  ): { model: string; effort: Effort | null } {
    const listed = account.models;
    const raw = wantedModel?.trim() || '';
    let model: string;
    if (!raw) model = this.defaultModelFor(account, rules);
    else if (raw === 'default') model = listed.some((m) => m.id === 'default') ? 'default' : this.defaultModelFor(account, rules);
    else if ((!listed.length || checkOtherProviderWhenListed) && this.isOtherProviderModel(account, raw)) model = this.defaultModelFor(account, rules);
    else model = raw;
    const effort = account.provider === 'local' || !wantedEffort || !listed.length ? null : effortUpTo(wantedEffort, account, model);
    return { model, effort };
  }

  private setMode(chat: Chat, mode: PermissionMode): void {
    chat.permissionMode = mode;
    for (const asker of this.runtimes.values()) {
      for (const [id, p] of [...asker.pairs]) {
        const target = this.chats.get(p.to);
        if (p.tool === GIVE_WORK && (!target || permissionRank(p.from.permissionMode) >= permissionRank(target.permissionMode))) {
          this.answerPair(asker, id, true, false);
        }
      }
    }
  }

  private onTurnEnd(chat: Chat, r: Runtime, { resultText, earlierText, error, usage }: Extract<ChatProcessEvent, { type: 'turn_end' }>): void {
    this.settleFork(chat);
    const { contextTokens, contextWindow } = usage;
    if (r.hitLimit) {
      const hit = r.hitLimit;
      r.hitLimit = null;
      r.inTurn = false;
      r.sendingBrief = false;
      r.lastStep = null;
      r.toolNames.clear();
      this.clearPermissions(r);
      this.clearStep(chat, r);
      const at = this.now();
      chat.lastTurnAt = new Date(at).toISOString();
      if (contextTokens != null) chat.contextTokens = contextTokens;
      if (contextWindow != null) this.reportedWindow(chat, contextWindow);
      if (!(!hit.resetsAt && this.limitReads.has(chat.accountId))) this.scheduleLimitsRefresh(chat.accountId);
      const activeJobs = r.jobs.filter((j) => j.active);
      for (const j of activeJobs) j.active = false;
      const held: HeldTurn = {
        resetsAt: hit.resetsAt,
        model: hit.model,
        cut: hit.cut,
        given: hit.given,
        turnWaiters: r.turnWaiters.splice(0),
        questions: r.questions.splice(0),
        during: r.during.splice(0),
        sentNow: r.sentNow.splice(0),
        activeJobs,
        turnFor: r.turnFor,
        fromAccountName: this.accountOf(chat).name,
      };
      r.given = null;
      r.heldHandover = held;
      this.saveChat(chat);
      r.turnEnded?.();
      void this.handoverAfterCut(chat, held).catch((err: unknown) => this.handoverBroke(chat, held, err));
      return;
    }
    r.inTurn = false;
    const refusalStopped = r.refusalStopped;
    r.refusalStopped = false;
    r.turnRefusals = 0;
    this.releaseLocalSlot(chat.id, chat.accountId);
    if (error) {
      this.log(`${this.who(chat.id)}: its turn broke off: ${factsIn(error, 'in the chat')}`);
      r.cut = r.turn;
      r.failed = new Set([...(r.given ?? []), ...r.sentNow.map((d) => d.messageId)]);
      if (isAuthError(error)) this.auth.onAuthError(chat);
    }
    if (error || r.interrupting || refusalStopped) {
      r.given = null;
      r.sendingBrief = false;
    } else this.tookUp(chat, r);
    this.clearPermissions(r);
    this.clearStep(chat, r);
    const at = this.now();
    chat.lastTurnAt = new Date(at).toISOString();
    chat.warmUntil = this.accountOf(chat).provider === 'claude' ? new Date(at + WARM_MS).toISOString() : null;
    if (contextTokens != null) chat.contextTokens = contextTokens;
    if (contextWindow != null) this.reportedWindow(chat, contextWindow);
    const localCtx = this.localContextState(chat);
    if (localCtx && localCtx.pct >= LOCAL_CONTEXT_WARN_PCT) {
      if (!r.contextWarned75) {
        r.contextWarned75 = true;
        const usedK = Math.round(localCtx.tokens / 1000);
        const capK = Math.round(localCtx.window / 1000);
        this.transcript(chat.id, {
          type: 'note',
          text: `Context is at ${localCtx.pct}% (${usedK}k / ${capK}k). Start fresh with a summary soon; from ${LOCAL_CONTEXT_BLOCK_PCT}% other chats will stop sending new work here.`,
        });
      }
    } else if (localCtx && localCtx.pct < LOCAL_CONTEXT_WARN_PCT) {
      r.contextWarned75 = false;
    }
    // Only a turn for the user (or a chat that no other one manages, going on with its own job) is news for the user.
    const forUser = r.turnFor === 'user' || (r.turnFor === 'own' && (!chat.parentId || !!(this.chats.get(chat.parentId) ?? this.removed.get(chat.parentId))?.found));
    const limited = this.limitText(chat) !== null;
    if (!limited) r.limitTold = false;
    if (!error && !limited) {
      // A successful turn with this model proves its model-only limit on this account is no longer blocking.
      const modelKey = this.chatModelKey(chat);
      if (modelKey && isModelFull(this.limits.get(chat.accountId), modelKey, this.now()).full) {
        this.clearModelBlocked(chat.accountId, modelKey);
      }
    }
    if (!(limited && !chat.limitResetsAt && this.limitReads.has(chat.accountId))) this.scheduleLimitsRefresh(chat.accountId);
    // A turn that ended on a ticket has not finished the job: it waits for that answer and wakes with it.
    const waiting = r.outgoing.filter((a) => !a.done && !a.parked).at(-1)?.to ?? null;
    const goesOn = !limited && (!!r.over || r.agents.working > 0); // its agents do, or what they brought back does
    chat.state = limited ? 'account_limit' : r.needsPermission ? 'needs_permission' : waiting ? 'waiting_for_chat' : goesOn ? 'working' : forUser || chat.unread ? 'finished_unread' : 'idle';
    chat.waitingFor = waiting;
    if (forUser && !waiting && !goesOn) chat.unread = true;
    this.saveChat(chat);
    if (goesOn) this.betweenTurns(chat, r, forUser && !waiting);
    else if (r.over) this.settleSoon(chat, r);
    // A turn with no text gives the asker a note from the app, not an empty answer.
    const answer = resultText.trim()
      ? resultText
      : refusalStopped
        ? `Stopped this turn after ${LOCAL_MAX_TURN_REFUSALS} refused requests.`
        : error
          ? `${chat.name}'s turn ended with an error: ${error}`
          : this.noReplyText(chat, r);
    // A message read during the turn can come after the turn's own answer: the askers get both texts.
    const whole = quoteMarkers([earlierText, resultText].filter((t) => t?.trim()).join('\n\n') || answer);
    r.lastStep = null;
    r.toolNames.clear();

    // The turn's result answers every ask it was started for or goes on with, and any circle question the chat ended its
    // turn without asking back; not yet those it can only answer with what an ask of this turn still brings.
    const replied = !!(earlierText?.trim() || resultText.trim());
    const answered = this.finishJobs(chat, r, whole, replied);
    // An asker that gets this result in a live call needs no ticket wake with the same text.
    const live = new Set(answered.filter((a) => a.call).map((a) => a.from));
    for (const rec of answered) {
      if (error) {
        const local = this.onlyAnswers(chat); // its server's error can hold what the model wrote
        if (replied || local) (rec.said ??= []).push(whole);
        this.failAsk(rec, `"${chat.name}" ended its turn with an error${local ? '.' : `: ${error}`}`);
        continue;
      }
      if (!replied) this.sendHeld(rec);
      const same = rec.call ? answered.filter((a) => a.from === rec.from) : [rec];
      const said = new Set(same.flatMap((a) => a.said ?? []));
      const text = said.size ? `[Before it had every answer it waited for]\n${[...said].join('\n\n')}\n\n[Then, its final reply]\n${whole}` : whole;
      const missing = [...new Set(same.flatMap((a) => a.missing ?? []))];
      this.answerAsk(rec, chat, [text, ...missing].join('\n\n'), { wake: !(rec.call === null && live.has(rec.from)) });
    }
    // A question it read during the turn and left is its next turn.
    for (const { rec, d } of r.during.splice(0)) {
      if (rec.done) continue;
      rec.resumes = [];
      this.setMessageStatus(d.messageId, 'queued');
      r.queue.push({ ...d, text: `${d.text}\n\n[From the app] This question was left during an earlier turn. Now it is this turn's job: the reply you end this turn with is the answer.` });
    }
    if (error && !r.interrupting) {
      r.sentNow = [];
      this.restore(chat);
    }
    if (!r.interrupting) {
      this.tellsRead(r);
      // A turn that ended on a ticket has not finished what it was told: the turn that reads that answer replies.
      const end = error ? { why: `"${chat.name}" ended its turn with an error${this.onlyAnswers(chat) ? '.' : `: ${error}`}` } : { text: whole };
      if (error || !this.awaitsAnswer(r)) this.replyToTells(chat, r, end, new Set(answered.map((a) => a.from)));
    }
    r.turnEnded?.();

    this.restartIfFree(chat, r);
    if (limited) return; // nothing new starts on it until the limit clears
    if (forUser && !r.commandTurn && !waiting && !r.interrupting) {
      if (goesOn && r.over) r.over.news = answer;
      else this.notify(chat, `${chat.name} finished`, answer.slice(0, 200));
    }
    this.drain(chat.id);
  }

  // The asks this turn's end answers. Those that need the answer to an ask of this turn (or of the turns before it for the
  // same job) stay, with what the turn replied. One whose own answer is needed for that is answered now: else both wait.
  // An ask that is still a live call holds nobody (its answer ends that call and starts no turn), nor does one to a chat
  // that gives no sign: it may hang for ever. If it goes quiet later, the notice starts a turn that comes here again.
  private finishJobs(chat: Chat, r: Runtime, reply: string, hasReply: boolean): AskRec[] {
    const unread = new Set(r.queue.map((d) => d.answerTo));
    const awaited = (a: AskRec) => unread.has(a) || (!a.done && !a.call && a.from === chat.id);
    const quiet = (a: AskRec) => !a.done && !!this.chats.get(a.to)?.quietSince;
    const jobs = r.jobs.filter((j) => j.active);
    jobs.push({ askers: [...r.turnWaiters, ...r.questions], needs: [], active: true, turnFor: r.turnFor });
    r.jobs = r.jobs.filter((j) => !j.active);
    r.turnWaiters = [];
    r.questions = [];
    const answered: AskRec[] = [];
    for (const job of jobs) {
      const needs = [...new Set([...job.needs, ...r.opened])].filter(awaited);
      const open = job.askers.filter((a) => !a.done);
      const held = needs.every(quiet) ? [] : open.filter((a) => !needs.some((n) => this.needsAnswer(n, a)));
      answered.push(...open.filter((a) => !held.includes(a)));
      const missing = [...new Set(needs.filter(quiet).map((a) => a.to))].map((id) => this.missingText(this.chats.get(id)!, chat));
      if (missing.length) for (const a of open.filter((x) => !held.includes(x))) a.missing = missing;
      if (!held.length) continue;
      if (hasReply) for (const a of held) (a.said ??= []).push(reply);
      r.jobs.push({ askers: held, needs, active: false, turnFor: job.turnFor });
    }
    r.opened = [];
    return answered;
  }

  private missingText(quiet: Chat, waits: Chat): string {
    return `[From the app] "${quiet.name}" has given no sign since ${this.clock(quiet.quietSince!)}, so this is without its answer; its answer still goes to "${waits.name}".`;
  }

  private clock(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // Can `ask` be answered only after `other` is?
  private needsAnswer(ask: AskRec, other: AskRec): boolean {
    const seen = new Set<AskRec>();
    const stack = [ask];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === other) return true;
      if (seen.has(cur) || cur.done) continue;
      seen.add(cur);
      const t = this.runtimes.get(cur.to);
      if (!t) continue;
      stack.push(...t.outgoing.filter((a) => a.call), ...t.jobs.filter((j) => !j.active && j.askers.includes(cur)).flatMap((j) => j.needs));
    }
    return false;
  }

  // The chat reads news on this ask of its own in its current turn: that turn goes on with the jobs that waited for it.
  // Between turns only a call left running (a subagent's) gets an answer, and no turn follows: what waited for nothing
  // else is answered with what the chat replied.
  private goesOn(chatId: Id, ask: AskRec): void {
    const r = this.runtimes.get(chatId);
    const chat = this.chats.get(chatId);
    for (const j of r?.jobs.filter((x) => x.needs.includes(ask)) ?? []) {
      if (r!.inTurn) {
        j.active = true;
        continue;
      }
      j.needs = j.needs.filter((a) => a !== ask);
      if (j.needs.length || !chat) continue;
      r!.jobs = r!.jobs.filter((x) => x !== j);
      for (const a of j.askers) this.answerAsk(a, chat, a.said?.join('\n\n') ?? `${chat.name} ended its turn without a reply.`);
    }
  }

  // The chat's model went on after what it was given: all of it counts as delivered.
  private tookUp(chat: Chat, r: Runtime): void {
    r.failed.clear();
    // Work clears what limits did to it before, but an account that was full a moment ago is not tried again at once.
    r.triedAccounts = new Set([...r.refusedAt].flatMap(([id, at]) => (at > this.now() - this.limitRetryMs ? [id] : [])));
    r.tryAt = 0;
    r.cutWaits = false;
    if (r.given && r.telling !== null) {
      this.setTold(chat, r.telling);
      r.shown.delete(r.telling);
      r.telling = null;
    }
    if (r.sendingBrief) {
      r.sendingBrief = false;
      const handoff = this.store.handoff(chat.id);
      if (handoff?.brief) {
        const { brief: _dropped, ...rest } = handoff;
        this.saveHandoff(chat.id, rest);
      }
    }
    // Once a moved Gemini chat actually takes up work on the copied session, delete any set-aside files and clear the fallback marker.
    const activeHandoff = this.store.handoff(chat.id);
    if (activeHandoff?.geminiCopy) {
      removeGeminiAside(activeHandoff.geminiCopy.aside);
      const curAcc = this.accounts.get(chat.accountId);
      const curHome = curAcc?.provider === 'gemini' ? realPath(geminiHome(curAcc, this.home)) : null;
      const remainingLeft = activeHandoff.geminiLeft?.filter((x) => !(curHome && chat.sessionId && x.accountHome === curHome && x.sessionId === chat.sessionId));
      const { geminiCopy: _dropped, ...rest } = activeHandoff;
      this.saveHandoff(chat.id, { ...rest, ...(remainingLeft?.length ? { geminiLeft: remainingLeft } : { geminiLeft: undefined }) });
    }
    for (const id of r.given ?? []) {
      r.shown.delete(id);
      if (this.store.getMessage(id)?.status === 'queued') this.setMessageStatus(id, 'delivered');
    }
    r.given = null;
  }

  // The user wrote to it, moved it or changed its model: what limits did to it before counts no more.
  private freshTry(r: Runtime): void {
    r.triedAccounts.clear();
    r.refusedAt.clear();
    if (r.startAt) r.limitTold = false;
    r.tryAt = r.startAt = 0;
    r.startEarly = r.cutWaits = false;
  }

  // A call of this chat, made in this turn, returns this message. A call that outlives its turn is a subagent's, or of a CLI
  // that is gone: the chat itself reads the message with its next turn.
  private handed(chat: Chat, id: Id | undefined, turn: number | undefined): void {
    const r = this.runtime(chat.id);
    if (!id) return;
    if (this.turnRuns(r, turn)) (r.given ??= []).push(id);
    else this.restore(chat, [id]);
  }

  private turnRuns(r: Runtime, turn: number | undefined): boolean {
    return r.inTurn && r.turn === turn && !r.stopping && !r.interrupting;
  }

  // The turn ended without an error, or the CLI said which of these the model has seen: the rest counts as delivered.
  private tellsRead(r: Runtime): void {
    for (const d of r.sentNow.splice(0)) this.setMessageStatus(d.messageId, 'delivered');
  }

  private noReplyText(chat: Chat, r: Runtime): string {
    const step = r.lastStep;
    if (!step) return `${chat.name} ended its turn without a reply.`;
    const how = step.refused ? 'was refused' : step.ok === false ? 'failed' : step.ok === null ? 'did not finish' : 'ran';
    return `${chat.name} ended its turn without a reply (last step: ${step.name} ${how}).`;
  }

  /* ---------- permission requests ---------- */

  // Shown whatever the chat waits on, until the user answers the last open request.
  private showPermission(chat: Chat, r: Runtime, what = 'A tool call waits for your answer.'): void {
    r.needsPermission = true;
    chat.state = 'needs_permission';
    this.saveChat(chat);
    this.syncLocalSlotForTurn(chat, r);
    this.notify(chat, `${chat.name} needs permission`, what);
  }

  // The app's own request stays open after the turn, as nothing in the CLI waits for it, unless `closes` says why not.
  private clearPermissions(r: Runtime, closes?: string): void {
    if (closes) this.leavePairs(r, closes);
    for (const w of this.heldCalls(r)) w.answer('later');
    r.permissionRequests = new Set(r.pairs.keys());
    r.needsPermission = r.pairs.size > 0;
    r.userQuestions.clear();
  }

  // The calls of this chat that wait for the user's answer to the app's own requests, also to one on another chat's card.
  private heldCalls(r: Runtime): { by: Runtime; answer: (said: 'later' | 'closed') => void }[] {
    return [...this.runtimes.values()].flatMap((x) => [...x.pairs.values()].flatMap((p) => [...p.waiting].filter((w) => w.by === r)));
  }

  // Nobody goes on with what this chat wanted to send: its requests close unanswered, and it reads why in its next turn. One
  // on another chat's card stays, without this chat. onlyHeld: just those a call of its waits on.
  private leavePairs(r: Runtime, why: string, onlyHeld = false): void {
    for (const owner of this.runtimes.values()) {
      for (const [id, p] of [...owner.pairs]) {
        const held = [...p.waiting].filter((w) => w.by === r);
        if (!p.askers.has(r) || (onlyHeld && !held.length)) continue;
        if (owner === r) {
          this.closePair(r, id, why);
          continue;
        }
        for (const w of held) w.answer('closed');
        const asker = p.askers.get(r)!;
        if (!this.onlyAnswers(asker)) this.newMessage({ from: 'app', to: asker.id, kind: 'note', text: closedText(why, id, p.question), status: 'queued' });
        p.askers.delete(r);
        this.keepAskers(p);
      }
    }
  }

  // Kept with the request on disk: after a quit the other chat reads too that it is closed.
  private keepAskers(p: PairRequest): void {
    const askers = [...p.askers.values()].filter((c) => c !== p.from).map((c) => c.id);
    p.from.openRequests = p.from.openRequests?.map((o) => (o.requestId === p.id ? { ...o, askers } : o));
    this.saveChat(p.from);
  }

  // Takes a request of the app's own back unanswered: its calls end, and the chat that showed it reads why in its next turn.
  // The other chat was not cut off: it hears it in its call, or is woken, as it was told that an answer comes.
  private closePair(r: Runtime, requestId: string, why: string): void {
    const { from, question, waiting, askers } = r.pairs.get(requestId)!;
    this.dropPair(r, requestId);
    for (const [asker, chat] of askers) {
      if (asker !== r && [...waiting].some((w) => w.by === asker)) continue;
      if (asker === r) {
        if (!this.onlyAnswers(chat)) this.newMessage({ from: 'app', to: chat.id, kind: 'note', text: closedText(why, requestId, question), status: 'queued' });
      } else {
        const walled = !this.visiblePeer(chat.accountId, from);
        this.deliver(chat, { text: `[From the app] ${closedText(walled ? why : `"${from.name}" was stopped or cut off`, requestId, question)}`, from: walled ? 'app' : from.id, waiter: null, messageId: null });
      }
    }
    for (const w of waiting) w.answer('closed');
  }

  private dropPair(r: Runtime, requestId: string): void {
    const { from } = r.pairs.get(requestId)!;
    r.pairs.delete(requestId);
    r.permissionRequests.delete(requestId);
    from.openRequests = from.openRequests?.filter((o) => o.requestId !== requestId);
  }

  // After an answer: back to what the chat does when nothing waits for the user any more.
  private afterAnswer(chat: Chat, r: Runtime): void {
    if (r.permissionRequests.size > 0) return;
    r.needsPermission = false;
    if (r.userQuestions.size > 0) {
      // Only questions are left: they show now.
      if (chat.state !== 'asked_you') {
        chat.state = 'asked_you';
        this.saveChat(chat);
      }
      return;
    }
    if (chat.state === 'needs_permission' || chat.state === 'asked_you') {
      chat.state = chat.waitingFor ? 'waiting_for_chat' : r.inTurn ? 'working' : 'idle';
      if (chat.step) chat.step.since = this.iso(); // what waited for the user runs only now
      this.saveChat(chat);
      if (!r.inTurn) this.betweenTurns(chat, r);
    }
    this.syncLocalSlotForTurn(chat, r);
  }

  // Sends the user's answer to an open question. Null answers skip it (`note`: why, or the user's own words).
  private answerUserQuestion(chat: Chat, r: Runtime, requestId: string, answers: Record<string, string> | null, text: string, note?: string): void {
    if (!r.proc) throw new Error('That chat is not running.');
    if (!r.userQuestions.has(requestId)) throw new Error('That question is not open any more.');
    r.proc.answerQuestion(requestId, answers, note);
    r.userQuestions.delete(requestId);
    if (answers || note) this.userSpoke(chat, r);
    this.transcript(chat.id, { type: 'question_answered', requestId, text });
    this.afterAnswer(chat, r);
  }

  /* ---------- what a chat does, and for how long ---------- */

  // Shown only: the chat's other fields did not change, so nothing is written.
  private showStep(chat: Chat, step: Chat['step']): void {
    chat.step = chat.screenWaits ? null : step; // see the 'waits' event
    this.emit({ type: 'chat', chat: { ...chat } });
  }

  private showAgents(chat: Chat, r: Runtime): void {
    chat.agents = r.agents.shown;
    this.emit({ type: 'chat', chat: { ...chat } });
    if (!r.inTurn) this.betweenTurns(chat, r);
  }

  private atWork(r: Runtime): boolean {
    return r.inTurn || r.aside || r.agents.working > 0;
  }

  // A chat in no turn works on while its agents do, and shows that. What needs the user shows first.
  private betweenTurns(chat: Chat, r: Runtime, unread = false): void {
    if (!r.over && !this.atWork(r)) return;
    r.over ??= { since: this.iso(), unread: false, news: null, timer: null };
    r.over.unread ||= unread;
    if (['idle', 'finished_unread'].includes(chat.state)) {
      chat.state = 'working';
      this.saveChat(chat);
    }
    const n = r.agents.working;
    const text = n ? agentsAtWork(n) : 'Thinking';
    if (chat.state === 'working' && chat.step?.text !== text) this.showStep(chat, { text, since: n ? r.over.since : this.iso() });
    this.settleSoon(chat, r);
  }

  private settleSoon(chat: Chat, r: Runtime): void {
    clearTimeout(r.over!.timer ?? undefined);
    r.over!.timer = setTimeout(() => this.store.atomic(() => this.settle(chat, r)), GOES_ON_MS);
    r.over!.timer.unref();
  }

  // Nothing of the chat works any more, and its CLI did not go on: now it has finished.
  private settle(chat: Chat, r: Runtime): void {
    const { over } = r;
    // Whatever keeps it open comes here again when it ends.
    if (!over || this.closing || this.atWork(r) || ['needs_permission', 'asked_you', 'waiting_for_chat'].includes(chat.state)) return;
    r.over = null;
    if (this.chats.get(chat.id) !== chat || ['stopped', 'crashed'].includes(chat.state)) return;
    chat.unread ||= over.unread;
    if (chat.state === 'working' || chat.state === 'idle') chat.state = chat.unread ? 'finished_unread' : 'idle';
    this.clearStep(chat, r);
    this.saveChat(chat);
    if (over.news !== null && chat.state !== 'account_limit') this.notify(chat, `${chat.name} finished`, over.news.slice(0, 200));
    this.restartIfFree(chat, r);
  }

  private clearStep(chat: Chat, r: Runtime): void {
    r.calls.clear();
    r.quietTold.clear();
    if (!r.inTurn && this.isLocalQueued(chat.id)) return;
    if (!chat.step && !chat.quietSince) return;
    chat.quietSince = null;
    this.showStep(chat, null);
  }

  // A tool call runs until its result; with none running, the chat thinks (or writes).
  private followStep(chat: Chat, r: Runtime, item: TranscriptItem): void {
    if (!r.inTurn) return;
    if (item.type === 'tool_call' && item.subagentOf === null) {
      const text = describeTool(item.name, item.input).slice(0, 200);
      r.calls.set(item.callId, { text, since: this.iso() });
    } else if (item.type === 'tool_result') {
      if (!r.calls.delete(item.callId)) return; // a subagent's
    } else if (item.type !== 'assistant_text' || r.calls.size) {
      return; // agy can write while its command still runs
    }
    this.showStep(chat, [...r.calls.values()].at(-1) ?? { text: 'Thinking', since: this.iso() });
  }

  private sign(chat: Chat, r: Runtime): void {
    r.lastSign = this.now();
    if (!chat.quietSince) return;
    r.quietTold.clear();
    chat.quietSince = null;
    this.showStep(chat, chat.step);
  }

  // "No sign from it for 6 min (since 14:02). Last: running node --test, started 14:01." Null for a chat that is not quiet.
  private quietFacts(chat: Chat): string | null {
    if (!chat.quietSince) return null;
    const step = this.doing(chat);
    const last = step ? ` Last: ${step[0]!.toLowerCase()}${step.slice(1)}, since ${this.clock(chat.step!.since)}.` : '';
    return `No sign from it for ${span(this.now() - Date.parse(chat.quietSince))} (since ${this.clock(chat.quietSince)}).${last}`;
  }

  // Marks the chats in a turn whose CLI sent nothing for quietMs, and tells whoever waits on them, once each per quiet
  // period; the user when no chat does. A chat that waits for a chat, the user or its account is not quiet.
  private checkQuiet(): void {
    const now = this.now();
    const slept = now - this.quietChecked - this.quietCheckMs;
    this.quietChecked = now;
    for (const [id, r] of this.runtimes) {
      const chat = this.chats.get(id);
      if (!chat) continue;
      if (slept > 30_000) r.lastSign += slept; // the Mac slept: no chat could give a sign
      // The app's own request alone holds nothing up once the chat's calls have ended.
      const asksUser = (r.needsPermission && (!r.pairs.size || [...r.permissionRequests].some((p) => !r.pairs.has(p)))) || this.heldCalls(r).length > 0;
      this.restartIfFree(chat, r);
      const waits = asksUser || !!chat.screenWaits || r.userQuestions.size > 0 || !!r.limit || r.interrupting || r.outgoing.some((a) => a.call);
      if (!r.proc || !r.inTurn || waits) {
        this.sign(chat, r);
        continue;
      }
      if (now - r.lastSign < this.quietMs) continue;
      if (!chat.quietSince) {
        chat.quietSince = new Date(r.lastSign).toISOString();
        this.log(`${this.who(id)} has given no sign in its turn for ${span(now - r.lastSign)}`);
        this.showStep(chat, chat.step);
      }
      this.tellQuiet(chat, r);
    }
  }

  private tellQuiet(chat: Chat, r: Runtime): void {
    const facts = this.quietFacts(chat)!;
    const asks = [...this.runtimes.values()].flatMap((x) => x.outgoing.filter((a) => a.to === chat.id && !a.done));
    if (!asks.length && !r.quietTold.size) {
      r.quietTold.add('user');
      this.notify(chat, `${chat.name} has given no sign for ${span(this.quietMs)}`, facts);
    }
    for (const asker of new Set(asks.map((a) => a.from))) {
      const who = this.chats.get(asker);
      if (!who || r.quietTold.has(asker)) continue;
      r.quietTold.add(asker);
      const mine = asks.filter((a) => a.from === asker);
      const ref = this.refFor(who, chat);
      const master = this.masterOf(who.accountId, chat);
      const can = this.manages(who, chat)
        ? `You can wait, if this may take that long, or end its turn and that command with interrupt(chat: "${ref}", reason: ...): it keeps what it knows, and you can ask it again.`
        : this.onlyAnswers(who)
          ? 'You can wait.'
          : `You can wait, if this may take that long, or ask another chat${master ? `; "${master.name}" manages it and can interrupt it` : ''}.`;
      const text =
        `"${chat.name}" has given no sign for ${facts.slice('No sign from it for '.length)} ${can} ` +
        `Ticket ${mine.map((a) => short(a.id)).join(', ')}: its answer still comes to you as a new message.`;
      const ar = this.runtime(asker);
      const live = mine.filter((a) => a.call);
      const inTurn = ar.inTurn;
      if (live.length) this.endCalls(ar, live[0]!, text);
      if (live.length && (inTurn || !ar.jobs.some((j) => j.needs.some((a) => mine.includes(a))))) {
        if (inTurn) for (const a of mine) this.goesOn(asker, a);
      } else if (this.goesIn(ar)) {
        for (const a of mine) this.goesOn(asker, a);
        this.transcript(asker, { type: 'user_text', text: `[From the app] ${text}`, from: chat.id });
        ar.proc!.sendNow(`[From the app] ${text}`);
      } else {
        this.deliver(who, { text: `[From the app] ${text}`, from: chat.id, waiter: null, messageId: null, about: mine });
      }
    }
  }

  // Is `chat` under `master`, directly or further down?
  private manages(master: Chat, chat: Chat): boolean {
    const seen = new Set<Id>();
    for (let up = chat.parentId; up && !seen.has(up); up = this.chats.get(up)?.parentId ?? null) {
      if (up === master.id) return true;
      seen.add(up);
    }
    return false;
  }

  // A master ends the turn of a chat it manages, with the command that runs in it. The chat keeps its session.
  async toolInterrupt(chatId: Id, args: { chat: string; reason: string }): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const { turn } = this.runtime(caller.id);
    const target = this.findChat(caller, args.chat);
    if (target.id === caller.id) throw new ToolError('That is you: answer from what you know.');
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot interrupt that chat because ${wall}.`);
    const name = target.name;
    if (!this.manages(caller, target)) {
      const master = this.masterOf(caller.accountId, target);
      throw new ToolError(`Refused: you do not manage "${name}"${master ? `, "${master.name}" does` : ''}. Only a chat's master can interrupt it.`);
    }
    this.assertNotStopped(caller, target);
    const r = this.runtime(target.id);
    const proc = r.proc;
    if (!proc || !r.inTurn) throw new ToolError(`"${name}" is not in a turn: there is nothing to interrupt.`);
    if (r.interrupting) throw new ToolError(`"${name}" is being interrupted already.`);
    r.interrupting = true;
    r.cut = r.turn;
    const step = this.doing(target);
    const was = step ? `It was ${step[0]!.toLowerCase()}${step.slice(1)}, for ${span(this.now() - Date.parse(target.step!.since))}. ` : '';
    this.newMessage({ from: caller.id, to: target.id, kind: 'interrupt', text: args.reason, status: 'delivered' });
    this.transcript(target.id, { type: 'note', text: interruptedBy(caller.name, args.reason) });

    // Its waiting calls end with the turn, and the jobs that needed them. Its tickets stay: their answers come to it as
    // messages, as it was told.
    for (const rec of r.outgoing.filter((a) => a.call)) {
      this.cancelAsk(rec);
      this.goesOn(target.id, rec);
    }
    // Everyone who waited on this turn learns it now; the caller from this call's result, not from an extra message.
    const why = `"${caller.name}" interrupted "${name}" before it answered: ${args.reason}`;
    const news: string[] = [];
    for (const rec of this.takeWaiting(r, false)) {
      if (rec.from !== caller.id) {
        this.failAsk(rec, `${why} It keeps what it knows, and you can ask it again.`);
        continue;
      }
      if (rec.done) continue;
      this.finishAsk(rec);
      if (!rec.silent) this.setMessageStatus(rec.messageId, 'failed', why);
      if (rec.call) this.resolveCall(rec, { text: this.withSaid(rec, why), isError: true });
      else {
        this.updateWaiting(caller.id);
        if (rec.said) news.push(this.withSaid(rec, '').trim());
      }
      this.goesOn(caller.id, rec);
      for (const t of this.onlyAnswers(target) ? [] : (rec.held ?? [])) {
        this.setMessageStatus(t.messageId, 'queued', 'Held back while its sender answered an ask, then given to the chat that interrupted it.');
        this.handed(caller, t.messageId, turn);
        news.push(t.text);
      }
    }
    // So do those that wait for the user's word, with the request: a yes would send them all the same.
    if (this.heldCalls(r).length) {
      this.leavePairs(r, `"${caller.name}" interrupted you`, true);
      this.afterAnswer(target, r);
    }

    const ended = new Promise<true>((resolve) => (r.turnEnded = () => resolve(true)));
    const unread = proc.interrupt().catch((err: unknown) => {
      this.log(`interrupting ${this.who(target.id)} failed: ${factsIn(String(err), 'kept nowhere')}`);
      return null;
    });
    let timer: NodeJS.Timeout | undefined;
    const inTime = await Promise.race([ended, new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), this.interruptMs)))]);
    clearTimeout(timer);
    r.turnEnded = null;
    // Sent during the turn and not read: the user's message is the next turn, a chat's goes in front of the next one.
    const again = (unread: Delivery[]) => {
      for (const d of unread) {
        this.setMessageStatus(d.messageId, 'queued');
        if (d.messageId) r.shown.add(d.messageId);
      }
      r.queue.unshift(...unread.filter((d) => d.from === 'user' && !d.shell));
      r.queue.push(...unread.filter((d) => d.from !== 'user' || d.shell).map((d) => ({ ...d, restored: true })));
      this.restore(target); // also what its calls held, or what it had not begun to work on
      // The next turn may be about something else: what this one was told ends here. The caller knows.
      this.replyToTells(target, r, { why }, new Set([caller.id]));
    };
    if (inTime && r.proc === proc) {
      // The next turn waits until the CLI has said what it had not read; if it does not say, it gets all of it again:
      // rather twice than never.
      const left = await Promise.race([unread, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000).unref())]);
      const resend = left ? r.sentNow.filter((d) => left.includes(d.text)) : r.sentNow;
      r.sentNow = r.sentNow.filter((d) => !resend.includes(d));
      this.tellsRead(r);
      again(resend);
      r.interrupting = false;
      const runs = proc.goesOnWith?.() ?? [];
      if (runs.length) this.runsOn(target, r, runs);
      else this.drain(target.id);
    } else if (r.proc === proc) {
      this.log(`${this.who(target.id)} did not end its turn within ${this.interruptMs} ms; ending its CLI and every process below it`);
      this.dropLive(target.id);
      this.endsCut(target.id, 'interrupted');
      r.inTurn = false;
      r.given = null;
      r.interrupting = false;
      this.letGo(target, r);
      this.clearPermissions(r, `"${caller.name}" interrupted you`);
      this.clearStep(target, r);
      target.state = 'idle';
      target.waitingFor = null;
      this.saveChat(target);
      this.updateWaiting(target.id); // on its tickets
      // It may not have read what was sent during the turn: rather twice than never.
      again(r.sentNow.splice(0));
      r.killed = proc.kill().then(
        () => void (proc.pid && this.store.dropProcess(proc.pid)),
        (err: unknown) => this.log(`killing ${this.who(target.id)} failed: ${appError(err)}`),
      );
      if (r.queue.some((d) => !d.restored)) this.ensureProcess(target);
    } else {
      r.interrupting = false; // stopped or crashed meanwhile
    }
    return {
      text: [
        `Interrupted "${name}": its turn ended${inTime ? '' : ' (its CLI did not react, so the app ended it; it starts again with your next message)'}. ${was}` +
          'It keeps what it knows: give it its next instructions with ask.',
        ...news,
      ].join('\n\n'),
    };
  }

  /* ---------- account limits ---------- */

  private recordLimits(
    accountId: Id,
    fiveHour: LimitWindow | null,
    weekly: LimitWindow | null,
    readAt = this.now(),
    incomingModels?: Record<string, LimitWindow>,
    atStart = false,
  ): void {
    this.limitsUnsupported.delete(accountId);
    const prev = this.limits.get(accountId);
    const now = this.now();
    const prevBlocked = prev?.blockedUntil && Date.parse(prev.blockedUntil) > now ? prev.blockedUntil : null;
    const prevBlockedAt = prev?.blockedAt ?? null;
    const blockedAtMs = prevBlockedAt ? Date.parse(prevBlockedAt) : prevBlocked ? Date.parse(prev!.updatedAt) : 0;
    // A fresh reading started AFTER the rejection that shows room in both windows wins (handles early resets),
    // while an in-flight reading started before the rejection must never reopen a blocked account.
    const hasRoom = (fiveHour !== null || weekly !== null) && (!fiveHour || fiveHour.usedPct < 100) && (!weekly || weekly.usedPct < 100);
    const clearsBlock = !!prevBlocked && hasRoom && readAt > blockedAtMs;

    // Merge per-model limits: keep active model blocks when a reading omits models (normal turn rate_limit_event),
    // and clear a model block only on a fresh reading started AFTER that model's rejection showing usedPct < 100.
    const nextModels: Record<string, ModelLimit> = {};
    const clearedModels = new Set<string>();
    const modelKeys = new Set([...Object.keys(prev?.models ?? {}), ...Object.keys(incomingModels ?? {})]);
    for (const key of modelKeys) {
      const prevM = prev?.models?.[key];
      const incM = incomingModels?.[key];
      const prevMB = prevM?.blockedUntil && Date.parse(prevM.blockedUntil) > now ? prevM.blockedUntil : null;
      const prevMBAt = prevM?.blockedAt ?? null;
      const prevMBAtMs = prevMBAt ? Date.parse(prevMBAt) : prevMB ? Date.parse(prev!.updatedAt) : 0;
      const clearsModel = !!prevMB && !!incM && incM.usedPct < 100 && readAt > prevMBAtMs;
      if (clearsModel) clearedModels.add(key);
      if (incM) {
        const entry: ModelLimit = {
          usedPct: incM.usedPct,
          resetsAt: incM.resetsAt,
          ...(prevMB && !clearsModel ? { blockedUntil: prevMB, ...(prevMBAt ? { blockedAt: prevMBAt } : {}) } : {}),
        };
        if (incM.usedPct >= 100 && incM.resetsAt && Date.parse(incM.resetsAt) > now) {
          if (!entry.blockedUntil || Date.parse(incM.resetsAt) > Date.parse(entry.blockedUntil)) {
            entry.blockedUntil = incM.resetsAt;
            entry.blockedAt ??= this.iso();
          }
        }
        nextModels[key] = entry;
      } else if (prevM) {
        const prevResetFuture = prevM.resetsAt && Date.parse(prevM.resetsAt) > now;
        if (prevMB || (prevM.usedPct != null && (prevM.usedPct < 100 || prevResetFuture))) {
          nextModels[key] = {
            ...(prevM.usedPct != null ? { usedPct: prevM.usedPct } : {}),
            resetsAt: prevM.resetsAt,
            ...(prevMB ? { blockedUntil: prevMB, ...(prevMBAt ? { blockedAt: prevMBAt } : {}) } : {}),
          };
        }
      }
    }

    const limits: AccountLimits = {
      accountId,
      fiveHour,
      weekly,
      updatedAt: this.iso(),
      reported: true,
      ...(prevBlocked && !clearsBlock ? { blockedUntil: prevBlocked, ...(prevBlockedAt ? { blockedAt: prevBlockedAt } : {}) } : {}),
      ...(Object.keys(nextModels).length ? { models: nextModels } : {}),
    };
    this.limits.set(accountId, limits);
    const reset = this.knownLimitReset(accountId);
    if (reset && (!limits.blockedUntil || Date.parse(reset) > Date.parse(limits.blockedUntil))) {
      limits.blockedUntil = reset;
      limits.blockedAt ??= this.iso();
    }
    this.store.putLimits(limits);
    this.emit({ type: 'limits', limits });
    if (clearsBlock) {
      for (const chat of this.chats.values()) {
        if (chat.accountId !== accountId || chat.state !== 'account_limit' || chat.limitModel) continue;
        const r = this.runtimes.get(chat.id);
        if (r && !r.limit?.missed && !this.goesOnAlone(chat, r)) this.clearLimit(chat, r); // limitOver and roomAgain see to those
      }
    }
    if (clearedModels.size) {
      for (const chat of this.chats.values()) {
        if (chat.accountId !== accountId || chat.state !== 'account_limit' || !chat.limitModel || !clearedModels.has(chat.limitModel)) continue;
        const r = this.runtimes.get(chat.id);
        if (r && !r.limit?.missed && !this.goesOnAlone(chat, r)) this.clearLimit(chat, r); // limitOver and roomAgain see to those
      }
    }
    // Fill missing reset times for chats waiting on this account or on one of its models.
    for (const chat of this.chats.values()) {
      if (chat.accountId !== accountId || chat.state !== 'account_limit' || chat.limitResetsAt) continue;
      const fill = chat.limitModel ? this.knownLimitReset(accountId, chat.limitModel) : reset;
      if (!fill) continue;
      const r = this.runtimes.get(chat.id);
      this.holdAtLimit(chat, fill, r?.limit?.cut ?? false, chat.limitModel ?? null);
      if (r) r.limitTold = false;
      chat.limitResetsAt = fill;
      this.saveChat(chat);
    }
    this.roomAgain(atStart);
  }

  // Marks an account as full until resetsAt (or now + limitRetryMs when unknown), persisted across restarts.
  private recordBlocked(accountId: Id, resetsAt: string | null): void {
    const now = this.now();
    const until = resetsAt && Date.parse(resetsAt) > now ? resetsAt : new Date(now + this.limitRetryMs).toISOString();
    const prev = this.limits.get(accountId);
    const existing = prev?.blockedUntil && Date.parse(prev.blockedUntil) > now ? prev.blockedUntil : null;
    const blockedUntil = existing && Date.parse(existing) > Date.parse(until) ? existing : until;
    const blockedAt = this.iso();
    const limits: AccountLimits = prev
      ? { ...prev, blockedUntil, blockedAt }
      : { accountId, fiveHour: null, weekly: null, updatedAt: blockedAt, blockedUntil, blockedAt };
    this.limits.set(accountId, limits);
    this.store.putLimits(limits);
    this.emit({ type: 'limits', limits });
  }

  // Marks a single model family as full on this account without marking the whole account full.
  private recordModelBlocked(accountId: Id, modelKey: string, resetsAt: string | null): void {
    const now = this.now();
    const until = resetsAt && Date.parse(resetsAt) > now ? resetsAt : new Date(now + this.limitRetryMs).toISOString();
    const prev = this.limits.get(accountId);
    const prevEntry = prev?.models?.[modelKey];
    const existing = prevEntry?.blockedUntil && Date.parse(prevEntry.blockedUntil) > now ? prevEntry.blockedUntil : null;
    const blockedUntil = existing && Date.parse(existing) > Date.parse(until) ? existing : until;
    const blockedAt = this.iso();
    const entry: ModelLimit = {
      ...(prevEntry?.usedPct != null ? { usedPct: prevEntry.usedPct } : {}),
      resetsAt: resetsAt ?? prevEntry?.resetsAt ?? null,
      blockedUntil,
      blockedAt,
    };
    const models = { ...(prev?.models ?? {}), [modelKey]: entry };
    const limits: AccountLimits = prev
      ? { ...prev, models }
      : { accountId, fiveHour: null, weekly: null, updatedAt: blockedAt, models };
    this.limits.set(accountId, limits);
    this.store.putLimits(limits);
    this.emit({ type: 'limits', limits });
  }

  // Clears a single model's block on this account (e.g. after a turn with that model succeeded early) and frees chats waiting on it.
  private clearModelBlocked(accountId: Id, modelKey: string): void {
    const prev = this.limits.get(accountId);
    if (!prev?.models?.[modelKey]) return;
    const nextModels = { ...prev.models };
    delete nextModels[modelKey];
    const limits: AccountLimits = { ...prev };
    if (Object.keys(nextModels).length) limits.models = nextModels;
    else delete limits.models;
    this.limits.set(accountId, limits);
    this.store.putLimits(limits);
    this.emit({ type: 'limits', limits });
    for (const chat of this.chats.values()) {
      if (chat.accountId !== accountId || chat.state !== 'account_limit' || chat.limitModel !== modelKey) continue;
      const r = this.runtimes.get(chat.id);
      if (r && !this.goesOnAlone(chat, r)) this.clearLimit(chat, r);
    }
    this.roomAgain();
  }

  // The reset time of an already-known exhausted window for this account (or for one model when `model` is set),
  // as long as it is still in the future.
  private knownLimitReset(accountId: Id, model?: string | null): string | null {
    const l = this.limits.get(accountId);
    if (!l) return null;
    const now = this.now();
    if (model) {
      return isModelFull(l, model, now).resetsAt;
    }
    const full = [l.fiveHour, l.weekly]
      .filter((w): w is LimitWindow & { resetsAt: string } => !!w && w.usedPct >= 100 && !!w.resetsAt && Date.parse(w.resetsAt) > now)
      .sort((a, b) => Date.parse(a.resetsAt) - Date.parse(b.resetsAt));
    return full.at(-1)?.resetsAt ?? null;
  }

  private clearLimitsTimer(accountId: Id): void {
    const pending = this.limitTimers.get(accountId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.limitTimers.delete(accountId);
  }

  private armLimitsTimer(accountId: Id, kind: 'poll' | 'turn', delayMs: number): void {
    this.clearLimitsTimer(accountId);
    const timer = setTimeout(() => {
      this.limitTimers.delete(accountId);
      const current = this.accounts.get(accountId);
      if (current) void this.refreshLimits(current);
    }, delayMs);
    timer.unref();
    this.limitTimers.set(accountId, { timer, kind });
  }

  // Coalesces post-turn limit refreshes for providers that do not report limits with a turn (Gemini).
  // Claude reports limits with each turn; its standalone /usage runs at start, before picking, on unknown-reset limits, and on the poll timer.
  private scheduleLimitsRefresh(accountId: Id): void {
    if (this.closing || this.limitsUnsupported.has(accountId)) return;
    const account = this.accounts.get(accountId);
    if (!account || account.provider === 'claude' || !this.adapters[account.provider]?.readLimits) return;
    if (account.installed === false || account.signedIn === false) return;
    if (this.limitReads.has(accountId)) {
      this.limitRerun.add(accountId);
      return;
    }
    if (this.limitTimers.get(accountId)?.kind === 'turn') return;
    this.armLimitsTimer(accountId, 'turn', this.limitsPoll.afterTurnMs);
  }

  // Asks an account's CLI for its limits without a chat, at most one question in flight per account.
  // A failed, slow or signed-out answer is silent and keeps the last reading with its "as of" time.
  private refreshLimits(account: Account, atStart = false): Promise<void> {
    if (this.closing || this.limitsUnsupported.has(account.id)) return Promise.resolve();
    const adapter = this.adapters[account.provider];
    if (!adapter?.readLimits || account.installed === false || account.signedIn === false || account.auth?.kind === 'signing_out') return Promise.resolve();
    const running = this.limitReads.get(account.id);
    if (running) return running.run;
    this.clearLimitsTimer(account.id);
    const startedAt = this.now();
    const gen = (this.limitGen.get(account.id) ?? 0) + 1;
    this.limitGen.set(account.id, gen);
    const stop = new AbortController();
    const onQuit = () => stop.abort();
    if (this.quitting.signal.aborted) stop.abort();
    else this.quitting.signal.addEventListener('abort', onQuit, { once: true });

    const run = (async () => {
      let result: LimitsRead;
      try {
        result = await adapter.readLimits!(account, { signal: stop.signal, timeoutMs: this.limitsPoll.timeoutMs });
      } catch {
        return;
      }
      if (
        this.closing ||
        stop.signal.aborted ||
        this.limitGen.get(account.id) !== gen ||
        !this.accounts.has(account.id) ||
        account.auth?.kind === 'signing_out' ||
        account.signedIn === false
      ) {
        return;
      }
      if (result === 'unsupported') {
        this.limitsUnsupported.add(account.id);
        if (!this.limits.has(account.id)) {
          const limits: AccountLimits = { accountId: account.id, fiveHour: null, weekly: null, updatedAt: this.iso(), reported: false };
          this.limits.set(account.id, limits);
          this.emit({ type: 'limits', limits });
        }
        return;
      }
      if (!result || (!result.fiveHour && !result.weekly)) return;
      this.recordLimits(account.id, result.fiveHour, result.weekly, startedAt, result.models, atStart);
    })().finally(() => {
      this.quitting.signal.removeEventListener('abort', onQuit);
      if (this.limitReads.get(account.id)?.gen === gen) this.limitReads.delete(account.id);
      if (this.closing || stop.signal.aborted || this.limitGen.get(account.id) !== gen || this.limitsUnsupported.has(account.id)) return;
      const current = this.accounts.get(account.id);
      if (!current || current.installed === false || current.signedIn === false || current.auth?.kind === 'signing_out') return;
      if (this.limitRerun.delete(account.id)) this.armLimitsTimer(account.id, 'turn', this.limitsPoll.afterTurnMs);
      else this.armLimitsTimer(account.id, 'poll', this.limitsPoll.intervalMs);
    });
    this.limitReads.set(account.id, { run, stop, gen });
    return run;
  }

  // `until`: when its time is over, if that is not the reset.
  private holdAtLimit(chat: Chat, resetsAt: string | null, cut: boolean, model: string | null = null, { until, missed = false }: { until?: number; missed?: boolean } = {}): void {
    const r = this.runtime(chat.id);
    clearTimeout(r.limit?.timer);
    const reset = resetsAt ? Date.parse(resetsAt) : null;
    until ??= reset ?? this.now() + this.limitRetryMs;
    const timer = setTimeout(() => this.limitOver(chat), Math.min(Math.max(until - this.now(), 0) + (until === reset ? 1_000 : 0), 2 ** 31 - 1));
    timer.unref();
    r.limit = { resetsAt, until, cut: cut || r.cutWaits, model, missed, timer };
    this.keepCut(chat.id, r.limit.cut);
  }

  private keepCut(chatId: Id, cut: boolean): void {
    if (this.cutChats.has(chatId) === cut) return;
    if (cut) this.cutChats.add(chatId);
    else this.cutChats.delete(chatId);
    this.store.putSetting('limitCuts', JSON.stringify([...this.cutChats]));
  }

  private setLimit(chat: Chat, r: Runtime, resetsAt: string | null, cut: boolean, body?: string, model: string | null = null, until?: number): void {
    this.holdAtLimit(chat, resetsAt, cut, model, { until });
    this.clearPermissions(r, model ? `${modelLimitLabel(model)} hit its limit` : 'Your account hit its limit');
    chat.state = 'account_limit';
    chat.waitingFor = null;
    chat.limitResetsAt = resetsAt;
    chat.limitModel = model;
    this.saveChat(chat);
    if (r.limitTold) return;
    r.limitTold = !resetsAt;
    const account = this.accounts.get(chat.accountId)?.name ?? 'Its account';
    const when = resetsAt ? new Date(resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;
    if (model) {
      const label = modelLimitLabel(model);
      this.log(`${this.who(chat.id)} hit the ${label} limit on ${account}, ${when ? `until ${when}` : 'it does not say until when'}`);
      this.notify(
        chat,
        `${chat.name} hit the ${label} limit`,
        body ?? `${label} on ${account} is at its limit${when ? ` until ${when}` : ''}. Switch to another model or account to continue.`,
      );
      return;
    }
    this.log(`${this.who(chat.id)} is at its account's limit, ${when ? `until ${when}` : 'it does not say until when'}`);
    this.notify(chat, `${chat.name} hit the account limit`, body ?? `${account} is at its limit${when ? ` until ${when}` : ''}.`);
  }

  private clearLimit(chat: Chat, r: Runtime): void {
    r.moveAfterMerge = false;
    if (!r.limit && !chat.limitModel && !chat.limitResetsAt) return;
    if (r.limit) {
      clearTimeout(r.limit.timer);
      r.limit = null;
      this.keepCut(chat.id, false);
    }
    chat.limitResetsAt = null;
    chat.limitModel = null;
    if (chat.state === 'account_limit') {
      chat.state = r.inTurn ? 'working' : 'idle';
      this.saveChat(chat);
      if (!r.inTurn) this.betweenTurns(chat, r);
    } else {
      this.saveChat(chat);
    }
  }

  /* ---------- work that waits at a limit ---------- */

  // The rules let the app go on with what waits in this chat at its limit, and nothing but the limit is in the way.
  private goesOnAlone(chat: Chat, r: Runtime): boolean {
    if (chat.state !== 'account_limit' || !r.limit || r.limit.missed || !(r.limit.cut || r.queue.some((d) => !d.shell))) return false;
    return !r.stopping && !chat.openElsewhere && !r.needsPermission && !r.userQuestions.size && !this.doneText(chat) && this.handoverEnabled(chat);
  }

  // Where the work that waits in this chat could go on now: on its own account if that has room, else on the one the rules
  // pick. After a try of the app's own that hit a limit again, the accounts that have not refused the chat come first.
  private roomFor(chat: Chat, r: Runtime, model: string | null): Account | null {
    const own = this.accounts.get(chat.accountId);
    if (!own) return null;
    const limits = this.limits.get(own.id);
    const now = this.now();
    const full = isAccountFull(limits, now).full || [model, this.chatModelKey(chat)].some((m) => isModelFull(limits, m, now).full);
    const free = !full && !this.cannotRun(own) && !accountRefusal(this.rulesFor(chat.projectId, chat.taskId), own);
    for (const tried of r.tryAt ? [r.triedAccounts, new Set<Id>()] : [new Set<Id>()]) {
      if (free && !tried.has(own.id)) return own;
      const other = this.pickAccount(chat, tried, model);
      if (other) return other;
    }
    return null;
  }

  // An account may have room again: a limit's time has passed, a reading came, or an account was signed in. The one place
  // that lets waiting work go on by itself: each chat once, as notBefore then lies ahead. Without `over` the user is told here.
  // atStart: the app has just started, and starts nothing by itself; the user hears what waits.
  private roomAgain(atStart = false, over?: GoesOn[]): void {
    if (this.closing) return;
    const on: GoesOn[] = over ?? [];
    let missed: Chat | null = null;
    for (const chat of this.chats.values()) {
      const r = this.runtimes.get(chat.id);
      if (!r || !this.goesOnAlone(chat, r)) continue;
      const { resetsAt, cut, model, until } = r.limit!;
      const merging = this.heldByMerge(chat);
      if (merging) r.moveAfterMerge = true;
      if (merging || this.atWork(r) || r.starting || r.interrupting || r.heldHandover || r.goingOn || r.lazyMove || this.moving.has(chat.id)) {
        if (until <= this.now()) this.holdAtLimit(chat, resetsAt, cut, model, { until: this.now() + this.limitRetryMs });
        continue;
      }
      const to = this.notBefore(r) > this.now() ? null : this.roomFor(chat, r, model);
      if (!to) this.holdForRoom(chat, r);
      else if (atStart) {
        this.holdAtLimit(chat, resetsAt ?? this.iso(), cut, model, { until: this.now(), missed: true });
        missed ??= chat;
      } else {
        const what = this.waitsIn(chat, r);
        // A try the user need not hear of: they know of this limit, and no reset time has passed since.
        const quiet = r.limitTold && to.id === chat.accountId && !(r.limitNamed && r.limitNamed <= this.now());
        const went = this.goOnAt(chat, r, to, quiet);
        if (!quiet) on.push({ chat, what, model, to: went });
      }
    }
    if (missed) this.limitOver(missed);
    if (!over) void this.tellRoom(on, []);
  }

  private async goOnAt(chat: Chat, r: Runtime, to: Account, quiet: boolean): Promise<Account | null> {
    const own = this.accountOf(chat);
    const { cut, model } = r.limit!;
    const { startAt, startEarly } = r;
    if (!r.tryAt || r.triedAccounts.has(to.id)) r.triedAccounts.clear();
    r.startEarly = startAt > this.now();
    r.tryAt = r.startAt = this.now() + this.limitRetryMs;
    if (!quiet) r.limitTold = false;
    try {
      if (to.id === own.id) {
        this.clearLimit(chat, r);
        const who = model ? `${modelLimitLabel(model)} on ${own.name}` : `Your account (${own.name})`;
        this.runHeld(chat, r, cut ? { ...this.goOnPrompt(`${who} hit its limit in the middle of your turn, and has room again.`, r.turnFor), shown: quiet } : null);
        return own;
      }
      this.holdForRoom(chat, r); // until it has moved
      await this.lazyHandoverAndRun(chat, true, true);
      if (chat.accountId !== own.id) return this.accounts.get(chat.accountId) ?? null;
      if (this.goesOnAlone(chat, r) && !this.roomFor(chat, r, model)) {
        Object.assign(r, { tryAt: 0, startAt, startEarly }); // that account turned out to be full: nothing was started
        this.holdForRoom(chat, r);
      }
    } catch (err) {
      this.log(`${this.who(chat.id, chat)} could not go on after its limit: ${appError(err)}`);
    }
    return null;
  }

  // It waits on at its limit: until an account the rules allow has room, but not less than its last try asks for.
  private holdForRoom(chat: Chat, r: Runtime): void {
    if (!r.limit) return;
    const { cut, model } = r.limit;
    const known = r.limit.resetsAt && Date.parse(r.limit.resetsAt) > this.now() ? r.limit.resetsAt : null;
    const reset = this.nextReset(chat, model) ?? known;
    this.holdAtLimit(chat, reset, cut, model, { until: this.nextTry(chat, r, reset, model) });
    if (chat.limitResetsAt === reset) return;
    chat.limitResetsAt = reset;
    this.saveChat(chat);
  }

  private nextReset(chat: Chat, model: string | null): string | null {
    const accounts = this.rulesFor(chat.projectId, chat.taskId).handover?.accounts ?? [];
    return earliestReset([chat.accountId, ...accounts], this.limits, this.now(), model);
  }

  // The app starts a chat by itself at most once in limitRetryMs, or a loop of refused or short paid turns could follow. Once
  // it may be sooner: when the reset that the last limit named has passed, and the last start did work.
  private notBefore(r: Runtime): number {
    const named = r.limitNamed && !r.startEarly ? r.limitNamed + 1_000 : Infinity;
    return Math.max(r.tryAt, Math.min(r.startAt, named));
  }

  private nextTry(chat: Chat, r: Runtime, reset: string | null, model: string | null): number {
    // At least a moment: what is refused now hears of the limit first.
    if (this.roomFor(chat, r, model)) return Math.max(this.notBefore(r), this.now() + Math.min(1_000, this.limitRetryMs));
    return Math.max(reset ? Date.parse(reset) : this.now() + this.limitRetryMs, r.tryAt);
  }

  private waitsIn(chat: Chat, r: Runtime): string {
    const n = r.queue.filter((d) => !d.shell).length;
    return `${chat.name} (${n ? `${n} message${n > 1 ? 's' : ''}` : 'cut off in its turn'})`;
  }

  // One notification for all that an account's room did: who goes on by itself and where, and whose work waits for the user.
  private async tellRoom(on: GoesOn[], waits: (Omit<GoesOn, 'to'> & { account: string })[]): Promise<void> {
    const went: typeof waits = [];
    for (const g of on) {
      const to = await g.to;
      if (to) went.push({ ...g, account: to.name });
    }
    const all = [...went, ...waits];
    if (!all.length || this.closing) return;
    const accounts = [...new Set(all.map((w) => w.account))];
    const models = [...new Set(all.map((w) => w.model))];
    const where = accounts.join(' and ');
    const goOn = [...new Set(went.map((w) => w.account))].map((account) => {
      const chats = went.filter((w) => w.account === account).map((w) => w.what);
      return `${chats.join(', ')} ${chats.length > 1 ? 'go on by themselves' : 'goes on by itself'} on ${account}.`;
    });
    const wait = waits.length ? [`Work waits in ${waits.map((w) => w.what).join(', ')}. Write to ${waits.length > 1 ? 'them' : 'it'} to go on.`] : [];
    this.notify(all[0]!.chat, `${models.length === 1 && models[0] ? `${modelLimitLabel(models[0])} on ${where}` : where} can work again`, [...goOn, ...wait].join(' '));
  }

  // The limit's time has passed. Where the rules let the app go on, waiting work goes on by itself (roomAgain). Else one that
  // has reset starts nothing: the user hears which chats of the account have work waiting. Without a reset time nobody knows:
  // a chat with work waiting tries again; one without waits for new work.
  private limitOver(chat: Chat): void {
    const r = this.runtime(chat.id);
    if (!r.limit || this.closing) return;
    if (!r.limit.resetsAt && !this.goesOnAlone(chat, r)) {
      const last = r.queue.findLast((d) => !d.shell);
      if (chat.state !== 'account_limit' || !last) return;
      this.clearLimit(chat, r);
      last.restored = false;
      if (r.proc) this.drain(chat.id);
      else this.ensureProcess(chat);
      return;
    }
    const now = this.now();
    // Prune expired per-model blocks on this account so snapshots reflect the reset cleanly.
    const accLim = this.limits.get(chat.accountId);
    if (accLim?.models) {
      let changed = false;
      const nextModels = { ...accLim.models };
      for (const [k, m] of Object.entries(nextModels)) {
        if (!isModelFull(accLim, k, now).full && m.blockedUntil) {
          delete nextModels[k];
          changed = true;
        }
      }
      if (changed) {
        const next: AccountLimits = { ...accLim };
        if (Object.keys(nextModels).length) next.models = nextModels;
        else delete next.models;
        this.limits.set(chat.accountId, next);
        this.store.putLimits(next);
        this.emit({ type: 'limits', limits: next });
      }
    }
    const on: GoesOn[] = [];
    this.roomAgain(r.limit.missed, on); // missed: the app has just started
    const waits: Parameters<typeof this.tellRoom>[1] = [];
    for (const c of this.chats.values()) {
      const limit = this.runtimes.get(c.id)?.limit;
      if (c.accountId !== chat.accountId || !limit?.resetsAt || limit.until > now) continue;
      const cr = this.runtime(c.id);
      if (c.state === 'account_limit' && (limit.cut || cr.queue.some((d) => !d.shell))) {
        const room = this.handoverEnabled(c) ? this.roomFor(c, cr, limit.model) : null;
        waits.push({ chat: c, what: this.waitsIn(c, cr), model: limit.model, account: (room ?? this.accounts.get(c.accountId))?.name ?? 'The account' });
      }
      this.clearLimit(c, cr);
    }
    void this.tellRoom(on, waits);
  }

  // Why nothing can be delivered to this chat now, or null. Clears a limit whose time has passed.
  private limitText(chat: Chat): string | null {
    const r = this.runtimes.get(chat.id);
    if (!r?.limit) return null;
    if (r.limit.until <= this.now()) {
      if (r.limit.resetsAt || this.goesOnAlone(chat, r)) this.limitOver(chat);
      if (!r.limit || r.limit.until <= this.now()) {
        this.clearLimit(chat, r); // what asks now is the try
        return null;
      }
    }
    return this.atLimitText(chat, r.limit);
  }

  private atLimitText(chat: Chat, { resetsAt, model }: { resetsAt: string | null; model: string | null }): string {
    const account = this.accounts.get(chat.accountId)?.name ?? 'unknown';
    const when = resetsAt ? ` until ${resetsAt}` : '; when it resets is not known';
    if (model) {
      return `${chat.name}'s model (${modelLimitLabel(model)}) on ${account} is at its limit${when}. Ask another chat or switch models.`;
    }
    return `${chat.name}'s account (${account}) is at its limit${when}. Ask another chat.`;
  }

  private handoverEnabled(chat: Chat): boolean {
    const h = this.rulesFor(chat.projectId, chat.taskId).handover;
    return !!h && h.mode !== 'off' && h.accounts.length > 0;
  }

  private chatModelKey(chat: Chat): string | null {
    const account = this.accounts.get(chat.accountId);
    if (!account || account.provider !== 'claude') return null;
    return claudeModelKey(chat.model, account.models);
  }

  // True when this chat is held at a limit, its account is full, OR its own model family is known full on this account.
  private chatLimitBlock(chat: Chat): { blocked: boolean; resetsAt: string | null; model: string | null } {
    if (this.limitText(chat) !== null) {
      const lim = this.runtimes.get(chat.id)?.limit;
      return { blocked: true, resetsAt: lim?.resetsAt ?? null, model: lim?.model ?? null };
    }
    const limits = this.limits.get(chat.accountId);
    const full = isAccountFull(limits, this.now());
    if (full.full) return { blocked: true, resetsAt: full.resetsAt, model: null };
    const modelKey = this.chatModelKey(chat);
    if (modelKey) {
      const mFull = isModelFull(limits, modelKey, this.now());
      if (mFull.full) return { blocked: true, resetsAt: mFull.resetsAt, model: modelKey };
    }
    return { blocked: false, resetsAt: null, model: null };
  }

  // Refreshes stale standalone limit readings (e.g. Gemini's agy usage or Claude /usage) for candidate accounts, then picks the next account.
  private async pickNextAccount(chat: Chat, r: Runtime, limitModel: string | null = null): Promise<Account | null> {
    const rules = this.rulesFor(chat.projectId, chat.taskId);
    const handover = rules.handover;
    if (!handover || handover.mode === 'off' || handover.accounts.length === 0) return null;
    if (this.isAccountSeparate(chat.accountId)) return null;
    const staleMs = 60_000;
    const fromAccount = this.accountOf(chat);
    const toRefresh = [...new Set(handover.accounts)]
      .map((id) => this.accounts.get(id))
      .filter((a): a is Account => {
        if (!a || a.id === chat.accountId || r.triedAccounts.has(a.id)) return false;
        if (!this.canAccountsMove(chat.accountId, a.id)) return false;
        if (limitModel && a.provider !== fromAccount.provider) return false;
        if (!this.adapters[a.provider]?.readLimits || accountRefusal(rules, a) || this.cannotRun(a)) return false;
        const l = this.limits.get(a.id);
        return !l || this.now() - Date.parse(l.updatedAt) > staleMs;
      });
    if (toRefresh.length) {
      // Messages wait for this: a reading that fails or never comes leaves what is known.
      const read = Promise.all(toRefresh.map((a) => this.refreshLimits(a)));
      await this.within(read, this.limitsPoll.timeoutMs + this.stopTimeoutMs).catch((err: unknown) => this.log(`reading limits before a move failed: ${appError(err)}`));
    }
    if (this.closing || this.chats.get(chat.id) !== chat) return null;
    return this.pickAccount(chat, r.triedAccounts, limitModel);
  }

  // The account the rules would move this chat to now, by what is known of the limits.
  private pickAccount(chat: Chat, triedAccounts: ReadonlySet<Id>, limitModel: string | null): Account | null {
    if (this.isAccountSeparate(chat.accountId)) return null;
    return pickHandoverAccount({
      rules: this.rulesFor(chat.projectId, chat.taskId),
      currentAccountId: chat.accountId,
      currentProvider: this.accountOf(chat).provider,
      accounts: this.accounts,
      limits: this.limits,
      triedAccounts,
      cannotRun: (a) => (onlyAnswers(a) && this.teamOf(chat).length ? noManager(chat) : this.cannotRun(a)),
      isWalled: (fromId, toId) => !this.canAccountsMove(fromId, toId),
      now: this.now(),
      requiredModel: limitModel,
      currentModel: chat.model,
      currentEffort: chat.effort,
    });
  }

  // Puts a chat into account_limit when handover is on but no allowed account has limit left (for the account or model).
  private stopAtNoLimit(
    chat: Chat,
    r: Runtime,
    cut: boolean,
    fallbackReset: string | null = null,
    limitModel: string | null = null,
  ): string {
    const reset = this.nextReset(chat, limitModel) ?? fallbackReset;
    const body = this.noRoomText(chat, r, reset, limitModel);
    r.limitNamed = fallbackReset && Date.parse(fallbackReset) > this.now() ? Date.parse(fallbackReset) : null;
    this.setLimit(chat, r, reset, cut, body, limitModel, this.nextTry(chat, r, reset, limitModel));
    if (this.notBefore(r) > this.now() || !r.limitNamed) r.limitTold = true;
    return body;
  }

  private noRoomText(chat: Chat, r: Runtime, reset: string | null, limitModel: string | null): string {
    const clock = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const when = reset ? clock(Date.parse(reset)) : null;
    const account = this.accounts.get(chat.accountId)?.name ?? 'Its account';
    let body = `No allowed account has limit left${when ? ` (earliest reset ${when})` : ''}.`;
    if (chat.state !== 'stopped' && this.notBefore(r) > this.now() && this.roomFor(chat, r, limitModel)) {
      // An account seems to have room: only the wait after the app's own start holds it. (A stopped chat is not tried again.)
      body = `${limitModel ? `${modelLimitLabel(limitModel)} on ${account}` : account} hit its limit again. The app tries again at ${clock(this.nextTry(chat, r, reset, limitModel))}.`;
    } else if (limitModel) {
      body = `No allowed account has room for ${modelLimitLabel(limitModel)} (${account} resets${when ? ` ${when}` : ' at an unknown time'}). Switch to another model on ${account} to continue.`;
    }
    return body;
  }

  // Continues a turn cut by an account limit on the next eligible account, or stops cleanly when none is free.
  private async handoverAfterCut(chat: Chat, held: HeldTurn): Promise<void> {
    const r = this.runtime(chat.id);
    const failHeld = (reason: string) => {
      if (r.heldHandover !== held) return;
      held.failed = reason;
      r.heldHandover = null;
      r.jobs = r.jobs.filter((j) => !held.activeJobs.includes(j));
      const recs = [
        ...held.turnWaiters,
        ...held.questions,
        ...held.during.map((x) => x.rec),
        ...held.activeJobs.flatMap((j) => j.askers),
      ];
      const goesOn = r.limit?.cut && this.goesOnAlone(chat, r);
      const why = goesOn ? `${reason} It goes on with this work by itself when an account has room, but that answer does not come to you: ask again then if you need it.` : reason;
      for (const rec of recs) this.failAsk(rec, why);
      this.failPending(chat.id, reason);
    };
    const abortIfStopped = (): boolean => {
      if (r.heldHandover !== held || this.closing || this.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping || this.doneText(chat)) {
        if (r.heldHandover === held) failHeld(`"${chat.name}" was stopped.`);
        return true;
      }
      if (this.heldByMerge(chat)) {
        const msg = `The task is being merged: "${chat.name}" waits to move until the merge is done.`;
        r.moveAfterMerge = true;
        this.setLimit(chat, r, held.resetsAt, held.cut, msg, held.model);
        this.transcript(chat.id, { type: 'note', text: 'The task is being merged; waiting to move to another account until the merge is done.' });
        failHeld(msg);
        return true;
      }
      return false;
    };
    if (abortIfStopped()) return;

    let target: Account | null = null;
    for (;;) {
      if (abortIfStopped()) return;
      // A try of the app's own that did no work ends here: the next one is not before tryAt, on whatever account.
      target = r.tryAt ? null : await this.pickNextAccount(chat, r, held.model);
      if (abortIfStopped()) return;
      if (!target) {
        const told = r.limitTold;
        const msg = this.stopAtNoLimit(chat, r, held.cut, held.resetsAt, held.model);
        const noteText = this.notBefore(r) > this.now()
          ? msg
          : held.model
            ? `No allowed account has room for ${modelLimitLabel(held.model)}; waiting for it to reset, or switch to another model on ${held.fromAccountName}.`
            : 'No allowed account has limit left; waiting for a limit to reset.';
        if (!told) this.transcript(chat.id, { type: 'note', text: noteText });
        failHeld(msg);
        return;
      }

      try {
        await this.moveChatAccount(chat, target, { why: 'limit', start: false, limitModel: held.model });
        // If the target began signing out right as moveChatAccount finished, try another eligible account instead of crashing on start.
        const current = this.accounts.get(chat.accountId);
        if (!current || this.cannotRun(current)) {
          r.triedAccounts.add(target.id);
          continue;
        }
        break;
      } catch (err) {
        if (r.heldHandover !== held) return;
        const freshTarget = this.accounts.get(target.id);
        if (!freshTarget || this.cannotRun(freshTarget)) {
          r.triedAccounts.add(target.id);
          continue;
        }
        const why = err instanceof Error ? err.message : String(err);
        const reason = `"${chat.name}" could not move to ${target.name}: ${why}`;
        const live = this.chats.get(chat.id);
        if (!this.closing && live === chat && live.state !== 'stopped' && !r.stopping && !this.doneText(chat)) {
          this.setLimit(chat, r, held.resetsAt, held.cut, reason, held.model);
          this.transcript(chat.id, { type: 'note', text: `Could not move to ${target.name}: ${why}` });
        }
        failHeld(reason);
        return;
      }
    }
    if (r.heldHandover !== held || this.closing || this.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping) return;

    r.heldHandover = null;
    this.moveOver(chat.id); // what waited for this comes after what is queued here
    for (const j of held.activeJobs) j.active = true;

    const resume: Delivery[] = [];
    if (held.given !== null) {
      // Cut before the model did any work: re-queue the exact unread messages once (r.shown prevents duplicate transcript rows).
      const wantedIds = new Set([...held.given, ...held.sentNow.map((d) => d.messageId)].filter((id): id is Id => !!id));
      const allWaiters = [...held.turnWaiters, ...held.questions].filter((a) => !a.done);
      const matched = new Set<AskRec>();
      const rows = this.waiting(chat.id).filter((d) => d.messageId && wantedIds.has(d.messageId));
      for (const row of rows) {
        const w = allWaiters.find((a) => a.messageId === row.messageId && !matched.has(a));
        if (w) {
          matched.add(w);
          row.waiter = w;
        }
        resume.push(row);
      }
      const leftover = allWaiters.filter((a) => !matched.has(a));
      if (r.cutWaits) {
        // The turn that did no work was itself to go on with a cut one.
        resume.push(this.goOnAfterMove(this.whoHitLimit(held.model, held.fromAccountName), target, held.turnFor, leftover[0] ?? null));
        r.questions.push(...leftover.slice(1));
      } else if (resume.length) {
        // Only the last delivery in the batch triggers the turn; earlier ones ride in front of it as restored.
        resume[resume.length - 1]!.restored = false;
        r.questions.push(...leftover);
      } else if (leftover.length || ![...wantedIds].some((id) => this.store.getMessage(id)?.status === 'failed')) {
        // A prompt without a stored message id (e.g. typed on screen): carry waiters on one continuation prompt.
        const who = held.model ? `${modelLimitLabel(held.model)} on ${held.fromAccountName}` : held.fromAccountName;
        resume.push({
          text: `[From the app] ${who} hit its limit before your turn started, so you were moved to ${target.name}. Please go on with your last message.`,
          from: held.turnFor === 'user' ? 'user' : 'app',
          waiter: leftover[0] ?? null,
          messageId: null,
          byApp: true,
        });
        r.questions.push(...leftover.slice(1));
      }
    } else {
      // Cut mid-turn after the model already did work: send one continuation prompt without redoing finished work.
      const openWaiters = held.turnWaiters.filter((a) => !a.done);
      const openQuestions = held.questions.filter((a) => !a.done);
      const who = this.whoHitLimit(held.model, held.fromAccountName);
      // What was sent during the turn goes in front, as the messages they are; not what the move took away (dropWalled).
      for (const d of held.sentNow) {
        if (d.messageId && this.store.getMessage(d.messageId)?.status !== 'queued') continue;
        if (d.messageId) r.shown.add(d.messageId);
        resume.push({ ...d, waiter: null, restored: true });
      }
      resume.push(this.goOnAfterMove(who, target, held.turnFor, openWaiters[0] ?? null));
      r.cutWaits = true;
      r.questions.push(...openWaiters.slice(1), ...openQuestions);
    }

    // Any ask that arrived mid-turn still gets its own turn right after.
    for (const { rec, d } of held.during) {
      if (rec.done) continue;
      rec.resumes = [];
      this.setMessageStatus(d.messageId, 'queued');
      resume.push({
        ...d,
        restored: false,
        text: `${d.text}\n\n[From the app] This question was left during an earlier turn. Now it is this turn's job: the reply you end this turn with is the answer.`,
      });
    }

    r.queue.unshift(...resume);
    if (!r.queue.some((d) => !d.restored)) return;
    if (r.proc) this.drain(chat.id);
    else this.ensureProcess(chat);
  }

  // The handover itself failed: the chat waits at its limit, and all who wait on it, or for the move, hear why.
  private handoverBroke(chat: Chat, held: HeldTurn, err: unknown): void {
    this.log(`moving ${this.who(chat.id, chat)} after its limit failed: ${appError(err)}`);
    const r = this.runtime(chat.id);
    if (this.closing || r.heldHandover !== held) return;
    const reason = `"${chat.name}" could not move to another account: ${err instanceof Error ? err.message : String(err)}`;
    try {
      this.setLimit(chat, r, held.resetsAt, held.cut, reason, held.model);
    } finally {
      this.failPending(chat.id, reason);
    }
  }

  private whoHitLimit(model: string | null, accountName: string): string {
    return model ? `${modelLimitLabel(model)} on ${accountName}` : `Your previous account (${accountName})`;
  }

  // For a turn that was cut after it had done some work.
  private goOnAfterMove(who: string, target: Account, turnFor: TurnFor, waiter: AskRec | null = null): Delivery {
    return this.goOnPrompt(`${who} hit its limit in the middle of your turn, so the app moved you to ${target.name}.`, turnFor, waiter);
  }

  private goOnPrompt(why: string, turnFor: TurnFor, waiter: AskRec | null = null): Delivery {
    return {
      text: `[From the app] ${why} Continue from where you left off without repeating work you already finished, and finish your reply.`,
      from: turnFor === 'user' ? 'user' : 'app',
      waiter,
      messageId: null,
      byApp: true,
    };
  }

  // Is a move to another account under way that a message must wait for? Also while the app still looks for an account for
  // a cut turn. Not a lazy move: who comes during one shares it (tryLazyHandover).
  private inMove(chatId: Id): boolean {
    const r = this.runtimes.get(chatId);
    return !this.closing && (!!r?.heldHandover || (this.moving.has(chatId) && !r?.lazyMove));
  }

  private moveOver(chatId: Id): void {
    if (this.inMove(chatId)) return;
    for (const goOn of this.runtimes.get(chatId)?.afterMove.splice(0) ?? []) goOn();
  }

  // Waits until the chat is in no such move. Returns why a cut turn did not move, or null.
  private async moveEnds(chat: Chat): Promise<string | null> {
    const r = this.runtime(chat.id);
    let held: HeldTurn | null = null;
    while (this.inMove(chat.id)) {
      held = r.heldHandover;
      await new Promise<void>((goOn) => r.afterMove.push(goOn));
    }
    return held?.failed ?? null;
  }

  // The one place that says whether a chat can take a message now: null, or why not. A message to a chat that is moving
  // waits here for the outcome, and one to a chat at its limit moves it first where the rules allow. by: the chat that
  // writes; null is the user, whose word also means: try again. A stopped chat that they may write to moves first too, but
  // not to go on with what was stopped; it stays stopped if the message is refused.
  private async whyNot(chat: Chat, by: Chat | null): Promise<string | null> {
    const r = this.runtime(chat.id);
    const { state, stoppedAt } = chat;
    const gone = (): string | null => {
      if (this.closing) return 'The app is closing.';
      const done = this.doneText(chat);
      if (done) return done;
      if (!by && this.heldByMerge(chat)) return 'The task is being merged: write to its coder again in a moment.';
      const stoppedMeanwhile = chat.state === 'stopped' && (state !== 'stopped' || chat.stoppedAt !== stoppedAt);
      return stoppedMeanwhile ? `The user stopped "${chat.name}".` : null;
    };
    const waits = this.inMove(chat.id);
    let why = await this.moveEnds(chat);
    if (!why && !gone()) {
      const wasAtLimit = chat.state === 'account_limit';
      const wasStopped = chat.state === 'stopped';
      const { cutWaits } = r;
      if (!by) this.freshTry(r);
      if (waits) r.cutWaits = cutWaits; // the cut turn that has just moved still goes on first
      const block = this.chatLimitBlock(chat);
      const told = () => (by ? !!this.limitText(chat) : wasAtLimit);
      if (block.blocked && !this.atWork(r) && !r.interrupting) {
        if (this.handoverEnabled(chat)) {
          const moved = await (by && !wasStopped ? this.moveForMessage(chat) : this.tryLazyHandover(chat, false, wasStopped));
          const still = moved || gone() ? null : this.chatLimitBlock(chat);
          if (still?.blocked && !told()) {
            why = wasStopped
              ? this.noRoomText(chat, r, this.nextReset(chat, still.model) ?? still.resetsAt, still.model)
              : this.stopAtNoLimit(chat, r, false, still.resetsAt, still.model);
          }
        } else if (by && block.model && !told()) {
          if (wasStopped) why = this.atLimitText(chat, block);
          else this.setLimit(chat, r, block.resetsAt, false, undefined, block.model);
        }
      }
    }
    if (by) this.caller(by.id); // may have been stopped, or moved to a local model, while this call was checked
    const wall = by && this.chatWallReason(by.accountId, chat.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    return gone() ?? (by && this.limitText(chat)) ?? why;
  }

  // Moves an idle chat off a full/blocked account or model lazily right before starting new work.
  // One at a time: who comes while one is under way gets its outcome. stopped: also a stopped chat, for a message to it.
  private tryLazyHandover(chat: Chat, quiet = false, stopped = false): Promise<boolean> {
    const r = this.runtime(chat.id);
    if (r.lazyMove) return r.lazyMove;
    this.limitText(chat); // a limit whose time has passed may let it go on by itself first
    if (r.lazyMove) return r.lazyMove;
    const move = this.moveLazily(chat, quiet, stopped).finally(() => {
      if (r.lazyMove === move) r.lazyMove = null;
    });
    return (r.lazyMove = move);
  }

  // The same for a message of another chat that is about to come: a turn that a limit cut goes on in front of it.
  private async moveForMessage(chat: Chat): Promise<boolean> {
    const r = this.runtime(chat.id);
    this.limitText(chat);
    const other = r.lazyMove;
    const { cut = false, model = null } = r.limit ?? {};
    const from = this.accounts.get(chat.accountId)?.name ?? 'unknown';
    const moved = await this.tryLazyHandover(chat);
    if (moved && cut && !other) this.runHeld(chat, r, this.goOnAfterMove(this.whoHitLimit(model, from), this.accountOf(chat), r.turnFor));
    return moved;
  }

  private async moveLazily(chat: Chat, quiet: boolean, stopped: boolean): Promise<boolean> {
    const { stoppedAt } = chat;
    const isStopped = () => (stopped ? chat.stoppedAt !== stoppedAt : chat.state === 'stopped' || this.runtime(chat.id).stopping);
    if (this.closing || this.chats.get(chat.id) !== chat || this.doneText(chat) || (!stopped && chat.state === 'stopped') || chat.openElsewhere || this.heldByMerge(chat) || this.moving.has(chat.id)) {
      return false;
    }
    if (!this.handoverEnabled(chat)) return false;
    const r = this.runtime(chat.id);
    if (this.atWork(r) || r.interrupting || r.userQuestions.size > 0 || r.permissionRequests.size > r.pairs.size || r.heldHandover) return false;
    const block = this.chatLimitBlock(chat);
    if (!block.blocked) return false;
    r.triedAccounts.add(chat.accountId);
    for (;;) {
      const from = chat.accountId;
      const target = await this.pickNextAccount(chat, r, block.model).catch((err: unknown) => {
        this.log(`looking for an account for ${this.who(chat.id, chat)} failed: ${appError(err)}`);
        return null;
      });
      if (!target || chat.accountId !== from) return false; // or it has moved meanwhile
      if (this.closing || this.chats.get(chat.id) !== chat || isStopped() || this.doneText(chat) || this.heldByMerge(chat)) return false;
      try {
        await this.moveChatAccount(chat, target, { why: 'limit', start: false, limitModel: block.model, quiet });
        const current = this.accounts.get(chat.accountId);
        if (!current || this.cannotRun(current)) {
          r.triedAccounts.add(target.id);
          continue;
        }
        return true;
      } catch {
        const freshTarget = this.accounts.get(target.id);
        if (!freshTarget || this.cannotRun(freshTarget)) {
          r.triedAccounts.add(target.id);
          continue;
        }
        return false;
      }
    }
  }

  // The rules have changed. A chat that is held at its limit with work waiting, and may move now, goes on elsewhere as if
  // they had been so when the limit hit; one that may not stays as it is, and one without work moves with its next message.
  private moveIfHeld(chat: Chat): void {
    const r = this.runtime(chat.id);
    if (chat.state !== 'account_limit' || !this.handoverEnabled(chat) || !(r.limit?.cut || r.queue.some((d) => !d.shell))) return;
    if (this.heldByMerge(chat)) r.moveAfterMerge = true;
    else void this.lazyHandoverAndRun(chat, true);
  }

  // Starts what was kept in the chat at its limit, which starts no turn by itself. goOn: the prompt for a cut turn.
  private runHeld(chat: Chat, r: Runtime, goOn: Delivery | null): void {
    const next = r.queue.findIndex((d) => !d.restored);
    if (goOn) {
      r.queue.splice(next < 0 ? r.queue.length : next, 0, goOn); // in front of what came since
      r.cutWaits = true;
    } else if (next < 0) {
      const last = r.queue.findLast((d) => !d.shell);
      if (last) last.restored = false;
    }
    if (!r.queue.some((d) => !d.restored)) return;
    if (r.proc) this.drain(chat.id);
    else this.ensureProcess(chat);
  }

  // held: what waits in it was kept at its limit and starts no turn by itself. quiet: the caller tells the user.
  private async lazyHandoverAndRun(chat: Chat, held = false, quiet = false): Promise<void> {
    const r = this.runtime(chat.id);
    this.limitText(chat); // a limit whose time has passed may let it go on by itself first
    if (r.goingOn) return; // that move goes on with all that waits
    const other = r.lazyMove; // who began that move puts the prompt to go on
    const { cut = false, model = null } = r.limit ?? {};
    const from = this.accountOf(chat).name;
    r.goingOn = true;
    const moved = await this.tryLazyHandover(chat, quiet).finally(() => (r.goingOn = false));
    if (this.closing || this.chats.get(chat.id) !== chat || chat.state === 'stopped' || r.stopping || this.doneText(chat)) return;
    if (!moved && held && !quiet && this.goesOnAlone(chat, r)) this.holdForRoom(chat, r); // as the rules are now
    // A move that runs already goes on with all that waits. What came for a held chat meanwhile hears of the limit below.
    if (!moved && ((held && !r.queue.some((d) => !d.restored)) || this.moving.has(chat.id))) return;
    if (moved) {
      const current = this.accounts.get(chat.accountId);
      if (!current || this.cannotRun(current)) return;
      if (held || cut) this.runHeld(chat, r, cut && !other ? this.goOnAfterMove(this.whoHitLimit(model, from), current, r.turnFor) : null);
      else if (r.queue.some((d) => !d.restored)) {
        if (r.proc) this.drain(chat.id);
        else this.ensureProcess(chat);
      }
      return;
    }
    const blocked = this.chatLimitBlock(chat);
    if (blocked.blocked) {
      const msg = this.stopAtNoLimit(chat, r, cut, blocked.resetsAt, blocked.model);
      this.failPending(chat.id, msg);
    } else if (r.queue.some((d) => !d.restored)) {
      if (r.proc) this.drain(chat.id);
      else this.ensureProcess(chat);
    }
  }

  // Moves a chat in place to another account (same id, card, place, team, coder role, asks, needs and transcript).
  // Shared by manual move_chat_account and automatic limit handover.
  async moveChatAccount(
    chat: Chat,
    toAccount: Account,
    opts: { why: 'user' | 'limit'; start?: boolean; limitModel?: string | null; quiet?: boolean } = { why: 'user' }, // quiet: the caller tells the user
  ): Promise<Chat> {
    if (chat.accountId === toAccount.id) return { ...chat };
    const moveWall = this.moveWallReason(chat.accountId, toAccount.id);
    if (moveWall) throw new Error(moveWall);
    if (this.moving.has(chat.id)) throw new Error(`"${chat.name}" is already moving to another account.`);
    const done = this.doneText(chat);
    if (done) throw new Error(done);
    if (this.heldByMerge(chat)) throw new Error('The task is being merged: move its coder again in a moment.');
    if (opts.why === 'user') {
      if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
      if (this.moving.has(chat.id)) throw new Error(`"${chat.name}" is already moving to another account.`);
    } else if (chat.openElsewhere) {
      throw new Error(`"${chat.name}" is open elsewhere.`);
    }
    const r = this.runtime(chat.id);
    if (this.atWork(r) || r.interrupting) throw new Error('Wait for its turn to end, or stop it first.');
    if (r.userQuestions.size > 0) throw new Error('Answer or skip its question first, or stop it.');
    if (r.permissionRequests.size > r.pairs.size) throw new Error('Wait for its permission request to be answered, or stop it first.');
    this.assertAllowed(chat.projectId, chat.taskId, toAccount);
    this.assertRunnable(toAccount);
    this.assertMayMove(chat, toAccount);

    const wasStopped = chat.state === 'stopped';
    this.moving.add(chat.id);
    try {
      // Detach any running or starting CLI before awaiting its exit, so two CLIs never overlap and the session file flushes.
      const proc = r.proc;
      const start = r.startPromise;
      r.startGen++;
      r.starting = false;
      r.startPromise = null;
      r.pendingStart = null;
      this.letGo(chat, r);
      if (proc || start) {
        r.oldToken = r.token;
        r.token = newToken();
        const started = proc ? Promise.resolve(proc) : start!;
        r.killed = Promise.all([r.killed, started.then((p) => p && this.end(chat.id, p))]);
      }
      await r.killed;

      // Re-check invariants after awaiting process exit.
      if (this.closing) throw new Error('The app is closing.');
      if (this.chats.get(chat.id) !== chat) throw new Error(`"${chat.name}" is no longer in the app.`);
      const doneAfter = this.doneText(chat);
      if (doneAfter) throw new Error(doneAfter);
      if (this.heldByMerge(chat)) throw new Error('The task is being merged: move its coder again in a moment.');
      if (!wasStopped && chat.state === 'stopped') throw new Error(`"${chat.name}" was stopped while moving.`);
      const freshTo = this.accounts.get(toAccount.id);
      if (!freshTo) throw new Error(`No account ${toAccount.id}`);
      if (chat.accountId === freshTo.id) return { ...chat };
      const moveWallAfter = this.moveWallReason(chat.accountId, freshTo.id);
      if (moveWallAfter) throw new Error(moveWallAfter);
      this.assertAllowed(chat.projectId, chat.taskId, freshTo);
      this.assertRunnable(freshTo);
      this.assertMayMove(chat, freshTo);

      const fromAccount = this.accountOf(chat);
      const oldModel = chat.model;
      this.settleFork(chat);
      this.undoPendingGeminiPlan(chat.id);
      const prevHandoff = this.store.handoff(chat.id);
      const oldFork = prevHandoff?.fork;
      const oldGeminiCopy = prevHandoff?.geminiCopy;
      const srcAccount = oldFork
        ? (this.accountConfig(oldFork.sourceAccountId) ?? fromAccount)
        : oldGeminiCopy
          ? (this.accountConfig(oldGeminiCopy.sourceAccountId) ?? fromAccount)
          : fromAccount;
      const srcSessionId = oldFork
        ? oldFork.sourceSessionId
        : oldGeminiCopy
          ? oldGeminiCopy.sourceSessionId
          : chat.sessionId;

      // A staged Claude copy that never ran goes first: found again as the source, it would hide what the original gained since.
      if (oldFork) removeStagedFork(oldFork.stagedPath, oldFork.sourcePath);

      let nextLeft = [...(prevHandoff?.geminiLeft ?? [])];

      const briefSource: BriefSource = { fromAccountId: fromAccount.id, srcAccountId: srcAccount.id, srcSessionId, why: opts.why };
      const buildFallbackBrief = (): { hasHistory: boolean; brief: string } =>
        this.buildSafeBrief(
          chat,
          fromAccount,
          freshTo,
          srcAccount,
          srcSessionId,
          opts.why,
          r,
          !!prevHandoff?.brief || !!prevHandoff?.geminiCopy?.fallbackBrief,
        );

      let mode: 'fork' | 'brief' = 'brief';
      let forkFallback = false;
      let hasHistory = false;
      let nextHandoff: ChatHandoff | null = null;
      let nextSessionId: string | null = null;

      // An imported copy must never continue the outside session itself; moving it back to the original account
      // before its first turn must fork again instead of resuming srcSessionId directly.
      const isImportedSource =
        !!chat.importedFrom &&
        chat.importedFrom.accountId === srcAccount.id &&
        chat.importedFrom.sessionId === srcSessionId;

      if (srcSessionId && srcAccount.id === freshTo.id && !isImportedSource) {
        // Moved back to the original account before any turn ran on the intermediate account.
        mode = 'fork';
        hasHistory = true;
        nextSessionId = srcSessionId;
        if (freshTo.provider === 'gemini') {
          const toHome = realPath(geminiHome(freshTo, this.home));
          nextLeft = nextLeft.filter((x) => !(x.accountHome === toHome && x.sessionId === srcSessionId));
        }
      } else if (srcSessionId && srcAccount.provider === 'claude' && freshTo.provider === 'claude') {
        const prepared = prepareFork({
          srcConfigRoot: claudeConfigRoot(srcAccount, this.home),
          dstConfigRoot: claudeConfigRoot(freshTo, this.home),
          sessionId: srcSessionId,
          srcCwd: chat.cwd,
          dstCwd: chat.cwd,
        });
        if (prepared) {
          mode = 'fork';
          hasHistory = true;
          nextHandoff = {
            fork: {
              sourceAccountId: srcAccount.id,
              sourceSessionId: prepared.sessionId,
              sourcePath: prepared.sourcePath,
              stagedPath: prepared.stagedPath,
            },
          };
        } else {
          forkFallback = true;
        }
      } else if (srcSessionId && srcAccount.provider === 'gemini' && freshTo.provider === 'gemini') {
        const srcHome = geminiHome(srcAccount, this.home);
        const dstHome = geminiHome(freshTo, this.home);
        const dstKey = realPath(dstHome);
        const expectedDst = nextLeft.find((x) => x.accountHome === dstKey && x.sessionId === srcSessionId)?.fingerprint ?? null;
        const plan = planGeminiCopy({
          srcHome,
          dstHome,
          sessionId: srcSessionId,
          replaceIfMatches: expectedDst,
        });
        if (plan) {
          // Persist the write-ahead plan BEFORE touching any files so an engine crash mid-copy can be undone cleanly.
          this.saveHandoff(chat.id, {
            ...(prevHandoff ?? {}),
            geminiPlan: {
              sourceAccountId: srcAccount.id,
              sourceSessionId: plan.sessionId,
              sourceDbPath: plan.sourceDbPath,
              copiedDbPath: plan.copiedDbPath,
              copiedBrainPath: plan.copiedBrainPath,
              aside: plan.aside,
            },
          });
          if (executeGeminiCopy(plan)) {
            const srcFp = fingerprintGeminiSession(srcHome, srcSessionId);
            if (srcFp) {
              const srcKey = realPath(srcHome);
              nextLeft = nextLeft.filter((x) => !(x.accountHome === srcKey && x.sessionId === srcSessionId));
              nextLeft.push({ accountHome: srcKey, sessionId: srcSessionId, fingerprint: srcFp });
            }
            mode = 'fork';
            hasHistory = true;
            nextSessionId = plan.sessionId;
            nextHandoff = {
              geminiCopy: {
                sourceAccountId: srcAccount.id,
                sourceSessionId: plan.sessionId,
                sourceDbPath: plan.sourceDbPath,
                copiedDbPath: plan.copiedDbPath,
                copiedBrainPath: plan.copiedBrainPath,
                ...(plan.aside.length ? { aside: plan.aside } : {}),
                fallbackBrief: buildFallbackBrief().brief,
                briefSource,
              },
            };
          } else {
            this.undoPendingGeminiPlan(chat.id);
            forkFallback = true;
          }
        } else {
          forkFallback = true;
        }
      }

      if (mode === 'brief') {
        const built = buildFallbackBrief();
        hasHistory = built.hasHistory;
        if (hasHistory && built.brief) nextHandoff = { brief: built.brief, briefSource };
      }

      const mapped = mapModelAndEffort(fromAccount, freshTo, chat.model, chat.effort, this.rulesFor(chat.projectId, chat.taskId));
      const nextPermissionMode: PermissionMode =
        freshTo.provider === 'local' && chat.permissionMode === 'auto'
          ? chat.isCoder
            ? 'accept_edits'
            : 'manual'
          : freshTo.provider === 'gemini' && chat.permissionMode === 'accept_edits'
            ? 'manual'
            : chat.permissionMode;
      this.releaseLocalSlot(chat.id, fromAccount.id);
      this.store.atomic(() => {
        this.saveHandoff(chat.id, { ...(nextHandoff ?? {}), ...(nextLeft.length ? { geminiLeft: nextLeft } : {}) });
        if (this.onlyAnswers(chat)) chat.ranLocal = true;
        chat.accountId = freshTo.id;
        chat.sessionId = nextSessionId;
        chat.model = mapped.model;
        chat.effort = mapped.effort;
        chat.permissionMode = nextPermissionMode;
        chat.warmUntil = null;
        chat.commands = [];
        r.refusedCommands = new Map();
        chat.imageInput = freshTo.provider === 'claude' ? true : null;
        if (mode === 'brief') {
          chat.contextTokens = null;
          chat.contextWindow = mapped.contextWindow;
          r.contextWarned75 = false;
          r.nudged.knew.clear();
        } else {
          chat.contextWindow = mapped.contextWindow ?? (mapped.model === oldModel ? chat.contextWindow : null);
        }
        chat.moved = { fromAccountId: fromAccount.id, at: this.iso(), why: opts.why, mode };
        if (r.limit) {
          clearTimeout(r.limit.timer);
          r.limit = null;
          r.limitTold = false;
          this.keepCut(chat.id, false);
        }
        chat.limitResetsAt = null;
        chat.limitModel = null;
        r.moveAfterMerge = false;
        if (onlyAnswers(freshTo)) {
          this.clearPermissions(r, `You were moved to ${freshTo.name}`); // the app's own: whether it may give work
          this.freeTeams([...this.chats.values()].filter((c) => c.parentId === chat.id)); // in tasks that are done
        }
        if (wasStopped) {
          chat.state = 'stopped';
          chat.stopping = false;
        } else {
          chat.state = r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
        }
        this.saveChat(chat);
        const limitWho = opts.limitModel ? `${modelLimitLabel(opts.limitModel)} on ${fromAccount.name}` : fromAccount.name;
        const whyText = opts.why === 'limit' ? ` (${limitWho} hit its limit)` : '';
        const byYou = opts.why === 'user' ? 'Moved by you.' : '';
        const howText =
          mode === 'fork'
            ? 'Session copied.'
            : !hasHistory
              ? ''
              : forkFallback
                ? 'Could not copy the session; started fresh with a summary.'
                : 'Started fresh with a summary.';
        const modelLabel = freshTo.models.find((m) => m.id === mapped.model)?.label ?? mapped.model;
        const nowOn = `Now on ${modelLabel}${mapped.effort ? `, ${mapped.effort}` : ''}.`;
        const noteText = [`Moved from ${fromAccount.name} to ${freshTo.name}${whyText}.`, byYou, howText, nowOn].filter(Boolean).join(' ');
        this.transcript(chat.id, { type: 'note', text: noteText });
        this.newMessage({
          from: 'app',
          to: chat.id,
          kind: 'note',
          text: noteText,
          status: 'delivered',
          reason: opts.why === 'limit' ? `${limitWho} hit its limit` : 'Moved by you',
        });
        if (opts.why === 'user') this.freshTry(r);
        else if (!opts.quiet) this.notify(chat, `${chat.name} moved to ${freshTo.name}`, `${limitWho} hit its limit. ${howText || 'Continuing there.'}`);
      });
      // Close any asks/tells/pairs that now cross the wall after moving accounts (manual or automatic handover).
      this.closeWalledAsks(`"${chat.name}" moved to another account.`);
      // An unstarted Gemini copy goes only AFTER the new state is safely committed: its source may be the only other one.
      if (oldGeminiCopy) {
        removeGeminiCopy(oldGeminiCopy.copiedDbPath, oldGeminiCopy.copiedBrainPath, oldGeminiCopy.sourceDbPath);
        restoreGeminiAside(oldGeminiCopy.aside);
      }
      this.log(`${this.who(chat.id)} moved from ${fromAccount.name} to ${freshTo.name} (${opts.why}, ${mode})`);
    } finally {
      this.moving.delete(chat.id);
      this.moveOver(chat.id);
    }

    if (!wasStopped && !this.closing && (opts.start || r.queue.some((d) => !d.restored))) {
      this.ensureProcess(chat);
    }
    return { ...chat };
  }

  // Builds a handover/fresh-chat summary omitting every chat, message and relationship walled off from toAccount.
  private buildSafeBrief(
    chat: Chat,
    fromAccount: Account,
    toAccount: Account,
    srcAccount: Pick<Account, 'id' | 'name' | 'provider' | 'configDir'>,
    srcSessionId: string | null,
    why: 'user' | 'limit',
    r: Runtime,
    hasExtraHistory = false,
  ): { hasHistory: boolean; brief: string } {
    const viewerAccountId = toAccount.id;
    const wall = this.hasWall(viewerAccountId);
    const unread = this.store.queuedTo(chat.id);
    const ownCalls = new Set<string>();
    const transcript = this.store.lastTranscriptEvents(chat.id, 120).filter(({ item }) => {
      if (item.type === 'user_text') {
        // What it has not read yet comes to it by itself.
        if (unread.some((m) => m.from === item.from && (item.from === 'user' ? item.text === m.text : item.text.includes(m.text)))) return false;
        if (item.from !== 'user' && item.from !== 'app') return !!this.visiblePeer(viewerAccountId, item.from);
      }
      if (!wall) return true;
      // The app's notes, and what its tools were told and gave back, do not say whose words they hold.
      if (item.type === 'tool_call') {
        const own = !CHAT_TOOLS.some((t) => item.name.endsWith(`__${t}`));
        if (own) ownCalls.add(item.callId);
        else if (item.subagentOf) ownCalls.delete(item.subagentOf); // what that agent brings back may be an answer
        return own;
      }
      if (item.type === 'tool_result') return ownCalls.has(item.callId);
      return item.type !== 'note' && item.type !== 'error' && !(item.type === 'user_text' && item.from === 'app');
    });
    const historyPath = this.historyFileOf(srcAccount, srcSessionId, chat.cwd);
    // A CLI on a screen names its session before any turn; notes and errors of the app are no history either.
    const anyHistory =
      !!(srcSessionId && (chat.lastTurnAt || historyPath)) ||
      hasExtraHistory ||
      transcript.some(({ item }) => item.type !== 'note' && item.type !== 'error') ||
      !!(chat.card.knows || chat.card.sendMe || chat.card.asksUserFirst) ||
      !!chat.needs?.length;
    if (!anyHistory) return { hasHistory: false, brief: '' };

    const nameOf = (id: Id) => this.visiblePeer(viewerAccountId, id)?.name ?? 'another chat';
    const openAsks: { direction: 'incoming' | 'outgoing'; peerName: string; text: string }[] = [];
    for (const a of r.outgoing.filter((x) => !x.done)) {
      const peer = this.visiblePeer(viewerAccountId, a.to);
      if (!peer) continue;
      const m = this.store.getMessage(a.messageId);
      openAsks.push({ direction: 'outgoing', peerName: peer.name, text: m?.text ?? '' });
    }
    const incoming = [...r.jobs.flatMap((j) => j.askers), ...r.queue.flatMap((d) => d.waiter ?? [])].filter((x) => !x.done);
    for (const a of incoming) {
      const peer = this.visiblePeer(viewerAccountId, a.from);
      if (!peer) continue;
      const m = this.store.getMessage(a.messageId);
      openAsks.push({ direction: 'incoming', peerName: peer.name, text: m?.text ?? '' });
    }
    const recentMessages = this.store
      .recentMessagesOf(chat.id, 12)
      .filter((m) => !(m.to === chat.id && m.status === 'queued') && !(m.parts && m.status === 'failed')) // a failed one lives on in parts
      .filter((m) => !(wall && m.from === 'app' && !m.parts && !m.replyTo) && this.visibleMessage(viewerAccountId, m))
      .map((m) => ({
        from: m.from === 'user' ? 'user' : m.from === 'app' ? 'app' : nameOf(m.from),
        kind: m.kind,
        text: m.parts ? this.visibleParts(viewerAccountId, m.parts).map((p) => p.text).join('') : m.text,
        at: m.at,
        byLocal: m.byLocal,
      }));
    const brief = buildHandoverBrief(
      {
        chat,
        fromAccount,
        toAccount,
        project: this.projects.get(chat.projectId),
        task: chat.taskId ? this.tasks.get(chat.taskId) : undefined,
        parent: this.masterOf(viewerAccountId, chat),
        children: [...this.chats.values()].filter((c) => c.parentId === chat.id && !c.found && !!this.visiblePeer(viewerAccountId, c)),
        openAsks,
        recentMessages,
        ranLocal: this.ranLocal(chat),
        transcript,
        historyPath,
        why,
      },
      nameOf,
    );
    return { hasHistory: true, brief };
  }

  // The stored summary, built again from what the chat may see now: a wall may have gone up since it was made.
  private currentBrief(chat: Chat, r: Runtime): string | undefined {
    const { brief, briefSource: src } = this.store.handoff(chat.id) ?? {};
    if (!brief) return undefined;
    // Stored before its source was: good as long as no wall stands.
    if (!src && !this.hasWall(chat.accountId)) return brief;
    const account = this.accountOf(chat);
    const from = (src && this.accounts.get(src.fromAccountId)) ?? account;
    const read = (src && this.accountConfig(src.srcAccountId)) ?? from;
    return this.buildSafeBrief(chat, from, account, read, src?.srcSessionId ?? null, src?.why ?? 'user', r, true).brief;
  }

  // Where a previous session's full history lives on disk, only if the file actually exists.
  private historyFileOf(account: Pick<Account, 'provider' | 'configDir'>, sessionId: string | null, cwd: string): string | null {
    if (!sessionId || account.provider === 'local') return null;
    if (account.provider === 'claude') return findTranscript(claudeConfigRoot(account, this.home), sessionId, cwd)?.file ?? null;
    const p = logOf(geminiBrainDir(account, this.home), sessionId);
    return existsSync(p) ? p : null;
  }

  // Starts an idle or stopped chat fresh on the same account with a factual summary of its transcript.
  private async startFreshChat(chat: Chat): Promise<Chat> {
    if (this.moving.has(chat.id)) throw new Error(`"${chat.name}" is already moving.`);
    if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
    const done = this.doneText(chat);
    if (done) throw new Error(done);
    const r = this.runtime(chat.id);
    if (r.inTurn || r.starting || r.interrupting || r.heldHandover) throw new Error(`"${chat.name}" is busy: wait for its turn to finish first.`);
    const account = this.accountOf(chat);
    const wasStopped = chat.state === 'stopped';
    this.moving.add(chat.id);
    try {
      this.releaseLocalSlot(chat.id, account.id);
      const proc = r.proc;
      const start = r.startPromise;
      r.startGen++;
      r.starting = false;
      r.startPromise = null;
      r.pendingStart = null;
      this.letGo(chat, r);
      if (proc || start) {
        r.oldToken = r.token;
        r.token = newToken();
        const started = proc ? Promise.resolve(proc) : start!;
        r.killed = Promise.all([r.killed, started.then((p) => p && this.end(chat.id, p))]);
      }
      await r.killed;
      const built = this.buildSafeBrief(chat, account, account, account, chat.sessionId, 'user', r);
      const hasHistory = built.hasHistory;
      const brief = built.brief;
      const briefSource: BriefSource = { fromAccountId: account.id, srcAccountId: account.id, srcSessionId: chat.sessionId, why: 'user' };
      const defaultCtx =
        account.models.find((m) => m.id === chat.model)?.contextWindow ??
        (account.provider === 'local' ? account.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW : null);
      this.store.atomic(() => {
        this.saveHandoff(chat.id, hasHistory && brief ? { brief, briefSource } : null);
        chat.sessionId = null;
        chat.contextTokens = null;
        chat.contextWindow = defaultCtx;
        chat.warmUntil = null;
        r.contextWarned75 = false;
        r.nudged.knew.clear();
        if (!wasStopped) {
          chat.state = r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
        }
        this.saveChat(chat);
        this.transcript(chat.id, { type: 'note', text: hasHistory ? 'Started fresh with a summary.' : 'Started a fresh session.' });
      });
      this.log(`${this.who(chat.id)} started fresh with a summary`);
    } finally {
      this.moving.delete(chat.id);
      this.moveOver(chat.id);
    }
    if (!wasStopped && !this.closing && r.queue.some((d) => !d.restored)) {
      this.ensureProcess(chat);
    }
    return { ...chat };
  }

  private localContextState(chat: Chat): { pct: number; tokens: number; window: number } | null {
    const account = this.accounts.get(chat.accountId);
    if (!account || account.provider !== 'local') return null;
    const window = chat.contextWindow ?? account.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW;
    const pct = contextPct(chat.contextTokens, window);
    if (pct === null || chat.contextTokens === null) return null;
    return { pct, tokens: chat.contextTokens, window };
  }

  private localContextRefusal(
    caller: Chat,
    target: Chat,
    kind: 'ask' | 'tell',
    args: { message: string; reason: string; summary?: string | null },
  ): ToolResult | null {
    const ctx = this.localContextState(target);
    if (!ctx || ctx.pct < LOCAL_CONTEXT_BLOCK_PCT) return null;
    const usedK = Math.round(ctx.tokens / 1000);
    const capK = Math.round(ctx.window / 1000);
    const reason = `"${target.name}" is at ${ctx.pct}% of its local context window (${usedK}k / ${capK}k) and is not taking new work from other chats. Open a fresh chat, or ask the user to start "${target.name}" fresh with a summary.`;
    this.newMessage({
      from: caller.id,
      to: target.id,
      kind,
      text: args.message,
      summary: args.summary,
      status: 'failed',
      reason: args.reason,
      statusReason: reason,
    });
    return { text: `Not sent: ${reason}`, isError: true };
  }

  private isLocalQueued(chatId: Id): boolean {
    const chat = this.chats.get(chatId);
    if (!chat) return false;
    return this.localQueue.get(chat.accountId)?.includes(chatId) ?? false;
  }

  // True while a running turn is paused waiting on a live ask/ask_many call or on the owner.
  // App PairRequest cards left open from an earlier turn do not block the running CLI.
  private isTurnWaiting(r: Runtime): boolean {
    const cliPerm = [...r.permissionRequests].some((id) => !r.pairs.has(id));
    return cliPerm || r.userQuestions.size > 0 || this.heldCalls(r).length > 0 || r.outgoing.some((a) => a.call !== null);
  }

  // Holds a local concurrency slot only while the model can actually be working: releases it while waiting on a
  // live ask/ask_many or on the owner, and re-claims it immediately when the wait ends (even briefly above maxConcurrent).
  private syncLocalSlotForTurn(chat: Chat, r: Runtime): void {
    if (!r.inTurn) return;
    const account = this.accounts.get(chat.accountId);
    if (!account || account.provider !== 'local') return;
    if (this.isTurnWaiting(r)) {
      const active = this.localActive.get(account.id);
      if (active?.delete(chat.id)) {
        this.syncLocalLoad(account.id);
        this.drainLocalQueue(account.id);
      }
      return;
    }
    let active = this.localActive.get(account.id);
    if (!active) {
      active = new Set();
      this.localActive.set(account.id, active);
    }
    if (!active.has(chat.id)) {
      active.add(chat.id);
      this.syncLocalLoad(account.id);
    }
  }

  private syncLocalLoad(accountId: Id): void {
    const account = this.accounts.get(accountId);
    if (!account || account.provider !== 'local') return;
    const active = this.localActive.get(accountId)?.size ?? 0;
    const queue = this.localQueue.get(accountId) ?? [];
    const prev = account.localStatus;
    if (!prev || prev.activeTurns !== active || prev.queuedTurns !== queue.length) {
      account.localStatus = {
        reachable: prev?.reachable ?? true,
        ...(prev?.loadedModels ? { loadedModels: prev.loadedModels } : {}),
        ...(prev?.error !== undefined ? { error: prev.error } : {}),
        activeTurns: active,
        queuedTurns: queue.length,
      };
      this.emit({ type: 'account', account });
    }
    for (let i = 0; i < queue.length; i++) {
      const waitingChat = this.chats.get(queue[i]!);
      if (!waitingChat) continue;
      const ahead = Math.max(1, active + i);
      const text = `Waiting for ${account.name} (${ahead} ahead)`;
      if (waitingChat.step?.text !== text) {
        this.showStep(waitingChat, { text, since: waitingChat.step?.since ?? this.iso() });
      }
    }
  }

  private acquireLocalSlot(chat: Chat): boolean {
    const account = this.accounts.get(chat.accountId);
    if (!account || account.provider !== 'local') return true;
    const max = Math.max(1, account.local?.maxConcurrent ?? 1);
    let active = this.localActive.get(account.id);
    if (!active) {
      active = new Set();
      this.localActive.set(account.id, active);
    }
    if (active.has(chat.id)) return true;
    let queue = this.localQueue.get(account.id);
    if (!queue) {
      queue = [];
      this.localQueue.set(account.id, queue);
    }
    if (active.size < max && (queue.length === 0 || queue[0] === chat.id)) {
      if (queue[0] === chat.id) queue.shift();
      active.add(chat.id);
      this.syncLocalLoad(account.id);
      return true;
    }
    if (!queue.includes(chat.id)) queue.push(chat.id);
    this.syncLocalLoad(account.id);
    return false;
  }

  private releaseLocalSlot(chatId: Id, accountId?: Id): void {
    const affected = new Set<Id>();
    const ids = accountId ? [accountId] : [...new Set([...this.localActive.keys(), ...this.localQueue.keys()])];
    for (const aid of ids) {
      const active = this.localActive.get(aid);
      if (active?.delete(chatId)) affected.add(aid);
      const queue = this.localQueue.get(aid);
      if (queue) {
        const idx = queue.indexOf(chatId);
        if (idx >= 0) {
          queue.splice(idx, 1);
          affected.add(aid);
        }
      }
    }
    for (const aid of affected) {
      this.syncLocalLoad(aid);
      this.drainLocalQueue(aid);
    }
  }

  private drainLocalQueue(accountId: Id): void {
    if (this.closing) return;
    const account = this.accounts.get(accountId);
    if (!account || account.provider !== 'local') return;
    const max = Math.max(1, account.local?.maxConcurrent ?? 1);
    while (!this.closing) {
      const active = this.localActive.get(accountId)?.size ?? 0;
      const queue = this.localQueue.get(accountId);
      if (!queue?.length || active >= max) break;
      const nextId = queue[0]!;
      const nextChat = this.chats.get(nextId);
      const r = nextChat ? this.runtimes.get(nextId) : undefined;
      if (
        !nextChat ||
        nextChat.accountId !== accountId ||
        nextChat.state === 'stopped' ||
        nextChat.state === 'crashed' ||
        this.moving.has(nextId) ||
        !r?.queue.some((d) => !d.restored) ||
        (!r.proc && !r.starting)
      ) {
        queue.shift();
        if (nextChat && r && !r.inTurn && nextChat.step?.text.startsWith('Waiting for ')) this.showStep(nextChat, null);
        this.syncLocalLoad(accountId);
        continue;
      }
      if (!r.proc || r.inTurn || r.starting || r.interrupting || this.heldByMerge(nextChat)) break;
      const before = active;
      this.drainNow(nextId);
      const after = this.localActive.get(accountId)?.size ?? 0;
      if (after <= before && queue[0] === nextId) break;
    }
  }

  // The session cost total to hand Claude on resume/fork so the next turn reports only what it adds.
  // For a Claude session, also reads the last cost-state of the file that is actually resumed (so an outside session
  // that ran further after import, or a staged copy frozen earlier, uses the right baseline).
  private sessionCostFor(account: Account, chat: Chat, fork: ForkHandoff | undefined): number | undefined {
    const costSessionId = fork ? fork.sourceSessionId : chat.sessionId;
    const stored = costSessionId ? this.store.sessionCost(costSessionId) : undefined;
    if (account.provider !== 'claude') return stored;
    const file = fork
      ? (fork.stagedPath ?? fork.sourcePath)
      : chat.sessionId
        ? (findTranscript(claudeConfigRoot(account, this.home), chat.sessionId, chat.cwd)?.file ?? null)
        : null;
    const fileCost = file ? readClaudeSessionCost(file) : null;
    if (fileCost === null) return stored;
    if (fork?.stagedPath) return fileCost;
    return stored !== undefined ? Math.max(stored, fileCost) : fileCost;
  }

  // Starts the next queued delivery soon, outside the adapter's event listener: an adapter may still be
  // finishing the event that ended the turn.
  private drain(chatId: Id): void {
    setImmediate(async () => {
      try {
        const chat = this.chats.get(chatId);
        const r = chat && this.runtime(chatId);
        const begins = !!r?.proc && !r.inTurn && !r.starting && !r.interrupting && r.queue.some((d) => !d.restored);
        if (begins && chat?.sessionId && (await this.stillOpenElsewhere(chat))) return; // freed() goes on with it
        this.drainNow(chatId);
      } catch (err) {
        this.log(`starting the next turn of ${this.who(chatId)} failed: ${appError(err)}`);
      }
    });
  }

  private drainNow(chatId: Id): void {
    if (this.closing) return;
    const chat = this.chats.get(chatId);
    if (!chat || this.heldByMerge(chat) || this.moving.has(chatId)) return;
    const r = this.runtime(chatId);
    if (r.heldHandover) return; // what came meanwhile goes after the cut turn, once it has moved
    this.dropOrders(r);
    const blocked = this.chatLimitBlock(chat);
    if (blocked.blocked && this.handoverEnabled(chat) && !this.atWork(r) && !r.starting && !r.interrupting && chat.state !== 'stopped' && !chat.openElsewhere && r.queue.some((d) => !d.restored)) {
      void this.lazyHandoverAndRun(chat);
      return;
    }
    const hasUserTry = r.queue.some((d) => !d.restored && d.from === 'user' && !d.byApp);
    if (blocked.blocked && blocked.model && !hasUserTry && !this.limitText(chat) && !this.atWork(r) && !r.starting && !r.interrupting && chat.state !== 'stopped' && r.queue.some((d) => !d.restored)) {
      this.setLimit(chat, r, blocked.resetsAt, false, undefined, blocked.model);
      this.failPending(chatId, this.limitText(chat)!);
      return;
    }
    if (this.limitText(chat)) return;
    if (!r.proc || r.inTurn || r.starting || r.interrupting || this.restartIfFree(chat, r)) return;
    this.dropWalled(chat);
    // What is restored goes in with the next message and starts no turn. A slash command must be a whole prompt: it gets its
    // own turn first, after the user's messages from before it. Not what just failed: it would fail for ever.
    let i = r.queue.findIndex((d) => !d.restored);
    if (i < 0) return;
    if (!this.acquireLocalSlot(chat)) return;
    const command = r.queue.findIndex((d, n) => (d.restored ? !r.failed.has(d.messageId) : n === i) && slashName(d.text));
    if (command >= 0) i = r.queue.slice(0, command).findLastIndex((d) => d.from === 'user' && !d.shell && !slashName(d.text) && !r.failed.has(d.messageId));
    if (i < 0) i = command;
    const [next] = r.queue.splice(i, 1);
    this.startTurn(this.chat(chatId), r, next!);
  }

  // What a chat has not read yet, from the stored messages, to go in front of its next turn. The app's own notes are read
  // there by themselves (startTurn).
  private waiting(chatId: Id): Delivery[] {
    const needs = this.runtime(chatId).jobs.flatMap((j) => j.needs);
    return this.store.queuedTo(chatId).flatMap((m): Delivery[] => {
      const from = this.chats.get(m.from) ?? this.removed.get(m.from);
      if (m.from !== 'user' && !from) return [];
      const text =
        m.kind === 'answer' ? this.answerLetter(from!, m.replyTo ?? m.id, this.wroteLocally(m, from!) ? asMaterial(from!.name, m.text) : m.text)
        : m.kind === 'ask' || m.kind === 'tell' ? this.letter(from!, m.text, m.summary)
        : m.byApp ? `[From the app] ${m.text}`
        : m.text;
      const images = m.images && this.storedImages(m.images);
      const answerTo = needs.find((a) => a.answer === m.id); // a job goes on once it is read
      return [{ text, from: m.from, waiter: null, messageId: m.id, restored: true, ...(answerTo ? { answerTo } : {}), ...(m.byApp ? { byApp: true } : {}), ...(m.kind === 'shell' ? { shell: true } : {}), ...(images ? { images } : {}) }];
    });
  }

  // Puts what the chat has not read in front of its next turn: all of it, or of these (what a call of a cut turn held).
  private restore(chat: Chat, only?: (Id | undefined)[]): void {
    const r = this.runtime(chat.id);
    const held = new Set([...r.queue.map((q) => q.messageId), ...(r.given ?? [])]);
    const rows = this.waiting(chat.id);
    r.queue.push(...rows.filter((d) => !held.has(d.messageId) && (!only || only.includes(d.messageId!))));
    const at = (d: Delivery) => rows.findIndex((x) => x.messageId === d.messageId); // in the order they were sent
    r.queue = [...r.queue.filter((d) => d.restored).sort((a, b) => at(a) - at(b)), ...r.queue.filter((d) => !d.restored)];
  }

  private storedImages(refs: ImageRef[]): Delivery['images'] {
    try {
      return { refs, data: refs.map((i) => this.images!.read(i.id)) };
    } catch (err) {
      this.log(`reading the images of a message failed: ${appError(err)}`); // the text still goes
      return undefined;
    }
  }

  // typed: the user typed it on the chat's screen, so the CLI has it already and gets only what waited for this turn.
  // Without a text, the CLI went on by itself. also: what else it has already.
  private startTurn(chat: Chat, r: Runtime, d: Delivery, typed = false, also: Delivery[] = []): void {
    r.inTurn = true;
    this.outside.ownTurn(chat);
    r.aside = false;
    r.turn++;
    r.turnRefusals = 0;
    r.refusalStopped = false;
    // A slash command is the whole prompt: what waits stays for the turn after it. What came after a command that waits too
    // goes after that one.
    const command = !!slashName(d.text);
    const before = r.queue.findIndex((q) => q.restored && slashName(q.text) && !r.failed.has(q.messageId));
    const restored = command || (typed && !d.text) ? [] : r.queue.slice(0, before < 0 ? undefined : before).filter((q) => q.restored && !slashName(q.text));
    r.queue = r.queue.filter((q) => !restored.includes(q));
    const all = [...restored, ...also, d];
    r.turnFor = all.some((q) => q !== d && q.from === 'user' && !q.shell) ? 'user' : turnFor(d);
    r.userSpokeLast = d.from === 'user' && !d.byApp;
    r.commandTurn = command;
    r.lastStep = null;
    r.toolNames.clear();
    r.sentNow = [];
    r.opened = [];
    r.lastSign = this.now();
    r.calls.clear();
    // A turn the CLI starts by itself goes on with what an agent of its brought back: the list stays.
    if (!typed || d.text) r.agents.nextMessage();
    chat.agents = r.agents.shown;
    chat.step = this.stepNow(chat, r);
    // The CLI gets all of it as one prompt; the transcript keeps each with its own sender.
    let text = (typed ? restored : [...restored, d]).map((q) => q.text).join('\n\n');
    const images = (typed ? restored : all).flatMap((q) => q.images?.data ?? []);
    r.turnWaiters = [d, ...restored, ...also].flatMap((q) => q.waiter ?? []);
    r.given = all.flatMap((q) => q.messageId ?? []);
    for (const id of r.given) if (!r.toldBy.has(id) && this.store.getMessage(id)?.kind === 'tell') r.toldBy.set(id, 'owed');
    if (typed) r.sentNow = [...restored];
    // again: it may have been given to a turn before, which was cut.
    const shown = (id: Id | null, again = false) => !!id && (r.shown.has(id) || !r.shown.add(id) || (again && this.store.showsMessage(chat.id, id)));
    for (const rec of r.turnWaiters.filter((a) => a.parked)) {
      rec.parked = false;
      this.updateWaiting(rec.from);
    }
    for (const q of [d, ...restored, ...also]) for (const a of [...(q.answerTo ? [q.answerTo] : []), ...(q.about ?? [])]) this.goesOn(chat.id, a);
    // Going on with a job for other chats is no news for the user, as the turn that left it was not.
    const jobs = r.jobs.filter((j) => j.active);
    if (r.turnFor === 'own' && jobs.length && jobs.every((j) => j.turnFor === 'chat')) r.turnFor = 'chat';
    const takesNotes = !command && !(typed && !d.text);
    const brief = takesNotes ? this.currentBrief(chat, r) : undefined; // before the transcript gets what this turn reads
    // Notes about the user's messages to this chat's managed chats, and other news that is worth no turn of its own; not what
    // still waits in the queue.
    const notes = takesNotes ? this.store.messagesTo(chat.id, 'note', 'queued').filter((n) => !r.given!.includes(n.id) && !r.queue.some((q) => q.messageId === n.id)) : [];
    if (notes.length) {
      text = `${notes.map((n) => `[Note from the app] ${n.text}`).join('\n')}\n\n${text}`;
      for (const n of notes) {
        r.given!.push(n.id);
        // From a chat: an answer that was kept for this turn.
        if (!shown(n.id, true)) this.transcript(chat.id, n.from === 'app' ? { type: 'note', text: n.text } : { type: 'user_text', text: n.text, from: n.from, messageId: n.id });
      }
    }
    r.telling = null;
    const news = takesNotes ? this.rulesNews(chat, r) : null;
    if (news) {
      text = `[Note from the app] ${news}\n\n${text}`;
      if (!shown(r.telling)) this.transcript(chat.id, { type: 'note', text: news });
    }
    r.sendingBrief = false;
    if (brief) {
      r.sendingBrief = true;
      text = `[Note from the app] ${brief}\n\n${text}`;
    }
    for (const q of all) if (q.text && !q.shell && !q.shown && !shown(q.messageId, q.restored)) this.transcript(chat.id, { type: 'user_text', text: q.text, from: q.byApp ? 'app' : q.from, ...(q.images ? { images: q.images.refs } : {}), ...withId(q.messageId) });
    if (!chat.waitingFor && !r.needsPermission) chat.state = this.begun(r) ? 'working' : 'starting';
    this.saveChat(chat);
    try {
      if (!typed) r.proc!.prompt(text, images.length ? images : undefined);
      else if (text) r.proc!.sendNow(text, images.length ? images : undefined);
    } catch (err) {
      // An adapter that refuses the prompt must not take the engine down: the turn fails instead.
      const reason = `"${chat.name}" could not take the message: ${err instanceof Error ? err.message : String(err)}`;
      r.inTurn = false;
      r.sendingBrief = false;
      this.releaseLocalSlot(chat.id, chat.accountId);
      chat.step = null;
      this.log(`${this.who(chat.id)} could not take a message: ${factsIn(String(err), 'in the chat')}`);
      this.transcript(chat.id, { type: 'error', text: reason });
      for (const rec of this.takeWaiting(r, false)) this.failAsk(rec, reason);
      r.given = null;
      this.setMessageStatus(d.messageId, 'failed');
      this.restore(chat);
      chat.state = 'idle';
      this.saveChat(chat);
    }
  }

  // Hands a message to a chat: at once if it is free, else when its turn ends. Starts the process if needed.
  // Why a removed chat, one that the app only shows, or one in a finishing or done task, takes no new work; null for any other chat.
  private doneText(chat: Chat): string | null {
    if (this.removed.has(chat.id)) return this.goneText(chat);
    if (chat.found) return this.foundText(chat);
    const task = chat.taskId ? this.tasks.get(chat.taskId) : undefined;
    return task ? this.taskClosed(task) : null;
  }

  private taskClosed(task: Task): string | null {
    if (this.finishing.has(task.id)) return `Task "${task.name}" is finishing.`;
    return task.status === 'done' ? `Task "${task.name}" is done.` : null;
  }

  // 'starting': the chat's process did not run; it starts now and takes the message as its first turn.
  private deliver(chat: Chat, d: Delivery): 'delivered' | 'starting' | 'queued' | 'refused' {
    const r = this.runtime(chat.id);
    const gone = this.doneText(chat);
    if (!d.messageId && !d.about && !gone) d = { ...d, messageId: this.newMessage({ from: d.from, to: chat.id, kind: 'note', text: d.text, status: 'queued' }).id };
    if (d.answerTo && d.messageId) d.answerTo.answer = d.messageId;
    const blocked = this.chatLimitBlock(chat);
    const canLazyMove =
      !gone &&
      chat.state !== 'stopped' &&
      !chat.openElsewhere &&
      !this.heldByMerge(chat) &&
      blocked.blocked &&
      this.handoverEnabled(chat) &&
      !this.atWork(r) &&
      !r.starting &&
      !r.interrupting &&
      !r.heldHandover &&
      !this.moving.has(chat.id);
    if (canLazyMove) {
      r.queue.push(d);
      this.setMessageStatus(d.messageId, 'queued');
      void this.lazyHandoverAndRun(chat);
      return 'starting';
    }
    // Another chat on the same account and model need not run into the same wall when handover is off: hold it cleanly.
    if (!gone && chat.state !== 'stopped' && blocked.blocked && blocked.model && !this.limitText(chat) && !this.atWork(r) && !r.starting && !r.interrupting && !r.heldHandover) {
      this.setLimit(chat, r, blocked.resetsAt, false, undefined, blocked.model);
    }
    const limit = gone ?? (chat.state === 'stopped' ? `The user stopped "${chat.name}".` : this.limitText(chat));
    if (limit) {
      if (d.waiter) this.failAsk(d.waiter, limit);
      else if (gone) this.undelivered(chat, d.messageId, gone);
      else if (d.messageId) this.keep(chat, d);
      // No turn goes on with the jobs that waited for it.
      const news = [...(d.answerTo ? [d.answerTo] : []), ...(d.about ?? [])];
      const stuck = r.jobs.filter((j) => j.needs.some((a) => news.includes(a)));
      r.jobs = r.jobs.filter((j) => !stuck.includes(j));
      for (const rec of stuck.flatMap((j) => j.askers)) this.failAsk(rec, limit);
      return 'refused';
    }
    const free = !r.inTurn && !r.starting && !this.heldByMerge(chat) && r.queue.every((q) => q.restored);
    r.queue.push(d);
    this.setMessageStatus(d.messageId, 'queued');
    if (r.proc) this.drain(chat.id);
    else this.ensureProcess(chat);
    return !free || chat.openElsewhere ? 'queued' : r.proc ? 'delivered' : 'starting';
  }

  // Leaves a message for the chat's next turn, without starting one.
  private keep(chat: Chat, d: Delivery): void {
    this.setMessageStatus(d.messageId, 'queued');
    const r = this.runtime(chat.id);
    if (!r.queue.some((q) => q.messageId === d.messageId)) r.queue.push({ ...d, restored: true });
  }

  // A message its chat will never read. Who sent a tell was told that it would: it reads this on its next turn.
  private undelivered(chat: Chat, id: Id | null, why: string): void {
    const m = id && this.store.getMessage(id);
    if (!m) return;
    this.store.atomic(() => {
      this.setMessageStatus(id, 'failed', why);
      if (m.kind !== 'tell' || !this.chats.has(m.from)) return;
      this.newMessage({ from: 'app', to: m.from, kind: 'note', replyTo: m.id, status: 'queued', text: `Your message to "${chat.name}" was not delivered: ${why} It said: ${m.text.slice(0, 300)}` });
    });
  }

  /* ---------- asks ---------- */

  private updateWaiting(chatId: Id): void {
    const chat = this.chats.get(chatId);
    const r = this.runtimes.get(chatId);
    if (!chat || !r || chat.state === 'stopped') return;
    // In a turn it waits on its live calls; after a turn that ended on tickets, on the answers they bring later.
    const open = r.outgoing.filter((a) => !a.done && !a.parked);
    const between = !r.inTurn && (['idle', 'finished_unread', 'waiting_for_chat'].includes(chat.state) || (chat.state === 'working' && !!r.over));
    const target = (open.filter((a) => a.call).at(-1) ?? (between ? open.at(-1) : undefined))?.to ?? null;
    this.syncLocalSlotForTurn(chat, r);
    if (target === chat.waitingFor) return;
    chat.waitingFor = target;
    if (r.needsPermission) chat.state = 'needs_permission';
    else if (target) chat.state = 'waiting_for_chat';
    else if (chat.state === 'waiting_for_chat') chat.state = r.inTurn ? 'working' : 'idle';
    this.saveChat(chat);
    if (!r.inTurn) this.betweenTurns(chat, r);
  }

  private resolveCall(rec: AskRec, result: ToolResult): void {
    if (rec.timer) clearTimeout(rec.timer);
    rec.timer = null;
    const call = rec.call;
    rec.call = null;
    call?.resolve(result);
    this.updateWaiting(rec.from);
  }

  // The asker's call returns a ticket; the answer wakes it later.
  private ticket(rec: AskRec): void {
    if (!rec.call || rec.done) return;
    const to = this.chats.get(rec.to);
    const quiet = to && this.quietFacts(to);
    this.resolveCall(rec, {
      text:
        `"${to?.name ?? rec.to}" has not answered yet. ${quiet ? `${quiet} ` : ''}Ticket ${short(rec.id)}: the answer comes to you later as a new message. ` +
        'Go on with other work or end your turn.',
    });
  }

  private openAsk(
    from: Chat,
    to: Chat,
    messageId: Id,
    opts: { question?: boolean; silent?: boolean; signal: AbortSignal | undefined; since?: number },
  ): { rec: AskRec; result: Promise<ToolResult> } {
    const rec: AskRec = {
      id: messageId, // so the ticket still names it after a restart
      from: from.id,
      to: to.id,
      messageId,
      question: opts.question ?? false,
      silent: opts.silent ?? false,
      resumes: [],
      call: null,
      timer: null,
      done: false,
    };
    this.runtime(from.id).outgoing.push(rec);
    this.runtime(from.id).opened.push(rec);
    return { rec, result: this.attachCall(rec, opts.signal, opts.since) };
  }

  // How long a call of this chat may wait, before its CLI gives up on it.
  private callWaitMs(chat: Chat | undefined): number {
    return this.accounts.get(chat?.accountId ?? '')?.provider === 'gemini' ? this.geminiAskWaitMs : this.askWaitMs;
  }

  // The asker's tool call, which runs since then, now waits on this ask; after askWaitMs it gets a ticket.
  private attachCall(rec: AskRec, signal: AbortSignal | undefined, since = Date.now()): Promise<ToolResult> {
    let resolve!: (r: ToolResult) => void;
    const result = new Promise<ToolResult>((res) => (resolve = res));
    rec.call = { resolve };
    rec.turn = this.runtime(rec.from).turn;
    rec.timer = setTimeout(() => this.ticket(rec), this.callWaitMs(this.chats.get(rec.from)) - (Date.now() - since));
    // A call the chat gave up on (its CLI ended the request) becomes a ticket.
    signal?.addEventListener('abort', () => this.ticket(rec), { once: true });
    this.updateWaiting(rec.from);
    return result;
  }

  private finishAsk(rec: AskRec): void {
    rec.done = true;
    if (rec.timer) clearTimeout(rec.timer);
    rec.timer = null;
    const r = this.runtimes.get(rec.from);
    if (r) r.outgoing = r.outgoing.filter((a) => a !== rec);
    if (r) r.left = r.left.filter((a) => a !== rec);
  }

  private answerAsk(rec: AskRec, by: Chat, text: string, opts: { wake?: boolean; reason?: string; summary?: string | null } = {}): void {
    const needs = by.needs?.length && !this.onlyAnswers(by) ? `\n\n[From the app] The user is shown already that "${by.name}" waits for them: ${by.needs.map((n) => `"${n.what}"`).join(', ')}. Do not ask them again for it.` : '';
    if (!rec.done) this.store.atomic(() => this.settleAnswered(rec, by, text + needs, opts));
  }

  private settleAnswered(rec: AskRec, by: Chat, text: string, opts: { wake?: boolean; reason?: string; summary?: string | null }): void {
    this.finishAsk(rec);
    this.dropNotes({ id: rec.messageId, from: rec.from });
    const shown = this.onlyAnswers(by) ? asMaterial(by.name, text) : text;
    const letter = this.answerLetter(by, rec.id, shown);
    // In the asker's hands: as the result of its call, or of another call that ends with the same text.
    const read = opts.wake === false || (!!rec.call && !rec.joined);
    if (!rec.silent) {
      this.setMessageStatus(rec.messageId, 'answered');
      const m = this.newMessage({ from: by.id, to: rec.from, kind: 'answer', text, replyTo: rec.messageId, status: 'queued', reason: opts.reason ?? null, ...(opts.summary ? { summary: opts.summary } : {}) });
      rec.answer = m.id;
      const asker = this.chats.get(rec.from);
      if (read && asker) this.handed(asker, m.id, rec.turn);
      this.emit({ type: 'pair', pair: this.store.addRoundTrip(by.id, rec.from) });
    } else if (!read) {
      rec.answer = this.newMessage({ from: by.id, to: rec.from, kind: 'note', text: letter, status: 'queued' }).id;
    }
    const d: Delivery = { text: letter, from: by.id, waiter: null, messageId: rec.answer ?? null, answerTo: rec };
    if (rec.late) {
      const asker = this.chats.get(rec.from);
      if (!read && asker) this.keep(asker, d);
      return;
    }
    if (rec.call || opts.wake === false) this.goesOn(rec.from, rec);
    if (rec.call) {
      this.resolveCall(rec, { text: shown, answer: rec.answer });
      return;
    }
    this.updateWaiting(rec.from);
    const asker = this.chats.get(rec.from);
    if (opts.wake !== false && asker) this.deliver(asker, d);
  }

  private answerLetter(by: Chat, ticket: string, text: string): string {
    if (this.store.getMessage(ticket)?.kind === 'tell') return `[Reply to your message] ${this.header(by).slice(1, -1)}\n${text}`;
    return `[Answer to your ask, ticket ${short(ticket)}] ${this.header(by).slice(1, -1)}\n${text}`;
  }

  private withSaid(rec: AskRec, reason: string): string {
    const by = this.chats.get(rec.to) ?? this.removed.get(rec.to);
    if (rec.said && by && this.onlyAnswers(by)) return `${reason}\n${asMaterial(by.name, rec.said.join('\n\n'))}`;
    return rec.said ? `${reason}\nBefore that, "${this.chats.get(rec.to)?.name ?? this.removed.get(rec.to)?.name ?? rec.to}" had replied:\n${rec.said.join('\n\n')}` : reason;
  }

  private failAsk(rec: AskRec, reason: string): void {
    if (!rec.done) this.store.atomic(() => this.settleFailed(rec, reason));
  }

  private settleFailed(rec: AskRec, reason: string): void {
    this.finishAsk(rec);
    this.dropNotes({ id: rec.messageId, from: rec.from });
    if (!rec.silent) this.setMessageStatus(rec.messageId, 'failed', reason);
    const live = !!rec.call;
    // Across a wall the app says that it failed, without what the chat had replied so far.
    const [to, from] = [rec.to, rec.from].map((id) => this.chats.get(id) ?? this.removed.get(id));
    const walled = !!to && !!from && !this.canChatsTalk(from.accountId, to.accountId);
    const sender = walled ? 'app' : rec.to;
    const text = walled ? reason : this.withSaid(rec, reason);
    const news = `[Your ask, ticket ${short(rec.id)}, failed] ${text}`;
    const note = () => this.newMessage({ from: sender, to: rec.from, kind: 'note', text: news, status: 'queued' }).id;
    if (rec.late) {
      note();
      return this.sendHeld(rec);
    }
    if (live && rec.joined) rec.answer = note(); // until its call returns
    if (live) this.goesOn(rec.from, rec);
    if (live) this.resolveCall(rec, { text, isError: true, answer: rec.answer });
    else this.updateWaiting(rec.from);
    const asker = this.chats.get(rec.from);
    if (!asker) return;
    if (!live) this.deliver(asker, { text: news, from: sender, waiter: null, messageId: null, answerTo: rec });
    this.sendHeld(rec);
  }

  // The tells held back for an answer that does not come go to the asker after all; with its next turn when nothing may
  // wake it.
  private sendHeld(rec: AskRec, wake = !rec.late): void {
    const asker = this.chats.get(rec.from);
    if (!asker) return;
    for (const t of rec.held?.splice(0) ?? []) {
      if (this.onlyAnswers(this.chats.get(rec.to))) continue; // it stays undelivered
      this.setMessageStatus(t.messageId, 'queued', HELD_SENT);
      const d: Delivery = { text: t.text, from: rec.to, waiter: null, messageId: t.messageId };
      if (wake) this.deliver(asker, d);
      else this.keep(asker, d);
    }
  }

  // The asker was stopped or crashed. Its calls end, and the chats it asked go on: it reads their answers in its next turn,
  // and they wake nobody. Until then the note says which ask still runs. A question that a chat read in the middle
  // of its turn is dropped: it could not answer it there any more, and it is no job of its own.
  private leaveAsks(asker: Chat, r: Runtime, how: 'stopped' | 'crashed'): void {
    for (const rec of [...r.outgoing]) {
      const to = this.chats.get(rec.to)?.name ?? this.removed.get(rec.to)?.name ?? rec.to;
      const asked = JSON.stringify((this.store.getMessage(rec.messageId)?.text ?? '').slice(0, 200));
      const why = how === 'stopped' ? `The user stopped "${asker.name}".` : `"${asker.name}" crashed.`;
      const note = (text: string) => this.newMessage({ from: 'app', to: asker.id, kind: 'note', replyTo: rec.messageId, status: 'queued', text });
      const you = how === 'stopped' ? 'The user stopped you' : 'You crashed';
      if (this.runtimes.get(rec.to)?.during.some((x) => x.rec === rec)) {
        this.cancelAsk(rec, why);
        note(`${you} before "${to}" had answered your ask ${asked}: it was cancelled.`);
        continue;
      }
      rec.late = true;
      note(`${you} while "${to}" still worked on your ask ${asked}. You read its answer in a later turn.`);
      r.outgoing = r.outgoing.filter((a) => a !== rec);
      r.left.push(rec);
      this.resolveCall(rec, { text: why, isError: true });
    }
  }

  // The notes its asker has not read yet which say that this ask still waits or runs.
  private notesOn(ask: Pick<Message, 'id' | 'from'>): Message[] {
    return this.store.messagesTo(ask.from, 'note', 'queued').filter((n) => n.from === 'app' && n.replyTo === ask.id);
  }

  private dropNotes(ask: Pick<Message, 'id' | 'from'>): void {
    for (const n of this.notesOn(ask)) this.setMessageStatus(n.id, 'dropped');
  }

  // Drops an ask everywhere without an answer.
  private cancelAsk(rec: AskRec, why?: string): void {
    if (rec.done) return;
    this.finishAsk(rec);
    if (!rec.silent) this.setMessageStatus(rec.messageId, 'failed', why);
    const call = rec.call;
    rec.call = null;
    call?.resolve({ text: 'Cancelled.', isError: true });
    const t = this.runtimes.get(rec.to);
    if (t) {
      t.turnWaiters = t.turnWaiters.filter((a) => a !== rec);
      t.questions = t.questions.filter((a) => a !== rec);
      t.during = t.during.filter((x) => x.rec !== rec);
      for (const j of t.jobs) j.askers = j.askers.filter((a) => a !== rec);
      t.jobs = t.jobs.filter((j) => j.askers.length);
      t.queue = t.queue.map((d) => (d.waiter === rec ? { ...d, waiter: null } : d));
    }
    this.updateWaiting(rec.from);
    this.sendHeld(rec, false);
  }

  // A removed chat's asks that still wait in another chat's queue are never run: nobody would read the answer. What it
  // told stays.
  private dropAsks(from: Id): void {
    const asks = (d: Delivery) =>
      // Without a waiter it is an ask that ended before, when the chat was stopped or crashed.
      d.waiter ? d.waiter.from === from : d.from === from && !!d.messageId && this.store.getMessage(d.messageId)?.kind === 'ask';
    for (const r of this.runtimes.values()) {
      const dropped = r.queue.filter(asks);
      r.queue = r.queue.filter((d) => !dropped.includes(d));
      for (const d of dropped) if (d.waiter) this.cancelAsk(d.waiter);
    }
  }

  // The asks that wait on this chat's current turn, taken out of it; with `all`, also those on a later one.
  private takeWaiting(r: Runtime, all = true): AskRec[] {
    const jobs = r.jobs.filter((j) => all || j.active);
    r.jobs = r.jobs.filter((j) => !jobs.includes(j));
    const recs = [...r.turnWaiters, ...r.questions, ...r.during.map((x) => x.rec), ...jobs.flatMap((j) => j.askers)];
    r.turnWaiters = [];
    r.questions = [];
    r.during = [];
    return recs;
  }

  // Everything that waits on this chat fails: its current turn, the asks in its queue and the questions to it. What else it
  // has not read, also in the turn that died, waits for its next turn; a chat that gets no turn any more never reads it.
  private failPending(chatId: Id, reason: string): void {
    const r = this.runtime(chatId);
    const recs = this.takeWaiting(r);
    if (r.heldHandover) {
      const held = r.heldHandover;
      held.failed = reason;
      r.heldHandover = null;
      r.jobs = r.jobs.filter((j) => !held.activeJobs.includes(j));
      recs.push(...held.turnWaiters, ...held.questions, ...held.during.map((x) => x.rec), ...held.activeJobs.flatMap((j) => j.askers));
    }
    this.moveOver(chatId);
    recs.push(...r.queue.flatMap((d) => d.waiter ?? []));
    r.queue = [];
    r.sentNow = [];
    r.given = r.telling = null;
    r.cut = r.turn;
    for (const rec of recs) this.failAsk(rec, reason);
    const chat = this.chats.get(chatId) ?? this.removed.get(chatId);
    if (!chat) return;
    if (!this.doneText(chat)) this.restore(chat);
    else for (const d of this.waiting(chatId)) this.undelivered(chat, d.messageId, reason);
    this.replyToTells(chat, r, { why: reason }, new Set(recs.map((a) => a.from)));
  }

  // Asks and tells that their target cannot take (whyNot) are answered at once and recorded as failed.
  private refuse(caller: Chat, target: Chat, kind: 'ask' | 'tell', args: { message: string; reason: string; summary?: string | null }, why: string | null): ToolResult | null {
    if (!why) return null;
    this.newMessage({ from: caller.id, to: target.id, kind, text: args.message, reason: args.reason, summary: args.summary, status: 'failed', statusReason: why });
    return { text: why, isError: true };
  }

  // Does `chatId` wait on `target`, directly or through a chain? Follows every live call of each chat:
  // a chat can have several asks open at once (parallel tool calls, subagents).
  private waitsOn(chatId: Id, target: Id): boolean {
    const seen = new Set<Id>();
    const stack: Id[] = [chatId];
    while (stack.length) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const a of this.runtimes.get(cur)?.outgoing ?? []) {
        if (!a.call) continue;
        if (a.to === target) return true;
        stack.push(a.to);
      }
    }
    return false;
  }

  /* ---------- the chats' tools ---------- */

  private hiddenReason(rules: MergedRules, chat: Chat): string | null {
    const account = this.accounts.get(chat.accountId);
    if (!account) return 'its account is not in accounts.json';
    const refusal = accountRefusal(rules, account);
    if (refusal) return refusal;
    const r = this.runtimes.get(chat.id);
    if (rules.maxChatAgeMinutes && !(r && this.atWork(r))) {
      const since = Date.parse(chat.lastTurnAt ?? chat.createdAt);
      const idleMinutes = (this.now() - since) / 60_000;
      if (idleMinutes > rules.maxChatAgeMinutes.value) {
        return `it has been idle ${Math.floor(idleMinutes)} minutes and the ${rules.maxChatAgeMinutes.level} rules hide chats idle longer than ${rules.maxChatAgeMinutes.value} minutes`;
      }
    }
    return null;
  }

  private caller(chatId: Id): Chat {
    const c = this.chats.get(chatId);
    if (!c) throw new ToolError('Unknown chat.');
    const refused = this.toolRefusal(chatId);
    if (refused) throw new ToolError(refused);
    if (c.state === 'stopped') throw new ToolError(this.doneText(c) ?? STOPPED_YOU);
    return c;
  }

  // Only the user's word lifts a stop: said to the chat itself, or after the stop to a chat that then calls it.
  private assertNotStopped(caller: Chat, target: Chat): void {
    if (target.state !== 'stopped' || (caller.userSpokeAt && target.stoppedAt && caller.userSpokeAt > target.stoppedAt)) return;
    throw new ToolError(
      `Refused: the user stopped "${target.name}"${target.stoppedAt ? ` at ${this.clock(target.stoppedAt)}` : ''} and has not written to you since; ` +
        'it starts again when the user writes to it or tells you to use it.',
    );
  }

  // A call that passed every check, on the user's word, starts a stopped chat as the user's own message would.
  private liftStop(target: Chat): void {
    if (target.state === 'stopped') target.state = 'idle';
  }

  // Who a chat means by a name. After a hand-over it still knows the old lead's: what belongs to an ask that the heir holds
  // now goes to the heir. A ticket says which ask it is; else its asker's name does.
  private meant(caller: Chat, ref: string, ticket?: string): string {
    const r = this.runtime(caller.id);
    const open = [...r.during.map((x) => x.rec), ...r.turnWaiters, ...r.questions, ...r.jobs.flatMap((j) => j.askers)].filter((a) => !a.done);
    const asked = ticket && open.find((a) => short(a.id) === short(ticket.trim()));
    if (asked) return asked.from;
    const named = (id: Id) => id === ref || nameKey((this.chats.get(id) ?? this.removed.get(id))?.name ?? '') === nameKey(ref);
    return open.some((a) => named(a.from)) ? ref : (open.find((a) => a.was?.some(named))?.from ?? ref);
  }

  // A chat is named by id or by name; a name is looked up in the caller's project first.
  private findChat(caller: Chat, ref: string): Chat {
    const byId = this.chats.get(ref);
    if (byId && !byId.found) return byId;
    const namedAll = [...this.chats.values()].filter((c) => !c.found && nameKey(c.name) === nameKey(ref));
    const named = namedAll.filter((c) => this.canChatsTalk(caller.accountId, c.accountId));
    const local = named.filter((c) => c.projectId === caller.projectId);
    const pick = local.length ? local : named;
    if (pick.length === 1) return pick[0]!;
    if (pick.length > 1) throw new ToolError(`More than one chat is named "${ref}": use its id (${pick.map((c) => c.id).join(', ')}).`);
    if (namedAll.length > 0) {
      const wall = this.chatWallReason(caller.accountId, namedAll[0]!.accountId);
      throw new ToolError(`Refused: cannot reach "${ref}" because ${wall ?? 'accounts are kept separate'}.`);
    }
    const found = byId ?? [...this.chats.values()].find((c) => nameKey(c.name) === nameKey(ref));
    if (found) throw new ToolError(this.visiblePeer(caller.accountId, found) ? this.foundText(found) : `Refused: cannot reach "${ref}" because ${this.chatWallReason(caller.accountId, found.accountId)}.`);
    const gone = this.removed.get(ref) ?? [...this.removed.values()].find((c) => nameKey(c.name) === nameKey(ref));
    if (gone && this.canChatsTalk(caller.accountId, gone.accountId)) throw new ToolError(`${this.goneText(gone)} Use list_chats.`);
    throw new ToolError(`No chat named "${ref}". Use list_chats.`);
  }

  // Why a found chat takes nothing: the one answer to the user's commands and to the other chats' tools.
  private foundText(chat: Chat): string {
    if (chat.found === 'command') {
      return `"${chat.name}" ${chat.openElsewhere ? 'is run' : 'was run'} by a command of another chat. This app only shows it: it takes no messages and no work here${chat.openElsewhere ? '' : ' before the user goes on with it (Continue here)'}.`;
    }
    const place = this.foundIn(chat);
    return chat.openElsewhere
      ? `"${chat.name}" is open in ${place}. This app only shows it: it takes messages and work only there.`
      : `"${chat.name}" is closed; it was open in ${place}. This app only shows it: the user can open it there again, or go on with it here (Continue here).`;
  }

  private foundIn(chat: Chat): string {
    return chat.found === 'claude_app' ? 'the Claude app' : chat.found === 'other_app' ? 'another app' : 'a terminal window';
  }

  // The checks every ask and tell pass: the target is visible to the caller, can be written to and is not the caller.
  private async reachable(caller: Chat, ref: string): Promise<Chat> {
    const target = this.findChat(caller, ref);
    if (target.id === caller.id) throw new ToolError('That is you: answer from what you know.');
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    const hidden = this.hiddenReason(this.rulesFor(caller.projectId, caller.taskId), target);
    if (hidden) throw new ToolError(`Refused: "${target.name}" is hidden from you because ${hidden}.`);
    // A rule holds for the chat wherever it lives: its own scope may ban its account, whatever the caller's allows.
    const own = accountRefusal(this.rulesFor(target.projectId, target.taskId), this.accountOf(target));
    if (own) throw new ToolError(`Refused: "${target.name}" may not run under its own rules: ${own}.`);
    if (await this.stillOpenElsewhere(target, false)) {
      throw new ToolError(`Refused: "${target.name}" is open elsewhere (outside the app), so it is read only here until the user closes it there.`);
    }
    const done = this.doneText(this.removed.has(caller.id) ? caller : target); // either may have been removed while this waited
    if (done) throw new ToolError(done);
    this.assertNotStopped(caller, target);
    this.assertRunnable(this.accountOf(target), (m) => new ToolError(m));
    return target;
  }

  // An Ask first chat that gives an Auto chat work would get around the user's word: they are asked, once for the pair.
  // Two chats that wrote to each other many times without a word from the user may go in circles: the user is asked too. Null:
  // the message may go out now. An answer is no work: the other chat asked for it.
  private needsWord(caller: Chat, target: Chat, tool: 'ask' | 'tell'): PairRequest['tool'] | null {
    const r = this.runtime(caller.id);
    const answers =
      tool === 'ask'
        ? this.runtime(target.id).outgoing.some((a) => a.question && a.to === caller.id && !a.done)
        : r.during.some((x) => x.rec.from === target.id && !x.rec.done) || !!this.answering(r, target);
    if (answers) return null;
    const loop = this.loops.get(pairKey(caller.id, target.id));
    if (loop?.no) throw this.loopRefused(target);
    if (this.loopBrake && loop && loop.sent >= this.loopMessages) return GO_ON;
    return permissionRank(caller.permissionMode) < permissionRank(target.permissionMode) && !caller.givesWorkTo?.includes(target.id) ? GIVE_WORK : null;
  }

  private loopRefused(target: Chat): ToolError {
    return new ToolError(
      `Refused: the user said no, you and "${target.name}" may not write to each other any more until the user writes to one of you. Do not try again: finish with what you have and say where things stand.`,
    );
  }

  private countLoop(caller: Chat, target: Chat): void {
    const key = pairKey(caller.id, target.id);
    this.loops.set(key, { sent: (this.loops.get(key)?.sent ?? 0) + 1, no: false });
  }

  // The user said something to this chat: its pairs count from zero, and what they hold goes out. text: what they wrote, if
  // it may start a turn.
  private userWord(chat: Chat, r: Runtime, text = ''): void {
    const starts = !!text && !r.inTurn && !r.interrupting && !slashName(text);
    chat.userSpokeAt = this.iso();
    if (!slashName(text)) chat.needs = []; // no model reads a command, so the chat could not ask again
    for (const key of this.loops.keys()) if (key.split('|').includes(chat.id)) this.loops.delete(key);
    this.letGoOn((p) => p.from.id === chat.id || p.to === chat.id, { to: chat, starts });
  }

  private letGoOn(which: (p: PairRequest) => boolean, word?: { to: Chat; starts: boolean }): void {
    for (const r of this.runtimes.values()) for (const [id, p] of [...r.pairs]) if (p.tool === GO_ON && which(p)) this.answerPair(r, id, true, false, word);
  }

  // Shows the user the request, and returns the target on a yes. The call, which runs since then, waits no longer than its
  // CLI does; the request stays open then, and the answer comes to the chat as a message.
  private async userSaysYes(caller: Chat, target: Chat, tool: PairRequest['tool'], since: number, signal?: AbortSignal): Promise<Chat> {
    const r = this.runtime(caller.id);
    const same = (p: PairRequest) => p.tool === tool && ((p.from.id === caller.id && p.to === target.id) || (tool === GO_ON && p.from.id === target.id && p.to === caller.id));
    let pair = [...this.runtimes.values()].flatMap((x) => [...x.pairs.values()]).find(same);
    if (!pair) {
      const requestId = `${tool === GO_ON ? PAIR_GO_ON : PAIR}${randomUUID()}`;
      const [x, y] = [plainName(caller.name), plainName(target.name)];
      const question =
        tool === GO_ON
          ? `${x} and ${y} have written to each other ${this.loopMessages} times without a word from you. Let them go on?`
          : `${x} asks before it acts, ${y} does not. Let ${x} give ${y} work?`;
      pair = { id: requestId, from: caller, to: target.id, tool, question, waiting: new Set(), askers: new Map() };
      r.pairs.set(requestId, pair);
      r.permissionRequests.add(requestId);
      caller.openRequests = [...(caller.openRequests ?? []), { requestId, question }];
      this.transcript(caller.id, { type: 'permission_request', requestId, tool, input: { question } });
      if (r.needsPermission) this.saveChat(caller);
      else this.showPermission(caller, r, tool === GO_ON ? question : undefined);
    }
    const { waiting, askers } = pair;
    if (!askers.has(r)) {
      askers.set(r, caller);
      if (pair.from !== caller) this.keepAskers(pair);
    }
    const said = await new Promise<boolean | 'later' | 'closed'>((resolve) => {
      const call = {
        by: r,
        answer: (said: boolean | 'later' | 'closed') => {
          clearTimeout(timer);
          waiting.delete(call);
          this.syncLocalSlotForTurn(caller, r);
          resolve(said);
        },
      };
      const timer = setTimeout(() => call.answer('later'), this.callWaitMs(caller) - (Date.now() - since));
      signal?.addEventListener('abort', () => call.answer('later'), { once: true });
      waiting.add(call);
      this.syncLocalSlotForTurn(caller, r);
    });
    if (said === true) return this.arrives(caller, target.id); // either may have been stopped or removed meanwhile
    if (said === 'closed') throw new ToolError(`Nothing was sent to "${target.name}": the user has not answered, and the request is closed.`);
    if (said === false && tool === GO_ON) throw this.loopRefused(target);
    if (said === false) throw new ToolError(`Refused: the user said no, you may not give "${target.name}" work. Do without it, or ask the user what they want.`);
    const asked = tool === GO_ON ? `you and "${target.name}" may go on: you wrote to each other ${this.loopMessages} times without a word from them` : `you may give "${target.name}" work`;
    throw new ToolError(
      `The user has not said yet whether ${asked}. Nothing was sent. Their answer comes to you as a new message: go on with other work, or end your turn and say what you wait for.`,
    );
  }

  // remember: the user answered; else the request is not needed any more: one of the two chats changed its mode, the user
  // wrote to one of them (word; starts: that starts a plain turn), or wants no such question.
  private answerPair(r: Runtime, requestId: string, yes: boolean, remember = true, word?: { to: Chat; starts: boolean }): void {
    const { from, to, tool, waiting, askers } = r.pairs.get(requestId)!;
    this.dropPair(r, requestId);
    if (tool === GO_ON) this.loops.set(pairKey(from.id, to), { sent: 0, no: !yes });
    else if (yes && remember) from.givesWorkTo = [...(from.givesWorkTo ?? []), to];
    this.saveChat(from);
    const name = (this.chats.get(to) ?? this.removed.get(to))?.name ?? to;
    const did = tool === GO_ON ? `let ${from.name} and ${name} go on` : `let ${from.name} give ${name} work`;
    if (remember) this.transcript(from.id, { type: 'permission_closed', requestId, allow: yes });
    if (remember) this.transcript(from.id, { type: 'note', text: yes ? `You ${did}.` : `You did not ${did}.` });
    this.afterAnswer(from, r);
    const held = new Set([...waiting].map((w) => w.by));
    for (const w of waiting) w.answer(yes);
    for (const [asker, chat] of askers) {
      if (held.has(asker)) continue;
      const other = chat === from ? name : from.name;
      const said =
        tool === GO_ON
          ? yes
            ? `${remember ? 'The user said yes' : word ? `The user wrote to ${word.to === chat ? 'you' : `"${word.to.name}"`}` : 'The user lets chats go on'}: you and "${other}" may write to each other again`
            : `The user said no: you and "${other}" may not write to each other any more until the user writes to one of you. Finish with what you have and say where things stand`
          : !remember ? `You can give "${other}" work now` : yes ? `The user said yes: you may give "${other}" work from now on` : `The user said no: you may not give "${other}" work`;
      const text = `${said}.${yes ? ' Nothing was sent before: send it now if it is still needed.' : ''}`;
      // The turn that the user's words start has this in front. Any other words of theirs bring no turn that reads it: it
      // gets one of its own, after them, so not as 'user', which would hold back what they write meanwhile.
      if (chat === word?.to && word.starts) this.newMessage({ from: 'app', to: chat.id, kind: 'note', text, status: 'queued' });
      else if (chat === word?.to) this.deliver(chat, { text: `[From the app] ${text}`, from: chat === from ? to : from.id, waiter: null, messageId: null });
      else this.deliver(chat, { text: `[From the app] ${text}`, from: 'user', waiter: null, messageId: null, byApp: true });
    }
  }

  private runnableLocalAccounts(rules: MergedRules, callerAccountId?: Id): Account[] {
    return [...this.accounts.values()].filter(
      (a) =>
        a.provider === 'local' &&
        (!callerAccountId || this.canChatsTalk(callerAccountId, a.id)) &&
        !this.cannotRun(a) &&
        !accountRefusal(rules, a) &&
        (a.models.length > 0 || !!a.local?.defaultModel),
    );
  }

  private localFirstHint(rules: MergedRules, callerAccountId?: Id): string | null {
    if (!rules.localFirst) return null;
    const local = this.runnableLocalAccounts(rules, callerAccountId);
    if (!local.length) return null;
    const names = local.map((a) => a.name).join(', ');
    return `User rule: for small jobs (1–3 files, with a check or line quote, including a small task's coder), try a local account first (${names}).`;
  }

  toolListChats(chatId: Id): ToolResult {
    const caller = this.caller(chatId);
    const rules = this.rulesFor(caller.projectId, caller.taskId);
    const now = this.now();
    const chats = [...this.chats.values()]
      .filter((c) => c.id === caller.id || (!c.found && !!this.visiblePeer(caller.accountId, c) && !this.hiddenReason(rules, c)))
      .map((c) => {
        const account = this.accounts.get(c.accountId);
        const master = this.masterOf(caller.accountId, c);
        return {
          id: c.id,
          name: c.name,
          ...(c.id === caller.id ? { you: true } : {}),
          account: account?.name ?? 'unknown',
          provider: account?.provider ?? 'unknown',
          model: c.model,
          effort: c.effort,
          state: c.state,
          ...(c.screenWaits ? { waitsForTheUser: c.screenWaits } : c.step ? { doing: `${this.doing(c)}, for ${span(now - Date.parse(c.step.since))}` } : {}),
          ...(c.needs?.length && !this.onlyAnswers(c) ? { needsUser: c.needs.map((n) => n.what) } : {}),
          ...(c.quietSince ? { noSignSince: c.quietSince } : {}),
          project: this.projects.get(c.projectId)?.name ?? 'unknown',
          task: c.taskId ? (this.tasks.get(c.taskId)?.name ?? 'unknown') : null,
          master: master?.name ?? null,
          coder: c.isCoder,
          cache: account?.provider === 'claude' ? (this.isWarm(c) ? 'warm' : 'cold') : 'unknown',
          ...(c.contextTokens ? { contextTokens: c.contextTokens } : {}),
          ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
          ...(() => {
            const pct = contextPct(c.contextTokens, c.contextWindow ?? (account?.provider === 'local' ? account.local?.contextWindow : null));
            if (pct === null) return {};
            const localCtx = account?.provider === 'local' ? this.localContextState(c) : null;
            return {
              contextPct: pct,
              ...(localCtx && localCtx.pct >= LOCAL_CONTEXT_BLOCK_PCT
                ? { contextStatus: `full (${localCtx.pct}%) — not taking new work from other chats` }
                : localCtx && localCtx.pct >= LOCAL_CONTEXT_WARN_PCT
                  ? { contextStatus: `near full (${localCtx.pct}%)` }
                  : {}),
            };
          })(),
          lastTurnAt: c.lastTurnAt,
          readOnly: c.openElsewhere,
          card: c.card,
          ...(c.id === caller.id ? {} : { lastAsked: this.lastJobs(c, caller).map((j) => j.line) }),
        };
      });
    // Accounts chats can be opened on, with the limit left: "not known yet" until the account's CLI reports it,
    // "not reported" when it does not report that window. Accounts that cannot run are listed apart.
    const visibleAccounts = [...this.accounts.values()].filter((a) => this.canChatsTalk(caller.accountId, a.id));
    const usable = visibleAccounts.filter((a) => !this.cannotRun(a));
    const limitsLeft = usable.map((a) => {
      const models = Object.fromEntries(a.models.map((m) => [m.id, m.efforts.join(', ') || 'no levels']));
      if (a.provider === 'local') {
        return {
          account: a.name,
          provider: a.provider,
          kind: a.local?.kind ?? 'ollama',
          contextWindow: a.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW,
          maxConcurrent: a.local?.maxConcurrent ?? 1,
          models,
        };
      }
      const l = this.limits.get(a.id);
      const left = (w: AccountLimits['fiveHour'] | undefined) =>
        w ? { leftPct: Math.max(0, 100 - w.usedPct), resetsAt: w.resetsAt } : l ? 'not reported' : 'not known yet';
      return { account: a.name, provider: a.provider, fiveHour: left(l?.fiveHour), weekly: left(l?.weekly), models };
    });
    const unusable = visibleAccounts.filter((a) => !usable.includes(a));
    const cannotRun = unusable.length ? { accountsThatCannotRun: unusable.map((a) => ({ account: a.name, why: this.cannotRun(a) })) } : {};
    // The project's tasks a chat can be opened in (open_chat with taskId), and the ones that are waiting or closed.
    const tasks = [...this.tasks.values()]
      .filter((t) => t.projectId === caller.projectId && t.status !== 'dismissed')
      // What another chat only suggested is still that chat's text.
      .filter((t) => t.status !== 'suggested' || !t.suggestedBy || !this.chats.has(t.suggestedBy) || !!this.visiblePeer(caller.accountId, t.suggestedBy))
      // A suggestion from a local model is for the user alone.
      .filter((t) => t.status !== 'suggested' || !t.suggestedBy || !this.onlyAnswers(this.chats.get(t.suggestedBy) ?? this.removed.get(t.suggestedBy)))
      .map((t) => {
        const visibleCoder = this.visiblePeer(caller.accountId, t.coderChatId)?.name ?? null;
        return {
          id: t.id,
          name: t.name,
          status: this.finishing.has(t.id) ? 'finishing' : t.status,
          branch: t.branch,
          ...(t.merged ? { merged: true } : {}),
          coder: visibleCoder,
        };
      });
    const localHint = this.localFirstHint(rules, caller.accountId);
    return { text: JSON.stringify({ chats, limitsLeft, ...(localHint ? { smallJobsRule: localHint } : {}), ...cannotRun, tasks }, null, 1) };
  }

  private isWarm(chat: Chat): boolean {
    return !!chat.warmUntil && Date.parse(chat.warmUntil) > this.now();
  }

  // What a chat was lately asked to do, newest first, one short line each: what it knows, also when its card is empty. Not
  // a command, nor a word like "yes" or "go on", which says nothing to others.
  private lastJobs(chat: Chat, reader: Chat): { id: Id; from: Message['from']; line: string }[] {
    return this.store
      .lastAskedOf(chat.id, JOBS * 4)
      .filter((m) => !m.byApp && !slashName(m.text) && !this.onlyAnswers(this.chats.get(m.from) ?? this.removed.get(m.from)) && (m.from === 'user' || !!this.visiblePeer(reader.accountId, m.from)))
      .map((m) => ({ id: m.id, from: m.from, line: plainName(m.summary || m.text.trim().split('\n', 1)[0]!) }))
      .filter((j) => j.line.length > 12)
      .slice(0, JOBS)
      .map((j) => ({ ...j, line: cut(j.line) }));
  }

  // The chat itself is about to start a subagent: names the chats it may ask instead, which know something already. Null
  // lets the call go: at most one nudge in a turn, and none when there is nobody to name or nothing new about them.
  private nudge(chatId: Id, title: string, prompt: string): string | null {
    const caller = this.chats.get(chatId);
    const { nudged, inTurn, turn: last } = this.runtime(chatId);
    const turn = inTurn ? last : last + 1; // the CLI went on by itself, and the engine is about to hear of it
    if (!caller || nudged.turn === turn || this.onlyAnswers(caller)) return null;
    const rules = this.rulesFor(caller.projectId, caller.taskId);
    const all = [...this.chats.values()]
      .filter((c) => c.id !== caller.id && c.id !== caller.parentId && this.mayHelp(caller, c, rules))
      .map((chat) => ({ chat, knows: cut(plainName(chat.card.knows)), jobs: this.lastJobs(chat, caller) }))
      .filter((o) => o.knows || o.jobs.length)
      .map((o) => ({ ...o, has: words([o.chat.name, o.chat.card.knows, o.chat.card.sendMe, ...o.jobs.map((j) => j.line)].join('\n')) }));
    // What the job is about: the fewer chats have a word, the more it says, and the title says it better than a long prompt.
    const [inTitle, inPrompt] = [jobWords(title), jobWords(prompt)];
    const weight = new Map([...inTitle, ...inPrompt].map((w) => [w, ((inTitle.has(w) ? 3 : 0) + (inPrompt.has(w) ? 1 : 0)) / all.filter((o) => o.has.has(w)).length]));
    const score = (has: Set<string>) => [...has].reduce((sum, w) => sum + (weight.get(w) ?? 0), 0);
    const latest = all
      .map((o) => ({ ...o, fits: score(o.has) }))
      .sort((a, b) => Number(b.chat.projectId === caller.projectId) - Number(a.chat.projectId === caller.projectId) || (b.chat.lastTurnAt ?? '').localeCompare(a.chat.lastTurnAt ?? ''));
    const best = Math.max(0, ...latest.map((o) => o.fits));
    const fit = best >= 1; // else nobody: the user may also write in another language than the chat does
    const others = (fit ? latest.filter((o) => o.fits >= best / 3).sort((a, b) => b.fits - a.fits) : latest)
      .slice(0, NUDGE_CHATS)
      // What the caller asked of it itself is no news to the caller.
      .map((o) => ({ ...o, news: `${o.knows}\n${o.jobs.find((j) => j.from !== caller.id)?.id ?? ''}` }));
    if (others.every((o) => nudged.knew.get(o.chat.id) === o.news)) return null;
    nudged.turn = turn;
    for (const o of others) nudged.knew.set(o.chat.id, o.news);
    const isCold = (c: Chat) => !!c.lastTurnAt && this.accountOf(c).provider === 'claude' && !this.isWarm(c);
    const small = others.some((o) => isCold(o.chat)) ? ', or your job is small and the chat is cold' : '';
    const lines = others.map(({ chat, knows, jobs }) => {
      const says = (j: (typeof jobs)[number]) => score(words(j.line));
      const hits = fit ? jobs.filter(says).sort((a, b) => says(b) - says(a)) : [];
      const asked = (hits.length ? hits : jobs).map((j) => `"${j.line}"`).join('; ');
      const reads = chat.contextTokens ? `: it reads about ${Math.round(chat.contextTokens / 1000)}k tokens again` : '';
      return `- "${this.refFor(caller, chat)}": ${[knows, asked && `lately asked: ${asked}`, isCold(chat) && `It is cold${reads}`].filter(Boolean).join('. ')}`;
    });
    const [first, how] = fit
      ? [`"${this.refFor(caller, others[0]!.chat)}" seems to know this already, ask it first:`, 'It has the context, and can use subagents of its own. If it does not know']
      : ['These open chats may know the subject already:', 'If one does, use ask: it has the context, and can use subagents of its own. If none does'];
    return `[From the app] Not started yet. ${first}\n${lines.join('\n')}\n${how}, or you want fresh eyes${small}, make the same call again: it goes through now.`;
  }

  // Could this chat take an ask now, and is it free to answer? Not one that waits for the caller itself.
  private mayHelp(caller: Chat, chat: Chat, rules: MergedRules): boolean {
    if (chat.found || !this.visiblePeer(caller.accountId, chat)) return false;
    const r = this.runtimes.get(chat.id);
    const limited = chat.state === 'account_limit' || (!!r?.limit && r.limit.until > this.now());
    if (chat.state === 'stopped' || chat.openElsewhere || chat.screenWaits || r?.needsPermission || r?.userQuestions.size || limited || this.doneText(chat)) return false;
    if (this.waitsOn(chat.id, caller.id) || r?.outgoing.some((a) => a.to === caller.id && !a.done)) return false;
    if ((this.localContextState(chat)?.pct ?? 0) >= LOCAL_CONTEXT_BLOCK_PCT) return false;
    if (this.hiddenReason(rules, chat)) return false;
    const account = this.accountOf(chat);
    return !accountRefusal(this.rulesFor(chat.projectId, chat.taskId), account) && !this.cannotRun(account);
  }

  // `sent` hears of the ask this call waits on.
  async toolAsk(chatId: Id, args: AskArgs, signal?: AbortSignal, sent?: (rec: AskRec) => void): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const self = this.runtime(caller.id);
    const asked = self.resumes;
    const since = Date.now();
    let target = await this.arrives(caller, this.meant(caller, args.chat));
    for (let word; (word = this.needsWord(caller, target, 'ask')); ) target = await this.userSaysYes(caller, target, word, since, signal);
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    const refused = this.refuse(caller, target, 'ask', args, await this.whyNot(target, caller));
    if (refused) return refused;
    this.liftStop(target);
    const tr = this.runtime(target.id);

    // The target asked the caller a circle question: this ask is the answer to it.
    const question = tr.outgoing.find((a) => a.question && a.to === caller.id && !a.done);
    if (question) {
      const live = question.call !== null && tr.inTurn;
      const answer = this.store.atomic(() => {
        const m = this.newMessage({
          from: caller.id,
          to: target.id,
          kind: 'answer',
          text: args.message,
          replyTo: question.messageId,
          status: 'queued',
          reason: args.reason,
          summary: args.summary,
        });
        this.finishAsk(question);
        this.setMessageStatus(question.messageId, 'answered');
        return m;
      });
      this.emit({ type: 'pair', pair: this.store.addRoundTrip(caller.id, target.id) });
      self.questions = self.questions.filter((q) => q !== question);
      // The caller's own asks that the question turned into tickets wait in this call again, also those to other chats:
      // the caller gets their answers, and each gets exactly one.
      const mine = question.resumes.filter((a) => a.from === caller.id && !a.call && (!a.done || self.queue.some((d) => d.answerTo === a)));
      const letter: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: null, messageId: answer.id, answerTo: question };
      // The target is still in the turn that asked: its call returns the answer, and the end of that turn answers the caller.
      if (live) this.handed(target, answer.id, question.turn);
      if (live) this.resolveCall(question, { text: args.message });
      if (mine.length) {
        if (!live) this.deliver(target, letter);
        return this.waitAgain(caller, mine, `Your answer went to "${target.name}".`, true, signal);
      }
      const { rec, result } = this.openAsk(caller, target, answer.id, { silent: true, signal });
      sent?.(rec);
      if (live) tr.turnWaiters.push(rec);
      else this.deliver(target, { ...letter, waiter: rec });
      this.endIfAsked(self, asked, rec);
      return result;
    }

    const ctxRefused = this.localContextRefusal(caller, target, 'ask', args);
    if (ctxRefused) return ctxRefused;

    const message = this.newMessage({
      from: caller.id,
      to: target.id,
      kind: 'ask',
      text: args.message,
      status: 'queued',
      reason: args.reason,
      summary: args.summary,
    });
    this.countLoop(caller, target);

    // The target waits, directly or through a chain, on the caller: queueing would lock both.
    // End the target's waiting call now with the question; its own ask becomes a ticket.
    if (this.waitsOn(target.id, caller.id)) {
      const waiting = tr.outgoing.find((a) => a.call && (a.to === caller.id || this.waitsOn(a.to, caller.id)));
      if (waiting) {
        const { rec, result } = this.openAsk(caller, target, message.id, { question: true, signal, since });
        sent?.(rec);
        tr.questions.push(rec);
        tr.userSpokeLast = false;
        this.setMessageStatus(message.id, 'delivered');
        const waitedOn = this.chats.get(waiting.to)?.name ?? waiting.to;
        // The chat named is the one that asks (in a chain, not the one this chat asked); the answering ask waits on
        // this chat's own ask again and returns its answer.
        const need =
          waiting.to === caller.id
            ? `"${caller.name}" needs this from you before it can answer your ask`
            : `"${caller.name}" needs this from you before your ask to "${waitedOn}" can be answered`;
        const several = tr.outgoing.filter((a) => a.call).length > 1;
        rec.resumes = tr.resumes = this.endCalls(
          tr,
          waiting,
          `${need}:\n${args.summary ? `${USER_LINE}${args.summary}\n` : ''}${args.message}\n\n` +
            `Answer with ask(chat: "${caller.name}", message: ...): that call then returns the answer to your ask to "${waitedOn}"${several ? ' and to the others that wait' : ''}.`,
        );
        this.endIfAsked(self, asked, rec);
        return result;
      }
    }

    const { rec, result } = this.openAsk(caller, target, message.id, { signal, since });
    sent?.(rec);
    const d: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: rec, messageId: message.id };
    // A local model has no tool to answer with in the middle of its turn.
    if (this.goesIn(tr) && !this.onlyAnswers(target)) this.askNow(caller, target, d, rec);
    else this.deliver(target, d);
    this.endIfAsked(self, asked, rec);
    return result;
  }

  // Several asks in one call: all go out at once, and the call returns when each has its answer, its ticket or why it was
  // refused. For agy, which runs the calls of one step one after another.
  async toolAskMany(chatId: Id, args: { asks: AskArgs[] }, signal?: AbortSignal): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const r = this.runtime(caller.id);
    const { turn } = r;
    const asked = new Set<Id>();
    const came = await Promise.all(
      args.asks.map(async (ask) => {
        let to: Chat | undefined;
        let rec: AskRec | undefined;
        let result: ToolResult;
        try {
          to = this.findChat(caller, this.meant(caller, ask.chat));
          if (asked.has(to.id)) throw new ToolError(`Not sent: this call already asks "${to.name}". Put all you want from it in one message.`);
          asked.add(to.id);
          result = await this.toolAsk(chatId, ask, signal, (r) => {
            rec = r;
            r.joined = true;
          });
        } catch (err) {
          result = { text: err instanceof ToolError ? err.message : `The app failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
        }
        const text = `Your ask to "${to?.name ?? ask.chat}" ${result.isError ? 'failed' : 'returned'}:\n${result.text}`;
        // A ticket's answer comes by itself; anything else is only in this call.
        const held = !signal?.aborted && (!rec || !!result.answer || !!result.isError);
        return { to, rec, text, isError: !!result.isError, held, answer: result.answer };
      }),
    );
    const replies = came.map((x) => this.heldPart(caller, x));
    const isError = replies.every((x) => x.isError || x.from);
    const plain = { text: replies.map((x) => x.text).join('\n\n'), isError };
    // The caller's turn was cut, or the app closes: it reads the answers this call held in its next turn.
    if (r.cut >= turn || r.stopping) {
      // What was refused has no message that waits for it.
      if (!this.closing) for (const x of replies) if (x.held && !x.rec) this.newMessage({ from: 'app', to: caller.id, kind: 'note', text: x.text, status: 'queued' });
      if (!this.closing) this.restore(caller, replies.map((x) => x.answer));
      return plain;
    }
    if (!signal?.aborted) return { text: this.join(caller, replies, turn), isError };
    // The caller gave up on the call while others still worked: what it already held comes as messages, as the answers
    // of the tickets do.
    for (const { to, rec, text, held, answer, from } of replies) {
      if (to && held && this.unread(answer)) this.deliver(caller, { text, from: from ?? to.id, waiter: null, messageId: answer ?? null, answerTo: rec });
    }
    return plain;
  }

  // Not by a later turn either.
  private unread(answer: Id | undefined): boolean {
    return !answer || this.store.getMessage(answer)?.status === 'queued';
  }

  // The answers of several chats in one result. What does not fit in a Gemini chat's result goes into its turn as a
  // message, which its CLI does not cut; the result says so. `answer`: the stored message that the text holds.
  private join(caller: Chat, parts: { to?: Chat; rec?: AskRec; text: string; answer?: Id; from?: 'app' }[], turn: number): string {
    const read = ({ answer, text }: { answer?: Id; text: string }) => (this.handed(caller, answer, turn), text);
    if (this.accountOf(caller).provider !== 'gemini') return parts.map(read).join('\n\n');
    const size = (text: string) => Buffer.byteLength(text) + 2;
    const all = parts.map((p) => ({ ...p, note: `The reply from "${p.to?.name}" is too long for this result: it comes to you next, as a message of its own.` }));
    let room = GEMINI_RESULT_BYTES - all.reduce((sum, p) => sum + size(p.note), 0);
    const r = this.runtime(caller.id);
    const texts = all.map(({ to, rec, text, note, answer, from }) => {
      const more = size(text) - size(note);
      if (!to || more <= room) {
        room -= more;
        return read({ answer, text });
      }
      const d: Delivery = { text, from: from ?? to.id, waiter: null, messageId: answer ?? null, answerTo: rec };
      if (this.goesIn(r)) {
        this.transcript(caller.id, { type: 'user_text', text, from: d.from, ...withId(d.messageId) });
        r.sentNow.push(d);
        r.proc!.sendNow(text);
      } else this.deliver(caller, d);
      return note;
    });
    return texts.join('\n\n');
  }

  // A question came while this call was being checked (`asked`: the resumes before that): the caller reads it only when
  // this call ends too.
  private endIfAsked(r: Runtime, asked: AskRec[], rec: AskRec): void {
    if (r.resumes === asked || !rec.call) return;
    r.resumes.push(rec);
    this.ticket(rec);
  }

  // Finds the chat a call is for. The calls of one step run side by side: each goes out only after those before it.
  private arrives(caller: Chat, ref: string): Promise<Chat> {
    const r = this.runtime(caller.id);
    const run = r.startGen;
    const found = r.arriving.then(async () => {
      const target = await this.reachable(caller, ref);
      if (r.startGen !== run) throw new ToolError(STOPPED_YOU); // while this call was checked
      return target;
    });
    r.arriving = found.catch(() => {});
    return found;
  }

  // Does a message for this chat go into its running turn? Not while it waits for the user (their answer comes first) or
  // runs a slash command (the CLI would take the text as part of it): then it waits for the turn to end.
  private goesIn(r: Runtime): boolean {
    return !!r.proc && r.inTurn && !r.interrupting && !r.needsPermission && r.userQuestions.size === 0 && !r.commandTurn && !r.limit;
  }

  // Ends every waiting call of a chat, `first` with this text: its CLI reads nothing before the last one returns. The asks
  // in them are tickets from now on.
  private endCalls(r: Runtime, first: AskRec, text: string): AskRec[] {
    const others = r.outgoing.filter((a) => a.call && !a.done && a !== first);
    for (const a of others) this.ticket(a);
    this.resolveCall(first, { text });
    return [first, ...others];
  }

  // Puts an ask into the target's running turn. A target that waits in asks of its own gets the question as the result of
  // one of them; the tell that answers it waits on them again.
  private askNow(caller: Chat, target: Chat, d: Delivery, rec: AskRec): void {
    const tr = this.runtime(target.id);
    const how = `tell(chat: "${this.refFor(target, caller)}", ticket: "${short(rec.id)}", message: ...)`;
    const later =
      'If it is a bigger job, leave it and send nothing, also no "later": a tell now is its only answer. Left, it comes to you again as a turn of its own when this turn ends.';
    tr.during.push({ rec, d });
    tr.userSpokeLast = false;
    this.setMessageStatus(d.messageId, 'delivered');
    const live = tr.outgoing.filter((a) => a.call && !a.done);
    if (!live.length) {
      tr.resumes = rec.resumes;
      this.transcript(target.id, { type: 'user_text', text: d.text, from: caller.id, ...withId(d.messageId) });
      tr.proc!.sendNow(
        `${d.text}\n\n[From the app] This question came in the middle of your turn. If you can answer it shortly, do it now with ${how} and go on with your work. ` +
          `${later} The reply you end this turn with does not go to "${caller.name}".`,
      );
      return;
    }
    const names = [...new Set(live.map((a) => `"${this.chats.get(a.to)?.name ?? a.to}"`))].join(' and ');
    const tickets = live.map((a) => short(a.id)).join(', ');
    const left =
      live.length > 1
        ? `are now tickets ${tickets}: if you leave the question, their answers come to you as new messages.`
        : `is now ticket ${tickets}: if you leave the question, its answer comes to you as a new message.`;
    rec.resumes = tr.resumes = this.endCalls(
      tr,
      live[0]!,
      `A question came while you wait for ${names}; that job goes on.\n${d.text}\n\n` +
        `[From the app] If you can answer it shortly, do it now with ${how}: that call then waits for ${names} again and returns the answer. ${later} ` +
        `Your ask${live.length > 1 ? 's' : ''} to ${names} ${left}`,
    );
  }

  // Answers an ask the caller read during its turn; the call then waits on the caller's own asks that the question ended.
  private async answerNow(caller: Chat, { rec }: Runtime['during'][number], args: { message: string; reason: string; summary?: string | null }, signal?: AbortSignal): Promise<ToolResult> {
    const r = this.runtime(caller.id);
    const asker = this.chats.get(rec.from)?.name ?? rec.from;
    r.during = r.during.filter((x) => x.rec !== rec);
    this.answerAsk(rec, caller, args.message, { reason: args.reason, summary: args.summary });
    const sent = `Your answer went to "${asker}".`;
    const mine = rec.resumes.filter((a) => a.from === caller.id && !a.call);
    return mine.length ? this.waitAgain(caller, mine, sent, false, signal) : { text: `${sent} Go on with your work.` };
  }

  // A call that answered a question waits on the caller's own asks which that question ended, and returns all their
  // answers; not while another question still waits to be answered or left: the caller could not read it meanwhile.
  // `plain`: a single answer comes as it is.
  private async waitAgain(caller: Chat, asks: AskRec[], sent: string, plain: boolean, signal?: AbortSignal): Promise<ToolResult> {
    const r = this.runtime(caller.id);
    const { turn } = r;
    const mine = [...new Set(asks)];
    const next = r.during[0]?.rec ?? r.questions.find((q) => !q.done && !q.late);
    if (next) {
      next.resumes.push(...mine);
      const from = this.chats.get(next.from);
      const ref = from ? this.refFor(caller, from) : next.from;
      return {
        text:
          `${sent} "${from?.name ?? ref}" asked you something too: ` +
          `${next.question ? `ask(chat: "${ref}", message: ...)` : `tell(chat: "${ref}", ticket: "${short(next.id)}", message: ...)`} answers it and returns the answer to your own ask. ` +
          'If you leave it, that answer comes to you later as a new message.',
      };
    }
    const parts = await Promise.all(
      mine.map(async (a) => {
        // Answered while the caller read the question: the answer waits in its queue and is read here instead.
        const kept = r.queue.find((d) => d.answerTo === a);
        a.joined = true;
        if (kept) r.queue = r.queue.filter((d) => d !== kept);
        const result: ToolResult | null = kept ? { text: kept.text, answer: kept.messageId ?? undefined } : a.done ? null : await this.attachCall(a, signal);
        return { a, kept, result };
      }),
    );
    const got = parts.flatMap(({ a, kept, result }) => {
      if (!result) return [];
      const now = this.heldPart(caller, result);
      const { from, ...held } = now;
      return [{ a, from, result: held, kept: kept && from ? { ...kept, text: now.text, from, messageId: now.answer! } : kept }];
    });
    // Its turn was cut meanwhile, or the app closes: it reads them in its next turn.
    const gone = r.cut >= turn || r.stopping;
    if (gone && !this.closing) this.restore(caller, got.map((x) => x.result.answer));
    for (const { a, kept, result, from } of got) {
      if (gone || (!kept && !result.answer && !result.isError)) continue; // a ticket: its answer comes by itself
      // The caller gave up on this call: what it would have returned comes as a message, as a ticket's answer does.
      if (signal?.aborted) {
        if (this.unread(result.answer)) this.deliver(caller, kept ?? { text: result.text, from: from ?? a.to, waiter: null, messageId: result.answer ?? null, answerTo: a });
      } else {
        this.goesOn(caller.id, a);
        // The answer to a circle question can wait for this turn's result itself.
        if (kept?.waiter && !kept.waiter.done) r.turnWaiters.push(kept.waiter);
      }
    }
    const read = !gone && !signal?.aborted;
    if (plain && got.length === 1) {
      const { answer, ...result } = got[0]!.result;
      if (read) this.handed(caller, answer, turn);
      return result;
    }
    const name = (a: AskRec) => this.chats.get(a.to)?.name ?? a.to;
    const answers = got.map(({ a, result, from }) => ({ to: this.chats.get(a.to), rec: a, answer: result.answer, from, text: from ? result.text : `Your ask to "${name(a)}" returned:\n${result.text}` }));
    return { text: [sent, read ? this.join(caller, answers, turn) : answers.map((x) => x.text).join('\n\n')].join('\n\n') };
  }

  async toolTell(chatId: Id, args: { chat: string; message: string; reason: string; summary?: string | null; ticket?: string }, signal?: AbortSignal): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const meant = this.meant(caller, args.chat, args.ticket);
    const heir = meant === args.chat ? undefined : this.chats.get(meant);
    const result = await this.tell(caller, { ...args, chat: meant }, signal);
    return heir && nameKey(heir.name) !== nameKey(args.chat) ? { ...result, text: `That ask is from "${heir.name}" now, which took over the role of "${args.chat}". ${result.text}` } : result;
  }

  private async tell(caller: Chat, args: { chat: string; message: string; reason: string; summary?: string | null; ticket?: string }, signal?: AbortSignal): Promise<ToolResult> {
    const since = Date.now();
    let target = await this.arrives(caller, args.chat);
    for (let word; (word = this.needsWord(caller, target, 'tell')); ) target = await this.userSaysYes(caller, target, word, since, signal);
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    const open = this.runtime(caller.id).during.filter((x) => x.rec.from === target.id && !x.rec.done);
    const asked = args.ticket ? open.find((x) => short(x.rec.id) === short(args.ticket!.trim())) : open.length === 1 ? open[0] : undefined;
    if (asked) return this.answerNow(caller, asked, args, signal);
    if (open.length) {
      const list = open.map(({ rec }) => `- ticket ${short(rec.id)}: ${(this.store.getMessage(rec.messageId)?.text ?? '').slice(0, 300)}`);
      return { text: `Not sent. Say with ticket which question of "${target.name}" you answer; open are:\n${list.join('\n')}`, isError: true };
    }
    const refused = this.refuse(caller, target, 'tell', args, await this.whyNot(target, caller));
    if (refused) return refused;
    this.liftStop(target);
    // The turn answers the target's ask: its reply goes back as the answer, so a tell would only wake the target for
    // another paid turn with the same news. Kept in the log, delivered to no one.
    const answering = this.answering(this.runtime(caller.id), target);
    if (answering) {
      const held = this.newMessage({
        from: caller.id,
        to: target.id,
        kind: 'tell',
        text: args.message,
        summary: args.summary,
        replyTo: answering.messageId, // the ask it waits with, also over a quit
        status: 'failed',
        reason: args.reason,
        statusReason: `Not delivered: this turn of "${caller.name}" answers the ask of "${target.name}", and its reply goes back as the answer.`,
      });
      // If the turn ends without answering (a crash, a limit, a stop), the tell goes after all.
      (answering.held ??= []).push({ text: this.letter(caller, args.message, args.summary), messageId: held.id });
      return {
        text: `Not sent: "${target.name}" asked you, and the reply you end this turn with goes back to it as the answer. Put everything in that reply.`,
      };
    }
    const ctxRefused = this.localContextRefusal(caller, target, 'tell', args);
    if (ctxRefused) return ctxRefused;
    const message = this.newMessage({ from: caller.id, to: target.id, kind: 'tell', text: args.message, status: 'queued', reason: args.reason, summary: args.summary });
    this.countLoop(caller, target);
    const d: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: null, messageId: message.id };
    if (this.sendInto(target, d)) {
      this.runtime(target.id).toldBy.set(message.id, 'owed');
      return { text: `Delivered to "${target.name}": it is in a turn and reads your message at its next step.` };
    }
    const how = this.deliver(target, d);
    return {
      text:
        how === 'delivered'
          ? `Delivered to "${target.name}".`
          : how === 'starting'
            ? `"${target.name}" was not running: it starts now and gets your message at once.`
            : `"${target.name}" is busy: it gets your message when its turn ends.`,
    };
  }

  // A message from another chat that goes into the target's running turn: its own asks go on, and it reads this at its next
  // step. Queued until that turn ends (see tellsRead). Not past one of the same sender that waits for the turn to end.
  private sendInto(target: Chat, d: Delivery): boolean {
    const tr = this.runtime(target.id);
    if (!this.goesIn(tr) || tr.queue.some((q) => q.from === d.from)) return false;
    this.transcript(target.id, { type: 'user_text', text: d.text, from: d.from, ...withId(d.messageId) });
    if (tr.turnFor === 'chat') tr.turnFor = 'own';
    tr.userSpokeLast = false;
    tr.sentNow.push(d);
    tr.proc!.sendNow(d.text);
    return true;
  }

  // Does a turn of this chat still follow that reads the answer to an ask of its own? Not counting a chat that gives no sign:
  // it may hang for ever (as in finishJobs).
  private awaitsAnswer(r: Runtime): boolean {
    return r.queue.some((d) => d.answerTo) || r.outgoing.some((a) => !a.done && !a.call && !a.parked && !this.chats.get(a.to)?.quietSince);
  }

  // What a chat was told is over: its reply goes back to each teller once, as the answer to the last tell it read from it,
  // and wakes it as the answer to an ask would; a teller in a turn reads it at its next step. `why`: there is no reply (an
  // error, a stop, a crash, a limit, an interrupt), and the teller reads why, once also for a tell that the chat did nothing
  // with: that one waits, and the turn that reads it replies. Not to `knows`, who got this end in another way. A tell that a
  // turn held back has a replyTo, and a reply is an answer: neither gets a reply.
  private replyToTells(chat: Chat, r: Runtime, end: { text: string } | { why: string }, knows: ReadonlySet<Id>): void {
    const last = new Map<Id, Message>();
    const goesOn = 'why' in end && this.goesOnAlone(chat, r); // the turn that ends what a limit cut replies
    for (const [id, state] of [...r.toldBy]) {
      const m = this.store.getMessage(id);
      const waits = m?.status === 'queued' || (goesOn && m?.status === 'delivered');
      if (!waits) r.toldBy.delete(id);
      else if ('text' in end || state === 'waits') continue;
      else r.toldBy.set(id, 'waits');
      if (m && (waits || m.status === 'delivered') && !m.replyTo && !knows.has(m.from)) last.set(m.from, m);
    }
    for (const tell of last.values()) {
      const teller = this.chats.get(tell.from);
      if (!teller || !this.canChatsTalk(teller.accountId, chat.accountId)) continue;
      const m = this.store.atomic(() => {
        if ('why' in end) {
          const begun = tell.status === 'queued' ? ' It had not begun with your message, which waits for its next turn: do not send it again.' : '';
          const later = goesOn ? ' It goes on by itself when an account has room, and its reply comes to you then.' : '';
          const text = `[No reply ${goesOn ? 'yet ' : ''}to your message to "${chat.name}"] ${end.why}${begun}${later}`;
          return this.newMessage({ from: chat.id, to: teller.id, kind: 'note', text, replyTo: tell.id, status: 'queued' });
        }
        this.setMessageStatus(tell.id, 'answered');
        return this.newMessage({ from: chat.id, to: teller.id, kind: 'answer', text: end.text, replyTo: tell.id, status: 'queued' });
      });
      const text = m.kind === 'answer' ? this.answerLetter(chat, tell.id, this.onlyAnswers(chat) ? asMaterial(chat.name, m.text) : m.text) : m.text;
      const d: Delivery = { text, from: chat.id, waiter: null, messageId: m.id };
      if (!this.sendInto(teller, d)) this.deliver(teller, d);
    }
  }

  // The target's ask that the end of this chat's turn answers.
  private answering(r: Runtime, target: Chat): AskRec | undefined {
    if (!r.inTurn) return undefined;
    return [...r.turnWaiters, ...r.questions, ...r.jobs.filter((j) => j.active).flatMap((j) => j.askers)].find((a) => a.from === target.id && !a.done && !a.late);
  }

  // The caller's own account for a chat it opens without naming one: allowed by the rules, not walled off from it, able
  // to run and not at its limit. Else none.
  private ownAccountToOpen(rules: MergedRules, caller: Chat): Account | undefined {
    const own = this.accounts.get(caller.accountId);
    if (!own || accountRefusal(rules, own) || this.cannotRun(own) || this.chatWallReason(caller.accountId, own.id)) return undefined;
    return isAccountFull(this.limits.get(own.id), this.now()).full ? undefined : own;
  }

  toolOpenChat(
    chatId: Id,
    args: {
      name: string;
      account?: string;
      model?: string;
      effort?: Effort;
      purpose: string;
      sendMe?: string;
      asksUserFirst?: string;
      reason: string;
      summary?: string | null;
      coder?: boolean;
      taskId?: string;
    },
  ): ToolResult {
    const caller = this.caller(chatId);
    const task = args.taskId ? this.taskOf(caller, args.taskId) : caller.taskId ? this.tasks.get(caller.taskId) : undefined;
    // The rules of the task the chat opens in hold for it.
    const rules = this.rulesFor(caller.projectId, task?.id ?? null);
    const visibleAccounts = [...this.accounts.values()].filter((a) => this.canChatsTalk(caller.accountId, a.id));
    const names = visibleAccounts.map((a) => a.name).join(', ');
    let account: Account | undefined;
    if (args.account) {
      const wanted = nameKey(args.account);
      account = [...this.accounts.values()].find((a) => a.id === args.account || nameKey(a.name) === wanted);
      if (!account) throw new ToolError(`No account "${args.account}". Accounts: ${names}.`);
      const wall = this.chatWallReason(caller.accountId, account.id);
      if (wall) throw new ToolError(`Refused: cannot open a chat on that account because ${wall}.`);
    } else {
      // No default account in the rules: the caller's own, when it may be used where the new chat opens and can run now;
      // not while the user's local-first rule wants it to weigh a local account, which the refusal below names.
      account =
        (rules.defaults.accountId ? this.accounts.get(rules.defaults.accountId) : undefined) ??
        (this.localFirstHint(rules, caller.accountId) ? undefined : this.ownAccountToOpen(rules, caller));
      if (!account) {
        const localHint = this.localFirstHint(rules, caller.accountId);
        if (localHint) {
          const localIds = new Set(this.runnableLocalAccounts(rules, caller.accountId).map((a) => a.id));
          const ordered = [
            ...visibleAccounts.filter((a) => localIds.has(a.id)),
            ...visibleAccounts.filter((a) => !localIds.has(a.id)),
          ]
            .map((a) => a.name)
            .join(', ');
          throw new ToolError(`Name an account: the rules set no default account. ${localHint} Accounts: ${ordered}.`);
        }
        throw new ToolError(`Name an account: the rules set no default account. Accounts: ${names}.`);
      }
      const defaultWall = this.chatWallReason(caller.accountId, account.id);
      if (defaultWall) throw new ToolError(`Refused: cannot open a chat on the default account because ${defaultWall}.`);
      // When the default account (or its default model) is full and handover is on, open the new chat on an eligible takeover account instead.
      const defaultModel = (rules.defaults.model && account.models.some((m) => m.id === rules.defaults.model) ? rules.defaults.model : account.models[0]?.id) ?? 'default';
      const defaultModelKey = account.provider === 'claude' ? claudeModelKey(defaultModel, account.models) : null;
      const accFull = isAccountFull(this.limits.get(account.id), this.now()).full;
      const modFull = !accFull && !!defaultModelKey && isModelFull(this.limits.get(account.id), defaultModelKey, this.now()).full;
      if ((accFull || modFull) && rules.handover && rules.handover.mode !== 'off') {
        const picked = pickHandoverAccount({
          rules,
          currentAccountId: account.id,
          currentProvider: account.provider,
          accounts: this.accounts,
          limits: this.limits,
          triedAccounts: new Set(),
          cannotRun: (a) => this.cannotRun(a),
          isWalled: (fromId, toId) => !this.canAccountsMove(fromId, toId) || !this.canChatsTalk(caller.accountId, toId),
          now: this.now(),
          ...(modFull ? { requiredModel: defaultModelKey, currentModel: defaultModel, currentEffort: rules.defaults.effort } : {}),
        });
        if (picked) account = picked;
      }
    }
    const refusal = accountRefusal(rules, account);
    if (refusal) throw new ToolError(`Refused: ${refusal}.`);
    this.assertRunnable(account, (m) => new ToolError(m));
    const closed = task && this.taskClosed(task);
    if (closed) throw new ToolError(closed);
    if (args.coder) {
      if (!task) throw new ToolError('Refused: only a chat in a task can be its coder. Name the task with taskId (list_chats lists them).');
      try {
        this.assertCanCode(task);
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
    }
    const same = [...this.chats.values()].filter((c) => c.projectId === caller.projectId && nameKey(c.name) === nameKey(args.name)).sort((a, b) => Number(!!a.found) - Number(!!b.found))[0];
    if (same) {
      const only = same.found && this.visiblePeer(caller.accountId, same);
      throw new ToolError(`A chat named "${args.name}" already exists in this project. ${only ? `${this.foundText(same)} Pick another name.` : 'Ask it, or pick another name.'}`);
    }
    // A rule's default model counts only when this account lists it; else the account's first model.
    // Without a model list (the account was not probed) the default is never taken from rules, and the reply says so.
    const listed = account.models;
    const wantedModel = args.model?.trim() || null;
    // The user's default is also the most a chat can give. Local accounts never take effort.
    const most = rules.defaults.effort;
    const tooMuch = account.provider !== 'local' && !!args.effort && !!most && isAbove(args.effort, most);
    const wantedEffort = account.provider === 'local' ? null : (args.effort && !tooMuch ? args.effort : most);
    const { model, effort } = this.resolveModelAndEffort(account, rules, wantedModel, wantedEffort);
    const modelNote =
      wantedModel && model !== wantedModel
        ? !listed.length
          ? ` (no model list for ${account.name} yet, so "${model}" was used instead of "${wantedModel}")`
          : ` ("${wantedModel}" is not offered by ${account.name}, so "${model}" was used)`
        : !listed.length && !wantedModel
          ? ` (no model list for ${account.name} yet, so "${model}" was used)`
          : '';
    const permissionMode: PermissionMode =
      account.provider === 'local' && caller.permissionMode === 'auto'
        ? args.coder
          ? 'accept_edits'
          : 'manual'
        : account.provider === 'gemini' && caller.permissionMode === 'accept_edits'
          ? 'manual'
          : caller.permissionMode;
    const card: ChatCard = { knows: args.purpose, sendMe: args.sendMe ?? '', asksUserFirst: args.asksUserFirst ?? '' };
    const chat = this.createChat({
      name: args.name.trim(),
      accountId: account.id,
      projectId: caller.projectId,
      taskId: task?.id ?? null,
      parentId: caller.id,
      isCoder: !!args.coder,
      model,
      effort,
      permissionMode,
      // Chats in a task work in its worktree: the coder writes there, the others read it. Others work in the project.
      cwd: task ? task.worktreePath! : this.projects.get(caller.projectId)!.repoPath,
      sessionId: null,
      card,
      openReason: args.reason,
    });
    if (args.coder && task) {
      task.coderChatId = chat.id;
      this.saveTask(task);
    }
    this.newMessage({ from: caller.id, to: chat.id, kind: 'open_chat', text: args.purpose, reason: args.reason, summary: args.summary, status: 'delivered' });
    if (!listed.length) this.runtime(chat.id).pendingStart = { model: wantedModel, effort: wantedEffort, fromTool: true };
    this.ensureProcess(chat);
    const where = task ? ` in task "${task.name}"` : '';
    return { text: `Opened "${chat.name}" (id ${chat.id})${where} on ${account.name}, model ${model}${modelNote}${tooMuch && effort ? `, effort ${effort}: the user's rules allow no more` : ''}. Give it its job with ask or tell.` };
  }

  // A task of the caller's project, by id or name, that chats can be opened in.
  private taskOf(caller: Chat, ref: string): Task {
    const task = this.findTask(caller, ref);
    if (task.status !== 'open') throw new ToolError(`Task "${task.name}" is ${task.status}: open chats in an open task.`);
    return task;
  }

  private findTask(caller: Chat, ref: string): Task {
    const wanted = nameKey(ref);
    const mine = [...this.tasks.values()].filter((t) => t.projectId === caller.projectId);
    const task = mine.find((t) => t.id === ref.trim()) ?? mine.find((t) => nameKey(t.name) === wanted);
    if (!task) throw new ToolError(`No task "${ref}" in your project. list_chats lists the tasks.`);
    if (task.status === 'suggested') throw new ToolError(`Task "${task.name}" is not started yet: the user starts it from the map.`);
    return task;
  }

  // Shows the user what the chat waits for. Nothing in the chat waits on it: their next message to the chat closes it.
  async toolNeedUser(chatId: Id, args: { what: string; mergeOf?: string }): Promise<ToolResult> {
    const what = args.what.replace(/\s+/g, ' ').trim().slice(0, NEED_CHARS);
    if (!what) throw new ToolError('Say in one line what the user has to do or allow.');
    const task = args.mergeOf ? this.findTask(this.caller(chatId), args.mergeOf) : null;
    if (task) {
      await this.noteMerge(task);
      if (task.merged) return { text: `${task.branch} is in ${task.baseBranch} already, so the user was not asked for it. Go on.` };
      if (task.status !== 'open' || !task.branch) throw new ToolError(`Task "${task.name}" is ${task.status}, so the app does not look whether its branch is merged. Call need_user without mergeOf.`);
    }
    const caller = this.caller(chatId); // asked again: the user may have stopped it meanwhile
    const same = (n: UserNeed) => n.what === what || (!!task && n.mergeOf === task.id);
    const shown = caller.needs?.some((n) => n.what === what);
    caller.needs = [...(caller.needs ?? []).filter((n) => !same(n)), { id: randomUUID(), what, mergeOf: task?.id ?? null, at: this.iso() }];
    this.saveChat(caller);
    if (!shown) this.notify(caller, `${caller.name} needs you`, what);
    return {
      text:
        `The user sees now that you need them: "${what}". Finish what you can without it, say in your answer what is missing, and end your turn. ` +
        (task ? `When ${task.branch} is merged into ${task.baseBranch}, the app starts your next turn with that news. ` : '') +
        'A message from the user to you closes this: if you still wait for something then, call need_user again.',
    };
  }

  // A suggestion the user starts from the map; with startNow, started at once when the user asked for it in this turn.
  async toolNewTask(chatId: Id, args: { name: string; reason: string; startNow?: boolean }): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const project = this.projects.get(caller.projectId);
    if (!project) throw new ToolError('Your project is gone.');
    if (!args.name.trim()) throw new ToolError('A task needs a name.');
    const r = this.runtime(caller.id);
    let why = '';
    if (args.startNow) {
      if (!(r.inTurn && r.userSpokeLast)) {
        why = " It is not started: startNow counts only when the last message you got is the user's own, not one of another chat or the app.";
      } else {
        this.newMessage({ from: caller.id, to: 'user', kind: 'new_task', text: args.name.trim(), reason: args.reason, status: 'delivered' });
        try {
          const task = await this.startTask(this.taskRecord(project, args.name, project.baseBranch, 'open', caller.id, args.reason));
          return {
            text:
              `Started the task "${task.name}" (id ${task.id}, branch ${task.branch}). ` +
              'Open chats in it with open_chat and this taskId; set coder: true for the one chat that writes its code.',
          };
        } catch (err) {
          if (!this.projects.has(project.id)) throw new ToolError('The user removed your project from the app.');
          why = ` It could not start (${err instanceof Error ? err.message : String(err)}), so it waits for the user's Start on the map.`;
          const task = this.taskRecord(project, args.name, project.baseBranch, 'suggested', caller.id, args.reason);
          this.tasks.set(task.id, task);
          this.saveTask(task);
          this.notify(caller, `${caller.name} suggests a task`, `${task.name}: ${args.reason}`.slice(0, 200));
          return { text: `Suggested the task "${task.name}" (id ${task.id}).${why}` };
        }
      }
    }
    const task = this.taskRecord(project, args.name, project.baseBranch, 'suggested', caller.id, args.reason);
    this.tasks.set(task.id, task);
    this.saveTask(task);
    this.newMessage({ from: caller.id, to: 'user', kind: 'new_task', text: task.name, reason: args.reason, status: 'delivered' });
    this.notify(caller, `${caller.name} suggests a task`, `${task.name}: ${args.reason}`.slice(0, 200));
    return { text: `Suggested the task "${task.name}" (id ${task.id}). The user starts it from the map.${why}` };
  }

  /* ---------- the user's shell commands, and text that is being written ---------- */

  // "!command" in a chat's prompt. Only the window's run_shell comes here: no tool does, and no text of a message is ever
  // looked at for a "!".
  private runCommand(chat: Chat, text: string): void {
    const command = typeof text === 'string' ? text.trim() : '';
    if (!command) throw new Error('Write a command after the "!".');
    const gone = this.closing ? 'The app is closing.' : this.doneText(chat);
    if (gone) throw new Error(gone);
    if (this.shells.has(chat.id)) throw new Error(`"${chat.shell?.command ?? 'A command'}" still runs here: end it with Esc first.`);
    if (!existsSync(chat.cwd)) throw new Error(`The folder of "${chat.name}" is gone: ${chat.cwd}`);
    const out = new ShellOutput();
    const run = runShell(command, chat.cwd, (more) => {
      out.push(more);
      this.showLive(chat.id, 'shell', () => out.live);
    });
    chat.shell = { id: randomUUID(), command, since: this.iso() };
    this.transcript(chat.id, { type: 'shell', id: chat.shell.id, command });
    this.saveChat(chat);
    void this.rememberPid(chat.id, run.pid, () => this.shells.get(chat.id)?.run === run);
    const done = Promise.all([run.done, run.gone])
      .then(([end]) => {
        this.shells.delete(chat.id);
        if (run.pid) this.store.dropProcess(run.pid);
        this.dropLive(chat.id, 'shell');
        const failed = end.error ? `It could not start: ${end.error}` : '';
        this.shellEnded(chat, { exitCode: end.ended || end.signal ? null : end.code, ended: end.ended ?? (end.signal ? `Ended by ${end.signal}` : null), text: failed || out.text });
      })
      .catch((err: unknown) => this.log(`a shell command of ${this.who(chat.id, chat)} failed: ${appError(err)}`));
    this.shells.set(chat.id, { run, done });
  }

  // Keeps how the command ended, and leaves it for the chat's next turn by the one rule for messages.
  private shellEnded(chat: Chat, { exitCode, ended, text }: Pick<Extract<TranscriptItem, { type: 'shell_end' }>, 'exitCode' | 'ended' | 'text'>): void {
    const { id, command } = chat.shell!;
    this.store.atomic(() => {
      this.transcript(chat.id, { type: 'shell_end', id, exitCode, ended, text });
      chat.shell = null;
      this.saveChat(chat);
      if (!this.chats.has(chat.id)) return; // it left the app, with its project or alone
      const how = ended ? `${ended} before it was done.` : exitCode ? `Exit code ${exitCode}.` : null;
      const m = this.newMessage({ from: 'user', to: chat.id, kind: 'shell', text: shellLetter(command, text, how), status: 'queued' });
      this.keep(chat, { text: m.text, from: 'user', waiter: null, messageId: m.id, shell: true });
    });
  }

  private async endShells(of: (chatId: Id) => boolean, why: string): Promise<void> {
    await Promise.all([...this.shells].filter(([id]) => of(id)).map(([, s]) => Promise.all([s.run.end(why), this.within(s.done)])));
  }

  // Shows the window what is being written, at most every LIVE_MS.
  private showLive(chatId: Id, kind: LiveText['kind'], text: string | (() => string)): void {
    const { live } = this.runtime(chatId);
    const l = live.get(kind) ?? { text: '', sent: '', timer: null };
    live.set(kind, l);
    l.text = text;
    const send = () => {
      l.timer = null;
      const now = typeof l.text === 'string' ? l.text : l.text();
      if (now === l.sent) return;
      l.sent = now;
      this.emit({ type: 'live', live: { chatId, kind, text: now } });
      l.timer = setTimeout(send, LIVE_MS);
      l.timer.unref();
    };
    if (!l.timer) send();
  }

  // Over. `by`: the item that comes now, which takes its place in the window; what no item follows is taken back.
  private dropLive(chatId: Id, by?: LiveText['kind']): void {
    const live = this.runtimes.get(chatId)?.live;
    for (const kind of by === 'shell' ? (['shell'] as const) : (['assistant_text', 'thinking'] as const)) {
      const l = live?.get(kind);
      if (!l) continue;
      clearTimeout(l.timer ?? undefined);
      live!.delete(kind);
      if (kind !== by && l.sent) this.emit({ type: 'live', live: { chatId, kind, text: '' } });
    }
  }

  /* ---------- tasks and their worktrees ---------- */

  // On quit: SIGTERM to every running setup's process group, a grace to end, then SIGKILL to what is left,
  // so nothing a setup started outlives the app. A worktree being made is taken back.
  private async stopSetups(): Promise<void> {
    const closed = new Error('the app is closing');
    this.quitting.abort(closed);
    for (const l of this.landing.values()) l.stop.abort(closed);
    await Promise.all([
      ...[...this.setups.values()].map((s) => s.end(`Stopped the setup command "${s.command}": the app closed.`)),
      this.within(Promise.all(this.worktreeQueues.values())),
      this.within(Promise.all([...this.landing.values()].map((l) => l.done))),
      this.within(Promise.all([...this.limitReads.values()].map((l) => l.run))),
      this.within(Promise.all([...this.activeProbes.values()].map((p) => p.run))),
      this.within(this.endLook()),
    ]);
  }

  private taskRecord(project: Project, name: string, baseBranch: string, status: Task['status'], suggestedBy: Id | null, reason: string | null): Task {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('A task needs a name.');
    const badName = nameProblem(trimmed);
    if (badName) throw new Error(badName);
    return {
      id: randomUUID(),
      projectId: project.id,
      name: trimmed,
      status,
      baseBranch: baseBranch.trim() || project.baseBranch,
      worktreePath: null,
      branch: null,
      codeBranch: null,
      codeWorktreePath: null,
      coderChatId: null,
      suggestedBy,
      reason,
      log: [],
      createdAt: this.iso(),
    };
  }

  private taskLog(task: Task, level: TaskLogEntry['level'], text: string): void {
    task.log = [...task.log, { at: this.iso(), level, text }].slice(-200);
  }

  // Throws the reason a new coder cannot join this task, if there is one.
  private assertCanCode(task: Task): void {
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    if (coder) {
      throw new Error(`Refused: "${coder.name}" already answers for the code in task "${task.name}". One chat answers for the code in a task; ask it, or suggest a new task.`);
    }
    if (task.status !== 'open' || !task.worktreePath) throw new Error(`Refused: task "${task.name}" has no worktree to write code in${task.status === 'done' ? ' (it is done)' : ''}.`);
  }

  // Makes the task's worktree and opens it. The task is saved only once its worktree exists: a failure leaves nothing half made.
  private startTask(task: Task): Promise<Task> {
    const run = (this.worktreeQueues.get(task.projectId) ?? Promise.resolve()).then(async () => {
      const project = this.project(task.projectId);
      this.making.add(project.id);
      await this.endLook();
      const made = await makeWorktree({
        repoPath: project.repoPath,
        projectName: project.name,
        taskName: task.name,
        baseBranch: task.baseBranch,
        root: this.worktreesDir,
        signal: this.quitting.signal,
      }).finally(() => this.making.delete(project.id));
      task.status = 'open';
      task.worktreePath = made.path;
      task.branch = made.branch;
      task.codeBranch = made.branch;
      task.codeWorktreePath = real(made.path);
      this.knownNested.set(task.id, []);
      for (const n of made.notes) this.taskLog(task, n.level, n.text);
      this.taskLog(task, 'info', `Made ${made.branch} from ${made.startPoint} in ${made.path}.`);
      const copying = !project.removedAt;
      if (copying) for (const n of await copyIntoWorktree(project.repoPath, made.path, project.copyFiles, this.quitting.signal)) this.taskLog(task, n.level, n.text);
      if (project.removedAt) {
        // Removed while git worked: the worktree stays on its task, which comes back with the project.
        const skipped = [
          !copying && project.copyFiles.length ? `its files (${project.copyFiles.join(', ')}) were not copied` : '',
          project.setupCommand?.trim() ? `its setup command "${project.setupCommand.trim()}" did not run` : '',
        ].filter(Boolean);
        if (skipped.length) this.taskLog(task, 'warning', `The project was removed from the app while this worktree was made: ${skipped.join(' and ')}.`);
        this.removedTasks.set(task.id, task);
        this.saveTask(task);
        this.project(project.id); // throws
      }
      this.tasks.set(task.id, task);
      const setup = project.setupCommand?.trim();
      // Nothing would end it any more once the app closes.
      if (setup && this.closing) this.taskLog(task, 'warning', `The app closed while this worktree was made: the setup command "${setup}" did not run. Run it in ${made.path} if it is needed.`);
      this.saveTask(task);
      if (setup && !this.closing) this.startSetup(task, setup, made.path);
      return task;
    });
    this.worktreeQueues.set(
      task.projectId,
      run.catch(() => {}),
    );
    return run;
  }

  // Runs the setup command; the task's chats start when it ends, also when it failed or timed out.
  private startSetup(task: Task, command: string, cwd: string): void {
    this.taskLog(task, 'info', `Running the setup command "${command}"…`);
    this.saveTask(task);
    const run = runSetup(command, cwd);
    const done = run.done.then(
      (r) => {
        if (this.closing) return; // the store is closing too
        this.taskLog(task, r.ok ? 'info' : 'warning', r.text);
        this.saveTask(task);
      },
      (err: unknown) => this.log(`setup of task ${short(task.id)} failed: ${appError(err)}`),
    );
    const entry = { done, end: run.end, command };
    this.setups.set(task.id, entry);
    void run.gone.finally(() => {
      if (this.setups.get(task.id) === entry) this.setups.delete(task.id);
    });
  }

  // Where the task's code really is, after a turn of its coder. One check at a time per task.
  // After another chat's turn (edited null) the worktrees it may have made are only noted, so they are never taken for the code.
  private checkCode(taskId: Id, edited: string[] | null): Promise<void> {
    const prev = this.codeChecks.get(taskId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        const task = this.tasks.get(taskId);
        const project = task ? this.projects.get(task.projectId) : undefined;
        if (!task || !project || task.status !== 'open' || !task.worktreePath) return;
        if (edited === null) {
          if (this.knownNested.has(taskId)) this.knownNested.set(taskId, await nestedWorktrees(project.repoPath, task.worktreePath));
          return;
        }
        const found = await findCode(project.repoPath, task.worktreePath, edited, task.codeWorktreePath, this.knownNested.get(taskId) ?? null);
        if (!found) return;
        this.knownNested.set(taskId, found.nested);
        if (found.branch === task.codeBranch && found.path === task.codeWorktreePath) return;
        task.codeBranch = found.branch;
        task.codeWorktreePath = found.path;
        this.taskLog(task, 'info', `The code is on ${found.branch} (${found.path}).`);
        this.saveTask(task);
      })
      .catch((err: unknown) => this.log(`checking the code branch of task ${short(taskId)} failed: ${appError(err)}`));
    this.codeChecks.set(taskId, next);
    void next.finally(() => {
      if (this.codeChecks.get(taskId) === next) this.codeChecks.delete(taskId);
    });
    return next;
  }

  private assertNotFinishing(task: Task): void {
    if (this.checking.has(task.id) || this.finishing.has(task.id)) throw new Error(`Task "${task.name}" is already finishing.`);
    const l = this.landing.get(task.id);
    if (l) throw new Error(`Task "${task.name}" is being ${l.what === 'merge' ? 'merged' : 'pushed'}: wait until that is done, or cancel it.`);
  }

  // Finish: checks that nothing would be lost, and only then stops the task's chats, removes its worktree and marks it
  // done. Anything in the way leaves the task and its chats as they are. `anyway` closes it with its worktree kept.
  private async finishTask(task: Task, opts: Pick<Extract<WindowCommand, { type: 'finish_task' }>, 'deleteIgnored' | 'anyway'>): Promise<FinishResult> {
    this.assertNotFinishing(task);
    if (task.status === 'suggested') throw new Error('Start or dismiss a suggested task; there is nothing to finish.');
    if (task.status === 'dismissed') throw new Error(`Task "${task.name}" was dismissed; there is nothing to finish.`);
    // A done task whose worktree was kept can be finished again, e.g. once its branch is pushed.
    if (task.status === 'done' && (!task.worktreePath || opts.anyway)) throw new Error(`Task "${task.name}" is already done.`);
    this.checking.add(task.id);
    try {
      const check = opts.anyway && task.worktreePath ? null : await this.finishStep(task, { deleteIgnored: opts.deleteIgnored, checkOnly: true });
      if (check?.blockers.length) return this.keptOpen(task, check, 'Its chats go on.');
      this.finishing.add(task.id); // from here on nothing starts in it
      const setup = this.setups.get(task.id);
      if (setup) {
        // Nothing it started may still run in the worktree when it is removed.
        await setup.end(`Stopped the setup command "${setup.command}": the task was finished.`);
        await setup.done;
      }
      await this.endShells((id) => this.chats.get(id)?.taskId === task.id, 'The task was finished');
      for (const c of this.chats.values()) {
        if (!c.found || c.taskId !== task.id) continue;
        c.taskId = null; // it goes on where the user has it open
        this.saveChat(c);
      }
      await Promise.all([...this.chats.values()].filter((c) => c.taskId === task.id).map((c) => this.stopChat(c)));
      if (this.closing) throw new Error('The app is closing.');
      // Checked again: a chat may have written something until it stopped.
      const out = check && (await this.finishStep(task, { deleteIgnored: opts.deleteIgnored, fetched: true }));
      if (out?.blockers.length) return this.keptOpen(task, out, 'Its chats were stopped; write to one to go on.');
      await this.noteMerge(task); // Finish has fetched: who waits for the merge goes on, if it is there
      const text = out?.text ?? `Finished anyway. The worktree at ${task.worktreePath} and its branch ${task.branch} stay; nothing was deleted.`;
      if (out?.removed) {
        task.worktreePath = null;
        task.codeWorktreePath = null;
      }
      this.store.atomic(() => {
        task.status = 'done';
        this.taskLog(task, 'info', text);
        this.saveTask(task);
        for (const { chat } of this.closeMergeNeeds(task)) {
          this.newMessage({ from: 'app', to: chat.id, kind: 'note', text: `The user finished the task "${task.name}". As far as the app knows, ${task.branch} was not merged into ${task.baseBranch}; you waited for that merge.`, status: 'queued' });
        }
      });
      for (const c of this.chats.values()) if (c.taskId === task.id) this.outside.stopWatching(c.id);
      return { task: { ...task }, removed: !!out?.removed, text, blockers: [], ignored: [], checkedAt: out?.checkedAt ?? this.iso() };
    } finally {
      this.checking.delete(task.id);
      this.finishing.delete(task.id);
    }
  }

  // One look at the task's worktree, or its removal.
  private async finishStep(task: Task, opts: Pick<FinishSpec, 'deleteIgnored' | 'checkOnly' | 'fetched'>): Promise<FinishOutcome> {
    await this.codeChecks.get(task.id);
    const project = this.project(task.projectId);
    if (!task.worktreePath) return { removed: false, text: 'The task had no worktree.', warnings: [], blockers: [], ignored: [], checkedAt: this.iso() };
    await this.endLook();
    const out = await finishWorktree({
      repoPath: project.repoPath,
      worktreePath: task.worktreePath,
      baseBranch: task.baseBranch,
      codeWorktreePath: task.codeWorktreePath,
      branch: task.branch,
      signal: this.quitting.signal,
      ...opts,
    });
    if (this.closing) throw new Error('The app is closing.');
    this.task(task.id); // throws when its project was removed during the check
    for (const w of out.warnings) this.taskLog(task, 'warning', w);
    return out;
  }

  private keptOpen(task: Task, out: FinishOutcome, chats: string): FinishResult {
    const text = task.status === 'done' ? out.text : `${out.text} The task stays open. ${chats}`;
    this.taskLog(task, 'warning', text);
    this.saveTask(task);
    return { task: { ...task }, removed: false, text, blockers: out.blockers, ignored: out.ignored, checkedAt: out.checkedAt };
  }

  // A done task goes on where it was, while its worktree and branch are still there.
  private async reopenTask(task: Task): Promise<Task> {
    this.assertNotFinishing(task);
    if (task.status !== 'done') throw new Error(`Only a done task can be reopened; "${task.name}" is ${task.status}.`);
    const project = this.project(task.projectId);
    this.checking.add(task.id);
    try {
      const there = !!task.worktreePath && !!task.branch && (await canReopen(project.repoPath, task.worktreePath, task.branch));
      this.task(task.id); // throws when its project was removed meanwhile
      if (!there) throw new Error(`"${task.name}" cannot be reopened: its worktree or branch is gone. Start a new task${task.branch ? ` from ${task.branch}` : ''} instead.`);
      task.status = 'open';
      this.taskLog(task, 'info', 'Reopened by the user. Its chats are stopped; write to one to go on.');
      this.saveTask(task);
      for (const c of this.chats.values()) if (c.taskId === task.id && c.openElsewhere) this.outside.watch(c, { catchUp: true });
      return { ...task };
    } finally {
      this.checking.delete(task.id);
    }
  }

  /* ---------- a task's branch on its way into the base ---------- */

  private branchOf(task: Task): TaskBranch {
    if (task.status !== 'open') throw new Error(`Task "${task.name}" is not open.`);
    if (!task.worktreePath || !task.branch) throw new Error(`Task "${task.name}" has no worktree.`);
    return { repoPath: this.project(task.projectId).repoPath, worktreePath: task.worktreePath, branch: task.branch, baseBranch: task.baseBranch, codeWorktreePath: task.codeWorktreePath };
  }

  private heldByMerge(chat: Chat): boolean {
    return chat.isCoder && !!chat.taskId && this.landing.get(chat.taskId)?.what === 'merge';
  }

  // Why the coder's work is not at rest; null when it is.
  private coderBusy(task: Task): string | null {
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    if (!coder) return null;
    if (coder.stopping) return `"${coder.name}" is still stopping`;
    // Its agents write in the same worktree, whatever the chat itself waits for.
    if (!this.atWork(this.runtime(coder.id)) && ['idle', 'finished_unread', 'stopped', 'crashed', 'account_limit'].includes(coder.state)) return null;
    return coder.state === 'needs_permission' || coder.state === 'asked_you' ? `"${coder.name}" waits for you` : `"${coder.name}" is still at work`;
  }

  private async lookAtMerge(task: Task): Promise<MergeState> {
    this.branchOf(task); // throws when it has none
    await this.codeChecks.get(task.id);
    const state = await mergeState(this.branchOf(task));
    state.running = this.landing.get(task.id)?.what ?? null;
    if (!state.running) await this.noteMerge(task);
    if (state.step === 'empty' && task.merged) state.step = 'landed';
    const busy = this.coderBusy(task) ?? (this.setups.has(task.id) ? 'the setup command still runs' : null);
    if (busy && ['ready', 'conflict', 'blocked'].includes(state.step)) {
      return { ...state, step: 'blocked', blocker: { text: busy, items: [], fix: 'This goes on once it is done.', ask: null } };
    }
    return state;
  }

  // Asks git again whether the base has the task's work, as far as it is known here, and tells who has to know. True: there
  // is work of its own that the base does not have. Throws when `signal` ends it.
  private async noteMerge(task: Task, signal?: AbortSignal): Promise<boolean> {
    if (task.status !== 'open' || !task.worktreePath || !task.branch) return false;
    const branch = this.branchOf(task);
    const { work, merged } = await mergedWork(branch, signal);
    const { merged: was, toldMerge } = task;
    const told = !!work && !!toldMerge && (await holds(branch.repoPath, toldMerge, work));
    if (!work || this.closing || this.tasks.get(task.id) !== task || task.merged !== was) return false;
    if (merged && !told) this.store.atomic(() => this.tellMerged(task, work));
    else if (merged && !was) {
      // What came after that merge was dropped: no news, and not what a chat may wait for since.
      task.merged = { head: work, at: this.iso() };
      this.saveTask(task);
    } else if (!merged && was && !told) {
      task.merged = null; // it went on since
      this.saveTask(task);
    }
    return !merged;
  }

  // The chats that wait for this merge go on now; the coder and its lead read it with their next turn. Kept with the task
  // first, so each merge is told once.
  private tellMerged(task: Task, head: string): void {
    const said = `${task.branch} was merged into ${task.baseBranch}.`;
    task.merged = { head, at: this.iso() };
    task.toldMerge = head;
    this.taskLog(task, 'info', said);
    this.saveTask(task);
    const waited = this.closeMergeNeeds(task);
    for (const { chat, what } of waited) this.wake(chat, `${said} "${what}" is done: go on.`);
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    const coderParent = coder ? this.masterOf(coder.accountId, coder) : undefined;
    for (const id of [coder?.id, coderParent?.id]) {
      if (id && this.chats.has(id) && !waited.some((w) => w.chat.id === id)) this.newMessage({ from: 'app', to: id, kind: 'note', text: said, status: 'queued' });
    }
  }

  private closeMergeNeeds(task: Task): { chat: Chat; what: string }[] {
    return [...this.chats.values()].flatMap((chat) => {
      const need = chat.needs?.find((n) => n.mergeOf === task.id);
      if (!need) return [];
      chat.needs = chat.needs!.filter((n) => n !== need);
      this.saveChat(chat);
      return [{ chat, what: need.what }];
    });
  }

  // Looks for tasks whose branch was merged elsewhere, on the remote or by hand. The user's own actions go first: a look
  // ends for them (endLook), and none starts where one runs.
  private lookForMerges(): void {
    if (this.looking || this.closing) return;
    const stop = new AbortController();
    const done = this.lookAtBases(stop.signal)
      .catch((err: unknown) => void (stop.signal.aborted || this.log(`looking for merges failed: ${appError(err)}`)))
      .finally(() => (this.looking = null));
    this.looking = { stop, done };
  }

  private async endLook(): Promise<void> {
    this.looking?.stop.abort(new Error('something else goes first'));
    await this.looking?.done;
  }

  // One that is ended leaves nothing behind: the next look takes it up.
  private async lookAtBases(signal: AbortSignal): Promise<void> {
    const repos = new Map<Id, string>(); // several projects may be in one repository
    for (const p of this.projects.values()) repos.set(p.id, await this.repoOf(p.repoPath));
    const groups = new Map<string, Task[]>();
    for (const t of this.tasks.values()) {
      if (t.status !== 'open' || !t.worktreePath || !t.branch || !repos.has(t.projectId)) continue;
      const key = `${repos.get(t.projectId)} ${t.baseBranch}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    for (const [key, tasks] of groups) {
      signal.throwIfAborted();
      const { projectId, baseBranch } = tasks[0]!;
      const repo = this.projects.get(projectId)?.repoPath;
      const acting = [...this.tasks.values()].filter((t) => [this.landing, this.checking, this.finishing].some((x) => x.has(t.id))).map((t) => t.projectId);
      if (!repo || [...this.making, ...acting].some((id) => repos.get(id) === repos.get(projectId))) continue;
      const last = this.looks.get(key) ?? { at: -Infinity, fails: 0 };
      const waitedFor = [...this.chats.values()].some((c) => c.needs?.some((n) => tasks.some((t) => t.id === n.mergeOf)));
      const every = waitedFor ? this.mergeLook.waitingMs : this.mergeLook.usualMs;
      const due = last.at + Math.max(every, Math.min(MERGE_LOOK_MAX_MS, every * 2 ** last.fails));
      if (this.now() < due - this.mergeLook.waitingMs / 2) continue; // the timer is never quite on time

      const open: Task[] = []; // only with such a task is the remote asked
      for (const t of tasks) if (await this.noteMerge(t, signal)) open.push(t);
      let { fails } = last;
      if (open.length && (await remoteOf(repo, baseBranch))) {
        try {
          await refreshBase(repo, baseBranch, signal);
          fails = 0;
        } catch (err) {
          signal.throwIfAborted();
          if (!fails++) {
            this.log(`the remote of project ${short(projectId)} could not be asked whether tasks were merged; trying less often: ${factsIn(String(err), 'kept nowhere')}`);
          }
        }
        signal.throwIfAborted();
        if (!fails) for (const t of open) await this.noteMerge(t, signal);
      }
      this.looks.set(key, { at: this.now(), fails });
    }
  }

  private async repoOf(repoPath: string): Promise<string> {
    const known = this.repoKeys.get(repoPath) ?? (await repoKey(repoPath));
    if (known !== repoPath) this.repoKeys.set(repoPath, known); // else git could not say
    return known;
  }

  // Starts a turn of the chat on something the user did in the app or on the remote. One that cannot run now (stopped, at
  // its limit, its task done, its account banned or signed out) reads it on its next turn instead.
  private wake(chat: Chat, text: string): void {
    const account = this.accountOf(chat);
    const cannot =
      chat.state === 'stopped' ||
      chat.openElsewhere ||
      this.doneText(chat) ||
      this.limitText(chat) ||
      accountRefusal(this.rulesFor(chat.projectId, chat.taskId), account) ||
      this.cannotRun(account) ||
      (!this.runtime(chat.id).proc && !existsSync(chat.cwd));
    if (cannot) {
      this.newMessage({ from: 'app', to: chat.id, kind: 'note', text, status: 'queued' });
      return;
    }
    const message = this.newMessage({ from: 'user', to: chat.id, kind: 'user', text, status: 'queued', byApp: true });
    this.deliver(chat, { text: `[From the app] ${text}`, from: 'user', waiter: null, messageId: message.id, byApp: true });
  }

  // Runs a merge, a push or the end of a merge, one at a time per task and one merge at a time per project. Where the
  // branch stands afterwards is the answer; what happened goes to the task log.
  private async land(task: Task, what: 'merge' | 'push', run: (branch: TaskBranch, signal: AbortSignal) => Promise<string | null>): Promise<MergeState> {
    this.assertNotFinishing(task);
    const branch = this.branchOf(task);
    const other = what === 'merge' && [...this.tasks.values()].find((t) => t.projectId === task.projectId && this.landing.get(t.id)?.what === 'merge');
    if (other) throw new Error(`Task "${other.name}" is being merged: wait until that is done.`);
    const stop = new AbortController();
    let ended = () => {};
    this.landing.set(task.id, { what, stop, done: new Promise((r) => (ended = r)) });
    let failure: Error | null = null;
    let said: string | null = null;
    try {
      await this.endLook();
      stop.signal.throwIfAborted();
      said = await run(branch, stop.signal);
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
    } finally {
      this.landing.delete(task.id);
      ended();
    }
    if (this.closing) throw new Error('The app is closing.');
    this.task(task.id); // throws when its project was removed meanwhile
    if (failure && failure === stop.signal.reason) {
      said = what === 'push' ? 'The push was cancelled. If the remote had taken it already, pushing again changes nothing.' : `The merge was cancelled; ${branch.baseBranch} was not changed.`;
      failure = null;
    }
    const text = failure?.message ?? said;
    if (text) this.taskLog(task, failure ? 'warning' : 'info', text);
    this.saveTask(task); // also when nothing was logged: the window then looks again
    if (task.coderChatId && this.chats.has(task.coderChatId)) {
      const coder = this.chats.get(task.coderChatId)!;
      const cr = this.runtime(coder.id);
      if (cr.moveAfterMerge) {
        cr.moveAfterMerge = false;
        if (coder.state === 'account_limit' && !cr.stopping && !this.closing && this.handoverEnabled(coder)) {
          this.roomAgain();
          // Nothing waits in it, or no account has room by what is known: this looks again.
          if (this.notBefore(cr) <= this.now()) void this.lazyHandoverAndRun(coder, this.goesOnAlone(coder, cr));
        }
      } else {
        this.drain(task.coderChatId); // what it got meanwhile
      }
    }
    if (failure) throw failure;
    return this.lookAtMerge(task);
  }

  // Only what the user saw when they clicked: null when it still is what stands there.
  private changedSince(shown: MergeCommits, { at, branch, base, way }: MergeState): string | null {
    if (shown.head === at.head && shown.base === at.base) return null;
    return `${branch} was not ${way === 'push' ? 'pushed' : 'merged'}: ${shown.head === at.head ? base : branch} changed after the panel showed it. Look at it again.`;
  }

  private mergeBranch(task: Task, at: MergeCommits): Promise<MergeState> {
    return this.land(task, 'merge', async (branch, signal) => {
      const state = await this.lookAtMerge(task);
      if (state.way !== 'merge' || state.step !== 'ready') return null;
      const changed = this.changedSince(at, state);
      if (changed) return changed;
      signal.throwIfAborted();
      await mergeTask(branch, state.at, { signal });
      // Said here, as git alone could not tell it of work that only came in from another branch.
      if (!this.closing) this.store.atomic(() => this.tellMerged(task, state.at.head));
      return null;
    });
  }

  private pushBranch(task: Task, at: MergeCommits): Promise<MergeState> {
    return this.land(task, 'push', async (branch, signal) => {
      const state = await this.lookAtMerge(task);
      if (state.way !== 'push' || state.step !== 'ready') return null;
      const changed = this.changedSince(at, state);
      if (changed) return changed;
      signal.throwIfAborted();
      await pushTask(branch, state.at.head, { signal });
      const { step } = await mergeState(branch);
      return step === 'blocked' ? `${branch.branch} was not pushed: the remote has commits on it that are not here.` : `Pushed ${branch.branch}.`;
    });
  }

  private async cancelMerge(task: Task): Promise<MergeState> {
    const l = this.landing.get(task.id);
    if (l) {
      l.stop.abort(new Error('was cancelled'));
      await l.done;
      return this.lookAtMerge(this.task(task.id));
    }
    return this.land(task, 'merge', async (branch) => {
      const busy = this.coderBusy(task);
      if (busy) throw new Error(`${busy}: wait until it is done, or stop it first.`);
      if (!(await mergeState(branch)).unfinished) return null;
      await abortMerge(branch.worktreePath);
      return `Cancelled the merge that waited in the worktree; ${branch.branch} is as it was before it.`;
    });
  }

  // The user's click, sent as the user's message: it also starts a stopped coder.
  private async askCoder(task: Task, job: CoderJob): Promise<MergeState> {
    const { branch, worktreePath } = this.branchOf(task);
    const { way, base, unfinished } = await this.lookAtMerge(task);
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    if (!coder) throw new Error(`No chat writes the code of "${task.name}". Open a coder chat in it first.`);
    const busy = this.coderBusy(task);
    if (busy) throw new Error(`${busy}: ask it when it is done.`);
    const here = `on branch ${branch} in ${worktreePath}`;
    const end = `Then tell me in a sentence what you did. Do not change ${task.baseBranch} itself and do not push: I do that from the task's panel.`;
    const text = {
      commit: `I want to bring this task's work into ${task.baseBranch}. Commit everything that belongs to it ${here}, also work that is on another branch or in another worktree, and leave nothing uncommitted there. ${end}`,
      merge:
        `${unfinished ? `A merge of ${base} is unfinished ${here}. Finish it` : `${base} went on since this task started. Merge it ${here} (${way === 'push' ? 'git fetch, then ' : ''}git merge ${base})`}: ` +
        `resolve every conflict so that both sides keep working, run the tests, and commit the merge. ${end}`,
      pull: `${branch} has commits on the remote that are not here. Fetch them and merge them ${here} (no rebase, no force), run the tests, and commit. ${end}`,
    }[job];
    await this.userSend(coder, text);
    return this.lookAtMerge(task);
  }

  /* ---------- records the window and the tools create ---------- */

  private createChat(
    c: Omit<
      Chat,
      'id' | 'state' | 'waitingFor' | 'step' | 'quietSince' | 'contextTokens' | 'contextWindow' | 'lastTurnAt' | 'warmUntil' | 'openElsewhere' | 'unread' | 'createdAt' | 'removedAt' | 'limitResetsAt' | 'commands' | 'imageInput'
    > & {
      openElsewhere?: boolean;
    },
  ): Chat {
    const account = this.accounts.get(c.accountId);
    const modelCtx = account?.models.find((m) => m.id === c.model)?.contextWindow ?? null;
    const initialContextWindow =
      modelCtx ?? (account?.provider === 'local' ? account.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW : null);
    const chat: Chat = {
      ...c,
      id: randomUUID(),
      state: 'idle',
      waitingFor: null,
      step: null,
      quietSince: null,
      contextTokens: null,
      contextWindow: initialContextWindow,
      lastTurnAt: null,
      warmUntil: null,
      openElsewhere: c.openElsewhere ?? false,
      limitResetsAt: null,
      unread: false,
      commands: [],
      imageInput: account?.provider === 'claude' ? true : null,
      createdAt: this.iso(),
      removedAt: null,
    };
    this.chats.set(chat.id, chat);
    this.runtime(chat.id);
    this.saveChat(chat);
    return chat;
  }

  // A chat is read only here while its session is open outside the app. Asked before every write to it.
  // look: also when it is not known to be. Without it the check before the chat's next turn holds the message back.
  private async stillOpenElsewhere(chat: Chat, look = true): Promise<boolean> {
    return (look || chat.openElsewhere) && this.outside.stillOpenElsewhere(chat);
  }

  // It is closed there: the chat is as it was, and what waited for it goes.
  private freed(chat: Chat): void {
    if (chat.found) {
      Object.assign(chat, { state: 'idle', closedAt: this.iso() });
      return this.saveChat(chat);
    }
    const r = this.runtime(chat.id);
    const stopped = this.stoppedOutside.delete(chat.id);
    chat.state = stopped ? 'stopped' : r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
    this.saveChat(chat);
    if (!stopped && r.queue.some((d) => !d.restored)) this.ensureProcess(chat);
  }

  // A rule holds for the chat wherever it lives: the rules of its own project and task, whoever opens or writes to it
  // (the user here; another chat in reachable(), which also checks the caller's rules). The same refusal the tools give.
  private assertAllowed(projectId: Id, taskId: Id | null, account: Account): void {
    const refusal = accountRefusal(this.rulesFor(projectId, taskId), account);
    if (refusal) throw new Error(`Refused: ${refusal}.`);
  }

  private async userSend(chat: Chat, text: string, pasted: { mimeType: string; data: string }[] = []): Promise<void> {
    if (await this.stillOpenElsewhere(chat)) {
      throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
    }
    const done = this.doneText(chat);
    if (done) throw new Error(done);
    if (this.heldByMerge(chat)) throw new Error('The task is being merged: write to its coder again in a moment.');
    const refused = commandRefusal(text, this.runtime(chat.id).refusedCommands);
    if (refused) throw new Error(refused);
    if (!text.trim() && !pasted.length) throw new Error('Write a message or add an image.');
    const r = this.runtime(chat.id);
    const [open] = r.userQuestions;
    if (pasted.length && r.proc && open) throw new Error('It waits for an answer to its question: answer it first, then send the image.');
    const command = slashName(text);
    if (r.proc && open && command && chat.commands.some((x) => x.name === command)) {
      throw new Error(`It waits for an answer to its question: answer its question first, then run /${command}.`);
    }
    const images = pasted.length ? this.keepImages(chat, pasted) : undefined;
    if (r.proc && open) {
      // While it asks the user, what the user writes is their answer, in their own words.
      const [requestId, questions] = open;
      if (questions.length) this.answerUserQuestion(chat, r, requestId, Object.fromEntries(questions.map((q) => [q.question, text])), text);
      else this.answerUserQuestion(chat, r, requestId, null, text, `The user answered in their own words: ${text}`);
      return;
    }
    // Answering it, like answering a permission request, is always allowed; new work is not.
    const waited = this.inMove(chat.id);
    const why = await this.whyNot(chat, null);
    if (why) throw new Error(why);
    this.assertAllowed(chat.projectId, chat.taskId, this.accountOf(chat));
    if (!r.proc && !existsSync(chat.cwd)) {
      throw new Error(`"${chat.name}" cannot start: its folder ${chat.cwd} is gone${chat.taskId ? ' (Finish removed the task worktree)' : ''}.`);
    }
    if (!r.proc) this.assertRunnable(this.accountOf(chat));
    this.userWord(chat, r, text);
    this.saveChat(chat);
    r.failed.clear();
    // The user writing to a chat at its limit means: try again.
    this.clearLimit(chat, r);
    // A command sent during a turn, or anything while its turn is being ended, waits for the end (below); so does what comes
    // after a message that waits.
    const waits = !!r.proc && ((r.inTurn && (!!command || r.queue.some((q) => q.from === 'user' && !q.shell && !slashName(q.text)))) || r.interrupting);
    const d = this.fromUser(chat, text, images);
    if (!r.proc) {
      if (waited) r.queue.push(d); // after the cut turn and what else waited, in the order it came
      else this.queueUser(r, d); // the user's message goes first, once the process runs
      this.ensureProcess(chat);
    } else if (waits) {
      // A command waits for the turn to end and runs as its own turn: sent now, the CLI would take it as text.
      this.queueUser(r, d);
    } else if (r.inTurn) {
      this.saidInTurn(chat, r, d);
      // What the user ran before they wrote this, it reads before this.
      const ran = r.queue.filter((q) => q.shell);
      r.queue = r.queue.filter((q) => !q.shell);
      for (const q of [...ran, d]) {
        r.sentNow.push(q);
        r.proc.sendNow(q.text, q.images?.data);
      }
      this.endWaits(r);
    } else {
      this.queueUser(r, d);
      this.drainNow(chat.id);
    }
  }

  // Keeps what the user wrote to a chat.
  private fromUser(chat: Chat, text: string, images?: Delivery['images']): Delivery {
    const message = this.newMessage({ from: 'user', to: chat.id, kind: 'user', text, status: 'queued', ...(images ? { images: images.refs } : {}) });
    const parent = chat.parentId ? this.chats.get(chat.parentId) : undefined;
    if (parent && !parent.found && this.visiblePeer(parent.accountId, chat)) {
      // Its master reads this on its next turn, without being woken.
      this.newMessage({ from: 'app', to: parent.id, kind: 'note', replyTo: message.id, text: `The user wrote to your chat "${chat.name}": ${text}`, status: 'queued' });
    }
    return { text, from: 'user', waiter: null, messageId: message.id, images };
  }

  private saidInTurn(chat: Chat, r: Runtime, d: Delivery): void {
    this.transcript(chat.id, { type: 'user_text', text: d.text, from: 'user', ...(d.images ? { images: d.images.refs } : {}), ...withId(d.messageId) });
    r.turnFor = 'user';
    this.userSpoke(chat, r, d.text);
  }

  // A CLI takes a message only between tool calls: the asks it waits on become tickets, so it reads the message now.
  private endWaits(r: Runtime): void {
    for (const rec of [...r.outgoing]) this.ticket(rec);
    r.resumes = []; // a call on its way, or let go by this message, gets its ticket at once too (endIfAsked)
    for (const w of this.heldCalls(r)) w.answer('later');
  }

  // The user wrote on the chat's own screen, or (null) the CLI there went on by itself: its turn counts like any other.
  private onTyped(chat: Chat, r: Runtime, text: string | null): void {
    if (text !== null) {
      r.failed.clear();
      this.freshTry(r);
      this.clearLimit(chat, r);
      this.userWord(chat, r, text);
    }
    const d: Delivery = text === null ? { text: '', from: chat.id, waiter: null, messageId: null } : this.fromUser(chat, text);
    if (!r.inTurn) {
      this.dropOrders(r);
      this.dropWalled(chat);
      return this.startTurn(chat, r, d, true);
    }
    this.saidInTurn(chat, r, d);
    r.sentNow.push(d);
    this.endWaits(r);
  }

  // What waited in a CLI runs there by itself once the turn before it was interrupted: the next turn, which it has already.
  private runsOn(chat: Chat, r: Runtime, texts: string[]): void {
    const has = r.queue.filter((d) => texts.includes(d.text));
    r.queue = r.queue.filter((d) => !has.includes(d));
    for (const { messageId } of has) if (messageId) r.shown.add(messageId);
    this.startTurn(chat, r, has.pop() ?? { text: '', from: chat.id, waiter: null, messageId: null }, true, has);
  }

  // The user said something that its running turn reads.
  private userSpoke(chat: Chat, r: Runtime, text = ''): void {
    r.userSpokeLast = true;
    this.userWord(chat, r, text);
    this.saveChat(chat);
  }

  // In front of the other chats' messages, after what the user wrote before, what is restored and the app's prompt to go on.
  private queueUser(r: Runtime, d: Delivery): void {
    const last = r.queue.findLastIndex((q) => (q.from === 'user' && !q.shell) || q.byApp);
    const i = r.queue.findIndex((q, n) => n > last && q.from !== 'user' && !q.restored);
    r.queue.splice(i < 0 ? r.queue.length : i, 0, d);
  }

  // The app chat that holds this session of this account, if any.
  private holder(accountId: Id, sessionId: string): Chat | undefined {
    return [...this.chats.values()].find((c) => c.accountId === accountId && c.sessionId === sessionId && !(c.found && c.closedAt));
  }

  // The removed project whose chat holds this session (directly or via importedFrom), if any.
  private outWithProject(accountId: Id, sessionId: string): Project | undefined {
    const chat = [...this.removed.values()].find(
      (c) =>
        !c.removedAt &&
        ((c.accountId === accountId && c.sessionId === sessionId) ||
          (c.importedFrom?.accountId === accountId && c.importedFrom?.sessionId === sessionId)),
    );
    return chat && this.removedProjects.get(chat.projectId);
  }

  private chatWith(accountId: Id, sessionId: string): Chat | undefined {
    return [...this.chats.values()].find((c) => c.accountId === accountId && c.sessionId === sessionId);
  }

  // Active chat that already holds this session directly, via an imported copy, or a pending fork handoff.
  private importHolder(accountId: Id, sessionId: string): Chat | undefined {
    for (const c of this.chats.values()) {
      if (c.found) continue; // the app only shows it
      if (c.accountId === accountId && c.sessionId === sessionId) return c;
      if (c.importedFrom?.accountId === accountId && c.importedFrom?.sessionId === sessionId) return c;
      const fork = !c.sessionId ? this.store.handoff(c.id)?.fork : undefined;
      if (fork && fork.sourceAccountId === accountId && fork.sourceSessionId === sessionId) return c;
    }
    return undefined;
  }

  // A chat the user removed on its own that holds this session, if any.
  private removedChat(accountId: Id, sessionId: string): Chat | undefined {
    return [...this.removed.values()].find((c) => !!c.removedAt && c.accountId === accountId && c.sessionId === sessionId);
  }

  // Does a chat of the app hold this session, or one that the user took out of it? On whatever account: a chat that moves takes
  // a copy with the same id along, and a copy of an outside chat stands for that.
  private sessionTaken(sessionId: string): boolean {
    const left = new Set(this.leftChats());
    return [...this.chats.values(), ...this.removed.values()].some((c) => {
      if ((c.found && !this.removed.has(c.id)) || left.has(c)) return false;
      return c.sessionId === sessionId || c.importedFrom?.sessionId === sessionId || (!c.sessionId && !c.removedAt && this.store.handoff(c.id)?.fork?.sourceSessionId === sessionId);
    });
  }

  // For a folder that is gone and was in a task's worktree (<worktrees>/<project>/<name of its branch>): the repository of the
  // task's project; null: that is not known any more. Undefined for any other folder.
  private goneWorktree(cwd: string): string | null | undefined {
    const root = [this.worktreesDir, realPath(this.worktreesDir)].find((dir) => cwd.startsWith(dir + path.sep));
    if (!root || existsSync(cwd)) return undefined;
    const [folder, name] = path.relative(root, cwd).split(path.sep);
    const ids = new Set([...this.tasks.values(), ...this.removedTasks.values()].filter((t) => t.branch?.slice('task/'.length) === name).map((t) => t.projectId));
    const projects = [...this.projects.values(), ...this.removedProjects.values()].filter((p) => ids.has(p.id));
    return (projects.length > 1 ? projects.find((p) => slug(p.name) === folder) : projects[0])?.repoPath ?? null;
  }

  // A found chat that holds this session, on the map or not.
  private foundChat(accountId: Id, sessionId: string): Chat | undefined {
    return [...this.chats.values(), ...this.leftChats()].find((c) => c.found && c.accountId === accountId && c.sessionId === sessionId);
  }

  private leftChats(): Chat[] {
    return [...this.removed.values()].filter((c) => c.found && c.leftAt && !c.removedAt && !this.removedProjects.has(c.projectId));
  }

  /* ---------- chats that are open outside the app, shown by themselves (finder.ts) ---------- */

  // Whatever the rules allow: it is only a view. place: the chat that started it, or the folder of its project.
  private async showFound(s: OpenSession & { sessionId: string }, listed: DescribedSession, place: string | Chat): Promise<Chat | null> {
    const account = this.accounts.get(listed.accountId)!;
    const [by, folder] = typeof place === 'string' ? [null, place] : [place, ''];
    const e = await this.placed(listed);
    const transcript = (await this.adapters[account.provider]!.readTranscript?.(account, s.sessionId, listed.cwd).catch(() => null)) ?? null;
    const branch = by || e.projectId ? null : await defaultBranch(folder);
    // Again after the waits.
    if (this.closing || !this.showOpenChats || this.accounts.get(account.id) !== account) return null;
    if (by ? this.chats.get(by.id) !== by || this.chatWith(account.id, s.sessionId) : this.removedProjectAt(folder)) return null;
    if (this.sessionTaken(s.sessionId)) return null;

    const project = this.projects.get((by ?? e).projectId ?? '') ?? [...this.projects.values()].find((p) => !p.found && real(p.repoPath) === real(folder)) ?? this.foundProject(folder, branch);
    const inTask = by ? by.taskId : e.matchingTaskId;
    const taskId = this.tasks.get(inTask ?? '')?.status === 'open' ? inTask! : null;
    const before = this.foundChat(account.id, s.sessionId);
    const name = this.freeName(project.id, before?.name ?? e.name ?? e.title, before);
    // Called by a second chat, it stays under the first.
    const parentId = before?.parentId && this.chats.has(before.parentId) ? before.parentId : (by?.id ?? before?.parentId ?? null);
    const there = { name, projectId: project.id, taskId, parentId, cwd: listed.cwd, found: foundWhere(s), openElsewhere: true };
    if (before) {
      this.removed.delete(before.id);
      this.chats.set(before.id, before);
      Object.assign(before, { ...there, closedAt: null, leftAt: null });
      this.saveChat(before);
      this.outside.watch(before, { catchUp: true });
      return before;
    }
    return this.store.atomic(() => {
      const card = defaultImportedCard(e, transcript);
      const chat = this.createChat({ ...there, accountId: account.id, isCoder: false, model: '', effort: null, permissionMode: 'auto', sessionId: s.sessionId, card, openReason: null });
      this.keepLines(chat, s.sessionId, transcript, (at, item) => this.store.appendTranscript(chat.id, at, item));
      if (listed.untitled) this.store.putSetting(`untitled:${chat.id}`, name);
      this.setFoundModel(chat, listed.model ?? transcript?.model ?? '');
      chat.contextTokens = transcript?.contextTokens ?? null;
      this.windowFromOthers(chat);
      chat.lastTurnAt = transcript?.entries.at(-1)?.at ?? null;
      this.saveChat(chat);
      this.outside.watch(chat, { cursor: transcript?.cursor ?? null });
      this.called.added(chat, transcript?.entries ?? []);
      return chat;
    });
  }

  // The project and the task of the user's that its folder belongs to, if any.
  private async placed(listed: ExistingChat): Promise<ExistingChat> {
    const [e] = await annotateExistingChats([listed], {
      projects: [...this.projects.values()].filter((p) => !p.found),
      openTasks: [...this.tasks.values()].filter((t) => t.status === 'open'),
      home: this.home,
      providerOf: (id) => this.accounts.get(id)?.provider,
      inAppChat: () => null,
      removedProject: () => null,
      removedChat: () => null,
    });
    return e!;
  }

  // "Continue here": a found chat goes on as a chat of the app, in the place where it showed. The window then opens its
  // screen, which starts the CLI; no turn starts.
  private async takeOver(chatId: Id, copy: boolean): Promise<TakenOver> {
    const chat = this.leftChats().find((c) => c.id === chatId) ?? this.chat(chatId);
    if (!chat.found) throw new Error(`"${chat.name}" is a chat of the app already.`);
    if (!existsSync(chat.cwd)) throw new Error(`"${chat.name}" cannot go on here: its folder ${chat.cwd} is gone.`);
    const account = this.accountOf(chat);
    const sessionId = chat.sessionId!;
    const open = await this.outside.isOpen(chat);
    if (open && !(copy && account.provider === 'claude')) {
      const by = this.chats.get(this.started.runsFor(chat.id) ?? chat.parentId ?? '');
      const runs = chat.found === 'command' ? `runs now${by ? ` for "${by.name}"` : ''}: wait until that run ends` : `is still open in ${this.foundIn(chat)}: close it there first`;
      throw new Error(`"${chat.name}" ${runs}${account.provider === 'claude' ? ', or go on in a copy' : ''}.`);
    }
    const listed: ExistingChat = {
      accountId: account.id,
      sessionId,
      cwd: chat.cwd,
      title: chat.name,
      model: chat.model && chat.effort ? `${chat.model}-${chat.effort}` : chat.model || null,
      lastUsedAt: chat.lastTurnAt ?? chat.createdAt,
      openElsewhere: open,
    };
    // One that left the map may have lost its found project, or have become part of the user's own since.
    const atCaller = await this.callersFolder(chat);
    const folder = atCaller ?? (await gitPlace(chat.cwd, this.home))?.repoPath ?? real(chat.cwd);
    if (!atCaller && inTempFolder(folder, realPath(this.home))) {
      throw new Error(`"${chat.name}" ran in a temporary folder, and the project of the chat that started it is not in the app any more. Add that project first, then go on with this chat.`);
    }
    const [branch, noRepo] = await Promise.all([defaultBranch(folder), repoProblem(folder)]);
    const { projectId } = await this.placed(listed);
    const shownIn = this.projects.get(chat.projectId);
    const own = shownIn && !shownIn.found ? shownIn : atCaller ? undefined : this.projects.get(projectId ?? '');
    const removed = own ? undefined : this.removedProjectAt(folder);
    if (removed) this.project(removed.id); // throws
    const project = own ?? shownIn ?? this.foundProject(folder, branch);
    const inTask = this.tasks.get(chat.taskId ?? '');
    const task = inTask?.status === 'open' && inTask.projectId === project.id ? this.openTaskForImport(inTask.id) : null;
    this.goingOnIn.push(project.id);
    try {
      const taken = await this.importOneChat(project, task, { accountId: account.id, sessionId, forkOpen: open }, [listed], true);
      if (open) this.started.left(taken.id); // what still runs answers in the session it was copied from
      if (!project.found) return { chat: taken, said: null };
      Object.assign(project, { found: false, baseBranch: branch ?? project.baseBranch });
      this.store.putProject(project);
      this.emit({ type: 'project', project: { ...project } });
      return { chat: taken, said: `${project.name} is a project of yours now.${noRepo ? ' Its folder is no git repository: chats work there, but tasks need one.' : ''}` };
    } finally {
      this.goingOnIn.splice(this.goingOnIn.indexOf(project.id), 1);
      this.tidyFound(); // it did not work: a project made for it leaves
    }
  }

  // One that a command of an outside chat names, whose process the app did not see.
  private async showCalled(by: Chat, account: Account, sessionId: string, listed: ExistingChat | undefined, doubt: boolean): Promise<Chat | null | false> {
    if (!this.showOpenChats) return false;
    const s = { pid: 0, sessionId, accountId: account.id, cwd: listed?.cwd ?? by.cwd, name: null, where: 'other_app', headless: true } as const;
    // The list leaves out what Claude ran in a temporary folder. What agy's leaves out is a subagent.
    const e = listed ?? (account.provider === 'claude' ? await this.adapters.claude?.describeSession?.(account, s) : null);
    const chat = e ? await this.showFound(s, e, by) : null;
    if (chat && doubt) this.transcript(chat.id, { type: 'note', text: probably(by.name) });
    return chat;
  }

  // The folder of the project that a chat started by a command shows in: its caller's, wherever the command ran. Null: no
  // command started it, or that is not known any more.
  private async callersFolder(chat: Chat): Promise<string | null> {
    if (!chat.parentId && chat.found !== 'command') return null;
    const shownIn = this.projects.get(chat.projectId);
    if (shownIn) return shownIn.repoPath;
    const cwds = this.withCallers(chat).map((c) => c.cwd);
    const repos = await Promise.all(cwds.map((cwd) => gitPlace(cwd, this.home).catch(() => null)));
    return folderOfFound(chat.projectId, [...cwds, ...repos.flatMap((r) => (r ? [r.repoPath] : []))]);
  }

  // It, the chat that started it, the one that started that, and so on, on the map or not.
  private withCallers(chat: Chat): Chat[] {
    const line: Chat[] = [];
    for (let c: Chat | undefined = chat; c && !line.includes(c); c = this.chats.get(c.parentId ?? '') ?? this.removed.get(c.parentId ?? '')) line.push(c);
    return line;
  }

  // A session whose file had nothing to name it by takes its title once it has one, unless the chat has another name by then.
  private async nameFound(chat: Chat, s: OpenSession & { sessionId: string }): Promise<void> {
    const key = `untitled:${chat.id}`;
    const given = this.store.setting(key);
    if (!given) return;
    const account = this.accounts.get(chat.accountId);
    const listed = account && (await this.adapters[account.provider]?.describeSession?.(account, s));
    if (!listed || listed.untitled || !chat.found || !this.chats.has(chat.id)) return;
    this.store.putSetting(key, '');
    if (chat.name !== given) return;
    chat.name = this.freeName(chat.projectId, defaultChatName(listed, account.provider, this.projects.get(chat.projectId), this.home), chat);
    chat.card = defaultImportedCard(listed, null);
    this.saveChat(chat);
  }

  // A found chat after this data was used by a version that knows none (protocol 31), where it was a chat like any other.
  // used: the app has a message of its own in it, as for every turn it ran. Then it is the user's from now on.
  private sinceOlderVersion(chat: Chat, used: boolean): void {
    if (!used) {
      if (!chat.openElsewhere && !chat.leftAt) chat.closedAt ??= this.iso();
      return;
    }
    Object.assign(chat, { found: null, closedAt: null, leftAt: null });
    const project = this.projects.get(chat.projectId) ?? this.removedProjects.get(chat.projectId);
    if (!project && !chat.removedAt) {
      // Its found project left the map with it.
      const folder = folderOfFound(chat.projectId, this.withCallers(chat).map((c) => c.cwd)) ?? chat.cwd;
      const again: Project = { id: chat.projectId, name: plainName(path.basename(folder)) || folder, repoPath: folder, baseBranch: 'main', setupCommand: null, copyFiles: [], found: false };
      this.projects.set(again.id, again);
      this.store.putProject(again);
    } else if (project?.found) {
      project.found = false;
      this.store.putProject(project);
    }
    this.store.putChat(chat);
  }

  // The one it runs on, also when the account's list lacks it. False: the chat says so already.
  private setFoundModel(chat: Chat, raw: string): boolean {
    const account = this.accounts.get(chat.accountId);
    const listed = account?.provider === 'gemini' ? resolveImportedModel(account, raw) : null; // agy's names hold the level
    const { model, effort } = listed && !listed.note ? listed : { model: raw, effort: null };
    if (chat.model === model && chat.effort === effort) return false;
    Object.assign(chat, { model, effort });
    return true;
  }

  // One per folder, with the same id whenever it is there.
  private foundProject(folder: string, branch: string | null): Project {
    const id = foundId(folder);
    const known = this.projects.get(id);
    if (known) return known;
    const name = folder === realPath(this.home) ? 'Home' : plainName(path.basename(folder)) || folder;
    const project: Project = { id, name, repoPath: folder, baseBranch: branch ?? 'main', setupCommand: null, copyFiles: [], found: true };
    this.projects.set(id, project);
    this.store.putProject(project);
    this.emit({ type: 'project', project });
    return project;
  }

  // They are not on the map any more. The app keeps its copies for when they are opened again.
  private leaveMap(chats: Chat[]): void {
    const at = this.iso();
    for (const chat of chats) {
      this.outside.stopWatching(chat.id);
      this.unreadable.ended(chat);
      this.chats.delete(chat.id);
      this.removed.set(chat.id, chat);
      Object.assign(chat, { state: 'idle', step: null, quietSince: null, openElsewhere: false, closedAt: chat.closedAt ?? at, leftAt: at });
      delete chat.agents;
      this.saveChat(chat);
    }
    this.tidyFound();
  }

  private readonly goingOnIn: Id[] = []; // projects a chat is about to go on in (takeOver): it may be their only one

  // A found project leaves with its last chat.
  private tidyFound(): void {
    const empty = this.emptyFound();
    for (const p of empty) this.dropProject(p);
    if (empty.length) this.emit({ type: 'snapshot', state: this.snapshot() });
  }

  private emptyFound(): Project[] {
    const used = new Set([...[...this.chats.values()].map((c) => c.projectId), ...this.goingOnIn]);
    return [...this.projects.values()].filter((p) => p.found && !used.has(p.id));
  }

  private dropProject(project: Project): void {
    this.projects.delete(project.id);
    this.store.deleteProject(project.id);
  }

  // What the chat and other Claude chats wrote to each other in the last day.
  private async pastMessages(chat: Chat): Promise<void> {
    const account = this.accounts.get(chat.accountId);
    if (!account || !chat.sessionId || account.provider === 'local') return;
    try {
      this.peers.seen(chat, (await this.adapters[account.provider]?.peerLines?.(account, chat.sessionId, this.now() - PAST_MESSAGES_MS)) ?? []);
    } catch (err) {
      this.log(`reading the past messages of ${this.who(chat.id, chat)} failed: ${appError(err)}`);
    }
  }

  // Once, for the chats that were in the app before it read them.
  private async pastOfEarlierImports(): Promise<void> {
    if (this.store.setting('pastMessages')) return;
    for (const chat of [...this.chats.values()]) {
      if (this.closing) return;
      await this.pastMessages(chat);
    }
    if (!this.closing) this.store.putSetting('pastMessages', 'read');
  }

  // Names stay unique in a project, as open_chat keeps them: a second "Fix login" is "Fix login (2)".
  private freeName(projectId: Id, wanted: string, self?: Chat): string {
    const taken = (n: string) => [...this.chats.values()].some((c) => c !== self && c.projectId === projectId && nameKey(c.name) === nameKey(n));
    let name = wanted;
    for (let n = 2; taken(name); n++) name = `${wanted} (${n})`;
    return name;
  }

  // The lines, cost and place in the file of a session that came into the app.
  private keepLines(chat: Chat, sessionId: string, transcript: ImportedTranscript | null, add: (at: string, item: TranscriptItem) => void): void {
    if (transcript?.truncated) add(transcript.entries[0]?.at ?? this.iso(), { type: 'note', text: 'Earlier messages from this outside chat were left out.' });
    for (const e of transcript?.entries ?? []) add(e.at, e.item);
    ranOutside(chat, 1, chat.found || chat.openElsewhere ? null : this.store.lastSeq(chat.id));
    this.saveChat(chat);
    this.keepCost(sessionId, transcript);
    if (chat.sessionId === sessionId && transcript?.cursor) saveFollowCursor(this.store, chat.id, transcript.cursor);
  }

  private keepCost(sessionId: string, transcript: ImportedTranscript | null): void {
    const cost = transcript?.costUsd;
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) this.store.putSessionCost(sessionId, Math.max(this.store.sessionCost(sessionId) ?? 0, cost));
  }

  // Checks the user's pasted images and keeps them as files. Throws with the reason when one cannot be sent.
  private keepImages(chat: Chat, pasted: { mimeType: string; data: string }[]): { refs: ImageRef[]; data: PromptImage[] } {
    if (!this.images) throw new Error('This engine keeps no images.');
    if (chat.imageInput === false) throw new Error(`"${chat.name}" does not take images: its CLI did not offer image input.`);
    if (pasted.length > 10) throw new Error('At most 10 images go with one message.');
    for (const p of pasted) {
      const found = inspectImage(p.data);
      if ('problem' in found) throw new Error(found.problem);
    }
    const refs = pasted.map((p) => this.images!.save(p.data));
    // The CLI gets the type the bytes show, not the one the window claimed.
    return { refs, data: pasted.map((p, i) => ({ mimeType: refs[i]!.mimeType, data: p.data })) };
  }

  // Stopped at once for everyone; resolves when its CLI has ended too, with everything it ran. `why` is what the chats
  // waiting on it are told.
  private async stopChat(chat: Chat, why = `The user stopped "${chat.name}".`): Promise<void> {
    const r = this.runtime(chat.id);
    r.stopping = true;
    r.hitLimit = null;
    r.lazyMove = null; // it does not move any more: a later message begins its own
    r.moveAfterMerge = false;
    this.releaseLocalSlot(chat.id, chat.accountId);
    // Before anything is told to others: from here on nothing it calls counts, and nothing wakes it.
    chat.state = 'stopped';
    chat.stoppedAt = this.iso();
    chat.needs = [];
    this.store.atomic(() => {
      this.leaveAsks(chat, r, 'stopped');
      this.failPending(chat.id, why);
    });
    const proc = r.proc;
    const start = r.startPromise;
    r.proc = null;
    if (r.inTurn) this.endsCut(chat.id, 'stopped');
    r.inTurn = false;
    this.dropLive(chat.id);
    this.clearPermissions(r, 'The user stopped you');
    this.clearStep(chat, r);
    r.turnEnded?.();
    // A start still in flight is not used; the next message starts a fresh one.
    r.startGen++;
    r.starting = false;
    r.startPromise = null;
    this.letGo(chat, r);
    if (proc || start) {
      r.oldToken = r.token;
      r.token = newToken();
      // The next start waits for this, also for one that is still starting.
      const started = proc ? Promise.resolve(proc) : start!;
      r.killed = Promise.all([r.killed, started.then((p) => p && this.end(chat.id, p))]);
      chat.stopping = true;
    }
    chat.waitingFor = null;
    this.saveChat(chat);
    const ended = r.killed;
    await ended;
    if (!chat.stopping || r.killed !== ended || this.closing) return;
    chat.stopping = false;
    this.saveChat(chat);
  }

  // Takes a chat out of the app. Its record stays, so old messages can name it and bringBack() can return it; nothing
  // the CLI saved is touched.
  private async removeChat(chat: Chat): Promise<void> {
    this.outside.stopWatching(chat.id);
    this.dropAsks(chat.id);
    this.undoPendingGeminiPlan(chat.id);
    const handoff = this.store.handoff(chat.id);
    if (handoff?.fork) {
      removeStagedFork(handoff.fork.stagedPath, handoff.fork.sourcePath);
      chat.importedFrom ??= { accountId: handoff.fork.sourceAccountId, sessionId: handoff.fork.sourceSessionId }; // so that it is not found
    }
    // Keep the newer copied conversation on disk so bringing the chat back never loses work; drop any obsolete set-aside copy.
    if (handoff?.geminiCopy) removeGeminiAside(handoff.geminiCopy.aside);
    if (handoff) this.store.dropHandoff(chat.id);
    // All of this before the wait for its process to end: it is gone at once.
    chat.removedAt = this.iso();
    chat.unread = false;
    this.chats.delete(chat.id);
    this.removed.set(chat.id, chat);
    const stopped = [this.stopChat(chat, `The user removed "${chat.name}" from the app.`), this.endShells((id) => id === chat.id, 'The chat was removed')];
    for (const child of this.chats.values()) {
      if (child.parentId !== chat.id) continue;
      child.parentId = this.visiblePeer(child.accountId, chat.parentId)?.id ?? null;
      this.saveChat(child);
    }
    for (const task of this.tasks.values()) {
      if (task.coderChatId !== chat.id) continue;
      task.coderChatId = null;
      this.saveTask(task);
    }
    this.saveChat(chat);
    this.tidyFound();
    await Promise.all(stopped);
  }

  // A removed chat returns with its transcript and settings, in the place the user picked now: on its own there, like
  // any continued chat, unless the place names its parent, and not as a task's coder.
  private bringBack(chat: Chat, place: Pick<Chat, 'projectId' | 'taskId' | 'cwd' | 'openElsewhere' | 'name'> & Partial<Pick<Chat, 'parentId'>>): Chat {
    this.outside.stopWatching(chat.id);
    // Nor what it did where it was open.
    delete chat.agents;
    Object.assign(chat, { parentId: null, ...place, isCoder: false, openReason: null, state: 'idle', step: null, quietSince: null, removedAt: null, found: null, closedAt: null, leftAt: null });
    this.removed.delete(chat.id);
    this.chats.set(chat.id, chat);
    this.saveChat(chat);
    return chat;
  }

  // Takes a project out of the app with its tasks and chats. Nothing on disk changes, and no task is finished: the
  // worktrees, with whatever is uncommitted in them, wait for returnProject().
  private async removeProject(project: Project): Promise<void> {
    const tasks = [...this.tasks.values()].filter((t) => t.projectId === project.id);
    const finishing = tasks.find((t) => this.finishing.has(t.id));
    if (finishing) throw new Error(`Task "${finishing.name}" is finishing: remove the project when that is done.`);
    const landing = tasks.find((t) => this.landing.has(t.id));
    if (landing) this.assertNotFinishing(landing); // throws
    project.removedAt = this.iso(); // saved first: whatever happens next, nothing in it starts again
    this.store.putProject(project);
    const chats = [...this.chats.values()].filter((c) => c.projectId === project.id);
    // Gone before anything stops, so an ask that fails now wakes none of them, and before the wait for the processes.
    this.projects.delete(project.id);
    this.removedProjects.set(project.id, project);
    for (const t of tasks) {
      this.tasks.delete(t.id);
      this.removedTasks.set(t.id, t);
    }
    for (const c of chats) {
      this.outside.stopWatching(c.id);
      this.chats.delete(c.id);
      this.removed.set(c.id, c);
    }
    for (const c of chats) this.dropAsks(c.id);
    const stopped: Promise<unknown>[] = chats.map((c) => this.stopChat(c, this.goneText(c)));
    for (const t of tasks) {
      const setup = this.setups.get(t.id);
      if (setup) stopped.push(setup.end(`Stopped the setup command "${setup.command}": the project was removed from the app.`));
    }
    stopped.push(this.endShells((id) => chats.some((c) => c.id === id), 'The project was removed from the app'));
    // A chat of another project that one of these managed moves up.
    for (const child of this.chats.values()) {
      if (!chats.some((c) => c.id === child.parentId)) continue;
      while (chats.some((c) => c.id === child.parentId)) child.parentId = this.removed.get(child.parentId!)!.parentId;
      this.saveChat(child);
    }
    this.emit({ type: 'snapshot', state: this.snapshot() });
    await Promise.all(stopped);
  }

  // Brings a removed project back with its settings, rules, tasks and chats, the chats stopped. A chat the user removed
  // on its own stays removed.
  private returnProject(project: Project, name: string, baseBranch: string): Project {
    Object.assign(project, { name, baseBranch, removedAt: null, found: false });
    this.store.putProject(project);
    this.removedProjects.delete(project.id);
    this.projects.set(project.id, project);
    for (const t of [...this.removedTasks.values()].filter((x) => x.projectId === project.id)) {
      this.removedTasks.delete(t.id);
      this.tasks.set(t.id, t);
    }
    const chats = [...this.removed.values()].filter((c) => c.projectId === project.id && !c.removedAt && !c.leftAt);
    for (const c of chats) {
      this.removed.delete(c.id);
      this.chats.set(c.id, c);
    }
    for (const c of chats) {
      if (c.parentId && !this.chats.has(c.parentId)) c.parentId = null; // its master, in another project, left meanwhile
      Object.assign(c, { state: c.openElsewhere || c.found ? 'idle' : 'stopped', waitingFor: null });
      this.store.putChat(c);
    }
    this.freeTeams(chats);
    this.emit({ type: 'snapshot', state: this.snapshot() });
    for (const c of chats) if (c.openElsewhere) this.outside.watch(c, { catchUp: true });
    return project;
  }

  private handOverMaster(from: Chat, to: Chat): void {
    if (from.id === to.id) throw new Error('A chat cannot hand over to itself.');
    if (!this.canChatsTalk(from.accountId, to.accountId) || !this.canAccountsMove(from.accountId, to.accountId)) {
      throw new Error('Cannot hand over across separate accounts.');
    }
    // The heir works where the master works: in the same task, or shared for a shared master.
    if (to.projectId !== from.projectId || to.taskId !== from.taskId) {
      throw new Error(`"${to.name}" is not in the same place as "${from.name}": hand over to a chat ${from.taskId ? 'in the same task' : 'that is shared too'}.`);
    }
    if (this.onlyAnswers(to)) throw new Error(noManager(to));
    if (to.state === 'stopped' || to.state === 'crashed') throw new Error(`"${to.name}" is ${to.state}: hand over to a chat that runs.`);
    if (to.parentId === from.id) {
      to.parentId = this.visiblePeer(to.accountId, from.parentId)?.id ?? null;
      this.saveChat(to);
    }
    const team: Chat[] = [];
    for (const child of this.chats.values()) {
      if (child.parentId === from.id && child.id !== to.id && !child.found && this.visiblePeer(to.accountId, child)) {
        child.parentId = to.id;
        this.saveChat(child);
        team.push(child);
      }
    }
    // Open questions move too: messages from other chats still waiting in the old master's queue,
    // questions it read during its turn and has not answered, and the notes it has not read.
    const fr = this.runtime(from.id);
    // Its own running asks: all of them move when it is in no turn, as nobody else would go on with them. In a turn it may
    // still use those to chats outside its team. An ask to the heir itself ends: it is the heir's own job now.
    const own = [...fr.outgoing, ...fr.left].filter((a) => !!this.visiblePeer(to.accountId, a.to));
    const toHeir = (a: AskRec) => !fr.inTurn && own.includes(a) && a.to === to.id;
    const moves = (a: AskRec) => own.includes(a) && a.to !== to.id && (!fr.inTurn || (!a.question && team.some((c) => c.id === a.to)));
    // A notice on an ask that stays with the old master stays too: it wakes the jobs which wait for that ask.
    const moving = fr.queue.filter(
      (d) =>
        d.from !== 'user' &&
        (d.from === 'app' || !!this.visiblePeer(to.accountId, d.from)) &&
        (!d.about || d.about.some(moves)),
    );
    fr.queue = fr.queue.filter((d) => !moving.includes(d));
    const questions = [...fr.questions, ...fr.during.map((x) => x.rec)].filter((q) => !q.done && !!this.visiblePeer(to.accountId, q.from));
    fr.questions = fr.questions.filter((q) => !questions.includes(q));
    fr.during = fr.during.filter((x) => !questions.includes(x.rec));
    // Askers that wait for an answer which goes to the heir now get theirs from it, with what the old master replied.
    const goes = (a: AskRec) => moving.some((d) => d.answerTo === a) || moves(a);
    for (const job of fr.jobs.filter((j) => !j.active && j.needs.some((a) => goes(a) || toHeir(a)))) {
      fr.jobs = fr.jobs.filter((j) => j !== job);
      if (!job.needs.some(goes)) {
        questions.push(...job.askers); // they waited only for the heir: it answers them itself
        continue;
      }
      const heirs = job.askers.filter((q) => q.from === to.id);
      for (const q of heirs) this.failAsk(q, `The user handed the master role of "${from.name}" to you: this question is yours now.`);
      const askers = job.askers.filter((q) => !heirs.includes(q));
      for (const q of askers) {
        q.to = to.id;
        this.updateWaiting(q.from);
        const m = this.store.getMessage(q.messageId);
        if (m && !q.silent) this.saveMessage({ ...m, to: to.id });
      }
      if (askers.length) this.runtime(to.id).jobs.push({ ...job, askers, needs: job.needs.filter(goes) });
    }
    for (const d of moving) {
      if (d.waiter) {
        d.waiter.to = to.id;
        this.updateWaiting(d.waiter.from);
      }
      if (d.messageId) {
        const m = this.store.getMessage(d.messageId);
        if (m) this.saveMessage({ ...m, to: to.id });
      }
      this.deliver(to, { ...d, restored: false }); // work for the heir now, also what waited through a restart
    }
    for (const q of questions) {
      const m = this.store.getMessage(q.messageId);
      const asker = this.chats.get(q.from);
      if (!m || !asker) continue;
      if (asker.id === to.id) {
        this.failAsk(q, `The user handed the master role of "${from.name}" to you: this question is yours now.`);
        continue;
      }
      q.to = to.id;
      q.question = false;
      q.resumes = [];
      this.updateWaiting(q.from);
      this.saveMessage({ ...m, to: to.id });
      this.deliver(to, { text: this.letter(asker, m.text, m.summary), from: asker.id, waiter: q, messageId: m.id });
    }
    // Of its notes on its own asks, those on an ask that moves are replaced by the list below, and the others stay with it.
    for (const a of own.filter((x) => moves(x) || toHeir(x))) this.dropNotes({ id: a.messageId, from: from.id });
    for (const n of this.store.messagesTo(from.id, 'note', 'queued')) {
      if (own.some((a) => a.messageId === n.replyTo) || fr.given?.includes(n.id)) continue;
      // A note about what the user wrote to the heir itself: it already got that message.
      const about = n.replyTo ? this.store.getMessage(n.replyTo) : undefined;
      if (about?.kind === 'user' && about.to === to.id) {
        this.setMessageStatus(n.id, 'dropped');
        continue;
      }
      if (!this.visibleMessage(to.accountId, n)) continue;
      this.saveMessage({ ...n, to: to.id });
    }

    for (const a of own.filter(toHeir)) this.cancelAsk(a, `The user handed the master role of "${from.name}" to "${to.name}": this is its own job now.`);
    // The asks that move: the answers go to the new master, and a call still waiting ends now.
    const tr = this.runtime(to.id);
    const openAsks = new Map<Id, AskRec[]>();
    for (const rec of own.filter((a) => !a.done && a.to !== to.id)) {
      openAsks.set(rec.to, [...(openAsks.get(rec.to) ?? []), rec]);
      if (!moves(rec)) continue;
      const child = this.chats.get(rec.to)!;
      if (rec.timer) clearTimeout(rec.timer);
      rec.timer = null;
      const call = rec.call;
      rec.call = null;
      call?.resolve({ text: `The user handed your master role to "${to.name}": the answer of "${child.name}" goes to "${to.name}".` });
      fr.outgoing = fr.outgoing.filter((a) => a !== rec);
      fr.left = fr.left.filter((a) => a !== rec);
      rec.late = false; // the heir was not stopped
      rec.from = to.id;
      (rec.was ??= []).push(from.id);
      for (const t of rec.held ?? []) this.saveMessage({ ...this.store.getMessage(t.messageId)!, to: to.id });
      const m = this.store.getMessage(rec.messageId);
      if (m && !rec.silent) this.saveMessage({ ...m, from: to.id }); // after a restart too, what comes of it is the heir's
      tr.outgoing.push(rec);
    }
    this.updateWaiting(from.id);
    // So do the replies to what it told its team.
    for (const child of team) {
      const owed = [...this.runtime(child.id).toldBy.keys()].flatMap((id) => this.store.getMessage(id) ?? []);
      for (const m of [...owed, ...this.store.messagesTo(child.id, 'tell', 'queued')]) if (m.from === from.id && !m.replyTo) this.saveMessage({ ...m, from: to.id });
    }

    // The heir goes on with the job, so it hears the merges the old master waits for. What else that needs is its own.
    const merges = (from.needs ?? []).filter((n) => n.mergeOf);
    if (merges.length) {
      from.needs = from.needs!.filter((n) => !n.mergeOf);
      this.saveChat(from);
      to.needs = [...(to.needs ?? []), ...merges.filter((n) => !to.needs?.some((o) => o.mergeOf === n.mergeOf))];
      this.saveChat(to);
    }

    const where = (c: Chat) => (c.taskId ? `task ${this.tasks.get(c.taskId)?.name ?? c.taskId}` : 'shared');
    const quote = (t: string, max = 200) => JSON.stringify(t.length > max ? `${t.slice(0, max)}…` : t);
    const line = (c: Chat, also: Id[] = []): MessagePart[] => {
      const about = [c.id, ...also];
      const rawLast = this.store.lastMessageTo(c.id, ['ask', 'tell', 'user']);
      const last = rawLast && (rawLast.from === 'user' || rawLast.from === 'app' || !!this.visiblePeer(to.accountId, rawLast.from)) ? rawLast : undefined;
      return [
        { about, text: `\n- "${c.name}" (${this.accountOf(c).name}, ${where(c)}${c.isCoder ? ', writes the code' : ''}, ${c.state})` },
        last ? { about: [...about, ...(this.chats.has(last.from) ? [last.from] : [])], text: `; last asked: ${quote(last.text)}` } : { about, text: '; not asked anything yet' },
        ...(openAsks.get(c.id) ?? []).map((rec) => {
          const m = this.store.getMessage(rec.messageId);
          const goes = rec.from === to.id ? `ticket ${short(rec.id)}: its answer comes to you` : `still runs for "${from.name}": its answer goes there, so do not ask it again`;
          return { about: [...about, from.id], text: `; open ask ${quote(m?.text ?? '')} (${goes})` };
        }),
      ];
    };
    const others = [...openAsks.keys()].flatMap((id) => {
      if (team.some((c) => c.id === id)) return [];
      const peer = this.visiblePeer(to.accountId, id);
      return peer && this.chats.has(peer.id) ? [peer] : [];
    });
    // The job goes with the role: what the user asked the old master from the message whose turn formed this team (its
    // last message before the first child), and everything after (else its last few messages); and its last report.
    const teamSince = team.map((c) => c.createdAt).sort()[0];
    const asked = this.store.lastMessagesTo(from.id, 'user', 5).filter((m) => !m.byApp);
    // (at <=: the first child can be made in the same millisecond as the message.)
    const formed = teamSince ? asked.map((m) => m.at <= teamSince).lastIndexOf(true) : -1;
    const sinceTeam = teamSince ? asked.slice(Math.max(formed, 0)) : [];
    const job = (sinceTeam.length ? sinceTeam : asked.slice(-3)).map((m) => `- ${quote(m.text, 1000)}`);
    const report = this.ranLocal(from) ? null : this.store.lastTranscriptItem(from.id, 'assistant_text')?.text;
    if (team.length || job.length || others.length || merges.length) {
      const any = team.map((c) => c.id);
      const old = [from.id];
      const parts: MessagePart[] = [
        { about: old, text: `The user handed you the master role of "${from.name}".` },
        { about: [], any, text: '\nYou now manage these chats; they report to you' },
        { about: old, any, text: `, and "${from.name}" no longer directs them` },
        { about: [], any, text: ':' },
        ...team.flatMap((c) => line(c)),
        { about: [], any, text: '\nGive them work with ask' },
        { about: old, any, text: `; questions other chats had for "${from.name}" come to you` },
        { about: [], any, text: '.' },
        { about: old, any: others.map((c) => c.id), text: `\n"${from.name}" also asked chats that it does not manage:` },
        ...others.flatMap((c) => line(c, old)),
        ...(merges.length ? [{ about: old, text: `\nYou wait now for what it waited for: ${merges.map((n) => `"${n.what}"`).join(', ')}. The user sees that, and the app starts your next turn when it is merged.` }] : []),
        ...(job.length ? [{ about: old, text: `\nThe user asked "${from.name}":\n${job.join('\n')}` }] : []),
        ...(report ? [{ about: old, text: `\nIts last report: ${quote(report, 1000)}` }] : []),
        { about: old, text: `\nTexts cut with … are whole in "${from.name}"'s chat. Continue the job from here.` },
      ];
      const said = this.visibleParts(to.accountId, parts);
      this.newMessage({ from: 'app', to: to.id, kind: 'note', status: 'queued', text: said.map((p) => p.text).join(''), parts: said });
    }
    // A chat in a turn reads its note at once, like a message from the user; else with its next turn.
    const note = (c: Chat, all: MessagePart[]): boolean => {
      const r = this.runtime(c.id);
      const parts = this.visibleParts(c.accountId, all);
      const text = parts.map((p) => p.text).join('').trim();
      const m = this.newMessage({ from: 'app', to: c.id, kind: 'note', status: 'queued', text, parts });
      if (!r.proc || !r.inTurn) return false;
      const now = `[Note from the app] ${text}`;
      this.transcript(c.id, { type: 'user_text', text: now, from: 'app', messageId: m.id });
      r.sentNow.push({ text: now, from: to.id, waiter: null, messageId: m.id });
      r.proc.sendNow(now);
      return true;
    };
    // A child mid-turn learns now, so its report goes to the heir and not to the old master.
    for (const c of team) {
      note(c, [
        { about: [from.id, to.id], text: `The user handed the master role of "${from.name}" to "${to.name}". ` },
        { about: [to.id], text: `"${to.name}" manages you now: send your reports and answers to it` },
        { about: [from.id, to.id], text: `, not to "${from.name}"` },
        { about: [to.id], text: '.' },
      ]);
    }
    const old: MessagePart[] = [
      { about: [to.id], text: `The user handed your master role to "${to.name}". ` },
      ...team.map((c) => ({ about: [c.id], text: `You no longer manage "${c.name}": do not ask or tell it anything about its work. ` })),
      { about: [to.id], text: team.length ? `"${to.name}" directs them now.` : `"${to.name}" takes your open questions.` },
    ];
    // The old master in a turn: the asks it waits on become tickets.
    if (note(from, old)) for (const rec of [...fr.outgoing]) this.ticket(rec);
  }

  private async changeSetting(chat: Chat, cmd: Extract<WindowCommandBody, { type: 'set_model' | 'set_effort' | 'set_permission_mode' }>, byRules = false): Promise<void> {
    // Its settings belong to the session the terminal runs: the next turn there would run on what was set here.
    if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
    const r = this.runtime(chat.id);
    const before = [chat.model, chat.effort, chat.permissionMode].join();
    const wasModelLimit = cmd.type === 'set_model' && chat.state === 'account_limit' && !!chat.limitModel;
    const oldLimitModel = wasModelLimit ? chat.limitModel! : null;
    const wasCut = wasModelLimit && !!r.limit?.cut;
    let done: void | 'restart';
    const acc = this.accounts.get(chat.accountId);
    if (cmd.type === 'set_model') {
      done = await r.proc?.setModel(cmd.model);
      if (r.pendingStart) r.pendingStart.model = cmd.model;
      chat.model = cmd.model;
      if (acc?.provider === 'local') {
        const modelCtx = acc.models.find((m) => m.id === cmd.model)?.contextWindow;
        chat.contextWindow = modelCtx ?? acc.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW;
      }
    } else if (cmd.type === 'set_effort') {
      if (acc?.provider === 'local') throw new Error(`${acc.name} does not offer effort levels.`);
      done = await r.proc?.setEffort(cmd.effort);
      if (r.pendingStart) r.pendingStart.effort = cmd.effort;
      chat.effort = cmd.effort;
      if (!byRules) chat.effortByUser = true;
    } else {
      if (cmd.mode === 'accept_edits' && acc?.provider === 'gemini') {
        throw new Error(`${acc.name} does not support Accept edits. Choose Auto or Ask first.`);
      }
      if (cmd.mode === 'auto') {
        if (acc?.provider === 'local') {
          throw new Error(`${acc.name} does not support Auto mode. Choose Accept edits or Ask first.`);
        }
        if (acc?.provider === 'gemini' && isSecondaryGemini(acc, this.home) && inspectSecondaryGemini(acc, this.home).hooksWeaker) {
          throw new Error(`Cannot switch to Auto mode on ${acc.name}: its hooks.json is weaker than ~/.gemini's.`);
        }
      }
      done = await r.proc?.setPermissionMode(cmd.mode);
      this.setMode(chat, cmd.mode);
    }
    this.saveChat(chat);

    // Switching off a full model on the same account clears the model limit; with `resume`, also continues waiting/cut work.
    if (wasModelLimit && cmd.type === 'set_model') {
      const newKey = this.chatModelKey(chat);
      const lim = this.limits.get(chat.accountId);
      const stillFull = isAccountFull(lim, this.now()).full || (!!newKey && isModelFull(lim, newKey, this.now()).full);
      if (!stillFull) {
        this.clearLimit(chat, r);
        r.failed.clear();
        this.freshTry(r);
        if (cmd.resume && !this.closing && !this.doneText(chat) && !this.heldByMerge(chat)) {
          this.restore(chat);
          const last = r.queue.findLast((d) => !d.shell);
          if (last) {
            last.restored = false;
          } else if (wasCut && oldLimitModel) {
            const acc = this.accountOf(chat);
            const newLabel = acc.models.find((m) => m.id === chat.model)?.label ?? chat.model;
            r.queue.push({
              text: `[From the app] ${modelLimitLabel(oldLimitModel)} on ${acc.name} hit its limit in the middle of your turn, so the user switched you to ${newLabel}. Continue from where you left off without repeating work you already finished, and finish your reply.`,
              from: 'user',
              waiter: null,
              messageId: null,
              byApp: true,
            });
          }
          if (done === 'restart' && r.proc && !r.inTurn) {
            this.restartProcess(chat, r);
          } else if (r.queue.some((d) => !d.restored)) {
            if (r.proc) this.drain(chat.id);
            else this.ensureProcess(chat);
          }
          return;
        }
      }
    }

    if (done === 'restart' && before !== [chat.model, chat.effort, chat.permissionMode].join()) {
      r.restart = true;
      if (!this.restartIfFree(chat, r)) this.transcript(chat.id, { type: 'note', text: `The new ${{ set_model: 'model', set_effort: 'effort', set_permission_mode: 'permission mode' }[cmd.type]} counts from its next turn: Claude takes it when the app continues the session.` });
    }
  }

  // The user's rules allow less effort now than a chat has that another chat opened; not where the user set its effort.
  // One without a level runs on what its CLI takes by itself, which the app does not know: it stays.
  private lowerEffort(chat: Chat, most: Effort): void {
    const r = this.runtime(chat.id);
    r.lowering = r.lowering.then(() => this.lowerNow(chat, most)); // two saves side by side lower it once
  }

  private async lowerNow(chat: Chat, most: Effort): Promise<void> {
    const was = chat.effort;
    if (!chat.openReason || chat.effortByUser || !was) return;
    const effort = effortUpTo(most, this.accountOf(chat), chat.model);
    if (!effort || !isAbove(was, effort)) return;
    try {
      await this.changeSetting(chat, { type: 'set_effort', chatId: chat.id, effort }, true);
      this.transcript(chat.id, { type: 'note', text: `Effort ${effort} instead of ${was}: your rules allow no more for a chat that another chat opened.` });
    } catch (err) {
      this.log(`lowering the effort of ${this.who(chat.id, chat)} failed: ${appError(err)}`); // the rules are saved all the same
    }
  }

  /* ---------- window commands ---------- */

  // The project the user once removed from this folder, if any: added again, it keeps its name and base branch.
  removedProjectAt(folder: string): Project | undefined {
    return [...this.removedProjects.values()].find((p) => real(p.repoPath) === real(folder));
  }

  // from: the window that sent it.
  async handleCommand(cmd: WindowCommand, from?: Viewer): Promise<unknown> {
    for (const id of cmd.type === 'hand_over_master' ? [cmd.fromChatId, cmd.toChatId] : 'chatId' in cmd && !FOUND_MAY.has(cmd.type) ? [cmd.chatId] : []) {
      const chat = this.chats.get(id);
      if (chat?.found) throw new Error(this.foundText(chat));
    }
    switch (cmd.type) {
      case 'hello':
        return null;
      case 'open_screen':
        if (!from) throw new Error('Only a window can open a screen.');
        this.screens.open(this.chat(cmd.chatId).id, from);
        return null;
      case 'close_screen':
        if (from) this.screens.close(cmd.chatId, from);
        return null;
      case 'type_screen':
        this.screens.type(this.chat(cmd.chatId).id, String(cmd.data), from);
        return null;
      case 'resize_screen':
        this.screens.resize(this.chat(cmd.chatId).id, cmd.cols, cmd.rows, from, cmd.focus === true);
        return null;
      case 'set_own_screen':
        if (cmd.provider === 'local') return null;
        this.ownScreen = { ...this.ownScreen, [cmd.provider]: cmd.on };
        this.store.putSetting(`${cmd.provider}Screen`, cmd.on ? 'on' : 'off');
        this.emit({ type: 'own_screen', provider: cmd.provider, on: cmd.on });
        return null;
      case 'set_loop_brake':
        if (cmd.on === this.loopBrake) return null;
        this.loopBrake = cmd.on;
        this.store.putSetting('loopBrake', cmd.on ? 'on' : 'off');
        this.loops.clear(); // also a no: every pair starts again
        if (!cmd.on) this.letGoOn(() => true);
        this.emit({ type: 'loop_brake', on: cmd.on });
        return null;
      case 'set_show_open_chats':
        if (cmd.on === this.showOpenChats) return null;
        this.showOpenChats = cmd.on;
        this.store.putSetting('showOpenChats', cmd.on ? 'on' : 'off');
        this.emit({ type: 'show_open_chats', on: cmd.on });
        this.finder.switched();
        return null;
      case 'create_project': {
        const badName = nameProblem(cmd.name.trim()) ?? (await branchNameProblem(cmd.baseBranch.trim()));
        if (badName) throw new Error(badName);
        // A project that was here before comes back as it was.
        const known = [...this.removedProjects.values()].some((p) => real(p.repoPath) === real(cmd.repoPath));
        const problem = (known ? null : await repoProblem(cmd.repoPath)) ?? (await baseBranchProblem(cmd.repoPath, cmd.baseBranch.trim()));
        if (problem) throw new Error(problem);
        // Checked after the last wait, so two calls for one folder at the same time cannot both pass.
        const folder = real(cmd.repoPath);
        const same = [...this.projects.values()].find((p) => real(p.repoPath) === folder);
        if (same?.found) {
          Object.assign(same, { name: cmd.name.trim(), baseBranch: cmd.baseBranch.trim(), found: false });
          this.store.putProject(same);
          this.emit({ type: 'project', project: { ...same } });
          return same;
        }
        if (same) throw new Error(`Project "${same.name}" already uses ${cmd.repoPath}: open it, or pick another folder.`);
        const before = [...this.removedProjects.values()].find((p) => real(p.repoPath) === folder);
        if (before) return this.returnProject(before, cmd.name.trim(), cmd.baseBranch.trim());
        const project: Project = {
          id: randomUUID(),
          name: cmd.name.trim(),
          repoPath: cmd.repoPath,
          baseBranch: cmd.baseBranch.trim(),
          setupCommand: null,
          copyFiles: [],
        };
        this.projects.set(project.id, project);
        this.store.putProject(project);
        this.emit({ type: 'project', project });
        // Its chats that left the map before are listed in it.
        for (const c of this.leftChats()) if (c.projectId === foundId(folder)) this.saveChat(Object.assign(c, { projectId: project.id }));
        return project;
      }
      case 'update_project': {
        const project = this.ownProject(cmd.projectId);
        if (!cmd.baseBranch.trim()) throw new Error('A project needs a base branch.');
        const badName = await branchNameProblem(cmd.baseBranch.trim());
        if (badName) throw new Error(badName);
        const copyFiles = cmd.copyFiles.map((f) => f.trim()).filter(Boolean);
        for (const f of copyFiles) {
          const problem = copyProblem(project.repoPath, f);
          if (problem) throw new Error(problem);
        }
        this.project(project.id); // throws when it was removed during the wait
        project.baseBranch = cmd.baseBranch.trim();
        project.setupCommand = cmd.setupCommand?.trim() || null;
        project.copyFiles = copyFiles;
        this.store.putProject(project);
        this.emit({ type: 'project', project: { ...project } });
        return project;
      }
      case 'list_repos':
        return findRepos({
          home: this.home,
          worktrees: this.worktreesDir,
          chats: [...this.accounts.values()].map((a) => async () => (await this.adapters[a.provider]?.listExisting(a)) ?? []),
          projects: [...this.projects.values(), ...this.removedProjects.values()].filter((p) => !p.found || p.removedAt),
        });
      case 'remove_project':
        await this.removeProject(this.project(cmd.projectId));
        return null;
      case 'list_branches': {
        if ('repoPath' in cmd.from) return listBranches(cmd.from.repoPath, null, cmd.remote);
        const project = this.project(cmd.from.projectId);
        return listBranches(project.repoPath, project.baseBranch, cmd.remote);
      }
      case 'create_task': {
        const project = this.ownProject(cmd.projectId);
        return { ...(await this.startTask(this.taskRecord(project, cmd.name, cmd.baseBranch ?? project.baseBranch, 'open', null, null))) };
      }
      case 'start_suggested_task': {
        const task = this.task(cmd.taskId);
        if (this.starting.has(task.id)) throw new Error(`Task "${task.name}" is already starting.`);
        if (task.status !== 'suggested') throw new Error(`Task "${task.name}" is not a suggestion waiting to start.`);
        // Marked before anything waits: a second Start, or a Dismiss, is refused while it starts.
        this.starting.add(task.id);
        try {
          // A failure leaves it suggested, with nothing made.
          const started = await this.startTask({ ...task, log: [...task.log] });
          const by = started.suggestedBy ? this.chats.get(started.suggestedBy) : undefined;
          if (by && !this.onlyAnswers(by)) {
            // The user's Start is the go-ahead: the chat that suggested it gets a turn now to staff it.
            this.wake(
              by,
              `The user started the task you suggested, "${started.name}" (task id ${started.id}, branch ${started.branch}). ` +
                'Open chats in it with open_chat and this taskId; set coder: true for the one chat that writes its code.',
            );
          }
          return { ...started };
        } finally {
          this.starting.delete(task.id);
        }
      }
      case 'dismiss_task': {
        const task = this.task(cmd.taskId);
        if (this.starting.has(task.id)) throw new Error(`Task "${task.name}" is starting; it cannot be dismissed now.`);
        if (task.status !== 'suggested') throw new Error(`Only a suggested task can be dismissed; "${task.name}" is ${task.status}.`);
        task.status = 'dismissed';
        this.taskLog(task, 'info', 'Dismissed by the user.');
        this.saveTask(task);
        if (task.suggestedBy && this.chats.has(task.suggestedBy)) {
          // The chat that suggested it reads this on its next turn, without being woken.
          this.newMessage({ from: 'app', to: task.suggestedBy, kind: 'note', text: `The user dismissed the task you suggested, "${task.name}".`, status: 'queued' });
        }
        return { ...task };
      }
      case 'finish_task': {
        const task = this.task(cmd.taskId);
        return this.finishTask(task, cmd);
      }
      case 'reopen_task':
        return this.reopenTask(this.task(cmd.taskId));
      case 'get_merge':
        return this.lookAtMerge(this.task(cmd.taskId));
      case 'get_merge_changes':
        return mergeChanges(this.branchOf(this.task(cmd.taskId)), cmd.at);
      case 'get_merge_diff':
        return mergeDiff(this.branchOf(this.task(cmd.taskId)), cmd.at, cmd.path);
      case 'merge_task':
        return this.mergeBranch(this.task(cmd.taskId), cmd.at);
      case 'push_task':
        return this.pushBranch(this.task(cmd.taskId), cmd.at);
      case 'cancel_merge':
        return this.cancelMerge(this.task(cmd.taskId));
      case 'ask_coder':
        return this.askCoder(this.task(cmd.taskId), cmd.job);
      case 'open_chat': {
        // An empty task id is not "shared": it would open the chat in the project's main checkout, outside every task.
        if (typeof cmd.taskId === 'string' && !cmd.taskId.trim()) throw new Error('The task id is empty: name a task, or none for a shared chat.');
        const project = this.ownProject(cmd.projectId);
        const account = this.accounts.get(cmd.accountId);
        if (!account) throw new Error(`No account ${cmd.accountId}`);
        this.assertAllowed(project.id, cmd.taskId, account);
        this.assertRunnable(account);
        const badName = nameProblem(cmd.name.trim());
        if (badName) throw new Error(badName);
        const task = cmd.taskId ? this.tasks.get(cmd.taskId) : null;
        if (cmd.taskId && (!task || task.projectId !== project.id)) throw new Error(`No task ${cmd.taskId} in this project`);
        if (task && task.status !== 'open') throw new Error(`Task "${task.name}" is ${task.status === 'suggested' ? 'not started yet' : task.status}: open chats in an open task.`);
        const closed = task && this.taskClosed(task);
        if (closed) throw new Error(closed);
        const parent = cmd.parentId ? this.chat(cmd.parentId) : null; // throws when it is not in the app
        if (parent && this.onlyAnswers(parent)) throw new Error(noManager(parent));
        if (cmd.coder) {
          if (!task) throw new Error('Only a chat in a task can answer for the code.');
          this.assertCanCode(task);
        }
        if (account.provider === 'local' && cmd.permissionMode === 'auto') {
          throw new Error(`${account.name} does not support Auto mode. Choose Accept edits or Ask first.`);
        }
        if (account.provider === 'gemini' && cmd.permissionMode === 'accept_edits') {
          throw new Error(`${account.name} does not support Accept edits. Choose Auto or Ask first.`);
        }
        const wantedModel = cmd.model?.trim() || null;
        const wantedEffort = account.provider === 'local' ? null : cmd.effort;
        const { model, effort } = this.resolveModelAndEffort(account, this.rulesFor(project.id, cmd.taskId), wantedModel, wantedEffort, false);
        const chat = this.createChat({
          name: cmd.name.trim(),
          accountId: cmd.accountId,
          projectId: project.id,
          taskId: cmd.taskId,
          parentId: cmd.parentId,
          isCoder: !!cmd.coder,
          model,
          effort,
          permissionMode: cmd.permissionMode,
          cwd: task?.worktreePath ?? project.repoPath,
          sessionId: null,
          card: { knows: '', sendMe: '', asksUserFirst: '' },
          openReason: null,
        });
        if (cmd.coder && task) {
          task.coderChatId = chat.id;
          this.saveTask(task);
        }
        // The chat exists from here on: a failing first message goes to its transcript, and the reply still
        // carries the chat, so a retry does not create a second one.
        try {
          if (!account.models.length) this.runtime(chat.id).pendingStart = { model: wantedModel, effort: wantedEffort, fromTool: false };
          this.ensureProcess(chat);
          if (cmd.firstMessage) await this.userSend(chat, cmd.firstMessage);
        } catch (err) {
          const text = `The first message could not be sent: ${err instanceof Error ? err.message : String(err)}`;
          this.transcript(chat.id, { type: 'error', text });
        }
        return chat;
      }
      case 'send': {
        const chat = this.chat(cmd.chatId);
        await this.userSend(chat, cmd.text, cmd.images);
        return null;
      }
      case 'answer_permission': {
        const r = this.runtime(cmd.chatId);
        const answered = () => this.log(`${this.who(cmd.chatId)}: request ${cmd.requestId.slice(-8)} was ${cmd.allow ? 'allowed' : 'denied'}`);
        if (r.pairs.has(cmd.requestId)) {
          answered();
          this.answerPair(r, cmd.requestId, cmd.allow);
          return null;
        }
        if (cmd.requestId.startsWith(PAIR)) throw new Error('That request is not open any more: nothing was sent.');
        if (!r.proc) throw new Error('That chat is not running.');
        r.proc.answerPermission(cmd.requestId, cmd.allow);
        this.transcript(cmd.chatId, { type: 'permission_closed', requestId: cmd.requestId, allow: cmd.allow });
        answered();
        r.permissionRequests.delete(cmd.requestId);
        const chat = this.chat(cmd.chatId);
        this.afterAnswer(chat, r); // another request may still wait for the user
        if (!cmd.allow && r.inTurn && this.accounts.get(chat.accountId)?.provider === 'local') {
          r.turnRefusals++;
          if (r.turnRefusals >= LOCAL_MAX_TURN_REFUSALS && !r.refusalStopped) {
            r.refusalStopped = true;
            this.transcript(chat.id, {
              type: 'note',
              text: `Stopped this turn after ${LOCAL_MAX_TURN_REFUSALS} refused requests.`,
            });
            void r.proc.interrupt().catch(() => {});
          }
        }
        return null;
      }
      case 'answer_question': {
        const text = cmd.answers ? Object.values(cmd.answers).join('; ') : 'Skipped.';
        this.answerUserQuestion(this.chat(cmd.chatId), this.runtime(cmd.chatId), cmd.requestId, cmd.answers, text);
        return null;
      }
      case 'restart_chat': {
        const chat = this.chat(cmd.chatId);
        const r = this.runtime(chat.id);
        const why = await this.moveEnds(chat);
        if (why) throw new Error(why);
        if (r.proc || r.starting) throw new Error(`"${chat.name}" is running.`);
        // The same guards as a message from the user: it would start the CLI just the same.
        if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
        const done = this.doneText(chat);
        if (done) throw new Error(done);
        this.assertAllowed(chat.projectId, chat.taskId, this.accountOf(chat));
        this.assertRunnable(this.accountOf(chat));
        if (!existsSync(chat.cwd)) throw new Error(`"${chat.name}" cannot start: its folder ${chat.cwd} is gone.`);
        // The user starts it on purpose: what other chats sent it meanwhile is its first turn, all of it in the order it was
        // sent. The user's own words that waited go in with it and start nothing by themselves.
        if (r.queue.some((d) => d.restored && d.from !== 'user')) {
          const last = r.queue.findLast((d) => !d.shell);
          if (last) last.restored = false;
        }
        this.ensureProcess(chat);
        return chat;
      }
      case 'rescan_accounts':
        return this.rescanAccounts();
      case 'probe_local_url': {
        const adapter = this.adapters.local;
        if (!adapter?.probeUrl) throw new Error('No local adapter is available.');
        return adapter.probeUrl(cmd.kind, cmd.baseUrl);
      }
      case 'add_account': {
        const added = await this.auth.addAccount(cmd);
        this.emitSetup();
        return added;
      }
      case 'sign_in_account':
        return this.auth.signIn(cmd.accountId, cmd.method);
      case 'cancel_account_auth':
        await this.auth.cancelAuth(cmd.accountId);
        return null;
      case 'sign_out_account':
        return this.auth.signOut(cmd.accountId, cmd.stopRunning);
      case 'remove_account':
        this.auth.removeAccount(cmd.accountId);
        this.emitSetup();
        return null;
      case 'restore_account': {
        const restored = await this.auth.restoreAccount(cmd.accountId);
        this.emitSetup();
        return restored;
      }
      case 'open_auth_screen':
        if (from) this.auth.screens.open(cmd.accountId, from);
        return null;
      case 'close_auth_screen':
        if (from) this.auth.screens.close(cmd.accountId, from);
        return null;
      case 'type_auth_screen':
        this.auth.screens.type(cmd.accountId, cmd.data);
        return null;
      case 'resize_auth_screen':
        this.auth.screens.resize(cmd.accountId, cmd.cols, cmd.rows);
        return null;
      case 'stop_chat': {
        const chat = this.chat(cmd.chatId);
        if (chat.openElsewhere) throw new Error(`"${chat.name}" is open elsewhere: stop it there.`);
        await this.stopChat(chat);
        return null;
      }
      case 'run_shell':
        this.runCommand(this.chat(cmd.chatId), cmd.command);
        return null;
      case 'stop_shell':
        await this.endShells((id) => id === cmd.chatId, 'You ended it');
        return null;
      case 'remove_chat': {
        const left = this.leftChats().find((c) => c.id === cmd.chatId);
        if (left) {
          left.removedAt = this.iso();
          this.saveChat(left);
        } else await this.removeChat(this.chat(cmd.chatId));
        return null;
      }
      case 'stop_task': {
        this.task(cmd.taskId); // throws when it is not in the app
        await Promise.all([...this.chats.values()].filter((c) => c.taskId === cmd.taskId && !c.openElsewhere && !c.found).map((c) => this.stopChat(c)));
        return null;
      }
      case 'close_need': {
        const chat = this.chat(cmd.chatId);
        chat.needs = chat.needs?.filter((n) => n.id !== cmd.needId);
        this.saveChat(chat);
        return null;
      }
      case 'set_model':
      case 'set_effort':
      case 'set_permission_mode': {
        const chat = this.chat(cmd.chatId);
        await this.changeSetting(chat, cmd);
        return chat;
      }
      case 'move_chat_account': {
        const chat = this.chat(cmd.chatId);
        const account = this.accounts.get(cmd.accountId);
        if (!account) throw new Error(`No account ${cmd.accountId}`);
        return this.moveChatAccount(chat, account, { why: 'user' });
      }
      case 'start_fresh_chat': {
        const chat = this.chat(cmd.chatId);
        return this.startFreshChat(chat);
      }
      case 'hand_over_master':
        this.store.atomic(() => this.handOverMaster(this.chat(cmd.fromChatId), this.chat(cmd.toChatId)));
        return null;
      case 'mark_read': {
        const chat = this.chat(cmd.chatId);
        chat.unread = false;
        if (chat.state === 'finished_unread') chat.state = 'idle';
        this.saveChat(chat);
        return null;
      }
      case 'rename_account': {
        const account = this.accounts.get(cmd.accountId);
        if (!account) throw new Error(`No account ${cmd.accountId}`);
        const name = cmd.name.trim();
        if (!name || name.length > 60) throw new Error('An account needs a name of 1 to 60 characters.');
        const badName = nameProblem(name);
        if (badName) throw new Error(badName);
        // Chats name an account in open_chat: two with one name could not be told apart.
        const clash = [...this.accounts.values()].find((a) => a.id !== account.id && nameKey(a.name) === nameKey(name));
        if (clash) throw new Error(`Another account is already called "${clash.name}".`);
        if (!LOOK_COLORS.includes(cmd.look.color) || !LOOK_ICONS.includes(cmd.look.icon)) throw new Error('Unknown colour or icon.');
        if (account.provider === 'gemini' && isSecondaryGemini(account, this.home) && typeof cmd.shareSettings === 'boolean') {
          if (cmd.shareSettings !== (account.shareSettings === true)) {
            setSecondaryGeminiSharing(account, this.home, cmd.shareSettings);
          }
          const audit = inspectSecondaryGemini(account, this.home);
          account.shareSettings = audit.shareSettings;
          account.securityWarning = audit.warning;
        }
        let nextLocal: LocalAccountConfig | undefined = account.local ?? undefined;
        let localUrlChanged = false;
        let localContextChanged = false;
        let localConcurrencyChanged = false;
        if (account.provider === 'local' && cmd.local) {
          nextLocal = normalizeLocalConfig(cmd.local);
          localUrlChanged = nextLocal.baseUrl !== account.local?.baseUrl || nextLocal.kind !== account.local?.kind;
          localContextChanged = nextLocal.contextWindow !== account.local?.contextWindow;
          localConcurrencyChanged = nextLocal.maxConcurrent !== account.local?.maxConcurrent;
        }
        this.saveAccount({
          name,
          provider: account.provider,
          configDir: account.configDir,
          look: { color: cmd.look.color, icon: cmd.look.icon },
          ...(nextLocal ? { local: nextLocal } : {}),
        });
        account.name = name;
        account.look = { color: cmd.look.color, icon: cmd.look.icon };
        if (nextLocal) account.local = nextLocal;
        this.store.putAccount(accountKey(account), { ...account, auth: null });
        this.emit({ type: 'account', account });
        if (localUrlChanged) void this.probeAccount(account);
        if (localUrlChanged || localContextChanged) {
          for (const c of this.chats.values()) {
            if (c.accountId !== account.id) continue;
            if (localContextChanged && nextLocal) {
              c.contextWindow = nextLocal.contextWindow;
              this.saveChat(c);
            }
            const cr = this.runtimes.get(c.id);
            if (!cr) continue;
            if (cr.starting) {
              const inFlight = cr.startPromise;
              cr.startGen++;
              cr.starting = false;
              cr.startPromise = null;
              this.letGo(c, cr);
              if (inFlight) cr.killed = Promise.all([cr.killed, inFlight.then((p) => p && this.end(c.id, p))]);
              if (c.state !== 'stopped' && !this.closing) this.ensureProcess(c);
            } else if (cr.proc) {
              cr.restart = true;
              this.restartIfFree(c, cr);
            }
          }
        }
        if (localConcurrencyChanged) {
          this.syncLocalLoad(account.id);
          this.drainLocalQueue(account.id);
        }
        return account;
      }
      case 'get_transcript':
        this.chat(cmd.chatId);
        return this.store.transcriptAfter(cmd.chatId, cmd.afterSeq);
      case 'get_trail':
        return readTrail(this.store, (id) => this.chats.get(id) ?? this.removed.get(id), cmd.of, cmd.rows, cmd.whole);
      case 'get_image':
        if (!this.images) throw new Error('This engine keeps no images.');
        return this.images.read(cmd.imageId);
      case 'get_messages':
        return this.store.messagesBefore(cmd.beforeId, Math.max(1, Math.min(cmd.limit, 1000)));
      case 'set_rules': {
        const key = scopeKey(cmd.rules.scope);
        const prev = this.rules.get(key);
        let handover = cmd.rules.handover ?? null;
        // Preserve removed account IDs in handover.accounts when the window saves Rules while those accounts are hidden,
        // unless the user switched handover off or explicitly excluded them via allowedAccounts/allowedProviders.
        if (prev?.handover && prev.handover.mode !== 'off' && handover && handover.mode !== 'off') {
          const merged = [...handover.accounts];
          for (let i = 0; i < prev.handover.accounts.length; i++) {
            const id = prev.handover.accounts[i]!;
            if (merged.includes(id)) continue;
            const rem = this.removedAccounts.get(id);
            if (!rem) continue;
            if (cmd.rules.allowedAccounts && !cmd.rules.allowedAccounts.includes(rem.id)) continue;
            if (cmd.rules.allowedProviders && !cmd.rules.allowedProviders.includes(rem.provider)) continue;
            const nextActive = prev.handover.accounts.slice(i + 1).find((later) => merged.includes(later));
            const at = nextActive ? merged.indexOf(nextActive) : merged.length;
            merged.splice(at, 0, id);
          }
          handover = { ...handover, accounts: merged };
        }
        const rules = {
          ...cmd.rules,
          mayPublish: cmd.rules.mayPublish ?? null,
          localFirst: typeof cmd.rules.localFirst === 'boolean' ? cmd.rules.localFirst : null,
          handover,
        };
        if (rules.scope.level === 'project' && this.removedProjects.has(rules.scope.projectId)) this.project(rules.scope.projectId); // throws
        if (rules.scope.level === 'task' && this.removedTasks.has(rules.scope.taskId)) this.task(rules.scope.taskId); // throws
        const effortFor = (c: Chat) => this.rulesFor(c.projectId, c.taskId).defaults.effort;
        const { scope } = rules;
        const inScope = (c: Chat) => scope.level === 'app' || (scope.level === 'project' ? c.projectId === scope.projectId : c.taskId === scope.taskId);
        const before = [...this.chats.values()].filter(inScope).map((chat) => ({ chat, most: effortFor(chat) }));
        this.rules.set(key, rules);
        this.store.putRules(rules);
        this.emit({ type: 'rules', rules });
        for (const { chat, most: was } of before) {
          const most = effortFor(chat);
          if (most && !(was && isAbove(most, was))) this.lowerEffort(chat, most); // a higher default changes no open chat
          this.moveIfHeld(chat);
        }
        return rules;
      }
      case 'list_existing_chats': {
        return this.listExistingChats(cmd.accountId);
      }
      case 'continue_chat': {
        const account = this.accounts.get(cmd.accountId);
        if (!account) throw new Error(`No account ${cmd.accountId}`);
        const project = this.ownProject(cmd.projectId);
        const task = this.openTaskForImport(cmd.taskId);
        this.assertAllowed(project.id, cmd.taskId, account);
        this.assertRunnable(account);
        const out = this.outWithProject(account.id, cmd.sessionId);
        if (out) throw new Error(`That chat is in project "${out.name}", which was removed from the app: add its repository again to bring the chat back.`);
        const holder = this.importHolder(account.id, cmd.sessionId);
        if (holder) throw new Error(`That chat is already in the app: "${holder.name}".`);
        const listed = await this.listExistingChats(cmd.accountId);
        return this.importOneChat(project, task, { accountId: cmd.accountId, sessionId: cmd.sessionId }, listed);
      }
      case 'take_over_chat':
        return this.takeOver(cmd.chatId, !!cmd.copy);
      case 'ignore_called':
        this.called.ignore(this.chat(cmd.chatId), cmd.sessionId);
        return null;
      case 'import_chats': {
        const project = this.ownProject(cmd.projectId);
        const task = this.openTaskForImport(cmd.taskId);
        const runnableAccounts = [...new Set(cmd.items.map((i) => i.accountId))].filter((id) => {
          const a = this.accounts.get(id);
          if (!a || !this.adapters[a.provider]) return false;
          try {
            this.assertAllowed(project.id, cmd.taskId, a);
            this.assertRunnable(a);
            return true;
          } catch {
            return false;
          }
        });
        const perAccount = await Promise.all(
          runnableAccounts.map(async (accountId) => {
            try {
              return await this.listExistingChats(accountId);
            } catch {
              return [] as ExistingChat[];
            }
          }),
        );
        const listed = perAccount.flat();
        const imported: Chat[] = [];
        const failed: ImportChatFailure[] = [];
        for (const item of cmd.items) {
          const match = listed.find((e) => e.accountId === item.accountId && e.sessionId === item.sessionId);
          try {
            imported.push(await this.importOneChat(project, task, item, listed));
          } catch (err) {
            failed.push({
              accountId: item.accountId,
              sessionId: item.sessionId,
              title: item.name?.trim() || match?.title || item.sessionId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        return { imported, failed } satisfies ImportChatsResult;
      }
      case 'plan_sharing':
        return this.planSharingTargets(cmd.targets, cmd.chatsCrossAccount);
      case 'apply_sharing':
        return this.applySharingTargets(cmd.plans, cmd.chatsCrossAccount, cmd.completeSetup);
      case 'mark_setup_opened': {
        if (!this.setupOpenedAt) {
          this.setupOpenedAt = this.iso();
          this.store.putSetting('setupOpenedAt', this.setupOpenedAt);
        }
        const setup = this.setupState();
        this.emit({ type: 'setup', setup });
        return setup;
      }
      case 'complete_setup': {
        const nowIso = this.iso();
        this.setupCompletedAt = nowIso;
        this.setupOpenedAt ??= nowIso;
        this.store.putSetting('setupCompletedAt', nowIso);
        this.store.putSetting('setupOpenedAt', this.setupOpenedAt);
        const setup = this.setupState();
        this.emit({ type: 'setup', setup });
        return setup;
      }
      case 'set_chats_cross_account': {
        const wasOn = this.chatsCrossAccount;
        this.chatsCrossAccount = cmd.on;
        this.store.putSetting('chatsCrossAccount', cmd.on ? 'true' : 'false');
        if (wasOn && !cmd.on) {
          this.closeWalledAsks('Chats talking across accounts was turned off.');
        }
        const setup = this.setupState();
        this.emit({ type: 'setup', setup });
        return setup;
      }
      default: {
        const type = String((cmd as { type?: unknown }).type ?? '');
        throw new Error(`Unknown command "${type}".`);
      }
    }
  }

  private openTaskForImport(taskId: Id | null): Task | null {
    if (!taskId) return null;
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'open') throw new Error(`Continue chats in an open task.`);
    const closed = this.taskClosed(task);
    if (closed) throw new Error(closed);
    return task;
  }

  private async listExistingChats(accountId?: Id): Promise<ExistingChat[]> {
    let raw: ExistingChat[];
    if (accountId !== undefined) {
      const account = this.accounts.get(accountId);
      if (!account) throw new Error(`No account ${accountId}`);
      const adapter = this.adapters[account.provider];
      if (!adapter) throw new Error(`No ${account.provider} adapter is available.`);
      raw = await adapter.listExisting(account);
    } else {
      const accounts = [...this.accounts.values()].filter((a) => a.installed !== false && this.adapters[a.provider]);
      const lists = await Promise.all(
        accounts.map(async (account) => {
          try {
            return await this.adapters[account.provider]!.listExisting(account);
          } catch (err) {
            this.log(`listing existing chats for ${account.name} failed: ${appError(err)}`);
            return [] as ExistingChat[];
          }
        }),
      );
      raw = lists.flat();
    }
    return annotateExistingChats(raw, {
      projects: [...this.projects.values()].filter((p) => !p.found),
      openTasks: [...this.tasks.values()].filter((t) => t.status === 'open'),
      home: this.home,
      providerOf: (id) => this.accounts.get(id)?.provider,
      inAppChat: (aid, sid) => this.importHolder(aid, sid)?.name ?? null,
      removedProject: (aid, sid) => this.outWithProject(aid, sid)?.name ?? null,
      removedChat: (aid, sid) => this.removedChat(aid, sid)?.name ?? null,
    });
  }

  // stays: it keeps its folder, also in a task; else one from another folder goes on in the task's worktree as a copy.
  private async importOneChat(project: Project, task: Task | null, item: ImportChatItem, listed: ExistingChat[], stays = false): Promise<Chat> {
    const account = this.accounts.get(item.accountId);
    if (!account) throw new Error(`No account ${item.accountId}`);
    const adapter = this.adapters[account.provider];
    if (!adapter) throw new Error(`No ${account.provider} adapter is available.`);
    const taskId = task?.id ?? null;
    this.assertAllowed(project.id, taskId, account);
    this.assertRunnable(account);
    const out = this.outWithProject(account.id, item.sessionId);
    if (out) throw new Error(`That chat is in project "${out.name}", which was removed from the app: add its repository again to bring the chat back.`);
    const holder = this.importHolder(account.id, item.sessionId);
    if (holder) throw new Error(`That chat is already in the app: "${holder.name}".`);
    if (item.coder) {
      if (!task) throw new Error('Only a chat inside a task can answer for the code.');
      if (task.coderChatId) throw new Error(`Task "${task.name}" already has a coder.`);
    }
    const existing = listed.find((e) => e.accountId === account.id && e.sessionId === item.sessionId);
    if (!existing) throw new Error(`No chat ${item.sessionId} on ${account.name}`);

    const targetCwd = (stays ? null : task?.worktreePath) ?? existing.cwd;
    if (!existsSync(targetCwd)) throw new Error(`Folder no longer exists: ${targetCwd}`);

    const transcript = (await adapter.readTranscript?.(account, existing.sessionId, existing.cwd).catch(() => null)) ?? null;
    this.project(project.id); // throws when it was removed during the wait
    if (taskId) this.openTaskForImport(taskId);
    const freshAccount = this.accounts.get(account.id);
    if (!freshAccount) throw new Error(`No account ${account.id}`);
    this.assertAllowed(project.id, taskId, freshAccount);
    this.assertRunnable(freshAccount);
    // Again after the wait: a second import of the same session may have made its chat meanwhile.
    const taken = this.importHolder(account.id, item.sessionId);
    if (taken) throw new Error(`That chat is already in the app: "${taken.name}".`);
    if (item.coder && task?.coderChatId) throw new Error(`Task "${task.name}" already has a coder.`);

    const target = prepareImportTarget(account, existing, stays ? null : task, !!item.forkOpen, this.home);
    const resolved = resolveImportedModel(account, existing.model ?? transcript?.model ?? null);

    let created: Chat | null = null;
    let restoredBack: { chat: Chat; prev: Chat } | null = null;
    let coderChanged = false;
    try {
      const back = this.removedChat(account.id, item.sessionId) ?? this.foundChat(account.id, item.sessionId);
      const rawName = item.name?.trim() || back?.name || existing.name || `Chat ${short(existing.sessionId)}`;
      const name = this.freeName(project.id, rawName, back);

      const historyPath = target.needsBrief ? this.historyFileOf(account, existing.sessionId, existing.cwd) : null;

      if (back) {
        const lastAt = transcript?.entries.length ? this.lastTranscriptAt(back.id) : null;
        const held = loadFollowCursor(this.store, back.id);
        const fresh = filterFreshImportEntries(transcript?.entries ?? [], lastAt, held, transcript?.cursor);
        // The app may have followed a found chat past what was read just now.
        const read = transcript?.cursor ?? null;
        const same = held && !held.own && read && held.file === read.file ? held : null;
        const cursor = back.found && same && same.offset > read!.offset ? same : read && { ...read, ...(same?.agents ? { agents: same.agents } : {}) };
        const card = item.knows?.trim() ? { ...back.card, knows: item.knows.trim() } : back.card;
        const willCode = !!(item.coder && task && !task.coderChatId);
        // Build the brief before mutating chat/task state so any failure leaves nothing half-applied.
        const brief = target.needsBrief
          ? buildImportBrief({
              chat: { ...back, name, projectId: project.id, taskId, cwd: target.cwd, isCoder: willCode, card },
              account,
              project,
              task,
              existing,
              transcript: [
                ...this.store.lastTranscriptEvents(back.id, 120),
                ...fresh.map((e, i) => ({ chatId: back.id, seq: i + 1, at: e.at, item: e.item })),
              ],
              historyPath,
            })
          : null;

        const prev = { ...back, card: { ...back.card } };
        // One that goes on where it showed stays under the chat that started it.
        const parentId = stays && this.chats.has(back.parentId ?? '') ? back.parentId : null;
        const chat = this.bringBack(back, { name, projectId: project.id, taskId, parentId, cwd: target.cwd, openElsewhere: target.openElsewhere });
        restoredBack = { chat, prev };
        if (target.isCopy) {
          chat.sessionId = null;
          chat.importedFrom = { accountId: account.id, sessionId: existing.sessionId };
        }
        chat.card = card;
        if (prev.found) Object.assign(chat, { model: resolved.model, effort: resolved.effort });
        if (willCode && task) {
          chat.isCoder = true;
          task.coderChatId = chat.id;
          coderChanged = true;
          this.saveTask(task);
        }
        this.saveChat(chat);
        this.store.atomic(() => {
          for (const e of fresh) this.transcriptAt(chat.id, e.at, e.item);
          const last = this.store.lastSeq(chat.id);
          if (prev.found || fresh.length || chat.openElsewhere) ranOutside(chat, prev.found ? 1 : last - fresh.length + 1, chat.openElsewhere ? null : last);
          this.saveChat(chat);
          if (target.fork) this.store.putHandoff(chat.id, { fork: target.fork });
          else if (brief) this.store.putHandoff(chat.id, { brief });
          else this.store.dropHandoff(chat.id);
          this.keepCost(existing.sessionId, transcript);
          if (!target.isCopy && cursor) saveFollowCursor(this.store, chat.id, cursor);
          if (prev.found && resolved.note) this.transcript(chat.id, { type: 'note', text: resolved.note });
          if (target.note) this.transcript(chat.id, { type: 'note', text: target.note });
        });
        if (chat.openElsewhere) this.outside.watch(chat, { cursor });
        this.called.added(chat, transcript?.entries ?? []);
        this.peers.seen(chat, transcript?.entries ?? []);
        this.tidyFound();
        return chat;
      }

      const isCoder = !!(item.coder && task && !task.coderChatId);
      const card = defaultImportedCard(existing, transcript, item.knows);
      // Build the brief before creating the chat so any failure leaves no chat or staged file behind.
      const brief = target.needsBrief
        ? buildImportBrief({
            chat: {
              id: '',
              name,
              accountId: account.id,
              projectId: project.id,
              taskId,
              parentId: null,
              isCoder,
              model: resolved.model,
              effort: resolved.effort,
              permissionMode: 'auto',
              cwd: target.cwd,
              sessionId: target.sessionId,
              state: 'idle',
              waitingFor: null,
              step: null,
              quietSince: null,
              card,
              contextTokens: null,
              contextWindow: null,
              lastTurnAt: null,
              warmUntil: null,
              openElsewhere: target.openElsewhere,
              limitResetsAt: null,
              unread: false,
              openReason: null,
              commands: [],
              imageInput: null,
              createdAt: this.iso(),
              removedAt: null,
            },
            account,
            project,
            task,
            existing,
            transcript: (transcript?.entries ?? []).slice(-120).map((e, i) => ({ chatId: '', seq: i + 1, at: e.at, item: e.item })),
            historyPath,
          })
        : null;

      const chat = this.createChat({
        name,
        accountId: account.id,
        projectId: project.id,
        taskId,
        parentId: null,
        isCoder,
        model: resolved.model,
        effort: resolved.effort,
        // The user's rule: no extra permission prompts. ExistingChat does not carry the session's mode, so 'auto'.
        permissionMode: 'auto',
        cwd: target.cwd,
        sessionId: target.sessionId,
        card,
        openReason: null,
        openElsewhere: target.openElsewhere,
      });
      created = chat;
      if (target.isCopy) {
        chat.importedFrom = { accountId: account.id, sessionId: existing.sessionId };
        this.saveChat(chat);
      }
      if (isCoder && task) {
        task.coderChatId = chat.id;
        coderChanged = true;
        this.saveTask(task);
      }
      if (!brief) {
        chat.contextTokens = transcript?.contextTokens ?? null;
        this.windowFromOthers(chat);
        this.saveChat(chat);
      }
      this.store.atomic(() => {
        this.keepLines(chat, existing.sessionId, transcript, (at, item) => this.transcriptAt(chat.id, at, item));
        if (resolved.note) this.transcript(chat.id, { type: 'note', text: resolved.note });
        if (target.fork) this.store.putHandoff(chat.id, { fork: target.fork });
        else if (brief) this.store.putHandoff(chat.id, { brief });
        if (target.note) this.transcript(chat.id, { type: 'note', text: target.note });
      });
      if (chat.openElsewhere) this.outside.watch(chat, { cursor: transcript?.cursor ?? null });
      this.called.added(chat, transcript?.entries ?? []);
      this.peers.seen(chat, transcript?.entries ?? []);
      if (chat.sessionId) void this.pastMessages(chat);
      return chat;
    } catch (err) {
      // Undo both the chat and any staged copy so a failed transcript/handoff write never leaves a broken chat behind.
      if (created) {
        this.chats.delete(created.id);
        this.runtimes.delete(created.id);
        created.sessionId = null;
        created.importedFrom = null;
        created.removedAt = this.iso();
        this.removed.set(created.id, created);
        try {
          this.store.dropHandoff(created.id);
          this.saveChat(created);
        } catch {
          // best effort cleanup
        }
      }
      if (restoredBack) {
        this.chats.delete(restoredBack.chat.id);
        Object.assign(restoredBack.chat, restoredBack.prev);
        const shown = restoredBack.prev.found && !restoredBack.prev.leftAt && !restoredBack.prev.removedAt;
        (shown ? this.chats : this.removed).set(restoredBack.chat.id, restoredBack.chat);
        if (shown) this.outside.watch(restoredBack.chat, { catchUp: true });
        try {
          this.store.dropHandoff(restoredBack.chat.id);
          this.saveChat(restoredBack.chat);
        } catch {
          // best effort cleanup
        }
      }
      if (coderChanged && task) {
        task.coderChatId = null;
        try {
          this.saveTask(task);
        } catch {
          // best effort cleanup
        }
      }
      if (target.fork) removeStagedFork(target.fork.stagedPath, target.fork.sourcePath);
      throw err;
    }
  }
}
