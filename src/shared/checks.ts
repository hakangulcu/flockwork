// Which commands test, check types, lint or build, and how they went. One decides on a merge with it: "passed" is said only where
// the command itself proves it. What this file does not know for certain is "unknown", and never settles anything.
// It reads a command as the shell does, as far as it matters here; the runners and script names are closed lists.
import type { CheckKind } from './protocol.js';

export type End = 'passed' | 'failed' | 'unknown';

interface Part {
  words: string[]; // without quotes and redirections
  before: string; // the sign between it and the command in front of it, and the one behind it
  after: string;
  group: string; // which brackets it stands in: "/1/3"
  writes: string[]; // the files its output goes to
  adds?: true; // to one of them behind what is there
  own: number; // so many of its first words are the shell's own, as "if" and "{": in quotes they are not
  names?: true; // it names a function, whose body stands behind it
}

export interface Step {
  words: string[]; // what makes it the same command: with its variables, without what only changes how it prints
  kind: CheckKind | null;
  name: string; // of a check: what it was run for, when that is not everything: "src/a.test.ts"
  whole: string[] | null; // the same check of everything, when `name` only picks some of its tests
  tool: string; // of a check: its runner, or its script ("npm typecheck"): what that runs nobody can say, so it is another one than any runner
  cds: string[] | null; // the folders it went to before; null: nobody can say
  changes: boolean; // it may have changed files here
  sure: boolean; // its flags are known, so that an end without an error means that it went well
  sums: boolean; // the runner itself, and one whose closing lines tell all that went wrong
  make: boolean;
  cd: boolean; // it only goes to a folder
  part: Part;
}
export interface Reading {
  steps: Step[]; // all of it, one after the other
  leaves: string[] | null; // the folders that the shell went to and may stay in
  loose: boolean; // loops, conditions, functions, or far too long: how it ended is not known. A step has a kind only where it ran for certain
}

/* ---------- reading a command ---------- */

const HEREDOC = /<<-?\s*(['"]?)([\w.-]+)\1([^\n]*)(?:\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|\)|$)|$)|$)/g; // without its last line it goes on to the end

function partsOf(command: string): Part[] {
  const text = command.replace(HEREDOC, '$3\n').replace(/\\\r?\n/g, ' ');
  const parts: Part[] = [];
  let words: string[] = [];
  let writes: string[] = [];
  let word: string | null = null;
  let before = '';
  let adds = false;
  let [own, quoted, names] = [0, false, false];
  let [group, groups, target] = ['', 0, false]; // target: the next word is a file that it prints to
  const push = () => {
    if (word !== null) {
      if (!target && !quoted && own === words.length && LOOSE.has(word)) own++;
      target ? writes.push(word) : words.push(word);
      target = false;
    }
    [word, quoted] = [null, false];
  };
  const take = (sign: string) => {
    if (words.length) parts.push({ words, before, after: sign, group, writes, own, ...(adds ? { adds } : {}), ...(names ? { names } : {}) });
    [words, writes, own, names] = [[], [], 0, false];
  };
  const cut = (sign: string) => {
    push();
    if (!words.length && parts.length && sign.trim() && [')', '\n', ''].includes(parts.at(-1)!.after)) parts.at(-1)!.after = sign;
    const next = words.length || sign.trim() || before === ')' ? sign : before;
    take(sign);
    [before, target, adds] = [next, false, false];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== ch) end += ch === '"' && text[end] === '\\' ? 2 : 1;
      word = (word ?? '') + text.slice(i + 1, end);
      quoted = true;
      i = end;
    } else if (ch === '\\') {
      word = (word ?? '') + (text[++i] ?? '');
      quoted = true;
    }
    else if (ch === '#' && word === null) while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    else if ((ch === '$' && text[i + 1] === '(') || ch === '`') {
      const from = i;
      if (ch === '`') {
        do i++;
        while (i < text.length && text[i] !== '`');
      } else
        for (let deep = 0; i < text.length; i++) if (text[i] === '(') deep++;
          else if (text[i] === ')' && --deep === 0) break;
      word = (word ?? '') + text.slice(from, i + 1);
    } else if (ch === '<' || ch === '>' || (ch === '&' && text[i + 1] === '>')) {
      if (word !== null && /^\d$/.test(word)) word = null; // 2>
      push();
      const sign = /^(?:&>>?|>>?&?|<+&?)/.exec(text.slice(i, i + 4))![0];
      i += sign.length - 1;
      const to = sign.endsWith('&') && /^(?:\d|-)/.test(text.slice(i + 1, i + 2));
      if (to) i++;
      else if (sign.includes('>')) target = true;
      if (sign.includes('>>')) adds = true;
    } else if (/[;|&\n]/.test(ch)) {
      const sign = /^(?:&&|\|\||\|&|;;|[;|&\n])/.exec(text.slice(i, i + 2))![0];
      i += sign.length - 1;
      cut(sign === '|&' ? '|' : sign);
    } else if (ch === '(') {
      push();
      if (words.length && !words.at(-1)!.endsWith('=') && /^\(\s*\)/.test(text.slice(i, i + 20))) names = true; // a=() is a list
      group += `/${++groups}`;
    } else if (ch === ')') {
      push();
      take(')');
      group = group.slice(0, Math.max(0, group.lastIndexOf('/')));
      before = ')';
    } else if (/\s/.test(ch)) push();
    else word = (word ?? '') + ch;
  }
  cut('');
  // Behind a bracket stands the sign that follows it.
  for (const [i, p] of parts.entries()) if (p.after === ')') p.after = parts[i + 1]?.before ?? '';
  return parts;
}

