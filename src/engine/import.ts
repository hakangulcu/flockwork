// Helpers for listing and importing outside chats: fast per-folder project/worktree/branch matching,
// default card generation from title + branch + recent user prompts, and the fork plug-in seam.

import { existsSync, promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Account, Chat, ChatCard, Effort, ExistingChat, Id, Project, Provider, Task, TranscriptEvent } from '../shared/protocol.js';
import { cutTo } from '../shared/text.js';
import { claudeConfigRoot, prepareFork } from './adapters/claude-common.js';
import { nearest } from './adapters/common.js';
import type { ImportedTranscript } from './adapters/types.js';
import { buildHandoverBrief } from './handover.js';
import { onlyBegins, plainName, wordsOf } from './letters.js';
import { gitPlace, inTempFolder, type GitPlace } from './repos.js';
import type { ForkHandoff } from './store.js';

const CARD_TOPIC_CHARS = 90;
const CARD_KNOWS_MAX = 360;

const inside = (child: string, parent: string): boolean =>
  parent === path.sep ? child.startsWith(path.sep) : child === parent || child.startsWith(parent + path.sep);

const NAME_MAX = 60;
const BRIEF_CHARS = 48; // a longer title is the start of a brief, not a name

// Cut at a word, with a sign that it is cut.
const cut = (title: string, max = BRIEF_CHARS): string => (title.length > max ? `${cutTo(title, max).replace(/\s+\S*$/, '')}…` : title);

// What the app calls a chat when the user types no name. Antigravity names a chat after its first message, which is often a
// long brief: the branch or the folder it works in says more then. The name of a temporary folder says nothing: there it is
// the first line of that message.
export function defaultChatName(e: ExistingChat, provider: Provider | undefined, project: Pick<Project, 'repoPath' | 'baseBranch'> | undefined, home: string): string {
  const temp = provider === 'gemini' && inTempFolder(e.cwd, home);
  const words = provider === 'gemini' ? wordsOf(e.title) : e.title; // a Claude chat's title is made of the words already
  const title = plainName(words);
  if (provider === 'gemini' && title.length > BRIEF_CHARS) {
    const branch = e.branch?.split('/').at(-1);
    if (branch && ![project?.baseBranch, 'main', 'master'].includes(e.branch!)) return branch.slice(0, NAME_MAX);
    const folder = path.basename(e.worktreePath ?? e.cwd);
    if (!temp && folder && folder !== path.basename(project?.repoPath ?? '')) return folder.slice(0, NAME_MAX);
    if (!temp) return cut(title);
  }
  const line = temp ? plainName(words.split('\n')[0]!) : '';
  if (line) return cut(line);
  return cut(title, NAME_MAX) || `Chat ${e.sessionId.slice(0, 8)}`;
}

// A second chat of a name says what it is about: "side: Is the tax added twice?". Null: there is no room for it, or no words.
export function withAbout(name: string, about: string): string | null {
  const room = NAME_MAX - name.length - 2;
  const words = cut(plainName(about), room);
  return room >= 15 && words && !words.startsWith(name) ? `${name}: ${words}` : null;
}

// Whether this name is what an earlier version of the app made of a first message: all of it, or of its first line, or its
// beginning, cut at the longest name or with a sign. A shorter beginning can be a name that the user typed.
export function fromFirstWords(name: string, first: string): boolean {
  const given = name.replace(/ \(\d+\)$/, '');
  const wasCut = given.length >= NAME_MAX - 1 || /(…|\.\.)$/.test(given);
  return [first, first.trim().replace(/^\/plan\s+/, '').split('\n')[0]!].some((text) => given === plainName(text) || (wasCut && onlyBegins(given, text)));
}

export interface AnnotateContext {
  providerOf(accountId: Id): Provider | undefined;
  projects: Project[];
  openTasks: Task[];
  home: string;
  inAppChat(accountId: Id, sessionId: string): string | null;
  removedProject(accountId: Id, sessionId: string): string | null;
  removedChat(accountId: Id, sessionId: string): string | null;
}

