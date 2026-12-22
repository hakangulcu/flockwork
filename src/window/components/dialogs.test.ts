import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { HandOver } from '../calm/dialogs/HandOver';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { PermissionCard, ShellRow } from './chat';
import { ImportDialog, NewChatDialog, RemoveProjectDialog, initialImportScope } from './dialogs';
import { outsideChats } from './outside';
import { spanOf } from './Record';

afterEach(() => vi.unstubAllGlobals());

it('a request offers no Allow until it is known that all of it can be read', () => {
  const buttons = (input: unknown) => [...renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool: 'Bash', input, onAnswer() {} })).matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1]);
  expect(buttons({ command: 'npm test' })).toEqual(['See what', 'Deny']);
});

it('New task keeps the branch picked in a project over a reload, and never offers it in another project', () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const [one, two] = app.projects;
  const saved = new Map([['newchat:where', '"+"'], ['newchat:coder', 'true'], ['newchat:base', JSON.stringify({ [one!.id]: 'release/2.4' })]]);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null });
  const html = (projectId: string) => renderToStaticMarkup(createElement(NewChatDialog, { model, projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  const shown = (projectId: string) => /It writes code, on a new branch from ([^<]*)\.</.exec(html(projectId))?.[1];
  expect(shown(one!.id)).toBe('release/2.4');
  expect(shown(two!.id)).toBe(two!.baseBranch);
  const title = () => /<h2[^>]*>([^<]*)</.exec(html(one!.id))?.[1];
  expect(title()).toBe('New task');
  saved.set('newchat:where', '""'); // the user chose another place in the sentence
  expect(title()).toBe('New chat');
});

it('New chat says beside its account how much is left, the tighter limit first', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const app = (new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  const html = (fiveHour: number, weekly: number, more = {}) => {
    const limits = app.accounts.map(({ id: accountId }) => ({ accountId, fiveHour: { usedPct: fiveHour, resetsAt: at(60) }, weekly: { usedPct: weekly, resetsAt: at(120) }, updatedAt: at(-1), ...more }));
    const model = new Model({ ...app, limits }, {}, new Set(), now);
    return renderToStaticMarkup(createElement(NewChatDialog, { model, projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  };
  expect(html(38, 92)).toMatch(/title="week 8% left, 5h 62%"[^]*<small data-is="low">8% of the week left<\/small>/);
  expect(html(100, 40)).toMatch(/title="Full until [^"]+, week 60%"[^]*<small data-is="full">Full until [^<]+<\/small>/);
  expect(html(10, 20, { blockedUntil: at(30) })).toMatch(/<small data-is="full">Full until [^<]+<\/small>/); // refused, whatever the numbers say
});

it('Import shows project toggle and account pills, and DemoEngine imports multiple chats isolating failures', async () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const project = app.projects[0]!;
  const html = renderToStaticMarkup(createElement(ImportDialog, { model, projectId: project.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {} }));
  expect(html).toContain('Which chats should come in?');
  expect(html).toContain('This project');
  expect(html).toContain('All folders');
  expect(html).toContain('All accounts');

  const all = (await demo.send({ type: 'list_existing_chats' })) as { accountId: string; sessionId: string; projectId: string | null }[];
  expect(new Set(all.map((e) => e.accountId)).size).toBeGreaterThan(1);
  expect(all.some((e) => e.projectId === project.id)).toBe(true);

  const res = (await demo.send({
    type: 'import_chats',
    projectId: project.id,
    taskId: null,
    items: [
      { accountId: 'acc-personal', sessionId: 'ex-3' },
      { accountId: 'acc-work', sessionId: 'does-not-exist' },
      { accountId: 'acc-work', sessionId: 'ex-2', forkOpen: true },
      { accountId: 'acc-gemini', sessionId: 'ex-5' },
    ],
  })) as { imported: { id: string; openElsewhere: boolean }[]; failed: { sessionId: string }[] };
  expect(res.imported).toHaveLength(3);
  expect(res.imported[1]!.openElsewhere).toBe(false);
  expect(res.failed.map((f) => f.sessionId)).toEqual(['does-not-exist']);
});

it('Import opens on All folders when the current project has no outside chats and others exist', () => {
  expect(initialImportScope('p1', [{ projectId: 'p2' }, { projectId: null }])).toBe('all');
  expect(initialImportScope('p1', [{ projectId: 'p1' }, { projectId: 'p2' }])).toBe('project');
  expect(initialImportScope('p1', [])).toBe('project');
  expect(initialImportScope(null, [{ projectId: 'p2' }])).toBe('all');
});

it('New chat keeps the project and the place in reach where the rules allow no account that works, and says what to change', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const [first, second] = app.projects;
  const personal = app.accounts.find((a) => a.name === 'Claude Personal')!;
  personal.signedIn = false;
  app.rules = [{ scope: { level: 'project', projectId: first!.id }, allowedAccounts: [personal.id], allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, text: '' }];
  const shown = (projectId: string) =>
    renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} })).replace(/<!-- -->/g, '');
  const html = shown(first!.id);
  expect(html).toContain(`aria-label="Project ${first!.name}"`);
  expect(html).toContain('aria-label="Place on its own"');
  expect(html).toContain(`The settings of ${first!.name} allow only Claude Personal`);
  expect(html).not.toContain('aria-label="Account"');
  expect(shown(second!.id)).toContain('aria-label="Account"');
});