const LOOSE = new Set(['if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', 'select', 'trap', 'coproc', '!', '{', '}']);
const VARIABLE = /^[A-Za-z_]\w*=/;
const FRONT = new Set(['time', 'nice', 'command', 'exec', 'sudo', 'env', 'nohup', 'caffeinate']); // in front of the command itself
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'uvx']);
const TWO_WORDS = /^(?:(?:pnpm|yarn|npm) (?:exec|dlx)|(?:uv|poetry|pipenv|pdm|hatch|rye) run|bundle exec|python[\d.]* -m)$/;

// The command itself, without what stands in front of it.
export function bare(words: readonly string[]): string[] {
  let w = words.filter((x, i) => !(VARIABLE.test(x) && words.slice(0, i).every((y) => VARIABLE.test(y) || FRONT.has(y))));
  const flags = () => {
    while (w[0]?.startsWith('-')) w = w.slice(['-p', '--package', '--with', '--project', '--directory', '-k', '-s'].includes(w[0]) ? 2 : 1);
  };
  for (let n = 0; n < 10 && w.length; n++) {
    if (FRONT.has(w[0]!)) w = w.slice(1);
    else if (w[0] === 'timeout' || w[0] === 'gtimeout') {
      w = w.slice(1);
      flags();
      w = w.slice(1);
    } else if (RUNNERS.has(w[0]!)) {
      w = w.slice(1);
      flags();
    } else if (TWO_WORDS.test(`${w[0]} ${w[1]}`)) {
      w = w.slice(2);
      flags();
    } else break;
  }
  return w;
}
const nameOf = (word = ''): string => word.split('/').at(-1)!;

// Which parts ran for certain, with loops, conditions and functions among them: what stands beside these, and the first command of a
// condition. Whether a body ran, or how often, nobody knows.
function ranAnyway(parts: readonly Part[]): boolean[] {
  const open: boolean[] = []; // for each block that is open: whether this place in it ran
  let named = false;
  let stops = false; // something in front of it can end all
  return parts.map((p, i) => {
    const reached = !stops && (['', ';', '\n'].includes(p.before) || (p.before === '&&' && parts.slice(0, i).every((x) => FREE.has(x.words[0]!))));
    const does = p.words[p.own];
    stops ||= does === 'exit' || does === 'return' || does === 'exec' || (does === 'set' && p.words.some((w) => /^-[a-z]*e|^errexit$/.test(w)));
    const words = p.words.slice(0, p.own);
    if (named && words[0] !== '{') open.push(false); // a body in round brackets: nobody follows where it ends
    for (const w of words) {
      if (['if', 'while', 'until', '{'].includes(w)) open.push(reached && !named);
      else if (['for', 'select', 'case', 'function'].includes(w)) open.push(false);
      else if (['then', 'elif', 'else', 'do'].includes(w)) open.splice(-1, 1, false);
      else if (['fi', 'done', 'esac', '}'].includes(w)) open.pop();
      named = false;
    }
    named = !!p.names;
    return reached && !p.names && open.every(Boolean);
  });
}

/* ---------- which are checks ---------- */

const SCRIPTS: Record<CheckKind, Set<string>> = {
  test: new Set(['test', 'tests', 'test:unit', 'test:units', 'test:integration', 'test:e2e', 'test:ci', 'test:all', 'test:run', 'test:once', 'test:coverage', 'test:cov', 'test:browser', 'test:node', 'test:api', 'test:smoke', 'unit', 'unit-test', 'unit-tests', 'integration-test', 'integration-tests', 'e2e', 'vitest', 'jest', 'pytest', 'coverage']),
  types: new Set(['typecheck', 'type-check', 'typecheck:all', 'types', 'types:check', 'check-types', 'check:types', 'tsc', 'test:types']),
  lint: new Set(['lint', 'lint:all', 'lint:check', 'lint:ci', 'lint:js', 'lint:ts', 'lint:css', 'lint:es', 'eslint', 'check:lint']),
  build: new Set(['build', 'build:all', 'build:prod', 'build:production']),
};
// Runners by their first words.
const TOOLS: [CheckKind, string][] = [
  ...['vitest run', 'vitest', 'jest', 'mocha', 'ava', 'pytest', 'py.test', 'unittest', 'unittest discover', 'tox', 'nox', 'rspec', 'phpunit', 'ctest', 'playwright test', 'cypress run', 'go test', 'cargo test', 'cargo nextest run', 'swift test', 'dotnet test', 'mix test', 'rails test', 'flutter test', 'deno test', 'bun test', 'make test', 'just test', 'mvn test', 'mvnw test', 'mvn verify', 'mvnw verify', 'gradle test', 'gradlew test', 'manage.py test', 'node --test'].map((x): [CheckKind, string] => ['test', x]),
  ...['tsc', 'vue-tsc', 'svelte-check', 'mypy', 'pyright', 'basedpyright', 'cargo check', 'deno check'].map((x): [CheckKind, string] => ['types', x]),
  ...['eslint', 'oxlint', 'biome check', 'biome lint', 'biome ci', 'next lint', 'stylelint', 'prettier --check', 'ruff check', 'flake8', 'pylint', 'black --check', 'rubocop', 'golangci-lint run', 'go vet', 'cargo clippy', 'swiftlint', 'ktlint'].map((x): [CheckKind, string] => ['lint', x]),
  ...['vite build', 'next build', 'nuxt build', 'astro build', 'webpack', 'rollup', 'cargo build', 'go build', 'swift build', 'dotnet build', 'mvn package', 'mvnw package', 'gradle build', 'gradlew build', 'make build', 'just build', 'docker build', 'zig build'].map((x): [CheckKind, string] => ['build', x]),
];
// For these it is their version, for others only more words.
const VERSION = new Set(['tsc', 'vue-tsc', 'eslint', 'prettier', 'stylelint', 'rubocop', 'jest', 'vitest', 'rspec', 'node', 'vite', 'next', 'webpack', 'rollup', 'make', 'mvn', 'mvnw', 'gradle', 'gradlew']);
const NOT_RUN = /^(?:--(?:version|help|collect-only|co|no-run|dry-run|dry|list|list-tests|listTests|showConfig|init|clearCache|clear-cache|watch|watchAll|ui|if-present|fixtures|markers|setup-plan|setup-only|just-print|question)|-h|-V)$/;
// make says with them what it would do, or does not say that there was nothing to do, or goes on behind a failure.
const MAKE_NOT_RUN = /^(?:-[a-zA-Z]*[nqt][a-zA-Z]*|--recon|--touch)$/;
const MAKE_HARMLESS = /^(?:-j\d*|-B|--always-make|--no-print-directory|-w)$/;
const VITEST_OTHER = new Set(['init', 'list', 'bench', 'related', 'watch', 'dev', 'typecheck']);

