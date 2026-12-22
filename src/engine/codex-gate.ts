// Codex is off until the user switches it on, and reads no project that they have not opened for it. Both stand in a file of
// the app's data that only the user writes, so that no window and no chat can do it for them:
//   <data>/codex.json   { "on": true, "projects": ["my-app", "/Users/me/code/other"] }
// A project is named as the app names it, or by its folder. A file that is missing or cannot be read is "off". It is read
// again whenever it changed: what it says counts from the next message or start on. For people: docs/codex.md.
//
// Codex lets its commands read the whole disk. So a chat of it also gets the folders that it may not read: the projects that
// are not open, with the worktrees of their tasks, and what holds the words of other chats (the app's data and the folders
// of the other CLIs). Its sandbox keeps to that. A command that the user allows outside the sandbox does not, and neither
// does one that OpenAI's reviewer allows in "auto".

import fs from 'node:fs';
import path from 'node:path';
import type { Account, Id, Project, Provider, Task } from '../shared/protocol.js';
import { expandHome, realPath } from './adapters/common.js';
import type { Adapters } from './adapters/types.js';
import { nameKey } from './letters.js';

interface Said {
  on: boolean;
  projects: string[];
}

const OFF: Said = { on: false, projects: [] };

export const CODEX_OFF = 'Codex is switched off in this app';

export class CodexGate {
  private read: { sign: string; said: Said } = { sign: '', said: OFF };

  // file: null where the app has no data folder (tests, demo): off.
  constructor(
    private readonly file: string | null,
    private readonly home: string,
  ) {}

  get on(): boolean {
    return this.said().on;
  }

  // The adapters as the engine gets them: while Codex is off there is none for it, so nothing starts, asks or reads it.
  guard(adapters: Partial<Adapters>): Partial<Adapters> {
    const on = (): boolean => this.on;
    return {
      ...adapters,
      get codex() {
        return on() ? adapters.codex : undefined;
      },
    };
  }

  assertOn(provider: Provider | undefined): void {
    if (provider === 'codex' && !this.on) throw new Error(`${CODEX_OFF}.`);
  }

  // Why Codex may not work in this project, or undefined when it may.
  refusal(projectId: Id, projects: ReadonlyMap<Id, Project>): string | undefined {
    if (!this.on) return CODEX_OFF;
    const project = projects.get(projectId);
    if (project && this.opened(project, [...projects.values()])) return undefined;
    return `the project "${project?.name ?? projectId}" is not open for Codex`;
  }

  // What a Codex chat may not read, wherever it works. Its own folder can lie in one of these: the nearer one counts there.
  closed(all: { projects: Iterable<Project>; tasks: Iterable<Task>; accounts: Iterable<Pick<Account, 'provider' | 'configDir'>> }): string[] {
    const [projects, tasks, accounts] = [[...all.projects], [...all.tasks], [...all.accounts]];
    const shut = new Set(projects.filter((p) => !this.opened(p, projects)).map((p) => p.id));
    const folders = [
      ...projects.filter((p) => shut.has(p.id)).map((p) => p.repoPath),
      ...tasks.flatMap((t) => (shut.has(t.projectId) && t.worktreePath ? [t.worktreePath] : [])),
      ...accounts.flatMap((a) => (a.provider !== 'codex' && a.configDir ? [expandHome(a.configDir, this.home)] : [])),
      ...['.claude', '.gemini', '.claude.json'].map((f) => path.join(this.home, f)),
      ...(this.file ? [path.dirname(this.file)] : []),
    ];
    return [...new Set(folders.flatMap((f) => [f, realPath(f)]))].sort(); // the sandbox may compare either name
  }

  // A name that two projects have opens neither: only the folder says which one is meant.
  private opened(project: Pick<Project, 'name' | 'repoPath'>, all: readonly Pick<Project, 'name' | 'repoPath'>[]): boolean {
    const { projects } = this.said();
    if (projects.some((p) => path.isAbsolute(expandHome(p, this.home)) && realPath(expandHome(p, this.home)) === realPath(project.repoPath))) return true;
    const key = nameKey(project.name);
    return projects.some((p) => nameKey(p) === key) && all.filter((p) => nameKey(p.name) === key).length === 1;
  }

  private said(): Said {
    if (!this.file) return OFF;
    let sign = '';
    try {
      const st = fs.statSync(this.file);
      sign = `${st.ino} ${st.size} ${st.mtimeMs}`;
      if (sign === this.read.sign) return this.read.said;
      const { on, projects } = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Said>;
      this.read = { sign, said: { on: on === true, projects: Array.isArray(projects) ? projects.filter((p): p is string => typeof p === 'string') : [] } };
    } catch {
      this.read = { sign, said: OFF };
    }
    return this.read.said;
  }
}
