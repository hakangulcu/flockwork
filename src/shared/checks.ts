// Which commands test, check types or build, and how they went: known by the common runners and by the names of package
// scripts. What does not say so clearly is not counted, and a result that the app cannot know is "unknown", never a guess.
import type { CheckKind } from './protocol.js';

interface Part {
  words: string[];
  before: string; // the sign between it and the command in front of it, and the one behind it
  after: string;
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/g;

// A command line as the shell reads it, as far as it matters here: its single commands, without quotes and redirections.
function partsOf(command: string): Part[] {
  const text = command.replace(HEREDOC, '$3\n').replace(/\\\n/g, ' ');
  const parts: Part[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let before = '';
  const push = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const cut = (sign: string) => {
    push();
    if (words.length) parts.push({ words, before, after: sign });
    else if (parts.length && sign.trim() && !parts.at(-1)!.after.trim()) parts.at(-1)!.after = sign;
    if (words.length || sign.trim()) before = sign;
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== ch) end += ch === '"' && text[end] === '\\' ? 2 : 1;
      word = (word ?? '') + text.slice(i + 1, end);
      i = end;
    } else if (ch === '\\') word = (word ?? '') + (text[++i] ?? '');
    else if (ch === '#' && word === null) while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    else if (ch === '$' && text[i + 1] === '(') {
      const from = i;
      for (let deep = 0; i < text.length; i++) if (text[i] === '(') deep++;
        else if (text[i] === ')' && --deep === 0) break;
      word = (word ?? '') + text.slice(from, i + 1);
    } else if (/^&?>|^</.test(text.slice(i, i + 2))) {
      // 2>&1, > file, &> file: where it prints, not what it does.
      if (word !== null && /^\d$/.test(word)) word = null;
      push();
      i += /^&?>{1,2}(?:&\d|&-)?|^<+/.exec(text.slice(i))![0].length;
      if (!/&[\d-]$/.test(text.slice(0, i))) {
        while (text[i] === ' ') i++;
        while (i < text.length && !/[\s;|&]/.test(text[i]!)) i++;
      }
      i--;
    } else if (/[;|&\n]/.test(ch)) {
      const sign = /^(?:&&|\|\||\|&|[;|&\n])/.exec(text.slice(i))![0];
      i += sign.length - 1;
      cut(sign === '|&' ? '|' : sign);
    } else if (/[\s()]/.test(ch)) push();
    else word = (word ?? '') + ch;
  }
  cut('');
  return parts;
}

