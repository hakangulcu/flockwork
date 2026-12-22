import { expect, it } from 'vitest';
import type { Project, Task } from '../../shared/protocol';
import { importPlace } from './importPlace';

const model = {
  ownProjects: ['web', 'ai'].map((id) => ({ id }) as Project),
  openTasks: (projectId: string) => (projectId === 'web' ? ['dark', 'light'].map((id) => ({ id }) as Task) : []),
};
const chat = (projectId: string | null, matchingTaskId: string | null = null) => ({ projectId, matchingTaskId });
const place = (...[ticked, tab = null, picked = null]: [ticked: ReturnType<typeof chat>[], tab?: string | null, picked?: { projectId: string; taskId?: string } | null]) => {
  const { projectId, taskId, each, projectOf } = importPlace(model, ticked, tab, picked);
  return [projectId, taskId, each, ticked.map(projectOf).join(' ')];
};

it('a chat comes into the project of its folder, and the user is asked where there is none', () => {
  expect(place([])).toEqual(['', '', false, '']);
  expect(place([chat('ai')])).toEqual(['ai', '', false, 'ai']);
  expect(place([chat('ai')], 'web')).toEqual(['ai', '', false, 'ai']);
  expect(place([chat('ai'), chat('web')])).toEqual(['', '', true, 'ai web']); // each to its own
  expect(place([chat('ai'), chat(null)])).toEqual(['', '', false, 'ai ']); // asks
  expect(place([chat(null), chat('ai')], 'web')).toEqual(['', '', true, 'web ai']); // the tab's, where its folder says nothing
  expect(place([chat('found')], 'found')).toEqual(['', '', false, '']); // a folder that is only shown takes none
  expect(place([chat('ai'), chat(null)], null, { projectId: 'web' })).toEqual(['web', '', false, 'web web']);
});

it('a chat comes into a task only when all that come with it were in its worktree, or the user says so', () => {
  expect(place([chat('web', 'dark')])[1]).toBe('dark');
  expect(place([chat('web', 'dark'), chat('web', 'dark')])[1]).toBe('dark');
  expect(place([chat('web', 'dark'), chat('web')])[1]).toBe('');
  expect(place([chat('web', 'dark'), chat('web', 'light')])[1]).toBe('');
  expect(place([chat('web', 'dark')], null, { projectId: 'web', taskId: '' })[1]).toBe('');
  expect(place([chat('web')], null, { projectId: 'web', taskId: 'light' })[1]).toBe('light');
});
