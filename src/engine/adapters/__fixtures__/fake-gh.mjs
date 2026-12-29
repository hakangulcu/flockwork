// A fake `gh` for tests: `gh api graphql` and `gh api repos/<repo>/pulls --method POST` for one repository of GitHub, from a file that
// the test and every call share. The answers have the form of gh 2.107.0 and GitHub on 24 Dec 2026.
// Usage: node fake-gh.mjs <github.json> <gh args...>
// The file: { repo, account, visibility, origin, pulls: [{ number, repo, from, head, base, state?, oid?, title?, body?, checks?, said?, files?, by?, draft?, baseOid?, renamed?, createdAt?, mergedAt? }], next, resetAt?, ways, calls, go? }
// origin: the bare repository that is on GitHub: where its branches are is read from it. from: the repository of the head branch.
// state: MERGED or CLOSED; without it the pull request is open. oid: the last commit it had.
// checks: the runs of its last commit, and said: its reviews and comments, in the form of GitHub's answer; without them there are none.
// files: that it changes, by: who opened it (else somebody else), draft: it is one, baseOid: where its base was at the last push
// (else where it is now), renamed: those of the files that it renamed. The first in the list changed last.
// resetAt: when GitHub counts anew.
// ways: what goes wrong with each call from now on, one after the other; '' is nothing:
//   'signed out'   gh has no login       'silent'  no answer ever comes        'taken'  the pull request is opened, and no answer comes
//   'refused'      GitHub does not take it                  'broke'   it is opened, and GitHub answers 502
//   'cut'          it is opened, and the connection ends    'expired' GitHub does not know the login any more
//   'late'         what was true at the start is said only once `go` stands in the file
//   'limit'        GitHub's limit for the account is used up
// calls: every call, with its arguments, the text it read, its folder and what of its environment could make it ask.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const [file, ...args] = process.argv.slice(2);
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const hub = JSON.parse(fs.readFileSync(file, 'utf8'));
const way = hub.ways.shift() ?? '';
// Whole at any moment, and at once: what the test changes while this call goes on stays.
const save = () => {
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(hub, null, 1));
  fs.renameSync(`${file}.${process.pid}`, file);
};
hub.calls.push({ args, input, cwd: process.cwd(), prompts: process.env.GH_PROMPT_DISABLED !== '1' || !!process.stdin.isTTY });
save();
const end = (body, said = '', code = said ? 1 : 0) => {
  const say = () => {
    if (body) process.stdout.write(JSON.stringify(body));
    if (said) process.stderr.write(said);
    process.exitCode = code;
  };
  if (way !== 'late') return say();
  const timer = setInterval(() => {
    if (!JSON.parse(fs.readFileSync(file, 'utf8') || '{}').go) return;
    clearInterval(timer);
    say();
  }, 20);
};
const never = () => void setInterval(() => {}, 1_000);
const branch = (ref) => {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: hub.origin, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};