// Flags that change neither which tests run nor whether an end without an error means that they passed.
const HARMLESS = /^(?:--|--run|--ci|--bail|--reporters?|--coverage|--silent|--verbose|--quiet|--no-color|--colors?|--max-?[wW]orkers|--min-?[wW]orkers|--pool|--no-file-parallelism|--runInBand|--detectOpenHandles|--forceExit|--testTimeout|--test-timeout|--exitfirst|--maxfail|--tb|--durations|--no-header|--race|--release|--no-fail-fast|--locked|--offline|--workers|--retries|--no-watch|--watch(?:All)?=false|--noEmit|--pretty|--strict|--incremental|--no-warnings|--no-progress|--cache|--fix|--no-fix|--no-error-on-unmatched-pattern|-[ivqsxb]+|-r[aA]|-count=1|-race|-timeout)$/;
const HARMLESS_VALUE = /^(?:--reporters?|--max-?[wW]orkers|--min-?[wW]orkers|--pool|--testTimeout|--test-timeout|--maxfail|--max-warnings|--tb|--durations|--workers|-n|-j|-timeout)$/;
// Flags that pick some of the tests: the same without them runs all.
const PICKS = /^(?:-t|--testNamePattern|--test-name-pattern|--testPathPatterns?|--testRegex|-k|-g|--grep|-run|-m)$/;
// And others that are known to make it another run.
const OTHERS = /^(?:-c|--config|-p|--project|--shard|--exclude|--dir|--root|--changed|--environment|-u|--update|--update-snapshots?|-w|--workspace|--workspaces|--filter|-F|--package|--all|--all-features|--features|--bin|--lib|--target|--mode|--tsconfig|-b|--build|--cov|--cov-report|-f|--file|--tag|--ignore|--deselect|--ext|-D|-W)$/;
const ALONE = /^(?:-u|--update|--update-snapshots?|--workspaces|--all|--all-features|--lib|--changed|-b|--build|--cov)$/; // these take no word with them
const FOLDER_FLAG = /^(?:--prefix|-C|--cwd|--directory)$/; // of npm, pnpm, yarn, make
const PRINTS_ONLY = /^(?:--|--verbose|-v|--silent|-s|--quiet|-q|--no-color|--colors?|--no-progress|--reporters?=.*)$/;

const SCRIPTED = new Set(['npm', 'pnpm', 'yarn', 'bun', 'make', 'just']);
export const isScript = ({ tool }: Pick<Step, 'tool'>): boolean => tool.includes(' ') && SCRIPTED.has(tool.split(' ')[0]!); // "bun" alone runs tests itself

interface Check {
  kind: CheckKind;
  name: string;
  picks: boolean;
  sure: boolean;
  sums: boolean;
  folder: string | null;
  chosen: string[]; // the words of `name`
  tool: string; // as in Step
}

