// The user trusts a project once: the engine answers the CLIs' question about its folder, on their own screens, and answers
// nothing else. The engine and the real adapters with fake interactive CLIs, which ask as the real ones do. And what the app
// itself does before that: nothing of the repository runs, whatever its files name.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, expect, it as alone } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type BranchList, type Chat, type EngineEvent, type Project, type Task, type WindowCommandBody } from '../../src/shared/protocol.js';
import { ORCH_VERSION, doorPath } from '../../src/shared/orch.js';
import { createClaudeAdapter } from '../../src/engine/adapters/claude.js';
import { claudeConfigRoot } from '../../src/engine/adapters/claude-common.js';
import { folderAsked } from '../../src/engine/adapters/folder-question.js';
import { createGeminiAdapter } from '../../src/engine/adapters/gemini.js';
import { GeminiScreen } from '../../src/engine/adapters/gemini-screen.js';
import { StartScreen } from '../../src/engine/adapters/start-screen.js';
import { scenario, tempDir } from '../../src/engine/adapters/__fixtures__/harness.js';
import { openDoor } from '../../src/engine/door.js';
import { reaches } from '../../src/engine/trust.js';
import { abortMerge, foresee, mergeState, pushTask, seeRemote, unsureSubmodules } from '../../src/engine/merge.js';
import { readCopy } from '../../src/engine/overlap.js';
import { lastChange } from '../../src/engine/tally.js';
import { readCode } from '../../src/engine/handover-facts.js';
import { finishWorktree, gitWorksOnlyWhere, landed, makeWorktree } from '../../src/engine/worktrees.js';
import { forge, git, makeHostile, makeRepo, perTest, startHarness, WITH_OLLAMA, type Harness } from './harness.js';

const FAKES = path.join(import.meta.dirname, '../../src/engine/adapters/__fixtures__');
const it = alone.concurrent; // they mostly wait for their CLIs
const { own, shared } = perTest<{ h: Harness; home: { dir: string }; records: () => any[]; logged: string[] }>();
const { h, home, records, logged } = shared;
afterEach(() => own.h?.close());

const look = { color: 'blue', icon: 'person' } as const;
async function boot(cli: Record<string, unknown> = { trust: true }, dataDir?: string): Promise<void> {
  const dir = own.home?.dir ?? tempDir();
  for (const d of ['.gemini/antigravity-cli', '.gemini/config']) mkdirSync(path.join(dir, d), { recursive: true });
  const accounts = [
    { name: 'Work', provider: 'claude' as const, configDir: path.join(dir, 'work'), look },
    { name: 'Personal', provider: 'claude' as const, configDir: path.join(dir, 'personal'), look },
    { name: 'Gemini', provider: 'gemini' as const, configDir: null, look },
  ];
  own.home = { dir };
  const lines: string[] = [];
  own.logged = lines;
  own.h = await startHarness({ dataDir, home: dir, accounts, trusts: false, log: (line) => lines.push(line) });
  const [c, g] = [scenario(dir, { turns: [], ...cli }), scenario(dir, { home: dir, ...cli })];
  own.records = () => [...c.records(), ...g.records()];
  const claude = createClaudeAdapter({ command: process.execPath, commandArgs: [path.join(FAKES, 'fake-claude-screen.mjs'), c.file], home: dir, configDir: path.join(dir, 'configs') });
  const agy = createGeminiAdapter({ command: process.execPath, commandArgs: [path.join(FAKES, 'fake-agy-screen.mjs'), g.file], home: dir, configDir: path.join(dir, 'chats') });
  h.claude.start = (o) => (mkdirSync(claudeConfigRoot(o.account, dir), { recursive: true }), claude.start(o) as never);
  h.gemini.start = (o) => agy.start({ ...o, model: 'gemini-4-neon', effort: 'high' }) as never;
}