if (way === 'signed out') end(null, 'To get started with GitHub CLI, please run:  gh auth login\n', 4);
else if (way === 'silent') never();
else if (way === 'expired') end({ message: 'Bad credentials', status: '401' }, 'gh: Bad credentials (HTTP 401)\nTry authenticating with:  gh auth login\n');
else if (way === 'limit') end({ data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit already exceeded for user ID 1.' }] }, 'gh: API rate limit already exceeded for user ID 1.\n');
else if (args[1] === 'graphql' && input.query.includes('statusCheckRollup')) {
  const none = { totalCount: 0, nodes: [] };
  const [repository, errors] = [{}, []];
  for (const [, name, number] of input.query.matchAll(/(p\d+):pullRequest\(number:(\d+)\)/g)) {
    const p = hub.pulls.find((x) => x.repo === `${input.variables.owner}/${input.variables.name}` && x.number === +number);
    if (!p) errors.push({ type: 'NOT_FOUND', path: ['repository', name], message: `Could not resolve to a PullRequest with the number of ${number}.` });
    const commit = { oid: p?.oid ?? branch(`refs/heads/${p?.head}`), statusCheckRollup: p?.checks ? { contexts: { totalCount: p.checks.length, nodes: p.checks } } : null };
    repository[name] = p
      ? { number: p.number, state: p.state ?? 'OPEN', isDraft: false, headRefName: p.head, reviewDecision: null, latestOpinionatedReviews: none, commits: { nodes: [{ commit }] }, reviewThreads: none, reviews: none, comments: none, ...p.said }
      : null;
  }
  end({ data: { repository, rateLimit: { remaining: 4990, resetAt: hub.resetAt ?? null } }, ...(errors.length ? { errors } : {}) }, errors.map((e) => `gh: ${e.message}\n`).join(''));
} else if (args[1] === 'graphql' && input.query.includes('UPDATED_AT')) {
  const v = input.variables;
  const open = hub.pulls.filter((p) => !p.state && p.repo === `${v.owner}/${v.name}`);
  const nodes = open.slice(0, 50).map((p, i) => ({
    ...{ number: p.number, title: p.title ?? 'Somebody else wrote this', createdAt: '2026-12-20T09:00:00Z', updatedAt: `2026-12-24T10:${59 - i}:00Z`, isDraft: !!p.draft, isCrossRepository: p.from !== p.repo },
    ...{ author: { login: p.by ?? 'mira-k' }, headRefName: p.head, headRefOid: p.oid ?? branch(`refs/heads/${p.head}`), baseRefName: p.base, baseRefOid: p.baseOid ?? branch(`refs/heads/${p.base}`), headRepository: { nameWithOwner: p.from } },
    files: { totalCount: p.files?.length ?? 0, nodes: (p.files ?? []).slice(0, 100).map((path) => ({ path, changeType: p.renamed?.includes(path) ? 'RENAMED' : 'MODIFIED' })) },
  }));
  const bases = Object.keys(v).filter((k) => /^b\d+$/.test(k)).map((k) => [k, branch(v[k]) && { target: { oid: branch(v[k]) } }]);
  end({ data: { viewer: { login: hub.account }, repository: { nameWithOwner: hub.repo, ...Object.fromEntries(bases), pullRequests: { totalCount: open.length, nodes } }, rateLimit: { cost: 1, remaining: 4990, resetAt: hub.resetAt ?? null } } });
} else if (args[1] === 'graphql' && input.query.includes('b0:pullRequests(')) {
  const v = input.variables;
  const node = (p) => ({ number: p.number, title: p.title ?? 'Somebody else wrote this', state: p.state ?? 'OPEN', createdAt: p.createdAt ?? '2026-12-20T09:00:00Z', mergedAt: p.mergedAt ?? null, headRefOid: p.oid ?? branch(`refs/heads/${p.head}`), headRepository: { nameWithOwner: p.from } });
  const of = (name) => hub.pulls.filter((p) => p.repo === `${v.owner}/${v.name}` && p.head === name && p.state !== 'CLOSED').map(node);
  const each = Object.keys(v).filter((k) => /^b\d+$/.test(k)).map((k) => [k, { nodes: of(v[k]) }]);
  end({ data: { repository: { nameWithOwner: hub.repo, ...Object.fromEntries(each) }, rateLimit: { remaining: 4990, resetAt: hub.resetAt ?? null } } });
} else if (args[1] === 'graphql') {
  const v = input.variables;
  if (`${v.owner}/${v.name}` !== hub.repo) {
    const message = `Could not resolve to a Repository with the name '${v.owner}/${v.name}'.`;
    end({ data: { viewer: { login: hub.account }, repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message }] }, `gh: ${message}\n`);
  } else {
    const node = (p) => ({ number: p.number, state: p.state ?? 'OPEN', baseRefName: p.base, headRefOid: p.oid ?? branch(v.head), title: p.title ?? 'Somebody else wrote this', body: p.body ?? '', headRepository: { nameWithOwner: p.from }, repository: { nameWithOwner: p.repo } });
    const oid = branch(v.head);
    const named = hub.pulls.filter((p) => p.head === v.branch && (input.query.match(/states:\[?([A-Z,]+)/)[1].split(',')).includes(p.state ?? 'OPEN'));
    end({
      data: {
        viewer: { login: hub.account },
        repository: {
          nameWithOwner: hub.repo,
          visibility: hub.visibility,
          pullRequests: { nodes: named.filter((p) => p.repo === hub.repo).map(node) }, // by name: also of a fork
          head: oid && { target: { oid }, associatedPullRequests: { nodes: named.filter((p) => p.from === hub.repo).map(node) } },
          base: branch(v.base) && { name: v.base.replace('refs/heads/', '') },
        },
      },
    });
  }
} else if (args[1] === `repos/${hub.repo}/pulls`) {
  const refuse = (message) => end({ message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message }], status: '422' }, 'gh: Validation Failed (HTTP 422)\n');
  const { head, base, title, body } = input;
  if (way === 'refused') refuse(`No commits between ${base} and ${head}`);
  else if (hub.pulls.some((p) => !p.state && p.repo === hub.repo && p.from === hub.repo && p.head === head && p.base === base)) refuse(`A pull request already exists for ${hub.repo.split('/')[0]}:${head}.`);
  else {
    const number = hub.next++;
    hub.pulls.push({ number, repo: hub.repo, from: hub.repo, head, base, title, body });
    save();
    if (way === 'taken') never();
    else if (way === 'broke') end(null, 'gh: HTTP 502\n');
    else if (way === 'cut') end(null, `Post "https://api.github.com/repos/${hub.repo}/pulls": unexpected EOF\n`);
    else end({ number, html_url: `https://github.com/${hub.repo}/pull/${number}` });
  }
} else end({ message: 'Not Found', status: '404' }, 'gh: Not Found (HTTP 404)\n');
