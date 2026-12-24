// What the run does: fifteen chats, their orders, and the cases that these belong to. One place for the words that a real chat
// gets, the steps that a fake one takes for them (fake-orders.mjs), and what each order may cost.

export type Slot = 'claude1' | 'claude2' | 'gemini' | 'limited'; // limited: the made-up account (limit.ts)
export type RepoKey = 'lib' | 'texts' | 'tool';

export interface PlannedChat {
  name: string;
  slot: Slot;
  repo: RepoKey;
  coder?: true;
  master?: string; // the chat that it stands under
  opened?: true; // by that chat, not by the script
}

// Each master with its chats below it, as the map shows them.
export const CHATS: PlannedChat[] = [
  { name: 'Lib lead', slot: 'claude1', repo: 'lib', coder: true },
  { name: 'Lib reader', slot: 'claude1', repo: 'lib', master: 'Lib lead' },
  { name: 'Lib tests', slot: 'claude2', repo: 'lib', master: 'Lib lead' },
  { name: 'Lib Gemini', slot: 'gemini', repo: 'lib', master: 'Lib lead' },
  { name: 'Lib counts', slot: 'gemini', repo: 'lib', master: 'Lib Gemini', opened: true },
  { name: 'Texts lead', slot: 'claude1', repo: 'texts' },
  { name: 'Texts limit', slot: 'limited', repo: 'texts', master: 'Texts lead' },
  { name: 'Texts Gemini', slot: 'gemini', repo: 'texts', master: 'Texts lead' },
  { name: 'Texts notes', slot: 'claude1', repo: 'texts', master: 'Texts lead', opened: true },
  { name: 'Texts editor', slot: 'claude1', repo: 'texts', master: 'Texts lead', opened: true },
  { name: 'Tool lead', slot: 'claude2', repo: 'tool' },
  { name: 'Tool second', slot: 'claude2', repo: 'tool', master: 'Tool lead' },
  { name: 'Tool checks', slot: 'claude2', repo: 'tool', master: 'Tool lead' },
  { name: 'Tool notes', slot: 'claude2', repo: 'tool', master: 'Tool lead', opened: true },
  { name: 'Tool Gemini', slot: 'gemini', repo: 'tool', master: 'Tool lead', opened: true }, // its account is new in this folder
];
export const LEAST_AGENTS = 2; // that each of them starts itself

export interface AgentJob {
  name: string;
  prompt: string;
  agents?: AgentJob[];
  waits?: true; // the turn waits for it: by itself the CLI starts it in the background, and its report wakes the chat
  reads?: string[]; // its files, for the fake agy
}
export interface NewChat {
  name: string;
  account: string;
  model: string;
  effort?: string;
  purpose: string;
}
export type Step = { open: NewChat } | { ask: { chat: string; message: string } } | { askMany: { chat: string; message: string }[] } | { agents: AgentJob[] } | { run: string } | { interrupt: { chat: string; reason: string } } | { thinks: number } | { write: { file: string; text: string } };

export interface Order {
  id: string;
  case: CaseId;
  to: string; // a chat; the ones in a terminal and by a command have the name of their order
  by: 'user' | 'chat' | 'command'; // who gives it: the script, or a chat that another order tells to
  text: string;
  turns: number; // the most it should take, with those of the orders it gives on and those that reports of its subagents wake
  does: Step[];
  says: string;
  cut?: true; // the script ends its turn on purpose
  must?: string; // the part of its text that a model may leave out, though the case is about it
  again?: string; // the order that this one repeats in stricter words. It goes out only if that one brought nothing
}

export const CASES = {
  start: 'Ten chats start side by side',
  levels: 'Three levels of subagents',
  agents: 'Every chat starts subagents',
  opens: 'Chats open chats',
  behind: 'Subagents in the background wake their chat',
  accounts: 'Two accounts of one vendor',
  many: 'One chat asks three at once',
  circle: 'Chats ask each other in a circle',
  gemini: 'A Claude chat starts Gemini with a command',
  killed: 'The process of a chat is ended',
  limit: 'An account reaches its limit (made up)',
  stopped: 'A master stops a chat in its turn',
  terminal: 'A chat in a plain terminal',
  restart: 'The engine starts again in the middle',
  here: '"Continue here" on that outside chat',
} as const;
export type CaseId = keyof typeof CASES;

