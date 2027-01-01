// npm run cli-check: do the installed claude and agy still speak as the adapters expect, and if not, where? It asks the
// CLIs only for their version and help, and counts what the chats on this Mac already wrote (cli-lines.ts): no quota.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { detectAccounts } from '../../src/engine/accounts.js';
import { cliPermissionMode } from '../../src/engine/adapters/claude-common.js';
import { TESTED_CLAUDE_VERSIONS } from '../../src/engine/adapters/claude.js';
import { EFFORTS, chatEnv, findCli, parseVersion, withEmptyDir } from '../../src/engine/adapters/common.js';
import { geminiBrainDir } from '../../src/engine/adapters/gemini-common.js';
import { TESTED_AGY_VERSIONS } from '../../src/engine/adapters/gemini.js';
import { compare, lookAtAgy, lookAtClaude, type Findings, type Look } from './cli-lines.js';
import { realTurn } from './cli-real.js';
import { AGY, CLAUDE } from './cli-shapes.js';

const USAGE = `npm run cli-check -- [--accept] [--real]

--accept  adds the installed version to the tested ones in the source, if the verdict is "fine"
--real    also runs one small turn on the cheapest model through the app's adapters. It says what that costs, and asks first.

Exit code: 0 all fine, 1 something is broken, 2 there is something new or too little to tell.`;

type Provider = 'claude' | 'gemini';
interface Cli {
  provider: Provider;
  command: string;
  name: string;
  tested: readonly string[];
  list: { file: string; name: string }; // where the tested versions are
  sources: string[]; // with the flags that the app gives it
  moreFlags: string[]; // that the source puts together
  values: Record<string, string[]>; // flag -> what the app gives it, as far as the help lists the choices
  subcommands: string[][];
  help(sub: string[]): string[];
}

const ADAPTERS = 'src/engine/adapters';
const CLIS: Cli[] = [
  {
    provider: 'claude',
    command: 'claude',
    name: 'Claude Code',
    tested: TESTED_CLAUDE_VERSIONS,
    list: { file: `${ADAPTERS}/claude.ts`, name: 'TESTED_CLAUDE_VERSIONS' },
    sources: ['claude.ts', 'claude-common.ts', 'local.ts'],
    moreFlags: ['--claudeai', '--console', '--sso'],
    values: {
      '--permission-mode': (['auto', 'accept_edits', 'manual'] as const).map(cliPermissionMode),
      '--effort': [...EFFORTS],
      '--input-format': ['stream-json'],
      '--output-format': ['json', 'stream-json'],
      '--setting-sources': ['user'],
    },
    subcommands: [['auth', 'login'], ['auth', 'logout'], ['auth', 'status']],
    help: (sub) => [...sub, '--help'],
  },
  {
    provider: 'gemini',
    command: 'agy',
    name: 'agy',
    tested: TESTED_AGY_VERSIONS,
    list: { file: `${ADAPTERS}/gemini.ts`, name: 'TESTED_AGY_VERSIONS' },
    sources: ['gemini.ts', 'gemini-config.ts'],
    moreFlags: [],
    values: { '--mode': ['auto'] },
    subcommands: [['acp'], ['login'], ['logout'], ['models'], ['usage']],
    help: (sub) => ['help', ...sub],
  },
];

export interface CheckOptions {
  home?: string;
  path?: string;
  root?: string; // of the source
  say?(line: string): void;
  ask?(question: string): Promise<string>;
}

