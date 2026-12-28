// The limit of an account cuts a coder in the middle of its work, and another vendor goes on with it: what the first prompt
// there says, from the app's records and from git. How the summary is written stands in src/engine/handover.test.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeConfigRoot, encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import type { Chat, TranscriptItem } from '../../src/shared/protocol.js';
import { gate, git, startHarness, type Harness, type TurnContext } from './harness.js';

const FAR = '2099-01-01T00:00:00Z';
let h: Harness;
afterEach(() => h.close());

it('a coder cut at its limit goes on with another vendor, and back, with what was asked, done and left open', async () => {
  h = await startHarness({
    accounts: [
      { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
      { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
      { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
    ],
  });
  const { projectId, taskId } = await h.setup({}, { task: true });
  const [work, personal, gemini] = ['Claude Work', 'Claude Personal', 'Gemini'].map((n) => h.account(n).id) as [string, string, string];
  await h.cmd({
    type: 'set_rules',
    rules: {
      scope: { level: 'app' }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null },
      mayPublish: null, maxChatAgeMinutes: null, handover: { mode: 'order', accounts: [gemini, personal] }, text: 'No new dependency.',
    },
  });
  const { id: chatId, cwd } = await h.cmd<Chat>({
    type: 'open_chat', projectId, taskId, parentId: null, name: 'Coder', accountId: work, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: true,
  });
  await h.waitFor(() => h.chat('Coder').state === 'idle', 'the coder started');

  const item = (ctx: TurnContext, i: TranscriptItem) => ctx.emit({ type: 'item', item: i });
  const run = (ctx: TurnContext, callId: string, command: string, text: string | null) => {
    item(ctx, { type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null });
    if (text !== null) item(ctx, { type: 'tool_result', callId, ok: true, text });
  };
  h.scripts.set('Coder', async (prompt, ctx) => {
    if (prompt.endsWith('add coupons')) {
      writeFileSync(path.join(cwd, 'coupon.ts'), 'cents\n');
      git(cwd, 'add', '.');
      git(cwd, 'commit', '--quiet', '-m', 'Add coupons in cents');
      return 'Coupons are in.';
    }
    if (h.chat('Coder').accountId === personal) return 'all done';
    ctx.emit({ type: 'works' });
    if (h.chat('Coder').accountId === work) {
      const file = path.join(cwd, 'page.ts');
      writeFileSync(file, 'line\n');
      item(ctx, { type: 'tool_call', callId: 'e1', name: 'Write', input: { file_path: file }, subagentOf: null });
      item(ctx, { type: 'tool_result', callId: 'e1', ok: true, text: 'written' });
      run(ctx, 'c1', 'git push', null);
    } else {
      run(ctx, 'c2', 'npm test', 'Tests 3 passed');
    }
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
    return '';
  });
  for (const text of ['add coupons', 'satır toplamın üstünde olsun']) {
    await h.cmd({ type: 'send', chatId, text });
    await h.waitFor(() => h.turns.some((t) => t.prompt.endsWith(text) && t.result !== null), text);
  }
  await h.waitFor(() => h.turns.some((t) => t.result === 'all done'), 'it went on twice');

  const [onGemini, back] = h.turns.slice(2).map((t) => t.prompt) as [string, string];
  for (const prompt of [onGemini, back]) {
    expect(prompt).toMatch(/first order, .*: add coupons\n[^]*newest, .*: satır toplamın üstünde olsun/);
    expect(prompt).toMatch(/Not committed \(1\): page\.ts\n.*Commits that exist already and origin\/main lacks .*"\w+ Add coupons in cents"\n/);
    expect(prompt).toMatch(/was cut in the middle by the limit[^]*from the user: "satır toplamın üstünde olsun"/);
    expect(prompt).toContain('Begun, and not known whether it was done: Running git push');
    expect(prompt).toContain("The user's rules for the app's chats: No new dependency.");
    expect(prompt).toMatch(/Continue from where you left off without repeating work you already finished, and finish your reply\.$/);
  }
  expect(onGemini).not.toContain('npm test');
  expect(back).toContain('`npm test`: ended without an error. It printed last: "Tests 3 passed"');
  expect(h.turns).toHaveLength(4);
});

describe('a chat that moves with its session', () => {
  // A chat with a session on the first of two accounts. fileOf: its file on either of them.
  const chatWithSession = async (provider: 'claude' | 'gemini') => {
    const second = provider === 'claude' ? '~/.claude-personal' : '~/.gemini-b';
    h = await startHarness({
      accounts: [
        { name: 'First', provider, configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Second', provider, configDir: second, look: { color: 'orange', icon: 'person' } },
      ],
    });
    await h.setup({ Mover: 'First' });
    await says('hello');
    const { id: chatId, cwd, sessionId } = h.chat('Mover');
    const fileOf = (n: 0 | 1) =>
      provider === 'claude'
        ? path.join(claudeConfigRoot({ configDir: n ? second : null }, h.dataDir), 'projects', encodeClaudeFolder(cwd), `${sessionId}.jsonl`)
        : path.join(n ? path.join(h.dataDir, second.slice(2)) : h.dataDir, '.gemini/antigravity-cli/conversations', `${sessionId}.db`);
    mkdirSync(path.dirname(fileOf(0)), { recursive: true });
    writeFileSync(fileOf(0), `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'hello' } })}\n`);
    const moves = (to: 'First' | 'Second') => h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account(to).id });
    return { chatId, fileOf, moves };
  };
  const says = async (text: string) => {
    await h.cmd({ type: 'send', chatId: h.chat('Mover').id, text });
    return (await h.waitFor(() => h.turns.find((t) => t.prompt.includes(text) && t.result !== null && h.chat('Mover').state === 'finished_unread'), text)).prompt;
  };

  it.each(['claude', 'gemini'] as const)('takes the copy back when the move fails, so that the next one copies it (%s)', async (provider) => {
    const { fileOf, moves } = await chatWithSession(provider);
    const engine = h.engine as unknown as { releaseLocalSlot(chatId: string, accountId?: string): void };
    const breaks = vi.spyOn(engine, 'releaseLocalSlot').mockImplementation((_, accountId) => {
      if (accountId) throw new Error('it broke'); // the last step before the move is written down
    });
    await expect(moves('Second')).rejects.toThrow('it broke');
    breaks.mockRestore();
    expect([existsSync(fileOf(0)), existsSync(fileOf(1)), h.chat('Mover').accountId]).toEqual([true, false, h.account('First').id]);
    expect((await moves('Second')).moved?.mode).toBe('fork');
    expect(existsSync(fileOf(1))).toBe(true);
  });

  it('starts fresh before its first turn there: the copy goes, and the summary names the original (claude)', async () => {
    const { chatId, fileOf, moves } = await chatWithSession('claude');
    await moves('Second');
    expect(existsSync(fileOf(1))).toBe(true);
    await h.cmd({ type: 'start_fresh_chat', chatId });
    expect([existsSync(fileOf(0)), existsSync(fileOf(1))]).toEqual([true, false]);
    expect(await says('go on')).toContain(fileOf(0));
  });

  it('starts fresh before its first turn there: the older copy that lay there is back (gemini)', async () => {
    const { chatId, fileOf, moves } = await chatWithSession('gemini');
    const older = readFileSync(fileOf(0), 'utf8');
    await moves('Second');
    await says('work there');
    writeFileSync(fileOf(1), 'newer');
    await moves('First');
    expect(readFileSync(fileOf(0), 'utf8')).toBe('newer');
    await h.cmd({ type: 'start_fresh_chat', chatId });
    expect([readFileSync(fileOf(0), 'utf8'), readFileSync(fileOf(1), 'utf8')]).toEqual([older, 'newer']);
    expect(readdirSync(path.dirname(fileOf(0)))).toEqual([path.basename(fileOf(0))]);
  });

  it('does not start fresh in the middle of a move that began while it looked', async () => {
    const { chatId, fileOf, moves } = await chatWithSession('claude');
    const engine = h.engine as unknown as { stillOpenElsewhere(): Promise<boolean>; codeFacts(): Promise<undefined> };
    const began = gate();
    vi.spyOn(engine, 'stillOpenElsewhere').mockImplementationOnce(async () => (await began.promise, false));
    const fresh = h.cmd({ type: 'start_fresh_chat', chatId }).then(() => 'started', (e: Error) => e.message);
    vi.spyOn(engine, 'codeFacts').mockImplementationOnce(async () => (began.open(), await fresh, undefined)); // the move is at work
    await moves('Second');
    expect(await fresh).toBe('"Mover" is already moving.');
    expect(existsSync(fileOf(1))).toBe(true);
    expect(h.chat('Mover').moved?.mode).toBe('fork');
  });
});
