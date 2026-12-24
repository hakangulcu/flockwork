// The show run: real chats do developer work in invented projects, so that it can be filmed. There are two shows: the shop (plan.ts)
// and the flock (flock.ts). It costs quota, so it says first what it will do, and waits for a typed yes. docs/show-run.md has more. What it shares with the real test
// (test/real/) comes from there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createLocalAccountFolder } from '../../src/engine/accounts.js';
import { probeLocalEndpoint } from '../../src/engine/adapters/local.js';
import { inTempFolder } from '../../src/engine/repos.js';
import { DEFAULT_LOCAL_CONTEXT_WINDOW, DEFAULT_OLLAMA_CONCURRENT, DEFAULT_OLLAMA_URL } from '../../src/shared/local.js';
import type { Account } from '../../src/shared/protocol.js';
import { openWindow, Seen, TestApp, WindowLink } from '../real/app.js';
import { Brake } from '../real/brake.js';
import { answerTrust, makeFakeMac, type FakeMac } from '../real/fake.js';
import { type FileSession } from '../real/files.js';
import { makeLimitedAccount } from '../real/limit.js';
import { accountsIn, cheapest, LOOKS, readSessions, rootIn, settled, shares, terminalEnv, typedYes, usable, WORKS, type Listed } from '../real/main.js';
import { Processes } from '../real/processes.js';
import { accountTable, faultLine, leftOnDisk, localTime, modelsOf, modelTable, table } from '../real/report.js';
import { firstCommit, type Repo } from '../real/repos.js';
import { messageOf } from '../real/runner.js';
import { checkShow } from './check.js';
import { Conductor } from './conductor.js';
import { localTurns, serveOllama } from './fake.js';
import { FLOCK } from './flock.js';
import { SHOP } from './plan.js';
import { chatIn, type Names, type Show, type Slot } from './show.js';

const SHOWS: Record<string, Show> = { shop: SHOP, flock: FLOCK };
const USAGE = `npm run show-run -- [--show flock] --accounts <file> --dir <folder> [--folders <a,b,c>] [--local <model>] [--ollama <address>] [--turns 140] [--points 10]
npm run show-run -- [--show flock] --fake --dir <folder>

--show      shop: an online shop, its pages and its help pages, with 14 chats. That is the one if you say nothing.
            flock: four small apps, one of them with four tasks and more than 50 subagents at the same time
--accounts  a JSON file with two Claude accounts and one Gemini account, as for npm run real-test
--dir       a new folder for the repositories, the data of the run's own app and the report. Not a temporary one.
            One of an earlier run will do if only its limited-account and local-account are still in it.
--folders   the names of the folders in <dir>/repos, one for each project: those of an earlier run, when you trusted them there
--local     the model of the chat on this Mac (qwen3.5:4b)
--ollama    the address of Ollama (${DEFAULT_OLLAMA_URL})
--turns     the most turns in all (shop: 140, flock: 160)
--points    the most points of each account's limits, more than at the start (shop: 10, flock: 12)
--fake      with the fake CLIs of the test suite: no account, no quota
--forgets   with --fake: one chat leaves out a step, so that you see how it is reminded`;

const say = (line = '') => console.log(line);

// The invented projects, each with a history of one commit. Its commits are of nobody real.
function makeRepos(show: Show, names: Names, dir: string, folders: string[]): Record<string, Repo> {
  const author = { 'user.name': show === SHOP ? 'Shop team' : 'App team', 'user.email': 'team@example.com', 'commit.gpgsign': 'false' };
  return Object.fromEntries(
    Object.entries(show.projects).map(([key, name], i) => {
      const at = path.join(dir, folders[i]!);
      fs.cpSync(path.join(import.meta.dirname, 'repos', key), at, { recursive: true });
      for (const [file, text] of Object.entries(show.files?.(names, key) ?? {})) {
        fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
        fs.writeFileSync(path.join(at, file), text);
      }
      firstCommit(at, Object.entries(author).map(([k, v]) => `${k}=${v}`), `${name} as it is today`);
      fs.appendFileSync(path.join(at, '.git/config'), `[user]\n\tname = ${author['user.name']}\n\temail = ${author['user.email']}\n[commit]\n\tgpgsign = false\n`); // for the commits of the chats
      return [key, { name, path: at }];
    }),
  );
}

