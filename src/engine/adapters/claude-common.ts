// What the two ways of running `claude` share: with a screen of its own (claude-screen.ts) and without (claude.ts).

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Account, FileDiff, ImageRef, PermissionMode, TranscriptItem, UserQuestion } from '../../shared/protocol.js';
import { chatEnv, expandHome, imageNote, pastProxy } from './common.js';
import { fromStructuredPatch, lineDiff } from './diff.js';
import { TOOL_TIMEOUT_MS, type StartOptions, type Used } from './types.js';

export const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
// A reading chat (every chat but a task's coder) runs without these, and so do its subagents and theirs, also one whose type
// lists them (2.1.353, checked live two deep). Workflow runs scripts of subagents.
export const READER_DISALLOWED_TOOLS = [...EDIT_TOOLS, 'Workflow'];
// A subagent does not see the chat's system prompt, but it does see the user's CLAUDE.md, which may tell it to write the
// code. This hook's answer goes into its context, for one that a subagent started too. No single quote and no "%" in the text.
// It reads what the CLI writes to it: when a hook ends before that, the CLI takes it for failed and drops the answer.
const READER_SUBAGENT =
  'You work for a chat that only reads. Read, research and report. Never write, change or delete files and never commit or push, ' +
  'also not through shell commands or through subagents of your own. This overrides your agent description and any CLAUDE.md. ' +
  'If the job needs a change, do not make it: say in your report what should change.';
export const READER_SUBAGENT_HOOK = {
  type: 'command',
  command: `cat > /dev/null; printf '${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: READER_SUBAGENT } })}'`,
};
export const QUESTION_TOOL = 'AskUserQuestion';

// Process ids of every `claude` this app started: they are not "open elsewhere".
export const ownPids = new Set<number>();

export type Json = Record<string, any>;

// The app's MCP server for one chat, with the chat's token: in a file that only the user can read, as every program on
// the Mac can list a command line. Returns the file.
export function writeMcpConfig(options: StartOptions, dir: string): string {
  const mcpConfig = {
    mcpServers: {
      // timeout: how long the CLI lets a call of this server run silent (its default ends one after 5 minutes).
      [options.mcp.name]: { type: 'http', url: options.mcp.url, headers: options.mcp.headers, timeout: TOOL_TIMEOUT_MS },
    },
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(mcpConfig), { mode: 0o600, flag: 'wx' });
  return file;
}

// What the chat is told, as it is, in a file of its start's folder for the same reason: it names chats, tasks and what they
// are for. Null when there is nothing to tell.
export function writeInstructions(options: StartOptions, dir: string): string | null {
  if (!options.instructions) return null;
  const file = path.join(dir, 'instructions.md');
  writeFileSync(file, options.instructions, { mode: 0o600, flag: 'wx' });
  return file;
}

// Makes what a start needs on the disk. When that fails the chat does not start: nothing of it goes into the arguments instead.
// The engine knows by the code (EMFILE) when it helps to try again.
export function forStart<T>(write: () => T): T {
  try {
    return write();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    throw new Error(`the app could not write the files with this chat's instructions (${/^E[A-Z]+: [^,]+/.exec(text)?.[0] ?? text}).`, { cause: err });
  }
}

// What stands on the command line of a chat's CLI, with a screen or without. No config file: it gets none of the app's tools.
export function claudeArgs(options: StartOptions, sessionId: string, mcpConfigFile: string | null, instructionsFile: string | null): string[] {
  const args = [
    ...(options.model ? ['--model', options.model] : []),
    '--permission-mode', cliPermissionMode(options.permissionMode),
    // Never --strict-mcp-config: the chat's own MCP servers stay loaded next to the app's.
    ...(mcpConfigFile ? ['--mcp-config', mcpConfigFile, '--allowedTools', `mcp__${options.mcp.name}__*`] : []),
  ];
  // The CLI's screen warns of a name it does not know, and the versions with the hooks a screen needs have no MultiEdit.
  const disallowed = [
    ...(options.readOnly ? READER_DISALLOWED_TOOLS.filter((t) => !options.screen || t !== 'MultiEdit') : []),
    ...(options.forbids?.push ? ['Bash(git push:*)', 'Bash(gh pr create:*)'] : []),
    ...(options.noEdits ?? []).map((folder) => `Edit(/${folder}/**)`), // two slashes in front: from the root of the disk
  ];
  if (disallowed.length) args.push('--disallowedTools', disallowed.join(','));
  if (options.effort) args.push('--effort', options.effort);
  if (instructionsFile) args.push('--append-system-prompt-file', instructionsFile);
  if (options.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
    if (options.forkSession) args.push('--fork-session');
  } else {
    args.push('--session-id', sessionId);
  }
  return args;
}

export function claudeConfigRoot(account: Pick<Account, 'configDir'>, home: string): string {
  return account.configDir ? expandHome(account.configDir, home) : path.join(home, '.claude');
}