export async function main(argv: string[], options: CheckOptions = {}): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { accept: { type: 'boolean' }, real: { type: 'boolean' }, help: { type: 'boolean' } } });
  const say = options.say ?? ((line: string) => console.log(line));
  if (values.help) {
    say(USAGE);
    return 0;
  }
  const home = options.home ?? os.homedir();
  const pathEnv = options.path ?? process.env.PATH ?? '';
  const root = options.root ?? path.resolve(import.meta.dirname, '../..');
  const codes: number[] = [];
  for (const cli of CLIS) {
    const command = findCli(cli.command, home, pathEnv);
    if (!command) {
      say(`${cli.name}: not installed, so not checked.\n`);
      continue;
    }
    const broken: string[] = [];
    const version = parseVersion(await ask(command, ['--version']));
    if (!version) broken.push('it does not say its version');
    say(`${cli.name} ${version ?? '(version unknown)'}${version && cli.tested.includes(version) ? ', in the list of tested versions' : ', not in the list of tested versions'}`);

    const flags = await checkFlags(cli, command, root);
    say(`  Flags: ${flags.found} of the ${flags.used} that the app uses are in its help, and ${flags.commands} of its ${cli.subcommands.length} subcommands.`);
    broken.push(...flags.missing);

    if (values.real) {
      const problem = await realTurn(cli.provider, command, home, say, options.ask ?? askUser);
      if (problem) broken.push(problem);
    }

    const program = fs.realpathSync(command);
    const accounts = detectAccounts(home, pathEnv).filter((a) => a.provider === cli.provider);
    const installedMs = fs.statSync(program).mtimeMs;
    const known = cli.provider === 'claude' ? CLAUDE : AGY;
    const look =
      cli.provider === 'claude'
        ? await lookAtClaude(accounts.map((a) => a.configDir ?? path.join(home, '.claude')), version ?? '', cli.tested.filter((v) => v !== version), known)
        : await lookAtAgy(accounts.map((a) => geminiBrainDir(a, home)), installedMs, known);
    const found = compare(look, known, inFile(program));
    tell(cli, look, found, version, installedMs, say);

    broken.push(...found.broken);
    const { prompts, replies, calls, results } = look.got;
    const enough = prompts && replies && calls && results;
    const verdict = broken.length
      ? `broken: ${broken.join('; ')}`
      : found.added.length
        ? `new things that we ignore: ${found.added.join('; ')}`
        : !enough
          ? 'cannot tell yet: no chat of this version has a prompt, a reply and a tool call with its result. Use it for a moment, then run this again.'
          : found.needs.length
            ? `cannot tell yet: ${found.needs.map((f) => `only a ${f.tool} that came to its end has ${f.field}`).join('; ')}, and no chat of this version has one. Let a Gemini chat run one command, then run this again.`
            : 'fine';
    if (broken.length && found.added.length) say(`  New, and ignored by the app: ${found.added.join('; ')}.`);
    say(`  Verdict: ${verdict}`);
    if (values.accept && version) say(`  ${verdict === 'fine' ? accept(root, cli, version) : 'Not added to the tested versions: only a version that is fine is.'}`);
    say('');
    codes.push(broken.length ? 1 : verdict === 'fine' ? 0 : 2);
  }
  if (codes.length) say('Not part of this: the CLIs\' own screens and hooks, and what they print without a screen. --real tries the last one, and npm run real-test all of it.');
  return codes.includes(1) ? 1 : codes.includes(2) || !codes.length ? 2 : 0;
}

function tell(cli: Cli, look: Look, found: Findings, version: string | null, installedMs: number, say: (line: string) => void): void {
  const { now, before, got } = look;
  const since = cli.provider === 'gemini' ? ` (agy names no version there: steps since it was installed, ${new Date(installedMs).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })})` : '';
  say(`  Session files: the newest ${look.files}. ${now.n.chat + now.n.agent} have lines of ${version}${since}: ${now.lines}. Compared with ${before.lines} lines of ${cli.provider === 'gemini' ? 'the versions before' : 'the tested versions'}.`);
  say(`  The app's own readers took from them ${got.prompts} prompts, ${got.replies} replies, ${got.calls} tool calls and ${got.results} results.`);
  if (found.unseen.length) say(`  Not in these lines, so not checked: ${found.unseen.join(', ')}.`);
  if (found.gone.length) say(`  Gone, and the app never read them: ${found.gone.join('; ')}.`);
}

/* ---------- the command line ---------- */

// What it prints, on either output: agy writes its help to stderr. In an empty folder, so that it reads no project.
const ask = (command: string, args: string[]): Promise<string> =>
  withEmptyDir((cwd) => new Promise((resolve) => execFile(command, args, { cwd, env: chatEnv(), timeout: 30_000 }, (_err, stdout, stderr) => resolve(`${stdout}\n${stderr}`)).stdin?.end()));