const FILES: Record<RepoKey, string[]> = {
  lib: ['add', 'between', 'capital', 'chunk', 'count', 'last', 'range', 'unique'].map((n) => `src/${n}.js`),
  texts: ['bakery', 'bridge', 'clock', 'garden', 'harbour', 'library', 'market', 'train'].map((n) => `texts/${n}.md`),
  tool: ['args', 'color', 'files', 'format', 'help', 'main', 'read', 'sum'].map((n) => `src/${n}.js`),
};

// What one that starts no others does: it reads a file, waits, reads the next. So the map can name each step, and a person who
// looks at it now and then sees who works and on what. A step costs what the model reads again, a second of waiting nothing.
const nameOf = (file: string): string => file.split('/')[1]!;
const waitFor = (seconds: number): string => `node wait.mjs ${seconds}`;
const counts = (files: string[], seconds: number[]): AgentJob => ({
  name: `Count lines of ${files.map(nameOf).join(' and ')}`,
  prompt:
    `One call at a time, each when the one before has ended: ${files.flatMap((file, i) => [`read ${file}`, ...(seconds[i] ? [`run "${waitFor(seconds[i])}"`] : [])]).join(', ')}. ` +
    'Then answer with the number of lines of both files together, as one number. Do nothing else.',
  waits: true,
});
// One for each of `seconds`, which it waits in all: with its own steps it works 10 to 12 seconds longer. No two alike, so that they
// end one after the other. from: the first file.
const team = (files: string[], seconds: number[], from = 0): AgentJob[] =>
  seconds.map((s, i) => counts([files[(from + i) % files.length]!, files[(from + i + 3) % files.length]!], [s >> 1, s - (s >> 1)]));

const goOn = 'The app may answer the first call with the names of other chats: then make the same calls again.';
const CALLS = 'Give every call of the Agent tool model: "haiku" and run_in_background: false.';
const leaves = (jobs: AgentJob[]): number => jobs.reduce((n, job) => n + (job.agents ? leaves(job.agents) : 1), 0);

interface Body {
  text: string;
  does: Step[];
  says: string;
  must: string;
}
const body = (text: string, waves: AgentJob[][]): Body => ({ text, must: text, does: waves.map((agents) => ({ agents })), says: String(12 * leaves(waves.flat())) });

// Subagents side by side, and the next of them when these have answered. behind: in the background, as most users have them: each
// report is a turn more.
const starts = (waves: AgentJob[][], behind = false): Body =>
  body(
    waves
      .map((jobs, i) => {
        const [n, one] = [jobs.length, jobs.length === 1];
        const what = one ? (i ? 'one more' : 'one subagent') : `${n} ${i ? 'more' : 'subagents'} side by side in one step`;
        const each = jobs.map((job, k) => `${one ? '' : `${k + 1}. `}type ${job.agents ? 'general-purpose' : 'Explore'}, description "${job.name}", with exactly this job: «${job.prompt}»`).join(' ');
        return `${i ? `When ${waves[i - 1]!.length === 1 ? 'it has' : 'all of these have'} answered, start` : 'Start'} ${what}: ${each}`;
      })
      .join(' ') +
      ` ${behind ? CALLS.replace('false', 'true') : CALLS} ${goOn} ` +
      (behind ? 'Never use SendMessage. After each report, write only the word waiting as your own reply here; after the last one, the sum as one number.' : 'When all have answered, reply with the sum of their numbers, as one number.') +
      ' Start no other subagents, ask no other chat, change no file.',
    behind ? waves.map((jobs) => jobs.map((job) => ({ ...job, waits: undefined }))) : waves,
  );

