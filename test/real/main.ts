// The real test: ten chats on the cheapest models do small jobs in three small repositories, and a check says whether the app
// showed the truth. It costs quota, so it says first what it will do, and waits for a typed yes. docs/real-test.md has more.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { inTempFolder } from '../../src/engine/repos.js';
import { Store } from '../../src/engine/store.js';
import type { Account, AccountLimits, AppState, Chat } from '../../src/shared/protocol.js';
import { openWindow, Seen, TestApp, WindowLink } from './app.js';
import { Brake } from './brake.js';
import { check, type Truth } from './check.js';
import { answerTrust, makeFakeMac, type FakeMac } from './fake.js';
import { claudeRoot, claudeSessions, geminiRoot, geminiSessions, startedIds, type FileSession } from './files.js';
import { makeLimitedAccount } from './limit.js';
import { CASES, CHATS, ordersOf, type Slot } from './plan.js';
import { makeRepos } from './repos.js';
import { caseTable, faultLine, leftOnDisk, localTime, number, results, table, total } from './report.js';
import { messageOf, Runner } from './runner.js';

const USAGE = `npm run real-test -- --accounts <file> --dir <folder> [--turns 60] [--points 5]
npm run real-test -- --fake --dir <folder>

--accounts  a JSON file: [{ "name": "Claude", "provider": "claude", "configDir": null }, ...], with two Claude accounts and
            one Gemini account. configDir is as in the app's accounts.json: null is the CLI's default folder.
--dir       a new folder for the repositories, the data of the test's own app and the report. Not a temporary one.
--turns     the most turns in all
--points    the most points of each account's limits, more than at the start
--fake      with the fake CLIs of the test suite: no account, no quota`;

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line = '') => console.log(line);
interface Listed {
  name: string;
  provider: 'claude' | 'gemini';
  configDir: string | null;
}
const LOOKS = { claude1: { color: 'blue', icon: 'briefcase' }, claude2: { color: 'orange', icon: 'person' }, gemini: { color: 'green', icon: 'star' }, limited: { color: 'purple', icon: 'circle' } } as const;

// Two Claude accounts and a Gemini one, from the user's file. Names and folders only.
function accountsIn(file: string, home: string): Record<Exclude<Slot, 'limited'>, Listed> {
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Listed>[];
  const folder = (dir: string | null | undefined) => (dir ? path.resolve(dir.replace(/^~(?=\/|$)/, home)) : null);
  const good = (Array.isArray(all) ? all : []).flatMap((a) => (typeof a?.name === 'string' && a.provider ? [{ name: a.name, provider: a.provider, configDir: folder(a.configDir) }] : []));
  const [claude1, claude2] = good.filter((a) => a.provider === 'claude');
  const gemini = good.find((a) => a.provider === 'gemini');
  if (!claude1 || !claude2 || !gemini) throw new Error(`${file} must name two Claude accounts and one Gemini account: two of the cases need them.`);
  return { claude1, claude2, gemini };
}

