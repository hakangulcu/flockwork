// npm run cli-check on a made-up Mac: two CLIs that only print their version and help, and session files with invented lines.
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { FAKE_CLAUDE, scenario } from '../../src/engine/adapters/__fixtures__/harness.js';
import { main } from './cli-check.js';
import { realTurn } from './cli-real.js';

const SOURCE = path.resolve(import.meta.dirname, '../..');
const CLAUDE_HELP = `Options:
  --allowedTools, --allowed-tools <tools...>
  --append-system-prompt <prompt>
  --bare                  give context by --append-system-prompt[-file]
  --disable-slash-commands
  --disallowedTools, --disallowed-tools <tools...>
  --effort <level>        (low, medium, high, xhigh, max)
  --fork-session          with --resume
  --include-partial-messages
  --input-format <format> (choices: "text", "stream-json")
  --mcp-config <configs...>
  --model <model>
  --no-chrome
  --no-session-persistence
  --output-format <format>  (choices: "text", "json",
                          "stream-json")
  --permission-mode <mode>  (choices: "acceptEdits", "auto", "manual")
  --permission-prompts <target>  or --permission-prompt-tool
  -p, --print
  --replay-user-messages  only with
                          --output-format=stream-json
  -r, --resume [value]
  --safe-mode
  --session-id <uuid>
  --setting-sources <sources>  (user, project, local).
  --settings <file-or-json>
  --strict-mcp-config
  --system-prompt <prompt>
  --tools <tools...>
  --verbose

Commands:
  auth        Manage authentication
  login       --claudeai --console --sso
  logout
  status
`;
const AGY_HELP = `  --add-dir
  --conversation
  --mode      (accept-edits, auto, plan)
  --model
  --no-server
  --settings
  --status  --json

Available subcommands:
  acp             Start
  help            Show help
  login
  logout
  models
  usage
`;

function mac({ claude, agy, help = CLAUDE_HELP, words = '' }: { claude: (object | string)[]; agy: object[]; help?: string; words?: string }) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'orch-cli-check-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    writeFileSync(path.join(home, file), text);
  };
  const jsonl = (lines: (object | string)[]) => lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join('');
  // words: names that the program has. agy prints its help to stderr, as the real one does.
  for (const [name, version, text, to] of [['claude', '9.9.9', help, 1], ['agy', '8.8.8', AGY_HELP, 2]] as const) {
    put(`bin/${name}`, `#!/bin/sh\n# ${words}\nif [ "$1" = --version ]; then echo ${version}; else cat >&${to} <<'END'\n${text}END\nfi\n`);
    chmodSync(path.join(home, 'bin', name), 0o755);
    utimesSync(path.join(home, 'bin', name), 1_000, 1_000);
  }
  put('.claude/projects/-secret-project/s1.jsonl', jsonl(claude));
  put('.gemini/antigravity-cli/brain/s2/.system_generated/logs/transcript_full.jsonl', jsonl(agy));
  for (const file of ['README.md', ...['claude.ts', 'claude-common.ts', 'local.ts', 'gemini.ts', 'gemini-config.ts'].map((f) => `src/engine/adapters/${f}`)]) cpSync(path.join(SOURCE, file), path.join(home, 'source', file));
  const run = async (...argv: string[]) => {
    const out: string[] = [];
    const asked: string[] = [];
    const ask = async (question: string) => (asked.push(question), 'no');
    const code = await main(argv, { home, path: path.join(home, 'bin'), root: path.join(home, 'source'), say: (line) => out.push(line), ask });
    const text = out.join('\n');
    return { code, text, asked, verdicts: out.filter((l) => l.startsWith('  Verdict: ')).map((l) => l.slice('  Verdict: '.length)) };
  };
  return { run, source: (file: string) => readFileSync(path.join(home, 'source', file), 'utf8') };
}

