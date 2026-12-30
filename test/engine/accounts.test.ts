// Finding, adding, removing, sharing and separating accounts, in made-up home folders.
import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccountSharingChoices, Chat, Task } from '../../src/shared/protocol.js';
import { loadAccountEntries, normalizedAccountKey, parseHiddenAccounts, parseRemovedAccounts, unusableAccountFolders } from '../../src/engine/accounts.js';
import type { AccountProbe } from '../../src/engine/adapters/types.js';
import { syncSecondaryGeminiConfig } from '../../src/engine/adapters/gemini-common.js';
import { Store } from '../../src/engine/store.js';
import { fakeAuthProcess, startHarness, type Harness } from './harness.js';

let h: Harness;
const dirs: string[] = [];
afterEach(async () => {
  await h?.close().catch(() => {});
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const temp = () => (dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-accounts-'))), dirs.at(-1)!);
const write = (file: string, text: string) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

// As src/engine/main.ts starts the engine: accounts.json, plus what is found, less what the user removed.
const start = async (home: string, dataDir: string) => {
  const store = new Store(dataDir);
  const hidden = new Set([...parseHiddenAccounts(store.setting('hiddenAccounts')), ...parseRemovedAccounts(store.setting('removedAccounts')).map((r) => normalizedAccountKey(r, home))]);
  store.close();
  h = await startHarness({ home, dataDir, accounts: loadAccountEntries(dataDir, home, '', hidden), rescanAccounts: (keys) => loadAccountEntries(dataDir, home, '', keys) });
};
const restart = async (home: string, dataDir: string) => (await h.close(true), start(home, dataDir));
const names = () => h.engine.snapshot().accounts.map((a) => a.name);
const say = (chatId: string) => h.cmd({ type: 'send', chatId, text: 'hi' }).then(() => 'taken', (e: Error) => e.message);

type Target = ({ accountId: string } | { newAccount: { provider: 'claude' | 'gemini'; name: string } }) & { choices: AccountSharingChoices };
const target = (who: string | { provider: 'claude' | 'gemini'; name: string }, choices: Partial<AccountSharingChoices> = {}): Target => ({
  ...(typeof who === 'string' ? { accountId: h.account(who).id } : { newAccount: who }),
  choices: { settings: false, tools: false, sessions: false, separate: false, ...choices },
});
const separate = () => Object.fromEntries(h.engine.snapshot().accounts.map((a) => [a.name, h.engine.setupState().accounts[a.id]!.separate]));
const plan = (...targets: Target[]) => h.cmd<{ fingerprint: string; ruleNotes: string[] }[]>({ type: 'plan_sharing', targets });
const apply = async (...targets: Target[]) => {
  const plans = await plan(...targets);
  return h.cmd<{ ok: boolean; error?: string }>({ type: 'apply_sharing', plans: targets.map((t, i) => ({ target: t, fingerprint: plans[i]!.fingerprint })) });
};

// A chat on the main account that asks one on Claude Work, which is kept separate.
const walled = async (home: string, data: string) => {
  fs.mkdirSync(path.join(home, '.claude'));
  write(path.join(home, '.claude-work', '.claude.json'), '{}');
  await start(home, data);
  await h.setup({ Boss: 'Claude', Worker: 'Claude Work' });
  expect(await apply(target('Claude Work', { separate: true }))).toMatchObject({ ok: true });
};
const ask = async () => {
  h.scripts.set('Worker', () => 'the client secret');
  h.scripts.set('Boss', async (_p, ctx) => (await ctx.call('ask', { chat: 'Worker', message: 'what do you know?' })).text);
  const before = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat('Boss').id, text: 'go' });
  return h.waitFor(() => h.turns.slice(before).find((t) => t.chat === 'Boss' && t.result !== null)?.result, 'the ask is over');
};

it('Keep separate holds when the account\'s folder is moved behind a link, until the user turns it off', async () => {
  const [home, data] = [temp(), temp()];
  await walled(home, data);
  expect(await ask()).not.toContain('the client secret');

  fs.mkdirSync(path.join(home, 'dotfiles'));
  fs.renameSync(path.join(home, '.claude-work'), path.join(home, 'dotfiles', 'claude-work'));
  fs.symlinkSync(path.join(home, 'dotfiles', 'claude-work'), path.join(home, '.claude-work'));
  const state = () => h.engine.setupState().accounts[h.account('Claude Work').id]!.separate;
  expect([await ask(), state()]).toEqual([expect.not.stringContaining('the client secret'), true]);
  const file = path.join(data, 'accounts.json');
  fs.writeFileSync(file, read(file)!.replace(path.join(home, '.claude-work'), path.join(home, 'dotfiles', 'claude-work')));
  await restart(home, data);
  expect([await ask(), state()]).toEqual([expect.not.stringContaining('the client secret'), true]);

  expect(await apply(target('Claude Work'))).toMatchObject({ ok: true });
  expect([await ask(), state()]).toEqual([expect.stringContaining('the client secret'), false]);
});

it('Keep separate is not ended by a new account of the same name, nor by Remove and adding it again', async () => {
  const [home, data] = [temp(), temp()];
  await walled(home, data);
  write(path.join(home, '.claude', 'CLAUDE.md'), 'main');
  const linked = () => fs.existsSync(path.join(home, '.claude-work', 'CLAUDE.md'));
  // As the guide sends it: every account as it is, then the queued one with its defaults.
  const queued = [target('Claude'), target('Claude Work', { separate: true }), target({ provider: 'claude', name: 'Claude Work' }, { settings: true })];
  await expect(plan(...queued)).rejects.toThrow('Another account is already called "Claude Work"');
  await expect(h.cmd({ type: 'apply_sharing', plans: queued.map((t) => ({ target: t, fingerprint: '' })) })).rejects.toThrow('Another account is already called "Claude Work"');
  expect([await ask(), linked()]).toEqual([expect.not.stringContaining('the client secret'), false]);

  await h.cmd({ type: 'remove_chat', chatId: h.chat('Worker').id });
  await h.cmd({ type: 'remove_account', accountId: h.account('Claude Work').id });
  const again = target({ provider: 'claude', name: 'Work' }, { settings: true });
  expect((await plan(again))[0]!.ruleNotes.join()).toContain('Keep separate: files,');
  expect(await apply(again)).toMatchObject({ ok: true });
  expect([h.engine.setupState().accounts[h.account('Work').id]!.separate, linked()]).toEqual([true, false]);
});

it('another login in a new folder of the old name does not come behind the wall of the one that moved', async () => {
  const [home, data] = [temp(), temp()];
  await walled(home, data);
  const [old, moved] = [path.join(home, '.claude-work'), path.join(home, 'dotfiles', 'claude-work')];
  fs.mkdirSync(path.join(home, 'dotfiles'));
  fs.renameSync(old, moved);
  const file = path.join(data, 'accounts.json');
  fs.symlinkSync(moved, old);
  fs.writeFileSync(file, read(file)!.replace(old, moved));
  await restart(home, data);
  fs.unlinkSync(old);
  write(path.join(old, '.claude.json'), '{}');
  await h.cmd({ type: 'rescan_accounts' });
  expect(separate()).toEqual({ Claude: false, 'Claude Work': true, 'Claude Work 2': false });
});

it('of two accounts on one folder, the wall stays at both when the folder of the one that has it becomes another', async () => {
  const [home, data] = [temp(), temp()];
  fs.mkdirSync(path.join(home, '.claude'));
  const [work, job, other] = ['.claude-work', '.claude-job', 'other'].map((n) => path.join(home, n)) as [string, string, string];
  for (const dir of [work, other]) write(path.join(dir, '.claude.json'), '{}');
  fs.symlinkSync(work, job);
  const lines = [['Claude', null], ['Claude Work', work], ['Job', job]].map(([name, configDir]) => ({ name, provider: 'claude', configDir }));
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify(lines));
  await start(home, data);
  await apply(target('Job', { separate: true }));
  const walls = { Claude: false, 'Claude Work': true, Job: true };
  expect(separate()).toEqual(walls);
  fs.unlinkSync(job);
  fs.symlinkSync(other, job);
  await h.cmd({ type: 'rescan_accounts' });
  expect(separate()).toEqual(walls);
});

