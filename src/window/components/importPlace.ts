// Where the chats ticked in the Import dialog go. Kept apart from the dialog so it can be tested.
import type { ExistingChat, Id } from '../../shared/protocol';
import type { Model } from '../model';

export interface ImportPlace {
  projectId: Id; // '': none yet, or each its own
  taskId: Id; // '': outside its tasks
  each: boolean; // every chat goes to the project of its own folder
  projectOf(x: Pick<ExistingChat, 'projectId'>): Id; // '': the user has to say it
}

// Until the user picks a project, a chat goes to the one its folder is in, else to the one that shows (`tab`). A task is
// taken only where all of them were in its worktree. picked: what the user chose; without a taskId, only the project.
export function importPlace(
  model: Pick<Model, 'ownProjects' | 'openTasks'>,
  ticked: readonly Pick<ExistingChat, 'projectId' | 'matchingTaskId'>[],
  tab: Id | null,
  picked: { projectId: Id; taskId?: Id } | null,
): ImportPlace {
  // The engine takes no chats into a project that is only shown.
  const own = (id: Id | null | undefined): Id => (id && model.ownProjects.some((p) => p.id === id) ? id : '');
  const projectOf: ImportPlace['projectOf'] = (x) => own(picked?.projectId) || own(x.projectId) || own(tab);
  const projects = new Set(ticked.map(projectOf));
  const projectId = projects.size === 0 ? own(picked?.projectId) || own(tab) : projects.size === 1 ? [...projects][0]! : '';
  const tasks = new Set(ticked.map((x) => x.matchingTaskId ?? ''));
  const wanted = picked?.taskId ?? (tasks.size === 1 ? [...tasks][0]! : '');
  return {
    projectId,
    taskId: projectId && model.openTasks(projectId).some((t) => t.id === wanted) ? wanted : '',
    each: projects.size > 1 && !projects.has(''),
    projectOf,
  };
}