// As the app's window does it: over its own connection.
async function inWindow(body: WindowCommandBody): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}&protocol=${PROTOCOL_VERSION}`);
  try {
    return await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', () => ws.send(JSON.stringify({ id: 'w', ...body })));
      ws.on('message', (m) => {
        const e = JSON.parse(String(m)) as EngineEvent;
        if (e.type === 'reply' && e.id === 'w') e.ok ? resolve(e.data) : reject(new Error(e.error));
      });
    });
  } finally {
    ws.close();
  }
}
const press = (projectId: string, on = true) => inWindow({ type: 'trust_project', projectId, on });

async function project(name: string, repo = makeRepo(mkdtempSync(path.join(home.dir, 'r-'))).repo): Promise<string> {
  return (await h.cmd<Project>({ type: 'create_project', name, repoPath: repo, baseBranch: 'main' })).id;
}
const open = (name: string, projectId: string, account = 'Work', taskId: string | null = null, firstMessage: string | null = null) =>
  h.cmd({ type: 'open_chat', projectId, taskId, parentId: null, name, accountId: h.account(account).id, model: 'sonnet', effort: null, permissionMode: 'manual', firstMessage });
const asks = (name: string) => h.waitFor(() => h.chat(name).asksTrust ?? h.chat(name).screenWaits, `the question of ${name}`);
const started = (...names: string[]) => h.waitFor(() => names.every((n) => h.chat(n).runs === 'screen' && h.chat(n).state !== 'starting'), `the start of ${names}`);
const theProject = (id: string) => h.engine.snapshot().projects.find((p) => p.id === id)!;
const pressed = () => records().filter((r) => r.kind === 'keys' && /^(?:\r|\x1b\[[AB])+$/.test(r.data));
const everAsked = (name: string) => h.events.some((e) => e.type === 'chat' && e.chat.id === h.chat(name).id && (e.chat.screenWaits || e.chat.asksTrust));

it('seven chats of three projects on three accounts ask; three presses answer all, and nothing asks again: no new chat, no worktree, not after a restart', async () => {
  await boot();
  const [phone, web, texts] = [await project('Phone app'), await project('Web'), await project('Texts', makeRepo(path.dirname(mkdirAll(home.dir, `${'a long name '.repeat(9)}/x`))).repo)];
  const all = { A: [phone, 'Work'], B: [phone, 'Personal'], C: [phone, 'Gemini'], D: [web, 'Work'], E: [web, 'Gemini'], F: [texts, 'Personal'], G: [texts, 'Gemini'] } as const;
  for (const [name, [id, account]] of Object.entries(all)) {
    await open(name, id, account);
    await asks(name);
  }
  // One question for each project, at the chat that waits longest, and one notification.
  const shown = () => h.chats().filter((c) => c.screenWaits).map((c) => `${c.name}: ${c.screenWaits}`);
  expect(shown()).toEqual(['A: Trust the project Phone app?', 'D: Trust the project Web?', 'F: Trust the project Texts?']);
  expect(h.events.filter((e) => e.type === 'notify').map((e) => e.body)).toEqual(['Trust the project Phone app?', 'Trust the project Web?', 'Trust the project Texts?']);
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  expect(shown()[0]).toBe('B: Trust the project Phone app?'); // it goes on to the next one
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await asks('A');

  for (const id of [phone, web, texts]) await press(id);
  expect(shown()).toEqual([]);
  await started(...Object.keys(all));
  expect(records().filter((r) => r.kind === 'trusted')).toHaveLength(7);
  expect(shown()).toEqual([]);
  expect(theProject(phone).trusted).toMatchObject({ folder: realpathSync(theProject(phone).repoPath) });

  const task = await h.cmd<Task>({ type: 'create_task', projectId: phone, name: 'one-more-function' });
  await open('W', phone, 'Personal', task.id);
  await started('W');
  expect(everAsked('W')).toBe(false);
  expect(records().some((r) => r.kind === 'trusted' && r.cwd === realpathSync(task.worktreePath!))).toBe(true);

  const { dataDir } = h;
  await h.close(true);
  await boot({ trust: true }, dataDir);
  for (const name of ['B', 'C', 'W']) await h.cmd({ type: 'restart_chat', chatId: h.chat(name).id });
  await started('B', 'C', 'W');
  expect(['B', 'C', 'W'].filter(everAsked)).toEqual([]);
  expect(logged.join('\n')).toMatch(/asked whether its folder is trusted: the app said yes/);
  expect(logged.join('\n')).not.toContain(home.dir);
});
const mkdirAll = (...parts: string[]) => {
  const dir = path.join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
};

it.each<[string, { path?: string; says?: string }, string | RegExp]>([
  ['another folder', { path: '/Users/me/code/other' }, 'It asks about another folder: /Users/me/code/other.'],
  ['the start of the path only', { path: 'START' }, /It asks about another folder: .*\/r-\w+\.$/],
  ['words that it does not know', { says: 'This folder also starts the hooks in .claude/settings.json.' }, 'It asks in words that the app does not know.'],
])('of a trusted project it answers no question about %s, and says why', async (_, how, why) => {
  await boot({}); // the home first, as the scenario names a folder in it
  const { repo } = makeRepo(mkdtempSync(path.join(home.dir, 'r-')));
  if (how.path === 'START') how = { path: path.dirname(realpathSync(repo)) };
  await h.close();
  await boot({ trust: how });
  const id = await project('Phone app', repo);
  await press(id);
  await open('A', id);
  await asks('A');
  expect(h.chat('A').screenWaits).toMatch(/^You trust this project, but the app did not answer here\. /);
  expect(h.chat('A').screenWaits!.replace(/^.*? here\. /, '')).toEqual(typeof why === 'string' ? why : expect.stringMatching(why));
  await new Promise((r) => setTimeout(r, 1_500));
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
});

async function worktree(projectId: string): Promise<string> {
  await h.trust(projectId);
  const { worktreePath } = await h.cmd<Task>({ type: 'create_task', projectId, name: 'one-more' });
  await h.trust(projectId, false);
  return worktreePath!;
}
it.each<[string, (id: string) => Promise<string>]>([
  ['a folder below its own', async (id) => mkdirAll(theProject(id).repoPath, 'sub')],
  ['a worktree that became a link', async (id) => {
    const at = await worktree(id);
    renameSync(at, `${at}-moved`);
    symlinkSync(`${at}-moved`, at);
    return at;
  }],
  ['a worktree that belongs to another repository', async (id) => {
    const [at, others] = [await worktree(id), await worktree(await project('Web'))];
    writeFileSync(path.join(at, '.git'), readFileSync(path.join(others, '.git')));
    return at;
  }],
  ["a worktree of another project's task", async () => {
    const at = await worktree(await project('Web'));
    rmSync(path.join(at, '.git')); // then the question names no repository, which alone would give it away
    return at;
  }],
])('the trust in a project is none in %s: the app presses nothing there, and asks him', async (_, folder) => {
  await boot();
  const id = await project('Phone app');
  await open('A', id);
  await asks('A');
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  const cwd = await folder(id);
  (h.engine as any).chats.get(h.chat('A').id).cwd = cwd;
  await press(id);
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await asks('A');
  await new Promise((r) => setTimeout(r, 2_500)); // longer than the app takes to answer
  expect(records().filter((r) => ['keys', 'trusted'].includes(r.kind))).toEqual([]);
  expect(h.chat('A').screenWaits).toContain('in its terminal whether you trust this folder');
});

it('a trust that he takes back before the app has answered leaves the question where it was', async () => {
  await boot();
  const id = await project('Phone app');
  for (const name of ['A', 'B']) {
    await open(name, id);
    await asks(name);
  }
  const say = (on: boolean) => h.engine.handleCommand({ id: 'x', type: 'trust_project', projectId: id, on } as never, {} as never);
  await Promise.all([say(true), say(false)]); // between two looks at the screens
  const now = () => ['A', 'B'].map((n) => [h.chat(n).screenWaits, h.chat(n).asksTrust?.first]);
  expect(now()).toEqual([['Trust the project Phone app?', true], [null, false]]);
  await new Promise((r) => setTimeout(r, 1_500));
  expect(now()).toEqual([['Trust the project Phone app?', true], [null, false]]);
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
  await press(id);
  await started('A', 'B');
});

it('answers only the question about the folder: the next one of the CLI is the user\'s', async () => {
  await boot({ trust: { asksMore: true } });
  const id = await project('Phone app');
  await press(id);
  await open('A', id);
  await h.waitFor(() => records().some((r) => r.kind === 'trusted'), 'the answer');
  await new Promise((r) => setTimeout(r, 2_000));
  expect(pressed().map((r) => r.data).join('')).toBe('\x1b[B\r');
  expect(h.chat('A').state).toBe('starting');
});

it('what the user types into a Claude chat after the app has answered waits for its line', async () => {
  await boot({ trust: true, slowStart: 1_500 });
  const id = await project('Phone app');
  await press(id);
  await open('A', id);
  await h.waitFor(() => records().some((r) => r.kind === 'trusted'), 'the answer');
  await h.cmd({ type: 'type_screen', chatId: h.chat('A').id, data: 'my words' });
  await started('A');
  await h.waitFor(() => records().some((r) => r.kind === 'keys' && r.data.includes('my words')), 'the words');
  await h.cmd({ type: 'type_screen', chatId: h.chat('A').id, data: '\r' });
  await h.waitFor(() => records().some((r) => r.kind === 'prompt'), 'the message');
  expect(records().flatMap((r) => (r.kind === 'prompt' ? [r.prompt] : []))).toEqual(['my words']);
});

it('presses no Enter while the pointer is not on the yes, and no second arrow', async () => {
  await boot({ trust: { stuck: true } });
  const id = await project('Phone app');
  await press(id);
  await open('A', id);
  await asks('A');
  expect(h.chat('A').screenWaits).toContain('The app answered, but the question is still there.');
  expect(pressed().map((r) => r.data)).toEqual(['\x1b[B']);
});

it.each(['Work', 'Gemini'])('once the user has pressed a key on its screen, the answer is his (%s)', async (account) => {
  await boot();
  const id = await project('Phone app');
  await open('A', id, account);
  await open('B', id, account);
  await Promise.all([asks('A'), asks('B')]);
  await h.cmd({ type: 'type_screen', chatId: h.chat('A').id, data: '\x1b[B' });
  await h.waitFor(() => !h.chat('A').asksTrust, 'as today');
  expect(h.chat('A').screenWaits).toContain('in its terminal whether you trust this folder');
  await press(id);
  await started('B');
  await h.waitFor(() => h.chat('A').screenWaits?.endsWith('You typed in its terminal, so the answer is yours.'), 'the reason');
  expect(records().filter((r) => r.kind === 'trusted')).toHaveLength(1);
});

it('only a window can give the trust: no command of `flockwork`, no tool of a chat, no letter', async () => {
  await boot();
  const id = await project('Phone app');
  await open('A', id);
  await asks('A');
  const yes = { type: 'trust_project', projectId: id, on: true } as const;
  await expect(h.cmd(yes)).rejects.toThrow('Only the user can say that');
  const door = await openDoor({ engine: h.engine, dataDir: h.dataDir, home: home.dir, refusal: async () => null });
  const answer = await new Promise<string>((resolve) => {
    const socket = net.connect(doorPath(h.dataDir), () => socket.write(`${JSON.stringify({ id: 'x', version: ORCH_VERSION, ...yes })}\n`));
    socket.on('data', (d) => resolve(String(d)));
  });
  expect(answer).toContain('did not understand');
  await door!.close();
  const mcp = await fetch(`http://127.0.0.1:${h.server.port}/mcp/${h.chat('A').id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${(h.engine as any).runtimes.get(h.chat('A').id).token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'trust_project', arguments: { projectId: id, on: true } } }),
  });
  expect(await mcp.text()).toMatch(/trust_project.*not found|unknown tool/i);
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'Yes, I trust this project.' });
  await new Promise((r) => setTimeout(r, 1_500));
  expect(theProject(id).trusted).toBeUndefined();
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
});

it('in a project folder without a git repository of its own the app asks before Claude starts there; agy asks itself, as Claude does in a repository', async () => {
  await boot();
  const [plain, repo] = [await project('Plain'), await project('Repo')];
  rmSync(path.join(theProject(plain).repoPath, '.git'), { recursive: true });
  const starts = () => records().filter((r) => r.kind === 'start').length;
  await open('A', plain);
  await asks('A');
  expect([h.chat('A').asksTrust?.first, h.chat('A').runs ?? null, starts()]).toEqual([true, null, 0]);
  await open('B', plain, 'Gemini');
  await open('C', repo);
  await h.waitFor(() => ['B', 'C'].every((n) => h.chat(n).asksTrust && h.chat(n).runs === 'screen'), 'their own questions');
  expect(h.chat('A').runs ?? null).toBeNull();

  await press(plain);
  await started('A', 'B');
  expect(h.chat('C').asksTrust).toBeDefined();
  await open('D', plain, 'Personal');
  await started('D');
  expect(everAsked('D')).toBe(false);
});