const shares = (l: AccountLimits | undefined): string => (l ? `5 hours ${l.fiveHour ? `${l.fiveHour.usedPct}%` : 'unknown'}, week ${l.weekly ? `${l.weekly.usedPct}%` : 'unknown'}` : 'unknown');

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { accounts: { type: 'string' }, dir: { type: 'string' }, turns: { type: 'string', default: '60' }, points: { type: 'string', default: '5' }, fake: { type: 'boolean', default: false }, help: { type: 'boolean' } } });
  const most = { turns: Number(values.turns), points: Number(values.points) };
  if (values.help || !values.dir || (!values.accounts && !values.fake) || !(most.turns > 0) || !(most.points > 0)) {
    say(USAGE);
    return 2;
  }
  const given = path.resolve(values.dir);
  if (fs.existsSync(given) && fs.readdirSync(given).length) throw new Error(`${given} is not empty: name a new folder.`);
  fs.mkdirSync(given, { recursive: true });
  const dir = fs.realpathSync(given);
  const mac: FakeMac | null = values.fake ? makeFakeMac(dir) : null;
  const home = mac?.home ?? os.homedir();
  if (inTempFolder(dir, home)) throw new Error(`${dir} is a temporary folder: the app shows no outside chats that work in one. Name a folder in your home.`);
  const listed = accountsIn(mac?.accountsFile ?? path.resolve(values.accounts!), home);

  // As a terminal of the user's has it: nothing of a CLI that runs this script, and no key that would be charged.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|AGY|GEMINI|ANTIGRAVITY|ORCHESTRATOR)/.test(k)));
  if (mac) Object.assign(env, { HOME: home, PATH: `${mac.bin}${path.delimiter}${env.PATH}`, SHELL: '/bin/sh' });
  Object.assign(process.env, { PATH: env.PATH }); // the terminal's `claude` is looked up here

  const limited = await makeLimitedAccount(path.join(dir, 'limited-account'));
  const app = new TestApp(path.join(dir, 'app'), path.join(dir, 'worktrees'), env);
  const seen = new Seen();
  const link = new WindowLink(app);
  link.on((e) => seen.event(e));
  let runner: Runner | null = null;
  let stopUser = () => {};
  const interrupted = () => {
    if (!runner || runner.halted) process.exit(130); // the engine ends with this process, and its chats with it
    void runner.halt('You stopped it');
  };
  process.on('SIGINT', interrupted);
  try {
    /* what it will do, before it does it */
    fs.mkdirSync(app.dataDir, { recursive: true });
    const store = new Store(app.dataDir);
    store.putSetting('showOpenChats', 'off'); // your other chats are none of its business
    store.close();
    const slots: Record<Slot, Listed> = { ...listed, limited: { name: 'Made-up account', provider: 'claude', configDir: limited.configDir } };
    fs.writeFileSync(path.join(app.dataDir, 'accounts.json'), JSON.stringify(Object.entries(slots).map(([slot, a]) => ({ ...a, look: LOOKS[slot as Slot] })), null, 2));
    await app.start();
    const first = await link.connect();
    const rootOf = (a: Pick<Listed, 'provider' | 'configDir'>) => (a.provider === 'claude' ? claudeRoot(a.configDir, home) : geminiRoot(a.configDir, home));
    const accounts = await usable(link, seen, first, slots, rootOf);
    const models = { claude: cheapest(accounts.claude1, /haiku/i), gemini: cheapest(accounts.gemini, /helium/i) };
    const orders = ordersOf({ claude: models.claude.id, gemini: models.gemini.effort ? `${models.gemini.id}-${models.gemini.effort}` : models.gemini.id }, listed.gemini.configDir, !!mac);
    mac?.setOrders(orders);
    const real = [accounts.claude1, accounts.claude2, accounts.gemini];
    const turns = orders.filter((o) => o.by === 'user').reduce((n, o) => n + o.turns, 0);
    say(`${mac ? 'THE REAL TEST, WITH FAKE CLIS: no account and no quota' : 'THE REAL TEST: this uses the limits of your accounts'}

Chats      ${CHATS.length}, and three more in a terminal or by a command, in three new repositories without a remote: ${dir}/repos
Models     ${models.claude.id} and ${models.gemini.id}, effort ${models.claude.effort ?? '-'} and ${models.gemini.effort ?? '-'}
Accounts   ${real.map((a) => `${a.name}: ${CHATS.filter((c) => accounts[c.slot].id === a.id).length} chats, limits used now: ${shares(seen.limits.get(a.id))}`).join('\n           ')}
           ${accounts.limited.name}: 1 chat; it is made up, always at its limit, and talks to this script only
Turns      about ${turns}; ${most.turns} at the most
Brake      at ${most.turns} turns, or when an account has used ${most.points} points more of a limit than now, by whatever: all chats stop
Cases      ${Object.values(CASES).join('\n           ')}

You        Each CLI asks whether you trust a new folder: up to ${new Set(CHATS.map((c) => `${c.slot} ${c.repo}`)).size} questions, all at the beginning. You answer them in the
           window of the test's own app, at ${app.url}. The script answers none.
Also       For the chat in a terminal, the test's app looks for open chats on this Mac. It then also shows your other
           chats of these accounts, reads their files and copies their text into ${app.dataDir}. It sends them nothing.
Leaves     The CLIs keep the chats of the run in their folders, as always. The report lists them, with the command to remove them.
`);
    const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
    ask.on('SIGINT', interrupted);
    const yes = await Promise.race([ask.question('Type yes to start: '), new Promise<string>((resolve) => ask.once('close', () => resolve('')))]);
    ask.close();
    if (yes.trim().toLowerCase() !== 'yes') {
      say(`\nNot started. ${dir} can be removed.`);
      return 1;
    }
    say();

    /* the run */
    const repos = makeRepos(path.join(dir, 'repos'), orders);
    if (mac) stopUser = await answerTrust(app);
    const brake = new Brake(most, { turns: () => [...seen.turns.values()].reduce((a, b) => a + b, 0) + [...seen.chats.values()].filter((c) => !c.found && c.state === 'working').length, limits: (id) => seen.limits.get(id) }, new Map(real.map((a) => [a.id, a.name])));
    const began = new Map(real.map((a) => [a.id, shares(seen.limits.get(a.id))]));
    runner = new Runner({ app, link, seen, brake, orders, accounts, models, repos, env, home, say });
    app.onLost = () => void runner?.lost(`${app.dataDir}/logs/real-test.log`);
    await runner.run();

    /* the check */
    if (!app.ready) await app.startEngine();
    await settled(seen);
    const own = (dir: string) => dir.startsWith(app.worktrees + path.sep) || Object.values(repos).some((r) => dir === r.path);
    const window = await openWindow(app, (c) => own(c.cwd));
    const roots = new Map(Object.values(accounts).map((a) => [rootOf(a as Listed), a]));
    const truth: Truth = { sessions: readSessions([...roots.keys()], Object.values(repos).map((r) => r.path), [...seen.chats.values()].filter((c) => own(c.cwd)), seen), accounts: roots, stopped: !!runner.halted };
    const faults = [...runner.faults, ...check(truth, seen, window, runner.sent)];
    stopUser();
    link.close();
    await app.close();

    /* the report */
    const cases = results(orders, truth, faults, runner.failed, runner.times);
    const spent = real.map((a) => {
      const its = truth.sessions.filter((s) => s.root === rootOf(a as Listed));
      const t = total(its.flatMap((s) => s.spent.map((x) => x.tokens)));
      const agents = its.reduce((n, s) => n + s.agents.length, 0);
      return [a.name, number(its.filter((s) => s.prompts.length).length), number(its.flatMap((s) => s.prompts).length), number(agents), number(t.fresh), number(t.cached), number(t.out), `${began.get(a.id)} -> ${shares(seen.limits.get(a.id))}`];
    });
    const left = leftOnDisk(truth).filter((f) => fs.existsSync(f) && !f.startsWith(dir + path.sep));
    const report = [
      `Real test${mac ? ' with fake CLIs' : ''}, ${localTime(new Date().toISOString())} (local time)${runner.halted ? `\nIT WAS STOPPED. ${runner.halted}` : ''}`,
      caseTable(cases),
      table([['Account', 'Chats', 'Turns', 'Subagents', 'Tokens read', 'Read again', 'Written', 'Limits used'], ...spent]),
      faults.length ? `FAULTS: ${faults.length}\n${faults.map(faultLine).join('\n')}` : 'No faults: the app showed what the files say.',
      `Left on this Mac. To remove it:\n${[...left, dir].map((f) => `rm -rf '${f}'`).join('\n')}`,
    ].join('\n\n');
    fs.writeFileSync(path.join(dir, 'report.txt'), `${report}\n`);
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ cases, faults, stopped: runner.halted, limits: Object.fromEntries(real.map((a) => [a.name, { before: began.get(a.id), after: shares(seen.limits.get(a.id)) }])) }, null, 2));
    say(`\n${report}\n\nThis report: ${dir}/report.txt`);
    return faults.length || cases.some((c) => c.passed !== 'yes') ? 1 : 0;
  } finally {
    process.off('SIGINT', interrupted);
    stopUser();
    await app.close();
    limited.close();
  }
}