it('a new account in the folder of several lost ones is separate when any of them was', async () => {
  const [home, data] = [temp(), temp()];
  await walled(home, data);
  const work = h.account('Claude Work');
  await h.close(true);
  const store = new Store(data);
  store.putAccount('claude:~/.claude-work/', work);
  store.putAccount('claude:~/.claude-work', { ...work, id: 'later' });
  const [record] = Object.values(JSON.parse(store.setting('sharingConsent')!).accounts);
  store.putSetting('sharingConsent', JSON.stringify({ accounts: { [`id:${work.id}`]: record } }));
  store.close();
  const [dir, aside] = [path.join(home, '.claude-work'), path.join(home, 'aside')];
  fs.renameSync(dir, aside);
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify([{ name: 'Claude', provider: 'claude', configDir: null }]));
  await start(home, data);
  fs.renameSync(aside, dir);
  const again = target({ provider: 'claude', name: 'Work' });
  expect((await plan(again))[0]!.ruleNotes.join()).toContain('Keep separate: files,');
  await apply(again);
  expect(separate()).toEqual({ Claude: false, Work: true });
});

it('Apply is refused when a wall was turned on after the review, and the new review says that it would go off', async () => {
  const [home, data] = [temp(), temp()];
  fs.mkdirSync(path.join(home, '.claude'));
  write(path.join(home, '.claude-work', '.claude.json'), '{}');
  await start(home, data);
  const old = target('Claude Work');
  const go = (fingerprint: string) => h.cmd<{ ok: boolean; stale?: boolean; plans: { fingerprint: string; ruleNotes: string[] }[] }>({ type: 'apply_sharing', plans: [{ target: old, fingerprint }] });
  const [reviewed] = await plan(old);
  await apply(target('Claude Work', { separate: true })); // in a second window
  const refused = await go(reviewed!.fingerprint);
  expect(refused).toMatchObject({ ok: false, stale: true, plans: [{ ruleNotes: [expect.stringContaining('Keep separate: off')] }] });
  expect(separate()).toMatchObject({ 'Claude Work': true });
  expect(await go(refused.plans[0]!.fingerprint)).toMatchObject({ ok: true });
  expect(separate()).toMatchObject({ 'Claude Work': false });
});

