// What a show run needs to know about a show: plan.ts has the first one, flock.ts the second. The conductor plays either.
import type { Slot as RealSlot } from '../real/plan.js';
import type { FakeOrder } from './fake.js';

export type Slot = RealSlot | 'local'; // claude1: Claude Work, claude2: Claude Personal, limited: the made-up account, always at its limit

export interface PlannedChat {
  name: string;
  slot: Slot;
  repo: string;
  task?: string;
  coder?: true;
  under?: string; // its master
  opened?: true; // by that one, not by the script
  terminal?: true; // the user's own `claude`, outside the app
  card?: { knows: string; sendMe: string };
  after?: number; // its order goes out so many seconds after the first chat has read the code
}
export const providerOf = (slot: Slot): 'claude' | 'gemini' | 'local' => (slot === 'gemini' || slot === 'local' ? slot : 'claude');

export interface Names {
  accounts: Partial<Record<Slot, string>>; // as the app calls them
  models: Record<'claude' | 'gemini', { id: string; effort: string | null }>;
}

// What the conductor has seen so far. Chats go by their name in the plan.
export interface Facts {
  opened(chat: string): boolean;
  asked(from: string, to: string, times?: number): boolean;
  answered(from: string, to: string): boolean;
  agents(chat: string): number; // that it started itself
  question(): 'none' | 'asked' | 'answered' | 'went on';
  moved(chat: string): boolean; // at a limit
  committed(task: string): boolean;
  commits(task: string): number;
  merged(task: string): boolean;
  most(): number; // so many subagents worked at the same time in the project of the peak
}

export interface Step {
  id: string;
  scene: string;
  chat: string; // whose step it is
  what: string;
  reminder: string;
  needs?: string; // the step without which this one cannot happen
  happened(f: Facts): boolean;
}

// The subagents of many chats work at the same time, and hold until it is dark: the commands that they wait for end once a file
// with the name `evening` lies in the folder of the run.
export interface Peak {
  repo: string; // the project whose subagents count
  agents: number; // so many together
  seconds: number; // hold for so long
  still: number; // or: no new one started for so long
  latest: number; // seconds after the first chat has read the code: then it is evening in any case
}

export interface Show {
  projects: Record<string, string>; // folder in repos/ -> name in the app
  tasks: Record<string, { repo: string; name: string }>; // folder in solutions/ -> its task
  chats: PlannedChat[];
  rules: string; // of the user's, for all chats
  first: { chat: string; agents: number }; // it reads the code before the others start
  question: { chat: string; option: string; like: RegExp }; // whom the script answers, and with what
  scenes: Record<string, string>;
  sceneOf(from: PlannedChat, to?: PlannedChat): string; // of a message, or of what a chat does alone
  steps: Step[]; // of each chat in their order
  lacks(scene: string, f: Facts): string[]; // why a scene was not seen. Empty: it was
  merged: string[]; // the tasks that the script merges once their tests are green
  peak?: Peak;
  most: { turns: number; points: number }; // the brake, if nothing else is said
  cost: string;
  time: { real: string; fake: string };
  // By chat. turns: about how many it takes with the chats below it, for the brake.
  ordersOf(names: Names): Record<string, { text: string; turns: number }>;
  files?(names: Names, repo: string): Record<string, string>; // more files of a repository
  fakes(names: Names, forgets: boolean): Record<string, FakeOrder>;
  notes: string[]; // what the chat on the local model answers in the rehearsal, one after the other
}
export const chatIn = (show: Show, name: string): PlannedChat | undefined => show.chats.find((c) => c.name === name);
