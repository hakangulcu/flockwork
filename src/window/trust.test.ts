// What the window asks before it sends a command that lets git work in a project.
import { expect, it } from 'vitest';
import type { Project } from '../shared/protocol';
import { DemoEngine } from './demo/engine';
import { Model } from './model';
import { askBefore } from './trust';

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

  for (const body of [{ type: 'finish_task', taskId, anyway: true }, { type: 'get_merge', taskId }, { type: 'dismiss_task', taskId }] as const) expect(askBefore(of({}), body)).toBeNull();
  for (const project of [{ trusted: { at: '2026-12-01T08:00:00Z', folder: repoPath } }, { tooWide: true }] as const) expect(askBefore(of(project), create)).toBeNull();
});
