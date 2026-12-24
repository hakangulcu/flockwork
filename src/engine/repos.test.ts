import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forge, git, makeRepo } from '../../test/engine/harness.js';
import { findRepos, gitPlace, listBranches } from './repos.js';
import { annotateExistingChats, buildImportBrief, defaultImportedCard, prepareImportTarget, resolveImportedModel } from './import.js';
import { encodeClaudeFolder, removeStagedFork } from './adapters/claude-common.js';
import { wordsOf } from './letters.js';
import { remoteBranches } from './worktrees.js';

const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'orch-repo-'));
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const commitOn = (repo: string, branch: string, day: number) => {
  const tree = git(repo, 'write-tree');
  const when = `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`;
  process.env.GIT_COMMITTER_DATE = when;
  try {
    git(repo, 'branch', '-f', branch, git(repo, 'commit-tree', '-m', branch, tree));
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

describe('the repositories on this Mac', () => {
  const setup = () => {
    const home = realpathSync(dir());
    const repo = (...at: string[]) => {
      const p = path.join(home, ...at);
      mkdirSync(p, { recursive: true });
      git(p, 'init', '-q', '-b', 'main');
      return p;
    };
    const find = (chats: [string, string][], projects: string[] = [], more: (() => Promise<never>)[] = []) =>
      findRepos({ home, worktrees: path.join(home, '.orchestrator', 'worktrees'), chats: [async () => chats.map(([cwd, lastUsedAt]) => ({ cwd, lastUsedAt })), ...more], projects: projects.map((repoPath) => ({ id: 'p1', name: 'P', baseBranch: 'main', repoPath })), waitMs: 50 });
    return { home, repo, find };
  };

  it('lists the folders of known chats, newest first and each once, then their neighbours; a worktree counts for its repository', async () => {
    const { home, repo, find } = setup();
    const shop = repo('work', 'shop');
    const docs = repo('work', 'docs');
    const next = repo('work', 'next-door');
    repo('work', 'next-door', 'deeper'); // two levels below a scanned folder
    const tool = repo('code', 'tool');
    mkdirSync(path.join(home, 'code', 'plain'));
    mkdirSync(path.join(shop, 'src'));
    git(docs, 'commit', '-q', '--allow-empty', '-m', 'first');
    const tree = path.join(home, '.orchestrator', 'worktrees', 'docs', 'job');
    const kept = [repo('.orchestrator', 'made'), repo('Library', 'Application Support', 'Some app', 'scratch')]; // no repositories of the user's
    git(docs, 'worktree', 'add', '-q', '-b', 'job', tree);

    const list = await find([
      [shop, '2026-01-01T00:00:00Z'],
      [path.join(shop, 'src'), '2026-01-03T00:00:00Z'],
      [tree, '2026-01-05T00:00:00Z'],
      [path.join(home, 'work', 'gone'), '2026-01-09T00:00:00Z'],
      [home, '2026-01-09T00:00:00Z'],
      ...kept.map((k): [string, string] => [k, '2026-01-09T00:00:00Z']),
    ]);
    expect(list.map((r) => [r.path, r.lastUsedAt])).toEqual([
      [docs, '2026-01-05T00:00:00Z'],
      [shop, '2026-01-03T00:00:00Z'],
      [next, null],
      [tool, null],
    ]);
  });

  it('looks into Desktop, Documents and Downloads only when a known chat or project is in there', async () => {
    const { home, repo, find } = setup();
    const app = repo('Desktop', 'app');
    const beside = repo('Desktop', 'beside');
    const papers = repo('Documents', 'papers');
    mkdirSync(path.join(home, 'code'));
    // Links are no way in: straight, over another link, through a linked folder, or in other letters.
    const link = (to: string, ...at: string[]) => symlinkSync(to, path.join(home, ...at));
    link(papers, 'code', 'papers');
    link(papers, 'hop');
    link('../hop', 'code', 'hop');
    link(path.join(home, 'Documents'), 'all');
    link('../all/papers', 'code', 'through');
    link(papers.replace('Documents', 'documents'), 'code', 'lower');
    git(papers, 'commit', '-q', '--allow-empty', '-m', 'first');
    git(papers, 'worktree', 'add', '-q', '-b', 'job', path.join(home, 'code', 'job')); // nor is a worktree
    expect(await find([])).toEqual([]);
    expect((await find([], [app])).map((r) => [r.path, r.projectId])).toEqual([[app, 'p1'], [beside, null]]);
  });

  it('does not wait for an account that hangs, nor stop at one that fails', async () => {
    const { repo, find } = setup();
    const shop = repo('code', 'shop');
    expect((await find([[shop, '2026-01-01T00:00:00Z']], [], [() => new Promise(() => {}), () => Promise.reject(new Error('no CLI'))])).map((r) => r.path)).toEqual([shop]);
  });
});

describe('the branches to pick a base from', () => {
  it("offers the clone's default branch, else the branch checked out, and says when a folder is no repository", async () => {
    expect(await listBranches(dir(), null, false)).toMatchObject({ branches: [], problem: expect.stringContaining('not a git repository') });

    const origin = dir();
    git(origin, 'init', '-q', '-b', 'trunk');
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'first');
    expect(await listBranches(origin, null, false)).toEqual({ branches: ['trunk'], base: 'trunk', problem: null });

    const clone = path.join(dir(), 'clone');
    git(origin, 'clone', '-q', origin, clone);
    git(clone, 'checkout', '-q', '-b', 'feature');
    expect(await listBranches(clone, null, false)).toEqual({ branches: ['trunk', 'feature'], base: 'trunk', problem: null });
  });

  it('lists local and remote branches once each, the base first; asks the remote for unfetched ones and does without it', async () => {
    const root = dir();
    const { origin, repo } = makeRepo(root);
    for (const [branch, day] of [['task/old-job', 9], ['worktree-agent-a15ed957d4189d9f0', 8], ['worktree-agent-notes', 6], ['older', 2], ['newer', 5], ['develop', 1], ['release', 3]] as const) commitOn(repo, branch, day);
    git(repo, 'push', '-q', 'origin', 'newer', 'release', 'develop');
    git(repo, 'branch', '-D', 'release'); // only origin/release is left
    git(repo, 'remote', 'set-head', 'origin', 'main'); // makes refs/remotes/origin/HEAD
    git(origin, 'branch', 'unfetched', 'main');

    const local = ['release', 'main', 'develop', 'worktree-agent-notes', 'newer', 'older', 'task/old-job', 'worktree-agent-a15ed957d4189d9f0'];
    expect((await listBranches(repo, 'release', false)).branches).toEqual(local);
    expect((await listBranches(repo, 'release', true)).branches).toEqual([...local.slice(0, -2), 'unfetched', ...local.slice(-2)]);

    git(repo, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'));
    expect(await listBranches(repo, 'release', true)).toEqual({ branches: local, base: 'release', problem: null });
  });

  it('leaves nothing running when the remote does not answer in time', async () => {
    const root = dir();
    const { repo } = makeRepo(root);
    const pid = path.join(root, 'pid');
    writeFileSync(path.join(root, 'ssh'), `#!/bin/sh\necho $$ > '${pid}.new' && mv '${pid}.new' '${pid}'\nexec sleep 30\n`, { mode: 0o755 });
    git(repo, 'remote', 'set-url', 'origin', 'ssh://example.invalid/x.git');
    vi.stubEnv('GIT_SSH_COMMAND', path.join(root, 'ssh'));
    try {
      // On a busy Mac git may not have come to ssh by then: only a try in which it has says something.
      for (let ms = 500; !existsSync(pid); ms *= 2) expect(await remoteBranches(repo, 'origin', ms)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow('ESRCH');
  });
});

describe('outside chat annotation and card', () => {
  it('resolves repo, linked worktree, branch, matching task and builds card from title, branch and recent prompts', async () => {
    const home = realpathSync(dir());
    const repo = path.join(home, 'code', 'shop');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = path.join(home, '.orchestrator', 'worktrees', 'shop', 'fix-auth');
    git(repo, 'worktree', 'add', '-q', '-b', 'task/fix-auth', wt);
    const other = path.join(home, 'code', 'other');
    mkdirSync(other, { recursive: true });

    expect(await gitPlace(repo, home)).toEqual({ repoPath: repo, worktreePath: repo, branch: 'main' });
    expect(await gitPlace(wt, home)).toEqual({ repoPath: repo, worktreePath: wt, branch: 'task/fix-auth' });

    // A folder that brings the git folder of a worktree itself is none of this repository.
    expect(await gitPlace(forge(path.join(home, 'forged'), repo), home)).toBeNull();

    const annotated = await annotateExistingChats(
      [
        { accountId: 'a1', sessionId: 's1', cwd: repo, title: 'Investigate auth', model: 'sonnet', lastUsedAt: '2026-12-01T10:00:00Z', openElsewhere: false },
        { accountId: 'g1', sessionId: 'g-wt', cwd: wt, title: 'Read the auth module and tell me every place where a token', model: null, lastUsedAt: '2026-11-03T10:00:00Z', openElsewhere: false },
        { accountId: 'g1', sessionId: 'g-dir', cwd: other, title: 'You are a reviewer. Read the whole diff and find every bug', model: null, lastUsedAt: '2026-11-02T10:00:00Z', openElsewhere: false },
        { accountId: 'g1', sessionId: 'g-repo', cwd: repo, title: 'You are a reviewer. Read the whole diff and find every bug', model: null, lastUsedAt: '2026-11-01T10:00:00Z', openElsewhere: false },
        { accountId: 'a2', sessionId: 's2', cwd: wt, title: 'Fix token refresh', model: null, lastUsedAt: '2026-12-02T10:00:00Z', openElsewhere: false },
        { accountId: 'a1', sessionId: 's3', cwd: other, title: 'Scratch', model: null, lastUsedAt: '2026-12-03T10:00:00Z', openElsewhere: false },
      ],
      {
        projects: [{ id: 'p1', name: 'Shop', repoPath: repo, baseBranch: 'main', setupCommand: null, copyFiles: [] }],
        openTasks: [{ id: 't1', projectId: 'p1', name: 'fix-auth', status: 'open', baseBranch: 'main', worktreePath: wt, branch: 'task/fix-auth', codeBranch: null, codeWorktreePath: null, coderChatId: null, suggestedBy: null, reason: null, log: [], createdAt: '2026-12-01T00:00:00Z' }],
        home,
        providerOf: (id) => (id === 'g1' ? 'gemini' : 'claude'),
        inAppChat: () => null,
        removedProject: () => null,
        removedChat: (_a, s) => (s === 's1' ? 'Old Auth' : null),
      },
    );
    // A Gemini chat named after a long brief is called after its branch or folder.
    expect(annotated.map((c) => c.name)).toEqual(['Scratch', 'Fix token refresh', 'Investigate auth', 'fix-auth', 'other', 'You are a reviewer. Read the whole diff and…']);
    expect(annotated.slice(0, 3).map((c) => [c.sessionId, c.projectId, c.branch, c.matchingTaskId, c.removedChat])).toEqual([
      ['s3', null, null, null, null],
      ['s2', 'p1', 'task/fix-auth', 't1', null],
      ['s1', 'p1', 'main', null, 'Old Auth'],
    ]);

    const card = defaultImportedCard(annotated[1]!, {
      entries: [],
      truncated: false,
      userPrompts: ['Fix token refresh', 'Check why refresh loops', 'Add unit test'],
    });
    expect(card.knows).toBe('An earlier chat: Fix token refresh (branch task/fix-auth). Recent: Check why refresh loops; Add unit test');
  });

  it('prepareImportTarget keeps folder in Shared, forks Claude into a task worktree or for openElsewhere, and uses brief for Gemini or copy failure', () => {
    const home = realpathSync(dir());
    const repo = path.join(home, 'code', 'shop');
    const wt = path.join(home, '.orchestrator', 'worktrees', 'shop', 't1');
    mkdirSync(repo, { recursive: true });
    mkdirSync(wt, { recursive: true });
    const srcDir = path.join(home, '.claude', 'projects', encodeClaudeFolder(repo));
    mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, 'sid-1.jsonl');
    writeFileSync(srcFile, JSON.stringify({ type: 'user', cwd: repo, message: { role: 'user', content: 'hi' } }) + '\n');

    const claudeAcc = { id: 'ac', name: 'Claude', provider: 'claude' as const, configDir: null, look: { color: 'blue' as const, icon: 'briefcase' as const }, installed: true, signedIn: true, plan: null, email: null, orgName: null, loginExpiresAt: null, models: [], cliVersion: null, testedVersion: null };
    const gemAcc = { ...claudeAcc, id: 'ag', name: 'Gemini', provider: 'gemini' as const };
    const task = { id: 't1', projectId: 'p1', name: 't1', status: 'open' as const, baseBranch: 'main', worktreePath: wt, branch: 'task/t1', codeBranch: null, codeWorktreePath: null, coderChatId: null, suggestedBy: null, reason: null, log: [], createdAt: '2026-12-01T00:00:00Z' };
    const ex = { accountId: 'ac', sessionId: 'sid-1', cwd: repo, title: 'Auth', model: 'sonnet', lastUsedAt: '2026-12-01T00:00:00Z', openElsewhere: true };

    // Shared without forkOpen keeps folder and openElsewhere.
    expect(prepareImportTarget(claudeAcc, ex, null, false, home)).toMatchObject({ cwd: repo, sessionId: 'sid-1', openElsewhere: true, isCopy: false, fork: null });

    // Shared openElsewhere with forkOpen=true forks in place without staging a new file.
    const openCopy = prepareImportTarget(claudeAcc, ex, null, true, home);
    expect(openCopy).toMatchObject({ cwd: repo, sessionId: null, openElsewhere: false, isCopy: true, needsBrief: false });
    expect(openCopy.fork).toMatchObject({ sourceSessionId: 'sid-1', sourcePath: srcFile, stagedPath: null });

    // Task with different worktree stages copy into worktree folder, leaving source untouched.
    const moved = prepareImportTarget(claudeAcc, ex, task, false, home);
    expect(moved).toMatchObject({ cwd: wt, sessionId: null, openElsewhere: false, isCopy: true, needsBrief: false });
    expect(moved.fork?.stagedPath).toBe(path.join(home, '.claude', 'projects', encodeClaudeFolder(wt), 'sid-1.jsonl'));
    expect(existsSync(moved.fork!.stagedPath!)).toBe(true);
    expect(existsSync(srcFile)).toBe(true);
    removeStagedFork(moved.fork!.stagedPath, moved.fork!.sourcePath);
    expect(existsSync(srcFile)).toBe(true);

    // Missing source .jsonl falls back to brief with note.
    const fallback = prepareImportTarget(claudeAcc, { ...ex, sessionId: 'missing-sid' }, task, false, home);
    expect(fallback).toMatchObject({ cwd: wt, sessionId: null, openElsewhere: false, isCopy: true, fork: null, needsBrief: true });
    expect(fallback.note).toContain('Could not copy');

    // Missing old folder into a task still imports into the task's worktree and notes that the old folder is gone.
    const goneOld = prepareImportTarget(claudeAcc, { ...ex, cwd: path.join(home, 'gone-old-folder') }, task, false, home);
    expect(goneOld).toMatchObject({ cwd: wt, sessionId: null, openElsewhere: false, isCopy: true });
    expect(goneOld.note).toContain('old folder no longer exists');
    if (goneOld.fork) removeStagedFork(goneOld.fork.stagedPath, goneOld.fork.sourcePath);

    // Gemini into a different task worktree starts fresh with brief.
    const gemMoved = prepareImportTarget(gemAcc, { ...ex, accountId: 'ag', openElsewhere: false }, task, false, home);
    expect(gemMoved).toMatchObject({ cwd: wt, sessionId: null, openElsewhere: false, isCopy: true, fork: null, needsBrief: true });

    const brief = buildImportBrief({
      chat: { id: 'c1', name: 'Auth', accountId: 'ag', projectId: 'p1', taskId: 't1', parentId: null, isCoder: false, model: 'gemini-neon', effort: null, permissionMode: 'auto', cwd: wt, sessionId: null, state: 'idle', waitingFor: null, step: null, quietSince: null, card: { knows: 'Auth work', sendMe: '', asksUserFirst: '' }, contextTokens: null, contextWindow: null, lastTurnAt: null, warmUntil: null, openElsewhere: false, limitResetsAt: null, unread: false, openReason: null, commands: [], imageInput: null, createdAt: '2026-12-01T00:00:00Z', removedAt: null },
      account: gemAcc,
      project: { id: 'p1', name: 'Shop', repoPath: repo, baseBranch: 'main', setupCommand: null, copyFiles: [] },
      task,
      existing: { ...ex, accountId: 'ag' },
      transcript: [{ chatId: 'c1', seq: 1, at: '2026-12-01T00:00:00Z', item: { type: 'user_text', text: 'Check auth', from: 'user' } }],
      historyPath: null,
    });
    expect(brief).toContain('imported from an outside session');
    expect(brief).toContain('Check auth');
  });

  it('resolveImportedModel splits Gemini model+effort and falls back with a note for unoffered models on any provider', () => {
    const gemAcc = {
      id: 'ag', name: 'Gemini', provider: 'gemini' as const, configDir: null,
      look: { color: 'green' as const, icon: 'star' as const }, installed: true, signedIn: true, plan: null, email: null, orgName: null, loginExpiresAt: null,
      models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'] as ('low' | 'high')[], contextWindow: null }],
      cliVersion: null, testedVersion: null,
    };
    const claudeAcc = {
      ...gemAcc, id: 'ac', name: 'Claude Work', provider: 'claude' as const,
      models: [
        { id: 'default', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[], contextWindow: null },
        { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[], contextWindow: null },
      ],
    };
    expect(resolveImportedModel(gemAcc, 'gemini-4-neon-high')).toEqual({ model: 'gemini-4-neon', effort: 'high', note: null });
    expect(resolveImportedModel(gemAcc, 'gemini-4-neon-xhigh')).toEqual({ model: 'gemini-4-neon', effort: 'high', note: null });
    expect(resolveImportedModel(gemAcc, 'gemini-unknown-high')).toEqual({
      model: 'gemini-4-neon',
      effort: null,
      note: 'Gemini does not offer model gemini-unknown-high, so it continues on gemini-4-neon.',
    });
    expect(resolveImportedModel(claudeAcc, 'claude-sonnet-5-5')).toEqual({ model: 'sonnet', effort: null, note: null });
    expect(resolveImportedModel(claudeAcc, 'claude-sonnet-4-5')).toEqual({
      model: 'sonnet',
      effort: null,
      note: 'Claude Work does not offer model claude-sonnet-4-5, so it continues on Sonnet 5.5.',
    });
    expect(resolveImportedModel(claudeAcc, 'claude-legacy-1')).toEqual({
      model: 'default',
      effort: null,
      note: 'Claude Work does not offer model claude-legacy-1, so it continues on default.',
    });
  });
});

it('calls a chat whose first message begins with a path, a command or a link by its words, else by its file', () => {
  for (const [message, name] of [
    ['/Users/me/Desktop/shop/.local/plan-for-search.md read this and say what is missing', 'read this and say what is missing'],
    ["'/Users/me/My Files/plan.md' ~/notes.md: compare the two", 'compare the two'],
    ['/Users/me/My\\ Files/old\\ plan.md', 'old plan.md'],
    ['/review the last commit', 'the last commit'],
    ['/compact', 'compact'],
    ['https://example.com/issues/2041?tab=1#c3\n\nfix this', 'fix this'],
    ['https://example.com/issues/2041?tab=1', '2041'],
    ['https://example.com/', 'example.com'],
    ['@src/pay.ts src/refunds.ts why is this slow?', 'why is this slow?'],
    ['read/write locks: explain them', 'read/write locks: explain them'],
    ['read /Users/me/a.md', 'read /Users/me/a.md'],
  ] as const)
    expect(wordsOf(message), message).toBe(name);
});
