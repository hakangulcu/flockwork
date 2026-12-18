import { afterEach, describe, expect, it } from 'vitest';
import type { RuleSet } from '../../src/shared/protocol.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { startHarness, type Harness, type ToolReply } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

// Runs one turn of `chat` that makes the given tool calls, and returns their replies.
async function calls(chat: string, list: [string, Record<string, unknown>?][]): Promise<ToolReply[]> {
  const replies: ToolReply[] = [];
  h.scripts.set(chat, async (_p, ctx) => {
    for (const [tool, args] of list) replies.push(await ctx.call(tool, args));
    return 'done';
  });
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat(chat).id, text: 'go' });
  await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result), `${chat} turn`);
  return replies;
}

const rules = (r: Partial<RuleSet> & Pick<RuleSet, 'scope'>): RuleSet => ({ ...emptyRuleSet(r.scope), ...r });
const listed = (reply: ToolReply): string[] => (JSON.parse(reply.text) as { chats: { name: string }[] }).chats.map((c) => c.name);

describe('rules for the app chats', () => {
  it('a Gemini ban in the task holds for listing, asking and opening', async () => {
    h = await startHarness();
    const { taskId } = await h.setup({ Master: 'Claude Work', Gem: 'Gemini' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, allowedProviders: ['claude'] }) });

    const [list, ask, open] = await calls('Master', [
      ['list_chats'],
      ['ask', { chat: 'Gem', message: 'hi' }],
      ['open_chat', { name: 'Gem2', account: 'Gemini', purpose: 'logs', reason: 'fresh eyes' }],
    ]);
    expect(listed(list!)).toEqual(['Master']);
    expect(ask!.isError).toBe(true);
    expect(ask!.text).toContain('hidden');
    expect(open!.isError).toBe(true);
    expect(open!.text).toContain('task rules allow only claude');
    expect(h.gemini.started.map((s) => s.name)).toEqual(['Gem']);
  });

  it('a lower level wins a clash, and allowed accounts hold', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Master: 'Claude Personal' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['gemini'] }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, allowedAccounts: [h.account('Claude Personal').id] }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, allowedProviders: ['claude'] }) });

    const [personal, work] = await calls('Master', [
      ['open_chat', { name: 'Logs', account: 'Claude Personal', purpose: 'logs', reason: 'new job' }],
      ['open_chat', { name: 'Mcp', account: 'Claude Work', purpose: 'company MCP', reason: 'new job' }],
    ]);
    expect(personal!.isError).toBe(false);
    expect(work!.text).toContain('the project rules do not allow the account "Claude Work"');
  });

  it("defaults fill a new chat's account, model and effort", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const personal = h.account('Claude Personal').id;
    await h.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'project', projectId }, defaults: { accountId: personal, model: 'haiku', effort: 'high' } }),
    });
    const [opened] = await calls('Master', [['open_chat', { name: 'Logs', purpose: 'logs', reason: 'new job' }]]);
    expect(opened!.isError).toBe(false);
    expect(h.chat('Logs')).toMatchObject({ accountId: personal, model: 'haiku', effort: 'high' });

    // A default model the account does not list is not used, and an effort default only with a model that supports it.
    await h.cmd({
      type: 'set_rules',
      rules: rules({ scope: { level: 'project', projectId }, defaults: { accountId: null, model: 'haiku', effort: 'max' } }),
    });
    await calls('Master', [['open_chat', { name: 'Gem', account: 'Gemini', purpose: 'review', reason: 'fresh eyes' }]]);
    expect(h.chat('Gem')).toMatchObject({ model: 'gemini-neon', effort: null });
  });

  it('a chat idle longer than the age limit is not listed or asked', async () => {
    let now = Date.parse('2026-12-17T10:00:00Z');
    h = await startHarness({ now: () => now });
    const { projectId } = await h.setup({ Old: 'Claude Personal', Fresh: 'Claude Work' });
    await calls('Old', []);
    now += 120 * 60_000;
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, maxChatAgeMinutes: 60 }) });

    const [list, ask] = await calls('Fresh', [['list_chats'], ['ask', { chat: 'Old', message: 'still there?' }]]);
    expect(listed(list!)).toEqual(['Fresh']);
    expect(ask!.text).toContain('idle 120 minutes');
  });

  it('rule text of every level reaches the instructions of Claude and Gemini chats', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Master: 'Claude Work' }, { task: true });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, text: 'App rule: be brief.' }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'project', projectId }, text: 'Project rule: no prod data.' }) });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: taskId! }, text: 'Task rule: logs only.' }) });

    const replies = await calls('Master', [
      ['open_chat', { name: 'Logs', account: 'Claude Personal', purpose: 'reads logs', reason: 'new job' }],
      ['open_chat', { name: 'Gem', account: 'Gemini', purpose: 'reviews', reason: 'fresh eyes' }],
    ]);
    expect(replies.every((r) => !r.isError)).toBe(true);
    for (const adapter of [h.claude, h.gemini]) {
      const opened = adapter.started.find((s) => s.name !== 'Master')!;
      expect(opened.options.instructions).toContain('App rule: be brief.\nProject rule: no prod data.\nTask rule: logs only.');
      expect(opened.options.instructions).toContain('[From chat ...]');
    }
  });

  it('a second coder chat in a task is refused', async () => {
    h = await startHarness();
    const { taskId } = await h.setup({ Master: 'Claude Work' }, { task: true });
    const [first, second] = await calls('Master', [
      ['open_chat', { name: 'Coder', account: 'Claude Personal', purpose: 'writes the fix', reason: 'needs a coder', coder: true }],
      ['open_chat', { name: 'Coder2', account: 'Claude Work', purpose: 'writes more', reason: 'faster', coder: true }],
    ]);
    expect(first!.isError).toBe(false);
    expect(second!.isError).toBe(true);
    expect(second!.text).toContain('"Coder" already answers for the code');
    const task = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;
    expect(task.coderChatId).toBe(h.chat('Coder').id);
    expect(h.chat('Coder2')).toBeUndefined();
  });
});