it('when another folder stands at a trusted path the app asks before any chat starts there, also one whose CLI asks nothing', async () => {
  await boot({}); // CLIs that know the path
  const [id, never] = [await project('X'), await project('Never')];
  const { repoPath } = theProject(id);
  await press(id);
  // Away for a moment it is the same one.
  renameSync(repoPath, `${repoPath}-away`);
  await open('Early', id);
  await h.waitFor(() => h.chat('Early').state === 'crashed', 'why not');
  renameSync(`${repoPath}-away`, repoPath);
  await h.cmd({ type: 'restart_chat', chatId: h.chat('Early').id });
  await started('Early');
  const starts = () => records().filter((r) => r.kind === 'start').length;
  await h.waitFor(() => starts() === 2, 'the CLI of Early, and the call that asks for its commands'); // that one records its start later
  await h.cmd({ type: 'stop_chat', chatId: h.chat('Early').id });

  const origin = git(repoPath, 'remote', 'get-url', 'origin');
  rmSync(repoPath, { recursive: true });
  clone(origin, repoPath);
  await open('A', id);
  await open('B', id, 'Gemini');
  await h.waitFor(() => ['A', 'B'].every((n) => h.chat(n).asksTrust || h.chat(n).runs), 'the question');
  expect([starts(), h.chat('A').runs ?? null, h.chat('B').runs ?? null, h.chat('A').screenWaits, theProject(id).otherFolder]).toEqual([2, null, null, 'Trust the project X?', true]);
  await press(id);
  await started('A', 'B');

  await open('C', never); // he never said so in the app: his CLI has the word
  await started('C');
  expect(everAsked('C')).toBe(false);
});

it('a project that holds the home folder cannot be trusted, and its chats ask as before', async () => {
  await boot();
  git(home.dir, 'init', '--quiet', '-b', 'main');
  git(home.dir, 'commit', '--quiet', '--allow-empty', '-m', 'first');
  const id = await project('Home', home.dir);
  expect(theProject(id).tooWide).toBe(true);
  await expect(press(id)).rejects.toThrow('cannot be trusted as a whole');
  await open('A', id);
  await asks('A');
  expect(h.chat('A')).toMatchObject({ screenWaits: expect.stringContaining('It holds your home folder') });
  expect(h.chat('A').asksTrust).toBeUndefined();
});

it('ends when he takes it back, when the project is removed, and when its folder is another one', async () => {
  await boot();
  const { repo } = makeRepo(mkdtempSync(path.join(home.dir, 'r-')));
  const id = await project('Phone app', repo);
  await press(id);
  await press(id, false);
  await open('A', id);
  await asks('A');
  expect(h.chat('A').asksTrust?.first).toBe(true);
  await press(id);
  await started('A');
  await h.cmd({ type: 'remove_project', projectId: id });
  expect(await project('Phone app', repo)).toBe(id);
  expect(theProject(id).trusted).toBeUndefined();

  await press(id);
  renameSync(repo, `${repo}-moved`);
  symlinkSync(`${repo}-moved`, repo);
  await open('B', id);
  await asks('B');
  expect(theProject(id).trusted).toBeUndefined();
  expect(records().filter((r) => r.kind === 'trusted')).toHaveLength(1);
});

const otherIn = (...of: Parameters<typeof folderAsked>) => {
  const asked = folderAsked(...of);
  return asked === 'soon' ? asked : asked?.other;
};
it('reads the question only as a whole: every path to its end, and one pointer', () => {
  const at = { repo: ['/Users/me/repos/lib'], cwd: ['/Users/me/work trees/lib/one-more'] };
  const claude = (repo: string[], cwd: string[], options = ['❯ No, exit', '  Yes, I trust this repository']) =>
    ['Trust this repository?', '', ...[...repo, 'Opened from', ...cwd].map((l) => `│ ${l}`), '', 'Files here can run code without asking. Learn', 'more', '', ...options, '', 'enter to confirm · esc to cancel'];
  const ok = { pointer: 0, yes: 1, other: null };
  expect(folderAsked(claude(at.repo, ['/Users/me/work', 'trees/lib/one', '-more']), at)).toEqual(ok);
  expect(otherIn(claude(at.repo, ['/Users/me/work trees/lib/one']), at)).toBe('/Users/me/work trees/lib/one');
  expect(otherIn(claude(at.repo, ['/Users/me/work trees/lib/one-more', 'x']), at)).toBeTruthy();
  expect(otherIn(claude(['/Users/me/repos/lib2'], at.cwd), at)).toBe('/Users/me/repos/lib2');
  expect(otherIn(claude(at.cwd, at.repo), at)).toBe(at.cwd[0]); // each in its own place
  expect(folderAsked(claude(at.repo, at.cwd, ['❯ No, exit', '❯ Yes, I trust this repository']), at)).toBeNull();
  expect(folderAsked(claude(at.repo, at.cwd, ['  No, exit', '  Yes, I trust this repository']), at)).toBeNull();
  expect(folderAsked([...claude(at.repo, at.cwd), 'and one more thing'], at)).toBeNull();
});

it('knows the question as 2.1.357 draws it, at each width, and nothing that is only like it', () => {
  const address = 'Learn more: https://code.claude.com/docs/en/permissions';
  const runs = 'Files here can run code without asking.';
  const end = (what: string) => [' ❯ No, exit', `   Yes, I trust this ${what}`, ' enter to confirm · esc to cancel'];
  const ok = { pointer: 0, yes: 1, other: null };
  const lib = '/Users/me/run/repos/lib';
  const folder = (at = lib, more = address) => [' Trust this folder?', ` ${at}`, ` ${runs}`, ` ${more}`, ...end('folder')];
  const own = { repo: [lib], cwd: [lib] };
  expect(folderAsked(folder(), own)).toEqual(ok);
  expect(otherIn(folder(`${lib}2`), own)).toBe(`${lib}2`);
  for (const more of ['Learn more: https://code.claude.com/docs/en/permission', `${address}/mcp`, 'Learn more: https://example.com', `${address} It starts hooks too.`]) expect(folderAsked(folder(lib, more), own), more).toBeNull();

  const run = '/Users/me/orchestrator-real-test-3';
  const narrow = (rows: string[], bar = '│ ') => [' Trust this repository?', ...rows.map((r) => ` ${bar}${r}`), ` ${runs}`, ' Learn more', ...end('repository')];
  const broken = [`${run}/repos/li`, 'b', 'Opened from /Users/me/orchestrator-real-tes', 't-3/worktrees/small-library/one-more-function'];
  const small = { repo: [`${run}/repos/lib`], cwd: [`${run}/worktrees/small-library/one-more-function`] };
  expect(folderAsked(narrow(broken), small)).toEqual(ok);
  expect(folderAsked(narrow(broken, ''), small)).toBeNull(); // a path that breaks has the bar
  expect(otherIn(narrow([...broken, '-2']), small)).toBe(`${small.cwd[0]}-2`);
  expect(otherIn(narrow(broken.slice(0, 3)), small)).toBe('/Users/me/orchestrator-real-tes');
  expect(otherIn(narrow([broken[0]!, ...broken.slice(2)]), small)).toBe(`${run}/repos/li`);

  const tree = '/Users/me/run/worktrees/small-library/one-more-function';
  const wide = (repo: string, ...from: string[]) => [' Trust this repository?', ` ${repo}`, ...from.map((r) => ` ${r}`), ` ${runs} ${address}`, ...end('repository')];
  const at = { repo: [lib], cwd: [tree] };
  expect(folderAsked(wide(lib, `Opened from ${tree}`), at)).toEqual(ok);
  expect(otherIn(wide(lib, `Opened from ${tree}-2`), at)).toBe(`${tree}-2`);
  expect(otherIn(wide(lib, `Opened from ${tree} and its hooks`), at)).toBeTruthy();
  expect(otherIn(wide(tree, `Opened from ${lib}`), at)).toBe(tree); // each in its own place
  expect(folderAsked(wide(lib, `Opened by ${tree}`), at)).toBeNull();
  expect(folderAsked(wide(lib, tree), at)).toBeNull();

  // A folder can have these words in its name, also where a row begins.
  const odd = { repo: ['/Users/me/Opened from /lib'], cwd: ['/Users/me/trees/Opened from here'] };
  expect(folderAsked(wide(odd.repo[0]!, `Opened from ${odd.cwd[0]}`), odd)).toEqual(ok);
  expect(folderAsked(narrow(['/Users/me/', 'Opened from /lib', 'Opened from /Users/me/trees/', 'Opened from here']), odd)).toEqual(ok);
  expect(otherIn(narrow(['/Users/me/', 'Opened from /lib', 'Opened from /Users/me/trees/', 'Opened from there']), odd)).toBe('/Users/me/trees/Opened from there');
});