it('New chat asks for the project where none shows, and names it where one does', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const project = (projectId: string) =>
    /aria-label="Project ([^"]*)"/.exec(renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} })))?.[1];
  expect([project(''), project(app.projects[1]!.id)]).toEqual(['choose a project', app.projects[1]!.name]);
});

it('a name that was typed for a chat shows also while More choices is shut', () => {
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'newchat:name' ? '"Payments"' : null) });
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const html = renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  expect(html).toContain('Payments');
});

it('a record of some days begins with the first one and has all of the last one, in the time of this Mac', () => {
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();
  expect(spanOf('own', '2026-12-30', '2026-12-31')).toEqual({ from: at(2026, 12, 30), to: at(2027, 1, 1) });
  expect(spanOf('own', '', '2026-12-31')).toEqual({ from: null, to: at(2027, 1, 1) });
  const t = new Date();
  expect(spanOf('7')).toEqual({ from: at(t.getFullYear(), t.getMonth() + 1, t.getDate() - 6), to: null });
});

it('New chat says what holds: an account whose models are not known, and a task whose code nobody writes', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const task = app.tasks.find((t) => t.status === 'open' && t.coderChatId)!;
  task.coderChatId = null; // its coder was removed
  for (const a of app.accounts) a.models = [];
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'newchat:where' ? JSON.stringify(`t:${task.id}`) : null) });
  const html = renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: task.projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  expect(html).toContain('aria-label="Model its default model"');
  expect(html).toContain(`Nobody writes the code of ${task.name} now`);
  expect(html).not.toContain('start it as a new task');
});

it('Handing over a chat of a full account offers the one with room, and says what goes with it', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const used: Record<string, number> = { 'acc-work': 100, 'acc-personal': 30, 'acc-gemini': 50 };
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  app.limits = app.accounts.map(({ id: accountId }) => ({ accountId, fiveHour: null, weekly: { usedPct: used[accountId] ?? 0, resetsAt: at(120) }, updatedAt: at(-1) }));
  const c = app.chats.find((x) => x.accountId === 'acc-work' && !x.parentId)!;
  Object.assign(c, { state: 'idle', waitingFor: null });
  const html = () => renderToStaticMarkup(createElement(HandOver, { model: new Model(app, {}, new Set(), now), c, what: 'account', run: () => new Promise(() => {}), onClose() {} })).replace(/<!-- -->/g, '');
  expect(html()).toContain('Move to Claude Personal</button>');
  expect(html()).toContain('The whole conversation goes with it');
  c.state = 'working';
  expect(html()).toContain('Wait for its turn to end');
  expect(html()).toMatch(/<button[^>]*disabled=""[^>]*>Move<\/button>/);
});

it('Import says that a project is missing, and names the account whose chats could not be read beside those of the others', async () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const none = new Model({ ...app, projects: app.projects.map((p) => ({ ...p, found: true })) }, {}); // folders that show only because a chat is open there
  const html = renderToStaticMarkup(createElement(ImportDialog, { model: none, projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onNewProject() {} }));
  expect(html).toMatch(/there is none yet[^]*Add a project…<\/button>/);

  const run = (body: unknown) => {
    const { accountId } = body as { accountId: string };
    return accountId === 'acc-gemini' ? Promise.reject(new Error('It did not answer.')) : Promise.resolve([{ accountId, sessionId: 's', lastUsedAt: '2026-12-17T12:00:00Z' }]);
  };
  const got = await outsideChats(run, app.accounts);
  expect(got.unread.map((x) => [x.account.id, x.why])).toEqual([['acc-gemini', 'It did not answer.']]);
  expect(got.chats.map((x) => x.accountId)).toContain('acc-work');
});

it('a command that runs in a chat has a button that ends it, and removing its project names it', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const c = Object.assign(app.chats[0]!, { shell: { id: 's1', command: 'npm run migrate', since: '2026-12-17T12:00:00Z' } });
  const row = { kind: 'shell', key: 'k', id: 's1', command: 'npm run migrate' } as unknown as Parameters<typeof ShellRow>[0]['row'];
  expect(renderToStaticMarkup(createElement(ShellRow, { c, row, run: () => new Promise(() => {}) }))).toMatch(/<button[^>]*>End the command</);
  const project = app.projects.find((p) => p.id === c.projectId)!;
  expect(renderToStaticMarkup(createElement(RemoveProjectDialog, { model: new Model(app, {}), project, onClose() {}, onRemove() {} }))).toContain('“npm run migrate”');
});

it('what was written for a new chat and not sent is still there after a quit', () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'newchat:msg' ? '"Check the invoices"' : null) });
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  expect(renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }))).toContain('Check the invoices');
});
