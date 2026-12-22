// What can be done with a task, in the menu of its area and, on the new map, of its chats.
import type { Chat, Id, Task } from '../../shared/protocol';
import type { MenuItem } from '../components/parts';
import { taskRun } from '../model';

export interface TaskActs {
  onPickTask(id: Id): void;
  onNewChatIn(taskId: Id): void;
  onStopTask(id: Id): void;
}

export const taskItems = (p: TaskActs, task: Task, chats: Chat[]): MenuItem[] => [
  { label: 'Task details', onPick: () => p.onPickTask(task.id) },
  { label: 'New chat', title: 'In this task', onPick: () => p.onNewChatIn(task.id) },
  ...(taskRun(chats) === 'Stop' ? [{ label: 'Stop everyone', title: 'Stops every chat in this task', onPick: () => p.onStopTask(task.id) }] : []),
];