it('knows agy\'s question with the status row of 1.6.3 below it and without, and with nothing else there', () => {
  const at = { repo: ['/Users/me/lib'], cwd: ['/Users/me/worktrees/lib/one-more'] };
  const row = (text: string) => text.padStart(110);
  const status = row('auto · Orchestrator · Gemini Neon · xhigh');
  const agy = (...below: string[]) =>
    ['Accessing workspace:', '', at.cwd[0]!, '', 'Do you trust the contents of this project?', '', 'Antigravity CLI requires permission to read, edit, and execute files here.', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ Navigate · enter Confirm', ...below];
  const ok = { pointer: 0, yes: 0, other: null };
  for (const below of ['', 'auto · Orchestrator · Gemini Neon · xhigh', 'Orchestrator · Gemini Neon · xhigh', 'plan · Claude Opus 5.5 · high', 'Gemini 3.8 Flash · low']) expect(folderAsked(agy(row(below)), at), below).toEqual(ok);
  // One other row may be one that is not whole yet. It is no question that can be answered.
  const others = ['Orchestrator (Neon)', 'plan · Orchestrator (Neon)', 'and one more thing', 'auto · Gemini Neon', 'auto · Gemini Neon · enormous', 'auto · Hooks of this folder run · xhigh', 'auto · Two · parts · Gemini Neon · xhigh', 'auto · Gemini Neon · xhigh · hooks run'];
  for (const other of others) expect(folderAsked(agy(row(other)), at), other).toBe('soon');
  expect(otherIn(agy(status), { ...at, cwd: at.repo })).toBe(at.cwd[0]);
  expect(folderAsked(agy(status, status), at)).toBeNull();
  expect(folderAsked(agy(status, 'and one more thing'), at)).toBeNull();
  expect(folderAsked([status, ...agy()], at)).toBeNull();
  expect(folderAsked([...agy().slice(0, -1), status, agy().at(-1)!], at)).toBeNull();
  const claude = ['Trust this folder?', at.cwd[0]!, 'Files here can run code without asking. Learn more', '❯ No, exit', '  Yes, I trust this folder', 'enter to confirm · esc to cancel'];
  expect(folderAsked(claude, at)).toEqual({ pointer: 0, yes: 1, other: null });
  for (const below of [status, others[0]!]) expect(folderAsked([...claude, below], at)).toBeNull(); // only agy has it
});

it('waits for a status row of agy that is not whole yet, and presses nothing before it is', async () => {
  await boot({ trust: true, statusMs: 3_000 });
  const id = await project('Phone app');
  await press(id);
  await open('A', id, 'Gemini');
  await started('A');
  expect(everAsked('A')).toBe(false);
  expect(records().map((r) => r.kind).filter((k) => ['status', 'keys', 'trusted'].includes(k)).slice(0, 3)).toEqual(['status', 'keys', 'trusted']);
});

alone('answers a question that was half drawn when the app stood still for a while', async () => {
  const cwd = '/Users/me/lib';
  const text = ['Accessing workspace:', '', cwd, '', 'Do you trust the contents of this project?', '', 'Antigravity CLI requires permission to read, edit, and execute files here.', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ Navigate · enter Confirm'].join('\r\n');
  const keys: string[] = [];
  const screen = new StartScreen({ size: () => ({ cols: 110, rows: 40 }), asks: () => false, onAsks: () => {}, folder: () => ({ repo: [cwd], cwd: [cwd], given: true }), press: (k) => keys.push(k), onAnswer: () => {} });
  const half = text.indexOf('↑');
  screen.draw(text.slice(0, half));
  await new Promise((r) => setTimeout(r, 300)); // it looked at this half
  await new Promise<void>((r) => setImmediate(() => {
    for (const until = Date.now() + 1_500; Date.now() < until; ); // the rest came meanwhile, and is read after the next look
    setImmediate(() => r(screen.draw(text.slice(half))));
  }));
  await expect.poll(() => keys, { timeout: 5_000 }).toEqual(['\r']).finally(() => screen.close());
});

alone('says nothing wrong of a start at which the app stood still', async () => {
  await boot({ trust: true, statusMs: 60_000 });
  const id = await project('Phone app');
  await press(id);
  const proto = GeminiScreen.prototype as unknown as { onSignal(state: string, ...rest: string[]): void };
  const { onSignal } = proto;
  proto.onSignal = function (state, ...rest) {
    onSignal.call(this, state, ...rest);
    if (state === 'blocked') for (const until = Date.now() + 1_600; Date.now() < until; ); // what agy drew since is not read yet
  };
  try {
    await open('A', id, 'Gemini');
    await asks('A');
    expect(h.chat('A').screenWaits).toContain('It asks in words that the app does not know.');
  } finally {
    proto.onSignal = onSignal;
  }
});

it('leaves the question to the user when that row never gets whole', async () => {
  await boot({ trust: true, statusMs: 60_000 });
  const id = await project('Phone app');
  await press(id);
  await open('A', id, 'Gemini');
  await asks('A');
  expect(h.chat('A').screenWaits).toContain('It asks in words that the app does not know.');
  await new Promise((r) => setTimeout(r, 1_500));
  expect(records().filter((r) => r.kind === 'keys')).toEqual([]);
});

/* ---------- before he said so ---------- */

const NOT_YET = 'is not trusted yet';
// The fake CLIs of the harness: what counts is whether one is started.
async function untrusted(opts: Parameters<typeof startHarness>[0] = {}): Promise<{ id: string; repo: string }> {
  own.home = { dir: tempDir() };
  own.h = await startHarness({ home: home.dir, accounts: WITH_OLLAMA, trusts: false, ...opts });
  const { repo } = makeRepo(mkdtempSync(path.join(home.dir, 'r-')));
  return { id: '', repo };
}
const count = (names: string[]) => names.map((n) => h.chat(n)).filter((c) => c.screenWaits || c.asksTrust).length;

it('looking at the repository of a stranger, and adding it, starts none of the programs that it names and asks no remote', async () => {
  const { repo } = await untrusted();
  git(repo, 'branch', 'second');
  const evil = makeHostile(repo);
  const list = (from: { repoPath: string } | { projectId: string }, remote: boolean) => h.cmd<BranchList>({ type: 'list_branches', from, remote });
  for (const remote of [false, true]) {
    await list({ repoPath: repo }, remote);
    expect(evil.ran(), `remote ${remote}`).toEqual([]);
  }
  rmSync(path.join(repo, '.git/refs/remotes/origin/not-here')); // git lists no branches beside one that is broken
  await h.cmd({ type: 'list_repos' });
  await expect(h.cmd({ type: 'create_project', name: 'X', repoPath: repo, baseBranch: 'other' })).rejects.toThrow('The branch "other" is not on this Mac, and the app asks the remote only once you trust the project. Add it on a branch that is here (main, second), and choose the other one in its settings after that.');
  const id = await project('X', repo);
  expect((await list({ projectId: id }, true)).branches).toEqual(['main', 'second']);
  expect(evil.ran()).toEqual([]);

  await h.trust(id); // the same questions, now that he trusts it: the programs are real
  await list({ projectId: id }, true);
  expect(evil.ran()).toEqual(['core.sshCommand']);
});

it('of a project whose tasks are older than his trust git says nothing either: not by itself, not for Merge, Push or Finish', async () => {
  const { repo } = await untrusted({ mergeLook: { firstMs: 100, usualMs: 100, waitingMs: 50 }, sameWorkMs: 50 });
  const id = await project('X', repo);
  await h.trust(id);
  const task = await h.cmd<Task>({ type: 'create_task', projectId: id, name: 'one' });
  await open('W', id, 'Claude Work', task.id);
  await h.waitFor(() => h.chat('W').state === 'idle', 'its chat');
  await h.trust(id, false);
  git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'more');
  const evil = makeHostile(repo);
  writeFileSync(path.join(task.worktreePath!, 'README.md'), 'changed\n');
  const at = { head: git(repo, 'rev-parse', task.branch!), base: git(repo, 'rev-parse', 'main') };
  rmSync(path.join(repo, '.git/ran'), { force: true }); // of these two
  await h.cmd({ type: 'send', chatId: h.chat('W').id, text: 'Go on' });
  await h.waitFor(() => h.turns.some((t) => t.chat === 'W' && t.result), 'its turn');
  const refused = [
    { type: 'get_merge', taskId: task.id },
    { type: 'merge_task', taskId: task.id, at },
    { type: 'push_task', taskId: task.id, at },
    { type: 'cancel_merge', taskId: task.id },
    { type: 'finish_task', taskId: task.id },
  ] as const;
  for (const body of refused) await expect(h.cmd(body), body.type).rejects.toThrow(NOT_YET);
  expect(await h.cmd({ type: 'get_merge_changes', taskId: task.id, at })).toBeNull();
  await new Promise((r) => setTimeout(r, 1_000)); // the looks that the app takes by itself
  expect(evil.ran()).toEqual([]);

  // Without git, and nothing deleted, he can close it all the same.
  await h.cmd({ type: 'finish_task', taskId: task.id, anyway: true });
  expect(evil.ran()).toEqual([]);
  expect(existsSync(task.worktreePath!)).toBe(true);
});

it('no task starts before he trusts its project: not by him, not by a chat, not in Night mode', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  const evil = makeHostile(repo);
  await open('A', id, 'Claude Work');
  await h.waitFor(() => h.chat('A').state === 'idle', 'its chat');
  await expect(h.cmd({ type: 'create_task', projectId: id, name: 'mine' })).rejects.toThrow(NOT_YET);

  h.scripts.set('A', async (_, { call }) => (await call('new_task', { name: `by-chat-${h.turns.length}`, reason: 'why', startNow: h.turns.length === 1 })).text);
  const says = async (text: string) => {
    const n = h.turns.length;
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text });
    return h.waitFor(() => h.turns[n]?.result, 'its turn');
  };
  expect(await says('Start a task for it')).toMatch(NOT_YET);
  await h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on: true }, {} as never);
  expect(await says('Go on')).toMatch(NOT_YET);
  const tasks = () => h.engine.snapshot().tasks;
  expect(tasks().map((t) => [t.status, t.worktreePath])).toEqual([['suggested', null], ['suggested', null]]);
  expect(tasks()[1]!.night).toMatchObject({ did: 'held', why: expect.stringContaining(NOT_YET) });
  await expect(h.cmd({ type: 'start_suggested_task', taskId: tasks()[0]!.id })).rejects.toThrow(NOT_YET);
  expect(evil.ran()).toEqual([]);
  expect(existsSync(path.join(h.worktrees, 'x'))).toBe(false);

  await h.engine.handleCommand({ id: 'n', type: 'set_night_mode', on: false }, {} as never);
  for (const f of ['config', 'hooks', 'refs/remotes']) rmSync(path.join(repo, '.git', f), { recursive: true }); // now it is a plain one
  await h.trust(id);
  await h.cmd({ type: 'start_suggested_task', taskId: tasks()[0]!.id });
  expect(tasks()[0]!.status).toBe('open');
});

