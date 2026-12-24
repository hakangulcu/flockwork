// The question of a CLI whether its folder is trusted, as Claude Code 2.1.357, agy 1.6.1 and agy 1.6.3 draw it. The app may
// answer it only when nothing about it is in doubt: every line below the title is one that is known here, and the paths are
// whole ones that the app expects. All else is the user's.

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
const SAYS = [LEARN, `${LEARN}: https://code.claude.com/docs/en/permissions`]; // the address where the terminal has no links
const CONFIRM = /^enter to confirm \W esc to cancel$/i;
// The row that agy 1.6.3 draws below its question: the mode, unless it is the one that asks, the agent, if one is set, the model
// and the effort. For about half a second it names only the model of the user's settings: "Orchestrator (Neon)".
const STATUS = /^(?:(?:default|accept-edits|auto|plan) · )?(?:(?:(?! · ).)+ · )?(?:Gemini|Claude|GPT)(?:[ -][A-Z0-9][\w.]*){1,3} · (?:low|medium|high|xhigh)$/;
const KNOWN = [
  { title: 'Trust this folder?', says: SAYS, yes: 'Yes, I trust this folder', keys: CONFIRM },
  { title: 'Trust this repository?', from: 'Opened from', says: SAYS, yes: 'Yes, I trust this repository', keys: CONFIRM },
  {
    title: 'Accessing workspace:',
    says: ['Do you trust the contents of this project? Antigravity CLI requires permission to read, edit, and execute files here.'],
    yes: 'Yes, I trust this folder',
    keys: /^(?:\W|up|down)*navigate \W enter confirm$/i,
    status: STATUS,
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

// The two paths of a worktree, at each place where the second can begin: on a row below these words or behind them, and a
// path can hold them too. Without the bar, a path that stands behind them is whole, and so is the one above.
function twoPaths(rows: string[], from: string, bar: boolean): [string[], string[]][] {
  return rows.flatMap((row, i): [string[], string[]][] => {
    const behind = row.startsWith(`${from} /`) && (bar || rows.length === 2) ? [row.slice(from.length + 1)] : null;
    const second = row === from ? rows.slice(i + 1) : behind && [...behind, ...rows.slice(i + 1)];
    return i > 0 && second?.length ? [[rows.slice(0, i), second]] : [];
  });
}

// The question that these rows end in, in words that are known. soon: it is, but for one row below it that may not be whole yet.
export function folderAsked(rows: string[], folder: Pick<FolderTrust, 'repo' | 'cwd'>): FolderAsked | 'soon' | null {
  const lines = rows.map((r) => r.trim()).filter((r) => !RULE.test(r));
  const from = lines.findLastIndex((l) => KNOWN.some((k) => k.title === l));
  const known = KNOWN.find((k) => k.title === lines[from]);
  if (!known) return null;
  const rest = lines.slice(from + 1);
  const { status } = known;
  if (!status || known.keys.test(rest.at(-1) ?? '')) return lines.some((l) => status?.test(l)) ? null : read(known, rest, folder);
  const below = rest.pop() ?? '';
  if (lines.slice(0, -1).some((l) => status.test(l))) return null;
  const asked = read(known, rest, folder);
  return asked && !status.test(below) ? 'soon' : asked;
}

function read(known: (typeof KNOWN)[number], rest: string[], { repo, cwd }: Pick<FolderTrust, 'repo' | 'cwd'>): FolderAsked | null {
  if (!known.keys.test(rest.pop() ?? '')) return null;
  const options = rest.splice(-2);
  const names = options.map((o) => o.replace(POINTER, ''));
  const yes = names.indexOf(known.yes);
  const pointed = options.flatMap((o, i) => (POINTER.test(o) ? [i] : []));
  if (yes < 0 || names[1 - yes] !== NO || pointed.length !== 1) return null;
  const says = rest.findIndex((_, i) => known.says.includes(rest.slice(i).join(' ')));
  if (says < 0) return null;
  let paths = rest.slice(0, says);
  const bar = !!known.from && paths.every((p) => BAR.test(p));
  if (bar) paths = paths.map((p) => p.replace(BAR, '')).filter(Boolean);
  const read = known.from ? twoPaths(paths, known.from, bar) : paths.length ? [[paths]] : [];
  if (!read.length) return null;
  const others = read.map((named) => named.findIndex((n, i) => !isPath(n, i < named.length - 1 ? repo : cwd)));
  if (others.includes(-1)) return { pointer: pointed[0]!, yes, other: null };
  const most = others.indexOf(Math.max(...others)); // where the repository is right, the second one is the other folder
  return { pointer: pointed[0]!, yes, other: read[most]![others[most]!]!.join('') };
}
