import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { MergeChanges, MergeState, OpenWith, Task } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness } from './harness.js';

vi.setConfig({ testTimeout: 60_000 });

let h: Harness;
const roots: string[] = [];
afterEach(async () => {
  await h?.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// Nothing opens: what `open` would get is written down.
async function world(apps: string[], dataName = 'data') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orchestrator-open-')));
  roots.push(root);
  const dataDir = path.join(root, dataName);
  const folder = path.join(root, 'Applications');
  for (const a of apps) mkdirSync(path.join(folder, `${a}.app`), { recursive: true });
  const opened: string[][] = [];
  const mac = { fails: false };
  h = await startHarness({
    dataDir,
    programs: {
      folders: [folder],
      start: async (args) => {
        opened.push(args);
        if (mac.fails) throw new Error('open ended with 1');
      },
    },
  });
  const { projectId } = await h.setup({ Lead: 'Claude Work' });
  const t = await h.cmd<Task>({ type: 'create_task', projectId, name: 'Local' });
  return { t, opened, mac, app: (name: string) => path.join(folder, `${name}.app`), dir: realpathSync(t.worktreePath!), of: { taskId: t.id } };
}

it('offers only what is installed, keeps the choice, and opens the folder of a task or a chat from its own record', async () => {
  const { opened, mac, app, dir, of } = await world(['Visual Studio Code', 'Zed', 'Terminal'], `-a "it's" $(x) here`);
  const now = () => h.engine.snapshot().openWith;
  expect(now()).toEqual({ editors: [{ id: 'vscode', name: 'VS Code' }, { id: 'zed', name: 'Zed' }], terminals: [{ id: 'terminal', name: 'Terminal' }], editor: 'vscode', terminal: 'terminal' } satisfies OpenWith);
  await h.cmd({ type: 'set_open_with', kind: 'editor', program: 'zed' });
  await expect(h.cmd({ type: 'set_open_with', kind: 'editor', program: 'cursor' })).rejects.toThrow('not on this Mac');
  expect(now()!.editor).toBe('zed');

  await h.cmd({ type: 'open_in', of, what: 'editor' });
  await h.cmd({ type: 'open_in', of, what: 'finder' });
  await h.cmd({ type: 'open_in', of: { chatId: h.chat('Lead').id }, what: 'terminal' });
  expect(opened).toEqual([['-a', app('Zed'), dir], ['-R', dir], ['-a', app('Terminal'), realpathSync(h.repo)]]);

  mac.fails = true;
  await expect(h.cmd({ type: 'open_in', of, what: 'editor' })).rejects.toThrow('Zed did not open: macOS could not start it.');
  opened.length = 0;
  rmSync(dir, { recursive: true });
  await expect(h.cmd({ type: 'open_in', of, what: 'finder' })).rejects.toThrow('is not there any more');
  expect(opened).toEqual([]);
});

it('opens a changed file whatever its name is, and none that leads out of the worktree or was not shown', async () => {
  const { t, opened, app, dir, of } = await world(['Zed', 'Terminal']);
  const odd = `-a "x" 'y'\n$(z).txt`;
  writeFileSync(path.join(dir, odd), 'x\n');
  symlinkSync('/etc/hosts', path.join(dir, 'way-out'));
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'work');
  const { at } = await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id });
  const { files } = (await h.cmd<MergeChanges>({ type: 'get_merge_changes', taskId: t.id, at }))!;
  const edit = (name: string, what: 'editor' | 'terminal' = 'editor') => h.cmd({ type: 'open_in', of, what, file: { at, no: files.findIndex((f) => f.path === name) } });
  await edit(odd);
  expect(opened).toEqual([['-a', app('Zed'), path.join(dir, odd)]]);
  await expect(edit('way-out')).rejects.toThrow('leads out of the folder');
  await expect(edit(odd, 'terminal')).rejects.toThrow('not a file');
  await expect(edit('no such file')).rejects.toThrow('look at them again');
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'more');
  await expect(edit(odd)).rejects.toThrow('look at them again');
  expect(opened).toHaveLength(1);
});

