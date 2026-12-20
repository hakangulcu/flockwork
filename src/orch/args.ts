// What the user typed after `orch`.
import type { OrchCli, OrchStart } from '../shared/orch.js';

export const USAGE = `Runs Claude Code or Antigravity here and in the Orchestrator app at the same time.

  orch claude [--account <name>] [--model <name>] [--effort <level>] [first message]
  orch agy    [--account <name>] [--model <name>] [--effort <level>] [first message]

Ctrl+\\ or closing the window leaves the chat running in the app.`;

export type Args = Pick<OrchStart, 'cli' | 'account' | 'model' | 'effort' | 'message'>;
const TAKES = ['account', 'model', 'effort'] as const;
// Words that are commands of the CLIs, not a first message.
const COMMANDS = new Set(['acp', 'agents', 'auth', 'config', 'doctor', 'help', 'install', 'login', 'logout', 'mcp', 'models', 'plugin', 'plugins', 'setup-token', 'update', 'upgrade', 'usage']);

// Null: the user asked for help. Throws what is wrong.
export function readArgs(argv: string[]): Args | null {
  const [cli, ...rest] = argv;
  if (!cli || cli === '--help' || cli === '-h') return null;
  if (cli !== 'claude' && cli !== 'agy') throw new Error(`orch runs claude or agy, not "${cli}".\n\n${USAGE}`);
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
    if (!name) throw new Error(`orch ${cli} does not take ${flag}. It takes --account, --model, --effort and a first message; for anything else run \`${cli}\` itself.`);
    const value = given.length ? given.join('=') : rest[++i];
    if (!value || (!given.length && value.startsWith('-'))) throw new Error(`${flag} needs a value.`);
    args[name] = value;
  }
  if (words.length > 1) throw new Error(`orch ${cli} takes one first message: put it in quotes.`);
  const [message] = words;
  if (message && COMMANDS.has(message)) throw new Error(`orch only opens chats. For this run \`${cli} ${message}\` itself.`);
  return { ...args, message: message ?? null };
}