export async function main(argv: string[]): Promise<number> {
  const text = (value?: string) => ({ type: 'string' as const, ...(value ? { default: value } : {}) });
  const { values } = parseArgs({
    args: argv,
    options: { accounts: text(), dir: text(), show: text('shop'), folders: text(), local: text('qwen3.5:4b'), ollama: text(DEFAULT_OLLAMA_URL), turns: text(), points: text(), fake: { type: 'boolean', default: false }, forgets: { type: 'boolean', default: false }, help: { type: 'boolean' } },
  });
  const show = SHOWS[values.show!];
  if (!show) throw new Error(`There is no show ${values.show}: name one of ${Object.keys(SHOWS).join(', ')}.`);
  const keys = Object.keys(show.projects);
  const most = { turns: Number(values.turns ?? show.most.turns), points: Number(values.points ?? show.most.points) };
  const folders = (values.folders ?? keys.join(',')).split(',').map((f) => f.trim());
  if (values.help || !values.dir || (!values.accounts && !values.fake) || (values.forgets && !values.fake) || !(most.turns > 0) || !(most.points > 0)) {
    say(USAGE);
    return 2;
  }
  if (folders.length !== keys.length || new Set(folders).size !== keys.length || !folders.every((f) => /^[\w-]+$/.test(f))) throw new Error(`--folders needs ${keys.length} different names, for ${keys.join(', ')}.`);
  const given = path.resolve(values.dir);
  if (fs.existsSync(given) && fs.readdirSync(given).some((x) => x !== 'limited-account' && x !== 'local-account')) throw new Error(`${given} is not empty: name a new folder.`);
  fs.mkdirSync(given, { recursive: true });
  const dir = fs.realpathSync(given);
  const mac: FakeMac | null = values.fake ? makeFakeMac(dir, ['Claude Work', 'Claude Personal'], { turns: localTurns(values.local!, show.notes) }) : null;
  const home = mac?.home ?? os.homedir();
  if (inTempFolder(dir, home)) throw new Error(`${dir} is a temporary folder: the app shows no outside chats that work in one. Name a folder in your home.`);
  const listed = accountsIn(mac?.accountsFile ?? path.resolve(values.accounts!), home);

  const standIn = mac ? await serveOllama(values.local!) : null;
  const ollama = standIn?.url ?? values.ollama!;
  const there = await probeLocalEndpoint('ollama', ollama);
  if (!there.reachable) throw new Error(`Ollama does not answer at ${ollama} (${there.error}). Start it in a terminal with:\n  ollama serve`);
  if (!there.models.some((m) => m.id === values.local)) throw new Error(`Ollama has no model ${values.local}. Get it with:\n  ollama pull ${values.local}\nor name one that it has with --local: ${there.models.map((m) => m.id).join(', ') || 'it has none'}`);

  const env = terminalEnv(mac);
  const uses = (slot: Slot) => show.chats.some((c) => c.slot === slot);
  const limited = uses('limited') ? await makeLimitedAccount(path.join(dir, 'limited-account')) : null;
  const local = createLocalAccountFolder(path.join(dir, 'local-account'), home);
  const app = new TestApp(dir, env);
  const seen = new Seen();
  const link = new WindowLink(app);
  link.on((e) => seen.event(e));
  let conductor: Conductor | null = null;
  let stopUser = () => {};
  const interrupted = () => {
    if (!conductor || conductor.halted) process.exit(130); // the engine ends with this process, and its chats with it
    void conductor.halt('You stopped it');
  };
  process.on('SIGINT', interrupted);
  try {
    /* what it will do, before it does it */
    fs.mkdirSync(app.dataDir, { recursive: true });
    const slots: Record<string, Listed> = {
      ...listed,
      ...(limited ? { limited: { name: 'Claude Extra', provider: 'claude', configDir: limited.configDir } } : {}),
      local: { name: 'Qwen on this Mac', provider: 'local', configDir: local.configDir, local: { kind: 'ollama', baseUrl: ollama, defaultModel: values.local!, contextWindow: DEFAULT_LOCAL_CONTEXT_WINDOW, maxConcurrent: DEFAULT_OLLAMA_CONCURRENT } },
    };
    const looks = { ...LOOKS, local: { color: 'gray', icon: 'circle' } };
    fs.writeFileSync(path.join(app.dataDir, 'accounts.json'), JSON.stringify(Object.entries(slots).map(([slot, a]) => ({ ...a, look: looks[slot as Slot] })), null, 2));
    await app.start();
    const rootOf = (a: Pick<Listed, 'provider' | 'configDir'>) => rootIn(a, home);
    const accounts = (await usable(link, seen, await link.connect(), slots, rootOf)) as Record<Exclude<Slot, 'limited'>, Account> & { limited?: Account };
    const models = { claude: cheapest(accounts.claude1, /haiku/i), gemini: cheapest(accounts.gemini, /helium/i), local: { id: values.local!, effort: null } };
    const names: Names = { accounts: Object.fromEntries(Object.entries(accounts).map(([slot, a]) => [slot, a.name])), models };
    if (mac) fs.writeFileSync(mac.ordersFile, JSON.stringify(show.fakes(names, values.forgets!)));
    const real = [accounts.claude1, accounts.claude2, accounts.gemini];
    const inApp = show.chats.filter((c) => !c.terminal);
    const outside = show.chats.length > inApp.length;
    const of = (a: Account) => show.chats.filter((c) => accounts[c.slot]?.id === a.id).length;
    say(`${mac ? 'THE SHOW RUN, WITH FAKE CLIS: no account and no quota' : 'THE SHOW RUN: this uses the limits of your accounts'}

Chats      ${inApp.length}${outside ? ', and one in a terminal,' : ''} in ${keys.length} invented projects without a remote: ${dir}/repos
           Of the ${inApp.length}, chats open ${show.chats.filter((c) => c.opened).length} themselves: one that is not planned, or on another model, is stopped at once
Models     ${models.claude.id} and ${models.gemini.id}, effort ${models.claude.effort ?? '-'} and ${models.gemini.effort ?? '-'}, and ${models.local.id} on this Mac
Accounts   ${real.map((a) => `${a.name}: ${of(a)} chats, limits used now: ${shares(seen.limits.get(a.id))}`).join('\n           ')}
           ${accounts.limited ? `${accounts.limited.name}: 1 chat; it is made up, always at its limit, and talks to this script only.
           Its chat goes on under ${accounts.claude2.name}: the limit is made up, the move is real
           ` : ''}${accounts.local.name}: 1 chat, at ${ollama}
Turns      about ${Object.values(show.ordersOf(names)).reduce((n, o) => n + o.turns, 1)}; ${most.turns} at the most. A chat that leaves out a step is reminded of it, once
Brake      at ${most.turns} turns, or when an account has used ${most.points} points more of a limit than now, by whatever: all chats stop
${show.cost}
Time       ${mac ? show.time.fake : show.time.real}
Scenes     ${Object.values(show.scenes).join('\n           ')}

You        The script answers the question of "${show.question.chat}" for you, and merges ${show.merged.length} tasks when their tests pass.
           If the app asks whether you trust a project, you press Trust in the window of the run's own app, at
           ${app.url}. The script never does. Look there before you film: the first questions come at the beginning.
${outside ? `Also       For the chat in the terminal, the run's app looks for open chats on this Mac. It shows and keeps only those that
           work in a folder below ${dir}: none of yours.
` : ''}Your app   This run does not write to a running Flockwork. But that one looks for open chats by itself: it shows the Claude chats
           of this run and their folders too, and keeps them in its data. If you do not want that, switch
           "Show the chats that are open on this Mac" off in it for the time, or quit it, before you type yes.
Leaves     The CLIs keep the chats of the run in their folders, as always. The report lists them, with the command to remove them.
`);
    if (!(await typedYes(interrupted))) {
      say(`\nNot started. ${dir} can be removed.`);
      return 1;
    }
    say();

    /* the run */
    const repos = makeRepos(show, names, path.join(dir, 'repos'), folders);
    const own = (cwd: string) => cwd.startsWith(app.worktrees + path.sep) || Object.values(repos).some((r) => cwd === r.path);
    const roots = [...new Set(Object.values(accounts).map((a) => rootOf(a as Listed)))];
    const read = () => readSessions(roots, Object.values(repos).map((r) => r.path), [...seen.chats.values()].filter((c) => own(c.cwd)), seen);
    const nameOf = (s: FileSession) => [...seen.sessions].flatMap(([id, had]) => (had.some((h) => h.sessionId === s.sessionId) ? (seen.chats.get(id)?.name ?? []) : []))[0] ?? null;
    const brake = new Brake(
      most,
      {
        turns: turnsOf(show, read, nameOf),
        ended: () => [...seen.turns.values()].reduce((a, b) => a + b, 0),
        limits: (id) => seen.limits.get(id),
        works: (id) => [...seen.chats.values()].some((c) => c.accountId === id && own(c.cwd) && WORKS.includes(c.state)),
      },
      new Map(real.map((a) => [a.id, a.name])),
    );
    const processes = new Processes(() => [app.engine?.pid, ...(conductor?.terminalPids ?? [])]);
    const began = new Map(real.map((a) => [a.id, shares(seen.limits.get(a.id))]));
    conductor = new Conductor({ show, dir, app, link, seen, brake, processes, accounts, models, repos, env, afterRestart: async () => void (mac && (stopUser = await answerTrust(app))), say });
    if (mac) stopUser = await answerTrust(app); // until the engine starts again
    app.onLost = () => void conductor?.lost(`${app.dataDir}/logs/real-test.log`);
    await conductor.run();
    await settled(seen);

    /* the check: does the window say what the files of the CLIs and git say? */
    if (!app.ready) await app.startEngine();
    const window = await openWindow(app, (c) => own(c.cwd));
    for (const c of window.state.removedChats) if (own(c.cwd)) window.transcripts.set(c.id, seen.rows.get(c.id) ?? []);
    const sessions = read();
    const checked = checkShow(show, { sessions, accounts: new Map(Object.values(accounts).map((a) => [rootOf(a as Listed), a])), stopped: conductor.haltedAt, cut: new Set() }, seen, window, conductor, !!mac);

    /* the end of all that it started */
    stopUser();
    link.close();
    processes.look();
    await app.close();
    const ends = await processes.end(5_000);
    ends.left.push(...Processes.inFolder(dir).filter((p) => !ends.left.includes(p)));
    const forced = [...conductor.forced, ...ends.forced].filter((p) => !ends.left.includes(p));

    /* the report */
    const facts = conductor;
    const scenes = Object.keys(show.scenes).map((id) => ({ id, why: show.lacks(id, facts) }));
    const planned = (s: FileSession) => (s.provider === 'gemini' ? `${models.gemini.id}${models.gemini.effort ? `-${models.gemini.effort}` : ''}` : s.root === rootOf(slots.local!) ? models.local.id : models.claude.id);
    const answered = sessions.filter((s) => s.spent.length).map((s) => modelsOf(s, nameOf(s) ?? `session ${s.sessionId}`, planned(s)));
    const steps = show.steps.filter((s) => conductor!.reminded.has(s.id) || !s.happened(facts)).map((s) => `"${s.chat}" ${s.what}: ${conductor!.reminded.has(s.id) ? 'left out, and reminded once' : 'left out'}; ${s.happened(facts) ? 'then it did' : 'IT DID NOT HAPPEN'}`);
    const ended = [
      ...[...conductor.refused].map(([id, why]) => `Not planned: "${seen.chats.get(id)?.name}", as ${why}`),
      ...conductor.notStopped.map((c) => `The app did not stop ${c}`),
      ...forced.map((p) => `Only a signal ended ${p}`),
      ...ends.left.map((p) => `STILL RUNNING, end it yourself: ${p}`),
    ];
    const left = leftOnDisk({ sessions }).filter((f) => fs.existsSync(f) && !f.startsWith(dir + path.sep));
    const limitsOf = (a: Account) => (began.has(a.id) ? `${began.get(a.id)} -> ${shares(seen.limits.get(a.id))}` : a.provider === 'local' ? 'has none' : 'made up');
    const report = [
      `Show run${mac ? ' with fake CLIs' : ''}, ${localTime(conductor.scenes.startedAt)} (local time)${conductor.halted ? `\nIT WAS STOPPED. ${conductor.halted}` : ''}`,
      table([['Scene', 'Seen', ''], ...scenes.map(({ id, why }) => [show.scenes[id]!, why.length ? 'NO' : 'yes', why.join('; ')])]),
      steps.length ? `Steps that a chat left out:\n${steps.join('\n')}` : 'No chat left out a step.',
      ...[...conductor.notMerged].map(([key, why]) => `Not merged: ${key}, as ${why}.`),
      checked.faults.length ? `The app and the files DO NOT AGREE in ${checked.faults.length} things:\n${checked.faults.map(faultLine).join('\n')}` : `The app showed what the files of the CLIs and git say.`,
      `Compared: ${checked.compared}`,
      ...(conductor.notes.length ? [conductor.notes.join('\n')] : []),
      accountTable(Object.values(accounts).map((a) => ({ name: a.name, sessions: sessions.filter((s) => s.root === rootOf(a as Listed)), limits: limitsOf(a) }))),
      modelTable(answered),
      ...(ended.length ? [ended.join('\n')] : []),
      `Left on this Mac. To remove it:\n${[...left, dir].map((f) => `rm -rf '${f}'`).join('\n')}`,
    ].join('\n\n');
    fs.writeFileSync(path.join(dir, 'report.txt'), `${report}\n`);
    fs.writeFileSync(path.join(dir, 'scenes.json'), `${JSON.stringify({ startedAt: conductor.scenes.startedAt, events: conductor.scenes.events }, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, 'check.json'), `${JSON.stringify(checked, null, 2)}\n`);
    say(`\n${report}\n\nThis report: ${dir}/report.txt\nThe scenes, with their times: ${dir}/scenes.json\nThe check: ${dir}/check.json`);
    return conductor.halted || checked.faults.length || ended.length || answered.some((m) => m.other) || scenes.some((s) => s.why.length) ? 1 : 0;
  } finally {
    process.off('SIGINT', interrupted);
    stopUser();
    await app.close();
    limited?.close();
    standIn?.close();
  }
}

// How many turns the chats of each order of the user's have begun, from the CLIs' files. They are read once a second at the most.
function turnsOf(show: Show, read: () => FileSession[], nameOf: (s: FileSession) => string | null): () => ReadonlyMap<string | null, number> {
  let last = { at: -Infinity, turns: new Map<string | null, number>() };
  const top = (name: string): string => {
    const under = chatIn(show, name)?.under;
    return under ? top(under) : name;
  };
  return () => {
    if (performance.now() - last.at < 1_000) return last.turns;
    const turns = new Map<string | null, number>();
    for (const s of read()) {
      const name = nameOf(s);
      const by = name && top(name);
      turns.set(by, (turns.get(by) ?? 0) + s.prompts.length + s.wakes.length);
    }
    last = { at: performance.now(), turns };
    return turns;
  };
}

export { messageOf };