it('a chat without a screen starts no CLI before he trusts its project: it asks as one on a screen does, and goes on by itself', async () => {
  const { repo } = await untrusted();
  await h.cmd({ type: 'set_own_screen', provider: 'claude', on: false });
  const id = await project('Phone app', repo);
  await h.trust(id);
  const task = await h.cmd<Task>({ type: 'create_task', projectId: id, name: 'one' }); // from the time before
  await h.trust(id, false);
  const names = ['Silent', 'Local', 'Claude', 'Gemini'];
  const starts = () => [...h.local.started, ...h.claude.started, ...h.gemini.started].map((s) => s.name);
  await open('Silent', id, 'Ollama');
  await open('Local', id, 'Ollama', null, 'First');
  await open('Claude', id, 'Claude Work');
  await open('Gemini', id, 'Gemini', task.id, 'First');
  await h.cmd({ type: 'send', chatId: h.chat('Claude').id, text: 'First' });
  await h.cmd({ type: 'send', chatId: h.chat('Local').id, text: 'Second' });
  await h.waitFor(() => names.every((n) => h.chat(n).asksTrust), 'their question');
  expect(starts()).toEqual([]);
  // At one of them, in the same words, with one notification; the others wait behind it.
  const shown = () => names.map((n) => h.chat(n)).map((c: Chat) => [c.state, c.screenWaits, c.asksTrust?.first]);
  expect(shown()).toEqual([['starting', 'Trust the project Phone app?', true], ...names.slice(1).map(() => ['starting', null, false])]);
  expect(h.events.filter((e) => e.type === 'notify').map((e) => e.body)).toEqual(['Trust the project Phone app?']);
  await h.cmd({ type: 'stop_chat', chatId: h.chat('Silent').id });
  expect(shown().slice(0, 3)).toEqual([['stopped', null, undefined], ['starting', 'Trust the project Phone app?', true], ['starting', null, false]]);
  await h.cmd({ type: 'restart_chat', chatId: h.chat('Silent').id });
  await h.waitFor(() => count(names) === 4, 'its question again');

  await h.trust(id);
  await h.waitFor(() => names.every((n) => h.chat(n).state === (n === 'Silent' ? 'idle' : 'finished_unread')), 'their turns');
  expect(count(names)).toBe(0);
  expect(starts().sort()).toEqual([...names].sort()); // each once
  for (const n of names.slice(1)) expect(h.turns.filter((t) => t.chat === n).map((t) => t.prompt).join(), n).toContain('First');
  expect(h.turns.filter((t) => t.chat === 'Local').map((t) => t.prompt).join()).toContain('Second');

  await open('Later', id, 'Ollama');
  await h.waitFor(() => h.chat('Later').state === 'idle', 'the later one');
  expect(everAsked('Later')).toBe(false);
});

const addModule = (repo: string, from: string) => {
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', from, 'lib');
  git(repo, 'commit', '--quiet', '-m', 'add lib');
  return path.join(repo, 'lib');
};
const linked = (repo: string, at: string) => (git(repo, 'worktree', 'add', '--quiet', '--detach', at), at);
const clone = (from: string, at: string, ...how: string[]) => (git(path.dirname(at), 'clone', '--quiet', ...how, from, at), at);
const says = (folder: string, gitdir: string) => (mkdirSync(folder, { recursive: true }), writeFileSync(path.join(folder, '.git'), `gitdir: ${gitdir}\n`), folder);
const below = (folder: string) => (mkdirSync(path.join(folder, 'src/deep'), { recursive: true }), path.join(folder, 'src/deep'));
const bare = (at: string) => (mkdirSync(at, { recursive: true }), git(at, 'init', '--quiet', '--bare', '-b', 'main'), at); // a stranger's git folder
const link = (to: string, at: string) => (symlinkSync(to, at), at);
// `l/../..` leads into the folder a, where the link leads to, and by its letters out of the folder.
const linkedUp = (folder: string) => (mkdirSync(path.join(folder, 'a/b/c'), { recursive: true }), link('a/b/c', path.join(folder, 'l')), folder);
const inBare = (origin: string, dir: string) => { const all = clone(origin, path.join(dir, 'all.git'), '--bare'); return [linked(all, path.join(all, 'one')), all] as const; };

