// The company's rules (src/engine/policy.ts): what they refuse, and the ways around them that a user or a chat could try.
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat, ExistingChat, ImportChatsResult, TranscriptEvent } from '../../src/shared/protocol.js';
import { emptyRuleSet } from '../../src/engine/rules.js';
import { Store } from '../../src/engine/store.js';
import { WITH_OLLAMA, gate, git, makeRepo, startHarness, type Harness, type ToolReply } from './harness.js';

let h: Harness;
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await h.close();
});

const file = (dataDir = h.dataDir) => path.join(dataDir, 'policy.json');
const write = (rules: object | string, dataDir?: string) => {
  writeFileSync(`${file(dataDir)}.next`, typeof rules === 'string' ? rules : JSON.stringify({ version: 1, ...rules }));
  renameSync(`${file(dataDir)}.next`, file(dataDir));
};
// Writes the file while the app runs, and waits until it has taken it up.
async function put(rules: object | string | null): Promise<void> {
  const seen = h.events.filter((e) => e.type === 'policy').length;
  if (rules === null) rmSync(file());
  else write(rules);
  await h.waitFor(() => h.events.filter((e) => e.type === 'policy').length > seen, 'the rules to be taken up');
}
const begin = async (chats: Record<string, string> = {}, opts: Parameters<typeof startHarness>[0] & { task?: boolean } = {}) => {
  for (const key of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(key)) vi.stubEnv(key, undefined); // of who runs the tests
  h = await startHarness({ policyCheckMs: 10, ...opts });
  return h.setup(chats, { task: opts.task });
};
const now = Date.now;
const later = (minutes: number) => void vi.spyOn(Date, 'now').mockImplementation(() => now() + minutes * 60_000);
const id = (name: string) => h.chat(name).id;
const open = (projectId: string, more: object = {}) =>
  h.cmd<Chat>({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'New', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'manual', firstMessage: null, ...more });
const say = async (name: string, text: string) => {
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: id(name), text });
  await h.waitFor(() => h.turns.slice(before).some((t) => t.chat === name && t.result !== null), `${name} to answer`);
};
const call = async (name: string, tool: string, args: object, first = () => {}): Promise<ToolReply> => {
  let reply: ToolReply | undefined;
  h.scripts.set(name, async (_p, ctx) => (first(), (reply = await ctx.call(tool, args as Record<string, unknown>)), 'done'));
  await say(name, 'go');
  h.scripts.delete(name);
  return reply!;
};
const notes = async (name: string) =>
  (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: id(name), afterSeq: 0 })).flatMap((e) => (e.item.type === 'note' ? [e.item.text] : [])).join('\n');
const outside = (account: string, sessionId: string, cwd: string, model: string | null = 'sonnet'): ExistingChat => ({
  accountId: h.account(account).id, sessionId, cwd, title: `Chat ${sessionId}`, model, lastUsedAt: '2026-12-17T00:00:00Z', openElsewhere: false,
});

