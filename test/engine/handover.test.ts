// The limit of an account cuts a coder in the middle of its work, and another vendor goes on with it: what the first prompt
// there says, from the app's records and from git. How the summary is written stands in src/engine/handover.test.ts.
import { appendFileSync, chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountEntry } from '../../src/engine/accounts.js';
import { claudeConfigRoot, encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { logOf } from '../../src/engine/adapters/gemini-log.js';
import { geminiOpenElsewhereIds } from '../../src/engine/adapters/gemini-presence.js';
import type { Store } from '../../src/engine/store.js';
import type { Chat, TranscriptItem } from '../../src/shared/protocol.js';
import { gate, git, killedNow, startHarness, type Harness, type TurnContext } from './harness.js';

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
  // A chat with a session on the first of three accounts. fileOf: its file on each of them. logOn: what grows with each turn,
  // which for Claude is that file.
  const chatWithSession = async (provider: 'claude' | 'gemini') => {
    const dirs = provider === 'claude' ? [null, '~/.claude-personal', '~/.claude-third'] : [null, '~/.gemini-b', '~/.gemini-c'];
    const accounts: AccountEntry[] = [
      { name: 'First', provider, configDir: null, look: { color: 'blue', icon: 'briefcase' } },
      { name: 'Second', provider, configDir: dirs[1]!, look: { color: 'orange', icon: 'person' } },
      { name: 'Third', provider, configDir: dirs[2]!, look: { color: 'green', icon: 'star' } },
    ];
    h = await startHarness({ accounts });
    await h.setup({ Mover: 'First' });
    await says('hello');
    const { id: chatId, cwd, sessionId } = h.chat('Mover');
    const cli = (n: number) => path.join(h.dataDir, dirs[n]?.slice(2) ?? '', '.gemini/antigravity-cli');
    const fileOf = (n: 0 | 1 | 2) =>
      provider === 'claude'
        ? path.join(claudeConfigRoot({ configDir: dirs[n]! }, h.dataDir), 'projects', encodeClaudeFolder(cwd), `${sessionId}.jsonl`)
        : path.join(cli(n), 'conversations', `${sessionId}.db`);
    const logOn = (n: 0 | 1 | 2) => (provider === 'claude' ? fileOf(n) : logOf(path.join(cli(n), 'brain'), sessionId!));
    for (const file of [fileOf(0), logOn(0)]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'hello' } })}\n`);
    }
    const moves = (to: 'First' | 'Second' | 'Third') => h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account(to).id });
    return { chatId, accounts, fileOf, logOn, moves };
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

  // From the store: the window reads none of a chat that was removed.
  const notes = (chatId: string) =>
    (h.engine as unknown as { store: Store }).store.lastTranscriptEvents(chatId, 100).flatMap(({ item }) => (item.type === 'note' ? [item.text] : []));

  it.each([...(['claude', 'gemini'] as const).flatMap((p) => [[p, 'fresh', 'is alone'], [p, 'fresh', 'went on'], [p, 'move', 'went on']] as const), ['claude', 'remove', 'went on']] as const)(
    'keeps a copy that may hold more than the original, and says once where it is (%s, %s, the copy %s)',
    async (provider, way, how) => {
      const { chatId, fileOf, logOn, moves } = await chatWithSession(provider);
      const original = readFileSync(logOn(0), 'utf8');
      await moves('Second');
      if (how === 'went on') appendFileSync(logOn(1), 'said outside the app\n');
      else for (const file of [fileOf(0), logOn(0)]) rmSync(file, { force: true });
      const copy = [fileOf(1), logOn(1)].map((f) => readFileSync(f, 'utf8'));
      if (way === 'move') await moves('Third');
      else await h.cmd({ type: way === 'fresh' ? 'start_fresh_chat' : 'remove_chat', chatId });
      const stays = () => expect([fileOf(1), logOn(1)].map((f) => readFileSync(f, 'utf8'))).toEqual(copy);
      stays();
      const said = () => notes(chatId).filter((t) => t.includes(fileOf(1)));
      expect(said()).toHaveLength(1);
      if (way !== 'move') return;
      // It went on from the original, and the way back is open.
      expect([h.chat('Mover').moved?.mode, readFileSync(logOn(2), 'utf8')]).toEqual(['fork', original]);
      await says('work there');
      await moves('Second');
      await says('and back');
      expect(h.chat('Mover').accountId).toBe(h.account('Second').id);
      stays();
      expect(said()).toHaveLength(1);
    },
  );

  it('leaves the older copy where it was set aside when the copy in its place stays, and says where (gemini)', async () => {
    const { chatId, fileOf, logOn, moves } = await chatWithSession('gemini');
    writeFileSync(`${fileOf(0)}-wal`, 'older');
    await moves('Second');
    await says('work there');
    await moves('First');
    appendFileSync(logOn(0), 'said outside the app\n');
    await h.cmd({ type: 'start_fresh_chat', chatId });
    expect([existsSync(fileOf(0)), existsSync(`${fileOf(0)}-wal`)]).toEqual([true, false]);
    const aside = readdirSync(path.dirname(fileOf(0))).filter((f) => f.includes('aside')).sort();
    expect(aside.map((f) => path.extname(f))).toEqual(['.db', '.db-wal']);
    expect(notes(chatId).filter((t) => t.includes(path.join(path.dirname(fileOf(0)), aside[0]!)))).toHaveLength(1);
  });

  it('moves an imported chat from the original when a copy that stays lies beside it on the same account', async () => {
    h = await startHarness({
      accounts: [
        { name: 'First', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Second', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
      ],
    });
    const { projectId, taskId } = await h.setup({}, { task: true });
    const [first, second] = [h.account('First').id, h.account('Second').id];
    const fileIn = (configDir: string | null, cwd: string) => path.join(claudeConfigRoot({ configDir }, h.dataDir), 'projects', encodeClaudeFolder(cwd), 'outside.jsonl');
    const original = fileIn(null, h.repo);
    mkdirSync(path.dirname(original), { recursive: true });
    writeFileSync(original, `${JSON.stringify({ type: 'user', cwd: h.repo, message: { role: 'user', content: 'hello' } })}\n`);
    h.claude.existing.push({ accountId: first, sessionId: 'outside', cwd: h.repo, title: 'Mover', model: 'sonnet', lastUsedAt: '2026-12-19T00:00:00Z', openElsewhere: false });
    await h.cmd({ type: 'import_chats', projectId, taskId, items: [{ accountId: first, sessionId: 'outside', coder: true }] });
    const { id: chatId, cwd } = h.chat('Mover');
    const copy = fileIn(null, realpathSync(cwd));
    expect(existsSync(copy)).toBe(true);
    appendFileSync(copy, 'said outside the app\n');
    await h.cmd({ type: 'move_chat_account', chatId, accountId: second });
    expect(existsSync(copy)).toBe(true);
    expect(readFileSync(fileIn('~/.claude-personal', realpathSync(cwd)), 'utf8')).toBe(readFileSync(original, 'utf8'));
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

  it('takes messages at once after a move, as only the app wrote the copy, and is read only when somebody else goes on with it (gemini)', async () => {
    const { chatId, fileOf, logOn, moves } = await chatWithSession('gemini');
    h.gemini.openElsewhereIds = (account, ids, opts) => geminiOpenElsewhereIds(account, h.dataDir, ids, opts);
    const engine = h.engine as unknown as { codeFacts(): Promise<undefined> };
    const slow = vi.spyOn(engine, 'codeFacts').mockImplementation(() => new Promise((r) => setTimeout(r, 1_200))); // the copy comes that long after the end of its CLI
    await moves('Second');
    writeFileSync(fileOf(1), readFileSync(fileOf(1), 'utf8').toUpperCase()); // any agy of that account tidies a new database there: as long, other pages, a new time
    await says('work there');
    // At a limit it goes on by itself with the message that was cut.
    const all = { scope: { level: 'app' as const }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, text: '' };
    await h.cmd({ type: 'set_rules', rules: { ...all, handover: { mode: 'order', accounts: [h.account('First').id] } } });
    h.scripts.set('Mover', (_, ctx) => {
      if (h.chat('Mover').accountId === h.account('First').id) return 'back';
      ctx.emit({ type: 'account_limit', resetsAt: FAR });
      return '';
    });
    await h.cmd({ type: 'send', chatId, text: 'more' });
    await h.waitFor(() => h.chat('Mover').openElsewhere || h.turns.at(-1)?.result === 'back', 'it went on');
    expect(h.chat('Mover')).toMatchObject({ openElsewhere: false, accountId: h.account('First').id });
    await h.waitFor(() => h.chat('Mover').state === 'finished_unread', 'its turn is over');
    slow.mockResolvedValue(undefined);
    await moves('Third');
    appendFileSync(logOn(2), 'said outside the app\n');
    await expect(says('and here')).rejects.toThrow('open elsewhere');
  });

  it.each(['a turn', 'the middle of a turn', 'a turn, and somebody went on with it'])('takes messages at once when the app starts again right after %s, unless an agy outside used it (gemini)', async (after) => {
    const { chatId, accounts, fileOf, logOn } = await chatWithSession('gemini');
    if (after === 'the middle of a turn') {
      h.scripts.set('Mover', () => new Promise(() => {}));
      await h.cmd({ type: 'send', chatId, text: 'long work' });
      await h.waitFor(() => h.turns.at(-1)?.prompt.includes('long work'), 'it works');
    }
    await new Promise((r) => setTimeout(r, 1_200)); // agy writes its database that long after its last line
    writeFileSync(fileOf(0), 'its last pages');
    if (after === 'the middle of a turn') appendFileSync(logOn(0), 'a step\n');
    const [dataDir, log] = [h.dataDir, logOn(0)];
    await h.close(true);
    const soon = new Date(Date.now() + 2_000); // past the second that is granted to the app's own CLI
    utimesSync(fileOf(0), soon, soon); // any agy of the account may tidy it
    if (after.includes('somebody')) utimesSync(log, soon, soon);
    h = await startHarness({ accounts, dataDir });
    h.gemini.openElsewhereIds = (account, ids, opts) => geminiOpenElsewhereIds(account, dataDir, ids, opts);
    if (after.includes('somebody')) await expect(says('go on')).rejects.toThrow('open elsewhere');
    else expect(await says('go on')).toContain('go on');
  });

  it.each(['as it was made', 'gone on with', 'another file', 'where the app cannot look', 'where it cannot write'] as const)('the next engine takes back the copy of a move that a hard end cut (claude, the copy %s)', async (how) => {
    const { chatId, accounts, fileOf, moves } = await chatWithSession('claude');
    const [original, copy, kept] = [fileOf(0), fileOf(1), path.join(h.dataDir, 'kept')];
    const died = h;
    let left = '';
    const engine = h.engine as unknown as { releaseLocalSlot(chatId: string, accountId?: string): void };
    vi.spyOn(engine, 'releaseLocalSlot').mockImplementation((_, accountId) => {
      if (!accountId) return;
      left = killedNow(died); // the last step before the move is written down
      linkSync(copy, kept);
      throw new Error('killed');
    });
    await expect(moves('Second')).rejects.toThrow('killed');
    if (how === 'another file') copyFileSync(kept, copy);
    else linkSync(kept, copy); // this engine took it back, a killed one does not
    if (how === 'gone on with') appendFileSync(copy, 'said outside the app\n');
    const locked = { 'where the app cannot look': 0o000, 'where it cannot write': 0o500 }[how as string];
    if (locked !== undefined) chmodSync(path.dirname(copy), locked);
    try {
      h = await startHarness({ accounts, dataDir: left, home: died.dataDir });
      if (locked !== undefined) {
        await h.close(true);
        h = await startHarness({ accounts, dataDir: left, home: died.dataDir }); // nor does it stop the start after that
        chmodSync(path.dirname(copy), 0o700);
      }
      const back = how === 'as it was made';
      expect([existsSync(original), existsSync(copy)]).toEqual([true, !back]);
      expect(notes(chatId).filter((t) => t.includes(copy))).toHaveLength(how === 'as it was made' || how === 'another file' ? 0 : 1);
      const moved = await h.cmd<Chat>({ type: 'move_chat_account', chatId, accountId: h.account('Second').id });
      expect(moved.moved?.mode).toBe(back ? 'fork' : 'brief');
    } finally {
      chmodSync(path.dirname(copy), 0o700);
      await died.close();
    }
  });
});