// claude names the form of a flag that takes a file only as --flag[-file].
const has = (help: string, word: string): boolean => new RegExp(`(?<![\\w-])(?:${word}(?![\\w-])${word.endsWith('-file') ? `|${word.slice(0, -5)}\\[-file\\]` : ''})`).test(help);
const listed = (help: string, command: string): boolean => new RegExp(`^ {2,}(?:[\\w-]+\\|)*${command}(?:\\||\\s|$)`, 'm').test(help);
// What the help says of one flag: up to the next.
const about = (help: string, flag: string): string => new RegExp(`^ {2,6}(?:-\\w, )?${flag}(?![\\w-])[^]*?(?=^ {2,6}-|(?![^]))`, 'm').exec(help)?.[0] ?? '';

async function checkFlags(cli: Cli, command: string, root: string): Promise<{ used: number; found: number; commands: number; missing: string[] }> {
  const help = await ask(command, ['--help']);
  const missing: string[] = [];
  let all = help;
  let commands = 0;
  for (const sub of cli.subcommands) {
    // Only what the help lists is asked for its own: another word would be a prompt.
    let there = listed(help, sub[0]!) && (cli.help([])[0] !== 'help' || listed(help, 'help'));
    if (there && sub[1]) there = listed(await ask(command, cli.help(sub.slice(0, 1))), sub[1]);
    if (there) {
      commands++;
      all += `\n${await ask(command, cli.help(sub))}`;
    } else missing.push(`the subcommand ${sub.join(' ')} is gone`);
  }
  const used = new Map<string, string>(cli.moreFlags.map((f) => [f, cli.sources[0]!]));
  for (const file of cli.sources)
    for (const line of fs.readFileSync(path.join(root, ADAPTERS, file), 'utf8').split('\n'))
      if (!/^\s*\/\/|File(?:Sync)?\('\//.test(line)) for (const [, flag] of line.matchAll(/'(--?[a-z][a-z-]*)'/g)) if (flag !== '--version') used.set(flag!, file); // agy's help does not name that one, and it has answered. A line that runs /bin/cp or another program by its path has flags of that one
  const gone = [...used].filter(([flag]) => !has(all, flag));
  missing.push(...gone.map(([flag, file]) => `the flag ${flag} is gone (${file} uses it)`));
  for (const [flag, values] of Object.entries(cli.values)) {
    const text = about(help, flag);
    if (text) missing.push(...values.filter((v) => !has(text, v)).map((v) => `${flag} does not list ${v} any more`));
  }
  return { used: used.size, found: used.size - gone.length, commands, missing };
}

// Names that a CLI writes stand in its program. Read once, and only when there is a new name.
function inFile(file: string): (name: string) => boolean {
  let program: Buffer | null = null;
  return (name) => (program ??= fs.readFileSync(file)).includes(name);
}

/* ---------- the answer ---------- */

function accept(root: string, cli: Cli, version: string): string {
  if (cli.tested.includes(version)) return `${version} is in the list of tested versions already.`;
  const change = (name: string, from: RegExp, to: string): boolean => {
    const file = path.join(root, name);
    const text = fs.readFileSync(file, 'utf8');
    const changed = text.replace(from, to);
    if (changed !== text) fs.writeFileSync(file, changed);
    return changed !== text;
  };
  if (!change(cli.list.file, new RegExp(`(${cli.list.name} = \\[[^\\]]*)\\]`), `$1, '${version}']`)) throw new Error(`${cli.list.name} is not in ${cli.list.file} any more: add ${version} by hand.`);
  const readme = change('README.md', new RegExp(`(\`${cli.command}\` \\([^)]*–)\`[\\d.]+\``), `$1\`${version}\``);
  return `Added ${version} to ${cli.list.name} in ${cli.list.file}${readme ? ' and to README.md' : '. README.md names the tested versions too: change it by hand'}.`;
}

async function askUser(question: string): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