function checkOf(words: readonly string[]): Check | null {
  const w = bare(words);
  const tool = nameOf(w[0]);
  if (!tool || w.some((x) => NOT_RUN.test(x))) return null;
  if ((VERSION.has(tool) && w.includes('-v')) || (tool === 'npm' && w.slice(0, (w.indexOf('--') + 1 || w.length + 1) - 1).includes('-v'))) return null;
  if (tool === 'make' && w.some((x) => MAKE_NOT_RUN.test(x))) return null;
  if (tool === 'go' && w.includes('-c')) return null; // it only builds the tests
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(tool) && w.includes('-w') && tool !== 'make' && tool !== 'pytest') return null; // it watches
  let kind: CheckKind | undefined;
  let rest: string[] = [];
  let script = '';
  let folder: string | null = null;
  let runs = tool;
  const others = ['mvn', 'mvnw', 'gradle', 'gradlew'].includes(tool); // their flags can leave the tests out
  const sums = tool === 'vitest' || tool === 'node';
  if (SCRIPTED.has(tool)) {
    // Flags can stand in front of what it runs.
    rest = w.slice(1);
    const front: string[] = [];
    while (rest[0]?.startsWith('-')) {
      if (FOLDER_FLAG.test(rest[0])) folder = rest[1] ?? null;
      else front.push(rest[0], ...(OTHERS.test(rest[0]) && !ALONE.test(rest[0]) && rest[1] ? [rest[1]] : []));
      rest = rest.slice(FOLDER_FLAG.test(rest[0]) || (OTHERS.test(rest[0]) && !ALONE.test(rest[0])) ? 2 : 1);
    }
    let [run = '', ...more] = rest;
    if (tool === 'bun' && run === 'test') kind = 'test';
    else {
      const named = run === 'run' || run === 'run-script';
      if (named) [run = '', ...more] = more;
      if (!named && tool === 'npm' && run === 't') run = 'test';
      if (named || tool === 'pnpm' || tool === 'yarn' || run === 'test' || tool === 'make' || tool === 'just') kind = (['test', 'types', 'lint', 'build'] as const).find((k) => SCRIPTS[k].has(run));
      script = run === 'test' || run === 'build' || run === 'lint' || kind === 'types' ? '' : run;
      runs = `${tool} ${run}`;
    }
    rest = [...front, ...more];
    // The folder can stand behind it too: npm test --prefix web
    const at = rest.findIndex((x) => FOLDER_FLAG.test(x));
    if (at >= 0 && tool !== 'bun') folder = rest.splice(at, 2)[1] ?? null;
  } else {
    const own = tool.startsWith('python') && w[1] ? w.slice(1) : w;
    const line = [nameOf(own[0]), ...own.slice(1)].join(' ');
    const hit = TOOLS.filter(([, x]) => line === x || line.startsWith(`${x} `)).sort((a, b) => b[1].length - a[1].length)[0];
    if (!hit) return null;
    kind = hit[0];
    runs = hit[1].replace(/ (?:run|discover)$/, '');
    rest = own.slice(hit[1].split(' ').length);
    if (tool === 'vitest' && VITEST_OTHER.has(rest[0] ?? '')) return null;
    if (tool === 'jest' && rest.includes('--findRelatedTests')) script = 'related tests';
  }
  if (!kind) return null;
  const chosen: string[] = [];
  let [sure, picks] = [true, !script];
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i]!;
    const flag = x.split('=')[0]!;
    if (tool === 'make' && x.startsWith('-')) {
      if (!MAKE_HARMLESS.test(x)) {
        sure = false;
        chosen.push(x);
      } else if (x === '-j' && /^\d+$/.test(rest[i + 1] ?? '')) i++;
      continue;
    }
    if (tool === 'go' && x === './...') continue;
    if (kind === 'lint' && (x === '.' || x === './')) continue;
    if (tool === 'docker' && (x === '.' || x === '-t')) {
      if (x === '-t') i++;
      continue;
    }
    if (!x.startsWith('-')) {
      chosen.push(x);
      continue;
    }
    const value = !x.includes('=') && rest[i + 1] !== undefined && !(rest[i + 1]!.startsWith('-') && flag !== '-j');
    if (HARMLESS_VALUE.test(flag) && value) i++;
    else if (HARMLESS.test(flag) || HARMLESS.test(x)) continue;
    else if (HARMLESS_VALUE.test(flag)) continue;
    else {
      chosen.push(x);
      if (!PICKS.test(flag)) picks = false;
      if (!PICKS.test(flag) && !OTHERS.test(flag)) sure = false;
      else if (value && !ALONE.test(flag)) chosen.push(rest[++i]!);
    }
  }
  if (others && rest.some((x) => x !== '-q')) sure = false;
  if (tool === 'go' && kind === 'test' && !rest.includes('./...') && !chosen.some((x) => !x.startsWith('-'))) chosen.push('one package');
  return { kind, name: [script, ...chosen].filter(Boolean).join(' '), picks: picks && chosen.length > 0, sure, sums, folder, chosen, tool: runs };
}

/* ---------- what a command does ---------- */