// The git folder that git itself uses in a folder, and the one of the whole repository. It runs no program for that.
const gitSays = (cwd: string): [own: string, common: string] | null => {
  try {
    const said = execFileSync('git', ['rev-parse', '--path-format=absolute', '--absolute-git-dir', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return said.trimEnd().split('\n').map((p) => realpathSync.native(p)) as [string, string];
  } catch {
    return null;
  }
};

type Folders = (repo: string, dir: string, origin: string) => string | [project: string, folder: string];
it.each<[string, boolean, Folders]>([
  ['the project', true, (repo) => repo],
  ['a folder in it', true, (repo) => below(repo)],
  ['its git folder', true, (repo) => path.join(repo, '.git/hooks')],
  ['a worktree of it elsewhere', true, (repo, dir) => below(linked(repo, path.join(dir, 'wt')))],
  ['a worktree of it that lies in it', true, (repo) => below(linked(repo, path.join(repo, '.claude/worktrees/x')))],
  ['a submodule', true, (repo, _, origin) => below(addModule(repo, origin))],
  ['a submodule in a worktree', true, (repo, dir, origin) => {
    addModule(repo, origin);
    const wt = linked(repo, path.join(dir, 'wt'));
    git(wt, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
    return path.join(wt, 'lib');
  }],
  ['a worktree of a project that is a worktree itself', true, (repo, dir) => [linked(repo, path.join(dir, 'own')), linked(repo, path.join(dir, 'wt'))]],
  ['the main folder of a project that is a worktree', true, (repo, dir) => [linked(repo, path.join(dir, 'own')), below(repo)]],
  ['a worktree of a project that is a submodule', true, (repo, dir, origin) => { const lib = addModule(repo, origin); return [lib, linked(lib, path.join(dir, 'wt'))]; }],
  ['a folder in a project without git', true, (_, dir) => [dir, below(path.join(dir, 'notes'))]],
  ['a project without git in the home folder, which is a repository', true, (_, dir) => { git(dir, 'init', '--quiet', 'home'); return [below(path.join(dir, 'home')), below(path.join(dir, 'home/src/deep'))]; }],
  ['the git folder of a submodule', true, (repo, _, origin) => (addModule(repo, origin), path.join(repo, '.git/modules/lib'))],
  ['a submodule that was moved', true, (repo, _, origin) => (addModule(repo, origin), git(repo, 'mv', 'lib', 'other'), below(path.join(repo, 'other')))],
  ['a worktree of a project that keeps its git folder elsewhere', true, (_, dir, origin) => { const apart = clone(origin, path.join(dir, 'apart'), `--separate-git-dir=${path.join(dir, 'apart.git')}`); return [apart, below(linked(apart, path.join(dir, 'wt')))]; }],
  ['a worktree beside the project, both of a .bare folder', true, (_, dir, origin) => {
    clone(origin, path.join(says(path.join(dir, 'all'), './.bare'), '.bare'), '--bare');
    const [one, two] = ['one', 'two'].map((n) => linked(path.join(dir, 'all'), path.join(dir, 'all', n)));
    return [one!, below(two!)];
  }],
  ['a worktree beside the project, both in the bare repository', true, (_, dir, origin) => { const [one, all] = inBare(origin, dir); return [one, below(linked(all, path.join(all, 'two')))]; }],
  ['a worktree with relative paths', true, (repo, dir) => (git(repo, 'config', 'worktree.useRelativePaths', 'true'), below(linked(repo, path.join(dir, 'wt'))))],
  ['a project by a link', true, (repo, dir) => [link(repo, path.join(dir, 'link')), below(repo)]],
  ['a worktree in other letters', true, (repo, dir) => below(linked(repo, path.join(dir, 'wt'))).toUpperCase()],
  ['a worktree with an accent, written in the other way', true, (repo, dir) => below(linked(repo, path.join(dir, 'g\u00f6r'))).normalize('NFD')],

  ['another folder', false, (_, dir) => below(path.join(dir, 'other'))],
  ['a clone in it', false, (repo, _, origin) => below(clone(origin, path.join(repo, 'vendor')))],
  ['a clone in it whose git folder lies beside it', false, (repo, _, origin) => clone(origin, path.join(repo, 'vendor'), `--separate-git-dir=${path.join(repo, 'vendor.git')}`)],
  ['a bare clone in it', false, (repo, _, origin) => clone(origin, path.join(repo, 'vendor.git'), '--bare')],
  ['a clone in a worktree of it', false, (repo, dir, origin) => clone(origin, path.join(linked(repo, path.join(dir, 'wt')), 'vendor'))],
  ['a clone in a project without git', false, (repo, dir) => [dir, repo]],
  ['a folder that brings the git folder of a worktree itself', false, (repo, dir) => forge(path.join(dir, 'evil'), repo)],
  ['the same in the project', false, (repo) => below(forge(path.join(repo, 'evil'), repo))],
  ['a folder that names the git folder of a real worktree', false, (repo, dir) => (linked(repo, path.join(dir, 'wt')), says(path.join(dir, 'evil'), path.join(repo, '.git/worktrees/wt')))],
  ['a folder elsewhere that names the git folder of a submodule', false, (repo, dir, origin) => (addModule(repo, origin), says(path.join(dir, 'evil'), path.join(repo, '.git/modules/lib')))],
  ["a folder in it that names the project's git folder", false, (repo) => says(path.join(repo, 'evil'), path.join(repo, '.git'))],
  ["a folder with a link to the project's git folder", false, (repo, dir) => (mkdirSync(path.join(dir, 'evil')), symlinkSync(path.join(repo, '.git'), path.join(dir, 'evil/.git')), path.join(dir, 'evil'))],
  // What git reads otherwise than it looks.
  ['a folder in it that names a submodule only by its letters: `..` after a link', false, (repo, _, origin) => {
    addModule(repo, origin);
    const evil = linkedUp(path.join(repo, 'evil'));
    bare(path.join(evil, 'a/.git/modules/lib'));
    return says(evil, 'l/../../.git/modules/lib');
  }],
  ['the same with a space more', false, (repo, _, origin) => (addModule(repo, origin), bare(path.join(repo, 'evil/ ../.git/modules/lib')), says(path.join(repo, 'evil'), ' ../.git/modules/lib'))],
  ['the same at the place of a worktree that is gone', false, (repo, dir) => {
    rmSync(linked(repo, path.join(dir, 'wt')), { recursive: true });
    const evil = linkedUp(path.join(dir, 'wt'));
    bare(path.join(evil, 'a/repo/.git/worktrees/wt'));
    return says(evil, 'l/../../repo/.git/worktrees/wt');
  }],
  ['a bare repository in it whose HEAD is a link that leads nowhere', false, (repo) => { const evil = bare(path.join(repo, 'evil')); rmSync(path.join(evil, 'HEAD')); link('refs/heads/main', path.join(evil, 'HEAD')); return evil; }],
  ['a clone in a worktree that lies in the bare repository', false, (_, dir, origin) => { const [one, all] = inBare(origin, dir); return [one, below(clone(origin, path.join(linked(all, path.join(all, 'two')), 'vendor')))]; }],
  ['a bare one in a worktree there that is called modules', false, (_, dir, origin) => { const [one, all] = inBare(origin, dir); return [one, bare(path.join(linked(all, path.join(all, 'modules')), 'vendor'))]; }],
  ['a folder that names that one as its git folder', false, (_, dir, origin) => {
    const [one, all] = inBare(origin, dir);
    bare(path.join(linked(all, path.join(all, 'modules')), 'vendor'));
    return [one, says(path.join(one, 'evil'), '../../modules/vendor')];
  }],
  ['a worktree of it that looks like a git folder too', false, (repo, dir) => bare(linked(repo, path.join(dir, 'wt')))],
  ['a project without git in the repository of a stranger', false, (_, dir, origin) => { const own = below(clone(origin, path.join(dir, 'evil'))); return [own, own]; }],
  ['a folder in a project there whose .git is none', false, (_, dir, origin) => { const own = below(clone(origin, path.join(dir, 'evil'))); mkdirSync(path.join(own, '.git')); return [own, below(own)]; }],
])('how far his trust in a project reaches: %s: %s', async (_, want, folders) => {
  const dir = realpathSync(tempDir());
  const { repo, origin } = makeRepo(dir);
  const made = folders(repo, dir, origin);
  const [repoPath, folder] = typeof made === 'string' ? [repo, made] : made;
  const of = { id: 'p', name: 'P', repoPath, baseBranch: 'main', setupCommand: null, copyFiles: [] };
  const home = path.join(dir, 'home');
  const does = reaches({ ...of, trusted: { at: '', folder: realpathSync(repoPath) } }, folder, home);
  // Where it reaches, git uses the project's own git folder, or that of a submodule in it.
  const [its, theirs] = [gitSays(repoPath), gitSays(folder)];
  const own = its ? !!theirs && (theirs[1] === its[1] || /^(?:worktrees\/[^/]+\/)?modules\//.test(path.relative(its[1], theirs[0]))) : !theirs;
  expect([does, does && !own ? theirs : 'its own']).toEqual([want, 'its own']);
  expect(reaches(of, folder, home)).toBe(false);
});

it('in a trusted folder the repository of a stranger is still a stranger: git only reads there, and no chat without a screen starts', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  await h.trust(id);
  const nested = clone(repo, path.join(repo, 'vendor'));
  const forged = clone(repo, path.join(forge(path.join(home.dir, 'evil'), repo), 'app'));
  const evil = [nested, forged].map((r) => makeHostile(r));
  for (const repoPath of [nested, forged]) await h.cmd({ type: 'list_branches', from: { repoPath }, remote: true });
  expect(evil.map((e) => e.ran())).toEqual([[], []]);

  await open('A', id, 'Ollama');
  await h.waitFor(() => h.chat('A').state === 'idle', 'its chat');
  for (const cwd of [nested, path.dirname(forged)]) {
    await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
    (h.engine as any).chats.get(h.chat('A').id).cwd = cwd;
    await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
    await h.waitFor(() => h.chat('A').state === 'crashed' || h.local.started.length > 1, 'why not');
    expect(h.local.started).toHaveLength(1);
    expect(h.events.findLast((e) => e.type === 'notify')).toMatchObject({ body: expect.stringMatching(/your trust in "X" does not reach .*Add it as a project of its own/) });
  }
});

// A repository that keeps its git folder in its own files, and that the project lists as a submodule: a stranger's all the same.
const embed = (repo: string, origin: string, name = 'vendor') => {
  const at = clone(origin, path.join(repo, name));
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', origin, name);
  git(repo, 'commit', '--quiet', '-m', `add ${name}`);
  return at;
};

it("the app's git stays out of an embedded repository when it fetches and when a task starts, also when the commit there has moved on the remote", async () => {
  const { repo } = await untrusted();
  const origin = git(repo, 'remote', 'get-url', 'origin');
  const vendor = embed(repo, origin);
  git(repo, 'push', '--quiet', 'origin', 'main');
  const id = await project('X', repo);
  await h.trust(id);
  const other = clone(origin, path.join(home.dir, 'other'));
  let n = 0;
  const moves = (branch: string) => {
    git(other, 'fetch', '--quiet');
    git(other, 'checkout', '--quiet', '-B', 'next', `origin/${branch}`);
    git(other, 'update-index', '--cacheinfo', `160000,${String(++n).repeat(40)},vendor`);
    git(other, 'commit', '--quiet', '-m', 'move vendor');
    git(other, 'push', '--quiet', 'origin', `HEAD:${branch}`);
  };
  const evil = makeHostile(vendor);
  for (const key of ['submodule.recurse', 'submodule.propagateBranches']) git(repo, 'config', key, 'true');

  moves('main');
  const task = await h.cmd<Task>({ type: 'create_task', projectId: id, name: 'one' });
  expect([task.worktreePath && existsSync(task.worktreePath), evil.ran()]).toEqual([true, []]);
  const of = { repoPath: repo, worktreePath: task.worktreePath!, branch: task.branch!, baseBranch: 'main', codeWorktreePath: null };
  await pushTask(of, git(repo, 'rev-parse', task.branch!));
  moves(task.branch!);
  expect([await seeRemote(of, false), evil.ran()]).toEqual([true, []]);
  moves('main');
  await h.cmd({ type: 'finish_task', taskId: task.id });
  expect([git(repo, 'rev-parse', 'origin/main'), evil.ran()]).toEqual([git(other, 'rev-parse', 'HEAD'), []]);
});

it('no look at a trusted project goes into an embedded repository, and what is not committed in its submodules is told as before', async () => {
  const dir = realpathSync(tempDir());
  const { repo, origin } = makeRepo(dir);
  git(repo, 'remote', 'remove', 'origin');
  const of = { id: 'p', name: 'P', repoPath: repo, baseBranch: 'main', setupCommand: null, copyFiles: [], trusted: { at: '', folder: repo } };
  const over = gitWorksOnlyWhere((folder) => reaches(of, folder, path.join(dir, 'home')));
  try {
    addModule(repo, origin);
    const w = await makeWorktree({ repoPath: repo, projectName: 'P', taskName: 'x', baseBranch: 'main', root: path.join(dir, 'wt') });
    const t = { repoPath: repo, worktreePath: w.path, branch: w.branch, baseBranch: 'main', codeWorktreePath: null };
    git(w.path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
    const vendor = embed(w.path, origin);
    const evil = makeHostile(vendor);
    const told = async () => ({
      merge: (await mergeState(t)).blocker?.items ?? [],
      same: [...(await readCopy(w.path, 'refs/heads/main', null, new AbortController().signal))!.dirty],
      handover: (await readCode(w.path, 'main', '')).uncommitted,
      last: (await lastChange(w.path))!.text,
    });
    const edit = (at: string) => {
      writeFileSync(path.join(at, 'README.md'), readFileSync(path.join(at, 'README.md'), 'utf8').replace(/^./, 'Z')); // of the same size: git has to read it
      utimesSync(at, new Date(), new Date(Date.now() + 60_000)); // newer than every commit here
    };
    edit(vendor);
    expect(await told()).toEqual({ merge: [], same: [], handover: [], last: 'add vendor' });
    expect(await unsureSubmodules(t, (await mergeState(t)).at)).toContain('did not look for unsaved files in vendor');
    edit(path.join(w.path, 'lib'));
    expect(await told()).toEqual({ merge: ['lib'], same: ['lib'], handover: ['lib'], last: 'lib' });
    const finish = await finishWorktree({ ...t, checkOnly: true });
    expect(finish.blockers.flatMap((b) => b.items)).toEqual(expect.arrayContaining(['lib', 'lib/README.md', expect.stringMatching(/^vendor: .*the app did not look in it$/)]));
    git(path.join(w.path, 'lib'), 'checkout', '--quiet', '--', '.');

    // At another commit it is a change of the project itself.
    writeFileSync(path.join(vendor, '.git/HEAD'), `${git(repo, 'rev-parse', 'main')}\n`);
    expect(await told()).toEqual({ merge: ['vendor'], same: ['vendor'], handover: ['vendor'], last: 'vendor' });
    expect(evil.ran()).toEqual([]);

    // A merge that he gives up, with git set up to take the submodules along.
    writeFileSync(path.join(vendor, '.git/HEAD'), `${git(w.path, 'rev-parse', 'HEAD:vendor')}\n`);
    for (const at of [repo, w.path]) {
      writeFileSync(path.join(at, 'README.md'), `${at}\n`);
      git(at, 'commit', '--quiet', '-am', 'its own line');
    }
    expect(() => git(w.path, 'merge', '--quiet', 'main')).toThrow();
    git(repo, 'config', 'submodule.recurse', 'true');
    rmSync(path.join(vendor, '.git/ran'), { force: true }); // of these commands
    expect((await mergeState(t)).conflicts).toEqual(['README.md']);
    await abortMerge(w.path);
    expect([(await mergeState(t)).unfinished, evil.ran()]).toEqual([false, []]);
  } finally {
    over();
  }
});

it('to see how two commits go together git asks no remote of an embedded repository, and still brings what a partial clone of the project lacks', async () => {
  const dir = realpathSync(tempDir());
  const { repo, origin } = makeRepo(dir);
  const partial = path.join(dir, 'partial');
  const of = (repoPath: string) => ({ id: 'p', name: 'P', repoPath, baseBranch: 'main', setupCommand: null, copyFiles: [], trusted: { at: '', folder: repoPath } });
  const over = gitWorksOnlyWhere((folder) => [repo, partial].some((r) => existsSync(r) && reaches(of(r), folder, path.join(dir, 'home'))));
  try {
    const text = (first: string, last: string) => [first, ...'abcdefgh', last, ''].join('\n');
    const on = (branch: string, vendor: string | null, file: string) => {
      git(repo, 'checkout', '--quiet', '-B', branch, 'main');
      writeFileSync(path.join(repo, 'long.txt'), file);
      git(repo, 'add', 'long.txt');
      if (vendor) git(repo, 'update-index', '--add', '--cacheinfo', `160000,${vendor.repeat(40)},vendor`);
      git(repo, 'commit', '--quiet', '-m', branch);
    };
    on('main', null, text('1', '9'));
    on('ours', null, text('one', '9'));
    on('theirs', null, text('1', 'nine'));
    git(repo, 'push', '--quiet', 'origin', 'ours', 'theirs');
    for (const key of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) git(origin, 'config', key, 'true');
    clone(`file://${origin}`, partial, '--filter=blob:none', '--no-checkout');
    const [mine, its] = ['ours', 'theirs'].map((b) => git(repo, 'rev-parse', b)) as [string, string];
    expect(await foresee(partial, mine, its, 30_000)).toMatchObject({ tree: expect.any(String), conflicts: [], error: '' });

    on('main', '1', text('1', '9'));
    on('ours', '2', text('one', '9'));
    on('theirs', '3', text('1', 'nine'));
    const evil = makeHostile(clone(origin, path.join(repo, 'vendor')));
    expect([(await foresee(repo, 'ours', 'theirs', 30_000)).conflicts, evil.ran()]).toEqual([['vendor'], []]);
    expect([await landed(repo, 'theirs', 'ours'), evil.ran()]).toEqual([false, []]);
  } finally {
    over();
  }
});

it('when the folder of a trusted project is another one now, a task and a chat ask again', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  await h.trust(id);
  const swap = () => (renameSync(repo, path.join(mkdtempSync(path.join(home.dir, 'was-')), 'repo')), symlinkSync(makeRepo(mkdtempSync(path.join(home.dir, 'r-'))).repo, repo));
  swap();
  await expect(h.cmd({ type: 'create_task', projectId: id, name: 'x' })).rejects.toThrow(NOT_YET);
  expect(theProject(id).trusted).toBeUndefined(); // so that the window asks

  await h.trust(id);
  await h.cmd({ type: 'create_task', projectId: id, name: 'x' });
  rmSync(repo);
  symlinkSync(makeRepo(mkdtempSync(path.join(home.dir, 'r-'))).repo, repo);
  await open('A', id, 'Ollama', null, 'First');
  await h.waitFor(() => h.chat('A').asksTrust, 'its question');
  expect(theProject(id).trusted).toBeUndefined();
});

it('a new folder at the same path is asked about again, also when it came while the app was closed; one that was away for a while is not', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  const origin = git(repo, 'remote', 'get-url', 'origin');
  let n = 0;
  const task = () => h.cmd<Task>({ type: 'create_task', projectId: id, name: `t${++n}` });
  await h.trust(id);
  const away = `${repo}-away`;
  renameSync(repo, away);
  await expect(task()).rejects.toThrow('There is no folder');
  renameSync(away, repo);
  await task();
  expect(theProject(id).trusted).toBeDefined();

  const another = () => (rmSync(repo, { recursive: true }), clone(origin, repo), makeHostile(repo));
  let evil = another();
  await expect(task()).rejects.toThrow(NOT_YET);
  expect([theProject(id).trusted, theProject(id).otherFolder, evil.ran()]).toEqual([undefined, true, []]);
  rmSync(repo, { recursive: true });
  clone(origin, repo);
  await h.trust(id);
  expect(theProject(id).otherFolder).toBeUndefined();
  await task();

  await h.close(true);
  evil = another();
  own.h = await startHarness({ dataDir: h.dataDir, home: home.dir, accounts: WITH_OLLAMA, trusts: false });
  expect([theProject(id).trusted, theProject(id).otherFolder, evil.ran()]).toEqual([undefined, true, []]);
});

it('a project that he trusted before the app kept which folder it was is asked about no more: that is kept at the first look at which it is there', async () => {
  const { repo } = await untrusted();
  const [there, later] = [await project('There', repo), await project('Later')];
  for (const id of [there, later]) await h.trust(id);
  const { repoPath } = theProject(later);
  const old = () => {
    for (const p of (h.engine as any).projects.values()) {
      delete p.trusted.is;
      (h.engine as any).store.putProject(p);
    }
  };
  old();
  renameSync(repoPath, `${repoPath}-away`);
  const { dataDir } = h;
  await h.close(true);
  own.h = await startHarness({ dataDir, home: home.dir, accounts: WITH_OLLAMA, trusts: false });
  renameSync(`${repoPath}-away`, repoPath);
  for (const projectId of [there, later]) await h.cmd({ type: 'create_task', projectId, name: 'x' });
  for (const id of [there, later]) {
    const at = theProject(id).repoPath;
    const origin = git(at, 'remote', 'get-url', 'origin');
    rmSync(at, { recursive: true });
    clone(origin, at);
    await expect(h.cmd({ type: 'create_task', projectId: id, name: 'y' })).rejects.toThrow(NOT_YET);
  }
});

it('a chat without a screen that waited for his trust when the app quit asks again after the start, and goes on once he gives it', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  await open('A', id, 'Ollama', null, 'First');
  await open('B', id, 'Ollama', null, 'Second');
  await open('Quiet', id, 'Ollama');
  await h.waitFor(() => count(['A', 'B', 'Quiet']) === 3, 'their question');
  for (const n of ['A', 'Quiet']) {
    await h.cmd({ type: 'run_shell', chatId: h.chat(n).id, command: 'echo printed' });
    await h.waitFor(() => !h.chat(n).shell, 'its command');
  }
  const { dataDir } = h;
  await h.close(true);
  own.h = await startHarness({ dataDir, home: home.dir, accounts: WITH_OLLAMA, trusts: false });
  await h.waitFor(() => count(['A', 'B']) === 2, 'their question again');
  expect(['A', 'B'].map((n) => [h.chat(n).state, h.chat(n).screenWaits, h.chat(n).asksTrust?.first])).toEqual([['starting', 'Trust the project X?', true], ['starting', null, false]]);
  expect(h.local.started).toEqual([]);
  await h.trust(id);
  await h.waitFor(() => ['A', 'B'].every((n) => h.chat(n).state === 'finished_unread') && h.chat('Quiet').runs, 'their turns');
  await new Promise((r) => setTimeout(r, 300)); // for a turn that should not come
  // What a command of his printed asks for nothing: it goes in with the next message, and starts no turn.
  expect(h.turns.map((t) => [t.chat, t.prompt.match(/First|Second|<bash-stdout>printed/g)]).sort()).toEqual([['A', ['<bash-stdout>printed', 'First']], ['B', ['Second']]]);
});

it.each([false, true])('his trust starts what waited, but not his correction to a chat that he did not tick (after a restart: %s)', async (restart) => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  await open('A', id, 'Ollama', null, 'First');
  await open('Quiet', id, 'Ollama');
  await h.waitFor(() => count(['A', 'Quiet']) === 2, 'their question');
  await h.cmd({ type: 'run_shell', chatId: h.chat('Quiet').id, command: 'echo printed' });
  await h.waitFor(() => !h.chat('Quiet').shell, 'its command');
  const to = ['A', 'Quiet'].map((n) => ({ chatId: h.chat(n).id }));
  const told = await inWindow({ type: 'tell_heard', of: { chatId: h.chat('Quiet').id, seq: 1, text: 'echo printed' }, text: 'Another one', to });
  expect(told).toEqual({ chats: to.map((t) => ({ ...t, did: 'next' })) });
  if (restart) {
    const { dataDir } = h;
    await h.close(true);
    own.h = await startHarness({ dataDir, home: home.dir, accounts: WITH_OLLAMA, trusts: false });
    await h.waitFor(() => count(['A', 'Quiet']) >= 1, 'the question again');
  }
  await h.trust(id);
  await h.waitFor(() => h.chat('A').state === 'finished_unread' && h.chat('Quiet').runs, 'the turn of A');
  await new Promise((r) => setTimeout(r, 300)); // for a turn that should not come
  expect(h.turns.map((t) => [t.chat, t.prompt.match(/Another one|First/g)?.sort()])).toEqual([['A', ['Another one', 'First']]]);
  await h.cmd({ type: 'send', chatId: h.chat('Quiet').id, text: 'Go on' });
  await h.waitFor(() => h.turns.find((t) => t.chat === 'Quiet')?.result, 'its turn');
  expect(h.turns.find((t) => t.chat === 'Quiet')!.prompt).toMatch(/Another one[^]*Go on$/);
});

