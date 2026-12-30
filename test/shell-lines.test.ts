// The lines from Setup in a real interactive zsh and bash on a pseudo-terminal, with the real installed `flockwork` command.
// Stand-ins: the CLIs, and what `flockwork` starts (the app's Electron). Whatever goes wrong, the CLI itself must start.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { IPty } from 'node-pty';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPty } from '../src/engine/adapters/pty-screen.js';
import { installOrch } from '../src/main/orch-command.js';
import { addLines, lookAtLines } from '../src/main/shell-lines.js';
import { doorDir, doorPath, placesPath } from '../src/shared/orch.js';

const program = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${text}\n`);
  chmodSync(file, 0o755);
};

describe.each(['zsh', 'bash'])('in %s', (shell) => {
  let home: string;
  let repo: string;
  let door: net.Server;
  let terminal: IPty;
  let shown = '';
  let runs = 0;

  beforeAll(async () => {
    home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'orch-fn-')));
    const [bin, dataDir] = [path.join(home, '.local', 'bin'), path.join(home, 'data')];
    repo = path.join(home, 'my repo');
    for (const dir of [`${repo}/deep`, `${repo}/other/.git`, `${home}/elsewhere`, `${home}/.claude`, `${home}/.claude-two`, `${home}/.claude-unknown`, `${home}/dist/orch`, doorDir(dataDir)]) mkdirSync(dir, { recursive: true });
    for (const cli of ['claude', 'agy']) program(path.join(bin, cli), `printf 'CLI ${cli}'; printf '<%s>' "$@"; echo " $PWD|$MINE"; [ -z "$READS" ] || { read typed; echo "typed $typed"; }; exit 7`);
    program(
      path.join(home, 'electron'),
      `case $FAKE in
  dies) echo broken >&2; exit 1 ;;
  killed) kill -9 $$ ;;
  slow) sleep 5 ;;
