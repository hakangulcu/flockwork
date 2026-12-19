import { afterEach, describe, expect, it } from 'vitest';
import type { RuleSet } from '../../src/shared/protocol.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { gate, startHarness, type Harness, type ToolReply } from './harness.js';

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
    expect(h.claude.started.find((s) => s.name === 'Coder')!.options.instructions).toContain('Any subagent you start works in this same worktree and on this same branch: it makes no new worktree');
    expect(h.chat('Coder2')).toBeUndefined();
  });
});

describe('the chat that already knows', () => {
  const nudge = (chat: string, job = 'Find the port') => h.claude.started.find((s) => s.name === chat)!.options.nudge!(job);
  const told = async (chat: string, text: string) => {
    const before = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat(chat).id, text });
    await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result) && h.chat(chat).state === 'finished_unread', `${chat} turn`);
  };

  it('a subagent is refused only for chats that can be asked now, once in a turn, and again when one knows more', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work' });
    expect(nudge('Lead')).toBeNull(); // alone
    await h.close();

    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Opener: 'Claude Work', Waiter: 'Claude Work', Stopped: 'Claude Work', Full: 'Claude Personal', Elsewhere: 'Claude Work', Notes: 'Claude Work' });
    for (const name of ['Opener', 'Waiter', 'Stopped', 'Full', 'Elsewhere']) h.chat(name).card.knows = 'the relay';
    h.chat('Lead').parentId = h.chat('Opener').id;
    h.chat('Elsewhere').openElsewhere = true;
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id });
    h.proc('Full').emit({ type: 'account_limit', resetsAt: new Date(Date.now() + 3_600_000).toISOString() });
    const nudges: (string | null)[] = [];
    h.scripts.set('Waiter', async (_p, ctx) => (await ctx.call('ask', { chat: 'Lead', message: 'Which port does the relay use?' })).text);
    h.scripts.set('Lead', () => {
      nudges.push(nudge('Lead'), nudge('Lead'));
      return 'ok';
    });
    await told('Waiter', 'Find out the port');
    expect(nudges.splice(0)).toEqual([null, null]); // nobody it may ask: Notes knows nothing

    h.chat('Waiter').card.knows = '';
    h.chat('Waiter').openElsewhere = true;
    await told('Notes', 'The relay listens on port 7.');
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([expect.stringMatching(/^\[From the app\] Not started yet\..*\n- "Notes": lately asked: "The relay listens on port 7\."\nIf one does, use ask/), null]);
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // nothing new

    await h.engine.toolAsk(h.chat('Lead').id, { chat: 'Notes', message: 'Is the port still the same one?', reason: 'it knows' });
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // its own ask is no news
    await told('Notes', 'It moved to port 8 today.');
    h.chat('Notes').card.knows = `The relay ${'x'.repeat(30_000)}`;
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([expect.stringMatching(/^- "Notes": The relay x{89}…\. lately asked: "It moved to port 8 today\."/m), null]);
    h.chat('Notes').card.knows = 'The relay and more';
    h.proc('Notes').emit({ type: 'item', item: { type: 'permission_request', requestId: 'p1', tool: 'Bash', input: {} } });
    await told('Lead', 'go on');
    expect(nudges.splice(0)).toEqual([null, null]); // it waits for the user
  });

  it('the chats that a subagent\'s job is about come first, with that job first, and the others stay', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Faturalar: 'Claude Work', Relay: 'Claude Work', Docs: 'Claude Work', Busy: 'Claude Work', Cook: 'Claude Work', Poet: 'Claude Work', Vet: 'Claude Work' });
    for (const name of ['Cook', 'Poet', 'Vet']) h.chat(name).card.knows = 'Something else';
    h.chat('Docs').card.knows = 'How the relay talks to the gateway';
    await told('Faturalar', 'Müşteri faturalarını İndir ve oku');
    await told('Relay', 'The gateway listens on port 7.');
    await told('Relay', 'Write a short poem about spring');
    await told('Busy', 'Tell me about this and that');
    const names = (text: string | null) => [...text!.matchAll(/^- "([^"]+)"/gm)].map((m) => m[1]);

    const text = nudge('Lead', 'Relay port. Find which port the GATEWAY of the relay uses, and tell me about this');
    expect(names(text).slice(0, 2)).toEqual(['Relay', 'Docs']);
    expect(names(text)).toHaveLength(6); // those without a match are named too
    expect(text).toContain('- "Relay": lately asked: "The gateway listens on port 7."; "Write a short poem about spring"');
    await told('Lead', 'go on');
    expect(names(nudge('Lead', 'müşteri faturaları'))[0]).toBe('Faturalar');
  });

  it('list_chats says what a chat with an empty card was lately asked to do', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Claude Work', Mcp: 'Claude Personal' });
    for (const text of ['The oldest job of them all', 'Read the MCP docs\nand more', 'ok', '/compact', `Long ${'x'.repeat(200)}`]) await told('Mcp', text);
    await calls('Lead', [['ask', { chat: 'Mcp', message: 'Which tools does it have? Say all.', summary: 'The tools of the MCP' }]]);
    const [list] = await calls('Lead', [['list_chats']]);
    const { chats } = JSON.parse(list!.text) as { chats: { name: string; card: { knows: string }; lastAsked?: string[] }[] };
    expect(chats.find((c) => c.name === 'Lead')!.lastAsked).toBeUndefined();
    expect(chats.find((c) => c.name === 'Mcp')).toMatchObject({ card: { knows: '' }, lastAsked: ['The tools of the MCP', expect.stringMatching(/^Long x{94}…$/), 'Read the MCP docs'] });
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

  it("a chat's own rules hold when another chat writes to it", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work' });
    const t = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'gem-only-not' });
    await h.cmd({ type: 'open_chat', projectId, taskId: t.id, parentId: null, name: 'Gem', accountId: h.account('Gemini').id, model: 'gemini-neon', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'task', taskId: t.id }, allowedProviders: ['claude'] }) });
    // Master's own (project) rules allow Gemini; Gem's task rules do not.
    const [ask, tell] = await calls('Master', [
      ['ask', { chat: 'Gem', message: 'hi' }],
      ['tell', { chat: 'Gem', message: 'fyi' }],
    ]);
    for (const reply of [ask!, tell!]) {
      expect(reply.isError).toBe(true);
      expect(reply.text).toBe('Refused: "Gem" may not run under its own rules: the task rules allow only claude providers, not gemini.');
    }
    expect(h.turns.filter((x) => x.chat === 'Gem')).toEqual([]);
  });

  it('a typed answer to an open question is never refused by the rules', async () => {
    h = await startHarness();
    await h.setup({ Gem: 'Gemini' });
    const hold = gate();
    h.scripts.set('Gem', async (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'question', requestId: 'q1', questions: [{ question: 'Which file?', header: 'File', options: [], multiSelect: false }] } });
      await hold.promise;
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'go' });
    await h.waitFor(() => h.chat('Gem').state === 'asked_you', 'Gem asks');
    await h.cmd({ type: 'set_rules', rules: rules({ scope: { level: 'app' }, allowedProviders: ['claude'] }) });
    await h.cmd({ type: 'send', chatId: h.chat('Gem').id, text: 'README.md' });
    expect(h.proc('Gem').answers).toEqual([{ requestId: 'q1', answers: { 'Which file?': 'README.md' } }]);
    hold.open();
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

  it('a removed chat comes back as the same chat, with its transcript, where the user puts it', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Boss: 'Gemini' }, { task: true });
    const accountId = h.account('Gemini').id;
    const { id } = await h.cmd<{ id: string }>({
      type: 'open_chat', projectId, taskId, parentId: h.chat('Boss').id, name: 'Back', accountId,
      model: 'gemini-neon', effort: null, permissionMode: 'manual', firstMessage: 'hi', coder: true,
    });
    const sessionId = await h.waitFor(() => h.chat('Back').state === 'idle' || h.chat('Back').unread ? h.chat('Back').sessionId : null, 'first turn');
    h.gemini.existing = [{ accountId, sessionId, cwd: h.repo, title: 'hi', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false }];
    await h.cmd({ type: 'remove_chat', chatId: id });
    expect(await h.cmd({ type: 'list_existing_chats', accountId })).toMatchObject([{ sessionId, inAppChat: null }]);

    const back = await h.cmd<{ id: string }>({ type: 'continue_chat', projectId, taskId: null, accountId, sessionId });
    expect(back).toMatchObject({ id, name: 'Back', taskId: null, parentId: null, isCoder: false, permissionMode: 'manual', state: 'idle', removedAt: null });
    expect(h.engine.snapshot().removedChats).toEqual([]);
    expect(await h.cmd({ type: 'get_transcript', chatId: id, afterSeq: 0 })).toMatchObject([{ item: { type: 'user_text', text: 'hi' } }, { item: { type: 'turn_end' } }]);
    await h.cmd({ type: 'send', chatId: id, text: 'go on' });
    await h.waitFor(() => h.gemini.started.at(-1)?.options.resumeSessionId === sessionId, 'resumed');
  });

  it('two quick continues of one session make one chat', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-3', cwd: h.repo, title: 'Twice', model: 'gemini-neon', lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    const go = () => h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-3' });
    const [a, b] = await Promise.allSettled([go(), go()]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(((a.status === 'rejected' ? a : b) as PromiseRejectedResult).reason.message).toBe('That chat is already in the app: "Twice".');
    expect(h.engine.snapshot().chats.map((c) => c.name)).toEqual(['Twice']);
  });

  it('a chat open in a terminal is read only here, settings too, until it closes there; names stay unique', async () => {
    h = await startHarness({ openElsewhereCheckMs: 20 });
    const { projectId } = await h.setup({});
    const base = { accountId: h.account('Claude Work').id, cwd: h.repo, model: 'sonnet', lastUsedAt: '2026-12-17T00:00:00Z', inAppChat: null };
    h.claude.existing = [
      { ...base, sessionId: 'held', title: 'Same', openElsewhere: true },
      { ...base, sessionId: 'free', title: 'Same', openElsewhere: false },
    ];
    const go = (sessionId: string) => h.cmd<{ id: string; name: string }>({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Claude Work').id, sessionId });
    const held = await go('held');
    expect((await go('free')).name).toBe('Same (2)');
    await expect(h.cmd({ type: 'set_model', chatId: held.id, model: 'haiku' })).rejects.toThrow('"Same" is open elsewhere: read only until it is closed there.');
    await expect(h.cmd({ type: 'set_effort', chatId: held.id, effort: 'low' })).rejects.toThrow('open elsewhere');
    await expect(h.cmd({ type: 'restart_chat', chatId: held.id })).rejects.toThrow('"Same" is open elsewhere');
    expect(h.claude.started).toEqual([]);

    // Closed in the terminal: the app sees it by itself and tells the window, without anyone writing to it first.
    h.claude.existing[0] = { ...h.claude.existing[0]!, openElsewhere: false };
    await h.waitFor(() => h.events.some((e) => e.type === 'chat' && e.chat.id === held.id && !e.chat.openElsewhere), 'writable again');
    await h.cmd({ type: 'set_model', chatId: held.id, model: 'haiku' });
    expect(h.engine.snapshot().chats.find((c) => c.id === held.id)!.model).toBe('haiku');
  });

  it('a continued chat whose model is unknown says which model it uses now', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    h.gemini.existing = [{ accountId: h.account('Gemini').id, sessionId: 'outside-4', cwd: h.repo, title: 'No model', model: null, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false, inAppChat: null }];
    const chat = await h.cmd<{ id: string; model: string }>({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Gemini').id, sessionId: 'outside-4' });
    expect(h.engine.snapshot().chats.find((c) => c.id === chat.id)!.card.knows).toMatch(/^An earlier chat: \S/); // all that other chats can know of it
    expect(chat.model).toBe('gemini-neon');
    const items = (await h.cmd<{ item: { type: string; text?: string } }[]>({ type: 'get_transcript', chatId: chat.id, afterSeq: 0 })).map((e) => e.item);
    expect(items).toEqual([{ type: 'note', text: 'The CLI does not say which model this chat used, so it continues on gemini-neon.' }]);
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

  it('each account shows as soon as its own probe ends', async () => {
    h = await startHarness();
    const slow = gate();
    h.gemini.probeGate = slow.promise;
    const before = h.events.length;
    const probing = h.engine.probeAccounts();
    const shown = () => h.events.slice(before).flatMap((e) => (e.type === 'account' ? [e.account.name] : []));
    await h.waitFor(() => shown().includes('Claude Work') && shown().includes('Claude Personal'), 'Claude accounts shown');
    expect(shown()).not.toContain('Gemini');
    slow.open();
    await probing;
    expect(shown()).toContain('Gemini');
  });
});