const PRINTERS = new Set(['tail', 'head', 'grep', 'egrep', 'rg', 'cat', 'tee', 'sed', 'awk', 'less', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'column']);
const LOOKS = new Set([...PRINTERS, 'cd', 'date', 'diff', 'cmp', 'du', 'df', 'echo', 'printf', 'file', 'find', 'fd', 'ls', 'nl', 'pwd', 'stat', 'test', '[', '[[', 'tree', 'true', 'false', 'which', 'type', 'sleep', 'wait', 'kill', 'pkill', 'ps', 'lsof', 'set', 'export', 'unset', 'source', '.', 'exit', 'env', 'whoami', 'uname', 'basename', 'dirname', 'realpath', 'readlink', 'seq', 'shasum', 'md5', 'open']);
const LOOKS_GIT = new Set(['status', 'log', 'diff', 'show', 'blame', 'grep', 'ls-files', 'ls-tree', 'ls-remote', 'rev-parse', 'rev-list', 'merge-base', 'cat-file', 'describe', 'shortlog', 'remote', 'fetch', 'push', 'add', 'tag', 'branch', 'config', 'check-ignore', 'for-each-ref', 'reflog', 'commit']);
// commit: a hook of it can change files, which its output then says (HOOKED).
const writesHere = (p: Part): boolean => p.writes.some((f) => !/^\/(?:dev|tmp|private\/tmp|var\/folders)\//.test(f));
function mayChange(p: Part): boolean {
  if (writesHere(p)) return true;
  const w = bare(p.words);
  if (!w.length) return false;
  const tool = nameOf(w[0]);
  if (tool === 'git') {
    let i = 1;
    while (w[i]?.startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    return !LOOKS_GIT.has(w[i] ?? 'status');
  }
  if (tool === 'gh') return w[1] === 'pr' && w[2] === 'checkout';
  if (tool === 'sed') return w.some((x) => /^(?:-[a-zA-Z]*i|--in-place)/.test(x));
  if (tool === 'find' || tool === 'fd') return w.some((x) => /^(?:-delete|-exec|-execdir|-ok|-x|--exec)$/.test(x));
  if (tool === 'tee') return w.slice(1).some((x) => !x.startsWith('-') && !/^\/(?:dev|tmp|private\/tmp)\//.test(x));
  if (tool === 'sort') return w.some((x) => /^-o|^--output/.test(x));
  return !LOOKS.has(tool);
}
// Its flags say whether a linter mends what it finds; of a script nobody knows that, and many do.
const mends = (c: Check, p: Part): boolean => c.kind === 'lint' && (SCRIPTED.has(nameOf(bare(p.words)[0])) || p.words.some((w) => /^(?:--fix.*|--write|--auto-?correct.*|-[aA])$/.test(w)));
export const HOOKED = /lint-staged|Applying modifications|reformatted|files were modified by this hook/i;

const MANY = 100; // steps of one command: nobody writes more, and to follow them takes long
const known = new Map<string, Reading>(); // a long trail asks for the same few again and again

// cut: not all of it is here.
export function readCommand(command: string, cut = false): Reading {
  const key = cut ? '' : command;
  const has = key && known.get(key);
  if (has) return has;
  const parts = cut ? [] : partsOf(command);
  const loose = cut || parts.length > MANY || parts.some((p) => p.own > 0 || p.names);
  const ran = loose && parts.length <= MANY ? ranAnyway(parts) : [];
  const cds: { to: string | null; group: string }[] = [];
  const steps: Step[] = [];
  for (const [i, p] of parts.entries()) {
    const [first, to] = bare(p.words);
    if (first === 'cd' || first === 'pushd' || first === 'popd') {
      const plain = first === 'cd' && p.words.length <= 2 && to !== undefined && !/^[-~]|[$`*?]/.test(to) && p.before !== '||' && p.before !== '|' && p.after !== '|' && p.after !== '&';
      cds.push({ to: plain ? to : null, group: p.group });
      steps.push({ words: p.words, kind: null, name: '', whole: null, tool: '', cds: [], changes: false, sure: true, sums: false, make: false, cd: true, part: p });
      continue;
    }
    const at = cds.filter((c) => p.group.startsWith(c.group)).map((c) => c.to);
    const check = !loose ? checkOf(p.words) : ran[i] ? checkOf(p.words.slice(p.own)) : null;
    const words = p.words.filter((w) => !PRINTS_ONLY.test(w));
    if (check?.folder) at.push(/^[-~]|[$`*?]/.test(check.folder) ? null : check.folder);
    steps.push({
      words,
      kind: check?.kind ?? null,
      name: check?.name ?? '',
      whole: check?.picks ? words.filter((w) => !check.chosen.includes(w)) : null,
      cds: (loose && (!check || cds.length > 0)) || at.includes(null) ? null : (at as string[]),
      changes: loose || (check && check.kind !== 'build' ? writesHere(p) || mends(check, p) || p.words.some((w) => /^(?:-u|--update.*|--snapshot-update)$/.test(w)) : mayChange(p)),
      sure: !!check?.sure,
      sums: !!check?.sums,
      tool: check?.tool ?? '',
      make: nameOf(bare(p.words)[0]) === 'make',
      cd: false,
      part: p,
    });
  }
  const top = cds.filter((c) => !c.group).map((c) => c.to);
  const reading: Reading = { steps, leaves: (loose && cds.length > 0) || cut || top.includes(null) ? null : (top as string[]), loose };
  if (known.size > 5_000) known.clear();
  if (key) known.set(key, reading);
  return reading;
}

// Does it do nothing but run this program, as far as its text says?
export function onlyRuns(command: string, is: (words: string[]) => boolean): boolean {
  const { steps, loose } = readCommand(command);
  const real = steps.filter((s, i) => !s.cd && !(i > 0 && printsBehind(s.part)) && !(s.part.after === '|' && !s.changes && !s.kind));
  return !loose && real.length === 1 && is(bare(real[0]!.words));
}
const printsBehind = (p: Part): boolean => (p.before === '|' || p.before === ';' || p.before === '\n') && PRINTERS.has(p.words[0]!) ? !mayChange(p) : p.words[0] === 'echo' && p.before !== '|';

/* ---------- how it ended ---------- */

// It did not end there: at its timeout, or by the user's hand, it went to the background; or it was cut off.
const WENT_ON = /moved to the background|manually backgrounded|running (?:as a |in (?:the )?)background|runs on in the background|^Command timed out after|Command was aborted|\[Request interrupted/im;
// agy says in the first line how a command ended, and its log has no other word of it in most versions.
export const exitCode = (output: string): number | null => {
  const said = /^\s*(?:The tool's output was truncated[\s\S]{0,600}?\n)?Command exited with code (-?\d+)/.exec(output);
  return said && Number(said[1]);
};
const NO_FOLDER = /\bcd:(?:\d+:)? .*(?:no such file|not a directory|permission denied)/i; // then what stands behind it did not run, or elsewhere
export const wentOn = (output: string): boolean => WENT_ON.test(output);
// Of these the CLI takes some errors for an answer: no match, a difference.
const ANSWERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'find', 'diff', 'cmp', 'test', '[', '[[', 'awk', 'jq']);

// What the tools themselves say of a failure, in the lines that sum up.
const FAILS: Record<CheckKind, RegExp> = {
  test: /^[ \t]*(?:(?:Tests|Test Files|Test Suites|Type Errors):?\s.*\b[1-9]\d* failed|Errors\s+[1-9]\d* errors?\b|[#ℹ] (?:fail|cancelled) [1-9]|test result: FAILED|--- FAIL|FAIL(?:ED)?\s|[1-9]\d* failing\b|ERROR: Coverage|error: test failed)|^.*\b[1-9]\d* (?:failed|errors?)\b.* in [\d.]+s\b|coverage threshold|Required test coverage|^Coverage failure/m,
  types: /\berror TS\d+:|^Found [1-9]\d* errors?\b|^[1-9]\d* errors?,/m,
  lint: /✖ \d+ problems? \([1-9]\d* errors?|^Found [1-9]\d* errors?\b|\b[1-9]\d* offenses? detected|Code style issues? (?:were )?found|^[1-9]\d* files? would be reformatted/m,
  build: /^npm (?:ERR!|error)|\b[Bb]uild failed\b/m,
};
// What a runner says when tests ran and passed: only such a line is a proof that some did. Its first number is how many, and
// the second one how many of these were only skipped.
const RAN: RegExp[] = [
  /^[ \t]*Tests:?\s+(?:.*[|,]\s*)?(\d+) passed\b/gm, // vitest, jest
  /^[ \t]*[#ℹ] pass (\d+)\s*$/gm, // node
  /^[ \t]*(\d+) (?:passing|pass)\b(?: \([\d.]+\w*\))?\s*$/gm, // mocha, bun
  /^[ \t]*(\d+) passed \([\d.]+m?s\)\s*$/gm, // playwright
  /^[= ]*(?:\d+ failed, )?(\d+) passed\b.* in [\d.]+s\b/gm, // pytest
  /^Ran (\d+) tests? in [\d.]+s\s+OK(?: \((?:.*\b)?skipped=(\d+).*\))?\s*$/gm, // unittest
  /^test result: ok\. (\d+) passed;/gm, // cargo
  /^(\d+) examples?, 0 failures(?:, (\d+) pending)?/gm, // rspec
  /^(\d+) runs, \d+ assertions, 0 failures, 0 errors, (\d+) skips/gm, // minitest
  /^OK \((\d+) tests?, \d+ assertions?\)/gm, // phpunit
  /^[ \t]*(\d+) tests? passed\s*$/gm, // ava
  /^(\d+) tests?, 0 failures(?:, (\d+) skipped)?/gm, // mix
  /^[ \t]*Executed (\d+) tests?, with 0 failures/gm, // swift
  /^100% tests passed, 0 tests failed out of (\d+)/gm, // ctest
  /^[ \t]*Summary \[.*\] \d+ tests? run: (\d+) passed/gm, // nextest
  /^ok \| (\d+) passed/gm, // deno
  /^[ \t]*Passed!\s+- Failed:\s+0, Passed:\s+(\d+)/gm, // dotnet
  /^(?:\[INFO\] )?Tests run: (\d+), Failures: 0, Errors: 0, Skipped: (\d+)\s*$/gm, // maven
];
const GO_RAN = /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))(?!.*\[no tests to run\])/m;
const someRan = (text: string): boolean => GO_RAN.test(text) || RAN.some((re) => [...text.matchAll(re)].some(([, n, skipped]) => Number(n) > Number(skipped ?? 0)));
// And of a build or a type check, that there was nothing to do.
const NOTHING = /^make(?:\[\d+\])?: (?:Nothing to be done for|.* is up to date)|No projects matched the filters|No tasks were executed|Missing script/m;
// It did not begin: refused, or called off with another one (the last two: agy's words, 1.6.4, and the app's own for a question that nobody answered). And killed: by "timeout", or by who knows whom.
const NEVER = /^\s*(?:<tool_use_error>|Permission (?:for this|to use)|The user (?:doesn't want|refused this)|This command requires approval|Claude requested permissions|permission check failed for |It did not run: )/;
export const neverBegan = (output: string): boolean => NEVER.test(output);
// Nobody answered whether it may run, and the CLI no longer waited: agy's words (1.6.4), and the app's own.
const SILENT = /^\s*(?:(?:Encountered error in step execution: )?permission check failed for [^]*: (?:Permission prompt for [^]* )?timed out waiting for user response\b|It did not run: .+ no longer waited for your answer\.)/;
export const notAnswered = (output: string): boolean => SILENT.test(output);
const KILLED = new Set([124, 137, 143]);
const OUTPUT_CUT = /\[[\w ]+ (?:characters|lines|chars) truncated\]|characters truncated|truncated output|<truncated|output (?:was )?truncated|lines omitted/i;

// How often a runner summed up, all of it well, with nothing behind that but what always stands there. vitest and node only:
// others say above it that something else went wrong, such as a limit of the coverage, and a filter can have dropped that.
function sums(output: string): number {
  const n = (re: RegExp) => (output.match(re) ?? []).length;
  const end = /^(?:\s*|\s*(?:Test Files|Tests|Snapshots|Start at|Duration|Type Errors)\s.*|\s*[#ℹ] (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [\d.]+)$/;
  if (!end.test(output.trimEnd().split('\n').at(-1) ?? '')) return 0;
  const files = n(/^[ \t]*Test Files\s+.*\d/gm);
  return files || n(/^[ \t]*[#ℹ] fail 0\s*$/gm);
}
const plain = (output: string) => output.replace(/\x1b\[[\d;]*[A-Za-z]/g, '');

// All that this file reads in an output, wherever it stands: for who keeps only some of a long one.
const TELLS = [WENT_ON, OUTPUT_CUT, HOOKED, NOTHING, ...Object.values(FAILS), /^\s*(?:Test (?:Files|Suites)|Tests):?\s+.*\d|[#ℹ] fail 0|^OK\b|cwd (?:was reset|remains)|exit|status|code|^.{0,80}\b\d{1,3}\s*$/i];
const RAN_LINES = [GO_RAN, ...RAN.map((re) => new RegExp(re.source.replace('\\s+OK', '(?=)')))];
const MAY_BE_RAN = /\d.*(?:pass|test|example|runs,)|(?:pass|test|run:|ok|Ran|Executed)\b.*\d/i; // most lines are none: that is quicker to see
const tells = (line: string): boolean => TELLS.some((re) => re.test(line)) || (MAY_BE_RAN.test(line) && RAN_LINES.some((re) => re.test(line)));
export function tellingLines(output: string, max = 60): string {
  const out: string[] = [];
  for (const line of plain(output).split('\n').map((l) => l.slice(0, 400))) if (tells(line) && out.push(line) > max) {
    out.push('[more lines truncated]'); // OUTPUT_CUT
    break;
  }
  return out.join('\n');
}

// A long output, short: its start and its end, in whole lines where it has some, and the lines between them that tell.
export function shorten(text: string, head: number, tail: number, sign = ''): string {
  if (text.length <= head + tail) return text;
  const from = text.lastIndexOf('\n', head) + 1 || head;
  const next = text.indexOf('\n', text.length - tail) + 1;
  const to = next > 0 && next < text.length ? next : text.length - tail;
  return [text.slice(0, from).trimEnd(), sign, tellingLines(text.slice(from, to)), text.slice(to)].filter(Boolean).join('\n');
}
// Before 39 the app kept only the start of what a chat outside printed. Whether that went on in the background stood at the end.
const NO_END = /… \(truncated\)\s*$/;

// "echo exit $?" right behind it, or the same of the first one in a pipe: then its own number is in the output.
function saidCode(reading: Reading, i: number, output: string): number | null {
  const { steps } = reading;
  let next = i + 1;
  const pipe = steps[i]!.part.after === '|';
  while (pipe && steps[next]?.part.before === '|') next++;
  const s = steps[next];
  if (!s || steps[i]!.part.before === '||' || !(s.part.before === ';' || s.part.before === '\n') || s.part.words[0] !== 'echo' || s.part.group !== steps[i]!.part.group || s.part.writes.length || s.part.after === '|') return null;
  const said = s.part.words.slice(1).filter((w) => w !== '-e' && w !== '-n').join(' ');
  const sign = pipe ? /\$\{(?:PIPESTATUS\[0\]|pipestatus\[1\])\}/ : /\$\?|\$\{\?\}/;
  const [front, back, ...more] = said.split(sign);
  if (back === undefined || more.length || /[$`]/.test(front! + back) || (pipe && i > 0 && steps[i]!.part.before === '|')) return null;
  if (!(front! + back).trim() && OUTPUT_CUT.test(output)) return null; // nothing marks it as this one
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hits = [...output.matchAll(new RegExp(`^${esc(front!)}(\\d{1,3})${esc(back)}\\s*$`, 'gm'))];
  return hits.length === 1 ? Number(hits[0]![1]) : null;
}

const FREE = new Set(['cd', 'export', 'set', 'echo', 'mkdir']);

// How each step of a command ended. ok: its CLI saw no error. output: all of it, or at least its telling lines.
export function endsOf(reading: Reading, ok: boolean, output: string): End[] {
  const text = plain(output);
  const { steps, loose } = reading;
  const ends: End[] = steps.map(() => 'unknown');
  if (loose || (ok ? NO_END : NEVER).test(text) || WENT_ON.test(text) || NO_FOLDER.test(text)) return ends;
  const parts = steps.map((s) => s.part);
  const answers = ANSWERS.has(nameOf(bare(parts.at(-1)?.words ?? [])[0]));
  // Options of the shell that make every step count.
  const sets = (i: number) => parts.slice(0, i).filter((p) => p.words[0] === 'set' && !p.group);
  const has = (p: Part, letter: string, name: string) => !!letter && p.words.some((w) => new RegExp(`^-[a-z]*${letter}`).test(w)) || p.words.includes(name);
  const on = (list: Part[], letter: string, name: string) => list.some((p) => has(p, letter, name)) && !list.some((p) => p.words.some((w) => w.startsWith('+')));
  const proven = steps.map(() => false); // it ran, whatever came of it
  const dids = steps.map(() => false); // a check that did something, and nothing in the output says that it went wrong
  const checks = steps.filter((s) => s.kind);
  const tests = checks.filter((s) => s.kind === 'test');
  // Did tests run and pass? The output has to show it, and that it is of this one: with several, only when each of them summed up.
  const shows = tests.length === 1 ? someRan(text) : tests.length > 1 && tests.every((s) => s.sums) && sums(text) === tests.length;
  const killed = !ok && KILLED.has(Number(/^\s*Exit code (\d+)/.exec(text)?.[1]));
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    const strict = on(sets(i), 'e', 'errexit') && !s.part.group;
    const pipefail = on(sets(i), '', 'pipefail');
    let counts = !answers && parts.at(-1)!.after !== '&' && s.part.before !== '||';
    for (let k = i; counts && k < parts.length - 1; k++) {
      const sign = parts[k]!.after;
      const last = sign === ';' || sign === '\n'; // with -e a step ends all, but not one in front of an &&
      counts = sign === '&&' || (sign === '|' && pipefail) || (last && strict && parts.slice(i, k).every((p) => p.after !== '&&'));
    }
    if (!s.kind) {
      if (ok && counts) ends[i] = 'passed';
    } else {
      const code = saidCode(reading, i, text);
      const bad = FAILS[s.kind].test(text);
      // An end without an error says enough of a type check, a linter or a build, but make has to be seen: it can find nothing to do.
      const did = s.sure && !bad && (s.kind === 'test' ? shows && !parts.some((_, k) => k !== i && showsOther(parts, k)) : !NOTHING.test(text) && (!s.make || (text.trim() !== '' && !s.part.writes.length && s.part.after !== '|')));
      dids[i] = did;
      const first = parts.slice(0, i).every((p) => !bare(p.words).length || FREE.has(p.words[0]!)); // nothing in front of it can be what failed
      const only = checks.filter((c) => c.kind === s.kind).length === 1;
      if (code !== null && (code === 0 || first)) {
        ends[i] = KILLED.has(code) ? 'unknown' : code !== 0 ? 'failed' : did ? 'passed' : 'unknown';
        proven[i] = true;
      } else if (ok && counts) ends[i] = did ? 'passed' : 'unknown';
      else if (!ok && !killed && first && parts.slice(i).every((p, k, all) => (k === all.length - 1 ? p.after !== '&' : p.after === '|' && pipefail))) ends[i] = 'failed';
      else if (bad && only) {
        ends[i] = 'failed';
        proven[i] = true;
      } else if (ok && code === null && s.kind === 'test' && s.sums && did && !OUTPUT_CUT.test(text) && sums(text) === 1 && speaksAlone(parts, i)) {
        ends[i] = 'passed';
        proven[i] = true;
      }
    }
    // What came behind it with an && ran: so this one passed.
    const next = i + 1;
    if (ends[i] === 'unknown' && s.part.after === '&&' && s.part.before !== '||' && next < steps.length && proven[next] && (!s.kind || dids[i])) ends[i] = 'passed';
    if (ends[i] === 'passed') proven[i] = true;
  }
  return ends;
}
// A pipe or an "|| true" swallows how a check ended: then only what it printed tells that it failed. 'fails': it did. 'none': it printed
// something, and no failure. Null: the end of this one says more, or less.
export function toldOnly(reading: Reading, i: number, end: End, ok: boolean, output: string): 'fails' | 'none' | null {
  const { kind, part } = reading.steps[i]!;
  if (!kind || !ok || end === 'passed') return null;
  const text = plain(output);
  const code = saidCode(reading, i, text);
  if (end === 'failed') return code === null ? 'fails' : null;
  const began = part.before !== '||' && reading.steps.slice(0, i).every((s) => s.part.after !== '&&' || FREE.has(s.words[0] ?? ''));
  return began && !code && !reading.loose && text.trim() && !part.writes.length && ![FAILS[kind], NO_END, WENT_ON, NO_FOLDER, OUTPUT_CUT].some((re) => re.test(text)) ? 'none' : null;
}
// Does this step print lines of something else, in which a runner may have summed up too: a file, or what git has?
function showsOther(parts: readonly Part[], k: number): boolean {
  const p = parts[k]!;
  const w = bare(p.words);
  if (p.before === '|' || (p.writes.length && w[0] !== 'tee')) return false; // it only passes on, or writes to a file
  if (w[0] === 'git') return ['log', 'show', 'diff', 'grep', 'blame'].includes(w[1]!) && !w.some((x) => /^--(?:oneline|(?:short)?stat|name-only|name-status|quiet)$/.test(x));
  if (w[0] === 'sed' && w.some((x) => /^-i/.test(x))) return false;
  if (!PRINTERS.has(w[0]!) && !['gh', 'curl'].includes(w[0]!)) return false;
  // What this command itself wrote just before is no old text.
  const own = new Set(parts.slice(0, k).flatMap((x) => (x.adds ? [] : x.writes)));
  const said = w.slice(1).filter((x) => !x.startsWith('-') && !/^\d+$/.test(x));
  const files = ['tail', 'head', 'cat'].includes(w[0]!) ? said : said.slice(1); // of the others the first one is what they look for
  return !(files.length > 0 && files.every((x) => own.has(x)));
}
const QUIET = new Set(['cd', 'export', 'set', 'source', '.', 'echo', 'mkdir', 'cp', 'mv', 'rm', 'ln', 'touch', 'sleep', 'date', 'pwd', 'true']);
// It prints nothing that reads like the end of a test.
const quiet = (p: Part): boolean => {
  const w = bare(p.words);
  return !w.length || QUIET.has(w[0]!) || (w[0] === 'sed' && w.some((x) => /^-i/.test(x))) || (w[0] === 'git' && ['add', 'status', 'checkout', 'switch', 'fetch'].includes(w[1]!));
};
// Is all of the output its own, with its end: as it is, or through what drops only the front? Or was it written to a file,
// and the end of that shown behind it?
function speaksAlone(parts: readonly Part[], i: number): boolean {
  const p = parts[i]!;
  if (p.before === '||' || p.before === '|' || p.after === '&' || p.adds) return false;
  let k = i + 1;
  for (; k < parts.length && parts[k]!.before === '|'; k++) if (!['tail', 'cat', 'tee'].includes(parts[k]!.words[0]!)) return false;
  if (p.writes.length) {
    const next = parts[k];
    if (p.writes.length > 1 || !next || next.before === '||' || next.after === '|' || !['tail', 'cat'].includes(next.words[0]!) || next.words.filter((w) => !/^-/.test(w)).length !== 2 || next.words.at(-1) !== p.writes[0]) return false;
    k++;
  }
  return [...parts.slice(0, i), ...parts.slice(k)].every(quiet);
}

// Why something failed, in one line of what it printed; empty: it printed nothing.
export function failLine(output: string): string {
  const lines = output.split('\n').map((l) => l.trim()).filter((l) => l && !/^(exit code \d+|>.*)$/i.test(l));
  const line = lines.find((l) => /\b(fail|error|not found|denied|cannot)/i.test(l)) ?? lines[0] ?? '';
  return line.replace(/^(FAIL(ED)?|Error)\b:?\s*/i, '').slice(0, 120) || line;
}