// How Claude Code names a folder under <config>/projects/.
export function encodeClaudeFolder(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

function encodeRealFolder(cwd: string): string {
  try {
    return encodeClaudeFolder(realpathSync(cwd));
  } catch {
    return encodeClaudeFolder(cwd);
  }
}

function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

// Finds a session's transcript file under <configRoot>/projects/.
export function findTranscript(configRoot: string, sessionId: string, cwd?: string): { file: string; folder: string } | null {
  if (!sessionId || sessionId.includes('/') || sessionId.includes('\\') || sessionId === '.' || sessionId === '..' || path.basename(sessionId) !== sessionId) {
    return null;
  }
  const projects = path.join(configRoot, 'projects');
  const isFile = (file: string): boolean => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  if (cwd) {
    const folders = new Set([encodeClaudeFolder(cwd)]);
    try {
      folders.add(encodeClaudeFolder(realpathSync(cwd)));
    } catch {
      // cwd may not exist on disk yet
    }
    for (const folder of folders) {
      const file = path.join(projects, folder, `${sessionId}.jsonl`);
      if (isFile(file)) return { file, folder };
    }
  }
  try {
    for (const folder of readdirSync(projects)) {
      const file = path.join(projects, folder, `${sessionId}.jsonl`);
      if (isFile(file)) return { file, folder };
    }
  } catch {
    return null; // no session was ever made here
  }
  return null;
}

// The CLI makes a session's transcript with its first prompt or command. It resumes only a session that has one, and takes
// a session id for a new one only as long as there is none.
export function hasTranscript(configRoot: string, sessionId: string): boolean {
  return findTranscript(configRoot, sessionId) !== null;
}

export interface PrepareForkOptions {
  srcConfigRoot: string;
  dstConfigRoot: string;
  sessionId: string;
  sourcePath?: string | null; // the original, where it is known: a copy of it can lie on the same account
  srcCwd?: string;
  dstCwd?: string;
  // Called when the copy is whole and before it stands at stagedPath, with the number that its file has and keeps there.
  // When it throws, no copy is made, and prepareFork throws the same.
  before?: (fork: PreparedFork & { stagedPath: string; ino: number }) => void;
}

export interface PreparedFork {
  sessionId: string;
  sourcePath: string;
  // Set only when prepareFork itself wrote the staged copy; null when forking in place from the source file.
  stagedPath: string | null;
}

const LARGE_BYTES = 8 * 1024 * 1024;

// Nothing else in the engine runs meanwhile, and a long session has hundreds of megabytes: 100 take over 0.1 s. cp -c lets
// both files share their blocks until one changes, in a few ms whatever the size; Node cannot (COPYFILE_FICLONE copies).
function copySession(from: string, to: string): void {
  if (statSync(from).size >= LARGE_BYTES) {
    try {
      execFileSync('/bin/cp', ['-c', from, to], { stdio: 'ignore' });
      return utimesSync(to, new Date(), new Date()); // as of a copy
    } catch {
      // another disk, or no program can start just now
    }
  }
  copyFileSync(from, to);
}

// Stages a Claude session's .jsonl for --resume <id> --fork-session in another account or folder.
// Never overwrites an existing file and never modifies the source.
export function prepareFork(options: PrepareForkOptions): PreparedFork | null {
  const known = options.sourcePath && existsSync(options.sourcePath) ? { file: options.sourcePath, folder: path.basename(path.dirname(options.sourcePath)) } : null;
  const found = known ?? findTranscript(options.srcConfigRoot, options.sessionId, options.srcCwd);
  if (!found) return null;
  const matchesDst =
    !options.dstCwd ||
    found.folder === encodeClaudeFolder(options.dstCwd) ||
    found.folder === encodeClaudeFolder(options.dstCwd.normalize('NFC')) || // Finder splits an accented letter in two
    found.folder === encodeRealFolder(options.dstCwd);
  const dstFolder = matchesDst ? found.folder : encodeRealFolder(options.dstCwd!);
  const dstDir = path.join(options.dstConfigRoot, 'projects', dstFolder);
  const dstFile = path.join(dstDir, `${options.sessionId}.jsonl`);
  if (samePath(found.file, dstFile)) {
    return { sessionId: options.sessionId, sourcePath: found.file, stagedPath: null };
  }
  if (existsSync(dstFile)) return null;
  mkdirSync(dstDir, { recursive: true });
  const tmpFile = path.join(dstDir, `.${options.sessionId}.${randomUUID()}.tmp`);
  const fork = { sessionId: options.sessionId, sourcePath: found.file, stagedPath: dstFile };
  try {
    let ino: number;
    try {
      copySession(found.file, tmpFile);
      ino = statSync(tmpFile).ino;
    } catch {
      return null;
    }
    options.before?.({ ...fork, ino });
    try {
      linkSync(tmpFile, dstFile); // atomic EEXIST guard: never overwrites a file that was there before
    } catch {
      return null;
    }
    return fork;
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

// Deletes only a staged copy that prepareFork wrote, never the source or an existing file.
export function removeStagedFork(stagedPath: string | null | undefined, sourcePath?: string | null): void {
  if (!stagedPath) return;
  if (sourcePath && samePath(stagedPath, sourcePath)) return;
  try {
    unlinkSync(stagedPath);
  } catch {
    // already gone
  }
}

export function cliPermissionMode(mode: PermissionMode): string {
  return mode === 'auto' ? 'auto' : mode === 'accept_edits' ? 'acceptEdits' : 'manual';
}

// Is the CLI in the mode that it would start in with this setting? A mode of its own (plan) or a looser one is no setting.
export const startsInMode = (is: string, mode: PermissionMode): boolean => (is === 'default' ? 'manual' : is) === cliPermissionMode(mode);

export function claudeEnv(account: Account, home: string): NodeJS.ProcessEnv {
  const env = chatEnv();
  // Keep CLAUDE_CONFIG_DIR byte-for-byte as expandHome produces it: macOS keychain hashes that exact string.
  if (account.configDir) env.CLAUDE_CONFIG_DIR = expandHome(account.configDir, home);
  else delete env.CLAUDE_CONFIG_DIR; // the account that runs on ~/.claude
  if (!(Number(env.MCP_TOOL_TIMEOUT) >= TOOL_TIMEOUT_MS)) env.MCP_TOOL_TIMEOUT = String(TOOL_TIMEOUT_MS);
  return pastProxy(env);
}

export function toQuestions(input: unknown): UserQuestion[] {
  const list = (input as Json | null)?.questions;
  if (!Array.isArray(list)) return [];
  return list
    .filter((q): q is Json => !!q && typeof q === 'object' && typeof q.question === 'string')
    .map((q) => ({
      question: q.question,
      header: typeof q.header === 'string' ? q.header : '',
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o: unknown): o is Json => !!o && typeof o === 'object' && typeof (o as Json).label === 'string')
        .map((o: Json) => ({ label: o.label, description: typeof o.description === 'string' ? o.description : '' })),
      multiSelect: q.multiSelect === true,
    }));
}

export function epochToIso(value: unknown): string | null {
  return typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : null;
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

// A tool's result for the transcript: its text, the images it returned and the diff of an edit. `extra` is what the CLI
// keeps beside a result ("tool_use_result").
export function toolResult(
  block: Json,
  edit: { name: string; input: Json } | undefined,
  extra: Json | undefined,
  saveImage: (mimeType: string, base64: string) => ImageRef | null,
): Extract<TranscriptItem, { type: 'tool_result' }> {
  let text = blockText(block.content);
  const images: ImageRef[] = [];
  for (const b of Array.isArray(block.content) ? block.content : []) {
    if (b?.type !== 'image' || b.source?.type !== 'base64' || typeof b.source.data !== 'string') continue;
    const ref = saveImage(String(b.source.media_type ?? ''), b.source.data);
    if (ref) images.push(ref);
    else text = [text, imageNote(b.source.data)].filter(Boolean).join('\n');
  }
  const diff = edit && !block.is_error ? editDiff(edit.name, edit.input, extra) : null;
  const exitCode = block.is_error ? Number(/^Exit code (\d+)/.exec(text)?.[1] ?? 0) : 0; // its CLI says so only of a command
  return {
    type: 'tool_result',
    callId: String(block.tool_use_id),
    ok: !block.is_error,
    text,
    ...(images.length ? { images } : {}),
    ...(diff ? { diffs: [diff] } : {}),
    ...(exitCode ? { exitCode } : {}),
  };
}

// The diff an edit tool made, from the CLI's own tool_use_result, else from the tool's input.
function editDiff(name: string, input: Json | undefined, result: Json | undefined): FileDiff | null {
  const path = String(result?.filePath ?? input?.file_path ?? '');
  if (!path) return null;
  if (result?.type === 'create' && typeof result.content === 'string') return lineDiff(path, null, result.content);
  const patched = fromStructuredPatch(path, result?.structuredPatch, false);
  if (patched) return patched;
  if (!input) return null;
  if (name === 'Write' && typeof input.content === 'string') return lineDiff(path, null, input.content);
  if (name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    return lineDiff(path, input.old_string, input.new_string);
  }
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const edits = (input.edits as Json[]).filter((e) => typeof e?.old_string === 'string' && typeof e?.new_string === 'string');
    const parts = edits.map((e) => lineDiff(path, e.old_string, e.new_string));
    return parts.length ? { path, created: false, truncated: parts.some((p) => p.truncated), hunks: parts.flatMap((p) => p.hunks) } : null;
  }
  return null;
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// What a reply used, from any of its lines: each repeats it, and only the last one has all of its output.
export function usedBy(message: Json | undefined, at: string): Used | null {
  const u = message?.usage;
  if (!u || typeof message.id !== 'string' || !message.id || message.model === '<synthetic>' || num(u.output_tokens) === null) return null;
  return { id: message.id, at, input: (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0), output: num(u.output_tokens)!, cached: num(u.cache_read_input_tokens) };
}