// The four accounts, once their CLIs have told of models and limits. Any other that the app found leaves its list.
async function usable(link: WindowLink, seen: Seen, first: AppState, slots: Record<Slot, Listed>, rootOf: (a: Listed) => string): Promise<Record<Slot, Account>> {
  let all = first.accounts;
  link.on((e) => {
    if (e.type === 'account') all = all.map((a) => (a.id === e.account.id ? e.account : a));
  });
  const real = (dir: string) => (fs.existsSync(dir) ? fs.realpathSync(dir) : dir);
  const mine = (slot: Slot) => all.find((a) => a.provider === slots[slot].provider && real(rootOf(a as Listed)) === real(rootOf(slots[slot])));
  const keys = Object.keys(slots) as Slot[];
  const ids = new Set(keys.map((k) => mine(k)?.id));
  for (const a of all) if (!ids.has(a.id)) await link.send({ type: 'remove_account', accountId: a.id });
  const lacks = (k: Slot): string | null => {
    const a = mine(k);
    if (!a) return 'the app does not know it';
    if (a.installed === false) return 'its CLI is not installed';
    if (a.signedIn === false) return 'it is not signed in';
    if (k === 'limited') return a.signedIn === null ? 'its CLI did not answer' : null;
    if (!a.models.length) return 'its CLI did not say which models it has';
    const l = seen.limits.get(a.id);
    return l?.fiveHour || l?.weekly ? null : 'its limits are not known, so the brake could not hold it';
  };
  for (let i = 0; i < 300 && keys.some(lacks); i++) await nap(200);
  const bad = keys.filter(lacks);
  if (bad.length) throw new Error(`It cannot start:\n${bad.map((k) => `  ${slots[k].name}: ${lacks(k)}`).join('\n')}`);
  return Object.fromEntries(keys.map((k) => [k, mine(k)!])) as Record<Slot, Account>;
}