it('Keep separate on the main account says which accounts go on reading its files, and does not call these walled off', async () => {
  const [home, data] = [temp(), temp()];
  for (const f of ['settings.json', 'CLAUDE.md', '.claude.json']) write(path.join(home, '.claude', f), '{}');
  write(path.join(home, '.claude-personal', '.claude.json'), '{}');
  await start(home, data);
  await apply(target('Claude Personal', { settings: true }));
  const main = target('Claude', { separate: true });
  const notes = async (...targets: Target[]) => (await plan(...targets)).map((p) => p.ruleNotes.join('\n'));

  const [said] = await notes(main);
  expect(said).toContain('Its files are not walled off: Claude Personal uses its settings and rules');
  expect(said).not.toMatch(/files, .*are walled off/);
  // Turned off in the same review, nothing is left to say.
  expect(await notes(main, target('Claude Personal'))).toEqual([expect.stringMatching(/files, .*are walled off/), '']);
  await apply(main);
  expect(fs.lstatSync(path.join(home, '.claude-personal', 'CLAUDE.md')).isSymbolicLink()).toBe(true); // the user's to end
  expect(await notes(target('Claude Personal', { settings: true, tools: true }))).toEqual([expect.stringContaining('Claude is kept separate, but this account uses its settings and rules and its skills, plugins and tools')]);
});

// ~/.claude is a link to ~/.claude-work, or the other way round: one folder, two names.
it.each([
  ['~/.claude-main is a link to ~/.claude', '.claude', '.claude-main', 'Claude Main'],
  ['~/.claude is a link to ~/.claude-work', '.claude-work', '.claude', 'Claude Work'],
])('%s: it is found once, and removing the second one of an older version leaves the main one and its chats', async (_n, real, link, extra) => {
  const [home, data] = [temp(), temp()];
  write(path.join(home, real, '.claude.json'), '{}');
  fs.symlinkSync(path.join(home, real), path.join(home, link));
  expect(loadAccountEntries(temp(), home, '').map((a) => a.name)).toEqual(['Claude']);

  const second = path.join(home, extra === 'Claude Main' ? link : real);
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify([{ name: 'Claude', provider: 'claude', configDir: null }, { name: extra, provider: 'claude', configDir: second }]));
  await start(home, data);
  await h.setup({ Boss: 'Claude' });
  const [boss, id] = [h.chat('Boss').id, h.account('Claude').id];
  await h.cmd({ type: 'remove_account', accountId: h.account(extra).id });
  await restart(home, data);
  await h.cmd({ type: 'rescan_accounts' });
  expect([names(), h.account('Claude').id === id, await say(boss)]).toEqual([['Claude'], true, 'taken']);
});

