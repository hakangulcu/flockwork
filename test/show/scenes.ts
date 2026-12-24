// What happened in the run, in the order of time, with who did it to whom: the film is cut by this list (scenes.json).

export interface SceneEvent {
  at: string;
  s: number; // seconds since the run started
  scene: string;
  project: string;
  what:
    | 'chat opened'
    | 'ask sent'
    | 'ask answered'
    | 'subagent started'
    | 'subagent ended'
    | 'question asked'
    | 'question answered'
    | 'limit hit'
    | 'moved to account'
    | 'outside chat found'
    | 'outside chat closed'
    | 'commit'
    | 'tests green'
    | 'tests red'
    | 'merged'
    | 'reminder'
    | 'peak begins'
    | 'evening'; // the subagents of the peak go home
  from: string; // a chat, or "You"
  to: string; // a chat, a branch, an account or "You"; empty when it is about nobody else
  text: string;
  answer?: string; // of 'ask answered': how it begins
}

export class Scenes {
  readonly startedAt = new Date().toISOString();
  lastAt = Date.now(); // when the last one came
  private readonly had = new Map<string, SceneEvent>();

  // Once for each key. at: when it happened, if that is known better than now.
  add(key: string, event: Omit<SceneEvent, 'at' | 's'>, at = new Date().toISOString()): boolean {
    if (this.had.has(key)) return false;
    this.had.set(key, { at, s: Math.round((Date.parse(at) - Date.parse(this.startedAt)) / 100) / 10, ...event });
    this.lastAt = Date.now();
    return true;
  }

  get events(): SceneEvent[] {
    return [...this.had.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
}