let n = 0;
const line = (more: object) => ({ uuid: `u${++n}`, timestamp: '2026-12-22T10:00:00.000Z', isSidechain: false, cwd: '/Users/me/secret-project', entrypoint: 'cli', version: '9.9.9', ...more });
const says = (content: object[], more: object = {}) => line({ type: 'assistant', message: { id: 'm', model: 'secret-model', content, usage: { input_tokens: 1, output_tokens: 1 } }, ...more });
const prompt = line({ type: 'user', message: { role: 'user', content: 'my secret prompt' } });
const call = says([{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/Users/me/secret.ts', old_string: 'secret', new_string: 'secret' } }]);
const result = line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'secret' }] }, toolUseResult: { filePath: '/Users/me/secret.ts', structuredPatch: [] } });
const reply = says([{ type: 'text', text: 'my secret reply' }]);
const CLAUDE_TURN = [prompt, call, result, reply];

const step = (type: string, more: object) => ({ step_index: ++n, source: 'x', type, status: 'DONE', created_at: '2026-12-22T10:00:00Z', ...more });
// A turn with two calls; the log gives their results in the same order, without their names.
const agyTurn = (ofCommand: object) => [
  step('USER_INPUT', { content: 'my secret prompt' }),
  step('PLANNER_RESPONSE', { model: 'secret-model', tool_calls: [{ name: 'secret_tool', args: { secret: '/Users/me/secret' } }, { name: 'run_command', args: {} }] }),
  step('GENERIC', { content: 'secret' }),
  step('GENERIC', { content: 'secret', ...ofCommand }),
  step('PLANNER_RESPONSE', { model: 'secret-model', content: 'my secret reply' }),
];
const AGY_TURN = agyTurn({ exit_code: 0 });

it('says fine when both speak as the adapters expect, asks before a real turn, and --accept adds only a version that is not there', async () => {
  const { run, source } = mac({ claude: CLAUDE_TURN, agy: AGY_TURN });
  const first = await run('--accept', '--real');
  expect(first.verdicts).toEqual(['fine', 'fine']);
  expect(first.code).toBe(0);
  expect(first.text).toContain('It costs less than 1 cent');
  expect(first.asked).toHaveLength(2);
  expect(first.text.match(/Not run\./g)).toHaveLength(2);
  expect(source('src/engine/adapters/claude.ts')).toMatch(/TESTED_CLAUDE_VERSIONS = \[.*, '9\.9\.9'\];/);
  expect(source('src/engine/adapters/gemini.ts')).toMatch(/TESTED_AGY_VERSIONS = \[.*, '8\.8\.8'\];/);
  expect(source('README.md')).toMatch(/`claude` \(tested with `[\d.]+`–`9\.9\.9`\); `agy` \(`[\d.]+`–`8\.8\.8`\)/);
});

it('names what is new, gone or of another type, and never a value, a path or a name that the program does not have', async () => {
  const { run, source } = mac({
    words: 'freshField freshKind freshStep',
    help: CLAUDE_HELP.replace('  --fork-session          with --resume\n', '').replace('"acceptEdits", ', ''),
    claude: [
      ...CLAUDE_TURN.map((l) => ({ ...l, timestamp: 1_797_000_000_000, freshField: 'secret', 'secret-key': 1, '/Users/me/secret': 1 })),
      line({ type: 'freshKind', text: 'secret' }),
      line({ type: 'secret-kind' }),
      line({ type: 'attachment', attachment: { type: 'secret-attachment' } }),
      'a secret that is no JSON',
      reply,
    ],
    agy: [...AGY_TURN.map((l) => ({ ...l, content: undefined })), step('freshStep', { content: 'secret' })],
  });
  const { code, text, verdicts } = await run('--accept');
  expect(code).toBe(1);
  expect(text).not.toMatch(/secret|\/Users/);
  expect(verdicts[0]).toMatch(/^broken: /);
  expect(verdicts[0]).toContain('the flag --fork-session is gone (claude-common.ts uses it)');
  expect(verdicts[0]).toContain('--permission-mode does not list acceptEdits any more');
  expect(verdicts[0]).toContain('user.timestamp: number instead of string, 2 of 2 (claude-history.ts, claude-screen.ts reads it)');
  expect(text).toContain('user.freshField (string): a new field, 2 of 2');
  expect(text).toContain('user.(a name that is not shown) (number): a new field, 2 of 2');
  expect(verdicts[0]).toContain('the app could not read 1 of type none: not JSON');
  expect(text).toContain('freshKind: a new kind, 1');
  expect(text).toContain('attachment/(a name that is not shown): a new kind, 1');
  expect(verdicts[1]).toContain('USER_INPUT.content: missing in 1 of 1 (gemini-log.ts reads it)');
  expect(text).toContain('freshStep: a new kind, 1');
  expect(source('src/engine/adapters/claude.ts')).not.toContain('9.9.9');
});