const PLAIN = /^(?:\w+=.*|time|nice|command|exec|sudo|env|if|then|do|else|while|until|!|\{)$/; // in front of the command itself
const COMPOUND = /^(?:if|then|do|else|while|until|!)$/;
const RUNNERS = /^(?:npx|pnpx|bunx|uvx)$/;
const TWO_WORDS = /^(?:(?:pnpm|yarn|npm) (?:exec|dlx)|(?:uv|poetry|pipenv|pdm|hatch|rye) run|bundle exec|python[\d.]* -m)$/; // what follows is the command
const WITH_VALUE = /^(?:--prefix|-C|--cwd|--dir|--filter|-F|-w|--workspace|--config|-c|-p|--package|--project|--with|--manifest-path|-f)$/;
const NOT_RUN = /^--(?:version|help|collect-only|no-run|dry-run|list|listTests|showConfig|init)$/;

const TOOLS: Partial<Record<CheckKind, RegExp>> = {
  test: /^(?:vitest|jest|mocha|ava|pytest|py\.test|unittest|tox|nox|rspec|phpunit|ctest|(?:playwright|cypress|go|cargo|swift|dotnet|mix|rails|rake|flutter|deno|bun|bazel|just|task|make|gradle|gradlew|mvn|mvnw|xcodebuild|zig build|nx|turbo) (?:test|nextest)|cypress run|node --test|make check|gradlew? check|mvnw? verify|manage\.py test)(?: |$)/,
  types: /^(?:tsc|vue-tsc|svelte-check|mypy|pyright|basedpyright|flow check|cargo check|go vet|deno check|ty check)(?: |$)/,
  build: /^(?:make|webpack|rollup|esbuild|(?:vite|next|nuxt|astro|ng|tsup|cargo|go|swift|dotnet|gradle|gradlew|docker|bazel|zig|nx|turbo|make|just|task|xcodebuild|flutter|parcel) build|gradlew? assemble|mvnw? (?:package|compile|install))(?: |$)/,
};
// The name of a package script: "test", "test:unit", "typecheck", "build-docs".
const scriptKind = (name: string): CheckKind | null => {
  const has = (words: string) => new RegExp(`(?:^|[:._-])(?:${words})(?:[:._-]|$)`).test(name);
  if (/^build(?:[:._-]|$)/.test(name)) return 'build';
  return has('typecheck|type-check|check-types|types|tsc') ? 'types' : has('tests?|spec|e2e|unit|vitest|jest|pytest') ? 'test' : has('build') ? 'build' : null;
};

// What one command comes to, without what stands in front of it.
function bare(words: readonly string[]): string[] {
  let w = [...words];
  const flags = () => {
    while (w[0]?.startsWith('-')) w.splice(0, WITH_VALUE.test(w[0]) ? 2 : 1);
  };
  for (let n = 0; n < 10 && w.length; n++) {
    if (PLAIN.test(w[0]!)) w = w.slice(1);
    else if (w[0] === 'timeout') {
      w = w.slice(1);
      flags();
      w = w.slice(1);
    } else if (RUNNERS.test(w[0]!)) {
      w = w.slice(1);
      flags();
    } else if (TWO_WORDS.test(`${w[0]} ${w[1]}`)) {
      w = w.slice(2);
      flags();
    } else break;
  }
  return w;
}

function kindOf(words: readonly string[]): CheckKind | null {
  const w = bare(words);
  if (!w.length || w.some((x) => NOT_RUN.test(x))) return null;
  const name = w[0]!.split('/').at(-1)!;
  // Its own words, without flags and their values.
  const own: string[] = [];
  for (let i = 1; i < w.length; i++) if (WITH_VALUE.test(w[i]!)) i++;
    else if (!w[i]!.startsWith('-')) own.push(w[i]!);
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    if (own[0] === 'run' || own[0] === 'run-script') return own[1] ? scriptKind(own[1]) : null;
    if (own[0] === 'test' || (own[0] === 't' && name !== 'yarn')) return 'test';
    return (name === 'yarn' || name === 'pnpm') && own[0] ? scriptKind(own[0]) : null;
  }
  if (['vitest', 'jest', 'playwright'].includes(name) && own[0] === 'list') return null;
  if (name === 'xcodebuild') return own.includes('test') ? 'test' : own.length ? 'build' : null;
  if (name === 'turbo' || name === 'nx') {
    const [target] = own.filter((x) => x !== 'run');
    return target ? scriptKind(target.split(':').at(-1)!) : null;
  }
  const lines = [[name, ...own].join(' '), [name, w[1]].join(' '), ...(/^python[\d.]*$/.test(name) && own[0] ? [[own[0].split('/').at(-1), own[1]].join(' ')] : [])];
  if (name === 'make' && own.length && !['build', 'all', 'test', 'check'].includes(own[0]!)) return scriptKind(own[0]!);
  for (const kind of ['test', 'types', 'build'] as const) if (lines.some((l) => TOOLS[kind]!.test(l))) return kind;
  return null;
}

// Does the end of the whole command say how this part of it ended? Not when it went on after it whatever came, when only
// the last one of a pipe counts, and not when it may not have run.
function tells(parts: readonly Part[], i: number): boolean {
  const sets = parts.slice(0, i).filter((p) => p.words[0] === 'set');
  const pipefail = sets.some((p) => p.words.includes('pipefail'));
  const strict = sets.some((p) => p.words.some((w) => /^-\w*e/.test(w)));
  if (parts[i]!.before === '||' || parts[i]!.words.some((w) => COMPOUND.test(w))) return false;
  for (let k = i; k < parts.length - 1; k++) {
    const sign = parts[k]!.after;
    if (!(sign === '&&' || (sign === '|' && pipefail) || ((sign === ';' || sign === '\n') && strict))) return false;
  }
  return parts.at(-1)!.after !== '&';
}