describe('the file', () => {
  it('that cannot be used stops new work with the reason, and what runs goes on; once it is mended work goes on', async () => {
    const { projectId } = await begin({ Alpha: 'Claude Work', Beta: 'Claude Work' });
    expect(h.engine.snapshot().policy).toBeNull();
    const hold = gate();
    let reply: ToolReply;
    h.scripts.set('Alpha', async (_p, ctx) => {
      await hold.promise;
      reply = await ctx.call('ask', { chat: 'Beta', message: 'more work' });
      return 'done';
    });
    await h.cmd({ type: 'send', chatId: id('Alpha'), text: 'go' });
    await h.waitFor(() => h.chat('Alpha').state === 'working', 'Alpha at work');

    await put('{ "version": 1, ');
    const why = `Refused: the company's rules in ${file()} cannot be used, so no new work starts: it is not valid JSON.`;
    await expect(open(projectId)).rejects.toThrow(why);
    await expect(h.cmd({ type: 'send', chatId: id('Beta'), text: 'hi' })).rejects.toThrow(why);
    await expect(h.cmd({ type: 'create_task', projectId, name: 'x' })).rejects.toThrow(why);
    await expect(h.cmd({ type: 'set_model', chatId: id('Beta'), model: 'haiku' })).rejects.toThrow('cannot be used');
    await h.cmd({ type: 'send', chatId: id('Alpha'), text: 'and mind the tests' }); // into the turn that runs
    expect(h.proc('Alpha').sentNow).toEqual(['and mind the tests']);
    hold.open();
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Alpha')!.result === 'done', 'the turn to end');
    expect(reply!).toMatchObject({ isError: true, text: expect.stringContaining('cannot be used') });
    await expect(h.cmd({ type: 'send', chatId: id('Alpha'), text: 'next' })).rejects.toThrow(why);

    await put({});
    h.scripts.delete('Alpha');
    await say('Alpha', 'next');
    await put(null);
    expect(h.engine.snapshot().policy).toBeNull();
  });

  it('is refused for every word that this version does not know, and says which', async () => {
    const { projectId } = await begin();
    for (const [rules, why] of [
      [{ version: 2 }, 'it is written for a newer version of the app, so update the app'],
      ['{}', 'it has no "version"'],
      [{ vendor: ['claude'] }, 'it has "vendor", which this version of the app does not know'],
      [{ vendors: ['claud'] }, 'not "claud"'],
      [{ vendors: 'claude' }, '"vendors" must be a list in [ ]'],
      [{ push: 'no' }, '"push" must be true or false'],
      [{ accounts: [{}] }, 'an entry of "accounts" is empty'],
      [{ folders: [{ path: 'work' }] }, '"path" must begin with / or ~/'],
      [{ folders: [{ path: '~/work', acrossAccounts: false }] }, '"acrossAccounts" holds for the whole app, so it cannot stand in an entry of "folders"'],
    ] as const) {
      await put(rules);
      expect(h.engine.snapshot().policy!.problem).toMatch(new RegExp(`${why.replace(/[[\]\\/.]/g, '\\$&')}$`));
      await expect(open(projectId)).rejects.toThrow(why);
    }
    // One that points nowhere is no sign that there are no rules.
    rmSync(file());
    symlinkSync('/nowhere/policy.json', file());
    await h.waitFor(() => h.engine.snapshot().policy?.problem?.includes('it cannot be read (ENOENT)'), 'the link to be refused');
  });
});

it('the log says that the rules fail, and none of the words in the file or in an error', async () => {
  const logged: string[] = [];
  const { projectId } = await begin({}, { log: (line) => logged.push(line) });
  await open(projectId, { name: 'Zebra', permissionMode: 'auto', firstMessage: 'hi' });
  await h.waitFor(() => h.turns[0]?.result != null, 'its turn');
  h.proc('Zebra').setPermissionMode = () => Promise.reject(new Error('"Zebra" did not take it'));
  await put({ permissionModes: ['manual'] });
  await h.waitFor(() => logged.some((l) => l.startsWith('holding a chat to')), 'the failed change');
  await put({ Zebra: true });
  await h.waitFor(() => logged.some((l) => l.includes('no new work starts')), 'the broken file');
  expect(logged.join('\n')).not.toContain('Zebra');
});

it('a first file that is broken takes nothing from the asks that are under way', async () => {
  await begin({ Alpha: 'Claude Work', Beta: 'Claude Personal' });
  const hold = gate();
  h.scripts.set('Beta', async () => (await hold.promise, 'late'));
  const asking = call('Alpha', 'ask', { chat: 'Beta', message: 'x' });
  await h.waitFor(() => h.turns.some((t) => t.chat === 'Beta'), 'Beta to be asked');
  await put('{');
  hold.open();
  expect(await asking).toMatchObject({ isError: false, text: expect.stringContaining('late') });
});

