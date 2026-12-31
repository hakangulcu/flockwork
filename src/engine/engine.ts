// The engine core: keeps all state, runs the chats through the adapters, carries messages between chats
// and enforces the app's rules. The window talks to it through handleCommand(); the chats through the tool* methods.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  DEFAULT_LOCAL_CONTEXT_WINDOW,
  LOCAL_CONTEXT_BLOCK_PCT,
  LOCAL_CONTEXT_WARN_PCT,
  LOCAL_MAX_TURN_REFUSALS,
  contextPct,
  permissionLabel,
  permissionRank,
} from '../shared/local.js';
import {
  PROTOCOL_VERSION,
  GIVE_WORK,
  GO_ON,
  OUTSIDE_WORK,
  CHAT_TOOLS,
  MORE_AGENTS,
  RING_GO_ON,
  RING_MESSAGES,
  AGENTS_ASK,
  NIGHT_TASKS,
  OWN_REQUESTS,
  USER_LINE,
  accountProblem,
  usedAccount,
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
  type FinishBlocker,
  type FinishResult,
  type ImportChatFailure,
  type ImportChatItem,
  type ImportChatsResult,
  type IsoTime,
  type LocalAccountConfig,
  type MergeCommits, MergeLook, MergeState,
  type PullNews,
  type PullOpened,
  type PullPlan,
  type PullRequest,
  type PullState,
  type HeardTell,
  type HeardTold,
  type Id,
  type ImageRef,
  type LimitWindow,
  type LiveText,
  type Meanwhile,
  type Message,
  type MessagePart,
  type ModelLimit,
  type PermissionMode,
  type Project,
  type Provider,
  type RemovedAccount,
  type RequestAbout,
  type RuleSet,
  type SetupState,
  type SlashCommand,
  type SharingPlan,
  type SharingPlanTarget,
  type Task,
  type TaskLogEntry,
  type Trail,
  type TrailOf,
  type UserNeed,
  type UserQuestion,
  type TranscriptEvent,
  type TranscriptItem,
  type WindowCommand,
  type WindowCommandBody,
  type Effort,
  type OutsideText,
} from '../shared/protocol.js';
import { correction } from '../shared/correction.js';
import { AgentTree } from './agents.js';
import { EndedAgents } from './ended-agents.js';
import { LastCommand } from './last-command.js';
import { Stricter } from './stricter.js';
import { agentsAtWork, describeTool, span } from '../shared/describe.js';
import { heldFor } from '../shared/held.js';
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
  type RequestCall,
} from './adapters/types.js';
import type { FolderTrust } from './adapters/folder-question.js';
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
import { geminiFilesSign } from './adapters/gemini-presence.js';
import { EFFORTS, hasAllOf, isPidAlive, killTree, nearest, processStart, realPath, slashName, type Process } from './adapters/common.js';
import { startedBy } from './adapters/own-group.js';
import { appError, factsIn, isAuthError } from '../shared/clean.js';
import { usedUp, wants } from '../shared/says.js';
import { FROM_OUTSIDE, buildHandoverBrief, claudeModelKey, mapModelAndEffort, modelLimitLabel, pickHandoverAccount } from './handover.js';
import { briefRecords, hasReply, hidden, readCode, sentUnread, type CodeFacts } from './handover-facts.js';
import { AtLimit, type Refusal } from './limits.js';
import { LimitReadings, type LIMITS_POLL } from './limit-readings.js';
import { paceLine, paceNews } from './pace.js';
import { Tally } from './tally.js';
import { isNumber, isText, listOf, mapOf, saved } from './saved.js';
import { Held } from './held.js';
import { ImageStore, inspectImage } from './images.js';
import { Screens, type Viewer } from './screens.js';
import { TerminalCopies } from './terminal-copies.js';
import { Sleep } from './sleep.js';
import { accountKey, accountOfKey, assertAccountFolder, normalizeLocalConfig, normalizedAccountKey, parseHiddenAccounts, parseRemovedAccounts, pickNewAccountLook, sameAccount, unusableAccountFolders, type AccountEntry } from './accounts.js';
import { AccountAuth } from './account-auth.js';
import { claudeAccountSlug, geminiAccountSlug, slug } from '../shared/slug.js';
import { cutTo, fold, named } from '../shared/text.js';
import {
  APP_VERSION,
  accountGroupOf,
  accountsCanMove,
  accountsCanTalk,
  applySharing,
  emptyConsentStore,
  inspectAccountSharing,
  consentOf,
  filesAcrossWall,
  parseSharingConsent,
  planSharing,
  recordAccountConsent,
  recoverPendingSharing,
  serializeSharingConsent,
  sharingBlocked,
  wallsByAccount,
  type AccountConsentRecord,
  type AccountFiles,
  type PlanSharingAccount,
  type SharingConsentStore,
} from './sharing.js';
import { accountsBehind, type Side } from './walls.js';
import { GROK_OFF, GrokGate } from './grok-gate.js';
import { codexFile, codexHome } from './adapters/codex-log.js';
import { CODEX_OFF, CodexGate } from './codex-gate.js';
import { accountRefusal, emptyRuleSet, mergeRules, type MergedRules } from './rules.js';
import { POLICY_FILE, Policy, allowedMode, allowedModel, policyModel } from './policy.js';
import { AGENTS_CLOSED, AGENTS_LATER, Loops, NO_MORE_AGENTS, Swarm, nth, shortName } from './brakes.js';
import { Night } from './night.js';
import { inOrder, nameKey, nameProblem, plainName, quoteMarkers } from './letters.js';
import { ONLY_ANSWERS, ORDER_DROPPED, asMaterial, managerAbove, noManager, ringTops } from './ranks.js';
import { APP_QUIT, ENDED_HERE, INTERRUPTED_HERE, OTHER_SESSION, interruptedBy, type TurnCut } from '../shared/cuts.js';
import { OutsideReading, forCli, inFront, inHeader, known, mayGiveWork, ofCommand, passedOn, sinceTheUser, waitsForStart, withoutWait } from './provenance.js';
import { onlyAnswers } from '../shared/ranks.js';
import { fileIn } from '../shared/request.js';
import { leadOf } from '../shared/lead.js';
import { Beginnings } from '../shared/about.js';
import { NEWEST_MESSAGES } from '../shared/messages.js';
import { resultLine } from '../shared/result.js';
import { nameInShell, nameOfRun } from './run-name.js';
import { NOTE_BEGINS, NOTES_END } from '../shared/own-words.js';
import { Belongs, leadIn } from './belongs.js';
import { byOther, SortChats } from './sort.js';
import { arrange, comeBack, leaveMap, makeGroup, removeGroup, renameGroup, tidy, type ItsChats } from '../shared/arranged.js';
import { pastKey, scopeKey, type BriefSource, type ChatHandoff, type ChatPid, type ForkHandoff, type Store } from './store.js';
import { buildInstructions, ruleLines, rulesNote } from './instructions.js';
import { aboutRequest, EVENTS_READ } from './request-about.js';
import { defaultBranch, findRepos, gitPlace, inTempFolder, listBranches } from './repos.js';
import { annotateExistingChats, buildImportBrief, contextWindowOf, defaultChatName, defaultImportedCard, fromFirstWords, modelKey, prepareImportTarget, resolveImportedModel, withAbout } from './import.js';
import { CalledChats } from './called.js';
import { isRunAsk, probably, StartedChats } from './started.js';
import { readPart } from './history.js';
import { TaskChecksWatch } from './task-checks.js';
import { firstRest, inside as liesIn, readTrail, timesIn } from './trail.js';
import { RAN_OUTSIDE, recordEnds, TITLED, writeRecord } from './record.js';
import { ChatFinder, CLOSED_STAYS_MS } from './finder.js';
import { ClaudeApp } from './claude-app.js';
import { ClosedChats } from './closed.js';
import { readDay } from './day.js';
import { Links } from './links.js';
import { ChatSearcher } from './search.js';
import { processTable, type ProcessTable } from './process-table.js';
import { clock } from './times.js';
import { LostEnds } from './lost-ends.js';
import { PeerMessages } from './peers.js';
import { allUnpacked } from './packed.js';
import { OutsideFollower, ranOutside, filterFreshImportEntries, loadFollowCursor, saveFollowCursor } from './outside.js';
import { OnlyChatsBelow } from './only-chats-below.js';
import { Opener, isLinked, type Programs } from './open-in.js';
import { ShellOutput, runShell, shellLetter, type ShellRun } from './shell.js';
import { abortMerge, mergeChanges, mergeDiff, mergeState, mergeTask, mergedWork, mergedWorks, holds, commitWords, onGitHub, ownHead, pushTask, pushedLink, seeRemote, unsureSubmodules, type TaskBranch, type Work } from './merge.js';
import { chatsUseGit, type ChatsGit } from './git-config.js';
import { Gh, Pulls, firstWords, isSeen, pullPage, wordsProblem, type GhOptions, type Pushed, type Seen } from './github.js';
import { wordsKey } from '../shared/pull-words.js';
import { OF_GITHUB, PullAnswers, given, type Answer } from './pull-said.js';
import { toldBefore, WhoHeardIt } from './heard.js';
import { lookedOf, lookersOf, stillRuns, type LookSource } from './lookers.js';
import { SameWorkWatch } from './overlap.js';
import { AgentJobs } from './jobs.js';
import { Watching } from './watching.js';
import { Both, CLOSED, CLOSED_THERE, OF_BOTH, type Around } from './both.js';
import { Mixes } from './mix.js';
import { MeanwhileWatch } from './meanwhile.js';
import { UnheardLook } from './unheard.js';
import { type Asked, BranchLooks } from './unheard-branches.js';
import { readChange } from './unheard-change.js';
import { wholeCalls } from './adapters/claude-whole.js';
import { cliAsks, folderTrust, leftLog, reaches, sawFolder, tooWide, trustNow, trustText, trusts } from './trust.js';
import { Unreadable } from './unreadable.js';
import { workGiven } from './given.js';
import { Words } from './words.js';
import {
  baseBranchProblem,
  branchNameProblem,
  canReopen,
  closeToOthers,
  copyIntoWorktree,
  copyProblem,
  findCode,
  finishWorktree,
  gitWorksOnlyWhere,
  inside,
  listWorktrees,
  makeWorktree,
  mixesIn,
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
const OF_MIX = 'mix:'; // in front of the project's id, where the store keeps whose process one is
const OF_SETUP = 'setup:'; // and of the task's, for its setup command
// The number (inode) of a file. 0: there is none. Null: the app may not look there.
const fileNumber = (file: string): number | null => {
  try {
    return statSync(file, { throwIfNoEntry: false })?.ino ?? 0;
  } catch {
    return null;
  }
};
const PID_KEPT_MS = 10_000; // the number of a process is kept within this after its start, also on a busy Mac
const OWN_REASON = 'own-reason:'; // in front of a task's id: why the chat suggested it, without what the app said before that
const JOBS = 3; // how many of a chat's last jobs other chats see
const JOB_CHARS = 100;
const cut = (line: string) => (line.length > JOB_CHARS ? `${cutTo(line, JOB_CHARS - 1).trimEnd()}…` : line);
const NUDGE_CHATS = 4; // how many chats a nudge names at most
const NUDGE_WAITING = 3; // one with so many messages waiting is not named
const LIST_BYTES = 8_000; // list_chats stays below it, unless it is asked for all
const COLD_AND_LARGE = 80_000; // tokens that a cold chat reads again
// Words that nearly every job has. Among few chats one of them would be as rare as the subject itself.
const COMMON = new Set(
  ('about after also answer before chat command commands does each error errors every file files find folder found from have into just line list look make message messages more ' +
    'need only output project read report result results return running search short should task tell text than that them then there these they this user using what when where which will with work write your ' +
    // Short ones, which a job may write in capitals to stress them.
    'all and any are but can do for has how if in is it its may no not now of off on one or our out run so the to use was who why yes you').split(' '),
);
const words = (text: string) => new Set((fold(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !COMMON.has(w)));
// Of a job, a word of two or three letters counts only in capitals: it is a name then, like MCP or S3.
const withId = (messageId: Id | null) => (messageId ? { messageId } : {});
const cutAs = (cut: TurnCut | null) => (cut ? { cut } : {});
const jobWords = (text: string) => words(text.replace(/(?<![\p{L}\p{N}])[\p{L}\p{N}]{2,3}(?![\p{L}\p{N}])/gu, (w) => (/\p{Lu}/u.test(w) && w === w.toUpperCase() ? w : ' ')));
const GOES_ON_MS = 2_000; // Claude goes on with what an agent brought back within a tenth of a second
const PAST_MESSAGES_MS = 3 * 24 * 60 * 60_000; // how far back the messages between two chats outside the app are read
// What the window may still do with a chat that the app only shows (Chat.found).
const FOUND_MAY = new Set<WindowCommand['type']>(['open_screen', 'close_screen', 'resize_screen', 'remove_chat', 'take_over_chat', 'mark_read', 'get_live', 'close_need', 'get_transcript', 'get_transcript_part', 'ignore_called', 'stop_shell']);
const LEFT = 'A chat went on without this branch';
const WAS_LEFT = /^A chat went on without this (?:branch|task)\b/; // it was called a task before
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
// What a chat that comes into the app has of its past.
const pastLines = (t: ImportedTranscript | null): { at: string; item: TranscriptItem }[] => [
  ...(t?.truncated ? [{ at: t.entries[0]?.at ?? new Date().toISOString(), item: { type: 'note' as const, text: 'Earlier messages from this outside chat were left out.' } }] : []),
  ...(t?.entries ?? []),
];
const NO_ROOM = /\b(?:EBADF|EMFILE|ENFILE|EAGAIN)\b/; // too many files or programs are open
const CODE_WAIT_MS = 5_000; // a move waits at most this long for a look at where the code is
const LOOKERS_MS = { first: 100, apart: 500 }; // after what happened, and between two looks at who is at the work of a task
const LIVE_MS = 100; // how often text that is being written goes to the window, at most
const NEED_CHARS = 300;
// How often the remote is asked whether a task's branch was merged: the timer, and so a project where a chat waits for a
// merge; any other one; and at most after looks that failed.
const MERGE_LOOK = { firstMs: 15_000, waitingMs: 60_000, usualMs: 5 * 60_000 };
const MERGE_LOOK_MAX_MS = 60 * 60_000;
const WARM_MS = 60 * 60_000; // Claude keeps a main chat's cache one hour
const GIVEN_BEFORE = '[From the app] You may have read this message already: the turn it came into was cut, and no reply to it went out.';
const PAST_AGAIN_MS = 60_000; // after they could not be read
const TITLE_LOOK_MS = 60_000; // how often the session of a chat called by its first words is asked for a title of its own
const LEFT_LOOK_MS = 3_000; // the CLIs that a dead engine left wait at most this long for their end

export interface ToolResult {
  text: string;
  isError?: boolean;
  answer?: Id; // the stored message that the text holds (see handed)
}

export class ToolError extends Error {}
class NotTrusted extends Error {} // the user has not trusted its project, and its CLI would not ask
class OpenElsewhere extends Error {} // the chat's session is open outside the app: its CLI does not start here

const BASE_WENT_ON = 'The base of your project went on'; // a note that begins so is replaced by the next one
const HELD_SENT = 'Held back while its sender answered an ask, then sent: no answer came.';

interface AskArgs {
  chat: string;
  message: string;
  reason: string;
  summary?: string | null;
}

// One ask between two chats. Its id is also the ticket id.
export interface AskRec {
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
// something after it was handed over (tookUp), or the turn it was sent into, or the CLI's own part of that which read it,
// ended without an error (tellsRead). Everything else that ends a turn, the chat or the engine puts it in front of the next
// turn (restore). Twice, rather than never.
export interface Delivery {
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
  quiet?: boolean; // the user's correction (tell_heard) to a chat that he did not tick: no turn starts for it, whatever ends
}

// Asks a chat could not answer when its turn ended: an ask it made in that turn was still open. The turn which that
// answer starts goes on with the job, and the last such turn answers them.
export interface Job {
  askers: AskRec[];
  needs: AskRec[]; // the chat's own asks whose answers it still has to read
  active: boolean; // the current turn goes on with it
  turnFor: TurnFor; // of the turn that left it
}

// A tell that a turn of the chat has read, until its teller has the reply. It waits only for the asks of its own turns: the one
// that read it, and those that read news on these asks.
interface ToldJob {
  said: string[]; // what those turns replied so far, in front of the reply (as AskRec.said)
  needs: AskRec[]; // the asks they made
  active: boolean; // the current turn is one of them
}

// Whom a turn works for. 'user': the user started it or wrote during it. 'own': it goes on with its own job, woken by
// the answer to one of its tickets or by another chat's tell (a worker's report). 'chat': it answers another chat's ask.
export type TurnFor = 'user' | 'own' | 'chat';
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
// these two go on writing to each other? The other chat's calls then wait on it too: one question for both. RING_GO_ON: the same
// of three or more. OUTSIDE_WORK: may this chat, which has read text from outside, give the other one work? MORE_AGENTS: may this
// chat start more agents in its turn? What waits then is the start of an agent.
interface PairRequest {
  id: string;
  from: Chat;
  to: Id; // of MORE_AGENTS: the chat itself
  tool: typeof GIVE_WORK | typeof GO_ON | typeof RING_GO_ON | typeof OUTSIDE_WORK | typeof MORE_AGENTS;
  who?: Set<Id>; // GO_ON and RING_GO_ON: all that may go on, or may not
  question: string;
  waiting: Set<HeldCall>;
  askers: Map<Runtime, Chat>; // who hears the answer: in such a call, else as a message
}

type Said = boolean | 'later' | 'closed'; // later: not yet, and the call goes back; closed: nobody will answer
interface HeldCall {
  by: Runtime;
  inside?: boolean; // of an agent of the chat: it waits on when the chat's turn ends or the user writes, as it reads neither
  answer: (said: Said) => void;
}

export interface Runtime {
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
  unsubscribe: (() => void) | null;
  inTurn: boolean;
  turnFor: TurnFor;
  userSpokeLast: boolean; // the last this turn read from anybody is the user's own message: new_task may start tasks at once
  commandTurn: boolean; // the turn runs a slash command: its output is no news for a Mac notification
  lastStep: { name: string; ok: boolean | null; refused: boolean } | null; // the turn's last tool call, for an empty answer
  toolNames: Map<string, string>; // callId -> tool name, this turn
  turnWaiters: AskRec[];
  queue: Delivery[];
  outgoing: AskRec[]; // this chat's asks that are not answered yet
  left: AskRec[]; // those it left at a stop or a crash (late)
  led: Set<Id>; // the chats it led until it was removed, or its role was handed over
  questions: AskRec[]; // circle questions to this chat that are not answered yet
  opened: AskRec[]; // its own asks made in this turn
  resumes: AskRec[]; // of the last question it got in a turn: a call that was on its way then ends too, and belongs there
  arriving: Promise<unknown>; // its last tool call still being checked: calls of one step go out in their order
  jobs: Job[]; // what it still owes other chats after a turn that ended too early
  during: { rec: AskRec; d: Delivery; sent?: string }[]; // asks it read in the middle of this turn: answered with tell, else its next turn. sent: as the CLI got it
  sentNow: Delivery[]; // what was given to the CLI during this turn
  // The tells its turns got, until their tellers have a reply, also over a restart (keepTold). 'waits': a turn that got it did
  // nothing with it, and the teller knows. 'limit': it waits for the end of a limit, and the teller knows that.
  toldBy: Map<Id, Owed>;
  toldJobs: Map<Id, ToldJob>; // not kept over a restart
  heard: Set<Id>; // the messages that this turn has got; those of a turn that the CLI goes on with by itself stay
  given: Id[] | null; // what this turn's prompt and the results of its calls carried; null once the model went on with it
  failed: Set<Id | null>; // messages put back by a turn that ended in an error: they start no other turn before the user writes
  shown: Set<Id>; // messages given to a turn that did nothing with them: the transcript has them already
  telling: string | null; // the rules its running turn got, told once the turn took up what it was given
  sendingBrief: boolean; // the running turn carried a pending handover brief, cleared once the model takes it up
  turn: number; // counts its turns
  cut: number; // the last of them that did not end by itself: a stop, a crash, an interrupt, a limit or an error ended it
  answers: Chat['asksTrust'] | null; // the question that his trust took away, until its adapter says that it answers it
  restart: boolean; // the user changed a setting its CLI takes only when it starts
  pendingStart: { model: string | null; effort: Effort | null; fromTool: boolean } | null; // desired model/effort until a probe settles
  lowering: Promise<void>; // the rules' changes to its effort, one after another
  stopping: boolean; // set by a stop or the shutdown until the chat starts again
  interrupting: boolean; // between the interrupt tool and the end of the turn
  turnEnded: (() => void) | null; // what an interrupt waits for
  killed: Promise<unknown>; // the end of its last process: the next one starts after that
  calls: Map<string, NonNullable<Chat['step']>>; // the turn's own tool calls still running (not its subagents')
  agents: AgentTree; // the agents its CLI runs, as `chat.agents` shows them
  lastCommand: LastCommand; // for `chat.failedCommand`
  over: Over | null;
  aside: boolean; // a CLI without a screen went on by itself: no turn of the engine's
  lastSign: number; // when its CLI last sent anything, or it last waited for someone else
  quietTold: Set<Id>; // who knows of this quiet period: chats that wait on it, or 'user'
  turnRefusals: number; // refused permission prompts in the current turn (local accounts stop after 3)
  refusalStopped: boolean; // current turn was stopped after hitting the refusal cap
  contextWarned75: boolean; // 75% local context warning already posted for the current session
  swarm: Swarm; // the agents that its turn started
  nudged: { turn: number; knew: Map<Id, string> }; // its last nudge: in which turn, and what it has been told of which chat
  live: Map<LiveText['kind'], { text: string | (() => string); sent: string; nr: number; timer: NodeJS.Timeout | null }>; // being written now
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
  goesOnMs?: number; // how long a CLI may take to go on with what its last agent brought back
  limitRetryMs?: number; // how often a chat at a limit without a reset time may try again
  loopMessages?: number; // after how many messages between two chats the user is asked
  stopTimeoutMs?: number; // how long shutdown waits for each chat's stop()
  now?: () => number;
  log?: (line: string) => void;
  worktreesDir?: string; // where task worktrees go; default ORCHESTRATOR_WORKTREES_DIR or ~/.orchestrator/worktrees
  onlyChatsBelow?: string; // the real test: of the chats outside the app only those that work below this folder (only-chats-below.ts)
  chatsGit?: ChatsGit; // what decides how it tidies up; without it nothing is set for it
  home?: string; // where repositories are looked for; default the user's home folder
  bothQuietMs?: number; // how long one without a screen has to run when it says nothing by itself
  imagesDir?: string; // where transcript images are kept as files; without it no image is kept or sent
  saveAccount?: (entry: AccountEntry) => void; // keeps a renamed account (accounts.json)
  addAccountEntry?: (entry: AccountEntry) => void; // writes a newly added account to accounts.json
  removeAccountEntry?: (entry: Pick<AccountEntry, 'provider' | 'configDir' | 'name'>) => void; // removes an account from accounts.json
  // Looks for accounts again (Setup's Rescan): accounts.json with the CLIs and folders found since added.
  rescanAccounts?: (hiddenKeys: ReadonlySet<string>) => AccountEntry[];
  beforeRescan?: () => Promise<void>; // what the user installed since the start becomes findable
  authTimeoutMs?: number; // how long a CLI sign-in waits before cancelling (default 5 min)
  accountsFile?: string | null; // shown in Setup
  grokFile?: string | null; // where the user switches Grok on (grok-gate.ts); without it Grok is off
  codexFile?: string | null; // where the user switches Codex on (codex-gate.ts); without it Codex is off
  // How often chats open elsewhere are checked again, so one opened or closed outside the app is noticed (default 2 s).
  openElsewhereCheckMs?: number;
  processes?: ProcessTable; // every process on this Mac: where chats that are open outside are looked for
  // How often watched outside session files are stat-polled alongside fs.watch (default 1 s).
  followPollMs?: number;
  mergeLook?: typeof MERGE_LOOK;
  programs?: Programs; // starts the user's programs; without it nothing can be opened
  gh?: GhOptions; // GitHub's command line tool; without it the app asks GitHub nothing
  unheardMs?: number; // after the last chat of a task came to rest, before the app looks whether it is to be asked about
  watchMs?: number; // how long events are gathered before what they show of a chat goes to the window, and how often the time alone is asked
  watchTickMs?: number;
  sameWorkMs?: number; // how long changes are gathered before git is asked whether two chats do the same work
  limitsPoll?: Partial<typeof LIMITS_POLL>;
  policyFile?: string; // tests: the company's rules; never from the environment, which a user can set
  policyCheckMs?: number;
}

// Tools that change files: a path in their input says where a chat works on the code.
const EDIT_TOOL = /^(Edit|Write|MultiEdit|NotebookEdit)$|edit|write|replace|create_file|patch/i;

// agy's default for what a tool call may return is 10 KB (its "tool-output-max-bytes"); what is longer may be cut. Joined
// answers stay below it.
const GEMINI_RESULT_BYTES = 9_000;

export const STOPPED_YOU = 'The user stopped you: nothing you call is carried out any more.';

type Owed = 'owed' | 'waits' | 'limit';
const isOwed = (v: unknown): v is [Id, Owed] => Array.isArray(v) && isText(v[0]) && ['owed', 'waits', 'limit'].includes(v[1]);
const newToken = (): string => randomBytes(24).toString('hex');
const sameToken = (mine: string, given: string): boolean => {
  const [a, b] = [Buffer.from(mine), Buffer.from(given)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const PAIR = 'pair-'; // how the ids of the app's own requests start
const PAIR_GO_ON = `${PAIR}go-on-`; // of those, the GO_ON and RING_GO_ON ones
const PAIR_OUTSIDE = `${PAIR}outside-`; // and the OUTSIDE_WORK ones
const PAIR_AGENTS = `${PAIR}agents-`; // and the MORE_AGENTS ones
// Of such a request that went away without an answer, which its chat may have been promised: for its next turn.
const closedText = (why: string, requestId: string, question: string): string =>
  `${why} before the user answered: "${question}" ${requestId.startsWith(PAIR_AGENTS) ? 'That agent was not started. If you still need it, start it again.' : 'Nothing was sent'}${
    requestId.startsWith(PAIR_AGENTS) ? '' : requestId.startsWith(PAIR_GO_ON) ? '. If you still need it, send it again.' : requestId.startsWith(PAIR_OUTSIDE) ? ", and the request is closed. Send it again only if the user's order needs it." : ', and the request is closed. If you still need it, ask or tell that chat again: the user is asked again.'
  }`;
// In place of the rules a chat was told last: its instructions or its context may hold others than the app has written down. Its
// next turn then hears the ones of now, also that there are none. No rules text is just a space.
const RULES_UNSURE = ' ';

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
  private readonly grok: GrokGate;
  private readonly codex: CodexGate;
  private readonly adapters: Partial<Adapters>;
  private readonly onlyBelow: OnlyChatsBelow | null;
  private readonly askWaitMs: number;
  private readonly geminiAskWaitMs: number;
  readonly askProgressMs: number;
  private readonly stopTimeoutMs: number;
  private readonly quietMs: number;
  private readonly quietCheckMs: number;
  private readonly interruptMs: number;
  private readonly goesOnMs: number;
  private readonly quietTimer: NodeJS.Timeout;
  private looksSoon: NodeJS.Timeout | null = null; // until who is at the work of which task is read again
  private lookedAt = -Infinity; // when that was last read
  private readonly firstRests = new Map<string, IsoTime>(); // by task and coder: when that first came to rest there
  private readonly toldLookers = new Map<Id, string>(); // what the window was last told of them, as one text
  private readonly policy: Policy;
  private quietChecked: number;
  private closing = false;
  private ownStart: string | null = null; // when this process started, as soon as ps has said it
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private liveTexts = 0; // texts that were being written since the engine began
  private readonly toldCommands = new Map<Id, SlashCommand[]>(); // as the windows have them since the engine began; a list is never changed
  private mcpBase = '';

  private readonly accounts = new Map<Id, Account>();
  private readonly limits = new Map<Id, AccountLimits>();
  private readonly readings: LimitReadings;
  private readonly activeProbes = new Map<Id, { run: Promise<void>; stop: AbortController }>(); // non-forced probes aborted before sign-out
  private readonly probeRuns = new Map<Id, Promise<void>>(); // every in-flight probe (including forced), awaited before starting with no models
  private readonly atLimit: AtLimit;
  private readonly sleep: Sleep;
  private toldKept = ''; // what the store has of toldBy
  private readonly held: Held;
  private lostAt = -Infinity; // when the disk last did not take what was written
  private readonly projects = new Map<Id, Project>();
  private readonly tasks = new Map<Id, Task>();
  private readonly chats = new Map<Id, Chat>(); // the chats in the app; a removed one is only in `removed`
  // Taken out by the user: kept for their names, and to bring back. Without removedAt, a chat is out with its project, or
  // it is a found one that left the map (leftAt).
  private readonly removed = new Map<Id, Chat>();
  private readonly insteadOf = new Map<Id, Id>(); // an answer that a wall dropped, and the letter in its place
  private readonly reading = new OutsideReading(MCP_SERVER_NAME);
  private readonly removedProjects = new Map<Id, Project>();
  private readonly removedTasks = new Map<Id, Task>(); // the tasks of removed projects
  private readonly rules = new Map<string, RuleSet>();
  private readonly runtimes = new Map<Id, Runtime>();
  private readonly worktreesDir: string;
  private readonly gitUnguarded: () => void;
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
  // Tasks whose branch is being merged or pushed now. Meanwhile a merge holds back the coder's next turn.
  private readonly landing = new Map<Id, { what: 'merge' | 'push'; stop: AbortController; done: Promise<void> }>();
  private readonly codeChecks = new Map<Id, Promise<void>>(); // one code-branch check at a time per task
  private readonly making = new Set<Id>(); // projects where git makes a worktree now
  private readonly mergeLook: typeof MERGE_LOOK;
  private readonly mergeTimers: NodeJS.Timeout[];
  private readonly looks = new Map<string, { at: number; fails: number }>(); // the last one per project and base branch
  private readonly repoKeys = new Map<string, string>(); // repoKey, by path
  // normalizedAccountKey, for one round of the event loop: it asks the disk, and one tool call can ask about every chat.
  private readonly accountKeys = new Map<string, string>();
  private looking: { stop: AbortController; done: Promise<void> } | null = null; // one at a time, in all projects
  private readonly knownNested = new Map<Id, string[]>(); // worktrees under a task's worktree at its last check
  private readonly saveAccount: (entry: AccountEntry) => void;
  private readonly addAccountFile: (entry: AccountEntry) => void;
  private readonly removeAccountFile: (entry: Pick<AccountEntry, 'provider' | 'configDir' | 'name'>) => void;
  private readonly beforeRescan: (() => Promise<void>) | undefined;
  private readonly rescan: ((hiddenKeys: ReadonlySet<string>) => AccountEntry[]) | null;
  private readonly hiddenAccounts: Set<string>;
  private readonly removedAccounts = new Map<Id, RemovedAccount>();
  private readonly probeGen = new Map<Id, number>(); // per-account probe counter: older probes are dropped
  private readonly accountsFile: string | null;
  private line: (() => void)[] | null = null; // who waits in inLine(); null: nobody went in this round
  readonly screens = new Screens();
  readonly terminals = new TerminalCopies({
    chatOf: (s) =>
      [...this.chats.values()].find(
        (c) => !!s.sessionId && c.sessionId === s.sessionId && (!s.accountId || c.accountId === s.accountId) && (c.found || c.openElsewhere) && !c.closedAt && !this.runtimes.get(c.id)?.proc,
      ),
    changed: (copy, was, is) => {
      if (was) {
        this.screens.ended(was, copy);
        this.setTerminal(was, undefined);
      }
      if (is) {
        this.screens.started(is, copy);
        this.setTerminal(is, copy.suspended ? 'suspended' : 'live');
      }
    },
    suspended: (copy, id) => this.setTerminal(id, copy.suspended ? 'suspended' : 'live'),
  });
  readonly auth: AccountAuth;
  readonly outside: OutsideFollower;
  private readonly unreadable: Unreadable;
  private readonly words: Words;
  private readonly stricter = new Stricter({ waits: (chat, proc, why) => this.onProcessEvent(chat.id, proc, { type: 'waits', why }), drain: (id) => this.drain(id) });
  private readonly called: CalledChats;
  private readonly started: StartedChats;
  private readonly peers: PeerMessages;
  private readonly links: Links;
  private readonly belongs: Belongs;
  private readonly sorting: SortChats;
  private readonly lostEnds: LostEnds;
  private readonly finder: ChatFinder;
  private readonly sameWork: SameWorkWatch;
  private readonly watching: Watching;
  private readonly agentJobs: AgentJobs;
  private readonly mixes: Mixes;
  private readonly both: Both;
  private readonly meanwhile: MeanwhileWatch | null;
  private readonly taskChecks: TaskChecksWatch;
  private readonly unheard: UnheardLook;
  private readonly branches: BranchLooks;
  private readonly search: ChatSearcher;
  private readonly whoHeard: WhoHeardIt;
  private correcting: Promise<unknown> = Promise.resolve(); // one press after the other: the second finds what the first sent
  private readonly stoppedOutside = new Set<Id>(); // chats the user had stopped here before they were opened outside
  private readonly ending = new Map<Id, number>(); // how many CLIs of a chat are on their way out
  private readonly tally: Tally; // what each chat and task used, and whether it moves
  private ownScreen: Record<Provider, boolean>;
  private loopBrake: boolean;
  private showOpenChats: boolean;
  private readonly opener: Opener | null;
  private readonly gh: Gh | null;
  private readonly pulls: Pulls | null;
  private readonly pullAnswers: PullAnswers | null;
  private readonly openingPulls = new Map<Id, { asked: string; run: Promise<PullOpened> }>(); // by task
  private readonly contextWindows: Record<string, number>; // by modelKey: the size of its context, as a chat of the app reported last
  // Per-local-account concurrency gate: active chat ids and FIFO queue of waiting chat ids.
  private readonly localActive = new Map<Id, Set<Id>>();
  private readonly localQueue = new Map<Id, Id[]>();
  private readonly loops: Loops;
  private readonly night: Night;
  private chatsCrossAccount = true;
  private setupCompletedAt: IsoTime | null = null;
  private setupOpenedAt: IsoTime | null = null;
  private sharingConsent: SharingConsentStore = emptyConsentStore();

  constructor(options: EngineOptions) {
    this.store = options.store;
    this.grok = new GrokGate(options.grokFile ?? null, options.home ?? os.homedir());
    this.codex = new CodexGate(options.codexFile ?? null, options.home ?? os.homedir());
    this.onlyBelow = options.onlyChatsBelow ? new OnlyChatsBelow(options.onlyChatsBelow) : null;
    this.adapters = this.grok.guard(this.codex.guard(this.onlyBelow?.guard(options.adapters) ?? options.adapters)); // in this order: Codex's copies the adapters once
    this.askWaitMs = options.askWaitMs ?? ASK_WAIT_MS;
    this.geminiAskWaitMs = Math.min(this.askWaitMs, options.geminiAskWaitMs ?? GEMINI_ASK_WAIT_MS);
    this.askProgressMs = options.askProgressMs ?? ASK_PROGRESS_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    this.held = new Held(this.store, (line) => this.log(line), (chatId) => this.roomAgain(chatId));
    this.store.onLost = (err) => {
      this.notKept(err);
      this.held.fails();
    };
    chatsUseGit(options.chatsGit);
    this.worktreesDir = options.worktreesDir ?? worktreesRoot();
    closeToOthers(this.worktreesDir);
    this.gitUnguarded = gitWorksOnlyWhere((folder) => [...this.projects.values()].some((p) => (this.lookAtFolder(p), reaches(p, folder, this.home))));
    this.home = options.home ?? os.homedir();
    this.images = options.imagesDir ? new ImageStore(options.imagesDir) : null;
    this.saveAccount = options.saveAccount ?? (() => {});
    this.addAccountFile = options.addAccountEntry ?? (() => {});
    this.removeAccountFile = options.removeAccountEntry ?? (() => {});
    this.beforeRescan = options.beforeRescan;
    this.rescan = options.rescanAccounts ?? null;
    this.hiddenAccounts = parseHiddenAccounts(this.store.setting('hiddenAccounts'));
    for (const r of parseRemovedAccounts(this.store.setting('removedAccounts'))) this.removedAccounts.set(r.id, r);
    this.accountsFile = options.accountsFile ?? null;
    this.policy = new Policy(options.policyFile ?? POLICY_FILE, {
      chats: () => this.chats.values(),
      account: (id) => this.accounts.get(id),
      folders: (projectId, taskId) => [(this.projects.get(projectId) ?? this.removedProjects.get(projectId))?.repoPath, taskId ? this.tasks.get(taskId)?.worktreePath : null],
      from: (chat) => this.cameFrom(chat),
      runs: (chat) => !!this.runtimes.get(chat.id)?.proc,
      set: (chat, change) => this.changeSetting(chat, change),
      save: (chat) => this.saveChat(chat),
      restart: (chat) => {
        const r = this.runtime(chat.id);
        r.restart = true;
        this.restartIfFree(chat, r);
      },
      probe: (account) => this.probeAccount(account),
      note: (chat, text) => this.transcript(chat.id, { type: 'note', text }),
      notify: (chat, title, body) => this.notify(chat, title, body),
      changed: () => {
        this.emit({ type: 'policy', policy: this.policy.state() });
        this.lookAgain();
        this.emitSetup();
        if (!this.policy.acrossAccounts) this.closeWalledAsks('The company\'s rules do not let chats write to chats on another account.');
      },
      log: (line) => this.log(line),
    });
    this.screens.refuses = (id) => this.refusesTyped(id);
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
        signsOut: (account, stopped) => this.atLimit.signsOut(account, stopped),
        abortAccountWork: (id) => this.abortAccountWork(id),
        clearAccountLimits: (id) => this.readings.forget(id),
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
          this.chatsComeBack([...this.chats.values(), ...this.removed.values()]);
          return account;
        },
        removeManagedAccount: (account) => {
          this.probeGen.set(account.id, (this.probeGen.get(account.id) ?? 0) + 1);
          void this.abortAccountWork(account.id);
          this.localActive.delete(account.id);
          this.localQueue.delete(account.id);
          this.accounts.delete(account.id);
          this.removeAccountFile({ provider: account.provider, configDir: account.configDir, name: account.name });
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
    this.endedAgents = new EndedAgents(this.store, () => this.now());
    this.ownScreen = { claude: this.store.setting('claudeScreen') !== 'off', gemini: this.store.setting('geminiScreen') !== 'off', local: false, grok: false, codex: false };
    this.loopBrake = this.store.setting('loopBrake') !== 'off';
    this.opener = options.programs ? new Opener(options.programs, this.store) : null;
    this.gh = options.gh ? new Gh(options.gh, () => this.now()) : null;
    this.pulls = this.gh && new Pulls(this.gh, () => this.now());
    this.pullAnswers = this.gh && new PullAnswers(this.gh, () => this.now());
    this.showOpenChats = this.store.setting('showOpenChats') !== 'off';
    this.contextWindows = mapOf(saved(this.store, 'contextWindows'), isNumber);
    this.chatsCrossAccount = this.store.setting('chatsCrossAccount') !== 'false';
    this.setupCompletedAt = this.store.setting('setupCompletedAt') ?? null;
    this.setupOpenedAt = this.store.setting('setupOpenedAt') ?? null;
    this.sharingConsent = parseSharingConsent(this.store.setting('sharingConsent'));
    this.loops = new Loops(options.loopMessages);
    this.night = new Night(this.store, () => this.iso(), (night) => this.emit({ type: 'night_mode', night }));
    this.quietMs = options.quietMs ?? QUIET_MS;
    this.quietCheckMs = options.quietCheckMs ?? QUIET_CHECK_MS;
    this.interruptMs = options.interruptMs ?? INTERRUPT_MS;
    this.goesOnMs = options.goesOnMs ?? GOES_ON_MS;
    this.started = new StartedChats({
      home: this.home,
      store: this.store,
      chat: (id) => this.chats.get(id),
      chatWith: (accountId, sessionId) => this.chatWith(accountId, sessionId),
      ownChat: (pid) => {
        for (const [id, r] of this.runtimes) if (r.proc?.pid === pid) return id;
        return undefined;
      },
      canTalk: (a, b) => !this.keptApart(a, b),
      saveMessage: (m) => void this.saveMessage(m),
    });
    this.called = new CalledChats(
      {
        started: this.started,
        show: (by, account, sessionId, listed, doubt, command) => this.showCalled(by, account, sessionId, listed, doubt, command),
        found: () => [...this.chats.values(), ...this.leftChats()].filter((c) => c.found),
        now: () => this.now(),
        closing: () => this.closing,
        store: this.store,
        chats: () => [...this.chats.values()],
        accounts: () => [...this.accounts.values()].filter((a) => a.provider !== 'local'),
        adapterOf: (a) => this.adapters[a.provider],
        listExisting: (id) => this.listExistingChats(id),
        canTalk: (a, b) => !this.keptApart(a, b),
        saveChat: (chat) => this.saveChat(chat),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs,
    );
    // Its records, and the files that LostEnds looks into, are of all folders: a real test goes without both.
    const claudeApp = new ClaudeApp(options.onlyChatsBelow ?? this.home, this.store, options.openElsewhereCheckMs && options.openElsewhereCheckMs * 2);
    const leftChat = (sessionId: string) => this.leftChats().find((c) => c.sessionId === sessionId);
    const holds = (sessionId: string) => this.sessionTaken(sessionId) || !!leftChat(sessionId) || [...this.chats.values()].some((c) => c.sessionId === sessionId);
    const closed = new ClosedChats({
      now: () => this.now(),
      on: () => this.showOpenChats && !this.closing,
      accounts: () => [...this.accounts.values()].filter((a) => a.provider === 'claude'),
      adapterOf: (a) => this.adapters[a.provider],
      holds,
      inClaudeApp: async (sessionId) => !!(await claudeApp.idOf(sessionId)),
      folderOf: (cwd) => this.finder.folderOf(cwd),
      show: (s, listed, folder) => this.showFound(s, listed, folder, listed.lastUsedAt),
    });
    const bring = async (sessionId: string) => {
      const chat = await closed.bring(sessionId);
      if (chat?.leftAt) this.leaveMap([chat]);
      if (chat) void this.pastMessages(chat);
    };
    this.links = new Links(
      {
        store: this.store,
        app: claudeApp,
        closing: () => this.closing,
        chats: () => [...this.chats.values()].filter((c) => this.accounts.get(c.accountId)?.provider === 'claude'),
        left: () => this.leftChats(),
        bring,
        bringLate: async () => {
          for (const sessionId of closed.late()) await bring(sessionId);
        },
        chat: (id) => this.chats.get(id) ?? this.removed.get(id),
        chatWith: (sessionId) => [...this.chats.values()].find((c) => c.sessionId === sessionId) ?? leftChat(sessionId),
        saveChat: (chat) => this.saveChat(chat),
        changed: (pair) => this.emit({ type: 'pair', pair }),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs,
    );
    this.belongs = new Belongs({
      project: (id) => this.projects.get(id),
      chat: (id) => this.chats.get(id ?? ''),
      chats: () => this.mapChats(),
      inTask: (id) => this.mapChatsIn(id),
      task: (id) => this.tasks.get(id),
      tasks: () => this.tasks.values(),
      worktreesOf: (task) => this.worktreesOf(task),
      placeOf: (folder) => gitPlace(folder, this.home),
      starters: () => this.links.looked(),
      put: (project, key, group) => this.saveMap(project, arrange(project, this.onMap(project), { tasks: { [key]: group } }, this.mapIds(project))),
      log: (line) => this.log(line),
    });
    this.lostEnds = new LostEnds(
      {
        home: this.home,
        store: this.store,
        now: () => this.now(),
        on: () => this.showOpenChats && !this.onlyBelow,
        accounts: () => [...this.accounts.values()].filter((a) => a.provider === 'claude'),
        holds,
        open: (msgId) => this.peers.isOpen(msgId),
        found: async (lost, sessionId) => {
          await bring(sessionId);
          if (!holds(sessionId)) this.peers.notFound(lost.msgId);
        },
        notFound: (lost) => this.peers.notFound(lost.msgId),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs && options.openElsewhereCheckMs * 5,
    );
    this.peers = new PeerMessages({
      lost: (message) => this.lostEnds.add(message),
      app: claudeApp,
      left: () => this.leftChats(),
      bring,
      home: this.home,
      closing: () => this.closing,
      store: this.store,
      chats: () => [...this.chats.values()],
      accounts: () => [...this.accounts.values()],
      saveMessage: (m) => void this.saveMessage(m),
      offer: (chat, sessionId) => this.called.offer(chat, sessionId),
      now: () => this.now(),
      written: async (sessionId, since) => (await Promise.all([...this.accounts.values()].filter((a) => a.provider === 'claude').map((a) => this.adapters.claude?.peerLines?.(a, sessionId, since) ?? []))).flat(),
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
    this.words = new Words({
      store: this.store,
      getChat: (id) => this.chats.get(id),
      forUser: (chat) => {
        const r = this.runtimes.get(chat.id);
        if (!r?.inTurn) return undefined;
        if (r.turnFor === 'user') return true;
        // What it says goes back to a chat that told it something; one of its own only reported.
        const replies = [...r.toldBy].some(([id, state]) => state === 'owed' && this.chats.get(this.store.getMessage(id)?.from ?? '')?.parentId !== chat.id);
        return !replies && this.isForUser(chat, r);
      },
      given: (chat, by) => workGiven(chat, by, this.chats.values(), this.store),
      save: (chat) => this.saveChat(chat),
      iso: () => this.iso(),
      closing: () => this.closing,
      log: (line) => this.log(line),
    });
    this.outside = new OutsideFollower(
      {
        tellAgents: (chat, tree) => this.tellAgents(chat, tree),
        endedAgents: (tree, chatId, since) => this.endedAgents.into(tree, chatId, since),
        now: () => this.now(),
        closing: () => this.closing,
        store: this.store,
        takesNoWrite: () => this.held.takesNoWrite(),
        getChat: (id) => this.chats.get(id),
        allChats: () => [...this.chats.values()],
        isDoneTask: (taskId) => !!taskId && this.tasks.get(taskId)?.status === 'done',
        getAccount: (id) => this.accounts.get(id),
        getAdapter: (p) => this.adapters[p],
        ownCli: (id) => this.ownCli(id),
        endOwnCli: (chat) => this.endIdle(chat),
        moved: (chat) => this.finder.moved(chat.id),
        locked: (chat) => {
          if (chat.state === 'stopped') this.stoppedOutside.add(chat.id);
          this.atLimit.clearLimit(chat, this.runtime(chat.id));
          this.unreadable.ended(chat); // of a run before this one
          if (chat.found) chat.closedAt = null;
        },
        freed: (chat) => {
          this.unreadable.ended(chat);
          this.freed(chat);
        },
        skipped: (chat, since) => void this.pastMessages(chat, since),
        unreadable: (chat, lines) => this.unreadable.got(chat, lines, 'outside'),
        used: (chat, by) => this.tally.used(chat, by),
        commandOver: (chat, task) => this.watching.over(chat.id, task),
        agentsDid: (chat, steps) => this.called.leftBehind(chat, steps),
        wrote: (chat, entries, model, leftOut) => {
          this.tally.read(chat, entries, leftOut);
          const other = !!chat.found && !!model && this.setFoundModel(chat, model);
          const between = !chat.openElsewhere && entries.length > 0; // it ran outside while nobody looked
          if (between) ranOutside(chat, this.store.lastSeq(chat.id) - entries.length + 1, this.store.lastSeq(chat.id));
          const newer = !!chat.failedCommand && entries.length > 0;
          if (newer) chat.failedCommand = null; // it went on there
          if (this.windowFromOthers(chat) || other || between || newer) this.saveChat(chat);
          this.called.seen(chat, entries);
          this.peers.seen(chat, entries);
        },
        saveChat: (chat) => this.saveChat(chat),
        emitChat: (chat) => this.emit({ type: 'chat', chat: { ...chat } }),
        emit: (event) => this.emit(event),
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
    this.mixes = new Mixes({
      store: this.store,
      worktrees: this.worktreesDir,
      signal: this.quitting.signal,
      now: () => this.iso(),
      project: (id) => this.projects.get(id),
      tasks: (project) => [...this.tasks.values()].filter((t) => t.projectId === project.id && t.status === 'open' && t.worktreePath && t.branch && t.baseBranch === project.baseBranch && !this.both.hides(t.id)),
      busy: (task) => this.coderBusy(task) ?? (this.setups.has(task.id) ? 'its setup command still runs' : null),
      chatName: (id) => plainName((this.chats.get(id) ?? this.removed.get(id))?.name ?? 'a chat'),
      look: (task) => this.lookAtMerge(task),
      land: (task, at, way) => (way === 'merge' ? this.mergeBranch(task, at) : this.pushBranch(task, at)),
      endLanding: (taskId) => this.landing.get(taskId)?.stop.abort(new Error('was cancelled')),
      trusted: (project, run) => this.inTrusted(project, run),
      inRepo: (project, run) => {
        this.making.add(project.id);
        return this.inTrusted(project, () => this.endLook().then(run)).finally(() => this.making.delete(project.id));
      },
      remember: (projectId, pid, runs) => void this.rememberPid(`${OF_MIX}${projectId}`, pid, runs),
      forget: (pid) => this.forgetPid(pid),
      on: (id) => this.rulesFor(id, null).switches,
      trusts: (project) => trusts(project),
      emit: (mix) => this.emit({ type: 'mix', mix }),
      gone: (projectId) => this.emit({ type: 'mix_off', projectId }),
      log: (line) => this.log(line),
    });
    this.both = new Both({
      store: this.store,
      home: this.home,
      root: this.worktreesDir,
      signal: this.quitting.signal,
      quietMs: options.bothQuietMs,
      now: () => this.iso(),
      log: (line) => this.log(line),
      chat: (id) => this.chats.get(id),
      task: (id) => this.tasks.get(id),
      known: (id) => this.tasks.get(id) ?? this.removedTasks.get(id),
      tasks: () => this.tasks.values(),
      project: (id) => this.projects.get(id),
      asks: (chatId) => {
        const [first] = this.runtimes.get(chatId)?.userQuestions ?? [];
        return first ? { requestId: first[0], questions: first[1] } : null;
      },
      around: (chat, task) => this.aroundQuestion(chat, task),
      closing: () => this.closing,
      trusted: (project, run) => this.inTrusted(project, run),
      inRepo: (project, run) => {
        this.making.add(project.id);
        return this.inTrusted(project, () => this.endLook().then(run)).finally(() => this.making.delete(project.id));
      },
      remember: (id, pid, runs) => void this.rememberPid(id, pid, runs),
      forget: (pid) => this.forgetPid(pid),
      newTask: (project, name, { baseBranch, groupId, merged, toldMerge }) => ({ ...this.taskRecord(project, name, baseBranch, 'open', null, null), ...(groupId ? { groupId } : {}), ...(merged ? { merged } : {}), ...(toldMerge ? { toldMerge } : {}) }),
      startCopy: (first, task, id, name, fork) => this.startCopy(first, task, id, name, fork),
      begun: (chatId) => this.copyBegun(chatId),
      dropCopy: (chatId, taskId) => this.dropCopy(chatId, taskId),
      sameRules: (from, to) => {
        const own = this.rules.get(scopeKey({ level: 'task', taskId: from }));
        if (!own) return null;
        const rules: RuleSet = { ...structuredClone(own), scope: { level: 'task', taskId: to } };
        this.store.putRules(rules);
        this.rules.set(scopeKey(rules.scope), rules);
        return rules;
      },
      setMode: (copy, mode) => this.changeSetting(copy, { type: 'set_permission_mode', chatId: copy.id, mode }),
      freeName: (chat, wanted) => this.freeName(chat.projectId, wanted, chat),
      clock: (iso) => this.clock(iso),
      answer: (chat, requestId, answers, text) => {
        this.answerUserQuestion(chat, this.runtime(chat.id), requestId, answers, text);
        this.store.putToldRules(chat.id, RULES_UNSURE); // the answer told it another rule than its last turn
      },
      tell: (chat, message, text) => void this.deliver(chat, { text, from: 'user', waiter: null, messageId: message.id, byApp: true }),
      arrived: (chat) => this.words.catchUp(chat),
      taskLog: (task, level, text) => this.taskLog(task, level, text),
      saveTask: (task) => this.saveTask(task),
      saveChat: (chat) => this.saveChat(chat),
      saveMessage: (message) => void this.saveMessage(message),
      emit: (event) => this.emit(event),
    });
    this.onEvent((e) => this.both.hears(e));
    this.sameWork = new SameWorkWatch(
      {
        store: this.store,
        now: () => this.now(),
        tasks: () => this.tasks.values(),
        projects: () => this.projects.values(),
        chat: (id) => this.chats.get(id),
        repoOf: (repoPath) => this.repoOf(repoPath),
        leadOf: (chat) => this.masterOf(chat.accountId, chat) ?? chat,
        canTalk: (a, b) => !!usedAccount(a) && !!usedAccount(b) && !this.wallBetween(a, b),
        aboutTask: (reader, id) => {
          const task = this.tasks.get(id);
          return !task ? [] : this.seesTask(reader, task) ? this.aboutTask(reader, task) : null;
        },
        saveMessage: (m) => void this.saveMessage(m),
        takeBack: ({ id, to }) => {
          const r = this.runtimes.get(to);
          if (r?.given?.includes(id)) return false;
          if (r) r.queue = r.queue.filter((d) => d.messageId !== id);
          this.setMessageStatus(id, 'dropped', 'It changed or was over before the chat read it.');
          return true;
        },
        emit: (list) => this.emit({ type: 'same_work', list }),
        log: (line) => this.log(line),
      },
      options.sameWorkMs,
    );
    this.onEvent((event) => this.sameWork.saw(event));
    // Of all accounts, also those kept separate: only the user searches.
    this.search = new ChatSearcher({ store: this.store, chats: () => [...this.leftChats(), ...this.chats.values()].flatMap((c) => (this.both.hides(c.id) ? [] : c.id)), log: (line) => this.log(line) });
    this.whoHeard = new WhoHeardIt({
      store: this.store,
      ownServer: MCP_SERVER_NAME,
      chat: (id) => this.chats.get(id) ?? this.removed.get(id),
      onMap: (id) => this.chats.has(id),
      chats: () => [...this.removed.values(), ...this.chats.values()],
      task: (id) => this.tasks.get(id) ?? this.removedTasks.get(id),
      worktreesOf: (task) => this.worktreesOf(task),
      isOver: (task) => (task.merged ? 'merged' : task.status === 'done' ? 'finished' : task.status === 'open' && task.coderChatId && !this.coderBusy(task) && !lookersOf(task, this.lookSource()).length ? 'ready' : null),
      tell: (id) => this.wayTo(id),
    });
    this.finder = new ChatFinder(
      {
        home: this.home,
        now: () => this.now(),
        closing: () => this.closing,
        on: () => this.showOpenChats,
        busy: () => [...this.chats.values()].some((c) => c.state === 'working' && this.accounts.get(c.accountId)?.provider !== 'local'),
        started: this.started,
        chatWith: (accountId, sessionId) => this.chatWith(accountId, sessionId),
        processes: options.processes ?? processTable(),
        accounts: () => [...this.accounts.values()].filter((a) => a.provider !== 'local'),
        adapterOf: (a) => this.adapters[a.provider],
        foundChats: () => [...this.chats.values()].filter((c) => c.found),
        leftChats: () => this.leftChats(),
        holds: (sessionId) => this.sessionTaken(sessionId),
        held: () => new Set(this.takenSessions()),
        goneWorktree: (cwd) => this.goneWorktree(cwd),
        removedProjectAt: (folder) => this.removedProjectAt(folder),
        show: async (session, chat, place) => (typeof place !== 'string' && this.called.ignored(session.sessionId) ? null : this.showFound(session, chat, place)),
        shown: (chat, session) => {
          const where = foundWhere(session);
          if (chat.found !== where || chat.runsOn !== session.runsOn || chat.closedAt) {
            Object.assign(chat, { found: where, runsOn: session.runsOn });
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
          // A message to or from anything but another found chat is in no file of a CLI. And what a chat on the map has with it stays.
          if (this.policy.keepRecord || this.store.wroteWith(chat.id).some((id) => this.chats.has(id) || !this.removed.get(id)?.found)) return false;
          if (this.chats.has(chat.startedBy?.chatId ?? '') || [...this.chats.values()].some((c) => c.startedBy?.chatId === chat.id)) return false;
          this.removed.delete(chat.id);
          this.store.deleteChat(chat.id);
          this.links.dropped(chat.id);
          return true;
        },
        sessions: (open, processes) => this.terminals.look(open, processes),
        pastMessages: () => this.pastOfFound(),
        log: (line) => this.log(line),
      },
      options.openElsewhereCheckMs,
    );
    this.quietChecked = this.now();
    this.quietTimer = setInterval(() => this.checkQuiet(), this.quietCheckMs);
    this.quietTimer.unref();
    this.mergeLook = options.mergeLook ?? MERGE_LOOK;
    this.meanwhile =
      this.gh &&
      new MeanwhileWatch(
        {
          store: this.store,
          gh: this.gh,
          now: () => this.now(),
          tasks: () => this.tasks.values(),
          chat: (id) => this.chats.get(id),
          trusted: (id) => [this.projects.get(id)].find((p) => p && trusts(p)) ?? null,
          freshBase: async (task) => {
            await this.lookAtBaseNow(task);
            await this.looking?.done;
          },
          put: (task, found) => {
            if (this.closing || this.tasks.get(task.id) !== task) return;
            if (found) task.meanwhile = found;
            else delete task.meanwhile;
            this.emit({ type: 'task', task: { ...task } });
          },
          log: (line) => this.log(line),
        },
        this.mergeLook.usualMs,
        this.mergeLook.waitingMs,
      );
    if (this.meanwhile) this.onEvent((event) => this.meanwhile!.saw(event));
    this.taskChecks = new TaskChecksWatch({
      task: (id) => this.tasks.get(id),
      tasks: () => this.tasks.values(),
      chat: (id) => this.chats.get(id),
      chats: () => this.chats.values(),
      read: async (id) => ((await this.trailOf({ taskId: id }, { brief: true })) as Trail).summary,
      put: (task, checks) => {
        if (checks) task.checks = checks;
        else delete task.checks;
        this.emit({ type: 'task', task: { ...task } });
      },
      log: (line) => this.log(line),
    });
    this.onEvent((event) => this.taskChecks.saw(event));
    this.unheard = new UnheardLook(
      {
        store: this.store,
        now: () => this.now(),
        task: (id) => this.tasks.get(id),
        tasks: () => this.tasks.values(),
        chat: (id) => this.chats.get(id) ?? this.removed.get(id),
        chats: () => [...this.removed.values(), ...this.chats.values()],
        lead: (task) => this.whoLeads(task),
        account: (id) => this.accounts.get(id ?? ''),
        sees: (accountId, chat) => !this.wallBetween(accountId, chat),
        rests: (task) => this.isAtRest(task),
        ready: async (task) => {
          const state = await this.lookAtMerge(task).catch(() => null);
          return state && ['ready', 'pushed'].includes(state.step) ? state.at : null;
        },
        change: (task, at, known, signal) => readChange(this.branchOf(task).repoPath, at.base, at.head, known, signal),
        night: () => this.night.on,
        forbidden: () => this.policy.noComparing,
        refuses: (task, account, model) => {
          const rules = this.rulesFor(task.projectId, task.id);
          return accountRefusal(rules, account) ?? policyModel(rules.policy, account, model);
        },
        cannotRun: (account) => this.cannotRun(account),
        full: (accountId, model) => {
          const account = this.readings.accountFull(accountId);
          return account.full ? account : this.readings.modelFull(accountId, model);
        },
        pullWords: async (taskId) => (await this.pulls?.wordsOf(taskId)) ?? null,
        ask: async (account, question, signal) => (await this.adapters[account.provider]?.askAlone?.(account, question, { signal })) ?? { why: 'cli' },
        outsideAt: (line, agent) => this.whoHeard.outsideAt(line, agent),
        used: (what, task, accountId, usage) => this.tally.own(what, task?.id ?? null, accountId, usage),
        save: (task) => this.saveTask(task),
        emit: (event) => this.emit(event),
        log: (line) => this.log(line),
      },
      options.unheardMs,
    );
    this.onEvent((event) => this.taskChecks.telling || this.unheard.saw(event));
    this.sorting = new SortChats({
      chat: (id) => this.chats.get(id ?? ''),
      chats: () => [...this.chats.values()].filter((c) => !this.both.hides(c.id)),
      known: (project) => [...this.removed.values(), ...this.chats.values()].filter((c) => c.projectId === project.id),
      task: (id) => this.tasks.get(id),
      project: (id) => this.projects.get(id),
      accounts: () => this.accounts.values(),
      separate: (id) => this.isAccountSeparate(id),
      store: this.store,
      called: (id) => this.started.callersOf(id).length > 0,
      limited: (id) => {
        if (this.policy.on || [...this.rules.values()].some((r) => r.allowedAccounts || r.allowedProviders)) return true;
        if ([...this.accounts.keys(), ...this.removedAccounts.keys()].some((other) => this.wallBetween(id, other))) return true;
        // One chat for each pair of accounts that a chat stands for: the wall is the same for the others.
        const chats = new Map([...this.chats.values(), ...this.removed.values()].map((c) => [`${c.accountId} ${usedAccount(c)}`, c]));
        return [...chats.values()].some((c) => this.wallBetween(id, c));
      },
      reads: (account, model) => {
        const refused = new Map<string, boolean>(); // many chats have the same places
        return (chat) => {
          if (this.isAccountSeparate(usedAccount(chat) ?? '') || this.wallBetween(account.id, chat)) return false;
          // Also by the rules of the tasks and folders that it was in: what it knows from there stays under them.
          const cwds = this.policy.on ? [...new Set([chat.cwd, ...(chat.tasks ?? []).flatMap((t) => t.cwd ?? []), ...this.cameFrom(chat)])] : [];
          return ![...new Set([chat.taskId, ...(chat.tasks ?? []).map((t) => t.id)])].some((taskId) => {
            const key = JSON.stringify([chat.projectId, taskId, cwds]);
            const rules = refused.has(key) ? null : this.rulesFor(chat.projectId, taskId, ...cwds);
            if (rules) refused.set(key, !!(accountRefusal(rules, account) ?? policyModel(rules.policy, account, model)));
            return refused.get(key)!;
          });
        };
      },
      refuses: (project, account, model) => {
        const rules = this.rulesFor(project.id, null);
        const no = accountRefusal(rules, account) ?? policyModel(rules.policy, account, model);
        if (no) return `${no}.`;
        const cannot = this.cannotRun(account);
        if (cannot) return cannot;
        return this.readings.accountFull(account.id).full || this.readings.modelFull(account.id, model).full ? `A limit of ${account.name} is used up.` : null;
      },
      ask: async (account, question) => (await this.adapters[account.provider]?.askAlone?.(account, question, { signal: this.quitting.signal })) ?? { why: 'cli' },
      used: (accountId, usage) => this.tally.own('chats sorted', null, accountId, usage),
      iso: () => this.iso(),
    });
    this.branches = new BranchLooks(
      {
        store: this.store,
        now: () => this.now(),
        projects: () => [...this.projects.values()].filter((p) => trusts(p)),
        tasks: () => this.tasks.values(),
        task: (id) => this.tasks.get(id),
        chat: (id) => this.chats.get(id) ?? this.removed.get(id),
        chats: () => [...this.removed.values(), ...this.chats.values()],
        account: (id) => this.accounts.get(id ?? ''),
        sees: (accountId, chat) => !this.wallBetween(accountId, chat),
        refuses: (lead, account, model) => {
          const rules = this.rulesOf(lead);
          return accountRefusal(rules, account) ?? policyModel(rules.policy, account, model);
        },
        whole: async (chat, agent, callIds, since) => {
          const account = this.accounts.get(chat.accountId);
          const file = account?.provider === 'claude' && chat.sessionId ? this.adapters.claude?.sessionFile?.(account, chat.sessionId, chat.cwd) : null;
          return file ? wholeCalls(file, agent, callIds, since) : new Map();
        },
        outsideAt: (line, agent) => this.whoHeard.outsideAt(line, agent),
        emit: (event) => this.emit(event),
        log: (line) => this.log(line),
      },
      this.unheard,
      options.unheardMs,
    );
    this.onEvent((event) => this.branches.saw(event));
    this.watching = new Watching({ store: this.store, now: () => this.now(), chat: (id) => this.chats.get(id), emit: (event) => this.emit(event), log: (line) => this.log(line) }, options.watchMs, options.watchTickMs);
    this.onEvent((event) => this.watching.saw(event));
    this.agentJobs = new AgentJobs({
      store: this.store,
      now: () => this.now(),
      project: (id) => this.projects.get(id),
      chat: (id) => this.chats.get(id),
      chats: () => [...this.chats.values()].filter((c) => !this.both.hides(c.id)),
      tasks: () => this.tasks.values(),
      worktrees: this.worktreesDir,
      gh: this.gh,
      trusted: (project) => trusts(project),
      emit: (event) => this.emit(event),
      log: (line) => this.log(line),
    });
    this.onEvent((event) => this.agentJobs.saw(event));
    this.mergeTimers = [setTimeout(() => this.lookForMerges(), this.mergeLook.firstMs), setInterval(() => this.lookForMerges(), this.mergeLook.waitingMs)];
    for (const t of this.mergeTimers) t.unref();

    this.takeAccounts(options.accounts);
    const limitRetryMs = options.limitRetryMs ?? 5 * 60_000;
    this.readings = new LimitReadings(
      this.limits,
      this.accounts.keys(),
      {
        store: this.store,
        limitRetryMs,
        quitting: this.quitting.signal,
        now: () => this.now(),
        closing: () => this.closing,
        account: (id) => this.accounts.get(id),
        adapterOf: (a) => this.adapters[a.provider],
        emit: (event) => this.emit(event),
        read: (accountId, clears, models, atStart) => {
          this.tellPace(accountId);
          this.atLimit.read(accountId, clears, models, atStart);
        },
      },
      options.limitsPoll,
    );
    this.atLimit = new AtLimit({
      store: this.store,
      limitRetryMs,
      chats: this.chats,
      accounts: this.accounts,
      limits: this.limits,
      readings: this.readings,
      now: () => this.now(),
      closing: () => this.closing,
      runtime: (id) => this.runtime(id),
      accountOf: (chat) => this.accountOf(chat),
      adapterOf: (a) => this.adapters[a.provider],
      rulesFor: (chat) => this.rulesOf(chat),
      night: () => this.night.on,
      doneText: (chat, readers) => this.doneText(chat, readers),
      heldByMerge: (chat) => this.heldByMerge(chat),
      atWork: (r) => this.atWork(r),
      manages: (chat) => this.teamOf(chat).length > 0,
      cannotRun: (a) => this.cannotRun(a),
      separate: (id) => this.isAccountSeparate(id),
      canMove: (from, to) => this.canAccountsMove(from, to),
      companyForbids: (from, to) => (accountsCanMove(from, to, (id) => this.accountGroup(id)) ? this.policy.moving(from, to) : null),
      assertMayWrite: (by, chat) => {
        this.caller(by.id); // may have been stopped, or moved to a local model, while this call was checked
        const wall = this.chatWallReason(by.accountId, chat.accountId);
        if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
      },
      who: (id) => this.who(id),
      log: (line) => this.log(line),
      saveChat: (chat) => this.saveChat(chat),
      notify: (chat, title, body) => this.notify(chat, title, body),
      note: (chat, text) => this.transcript(chat.id, { type: 'note', text }),
      clearPermissions: (r, why) => this.clearPermissions(r, why),
      betweenTurns: (chat, r) => this.betweenTurns(chat, r),
      restore: (chat) => this.restore(chat),
      waiting: (id) => this.waiting(id),
      queued: (id) => this.setMessageStatus(id, 'queued'),
      run: (chat) => this.run(chat),
      failAsk: (rec, reason) => this.failAsk(rec, reason),
      failPending: (id, reason) => this.failPending(id, reason),
      move: (chat, to, opts) => this.moveChatAccount(chat, to, { why: 'limit', start: false, ...opts }),
      within: (readings) => this.within(readings, this.readings.poll.timeoutMs + this.stopTimeoutMs),
    });
    this.sleep = new Sleep({
      store: this.store,
      chats: this.chats,
      runtimes: this.runtimes,
      now: () => this.now(),
      account: (chat) => this.accounts.get(chat.accountId),
      adapterOf: (a) => this.adapters[a.provider],
      ownCli: (id) => this.ownCli(id),
      holds: (chat) => {
        const account = this.accountOf(chat);
        const { id, taskId } = chat;
        if (account.auth || this.cannotRun(account) || this.doneText(chat) || (taskId && this.setups.has(taskId))) return true;
        return this.heldByMerge(chat) || this.shells.has(id) || this.atLimit.holdsStart(id) || this.atLimit.isAtLimit(id) || this.screens.isOpen(id);
      },
      end: (chat) => this.endIdle(chat),
      who: (chat) => this.who(chat.id, chat),
      log: (line) => this.log(line),
    });
    for (const acc of this.accounts.values()) {
      try {
        if (recoverPendingSharing(acc, this.home)) {
          this.log(`recovered pending sharing for ${acc.id} (${acc.provider})`);
        }
      } catch (err) {
        this.log(`sharing recovery failed for ${acc.id} (${acc.provider}): ${appError(err)}`);
      }
    }
    const unborn = Both.forget(this.store);
    for (const p of this.store.listProjects()) (p.removedAt ? this.removedProjects : this.projects).set(p.id, this.sized(p));
    for (const p of this.projects.values()) this.dropOldTrust(p);
    const { unreadable } = this.store; // what belongs to one of these is out of sight with it, and is not written
    for (const t of this.store.listTasks()) {
      // Tasks stored before worktrees existed lack these fields.
      const project = this.projects.get(t.projectId);
      (this.removedProjects.has(t.projectId) || unreadable.has(t.projectId) ? this.removedTasks : this.tasks).set(t.id, { ...t, ...(t.status === 'suggested' ? {} : { reason: withoutWait(t.reason) }), baseBranch: t.baseBranch ?? project?.baseBranch ?? 'main', codeWorktreePath: t.codeWorktreePath ?? null, log: t.log ?? [] });
    }
    this.unheard.start();
    this.branches.start();
    for (const r of this.store.listRules()) this.rules.set(scopeKey(r.scope), { ...r, mayPublish: r.mayPublish ?? null, localFirst: r.localFirst ?? null, askOutside: r.askOutside ?? null, handover: r.handover ?? null }); // stored before these fields
    for (const l of this.store.listLimits()) if (this.accounts.has(l.accountId) && l.reported !== false) this.readings.load(l);
    // After a restart no chat process runs: every chat is loaded as it was left, and nothing is started.
    const stored = this.store.listChats();
    for (const c of stored) if (byOther(c)) c.startedBy ??= null; // stored before the app marked them
    for (const top of ringTops(stored)) {
      this.log(`${this.who(top.id, top)} was managed by a chat that it manages itself: it stands alone now`);
      top.parentId = null;
    }
    this.chatsComeBack(stored);
    // The app ended while a chat went on here (takeOver): its project is the user's too, else he could not answer for it.
    for (const { found, removedAt, projectId } of stored) {
      const project = this.projects.get(projectId);
      if (found || removedAt || !project?.found) continue;
      project.found = false;
      this.store.putProject(project);
    }
    const used = stored.some((c) => c.found) ? this.store.usedChats() : null;
    const cutByEnd: Chat[] = [];
    for (const chat of stored) {
      chat.removedAt ??= null; // chats stored before Remove lack it
      if (chat.found) this.sinceOlderVersion(chat, used!.has(chat.id));
      const last = this.store.lastTranscriptItem(chat.id);
      // Nobody can answer what its last CLI asked: it must not stand in front of what the next one asks.
      const asked = chat.found ? [] : this.store.openPermissions(chat.id).filter((id) => !id.startsWith(PAIR));
      const closeAsked = () => asked.forEach((requestId) => this.store.appendTranscript(chat.id, this.iso(), { type: 'permission_closed', requestId }));
      if (chat.removedAt || chat.leftAt || this.removedProjects.has(chat.projectId) || unreadable.has(chat.projectId) || unreadable.has(chat.taskId ?? '')) {
        closeAsked();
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
      const asksFirst = chat.state === 'starting' && !!chat.asksTrust && !chat.runs && !chat.openElsewhere;
      // Unless an agent of its still worked and waited for an answer: that was cut.
      const between = ['waiting_for_chat', 'needs_permission'].includes(chat.state) && last?.type === 'turn_end' && !last.open?.length;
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
        cutByEnd.push(chat);
        this.log(`${this.who(chat.id, chat)} was cut off in its turn when the app or its engine ended`);
      } else if ((chat.state === 'account_limit' && !chat.limitResetsAt) || chat.state === 'starting') {
        // Without a reset time the next turn finds out again. A start had no turn yet.
        if (chat.state === 'account_limit') this.atLimit.drop(chat);
        chat.state = 'idle';
      }
      closeAsked(); // behind the turn's end, as when a turn ends with it open: so it stands there that nobody answered
      chat.waitingFor = null;
      if (chat.state !== 'account_limit') {
        chat.limitResetsAt = null;
        chat.limitModel = null;
      }
      chat.step = null;
      this.endedAgents.show(chat);
      chat.quietSince = null;
      chat.stopping = false;
      const project = this.projects.get(chat.projectId);
      if (asksFirst && project && !trusts(project)) {
        chat.state = 'starting'; // it goes on asking (asksFirst): only his Trust starts it, as before the end
        this.runtime(chat.id);
      } else {
        chat.screenWaits = null;
        delete chat.asksTrust;
      }
      chat.runs = null;
      // Stopped before the time was kept: what the user says from now on is after it.
      if (chat.state === 'stopped') chat.stoppedAt ??= new Date(this.now()).toISOString();
      // Chats stored before the full-size view lack these.
      chat.commands ??= [];
      chat.imageInput ??= this.accounts.get(chat.accountId)?.provider === 'claude' ? true : null;
      this.store.putChat(chat);
      this.chats.set(chat.id, chat);
      // The engine was killed while a command ran: what it printed is lost.
      if (chat.shell) this.shellEnded(chat, { exitCode: null, ended: 'The app closed', text: '' });
      this.atLimit.load(chat);
    }
    for (const id of this.projects.keys()) this.lineUpTrust(id); // the chat that held the question may be one that asks no more
    if (unreadable.size) this.tellUnreadable([...unreadable]);
    this.freeTeams(this.chats.values());
    this.policy.start(options.policyCheckMs);
    for (const m of this.store.messagesWithStatus(['queued'])) {
      if ((m.kind === 'ask' || m.kind === 'tell') && this.onlyAnswers(this.chats.get(m.from) ?? this.removed.get(m.from))) this.store.putMessage({ ...m, status: 'failed', statusReason: ORDER_DROPPED });
    }
    void processStart(process.pid).then((at) => (this.ownStart = at));
    const [left, ofMixes, ofSetups, ofBoth]: [ChatPid[], ChatPid[], ChatPid[], ChatPid[]] = [[], [], [], []];
    for (const p of this.store.listProcesses()) (p.chatId.startsWith(OF_MIX) ? ofMixes : p.chatId.startsWith(OF_SETUP) ? ofSetups : p.chatId.startsWith(OF_BOTH) || unborn.has(p.chatId) ? ofBoth : left).push(p);
    this.both.start(Promise.all(ofBoth.map((p) => this.endLeftover(p))));
    for (const p of ofMixes) this.mixes.left(p.chatId.slice(OF_MIX.length), this.endLeftover(p));
    for (const p of ofSetups) this.setupLeft(p.chatId.slice(OF_SETUP.length), this.endLeftover(p));
    // One that was turned off while its folder was on its way out when the last engine ended.
    for (const p of this.projects.values()) this.switchesOff(p);
    this.started.readCuts(left, () => this.closing, (err) => this.log(`reading what an engine that died left running failed: ${appError(err)}`));
    // What was on its way when the engine stopped. A restart spends no tokens, so nothing is started now: what no chat
    // has read goes in front of its next turn. A delivered ask whose answer never came was cut with its target's turn: it
    // failed, and the asker reads a note on its next turn instead of being woken.
    const note = (m: Message, text: string) =>
      this.store.putMessage({ id: randomUUID(), from: 'app', to: m.from, kind: 'note', text, replyTo: m.id, status: 'queued', reason: null, at: new Date(this.now()).toISOString() });
    for (const chat of [...this.chats.values(), ...this.removed.values()]) {
      const stays = this.undoPendingCopy(chat.id);
      if (stays) this.store.appendTranscript(chat.id, new Date(this.now()).toISOString(), { type: 'note', text: stays });
    }
    for (const chat of this.chats.values()) {
      this.settleFork(chat);
      const queue = this.waiting(chat.id);
      if (chat.asksTrust) for (const d of queue) d.restored = !!d.shell || !!d.quiet; // his Trust sends it, as before the end; what his command printed starts no turn, nor does a correction
      if (queue.length) this.runtime(chat.id).queue = queue;
      const passed = queue.length ? this.store.messagesPassed(chat.id) : null;
      for (const d of queue) {
        const m = this.store.getMessage(d.messageId!)!;
        if (passed!.has(m.id)) {
          // It goes to the chat again: rather twice than never, and its sender has no reply yet.
          this.runtime(chat.id).shown.add(m.id);
          if (!d.shell && !slashName(d.text)) d.text = `${GIVEN_BEFORE}\n${d.text}`;
        }
        const from = this.chats.get(m.from) ?? this.removed.get(m.from);
        if (m.kind !== 'ask' || !from) continue;
        // Its answer wakes the asker, as a ticket's does; not one that was stopped or crashed.
        d.waiter = { id: m.id, from: from.id, to: chat.id, messageId: m.id, question: false, silent: false, resumes: [], call: null, timer: null, done: false, parked: true };
        if (from.state === 'stopped' || from.state === 'crashed') d.waiter.late = true;
        this.runtime(from.id)[d.waiter.late ? 'left' : 'outgoing'].push(d.waiter);
        if (d.waiter.late || this.removed.has(from.id) || this.notesOn(m).length) continue;
        note(m, `Your ask to "${chat.name}" still waits: it reads it with its next turn, and the answer then comes to you as a new message. You asked: ${cutTo(m.text, 300)}`);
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
        note(m, `${m.kind === 'ask' ? 'Your ask' : 'Your message'} to ${to ? `"${to.name}"` : unreadable.has(m.to) ? 'a chat' : 'the user'} was lost when the app closed${this.onlyAnswers(this.chats.get(m.from)) ? '' : '; ask again if you still need it'}. It said: ${cutTo(m.text, 300)}`);
      });
    }
    this.tally = new Tally({
      store: this.store,
      now: () => this.now(),
      chat: (id) => this.chats.get(id) ?? this.removed.get(id),
      chats: () => this.chats.values(),
      tasks: this.tasks,
      provider: (id) => this.accounts.get(id)?.provider,
      sessionFile: (id, sessionId, cwd) => {
        const account = this.accounts.get(id);
        return (account && this.adapters[account.provider]?.sessionFile?.(account, sessionId, cwd)) ?? null;
      },
      emit: (event) => this.emit(event),
      log: (line) => this.log(line),
      busy: () => this.finder.reads,
    });
    this.tally.cutByEnd(cutByEnd);
    this.unheard.countCut();
    this.onEvent((e) => this.tally.hears(e));
    // A tell that still waits, or that a turn read which a limit cut, gets its reply later. Nothing comes of any other one.
    for (const [id, state] of listOf(saved(this.store, 'owedTells'), isOwed)) {
      const m = this.store.getMessage(id);
      const chat = m && this.chats.get(m.to);
      if (!chat || !['queued', 'delivered'].includes(m.status)) continue;
      const r = this.runtime(chat.id);
      if (m.status === 'queued' || this.atLimit.goesOnAlone(chat, r)) r.toldBy.set(id, state);
      else if (this.chats.has(m.from)) note(m, `The app closed before "${chat.name}" had replied to your message, so no reply comes: ask it where things stand if you still need one. It said: ${m.text.slice(0, 300)}`);
    }
    this.keepTold();
    for (const p of this.emptyFound()) this.dropProject(p);
    this.words.start([...this.chats.values(), ...this.removed.values()]);
    const read = this.finder.start(); // first: what it read serves the follower's look too
    this.search.start(read);
    if (this.finder.reads) void read.then(() => !this.closing && this.emit({ type: 'open_chats_read' }));
    // What a CLI started ends with it, so the app looks once before that.
    const seen = Promise.race([this.finder.look(), new Promise((resolve) => setTimeout(resolve, LEFT_LOOK_MS).unref())]);
    for (const l of left) {
      const r = this.runtime(l.chatId);
      r.killed = Promise.all([r.killed, this.whileEnding(l.chatId, seen.then(() => this.endLeftover(l)))]);
    }
    this.outside.start();
    this.called.start();
    this.sameWork.start();
    this.watching.start();
    this.agentJobs.start();
    void seen.then(() => this.called.cut());
    this.links.start();
    this.taskChecks.start();
    this.peers.resume();
    void this.pastOfEarlierImports();
    void this.betterNames().catch((err: unknown) => this.log(`naming the chats from outside failed: ${appError(err)}`));
  }

  /* ---------- wiring ---------- */

  // Ends a CLI or a shell command that an engine which died left running, unless its pid belongs to another process by now.
  // One whose engine still lives is that engine's: this data is a copy of its data. A shell may be gone while what it started
  // in the background runs on in its group: that is ended only when one of the group carries that engine's mark, because the
  // number can belong to another program's group by now. False: its engine lives.
  private async endLeftover({ chatId, pid, startedAt, engine }: ChatPid): Promise<boolean> {
    if ((await processStart(engine.pid)) === engine.startedAt) return false;
    const started = await processStart(pid);
    // Kept before ps had answered: it ran at that time, so a process with its number that began later is another one.
    const keptAt = startedAt.endsWith('Z') ? Date.parse(startedAt) : null;
    const before = started && keptAt !== null ? keptAt - Date.parse(`${started} UTC`) : null;
    const isIt = before === null ? started === startedAt : before >= 0 && before < PID_KEPT_MS;
    if (started ? isIt : await startedBy(engine.pid, pid)) {
      this.log(`ending the CLI or shell command of ${this.who(chatId)} (pid ${pid}), left by an engine that died`);
      await killTree({ pid });
    } else if (!started && isPidAlive(-pid)) this.log(`a group ${pid} runs on: it had the number of a command of ${this.who(chatId)}, but nothing shows that the app started it`);
    if (!this.closing) this.forgetPid(pid);
    return true;
  }

  setMcpBase(base: string): void {
    this.mcpBase = base.replace(/\/$/, '');
  }

  onEvent(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // An event as the windows get it. A line of a transcript can be a megabyte long, and was made into JSON to be stored.
  textOf(event: EngineEvent): string {
    if (event.type === 'agents') this.toldAgents.set(event.chatId, this.chats.get(event.chatId)?.agents);
    if (event.type === 'chat') {
      // A chat is told at each step, and its agents can be three hundred: only when they are not the ones told last.
      const { agents, ...chat } = event.chat;
      if (agents && this.toldAgents.get(chat.id) === agents) return JSON.stringify({ type: 'chat', chat, sameAgents: true });
      this.toldAgents.set(chat.id, agents);
    }
    if (event.type !== 'transcript') return JSON.stringify(event);
    const { chatId, seq, at, item } = event.event;
    return `{"type":"transcript","event":{"chatId":${JSON.stringify(chatId)},"seq":${seq},"at":${JSON.stringify(at)},"item":${this.store.itemText(item)}}}`;
  }

  // The same for a window of another protocol, which may know no news in parts.
  forOldWindow(event: EngineEvent): EngineEvent {
    if (event.type === 'live') {
      const { chatId, kind } = event.live;
      return { type: 'live', live: { chatId, kind, text: this.runtimes.get(chatId)?.live.get(kind)?.sent ?? '' } };
    }
    if (event.type !== 'chat' && event.type !== 'commands') return event;
    const id = event.type === 'chat' ? event.chat.id : event.chatId;
    const chat = this.chats.get(id) ?? this.removed.get(id);
    return chat ? { type: 'chat', chat } : event;
  }

  private readonly endedAgents: EndedAgents;
  private readonly toldAgents = new Map<Id, Chat['agents']>(); // the list of each chat as the windows have it

  private emit(event: EngineEvent): void {
    if (event.type === 'chat' || event.type === 'agents' || event.type === 'message' || event.type === 'task') this.lookSoon();
    if (event.type === 'snapshot') return [event, ...this.liveNow()].forEach((e) => this.emitNow(e)); // it begins the window anew
    if (event.type !== 'chat') return this.emitNow(event);
    const { commands, ...chat } = event.chat;
    this.emitNow({ type: 'chat', chat });
    if (!commands || commands === this.toldCommands.get(chat.id)) return;
    this.toldCommands.set(chat.id, commands);
    this.emitNow({ type: 'commands', chatId: chat.id, commands });
  }

  // Of a chat or a task that is only being made nothing goes out (both.ts).
  private isHidden(event: EngineEvent): boolean {
    if (event.type === 'chat') return this.both.hides(event.chat.id);
    if (event.type === 'task') return this.both.hides(event.task.id);
    if (event.type === 'transcript') return this.both.hides(event.event.chatId);
    if (event.type === 'live') return this.both.hides(event.live.chatId);
    if (event.type === 'rules') return event.rules.scope.level === 'task' && this.both.hides(event.rules.scope.taskId);
    return 'chatId' in event && this.both.hides(event.chatId);
  }

  private emitNow(event: EngineEvent): void {
    if (this.both && this.isHidden(event)) return;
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

  // The accounts that accounts.json lists. Returns those that are new.
  private takeAccounts(entries: AccountEntry[]): Account[] {
    const listed = new Set(entries.map(accountKey));
    const before = new Set(this.store.accountKeys().map((r) => r.id));
    const added = entries.flatMap((entry) => {
      const id = this.idFor(entry, listed);
      const account = this.addAccount(entry, id);
      if (account) this.unhideAccount(normalizedAccountKey(entry, this.home));
      return account ?? [];
    });
    const known = this.store.accountKeys().filter((r) => before.has(r.id));
    const walls = serializeSharingConsent(this.sharingConsent);
    this.sharingConsent = wallsByAccount(this.sharingConsent, new Map(known.map((r) => [r.id, normalizedAccountKey(accountOfKey(r.key), this.home)])));
    if (serializeSharingConsent(this.sharingConsent) !== walls) this.store.putSetting('sharingConsent', serializeSharingConsent(this.sharingConsent));
    return added;
  }

  // The ID an account had before: under the same key, else the one of its folder, when accounts.json spelled that another
  // way then. Not an ID that another line of the file has.
  private idFor(entry: Pick<AccountEntry, 'provider' | 'configDir'>, listed: ReadonlySet<string>): Id | undefined {
    const exact = this.store.accountIdForKey(accountKey(entry));
    if (exact) return exact;
    const same = this.store.accountKeys().filter((r) => !listed.has(r.key) && sameAccount(accountOfKey(r.key), entry, this.home));
    return (same.find((r) => this.accounts.has(r.id)) ?? same.find((r) => this.removedAccounts.has(r.id)) ?? same.at(-1))?.id;
  }

  // Chats whose account the app has no longer, although another account has its folder now: they go on there. Not one
  // that is there already: two accounts with one folder both show its chats. "Keep separate" goes with them.
  private chatsComeBack(chats: Chat[]): void {
    const lost = new Set(chats.flatMap((c) => [c.accountId, c.runsOn ?? c.accountId]).filter((id) => !this.accounts.has(id)));
    if (!lost.size) return;
    const here = new Set(chats.map((c) => `${c.accountId} ${c.sessionId}`));
    for (const { id, key } of this.store.accountKeys()) {
      const account = lost.has(id) && [...this.accounts.values()].find((a) => sameAccount(a, accountOfKey(key), this.home));
      if (!account) continue;
      const goes = (c: Chat) => {
        const there = `${account.id} ${c.sessionId}`;
        if (c.accountId !== id || (c.sessionId && here.has(there))) return false;
        here.add(there);
        return true;
      };
      const [back, ran] = [new Set(chats.filter(goes)), chats.filter((c) => c.runsOn === id)];
      if (!back.size && !ran.length) continue;
      const wall = this.consentFor(id);
      if (wall?.separate && !this.isAccountSeparate(account.id)) {
        this.sharingConsent = { version: 1, accounts: { ...this.sharingConsent.accounts, [`id:${account.id}`]: { ...wall, accountId: account.id } } };
        this.store.putSetting('sharingConsent', serializeSharingConsent(this.sharingConsent));
      }
      for (const chat of new Set([...back, ...ran])) {
        if (back.has(chat)) chat.accountId = account.id;
        if (chat.runsOn === id) chat.runsOn = account.id;
        this.saveChat(chat);
      }
      this.log(`${account.name}: ${back.size} chat(s) of an account with the same folder go on here`);
    }
  }

  // An account of accounts.json, as the engine keeps it; an account it has already keeps its id, and takes name, look and
  // the spelling of its folder from the entry. Returns it when it is new.
  private addAccount(entry: AccountEntry, id?: Id): Account | null {
    const key = accountKey(entry);
    const known = id ? this.accounts.get(id) : undefined;
    if (known) {
      const respelled = known.configDir !== entry.configDir;
      Object.assign(known, { name: entry.name, configDir: entry.configDir, look: entry.look, ...(entry.local ? { local: entry.local } : {}) });
      if (respelled) this.store.putAccount(key, { ...known, auth: null });
      return null;
    }
    if (entry.provider === 'grok' && !id && !this.grok.on) return null; // written into accounts.json by hand
    if (entry.provider === 'codex' && !id && !this.codex.on) return null; // written into accounts.json by hand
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
    if (this.beforeRescan) await this.beforeRescan();
    if (this.rescan) {
      const added = this.takeAccounts(this.rescan(this.hiddenAccountKeys()));
      for (const a of added) this.log(`found a new account: ${a.name}`);
      if (added.length) this.chatsComeBack([...this.chats.values(), ...this.removed.values()]);
      for (const a of this.accounts.values()) this.emit({ type: 'account', account: a });
    }
    await this.probeAccounts();
    this.emitSetup();
    return [...this.accounts.values()];
  }

  /* ---------- guided setup, account sharing and cross-account isolation ---------- */

  // Also of an account that is gone from accounts.json: its chats are still there.
  private consentFor(accountId: Id): AccountConsentRecord | undefined {
    const account = this.accounts.get(accountId) ?? this.removedAccounts.get(accountId);
    if (!account) return consentOf(this.sharingConsent, accountId, null);
    const name = `${account.provider} ${account.configDir}`;
    let key = this.accountKeys.get(name);
    if (key === undefined) {
      if (!this.accountKeys.size) setImmediate(() => this.accountKeys.clear());
      this.accountKeys.set(name, (key = normalizedAccountKey(account, this.home)));
    }
    return consentOf(this.sharingConsent, accountId, key);
  }

  private accountGroup(accountId: Id): string {
    return accountGroupOf(accountId, this.consentFor(accountId));
  }

  private isAccountSeparate(accountId: Id): boolean {
    return this.consentFor(accountId)?.separate === true;
  }

  private canChatsTalk(aId: Id, bId: Id): boolean {
    return !this.policy.crossing(aId, bId) && accountsCanTalk(aId, bId, this.chatsCrossAccount, (id) => this.accountGroup(id));
  }

  // Single gate for putting any chat's name, text or relationship into another chat (or into a brief for viewerAccountId).
  private visiblePeer(viewerAccountId: Id, peer: Chat | Id | null | undefined): Chat | undefined {
    if (!peer) return undefined;
    const chat = typeof peer === 'string' ? (this.chats.get(peer) ?? this.removed.get(peer)) : peer;
    if (!chat || this.both.hides(chat.id)) return undefined;
    return this.wallBetween(viewerAccountId, chat) ? undefined : chat;
  }

  // The chat that manages it, where this account may see that one. One that the app only shows started it, but manages
  // nothing: it takes no messages.
  private masterOf(viewerAccountId: Id, chat: Chat): Chat | undefined {
    const up = this.visiblePeer(viewerAccountId, chat.parentId);
    return up?.found ? undefined : up;
  }

  private visibleParts(viewerAccountId: Id, parts: MessagePart[]): MessagePart[] {
    const sees = (id: Id) => !!this.visiblePeer(viewerAccountId, id);
    return parts.flatMap((p) => (p.about.every(sees) && (!p.any || p.any.some(sees)) ? [p] : p.instead ? [{ about: [], text: p.instead }] : []));
  }

  // Does a wall stand between this account and any other account or chat? Then what does not say which chat it came from may be from
  // there. An account that was removed counts, and a chat found outside with the account that it runs on, or with any when nobody knows it.
  private hasWall(accountId: Id): boolean {
    if ([...this.accounts.keys(), ...this.removedAccounts.keys()].some((id) => this.wallBetween(accountId, id))) return true;
    const chats = new Map([...this.chats.values(), ...this.removed.values()].map((c) => [`${c.accountId} ${usedAccount(c)}`, c])); // one of each kind says it
    return [...chats.values()].some((c) => this.wallBetween(accountId, c));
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
    return !this.policy.moving(aId, bId) && accountsCanMove(aId, bId, (id) => this.accountGroup(id));
  }

  private chatWallReason(fromAccountId: Id, toAccountId: Id): string | null {
    if (this.canChatsTalk(fromAccountId, toAccountId)) return null;
    const company = this.policy.crossing(fromAccountId, toAccountId);
    if (company) return company;
    if (this.isAccountSeparate(fromAccountId) || this.isAccountSeparate(toAccountId)) {
      return 'one of the accounts is kept separate';
    }
    return 'chats talking across accounts is off';
  }

  // The same between two chats, or an account and one. A chat whose account nobody knows may be on any: no wall may stand
  // between any of those and the other side.
  private wallBetween(a: Chat | Id, b: Chat | Id): string | null {
    const pair = this.firstPair(a, b, (x, y) => !this.canChatsTalk(x, y));
    return pair && this.chatWallReason(...pair);
  }

  // Who is or was in the task, also those off the map, and who suggested it: its name is that chat's text.
  private chatsOf(task: Task): Chat[] {
    return [...this.chats.values(), ...this.removed.values()].filter((c) => c.id === task.suggestedBy || c.taskId === task.id || c.tasks?.some((t) => t.id === task.id));
  }

  // Whom a line that names this task tells the reader about (MessagePart.about): nobody when it is in the task itself.
  private aboutTask(reader: Chat, task: Task, its = this.chatsOf(task)): Id[] {
    return reader.taskId === task.id ? [] : its.map((c) => c.id);
  }

  // The one rule of the wall for tasks: a chat sees the task that it is in, and each one where no wall stands between it and
  // any of these chats. Any other is for it as if it were not there. The user may put any chat into any task.
  private seesTask(reader: Chat, task: Task): boolean {
    return reader.taskId === task.id || this.chatsOf(task).every((c) => !this.wallBetween(reader, c));
  }

  // Only what Keep separate says, whether chats talk across accounts or not: for what the app itself shows or takes over.
  private keptApart(a: Side, b: Side): [Id, Id] | null {
    return this.firstPair(a, b, (x, y) => !accountsCanMove(x, y, (id) => this.accountGroup(id)));
  }

  private firstPair(a: Side, b: Side, is: (x: Id, y: Id) => boolean): [Id, Id] | null {
    const all = [...this.accounts.values(), ...this.removedAccounts.values()];
    const others = accountsBehind(b, all);
    for (const x of accountsBehind(a, all)) for (const y of others) if (is(x, y)) return [x, y];
    return null;
  }

  // A chat that goes on in the app runs on the account of its folder: what was said in the Claude app on another one, or on
  // one that nobody knows, comes along.
  private assertNoWallToFolder(side: Exclude<Side, Id>, name: string): void {
    const used = this.accountConfig(usedAccount(side) ?? '')?.name;
    const where = used ? `"${name}" runs on ${used} in the Claude app` : `The app does not know on which account "${name}" runs in the Claude app`;
    const moves = this.firstPair(side, side.accountId, (x, y) => !!this.policy.moving(x, y));
    if (moves) throw new Error(`${where}, and ${this.policy.moving(...moves)}.`);
    const pair = this.keptApart(side, side.accountId);
    if (!pair) return;
    const id = pair.find((x) => this.isAccountSeparate(x))!;
    const apart = this.accountConfig(id)?.name;
    const back = this.accounts.has(id) ? '' : `add ${apart} back to the app and `;
    throw new Error(`${where}, and ${apart} is kept separate. Go on with it in the Claude app, or ${back}turn off "Keep it separate from the other accounts" for ${apart} in Settings.`);
  }

  // The same for a chat of the app, which may have gone on in the Claude app since it last ran here.
  private async assertRanHere(chat: Chat): Promise<void> {
    const account = this.accounts.get(chat.accountId);
    if (!account || !chat.sessionId) return;
    const runsOn = await this.adapters[account.provider]?.ranOn?.([...this.accounts.values()], account, chat.sessionId, chat.cwd).catch(() => null);
    if (runsOn !== undefined) this.assertNoWallToFolder({ accountId: account.id, found: 'claude_app', runsOn }, chat.name);
  }

  private moveWallReason(fromAccountId: Id, toAccountId: Id): string | null {
    if (this.canAccountsMove(fromAccountId, toAccountId)) return null;
    const company = this.policy.moving(fromAccountId, toAccountId);
    return company ? `Refused: ${company}.` : 'Cannot move chats across a separate account.';
  }

  setupState(): SetupState {
    const accounts: SetupState['accounts'] = {};
    for (const acc of this.accounts.values()) {
      accounts[acc.id] = inspectAccountSharing(acc, this.home, this.consentFor(acc.id), this.setupCompletedAt);
    }
    return {
      completedAt: this.setupCompletedAt,
      openedAt: this.setupOpenedAt,
      chatsCrossAccount: this.chatsCrossAccount && this.policy.acrossAccounts,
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
    const tells = m.parts?.flatMap((p) => p.about) ?? (m.from !== 'app' ? [m.from] : asked && asked.from !== reader.id ? [asked.from, asked.to] : []);
    for (const id of tells) {
      const chat = this.chats.get(id) ?? this.removed.get(id);
      if (chat && this.wallBetween(reader, chat)) return chat;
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
      const wall = this.wallBetween(chat, other)!;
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
        if (parts.length) {
          const text = parts.map((p) => p.text).join('').trim();
          const { id } = this.newMessage({ from: m.from, to: chat.id, kind: m.kind, status: 'queued', text, parts, ...(m.byApp ? { byApp: true } : {}) });
          if (d && m.byApp) instead = { ...d, text: `[From the app] ${text}`, messageId: id }; // it still gets its turn
        }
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
    // Most often no wall stands anywhere, and when an account is full, many chats move at once.
    if (this.chatsCrossAccount && this.policy.acrossAccounts && [...this.accounts.keys(), ...this.removedAccounts.keys()].every((id) => this.accountGroup(id) === 'default')) return;
    this.called.prune();
    const asks = new Map<Id, AskRec[]>(); // by who is asked
    for (const x of this.runtimes.values()) for (const rec of [...x.outgoing, ...x.left]) asks.set(rec.to, [...(asks.get(rec.to) ?? []), rec]);
    for (const target of this.chats.values()) {
      const tr = this.runtimes.get(target.id);
      if (!tr) continue;
      for (const [reqId, pair] of [...tr.pairs]) {
        const peer = this.chats.get(pair.to);
        if (peer && !this.canChatsTalk(target.accountId, peer.accountId)) this.closePair(tr, reqId, why.replace(/\.$/, ''));
      }
      const held = this.atLimit.cutTurn(target.id);
      const recs = new Set([
        ...[tr, ...(held ? [held] : [])].flatMap((x) => [...x.turnWaiters, ...x.questions, ...x.during.map((y) => y.rec)]),
        ...[...tr.jobs, ...(held?.activeJobs ?? [])].flatMap((j) => j.askers),
        ...tr.queue.flatMap((d) => d.waiter ?? []),
        ...(asks.get(target.id) ?? []),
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
    const id = this.idFor(entry, new Set([...this.accounts.values()].map(accountKey)));
    this.unhideAccount(normalizedAccountKey(entry, this.home));
    this.addAccountFile(entry);
    const account = this.addAccount(entry, id) ?? this.accounts.get(this.store.accountIdForKey(accountKey(entry))!)!;
    this.emit({ type: 'account', account });
    this.chatsComeBack([...this.chats.values(), ...this.removed.values()]);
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
    if (target.newAccount.provider === 'local' || target.newAccount.provider === 'grok' || target.newAccount.provider === 'codex') throw new Error('An account that shares nothing is added directly, not queued for sharing.');
    const name = target.newAccount.name.trim();
    if (!name || name.length > 60) throw new Error('An account needs a name of 1 to 60 characters.');
    const bad = nameProblem(name);
    if (bad) throw new Error(bad);
    const isGemini = target.newAccount.provider === 'gemini';
    const slugName = isGemini ? geminiAccountSlug(name) : claudeAccountSlug(name);
    const dir = path.join(this.home, `${isGemini ? '.gemini-' : '.claude-'}${slugName}`);
    // Made by an Apply that then stopped at another account: trying again goes on with it.
    const made = [...this.accounts.values()].find((a) => nameKey(a.name) === nameKey(name) && sameAccount(a, { provider: target.newAccount!.provider, configDir: dir }, this.home));
    if (made) return this.resolvePlanTarget({ ...target, accountId: made.id });
    if (existsSync(dir)) assertAccountFolder(isGemini ? 'gemini' : 'claude', dir, this.home);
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

  // A new account can get the folder of one that the app had, or has from an Apply that then stopped. "Keep separate" of
  // that one stays: the user turns it off at the account, not by adding it. One that the user chose for by itself, in the
  // same review, is no new account.
  private newAsKept(targets: SharingPlanTarget[]): SharingPlanTarget[] {
    const chosen = new Set(targets.map((t) => t.accountId));
    return targets.map((t) => {
      if (t.accountId) return t;
      const { account, existing } = this.resolvePlanTarget(t);
      if (existing && chosen.has(existing.id)) throw new Error(`Another account is already called "${existing.name}".`);
      const had = this.store.accountKeys().filter((r) => sameAccount(accountOfKey(r.key), account, this.home));
      const separate = ['', ...had.map((r) => r.id)].some((id) => consentOf(this.sharingConsent, id, normalizedAccountKey(account, this.home))?.separate);
      return separate ? { ...t, choices: { ...t.choices, separate } } : t;
    });
  }

  // The plan as the window gets it: a wall that goes up or down after the review makes it stale, as a changed file does.
  private reviewed(plan: SharingPlan): SharingPlan {
    const walls = [...this.accounts.keys()].filter((id) => this.isAccountSeparate(id)).sort();
    return { ...plan, fingerprint: `${plan.fingerprint} ${walls.join(' ')}` };
  }

  private planSharingTargets(asked: SharingPlanTarget[], chatsCrossAccount?: boolean): SharingPlan[] {
    const targets = this.newAsKept(asked);
    const cross = chatsCrossAccount ?? this.chatsCrossAccount;
    const files = this.filesAfter(targets);
    return targets.map((t) => {
      const { account, existing, isNew } = this.resolvePlanTarget(t);
      const current = {
        separate: existing ? this.isAccountSeparate(existing.id) : false,
        handover: existing ? this.appHandoverIncludes(existing.id) : false,
        chatsCrossAccount: this.chatsCrossAccount,
      };
      return this.reviewed(planSharing(account, t.choices, this.home, { chatsCrossAccount: cross, isNew, current, acrossWall: filesAcrossWall(account, files, this.home) }));
    });
  }

  // Which account uses files of the main one once these targets are applied: as chosen, and of the others as it is on disk.
  private filesAfter(targets: SharingPlanTarget[]): AccountFiles[] {
    const chosen = targets.map((t): AccountFiles => {
      const { separate, ...choices } = t.choices;
      return { account: this.resolvePlanTarget(t).account, choices: separate ? { settings: false, tools: false, sessions: false, separate } : { ...choices, separate } };
    });
    const others = [...this.accounts.values()].filter((a) => a.provider !== 'local' && !chosen.some((c) => c.account.id === a.id));
    return [
      ...others.map((account): AccountFiles => {
        const s = inspectAccountSharing(account, this.home, this.consentFor(account.id), this.setupCompletedAt);
        return { account, choices: { settings: s.settings.on, tools: s.tools.on, sessions: s.sessions.on, separate: s.separate } };
      }),
      ...chosen,
    ];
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
    asked: { target: SharingPlanTarget; fingerprint: string }[],
    chatsCrossAccount?: boolean,
    completeSetup?: boolean,
  ): Promise<ApplySharingResult> {
    const kept = this.newAsKept(asked.map((r) => r.target));
    const requests = asked.map((r, i) => ({ ...r, target: kept[i]! }));
    if (!this.policy.acrossAccounts) chatsCrossAccount = undefined; // the window sends what holds; the user's own choice stays
    for (const { target } of requests) if (target.newAccount) this.policy.accountName(target.newAccount.name, null, target.newAccount.provider);
    const cross = chatsCrossAccount ?? this.chatsCrossAccount;
    const files = this.filesAfter(requests.map((r) => r.target));
    const resolved = requests.map((req) => {
      const info = this.resolvePlanTarget(req.target);
      const current = {
        separate: info.existing ? this.isAccountSeparate(info.existing.id) : false,
        handover: info.existing ? this.appHandoverIncludes(info.existing.id) : false,
        chatsCrossAccount: this.chatsCrossAccount,
      };
      const fresh = planSharing(info.account, req.target.choices, this.home, { chatsCrossAccount: cross, isNew: info.isNew, current, acrossWall: filesAcrossWall(info.account, files, this.home) });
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

    if (resolved.some((r) => this.reviewed(r.fresh).fingerprint !== r.req.fingerprint)) {
      return {
        ok: false,
        stale: true,
        plans: resolved.map((r) => this.reviewed(r.fresh)),
        error: 'Files on disk changed since the preview. Review the updated list and apply again.',
      };
    }

    const blocked = resolved.map((r) => sharingBlocked(r.fresh)).find(Boolean);
    if (blocked) return { ok: false, stale: false, plans: resolved.map((r) => this.reviewed(r.fresh)), error: blocked };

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
              plans: (outcome.stale ? [outcome.freshPlan] : resolved.map((r) => r.fresh)).map((p) => this.reviewed(p)),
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
              plans: (outcome.stale ? [outcome.freshPlan] : resolved.map((r) => r.fresh)).map((p) => this.reviewed(p)),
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
    if (!adapter && (account.provider === 'codex' || account.provider === 'grok')) this.emit({ type: 'account', account: Object.assign(account, { installed: false }) }); // switched off: accountProblem says so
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
          // A CLI that lists none this time (a timeout) says nothing about those it had. A local server's list is what it has.
          models: probe.models.length || !probe.installed || probe.signedIn === false || account.provider === 'local' ? probe.models : account.models,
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
        this.readings.forget(account.id);
      }
      // Shown as soon as its own probe ends (agy can take a minute); labels it unified on others show again.
      const before = new Map([...this.accounts.values()].map((a) => [a.id, a.models.map((m) => m.label).join('\n')]));
      this.unifyModelLabels();
      this.fillContextWindows(account);
      for (const a of this.accounts.values()) {
        if (a === account || before.get(a.id) !== a.models.map((m) => m.label).join('\n')) this.emit({ type: 'account', account: a });
      }
      const probed = this.readings.probed(account);
      if (probed && account.signedIn === true && (wasSignedIn !== true || emailChanged)) {
        void probed.read.then(() => this.atLimit.accountBack(account, probed.atStart));
      }
    })();

    this.probeRuns.set(account.id, run);
    if (!opts?.force) this.activeProbes.set(account.id, { run, stop });
    return run;
  }

  // Aborts and awaits any in-flight /usage or background probe on an account before sign-out or on removal.
  private async abortAccountWork(accountId: Id): Promise<void> {
    this.readings.forget(accountId);
    const pending: Promise<void>[] = [];
    const reading = this.readings.abort(accountId);
    if (reading) pending.push(reading);
    const probe = this.activeProbes.get(accountId);
    if (probe) {
      probe.stop.abort();
      pending.push(Promise.race([probe.run, new Promise<void>((r) => setTimeout(r, 1_000).unref())]));
    }
    if (pending.length) await Promise.all(pending);
  }

  // Ends idle CLI processes on an account that just signed in again so their next turn starts with fresh credentials.
  private dropStaleIdleProcesses(accountId: Id): void {
    for (const chat of this.chats.values()) {
      if (chat.accountId !== accountId) continue;
      const r = this.runtimes.get(chat.id);
      if (!r?.proc || r.inTurn || this.atWork(r) || r.starting) continue;
      this.endIdle(chat);
    }
  }

  // Ends a CLI between turns. Its chat stays as it is: the next message starts one again in the same session, once this one is gone.
  private endIdle(chat: Chat): void {
    const r = this.runtime(chat.id);
    const proc = r.proc!;
    this.letGo(chat, r);
    r.killed = Promise.all([r.killed, this.end(chat.id, proc)]);
    this.saveChat(chat);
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

  // What a snapshot has of these, for who needs no more: the messages of a whole one are read from the disk.
  places(): Pick<AppState, 'accounts' | 'projects' | 'tasks' | 'chats' | 'ownScreen'> {
    return {
      accounts: [...this.accounts.values()],
      projects: [...this.projects.values()],
      tasks: [...this.tasks.values()].filter((t) => !this.both.hides(t.id)),
      chats: [...this.chats.values()].filter((c) => !this.both.hides(c.id)),
      ownScreen: this.ownScreen,
    };
  }

  snapshot(): AppState {
    const messages = this.store.newestMessages();
    return {
      protocolVersion: PROTOCOL_VERSION,
      ...this.places(),
      removedAccounts: [...this.removedAccounts.values()],
      limits: this.allLimits(),
      // A found one whose project the user removed only names old messages: the window lists the others as closed.
      removedChats: [...this.removed.values()].map((c) => (c.found && this.removedProjects.has(c.projectId) ? { ...c, found: null } : c)),
      messages,
      messagesHidden: Math.max(0, this.store.countMessages() - messages.length),
      pairs: this.links.list(),
      rules: [...this.rules.values()].filter((r) => r.scope.level !== 'task' || !this.both.hides(r.scope.taskId)),
      accountsFile: this.accountsFile,
      grokOn: this.grok.on,
      codexOn: this.codex.on,
      loopBrake: this.loopBrake,
      night: this.night.state,
      showOpenChats: this.showOpenChats,
      ...(this.finder.reads ? { readsOpenChats: true } : {}),
      openWith: this.opener?.offered(),
      apiKeySet: 'ANTHROPIC_API_KEY' in process.env,
      setup: this.setupState(),
      ...this.tally.state(),
      sameWork: this.sameWork.list,
      mixes: this.mixes.states(),
      policy: this.policy.state(),
      unheard: this.unheard.setting,
      branchLooks: this.branches.list,
      watches: this.watching.on,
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
    this.held.close();
    this.closing = true;
    this.gh?.shutdown();
    this.search.shutdown();
    this.outside.shutdown();
    this.called.shutdown();
    this.finder.shutdown();
    this.links.shutdown();
    const looked = Promise.all([this.sameWork.shutdown(), this.meanwhile?.shutdown(), this.taskChecks.shutdown(), this.unheard.shutdown(), this.branches.shutdown(), this.agentJobs.shutdown()]);
    this.lostEnds.shutdown();
    this.watching.shutdown();
    const both = this.within(this.both.shutdown(), this.stopTimeoutMs + 3_000); // before the CLIs: it ends that of a copy itself
    clearInterval(this.quietTimer);
    clearTimeout(this.looksSoon ?? undefined);
    this.policy.stop();
    for (const t of this.mergeTimers) clearInterval(t);
    this.readings.shutdown();
    this.tally.shutdown();
    const setupsStopped = Promise.all([this.stopSetups(), this.endShells(() => true, 'The app closed'), this.auth.shutdown(), recordEnds(this.store)]); // side by side with the chats' stops: both fit the app's shutdown budget
    await Promise.all(
      [...this.runtimes.entries()].map(async ([id, r]) => {
        if (this.both.hides(id)) return;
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
        clearTimeout(r.over?.timer ?? undefined);
        this.atLimit.closes(id);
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
    await Promise.all([setupsStopped, looked, both]);
    this.gitUnguarded();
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
  // Never rejects: the chat's next start and the quit wait for it.
  private async end(chatId: Id, proc: ChatProcess): Promise<void> {
    await this.whileEnding(chatId, this.endNow(chatId, proc));
    const chat = this.chats.get(chatId);
    try {
      if (chat) this.outside.ownTurnOver(chat);
    } catch (err) {
      this.log(`keeping where the turn of ${this.who(chatId)} ended failed: ${appError(err)}`);
    }
  }

  // Its process has ended. One that stays in the list does no harm: the next engine looks whether it is the same process.
  private forgetPid(pid: number | null | undefined): void {
    try {
      if (pid) this.store.dropProcess(pid);
    } catch (err) {
      this.log(`forgetting the ended process ${pid} failed: ${appError(err)}`);
    }
  }

  private async whileEnding(chatId: Id, ends: Promise<unknown>): Promise<void> {
    this.ending.set(chatId, (this.ending.get(chatId) ?? 0) + 1);
    await ends.finally(() => this.ending.set(chatId, this.ending.get(chatId)! - 1));
  }

  private ownCli(chatId: Id): 'none' | 'idle' | 'busy' {
    const r = this.runtimes.get(chatId);
    if (this.ending.get(chatId) || this.atLimit.isMoving(chatId)) return 'busy';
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
    this.forgetPid(proc.pid);
  }

  // Kept on disk, so the next engine can end this CLI or shell command if this one dies. Never rejects: on a full disk it is
  // written once there is room.
  private async rememberPid(chatId: Id, pid: number | null | undefined, runs: () => boolean): Promise<void> {
    if (!pid) return;
    // A setup command first without its start: ps takes a while, and the engine can be killed meanwhile. Not a chat's CLI:
    // its start says which process it is (started.ts).
    const early = chatId.startsWith(OF_SETUP) || chatId.startsWith(OF_MIX) ? new Date().toISOString() : '';
    const keep = (startedAt: string, engineStart: string) => this.store.putProcess({ chatId, pid, startedAt, engine: { pid: process.pid, startedAt: engineStart } });
    try {
      if (early && this.ownStart && !this.closing && !this.held.takesNoWrite()) keep(early, this.ownStart);
    } catch (err) {
      this.log(`keeping the number of a process failed: ${appError(err)}`);
    }
    const [startedAt, engineStart] = await Promise.all([processStart(pid), processStart(process.pid)]);
    while (engineStart && !this.closing && runs()) {
      try {
        // No start: a shell that is gone already, with what it started still running in its group.
        return keep(startedAt ?? early, engineStart);
      } catch (err) {
        this.log(`keeping the number of a process failed: ${appError(err)}`); // the CLI runs all the same
        await this.held.takesAgain();
      }
    }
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
    if (byOther(chat)) chat.startedBy ??= null; // it stays when what says so goes
    this.store.putChat(chat);
    if (this.chats.has(chat.id) || chat.removedAt || chat.leftAt) this.emit({ type: 'chat', chat: { ...chat } }); // not one out with its project
  }

  private setTerminal(id: Id, is: Chat['terminal']): void {
    const chat = this.chats.get(id) ?? this.removed.get(id);
    if (!chat || chat.terminal === is) return;
    if (is) chat.terminal = is;
    else delete chat.terminal;
    if (this.chats.has(id)) this.emit({ type: 'chat', chat: { ...chat } }); // nothing of it is stored
  }

  private saveTask(task: Task): void {
    const { waitsFor: _now, pullNews: _said, meanwhile: _others, checks: _checks, pair, ...kept } = task;
    this.store.putTask({ ...kept, ...(pair ? { pair: { ...pair, changed: undefined } } : {}) });
    if (this.tasks.has(task.id)) this.emit({ type: 'task', task: { ...task } });
  }

  // Only at this moment: later the task is in no group any more, and its chats are by themselves.
  private leavesMap(task: Task, status: 'done' | 'dismissed', its = this.itsChats(task)): void {
    if (task.status === status) return;
    task.status = status;
    const project = this.projects.get(task.projectId);
    if (project && leaveMap(project, this.onMap(project), task, its)) this.saveMap(project, [task]);
  }

  private onMap(project: Project): Task[] {
    return [...this.tasks.values()].filter((t) => t.projectId === project.id && (t.status === 'open' || t.status === 'suggested'));
  }

  // The chats of a map, with the found ones that left it because they are older: they keep their group for when they come back.
  private mapChats(): Chat[] {
    return [...this.chats.values(), ...this.leftChats()];
  }
  private mapChatsIn(taskId: Id): Chat[] {
    return this.mapChats().filter((c) => c.taskId === taskId);
  }
  private itsChats(task: Task): ItsChats {
    const chats = this.mapChatsIn(task.id);
    return { lead: leadIn({ chat: (id) => this.chats.get(id ?? ''), inTask: () => chats }, task.id)?.id ?? null, all: chats.map((c) => c.id) };
  }
  private mapIds(project: Project): Set<Id> {
    return new Set(this.mapChats().flatMap((c) => (c.projectId === project.id ? [c.id] : [])));
  }

  // How the user arranged a project's map, with the tasks that came into a group or left one: all of it or none is kept.
  private saveMap(project: Project, tasks: readonly Task[] = []): void {
    this.store.atomic(() => {
      for (const t of tasks) this.saveTask(t);
      this.store.putProject(project);
      this.emit({ type: 'project', project: { ...project } });
    });
  }

  private saveMessage(message: Message): Message {
    const was = this.store.getMessage(message.id);
    this.store.putMessage(message);
    if (!was) this.links.wrote(message);
    else if (was.from !== message.from || was.to !== message.to) this.links.moved(was, message);
    this.words.wrote(message);
    if (message.kind !== 'shell') this.emit({ type: 'message', message: { ...message } });
    if (message.status === 'failed') this.logFailed(message);
    return message;
  }

  private newMessage(m: Omit<Message, 'id' | 'at' | 'replyTo' | 'reason'> & Partial<Pick<Message, 'replyTo' | 'reason'>>): Message {
    const by = this.chats.get(m.from) ?? this.removed.get(m.from);
    const local = !!by && this.onlyAnswers(by);
    const outside = 'readOutside' in m ? m.readOutside : by?.readOutside;
    const heard = outside ? null : m.heardOutside ?? sinceTheUser(by);
    const message = this.saveMessage({ replyTo: null, reason: null, ...m, ...(local ? { byLocal: true } : {}), ...(outside ? { readOutside: outside } : {}), ...(heard ? { heardOutside: heard } : {}), id: randomUUID(), at: this.iso() });
    if (m.status === 'delivered') this.hasRead(message);
    return message;
  }

  // Text from outside came into the work of this chat (provenance.ts).
  private tookIn(chat: Chat | undefined, text: OutsideText | null): void {
    if (!chat || !text) return;
    const r = this.runtimes.get(chat.id);
    if (r) r.userSpokeLast = false; // a task that starts now could be the wish of that text
    if (chat.readOutside) return;
    chat.readOutside = text;
    this.saveChat(chat);
  }

  // The same, but of a chat whose order after that text came from another chat: for this one only Night mode looks at it.
  private heard(chat: Chat | undefined, text: OutsideText): void {
    if (!chat || chat.heardOutside) return;
    chat.heardOutside = text;
    this.saveChat(chat);
  }

  // The chat that this message went to has it now, with what its sender had from outside.
  private hasRead(m: Message | undefined): void {
    if (m?.readOutside) this.tookIn(this.chats.get(m.to), m.from === 'user' ? m.readOutside : passedOn(m.readOutside));
    else if (m?.heardOutside) this.heard(this.chats.get(m.to), passedOn(m.heardOutside));
  }

  // An ask or tell of another chat, but not what one that this chat manages tells it: that is news of the work it has.
  private isOrder(chat: Chat, messageId: Id | null): boolean {
    const m = messageId ? this.store.getMessage(messageId) : undefined;
    const by = m && (this.chats.get(m.from) ?? this.removed.get(m.from));
    return !!m && !!by && (m.kind === 'ask' || m.kind === 'tell') && !this.manages(chat, by);
  }

  // A new order begins this turn: what the chat read from outside before does not count for it. One of the user also closes the
  // requests that came of that; one of another chat leaves it as it is while the user has not answered such a request.
  // goesOn: the turn does the work of one that was cut too, with what that read.
  // For Night mode (heardOutside) only an order of the user begins anew.
  private newOrder(chat: Chat, r: Runtime, byUser: boolean, goesOn: boolean): void {
    const open = [...r.pairs].filter(([, p]) => p.tool === OUTSIDE_WORK);
    if (open.length && !byUser) return;
    if (byUser && !goesOn) delete chat.heardOutside;
    else if (chat.readOutside) chat.heardOutside ??= chat.readOutside;
    if (chat.readOutside && !goesOn) chat.readOutside = null;
    if (!byUser) return;
    if (chat.givesOutsideTo) delete chat.givesOutsideTo;
    for (const [id] of open) this.closePair(r, id, 'The user gave you a new order');
    if (open.length) this.afterAnswer(chat, r);
  }

  // `why` it has this status; a failure without one says that its cause is not known.
  private setMessageStatus(id: Id | null, status: Message['status'], why?: string): void {
    if (!id) return;
    const m = this.store.getMessage(id);
    if (m && status === 'delivered') this.hasRead(m);
    if (m && (m.status !== status || (why !== undefined && m.statusReason !== why))) {
      this.saveMessage({ ...m, status, ...(why !== undefined || status === 'failed' ? { statusReason: why ?? null } : {}) });
      const toldBy = this.runtimes.get(m.to)?.toldBy;
      if (status === 'delivered' && toldBy?.has(id)) toldBy.set(id, 'owed'); // it waits no more: the chat has read it
    }
  }

  private transcript(chatId: Id, item: TranscriptItem): void {
    this.transcriptAt(chatId, this.iso(), item);
  }

  // A turn whose CLI cannot say any more that it ended. Goes in front of the note or error that tells the user.
  private endsCut(chatId: Id, cut: TurnCut): void {
    this.transcript(chatId, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut, ...this.ranOn(chatId) });
    const chat = this.chats.get(chatId) ?? this.removed.get(chatId);
    if (chat) this.tally.cut(chat, cut === 'limit');
  }

  private ranOn(chatId: Id): { ranOn?: { accountId: Id; model: string } } {
    const chat = this.chats.get(chatId);
    const accountId = chat && usedAccount(chat);
    return accountId ? { ranOn: { accountId, model: chat.model } } : {};
  }

  private transcriptAt(chatId: Id, at: string, item: TranscriptItem): void {
    if (item.type === 'permission_request') {
      // agy may give a title where the name is missing, and that can hold the command.
      this.log(`${this.who(chatId)} asks for permission: ${/^[\w.:-]{1,100}$/.test(item.tool) ? item.tool : 'a tool without a name'} (request ${item.requestId.slice(-8)})`);
    } else if (item.type === 'permission_closed') this.log(`${this.who(chatId)}: request ${item.requestId.slice(-8)} was answered on its screen or withdrawn`);
    const event = this.store.appendTranscript(chatId, at, item);
    this.emit({ type: 'transcript', event });
    this.words.follow(event);
    this.tookIn(this.chats.get(chatId), this.reading.follow(chatId, item));
    if (item.type === 'user_text' && item.messageId) this.hasRead(this.store.getMessage(item.messageId));
    const chat = item.type === 'tool_call' || item.type === 'tool_result' ? this.chats.get(chatId) : undefined;
    if (chat && !chat.openElsewhere && this.showOpenChats) this.called.seen(chat, [{ at, item }]); // what comes from outside: once the follower has read it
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
        unsubscribe: null,
        inTurn: false,
        turnFor: 'chat',
        userSpokeLast: false,
        commandTurn: false,
        lastStep: null,
        toolNames: new Map(),
        turnWaiters: [],
        queue: [],
        outgoing: [],
        left: [],
        led: new Set(),
        questions: [],
        opened: [],
        resumes: [],
        arriving: Promise.resolve(),
        jobs: [],
        during: [],
        sentNow: [],
        toldBy: new Map(),
        toldJobs: new Map(),
        heard: new Set(),
        given: null,
        failed: new Set(),
        shown: new Set(),
        telling: null,
        sendingBrief: false,
        turn: 0,
        cut: 0,
        restart: false,
        answers: null,
        pendingStart: null,
        lowering: Promise.resolve(),
        stopping: false,
        interrupting: false,
        turnEnded: null,
        killed: Promise.resolve(),
        calls: new Map(),
        agents: this.treeOf(chatId),
        lastCommand: new LastCommand(),
        over: null,
        aside: false,
        lastSign: this.now(),
        quietTold: new Set(),
        turnRefusals: 0,
        refusalStopped: false,
        contextWarned75: false,
        swarm: new Swarm(),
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

  private sized(project: Project): Project {
    if (tooWide(project.repoPath, this.home)) project.tooWide = true;
    else delete project.tooWide;
    return project;
  }

  private setTrust(project: Project, on: boolean, other = false): void {
    if (on) project.trusted = trustNow(project.repoPath, this.iso());
    else delete project.trusted;
    if (other) project.otherFolder = true;
    else delete project.otherFolder;
    this.store.putProject(project);
    this.log(`project ${short(project.id)} is ${on ? 'trusted: the user said so' : `trusted no more${other ? ': another folder is at its path' : ''}`}`);
    if (!on) void this.mixes.halt(project.id, 'The project is not trusted any more.').catch((err: unknown) => this.log(`ending what runs in the Switches folder failed: ${appError(err)}`));
    this.emit({ type: 'project', project: { ...project } });
    for (const chat of this.chats.values()) {
      const r = this.runtimes.get(chat.id);
      if (!r || chat.projectId !== project.id) continue;
      if (on && chat.asksTrust) {
        const was = chat.asksTrust;
        this.setWaits(chat, r, { type: 'waits', why: null }); // its adapter answers now
        if (r.proc) r.answers = was;
        else this.ensureProcess(chat); // it asked before its CLI (asksFirst)
      } else if (!on && r.answers) {
        chat.asksTrust = r.answers; // taken back before its adapter looked: that has nothing new to say, and the question stands there still
        this.setWaits(chat, r, { type: 'waits', why: null, trust: { of: 'project' } });
      }
    }
  }

  // What the user has to do on the chat's screen. Of the chats that ask for his trust in their project, only the one that waits
  // longest asks him: the others start with the same answer.
  private setWaits(chat: Chat, r: Runtime, { why, trust }: Extract<ChatProcessEvent, { type: 'waits' }>): void {
    const was = chat.screenWaits;
    r.answers = null;
    if (trust?.of === 'project') {
      chat.asksTrust ??= { since: this.iso(), first: false };
      chat.screenWaits = null;
    } else {
      delete chat.asksTrust;
      chat.screenWaits = trust ? trustText(trust, this.projects.get(chat.projectId), this.home) : why;
    }
    this.lineUpTrust(chat.projectId);
    // Once the user did it, what the chat does shows again.
    if (this.waitsThere(chat)) chat.step = null;
    else if (r.inTurn && ['working', 'starting'].includes(chat.state) && !chat.step) chat.step = this.stepNow(chat, r);
    this.saveChat(chat);
    if (chat.screenWaits && chat.screenWaits !== was) this.notify(chat, `${chat.name} needs you`, chat.screenWaits);
  }

  private waitsThere(chat: Chat): boolean {
    return !!chat.screenWaits || !!chat.asksTrust;
  }

  private lineUpTrust(projectId: Id): void {
    const asking = [...this.chats.values()].filter((c) => c.projectId === projectId && c.asksTrust);
    asking.sort((a, b) => a.asksTrust!.since.localeCompare(b.asksTrust!.since));
    asking.forEach((c, i) => {
      const first = i === 0;
      const says = first ? `Trust the project ${this.projects.get(projectId)?.name}?` : null;
      if (c.asksTrust!.first === first && c.screenWaits === says) return;
      c.asksTrust = { ...c.asksTrust!, first };
      c.screenWaits = says;
      this.saveChat(c);
    });
  }

  // Runs what lets git work in the project, or says why not. What has begun goes on to its end, also when he takes his trust back
  // or removes the project meanwhile.
  private async inTrusted<T>(project: Project, run: () => Promise<T>): Promise<T> {
    this.assertTrusted(project);
    const was = { ...project };
    const over = gitWorksOnlyWhere((folder) => reaches(was, folder, this.home));
    return run().finally(over);
  }

  // Its folder leads elsewhere now, or is another one: his trust was in what stood there before. So the window asks him again.
  private dropOldTrust(project: Project): void {
    this.lookAtFolder(project);
    if (project.trusted && !trusts(project)) this.setTrust(project, false, true);
  }

  private lookAtFolder(project: Project): void {
    if (sawFolder(project)) this.store.putProject(project);
  }

  private assertTrusted(project: Project): void {
    this.dropOldTrust(project);
    if (!trusts(project)) throw new Error(`The project "${project.name}" is not trusted yet, so git may not work in it.`);
  }

  // Without a screen no CLI asks whether its folder is trusted: it reads what is there, and runs it. On one not each does
  // (cliAsks). So the app asks first, with the question and at the places of the chats whose CLI asks, and setTrust starts the chat.
  private assertMayStart(chat: Chat, account: Account): void {
    this.assertNoMix(chat.cwd);
    const project = this.projects.get(chat.projectId);
    if (!project) return;
    this.dropOldTrust(project); // first: a CLI goes by the path, and would not see that another folder stands there
    const onScreen = startsOnScreen(this.ownScreen, account.provider, chat, project);
    if (onScreen && !project.otherFolder && cliAsks(account.provider, project)) return;
    if (!trusts(project)) throw new NotTrusted();
    if (onScreen || reaches(project, chat.cwd, this.home)) return;
    if (real(chat.cwd) === real(project.repoPath)) throw new Error(`the folder of "${project.name}" lies in another repository, which your trust in the project does not reach. Add the folder of that repository as a project, and go on with the chat there.`);
    throw new Error(`your trust in "${project.name}" does not reach the folder ${chat.cwd}, which is not of its repository. Add it as a project of its own, and go on with the chat there.`);
  }

  // Where the user turned Switches off, what is left of it goes, or is shown.
  private switchesOff(project: Project): void {
    if (!this.rulesFor(project.id, null).switches) void this.mixes.turned(project).catch((err: unknown) => this.log(`turning Switches off failed: ${appError(err)}`));
  }

  private assertNoMix(cwd: string): void {
    if (this.mixes.holds(cwd)) throw new Error(`No chat works in the folder where the branches of a project lie together: ${cwd}. Open it in a branch, or in the project.`);
  }

  private asksFirst(chat: Chat, r: Runtime): void {
    r.starting = false;
    r.startPromise = null;
    if (!chat.asksTrust) this.log(`${this.who(chat.id, chat)} waits until project ${short(chat.projectId)} is trusted: its CLI would not ask`);
    chat.state = 'starting';
    this.setWaits(chat, r, { type: 'waits', why: null, trust: { of: 'project' } });
  }

  // What the app may answer when this chat's CLI asks about its folder.
  private folderTrust(chat: Chat): FolderTrust | null {
    const project = this.projects.get(chat.projectId);
    if (project) this.dropOldTrust(project);
    return folderTrust(chat, project, this.tasks.values(), this.home, this.worktreesDir);
  }

  private task(id: Id): Task {
    const t = this.tasks.get(id);
    if (t) return t;
    const gone = this.removedTasks.get(id);
    if (gone) this.project(gone.projectId); // throws
    throw new Error(`No branch ${id}`);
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

  // outside: what the sender had from outside when it wrote; else what it has now.
  private header(from: Chat, outside: OutsideText | null = from.readOutside ?? null): string {
    const project = (this.projects.get(from.projectId) ?? this.removedProjects.get(from.projectId))?.name ?? 'unknown';
    const account = this.accounts.get(from.accountId)?.name ?? 'unknown';
    return `[From chat "${plainName(from.name)}", project ${plainName(project)}, account ${plainName(account)}${inHeader(outside)}]`;
  }

  // A message as the other chat reads it: who it is from, the sender's line for the user, the text.
  private letter(from: Chat, text: string, summary?: string | null, outside?: OutsideText | null): string {
    return `${this.header(from, outside)}\n${summary ? `${USER_LINE}${summary}\n` : ''}${text}`;
  }

  // cwds: where its chat works, when that may be another folder than the project's.
  rulesFor(projectId: Id, taskId: Id | null, ...cwds: string[]): MergedRules {
    const merged = mergeRules([
      this.rules.get('app'),
      this.rules.get(`project:${projectId}`),
      taskId ? this.rules.get(`task:${taskId}`) : undefined,
    ]);
    if (taskId && this.both?.oneOfTwo(taskId)) merged.mayPublish = false; // before the user has kept one of the two
    const rules = { ...merged, closed: { grok: this.grok.refusal(projectId, this.projects), codex: this.codex.refusal(projectId, this.projects) } };
    const policy = this.policy.at(projectId, taskId, ...cwds);
    return policy ? { ...rules, policy, mayPublish: rules.mayPublish && this.policy.mayPush(policy) } : rules;
  }

  private rulesOf(chat: Chat): MergedRules {
    return this.rulesFor(chat.projectId, chat.taskId, ...(this.policy.on ? [chat.cwd, ...this.cameFrom(chat)] : []));
  }

  // The folders that a chat was in before it was taken into another one: what it knows from there stays under their rules.
  // Kept for the chat, and for each of its sessions, which can come into the app again as another chat.
  private cameFrom(chat: Pick<Chat, 'id' | 'sessionId'>): string[] {
    return [chat.id, chat.sessionId].flatMap((id) => (id ? listOf(saved(this.store, `from:${id}`), isText) : []));
  }

  private keepFrom(chat: Chat, folders: string[]): void {
    const from = [...new Set([...this.cameFrom(chat), ...folders])].filter((f) => f !== chat.cwd);
    if (from.length) for (const id of [chat.id, chat.sessionId]) if (id) this.store.putSetting(`from:${id}`, JSON.stringify(from));
  }

  // Why the user may not type this on a chat's screen, or null. What asks them something there always gets its answer.
  private refusesTyped(id: Id): string | null {
    const chat = this.policy.on ? this.chats.get(id) : undefined;
    const r = this.runtimes.get(id);
    if (!chat || !r) return null;
    if (r.inTurn && (this.policy.broken || this.waitsThere(chat) || r.needsPermission || r.userQuestions.size)) return null;
    const now = r.inTurn && this.policy.refusal(chat);
    const why = now ? `Refused: ${now}.` : r.inTurn ? null : this.policy.holds(chat);
    const stale = why ? null : this.policy.stale(chat);
    if (!stale) return why;
    if (r.inTurn) return `Wait for the end of this turn: ${stale}.`;
    if (!r.starting && !r.interrupting) this.restartProcess(chat, r);
    return `The app starts this chat again, because ${stale}. Type it again in a moment.`;
  }

  // Before a turn that the CLI has begun by itself, or with what the user typed there: where the company's rules forbid it,
  // the CLI ends, as nothing else would stop it.
  private mayGoOn(chat: Chat, r: Runtime, text: string | null): boolean {
    const why = this.policy.on ? this.policy.holds(chat) : null;
    const stale = why || !this.policy.on ? null : this.policy.stale(chat);
    if (!why && !stale) return true;
    if (text !== null) this.queueUser(r, this.fromUser(chat, text));
    if (stale) {
      this.transcript(chat.id, { type: 'note', text: `Started again before its next turn, because ${stale}.` });
      this.restartProcess(chat, r);
      return false;
    }
    const proc = r.proc!;
    this.letGo(chat, r);
    r.killed = Promise.all([r.killed, this.end(chat.id, proc)]);
    this.failPending(chat.id, why!);
    this.saveChat(chat);
    return false;
  }

  // Why chats on this account cannot run now, or null: no adapter for its provider, its CLI is missing, signed out, or signing out.
  private cannotRun(account: Account): string | null {
    if (account.provider === 'grok' && !this.grok.on) return `${GROK_OFF}, so chats on ${account.name} cannot run.`;
    if (account.provider === 'codex' && !this.codex.on) return `${CODEX_OFF}, so chats on ${account.name} cannot run.`;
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

  // An account that will soon be full, once, if that stops a chat at work: not one that the rules then move to another account.
  private tellPace(accountId: Id): void {
    const [limits, account] = [this.limits.get(accountId), this.accounts.get(accountId)];
    if (!limits?.pace || !account) return;
    const moves = (chat: Chat, model: string | null) =>
      !chat.openElsewhere && !chat.found && !this.isAccountSeparate(accountId) &&
      !!pickHandoverAccount({
        rules: this.rulesOf(chat), currentAccountId: accountId, currentProvider: account.provider, accounts: this.accounts, limits: this.limits,
        triedAccounts: new Set(), cannotRun: (a) => this.cannotRun(a), isWalled: (from, to) => !this.canAccountsMove(from, to), now: this.now(),
        requiredModel: model, currentModel: chat.model, currentEffort: chat.effort,
      });
    // The accounts with room that the rules of this chat allow. Two Gemini accounts of one address have one limit.
    const elsewhere = (chat: Chat, model: string | null) => {
      const rules = this.rulesOf(chat);
      const own = account.provider === 'claude' ? claudeModelKey(chat.model, account.models) : null;
      const room = [...this.accounts.values()].filter((a) =>
        a !== account && a.provider !== 'local' && !this.cannotRun(a) && !accountRefusal(rules, a) && !this.readings.accountFull(a.id).full && !this.readings.modelFull(a.id, model).full &&
        !(a.provider === 'gemini' && account.provider === 'gemini' && a.email && a.email.toLowerCase() === account.email?.toLowerCase()));
      const moves = !chat.openElsewhere && !chat.found && room.some((a) => this.canAccountsMove(account.id, a.id) && !(a.provider === 'claude' && this.readings.modelFull(a.id, own).full));
      return { opens: room.length > 0, moves };
    };
    for (const n of paceNews(limits, account, this.chats.values(), this.now(), (c, model) => !moves(c, model), elsewhere)) {
      if (this.readings.paces.tell(accountId, n.p)) this.notify(n.chat, n.title, n.body);
    }
  }

  // The chats go on, and only the engine's memory has what they do. Told once, not with every line that is lost.
  private notKept(err: unknown): void {
    const told = this.now() - this.lostAt < 60_000;
    this.lostAt = this.now();
    if (told || this.closing) return;
    this.log(`what the chats do is not kept: ${appError(err)}`);
    const why = (err as { errstr?: string } | null)?.errstr;
    const full = why === 'database or disk is full';
    this.emit({
      type: 'notify',
      chatId: '', // about no chat
      title: full ? 'The disk is full' : 'The app cannot save',
      body: `What your chats write now is not kept in the app${full ? '. Free some space on this Mac' : why ? `: ${why}` : ''}.`,
    });
  }

  // Rows that the start left out (Store.readable).
  private tellUnreadable(rows: [Id, string][]): void {
    for (const [id, kind] of rows) this.log(`the ${kind} ${id} cannot be read from the database; it is left as it is`);
    const said = ['project', 'task', 'chat'].flatMap((kind) => {
      const n = rows.filter((r) => r[1] === kind).length;
      return n ? `${n} ${kind}${n > 1 ? 's' : ''}` : [];
    });
    const tell = () => {
      if (!this.closing) this.emit({ type: 'notify', chatId: '', title: 'Some of your data cannot be read', body: `The app starts without ${said.join(', ')}. Nothing was deleted. What belongs to them is not shown either.` });
    };
    setTimeout(tell, 1_000).unref(); // the window listens by then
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
      isolated: !this.chatsCrossAccount || !this.policy.acrossAccounts || this.isAccountSeparate(chat.accountId),
    });
  }

  private ruledFor(chat: Chat): Parameters<typeof ruleLines>[0] {
    const rules = this.rulesOf(chat);
    const canReachLocal = [...this.accounts.values()].some((a) => a.provider === 'local' && this.canChatsTalk(chat.accountId, a.id));
    const localFirst = rules.localFirst && canReachLocal && !this.onlyAnswers(chat);
    return { chat, task: chat.taskId ? this.tasks.get(chat.taskId) : undefined, mayPublish: rules.mayPublish, ...(chat.taskId && this.both.oneOfTwo(chat.taskId) ? { oneOfTwo: true } : {}), localFirst, rulesText: rules.text };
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
    if (r.proc || r.starting || this.atLimit.holdsStart(chat.id)) return; // the end of a move starts what waits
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
      const turn = this.inLine();
      if (turn) await turn;
      if (r.startGen !== gen) throw new Error('Stopped before it started.');
      this.assertMayStart(chat, account);
      const blocked = this.cannotRun(account) ?? this.rulesFor(chat.projectId, chat.taskId).closed?.[account.provider];
      if (blocked) throw new Error(blocked);
      if (chat.sessionId) await this.assertRanHere(chat);
      if (r.startGen !== gen) throw new Error('Stopped before it started.');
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
                sourcePath: fork.sourcePath,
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
        const rules = this.rulesOf(chat);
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
      if (this.policy.on) {
        const why = await this.policy.mayStart(chat, account);
        if (r.startGen !== gen) throw new Error('Stopped before it started.');
        if (why) throw new Error(`${why}.`);
      }
      this.assertMayStart(chat, account); // again after the waits
      Object.assign(runs, { model: chat.model, effort: chat.effort, permissionMode: chat.permissionMode });
      const forbids = this.policy.starting(chat);
      const start = adapter.start({
        account,
        cwd: chat.cwd,
        repoPath: this.projects.get(chat.projectId)?.repoPath,
        trusted: [...this.projects.values()].some((p) => p.id === chat.projectId && trusts(p)),
        ...runs,
        readOnly: !chat.isCoder,
        ...(chat.isCoder ? { noEdits: [mixesIn(this.worktreesDir), ...this.both.notIts(chat)] } : {}),
        ...(this.policy.on ? { forbids } : {}),
        ...(account.provider === 'codex' ? { closed: this.codex.closed({ projects: this.projects.values(), tasks: this.tasks.values(), accounts: this.accounts.values() }) } : {}),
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
        mayStartAgent: (inside, gone) => this.mayStartAgent(chat, r, inside, gone),
        folderTrust: () => this.folderTrust(chat),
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
          const ends = event.type === 'turn_end' || event.type === 'exit';
          const handle = () => this.onProcessEvent(chat.id, proc, event);
          const what = `handling a ${event.type} event of ${this.who(chat.id, chat)}`;
          if (ends || event.type === 'account_limit' || this.held.waits(chat.id)) return this.held.do(chat.id, what, handle, () => ends && this.outside.ownTurnOver(chat));
          try {
            if (event.type === 'alive' && !chat.quietSince) handle(); // each second of its work, and nothing to write
            else this.store.atomic(handle);
          } catch (err) {
            this.log(`${what} failed: ${appError(err)}`);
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
        if (err instanceof NotTrusted) return this.asksFirst(chat, r);
        r.starting = false;
        r.startPromise = null;
        if (err instanceof OpenElsewhere) {
          if (chat.state === 'starting') chat.state = 'idle'; // until its card shows what it does there
          this.waitsForFreed(chat);
          this.saveChat(chat);
          return;
        }
        const cause = err instanceof Error ? err.message : String(err);
        const msg = NO_ROOM.test(cause) ? `the Mac could not start one more program just now (${cause}). Write to it to try again: what waits for it is kept and goes with your message.` : cause;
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
      if (chat.words?.failed) chat.words = { ...chat.words, failed: undefined }; // it runs again: only a new failure counts
      chat.state = r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : r.inTurn ? 'working' : this.atLimit.stands(chat.id) ? 'account_limit' : chat.unread ? 'finished_unread' : 'idle';
      if (r.inTurn) chat.step = this.stepNow(chat, r);
    }
    this.saveChat(chat);
  }

  // Of a chat in a turn. While the user has to act on its screen it does nothing else: no step, so nothing reads "Thinking".
  private stepNow(chat: Chat, r: Runtime): Chat['step'] {
    return this.waitsThere(chat) ? null : ([...r.calls.values()].at(-1) ?? { text: this.begun(r) ? 'Thinking' : 'Starting', since: this.iso() });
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
        if (!done.includes('restart')) return this.policy.took(chat, { model, mode: permissionMode });
        r.restart = true;
        this.stricter.owed(chat, runs.permissionMode);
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
      case 'used':
        this.tally.used(chat, event.by);
        return;
      case 'works':
        this.tookUp(chat, r);
        return;
      case 'answered':
        this.tellsRead(r, event.waits);
        return;
      case 'compacted':
        this.setTold(chat, RULES_UNSURE);
        if (event.contextTokens == null) return;
        chat.contextTokens = event.contextTokens;
        this.saveChat(chat);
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
          this.transcript(chatId, { type: 'question_answered', requestId: event.requestId, text: event.answer || CLOSED_THERE });
        }
        if (r.permissionRequests.delete(event.requestId)) this.transcript(chatId, { type: 'permission_closed', requestId: event.requestId, ...(event.allow === undefined ? {} : { allow: event.allow }) });
        this.afterAnswer(chat, r);
        return;
      }
      case 'settings': {
        const before = chat.model;
        if (event.model) chat.model = this.modelOf(chat, event.model);
        if (event.effort) Object.assign(chat, { effort: event.effort, effortByUser: true });
        if (event.permissionMode) this.setMode(chat, event.permissionMode);
        this.policy.took(chat, { ...(event.model ? { model: chat.model } : {}), ...(event.permissionMode ? { mode: event.permissionMode } : {}) });
        if (event.permissionMode) this.stricter.over(chat, proc);
        this.saveChat(chat);
        this.policy.obey(chat, before);
        return;
      }
      case 'waits':
        // agy's own questions come with what it wants to do.
        if (event.why) this.log(`${this.who(chatId)} waits for the user: ${event.trust?.of === 'left' ? leftLog(event.trust.why) : event.why.replace(/^(It asks (?:you|for your permission))\b.*/s, '$1 on its screen.')}`);
        else if (this.waitsThere(chat)) this.log(`${this.who(chatId)} waits for the user no more`);
        this.setWaits(chat, r, event);
        return;
      case 'folder_answered':
        this.log(`${this.who(chatId)} asked whether its folder is trusted: the app said yes, as project ${short(chat.projectId)} is`);
        return;
      case 'item':
        if (event.peer) r.userSpokeLast = false;
        // The core writes the items it knows better: user_text (with the sender) and turn_end (with usage).
        if (event.item.type === 'user_text' || event.item.type === 'turn_end') return;
        if (event.item.type === 'assistant_text' || event.item.type === 'thinking') this.dropLive(chatId, event.item.type);
        else if (event.item.type === 'tool_call' && !event.item.subagentOf) this.dropLive(chatId);
        this.transcript(chatId, event.item.type === 'permission_request' ? { ...event.item, ...this.aboutRequest(chat, r, event.item, event.call) } : event.item);
        this.followStep(chat, r, event.item);
        r.lastCommand.follow(event.item);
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
          if (event.call?.agentId) this.agentJobs.asks(chat.id, event.item.requestId, event.call.agentId, wants(event.item.tool, event.item.input));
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
          const file = fileIn(event.item.name, input) ?? [input.file_path, input.notebook_path, input.filePath, input.path, input.Path, input.TargetFile, input.AbsolutePath].find(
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
          ...this.ranOn(chatId),
          ...cutAs(this.atLimit.cutsTurn(chat) ? 'limit' : r.interrupting || event.error === INTERRUPTED_HERE ? 'interrupted' : r.refusalStopped ? 'stopped' : event.error ? 'error' : null),
          ...(event.open?.length ? { open: event.open } : {}),
        });
        this.tally.turn(chat, event.usage, r.commandTurn ? 'command' : this.atLimit.cutsTurn(chat) ? 'limit' : 'model');
        this.onTurnEnd(chat, r, event);
        if (chat.taskId) {
          // Only the coder's turns (its subagents' edits come through it) say where the code is.
          const edited = r.edited;
          r.edited = [];
          void this.checkCode(chat.taskId, this.tasks.get(chat.taskId)?.coderChatId === chat.id ? edited : null);
        }
        return;
      case 'command_over':
        this.watching.over(chatId, event.task);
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
        this.readings.turnRead(this.accountOf(chat), event.fiveHour, event.weekly);
        return;
      }
      case 'account_limit':
        this.atLimit.hit(chat, r, event);
        return;
      case 'exit': {
        if (proc.pid) this.store.dropProcess(proc.pid);
        this.letGo(chat, r);
        this.settleFork(chat);
        const hit = this.atLimit.takeHit(chatId);
        if ((event.byUser || event.asked) && !r.stopping) {
          void this.stopChat(chat, `The user ended "${chat.name}".`); // ends its turn at once
          this.transcript(chatId, { type: 'note', text: event.byUser ? ENDED_HERE : 'It was closed at its question on its screen, before it had started. Write to it to start it again.' });
          return;
        }
        const hitBeforeEnd = !r.stopping ? hit : null;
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
          this.atLimit.turnCut(chat, r, hitBeforeEnd);
          return;
        }
        this.releaseLocalSlot(chat.id, chat.accountId);
        this.clearPermissions(r, 'You crashed');
        this.clearStep(chat, r);
        r.turnEnded?.();
        if (r.stopping) {
          // Only when the stop broke off, as the disk was full: else it has let go of the CLI. It is finished here.
          this.atLimit.stopped(chatId);
          chat.state = 'stopped';
          chat.stoppedAt = this.iso();
          chat.needs = [];
          chat.waitingFor = null;
          this.leaveAsks(chat, r, 'stopped');
          this.failPending(chatId, `The user stopped "${chat.name}".`);
          if (wasInTurn) this.endsCut(chatId, 'stopped');
          this.saveChat(chat);
          return;
        }
        this.leaveAsks(chat, r, 'crashed');
        chat.state = 'crashed';
        chat.waitingFor = null;
        this.saveChat(chat);
        const text = event.error ?? `The process ended with code ${event.code ?? 'unknown'}.`;
        if (wasInTurn) this.endsCut(chatId, 'error');
        this.transcript(chatId, { type: 'error', text });
        this.notify(chat, `${chat.name} failed`, text);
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
    this.stricter.over(chat, null);
    this.unreadable.ended(chat);
    this.screens.ended(chat.id);
    chat.runs = chat.screenWaits = null;
    if (chat.asksTrust) {
      delete chat.asksTrust;
      this.lineUpTrust(chat.projectId);
    }
    // It had not begun: nothing would say any more that it has.
    if (chat.state === 'starting') chat.state = chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
    r.aside = false;
    if (chat.step?.text.startsWith('Waiting for ')) this.showStep(chat, null);
    this.releaseLocalSlot(chat.id);
    if (r.agents.stop(r.stopping)) this.showAgents(chat, r);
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
    if (this.policy.on && this.policy.refusal(chat)) return false; // it could not start again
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
    if (handoff.forkPlan) clean.forkPlan = handoff.forkPlan;
    if (handoff.geminiLeft?.length) clean.geminiLeft = handoff.geminiLeft;
    if (handoff.brief) Object.assign(clean, { brief: handoff.brief, briefSource: handoff.briefSource });
    if (clean.fork || clean.geminiCopy || clean.geminiPlan || clean.forkPlan || clean.geminiLeft || clean.brief) this.store.putHandoff(chatId, clean);
    else this.store.dropHandoff(chatId);
  }

  // Undoes the copy of a move that was not written down: the move failed, or the engine crashed in it. What it returns is for
  // the transcript: a copy that stays. No folder that the app may not read or write makes it throw: it runs at the start.
  private undoPendingCopy(chatId: Id): string | null {
    const handoff = this.store.handoff(chatId);
    if (!handoff?.geminiPlan && !handoff?.forkPlan) return null;
    const { geminiPlan, forkPlan, ...rest } = handoff;
    if (geminiPlan) undoGeminiPlan(geminiPlan);
    const is = forkPlan && fileNumber(forkPlan.stagedPath);
    const stays = forkPlan && (is === null || is === forkPlan.ino) ? this.dropUnusedCopy({ fork: { ...forkPlan, sourceAccountId: '', sourceSessionId: '' } }) : null;
    this.saveHandoff(chatId, rest);
    return stays;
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
    const from = this.cameFrom(chat);
    if (from.length) this.store.putSetting(`from:${sessionId}`, JSON.stringify([...new Set([...from, ...this.cameFrom({ id: chat.id, sessionId })])]));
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
        this.transcript(chat.id, { type: 'note', text: OTHER_SESSION });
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
    const listed = account.models.filter((m) => !policyModel(rules.policy, account, m.id));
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
    else if (raw === 'default') model = listed.some((m) => m.id === 'default') && !policyModel(rules.policy, account, 'default') ? 'default' : this.defaultModelFor(account, rules);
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

  private isForUser(chat: Chat, r: Runtime): boolean {
    return r.turnFor === 'user' || (r.turnFor === 'own' && (!chat.parentId || !!(this.chats.get(chat.parentId) ?? this.removed.get(chat.parentId))?.found));
  }

  private onTurnEnd(chat: Chat, r: Runtime, { resultText, earlierText, error, open = [], usage }: Extract<ChatProcessEvent, { type: 'turn_end' }>): void {
    this.settleFork(chat);
    const { contextTokens, contextWindow } = usage;
    const hit = this.atLimit.takeHit(chat.id);
    if (hit) {
      r.inTurn = false;
      r.sendingBrief = false;
      r.lastStep = null;
      r.toolNames.clear();
      this.clearPermissions(r, undefined, []);
      this.clearStep(chat, r);
      const at = this.now();
      chat.lastTurnAt = new Date(at).toISOString();
      if (contextTokens != null) chat.contextTokens = contextTokens;
      if (contextWindow != null) this.reportedWindow(chat, contextWindow);
      this.readings.turnOver(chat.accountId, !hit.resetsAt);
      this.atLimit.turnCut(chat, r, hit);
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
    this.clearPermissions(r, undefined, open);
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
    const forUser = this.isForUser(chat, r);
    const limited = this.atLimit.turnEnded(chat, !error);
    // A turn that ended on a ticket has not finished the job: it waits for that answer and wakes with it.
    const waiting = r.outgoing.filter((a) => !a.done && !a.parked).at(-1)?.to ?? null;
    const goesOn = !limited && (!!r.over || r.agents.working > 0); // its agents do, or what they brought back does
    chat.state = limited ? 'account_limit' : r.needsPermission ? 'needs_permission' : r.userQuestions.size ? 'asked_you' : waiting ? 'waiting_for_chat' : goesOn ? 'working' : forUser || chat.unread ? 'finished_unread' : 'idle';
    chat.waitingFor = waiting;
    if (!error && !r.interrupting && !refusalStopped) chat.failedCommand = r.lastCommand.failed; // what cut the turn may have ended it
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
    const { opened } = r;
    const answered = this.finishJobs(chat, r, whole, replied);
    // An asker that gets this result in a live call has read it for its older tickets too, in the turn of that call.
    const live = new Map<Id, number>();
    for (const a of answered) if (a.call) live.set(a.from, Math.max(a.turn ?? 0, live.get(a.from) ?? 0));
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
      const text = inOrder(said, whole);
      const missing = [...new Set(same.flatMap((a) => a.missing ?? []))];
      this.answerAsk(rec, chat, [text, ...missing].join('\n\n'), { readIn: rec.call ? undefined : live.get(rec.from), wordless: !replied && !said.size && !missing.length });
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
      this.workedOn(r, opened);
      const knows = new Set(answered.map((a) => a.from));
      // As an asker gets it: what a turn wrote before it was cut goes with the reason.
      if (error && (replied || this.onlyAnswers(chat))) for (const job of r.toldJobs.values()) if (job.active) job.said.push(whole);
      if (error) this.replyToTells(chat, r, { why: `"${chat.name}" ended its turn with an error${this.onlyAnswers(chat) ? '.' : `: ${error}`}` }, knows);
      else this.replyToTells(chat, r, { text: whole, done: this.toldDone(r, replied ? whole : null) }, knows);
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
    return clock(Date.parse(iso), this.now());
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
    if (r?.inTurn) for (const j of r.toldJobs.values()) if (j.needs.includes(ask)) j.active = true;
    for (const j of r?.jobs.filter((x) => x.needs.includes(ask)) ?? []) {
      if (r!.inTurn) {
        j.active = true;
        continue;
      }
      j.needs = j.needs.filter((a) => a !== ask);
      if (j.needs.length || !chat) continue;
      r!.jobs = r!.jobs.filter((x) => x !== j);
      for (const a of j.askers) this.answerAsk(a, chat, a.said?.join('\n\n') ?? `${chat.name} ended its turn without a reply.`, { wordless: !a.said });
    }
  }

  // The chat's model went on after what it was given: all of it counts as delivered.
  private tookUp(chat: Chat, r: Runtime): void {
    r.failed.clear();
    this.atLimit.worked(chat.id);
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

  // A call of this chat, made in this turn, returns this message. A call that outlives its turn is a subagent's, or of a CLI
  // that is gone: the chat itself reads the message with its next turn.
  private handed(chat: Chat, id: Id | undefined, turn: number | undefined): void {
    const r = this.runtime(chat.id);
    if (!id) return;
    if (!this.turnRuns(r, turn)) return this.restore(chat, [id]);
    (r.given ??= []).push(id);
    r.heard.add(id);
    this.hasRead(this.store.getMessage(id));
  }

  private turnRuns(r: Runtime, turn: number | undefined): boolean {
    return r.inTurn && r.turn === turn && !r.stopping && !r.interrupting;
  }

  // The turn ended without an error, or the CLI said which of these the model has seen: the rest counts as delivered. Not
  // what still waits in the CLI.
  private tellsRead(r: Runtime, waits: readonly string[] = []): void {
    const there = new Set(waits.map((t) => t.trim()));
    const read = r.sentNow.filter((d) => !there.has(forCli(d).trim()));
    r.sentNow = r.sentNow.filter((d) => !read.includes(d));
    for (const d of read) this.setMessageStatus(d.messageId, 'delivered');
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
  // stays: at the end of a turn, the CLI's requests that outlive it, as its transcript says too. Else what closes is written.
  private clearPermissions(r: Runtime, closes?: string, stays?: string[]): void {
    if (closes) this.leavePairs(r, closes);
    for (const w of this.heldCalls(r)) if (!stays || !w.inside) w.answer('later');
    const chatId = [...this.runtimes].find(([, x]) => x === r)?.[0];
    for (const requestId of r.permissionRequests) {
      if (r.pairs.has(requestId) || stays?.includes(requestId)) continue;
      r.permissionRequests.delete(requestId);
      if (!stays && chatId) this.transcript(chatId, { type: 'permission_closed', requestId });
    }
    r.needsPermission = r.permissionRequests.size > 0;
    for (const requestId of r.userQuestions.keys()) {
      if (stays?.includes(requestId)) continue;
      r.userQuestions.delete(requestId);
      if (!stays && chatId) this.transcript(chatId, { type: 'question_answered', requestId, text: CLOSED });
    }
  }

  // The calls of this chat that wait for the user's answer to the app's own requests, also to one on another chat's card.
  private heldCalls(r: Runtime): HeldCall[] {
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

  /* ---------- both answers of a question (both.ts) ---------- */

  // What stands around a question: out of memory only, as it is asked with each change.
  private aroundQuestion(chat: Chat, task: Task | undefined): Around {
    const account = this.accounts.get(chat.accountId);
    const r = this.runtime(chat.id);
    const n = r.agents.working;
    const helper = n === 1 ? chat.agents?.find((a) => a.state === 'working')?.name : undefined;
    const beside = [...r.calls.keys()].filter((id) => !['AskUserQuestion', undefined].includes(r.toolNames.get(id)));
    const closed = account && (this.rulesFor(chat.projectId, chat.taskId).closed?.[account.provider] ?? (this.policy.broken || this.policy.refusal(chat) || accountRefusal(this.rulesOf(chat), account)));
    const full = this.readings.accountFull(chat.accountId);
    const model = full.full ? full : this.readings.modelFull(chat.accountId, chat.model);
    const cannot = account && this.cannotRun(account);
    return {
      account,
      agents: n ? (helper ? `Its agent "${plainName(helper)}" is still at work.` : n === 1 ? 'One of its agents is still at work.' : `${n} of its agents are still at work.`) : beside.length ? 'Something else that it runs is not done yet.' : null,
      busy: task ? this.busyBeside(chat, task) : null,
      cannot: cannot ? { says: cannot } : model.full ? { says: `${full.full ? account!.name : `${modelLimitLabel(chat.model)} on ${account!.name}`} is ${usedUp(model.resetsAt ? this.clock(model.resetsAt) : '')}.`, until: model.resetsAt } : null,
      refused: closed || null,
    };
  }

  // Who else can write in the task's folder now, or waits for nobody but goes on by itself. One that waits for a chat, as the lead
  // does for this one, writes nothing.
  private busyBeside(chat: Chat, task: Task): string | null {
    const setup = this.setups.get(task.id);
    if (setup) return 'The setup command of this branch still runs.';
    if (this.landing.has(task.id) || this.checking.has(task.id) || this.finishing.has(task.id)) return 'This branch is being merged, pushed or finished.';
    const dir = task.worktreePath!;
    for (const c of this.chats.values()) {
      if (c.taskId !== task.id && !inside(c.cwd, dir)) continue;
      if (c.shell) return 'Your own command still runs in this branch.';
      if (c === chat) continue;
      const r = this.runtimes.get(c.id);
      const works = c.openElsewhere || c.found ? c.state === 'working' : !!r && (r.agents.working > 0 || r.aside || r.starting || r.interrupting || !!c.stopping || (r.inTurn && c.state !== 'waiting_for_chat'));
      if (works) return `"${plainName(c.name)}" is still at work in this branch.`;
    }
    return null;
  }

  // The copy as it stands until both have their answer: no word went to it, and nobody hears of it. What the user allowed the first
  // one alone (givesWorkTo, givesOutsideTo, its open requests) is not its.
  private startCopy(first: Chat, task: Task, id: Id, name: string, fork: ForkHandoff): void {
    this.tasks.set(task.id, task);
    this.knownNested.set(task.id, []);
    const { accountId, projectId, model, effort, effortByUser, permissionMode, readOutside, heardOutside } = first;
    const copy = this.createChat({
      ...{ id, name: this.freeName(projectId, name), accountId, projectId, taskId: task.id, parentId: null, isCoder: true, model, effort, permissionMode },
      ...{ cwd: task.worktreePath!, sessionId: null, card: structuredClone(first.card), openReason: null, startedBy: null },
      ...(effortByUser ? { effortByUser } : {}),
      ...(readOutside ? { readOutside } : {}),
      ...(heardOutside ? { heardOutside } : {}),
      ...(this.ranLocal(first) ? { ranLocal: true } : {}),
    });
    Object.assign(copy, { contextTokens: first.contextTokens, contextWindow: first.contextWindow });
    this.keepFrom(copy, [first.cwd, ...this.cameFrom(first)]);
    this.store.putHandoff(id, { fork });
    this.ensureProcess(copy);
  }

  // Whether its CLI is there and took the session: one without a screen names its commands before the first message, but for an old
  // one, which is quiet.
  private copyBegun(id: Id): boolean | 'quiet' | { failed: string } {
    const chat = this.chats.get(id);
    const r = this.runtimes.get(id);
    if (!chat || !r) return { failed: 'it is gone.' };
    if (chat.asksTrust) return { failed: 'its folder is not trusted.' };
    if (chat.state === 'crashed' || (!r.proc && !r.starting)) return { failed: this.store.lastTranscriptItem(id, 'error')?.text.split('\n')[0] ?? 'its CLI ended.' };
    if (!r.proc || r.starting) return false;
    return r.proc.screen ? this.begun(r) || !!chat.screenWaits : chat.commands.length > 0 || 'quiet';
  }

  private async dropCopy(chatId: Id, taskId: Id): Promise<void> {
    const chat = this.chats.get(chatId);
    // One whose start hangs is ended when it comes after all (stopChat).
    if (chat) await this.within(this.stopChat(chat, 'The copy was not needed.'), this.stopTimeoutMs + 1_000);
    this.chats.delete(chatId);
    this.runtimes.delete(chatId);
    this.atLimit.forget(chatId);
    this.tasks.delete(taskId);
    this.rules.delete(scopeKey({ level: 'task', taskId }));
    this.knownNested.delete(taskId);
    this.store.forgetMade(chatId, taskId);
  }

  /* ---------- what a chat does, and for how long ---------- */

  // Shown only: the chat's other fields did not change, so nothing is written.
  private showStep(chat: Chat, step: Chat['step']): void {
    chat.step = this.waitsThere(chat) ? null : step; // see the 'waits' event
    this.emit({ type: 'chat', chat: { ...chat } });
  }

  private showAgents(chat: Chat, r: Runtime): void {
    this.tellAgents(chat, r.agents);
    if (!r.inTurn) this.betweenTurns(chat, r);
  }

  private treeOf(chatId: Id): AgentTree {
    const tree = new AgentTree(() => this.iso());
    this.endedAgents.into(tree, chatId);
    return tree;
  }

  private tellAgents(chat: Chat, tree: AgentTree): void {
    const { agentsFrom } = chat;
    tree.on(chat);
    const news = tree.news(chat);
    this.endedAgents.keep(chat.id, news.type === 'agents' ? news.agents : (chat.agents ?? []), tree.gone);
    this.emit(news);
    if (news.type === 'agents' && chat.agentsFrom !== agentsFrom) this.emit({ type: 'chat', chat: { ...chat } });
  }

  // Those that ended more than a day ago leave, also in a chat that gets no message.
  private agentsDayOver(): void {
    try {
      this.store.atomic(() => {
        for (const id of this.endedAgents.dayOver()) {
          const chat = this.chats.get(id);
          if (!chat) continue;
          const tree = this.outside.treeOf(id) ?? this.runtimes.get(id)?.agents;
          if (tree) this.endedAgents.into(tree, id); // it may lack those that ended elsewhere
          if (tree?.shown) tree.on(chat);
          else this.endedAgents.show(chat);
          this.emit({ type: 'chat', chat: { ...chat } });
        }
      });
    } catch (err) {
      this.log(`could not let old agents go: ${appError(err)}`);
    }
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
    r.over!.timer = setTimeout(() => this.store.atomic(() => this.settle(chat, r)), this.goesOnMs);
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
    if (r.cut !== r.turn) chat.failedCommand = r.lastCommand.failed;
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
    this.agentsDayOver();
    for (const [id, r] of this.runtimes) {
      const chat = this.chats.get(id);
      if (!chat) continue;
      if (slept > 30_000) r.lastSign += slept; // the Mac slept: no chat could give a sign
      // The app's own request alone holds nothing up once the chat's calls have ended.
      const asksUser = (r.needsPermission && (!r.pairs.size || [...r.permissionRequests].some((p) => !r.pairs.has(p)))) || this.heldCalls(r).length > 0;
      this.restartIfFree(chat, r);
      const waits = asksUser || this.waitsThere(chat) || r.userQuestions.size > 0 || this.atLimit.isAtLimit(id) || r.interrupting || r.outgoing.some((a) => a.call);
      if (!r.proc || !r.inTurn || waits) {
        if (!chat.openElsewhere) this.sign(chat, r); // else the follower says it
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
    this.sleep.look();
    // Also what no event told. While nobody runs, and nobody is said to be at the work of a task, there is nobody to find.
    if ([...this.toldLookers.keys()].some((id) => this.tasks.has(id)) || [...this.runtimes].some(([id, r]) => this.chats.has(id) && stillRuns(this.chats.get(id)!, r))) this.lookSoon();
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
      } else if (this.goesIn(asker, ar)) {
        for (const a of mine) this.goesOn(asker, a);
        this.transcript(asker, { type: 'user_text', text: `[From the app] ${text}`, from: chat.id });
        ar.proc!.sendNow(forCli({ text: `[From the app] ${text}`, from: chat.id }));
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
    this.atLimit.interrupted(target.id);
    const step = this.doing(target);
    const was = step ? `It was ${step[0]!.toLowerCase()}${step.slice(1)}, for ${span(this.now() - Date.parse(target.step!.since))}. ` : '';
    this.newMessage({ from: caller.id, to: target.id, kind: 'interrupt', text: args.reason, status: 'delivered' });
    this.transcript(target.id, { type: 'note', text: interruptedBy(caller.name, `"${plainName(args.reason)}"`) });

    // Its waiting calls end with the turn, and the jobs that needed them. Its tickets stay: their answers come to it as
    // messages, as it was told.
    for (const rec of r.outgoing.filter((a) => a.call)) {
      this.cancelAsk(rec);
      this.goesOn(target.id, rec);
    }
    // Everyone who waited on this turn learns it now; the caller from this call's result, not from an extra message.
    const why = `"${caller.name}" interrupted "${name}" before it answered: "${plainName(args.reason)}".`;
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
      const starts = (d: Delivery) => d.from === 'user' && !d.shell && !d.quiet;
      r.queue.unshift(...unread.filter(starts));
      r.queue.push(...unread.filter((d) => !starts(d)).map((d) => ({ ...d, restored: true })));
      this.restore(target); // also what its calls held, or what it had not begun to work on
      // The next turn may be about something else: what this one was told ends here. The caller knows.
      this.replyToTells(target, r, { why }, new Set([caller.id]));
    };
    if (inTime && r.proc === proc) {
      // The next turn waits until the CLI has said what it had not read; if it does not say, it gets all of it again:
      // rather twice than never.
      const left = await Promise.race([unread, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000).unref())]);
      const resend = left ? r.sentNow.filter((d) => left.includes(forCli(d))) : r.sentNow;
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
        () => this.forgetPid(proc.pid),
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

  /* ---------- moves ---------- */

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
    if (opts.why === 'limit' && toAccount.provider === 'grok' && this.accountOf(chat).provider === 'grok') throw new Error('Only the user moves a chat between two Grok accounts.');
    if (opts.why === 'limit' && toAccount.provider === 'codex' && this.accountOf(chat).provider === 'codex') throw new Error('Only the user moves a chat between two Codex accounts.');
    if (this.atLimit.isMoving(chat.id)) throw new Error(`"${chat.name}" is already moving to another account.`);
    // Why a move at a limit failed is told to the chats that wait for this one too.
    const over = () => this.doneText(chat, opts.why === 'limit' ? this.chats.values() : []);
    const done = over();
    if (done) throw new Error(done);
    if (this.heldByMerge(chat)) throw new Error('The branch is being merged: move its implementer again in a moment.');
    if (opts.why === 'user') {
      if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
      if (this.atLimit.isMoving(chat.id)) throw new Error(`"${chat.name}" is already moving to another account.`);
    } else if (chat.openElsewhere) {
      throw new Error(`"${chat.name}" is open elsewhere.`);
    }
    const r = this.runtime(chat.id);
    if (this.atWork(r) || r.interrupting) throw new Error('Wait for its turn to end, or stop it first.');
    if (r.userQuestions.size > 0) throw new Error('Answer or skip its question first, or stop it.');
    if (r.permissionRequests.size > r.pairs.size) throw new Error('Wait for its permission request to be answered, or stop it first.');
    this.assertAllowed(chat.projectId, chat.taskId, toAccount, chat.cwd, ...this.cameFrom(chat));
    this.assertRunnable(toAccount);
    this.assertMayMove(chat, toAccount);

    const wasStopped = chat.state === 'stopped';
    this.atLimit.moveBegins(chat.id, opts.why, toAccount);
    let takeBack: (() => string | null) | null = null; // the copy that this move made, until it is written down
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
      const code = await this.codeFacts(chat);
      const turn = this.inLine();
      if (turn) await turn;
      await this.assertRanHere(chat);

      // Re-check invariants after awaiting process exit.
      if (this.closing) throw new Error('The app is closing.');
      if (this.chats.get(chat.id) !== chat) throw new Error(`"${chat.name}" is no longer in the app.`);
      const doneAfter = over();
      if (doneAfter) throw new Error(doneAfter);
      if (this.heldByMerge(chat)) throw new Error('The branch is being merged: move its implementer again in a moment.');
      if (!wasStopped && chat.state === 'stopped') throw new Error(`"${chat.name}" was stopped while moving.`);
      const freshTo = this.accounts.get(toAccount.id);
      if (!freshTo) throw new Error(`No account ${toAccount.id}`);
      if (chat.accountId === freshTo.id) return { ...chat };
      const moveWallAfter = this.moveWallReason(chat.accountId, freshTo.id);
      if (moveWallAfter) throw new Error(moveWallAfter);
      this.assertAllowed(chat.projectId, chat.taskId, freshTo, chat.cwd, ...this.cameFrom(chat));
      this.assertRunnable(freshTo);
      this.assertMayMove(chat, freshTo);

      const fromAccount = this.accountOf(chat);
      const oldModel = chat.model;
      this.settleFork(chat);
      const cut = this.undoPendingCopy(chat.id);
      const prevHandoff = this.store.handoff(chat.id);
      const oldFork = prevHandoff?.fork;
      const oldGeminiCopy = prevHandoff?.geminiCopy;
      const { account: srcAccount, sessionId: srcSessionId } = this.goesOnFrom(chat, prevHandoff);

      // A staged Claude copy that never ran goes first: found again as the source, it would hide what the original gained since.
      const stays = [cut, this.dropUnusedCopy({ fork: oldFork })];

      let nextLeft = [...(prevHandoff?.geminiLeft ?? [])];

      const briefSource: BriefSource = { fromAccountId: fromAccount.id, srcAccountId: srcAccount.id, srcSessionId, why: opts.why, code };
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
          code,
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
          sourcePath: oldFork?.sourcePath,
          srcCwd: chat.cwd,
          dstCwd: chat.cwd,
          before: ({ sourcePath, stagedPath, ino }) => {
            takeBack = () => this.undoPendingCopy(chat.id);
            this.saveHandoff(chat.id, { ...(prevHandoff ?? {}), forkPlan: { sourcePath, stagedPath, ino } });
          },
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
          takeBack = () => this.undoPendingCopy(chat.id);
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
                copied: { files: geminiFilesSign(freshTo, this.home, plan.sessionId), at: Date.now() },
                ...(plan.aside.length ? { aside: plan.aside } : {}),
                fallbackBrief: buildFallbackBrief().brief,
                briefSource,
              },
            };
          } else {
            this.undoPendingCopy(chat.id);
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

      const { policy, ...ruled } = this.rulesOf(chat);
      const mapped = mapModelAndEffort(fromAccount, freshTo, chat.model, chat.effort, ruled);
      mapped.model = allowedModel(policy, freshTo, mapped.model);
      const nextPermissionMode: PermissionMode = allowedMode(policy, freshTo.provider,
        freshTo.provider === 'local' && chat.permissionMode === 'auto'
          ? chat.isCoder
            ? 'accept_edits'
            : 'manual'
          : freshTo.provider === 'gemini' && chat.permissionMode === 'accept_edits'
            ? 'manual'
            : chat.permissionMode);
      this.releaseLocalSlot(chat.id, fromAccount.id);
      takeBack = null; // an error in there undoes nothing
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
        this.atLimit.moved(chat);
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
        if (opts.why === 'user') this.atLimit.freshTry(chat.id);
        else if (!opts.quiet) this.notify(chat, `${chat.name} moved to ${freshTo.name}`, `${limitWho} hit its limit. ${howText || 'Continuing there.'}`);
      });
      // Close any asks/tells/pairs that now cross the wall after moving accounts (manual or automatic handover).
      this.closeWalledAsks(`"${chat.name}" moved to another account.`);
      // An unstarted Gemini copy goes only AFTER the new state is safely committed: its source may be the only other one.
      stays.push(this.dropUnusedCopy({ geminiCopy: oldGeminiCopy }));
      for (const text of stays) if (text) this.transcript(chat.id, { type: 'note', text });
      this.log(`${this.who(chat.id)} moved from ${fromAccount.name} to ${freshTo.name} (${opts.why}, ${mode})`);
    } catch (err) {
      try {
        const left = takeBack?.();
        if (left) this.transcript(chat.id, { type: 'note', text: left });
      } catch (failed) {
        this.log(`taking back the copy of a move of ${this.who(chat.id)} failed: ${appError(failed)}`);
      }
      throw err;
    } finally {
      this.atLimit.moveEnds(chat.id);
    }

    if (!wasStopped && !this.closing && (opts.start || r.queue.some((d) => !d.restored))) {
      this.ensureProcess(chat);
    }
    return { ...chat };
  }

  // The session that the chat goes on from: its own, or the one that was copied for it, as long as no turn ran on the copy.
  private goesOnFrom(chat: Chat, handoff: ChatHandoff | undefined): { account: Pick<Account, 'id' | 'name' | 'provider' | 'configDir'>; sessionId: string | null } {
    const own = this.accountOf(chat);
    const copy = handoff?.fork ?? handoff?.geminiCopy;
    return copy ? { account: this.accountConfig(copy.sourceAccountId) ?? own, sessionId: copy.sourceSessionId } : { account: own, sessionId: chat.sessionId };
  }

  // The app needs the copy of a session no more that it made for a chat, as no turn of the chat ran on it. It goes, and what
  // lay there before is back, but only when the original has all that is in it: the user may have gone on with the copy
  // outside the app, or the original may be gone. Else both stay where they are, and the text for the transcript says where.
  private dropUnusedCopy({ fork, geminiCopy: gemini }: Pick<ChatHandoff, 'fork' | 'geminiCopy'>): string | null {
    const stays = (file: string, before = '') => `The copy of this session at ${file} stays there: it may hold more than the original.${before}`;
    if (fork?.stagedPath) {
      const [file, is] = [fork.stagedPath, fileNumber(fork.stagedPath)];
      if (is && (!fork.sourcePath || !hasAllOf(fork.sourcePath, file))) return stays(file);
      if (is) removeStagedFork(file, fork.sourcePath);
      if (is === null || fileNumber(file) !== 0) return `A copy of this session may still be at ${file}: the app could not look there, or not remove it.`;
    }
    if (!gemini) return null;
    // The app writes the database anew when it copies it. The log beside it is the same in both, and grows with each turn.
    const logBeside = (db: string) => logOf(path.join(path.dirname(path.dirname(db)), 'brain'), gemini.sourceSessionId);
    const isThere = [gemini.copiedDbPath, gemini.copiedBrainPath].some((p) => p && existsSync(p));
    if (isThere && !(existsSync(gemini.sourceDbPath) && hasAllOf(logBeside(gemini.sourceDbPath), logBeside(gemini.copiedDbPath)))) {
      const aside = (gemini.aside ?? []).map((a) => a.asidePath).filter((p) => !/-(wal|shm)$/.test(p) && existsSync(p));
      return stays(gemini.copiedDbPath, aside.length ? ` The older one that lay there before is kept at ${aside.join(' and ')}.` : '');
    }
    this.store.keep(); // first the disk has it that the chat does not need the copy
    removeGeminiCopy(gemini.copiedDbPath, gemini.copiedBrainPath, gemini.sourceDbPath);
    restoreGeminiAside(gemini.aside);
    return null;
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
    code?: CodeFacts,
  ): { hasHistory: boolean; brief: string } {
    const viewerAccountId = toAccount.id;
    const wall = this.hasWall(viewerAccountId);
    const unread = this.store.queuedTo(chat.id);
    const ownCalls = new Set<string>();
    const records = briefRecords(this.store, chat.id);
    const maySee = ({ item }: TranscriptEvent): boolean => {
      if (item.type === 'user_text' && item.from !== 'user' && item.from !== 'app') return !!this.visiblePeer(viewerAccountId, item.from);
      if (!wall) return true;
      // The app's notes, and what its tools were told and gave back, do not say whose words they hold.
      if (item.type === 'tool_call') {
        const own = !CHAT_TOOLS.some((t) => item.name.endsWith(`__${t}`));
        if (own) ownCalls.add(item.callId);
        else if (item.subagentOf) ownCalls.delete(item.subagentOf); // what that agent brings back may be an answer
        return own;
      }
      if (item.type === 'tool_result') return ownCalls.has(item.callId);
      if (item.type === 'permission_request') return !OWN_REQUESTS.includes(item.tool) && !CHAT_TOOLS.some((t) => item.tool.endsWith(`__${t}`));
      return !['note', 'error', 'subagent'].includes(item.type) && !(item.type === 'user_text' && item.from === 'app');
    };
    // What it has not read yet comes to it by itself.
    const comes = ({ item }: TranscriptEvent): boolean =>
      item.type === 'user_text' && unread.some((m) => m.from === item.from && (item.from === 'user' ? item.text === m.text : item.text.includes(m.text)));
    const visible = new Set(records.events.filter(maySee));
    const seen = new Set([...visible].filter((e) => !comes(e)));
    // The file of the earlier session holds all of it: it is not named once a wall left something out, or may have in the
    // part that was not read here. A line of a chat that the app does not know may be from behind any wall that stands.
    const walled = ({ item }: TranscriptEvent): boolean => {
      if (item.type !== 'user_text' || item.from === 'user' || item.from === 'app') return wall;
      const peer = this.chats.get(item.from) ?? this.removed.get(item.from);
      return peer ? !!this.wallBetween(viewerAccountId, peer) : wall;
    };
    const leftOut = (wall && records.partial) || records.events.some((e) => !visible.has(e) && walled(e));
    const transcript = records.events.flatMap((e) => (seen.has(e) ? e : (hidden(e) ?? [])));
    const [first] = records.orders.events;
    const orders = { ...records.orders, events: records.orders.events.filter((e) => maySee(e) && !comes(e)), fromStart: records.orders.fromStart && !!first && maySee(first) && !comes(first) };
    const historyPath = this.historyFileOf(srcAccount, srcSessionId, chat.cwd);
    // A CLI on a screen names its session before any turn; notes and errors of the app are no history either.
    const anyHistory =
      !!(srcSessionId && (chat.lastTurnAt || historyPath)) ||
      hasExtraHistory ||
      [...seen].some(({ item }) => item.type !== 'note' && item.type !== 'error') ||
      !!(chat.card.knows || chat.card.sendMe || chat.card.asksUserFirst) ||
      !!chat.needs?.length;
    if (!anyHistory) return { hasHistory: false, brief: '' };

    const nameOf = (id: Id) => this.visiblePeer(viewerAccountId, id)?.name ?? 'another chat';
    const openAsks: { direction: 'incoming' | 'outgoing'; peerName: string; text: string; outside?: boolean }[] = [];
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
      openAsks.push({ direction: 'incoming', peerName: peer.name, text: m?.text ?? '', outside: !!m?.readOutside });
    }
    // Its last words with others, and all that is still on its way to them. The user's own words stand in the orders.
    const recent = this.store.recentMessagesOf(chat.id, 12).filter((m) => m.from !== 'user');
    const recentMessages = [...sentUnread(this.store, chat.id).filter((m) => !recent.some((x) => x.id === m.id)), ...recent]
      .filter((m) => !(m.to === chat.id && m.status === 'queued') && !(m.parts && m.status === 'failed')) // a failed one lives on in parts
      .filter((m) => !(wall && m.from === 'app' && !m.parts && !m.replyTo) && this.visibleMessage(viewerAccountId, m))
      .map((m) => ({
        from: m.from === 'user' ? 'user' : m.from === 'app' ? 'app' : nameOf(m.from),
        kind: m.kind,
        text: m.parts ? this.visibleParts(viewerAccountId, m.parts).map((p) => p.text).join('') : m.text,
        at: m.at,
        byLocal: m.byLocal,
        ...(m.from === chat.id ? { to: nameOf(m.to) } : {}),
        ...(m.status === 'answered' ? { state: 'answered' } : m.from !== chat.id ? {} : m.status === 'queued' ? { state: 'not read yet' } : m.status === 'failed' ? { state: 'not delivered' } : m.kind === 'tell' && !hasReply(this.store, m.id) ? { state: 'delivered, no reply so far' } : {}),
        outside: !!m.readOutside,
      }));
    const rules = this.rulesOf(chat);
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
        waiting: unread.filter((m) => m.from === 'user' || (m.from !== 'app' && !!this.visiblePeer(viewerAccountId, m.from))).length,
        transcript,
        partial: records.partial,
        orders,
        code,
        rules: { text: rules.text, mayPublish: rules.mayPublish },
        historyPath: leftOut ? null : historyPath,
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
    return this.buildSafeBrief(chat, from, account, read, src?.srcSessionId ?? null, src?.why ?? 'user', r, true, src?.code).brief;
  }

  // What git says of a coder's worktree, once the app has settled where its code is.
  private async codeFacts(chat: Chat): Promise<CodeFacts | undefined> {
    if (!chat.isCoder || !chat.taskId) return undefined;
    const check = this.codeChecks.get(chat.taskId);
    if (check) await Promise.race([check, delay(CODE_WAIT_MS, undefined, { ref: false })]);
    const task = this.tasks.get(chat.taskId);
    const folder = task?.codeWorktreePath ?? task?.worktreePath;
    return task && folder ? readCode(folder, task.baseBranch, this.iso()) : undefined;
  }

  // Where a previous session's full history lives on disk, only if the file actually exists.
  private historyFileOf(account: Pick<Account, 'provider' | 'configDir'>, sessionId: string | null, cwd: string): string | null {
    if (!sessionId || account.provider === 'local' || account.provider === 'grok') return null; // where Grok 2 keeps it stands nowhere
    if (account.provider === 'claude') return findTranscript(claudeConfigRoot(account, this.home), sessionId, cwd)?.file ?? null;
    if (account.provider === 'codex') return codexFile(codexHome(account, this.home), sessionId);
    const p = logOf(geminiBrainDir(account, this.home), sessionId);
    return existsSync(p) ? p : null;
  }

  // Starts an idle or stopped chat fresh on the same account with a factual summary of its transcript.
  private async startFreshChat(chat: Chat): Promise<Chat> {
    if (this.atLimit.isMoving(chat.id)) throw new Error(`"${chat.name}" is already moving.`);
    if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
    await this.assertRanHere(chat);
    if (this.atLimit.isMoving(chat.id)) throw new Error(`"${chat.name}" is already moving.`);
    const done = this.doneText(chat);
    if (done) throw new Error(done);
    const r = this.runtime(chat.id);
    if (r.inTurn || r.starting || r.interrupting || this.atLimit.cutTurn(chat.id)) throw new Error(`"${chat.name}" is busy: wait for its turn to finish first.`);
    const account = this.accountOf(chat);
    const wasStopped = chat.state === 'stopped';
    this.atLimit.moveBegins(chat.id, 'fresh', account);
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
      const code = await this.codeFacts(chat);
      // Meanwhile the app may have closed, or the user removed or stopped the chat.
      if (this.closing) throw new Error('The app is closing.');
      if (this.chats.get(chat.id) !== chat) throw new Error(`"${chat.name}" is no longer in the app.`);
      const over = this.doneText(chat);
      if (over) throw new Error(over);
      if (!wasStopped && chat.state === 'stopped') throw new Error(`"${chat.name}" was stopped before it started fresh.`);
      this.settleFork(chat);
      const handoff = this.store.handoff(chat.id);
      const src = this.goesOnFrom(chat, handoff);
      const stays = [this.dropUnusedCopy({ fork: handoff?.fork })]; // before the summary, which names the file that is there
      const built = this.buildSafeBrief(chat, account, account, src.account, src.sessionId, 'user', r, false, code);
      const hasHistory = built.hasHistory;
      const brief = built.brief;
      const briefSource: BriefSource = { fromAccountId: account.id, srcAccountId: src.account.id, srcSessionId: src.sessionId, why: 'user', code };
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
        if (!wasStopped && !this.atLimit.stands(chat.id)) {
          chat.state = r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
        }
        this.saveChat(chat);
        this.transcript(chat.id, { type: 'note', text: hasHistory ? 'Started fresh with a summary.' : 'Started a fresh session.' });
      });
      stays.push(this.dropUnusedCopy({ geminiCopy: handoff?.geminiCopy }));
      for (const text of stays) if (text) this.transcript(chat.id, { type: 'note', text });
      this.log(`${this.who(chat.id)} started fresh with a summary`);
    } finally {
      this.atLimit.moveEnds(chat.id);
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
        this.atLimit.isMoving(nextId) ||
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

  // Many chats can start or move at the same moment: one after the other, each in a round of the event loop of its own, so that
  // the engine answers in between. null: it is its turn now.
  private inLine(): Promise<void> | null {
    if (this.line) return new Promise((resolve) => this.line!.push(resolve));
    this.line = [];
    const next = () => {
      const first = this.line!.shift();
      if (!first) return void (this.line = null);
      first();
      setImmediate(next);
    };
    setImmediate(next);
    return null;
  }

  // Goes on with what is queued: in its CLI, or in one that starts now.
  private run(chat: Chat): void {
    if (this.runtime(chat.id).proc) this.drain(chat.id);
    else this.ensureProcess(chat);
  }

  // Starts the next queued delivery soon, outside the adapter's event listener: an adapter may still be
  // finishing the event that ended the turn.
  private drain(chatId: Id): void {
    setImmediate(async () => {
      try {
        const chat = this.chats.get(chatId);
        const r = chat && this.runtime(chatId);
        const begins = !!r?.proc && !r.inTurn && !r.starting && !r.interrupting && r.queue.some((d) => !d.restored);
        if (begins && chat?.sessionId && (await this.stillOpenElsewhere(chat))) return this.waitsForFreed(chat);
        this.drainNow(chatId);
      } catch (err) {
        this.log(`starting the next turn of ${this.who(chatId)} failed: ${appError(err)}`);
      }
    });
  }

  // It is open elsewhere: freed() goes on with it. But not with one that is not shown so, as where its own turn ended is not
  // saved yet (outside.ts): that one is asked again after the next try of the database.
  private waitsForFreed(chat: Chat): void {
    if (!chat.openElsewhere) this.held.startsLater(chat.id);
  }

  // The database takes writes again: what waits in this chat goes, also when its CLI has ended.
  private roomAgain(chatId: Id): void {
    const chat = this.chats.get(chatId);
    const r = chat && this.runtime(chatId);
    if (!chat || r?.proc || ['stopped', 'crashed', 'account_limit'].includes(chat.state) || !r?.queue.some((d) => !d.restored)) return this.drain(chatId);
    if (this.held.holdsStart(chatId)) return; // another write has failed since
    try {
      this.ensureProcess(chat);
    } catch (err) {
      this.log(`starting ${this.who(chatId)} failed: ${appError(err)}`);
    }
  }

  private drainNow(chatId: Id): void {
    if (this.closing) return;
    const chat = this.chats.get(chatId);
    if (!chat || this.heldByMerge(chat) || this.atLimit.holdsStart(chatId) || this.held.holdsStart(chatId)) return;
    const r = this.runtime(chatId);
    this.dropOrders(r);
    if (this.atLimit.holdsBack(chat, r)) return;
    if (this.policy.on && r.proc && !r.inTurn && !r.starting && !r.interrupting && r.queue.some((d) => !d.restored) && this.policy.refusal(chat)) {
      const now = r.queue.filter((d) => !d.restored); // it came while the last turn ran
      r.queue = r.queue.filter((d) => d.restored);
      for (const d of now) this.deliver(chat, d); // refused there
      return;
    }
    if (!r.proc || r.inTurn || r.starting || r.interrupting || this.restartIfFree(chat, r)) return;
    this.dropWalled(chat);
    // What is restored goes in with the next message and starts no turn. A slash command must be a whole prompt: it gets its
    // own turn first, after the user's messages from before it. Not what just failed: it would fail for ever.
    let i = r.queue.findIndex((d) => !d.restored);
    if (i >= 0 && this.policy.on && this.policy.stale(chat)) return this.restartProcess(chat, r); // also with a draft or a background task there: no turn starts as it runs now
    if (this.stricter.holds(chat, r.proc, i >= 0, this.atWork(r)) || i < 0) return;
    if (!this.acquireLocalSlot(chat)) return;
    const command = r.queue.findIndex((d, n) => (d.restored ? !r.failed.has(d.messageId) : n === i) && slashName(d.text));
    if (command >= 0) i = r.queue.slice(0, command).findLastIndex((d) => d.from === 'user' && !d.shell && !d.quiet && !slashName(d.text) && !r.failed.has(d.messageId));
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
        m.kind === 'answer' ? this.answerLetter(from!, m.replyTo ?? m.id, this.wroteLocally(m, from!) ? asMaterial(from!.name, m.text) : m.text, m.readOutside ?? null)
        : m.kind === 'ask' || m.kind === 'tell' ? this.letter(from!, m.text, m.summary, m.readOutside ?? null)
        : m.byApp ? `[From the app] ${m.text}`
        : m.text;
      const images = m.images && this.storedImages(m.images);
      const answerTo = needs.find((a) => a.answer === m.id); // a job goes on once it is read
      return [{ text, from: m.from, waiter: null, messageId: m.id, restored: true, ...(answerTo ? { answerTo } : {}), ...(m.byApp ? { byApp: true } : {}), ...(m.kind === 'shell' ? { shell: true } : {}), ...(m.corrects !== undefined ? { quiet: true } : {}), ...(images ? { images } : {}) }];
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
    // What the CLI has begun by itself, or in a mode the user has taken from it, gets nothing more.
    const alone = typed && (!d.text || !!this.stricter.looser(chat));
    const restored = command || alone ? [] : r.queue.slice(0, before < 0 ? undefined : before).filter((q) => q.restored && !slashName(q.text));
    r.queue = r.queue.filter((q) => !restored.includes(q));
    const all = [...restored, ...also, d];
    // One that a turn had already, and that comes again after an error, is no new order.
    const again = (q: Delivery) => !!q.restored && !!q.messageId && (r.shown.has(q.messageId) || this.store.showsMessage(chat.id, q.messageId));
    const orders = all.filter((q) => (q.from === 'user' ? !q.byApp && !q.shell && !slashName(q.text) : this.isOrder(chat, q.messageId)) && !again(q));
    if (orders.length) this.newOrder(chat, r, orders.some((q) => q.from === 'user'), all.some(again));
    r.turnFor = all.some((q) => q !== d && q.from === 'user' && !q.shell) ? 'user' : turnFor(d);
    r.userSpokeLast = d.from === 'user' && !d.byApp && !chat.readOutside; // still there: this goes on with what a cut turn read
    r.commandTurn = command;
    r.lastStep = null;
    r.toolNames.clear();
    r.sentNow = [];
    this.workedOn(r, r.opened); // of a turn that a limit cut: this one goes on with it
    r.opened = [];
    r.lastSign = this.now();
    r.calls.clear();
    // A turn the CLI starts by itself goes on with what an agent of its brought back: the list stays.
    this.endedAgents.into(r.agents, chat.id); // it may have been open elsewhere since
    if (!typed || d.text) {
      this.newWork(chat, r, all);
      r.agents.nextMessage();
      r.lastCommand.nextMessage();
    }
    r.agents.on(chat);
    this.endedAgents.keep(chat.id, [], r.agents.gone);
    chat.failedCommand = null;
    chat.step = this.stepNow(chat, r);
    // The CLI gets all of it as one prompt; the transcript keeps each with its own sender.
    let text = (typed ? restored : [...restored, d]).map(forCli).join('\n\n');
    const images = (typed ? restored : all).flatMap((q) => q.images?.data ?? []);
    r.turnWaiters = [d, ...restored, ...also].flatMap((q) => q.waiter ?? []);
    r.given = all.flatMap((q) => q.messageId ?? []);
    for (const id of r.given) if (!r.toldBy.has(id) && this.store.getMessage(id)?.kind === 'tell') r.toldBy.set(id, 'owed');
    this.keepTold();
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
    const takesNotes = !command && !alone;
    const brief = takesNotes ? this.currentBrief(chat, r) : undefined; // before the transcript gets what this turn reads
    // Notes about the user's messages to this chat's managed chats, and other news that is worth no turn of its own; not what
    // still waits in the queue.
    const notes = takesNotes ? this.store.messagesTo(chat.id, 'note', 'queued').filter((n) => !r.given!.includes(n.id) && !r.queue.some((q) => q.messageId === n.id)) : [];
    let front = ''; // what the app puts before the message
    if (notes.length) {
      front = notes.map((n) => `${NOTE_BEGINS}${this.noteFor(n)}`).join('\n');
      for (const n of notes) {
        r.given!.push(n.id);
        // From a chat: an answer that was kept for this turn.
        if (!shown(n.id, true)) this.transcript(chat.id, n.from === 'app' ? { type: 'note', text: n.text } : { type: 'user_text', text: n.text, from: n.from, messageId: n.id });
      }
    }
    r.heard = new Set([...(typed && !d.text ? r.heard : []), ...r.given]);
    this.atLimit.turnBegins(chat.id, [...r.given]);
    r.telling = null;
    const news = takesNotes ? this.rulesNews(chat, r) : null;
    if (news) {
      front = `${NOTE_BEGINS}${news}${front && `\n\n${front}`}`;
      if (!shown(r.telling)) this.transcript(chat.id, { type: 'note', text: news });
    }
    r.sendingBrief = false;
    if (brief) {
      r.sendingBrief = true;
      front = `${NOTE_BEGINS}${brief}${front && `\n\n${front}`}`;
    }
    if (front) text = [forCli({ text: front, from: 'app' }), ...(text || images.length ? [NOTES_END] : []), ...(text ? [text] : [])].join('\n\n');
    for (const q of all) if (q.text && !q.shell && !q.shown && !shown(q.messageId, q.restored !== undefined)) this.transcript(chat.id, { type: 'user_text', text: q.text, from: q.byApp ? 'app' : q.from, ...(q.images ? { images: q.images.refs } : {}), ...withId(q.messageId) });
    for (const id of r.given) this.hasRead(this.store.getMessage(id));
    this.updateWaiting(chat.id); // it works on something else now than the answer of a ticket
    if (!chat.waitingFor && !r.needsPermission && !r.userQuestions.size) chat.state = this.begun(r) ? 'working' : 'starting';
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

  // The count of its agents starts again, and nobody has to answer for the ones before. Not with the user's own answer about them.
  private newWork(chat: Chat, r: Runtime, all: Delivery[]): void {
    if (all.some((q) => q.byApp && q.text === r.swarm.told)) return;
    const open = [...r.pairs.values()].find((p) => p.tool === MORE_AGENTS);
    if (open) this.answerPair(r, open.id, true, false, { to: chat, starts: true });
    r.swarm = new Swarm();
  }

  // Hands a message to a chat: at once if it is free, else when its turn ends. Starts the process if needed.
  // Why a removed chat, one that the app only shows, or one in a finishing or done task, takes no new work; null for any other chat.
  // readers: the chats that may read it, when it is not only for the user.
  private doneText(chat: Chat, readers: Iterable<Chat> = []): string | null {
    if (this.removed.has(chat.id)) return this.goneText(chat);
    if (chat.found) return this.foundText(chat);
    const task = chat.taskId ? this.tasks.get(chat.taskId) : undefined;
    return task ? this.taskClosed(task, readers) : null;
  }

  // For the user it is a branch; the chats know it as a task.
  private taskClosed(task: Task, readers: Iterable<Chat> = []): string | null {
    const ends = this.finishing.has(task.id) ? 'finishing' : task.status === 'done' ? 'done' : null;
    return ends && `${![...readers].length ? `Branch "${task.name}"` : this.allSee(task, readers) ? `Task "${task.name}"` : 'Its task'} is ${ends}.`;
  }

  private allSee(task: Task, readers: Iterable<Chat>): boolean {
    return [...readers].every((c) => this.seesTask(c, task));
  }

  // 'starting': the chat's process did not run; it starts now and takes the message as its first turn.
  private deliver(chat: Chat, d: Delivery): 'delivered' | 'starting' | 'queued' | 'refused' {
    const r = this.runtime(chat.id);
    const gone = this.doneText(chat, this.chats.values());
    if (!d.messageId && !d.about && !gone) d = { ...d, messageId: this.newMessage({ from: d.from, to: chat.id, kind: 'note', text: d.text, status: 'queued' }).id };
    if (d.answerTo && d.messageId) d.answerTo.answer = d.messageId;
    if (this.atLimit.movesFirst(chat, r)) {
      r.queue.push(d);
      this.setMessageStatus(d.messageId, 'queued');
      void this.atLimit.lazyHandoverAndRun(chat);
      return 'starting';
    }
    const limit = gone ?? (chat.state === 'stopped' ? `The user stopped "${chat.name}".` : (this.policy.holds(chat) ?? this.atLimit.limitText(chat)));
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
      this.newMessage({ from: 'app', to: m.from, kind: 'note', replyTo: m.id, status: 'queued', text: `Your message to "${chat.name}" was not delivered: ${why} It said: ${cutTo(m.text, 300)}` });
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
    // A call the chat gave up on (its CLI ended the request) becomes a ticket, also when that was before the ask went out.
    if (signal?.aborted) this.ticket(rec);
    else signal?.addEventListener('abort', () => this.ticket(rec), { once: true });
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

  // wordless: the text is the app's alone, with no word of a chat, so nothing that one read from outside is in it.
  // readIn: the asker's turn in which another call of its returns the same text.
  private answerAsk(rec: AskRec, by: Chat, text: string, opts: { readIn?: number; reason?: string; summary?: string | null; wordless?: boolean } = {}): void {
    const needs = by.needs?.length && !this.onlyAnswers(by) ? `\n\n[From the app] The user is shown already that "${by.name}" waits for them: ${by.needs.map((n) => `"${plainName(n.what)}"`).join(', ')}. Do not ask them again for it.` : '';
    if (!rec.done) this.store.atomic(() => this.settleAnswered(rec, by, text + needs, { ...opts, wordless: opts.wordless && !needs }));
  }

  private settleAnswered(rec: AskRec, by: Chat, text: string, opts: { readIn?: number; reason?: string; summary?: string | null; wordless?: boolean }): void {
    this.finishAsk(rec);
    this.dropNotes({ id: rec.messageId, from: rec.from });
    const shown = this.onlyAnswers(by) ? asMaterial(by.name, text) : text;
    const outside = opts.wordless ? null : by.readOutside;
    const letter = this.answerLetter(by, rec.id, shown, outside);
    // In the asker's hands: as the result of its call, or of another call that ends with the same text.
    const read = opts.readIn !== undefined || (!!rec.call && !rec.joined);
    if (!rec.silent) {
      this.setMessageStatus(rec.messageId, 'answered');
      const m = this.newMessage({ from: by.id, to: rec.from, kind: 'answer', text, replyTo: rec.messageId, status: 'queued', reason: opts.reason ?? null, ...(opts.summary ? { summary: opts.summary } : {}), readOutside: outside ?? undefined });
      rec.answer = m.id;
      const asker = this.chats.get(rec.from);
      if (read && asker) this.handed(asker, m.id, opts.readIn ?? rec.turn);
      this.links.roundTrip(by.id, rec.from);
    } else if (!read) {
      rec.answer = this.newMessage({ from: by.id, to: rec.from, kind: 'note', text: letter, status: 'queued', readOutside: outside ?? undefined }).id;
    }
    const d: Delivery = { text: letter, from: by.id, waiter: null, messageId: rec.answer ?? null, answerTo: rec };
    if (rec.late) {
      const asker = this.chats.get(rec.from);
      if (!read && asker) this.keep(asker, d);
      return;
    }
    if (rec.call || opts.readIn !== undefined) this.goesOn(rec.from, rec);
    if (rec.call) {
      this.resolveCall(rec, { text: inFront(by.name, outside) + shown, answer: rec.answer });
      return;
    }
    this.updateWaiting(rec.from);
    const asker = this.chats.get(rec.from);
    if (opts.readIn === undefined && asker) this.deliver(asker, d);
  }

  private answerLetter(by: Chat, ticket: string, text: string, outside?: OutsideText | null): string {
    if (this.store.getMessage(ticket)?.kind === 'tell') return `[Reply to your message] ${this.header(by, outside).slice(1, -1)}\n${text}`;
    return `[Answer to your ask, ticket ${short(ticket)}] ${this.header(by, outside).slice(1, -1)}\n${text}`;
  }

  private withSaid(rec: Pick<AskRec, 'to' | 'said'> & { from?: Id }, reason: string): string {
    const by = this.chats.get(rec.to) ?? this.removed.get(rec.to);
    if (rec.said && by?.readOutside) {
      reason += `\n${inFront(by.name, by.readOutside).trimEnd()}`;
      if (rec.from) this.tookIn(this.chats.get(rec.from), passedOn(by.readOutside)); // else with the message that it goes into
    } else if (rec.said && rec.from && by?.heardOutside) this.heard(this.chats.get(rec.from), passedOn(by.heardOutside));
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
    // The app's own words, but for what the chat had replied.
    const note = () => this.newMessage({ from: sender, to: rec.from, kind: 'note', text: news, status: 'queued', readOutside: (!walled && rec.said && to?.readOutside) || undefined }).id;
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
      const asked = JSON.stringify(cutTo(this.store.getMessage(rec.messageId)?.text ?? '', 200));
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
    const recs = [...this.takeWaiting(r), ...this.atLimit.dropCut(chatId, reason)];
    this.atLimit.moveOver(chatId);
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
    // Who told it something that no turn got yet hears it too: they were told that it arrives now, or soon.
    for (const { messageId: id } of r.queue) if (id && !r.toldBy.has(id) && this.store.getMessage(id)?.kind === 'tell') r.toldBy.set(id, 'owed');
    this.replyToTells(chat, r, { why: reason }, new Set(recs.map((a) => a.from)));
  }

  // Asks and tells that their target cannot take (whyNot) are answered at once and recorded as failed; not a tell to a chat
  // at its limit, which waits there.
  private refuse(caller: Chat, target: Chat, kind: 'ask' | 'tell', args: { message: string; reason: string; summary?: string | null }, refusal: Refusal | null): ToolResult | null {
    if (!refusal) return null;
    const { why } = refusal;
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

  // For another chat to read.
  private hiddenReason(rules: MergedRules, chat: Chat): string | null {
    const account = this.accounts.get(chat.accountId);
    if (!account) return 'its account is not in accounts.json';
    const refusal = accountRefusal(rules, account, 'task');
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
    if (c.state === 'stopped') throw new ToolError(this.doneText(c, [c]) ?? STOPPED_YOU);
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
  // now goes to the heir. A ticket says which ask it is; else its asker's name does. A name is looked up in the chat's own
  // project first (findChat): when who gave it this work is a namesake elsewhere, the chat has to say which of them it means.
  private meant(caller: Chat, ref: string, ticket?: string): string {
    const r = this.runtime(caller.id);
    const open = [...r.during.map((x) => x.rec), ...r.turnWaiters, ...r.questions, ...r.jobs.flatMap((j) => j.askers)].filter((a) => !a.done);
    const asked = ticket && open.find((a) => short(a.id) === short(ticket.trim()));
    if (asked) return asked.from;
    const named = (id: Id) => id === ref || nameKey((this.chats.get(id) ?? this.removed.get(id))?.name ?? '') === nameKey(ref);
    const tellers = [...r.toldBy.keys()].flatMap((id) => (r.queue.some((d) => d.messageId === id) ? [] : (this.store.getMessage(id)?.from ?? [])));
    const gaveWork = this.chats.has(ref) ? [] : [...new Set([...open.map((a) => a.from), ...tellers])].filter(named).flatMap((id) => this.chats.get(id) ?? []);
    const other = gaveWork.length ? this.findChat(caller, ref) : null;
    const namesakes = gaveWork.filter((c) => c !== other && this.canChatsTalk(caller.accountId, c.accountId));
    if (other && namesakes.length) {
      const where = (c: Chat) => `project ${plainName(this.projects.get(c.projectId)?.name ?? '')}: ${c.id}`;
      throw new ToolError(`Not sent: more than one chat is named "${ref}". Who gave you work you have not finished is in ${namesakes.map(where).join(', and in ')}. The one in your own project is in ${where(other)}. Call again with the id of the one you mean.`);
    }
    return open.some((a) => named(a.from)) ? ref : (open.find((a) => a.was?.some(named))?.from ?? ref);
  }

  // A chat is named by id or by name; a name is looked up in the caller's project first.
  private findChat(caller: Chat, ref: string): Chat {
    const byId = this.both.hides(ref) ? undefined : this.chats.get(ref);
    if (byId && !byId.found) return byId;
    const namedAll = [...this.chats.values()].filter((c) => !c.found && !this.both.hides(c.id) && nameKey(c.name) === nameKey(ref));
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
    if (found) throw new ToolError(this.visiblePeer(caller.accountId, found) ? this.foundText(found) : `Refused: cannot reach "${ref}" because ${this.wallBetween(caller, found)}.`);
    const gone = this.removed.get(ref) ?? [...this.removed.values()].find((c) => nameKey(c.name) === nameKey(ref));
    if (gone && this.visiblePeer(caller.accountId, gone)) throw new ToolError(`${this.goneText(gone)} Use list_chats.`);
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
    const hidden = this.hiddenReason(this.rulesOf(caller), target);
    if (hidden) throw new ToolError(`Refused: "${target.name}" is hidden from you because ${hidden}.`);
    // A rule holds for the chat wherever it lives: its own scope may ban its account, whatever the caller's allows.
    if (this.policy.on) await this.policy.askAgain(this.accountOf(target));
    const own = this.policy.refusal(target) ?? accountRefusal(this.rulesFor(target.projectId, target.taskId), this.accountOf(target), 'task');
    if (own) throw new ToolError(`Refused: "${target.name}" may not run under its own rules: ${own}.`);
    if (await this.stillOpenElsewhere(target, false)) {
      throw new ToolError(`Refused: "${target.name}" is open elsewhere (outside the app), so it is read only here until the user closes it there.`);
    }
    const done = this.doneText(this.removed.has(caller.id) ? caller : target, [caller]); // either may have been removed while this waited
    if (done) throw new ToolError(done);
    this.assertNotStopped(caller, target);
    this.assertRunnable(this.accountOf(target), (m) => new ToolError(m));
    return target;
  }

  // An Ask first chat that gives an Auto chat work would get around the user's word: they are asked, once for the pair.
  // Chats that wrote to each other many times without a word from the user may go in circles: the user is asked too. Null:
  // the message may go out now. An answer is no work: the other chat asked for it.
  private needsWord(caller: Chat, target: Chat, tool: 'ask' | 'tell'): PairRequest['tool'] | null {
    const r = this.runtime(caller.id);
    const answers =
      tool === 'ask'
        ? this.runtime(target.id).outgoing.some((a) => a.question && a.to === caller.id && !a.done)
        : r.during.some((x) => x.rec.from === target.id && !x.rec.done) || !!this.answering(r, target);
    if (answers) return null;
    const no = this.loops.refused(caller.id, target.id);
    if (no) throw this.loopRefused(caller, target.id, no);
    const over = this.loopBrake ? this.loops.over(caller.id, target.id) : null;
    if (over && !this.night.on) return over.size > 2 ? RING_GO_ON : GO_ON;
    if (over) {
      this.night.messages(over, caller.projectId);
      this.loops.answered(over, true, false);
    }
    if (permissionRank(caller.permissionMode) < permissionRank(target.permissionMode) && !caller.givesWorkTo?.includes(target.id)) return GIVE_WORK;
    return this.asksOutside(caller, target) ? OUTSIDE_WORK : null;
  }

  // Does a rule keep the words of this chat, which has read text from outside, from becoming work for that one before the user agrees?
  private asksOutside(caller: Chat, target: Chat | undefined): boolean {
    const read = caller.readOutside;
    return !!read && !!target && !caller.givesOutsideTo?.includes(target.id) && [caller, target].some((c) => this.rulesFor(c.projectId, c.taskId).askOutside);
  }

  private loopRefused(caller: Chat, to: Id, who: ReadonlySet<Id>): ToolError {
    return new ToolError(
      `Refused: the user said no, ${this.youAnd(caller, to, who)} may not write to each other any more until the user writes to one of you. Do not try again: finish with what you have and say where things stand.`,
    );
  }

  // Those that a brake asked about, for one of them: it hears only the names of chats that it has written with.
  private youAnd(caller: Chat, to: Id, who: ReadonlySet<Id>): string {
    const others = [...new Set([to, ...who])].filter((id) => id !== caller.id);
    const wrote = new Set(others.length > 1 ? this.store.wroteWith(caller.id) : []);
    const known = others.filter((id) => id === to || (wrote.has(id) && !!this.visiblePeer(caller.accountId, id)));
    const names = known.map((id) => `"${(this.chats.get(id) ?? this.removed.get(id))?.name ?? id}"`);
    const all = ['you', ...names, ...(known.length < others.length ? ['other chats'] : [])];
    return `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
  }

  // The user said something to this chat: its pairs count from zero, and what they hold goes out. text: what they wrote, if
  // it may start a turn.
  private userWord(chat: Chat, r: Runtime, text = ''): void {
    const starts = !!text && !r.inTurn && !r.interrupting && !slashName(text);
    chat.userSpokeAt = this.iso();
    if (!slashName(text)) chat.needs = []; // no model reads a command, so the chat could not ask again
    this.loops.word(chat.id);
    if (r.swarm.no) r.swarm = new Swarm();
    this.letGoOn((who) => who.has(chat.id), { to: chat, starts });
  }

  // Only from the user's window. What a brake holds goes on; what the user said no to stays.
  private setNight(on: boolean): void {
    if (on === this.night.on) return;
    queueMicrotask(() => this.lookAgain());
    this.night.turn(on, on ? this.loops.sent() : []);
    if (on) {
      for (const r of this.runtimes.values()) for (const [id, p] of [...r.pairs]) if (r.pairs.has(id) && (p.who || p.tool === MORE_AGENTS)) this.answerPair(r, id, true, false, 'night');
      this.atLimit.nightTurned();
      return;
    }
    this.atLimit.nightTurned();
    this.loops.zero();
    for (const r of this.runtimes.values()) r.swarm.zero();
  }

  private letGoOn(which: (who: ReadonlySet<Id>) => boolean, word?: { to: Chat; starts: boolean }): void {
    for (const r of this.runtimes.values()) for (const [id, p] of [...r.pairs]) if (r.pairs.has(id) && p.who && which(p.who)) this.answerPair(r, id, true, false, word);
  }

  // What stands beside a request: at once, and again when git has answered, while the request is open. The request itself
  // shows whatever happens here.
  private aboutRequest(chat: Chat, r: Runtime, { requestId, tool, input }: { requestId: string; tool: string; input: unknown }, call: RequestCall = {}): { about?: RequestAbout } {
    const failed = (err: unknown) => this.log(`${this.who(chat.id)}: what a request is about could not be read: ${appError(err)}`);
    try {
      const asks = [...r.turnWaiters, ...r.questions, ...r.during.map((x) => x.rec), ...r.jobs.filter((j) => j.active).flatMap((j) => j.askers)];
      const waits = [...new Set(asks.filter((a) => !a.done && !a.late).map((a) => a.from))];
      const [projects, tasks] = [[...this.projects.values()], [...this.tasks.values()].filter((t) => !this.both.hides(t.id))];
      const events = this.store.lastTranscriptEvents(chat.id, EVENTS_READ);
      const { about, more } = aboutRequest({ chat, gemini: this.accounts.get(chat.accountId)?.provider === 'gemini', tool, input, call, project: this.project(chat.projectId), projects, tasks, home: this.home, events, message: (id) => this.store.getMessage(id), had: this.readBy(r, call), waits });
      more?.then((now) => {
        if (this.chats.has(chat.id) && r.permissionRequests.has(requestId) && JSON.stringify(now) !== JSON.stringify(about)) this.transcript(chat.id, { type: 'permission_about', requestId, about: now });
      }).catch(failed);
      return { about };
    } catch (err) {
      failed(err);
      return {};
    }
  }

  // Had the chat read this message when it asked? Null: not known. The adapter names only texts: each stands for one message, the
  // newest with just these words, as the same words may have been said and read before.
  private readBy(r: Runtime, { waits, unsure = [] }: RequestCall): (messageId?: string) => boolean | null {
    const sent = [...r.sentNow.map((d) => ({ d, text: forCli(d) })), ...r.during.flatMap(({ d, sent: text }) => (text === undefined ? [] : [{ d, text }]))];
    const read = new Map<Id | null, boolean | null>(r.queue.map((d) => [d.messageId, false]));
    if (!waits) for (const { d } of sent) read.set(d.messageId, null);
    for (const [texts, is] of [[waits ?? [], false], [unsure, null]] as const) {
      for (const text of texts) {
        const m = sent.findLast((x) => !read.has(x.d.messageId) && x.text.trim() === text.trim());
        if (m) read.set(m.d.messageId, is);
      }
    }
    return (id) => (id && read.has(id) ? read.get(id)! : true);
  }

  // Shows the user the request, and returns the target on a yes. The call, which runs since then, waits no longer than its
  // CLI does; the request stays open then, and the answer comes to the chat as a message.
  private async userSaysYes(caller: Chat, target: Chat, tool: PairRequest['tool'], since: number, message: string, signal?: AbortSignal): Promise<Chat> {
    const who = tool === GO_ON || tool === RING_GO_ON ? this.loops.over(caller.id, target.id)! : undefined;
    const same = (p: PairRequest) =>
      p.tool === tool && (tool === RING_GO_ON ? p.who!.has(caller.id) || p.who!.has(target.id) : who ? p.who!.has(caller.id) && p.who!.has(target.id) : p.from.id === caller.id && p.to === target.id);
    const open = [...this.runtimes.values()].flatMap((x) => [...x.pairs.values()]).find(same);
    if (open && who) for (const id of who) open.who!.add(id); // one more came into the ring
    const pair = open ?? this.openPair(caller, { to: target.id, tool, ...(who ? { who } : {}) }, this.questionOf(caller, target, tool, who, message));
    const said = await this.answerTo(pair, caller, { ms: this.callWaitMs(caller) - (Date.now() - since), signal });
    if (said === true) return this.arrives(caller, target.id); // either may have been stopped or removed meanwhile
    if (said === 'closed') throw new ToolError(`Nothing was sent to "${target.name}": the user has not answered, and the request is closed.`);
    if (said === false && who) throw this.loopRefused(caller, target.id, pair.who!);
    if (said === false) throw new ToolError(`Refused: the user said no, you may not give "${target.name}" work. Do without it, or ask the user what they want.`);
    const asked = who ? `${this.youAnd(caller, target.id, who)} may go on: you wrote to each other ${tool === GO_ON ? this.loops.most : RING_MESSAGES} times without a word from them` : `you may give "${target.name}" work`;
    throw new ToolError(
      `The user has not said yet whether ${asked}. Nothing was sent. Their answer comes to you as a new message: go on with other work, or end your turn and say what you wait for.`,
    );
  }

  private questionOf(caller: Chat, target: Chat, tool: PairRequest['tool'], who: ReadonlySet<Id> | undefined, message: string): { question: string; more?: string[] } {
    if (who) {
      const nameOf = (id: Id) => shortName(plainName((this.chats.get(id) ?? this.removed.get(id))?.name ?? 'a chat'));
      const names = named([...who].map(nameOf));
      if (tool === GO_ON) return { question: `${names} have written to each other ${this.loops.most} times without a word from you. Let them go on?` };
      const last = this.loops.last(who);
      const m = last && this.store.getMessage(last.messageId);
      return {
        question: `${names} have written each other ${RING_MESSAGES} messages without a word from you. Let them go on?`,
        more: [...(m ? [`The last one, ${this.clock(last.at)}, ${nameOf(last.from)} to ${nameOf(last.to)}: ${cut(plainName(m.summary || m.text))}`] : []), `If they go on, you are asked again after ${RING_MESSAGES} more.`],
      };
    }
    const [x, y] = [plainName(caller.name), plainName(target.name)];
    return { question: tool === OUTSIDE_WORK && caller.readOutside ? mayGiveWork(x, y, caller.readOutside, cut(plainName(message))) : `${x} asks before it acts, ${y} does not. Let ${x} give ${y} work?` };
  }

  // Puts a request of the app itself on the card of this chat.
  private openPair(chat: Chat, about: Pick<PairRequest, 'to' | 'tool' | 'who'>, input: { question: string; more?: string[] }): PairRequest {
    const r = this.runtime(chat.id);
    const id = `${{ [GO_ON]: PAIR_GO_ON, [RING_GO_ON]: PAIR_GO_ON, [GIVE_WORK]: PAIR, [OUTSIDE_WORK]: PAIR_OUTSIDE, [MORE_AGENTS]: PAIR_AGENTS }[about.tool]}${randomUUID()}`;
    const { question } = input;
    const pair: PairRequest = { id, from: chat, ...about, question, waiting: new Set(), askers: new Map() };
    r.pairs.set(id, pair);
    r.permissionRequests.add(id);
    chat.openRequests = [...(chat.openRequests ?? []), { requestId: id, question }];
    this.transcript(chat.id, { type: 'permission_request', requestId: id, tool: about.tool, input });
    if (r.needsPermission) this.saveChat(chat);
    else this.showPermission(chat, r, about.tool === GIVE_WORK ? undefined : question);
    return pair;
  }

  // Waits for the user's answer to this request; `ms` is how long the call can. Without it, until one comes.
  private answerTo(pair: PairRequest, caller: Chat, { ms, signal, inside }: { ms?: number; signal?: AbortSignal; inside?: boolean }): Promise<Said> {
    const r = this.runtime(caller.id);
    const { waiting, askers } = pair;
    if (!askers.has(r)) {
      askers.set(r, caller);
      if (pair.from !== caller) this.keepAskers(pair);
    }
    return new Promise((resolve) => {
      const call: HeldCall = {
        by: r,
        inside,
        answer: (said) => {
          clearTimeout(timer);
          waiting.delete(call);
          this.syncLocalSlotForTurn(caller, r);
          resolve(said);
        },
      };
      const timer = ms === undefined ? undefined : setTimeout(() => call.answer('later'), ms);
      signal?.addEventListener('abort', () => call.answer('later'), { once: true });
      waiting.add(call);
      this.syncLocalSlotForTurn(caller, r);
    });
  }

  // An agent of this chat is about to start, or (inside) one that another agent of it starts. Null lets it go; a text says why it may
  // not. A promise: this turn has started so many that the user is asked first.
  private mayStartAgent(chat: Chat, r: Runtime, inside: boolean, gone: AbortSignal): string | null | Promise<string | null> {
    if (r.stopping || !this.chats.has(chat.id)) return AGENTS_CLOSED;
    if (r.swarm.takes(this.now())) {
      this.night.agent(chat, r.swarm, 'more');
      return null;
    }
    if (r.swarm.no) return NO_MORE_AGENTS;
    if (this.night.on) {
      r.swarm.answered(true);
      r.swarm.takes(this.now());
      this.night.agent(chat, r.swarm, 'brake');
      return null;
    }
    const { started, since } = r.swarm;
    const atWork = (chat.agents ?? []).filter((a) => a.state === 'working' && Date.parse(a.startedAt) >= since).length;
    const pair =
      [...r.pairs.values()].find((p) => p.tool === MORE_AGENTS) ??
      this.openPair(chat, { to: chat.id, tool: MORE_AGENTS }, {
        question: `${shortName(plainName(chat.name))} is about to start its ${nth(started + 1)} agent in this turn. Let it go on?`,
        more: [`${started} started in ${span(this.now() - since)}, ${atWork} still at work.`, `If it goes on, you are asked again after ${AGENTS_ASK} more.`],
      });
    return this.answerTo(pair, chat, { signal: gone, inside }).then((said) =>
      said === true ? this.mayStartAgent(chat, r, inside, gone) : said === 'later' ? AGENTS_LATER : said === 'closed' ? AGENTS_CLOSED : NO_MORE_AGENTS,
    );
  }

  // remember: the user answered; else the request is not needed any more: one of the two chats changed its mode, the user
  // wrote to one of them (word; starts: that starts a plain turn), wants no such question, or turned Night mode on.
  private answerPair(r: Runtime, requestId: string, yes: boolean, remember = true, by?: { to: Chat; starts: boolean } | 'night'): void {
    const night = by === 'night';
    const word = night ? undefined : by;
    const { from, to, tool, who, waiting, askers } = r.pairs.get(requestId)!;
    this.dropPair(r, requestId);
    if (night && who) this.night.messages(who, from.projectId, true);
    if (night && tool === MORE_AGENTS) this.night.agent(from, r.swarm, 'asked');
    if (who) this.loops.answered(who, yes, remember);
    else if (tool === MORE_AGENTS) r.swarm.answered(yes);
    else if (yes && remember && tool === OUTSIDE_WORK) from.givesOutsideTo = [...(from.givesOutsideTo ?? []), to];
    else if (yes && remember && tool === GIVE_WORK) from.givesWorkTo = [...(from.givesWorkTo ?? []), to];
    this.saveChat(from);
    const nameOf = (id: Id) => (this.chats.get(id) ?? this.removed.get(id))?.name ?? id;
    const name = nameOf(to);
    const did = who ? `let ${named([...who].map(nameOf))} go on` : tool === MORE_AGENTS ? `let ${from.name} start more agents` : `let ${from.name} give ${name} work`;
    if (remember) this.transcript(from.id, { type: 'permission_closed', requestId, allow: yes });
    if (remember) this.transcript(from.id, { type: 'note', text: yes ? `You ${did}.` : `You did not ${did}.` });
    if (night) this.transcript(from.id, { type: 'permission_closed', requestId, by });
    if (night) this.transcript(from.id, { type: 'note', text: `Night mode ${did}.` });
    this.afterAnswer(from, r);
    const held = new Set([...waiting].map((w) => w.by));
    for (const w of [...waiting]) w.answer(yes);
    for (const [asker, chat] of askers) {
      if (held.has(asker)) continue;
      const other = chat === from ? { id: to, name } : from;
      // Not those that the user said no to before, unless this yes is theirs.
      const may = [other.id, ...(who ?? [])].filter((id) => id !== chat.id && !this.loops.refused(chat.id, id));
      const said =
        who
          ? yes
            ? `${remember ? 'The user said yes' : word ? `The user wrote to ${word.to === chat ? 'you' : `"${word.to.name}"`}` : night ? 'Night mode, which the user turned on, lets chats go on' : 'The user lets chats go on'}: ${this.youAnd(chat, may[0] ?? other.id, new Set(may))} may write to each other again`
            : `The user said no: ${this.youAnd(chat, chat === from ? to : from.id, who)} may not write to each other any more until the user writes to one of you. Finish with what you have and say where things stand`
          : tool === MORE_AGENTS
            ? night ? 'Night mode, which the user turned on, lets you start more agents' : !remember ? 'You can start agents again' : yes ? 'The user said yes: you may start more agents' : 'The user said no: you may start no more agents for this. Finish with what you have and say where things stand'
            : !remember ? `You can give "${other.name}" work now` : yes ? `The user said yes: you may give "${other.name}" work ${tool === OUTSIDE_WORK ? 'until their next order to you' : 'from now on'}` : `The user said no: you may not give "${other.name}" work`;
      const text = `${said}.${!yes ? '' : tool === MORE_AGENTS ? ' None was started meanwhile: start them now if they are still needed.' : ' Nothing was sent before: send it now if it is still needed.'}`;
      if (tool === MORE_AGENTS) r.swarm.told = `[From the app] ${text}`;
      // The turn that the user's words start has this in front. Any other words of theirs bring no turn that reads it: it
      // gets one of its own, after them, so not as 'user', which would hold back what they write meanwhile.
      if (chat === word?.to && word.starts) this.newMessage({ from: 'app', to: chat.id, kind: 'note', text, status: 'queued' });
      else if (chat === word?.to) this.deliver(chat, { text: `[From the app] ${text}`, from: chat === from ? to : from.id, waiter: null, messageId: null });
      else this.deliver(chat, { text: `[From the app] ${text}`, from: 'user', waiter: null, messageId: null, byApp: true });
    }
    // An answer for a ring is one for every two of it that wait for one of their own.
    if (tool === RING_GO_ON) for (const x of this.runtimes.values()) for (const p of [...x.pairs.values()]) if (p.tool === GO_ON && [...p.who!].every((id) => who!.has(id))) this.answerPair(x, p.id, yes, false, night ? by : undefined);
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

  // Its own project comes first, then the shared chats of other projects and the ones it wrote with. When all of it does
  // not fit, the last ones say less or are left out, and counted: agy may cut a long result, and nobody would know.
  toolListChats(chatId: Id, { all = false }: { all?: boolean } = {}): ToolResult {
    const caller = this.caller(chatId);
    const rules = this.rulesOf(caller);
    const now = this.now();
    const visible = [...this.chats.values()].filter((c) => c.id === caller.id || (!c.found && !!this.visiblePeer(caller.accountId, c) && !this.hiddenReason(rules, c)));
    const wroteWith = new Set(this.store.wroteWith(caller.id));
    const place = (c: Chat) => (c.id === caller.id ? 0 : c.projectId === caller.projectId ? 1 : !c.taskId || wroteWith.has(c.id) ? 2 : 3);
    const taskSeen = (id: Id): Task | undefined => {
      const t = this.tasks.get(id);
      return t && this.seesTask(caller, t) ? t : undefined;
    };
    const chats = visible
      .filter((c) => all || place(c) < 3)
      .sort((a, b) => place(a) - place(b) || (b.lastTurnAt ?? b.createdAt).localeCompare(a.lastTurnAt ?? a.createdAt))
      .map((c) => {
        const account = this.accounts.get(c.accountId);
        const master = this.masterOf(caller.accountId, c);
        const pct = this.contextPctOf(c);
        const waiting = this.messagesWaiting(c);
        const working = this.runtimes.get(c.id)?.agents.working;
        const poorChoice = c.id === caller.id ? null : this.poorChoice(c);
        return {
          id: c.id,
          name: c.name,
          ...(c.id === caller.id ? { you: true } : {}),
          account: account?.name ?? 'unknown',
          provider: account?.provider ?? 'unknown',
          model: c.model,
          ...(c.effort ? { effort: c.effort } : {}),
          state: c.state,
          ...(waiting ? { messagesWaiting: waiting } : {}),
          ...(working ? { agentsWorking: working } : {}),
          ...(poorChoice ? { poorChoice } : {}),
          ...(this.waitsThere(c) ? { waitsForTheUser: c.screenWaits ?? 'whether he trusts its project' } : c.step ? { doing: `${this.doing(c)}, for ${span(now - Date.parse(c.step.since))}` } : {}),
          ...(c.needs?.length && !this.onlyAnswers(c) ? { needsUser: c.needs.map((n) => n.what) } : {}),
          ...(c.quietSince ? { noSignSince: c.quietSince } : {}),
          project: this.projects.get(c.projectId)?.name ?? 'unknown',
          task: c.taskId ? (taskSeen(c.taskId)?.name ?? 'unknown') : null,
          master: master?.name ?? null,
          ...(c.isCoder ? { coder: true } : {}),
          cache: account?.provider === 'claude' ? (this.isWarm(c) ? 'warm' : 'cold') : 'unknown',
          ...(c.contextTokens ? { contextTokens: c.contextTokens } : {}),
          ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
          ...(pct === null ? {} : { contextPct: pct }),
          ...(c.lastTurnAt ? { lastTurnAt: c.lastTurnAt } : {}),
          ...(c.openElsewhere ? { readOnly: true } : {}),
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
      const fullAtThisPace = paceLine(l, this.now());
      return { account: a.name, provider: a.provider, fiveHour: left(l?.fiveHour), weekly: left(l?.weekly), ...(fullAtThisPace ? { fullAtThisPace } : {}), models };
    });
    const unusable = visibleAccounts.filter((a) => !usable.includes(a));
    const cannotRun = unusable.length ? { accountsThatCannotRun: unusable.map((a) => ({ account: a.name, why: this.cannotRun(a) })) } : {};
    // The project's tasks a chat can be opened in (open_chat with taskId), and the ones that are waiting or closed.
    const tasks = [...this.tasks.values()]
      .filter((t) => t.projectId === caller.projectId && t.status !== 'dismissed' && !this.both.hides(t.id))
      .filter((t) => this.seesTask(caller, t))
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
    const text = (rows: object[], openTasksOnly = false) => {
      const shown = openTasksOnly ? tasks.filter((t) => t.status !== 'done') : tasks;
      const [chatsLeftOut, doneTasksLeftOut] = [visible.length - rows.length, tasks.length - shown.length];
      return JSON.stringify({
        ...(chatsLeftOut ? { chatsLeftOut } : {}),
        chats: rows,
        limitsLeft,
        ...(localHint ? { smallJobsRule: localHint } : {}),
        ...cannotRun,
        tasks: shown,
        ...(doneTasksLeftOut ? { doneTasksLeftOut } : {}),
      });
    };
    const most = !all ? LIST_BYTES : this.accountOf(caller).provider === 'gemini' ? GEMINI_RESULT_BYTES : Infinity;
    const size = (t: string) => Buffer.byteLength(t);
    const whole = [text(chats), text(chats, true)].find((t) => size(t) < most);
    if (whole) return { text: whole };
    // Too long: one short row for each, as many as fit, and then the first ones get more again.
    const short = (line: string) => cutTo(line, all ? 40 : JOB_CHARS);
    const rows: object[] = [];
    let room = most - size(text([], true));
    const need = (row: object) => size(JSON.stringify(row)) + 1;
    for (const { id, name, you, account, state, messagesWaiting, agentsWorking, poorChoice, project, coder, card, lastAsked } of chats) {
      const about = card.knows ? { knows: short(card.knows) } : lastAsked?.[0] ? { lastAsked: short(lastAsked[0]) } : {};
      const row = { id, name, you, account, state, messagesWaiting, agentsWorking, poorChoice, project, coder, ...about };
      if (need(row) > room) break;
      room -= need(row);
      rows.push(row);
    }
    for (const [n, c] of chats.slice(0, rows.length).entries()) {
      const more = { ...c, card: { knows: cut(c.card.knows), sendMe: cut(c.card.sendMe), asksUserFirst: cut(c.card.asksUserFirst) } };
      const adds = need(more) - need(rows[n]!);
      if (adds > room) break;
      room -= adds;
      rows[n] = more;
    }
    return { text: text(rows, true) };
  }

  // In a turn it has just read its context.
  private isWarm(chat: Chat): boolean {
    return !!this.runtimes.get(chat.id)?.inTurn || (!!chat.warmUntil && Date.parse(chat.warmUntil) > this.now());
  }

  private isCold(chat: Chat): boolean {
    return !!chat.lastTurnAt && this.accountOf(chat).provider === 'claude' && !this.isWarm(chat);
  }

  private contextPctOf(chat: Chat): number | null {
    return this.localContextState(chat)?.pct ?? contextPct(chat.contextTokens, chat.contextWindow);
  }

  // What it has not read yet of the user and of other chats; the app's own notes start no work.
  private messagesWaiting(chat: Chat): number {
    return this.store.queuedTo(chat.id).filter((m) => m.kind !== 'note' && !m.byApp).length;
  }

  // Why another chat had better not ask it now, only from what the app knows.
  private poorChoice(chat: Chat): string | null {
    if ((this.localContextState(chat)?.pct ?? 0) >= LOCAL_CONTEXT_BLOCK_PCT) return 'full: takes no new work from other chats';
    if ((this.contextPctOf(chat) ?? 0) >= LOCAL_CONTEXT_WARN_PCT) return 'nearly full';
    return this.isCold(chat) && (chat.contextTokens ?? 0) >= COLD_AND_LARGE ? 'cold and large' : null;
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
  // lets the call go: at most one nudge in a turn, and none when no chat fits the job or there is nothing new about them.
  private nudge(chatId: Id, title: string, prompt: string): string | null {
    const caller = this.chats.get(chatId);
    const { nudged, inTurn, turn: last } = this.runtime(chatId);
    const turn = inTurn ? last : last + 1; // the CLI went on by itself, and the engine is about to hear of it
    if (!caller || nudged.turn === turn || this.onlyAnswers(caller)) return null;
    const rules = this.rulesOf(caller);
    const all = [...this.chats.values()]
      .filter((c) => c.id !== caller.id && c.id !== caller.parentId && this.mayHelp(caller, c, rules))
      .map((chat) => ({ chat, knows: cut(plainName(chat.card.knows)), jobs: this.lastJobs(chat, caller) }))
      .filter((o) => o.knows || o.jobs.length)
      .map((o) => {
        const card = [o.chat.name, o.chat.card.knows, o.chat.card.sendMe].join('\n');
        const has = words([card, ...o.jobs.map((j) => j.line)].join('\n'));
        // Orders sound alike in every project, so what one of another project was asked says nothing about this job: its card does.
        return { ...o, has, about: o.chat.projectId === caller.projectId ? has : words(card) };
      });
    // What the job is about: the fewer chats have a word, the more it says, and the title says it better than a long prompt,
    // of which one word alone says nothing.
    const [inTitle, inPrompt] = [jobWords(title), jobWords(prompt)];
    const weight = new Map([...inTitle, ...inPrompt].map((w) => [w, ((inTitle.has(w) ? 3 : 0) + (inPrompt.has(w) ? 0.5 : 0)) / all.filter((o) => o.has.has(w)).length]));
    const score = (has: Set<string>) => [...has].reduce((sum, w) => sum + (weight.get(w) ?? 0), 0);
    const latest = all
      .map((o) => ({ ...o, fits: score(o.about) }))
      .sort((a, b) => Number(b.chat.projectId === caller.projectId) - Number(a.chat.projectId === caller.projectId) || (b.chat.lastTurnAt ?? '').localeCompare(a.chat.lastTurnAt ?? ''));
    const best = Math.max(0, ...latest.map((o) => o.fits));
    // Nobody fits: no nudge. Nor does the next best stand in for one that is a coder, busy or nearly full.
    const others = latest
      .filter((o) => o.fits >= Math.max(1, best / 3) && !o.chat.isCoder && (this.contextPctOf(o.chat) ?? 0) < LOCAL_CONTEXT_WARN_PCT && this.messagesWaiting(o.chat) < NUDGE_WAITING)
      .sort((a, b) => b.fits - a.fits)
      .slice(0, NUDGE_CHATS)
      // What the caller asked of it itself is no news to the caller.
      .map((o) => ({ ...o, news: `${o.knows}\n${o.jobs.find((j) => j.from !== caller.id)?.id ?? ''}` }));
    if (others.every((o) => nudged.knew.get(o.chat.id) === o.news)) return null;
    nudged.turn = turn;
    for (const o of others) nudged.knew.set(o.chat.id, o.news);
    const small = others.some((o) => this.isCold(o.chat)) ? ', or your job is small and the chat is cold' : '';
    const lines = others.map(({ chat, knows, jobs }) => {
      const says = (j: (typeof jobs)[number]) => score(words(j.line));
      const hits = jobs.filter(says).sort((a, b) => says(b) - says(a));
      const asked = (hits.length ? hits : jobs).map((j) => `"${j.line}"`).join('; ');
      const reads = chat.contextTokens ? `: it reads about ${Math.round(chat.contextTokens / 1000)}k tokens again` : '';
      return `- "${this.refFor(caller, chat)}": ${[knows, asked && `lately asked: ${asked}`, this.isCold(chat) && `It is cold${reads}`].filter(Boolean).join('. ')}`;
    });
    return (
      `${heldFor(this.refFor(caller, others[0]!.chat))}${lines.join('\n')}\n` +
      `It has the context, and can use subagents of its own. If it does not know, or you want fresh eyes${small}, make the same call again: it goes through now.`
    );
  }

  // Could this chat take an ask now, and is it free to answer? Not one that waits for the caller itself.
  private mayHelp(caller: Chat, chat: Chat, rules: MergedRules): boolean {
    if (chat.found || !this.visiblePeer(caller.accountId, chat)) return false;
    const r = this.runtimes.get(chat.id);
    if (chat.state === 'stopped' || chat.openElsewhere || this.waitsThere(chat) || r?.needsPermission || r?.userQuestions.size || this.atLimit.isLimited(chat) || this.doneText(chat)) return false;
    if (this.waitsOn(chat.id, caller.id) || r?.outgoing.some((a) => a.to === caller.id && !a.done)) return false;
    if ((this.localContextState(chat)?.pct ?? 0) >= LOCAL_CONTEXT_BLOCK_PCT) return false;
    if (this.hiddenReason(rules, chat)) return false;
    const account = this.accountOf(chat);
    return !accountRefusal(this.rulesOf(chat), account) && !this.cannotRun(account);
  }

  // `sent` hears of the ask this call waits on.
  async toolAsk(chatId: Id, args: AskArgs, signal?: AbortSignal, sent?: (rec: AskRec) => void): Promise<ToolResult> {
    const caller = this.caller(chatId);
    const self = this.runtime(caller.id);
    const asked = self.resumes;
    const since = Date.now();
    const known = [...self.questions];
    let target = await this.arrives(caller, this.meant(caller, args.chat));
    for (let word; (word = this.needsWord(caller, target, 'ask')); ) target = await this.userSaysYes(caller, target, word, since, args.message, signal);
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    const refused = this.refuse(caller, target, 'ask', args, await this.atLimit.whyNot(target, caller));
    if (refused) return refused;
    this.liftStop(target);
    const tr = this.runtime(target.id);

    // The target asked the caller a circle question: this ask is the answer to it. Not one that was on its way when the
    // question came: the caller had not read it.
    const question = tr.outgoing.find((a) => a.question && a.to === caller.id && !a.done && (known.includes(a) || !self.questions.includes(a)));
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
      this.links.roundTrip(caller.id, target.id);
      self.questions = self.questions.filter((q) => q !== question);
      // The caller's own asks that the question turned into tickets wait in this call again, also those to other chats:
      // the caller gets their answers, and each gets exactly one.
      const mine = question.resumes.filter((a) => a.from === caller.id && !a.call && (!a.done || self.queue.some((d) => d.answerTo === a)));
      const letter: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: null, messageId: answer.id, answerTo: question };
      // The target is still in the turn that asked: its call returns the answer, and the end of that turn answers the caller.
      if (live) this.handed(target, answer.id, question.turn);
      if (live) this.resolveCall(question, { text: inFront(caller.name, caller.readOutside) + args.message });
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
    this.loops.count(caller.id, target.id, message.id, message.at);
    this.night.message(caller, target.id);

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
          `${need}:\n${inFront(caller.name, caller.readOutside)}${args.summary ? `${USER_LINE}${args.summary}\n` : ''}${args.message}\n\n` +
            `Answer with ask(chat: "${this.refFor(target, caller)}", message: ...): that call then returns the answer to your ask to "${waitedOn}"${several ? ' and to the others that wait' : ''}.`,
        );
        this.endIfAsked(self, asked, rec);
        return result;
      }
    }

    const { rec, result } = this.openAsk(caller, target, message.id, { signal, since });
    sent?.(rec);
    const d: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: rec, messageId: message.id };
    // A local model has no tool to answer with in the middle of its turn.
    if (this.goesIn(target.id, tr) && !this.onlyAnswers(target)) {
      this.tellsFirst(caller, target);
      this.askNow(caller, target, d, rec);
    } else this.deliver(target, d);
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
      if (this.goesIn(caller.id, r)) {
        this.transcript(caller.id, { type: 'user_text', text, from: d.from, ...withId(d.messageId) });
        r.sentNow.push(d);
        if (d.messageId) r.heard.add(d.messageId);
        r.proc!.sendNow(forCli(d));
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
  private goesIn(chatId: Id, r: Runtime): boolean {
    return this.takesMore(chatId, r) && !r.needsPermission && r.userQuestions.size === 0 && !r.commandTurn && !this.atLimit.isAtLimit(chatId);
  }

  // May anything more go into its running turn, whoever it is from? Not when its CLI still runs in a looser mode than the
  // user has chosen since, or the company's rules allow: that is for the next turn, after the restart. Nor when the turn is over
  // and its end waits for the database: the queue goes on once that is handled.
  private takesMore(chatId: Id, r: Runtime): boolean {
    return !!r.proc && r.inTurn && !r.interrupting && !this.held.waits(chatId) && !this.stricter.looser(this.chat(chatId)) && !(this.policy.on && this.policy.stale(this.chat(chatId)));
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
    const asked: Runtime['during'][number] = { rec, d };
    tr.during.push(asked);
    tr.userSpokeLast = false;
    this.setMessageStatus(d.messageId, 'delivered');
    const live = tr.outgoing.filter((a) => a.call && !a.done);
    if (!live.length) {
      tr.resumes = rec.resumes;
      this.transcript(target.id, { type: 'user_text', text: d.text, from: caller.id, ...withId(d.messageId) });
      const more =
        `[From the app] This question came in the middle of your turn. If you can answer it shortly, do it now with ${how} and go on with your work. ` +
        `${later} The reply you end this turn with does not go to "${caller.name}".`;
      asked.sent = forCli({ ...d, text: `${d.text}\n\n${more}` });
      tr.proc!.sendNow(asked.sent);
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
    for (let word; (word = this.needsWord(caller, target, 'tell')); ) target = await this.userSaysYes(caller, target, word, since, args.message, signal);
    const wall = this.chatWallReason(caller.accountId, target.accountId);
    if (wall) throw new ToolError(`Refused: cannot reach that chat because ${wall}.`);
    const open = this.runtime(caller.id).during.filter((x) => x.rec.from === target.id && !x.rec.done);
    const asked = args.ticket ? open.find((x) => short(x.rec.id) === short(args.ticket!.trim())) : open.length === 1 ? open[0] : undefined;
    if (asked) return this.answerNow(caller, asked, args, signal);
    if (open.length) {
      const list = open.map(({ rec }) => `- ticket ${short(rec.id)}: ${cutTo(this.store.getMessage(rec.messageId)?.text ?? '', 300)}`);
      return { text: `Not sent. Say with ticket which question of "${target.name}" you answer; open are:\n${list.join('\n')}`, isError: true };
    }
    const no = await this.atLimit.whyNot(target, caller);
    const refused = no?.full ? null : this.refuse(caller, target, 'tell', args, no);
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
    this.loops.count(caller.id, target.id, message.id, message.at);
    this.night.message(caller, target.id);
    const d: Delivery = { text: this.letter(caller, args.message, args.summary), from: caller.id, waiter: null, messageId: message.id };
    const waits = no && this.atLimit.keepTell(target, d);
    if (waits) {
      this.runtime(target.id).toldBy.set(message.id, 'limit');
      this.keepTold();
      return { text: waits };
    }
    if (this.sendInto(target, d)) {
      this.runtime(target.id).toldBy.set(message.id, 'owed');
      this.keepTold();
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
    if (!this.goesIn(target.id, tr) || tr.queue.some((q) => q.from === d.from)) return false;
    this.transcript(target.id, { type: 'user_text', text: d.text, from: d.from, ...withId(d.messageId) });
    if (tr.turnFor === 'chat') tr.turnFor = 'own';
    tr.userSpokeLast = false;
    tr.sentNow.push(d);
    if (d.messageId) tr.heard.add(d.messageId);
    tr.proc!.sendNow(forCli(d));
    return true;
  }

  // The tells of this sender that wait for the end of the target's turn go into it now: its question, which goes in, came later.
  private tellsFirst(from: Chat, target: Chat): void {
    const tr = this.runtime(target.id);
    const mine = tr.queue.filter((q) => q.from === from.id);
    if (!mine.every((q) => !q.waiter && !q.answerTo && !q.restored && !!q.messageId && this.store.getMessage(q.messageId)?.kind === 'tell')) return;
    tr.queue = tr.queue.filter((q) => !mine.includes(q));
    for (const d of mine) if (this.sendInto(target, d)) tr.toldBy.set(d.messageId!, 'owed');
    this.keepTold();
  }

  // The turn made these asks: they belong to the tells it read, and to those it went on with.
  private workedOn(r: Runtime, opened: AskRec[]): void {
    for (const id of r.toldBy.keys()) {
      if (this.store.getMessage(id)?.status === 'queued') continue;
      const job = r.toldJobs.get(id) ?? { said: [], needs: [], active: true };
      r.toldJobs.set(id, job);
      if (job.active) job.needs.push(...opened.filter((a) => !job.needs.includes(a)));
    }
  }

  // The tells that this turn's end replies to, each with the chats whose answers the reply lacks. The others still need the
  // answer to an ask: what the turn replied goes with their reply. A chat that gives no sign holds nobody (as in finishJobs).
  private toldDone(r: Runtime, reply: string | null): Map<Id, Chat[]> {
    const done = new Map<Id, Chat[]>();
    const unread = new Set(r.queue.map((d) => d.answerTo));
    for (const [id, job] of r.toldJobs) {
      const runs = job.needs.filter((a) => r.outgoing.includes(a) && !a.call && !a.parked);
      const quiet = runs.flatMap((a) => this.chats.get(a.to) ?? []).filter((c) => c.quietSince);
      const waits = job.needs.some((a) => unread.has(a)) || quiet.length < runs.length || (runs.length > 0 && !job.active);
      if (!waits) done.set(id, [...new Set(quiet)]);
      else if (job.active && reply) job.said.push(reply);
      job.active = false;
    }
    return done;
  }

  // What a chat was told is over: its reply goes back to each teller once, as the answer to the last tell it read from it,
  // and wakes it as the answer to an ask would; a teller in a turn reads it at its next step. `why`: there is no reply (an
  // error, a stop, a crash, a limit, an interrupt), and the teller reads why, once also for a tell that the chat did nothing
  // with: that one waits, and the turn that reads it replies. Not to `knows`, who got this end in another way, nor of a limit
  // to who knows that the tell waits for its end. A tell that a turn held back has a replyTo, and a reply is an answer:
  // neither gets a reply. `done`: see toldDone.
  private replyToTells(chat: Chat, r: Runtime, end: { text: string; done: Map<Id, Chat[]> } | { why: string }, knows: ReadonlySet<Id>): void {
    const last = new Map<Id, Message>(); // of those a turn has read, if there is one
    const unread = new Map<Id, Message[]>();
    const said = new Map<Id, Set<string>>();
    const lacks = new Map<Id, Set<Chat>>();
    const goesOn = 'why' in end && this.atLimit.goesOnAlone(chat, r); // the turn that ends what a limit cut replies
    for (const [id, state] of [...r.toldBy]) {
      if ('text' in end && !end.done.has(id)) continue;
      const m = this.store.getMessage(id);
      const waits = m?.status === 'queued' || (goesOn && m?.status === 'delivered');
      const before = (!waits && r.toldJobs.get(id)?.said) || [];
      if (!waits) {
        r.toldBy.delete(id);
        r.toldJobs.delete(id);
      } else if ('text' in end || state === 'waits' || (state === 'limit' && chat.state === 'account_limit')) continue;
      else r.toldBy.set(id, 'waits');
      if (m && (waits || m.status === 'delivered') && !m.replyTo && !knows.has(m.from)) {
        const queued = m.status === 'queued';
        if (queued) unread.set(m.from, [...(unread.get(m.from) ?? []), m]);
        if (!queued || (last.get(m.from)?.status ?? 'queued') === 'queued') last.set(m.from, m);
        said.set(m.from, new Set([...(said.get(m.from) ?? []), ...before]));
        lacks.set(m.from, new Set([...(lacks.get(m.from) ?? []), ...('text' in end ? end.done.get(id)! : [])]));
      }
    }
    for (const tell of last.values()) {
      const teller = this.chats.get(tell.from);
      if (!teller || !this.canChatsTalk(teller.accountId, chat.accountId)) continue;
      const before = said.get(teller.id)!;
      const m = this.store.atomic(() => {
        if ('why' in end) {
          const waiting = unread.get(teller.id) ?? [];
          const both = waiting.length > 0 && tell.status !== 'queued';
          const names = (list: Message[]) => (both || list.length > 1 ? ` ${list.map((x) => JSON.stringify(x.text.slice(0, 200))).join(', ')}` : '');
          const lost = both && !goesOn ? ` It had begun with your message${names([tell])}: no reply to that one comes.` : '';
          const begun = !waiting.length ? '' : waiting.length > 1
            ? `${lost} It had not begun with your messages${names(waiting)}, which wait for its next turn: do not send them again.`
            : `${lost} It had not begun with your message${names(waiting)}, which waits for its next turn: do not send it again.`;
          const later = goesOn ? ' It goes on by itself when an account has room, and its reply comes to you then.' : '';
          const why = `[No reply ${goesOn ? 'yet ' : ''}to your message to "${chat.name}"] ${end.why}${begun}${later}`;
          const text = this.withSaid({ to: chat.id, ...(before.size ? { said: [...before] } : {}) }, why);
          return this.newMessage({ from: chat.id, to: teller.id, kind: 'note', text, replyTo: tell.id, status: 'queued', readOutside: (before.size && chat.readOutside) || undefined }); // the app's words, but for what it had replied
        }
        this.setMessageStatus(tell.id, 'answered');
        return this.newMessage({ from: chat.id, to: teller.id, kind: 'answer', text: [inOrder(before, end.text), ...[...lacks.get(teller.id)!].map((c) => this.missingText(c, chat))].join('\n\n'), replyTo: tell.id, status: 'queued' });
      });
      const text = m.kind === 'answer' ? this.answerLetter(chat, tell.id, this.onlyAnswers(chat) ? asMaterial(chat.name, m.text) : m.text) : m.text;
      const d: Delivery = { text, from: chat.id, waiter: null, messageId: m.id };
      if (!this.sendInto(teller, d)) this.deliver(teller, d);
    }
    this.keepTold();
  }

  private keepTold(): void {
    const told = JSON.stringify([...this.runtimes.values()].flatMap((r) => [...r.toldBy]));
    if (told !== this.toldKept) this.store.putSetting('owedTells', (this.toldKept = told));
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
    return this.readings.accountFull(own.id).full ? undefined : own;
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
    // So do those of the folders that its opener knows from: what it tells the new chat is not to get past them.
    const known = [caller.cwd, ...this.cameFrom(caller)];
    const rules = this.rulesFor(caller.projectId, task?.id ?? null, ...(this.policy.on ? known : []));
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
      account = this.atLimit.accountToOpen(account, rules, args.model?.trim() || defaultModel, (id) => this.canChatsTalk(caller.accountId, id));
    }
    const refusal = accountRefusal(rules, account, 'task');
    if (refusal) {
      void this.policy.askAgain(account); // for the next try
      throw new ToolError(`Refused: ${refusal}.`);
    }
    this.assertRunnable(account, (m) => new ToolError(m));
    const closed = task && this.taskClosed(task, [caller]);
    if (closed) throw new ToolError(closed);
    if (args.coder) {
      if (!task) throw new ToolError('Refused: only a chat in a task can be its coder. Name the task with taskId (list_chats lists them).');
      try {
        this.assertCanCode(task, 'task');
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : String(err));
      }
    }
    const same = [...this.chats.values()].filter((c) => c.projectId === caller.projectId && !this.both.hides(c.id) && nameKey(c.name) === nameKey(args.name)).sort((a, b) => Number(!!a.found) - Number(!!b.found))[0];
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
    const noModel = listed.length ? policyModel(rules.policy, account, model) : null; // else once its models are known
    if (noModel) throw new ToolError(`Refused: ${noModel}.`);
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
      permissionMode: allowedMode(rules.policy, account.provider, permissionMode),
      // Chats in a task work in its worktree: the coder writes there, the others read it. Others work in the project.
      cwd: task ? task.worktreePath! : this.projects.get(caller.projectId)!.repoPath,
      sessionId: null,
      card,
      openReason: args.reason,
    });
    const usual = [this.projects.get(caller.projectId)?.repoPath, caller.taskId ? this.tasks.get(caller.taskId)?.worktreePath : null];
    this.keepFrom(chat, known.filter((f) => !usual.includes(f)));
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
    const mine = [...this.tasks.values()].filter((t) => t.projectId === caller.projectId && !this.both.hides(t.id) && this.seesTask(caller, t));
    const task = mine.find((t) => t.id === ref.trim()) ?? mine.find((t) => nameKey(t.name) === wanted);
    if (!task) throw new ToolError(`No task "${ref}" in your project. list_chats lists the tasks.`);
    if (task.status === 'suggested') throw new ToolError(`Task "${task.name}" is not started yet: the user starts it from the map.`);
    return task;
  }

  // Shows the user what the chat waits for. Nothing in the chat waits on it: their next message to the chat closes it.
  async toolNeedUser(chatId: Id, args: { what: string; mergeOf?: string }): Promise<ToolResult> {
    const what = cutTo(args.what.replace(/\s+/g, ' ').trim(), NEED_CHARS);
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
        why = caller.readOutside
          ? ` It is not started: you have read text from outside (${caller.readOutside.what}), and the app cannot tell whose wish the task is.`
          : " It is not started: startNow counts only when the last message you got is the user's own, not one of another chat or the app.";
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
          this.notify(caller, `${caller.name} suggests a branch`, `${task.name}: ${args.reason}`.slice(0, 200));
          return { text: `Suggested the task "${task.name}" (id ${task.id}).${why}` };
        }
      }
    }
    // The user asked for a start and gets a suggestion: they read why.
    const waits = args.startNow && !r.userSpokeLast && !!caller.readOutside;
    const reason = waits ? waitsForStart(caller.readOutside!, args.reason) : args.reason;
    const task = this.taskRecord(project, args.name, project.baseBranch, 'suggested', caller.id, reason);
    if (waits) this.store.putSetting(OWN_REASON + task.id, args.reason);
    this.newMessage({ from: caller.id, to: 'user', kind: 'new_task', text: task.name, reason: reason, status: 'delivered' });
    if (this.night.on) {
      const started = await this.startByNight(caller, task);
      if (typeof started !== 'string') {
        return {
          text:
            `Night mode, which the user turned on, started the task you suggested, "${started.name}" (task id ${started.id}, branch ${started.branch}). ` +
            'Open chats in it with open_chat and this taskId; set coder: true for the one chat that writes its code.',
        };
      }
      if (!this.projects.has(project.id)) throw new ToolError('The user removed your project from the app.');
      why = ` ${started}, so it waits for the user's Start on the map.`;
    }
    this.tasks.set(task.id, task);
    this.saveTask(task);
    this.notify(caller, `${caller.name} suggests a branch`, `${task.name}: ${reason}`.slice(0, 200));
    return { text: `Suggested the task "${task.name}" (id ${task.id}). The user starts it from the map.${why}` };
  }

  // Starts this suggestion as the user's Start does, in the same turn of the chat that made it: that starts no turn, so it cannot go
  // round by itself. Once: nobody looks at it again, also not after a quit. Else a text says why it waits, as the task does. The
  // window hears of it only then, so that nothing shows it as waiting before.
  private async startByNight(caller: Chat, task: Task): Promise<Task | string> {
    const at = this.iso();
    const outside = sinceTheUser(caller);
    if (outside) {
      task.night = { did: 'outside', at };
      return `Night mode did not start it: you have read text from outside (${outside.what}), and the app cannot tell whose wish the task is`;
    }
    const project = this.projects.get(task.projectId);
    let held: string | null = project && !trusts(project) ? `the project "${project.name}" is not trusted yet` : this.night.task() ? null : `it had started ${NIGHT_TASKS} already`;
    const { nth } = this.night;
    const { stoppedAt } = caller;
    // Others can stand before it, and he can turn Night mode off or stop the chat meanwhile.
    const now = () => {
      const gone = !this.chats.has(caller.id) ? 'removed' : caller.state === 'stopped' || caller.stoppedAt !== stoppedAt ? 'stopped' : '';
      return (held = this.night.nth !== nth ? 'it was turned off before its turn came' : gone && `the chat that suggested it was ${gone} before its turn came`) || null;
    };
    if (held) {
      task.night = { did: 'held', at, why: held };
      return `Night mode did not start it: ${held}`;
    }
    this.store.putTask({ ...task, night: { did: 'failed', at, why: 'the app was closed before that was done' } }); // what is there after a quit
    try {
      const run: Task = { ...task, night: { did: 'started', at }, log: [] };
      this.taskLog(run, 'info', 'Night mode, which you turned on, started it.');
      return await this.startTask(run, now);
    } catch (err) {
      if (held) {
        task.night = { did: 'held', at, why: held };
        return `Night mode did not start it: ${held}`;
      }
      const why = err instanceof Error ? err.message : String(err);
      task.night = { did: 'failed', at, why };
      return `Night mode could not start it (${why})`;
    }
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
      if (exitCode === 0 && command === chat.failedCommand) chat.failedCommand = null; // the user ran it again
      this.saveChat(chat);
      if (!this.chats.has(chat.id)) return; // it left the app, with its project or alone
      const how = ended ? `${ended} before it was done.` : exitCode ? `Exit code ${exitCode}.` : null;
      const m = this.newMessage({ from: 'user', to: chat.id, kind: 'shell', text: shellLetter(command, text, how), status: 'queued', readOutside: known(ofCommand(command)) ?? undefined });
      this.keep(chat, { text: m.text, from: 'user', waiter: null, messageId: m.id, shell: true });
    });
  }

  private async endShells(of: (chatId: Id) => boolean, why: string): Promise<void> {
    await Promise.all([...this.shells].filter(([id]) => of(id)).map(([, s]) => Promise.all([s.run.end(why), this.within(s.done)])));
  }

  // Shows the window what is being written, at most every LIVE_MS.
  private showLive(chatId: Id, kind: LiveText['kind'], text: string | (() => string)): void {
    const { live } = this.runtime(chatId);
    const l = live.get(kind) ?? { text: '', sent: '', nr: 0, timer: null };
    live.set(kind, l);
    l.text = text;
    const send = () => {
      l.timer = null;
      const now = typeof l.text === 'string' ? l.text : l.text();
      if (now === l.sent) return;
      const from = now.startsWith(l.sent) ? l.sent.length : 0;
      if (!from) l.nr = ++this.liveTexts;
      l.sent = now;
      this.emit({ type: 'live', live: { chatId, kind, text: now.slice(from), nr: l.nr, from } });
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
      if (kind !== by && l.sent) this.emit({ type: 'live', live: { chatId, kind, text: '', nr: ++this.liveTexts, from: 0 } });
    }
  }

  // All that is being written now, whole, as far as the windows have it.
  liveNow(only?: Id): EngineEvent[] {
    return [...this.runtimes].flatMap(([chatId, { live }]) =>
      only && only !== chatId ? [] : [...live].flatMap(([kind, { sent, nr }]): EngineEvent[] => (sent ? [{ type: 'live', live: { chatId, kind, text: sent, nr, from: 0 } }] : [])),
    );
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
      this.within(this.mixes.shutdown()),
      this.within(Promise.all(this.worktreeQueues.values())),
      this.within(Promise.all([...this.landing.values()].map((l) => l.done))),
      this.within(Promise.all(this.readings.running())),
      this.within(Promise.all([...this.activeProbes.values()].map((p) => p.run))),
      this.within(this.endLook()),
    ]);
  }

  private taskRecord(project: Project, name: string, baseBranch: string, status: Task['status'], suggestedBy: Id | null, reason: string | null): Task {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('A branch needs a name.');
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

  private groupName(given: string): string {
    const name = String(given).trim();
    if (!name) throw new Error('A group needs a name.');
    const badName = nameProblem(name);
    if (badName) throw new Error(badName);
    return name;
  }

  // Where the code of a task is. After Finish only its log says where that was.
  private worktreesOf(task: Task): string[] {
    const now = [task.codeWorktreePath, task.worktreePath].filter((f) => f !== null);
    if (now.length) return now;
    const said = (re: RegExp) => task.log.findLast((l) => re.test(l.text))?.text.match(re)?.[1];
    return [said(/^The code is on .+ \((\/.+)\)\.$/), said(/^Made .+ from .+ in (\/.+)\.$/)].filter((f) => f !== undefined);
  }

  private taskLog(task: Task, level: TaskLogEntry['level'], text: string): void {
    task.log = [...task.log, { at: this.iso(), level, text }].slice(-200);
  }

  // Throws the reason a new coder cannot join this task, if there is one. it: as a chat reads it, else as the user does.
  private assertCanCode(task: Task, it: 'branch' | 'task' = 'branch'): void {
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    if (coder) {
      throw new Error(`Refused: "${coder.name}" already answers for the code in ${it} "${task.name}". One chat answers for the code in a ${it}; ask it, or ${it === 'task' ? 'suggest a new task' : 'start a new branch'}.`);
    }
    if (task.status !== 'open' || !task.worktreePath) throw new Error(`Refused: ${it} "${task.name}" has no worktree to write code in${task.status === 'done' ? ' (it is done)' : ''}.`);
  }

  // Makes the task's worktree and opens it. The task is saved only once its worktree exists: a failure leaves nothing half made.
  // held: why it must not start after all, asked once its turn has come, before anything is made.
  private startTask(task: Task, held?: () => string | null): Promise<Task> {
    if (this.policy.broken) return Promise.reject(new Error(`Refused: ${this.policy.broken}.`));
    const run = (this.worktreeQueues.get(task.projectId) ?? Promise.resolve()).then(async () => {
      const project = this.project(task.projectId);
      this.making.add(project.id);
      const make = () => {
        const why = held?.();
        if (why) throw new Error(why);
        return makeWorktree({
          repoPath: project.repoPath,
          projectName: project.name,
          taskName: task.name,
          baseBranch: task.baseBranch,
          root: this.worktreesDir,
          signal: this.quitting.signal,
        });
      };
      const made = await this.inTrusted(project, () => this.endLook().then(make)).finally(() => this.making.delete(project.id));
      task.status = 'open';
      const suggested = this.tasks.get(task.id) ?? this.removedTasks.get(task.id);
      if (suggested) task.groupId = suggested.groupId; // the user may have put it into a group since it began to start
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
    void this.rememberPid(`${OF_SETUP}${task.id}`, run.pid, () => this.setups.get(task.id) === entry);
    void run.gone.finally(() => {
      if (this.setups.get(task.id) === entry) this.setups.delete(task.id);
      if (!this.closing) this.forgetPid(run.pid); // else the next engine says in the task's log that it was cut
    });
  }

  // An engine that died left the setup command of this task running. Until it is gone the task is as while it runs: no chat
  // starts in it, and nothing merges it.
  private setupLeft(taskId: Id, ended: Promise<boolean>): void {
    const task = this.tasks.get(taskId) ?? this.removedTasks.get(taskId);
    // Its own end stands behind it when only what it left in the background still ran.
    const command = /^Running the setup command "(.*)"…$/s.exec(task?.log.findLast((l) => /setup command "/i.test(l.text))?.text ?? '')?.[1];
    const done = ended.then(
      (died) => {
        if (!died || !task || command === undefined || this.closing) return;
        this.taskLog(task, 'warning', `The app ended while the setup command "${command}" ran: it may not have finished. Run it again in ${task.worktreePath} if it is needed.`);
        this.saveTask(task);
      },
      (err: unknown) => this.log(`ending the setup of task ${short(taskId)} failed: ${appError(err)}`),
    );
    const entry = { done, end: () => done, command: command ?? '' };
    this.setups.set(taskId, entry);
    void done.finally(() => {
      if (this.setups.get(taskId) === entry) this.setups.delete(taskId);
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
        const found = await findCode(project.repoPath, task.worktreePath, edited.filter((f) => !this.mixes.holds(f)), task.codeWorktreePath, this.knownNested.get(taskId) ?? null);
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
      if (edited) this.mixes.glance(this.tasks.get(taskId)?.projectId ?? '');
      if (this.codeChecks.get(taskId) === next) this.codeChecks.delete(taskId);
    });
    return next;
  }

  private assertNotFinishing(task: Task): void {
    if (this.checking.has(task.id) || this.finishing.has(task.id)) throw new Error(`Branch "${task.name}" is already finishing.`);
    const l = this.landing.get(task.id);
    if (l) throw new Error(`Branch "${task.name}" is being ${l.what === 'merge' ? 'merged' : 'pushed'}: wait until that is done, or cancel it.`);
  }

  // Finish: checks that nothing would be lost, and only then stops the task's chats, removes its worktree and marks it
  // done. Anything in the way leaves the task and its chats as they are. `anyway` closes it with its worktree kept.
  private async finishTask(task: Task, opts: Pick<Extract<WindowCommand, { type: 'finish_task' }>, 'deleteIgnored' | 'anyway'>, kept: Task | null = null): Promise<FinishResult> {
    this.both.assertNoneCloses(task);
    this.assertNotFinishing(task);
    if (task.status === 'suggested') throw new Error('Start or dismiss a suggested branch; there is nothing to finish.');
    if (task.status === 'dismissed') throw new Error(`Branch "${task.name}" was dismissed; there is nothing to finish.`);
    // A done task whose worktree was kept can be finished again, e.g. once its branch is pushed.
    if (task.status === 'done' && (!task.worktreePath || opts.anyway)) throw new Error(`Branch "${task.name}" is already done.`);
    this.checking.add(task.id);
    const closed = this.both.closes(task);
    const forOther = !!kept;
    try {
      const check = opts.anyway && task.worktreePath ? null : await this.finishStep(task, { deleteIgnored: opts.deleteIgnored, checkOnly: true, forOther });
      if (kept) this.both.assertKept(kept, task);
      if (check?.blockers.length) return this.keptOpen(task, check, 'Its chats go on.');
      this.finishing.add(task.id); // from here on nothing starts in it
      const setup = this.setups.get(task.id);
      if (setup) {
        // Nothing it started may still run in the worktree when it is removed.
        await setup.end(`Stopped the setup command "${setup.command}": the branch was finished.`);
        await setup.done;
      }
      await this.endShells((id) => this.chats.get(id)?.taskId === task.id, 'The branch was finished');
      // One that went on elsewhere meanwhile is not stopped, so that the second look sees it work.
      const goesOn = (c: Chat) => !!check && c.openElsewhere && c.state === 'working';
      const what = this.allSee(task, this.chats.values()) ? `the task "${task.name}"` : 'its task'; // chats that wait for these read it
      await Promise.all([...this.chats.values()].filter((c) => c.taskId === task.id && !c.found && !goesOn(c)).map((c) => this.stopChat(c, `The user stopped "${c.name}" to finish ${what}.`)));
      if (this.closing) throw new Error('The app is closing.');
      if (kept) this.both.assertKept(kept, task);
      // Checked again: a chat may have written something until it stopped.
      const out = check && (await this.finishStep(task, { deleteIgnored: opts.deleteIgnored, fetched: true, forOther }));
      if (out?.blockers.length) return this.keptOpen(task, out, 'Its chats were stopped; write to one to go on.');
      await this.noteMerge(task); // Finish has fetched: who waits for the merge goes on, if it is there
      const text = out?.text ?? `${forOther ? 'Closed' : 'Finished anyway'}. The worktree at ${task.worktreePath} and its branch ${task.branch} stay; nothing was deleted.`;
      if (out?.removed) {
        task.worktreePath = null;
        task.codeWorktreePath = null;
      }
      const its = this.itsChats(task);
      for (const c of this.chats.values()) {
        if (!c.found || c.taskId !== task.id) continue;
        this.intoTask(c, { taskId: null, cwd: c.cwd }); // it goes on where the user has it open
        this.saveChat(c);
      }
      this.store.atomic(() => {
        this.both.ends(task);
        this.leavesMap(task, 'done', its);
        this.taskLog(task, 'info', text);
        this.saveTask(task);
        for (const { chat, what } of this.closeMergeNeeds(task)) {
          const parts = this.visibleParts(chat.accountId, [{
            about: this.aboutTask(chat, task),
            text: `The user finished the task "${task.name}". As far as the app knows, ${task.branch} was not merged into ${task.baseBranch}; you waited for that merge.`,
            instead: `You waited for "${plainName(what)}": the app cannot say whether that was done. Ask the user if you still need it.`,
          }]);
          this.newMessage({ from: 'app', to: chat.id, kind: 'note', text: parts.map((p) => p.text).join(''), parts, status: 'queued' });
        }
      });
      for (const c of this.chats.values()) if (c.taskId === task.id) this.outside.stopWatching(c.id);
      this.mixes.glance(task.projectId);
      return { task: { ...task }, removed: !!out?.removed, text, blockers: [], ignored: [], checkedAt: out?.checkedAt ?? this.iso() };
    } finally {
      closed();
      this.checking.delete(task.id);
      this.finishing.delete(task.id);
    }
  }

  // The chats that work in the task's worktree and that Finish does not stop: the folder would go under their hands. Found by
  // their folder too, as one that was in the task may be in none now.
  private async workingIn(task: Task): Promise<FinishBlocker[]> {
    const dir = real(task.worktreePath!);
    const found: FinishBlocker[] = [];
    for (const c of [...this.chats.values()]) {
      if (c.taskId !== task.id && !inside(real(c.cwd), dir)) continue;
      // Finish stops the task's own chats. One that the app runs in this folder without the task goes on.
      const r = this.runtime(c.id);
      const works = c.openElsewhere ? c.state === 'working' : c.taskId !== task.id && (this.atWork(r) || r.starting || c.state === 'waiting_for_chat');
      // The app follows no chat of a done task, so it cannot see whether this one works.
      const unseen = !works && task.status === 'done' && c.taskId === task.id && !!c.sessionId && (await this.outside.isOpen(c).catch(() => false));
      if (works) found.push({ text: `"${c.name}" works in it in ${c.openElsewhere ? this.foundIn(c) : 'this app'}`, items: [], fix: `Wait until it is done, or stop it${c.openElsewhere ? ' there' : ''}.` });
      if (unseen) found.push({ text: `"${c.name}" is open in it in ${this.foundIn(c)}`, items: [], fix: 'Close it there first.' });
    }
    return found;
  }

  // One look at the task's worktree, or its removal.
  private async finishStep(task: Task, opts: Pick<FinishSpec, 'deleteIgnored' | 'checkOnly' | 'fetched' | 'forOther'>): Promise<FinishOutcome> {
    await this.codeChecks.get(task.id);
    const project = this.project(task.projectId);
    const { worktreePath } = task;
    if (!worktreePath) return { removed: false, text: 'The branch had no worktree.', warnings: [], blockers: [], ignored: [], checkedAt: this.iso() };
    this.assertTrusted(project);
    await this.endLook();
    const out = await this.inTrusted(project, () =>
      finishWorktree({
        repoPath: project.repoPath,
        worktreePath,
        baseBranch: task.baseBranch,
        codeWorktreePath: task.codeWorktreePath,
        branch: task.branch,
        signal: this.quitting.signal,
        inUse: () => this.workingIn(task),
        ...opts,
      }),
    );
    if (this.closing) throw new Error('The app is closing.');
    this.task(task.id); // throws when its project was removed during the check
    for (const w of out.warnings) this.taskLog(task, 'warning', w);
    return out;
  }

  private keptOpen(task: Task, out: FinishOutcome, chats: string): FinishResult {
    const text = task.status === 'done' ? out.text : `${out.text} The branch stays open. ${chats}`;
    this.taskLog(task, 'warning', text);
    this.saveTask(task);
    return { task: { ...task }, removed: false, text, blockers: out.blockers, ignored: out.ignored, checkedAt: out.checkedAt };
  }

  // A done task goes on where it was, while its worktree and branch are still there.
  private async reopenTask(task: Task): Promise<Task> {
    this.assertNotFinishing(task);
    if (task.status !== 'done') throw new Error(`Only a done branch can be reopened; "${task.name}" is ${task.status}.`);
    const project = this.project(task.projectId);
    this.checking.add(task.id);
    try {
      const there = !!task.worktreePath && !!task.branch && (await canReopen(project.repoPath, task.worktreePath, task.branch));
      this.task(task.id); // throws when its project was removed meanwhile
      if (!there) throw new Error(`"${task.name}" cannot be reopened: its worktree or its branch in git is gone. Start a new branch${task.branch ? ` from ${task.branch}` : ''} instead.`);
      task.status = 'open';
      const { groupId } = task;
      comeBack(project, this.onMap(project), task, this.itsChats(task));
      if (project.groups?.length) this.saveMap(project, groupId === task.groupId ? [] : [task]);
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
    if (task.status !== 'open') throw new Error(`Branch "${task.name}" is not open.`);
    if (!task.worktreePath || !task.branch) throw new Error(`Branch "${task.name}" has no worktree.`);
    return { repoPath: this.project(task.projectId).repoPath, worktreePath: task.worktreePath, branch: task.branch, baseBranch: task.baseBranch, codeWorktreePath: task.codeWorktreePath };
  }

  private async linkOf(task: Task): Promise<string | null> {
    if (task.pull) return pullPage(task.pull);
    return task.branch ? pushedLink({ repoPath: this.project(task.projectId).repoPath, baseBranch: task.baseBranch, branch: task.branch }) : null;
  }

  private async openIn({ of, what, file, part }: Extract<WindowCommand, { type: 'open_in' }>): Promise<null> {
    if (!this.opener) throw new Error('This engine opens no programs.');
    if ('branch' in of) {
      const pull = this.project(of.projectId).jobs?.find((j) => j.branch === of.branch)?.pull;
      if (what !== 'github' || !pull) throw new Error('The app knows no pull request of this branch.');
      await this.opener.page(pullPage(pull));
      return null;
    }
    const chat = 'chatId' in of ? this.chat(of.chatId) : null;
    const task = 'taskId' in of ? this.task(of.taskId) : chat?.taskId ? this.task(chat.taskId) : null;
    if (what === 'github') {
      const said = task?.pull && this.pullAnswers?.of(task.pull).answer;
      const page = part !== undefined && task?.pull ? ([...(said?.checks.failed ?? []), ...(said?.comments ?? [])].find((x) => x.key === part)?.page ?? `${pullPage(task.pull)}/checks`) : null;
      const other = part !== undefined && task ? this.meanwhile?.page(task, part) : null;
      await this.opener.page(other ?? page ?? (task && (await this.linkOf(task))));
      return null;
    }
    if (chat && !task) {
      await this.opener.folder(chat.cwd, what);
      return null;
    }
    const plain = (p: string) => p.replace(/^\/private(?=\/)/, '');
    const own = task!.worktreePath;
    const dir = chat?.cwd ?? own;
    if (!dir) throw new Error(`Branch "${task!.name}" has no worktree.`);
    const root = own && inside(plain(dir), plain(own)) ? own : dir; // a chat found outside can be in a folder of it, or elsewhere
    if (isLinked(root, this.worktreesDir) || !inside(real(dir), real(root))) throw new Error(`The folder of "${(chat ?? task!).name}" is a link now, so it was not opened: ${dir}`);
    if (root === own && !(await listWorktrees(this.project(task!.projectId).repoPath)).some((w) => w.path === real(own))) throw new Error(`git does not know the worktree of "${task!.name}" at ${own}.`);
    let changed: string | undefined;
    if (file && !chat) {
      changed = (await mergeChanges(this.branchOf(task!), file.at))?.files[file.no]?.path;
      if (changed === undefined) throw new Error('The files changed after the panel showed them: look at them again.');
    }
    await this.opener.folder(dir, what, changed);
    return null;
  }

  // What GitHub said last stays with the task. A merge that is news is in the base there, and git here has not heard of it: the
  // base is looked at once, now, and not when its turn comes.
  private notePull(task: Task, pull: PullRequest | null): void {
    const was = task.pull;
    if (!this.tasks.has(task.id) || (was?.number === pull?.number && was?.repo === pull?.repo && was?.merged === pull?.merged)) return;
    task.pull = pull;
    this.saveTask(task);
    if (pull?.merged) void this.lookAtBaseNow(task).catch((err: unknown) => this.log(`looking for a merge failed: ${appError(err)}`));
  }

  private async lookAtBaseNow(task: Task): Promise<void> {
    const repo = await this.repoOf(this.project(task.projectId).repoPath);
    await this.endLook();
    this.looks.delete(`${repo} ${task.baseBranch}`);
    this.lookForMerges();
  }

  private planOf({ repo, account, public: isPublic, head, base }: Seen, task: Task): PullPlan | null {
    return head && base ? { repo, branch: task.branch!, base: task.baseBranch, head, account, public: isPublic } : null;
  }

  private async lookAtPull(task: Task): Promise<PullState> {
    const branch = this.branchOf(task);
    this.assertTrusted(this.project(task.projectId));
    const at = this.pulls && (await onGitHub(branch));
    // The answer about one that is known and open says that it is open too: then GitHub is asked nothing else.
    const known = at && (await this.saidOf(task, at));
    if (known) return known;
    const seen = at ? await this.pulls!.look(task.id, at) : { why: null, asked: false };
    this.task(task.id); // throws when its project was removed meanwhile
    if (!isSeen(seen)) return { pull: task.pull ?? null, sure: false, plan: null, why: seen.why, said: null, late: null };
    this.notePull(task, seen.pull);
    const found = seen.pull && (await this.saidOf(task, at!));
    if (found) return found;
    if (!seen.pull && !seen.head && (await seeRemote(branch, true)) && this.tasks.has(task.id)) this.saveTask(task); // deleted there: the panel offers the push again
    // With the commit that git knows here: right after a push GitHub can still say the one before. Asked again when he opens it.
    const plan = seen.pull ? null : this.planOf({ ...seen, head: seen.head && at!.head }, task);
    return { pull: seen.pull, sure: true, plan: plan && { ...plan, ...firstWords(await commitWords(branch, plan.head), task.name) }, why: null, said: null, late: null };
  }

  // What GitHub says of the task's open pull request; null: it knows no open one from this branch by that number.
  private async saidOf(task: Task, at: Pushed): Promise<PullState | null> {
    const { pull } = task;
    if (!pull || pull.merged || !this.pullAnswers) return null;
    await this.askPulls(pull.repo);
    this.task(task.id); // throws when its project was removed meanwhile
    const { answer, late, why } = this.pullAnswers.of(pull);
    if (!answer) return late && { pull, sure: false, plan: null, why, said: null, late };
    if (!this.isOf(task, answer)) return null;
    const { draft, commit, checks, reviews, needsReview, comments, more, hidden } = answer;
    const is = commit === at.head ? 'last' : (await holds(this.project(task.projectId).repoPath, at.head, commit)) ? 'before' : 'elsewhere';
    return { pull, sure: !late, plan: null, why, said: { at: answer.at, draft, commit, is, checks, reviews: reviews.map(({ by, is, before }) => ({ by, is, before })), needsReview, comments, more, hidden }, late };
  }

  // Pulls found it by the branch and its repository. The branch can get another name on GitHub since.
  private isOf(task: Task, { open, branch }: Answer): boolean {
    return open && branch === task.branch;
  }

  // One question for all open tasks with a pull request in this repository, and the window hears what is new.
  private async askPulls(repo: string, everyMs?: number): Promise<void> {
    const tasks = () => [...this.tasks.values()].filter((t) => t.status === 'open' && t.branch && t.worktreePath && t.pull?.repo === repo && !t.pull.merged && trusts(this.project(t.projectId)));
    const numbers = [...new Set(tasks().map((t) => t.pull!.number))];
    if (!numbers.length || !(await this.pullAnswers!.look(repo, numbers, everyMs))) return;
    for (const t of tasks()) {
      const { answer } = this.pullAnswers!.of(t.pull!);
      const news = answer && this.isOf(t, answer) ? this.newsOf(answer, (await ownHead(this.branchOf(t))) === answer.commit) : undefined;
      if (this.closing) return;
      if (this.tasks.get(t.id) !== t || JSON.stringify(news) === JSON.stringify(t.pullNews)) continue;
      if (news) t.pullNews = news;
      else delete t.pullNews;
      this.emit({ type: 'task', task: { ...t } });
    }
  }

  private trailOf(of: TrailOf, how: Parameters<typeof readTrail>[3]): ReturnType<typeof readTrail> {
    return readTrail(
      this.store,
      {
        chat: (id) => this.chats.get(id) ?? this.removed.get(id),
        task: (id) => this.tasks.get(id) ?? this.removedTasks.get(id),
        chats: () => [...this.chats.values(), ...this.removed.values()],
        worktreesOf: (task) => this.worktreesOf(task),
        leftOf: (task) => task.log.filter((l) => WAS_LEFT.test(l.text)).length,
      },
      of,
      how,
    );
  }

  // now: the task has no newer commit than the one that GitHub speaks of.
  private newsOf({ at, checks, failedAt, commit, reviews, needsReview, comments, more, hidden, draft }: Answer, now: boolean): PullNews {
    const asks = now ? reviews.filter((r) => r.is === 'changes' && !r.before) : [];
    return {
      at,
      failed: now && checks.failed.length ? { of: `${commit} ${checks.key}`, count: checks.failed.length, at: failedAt || at } : null,
      asks: asks.length ? { of: asks.map((r) => r.id).join(' '), by: asks.map((r) => r.by), at: asks.map((r) => r.at).sort().at(-1) || at } : null,
      now,
      checks: { count: checks.count, running: checks.running, asks: checks.asks, passed: checks.passed, unclear: checks.cancelled + checks.unclear, unread: checks.unread > 0 || hidden.length > 0 },
      comments: comments.length,
      ...(more ? { moreComments: true as const } : {}),
      needsReview,
      draft,
    };
  }

  // The implementer that the user gives something of others, as the window showed it.
  private coderToTell(task: Task, chatId: Id): Chat {
    this.assertNotFinishing(task);
    this.branchOf(task);
    this.assertTrusted(this.project(task.projectId));
    const coder = this.chat(chatId);
    if (task.coderChatId !== chatId) throw new Error(`"${coder.name}" does not write the code of this branch any more. Look at it again.`);
    return coder;
  }

  private assertAsksNothing(coder: Chat): void {
    const r = this.runtime(coder.id);
    if (r.userQuestions.size || r.permissionRequests.size) throw new Error(`"${coder.name}" asks you something first.`);
  }

  private async lookMeanwhile(task: Task): Promise<Meanwhile | null> {
    await this.meanwhile?.look(task.id);
    return task.meanwhile ?? null;
  }

  // The user's press in the window, as givePull.
  private async tellMeanwhile(task: Task, { chatId, key, state, words }: Extract<WindowCommand, { type: 'tell_meanwhile' }>): Promise<null> {
    const coder = this.coderToTell(task, chatId);
    this.assertAsksNothing(coder);
    if (!this.meanwhile) throw new Error('This engine asks GitHub nothing.');
    await this.meanwhile.tell(task, chatId, key, state, words, (text, outside) => this.userSend(coder, text, [], outside));
    return null;
  }

  // The user's press in the window: a message from him, with what others wrote marked in it.
  private async givePull(task: Task, { chatId, checks, comments }: Extract<WindowCommand, { type: 'give_pull' }>): Promise<null> {
    const coder = this.coderToTell(task, chatId);
    const answer = task.pull && this.pullAnswers?.of(task.pull).answer;
    const text = answer && this.isOf(task, answer) ? given(task.pull!, answer, checks, comments) : null;
    if (!text) throw new Error('Nothing was sent: it changed on GitHub after the app showed it. Look at it again.');
    this.assertAsksNothing(coder);
    await this.userSend(coder, text, [], OF_GITHUB);
    if (comments.length && this.tasks.has(task.id)) {
      task.pullGiven = { ...task.pullGiven, ...Object.fromEntries(comments.map((key) => [wordsKey(key), this.iso()])) };
      this.saveTask(task);
    }
    return null;
  }

  // The user's press in the window; a second one of the same while it runs gets the answer of the first.
  private async openPull(task: Task, shown: PullPlan, title: string, text: string): Promise<PullOpened> {
    this.both.assertAlone(task);
    const asked = JSON.stringify([shown, title, text]);
    const runs = this.openingPulls.get(task.id);
    if (runs?.asked === asked) return runs.run;
    if (runs) throw new Error('A pull request of this branch is being opened just now, with what you sent before. This was not sent.');
    const run = this.makePull(task, shown, title, text).finally(() => this.openingPulls.delete(task.id));
    this.openingPulls.set(task.id, { asked, run });
    return run;
  }

  private async makePull(task: Task, shown: PullPlan, title: string, text: string): Promise<PullOpened> {
    this.assertNotFinishing(task);
    const branch = this.branchOf(task);
    this.assertTrusted(this.project(task.projectId));
    const bad = wordsProblem(title, text);
    if (bad) throw new Error(bad);
    const at = this.pulls && (await onGitHub(branch));
    if (!at) throw new Error(`${branch.branch} is not on GitHub, or the app cannot ask GitHub.`);
    const seen = await this.pulls!.look(task.id, at, true);
    if (!isSeen(seen)) throw new Error(seen.why ?? 'GitHub did not answer, so nothing was sent this time. Try again in a moment.');
    const words = { title: title.trim(), text };
    let pull = seen.pull;
    let mine = pull && this.pulls!.whose(task.id, seen, words);
    if (!pull) {
      const plan = this.planOf(seen, task);
      if (seen.head !== shown?.head) {
        await seeRemote(branch, !seen.head); // so that the panel says what is there now
        if (this.tasks.has(task.id)) this.saveTask(task); // the window then looks again
        throw new Error(`Nothing was opened: ${branch.branch} on GitHub changed after the app showed it. Look at it again.`);
      }
      if (!plan) throw new Error(`Nothing was opened: ${task.baseBranch} is not on GitHub.`);
      if ((Object.keys(plan) as (keyof PullPlan)[]).some((k) => plan[k] !== shown[k])) throw new Error('Nothing was opened: the repository, its visibility or the GitHub account changed after the app showed it. Close this and look again.');
      this.assertTrusted(this.project(this.task(task.id).projectId)); // GitHub took its time
      ({ pull, mine } = await this.pulls!.open(task.id, at, seen, words));
    }
    if (this.tasks.has(task.id)) {
      this.taskLog(task, 'info', mine ? `Opened pull request #${pull.number}.` : `Pull request #${pull.number} was ${pull.merged ? 'merged' : 'open'}${mine === false ? ' already' : ' when the app looked'}.`);
      this.notePull(task, pull);
      this.saveTask(task);
    }
    return { pull, sure: true, plan: null, why: null, said: null, late: null, mine };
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
    this.assertTrusted(this.project(task.projectId));
    await this.codeChecks.get(task.id);
    const state = await mergeState(this.branchOf(task));
    state.running = this.landing.get(task.id)?.what ?? null;
    if (!state.running) await this.noteMerge(task);
    if (state.step === 'empty' && task.merged) state.step = 'landed';
    const busy = this.coderBusy(task) ?? (this.setups.has(task.id) ? 'the setup command still runs' : null);
    if (busy && ['ready', 'conflict', 'blocked'].includes(state.step)) {
      return { ...state, step: 'blocked', blocker: { text: busy, items: [], fix: 'This goes on once it is done.', ask: null, is: 'busy' } };
    }
    if (state.step !== 'ready') return state;
    const src = this.lookSource();
    const waitsFor = lookersOf(task, src);
    this.tellLookers(task, waitsFor); // so that their end is news too, however soon it comes
    if (!waitsFor.length) this.unheard.soon(task.id, state.at.head); // also when nothing but a commit made it so
    return { ...state, step: waitsFor.length ? 'waits' : 'ready', waitsFor, looked: lookedOf(task, src, waitsFor) };
  }

  // Nobody is at its work, as far as the engine knows without git.
  private isAtRest(task: Task): boolean {
    return task.status === 'open' && !!task.coderChatId && !!task.branch && !this.landing.has(task.id) && !this.setups.has(task.id) && !this.coderBusy(task) && !lookersOf(task, this.lookSource()).length;
  }

  // Which of these chats gave this one work, without those that it gave work to first or that are below it.
  private workFrom(chat: Chat, among: readonly Chat[]): Chat[] {
    const below = (c: Chat | undefined, n = 0): boolean => !!c && n < 50 && (c.id === chat.id || below(this.chats.get(c.parentId ?? ''), n + 1));
    return among.filter((c) => {
      if (below(c)) return false;
      const [got, gave] = [this.store.firstWork(c.id, chat.id), this.store.firstWork(chat.id, c.id)];
      return !!got && !(gave && gave < got);
    });
  }

  // The chat that the task's own chats work for: one of them, or the one outside the task that opened the first of them.
  // One that writes the code and gets its work from another chat there does not lead it, also when it was opened first (leadOf goes by
  // age, for who reads what he writes).
  private whoLeads(task: Task): { chat: Chat; from: IsoTime | null } | null {
    const its = [...this.chats.values()].filter((c) => c.taskId === task.id);
    const first = leadOf(its);
    const chat = (first?.isCoder && leadOf(this.workFrom(first, its))) || first;
    const above = chat && this.masterOf(chat.accountId, chat);
    if (!above || above.taskId === task.id || !this.chats.has(above.id)) return chat ? { chat, from: null } : null;
    return { chat: above, from: chat.tasks?.findLast((t) => t.id === task.id)?.from ?? chat.createdAt };
  }

  // As it is now: for who asks at once, also about many tasks.
  private lookSource(): LookSource {
    const chats = new Map<Id, Chat[]>(); // by task
    const leds: [Id, ReadonlySet<Id>][] = [];
    for (const c of [...this.chats.values(), ...this.removed.values()]) {
      if (c.taskId && !chats.get(c.taskId)?.push(c)) chats.set(c.taskId, [c]);
      const led = this.runtimes.get(c.id)?.led;
      if (led) leds.push([c.id, led]);
    }
    return {
      chat: (id) => this.chats.get(id) ?? this.removed.get(id),
      chats: (taskId) => chats.get(taskId) ?? [],
      leds,
      firstRest: (c, t) => {
        const key = `${t.id} ${c.id}`;
        const at = this.firstRests.get(key) ?? firstRest(this.store, c, t, (id) => this.tasks.get(id));
        if (at && at !== c.lastTurnAt) this.firstRests.set(key, at); // the first one does not change any more
        return at;
      },
      answered: (id, since) => this.store.answeredBy(id, since),
      runtime: (id) => this.runtimes.get(id),
      message: (id) => this.store.getMessage(id),
      answerTo: (id) => this.store.answerTo(id),
      asksOf: (id, since) => this.store.asksOf(id, since, null, 50),
    };
  }

  private lookSoon(): void {
    if (this.looksSoon || this.closing) return;
    this.looksSoon = setTimeout(() => {
      this.looksSoon = null;
      this.lookedAt = performance.now();
      try {
        const src = this.lookSource();
        for (const t of this.tasks.values()) {
          const may = t.status === 'open' && t.worktreePath && t.branch && !t.merged && !this.coderBusy(t);
          this.tellLookers(t, may ? lookersOf(t, src) : []);
        }
      } catch (err) {
        this.log(`reading who is still at the work of a task failed: ${appError(err)}`); // the next change looks again
      }
    }, Math.max(LOOKERS_MS.first, this.lookedAt + LOOKERS_MS.apart - performance.now()));
    this.looksSoon.unref();
  }

  // The window hears it as a change of the task, and then asks git and lookAtMerge again. Not for each step of a chat at work.
  private tellLookers(task: Task, now: readonly MergeLook[]): void {
    const says = now.length ? JSON.stringify(now.map((l) => [l.chatId, l.is, l.of, l.is === 'works' ? '' : l.at])) : '';
    if (says === (this.toldLookers.get(task.id) ?? '')) return;
    if (says) this.toldLookers.set(task.id, says);
    else this.toldLookers.delete(task.id);
    if (now.length) task.waitsFor = now.map((l) => l.chatId);
    else delete task.waitsFor;
    this.emit({ type: 'task', task: { ...task } });
  }

  // Asks git again whether the base has the task's work, as far as it is known here, and tells who has to know. True: there
  // is work of its own that the base does not have. Throws when `signal` ends it.
  private async noteMerge(task: Task, signal?: AbortSignal, found?: Work): Promise<boolean> {
    if (task.status !== 'open' || !task.worktreePath || !task.branch || !trusts(this.project(task.projectId))) return false;
    const branch = this.branchOf(task);
    const { work, merged } = found ?? (await mergedWork(branch, signal));
    const { merged: was, toldMerge } = task;
    const told = !!work && !!toldMerge && (toldMerge === work || (await holds(branch.repoPath, toldMerge, work)));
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
    this.both.ends(task);
    const waited = this.closeMergeNeeds(task);
    // Who waited and does not see the task any more reads only that its own request is done.
    for (const { chat, what } of waited) {
      this.wake(chat, this.visibleParts(chat.accountId, [
        { about: this.aboutTask(chat, task), text: `${said} ` },
        { about: [], text: `"${plainName(what)}" is done: go on.` },
      ]));
    }
    const coder = task.coderChatId ? this.chats.get(task.coderChatId) : undefined;
    const coderParent = coder ? this.masterOf(coder.accountId, coder) : undefined;
    const know = [coder, coderParent].flatMap((c) => (c && this.chats.has(c.id) && this.seesTask(c, task) ? [c] : []));
    for (const c of know) {
      if (!waited.some((w) => w.chat.id === c.id)) this.newMessage({ from: 'app', to: c.id, kind: 'note', text: said, parts: [{ about: this.aboutTask(c, task), text: said }], status: 'queued' });
    }
    this.tellBaseWentOn(task, said, new Set([...know, ...waited.map((w) => w.chat)].map((c) => c.id)));
  }

  // What the other chats of the project have read there is old now. They hear it with their next turn, in one note however many
  // merges came since: it starts no turn. Who does not see the task hears neither its name nor its branch.
  private tellBaseWentOn(task: Task, said: string, know: ReadonlySet<Id>): void {
    const its = this.chatsOf(task);
    for (const chat of this.chats.values()) {
      if (chat.projectId !== task.projectId || chat.found || know.has(chat.id)) continue;
      const r = this.runtimes.get(chat.id);
      if (!chat.lastTurnAt && !r?.inTurn) continue; // it has read nothing yet
      for (const n of this.store.messagesTo(chat.id, 'note', 'queued')) if (n.from === 'app' && n.text.startsWith(BASE_WENT_ON) && !r?.given?.includes(n.id)) this.setMessageStatus(n.id, 'dropped');
      const all: MessagePart[] = [
        { about: [], text: BASE_WENT_ON },
        { about: this.aboutTask(chat, task, its), text: `: ${said.slice(0, -1)}` },
        { about: [], text: '. Read the files on the base again before you say what is in them.' },
      ];
      const parts = its.length || !this.hasWall(chat.accountId) ? this.visibleParts(chat.accountId, all) : all.filter((_, i) => i !== 1);
      this.newMessage({ from: 'app', to: chat.id, kind: 'note', status: 'queued', text: parts.map((p) => p.text).join(''), parts });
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

  // Night mode, a limit, a rule or the day can have changed what the user may not have heard of.
  private lookAgain(): void {
    this.unheard.turn();
    this.branches.turn();
  }

  // Looks for tasks whose branch was merged elsewhere, on the remote or by hand. The user's own actions go first: a look
  // ends for them (endLook), and none starts where one runs.
  private lookForMerges(): void {
    if (this.looking || this.closing) return;
    const stop = new AbortController();
    const done = this.lookAtBases(stop.signal)
      .catch((err: unknown) => void (stop.signal.aborted || this.log(`looking for merges failed: ${appError(err)}`)))
      .finally(() => {
        this.looking = null;
        this.meanwhile?.turn(); // after it, so that both do not fetch the base at once
        this.agentJobs.turn();
        this.lookAgain();
      });
    this.looking = { stop, done };
  }

  private async endLook(): Promise<void> {
    this.looking?.stop.abort(new Error('something else goes first'));
    await this.looking?.done;
  }

  // One that is ended leaves nothing behind: the next look takes it up.
  private async lookAtBases(signal: AbortSignal): Promise<void> {
    const repos = new Map<Id, string>(); // several projects may be in one repository
    for (const p of this.projects.values()) if (trusts(p)) repos.set(p.id, await this.repoOf(p.repoPath));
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

      const look = async (of: Task[]): Promise<Task[]> => {
        const here = of.filter((t) => t.status === 'open' && t.worktreePath && t.branch);
        const works = await mergedWorks(repos.get(tasks[0]!.projectId)!, here.map((t) => this.branchOf(t)), signal);
        const open: Task[] = [];
        for (const [i, t] of here.entries()) if (await this.noteMerge(t, signal, works[i])) open.push(t);
        return open;
      };
      const open = await look(tasks); // only with such a task is the remote asked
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
        if (!fails) await look(open);
        if (!fails && this.pullAnswers) for (const pull of new Set(open.flatMap((t) => t.pull?.repo ?? []))) void this.askPulls(pull, this.mergeLook.usualMs - this.mergeLook.waitingMs / 2).catch((err: unknown) => this.log(`asking GitHub failed: ${appError(err)}`)); // nothing waits for it
      }
      this.looks.set(key, { at: this.now(), fails });
      for (const id of new Set(tasks.map((t) => t.projectId))) this.mixes.glance(id);
    }
  }

  private async repoOf(repoPath: string): Promise<string> {
    const known = this.repoKeys.get(repoPath) ?? (await repoKey(repoPath));
    if (known !== repoPath) this.repoKeys.set(repoPath, known); // else git could not say
    return known;
  }

  // Starts a turn of the chat on something the user did in the app or on the remote. One that cannot run now (stopped, at
  // its limit, its task done, its account banned or signed out) reads it on its next turn instead.
  private wake(chat: Chat, parts: MessagePart[]): void {
    const text = parts.map((p) => p.text).join('');
    const account = this.accountOf(chat);
    const cannot =
      chat.state === 'stopped' ||
      chat.openElsewhere ||
      this.doneText(chat) ||
      this.atLimit.limitText(chat) ||
      accountRefusal(this.rulesOf(chat), account) ||
      this.cannotRun(account) ||
      (!this.runtime(chat.id).proc && !existsSync(chat.cwd));
    if (cannot) {
      this.newMessage({ from: 'app', to: chat.id, kind: 'note', text, parts, status: 'queued' });
      return;
    }
    const message = this.newMessage({ from: 'user', to: chat.id, kind: 'user', text, parts, status: 'queued', byApp: true });
    this.deliver(chat, { text: `[From the app] ${text}`, from: 'user', waiter: null, messageId: message.id, byApp: true });
  }

  // Runs a merge, a push or the end of a merge, one at a time per task and one merge at a time per project. Where the
  // branch stands afterwards is the answer; what happened goes to the task log.
  private async land(task: Task, what: 'merge' | 'push', run: (branch: TaskBranch, signal: AbortSignal) => Promise<string | null>): Promise<MergeState> {
    this.assertNotFinishing(task);
    const branch = this.branchOf(task);
    const project = this.project(task.projectId);
    this.assertTrusted(project);
    const other = what === 'merge' && [...this.tasks.values()].find((t) => t.projectId === task.projectId && this.landing.get(t.id)?.what === 'merge');
    if (other) throw new Error(`Branch "${other.name}" is being merged: wait until that is done.`);
    const stop = new AbortController();
    let ended = () => {};
    this.landing.set(task.id, { what, stop, done: new Promise((r) => (ended = r)) });
    let failure: Error | null = null;
    let said: string | null = null;
    try {
      await this.endLook();
      stop.signal.throwIfAborted();
      said = await this.inTrusted(project, () => run(branch, stop.signal));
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
    this.mixes.glance(task.projectId);
    if (task.coderChatId && this.chats.has(task.coderChatId)) {
      const coder = this.chats.get(task.coderChatId)!;
      if (!this.atLimit.mergeOver(coder, this.runtime(coder.id))) this.drain(coder.id); // what it got meanwhile
    }
    if (failure) throw failure;
    return this.lookAtMerge(task);
  }

  // Only what the user saw when they clicked: null when it still is what stands there.
  private changedSince(shown: MergeCommits, { at, branch, base, way }: MergeState): string | null {
    if (shown.head === at.head && shown.base === at.base) return null;
    return `${branch} was not ${way === 'push' ? 'pushed' : 'merged'}: ${shown.head === at.head ? base : branch} changed after the panel showed it. Look at it again.`;
  }

  private async mergeBranch(task: Task, at: MergeCommits): Promise<MergeState> {
    this.both.assertAlone(task);
    return this.land(task, 'merge', async (branch, signal) => {
      const state = await this.lookAtMerge(task);
      if (state.way !== 'merge' || state.step !== 'ready') return null;
      const changed = this.changedSince(at, state);
      if (changed) return changed;
      await this.warnOfSubmodules(task, branch, state.at);
      signal.throwIfAborted();
      await mergeTask(branch, state.at, { signal });
      // Said here, as git alone could not tell it of work that only came in from another branch.
      if (!this.closing) this.store.atomic(() => this.tellMerged(task, state.at.head));
      return null;
    });
  }

  private async warnOfSubmodules(task: Task, branch: TaskBranch, at: MergeCommits): Promise<void> {
    const said = await unsureSubmodules(branch, at);
    if (said) this.taskLog(task, 'warning', said);
  }

  private async pushBranch(task: Task, at: MergeCommits): Promise<MergeState> {
    this.both.assertAlone(task);
    return this.land(task, 'push', async (branch, signal) => {
      const state = await this.lookAtMerge(task);
      if (state.way !== 'push' || state.step !== 'ready') return null;
      const changed = this.changedSince(at, state);
      if (changed) return changed;
      await this.warnOfSubmodules(task, branch, state.at);
      signal.throwIfAborted();
      await pushTask(branch, state.at.head, { signal });
      if (task.pull?.merged) task.pull = null; // these commits came after it
      // What GitHub said before the push is old.
      this.pulls?.forget(task.id);
      if (task.pull) this.pullAnswers?.forget(task.pull.repo);
      const { step } = await mergeState(branch);
      return step === 'blocked' ? `${branch.branch} was not pushed: the remote has commits on it that are not here.` : `Pushed ${branch.branch}.`;
    });
  }

  private async cancelMerge(task: Task): Promise<MergeState> {
    if (await this.mixes.cancels(task)) return this.lookAtMerge(this.task(task.id)); // of all that is on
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
    if (!coder) throw new Error(`No chat writes the code of "${task.name}". Open an implementer in it first.`);
    const busy = this.coderBusy(task);
    if (busy) throw new Error(`${busy}: ask it when it is done.`);
    const here = `on branch ${branch} in ${worktreePath}`;
    const end = `Then tell me in a sentence what you did. Do not change ${task.baseBranch} itself and do not push: I do that from the branch's panel.`;
    const text = {
      // Its code can lie on another branch or in a worktree that it made (mergeState says so). With only that said, chats took in the commits of related tasks.
      commit:
        `I want to bring this task's work into ${task.baseBranch}. Commit what belongs to this task and is not committed yet ${here}, and leave nothing of it uncommitted there. ` +
        `If you wrote a part of it yourself on another branch or in another worktree, bring that part here too, and nothing else from there. ` +
        `Never take over the branch or commits of another task, also when its work is related or yours needs it. ` +
        `When you are not sure that something belongs to this task, leave it where it is and tell me where it lies. ${end}`,
      merge:
        `${unfinished ? `A merge of ${base} is unfinished ${here}. Finish it` : `${base} went on since this task started. Merge it ${here} (${way === 'push' ? 'git fetch, then ' : ''}git merge ${base})`}: ` +
        `resolve every conflict so that both sides keep working, run the tests, and commit the merge. ${end}`,
      pull: `${branch} has commits on the remote that are not here. Fetch them and merge them ${here} (no rebase, no force), run the tests, and commit. ${end}`,
    }[job];
    await this.userSend(coder, text);
    return this.lookAtMerge(task);
  }

  /* ---------- records the window and the tools create ---------- */

  // When a session that worked in this folder came into the task: one in its worktree did from the start.
  private cameInto(task: Task, cwd: string): IsoTime {
    return this.worktreesOf(task).some((f) => liesIn(f, cwd)) ? task.createdAt : this.iso();
  }

  // The chat goes to another task or folder, or out of its task. What it did stays with the task where it did it.
  private intoTask(chat: Chat, { taskId, cwd }: Pick<Chat, 'taskId' | 'cwd'>, from = this.iso()): void {
    if (chat.taskId === taskId && chat.cwd === cwd) return;
    const was = this.tasks.get(chat.taskId ?? '');
    const to = chat.removedAt ?? this.iso();
    const before = timesIn(chat, (id) => this.tasks.get(id)).map((t) => (t.to ? t : { ...t, to, cwd: chat.cwd }));
    chat.tasks = [...before, ...(taskId ? [{ id: taskId, from }] : [])];
    Object.assign(chat, { taskId, cwd });
    if (!was || was.id === taskId) return;
    this.taskLog(was, 'info', `${LEFT}: "${chat.name}".`);
    this.saveTask(was);
  }

  private createChat(
    c: Omit<
      Chat,
      'id' | 'state' | 'waitingFor' | 'step' | 'quietSince' | 'contextTokens' | 'contextWindow' | 'lastTurnAt' | 'warmUntil' | 'openElsewhere' | 'unread' | 'createdAt' | 'removedAt' | 'limitResetsAt' | 'commands' | 'imageInput'
    > & {
      id?: Id; // its lines are there already
      openElsewhere?: boolean;
    },
  ): Chat {
    const account = this.accounts.get(c.accountId);
    const modelCtx = account?.models.find((m) => m.id === c.model)?.contextWindow ?? null;
    const initialContextWindow =
      modelCtx ?? (account?.provider === 'local' ? account.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW : null);
    const createdAt = this.iso();
    const chat: Chat = {
      ...(c.taskId ? { tasks: [{ id: c.taskId, from: createdAt }] } : {}),
      ...c,
      id: c.id ?? randomUUID(),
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
      createdAt,
      removedAt: null,
    };
    this.chats.set(chat.id, chat);
    this.runtime(chat.id);
    this.saveChat(chat);
    void this.belongs.came(chat);
    return chat;
  }

  // A chat is read only here while its session is open outside the app. Asked before every write to it.
  // look: also when it is not known to be. Without it the check before the chat's next turn holds the message back.
  private async stillOpenElsewhere(chat: Chat, look = true): Promise<boolean> {
    return (look || chat.openElsewhere) && this.outside.stillOpenElsewhere(chat);
  }

  // It is closed there: the chat is as it was, and what waited for it goes. (Of what waited at a limit only a tell.)
  private freed(chat: Chat): void {
    if (chat.found) {
      Object.assign(chat, { state: 'idle', closedAt: this.iso() });
      return this.saveChat(chat);
    }
    const r = this.runtime(chat.id);
    const stopped = this.stoppedOutside.delete(chat.id);
    chat.state = stopped ? 'stopped' : r.needsPermission ? 'needs_permission' : chat.waitingFor ? 'waiting_for_chat' : chat.unread ? 'finished_unread' : 'idle';
    this.saveChat(chat);
    if (!stopped && (this.atLimit.tellGoesIn(chat) || r.queue.some((d) => !d.restored))) this.ensureProcess(chat);
  }

  // A rule holds for the chat wherever it lives: the rules of its own project and task, whoever opens or writes to it
  // (the user here; another chat in reachable(), which also checks the caller's rules). The same refusal the tools give.
  private assertAllowed(projectId: Id, taskId: Id | null, account: Account, ...cwds: string[]): void {
    const refusal = accountRefusal(this.rulesFor(projectId, taskId, ...cwds), account);
    if (refusal) throw new Error(`Refused: ${refusal}.`);
  }

  // The same for a chat that is there, with what it is set to. What runs goes on while the company's rules cannot be read.
  // Without such rules nothing is waited for, not even a moment: messages keep the order that they came in.
  private assertMayWork(chat: Chat): Promise<void> | void {
    if (this.policy.broken && this.runtime(chat.id).inTurn) return;
    if (this.policy.on) return this.policy.askAgain(this.accountOf(chat)).then(() => this.assertMayNow(chat));
    this.assertMayNow(chat);
  }
  private assertMayNow(chat: Chat): void {
    const why = this.policy.refusal(chat);
    if (why) throw new Error(`Refused: ${why}.`);
    this.assertAllowed(chat.projectId, chat.taskId, this.accountOf(chat));
  }

  private async userSend(chat: Chat, text: string, pasted: { mimeType: string; data: string }[] = [], outside?: OutsideText, corrects?: string): Promise<void> {
    if (await this.stillOpenElsewhere(chat)) {
      throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
    }
    const done = this.doneText(chat);
    if (done) throw new Error(done);
    if (this.heldByMerge(chat)) throw new Error('The branch is being merged: write to its implementer again in a moment.');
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
      if (outside) throw new Error(`"${chat.name}" asks you something first.`); // others' words are no answer of the user
      // While it asks the user, what the user writes is their answer, in their own words.
      const [requestId, questions] = open;
      if (questions.length) this.answerUserQuestion(chat, r, requestId, Object.fromEntries(questions.map((q) => [q.question, text])), text);
      else this.answerUserQuestion(chat, r, requestId, null, text, `The user answered in their own words: ${text}`);
      return;
    }
    // Answering it, like answering a permission request, is always allowed; new work is not.
    const waited = this.atLimit.inMove(chat.id);
    const refusal = await this.atLimit.whyNot(chat, null);
    if (refusal) throw new Error(refusal.why);
    const asks = this.assertMayWork(chat);
    if (asks) await asks;
    if (!r.proc && !existsSync(chat.cwd)) {
      throw new Error(`"${chat.name}" cannot start: its folder ${chat.cwd} is gone${chat.taskId ? ' (Finish removed its worktree)' : ''}.`);
    }
    if (!r.proc) this.assertRunnable(this.accountOf(chat));
    this.userWord(chat, r, text);
    this.saveChat(chat);
    r.failed.clear();
    // The user writing to a chat at its limit means: try again.
    this.atLimit.clearLimit(chat, r);
    // A command sent during a turn, or anything while its turn is being ended, waits for the end (below); so does what comes
    // after a message that waits.
    const waits = !!r.proc && ((r.inTurn && (!this.takesMore(chat.id, r) || !!command || r.queue.some((q) => q.from === 'user' && !q.shell && !q.quiet && !slashName(q.text)))) || r.interrupting);
    const d = this.fromUser(chat, text, images, outside, corrects);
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
      this.readNow(ran);
      r.queue = r.queue.filter((q) => !q.shell);
      for (const q of [...ran, d]) {
        r.sentNow.push(q);
        r.proc.sendNow(forCli(q), q.images?.data);
      }
      this.endWaits(r);
    } else {
      this.queueUser(r, d);
      this.drainNow(chat.id);
    }
  }

  // Keeps what the user wrote to a chat. outside: he put text from outside into it.
  // corrects: it goes to the chats that he chose (tell_heard), so its master does not read of it here.
  private fromUser(chat: Chat, text: string, images?: Delivery['images'], outside?: OutsideText, corrects?: string): Delivery {
    const message = this.newMessage({ from: 'user', to: chat.id, kind: 'user', text, status: 'queued', ...(images ? { images: images.refs } : {}), ...(outside ? { readOutside: outside } : {}), ...(corrects !== undefined ? { corrects } : {}) });
    const parent = chat.parentId && corrects === undefined ? this.chats.get(chat.parentId) : undefined;
    if (parent && !parent.found && this.visiblePeer(parent.accountId, chat)) {
      // Its master reads this on its next turn, without being woken.
      this.newMessage({ from: 'app', to: parent.id, kind: 'note', replyTo: message.id, text: `The user wrote to your chat "${chat.name}": ${text}`, status: 'queued', ...(outside ? { readOutside: outside } : {}) });
    }
    return { text, from: 'user', waiter: null, messageId: message.id, images };
  }

  // What a correction of the user would do with this chat now (tell_heard).
  private wayTo(id: Id): HeardTell {
    const chat = this.chats.get(id) ?? this.removed.get(id);
    if (!chat) return { how: 'not', why: 'It is not in the app any more.', code: 'removed' };
    const gone = this.doneText(chat);
    if (gone) {
      const code = this.removed.has(id) ? (chat.leftAt && !chat.removedAt ? 'left' : 'removed') : chat.found ? 'shown' : this.tasks.get(chat.taskId!)?.status === 'done' ? 'task_done' : 'task_ends';
      return { how: 'not', why: gone, code };
    }
    if (chat.openElsewhere) return { how: 'next', why: 'It is open outside the app, where this does not reach it: it reads it with its next turn here.', code: 'elsewhere' };
    const r = this.runtime(id);
    // As the messages of chats do it: not past the user's own words that still wait there, and never as the answer to a question.
    if (this.goesIn(id, r) && !r.queue.some((q) => q.from === 'user')) return { how: 'now' };
    const rests = !this.atWork(r) && !r.userQuestions.size && !r.starting && !r.interrupting && !this.heldByMerge(chat) && !this.waitsThere(chat) && r.queue.every((d) => d.restored);
    return { how: 'next', ...(rests ? { rests } : {}) };
  }

  // The user's press in the window: his correction, to the chats that he chose. A chat that rests is not woken, unless he ticked it.
  private async tellHeard({ of, text, to }: Extract<WindowCommand, { type: 'tell_heard' }>): Promise<HeardTold> {
    if (!text.trim()) throw new Error('Write what they should know.');
    if (!to.length) throw new Error('Choose the chats that should get it.');
    const { byUser, outside } = await this.whoHeard.whose(of);
    const whole = correction(of.text, byUser, text);
    const chats: HeardTold['chats'] = [];
    for (const { chatId, start } of new Map(to.map((t) => [t.chatId, t])).values()) {
      try {
        chats.push({ chatId, ...(await this.correct(chatId, whole, of.text, start === true, outside)) });
      } catch (err) {
        chats.push({ chatId, did: 'not', why: err instanceof Error ? err.message : String(err), code: 'failed' }); // the others get theirs
      }
    }
    return { chats };
  }

  private async correct(id: Id, text: string, corrects: string, start: boolean, outside?: OutsideText): Promise<Omit<HeardTold['chats'][number], 'chatId'>> {
    const now = this.wayTo(id);
    const why = now.why ? { why: now.why, code: now.code } : {};
    if (now.how === 'not') return { did: 'not', ...why };
    const chat = this.chat(id);
    const r = this.runtime(id);
    const wakes = start && !!now.rests;
    const before = toldBefore(this.store, id, corrects, text);
    if (before && !(wakes && before.status === 'queued')) return { did: 'before' };
    if (wakes) {
      // The same that still waited there goes with this one: the chat reads it once.
      const waited = r.queue.filter((d) => before && d.messageId === before.id);
      r.queue = r.queue.filter((d) => !waited.includes(d));
      if (before) this.setMessageStatus(before.id, 'dropped', 'Sent again, to start a turn.');
      try {
        await this.userSend(chat, text, [], outside, corrects);
      } catch (err) {
        if (before) this.setMessageStatus(before.id, 'queued', '');
        r.queue.unshift(...waited);
        throw err;
      }
      return { did: 'started' };
    }
    const d: Delivery = { ...this.fromUser(chat, text, undefined, outside, corrects), quiet: true };
    if (now.how === 'now' && this.sendInto(chat, d)) {
      this.readNow([d]);
      return { did: 'now' };
    }
    this.keep(chat, d);
    return { did: 'next', ...why };
  }

  // A note as the chat reads it. What the user wrote to a chat it manages is a quote there: the chat's own order stands right
  // behind it, and it could not tell where the one ends and the other begins. A line between them says it too (startTurn).
  private noteFor({ text, from, replyTo }: Message): string {
    const about = from === 'app' && replyTo ? this.store.getMessage(replyTo) : undefined;
    if (about?.kind !== 'user' || !text.endsWith(`: ${about.text}`)) return text;
    return `${text.slice(0, -about.text.length - 2)}, not to you. That chat does it; this is only for you to know:\n${about.text.replace(/^/gm, '> ')}`;
  }

  private saidInTurn(chat: Chat, r: Runtime, d: Delivery): void {
    this.transcript(chat.id, { type: 'user_text', text: d.text, from: 'user', ...(d.images ? { images: d.images.refs } : {}), ...withId(d.messageId) });
    r.turnFor = 'user';
    this.userSpoke(chat, r, d.text);
    this.readNow([d]);
  }

  // What the user wrote or ran can hold words that are not his: after it a chat starts nothing on his word alone.
  private readNow(all: readonly Delivery[]): void {
    for (const q of all) if (q.messageId) this.hasRead(this.store.getMessage(q.messageId));
  }

  // A CLI takes a message only between tool calls: the asks it waits on become tickets, so it reads the message now.
  private endWaits(r: Runtime): void {
    for (const rec of [...r.outgoing]) this.ticket(rec);
    r.resumes = []; // a call on its way, or let go by this message, gets its ticket at once too (endIfAsked)
    for (const w of this.heldCalls(r)) if (!w.inside) w.answer('later');
  }

  // The user wrote on the chat's own screen, or (null) the CLI there went on by itself: its turn counts like any other.
  private onTyped(chat: Chat, r: Runtime, text: string | null): void {
    if (!r.inTurn && !this.mayGoOn(chat, r, text)) return;
    if (text !== null) {
      r.failed.clear();
      this.atLimit.freshTry(chat.id);
      this.atLimit.clearLimit(chat, r);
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
    if (!this.mayGoOn(chat, r, null)) return;
    const has = r.queue.filter((d) => texts.includes(forCli(d)));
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

  // Which chat has its CLI in which of these processes: the app's own, and the Claude sessions that are open outside it (caller.ts). As they are now,
  // not as at the last look.
  async chatsIn(processes: readonly Process[]): Promise<Map<number, Set<Id | null>>> {
    const out = new Map<number, Set<Id | null>>();
    const add = (pid: number, id: Id | null) => out.set(pid, (out.get(pid) ?? new Set()).add(id));
    const accounts = [...this.accounts.values()].filter((a) => a.provider === 'claude');
    for (const s of (await this.adapters.claude?.openSessions?.(accounts, processes)) ?? []) {
      const its = [...this.chats.values()].filter((c) => !!s.sessionId && c.sessionId === s.sessionId && c.accountId === s.accountId);
      for (const id of its.length ? its.map((c) => c.id) : [null]) add(s.pid, id);
    }
    for (const [id, r] of this.runtimes) if (r.proc?.pid) add(r.proc.pid, id);
    return out;
  }

  // For the chat behind `flockwork unheard`.
  unheardOf(chatId: Id | null, branches: readonly string[], all: boolean, gone: () => boolean): Promise<Asked> {
    return this.branches.asks(chatId, branches, all, gone);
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
    for (const its of this.takenSessions()) if (its === sessionId) return true;
    return false;
  }
  private *takenSessions(): Generator<string | null> {
    for (const chats of [this.chats, this.removed]) {
      for (const c of chats.values()) {
        if (c.found && (!this.removed.has(c.id) || this.hasLeft(c))) continue;
        const source = c.sessionId || c.removedAt ? undefined : this.store.handoff(c.id)?.fork?.sourceSessionId;
        yield c.sessionId; // null too: a found chat that has none does not stay beside one of the app that has none yet
        for (const id of [c.importedFrom?.sessionId, source]) if (id) yield id;
      }
    }
  }

  // For a folder that is gone and was in a task's worktree (<worktrees>/<project>/<name of its branch>): the repository of the
  // task's project; null: that is not known any more. Undefined for any other folder.
  private goneWorktree(cwd: string): string | null | undefined {
    if (this.mixes.holds(cwd)) return null; // a chat that is open in a mix has no place on a map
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
    return [...this.removed.values()].filter((c) => this.hasLeft(c));
  }
  // Of one that is off the map.
  private hasLeft(c: Chat): boolean {
    return !!c.found && !!c.leftAt && !c.removedAt && !this.removedProjects.has(c.projectId);
  }

  /* ---------- chats that are open outside the app, shown by themselves (finder.ts) ---------- */

  // Whatever the rules allow: it is only a view. place: the chat that started it, or the folder of its project. closedAt: it
  // is not open now, and was last used then. command: what started it, where the app saw no process.
  private async showFound(s: OpenSession & { sessionId: string }, listed: DescribedSession, place: string | Chat, closedAt: IsoTime | null = null, command?: string): Promise<Chat | null> {
    const account = this.accounts.get(listed.accountId)!;
    const [by, folder] = typeof place === 'string' ? [null, place] : [place, ''];
    const e = await this.placed(listed);
    const transcript = (await this.adapters[account.provider]?.readTranscript?.(account, s.sessionId, listed.cwd).catch(() => null)) ?? null;
    // Closed for so long that it does not show: no project comes for it, as after one that left.
    const gone = !!closedAt && this.now() - Date.parse(closedAt) >= CLOSED_STAYS_MS;
    const branch = by || e.projectId || gone ? null : await defaultBranch(folder);
    const id = this.foundChat(account.id, s.sessionId) ? undefined : await this.store.linesAhead(pastLines(transcript));
    // Again after the waits.
    if (this.closing || !this.showOpenChats || this.accounts.get(account.id) !== account) return null;
    if (by ? this.chats.get(by.id) !== by || this.chatWith(account.id, s.sessionId) : this.removedProjectAt(folder)) return null;
    if (this.sessionTaken(s.sessionId)) return null;

    const before = this.foundChat(account.id, s.sessionId);
    const caller = by && (this.chats.get(before?.parentId ?? '') ?? by); // called by a second chat, it stays with the first
    const project = this.projects.get((caller ?? e).projectId ?? '') ?? [...this.projects.values()].find((p) => !p.found && real(p.repoPath) === real(folder)) ?? (gone ? { id: foundId(folder) } : this.foundProject(folder, branch));
    const inTask = caller ? caller.taskId : e.matchingTaskId;
    const taskId = this.tasks.get(inTask ?? '')?.status === 'open' ? inTask! : null;
    const run = by && !before && account.provider === 'gemini' ? { by, prompt: transcript?.userPrompts[0] ?? '' } : undefined;
    const name = this.freeName(project.id, before?.name ?? ((run && plainName((command ? nameInShell(command) : nameOfRun(this.started.commandsAbove(s.pid))) ?? '')) || (e.name ?? e.title)), before, run);
    // Called by a second chat, it stays under the first.
    const parentId = before?.parentId && this.chats.has(before.parentId) ? before.parentId : (by?.id ?? before?.parentId ?? null);
    // One that a chat called belongs to its task as long as that chat does.
    const task = this.tasks.get(taskId ?? '');
    const from = by && taskId ? timesIn(by, (id) => this.tasks.get(id)).findLast((t) => t.id === taskId)?.from : task && this.cameInto(task, listed.cwd);
    const there = { name, projectId: project.id, taskId, parentId, cwd: listed.cwd, found: foundWhere(s), runsOn: s.runsOn, openElsewhere: !closedAt };
    if (before) {
      this.removed.delete(before.id);
      this.chats.set(before.id, before);
      this.intoTask(before, there, from);
      Object.assign(before, { ...there, closedAt: null, leftAt: null });
      this.words.catchUp(before);
      this.saveChat(before);
      this.outside.watch(before, { catchUp: true });
      this.tidyFound(); // it may have gone from another project
      return before;
    }
    return this.store.atomic(() => {
      const card = defaultImportedCard(e, transcript);
      const chat = this.createChat({ ...there, ...(taskId && from ? { tasks: [{ id: taskId, from }] } : {}), id, accountId: account.id, isCoder: false, model: '', effort: null, permissionMode: 'auto', sessionId: s.sessionId, card, openReason: null, ...(closedAt ? { closedAt } : {}), ...(gone ? { leftAt: this.iso() } : {}) });
      this.keepLines(chat, s.sessionId, transcript, id);
      if (listed.untitled || listed.byWords) this.store.putSetting(`untitled:${chat.id}`, name);
      if (listed.titled) this.store.putSetting(TITLED + chat.id, name);
      this.setFoundModel(chat, listed.model ?? transcript?.model ?? '');
      chat.contextTokens = transcript?.contextTokens ?? null;
      this.windowFromOthers(chat);
      chat.lastTurnAt = transcript?.entries.at(-1)?.at ?? null;
      this.saveChat(chat);
      this.outside.watch(chat, { cursor: transcript?.cursor ?? null }); // only one that is open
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
      return { chat: taken, said: `${project.name} is a project of yours now.${noRepo ? ' Its folder is no git repository: chats work there, but a new branch needs one.' : ''}` };
    } finally {
      this.goingOnIn.splice(this.goingOnIn.indexOf(project.id), 1);
      this.tidyFound(); // it did not work: a project made for it leaves
    }
  }

  // One that a command of an outside chat names, whose process the app did not see.
  private async showCalled(by: Chat, account: Account, sessionId: string, listed: ExistingChat | undefined, doubt: boolean, command?: string): Promise<Chat | null | false> {
    if (!this.showOpenChats) return false;
    // What it runs may use its sign-in, not that of the folder.
    const runsOn = account.provider === 'claude' && usedAccount(by) !== by.accountId ? null : undefined;
    const s = { pid: 0, sessionId, accountId: account.id, cwd: listed?.cwd ?? by.cwd, name: null, where: 'other_app', runsOn, headless: true } as const;
    // The list leaves out what Claude ran in a temporary folder. What agy's leaves out is a subagent.
    const e = listed ?? (account.provider === 'claude' ? await this.adapters.claude?.describeSession?.(account, s) : null);
    const chat = e ? await this.showFound(s, e, by, null, command) : null;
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

  // A session is called by its own title, before it has one by the words of its first message, and before those by what its CLI
  // calls it: the chat takes the better name once there is one, unless it has another name by then.
  private async nameFound(chat: Chat, s: OpenSession & { sessionId: string }): Promise<void> {
    const key = `untitled:${chat.id}`;
    const given = this.store.setting(key);
    if (!given || (this.titleLook.get(chat.id) ?? 0) > this.now()) return;
    const account = this.accounts.get(chat.accountId);
    const listed = account && (await this.adapters[account.provider]?.describeSession?.(account, s));
    if (!listed || listed.untitled || !chat.found || !this.chats.has(chat.id)) return;
    if (listed.byWords) this.titleLook.set(chat.id, this.now() + TITLE_LOOK_MS);
    const by = account.provider === 'gemini' && this.chats.get(chat.parentId ?? '');
    const called = by && plainName(nameOfRun(this.started.commandsAbove(s.pid)) ?? '');
    const name = this.freeName(chat.projectId, called || defaultChatName(listed, account.provider, this.projects.get(chat.projectId), this.home), chat, by ? { by, prompt: this.store.firstOrder(chat.id) ?? listed.title } : undefined);
    this.store.putSetting(key, listed.byWords && chat.name === given ? name : '');
    if (listed.titled && (chat.name === given || chat.name === name)) this.store.putSetting(TITLED + chat.id, name);
    if (chat.name !== given || (name === given && !called)) return;
    chat.name = name;
    chat.card = defaultImportedCard(listed, null);
    this.saveChat(chat);
  }

  // Once: earlier versions called a chat from outside after its first message as it was, also when that began with a path. Those
  // names get better; one that the user typed stays.
  private async betterNames(): Promise<void> {
    if (this.store.setting('betterNames')) return;
    for (const chat of [...this.chats.values(), ...this.leftChats()]) {
      const account = this.accounts.get(chat.importedFrom?.accountId ?? chat.accountId);
      const sessionId = chat.importedFrom?.sessionId ?? chat.sessionId;
      if (!account || !sessionId || !(chat.found || chat.importedFrom || chat.outside?.[0]?.[0] === 1)) continue;
      const listed = await this.adapters[account.provider]?.describeSession?.(account, { pid: 0, sessionId, accountId: account.id, cwd: chat.cwd, name: null, where: 'other_app', headless: true }).catch(() => null);
      const better = listed?.first && fromFirstWords(chat.name, listed.first) ? (await this.placed(listed)).name : null;
      if (this.closing) return;
      if (!better || (this.chats.get(chat.id) ?? this.removed.get(chat.id)) !== chat) continue;
      const name = this.freeName(chat.projectId, better, chat);
      if (chat.found && listed!.byWords) this.store.putSetting(`untitled:${chat.id}`, name);
      if (name === chat.name) continue;
      chat.name = name;
      this.saveChat(chat);
    }
    this.store.putSetting('betterNames', 'given');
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
      this.projects.set(again.id, this.sized(again));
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
    this.projects.set(id, this.sized(project));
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
      for (const key of ['agents', 'agentsFrom', 'agentsMore'] as const) delete chat[key];
      this.saveChat(chat);
    }
    this.tidyFound();
  }

  private readonly goingOnIn: Id[] = []; // projects a chat is about to go on in (takeOver): it may be their only one
  private readonly titleLook = new Map<Id, number>(); // when nameFound looks again

  // A found project leaves with its last chat.
  private tidyFound(): void {
    const empty = this.emptyFound();
    for (const p of empty) this.dropProject(p);
    if (empty.length) this.emit({ type: 'snapshot', state: this.snapshot() });
  }

  private emptyFound(): Project[] {
    if (this.store.unreadable.size) return []; // it may only look empty
    const used = new Set([...[...this.chats.values()].map((c) => c.projectId), ...this.goingOnIn]);
    return [...this.projects.values()].filter((p) => p.found && !used.has(p.id));
  }

  private dropProject(project: Project): void {
    this.projects.delete(project.id);
    this.store.deleteProject(project.id);
  }

  // What the chat and other Claude chats wrote to each other in the last days, or since then if that is later.
  private async pastMessages(chat: Chat, since: IsoTime | null = null): Promise<void> {
    const account = this.accounts.get(chat.accountId);
    if (!account || !chat.sessionId || account.provider === 'local') return;
    this.pastLook.set(chat.id, Infinity);
    try {
      if (since) this.store.putSetting(pastKey(chat.id), ''); // it may close before all is read
      this.peers.seen(chat, (await this.adapters[account.provider]?.peerLines?.(account, chat.sessionId, Math.max(this.now() - PAST_MESSAGES_MS, Date.parse(since ?? '') || 0))) ?? []);
      await this.peers.settled();
      if (!this.closing) this.store.putSetting(pastKey(chat.id), 'read');
    } catch (err) {
      this.pastLook.set(chat.id, this.now() + PAST_AGAIN_MS);
      this.log(`reading the past messages of ${this.who(chat.id, chat)} failed: ${appError(err)}`);
    }
  }

  // A chat comes in as an open one, by a command that names it, by a message or by who started it: whichever way, its past is
  // read once, in the running app. A message that waits for it gets its other side then.
  private async pastOfFound(): Promise<void> {
    for (const chat of [...this.chats.values(), ...this.leftChats()]) {
      if (this.closing || !this.showOpenChats) return;
      if (chat.found && this.pastUnread(chat)) await this.pastMessages(chat);
    }
  }

  private readonly pastLook = new Map<Id, number>(); // when to look at it again: never once it is read, or while it is

  private pastUnread(chat: Chat): boolean {
    if ((this.pastLook.get(chat.id) ?? 0) > this.now()) return false;
    if (!this.store.setting(pastKey(chat.id))) return true;
    this.pastLook.set(chat.id, Infinity);
    return false;
  }

  // For the chats that were in the app before it read them all, and those for which it closed in the middle of that.
  private async pastOfEarlierImports(): Promise<void> {
    for (const chat of [...this.chats.values(), ...this.leftChats()]) {
      if (this.closing) return;
      if (this.pastUnread(chat)) await this.pastMessages(chat);
    }
  }

  // Names stay unique in a project, as open_chat keeps them: a second "Fix login" is "Fix login (2)".
  // run: a chat that a command of another one started. Before a number, its question tells it apart.
  private freeName(projectId: Id, wanted: string, self?: Chat, run?: { by: Chat; prompt: string }): string {
    const taken = (n: string) => [...this.chats.values()].some((c) => c !== self && c.projectId === projectId && nameKey(c.name) === nameKey(n));
    if (run?.prompt && taken(wanted)) {
      const asked = this.store.recentMessagesOf(run.by.id, NEWEST_MESSAGES).flatMap((m) => (m.from === run.by.id && m.kind !== 'answer' ? [m.text] : []));
      const about = withAbout(wanted, resultLine(new Beginnings([...asked, run.prompt]).ownWords(run.prompt)));
      if (about && !taken(about)) return about;
    }
    let name = wanted;
    for (let n = 2; taken(name); n++) name = `${wanted} (${n})`;
    return name;
  }

  // The lines, cost and place in the file of a session that came into the app.
  private keepLines(chat: Chat, sessionId: string, transcript: ImportedTranscript | null, ahead: Id | undefined, runsOn?: Id | null): void {
    if (ahead) this.store.arrived(ahead);
    else for (const e of pastLines(transcript)) this.store.appendTranscript(chat.id, e.at, e.item);
    this.tally.read(chat, transcript?.entries ?? [], !!transcript?.truncated, runsOn);
    ranOutside(chat, 1, chat.found || chat.openElsewhere ? null : this.store.lastSeq(chat.id));
    this.words.catchUp(chat);
    if (transcript?.pulls) chat.pulls = transcript.pulls;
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
    const proc = r.proc;
    const start = r.startPromise;
    // Before anything is written: on a full disk that fails, and then nothing else would end the CLI. The next start waits
    // for this, also for one that is still starting.
    if (proc || start) r.killed = Promise.all([r.killed, (proc ? Promise.resolve(proc) : start!).then((p) => p && this.end(chat.id, p))]);
    this.atLimit.stopped(chat.id);
    this.releaseLocalSlot(chat.id, chat.accountId);
    // Before anything is told to others: from here on nothing it calls counts, and nothing wakes it.
    chat.state = 'stopped';
    chat.stoppedAt = this.iso();
    chat.needs = [];
    this.store.atomic(() => {
      this.leaveAsks(chat, r, 'stopped');
      this.failPending(chat.id, why);
    });
    // All that the engine knows of the CLI goes before the next write: nothing would do it after one that failed, and the
    // chat would wait for a turn that is over.
    const cut = r.inTurn;
    r.proc = null;
    r.inTurn = false;
    // A start still in flight is not used; the next message starts a fresh one.
    r.startGen++;
    r.starting = false;
    r.startPromise = null;
    if (proc || start) {
      r.oldToken = r.token;
      r.token = newToken();
      chat.stopping = true;
    }
    let failed: { err: unknown } | null = null;
    try {
      this.store.atomic(() => {
        if (cut) this.endsCut(chat.id, 'stopped');
        this.dropLive(chat.id);
        this.clearPermissions(r, 'The user stopped you');
        this.clearStep(chat, r);
        r.turnEnded?.();
        this.letGo(chat, r);
        chat.waitingFor = null;
        this.saveChat(chat);
      });
    } catch (err) {
      failed = { err }; // said once the CLI has ended
    }
    const ended = r.killed;
    await ended;
    if (chat.stopping && r.killed === ended && !this.closing) {
      chat.stopping = false;
      this.saveChat(chat);
    }
    if (failed) throw failed.err;
  }

  // Takes a chat out of the app. Its record stays, so old messages can name it and bringBack() can return it; nothing
  // the CLI saved is touched.
  private async removeChat(chat: Chat): Promise<void> {
    this.outside.stopWatching(chat.id);
    this.dropAsks(chat.id);
    const cut = this.undoPendingCopy(chat.id);
    if (cut) this.transcript(chat.id, { type: 'note', text: cut });
    const handoff = this.store.handoff(chat.id);
    if (handoff?.fork) {
      const stays = this.dropUnusedCopy({ fork: handoff.fork });
      if (stays) this.transcript(chat.id, { type: 'note', text: stays });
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
      this.runtime(chat.id).led.add(child.id);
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
  private bringBack(chat: Chat, place: Pick<Chat, 'projectId' | 'taskId' | 'cwd' | 'openElsewhere' | 'name'> & Partial<Pick<Chat, 'parentId'>>, from?: IsoTime): Chat {
    this.outside.stopWatching(chat.id);
    this.endedAgents.show(chat);
    this.intoTask(chat, place, from);
    Object.assign(chat, { parentId: null, ...place, isCoder: false, openReason: null, state: 'idle', step: null, quietSince: null, removedAt: null, found: null, runsOn: undefined, closedAt: null, leftAt: null });
    this.removed.delete(chat.id);
    this.chats.set(chat.id, chat);
    this.words.catchUp(chat);
    this.saveChat(chat);
    return chat;
  }

  // Takes a project out of the app with its tasks and chats. Nothing on disk changes, and no task is finished: the
  // worktrees, with whatever is uncommitted in them, wait for returnProject().
  private async removeProject(project: Project): Promise<void> {
    // While all of it is still where it was. Nothing is awaited between this and the leaving, so no other press comes in.
    for (let ends; (ends = this.both.stopIn(project.id)); ) await ends;
    const tasks = [...this.tasks.values()].filter((t) => t.projectId === project.id);
    const finishing = tasks.find((t) => this.finishing.has(t.id));
    if (finishing) throw new Error(`Branch "${finishing.name}" is finishing: remove the project when that is done.`);
    const landing = tasks.find((t) => this.landing.has(t.id));
    if (landing) this.assertNotFinishing(landing); // throws
    const mix = this.mixes.leave(project);
    delete project.trusted; // added again, he is asked again
    delete project.otherFolder;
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
    const stopped: Promise<unknown>[] = [mix, ...chats.map((c) => this.stopChat(c, this.goneText(c)))];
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
    for (const c of chats) this.words.catchUp(c);
    for (const c of chats) if (c.openElsewhere) this.outside.watch(c, { catchUp: true });
    this.switchesOff(project); // its folder may have stayed
    return project;
  }

  private handOverMaster(from: Chat, to: Chat): void {
    if (from.id === to.id) throw new Error('A chat cannot hand over to itself.');
    if (!this.canChatsTalk(from.accountId, to.accountId) || !this.canAccountsMove(from.accountId, to.accountId)) {
      const company = this.policy.crossing(from.accountId, to.accountId) ?? this.policy.moving(from.accountId, to.accountId);
      throw new Error(company ? `Refused: ${company}.` : 'Cannot hand over across separate accounts.');
    }
    // The heir works where the master works: in the same task, or shared for a shared master.
    if (to.projectId !== from.projectId || to.taskId !== from.taskId) {
      throw new Error(`"${to.name}" is not in the same place as "${from.name}": hand over to a chat ${from.taskId ? 'in the same branch' : 'that is shared too'}.`);
    }
    if (this.onlyAnswers(to)) throw new Error(noManager(to));
    if (to.state === 'stopped' || to.state === 'crashed') throw new Error(`"${to.name}" is ${to.state}: hand over to a chat that runs.`);
    if (this.manages(from, to)) {
      // At any level below: it takes the old master's place, and the chats between the two come under it with the others.
      to.parentId = this.visiblePeer(to.accountId, from.parentId)?.id ?? null;
      this.saveChat(to);
    }
    const team: Chat[] = [];
    for (const child of this.chats.values()) {
      if (child.parentId === from.id && child.id !== to.id && !child.found && this.visiblePeer(to.accountId, child)) {
        this.runtime(from.id).led.add(child.id);
        child.parentId = to.id;
        this.saveChat(child);
        team.push(child);
      }
    }
    // Open questions move too: messages from other chats still waiting in the old master's queue,
    // questions it read during its turn and has not answered, and the notes it has not read.
    const fr = this.runtime(from.id);
    // What the heir itself asked or told the old master, which has not read it, is no order to the heir: it reads that this is
    // its own job now.
    const yours = `The user handed the master role of "${from.name}" to you: `;
    for (const d of fr.queue.filter((x) => x.from === to.id && !x.answerTo)) {
      if (d.waiter) this.failAsk(d.waiter, `${yours}this question is yours now.`);
      else if (this.store.getMessage(d.messageId ?? '')?.kind === 'tell') this.undelivered(from, d.messageId, `${yours}what you told it is yours now.`);
      else continue;
      fr.queue = fr.queue.filter((x) => x !== d);
    }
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
      for (const q of heirs) this.failAsk(q, `${yours}this question is yours now.`);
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
        fr.toldBy.delete(d.messageId); // the heir replies to it
        fr.toldJobs.delete(d.messageId);
      }
      this.atLimit.givenAgain([d.messageId]);
      this.deliver(to, { ...d, restored: false }); // work for the heir now, also what waited through a restart
    }
    for (const q of questions) {
      const m = this.store.getMessage(q.messageId);
      const asker = this.chats.get(q.from);
      if (!m || !asker) continue;
      if (asker.id === to.id) {
        this.failAsk(q, `${yours}this question is yours now.`);
        continue;
      }
      q.to = to.id;
      q.question = false;
      q.resumes = [];
      this.updateWaiting(q.from);
      this.saveMessage({ ...m, to: to.id });
      this.deliver(to, { text: this.letter(asker, m.text, m.summary, m.readOutside ?? null), from: asker.id, waiter: q, messageId: m.id });
    }
    // Of its notes on its own asks, those on an ask that moves are replaced by the list below, and the others stay with it.
    for (const a of own.filter((x) => moves(x) || toHeir(x))) this.dropNotes({ id: a.messageId, from: from.id });
    // What the old master's CLI has already, or gets as the result of a running call, is read there: nothing takes it back.
    const there = new Set([...(fr.given ?? []), ...fr.sentNow.map((d) => d.messageId), ...(fr.inTurn ? fr.opened.map((a) => a.answer) : [])]);
    for (const n of this.store.messagesTo(from.id, 'note', 'queued')) {
      if (own.some((a) => a.messageId === n.replyTo) || there.has(n.id)) continue;
      // A note about a message to the heir itself: it already got that message, unless the note says that it did not.
      const about = n.replyTo ? this.store.getMessage(n.replyTo) : undefined;
      if (about?.to === to.id && !(about.kind === 'tell' && about.status === 'failed')) {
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

    const where = (c: Chat, about: Id[]): MessagePart => {
      const task = this.tasks.get(c.taskId ?? '');
      return { about: [...about, ...(task ? this.aboutTask(to, task) : [])], text: c.taskId ? `, task ${task?.name ?? c.taskId}` : ', shared' };
    };
    const quote = (t: string, max = 200) => JSON.stringify(t.length > max ? `${cutTo(t, max)}…` : t);
    // What it quotes below keeps its mark, also when the user has given the old master a new order since.
    const marked: (MessagePart & { by: OutsideText })[] = [];
    const quoted = (about: Id[], m: Message | undefined) => void (m?.readOutside && marked.push({ about, text: '', by: m.readOutside }));
    const line = (c: Chat, also: Id[] = []): MessagePart[] => {
      const about = [c.id, ...also];
      const rawLast = this.store.lastMessageTo(c.id, ['ask', 'tell', 'user']);
      const last = rawLast && (rawLast.from === 'user' || rawLast.from === 'app' || !!this.visiblePeer(to.accountId, rawLast.from)) ? rawLast : undefined;
      const lastOf = [...about, ...(last && this.chats.has(last.from) ? [last.from] : [])];
      quoted(lastOf, last);
      return [
        { about, text: `\n- "${c.name}" (${this.accountOf(c).name}` },
        where(c, about),
        { about, text: `${c.isCoder ? ', writes the code' : ''}, ${c.state})` },
        last ? { about: lastOf, text: `; last asked: ${quote(last.text)}` } : { about, text: '; not asked anything yet' },
        ...(openAsks.get(c.id) ?? []).map((rec) => {
          const m = this.store.getMessage(rec.messageId);
          quoted([...about, from.id], m);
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
    const itsJob = sinceTeam.length ? sinceTeam : asked.slice(-3);
    for (const m of itsJob) quoted([from.id], m);
    const job = itsJob.map((m) => `- ${quote(m.text, 1000)}`);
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
        ...(merges.length ? [{ about: old, text: `\nYou wait now for what it waited for: ${merges.map((n) => `"${plainName(n.what)}"`).join(', ')}. The user sees that, and the app starts your next turn when it is merged.` }] : []),
        ...(job.length ? [{ about: old, text: `\nThe user asked "${from.name}":\n${job.join('\n')}` }] : []),
        ...(report ? [{ about: old, text: `\nIts last report${from.readOutside ? ` (${FROM_OUTSIDE})` : ''}: ${quote(report, 1000)}` }] : []),
        { about: old, text: `\nTexts cut with … are whole in "${from.name}"'s chat. Continue the job from here.` },
      ];
      const said = this.visibleParts(to.accountId, parts);
      const seen = !!this.visiblePeer(to.accountId, from.id);
      this.newMessage({ from: 'app', to: to.id, kind: 'note', status: 'queued', text: said.map((p) => p.text).join(''), parts: said, readOutside: (seen && from.readOutside) || (this.visibleParts(to.accountId, marked) as typeof marked)[0]?.by, heardOutside: (seen && from.heardOutside) || undefined });
    }
    // A chat in a turn reads its note at once, like a message from the user; else with its next turn.
    const note = (c: Chat, all: MessagePart[]): boolean => {
      const r = this.runtime(c.id);
      const parts = this.visibleParts(c.accountId, all);
      const text = parts.map((p) => p.text).join('').trim();
      const m = this.newMessage({ from: 'app', to: c.id, kind: 'note', status: 'queued', text, parts });
      if (!this.takesMore(c.id, r) || !r.proc) return false;
      const now = `[Note from the app] ${text}`;
      this.transcript(c.id, { type: 'user_text', text: now, from: 'app', messageId: m.id });
      const d: Delivery = { text: now, from: to.id, waiter: null, messageId: m.id };
      r.sentNow.push(d);
      r.proc.sendNow(forCli(d));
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
    this.policy.setting(chat, cmd);
    const r = this.runtime(chat.id);
    const before = [chat.model, chat.effort, chat.permissionMode].join();
    const full = cmd.type === 'set_model' ? this.atLimit.fullModel(chat) : null;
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
      if (done === 'restart') this.stricter.owed(chat, r.proc?.runsIn ?? chat.permissionMode);
      this.setMode(chat, cmd.mode);
    }
    if (r.proc && done !== 'restart') this.policy.took(chat, cmd.type === 'set_model' ? { model: cmd.model } : cmd.type === 'set_permission_mode' ? { mode: cmd.mode } : {});
    this.saveChat(chat);

    // Switching off a full model on the same account clears the model limit; with `resume`, also continues waiting/cut work.
    if (full && cmd.type === 'set_model' && this.atLimit.otherModel(chat, r, full, !!cmd.resume)) {
      if (done === 'restart' && r.proc && !r.inTurn) this.restartProcess(chat, r);
      else if (r.queue.some((d) => !d.restored)) this.run(chat);
      return;
    }

    // In plan mode the card may have said it already, and the CLI would go back to a looser one.
    if (done === 'restart' && (before !== [chat.model, chat.effort, chat.permissionMode].join() || this.stricter.looser(chat))) {
      r.restart = true;
      const looser = this.stricter.looser(chat);
      const until = looser ? ` Until then it still runs in ${permissionLabel(looser)}, also what you type on its screen; what you send it here waits.` : '';
      if (!this.restartIfFree(chat, r)) this.transcript(chat.id, { type: 'note', text: `The new ${{ set_model: 'model', set_effort: 'effort', set_permission_mode: 'permission mode' }[cmd.type]} counts from its next turn: ${acc?.provider === 'grok' ? 'Grok' : 'Claude'} takes it when the app continues the session.${until}` });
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
    if ('chatId' in cmd && cmd.chatId) this.sleep.used(cmd.chatId);
    switch (cmd.type) {
      case 'hello':
        return null;
      case 'open_screen':
        if (!from) throw new Error('Only a window can open a screen.');
        this.screens.open(this.chat(cmd.chatId).id, from);
        return null;
      case 'get_live':
        for (const e of this.liveNow(this.chat(cmd.chatId).id)) from?.send(e);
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
        if (cmd.provider === 'local' || cmd.provider === 'grok' || cmd.provider === 'codex') return null;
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
      case 'set_night_mode':
        // As with trust_project: `flockwork` comes without a window, and a chat has its tools only.
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.setNight(cmd.on === true);
        return null;
      case 'set_unheard':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.unheard.set(cmd);
        this.branches.turn();
        return null;
      case 'unheard_open':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.unheard.opened(this.task(cmd.taskId));
        return null;
      case 'unheard_known':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.unheard.know(this.task(cmd.taskId), [cmd.finding].flat().map(String), cmd.on === true);
        return null;
      case 'branch_look_known':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.branches.know(String(cmd.look), [cmd.finding].flat().map(String), cmd.on === true);
        return null;
      case 'set_watches':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.watching.set(cmd.on === true, this.chats.values());
        return null;
      case 'watched_known':
        if (!from) throw new Error('Only the user can do that, in the window.');
        this.watching.knows(this.chat(cmd.chatId).id, String(cmd.finding));
        return null;
      case 'set_open_with':
        this.opener?.choose(cmd.kind, String(cmd.program));
        if (this.opener) this.emit({ type: 'open_with', openWith: this.opener.offered() });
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
        this.projects.set(project.id, this.sized(project));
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
      case 'trust_project': {
        // `flockwork`, the only other one that gives commands, comes without a window, and a chat has its tools only.
        if (!from) throw new Error('Only the user can say that, in the window.');
        const project = this.ownProject(cmd.projectId);
        if (cmd.on === true && this.sized(project).tooWide) throw new Error(`"${project.name}" holds your home folder, so it cannot be trusted as a whole. Answer each chat in its terminal.`);
        this.setTrust(project, cmd.on === true);
        return null;
      }
      case 'arrange_map': {
        const project = this.project(cmd.projectId);
        const names = Object.fromEntries(Object.entries(cmd.names ?? {}).map(([id, name]) => [id, this.groupName(name)]));
        this.saveMap(project, arrange(project, this.onMap(project), { ...cmd, names }, this.mapIds(project)));
        const { free } = cmd;
        if (!free?.first) this.belongs.byHand([cmd.places, cmd.tasks, free?.cards, free?.none].flatMap((x) => Object.keys(x ?? {})).concat(Object.values(free?.order ?? {}).flatMap((keys) => keys ?? [])));
        return null;
      }
      case 'can_sort':
        return this.sorting.state(this.project(cmd.projectId));
      case 'sort_chats':
        // `flockwork`, the only other one that gives commands, comes without a window.
        if (!from) throw new Error('Only the user can ask for that, in the window.');
        if (this.policy.on) for (const account of this.accounts.values()) if (account.provider === 'claude') await this.policy.askAgain(account);
        return this.sorting.ask(this.project(cmd.projectId));
      case 'make_group': {
        const project = this.ownProject(cmd.projectId);
        const group = makeGroup(project, randomUUID(), this.groupName(cmd.name), cmd.place);
        this.saveMap(project);
        return group;
      }
      case 'rename_group': {
        const project = this.project(cmd.projectId);
        renameGroup(project, cmd.groupId, this.groupName(cmd.name));
        this.saveMap(project);
        return null;
      }
      case 'remove_group': {
        const project = this.project(cmd.projectId);
        this.saveMap(project, removeGroup(project, this.onMap(project), cmd.groupId));
        return null;
      }
      case 'tidy_map': {
        const project = this.project(cmd.projectId);
        tidy(project, cmd.free === true);
        this.saveMap(project);
        return null;
      }
      case 'list_repos': {
        const repos = await findRepos({
          home: this.home,
          worktrees: this.worktreesDir,
          chats: [...this.accounts.values()].map((a) => async () => (await this.adapters[a.provider]?.listExisting(a)) ?? []),
          projects: [...this.projects.values(), ...this.removedProjects.values()].filter((p) => !p.found || p.removedAt),
        });
        return repos.filter((r) => this.onlyBelow?.has(r.path) ?? true);
      }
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
        if (this.starting.has(task.id)) throw new Error(`Branch "${task.name}" is already starting.`);
        if (task.status !== 'suggested') throw new Error(`Branch "${task.name}" is not a suggestion waiting to start.`);
        // Marked before anything waits: a second Start, or a Dismiss, is refused while it starts.
        this.starting.add(task.id);
        try {
          // A failure leaves it suggested, with nothing made.
          const { night: _not, ...his } = task; // the user started it after all
          const own = this.store.setting(OWN_REASON + task.id) || withoutWait(task.reason);
          const started = await this.startTask({ ...his, reason: own, log: [...task.log] });
          const by = started.suggestedBy ? this.chats.get(started.suggestedBy) : undefined;
          if (by && !this.onlyAnswers(by)) {
            // The user's Start is the go-ahead: the chat that suggested it gets a turn now to staff it.
            const text =
              `The user started the task you suggested, "${started.name}" (task id ${started.id}, branch ${started.branch}). ` +
              'Open chats in it with open_chat and this taskId; set coder: true for the one chat that writes its code.';
            this.wake(by, [{ about: [], text }]);
          }
          return { ...started };
        } finally {
          this.starting.delete(task.id);
        }
      }
      case 'dismiss_task': {
        const task = this.task(cmd.taskId);
        if (this.starting.has(task.id)) throw new Error(`Branch "${task.name}" is starting; it cannot be dismissed now.`);
        if (task.status !== 'suggested') throw new Error(`Only a suggested branch can be dismissed; "${task.name}" is ${task.status}.`);
        this.leavesMap(task, 'dismissed');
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
      case 'keep_one':
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.finishTask(this.both.other(this.task(cmd.taskId)), cmd, this.task(cmd.taskId));
      case 'get_merge':
        this.both.glance(cmd.taskId);
        return this.lookAtMerge(this.task(cmd.taskId));
      case 'get_merge_changes':
        return mergeChanges(this.branchOf(this.task(cmd.taskId)), cmd.at);
      case 'get_merge_diff':
        return mergeDiff(this.branchOf(this.task(cmd.taskId)), cmd.at, cmd.path);
      case 'open_in':
        return this.openIn(cmd);
      case 'get_link':
        return this.linkOf(this.task(cmd.taskId));
      case 'look_at_jobs':
        return this.agentJobs.came();
      case 'get_pull':
        return this.lookAtPull(this.task(cmd.taskId));
      case 'open_pull':
        // `flockwork` comes without a window, and a chat has its tools only.
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.openPull(this.task(cmd.taskId), cmd.plan, cmd.title, cmd.text);
      case 'give_pull':
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.givePull(this.task(cmd.taskId), cmd);
      case 'get_mix':
      case 'switch_mix':
      case 'update_mix':
      case 'put_back_mix':
      case 'merge_mix':
      case 'set_mix_command':
      case 'start_mix':
      case 'stop_mix':
      case 'get_mix_output':
      case 'remove_mix':
        // `flockwork` comes without a window, and a chat has its tools only.
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.mixes.does(this.ownProject(cmd.projectId), cmd);
      case 'get_meanwhile':
        return this.lookMeanwhile(this.task(cmd.taskId));
      case 'tell_meanwhile':
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.tellMeanwhile(this.task(cmd.taskId), cmd);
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
        if (typeof cmd.taskId === 'string' && !cmd.taskId.trim()) throw new Error('The branch id is empty: name a branch, or none for a shared chat.');
        const project = this.ownProject(cmd.projectId);
        const account = this.accounts.get(cmd.accountId);
        if (!account) throw new Error(`No account ${cmd.accountId}`);
        if (this.policy.on) await this.policy.askAgain(account);
        this.assertAllowed(project.id, cmd.taskId, account);
        this.assertRunnable(account);
        const badName = nameProblem(cmd.name.trim());
        if (badName) throw new Error(badName);
        const task = cmd.taskId ? this.tasks.get(cmd.taskId) : null;
        if (cmd.taskId && (!task || task.projectId !== project.id)) throw new Error(`No branch ${cmd.taskId} in this project`);
        if (task && task.status !== 'open') throw new Error(`Branch "${task.name}" is ${task.status === 'suggested' ? 'not started yet' : task.status}: open chats in an open branch.`);
        const closed = task && this.taskClosed(task);
        if (closed) throw new Error(closed);
        const parent = cmd.parentId ? this.chat(cmd.parentId) : null; // throws when it is not in the app
        if (parent && this.onlyAnswers(parent)) throw new Error(noManager(parent));
        if (parent?.found) throw new Error(`"${parent.name}" is only shown from where it is open: no chat goes under it.`);
        const refused = cmd.firstMessage && commandRefusal(cmd.firstMessage);
        if (refused) throw new Error(refused);
        if (cmd.coder) {
          if (!task) throw new Error('Only a chat in a branch can answer for the code.');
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
        const rules = this.rulesFor(project.id, cmd.taskId);
        const { model, effort } = this.resolveModelAndEffort(account, rules, wantedModel, wantedEffort, false);
        this.policy.choice(rules.policy, account, { mode: cmd.permissionMode, ...(account.models.length ? { model } : {}) });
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
        if (!account.models.length) this.runtime(chat.id).pendingStart = { model: wantedModel, effort: wantedEffort, fromTool: false };
        // A first message that is refused opens no chat: the one who asked still has the text, and a retry makes no second chat.
        try {
          if (cmd.firstMessage) await this.userSend(chat, cmd.firstMessage);
          else this.ensureProcess(chat);
        } catch (err) {
          if (this.chats.has(chat.id)) await this.removeChat(chat);
          throw err;
        }
        return chat;
      }
      case 'send': {
        const chat = this.chat(cmd.chatId);
        // Words of a report that he sends on are still those of a chat.
        const quoted = this.unheard.quoted(cmd.text) ?? this.branches.quoted(cmd.text);
        await this.userSend(chat, quoted ? quoteMarkers(cmd.text) : cmd.text, cmd.images, quoted?.outside);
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
        if (!r.permissionRequests.has(cmd.requestId)) throw new Error('That request is not open any more.');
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
      case 'go_both':
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.both.go(cmd.chatId, cmd.requestId, cmd.here, cmd.there).then((made) => {
          this.mixes.glance(made.projectId); // the first one can be on in Switches
          return made;
        });
      case 'restart_chat': {
        const chat = this.chat(cmd.chatId);
        const r = this.runtime(chat.id);
        const why = await this.atLimit.moveSettled(chat);
        if (why) throw new Error(why);
        if (r.proc || r.starting) throw new Error(`"${chat.name}" is running.`);
        // The same guards as a message from the user: it would start the CLI just the same.
        if (await this.stillOpenElsewhere(chat)) throw new Error(`"${chat.name}" is open elsewhere: read only until it is closed there.`);
        const done = this.doneText(chat);
        if (done) throw new Error(done);
        const asks = this.assertMayWork(chat);
        if (asks) await asks;
        this.assertRunnable(this.accountOf(chat));
        if (!existsSync(chat.cwd)) throw new Error(`"${chat.name}" cannot start: its folder ${chat.cwd} is gone.`);
        // The user starts it on purpose: what other chats sent it meanwhile is its first turn, all of it in the order it was
        // sent. The user's own words that waited go in with it and start nothing by themselves.
        if (r.queue.some((d) => d.restored && d.from !== 'user')) {
          const last = r.queue.findLast((d) => !d.shell);
          if (last) last.restored = false;
          this.atLimit.givenAgain(r.queue.map((d) => d.messageId));
          this.atLimit.freshTry(chat.id); // at its limit it tries again, as when the user writes
          this.atLimit.clearLimit(chat, r);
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
        this.codex.assertOn(cmd.provider);
        this.grok.assertOn(cmd.provider);
        this.policy.accountName(cmd.name, null, cmd.provider);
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
        this.grok.assertOn(this.removedAccounts.get(cmd.accountId)?.provider);
        this.codex.assertOn(this.removedAccounts.get(cmd.accountId)?.provider);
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
        const { ends } = chat.words ?? {};
        // He has seen what the chat wants: a question at the end of the same message does not come up behind it. One from before does.
        const seen = !!ends && (ends.id === cmd.needId || !!chat.needs?.some((n) => n.id === cmd.needId && n.at <= ends.at));
        chat.needs = chat.needs?.filter((n) => n.id !== cmd.needId);
        if (seen) chat.words = { ...chat.words!, ends: undefined };
        else if (ends?.before?.id === cmd.needId) chat.words = { ...chat.words!, ends: { ...ends, before: undefined } };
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
        chat.lookedAt = [this.iso(), chat.words?.answeredAt ?? ''].sort().at(-1)!; // a session file can be ahead of this clock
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
        this.policy.accountName(name, account.name, account.provider);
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
        return allUnpacked(this.store.transcriptAfter(cmd.chatId, cmd.afterSeq));
      case 'get_transcript_part': {
        const part = await readPart(this.store, this.chat(cmd.chatId), cmd.of);
        await allUnpacked([...part.events, ...part.lead]);
        return part;
      }
      case 'get_trail':
        return this.trailOf(cmd.of, cmd);
      case 'get_day':
        return readDay(this.store, [...this.chats.values(), ...this.removed.values()], cmd, this.now());
      case 'write_record':
        return writeRecord(
          {
            store: this.store,
            now: () => this.now(),
            chats: [...this.chats.values(), ...this.removed.values()],
            tasks: [...this.tasks.values(), ...this.removedTasks.values()],
            projects: [...this.projects.values(), ...this.removedProjects.values()],
            accounts: [...this.accounts.values(), ...this.removedAccounts.values()],
            separate: (id) => this.isAccountSeparate(id),
            home: this.home,
            signal: this.quitting.signal,
          },
          cmd,
        );
      case 'search_chats':
        return this.search.search(cmd.text, from);
      case 'who_heard':
        if (!from) throw new Error('Only the user can do that, in the window.');
        return this.whoHeard.ask(cmd.of, cmd.whole === true, from);
      case 'tell_heard': {
        if (!from) throw new Error('Only the user can do that, in the window.');
        const told = this.correcting.then(() => this.tellHeard(cmd));
        this.correcting = told.catch(() => {});
        return told;
      }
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
          askOutside: typeof cmd.rules.askOutside === 'boolean' ? cmd.rules.askOutside : null,
          switches: cmd.rules.scope.level === 'task' ? null : cmd.rules.switches === undefined ? (prev?.switches ?? null) : cmd.rules.switches, // an older window does not know it
          handover,
        };
        if (rules.scope.level === 'project' && this.removedProjects.has(rules.scope.projectId)) this.project(rules.scope.projectId); // throws
        if (rules.scope.level === 'task' && this.removedTasks.has(rules.scope.taskId)) this.task(rules.scope.taskId); // throws
        const { scope } = rules;
        const taskId = scope.level === 'task' ? scope.taskId : null;
        this.policy.userRules(rules, prev, scope.level === 'project' ? scope.projectId : (this.tasks.get(taskId ?? '')?.projectId ?? ''), taskId);
        const effortFor = (c: Chat) => this.rulesFor(c.projectId, c.taskId).defaults.effort;
        const inScope = (c: Chat) => scope.level === 'app' || (scope.level === 'project' ? c.projectId === scope.projectId : c.taskId === scope.taskId);
        const before = [...this.chats.values()].filter(inScope).map((chat) => ({ chat, most: effortFor(chat) }));
        const on = new Map([...this.projects.values()].map((p) => [p, this.rulesFor(p.id, null).switches]));
        this.rules.set(key, rules);
        this.store.putRules(rules);
        this.emit({ type: 'rules', rules });
        for (const [p, was] of on) if (this.rulesFor(p.id, null).switches !== was) void this.mixes.turned(p).catch((err: unknown) => this.log(`turning Switches ${was ? 'off' : 'on'} failed: ${appError(err)}`));
        // What waits for the user only because of this rule goes out when it is off.
        for (const x of this.runtimes.values()) for (const [id, p] of [...x.pairs]) if (p.tool === OUTSIDE_WORK && !this.asksOutside(p.from, this.chats.get(p.to))) this.answerPair(x, id, true, false);
        for (const { chat, most: was } of before) {
          const most = effortFor(chat);
          if (most && !(was && isAbove(most, was))) this.lowerEffort(chat, most); // a higher default changes no open chat
          this.atLimit.moveIfHeld(chat);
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
        if (cmd.on && this.policy.broken) throw new Error(`Refused: ${this.policy.broken}.`);
        if (cmd.on && this.policy.noCrossing) throw new Error(`Refused: ${this.policy.noCrossing}.`);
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
    if (!task || task.status !== 'open') throw new Error(`Continue chats in an open branch.`);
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
      if (!task) throw new Error('Only a chat inside a branch can answer for the code.');
      if (task.coderChatId) throw new Error(`Branch "${task.name}" already has an implementer.`);
    }
    const existing = listed.find((e) => e.accountId === account.id && e.sessionId === item.sessionId);
    if (!existing) throw new Error(`No chat ${item.sessionId} on ${account.name}`);

    const targetCwd = (stays ? null : task?.worktreePath) ?? existing.cwd;
    if (!existsSync(targetCwd)) throw new Error(`Folder no longer exists: ${targetCwd}`);
    this.assertNoMix(targetCwd);
    // A chat of a folder with rules of its own does not leave them by going on in another project.
    const was = this.removedChat(account.id, item.sessionId) ?? this.foundChat(account.id, item.sessionId);
    const places = [existing.cwd, targetCwd, ...this.cameFrom({ id: was?.id ?? '', sessionId: existing.sessionId })];
    this.assertAllowed(project.id, taskId, account, ...places);

    const transcript = (await adapter.readTranscript?.(account, existing.sessionId, existing.cwd).catch(() => null)) ?? null;
    const runsOn = await adapter.ranOn?.([...this.accounts.values()], account, existing.sessionId, existing.cwd).catch(() => null);
    const known = this.removedChat(account.id, item.sessionId) ?? this.foundChat(account.id, item.sessionId);
    if (known && !runsOn) this.assertNoWallToFolder(known, known.name); // what the file says for certain is newer
    if (runsOn !== undefined) this.assertNoWallToFolder({ accountId: account.id, found: 'claude_app', runsOn }, known?.name ?? existing.name ?? existing.title);
    const id = known ? undefined : await this.store.linesAhead(pastLines(transcript));
    this.project(project.id); // throws when it was removed during the wait
    if (taskId) this.openTaskForImport(taskId);
    const freshAccount = this.accounts.get(account.id);
    if (!freshAccount) throw new Error(`No account ${account.id}`);
    this.assertAllowed(project.id, taskId, freshAccount, ...places);
    this.assertRunnable(freshAccount);
    // Again after the wait: a second import of the same session may have made its chat meanwhile.
    const taken = this.importHolder(account.id, item.sessionId);
    if (taken) throw new Error(`That chat is already in the app: "${taken.name}".`);
    if (item.coder && task?.coderChatId) throw new Error(`Branch "${task.name}" already has an implementer.`);

    const target = prepareImportTarget(account, existing, stays ? null : task, !!item.forkOpen, this.home);
    const { policy } = this.rulesFor(project.id, taskId, ...places);
    const resolved = resolveImportedModel(account, existing.model ?? transcript?.model ?? null);
    const noModel = account.models.length ? policyModel(policy, account, resolved.model) : null;
    if (noModel) Object.assign(resolved, { model: allowedModel(policy, account, resolved.model), effort: null });
    if (noModel) resolved.note = `It continues on ${resolved.model}: ${noModel}.`;

    let created: Chat | null = null;
    let restoredBack: { chat: Chat; prev: Chat } | null = null;
    let coderChanged = false;
    try {
      const back = this.removedChat(account.id, item.sessionId) ?? this.foundChat(account.id, item.sessionId);
      const rawName = item.name?.trim() || back?.name || existing.name || `Chat ${short(existing.sessionId)}`;
      const name = this.freeName(project.id, rawName, back);

      const historyPath = target.needsBrief ? this.historyFileOf(account, existing.sessionId, existing.cwd) : null;

      if (back) {
        const lastAt = transcript?.entries.length ? (this.store.lastTranscriptEvents(back.id, 1)[0]?.at ?? null) : null;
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

        const prev = { ...back, card: { ...back.card }, tasks: back.tasks };
        // One that goes on where it showed stays under the chat that started it.
        const parentId = stays && this.chats.has(back.parentId ?? '') ? back.parentId : null;
        const chat = this.bringBack(back, { name, projectId: project.id, taskId, parentId, cwd: target.cwd, openElsewhere: target.openElsewhere }, task ? this.cameInto(task, existing.cwd) : undefined);
        restoredBack = { chat, prev };
        this.freeTeams([chat]); // a script of a local model can have started it
        if (item.name?.trim()) this.store.putSetting(TITLED + chat.id, name);
        this.keepFrom(chat, places);
        if (runsOn !== undefined) this.store.putSetting(RAN_OUTSIDE + chat.id, `${this.iso()} ${runsOn ?? ''}`);
        if (target.isCopy) {
          chat.sessionId = null;
          chat.importedFrom = { accountId: account.id, sessionId: existing.sessionId };
        }
        chat.card = card;
        if (prev.found) Object.assign(chat, { model: resolved.model, effort: resolved.effort });
        chat.permissionMode = allowedMode(policy, account.provider, chat.permissionMode);
        if (willCode && task) {
          chat.isCoder = true;
          task.coderChatId = chat.id;
          coderChanged = true;
          this.saveTask(task);
        }
        this.saveChat(chat);
        this.store.atomic(() => {
          for (const e of fresh) this.transcriptAt(chat.id, e.at, e.item);
          this.tally.read(chat, fresh, !!transcript?.truncated && fresh.length === transcript.entries.length, runsOn === undefined ? account.id : runsOn);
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
        if (chat.sessionId) void this.pastMessages(chat);
        this.tidyFound();
        return chat;
      }

      const isCoder = !!(item.coder && task && !task.coderChatId);
      // The user's rule: no extra permission prompts. ExistingChat does not carry the session's mode, so 'auto', which a local model has not.
      const permissionMode = allowedMode(policy, account.provider, account.provider !== 'local' ? 'auto' : isCoder ? 'accept_edits' : 'manual');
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
              permissionMode,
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
        id,
        name,
        accountId: account.id,
        projectId: project.id,
        taskId,
        ...(task ? { tasks: [{ id: task.id, from: this.cameInto(task, existing.cwd) }] } : {}),
        parentId: null,
        isCoder,
        model: resolved.model,
        effort: resolved.effort,
        permissionMode,
        cwd: target.cwd,
        sessionId: target.sessionId,
        card,
        openReason: null,
        openElsewhere: target.openElsewhere,
      });
      created = chat;
      if (item.name?.trim()) this.store.putSetting(TITLED + chat.id, name); // the user typed it
      this.keepFrom(chat, places);
      if (runsOn !== undefined) this.store.putSetting(RAN_OUTSIDE + chat.id, `${this.iso()} ${runsOn ?? ''}`);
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
        this.keepLines(chat, existing.sessionId, transcript, id, runsOn);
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
        this.atLimit.forget(created.id);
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