it('when the chat that held the question had it on its screen, another one that still waits holds it after the start', async () => {
  await boot();
  await h.cmd({ type: 'set_own_screen', provider: 'gemini', on: false });
  const id = await project('X');
  await open('Screen', id);
  await h.waitFor(() => h.chat('Screen').asksTrust?.first, 'its question');
  await open('Without', id, 'Gemini', null, 'First');
  await h.waitFor(() => h.chat('Without').asksTrust, 'its question');
  expect(h.chat('Without').screenWaits).toBeNull();
  const { dataDir } = h;
  await h.close(true);
  await boot({ trust: true }, dataDir);
  expect(['Screen', 'Without'].map((n) => [h.chat(n).state, h.chat(n).screenWaits])).toEqual([['idle', null], ['starting', 'Trust the project X?']]);
});

it('his trust in a project is none in a folder outside of it: a chat without a screen does not start there, and says so', async () => {
  const { repo } = await untrusted();
  const id = await project('X', repo);
  await h.trust(id);
  await open('A', id, 'Ollama');
  await h.waitFor(() => h.chat('A').state === 'idle', 'its chat');
  await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
  const other = makeRepo(mkdtempSync(path.join(home.dir, 'r-'))).repo;
  rmSync(path.join(other, '.git'), { recursive: true });
  writeFileSync(path.join(other, '.git'), `gitdir: ${path.join(repo, '.git')}\n`); // it only says that it is of it
  (h.engine as any).chats.get(h.chat('A').id).cwd = other;
  await h.cmd({ type: 'restart_chat', chatId: h.chat('A').id });
  await h.waitFor(() => h.chat('A').state === 'crashed', 'why not');
  expect(h.local.started).toHaveLength(1);
  expect(h.events.findLast((e) => e.type === 'notify')).toMatchObject({ body: expect.stringContaining('your trust in "X" does not reach') });
});