describe('what the user does', () => {
  it('vendors, accounts, models and modes hold for a new chat and for every change of one', async () => {
    const { projectId } = await begin({ Old: 'Claude Work', Gem: 'Gemini' });
    await put({ vendors: ['claude'], accounts: [{ emailDomain: 'example.com', plan: 'Claude Max' }], models: ['son*'], askNothing: false });
    await expect(open(projectId, { accountId: h.account('Gemini').id, model: 'gemini-neon' })).rejects.toThrow("Refused: the company's rules allow only Claude, not Gemini.");
    await expect(open(projectId, { model: 'haiku' })).rejects.toThrow('Refused: the company\'s rules allow only the models son*, not "haiku".');
    await expect(open(projectId, { permissionMode: 'auto' })).rejects.toThrow("Refused: the company's rules do not allow the permission mode Auto.");
    expect((await open(projectId, { model: '' })).model).toBe('sonnet');
    await expect(h.cmd({ type: 'send', chatId: id('Gem'), text: 'hi' })).rejects.toThrow('allow only Claude, not Gemini');
    await expect(h.cmd({ type: 'restart_chat', chatId: id('Gem') })).rejects.toThrow();
    // The chat that was there asked nothing before.
    expect(h.chat('Old').permissionMode).toBe('accept_edits');
    expect(await notes('Old')).toContain("Accept edits instead of Auto: the company's rules do not allow the permission mode Auto.");
    await expect(h.cmd({ type: 'set_permission_mode', chatId: id('Old'), mode: 'auto' })).rejects.toThrow('do not allow the permission mode Auto');
    await expect(h.cmd({ type: 'set_model', chatId: id('Old'), model: 'haiku' })).rejects.toThrow('allow only the models son*');
    await h.cmd({ type: 'set_permission_mode', chatId: id('Old'), mode: 'manual' });
    await say('Old', 'hi');
  });

  it('an account counts by who is signed in, also when that changed outside the app, and not by a key in its place', async () => {
    const { projectId } = await begin({ Mine: 'Claude Personal' });
    h.claude.probeAs = { 'Claude Work': { email: 'ann@acme.com' }, 'Claude Personal': { email: 'ann@notacme.com' } };
    await h.engine.probeAccounts();
    await put({ accounts: [{ emailDomain: 'acme.com' }] });
    const why = 'Refused: the company\'s rules allow only accounts with a sign-in at acme.com, and "Claude Personal" is not one.';
    await expect(h.cmd({ type: 'send', chatId: id('Mine'), text: 'hi' })).rejects.toThrow(why);
    await h.cmd({ type: 'rename_account', accountId: h.account('Claude Personal').id, name: 'acme.com', look: h.account('Claude Personal').look });
    await expect(h.cmd({ type: 'send', chatId: id('Mine'), text: 'hi' })).rejects.toThrow('is not one');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    await expect(open(projectId)).rejects.toThrow('ANTHROPIC_API_KEY is set where this app was started, which Claude uses in place of the sign-in.');
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com.example.org');
    await expect(open(projectId)).rejects.toThrow('ANTHROPIC_BASE_URL is set where this app was started, which sends Claude to another server.');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com');
    vi.stubEnv('ANTHROPIC_DEFAULT_SONNET_MODEL', 'haiku');
    await put({ accounts: [{ emailDomain: 'acme.com' }], models: ['sonnet'] });
    await expect(open(projectId)).rejects.toThrow('allow only the models sonnet, and ANTHROPIC_DEFAULT_SONNET_MODEL is set where this app was started');
    vi.stubEnv('ANTHROPIC_DEFAULT_SONNET_MODEL', undefined);
    h.claude.probeAs = { 'Claude Work': { email: 'ann@home.org' } }; // signed in as somebody else, in a terminal
    later(2);
    await open(projectId, { name: 'Late' });
    await h.waitFor(() => h.chat('Late').state === 'crashed', 'the start to be refused');
    expect(h.claude.started.map((s) => s.name)).not.toContain('Late');
  });

  it('no account gets a name that the rules allow', async () => {
    await begin({}, { accounts: WITH_OLLAMA });
    await put({ accounts: [{ name: 'Ollama' }, { name: 'Claude Work' }] });
    const { id: accountId, look } = h.account('Claude Personal');
    const why = 'allow an account by the name "claude  WORK", so the app gives that name to no other one';
    await h.cmd({ type: 'rename_account', accountId: h.account('Claude Work').id, name: 'Office', look });
    await expect(h.cmd({ type: 'rename_account', accountId, name: 'claude  WORK', look })).rejects.toThrow(why);
    await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'claude  WORK', shareSettings: false, signIn: false })).rejects.toThrow(why);
    const choices = { settings: false, tools: false, sessions: false, separate: false };
    await expect(h.cmd({ type: 'apply_sharing', plans: [{ target: { newAccount: { provider: 'claude', name: 'claude  WORK' }, choices }, fingerprint: '' }] })).rejects.toThrow(why);
  });

  it('a chat from outside comes in only where it may, and as it may be', async () => {
    const { projectId } = await begin();
    await put({ vendors: ['claude'], models: ['haiku'], permissionModes: ['manual'] });
    h.claude.existing = [outside('Claude Work', 's-1', h.repo)];
    h.gemini.existing = [outside('Gemini', 'g-1', h.repo, null)];
    const { imported, failed } = await h.cmd<ImportChatsResult>({
      type: 'import_chats', projectId, taskId: null, items: [{ accountId: h.account('Claude Work').id, sessionId: 's-1' }, { accountId: h.account('Gemini').id, sessionId: 'g-1' }],
    });
    expect(failed.map((f) => f.error)).toEqual(["Refused: the company's rules allow only Claude, not Gemini."]);
    expect(imported).toMatchObject([{ model: 'haiku', permissionMode: 'manual' }]);
    expect(await notes('Chat s-1')).toContain('It continues on haiku: the company\'s rules allow only the models haiku, not "sonnet".');

    // A chat of the Claude app that ran on another account than the one of its folder, on which it would go on.
    await put({ moveToOtherAccount: false });
    h.claude.existing = [outside('Claude Work', 's-2', h.repo)];
    Object.assign(h.claude, { ranOn: async () => h.account('Claude Personal').id });
    const moved = await h.cmd<ImportChatsResult>({ type: 'import_chats', projectId, taskId: null, items: [{ accountId: h.account('Claude Work').id, sessionId: 's-2' }] });
    expect(moved.failed.map((f) => f.error)).toEqual(['"Chat s-2" runs on Claude Personal in the Claude app, and the company\'s rules do not let work move to another account.']);
  });

  it("the user's own rules cannot say yes where the company says no", async () => {
    const { projectId, taskId } = await begin({ Alpha: 'Claude Work', Gem: 'Gemini' }, { task: true });
    await put({ vendors: ['claude'], push: false, moveToOtherAccount: false });
    const task = emptyRuleSet({ level: 'task', taskId: taskId! });
    await expect(h.cmd({ type: 'set_rules', rules: { ...task, mayPublish: true } })).rejects.toThrow("Refused: the company's rules do not let chats push.");
    await expect(h.cmd({ type: 'set_rules', rules: { ...task, handover: { mode: 'order', accounts: [h.account('Claude Personal').id] } } })).rejects.toThrow('do not let work move to another account');
    await expect(h.cmd({ type: 'set_rules', rules: { ...task, defaults: { accountId: h.account('Gemini').id, model: null, effort: null } } })).rejects.toThrow('allow only Claude, not Gemini');
    await h.cmd({ type: 'set_rules', rules: { ...task, allowedProviders: ['claude', 'gemini'], text: 'Be brief.' } });
    await expect(h.cmd({ type: 'send', chatId: id('Gem'), text: 'hi' })).rejects.toThrow("the company's rules allow only Claude, not Gemini");
    expect(h.engine.rulesFor(projectId, taskId)).toMatchObject({ mayPublish: false, text: 'Be brief.' });
  });

  it('a rule for a folder holds for its worktrees, whatever the case of the path, and for a chat that came from there', async () => {
    const { projectId } = await begin();
    const root = path.join(h.dataDir, 'git', 'Bank');
    mkdirSync(root);
    const { repo } = makeRepo(root);
    const tree = path.join(h.dataDir, 'elsewhere');
    git(repo, 'worktree', 'add', '--quiet', tree);
    await put({ folders: [{ path: root.toLowerCase(), vendors: ['gemini'], push: false }] });
    const bank = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Bank', repoPath: repo, baseBranch: 'main' });
    await open(projectId); // another project: no rule
    const why = `Refused: the company's rules for ${root.toLowerCase()} allow only Gemini, not Claude.`;
    await expect(open(bank.id)).rejects.toThrow(why);
    h.claude.existing = [outside('Claude Work', 's-1', tree)];
    await expect(h.cmd({ type: 'continue_chat', projectId, taskId: null, accountId: h.account('Claude Work').id, sessionId: 's-1' })).rejects.toThrow(why);
    expect(h.engine.rulesFor(projectId, null).policy!.layers).toHaveLength(1);
  });
});

