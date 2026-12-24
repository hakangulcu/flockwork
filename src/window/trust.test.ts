// What the window asks before it sends a command that lets git work in a project.
import { expect, it } from 'vitest';
import type { Project } from '../shared/protocol';
import { DemoEngine } from './demo/engine';
import { Model } from './model';
import { tellHome } from './requestAbout';
import { askBefore, inTurn, taskAsk, type TrustAsk } from './trust';

it('a task of a project that he has not trusted asks for that first, with the question of its chats, and nothing else does', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const { id: taskId, projectId } = app.tasks.find((t) => t.status === 'open')!;
  const of = (project: Partial<Project>, asks = 0) =>
    new Model({ ...app, projects: app.projects.map((p) => (p.id === projectId ? { ...p, trusted: undefined, ...project } : p)), chats: app.chats.filter((c) => c.projectId === projectId).map((c, i) => ({ ...c, asksTrust: i < asks ? { since: '2026-12-24T08:00:00Z', first: !i } : undefined })) }, {});
  const create = { type: 'create_task', projectId, name: 'x' } as const;

  const { name, repoPath } = app.projects.find((p) => p.id === projectId)!;
  expect(askBefore(of({}), create)).toMatchObject({ projectId, question: `Trust the project ${name}?`, holds: 'One answer for this task and all later ones of this project.', done: `You trust ${name}.` });
  expect(askBefore(of({}, 2), { type: 'ask_coder', taskId, job: 'commit' })).toMatchObject({ holds: 'One answer for this task, the 2 chats that wait and all later ones of this project.', done: `You trust ${name}. 2 chats start now.` });
  expect(askBefore(of({}), { type: 'finish_task', taskId })).not.toBeNull();
  expect([of({}), of({ otherFolder: true })].map((m) => askBefore(m, create)!.again)).toEqual([undefined, expect.stringContaining('not the folder that you trusted')]);

  for (const body of [{ type: 'finish_task', taskId, anyway: true }, { type: 'get_merge', taskId }, { type: 'dismiss_task', taskId }] as const) expect(askBefore(of({}), body)).toBeNull();
  for (const project of [{ trusted: { at: '2026-12-01T08:00:00Z', folder: repoPath } }, { tooWide: true }] as const) expect(askBefore(of(project), create)).toBeNull();
});

it('names the folder whole, unless it is in his own home', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const named = (repoPath: string) => taskAsk(new Model(app, {}), { ...app.projects[0]!, repoPath, trusted: undefined })!.folder;
  tellHome('/Users/me');
  expect(['/Users/me/code/shop', '/Users/Shared/shop', '/Users/meg/shop'].map(named)).toEqual(['~/code/shop', '/Users/Shared/shop', '/Users/meg/shop']);
  tellHome(undefined);
  expect(named('/Users/me/code/shop')).toBe('/Users/me/code/shop');
});

it('asks about one project after the other, and once for all that waits in it', async () => {
  let shown: { ask: TrustAsk; said(yes: boolean): void } | null = null;
  const now = () => shown?.ask.projectId ?? null;
  const ask = inTurn((x) => (shown = x));
  const of = (projectId: string) => ({ projectId }) as TrustAsk;
  const answers = [ask(of('a')), ask(of('a')), ask(of('b'))];
  expect(now()).toBe('a');
  shown!.said(true);
  expect(now()).toBe('b');
  shown!.said(false);
  expect(now()).toBeNull();
  expect(await Promise.all(answers)).toEqual([true, true, false]);
  void ask(of('a')); // another time is another question
  expect(now()).toBe('a');
});
