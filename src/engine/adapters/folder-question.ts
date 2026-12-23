// The question of a CLI whether its folder is trusted, as Claude Code 2.1.357 and agy 1.6.1 draw it. The app may answer it
// only when nothing about it is in doubt: every line below the title is one that is known here, and the paths are whole ones
// that the app expects. All else is the user's.

export interface FolderTrust {
  repo: string[]; // the project's folder, under each of its names
  cwd: string[]; // the folder that the chat runs in: the same, or a worktree that the app made for it
  given: boolean; // the user trusts the project
}

export interface FolderAsked {
  pointer: number; // the option that it stands on
  yes: number;
  other: string | null; // it names this folder, which is not one of these
}

const LEARN = 'Files here can run code without asking. Learn more';
const CONFIRM = /^enter to confirm \W esc to cancel$/i;
const KNOWN = [
  { title: 'Trust this folder?', says: LEARN, yes: 'Yes, I trust this folder', keys: CONFIRM },
  { title: 'Trust this repository?', from: 'Opened from', says: LEARN, yes: 'Yes, I trust this repository', keys: CONFIRM },
  {
    title: 'Accessing workspace:',
    says: 'Do you trust the contents of this project? Antigravity CLI requires permission to read, edit, and execute files here.',
    yes: 'Yes, I trust this folder',
    keys: /^(?:\W|up|down)*navigate \W enter confirm$/i,
  },
];
const NO = 'No, exit';
const POINTER = /^[❯›>] /;
const BAR = /^[│┃▎▏▌|]\s*/; // Claude draws one beside the two paths of a worktree
const RULE = /^[\s\u2500-\u259f]*$/; // nothing but a line

// Is this the whole path? A long one goes on in the next row, and a space at the break is not drawn.
function isPath(rows: string[], paths: string[]): boolean {
  return paths.some((name) => {
    const whole = name.normalize('NFC');
    let at = 0;
    for (const row of rows) {
      while (at > 0 && whole[at] === ' ') at++;
      const part = row.normalize('NFC');
      if (!whole.startsWith(part, at)) return false;
      at += part.length;
    }
    return at === whole.length;
  });
}

// The question that these rows end in, in words that are known.
export function folderAsked(rows: string[], { repo, cwd }: Pick<FolderTrust, 'repo' | 'cwd'>): FolderAsked | null {
  const lines = rows.map((r) => r.trim()).filter((r) => !RULE.test(r));
  const from = lines.findLastIndex((l) => KNOWN.some((k) => k.title === l));
  const known = KNOWN.find((k) => k.title === lines[from]);
  if (!known) return null;
  const rest = lines.slice(from + 1);
  if (!known.keys.test(rest.pop() ?? '')) return null;
  const options = rest.splice(-2);
  const names = options.map((o) => o.replace(POINTER, ''));
  const yes = names.indexOf(known.yes);
  const pointed = options.flatMap((o, i) => (POINTER.test(o) ? [i] : []));
  if (yes < 0 || names[1 - yes] !== NO || pointed.length !== 1) return null;
  const says = rest.findIndex((_, i) => rest.slice(i).join(' ') === known.says);
  if (says < 0) return null;
  let paths = rest.slice(0, says);
  if (known.from && paths.every((p) => BAR.test(p))) paths = paths.map((p) => p.replace(BAR, '')).filter(Boolean);
  const split = known.from ? paths.indexOf(known.from) : 0;
  const named = known.from ? [paths.slice(0, split), paths.slice(split + 1)] : [paths];
  if (split < 0 || !named.every((n) => n.length)) return null;
  const other = named.find((n, i) => !isPath(n, i < named.length - 1 ? repo : cwd));
  return { pointer: pointed[0]!, yes, other: other?.join('') ?? null };
}