it('an account that an older version lost with its double comes back with its chats: by Add back, or written into accounts.json', async () => {
  const [home, data] = [temp(), temp()];
  write(path.join(home, '.claude', '.claude.json'), '{}');
  fs.symlinkSync(path.join(home, '.claude'), path.join(home, '.claude-main'));
  const file = path.join(data, 'accounts.json');
  const [main, double] = [{ name: 'Claude', provider: 'claude', configDir: null }, { name: 'Claude Main', provider: 'claude', configDir: path.join(home, '.claude-main') }];
  fs.writeFileSync(file, JSON.stringify([main, double]));
  await start(home, data);
  await h.setup({ Boss: 'Claude' });
  const [boss, id] = [h.chat('Boss').id, h.account('Claude').id];
  await h.cmd({ type: 'remove_account', accountId: h.account('Claude Main').id });
  await h.close(true);
  fs.writeFileSync(file, '[]'); // what that version left
  const store = new Store(data); // it was kept separate while its folder was elsewhere
  store.putSetting('sharingConsent', JSON.stringify({ accounts: { 'claude:/elsewhere': { accountId: id, decidedAt: '2026-12-21T10:00:00Z', separate: true } } }));
  // Two lost chats with one session, one of them known to run with the lost login.
  const chat = store.listChats().find((c) => c.id === boss)!;
  for (const c of [{ id: 'first', sessionId: 's1', runsOn: id }, { id: 'second', sessionId: 's1' }]) store.putChat({ ...chat, name: c.id, ...c });
  store.close();

  await start(home, data);
  expect(names()).toEqual([]);
  await h.cmd({ type: 'restore_account', accountId: h.engine.snapshot().removedAccounts[0]!.id });
  expect([names(), await say(boss)]).toEqual([['Claude Main'], 'taken']);
  expect(h.engine.setupState().accounts[h.account('Claude Main').id]!.separate).toBe(true); // its chats keep their wall
  const back = h.account('Claude Main').id;
  expect(['first', 'second'].map((n) => [h.chat(n).accountId, h.chat(n).runsOn])).toEqual([[back, back], [id, undefined]]);

  await h.close(true);
  fs.writeFileSync(file, JSON.stringify([main]));
  await start(home, data);
  expect([names(), await say(boss)]).toEqual([['Claude'], 'taken']);
});

it('an account whose folder is spelled another way in accounts.json stays the same account, also after Remove and with the old line back', async () => {
  const [home, data] = [temp(), temp()];
  fs.mkdirSync(path.join(home, '.claude'));
  write(path.join(home, '.claude-work', '.claude.json'), '{}');
  const line = (configDir: string) => fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify([{ name: 'Work', provider: 'claude', configDir }]));
  line('~/.claude-work');
  await start(home, data);
  await h.setup({ Boss: 'Work' });
  const [boss, id] = [h.chat('Boss').id, h.account('Work').id];
  const same = async () => expect([names(), h.account('Work').id === id, await say(boss)]).toEqual([['Work', 'Claude'], true, 'taken']);

  line(path.join(home, '.claude-work'));
  await h.cmd({ type: 'rescan_accounts' }); // while the app runs
  await same();
  line('~/.claude-work');
  await restart(home, data);
  await same();
  line(path.join(home, '.claude-work'));
  await restart(home, data);
  await same();

  await h.cmd({ type: 'remove_chat', chatId: boss });
  await h.cmd({ type: 'remove_account', accountId: id });
  await h.close(true);
  line('~/.claude-work');
  await start(home, data);
  expect([names(), h.account('Work').id === id]).toEqual([['Work', 'Claude'], true]);
});