describe('what a chat does', () => {
  it('a chat opens another one only on what is allowed, and never with fewer questions; a local model is no way round', async () => {
    await begin({ Lead: 'Claude Work', Local: 'Ollama' }, { accounts: WITH_OLLAMA });
    await put({ vendors: ['claude'], models: ['haiku', 'sonnet'], permissionModes: [] });
    const openIt = (args: object, first?: () => void) => call('Lead', 'open_chat', { name: 'Kid', purpose: 'x', ...args }, first);
    expect((await openIt({ account: 'Ollama' })).text).toBe("Refused: the company's rules allow only Claude, not local models.");
    expect((await call('Lead', 'ask', { chat: 'Local', message: 'x' })).text).toContain("the company's rules allow only Claude, not local models");
    await put({ vendors: ['claude'], models: ['haiku'], permissionModes: [] });
    await expect(h.cmd({ type: 'send', chatId: id('Lead'), text: 'x' })).rejects.toThrow('not "sonnet"');
    await h.cmd({ type: 'set_model', chatId: id('Lead'), model: 'haiku' });
    expect((await openIt({ model: 'sonnet' })).text).toBe('Refused: the company\'s rules allow only the models haiku, not "sonnet".');
    // Also where the one that opens it asks less at that moment, as after Shift+Tab on its screen.
    expect((await openIt({}, () => void (h.chat('Lead').permissionMode = 'auto'))).isError).toBe(false);
    expect(h.chat('Kid')).toMatchObject({ model: 'haiku', permissionMode: 'manual' });
  });

  it('messages, master roles and moves stop at the account where the rules say so', async () => {
    await begin({ Alpha: 'Claude Work', Beta: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Beta', async () => (await hold.promise, 'late'));
    const asking = call('Alpha', 'ask', { chat: 'Beta', message: 'x' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Beta'), 'Beta to be asked');
    await put({ acrossAccounts: false, moveToOtherAccount: false });
    const why = "the company's rules do not let chats write to chats on another account";
    expect((await asking).text).toContain('The company\'s rules do not let chats write to chats on another account.');
    hold.open();
    for (const [tool, args] of [['ask', { chat: 'Beta', message: 'x' }], ['tell', { chat: id('Beta'), message: 'x' }], ['open_chat', { name: 'Kid', purpose: 'x', account: 'Claude Personal' }]] as const) {
      expect((await call('Alpha', tool, args)).text).toContain(why);
    }
    expect(h.engine.snapshot().setup!.chatsCrossAccount).toBe(false);
    await expect(h.cmd({ type: 'set_chats_cross_account', on: true })).rejects.toThrow(why);
    await expect(h.cmd({ type: 'hand_over_master', fromChatId: id('Alpha'), toChatId: id('Beta') })).rejects.toThrow(why);
    await expect(h.cmd({ type: 'move_chat_account', chatId: id('Alpha'), accountId: h.account('Claude Personal').id })).rejects.toThrow("Refused: the company's rules do not let work move to another account.");
    await put({ moveToOtherVendor: false });
    await expect(h.cmd({ type: 'move_chat_account', chatId: id('Alpha'), accountId: h.account('Gemini').id })).rejects.toThrow('do not let work move to another vendor');
    expect(h.engine.snapshot().setup!.chatsCrossAccount).toBe(true); // the user's own choice is as it was
    await h.cmd({ type: 'move_chat_account', chatId: id('Alpha'), accountId: h.account('Claude Personal').id });
  });

  it('what is chosen on its own screen is put back, and what waits for a chat that may not go on starts no turn', async () => {
    await begin({ Alpha: 'Claude Work', Beta: 'Claude Work' });
    await put({ models: ['sonnet'], askNothing: false });
    h.proc('Alpha').emit({ type: 'settings', permissionMode: 'auto', model: { id: 'haiku', label: null } });
    await h.waitFor(() => h.chat('Alpha').permissionMode === 'accept_edits' && h.chat('Alpha').model === 'sonnet', 'both to be put back');
    // Asked while it works; its model is taken from it before its next turn.
    const hold = gate();
    h.scripts.set('Beta', async () => (await hold.promise, 'done'));
    await h.cmd({ type: 'send', chatId: id('Beta'), text: 'go' });
    await h.holdForUser('Beta');
    const asking = call('Alpha', 'ask', { chat: 'Beta', message: 'more' });
    await h.waitFor(() => h.engine.snapshot().messages.some((m) => m.kind === 'ask' && m.status === 'queued'), 'the ask to wait');
    await put({ models: ['sonnet'], accounts: [{ name: 'Nobody' }] });
    hold.open();
    expect((await asking).text).toContain('allow only accounts with the name "Nobody"');
    expect(h.turns.filter((t) => t.chat === 'Beta')).toHaveLength(1);
    expect(await notes('Beta')).toContain("Did not start: the company's rules allow only accounts");
    expect(h.events.some((e) => e.type === 'notify' && e.title === 'Beta did not start')).toBe(true);
    // Nor can a turn be typed on its screen.
    const typed: string[] = [];
    h.engine.screens.started(id('Beta'), { size: { cols: 80, rows: 24 }, text: '', onData() {}, type: (d) => void typed.push(d), resize() {}, repaint() {} });
    await expect(h.cmd({ type: 'type_screen', chatId: id('Beta'), data: 'go on\r' })).rejects.toThrow('the name "Nobody"');
    expect(typed).toEqual([]);
  });
});

describe('a CLI that is behind the rules', () => {
  const byItself = () => {
    h.proc('Beta').emit({ type: 'typed', text: null });
    h.proc('Beta').emit({ type: 'works' });
  };
  const ends = (name: string) => h.proc(name).emit({ type: 'turn_end', resultText: 'more', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, contextTokens: 10, contextWindow: 1000 } });

  it('ends its turn, and begins none by itself on an account that is not allowed any more', async () => {
    await begin({ Beta: 'Claude Work' });
    byItself();
    expect(h.chat('Beta').state).toBe('working');
    await put({ vendors: ['gemini'] });
    expect(h.chat('Beta')).toMatchObject({ state: 'working', runs: 'plain' });
    ends('Beta');
    const cli = h.proc('Beta');
    byItself();
    expect(h.chat('Beta')).toMatchObject({ runs: null });
    expect(h.chat('Beta').state).not.toBe('working');
    await h.waitFor(() => cli.stopCalls, 'its CLI to end');
    expect(await notes('Beta')).toContain('Did not start: the company\'s rules allow only Gemini, not Claude.');
  });

  it('starts again before its next turn, also where a background task would keep it from that', async () => {
    await begin({ Beta: 'Claude Work', Ctl: 'Claude Work' });
    for (const name of ['Beta', 'Ctl']) Object.assign(h.proc(name), { setPermissionMode: async () => 'restart', canRestart: () => false });
    await put({ askNothing: false });
    await h.waitFor(() => h.chat('Beta').permissionMode === 'accept_edits' && h.chat('Ctl').permissionMode === 'accept_edits', 'the mode to be set');
    expect(h.claude.started).toHaveLength(2);
    await say('Beta', 'hi');
    expect(h.claude.started.at(-1)).toMatchObject({ name: 'Beta', options: { permissionMode: 'accept_edits' } });
    h.proc('Ctl').emit({ type: 'typed', text: null });
    await h.waitFor(() => h.claude.started.length === 4, 'the other one to start again');
    expect(h.claude.started.at(-1)).toMatchObject({ name: 'Ctl', options: { permissionMode: 'accept_edits' } });
  });

  it('learns that it may not push once it may work again, when another rule stopped it at the same time', async () => {
    await begin({ Beta: 'Claude Work' });
    await put({ models: ['haiku'], push: false });
    await h.cmd({ type: 'set_model', chatId: id('Beta'), model: 'haiku' });
    await say('Beta', 'hi');
    expect(h.claude.started.at(-1)!.options).toMatchObject({ model: 'haiku', forbids: { push: true } });
  });

  it('takes no typed work into a turn that may not go on, but an Esc and an answer to what it asks', async () => {
    await begin({ Beta: 'Claude Work' });
    const typed: string[] = [];
    h.engine.screens.started(id('Beta'), { size: { cols: 80, rows: 24 }, text: '', onData() {}, type: (d) => void typed.push(d), resize() {}, repaint() {} });
    const type = (data: string) => h.cmd({ type: 'type_screen', chatId: id('Beta'), data });
    byItself();
    await put({ vendors: ['gemini'] });
    await expect(type('and this\r')).rejects.toThrow('allow only Gemini, not Claude');
    await type('\x1b');
    h.proc('Beta').emit({ type: 'waits', why: 'It asks for your permission' });
    await type('1');
    expect(typed).toEqual(['\x1b', '1']);
  });
});

it('a chat of a folder with rules keeps them in a task of another project, and after a move to another account', async () => {
  const { projectId, taskId } = await begin({}, { task: true });
  const root = path.join(h.dataDir, 'git', 'Bank');
  mkdirSync(root);
  const { repo } = makeRepo(root);
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'app' }), mayPublish: true } });
  const session = { ...outside('Claude Work', 's-1', repo), title: 'Bank' };
  h.claude.existing = [session];
  await h.cmd({ type: 'import_chats', projectId, taskId, items: [{ accountId: h.account('Claude Work').id, sessionId: 's-1' }] });
  expect(h.chat('Bank').cwd).not.toBe(repo);
  await put({ folders: [{ path: root, vendors: ['claude'], permissionModes: ['manual'], push: false }] }); // also where they come later
  expect(h.chat('Bank').permissionMode).toBe('manual');
  await expect(h.cmd({ type: 'set_permission_mode', chatId: id('Bank'), mode: 'auto' })).rejects.toThrow(`the company's rules for ${root} do not allow the permission mode Auto`);
  await expect(h.cmd({ type: 'move_chat_account', chatId: id('Bank'), accountId: h.account('Gemini').id })).rejects.toThrow('allow only Claude, not Gemini');
  await h.cmd({ type: 'move_chat_account', chatId: id('Bank'), accountId: h.account('Claude Personal').id });
  await say('Bank', 'go on');
  expect(h.turns.at(-1)!.prompt).toContain('Only the user brings a branch into its base branch');
  expect(h.claude.started.at(-1)!.options).toMatchObject({ permissionMode: 'manual', forbids: { push: true, auto: true } });
});

