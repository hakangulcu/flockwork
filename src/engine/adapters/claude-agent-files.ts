// What Claude Code keeps about the agents of a session beside its file: <session>/subagents/agent-<id>.meta.json, and for
// those of a workflow subagents/workflows/<run>/agent-<id>.meta.json. The workflow's name is in the name of its script:
// <session>/workflows/scripts/<name>-<run>.js.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentRun, AgentWorktree } from '../../shared/protocol.js';
import type { Json } from './claude-common.js';

const RUNS = 'workflows';

export interface AboutAgent {
  callId: string | null; // the call that started it; a workflow makes none
  job: string;
  model?: string;
  run?: AgentRun;
  worktree?: AgentWorktree;
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return []; // none yet
  }
};

// session: the folder of the session, beside its file.
export function runOf(session: string, id: string, about: Json): AgentRun {
  const script = list(path.join(session, RUNS, 'scripts')).find((f) => f.endsWith(`-${id}.js`));
  return { id, name: script?.slice(0, -`-${id}.js`.length) || 'Workflow', phase: typeof about.workflowPhase === 'string' ? about.workflowPhase : '' };
}

export const modelOf = (about: Json): { model?: string } => (typeof about.model === 'string' && about.model ? { model: about.model } : {});

// The branch that the lines of its session name (gitBranch) is often another one: that of its chat.
export const worktreeOf = ({ worktreePath: path, worktreeBranch: branch, spawnDepth }: Json): { worktree?: AgentWorktree } =>
  typeof path === 'string' && path.startsWith('/') ? { worktree: { path, branch: typeof branch === 'string' && branch ? branch : null, depth: Number(spawnDepth) || 1 } } : {};

// Null: its file is not there yet, or half written.
export function aboutAgent(session: string, id: string): AboutAgent | null {
  const dir = path.join(session, 'subagents');
  for (const run of [null, ...list(path.join(dir, RUNS))]) {
    try {
      const about = JSON.parse(readFileSync(path.join(dir, ...(run ? [RUNS, run] : []), `agent-${id}.meta.json`), 'utf8')) as Json;
      const { toolUseId, description } = about;
      return { callId: typeof toolUseId === 'string' ? toolUseId : null, job: typeof description === 'string' ? description : '', ...modelOf(about), ...worktreeOf(about), ...(run ? { run: runOf(session, run, about) } : {}) };
    } catch {
      // look in the next one
    }
  }
  return null;
}
