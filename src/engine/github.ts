// GitHub, asked with the user's own `gh`: which pull request is open from a task's branch, and opening one. `gh` keeps the login: the
// app never asks it for a token, and reads none of its files. It runs outside the repository and is told which repository is meant,
// so nothing that stands in the repository can steer it.
import { execFile } from 'node:child_process';
import type { Id, IsoTime, JobPull, PullRequest } from '../shared/protocol.js';
import { oneLine, withoutSecrets } from '../shared/clean.js';
import { findCli } from './adapters/common.js';
import { userEnv } from './shell.js';

export interface GhOptions {
  command: string; // "gh", or the path of one
  lookMs?: number;
  openMs?: number;
}
const LIMIT_MS = 15 * 60_000; // no question sooner than this when GitHub's limit is used up and it is not known until when
const LOOK_MS = 10_000;
const OPEN_MS = 30_000;
const AGAIN_MS = 60_000; // the same branch is not asked about again before that
const TITLE_MAX = 256; // GitHub's own limits
const TEXT_MAX = 65_536;
const SAID_MAX = 300;

/* ---------- the remote ---------- */

export interface Repo {
  owner: string;
  name: string;
}

// The repository on github.com that a remote's address names; null for any other host.
export function githubRepo(remoteUrl: string): Repo | null {
  const m = /^(?:(?:https?|ssh|git):\/\/(?:[^\s/]*@)?|(?:[^\s/@]+@)?)(?:www\.|ssh\.)?github\.com(?::\d+\/|[:/])\/?([^/\s]+)\/([^/\s?#]+?)(?:\.git)?\/?(?:[?#].*)?$/i.exec(remoteUrl);
  return m && { owner: m[1]!, name: m[2]! };
}

export const PLAIN = /^(?!\.+$)[\w.-]+$/; // what an owner and a repository can be called: it goes into the path of a question

export const pullPage = ({ repo, number }: PullRequest): string => `https://github.com/${repo}/pull/${number}`;

/* ---------- gh ---------- */

export interface Said {
  ok: boolean;
  body: any; // the JSON it printed, also with an error; null when there is none
  words: string; // why it failed: short, on one line and without secrets
  sent: boolean; // it went on its way: `gh` is there and has a login
  silent: boolean; // no answer came in time
  status: number | null; // GitHub's own number for a failure
  limit?: { until: IsoTime | null }; // GitHub's limit for the account is used up; null: it is not known for how long
}

export class Gh {
  private readonly stop = new AbortController();

  private reset = 0; // when GitHub counts anew, as it said last
  private limit: { until: number; known: boolean } | null = null;

  constructor(
    readonly options: GhOptions,
    private readonly now: () => number = Date.now,
  ) {}

  // Looked up at every use: an install is found without a restart.
  get found(): string | null {
    return findCli(this.options.command);
  }

  shutdown(): void {
    this.stop.abort();
  }

  // Not asked while GitHub's limit for these questions is used up.
  async graphql(query: string, variables: Record<string, unknown>, limitMs = this.options.lookMs ?? LOOK_MS): Promise<Said> {
    const used = () => ({ limit: { until: this.limit!.known ? new Date(this.limit!.until).toISOString() : null } });
    if (this.limit && this.now() < this.limit.until) return { ok: false, body: null, words: "GitHub's limit is used up", sent: false, silent: false, status: null, ...used() };
    this.limit = null;
    const said = await this.api(['graphql'], { query, variables }, limitMs);
    this.reset = Date.parse(said.body?.data?.rateLimit?.resetAt) || this.reset;
    if (!(Array.isArray(said.body?.errors) && said.body.errors.some((e: any) => e?.type === 'RATE_LIMITED')) && !/\brate limit\b/i.test(said.words)) return said;
    const known = this.reset > this.now() && !/\bsecondary\b/i.test(said.words); // its second limit, for many questions at once, has a time of its own
    this.limit = { until: known ? this.reset : this.now() + LIMIT_MS, known };
    return { ...said, ...used() };
  }

  post(path: string, body: Record<string, unknown>, limitMs = this.options.openMs ?? OPEN_MS): Promise<Said> {
    return this.api([path, '--method', 'POST'], body, limitMs);
  }

  private api(args: string[], input: unknown, limitMs: number): Promise<Said> {
    const env = userEnv();
    for (const key of ['GH_DEBUG', 'DEBUG', 'GH_FORCE_TTY', 'CLICOLOR_FORCE']) delete env[key]; // they would mix other words into the answer
    Object.assign(env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' });
    return new Promise((resolve) => {
      const command = this.found;
      if (!command) return resolve({ ok: false, body: null, words: 'gh is not installed', sent: false, silent: false, status: null });
      const child = execFile(
        command,
        ['api', ...args, '--hostname', 'github.com', '--input', '-'],
        { cwd: '/', env, timeout: limitMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, signal: this.stop.signal },
        (err, out, said) => {
          const body = parsed(out);
          const silent = !!err?.killed || err?.name === 'AbortError';
          const why = [body?.message !== 'Validation Failed' && body?.message, ...(Array.isArray(body?.errors) ? body.errors : []).map((e: any) => (typeof e === 'string' ? e : (e?.message ?? [e?.field, e?.code].filter(Boolean).join(' '))))].filter(Boolean).join('; ');
          resolve({
            ok: !err,
            body,
            words: err ? (silent ? 'GitHub did not answer in time' : withoutSecrets(oneLine(why || said || 'gh gave no reason')).slice(0, SAID_MAX)) : '',
            sent: ![4, 'ENOENT', 'EACCES'].includes((err as { code?: number | string } | null)?.code ?? 0), // 4: gh's own number for "sign in first"
            silent,
            status: err ? Number(/\bHTTP (\d{3})\)?\s*$/m.exec(said)?.[1] ?? 0) || null : null,
          });
        },
      );
      child.stdin?.on('error', () => {}); // it ended before it read all of it
      child.stdin?.end(JSON.stringify(input));
    });
  }
}

function parsed(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ---------- the pull request of a branch ---------- */

// A branch as the remote had it when git last asked: `head` is its commit.
export interface Pushed extends Repo {
  branch: string;
  base: string;
  head: string;
}

export interface Seen {
  repo: string; // "owner/name", as GitHub writes it now
  account: string; // who `gh` is signed in as
  public: boolean;
  head: string | null; // where the branch is on GitHub
  base: boolean; // the base is there
  pull: PullRequest | null; // the open one, else the one that was merged with all that is pushed
  words: Words | null; // its own
}
// Nothing is known. why: only when the user can do something about it. asked: false when GitHub did not hear the question.
export interface Unknown {
  why: string | null;
  asked: boolean;
}
export interface Words {
  title: string;
  text: string;
}
export const isSeen = (x: Seen | Unknown): x is Seen => 'repo' in x;

const PULL = 'number state title body baseRefName headRefOid headRepository{nameWithOwner} repository{nameWithOwner}';
// By the branch's name, and by the branch itself: that also finds the ones it has in the repository that this one is a fork of.
const QUESTION = `query($owner:String!,$name:String!,$branch:String!,$head:String!,$base:String!){
  viewer{login}
  repository(owner:$owner,name:$name){
    nameWithOwner visibility
    pullRequests(headRefName:$branch,states:[OPEN,MERGED],first:50,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PULL}}}
    head:ref(qualifiedName:$head){target{oid} associatedPullRequests(states:[OPEN,MERGED],first:50,orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PULL}}}}
    base:ref(qualifiedName:$base){name}
  }
}`;

const NO_GH = "The app can open pull requests itself once gh, GitHub's command line tool, is installed.";
const LIMIT = "GitHub's limit for your account is used up for now, so the app cannot ask there.";
const SIGN_IN = 'The app can open pull requests itself once gh is signed in: run `gh auth login` in a terminal.';

export class Pulls {
  private readonly asked = new Map<Id, { of: string; at: number; answer: Promise<Seen | Unknown> }>(); // by task
  // The words that went out of here, by task. number: the pull request that has them; without it the request had no clear end.
  private readonly sent = new Map<Id, (Words & { number?: number })[]>();

  constructor(
    private readonly gh: Gh,
    private readonly now: () => number,
  ) {}

  // The answer of the last minute, when nothing was pushed since; `fresh`: asked now.
  async look(taskId: Id, at: Pushed, fresh = false): Promise<Seen | Unknown> {
    const of = JSON.stringify(at);
    let last = this.asked.get(taskId);
    if (fresh || last?.of !== of || this.now() - last.at >= AGAIN_MS) {
      const entry = (last = { of, at: this.now(), answer: this.ask(at) });
      this.asked.set(taskId, entry);
      // Without `gh`, or without its login, the answer can be another one the next moment.
      void entry.answer.then((a) => !isSeen(a) && !a.asked && this.asked.get(taskId) === entry && this.asked.delete(taskId));
    }
    // GitHub was asked again meanwhile, or a pull request was opened: this answer is older than that one.
    for (;;) {
      const answer = await last.answer;
      const next = this.asked.get(taskId);
      if (!next || next === last) return answer;
      last = next;
    }
  }

  // The words of the pull request as it was read last, without asking GitHub.
  async wordsOf(taskId: Id): Promise<Words | null> {
    const answer = await this.asked.get(taskId)?.answer;
    return answer && isSeen(answer) ? answer.words : null;
  }

  // After a push: what GitHub said before is old, also when it is the same commit.
  forget(taskId: Id): void {
    this.asked.delete(taskId);
  }

  private async ask({ owner, name, branch, base, head }: Pushed): Promise<Seen | Unknown> {
    if (!this.gh.found) return { why: NO_GH, asked: false };
    if (!PLAIN.test(owner) || !PLAIN.test(name)) return { why: null, asked: false };
    const said = await this.gh.graphql(QUESTION, { owner, name, branch, head: `refs/heads/${branch}`, base: `refs/heads/${base}` });
    if (said.limit) return { why: LIMIT, asked: false };
    if (!said.sent || said.status === 401) return { why: SIGN_IN, asked: said.sent };
    const [account, r] = [said.body?.data?.viewer?.login, said.body?.data?.repository];
    if (typeof account !== 'string') return { why: null, asked: true };
    if (!r) return { why: said.body.errors?.some((e: any) => e?.type === 'NOT_FOUND') ? `gh is signed in as ${account}, who cannot see ${owner}/${name}. \`gh auth switch\` changes the account.` : null, asked: true };
    const repo = String(r.nameWithOwner);
    if (!repo.split('/').every((x) => PLAIN.test(x))) return { why: null, asked: true };
    const all = [...(r.pullRequests?.nodes ?? []), ...(r.head?.associatedPullRequests?.nodes ?? [])].filter(
      (p: any) => p?.headRepository?.nameWithOwner === repo && Number.isSafeInteger(p.number) && String(p.repository?.nameWithOwner).split('/').every((x) => PLAIN.test(x)), // not a fork's branch of the same name
    );
    const open = all.filter((p) => p.state === 'OPEN');
    // One that was merged counts only for the commit that is pushed: what came after it can go into a new one.
    const pull = open.find((p) => p.repository.nameWithOwner === repo && p.baseRefName === base) ?? open[0] ?? all.find((p) => p.state === 'MERGED' && p.baseRefName === base && p.headRefOid === head);
    return {
      ...{ repo, account, public: r.visibility === 'PUBLIC', head: r.head?.target?.oid ?? null, base: !!r.base },
      pull: pull ? { repo: pull.repository.nameWithOwner, number: pull.number, ...(pull.state === 'MERGED' ? { merged: head } : {}) } : null,
      words: pull ? { title: String(pull.title ?? ''), text: String(pull.body ?? '') } : null,
    };
  }

  // Opens it, unless there is one by now: then that one is the answer. Call it only after a fresh look that found none. `mine`: as
  // `whose` says.
  async open(taskId: Id, at: Pushed, seen: Seen, words: Words): Promise<{ pull: PullRequest; mine: boolean | null }> {
    const said = await this.gh.post(`repos/${seen.repo}/pulls`, { title: words.title, body: words.text, head: at.branch, base: at.base });
    if (said.ok && Number.isSafeInteger(said.body?.number)) {
      const pull = { repo: seen.repo, number: said.body.number as number };
      this.asked.set(taskId, { of: JSON.stringify(at), at: this.now(), answer: Promise.resolve({ ...seen, pull, words }) });
      this.sent.set(taskId, [{ ...words, number: pull.number }]);
      return { pull, mine: true };
    }
    // Only a no of GitHub's is one. Everything else, a broken answer or none, can come after it was opened.
    const refused = !said.sent || (said.status !== null && said.status >= 400 && said.status < 500);
    if (!refused) this.sent.set(taskId, [...(this.sent.get(taskId) ?? []), words]);
    const now = await this.look(taskId, at, true); // also after a no: somebody can have been faster
    if (isSeen(now) && now.pull) return { pull: now.pull, mine: this.whose(taskId, now, words) };
    if (refused) throw new Error(`GitHub did not open the pull request: ${said.status === 401 ? 'gh is not signed in' : said.words}`);
    throw new Error(`${said.silent ? said.words : `GitHub gave no clear answer: ${said.words || 'it had no number'}`}. The pull request may be open all the same: press again, the app looks for it first.`);
  }

  // Whether the pull request that is there was opened here with these words. Null: it can be from here, and has other words, or it
  // cannot be known.
  whose(taskId: Id, { pull, words }: Seen, own: Words): boolean | null {
    const from = (this.sent.get(taskId) ?? []).filter((s) => s.number === undefined || s.number === pull!.number);
    if (!from.length) return false;
    if (!words || !same(words, own) || !from.some((s) => same(s, own))) return null;
    this.sent.set(taskId, [{ ...own, number: pull!.number }]);
    return true;
  }
}

/* ---------- those of many branches ---------- */

export const BRANCHES = 20; // in one question
export type FoundPull = JobPull & { openedAt: IsoTime | null; mergedAt: IsoTime | null; head: string }; // head: the last commit that it had

export interface FoundPulls {
  repo: string; // as GitHub writes it
  of: Map<string, { pull: FoundPull | null; closed: boolean }>; // by branch
}

// The pull requests of these branches of a repository, in one question, so at most BRANCHES: of each the open one, else the one that was
// merged last; else whether there was one that is closed. A text: GitHub did not say, and whether gh is signed in.
export async function pullsOf(gh: Gh, { owner, name }: Repo, branches: readonly string[]): Promise<FoundPulls | 'signed out' | 'no answer'> {
  if (!gh.found || !PLAIN.test(owner) || !PLAIN.test(name)) return 'no answer';
  const each = branches.map((_, i) => `b${i}:pullRequests(headRefName:$b${i},states:[OPEN,MERGED,CLOSED],first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number title state createdAt mergedAt headRefOid headRepository{nameWithOwner}}}`);
  const said = await gh.graphql(
    `query($owner:String!,$name:String!,${branches.map((_, i) => `$b${i}:String!`).join(',')}){repository(owner:$owner,name:$name){nameWithOwner ${each.join(' ')}} rateLimit{remaining resetAt}}`,
    { owner, name, ...Object.fromEntries(branches.map((b, i) => [`b${i}`, b])) },
  );
  const r = said.body?.data?.repository;
  const repo = String(r?.nameWithOwner);
  if (!said.ok && (said.status === 401 || (!said.sent && !said.limit))) return 'signed out';
  if (!said.ok || repo.split('/').length !== 2 || !repo.split('/').every((x) => PLAIN.test(x))) return 'no answer';
  const of: FoundPulls['of'] = new Map();
  for (const [i, branch] of branches.entries()) {
    const nodes: any[] = Array.isArray(r[`b${i}`]?.nodes) ? r[`b${i}`].nodes : [];
    const all = nodes.filter((p) => p?.headRepository?.nameWithOwner === repo && Number.isSafeInteger(p.number)); // not a fork's branch of the same name
    const p = all.find((x) => x.state === 'OPEN') ?? all.filter((x) => x.state === 'MERGED').sort((a, b) => String(b.mergedAt).localeCompare(String(a.mergedAt)))[0];
    const title = oneLine(String(p?.title ?? '')).slice(0, TITLE_MAX);
    const pull = p ? { repo, number: p.number, url: pullPage({ repo, number: p.number }), title: title || null, state: p.state === 'OPEN' ? ('open' as const) : ('merged' as const), openedAt: typeof p.createdAt === 'string' ? p.createdAt : null, mergedAt: typeof p.mergedAt === 'string' ? p.mergedAt : null, head: String(p.headRefOid) } : null;
    of.set(branch, { pull, closed: !p && all.length > 0 });
  }
  return { repo, of };
}

const plain = (s: string) => s.replace(/\r\n?/g, '\n').trim();
const same = (a: Words, b: Words) => plain(a.title) === plain(b.title) && plain(a.text) === plain(b.text);

// Null when GitHub would take them; else what is wrong.
export function wordsProblem(title: unknown, text: unknown): string | null {
  if (typeof title !== 'string' || !title.trim()) return 'A pull request needs a title.';
  if (title.trim().length > TITLE_MAX) return `The title is too long: GitHub takes ${TITLE_MAX} characters.`;
  if (typeof text !== 'string' || text.length > TEXT_MAX) return `The text is too long: GitHub takes ${TEXT_MAX} characters.`;
  return null;
}

/* ---------- its first words ---------- */

export interface CommitWords {
  subject: string;
  body: string;
  trailers: string; // the last lines of the body that git takes for trailers
}

function bodyOf({ body, trailers }: CommitWords): string {
  const [all, last] = [body.trimEnd(), trailers.trimEnd()];
  return (last && all.endsWith(last) ? all.slice(0, -last.length) : all)
    .split('\n')
    .filter((l) => !/^co-authored-by:/i.test(l))
    .join('\n')
    .replace(/^\s*\n/, '')
    .trimEnd();
}

// Only what the commits say: they are on the remote already. commits: the oldest first.
export function firstWords(commits: readonly CommitWords[], taskName: string): Words {
  const [one] = commits;
  const text =
    commits.length === 1
      ? bodyOf(one!)
      : commits
          .map((c, i) => {
            const body = bodyOf(c);
            return `- ${c.subject}${body ? `\n\n${body.replace(/^(?=.)/gm, '  ')}${i < commits.length - 1 ? '\n' : ''}` : ''}`;
          })
          .join('\n');
  const room = TEXT_MAX - 1_000; // the window adds a line, and he may too
  return { title: (commits.length === 1 ? one!.subject : taskName).slice(0, TITLE_MAX), text: text.length > room ? `${text.slice(0, room)}…` : text };
}