it('a sign-in that was refused is asked for again, at most once a minute, and one that cannot be found out starts nothing', async () => {
  const { projectId } = await begin({ Beta: 'Claude Work' });
  await put({ note: 'Questions: it@acme.com.', accounts: [{ emailDomain: 'example.com' }] });
  h.claude.probeAs = { 'Claude Work': { email: 'ann@home.org' } };
  await h.engine.probeAccounts();
  const send = (text: string) => h.cmd({ type: 'send', chatId: id('Beta'), text });
  const why = 'and "Claude Work" is not one (Questions: it@acme.com).';
  await expect(send('one')).rejects.toThrow(why);
  h.claude.probeAs = {}; // signed in right again, in a terminal
  await expect(send('two')).rejects.toThrow(why); // asked just now
  later(2);
  await say('Beta', 'three');
  h.claude.probeFails.add('Claude Work');
  later(4);
  await open(projectId, { name: 'Late' });
  await h.waitFor(() => h.chat('Late').state === 'crashed', 'the start to be refused');
  expect(h.events.some((e) => e.type === 'notify' && e.body.includes('the app does not know who is signed in on "Claude Work"'))).toBe(true);
});

// A chat of a folder with these rules that codes in a task of another project.
async function bank(rules: object): Promise<{ root: string; taskId: string }> {
  const { projectId, taskId } = await begin({ Gem: 'Gemini' }, { task: true });
  const root = path.join(h.dataDir, 'git', 'Bank');
  mkdirSync(root);
  const { repo } = makeRepo(root);
  await put({ folders: [{ path: root, ...rules }] });
  h.claude.existing = [{ ...outside('Claude Work', 's-1', repo), title: 'Bank' }];
  await h.cmd({ type: 'import_chats', projectId, taskId, items: [{ accountId: h.account('Claude Work').id, sessionId: 's-1', coder: true }] });
  return { root, taskId: taskId! };
}

