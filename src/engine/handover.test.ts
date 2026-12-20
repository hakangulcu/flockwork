import { describe, expect, it } from 'vitest';
import type { Account, Chat, Project, Task, TranscriptEvent } from '../shared/protocol.js';
import { buildHandoverBrief, mapModelAndEffort } from './handover.js';
import { mergeRules } from './rules.js';

const acc = (id: string, name: string, provider: 'claude' | 'gemini', models: Account['models']): Account => ({
  id,
  name,
  provider,
  configDir: null,
  look: { color: 'blue', icon: 'briefcase' },
  installed: true,
  signedIn: true,
  plan: null,
  models,
  cliVersion: '1.0.0',
  testedVersion: true,
});

const claudeModels: Account['models'] = [
  { id: 'opus', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], contextWindow: 1_000_000 },
  { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'], contextWindow: 200_000 },
  { id: 'haiku', label: 'Haiku 5.5', efforts: ['low', 'medium'], contextWindow: 200_000 },
];
const geminiModels: Account['models'] = [
  { id: 'gemini-pro', label: 'Gemini Pro', efforts: ['low', 'medium', 'high'], contextWindow: 1_000_000 },
  { id: 'gemini-flash', label: 'Gemini Flash', efforts: ['low', 'medium'], contextWindow: 1_000_000 },
  { id: 'gemini-lite', label: 'Gemini Lite', efforts: [], contextWindow: 500_000 },
];

describe('mapModelAndEffort', () => {
  const work = acc('a1', 'Claude Work', 'claude', claudeModels);
  const personal = acc('a2', 'Claude Personal', 'claude', claudeModels);
  const gem = acc('a3', 'Gemini', 'gemini', geminiModels);
  const noRules = mergeRules([]);

  it('matches exact and family models for the same provider and clamps effort', () => {
    expect(mapModelAndEffort(work, personal, 'sonnet', 'high', noRules)).toEqual({
      model: 'sonnet',
      effort: 'high',
      contextWindow: 200_000,
    });
    expect(mapModelAndEffort(work, personal, 'claude-haiku-5-5-20261001', 'max', noRules)).toEqual({
      model: 'haiku',
      effort: 'medium',
      contextWindow: 200_000,
    });
  });

  it('maps cross-provider tiers and honors a rule default listed on the target', () => {
    expect(mapModelAndEffort(work, gem, 'opus', 'max', noRules)).toEqual({
      model: 'gemini-pro',
      effort: 'high',
      contextWindow: 1_000_000,
    });
    expect(mapModelAndEffort(work, gem, 'sonnet', 'medium', noRules)).toEqual({
      model: 'gemini-flash',
      effort: 'medium',
      contextWindow: 1_000_000,
    });
    expect(mapModelAndEffort(work, gem, 'haiku', 'low', noRules)).toEqual({
      model: 'gemini-lite',
      effort: null,
      contextWindow: 500_000,
    });
    const withDefault = mergeRules([
      {
        scope: { level: 'app' },
        allowedAccounts: null,
        allowedProviders: null,
        defaults: { accountId: null, model: 'gemini-flash', effort: null },
        mayPublish: null,
        maxChatAgeMinutes: null,
        text: '',
      },
    ]);
    expect(mapModelAndEffort(work, gem, 'opus', 'high', withDefault)).toEqual({
      model: 'gemini-flash',
      effort: 'medium',
      contextWindow: 1_000_000,
    });
  });
});

describe('buildHandoverBrief', () => {
  const work = acc('a1', 'Claude Work', 'claude', claudeModels);
  const gem = acc('a3', 'Gemini', 'gemini', geminiModels);
  const project: Project = { id: 'p1', name: 'Demo', repoPath: '/repo', baseBranch: 'main', setupCommand: null, copyFiles: [] };
  const task: Task = {
    id: 't1',
    projectId: 'p1',
    name: 'fix-auth',
    status: 'open',
    baseBranch: 'main',
    worktreePath: '/wt/fix-auth',
    branch: 'task/fix-auth',
    codeBranch: 'task/fix-auth',
    codeWorktreePath: '/wt/fix-auth',
    coderChatId: 'c1',
    suggestedBy: null,
    reason: null,
    log: [],
    createdAt: '2026-12-20T10:00:00Z',
  };
  const chat: Chat = {
    id: 'c1',
    name: 'Coder',
    accountId: 'a1',
    projectId: 'p1',
    taskId: 't1',
    parentId: null,
    isCoder: true,
    model: 'sonnet',
    effort: 'high',
    permissionMode: 'auto',
    cwd: '/wt/fix-auth',
    sessionId: 's1',
    state: 'idle',
    waitingFor: null,
    step: null,
    quietSince: null,
    needs: [{ id: 'n1', what: 'Merge PR #42', mergeOf: 't1', at: '2026-12-20T10:05:00Z' }],
    card: { knows: 'auth middleware', sendMe: 'failing test names', asksUserFirst: 'pushing' },
    contextTokens: 5000,
    contextWindow: 200_000,
    lastTurnAt: '2026-12-20T10:04:00Z',
    warmUntil: null,
    openElsewhere: false,
    limitResetsAt: null,
    unread: false,
    openReason: null,
    commands: [],
    imageInput: true,
    createdAt: '2026-12-20T10:00:00Z',
    removedAt: null,
  };

  it('marks itself as made by the app, includes card, task, needs, transcript and optional history path, and stays within maxBytes', () => {
    const transcript: TranscriptEvent[] = Array.from({ length: 40 }, (_, i) => ({
      chatId: 'c1',
      seq: i + 1,
      at: '2026-12-20T10:01:00Z',
      item: i % 2 === 0 ? { type: 'user_text', from: 'user', text: `Turn ${i}: ${'detail '.repeat(60)}` } : { type: 'assistant_text', text: `Reply ${i}: ${'output '.repeat(60)}` },
    }));
    const withPath = buildHandoverBrief({
      chat,
      fromAccount: work,
      toAccount: gem,
      project,
      task,
      children: [],
      openAsks: [{ direction: 'outgoing', peerName: 'Reviewer', text: 'Check auth.ts' }],
      recentMessages: [{ from: 'user', kind: 'user', text: 'Fix token refresh', at: '2026-12-20T10:01:00Z' }],
      transcript,
      historyPath: '/home/u/.claude/projects/-wt-fix-auth/s1.jsonl',
      why: 'user',
      maxBytes: 4_000,
    });
    expect(Buffer.byteLength(withPath, 'utf8')).toBeLessThanOrEqual(4_000);
    expect(withPath).toContain('Summary made by Orchestrator');
    expect(withPath).toContain('auth middleware');
    expect(withPath).toContain('task/fix-auth');
    expect(withPath).toContain('Merge PR #42');
    expect(withPath).toContain('Check auth.ts');
    expect(withPath).toContain('Fix token refresh');
    expect(withPath).toContain('/home/u/.claude/projects/-wt-fix-auth/s1.jsonl');
    expect(withPath).toContain('Earlier transcript omitted for length');
    expect(withPath).toContain('Reply 39');

    const withoutPath = buildHandoverBrief({
      chat,
      fromAccount: work,
      toAccount: gem,
      project,
      children: [],
      openAsks: [],
      recentMessages: [],
      transcript: [],
      historyPath: null,
      why: 'limit',
    });
    expect(withoutPath).toContain('hit its account limit');
    expect(withoutPath).not.toContain('can be read on disk');
  });
});