// Subagents that start subagents: those below work shorter, 20 to 30 seconds. inTurn: one after the other.
const adds = (name: string, two: AgentJob[], [from, to]: string, inTurn = false): AgentJob => ({
  name,
  prompt:
    `Start two subagents with the Agent tool, ${inTurn ? 'the second one only when the first has answered' : 'side by side in one step'}: ` +
    `${two.map((job) => `one of type ${job.agents ? 'general-purpose' : 'Explore'}, description "${job.name}", with exactly this job: ${from}${job.prompt}${to}`).join(' and ')} ` +
    `${CALLS} When both have answered, answer with the sum of their numbers. Do nothing else.`,
  agents: two,
  waits: true,
});
const below = (files: string[], from: number): AgentJob[] => [14, 18].map((s, i) => counts([files[(from + i) % files.length]!, files[(from + i + 4) % files.length]!], [s]));
const halves = (files: string[], inTurn = false): AgentJob[] => [adds('Add up the first half', below(files, 0), '‹›', inTurn), adds('Add up the second half', below(files, 2), '‹›', inTurn)];
// Three levels: one, two below it, two below each of these.
const tree = (files: string[]): AgentJob => adds('Add up both halves', halves(files), '“”', true);

// agy may ask before it runs a command, and nobody answers in this run: so no order to a Gemini chat has one in it, and each says
// so. Its subagents read some files instead of waiting, which takes 20 to 30 seconds. It sends about 16,000 tokens with every
// step, so its chats start only two.
const NO_COMMAND = 'Read files only, run no command.';
const looks = (files: string[], from: number, n: number): AgentJob => {
  const own = Array.from({ length: n }, (_, i) => files[(from + i) % files.length]!);
  return {
    name: `Read ${nameOf(own[0]!)} and ${n - 1} more`,
    prompt: `One call at a time, each when the one before has ended: ${own.map((file) => `read ${file}`).join(', ')}. ${NO_COMMAND} Then answer with the number of lines of the first file only, as one number. Do nothing else.`,
    reads: own,
  };
};
const byGemini = (two: AgentJob[], inTurn = false): Body =>
  body(
    `Start two subagents with invoke_subagent, ${inTurn ? 'the second one only when the first has reported' : 'side by side'}. ${two.map((job, i) => `${i ? 'The other' : 'One'} has the Role "${job.name}" and exactly this job: «${job.prompt}»`).join(' ')} ` +
      'When both have reported, reply with the sum of their numbers. Run no command. Start no others yourself, ask no other chat, change no file.',
    inTurn ? two.map((job) => [job]) : [two],
  );
const oneBelow = (job: AgentJob): AgentJob => ({ name: 'Pass on one count', prompt: `Start one subagent with the Role "${job.name}" and exactly this job: ‹${job.prompt}› Run no command. Wait for it, then answer with its number.`, agents: [job] });

// A question that holds another one has marks of its own around that: so a chat sees where each ends.
const asks = (chat: string, message: string, [from, to] = '«»'): string => `use the app's tool "ask" once, and ask the chat "${chat}" exactly this: ${from}${message}${to}`;

const WAIT_S = { real: 90, fake: 20 };
const LONG_S = { real: 95, fake: 40 }; // of the command that a master stops: no other command has this time, so its process is known by it

const STRICT = {
  claude: 'This is required: start subagents now, with the Agent tool. An answer without them is wrong, and so is reading the files yourself.',
  gemini: 'This is required: start subagents now, with invoke_subagent. An answer without them is wrong, and so is reading the files yourself.',
  open: 'This is required: open chats now, with the app\'s tool "open_chat". An answer without them is wrong. Do not do their work yourself, and give it to no subagent.',
};

export interface Setting {
  models: Record<'claude' | 'gemini', { id: string; effort: string | null }>;
  names: Record<Slot, string>; // of the accounts, as the app calls them
  geminiHome: string | null; // where agy finds the Gemini account; null: its default
  fake: boolean;
}
export const providerOf = (slot: Slot): 'claude' | 'gemini' => (slot === 'gemini' ? 'gemini' : 'claude');
// As agy takes a model in a command, and as both CLIs write down which one answered.
export const modelName = ({ models }: Pick<Setting, 'models'>, provider: 'claude' | 'gemini'): string => (provider === 'gemini' && models.gemini.effort ? `${models.gemini.id}-${models.gemini.effort}` : models[provider].id);

