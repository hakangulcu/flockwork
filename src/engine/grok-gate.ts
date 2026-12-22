// Grok is off until the user switches it on, and works in no project that they have not opened for it. Both stand in a file of
// the app's data that only the user writes, so that no window and no chat can do it for them:
//   <data>/grok.json   { "on": true, "projects": ["my-app", "/Users/me/code/other"] }
// A project is named as the app names it, or by its folder. A file that is missing or cannot be read is "off". It is read
// again whenever it changed: what it says counts from the next message or start on.
//
// Grok has no sandbox of its own unless the user sets one up: a chat of it can read the whole disk, also a project that is not open.
// The app starts none in such a project, and cannot do more.

import fs from 'node:fs';
import path from 'node:path';
import type { Id, Project, Provider } from '../shared/protocol.js';
import { expandHome, realPath } from './adapters/common.js';
import type { Adapters } from './adapters/types.js';
import { nameKey } from './letters.js';

interface Said {
  on: boolean;
  projects: string[];
}

const OFF: Said = { on: false, projects: [] };

export const GROK_OFF = 'Grok is switched off in this app';

export class GrokGate {
  private read: { sign: string; said: Said } = { sign: '', said: OFF };

  // file: null where the app has no data folder (tests, demo): off.
  constructor(
    private readonly file: string | null,
    private readonly home: string,
  ) {}

  get on(): boolean {
    return this.said().on;
  }

  // The adapters as the engine gets them: while Grok is off there is none for it, so nothing starts, asks or reads it. The others
  // stay as they are: one of them can have such a switch too.
  guard(adapters: Partial<Adapters>): Partial<Adapters> {
    return Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(adapters), grok: { enumerable: true, get: () => (this.on ? adapters.grok : undefined) } });
  }

  assertOn(provider: Provider | undefined): void {
    if (provider === 'grok' && !this.on) throw new Error(`${GROK_OFF}.`);
  }

  // Why Grok may not work in this project, or undefined when it may.
  refusal(projectId: Id, projects: ReadonlyMap<Id, Project>): string | undefined {
    if (!this.on) return GROK_OFF;
    const project = projects.get(projectId);
    if (project && this.opened(project, [...projects.values()])) return undefined;
    return `the project "${project?.name ?? projectId}" is not open for Grok`;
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
