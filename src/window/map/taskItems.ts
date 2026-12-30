// What can be done with a task, in the menu of its area and, on the new map, of its chats.
import type { Chat, Id, Task } from '../../shared/protocol';
import type { MenuItem } from '../components/parts';
import { taskRun } from '../model';
import { NEXT } from '../state/pages';

const IT = NEXT ? 'branch' : 'task'; // on the new map a task is what the user puts chats into

export interface TaskActs {
  onPickTask(id: Id): void;
  onNewChatIn(taskId: Id): void;
  onStopTask(id: Id): void;
}

export const taskItems = (p: TaskActs, task: Task, chats: Chat[]): MenuItem[] => [
  { label: NEXT ? 'Branch details' : 'Task details', onPick: () => p.onPickTask(task.id) },
  { label: 'New chat', title: `In this ${IT}`, onPick: () => p.onNewChatIn(task.id) },
  ...(taskRun(chats) === 'Stop' ? [{ label: 'Stop everyone', title: `Stops every chat in this ${IT}`, onPick: () => p.onStopTask(task.id) }] : []),
];