it('no account is made of a folder of another program or of a local model', async () => {
  const [home, data] = [temp(), temp()];
  write(path.join(home, '.claude', 'settings.json'), '{}');
  write(path.join(home, '.claude-squad', 'state.json'), '{"theirs":true}');
  write(path.join(home, '.claude-mem', 'settings.json'), '{"CLAUDE_MEM_WORKER_PORT":"37777"}');
  await start(home, data);
  expect(names()).toEqual(['Claude']);
  expect(unusableAccountFolders(home, new Set())).toEqual([expect.objectContaining({ folder: '~/.claude-mem', reason: expect.stringContaining('add an account named "mem"') })]);

  await expect(plan(target({ provider: 'claude', name: 'Squad' }, { settings: true }))).rejects.toThrow('~/.claude-squad already exists and is not a Claude config folder');
  expect(fs.readdirSync(path.join(home, '.claude-squad'))).toEqual(['state.json']);

  const local = { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', defaultModel: 'qwen', contextWindow: 65_536, maxConcurrent: 1, auth: { mode: 'none' } } as const;
  await h.cmd({ type: 'add_account', provider: 'local', name: 'Ollama', shareSettings: false, signIn: false, local });
  await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'local ollama', shareSettings: false, signIn: false })).rejects.toThrow('belongs to a local model');
});

it('a removed Gemini account that is added again without sharing has its own rules back', async () => {
  const [home, data] = [temp(), temp()];
  write(path.join(home, '.gemini', 'config', 'AGENTS.md'), 'main rules');
  write(path.join(home, '.gemini', 'config', 'rules', 'a.md'), 'main');
  fs.mkdirSync(path.join(home, '.gemini-work', '.gemini', 'antigravity-cli'), { recursive: true });
  const cfg = path.join(home, '.gemini-work', '.gemini', 'config');
  write(path.join(cfg, 'AGENTS.md'), 'never push');
  write(path.join(cfg, 'rules', 'own.md'), 'own');
  await start(home, data);
  await apply(target('Gemini Work', { settings: true }));
  expect(read(path.join(cfg, 'AGENTS.md'))).toBe('main rules');
  await h.cmd({ type: 'remove_account', accountId: h.account('Gemini Work').id });
  await h.cmd({ type: 'add_account', provider: 'gemini', name: 'Work', shareSettings: false, sharing: { settings: false, tools: false }, signIn: false });
  syncSecondaryGeminiConfig({ configDir: path.join(home, '.gemini-work') }, home); // before each chat start
  expect([read(path.join(cfg, 'AGENTS.md')), read(path.join(cfg, 'rules', 'own.md'))]).toEqual(['never push', 'own']);
});

it('Apply can be tried again after it stopped halfway', async () => {
  const [home, data] = [temp(), temp()];
  write(path.join(home, '.claude', 'settings.json'), '{}');
  write(path.join(home, '.claude-old', '.claude.json'), '{}');
  await start(home, data);
  // As the guide sends it: a new account, and one whose folder cannot be written.
  const targets = [target({ provider: 'claude', name: 'Fresh' }, { settings: true }), target('Claude Old', { settings: true })];
  fs.chmodSync(path.join(home, '.claude-old'), 0o500);
  await expect(apply(...targets)).rejects.toThrow('EACCES');
  fs.chmodSync(path.join(home, '.claude-old'), 0o700);
  expect(await apply(...targets)).toMatchObject({ ok: true });
  expect(names()).toEqual(['Claude', 'Claude Old', 'Fresh']);
});

const signIn = async (name: string, code: number, probe: Partial<AccountProbe> = {}) => {
  const f = fakeAuthProcess();
  h.claude.onSignIn = async () => f.proc;
  h.events.length = 0;
  await h.cmd({ type: 'sign_in_account', accountId: h.account(name).id });
  h.claude.probeAs[name] = { ...h.claude.probeAs[name], ...probe };
  f.finish(code);
  return h.waitFor(() => h.events.find((e) => e.type === 'account_auth_done'), 'the sign-in is over');
};