function cheapest(account: Account, name: RegExp): { id: string; effort: 'low' | null } {
  const model = account.models.find((m) => name.test(m.id) || name.test(m.label));
  if (!model) throw new Error(`${account.name} has no model called ${name.source}: ${account.models.map((m) => m.id).join(', ')}`);
  return { id: model.id, effort: model.efforts.includes('low') ? 'low' : null };
}

// Nothing works any more, and what a command brought back has its place.
async function settled(seen: Seen): Promise<void> {
  const busy = () => [...seen.chats.values()].some((c) => !c.found && ['working', 'starting', 'waiting_for_chat'].includes(c.state)) || [...seen.messages.values()].some((m) => m.kind === 'ask' && m.status === 'delivered');
  for (let i = 0; i < 100 && busy(); i++) await nap(200);
  await nap(2_000);
}

// The sessions of this run: Claude's by the folders it worked in; agy's by what the window and the commands' output name.
function readSessions(roots: string[], repos: string[], chats: Chat[], seen: Seen): FileSession[] {
  const folders = [...new Set([...repos, ...chats.map((c) => c.cwd)])];
  const claude = roots.filter((r) => !r.endsWith('antigravity-cli'));
  const sessions = claude.flatMap((r) => claudeSessions(r, folders, claude));
  const ids = [...chats.flatMap((c) => (seen.sessions.get(c.id) ?? []).map((s) => s.sessionId)), ...startedIds(sessions)];
  return [...sessions, ...roots.filter((r) => r.endsWith('antigravity-cli')).flatMap((r) => geminiSessions(r, ids))];
}

export { messageOf };