esac
shift; echo opened >&3
printf 'APP'; printf '<%s>' "$@"; echo; exit 3`,
    );
    writeFileSync(path.join(home, 'dist', 'orch', 'main.js'), '');
    door = net.createServer().listen(doorPath(dataDir));
    writeFileSync(placesPath(dataDir), `folder ${repo}\nclaude ${home}/.claude\nclaude ${home}/.claude-two\nagy ${home}\n`);
    const { file } = installOrch({ home, pathEnv: bin, binary: path.join(home, 'electron'), folder: home, dataDir });
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ZDOTDIR: home, TERM: 'xterm', LANG: 'en_US.UTF-8', BASH_SILENCE_DEPRECATION_WARNING: '1' };
    writeFileSync(path.join(home, shell === 'zsh' ? '.zshrc' : '.bash_profile'), "PS1='$ '\nset -u\n");
    const place = { home, shell: `/bin/${shell}`, env, orch: file! };
    // The second setting beside it: its folder comes first on the PATH.
    const front = path.join(home, "it's a", 'bin');
    program(path.join(front, 'claude'), '[ -z "$SAYS" ] || printf "FRONT "; exec ~/.local/bin/claude "$@"');
    for (const of of [place, { ...place, front }]) expect(await addLines(of, (await lookAtLines(of, true)).stamp)).toMatchObject({ state: 'added' });
    terminal = loadPty().spawn(`/bin/${shell}`, ['-l', '-i'], { cols: 300, rows: 24, cwd: repo, env });
    terminal.onData((d) => (shown += d));
    await until(() => shown.includes('$ '));
  });
  afterAll(async () => {
    const ended = new Promise((r) => terminal.onExit(r));
    terminal.kill('SIGKILL'); // at a hangup it would write its history there first
    await ended;
    door.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); // what it started may end a little later
  });

  const until = async (test: () => boolean) => {
    for (const end = Date.now() + 45_000; !test(); ) {
      if (Date.now() > end) throw new Error(`Timed out: ${JSON.stringify(shown.slice(-2_000))}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  // What a command line prints, and its exit code.
  async function type(line: string): Promise<string> {
    const [from, end] = [shown.length, `END${++runs}:`];
    terminal.write(`${line}; echo "END""${runs}:$?."\r`);
    await until(() => new RegExp(`${end}\\d+\\.[\\s\\S]*\\$ `).test(shown.slice(from))); // up to the next prompt
    // Bash 3.2 itself says this now and then on a busy Mac, of any pipeline ("true | cat"), and goes on.
    const out = shown.slice(from).replace(/bash: child setpgid \([^\n]*\n/g, '');
    return stripVTControlCharacters(out.slice(out.indexOf('\n') + 1, out.indexOf('.', out.indexOf(end)))).replaceAll('\r', '').replace(end, '');
  }
  const app = (args: string) => expect.stringMatching(new RegExp(`^APP<checked>${args}\\n3$`));
  const cli = (args: string, where = '[^\\n]*') => expect.stringMatching(new RegExp(`^CLI ${args} ${where}\\n7$`));

  it.each([
    ['claude', '<claude>'],
    ['agy', '<agy>'],
    ['ANTHROPIC_API_KEY=x agy', '<agy>'],
    ['claude --model opus --effort=high "look at  the \\$HOME"', '<claude><--model><opus><--effort=high><look at  the \\$HOME>'],
    ['(cd deep && claude)', '<claude>'],
    ['CLAUDE_CONFIG_DIR=~/.claude-two claude', '<claude>'],
    ['CLAUDE_CONFIG_DIR=$HOME/elsewhere/../.claude-two claude', '<claude>'],
    ['(set -e; claude)', '<claude>'],
  ])('opens in the app: %s', async (line, args) => expect(await type(line)).toEqual(app(args)));

  it.each([
    ['one word, which may be a command', 'claude mcp', 'claude<mcp>'],
    ['a command with words of its own', 'claude mcp add "a b"', 'claude<mcp><add><a b>'],
    ['an argument that flockwork does not know', 'claude --resume', 'claude<--resume>'],
    ['one after others', 'agy --model neon -p "a b"', 'agy<--model><neon><-p><a b>'],
    ['its output is no terminal', 'claude | cat; (exit 7)', 'claude'],
    ['its input is no terminal', 'claude </dev/null', 'claude'],
    ['in a chat of the app', 'ORCHESTRATOR_CHAT=1 claude', 'claude'],
    ["in Claude Code's own shell tool", 'CLAUDECODE=1 claude', 'claude'],
    ['the folder of no project', '(cd ../elsewhere && claude)', 'claude'],
    ['a repository of its own inside the project', '(cd other && claude)', 'claude'],
    ['an account the app does not have', 'CLAUDE_CONFIG_DIR=$HOME/.claude-unknown claude', 'claude'],
    ['the folder of an account that is not there', 'CLAUDE_CONFIG_DIR=/nowhere claude', 'claude'],
    ['another HOME for agy', 'HOME=/usr agy', 'agy'],
    ['flockwork fails before the chat is open', 'FAKE=dies claude "a b"', 'claude<a b>'],
    ['flockwork is killed before the chat is open', 'FAKE=killed claude', 'claude'],
    ['command claude', 'command claude', 'claude'],
    ['the data folder of no app that runs', 'ORCHESTRATOR_DATA_DIR=/nowhere claude', 'claude'],
    ['flockwork says no in a shell that ends at an error', '(set -e; cd ../elsewhere; claude)', 'claude'],
    ['flockwork fails in one', '(set -e; FAKE=dies claude "a b")', 'claude<a b>'],
    ...(shell === 'zsh' ? [['flockwork fails in a function that returns at an error', '(setopt err_return; FAKE=dies claude "a b")', 'claude<a b>'] as [string, string, string]] : []),
    ['a key that decides who pays', 'ANTHROPIC_API_KEY=x claude', 'claude'],
    ['another endpoint, also an empty one', 'ANTHROPIC_BASE_URL= claude', 'claude'],
    ['an account that agy is told', 'AGY_ACCOUNT=x agy', 'agy'],
    ['flockwork is not there', 'mv ~/.local/bin/flockwork ~/o; claude; (exit $(($? * (1 - $(mv ~/o ~/.local/bin/flockwork; echo $?)))))', 'claude'],
  ])('starts the CLI itself: %s', async (_, line, args) => expect(await type(line)).toEqual(cli(args.endsWith('>') ? args : `${args}(?:<>)?`)));

  it('goes on to the folder of the second setting with what does not open in the app, also after its file was read again and once the folder is gone', async () => {
    const [rc, front] = [shell === 'zsh' ? '~/.zshrc' : '~/.bash_profile', `~/"it's a"`];
    expect(await type('SAYS=1 claude --resume')).toMatch(/FRONT CLI claude<--resume>/);
    expect(await type(`source ${rc}; echo "n$(echo "$PATH" | tr : "\\n" | grep -c "it's a")"`)).toMatch(/^n1$/m);
    expect(await type(`mv ${front} ~/gone; source ${rc}; hash -r; claude --resume; mv ~/gone ${front}`)).toContain('CLI claude<--resume>');
  });

  it('gives the CLI the same folder and environment, and what was typed meanwhile', async () => {
    expect(await type('(cd ../elsewhere && MINE=yes claude)')).toEqual(cli('claude(?:<>)?', `${home}/elsewhere\\|yes`));
    const from = shown.length;
    terminal.write('READS=1 FAKE=dies claude\r');
    terminal.write('early\r');
    await until(() => /typed early[\s\S]*\$ /.test(shown.slice(from)));
  });

  it('starts nothing when the user presses Ctrl+C while the chat opens', async () => {
    const from = shown.length;
    terminal.write('FAKE=slow claude\r');
    await until(() => shown.slice(from).includes('\n'));
    await new Promise((r) => setTimeout(r, 300));
    terminal.write('\x03');
    expect(await type('echo next')).toMatch(/next\n0$/);
    expect(shown.slice(from)).not.toContain('CLI claude');
  });
});