describe('rules for what the user opens', () => {
  it('open_chat, send and continue_chat from the window keep the rules too', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Gem: 'Gemini' });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['claude'] }) });
    const why = 'Refused: the app rules allow only claude providers, not gemini.';
    const open = { type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Gem2', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null } as const;
    await expect(h.cmd(open)).rejects.toThrow(why);
    await expect(h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'hi' })).rejects.toThrow(why);
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-1', cwd: h.repo, title: 'old chat', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    await expect(h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-1' })).rejects.toThrow(why);
    expect(h.gemini.started.map((s) => s.name)).toEqual(['Gem']);
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Gem']);
  });
});

describe('existing chats', () => {
  it('a session an app chat already holds is marked, and cannot be continued again', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Gem: 'Gemini' });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'hi' });
    const session = await h.waitFor(() => h.chat('Gem').sessionId, 'session');
    const base = { accountId: h.account('Gemini').id, cwd: h.repo, model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null };
    h.gemini.existing = [
      { ...base, sessionId: session, title: 'Repository language' },
      { ...base, sessionId: 'outside-2', title: 'Other' },
    ];
    const listed = await h.cmd<{ sessionId: string; inAppChat: string | null }[]>({ type: 'list_existing_chats', accountId: h.account('Gemini').id });
    expect(listed.map((e) => [e.sessionId, e.inAppChat])).toEqual([
      [session, 'Gem'],
      ['outside-2', null],
    ]);
    await expect(h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: session })).rejects.toThrow(
      'That chat is already in the app: "Gem".',
    );
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Gem']);
  });
});

describe('account models', () => {
  it('one label per model id across accounts, and the context window a turn reports fills the model', async () => {
    h = await startHarness();
    h.claude.probeModel = (account, id) => ({ label: account.configDir ? `${id} 5.5` : id, contextWindow: null });
    await h.engine.probeAccounts();
    const sonnet = (name: string) => h.account(name).models.find((m) => m.id === 'sonnet')!;
    expect([sonnet('Claude Work').label, sonnet('Claude Personal').label]).toEqual(['sonnet 5.5', 'sonnet 5.5']);
    expect(sonnet('Claude Work').contextWindow).toBeNull();
    await h.setup({ Chat: 'Claude Work' });
    h.claude.turnUsage = { contextWindow: 200_000 };
    await h.cmd({ type: 'send', chatId: h.chat('Chat').id, text: 'go' });
    await h.waitFor(() => sonnet('Claude Work').contextWindow === 200_000, 'context window filled');
    expect(sonnet('Claude Personal').contextWindow).toBeNull(); // another account, not known there yet
  });
});