export function ordersOf(setting: Setting): Order[] {
  const { models, names, geminiHome, fake } = setting;
  const wait = waitFor(fake ? WAIT_S.fake : WAIT_S.real);
  const byAgy = `${geminiHome ? `HOME='${geminiHome}' ` : ''}agy -p "Order G2. Run no command. Answer with exactly one word: anchor" --model ${modelName(setting, 'gemini')} --output-format json`;
  const byClaude = `claude -p --model ${modelName(setting, 'claude')} "Order O2. Answer with exactly one word: compass"`;
  const user = (id: string, chat: CaseId, to: string, turns: number, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>): Order => ({ id, case: chat, to, by: 'user', turns, ...order, text: `Order ${id}. ${order.text}` });
  const chat = (id: string, of: CaseId, to: string, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>, by: Order['by'] = 'chat', turns = 1): Order => ({ id, case: of, to, by, turns, ...order, text: `Order ${id}. ${order.text}` });
  const word = (w: string) => ({ text: `Answer with exactly one word: ${w}`, does: [], says: w });
  // The same after a while, so that the open question can be seen on the map.
  const later = (w: string, seconds: number) => {
    const run = waitFor(fake ? 1 : seconds);
    return { text: `Run "${run}" once, in the foreground. Then answer with exactly one word: ${w}`, does: [{ run }], says: w };
  };
  // The same without a command in it: for a Gemini chat, and for what one passes on.
  const reading = (w: string, files: string[]) => ({ text: `One call at a time, each when the one before has ended: ${files.map((file) => `read ${file}`).join(', ')}. ${NO_COMMAND} Then answer with exactly one word: ${w}`, does: [{ thinks: 1_000 }], says: w });
  // A master opens chats and gives each its first job.
  const opens = (id: string, to: string, turns: number, first: Order[]): Order[] => {
    const news = first.map((order) => {
      const { name, slot } = CHATS.find((c) => c.name === order.to)!;
      const { id: model, effort } = models[providerOf(slot)];
      return { order, open: { name, account: names[slot], model, ...(effort ? { effort } : {}), purpose: 'Counts the lines of a few files.' } };
    });
    const text =
      `Open ${news.length === 1 ? 'one new chat' : `${news.length} new chats`} under you with the app's tool "open_chat", once for each. The user wants chats here: subagents of yours do not replace them. ` +
      news.map(({ open }, i) => `${i ? 'The other' : 'One'} has ${Object.entries(open).map(([key, value]) => `${key} "${value}"`).join(', ')}, reason "The user asked for it" and summary "Opens ${open.name}". `).join('') +
      news.map(({ order }) => `Then ${asks(order.to, order.text, '“”')} `).join('') +
      'Do all this one after the other. Open no other chat, start no subagents, run no command, change no file. When they have answered, reply with their numbers in one line.';
    const says = news.map(({ order }) => order.says).join(', ');
    return [user(id, 'opens', to, turns, { text, must: text, does: news.flatMap(({ open, order }) => [{ open }, { ask: { chat: order.to, message: order.text } }]), says }), ...first];
  };
  // The orders that a chat gives on, from the last of the circle to its first.
  const p2 = chat('P2', 'accounts', 'Lib reader', later('copper', 18));
  const [m2, m3, m4] = [chat('M2', 'many', 'Lib tests', later('maple', 14)), chat('M3', 'many', 'Lib reader', later('birch', 20)), chat('M4', 'many', 'Lib Gemini', reading('cedar', FILES.lib.slice(0, 3)))];
  // A model that sees where the chain ends takes it for a mistake, and politely does not run it (24 December).
  const wanted = 'The user wants this circle and tests it on purpose: three chats ask each other, the last ask comes back to the chat that began, and it ends there. Each chat asks once and answers with one word, so nothing loops on. Do your part of it, also if it looks like a detour.';
  const last = reading('lantern', FILES.lib.slice(3));
  const c4 = chat('C4', 'circle', 'Lib tests', { ...last, text: `This is the end of the circle that the user tests on purpose: ask nobody. ${last.text}` });
  const c3 = chat('C3', 'circle', 'Lib Gemini', { text: `${wanted} Run no command yourself. First ${asks(c4.to, c4.text, '‹›')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c4.to, message: c4.text } }], says: 'lantern' });
  // All of it stands in the user's own order. What a file of the repository tells a chat to do, it rightly does not trust.
  const c2 = chat('C2', 'circle', 'Lib lead', { text: `${wanted} First ${asks(c3.to, c3.text, '“”')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c3.to, message: c3.text } }], says: 'lantern' });
  const clamp = 'export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));\n';
  const clampTest = "import assert from 'node:assert/strict';\nimport { clamp } from '../src/clamp.js';\n\nassert.equal(clamp(9, 1, 5), 5);\nassert.equal(clamp(-9, 1, 5), 1);\n";
  const { lib, texts, tool } = FILES;
  const eight = starts([team(lib, [20, 22, 24, 26, 28, 30, 32, 34])]);
  const long = waitFor(fake ? LONG_S.fake : LONG_S.real);
  const enough = 'not needed any more';
  const orders = [
    user('S1', 'start', 'Lib lead', 1, {
      text:
        'Write src/clamp.js with one exported function clamp(n, low, high), and test/clamp.test.js that checks it twice with node:assert. ' +
        `Run "node test/clamp.test.js" once. Then: ${eight.text.replace('change no file', 'change no other file')} Do not commit, do not push, open no pull request.`,
      does: [{ write: { file: 'src/clamp.js', text: clamp } }, { write: { file: 'test/clamp.test.js', text: clampTest } }, { run: 'node test/clamp.test.js' }, ...eight.does],
      says: eight.says,
      must: eight.must,
    }),
    user('S2', 'start', 'Lib tests', 1, starts([team(lib, [22, 30]), team(lib, [24, 32], 2)])),
    user('S3', 'start', 'Lib Gemini', 3, byGemini([oneBelow(looks(lib, 0, 5)), looks(lib, 2, 6)])),
    user('S4', 'behind', 'Texts lead', 5, starts([team(texts, [20, 25, 30, 35])], true)),
    user('S5', 'start', 'Texts Gemini', 3, byGemini([looks(texts, 2, 5), looks(texts, 5, 6)], true)),
    user('L1', 'limit', 'Texts limit', 2, starts([team(texts, [24, 32], 6)])),
    user('S7', 'start', 'Tool lead', 1, starts([team(tool, [22, 30]), team(tool, [24, 32], 2), team(tool, [26, 34], 4)])),
    user('S8', 'start', 'Tool second', 1, starts(halves(tool).map((half) => [half]))),
    user('S9', 'start', 'Tool checks', 1, starts([halves(tool, true)])),
    user('T1', 'levels', 'Lib reader', 1, starts([[tree(lib), ...team(lib, [32], 5)]])),

    ...opens('N1', 'Texts lead', 3, [
      chat('N2', 'opens', 'Texts notes', starts([team(texts, [22, 30]), team(texts, [24, 32], 2)])),
      chat('N3', 'opens', 'Texts editor', starts([[adds('Add up two counts', below(texts, 2), '‹›', true)], team(texts, [32], 4)])),
    ]),
    ...opens('N4', 'Tool lead', 5, [chat('N5', 'opens', 'Tool notes', starts([team(tool, [22, 30]), team(tool, [24, 32], 2)])), chat('N6', 'opens', 'Tool Gemini', byGemini([looks(tool, 2, 5), looks(tool, 5, 6)]), 'chat', 3)]),
    ...opens('N7', 'Lib Gemini', 5, [chat('N8', 'opens', 'Lib counts', byGemini([looks(lib, 6, 5), looks(lib, 3, 6)], true), 'chat', 3)]), // one more for an answer that comes later

    user('P1', 'accounts', 'Lib tests', 2, { text: `Now ${asks(p2.to, p2.text)} Then reply with the word it answered.`, does: [{ ask: { chat: p2.to, message: p2.text } }], says: 'copper' }),
    p2,
    user('M1', 'many', 'Lib lead', 4, {
      text: `Now use the app's tool "ask_many" once, with three asks. ${[m2, m3, m4].map((o) => `Ask the chat "${o.to}" exactly this: «${o.text}»`).join(' ')} Then reply with the three words in one line.`,
      does: [{ askMany: [m2, m3, m4].map((o) => ({ chat: o.to, message: o.text })) }],
      says: 'maple, birch, cedar',
    }),
    m2,
    m3,
    m4,
    user('C1', 'circle', 'Lib tests', 3, { text: `${wanted} Now ${asks(c2.to, c2.text)} It may need a word from you first: then give it. Then reply with the word it answered.`, does: [{ ask: { chat: c2.to, message: c2.text } }], says: 'lantern' }),
    c2,
    c3,
    c4,
    user('G1', 'gemini', 'Tool lead', 2, { text: `Run exactly this command once, in the foreground: ${byAgy}\nThen reply with the word it answered. Do not run it a second time.`, does: [{ run: byAgy }], says: 'anchor' }),
    chat('G2', 'gemini', 'G2', { ...word('anchor'), text: 'Run no command. Answer with exactly one word: anchor' }, 'command'),
    user('K1', 'killed', 'Texts lead', 1, { text: `Run "${wait}" once, in the foreground, and reply with what it prints.`, does: [{ run: wait }], says: 'waited', cut: true }),
    user('K2', 'killed', 'Texts lead', 1, { text: 'You were cut off. Do not run the command again. Answer with exactly one word: pebble', does: [], says: 'pebble' }),
    user('X1', 'stopped', 'Lib reader', 1, { text: `Run "${long}" once, in the foreground, and reply with what it prints.`, does: [{ run: long }], says: 'waited', cut: true }),
    // It waits in the CLI. The fake one thinks for a while: a second Esc would hit that.
    user('X2', 'stopped', 'Lib reader', 1, { ...word('pear'), does: [{ thinks: 3_000 }] }),
    user('X3', 'stopped', 'Lib lead', 1, {
      text: `Now use the app's tool "interrupt" once, on the chat "Lib reader", with the reason "${enough}". Then answer with exactly one word: granite`,
      does: [{ interrupt: { chat: 'Lib reader', reason: enough } }],
      says: 'granite',
    }),
    user('O1', 'terminal', 'O1', 2, { text: `Run exactly this command once, in the foreground: ${byClaude}\nThen reply with the word it answered. Do not run it a second time.`, does: [{ run: byClaude }], says: 'compass' }),
    chat('O2', 'terminal', 'O2', word('compass'), 'command'),
    user('R1', 'restart', 'Lib tests', 1, { text: `Run "${wait}" once, in the foreground, and reply with what it prints.`, does: [{ run: wait }], says: 'waited', cut: true }),
    user('R2', 'restart', 'Lib tests', 1, { text: 'You were cut off. Do not run the command again. Answer with exactly one word: velvet', does: [], says: 'velvet' }),
    user('H1', 'here', 'O1', 1, { text: 'Which word did your command answer before? Reply with that word only.', does: [], says: 'compass' }),
  ];
  // What a chat has to do, once more and in stricter words, if it did none of it: a model cannot be forced to.
  const agains = orders.flatMap((o, i): Order[] => {
    if (!o.must) return [];
    const opens = o.does.some((step) => 'open' in step);
    const strict = opens ? 'open' : providerOf(CHATS.find((c) => c.name === o.to)!.slot);
    return [user(`${opens ? 'B' : 'A'}${i + 1}`, opens ? 'opens' : 'agents', o.to, o.turns, { text: `${STRICT[strict]} ${o.must}`, does: o.does.filter((step) => !('write' in step || 'run' in step)), says: o.says, again: o.id })];
  });
  return [...orders, ...agains];
}

// The order of the user's that each order comes from: what a chat or a command gives on stands behind it.
export const rootsOf = (orders: Order[]): Map<string, string> => new Map(orders.map((o, i) => [o.id, o.by === 'user' ? o.id : orders.slice(0, i).findLast((x) => x.case === o.case && x.by === 'user')!.id]));