it('a chat that knows a folder with rules opens no other one past them, nor does one that it opened', async () => {
  const { root } = await bank({ vendors: ['claude'] });
  const no = `the company's rules for ${root} allow only Claude, not Gemini`;
  expect((await call('Bank', 'open_chat', { name: 'Kid', purpose: 'x', account: 'Gemini', reason: 'r' })).text).toBe(`Refused: ${no}.`);
  expect((await call('Bank', 'open_chat', { name: 'Kid', purpose: 'x', account: 'Claude Work', reason: 'r' })).isError).toBe(false);
  expect((await call('Kid', 'open_chat', { name: 'Grandkid', purpose: 'x', account: 'Gemini', reason: 'r' })).text).toBe(`Refused: ${no}.`);
});

it('what a chat takes along to another account does not say that it may push, where the company forbids it', async () => {
  const { taskId } = await bank({ push: false });
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'task', taskId }), mayPublish: true } });
  await say('Bank', 'hello');
  await h.cmd({ type: 'move_chat_account', chatId: id('Bank'), accountId: h.account('Gemini').id });
  await say('Bank', 'go on');
  const { prompt } = h.turns.filter((t) => t.chat === 'Bank').at(-1)!;
  expect(prompt).toContain('Only the user brings a branch into its base branch.');
  expect(prompt).not.toContain('allows it to push');
});

