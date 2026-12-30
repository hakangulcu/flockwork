// Opens the folder of a task or a chat, a file that a task changed, or the page of its branch, in the user's own programs.
// It is here and not in the app's main process because the record of tasks and chats is here: the window names one of them
// and what to open it in, never a path, a program or an address. Everything goes through macOS's `open`, without a shell.

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { OpenIn, OpenWith } from '../shared/protocol.js';
import { opensAsFile } from '../shared/plain-file.js';
import { userEnv } from './shell.js';
import { inside, real } from './worktrees.js';

type Kind = 'editor' | 'terminal';
interface Known {
  id: string;
  name: string;
  apps?: string[]; // the names it can have as an app; else `name`
}

// In the order in which one is taken while the user has chosen none. Terminal is on every Mac: who has another uses that.
const KNOWN: Record<Kind, Known[]> = {
  editor: [
    { id: 'vscode', name: 'VS Code', apps: ['Visual Studio Code'] },
    { id: 'cursor', name: 'Cursor' },
    { id: 'zed', name: 'Zed' },
    { id: 'sublime', name: 'Sublime Text' },
    { id: 'idea', name: 'IntelliJ IDEA', apps: ['IntelliJ IDEA', 'IntelliJ IDEA Ultimate', 'IntelliJ IDEA CE', 'IntelliJ IDEA Community Edition'] },
    { id: 'webstorm', name: 'WebStorm' },
    { id: 'pycharm', name: 'PyCharm', apps: ['PyCharm', 'PyCharm Professional Edition', 'PyCharm CE', 'PyCharm Community Edition'] },
    { id: 'phpstorm', name: 'PhpStorm' },
    { id: 'goland', name: 'GoLand' },
    { id: 'rubymine', name: 'RubyMine' },
    { id: 'clion', name: 'CLion' },
    { id: 'rider', name: 'Rider', apps: ['Rider', 'JetBrains Rider'] },
    { id: 'rustrover', name: 'RustRover' },
    { id: 'xcode', name: 'Xcode' },
  ],
  terminal: [
    { id: 'iterm', name: 'iTerm' },
    { id: 'warp', name: 'Warp' },
    { id: 'ghostty', name: 'Ghostty' },
    { id: 'terminal', name: 'Terminal' },
  ],
};

export interface Programs {
  folders: string[]; // where apps are looked for
  start(args: string[]): Promise<void>; // runs `open` with these; rejects when it could not
}

export const macPrograms = (home: string): Programs => ({
  folders: ['/Applications', path.join(home, 'Applications'), path.join(home, 'Applications', 'JetBrains Toolbox'), '/System/Applications/Utilities'],
  start: (args) =>
    new Promise((resolve, reject) => {
      // The opened program inherits this environment: the user's own.
      const child = spawn('/usr/bin/open', args, { env: userEnv(), stdio: 'ignore', timeout: 20_000 });
      child.once('error', reject);
      child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`open ended with ${code}`))));
    }),
});

interface Settings {
  setting(key: string): string | undefined;
  putSetting(key: string, value: string): void;
}

// Whether a folder, or one between it and `root`, was replaced by a link: it would open another place than the record means.
export function isLinked(dir: string, root: string): boolean {
  if (!statSync(dir, { throwIfNoEntry: false })) return false; // gone: said by who opens it
  const above = [root, real(root)].find((r) => dir !== r && inside(dir, r)) ?? path.dirname(dir);
  return real(dir) !== path.join(real(above), path.relative(above, dir));
}

export class Opener {
  constructor(
    private readonly programs: Programs,
    private readonly settings: Settings,
  ) {}

  private installed(kind: Kind): (Known & { app: string })[] {
    return KNOWN[kind].flatMap((k) => {
      const places = this.programs.folders.flatMap((dir) => (k.apps ?? [k.name]).map((name) => path.join(dir, `${name}.app`)));
      const app = places.find((p) => statSync(p, { throwIfNoEntry: false })?.isDirectory());
      return app ? [{ ...k, app }] : [];
    });
  }

  private chosen(kind: Kind): (Known & { app: string }) | undefined {
    const all = this.installed(kind);
    return all.find((k) => k.id === this.settings.setting(`open:${kind}`)) ?? all[0];
  }

  offered(): OpenWith {
    const plain = (kind: Kind) => this.installed(kind).map(({ id, name }) => ({ id, name }));
    return { editors: plain('editor'), terminals: plain('terminal'), editor: this.chosen('editor')?.id ?? null, terminal: this.chosen('terminal')?.id ?? null };
  }

  choose(kind: Kind, id: string): void {
    if (kind !== 'editor' && kind !== 'terminal') throw new Error('Only an editor or a terminal can be chosen.');
    if (!this.installed(kind).some((k) => k.id === id)) throw new Error('That program is not on this Mac any more.');
    this.settings.putSetting(`open:${kind}`, id);
  }

  // `file`: of this folder, from its root.
  async folder(dir: string, what: Exclude<OpenIn, 'github'>, file?: string): Promise<void> {
    if (!path.isAbsolute(dir) || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The folder is not there any more: ${dir}`);
    let target = real(dir); // absolute, so it never reads as an option or an address
    if (file !== undefined) {
      const at = real(path.join(target, file)); // where a link leads
      if (!inside(at, target)) throw new Error(`${file} leads out of the folder of its branch, so it was not opened.`);
      if (!statSync(at, { throwIfNoEntry: false })?.isFile()) throw new Error(`${file} is not in the folder of its branch now.`);
      if (what === 'editor' && !(opensAsFile(file) && opensAsFile(at))) throw new Error(`${file} is only shown in Finder: an editor could open other folders with it.`);
      target = at;
    }
    // Shown in its place, not opened: a folder can have a name that makes macOS start it.
    if (what === 'finder') return this.start('Finder', ['-R', target]);
    if (what !== 'editor' && what !== 'terminal') throw new Error('It can be opened in an editor, a terminal or Finder.');
    if (file !== undefined && what === 'terminal') throw new Error('A terminal opens a folder, not a file.'); // it could run it
    const program = this.chosen(what);
    if (!program) throw new Error(`The app found no ${what} it knows on this Mac.`);
    return this.start(program.name, ['-a', program.app, target]);
  }

  // Only a page that compareLink made of the repository's own remote, and it knows no other host.
  async page(link: string | null): Promise<void> {
    if (!link) throw new Error('This branch has no page on GitHub: it is not pushed, or its remote is elsewhere.');
    const url = new URL(link);
    if (url.origin !== 'https://github.com' || url.username || url.password) throw new Error('Only a page on GitHub can be opened.');
    return this.start('The page', [url.href]);
  }

  private async start(name: string, args: string[]): Promise<void> {
    await this.programs.start(args).catch(() => {
      throw new Error(`${name} did not open: macOS could not start it.`);
    });
  }
}