interface Check {
  kind: CheckKind;
  tells: boolean; // the end of the command is its end
  then?: CheckKind; // this one ran only if it passed
}
const seen = new Map<string, Check[]>(); // a long trail asks for the same few again and again

// What a command checks, each kind once.
export function checksIn(command: string): readonly Check[] {
  const known = seen.get(command);
  if (known) return known;
  const parts = partsOf(command);
  const out: Check[] = [];
  for (const [i, p] of parts.entries()) {
    const kind = kindOf(p.words);
    if (!kind) continue;
    let next = i + 1;
    while (parts[next] && parts[next - 1]!.after === '&&' && !kindOf(parts[next]!.words)) next++;
    const then = parts[next - 1]!.after === '&&' ? kindOf(parts[next]!.words) : null;
    const before = out.find((x) => x.kind === kind);
    if (before) {
      before.tells &&= tells(parts, i);
      delete before.then;
    } else out.push({ kind, tells: tells(parts, i), ...(then && then !== kind ? { then } : {}) });
  }
  if (seen.size > 5_000) seen.clear();
  seen.set(command, out);
  return out;
}

// The line with which a runner closes, for a command whose own end does not tell. Null: there is none among these words.
const TESTS_FAILED = /^\s*(?:Test(?:s| Files| Suites):?\s.*\b[1-9]\d* failed|Errors\s+[1-9]\d* error|[#ℹ] fail [1-9]|test result: FAILED|--- FAIL|FAIL\b)|\b[1-9]\d* (?:failed|errors?)\b.* in [\d.]+s\b/m;
const TESTS_PASSED = /^\s*(?:[#ℹ] fail 0\b|test result: ok\.)|^[= ]*[1-9]\d* passed\b.* in [\d.]+s\b/m;
export function closingLine(kind: CheckKind, output: string): 'passed' | 'failed' | null {
  const text = output.replace(/\x1b\[[\d;]*m/g, '');
  if (kind === 'types') return /\berror TS\d+:|^Found [1-9]\d* errors?\b/m.test(text) ? 'failed' : /^(?:Success: no issues found|0 errors, )/m.test(text) ? 'passed' : null;
  if (kind !== 'test') return null;
  if (TESTS_FAILED.test(text)) return 'failed';
  // Vitest and Jest say it in two lines, and a file that did not even start stands only in the first.
  return TESTS_PASSED.test(text) || (/^\s*Test (?:Files|Suites):?\s/m.test(text) && /^\s*Tests:?\s.*\b\d+ passed/m.test(text)) ? 'passed' : null;
}

const SAME = /^(?:--|--fix|--write|--verbose|-v|--silent|-s|--quiet|-q|--no-color|--color(?:=.*)?|--reporter(?:=.*)?)$/; // it does the same with these
const PRINTS = new Set(['tail', 'head', 'grep', 'cat', 'tee', 'sed', 'awk', 'less', 'wc', 'sort', 'echo']);

// A command without what only changes how it prints and where it runs: two of the same words are the same try.
export function tryOf(command: string): string[] {
  if (command.includes('<<')) return [command];
  const parts = partsOf(command).filter((p) => !['cd', 'set'].includes(p.words[0]!) && !((p.before === '|' || p.before === ';') && PRINTS.has(p.words[0]!)));
  return parts.length ? parts.flatMap((p, i) => [...(i ? [p.before] : []), ...p.words.filter((w) => !SAME.test(w))]) : [command];
}

// Why something failed, in one line of what it printed; empty: it printed nothing.
export function failLine(output: string): string {
  const lines = output.split('\n').map((l) => l.trim()).filter((l) => l && !/^(exit code \d+|>.*)$/i.test(l));
  const line = lines.find((l) => /\b(fail|error|not found|denied|cannot)/i.test(l)) ?? lines[0] ?? '';
  return line.replace(/^(FAIL(ED)?|Error)\b:?\s*/i, '').slice(0, 120) || line;
}
