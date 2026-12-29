// What the user typed after `flockwork`.
import { BRANCH_MAX, BRANCHES_MAX, type OrchCli, type OrchStart, type OrchUnheard } from '../shared/orch.js';

export const USAGE = `Runs Claude Code or Antigravity here and in the Flockwork app at the same time.

  flockwork         opens the app, or brings it to the front
  flockwork claude [--account <name>] [--model <name>] [--effort <level>] [first message]
  flockwork agy    [--account <name>] [--model <name>] [--effort <level>] [first message]
  flockwork unheard [--branch <name>]... [--all]
                    for a Claude chat, in its own shell: what its agents left out, made up
                    or decided on the branches that it pushed, and the user was not told.
                    --all also prints what the model thought less worth a stop

Start a chat in the folder of a project, while the app is open.
Ctrl+\\ or closing the window leaves the chat running in the app.`;

export type Args = Pick<OrchStart, 'cli' | 'account' | 'model' | 'effort' | 'message'>;
const TAKES = ['account', 'model', 'effort'] as const;
// Words that are commands of the CLIs, not a first message.
const COMMANDS = new Set(['acp', 'agents', 'auth', 'config', 'doctor', 'help', 'install', 'login', 'logout', 'mcp', 'models', 'plugin', 'plugins', 'setup-token', 'update', 'upgrade', 'usage']);

// Null: the user asked for help. Throws what is wrong.
export function readArgs(argv: string[]): Args | null {
  const [cli, ...rest] = argv;
  if (!cli || cli === '--help' || cli === '-h') return null;
  if (cli !== 'claude' && cli !== 'agy') throw new Error(`flockwork runs claude or agy, not "${cli}".\n\n${USAGE}`);
  const args: Args = { cli: cli satisfies OrchCli, account: null, model: null, effort: null, message: null };
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === '--') {
      words.push(...rest.slice(i + 1));
      break;
    }
    if (!word.startsWith('-') || word === '-') {
      words.push(word);
      continue;
    }
    if (word === '--help' || word === '-h') return null;
    const [flag, ...given] = word.split('=');
    const name = TAKES.find((t) => `--${t}` === flag);
    if (!name) throw new Error(`flockwork ${cli} does not take ${flag}. It takes --account, --model, --effort and a first message; for anything else run \`${cli}\` itself.`);
    const value = given.length ? given.join('=') : rest[++i];
    if (!value || (!given.length && value.startsWith('-'))) throw new Error(`${flag} needs a value.`);
    args[name] = value;
  }
  if (words.length > 1) throw new Error(`flockwork ${cli} takes one first message: put it in quotes.`);
  const [message] = words;
  if (message && COMMANDS.has(message)) throw new Error(`flockwork only opens chats. For this run \`${cli} ${message}\` itself.`);
  return { ...args, message: message ?? null };
}

// What stands behind `flockwork unheard`. Null: help. Throws what is wrong.
export function readBranches(words: readonly string[]): Pick<OrchUnheard, 'branches' | 'all'> | null {
  const branches: string[] = [];
  let all = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === '--help' || word === '-h') return null;
    if (word === '--all') {
      all = true;
      continue;
    }
    const name = word === '--branch' ? words[++i] : word.startsWith('--branch=') ? word.slice('--branch='.length) : undefined;
    if (name === undefined && word !== '--branch') throw new Error('flockwork unheard takes only --branch <name>, once for each branch, and --all.');
    if (!name || name.startsWith('-')) throw new Error('--branch needs the name of a branch.');
    branches.push(name);
  }
  if (branches.length > BRANCHES_MAX || branches.some((b) => b.length > BRANCH_MAX)) throw new Error(`flockwork unheard takes at most ${BRANCHES_MAX} branches.`);
  return { branches, all };
}