it('shows a changed file that an editor could take for a project in Finder only, also through a link to it', async () => {
  const { t, opened, dir, of } = await world(['Visual Studio Code', 'Xcode']);
  const projects = ['app.code-workspace', 'App.CODE-WORKSPACE.sublime-project', 'Package.swift', 'pom.xml', 'app.iml', 'Makefile'];
  for (const f of projects) writeFileSync(path.join(dir, f), '{}\n');
  symlinkSync('app.code-workspace', path.join(dir, 'plain.ts'));
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'work');
  const { at } = await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id });
  const { files } = (await h.cmd<MergeChanges>({ type: 'get_merge_changes', taskId: t.id, at }))!;
  const open = (name: string, what: 'editor' | 'finder') => h.cmd({ type: 'open_in', of, what, file: { at, no: files.findIndex((f) => f.path === name) } });
  for (const f of [...projects, 'plain.ts']) await expect(open(f, 'editor'), f).rejects.toThrow('only shown in Finder');
  expect(opened).toEqual([]);
  await open('app.code-workspace', 'finder');
  expect(opened).toEqual([['-R', path.join(dir, 'app.code-workspace')]]);
});

it('refuses a task folder that was replaced by a link, for the task, its files and its chats', async () => {
  const { t, opened, dir, of } = await world(['Zed', 'Terminal']);
  await h.cmd({ type: 'open_chat', projectId: t.projectId, taskId: t.id, parentId: null, name: 'Coder', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
  writeFileSync(path.join(dir, 'a.ts'), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'work');
  const { at } = await h.cmd<MergeState>({ type: 'get_merge', taskId: t.id });
  const chat = { chatId: h.chat('Coder').id };
  await h.cmd({ type: 'open_in', of: chat, what: 'editor' }); // as it should be
  expect(opened.splice(0)).toHaveLength(1);
  const refused = async () => {
    await expect(h.cmd({ type: 'open_in', of, what: 'terminal' })).rejects.toThrow('is a link now');
    await expect(h.cmd({ type: 'open_in', of, what: 'editor', file: { at, no: 0 } })).rejects.toThrow('is a link now');
    await expect(h.cmd({ type: 'open_in', of: chat, what: 'editor' })).rejects.toThrow('is a link now');
  };
  const away = path.join(path.dirname(h.dataDir), 'away');
  renameSync(dir, away);
  symlinkSync(away, dir);
  await refused();
  // And the folder that holds the tasks of the project.
  rmSync(dir);
  renameSync(away, dir);
  renameSync(path.dirname(dir), away);
  symlinkSync(away, path.dirname(dir));
  await refused();
  expect(opened).toEqual([]);
});

it('opens the page of a pushed branch on GitHub, and no address of another host', async () => {
  const { t, opened, dir, of } = await world([]);
  const link = () => h.cmd<string | null>({ type: 'get_link', taskId: t.id });
  const remote = (url: string) => git(h.repo, 'config', 'remote.origin.pushurl', url);
  remote('git@github.com:me/app.git');
  expect(await link()).toBeNull(); // not pushed
  git(dir, 'push', '--quiet', h.origin, 'HEAD:task/local');
  git(h.repo, 'fetch', '--quiet', 'origin');
  const page = 'https://github.com/me/app/compare/main...task/local?expand=1';
  expect(await link()).toBe(page);
  await h.cmd({ type: 'open_in', of, what: 'github' });
  expect(opened).toEqual([[page]]);
  // Of a job of agents only the pull request that the engine knows.
  const { projects } = h.engine as unknown as { projects: Map<string, { jobs?: object[] }> };
  projects.get(t.projectId)!.jobs = [{ branch: 'fix-login', pull: { repo: 'me/app', number: 7, url: 'https://evil.example' } }, { branch: 'fix-tax', pull: null }];
  const ofJob = (branch: string, what: 'github' | 'finder' = 'github') => h.cmd({ type: 'open_in', of: { projectId: t.projectId, branch }, what });
  await ofJob('fix-login');
  expect(opened.splice(1)).toEqual([['https://github.com/me/app/pull/7']]);
  for (const no of [ofJob('fix-tax'), ofJob('fix-login', 'finder')]) await expect(no).rejects.toThrow('no pull request');
  for (const url of ['https://github.com.evil.example/me/app.git', 'file:///Applications/Zed.app', '-a Zed']) {
    remote(url);
    await expect(h.cmd({ type: 'open_in', of, what: 'github' })).rejects.toThrow('no page on GitHub');
  }
  expect(opened).toHaveLength(1);
});