it('at a limit it says that the company forbids the move, where nothing else does', async () => {
  await begin({ Alpha: 'Claude Work' });
  await h.cmd({ type: 'set_rules', rules: { ...emptyRuleSet({ level: 'app' }), handover: { mode: 'order', accounts: [h.account('Claude Personal').id] } } });
  await put({ moveToOtherAccount: false });
  h.scripts.set('Alpha', (_p, ctx) => (ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' }), ''));
  await h.cmd({ type: 'send', chatId: id('Alpha'), text: 'work' });
  await h.waitFor(() => h.chat('Alpha').state === 'account_limit', 'the limit');
  await h.waitFor(() => h.events.some((e) => e.type === 'notify' && e.body.includes("The company's rules do not let work move to another account")), 'the reason');
  expect(await notes('Alpha')).not.toContain('No allowed account');
});

it('what is changed in the app\'s own data counts for nothing at the next start', async () => {
  const { projectId, taskId } = await begin({ Alpha: 'Claude Work', Gem: 'Gemini' }, { task: true });
  const { dataDir } = h;
  const was = structuredClone([h.chat('Alpha'), h.chat('Gem')]);
  await h.close(true);
  write({ vendors: ['claude'], models: ['sonnet'], askNothing: false, push: false, acrossAccounts: false }, dataDir);
  const store = new Store(dataDir);
  store.putRules({ ...emptyRuleSet({ level: 'app' }), allowedProviders: ['gemini', 'claude'], mayPublish: true });
  store.putSetting('chatsCrossAccount', 'true');
  store.putChat({ ...was[0]!, permissionMode: 'auto', model: 'haiku' });
  store.close();
  h = await startHarness({ dataDir });
  expect(h.chat('Alpha').permissionMode).toBe('accept_edits');
  expect(h.engine.rulesFor(projectId, taskId).mayPublish).toBe(false);
  expect(h.engine.snapshot().setup!.chatsCrossAccount).toBe(false);
  await expect(h.cmd({ type: 'send', chatId: id('Alpha'), text: 'hi' })).rejects.toThrow('allow only the models sonnet, not "haiku"');
  await expect(h.cmd({ type: 'send', chatId: id('Gem'), text: 'hi' })).rejects.toThrow('allow only Claude, not Gemini');
  await h.cmd({ type: 'set_model', chatId: id('Alpha'), model: 'sonnet' });
  await say('Alpha', 'hi');
  expect(h.claude.started.at(-1)!.options).toMatchObject({ permissionMode: 'accept_edits', forbids: { push: true, auto: true } });
});