it('does not say fine for what is only new, nor when there is too little to tell', async () => {
  const { run } = mac({ words: 'freshField', claude: CLAUDE_TURN.map((l) => ({ ...l, freshField: 1 })), agy: AGY_TURN.slice(0, 1) });
  const { code, verdicts } = await run();
  expect(code).toBe(2);
  expect(verdicts[0]).toBe('new things that we ignore: user.freshField (number): a new field, 2 of 2; assistant.freshField (number): a new field, 2 of 2');
  expect(verdicts[1]).toMatch(/^cannot tell yet/);
});

it('misses the exit code of agy only when a command came to its end', async () => {
  const before = AGY_TURN.map((l) => ({ ...l, created_at: '1970-01-01T00:00:01Z' })); // the made-up agy was installed after that
  const check = (ofCommand: object) => mac({ claude: CLAUDE_TURN, agy: [...before, ...agyTurn(ofCommand)] }).run();
  const refused = await check({ status: 'ERROR' });
  expect(refused.verdicts[1]).toMatch(/^cannot tell yet: .*GENERIC\.exit_code.* run one command/);
  expect(refused.text).toMatch(/Not in these lines, so not checked: .*GENERIC\.exit_code/);
  expect(refused.code).toBe(2);
  const ended = await check({});
  expect(ended.verdicts[1]).toMatch(/^broken: GENERIC\.exit_code: gone/);
  expect(ended.code).toBe(1);
});

it('takes a field for gone that the versions before had in most files, and not one that is rare', async () => {
  const { compare, lookAtClaude } = await import('./cli-lines.js');
  const { CLAUDE } = await import('./cli-shapes.js');
  const home = mkdtempSync(path.join(os.tmpdir(), 'orch-cli-check-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, 'projects/p'), { recursive: true });
  for (let i = 0; i < 20; i++) {
    const old = i < 15;
    const more = { version: old ? '1.0.0' : '2.0.0', ...(old && { origin: { kind: 'human' } }), ...(i === 0 && { isCompactSummary: true }) };
    writeFileSync(path.join(home, 'projects/p', `${i}.jsonl`), `${JSON.stringify({ ...prompt, ...more })}\n`);
  }
  const { broken } = compare(await lookAtClaude([home], '2.0.0', ['1.0.0'], CLAUDE), CLAUDE, () => true);
  expect(broken).toEqual(['user.origin: gone, it was in 15 of 15 files of the versions before and is in none of 5 (claude-history.ts, claude-screen.ts reads it)']);
});

it('--real runs one turn through the adapter after a yes, and says when the app does not get it', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orch-cli-check-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const turn = async (text: string) => {
    const init = { models: [{ value: 'haiku', displayName: 'Haiku', description: 'Haiku', supportsEffort: true, supportedEffortLevels: ['low'] }] };
    const out = [{ type: 'assistant', message: { id: 'm', model: 'haiku', content: [{ type: 'text', text }] } }, { type: 'result', subtype: 'success', is_error: false, result: text, usage: {} }];
    const s = scenario(dir, { authStatus: { loggedIn: true }, init, turns: [[{ echo: true }, ...out.map((o) => ({ out: o }))]] });
    const command = path.join(dir, 'claude');
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${FAKE_CLAUDE}" "${s.file}" "$@"\n`, { mode: 0o755 });
    return realTurn('claude', command, dir, () => {}, async () => 'yes');
  };
  expect(await turn('Pineapple')).toBeNull();
  expect(await turn('secret')).toBe('a real turn: the app did not get the reply');
});