it('a sign-in that the CLI ends with an error does not count as done because the old login is still there', async () => {
  h = await startHarness();
  h.claude.probeAs['Claude Work'] = { signedIn: true, email: 'me@work.com', loginExpiresAt: '2020-01-01T00:00:00Z' };
  await h.cmd({ type: 'rescan_accounts' });
  expect(await signIn('Claude Work', 1)).toMatchObject({ ok: false, message: expect.stringContaining('did not finish') });
  expect(await signIn('Claude Work', 1, { loginExpiresAt: '2099-01-01T00:00:00Z' })).toMatchObject({ ok: true }); // status decides
});

it('a second Claude login with the same email is the same account only in the same organisation, and the message says what to do', async () => {
  h = await startHarness();
  h.claude.probeAs['Claude Work'] = { email: 'me@x.com', orgName: 'Company' };
  h.claude.probeAs['Claude Personal'] = { signedIn: false, email: null, models: [] };
  await h.cmd({ type: 'rescan_accounts' });
  const login = { signedIn: true, email: 'me@x.com' };
  expect(await signIn('Claude Personal', 0, { ...login, orgName: 'Me' })).toMatchObject({ ok: true, message: 'Signed in to Claude Personal as me@x.com.' });
  expect(await signIn('Claude Personal', 0, { ...login, orgName: 'Company' })).toMatchObject({
    ok: true,
    message: 'Claude Personal is signed in as me@x.com, the same account as Claude Work. To use another one, sign out here, then sign in with it.',
  });
});

// Off: Chats talk across accounts. The only account left is that of the reader, so nothing but this one side is behind a wall.
it.each(['an account that was removed since', 'a chat found outside that runs on an account that is not in the app', 'a chat found outside whose account nobody knows'])(
  'a summary and a note of the app leave out what may come from behind a wall, also where only this stands there: %s',
  async (behind) => {
    const isRemoved = behind.includes('removed');
    const home = temp();
    const looks = [{ color: 'blue' as const, icon: 'briefcase' as const }, { color: 'orange' as const, icon: 'person' as const }];
    h = await startHarness({
      home,
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: looks[0]! },
        ...(isRemoved ? [{ name: 'Claude Personal', provider: 'claude' as const, configDir: path.join(home, '.claude-personal'), look: looks[1]! }] : []),
      ],
    });
    const { projectId } = await h.setup({ Reader: 'Claude Work', Older: 'Claude Work', Found: 'Claude Work' });
    const inside = h.engine as unknown as { store: Store; chats: Map<string, Chat>; saveChat(c: Chat): void; tellBaseWentOn(task: Task, said: string, know: ReadonlySet<string>): void };
    const turn = async (chat: string) => {
      const before = h.turns.length;
      expect(await say(h.chat(chat).id)).toBe('taken');
      return (await h.waitFor(() => h.turns.slice(before).find((t) => t.chat === chat && t.result !== null), `a turn of ${chat}`)).prompt;
    };
    for (const chat of ['Reader', 'Older']) await turn(chat);
    if (isRemoved) await h.cmd({ type: 'remove_account', accountId: h.account('Claude Personal').id });
    else inside.saveChat(Object.assign(inside.chats.get(h.chat('Found').id)!, { found: 'claude_app', runsOn: behind.includes('nobody') ? null : 'another account' }));
    const task = await h.cmd<Task>({ type: 'create_task', projectId, name: 'of nobody' }); // no chat says whose it was
    const news = () => {
      inside.tellBaseWentOn(task, 'Its branch was merged into main.', new Set([h.chat('Older').id]));
      return h.engine.snapshot().messages.filter((m) => m.to === h.chat('Reader').id && m.from === 'app' && m.status === 'queued').map((m) => m.text).join();
    };
    const summary = async () => {
      inside.store.appendTranscript(h.chat('Reader').id, new Date().toISOString(), { type: 'note', text: 'Words of somebody' });
      await h.cmd({ type: 'start_fresh_chat', chatId: h.chat('Reader').id });
      return turn('Reader');
    };
    const stored = async () => {
      inside.store.putHandoff(h.chat('Older').id, { brief: 'Summary from before, with words of somebody' });
      return turn('Older');
    };
    const all = async () => [news().includes('Its branch'), (await summary()).includes('Words of somebody'), (await stored()).includes('Summary from before')];
    expect(await all()).toEqual([true, true, true]);
    await h.cmd({ type: 'set_chats_cross_account', on: false });
    expect(await all()).toEqual([false, false, false]);
  },
);