// Tags each existing chat with app ownership and git/project/task location.
// Caches folder lookups per unique cwd and reads git metadata straight from disk (no git subprocesses).
export async function annotateExistingChats(chats: ExistingChat[], ctx: AnnotateContext): Promise<ExistingChat[]> {
  const realOr = (p: string) => fs.realpath(p).catch(() => p);
  const [projects, tasks] = await Promise.all([
    Promise.all(ctx.projects.map(async (project) => ({ project, realRepo: await realOr(project.repoPath) }))),
    Promise.all(
      ctx.openTasks.map(async (task) => ({
        task,
        realWt: task.worktreePath ? await realOr(task.worktreePath) : null,
        realCodeWt: task.codeWorktreePath ? await realOr(task.codeWorktreePath) : null,
      })),
    ),
  ]);

  // Resolve each distinct cwd once in parallel.
  const folderCache = new Map<string, Promise<{ realCwd: string | null; place: GitPlace | null; tree: string | null }>>();
  const folderOf = (cwd: string) => {
    let pending = folderCache.get(cwd);
    if (!pending) {
      pending = (async () => {
        const [realCwd, place] = await Promise.all([fs.realpath(cwd).catch(() => null), gitPlace(cwd, ctx.home)]);
        // The git repository or worktree it is in, or was in when the folder is gone.
        let near = path.resolve(cwd);
        while (!realCwd && !(await fs.stat(near).catch(() => null))) near = path.dirname(near);
        return { realCwd, place, tree: (realCwd ? place : await gitPlace(near, ctx.home))?.worktreePath ?? null };
      })();
      folderCache.set(cwd, pending);
    }
    return pending;
  };
  for (const c of chats) folderOf(c.cwd);

  const annotated = await Promise.all(
    chats.map(async (e): Promise<ExistingChat> => {
      const { realCwd, place, tree } = await folderOf(e.cwd);
      // A repository below a project's folder is not the project's: a project without git can hold many.
      const mayHold = (p: { realRepo: string }) => !tree || inside(p.realRepo, tree);
      const matchingTask =
        tasks.find(
          (t) =>
            (realCwd && ((t.realWt && inside(realCwd, t.realWt)) || (t.realCodeWt && inside(realCwd, t.realCodeWt)))) ||
            (place && ((t.realWt && place.worktreePath === t.realWt) || (t.realCodeWt && place.worktreePath === t.realCodeWt))),
        )?.task ?? null;

      let projectId: Id | null = matchingTask?.projectId ?? null;
      if (!projectId && place) {
        projectId = projects.find((p) => p.realRepo === place.repoPath)?.project.id ?? null;
      }
      if (!projectId && realCwd) {
        projectId = projects.find((p) => mayHold(p) && inside(realCwd, p.realRepo))?.project.id ?? null;
      }
      if (!projectId) {
        projectId = projects.find((p) => mayHold(p) && inside(e.cwd, p.project.repoPath))?.project.id ?? null;
      }

      const placed = { ...e, projectId, worktreePath: place?.worktreePath ?? null, branch: place?.branch ?? null };
      return {
        ...placed,
        name: defaultChatName(placed, ctx.providerOf(e.accountId), ctx.projects.find((p) => p.id === projectId), ctx.home),
        inAppChat: ctx.inAppChat(e.accountId, e.sessionId),
        removedProject: ctx.removedProject(e.accountId, e.sessionId),
        removedChat: ctx.removedChat(e.accountId, e.sessionId),
        matchingTaskId: matchingTask?.id ?? null,
      };
    }),
  );

  return annotated.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

// Builds a useful card.knows from title + branch + last 2-3 user prompts so other chats know what this chat worked on.
export function defaultImportedCard(existing: ExistingChat, transcript: ImportedTranscript | null, customKnows?: string): ChatCard {
  const custom = customKnows?.trim();
  if (custom) return { knows: custom, sendMe: '', asksUserFirst: '' };

  const title = plainName(existing.title) || 'untitled';
  const head = existing.branch ? `An earlier chat: ${title} (branch ${existing.branch})` : `An earlier chat: ${title}`;
  const titleKey = title.toLowerCase();
  const seen = new Set<string>();
  const topics: string[] = [];
  for (let i = (transcript?.userPrompts.length ?? 0) - 1; i >= 0 && topics.length < 3; i--) {
    const clean = plainName(transcript!.userPrompts[i]!);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (key === titleKey || titleKey.startsWith(key.slice(0, 40)) || seen.has(key)) continue;
    seen.add(key);
    topics.unshift(clean.length <= CARD_TOPIC_CHARS ? clean : `${cutTo(clean, CARD_TOPIC_CHARS - 1).trimEnd()}…`);
  }
  const full = topics.length ? `${head}. Recent: ${topics.join('; ')}` : head;
  const knows = full.length <= CARD_KNOWS_MAX ? full : `${cutTo(full, CARD_KNOWS_MAX - 1).trimEnd()}…`;
  return { knows, sendMe: '', asksUserFirst: '' };
}

export interface ResolvedImportModel {
  model: string;
  effort: Effort | null;
  note: string | null;
}

function claudeFamily(id: string): string | null {
  const full = /^claude-([a-z]+)-/i.exec(id);
  if (full) return full[1]!.toLowerCase();
  const alias = /^(opus|sonnet|haiku)(?:[\s-]|$)/i.exec(id.trim());
  return alias ? alias[1]!.toLowerCase() : null;
}

// A model by the name that all of a provider's accounts and files have for it: a chat has it as the account's list does
// ("opus"), a Claude file in full ("claude-opus-5-5"). Null: the list does not say which version it is.
export function modelKey(account: Account, model: string): string | null {
  if (account.provider !== 'claude') return `${account.provider} ${model}`;
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(model) ?? [];
  if (family) return `claude ${family.toLowerCase()} ${major}${minor ? `.${minor}` : ''}`;
  const label = account.models.find((m) => m.id === model)?.label ?? '';
  const [, name, version] = /([a-z]+) (\d+(?:\.\d+)?)/i.exec(label) ?? [];
  return name ? `claude ${name.toLowerCase()} ${version}` : null;
}

// The context window of a model: what a chat of the app reported last (known, by modelKey), else what the account's list
// has. Null: not known, also when the list has it in two sizes.
export function contextWindowOf(account: Account, model: string, known: Readonly<Record<string, number>>): number | null {
  const key = modelKey(account, model);
  if (key && known[key]) return known[key];
  const exact = account.models.find((m) => m.id === model);
  if (exact || !key) return exact?.contextWindow ?? null;
  const sizes = new Set(account.models.flatMap((m) => (m.contextWindow && modelKey(account, m.id) === key ? [m.contextWindow] : [])));
  return sizes.size === 1 ? [...sizes][0]! : null;
}

// Resolves a session's recorded model into one this account actually offers (splitting Gemini's "<base>-<level>"
// into model + effort, and falling back to the account's default with a note when unknown or unoffered).
export function resolveImportedModel(account: Account, rawModel: string | null): ResolvedImportModel {
  const fallback = account.models[0]?.id ?? 'default';
  if (!rawModel?.trim()) {
    return {
      model: fallback,
      effort: null,
      note: `The CLI does not say which model this chat used, so it continues on ${fallback}.`,
    };
  }
  const trimmed = rawModel.trim();
  let candidate = trimmed;
  let effort: Effort | null = null;
  if (account.provider === 'gemini') {
    const split = /^(.*)-(low|medium|high|xhigh)$/.exec(trimmed);
    if (split && !account.models.some((m) => m.id === trimmed)) {
      candidate = split[1]!;
      effort = split[2] as Effort;
    }
  }
  if (!account.models.length) return { model: candidate, effort, note: null };

  const exact = account.models.find((m) => m.id === candidate);
  if (exact) {
    const eff =
      effort && exact.efforts.length
        ? exact.efforts.includes(effort)
          ? effort
          : (nearest(effort, exact.efforts) ?? exact.efforts[0]!)
        : null;
    return { model: exact.id, effort: eff, note: null };
  }
  if (account.provider === 'claude') {
    const lower = candidate.toLowerCase();
    const byLabel = account.models.find((m) => m.label.toLowerCase() === lower);
    const key = modelKey(account, candidate);
    const sameVersion = key ? account.models.find((m) => modelKey(account, m.id) === key) : undefined;
    const fam = claudeFamily(candidate);
    const byFamily = fam ? account.models.find((m) => m.id.toLowerCase().includes(fam) || m.label.toLowerCase().includes(fam)) : undefined;
    const matched = byLabel ?? sameVersion ?? byFamily;
    if (matched) {
      const has = modelKey(account, matched.id);
      const other = matched !== byLabel && key && has && has !== key;
      return { model: matched.id, effort: null, note: other ? `${account.name} does not offer model ${trimmed}, so it continues on ${matched.label}.` : null };
    }
  }
  return {
    model: fallback,
    effort: null,
    note: `${account.name} does not offer model ${trimmed}, so it continues on ${fallback}.`,
  };
}

export interface ImportTarget {
  cwd: string;
  openElsewhere: boolean;
  sessionId: string | null;
  fork: ForkHandoff | null;
  needsBrief: boolean;
  isCopy: boolean;
  note: string | null;
}

function realOrResolve(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// Decides how an outside chat lands in its destination:
// - Shared (no task) and not copying an openElsewhere Claude chat: resumes directly in existing.cwd.
// - Task with a different worktree: Claude forks into the worktree via prepareFork (brief fallback if copy fails);
//   Gemini starts fresh in the worktree with a brief.
// - Claude openElsewhere with forkOpen=true: forks into a writable session via prepareFork (brief fallback if copy fails).
// Never modifies or deletes the outside session.
export function prepareImportTarget(
  account: Account,
  existing: ExistingChat,
  task: Task | null,
  forkOpen: boolean,
  home: string,
): ImportTarget {
  const targetCwd = task?.worktreePath ?? existing.cwd;
  const sameFolder = realOrResolve(existing.cwd) === realOrResolve(targetCwd);
  const needsRelocate = !!task?.worktreePath && !sameFolder;
  const wantsForkOpen = account.provider === 'claude' && existing.openElsewhere && forkOpen;
  const goneSuffix = needsRelocate && !existsSync(existing.cwd) ? ' (its old folder no longer exists)' : '';

  if (!needsRelocate && !wantsForkOpen) {
    return {
      cwd: targetCwd,
      openElsewhere: existing.openElsewhere,
      sessionId: existing.sessionId,
      fork: null,
      needsBrief: false,
      isCopy: false,
      note: null,
    };
  }

  if (account.provider === 'claude') {
    const configRoot = claudeConfigRoot(account, home);
    const prepared = prepareFork({
      srcConfigRoot: configRoot,
      dstConfigRoot: configRoot,
      sessionId: existing.sessionId,
      srcCwd: existing.cwd,
      dstCwd: realOrResolve(targetCwd),
    });
    if (prepared) {
      return {
        cwd: targetCwd,
        openElsewhere: false,
        sessionId: null,
        fork: {
          sourceAccountId: account.id,
          sourceSessionId: prepared.sessionId,
          sourcePath: prepared.sourcePath,
          stagedPath: prepared.stagedPath,
        },
        needsBrief: false,
        isCopy: true,
        note: needsRelocate
          ? `Copied session into ${task!.name}'s worktree${goneSuffix}.`
          : 'Copied from the session open elsewhere so you can write here.',
      };
    }
    return {
      cwd: targetCwd,
      openElsewhere: false,
      sessionId: null,
      fork: null,
      needsBrief: true,
      isCopy: true,
      note: needsRelocate
        ? `Could not copy the Claude session into ${task!.name}'s worktree${goneSuffix}, so this chat starts fresh with a summary of what was said.`
        : 'Could not copy the Claude session, so this chat starts fresh with a summary of what was said.',
    };
  }

  return {
    cwd: targetCwd,
    openElsewhere: false,
    sessionId: null,
    fork: null,
    needsBrief: true,
    isCopy: true,
    note: `Started fresh in ${task!.name}'s worktree with a summary of the outside chat${goneSuffix}.`,
  };
}

// Reuses buildHandoverBrief for an imported chat starting fresh (Gemini in a task worktree, or Claude fork fallback).
export function buildImportBrief(input: {
  chat: Chat;
  account: Account;
  project: Project;
  task: Task | null;
  existing: ExistingChat;
  transcript: TranscriptEvent[];
  historyPath: string | null;
}): string {
  const brief = buildHandoverBrief({
    chat: input.chat,
    fromAccount: input.account,
    toAccount: input.account,
    project: input.project,
    task: input.task ?? undefined,
    children: [],
    openAsks: [],
    recentMessages: [],
    transcript: input.transcript,
    historyPath: input.historyPath,
    why: 'user',
  });
  const where = input.task ? `into task "${input.task.name}" (${input.chat.cwd})` : `(${input.chat.cwd})`;
  const intro = `Summary made by Flockwork: this chat ("${input.chat.name}") was imported from an outside session in ${input.existing.cwd} ${where} and starts on a fresh session.`;
  return brief.replace(/^[^\n]*/, intro);
}
