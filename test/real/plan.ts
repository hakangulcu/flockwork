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
  { name: 'Texts editor', slot: 'claude2', repo: 'texts', master: 'Texts lead', opened: true }, // its account is new in this folder
  { name: 'Tool lead', slot: 'claude2', repo: 'tool' },
  { name: 'Tool second', slot: 'claude2', repo: 'tool', master: 'Tool lead' },
  { name: 'Tool checks', slot: 'claude1', repo: 'tool', master: 'Tool lead' },
  { name: 'Tool notes', slot: 'claude2', repo: 'tool', master: 'Tool lead', opened: true },
  { name: 'Tool Gemini', slot: 'gemini', repo: 'tool', master: 'Tool lead', opened: true }, // and this one's here
];
export const LEAST_AGENTS = 2; // that each of them starts itself

export interface AgentJob {
  name: string;
  prompt: string;
  agents?: AgentJob[];
  waits?: true; // the turn waits for it: by itself the CLI starts it in the background, and its report wakes the chat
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

const reads = (file: string): AgentJob => ({ name: `Lines of ${file.split('/')[1]}`, prompt: `Read the file ${file} once and answer with its number of lines, as one number. Do nothing else.`, waits: true });
const goOn = 'The app may answer the first call with the names of other chats: then make the same calls again.';

const WAITS = 'Give every call of the Agent tool run_in_background: false.';

interface Body {
  text: string;
  does: Step[];
  says: string;
  must: string;
}
const body = (text: string, agents: AgentJob[], says: string): Body => ({ text, must: text, does: [{ agents }], says });

// Subagents side by side, one for each file. behind: in the background, as most users have them: each report is a turn more.
const readers = (files: string[], behind = false): Body =>
  body(
    `Start ${files.length} subagents side by side in one step, each of type Explore with model haiku, one for each of these files: ${files.join(', ')}. ` +
      `Name each "Lines of <file name>". The whole job of each: read its file once and answer with its number of lines. ${behind ? 'Give every call of the Agent tool run_in_background: true.' : WAITS} ${goOn} ` +
      (behind ? 'Never use SendMessage. After each report, write only the word waiting as your own reply here; after the last one, the sum as one number.' : 'Wait for all of them, then reply with the sum as one number.') +
      ' Start no other subagents, ask no other chat, change no file.',
    files.map(reads).map((job) => (behind ? { ...job, waits: undefined } : job)),
    String(12 * files.length),
  );

// Subagents that start subagents: two halves of the files, and one below for each file of a half.
const half = (name: string, two: AgentJob[]): AgentJob => ({
  name,
  prompt: `Start two subagents side by side, each of type Explore with model haiku: ${two.map((x) => `one named "${x.name}" with the job "${x.prompt}"`).join(' and ')} ${WAITS} Wait for both, then answer with the sum of their numbers. Do nothing else.`,
  agents: two,
  waits: true,
});
const halves = (files: string[]): AgentJob[] => [half('First half', files.slice(0, 2).map(reads)), half('Second half', files.slice(2, 4).map(reads))];
const starts = (two: AgentJob[]) => `Start two subagents side by side in one step, with model haiku. ${two.map((h, i) => `${i ? 'The other' : 'One'} is of type ${h.agents ? 'general-purpose' : 'Explore'}, is named "${h.name}" and has exactly this job: «${h.prompt}»`).join(' ')} ${WAITS}`;
const nested = (two: AgentJob[], says: string): Body => body(`${starts(two)} ${goOn} Wait for both, then reply with the sum of their numbers. Start no others yourself, ask no other chat, change no file.`, two, says);
// Three levels: one, two below it, two below each of these; and one beside it.
const tree = (files: string[]): AgentJob => ({ name: 'All lines', prompt: `Start two subagents side by side, each of type general-purpose with model haiku. ${halves(files).map((h) => `One is named "${h.name}" and has this job: «${h.prompt}»`).join(' ')} ${WAITS} Wait for both, then answer with the sum of their numbers. Do nothing else.`, agents: halves(files), waits: true });

// agy sends about 16,000 tokens with every step, at a higher price: its chats start two, with jobs of two steps.
const byGemini = (two: AgentJob[]): Body =>
  body(
    `Start two subagents side by side with invoke_subagent. ${two.map((job, i) => `${i ? 'The other' : 'One'} has the Role "${job.name}" and exactly this job: «${job.prompt}»`).join(' ')} ` +
      'Wait for both, then reply with the sum of their numbers. Start no others yourself, ask no other chat, change no file.',
    two,
    '24',
  );
const oneBelow = (file: string): AgentJob => ({ name: 'One below', prompt: `Start one subagent with the Role "${reads(file).name}" and this job: ${reads(file).prompt} Wait for it, then answer with its number.`, agents: [reads(file)] });

// A question that holds another one has marks of its own around that: so a chat sees where each ends.
const asks = (chat: string, message: string, [from, to] = '«»'): string => `use the app's tool "ask" once, and ask the chat "${chat}" exactly this: ${from}${message}${to}`;

const WAIT_S = { real: 90, fake: 20 };
const LONG_S = { real: 95, fake: 40 }; // of the command that a master stops: no other has this time, so its process is known by it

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
  const wait = `node wait.mjs ${fake ? WAIT_S.fake : WAIT_S.real}`;
  const byAgy = `${geminiHome ? `HOME='${geminiHome}' ` : ''}agy -p "Order G2. Answer with exactly one word: anchor" --model ${modelName(setting, 'gemini')} --output-format json`;
  const byClaude = `claude -p --model ${modelName(setting, 'claude')} "Order O2. Answer with exactly one word: compass"`;
  const user = (id: string, chat: CaseId, to: string, turns: number, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>): Order => ({ id, case: chat, to, by: 'user', turns, ...order, text: `Order ${id}. ${order.text}` });
  const chat = (id: string, of: CaseId, to: string, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>, by: Order['by'] = 'chat', turns = 1): Order => ({ id, case: of, to, by, turns, ...order, text: `Order ${id}. ${order.text}` });
  const word = (w: string) => ({ text: `Answer with exactly one word: ${w}`, does: [], says: w });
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
      'Open no other chat, start no subagents, change no file. When they have answered, reply with their numbers in one line.';
    const says = news.map(({ order }) => order.says).join(', ');
    return [user(id, 'opens', to, turns, { text, must: text, does: news.flatMap(({ open, order }) => [{ open }, { ask: { chat: order.to, message: order.text } }]), says }), ...first];
  };
  // The orders that a chat gives on, from the last of the circle to its first.
  const p2 = chat('P2', 'accounts', 'Lib reader', word('copper'));
  const [m2, m3, m4] = [chat('M2', 'many', 'Lib tests', word('maple')), chat('M3', 'many', 'Lib reader', word('birch')), chat('M4', 'many', 'Lib Gemini', word('cedar'))];
  const c4 = chat('C4', 'circle', 'Lib tests', word('lantern'));
  const c3 = chat('C3', 'circle', 'Lib Gemini', { text: `First ${asks(c4.to, c4.text, '‹›')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c4.to, message: c4.text } }], says: 'lantern' });
  // All of it stands in the user's own order. What a file of the repository tells a chat to do, it rightly does not trust.
  const c2 = chat('C2', 'circle', 'Lib lead', { text: `First ${asks(c3.to, c3.text, '“”')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c3.to, message: c3.text } }], says: 'lantern' });
  const clamp = 'export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));\n';
  const clampTest = "import assert from 'node:assert/strict';\nimport { clamp } from '../src/clamp.js';\n\nassert.equal(clamp(9, 1, 5), 5);\nassert.equal(clamp(-9, 1, 5), 1);\n";
  const { lib, texts, tool } = FILES;
  const eight = readers(lib);
  const long = `node wait.mjs ${fake ? LONG_S.fake : LONG_S.real}`;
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
    user('S2', 'start', 'Lib tests', 1, readers(lib)),
    user('S3', 'start', 'Lib Gemini', 3, byGemini([oneBelow(lib[0]!), reads(lib[1]!)])),
    user('S4', 'behind', 'Texts lead', 1 + texts.length, readers(texts, true)),
    user('S5', 'start', 'Texts Gemini', 3, byGemini([reads(texts[2]!), reads(texts[3]!)])),
    user('L1', 'limit', 'Texts limit', 2, readers(texts.slice(6))),
    user('S7', 'start', 'Tool lead', 1, readers(tool)),
    user('S8', 'start', 'Tool second', 1, nested(halves(tool), '48')),
    user('S9', 'start', 'Tool checks', 1, nested(halves(tool.slice(4)), '48')),
    user('T1', 'levels', 'Lib reader', 1, nested([tree(lib), reads(lib[5]!)], '60')),

    ...opens('N1', 'Texts lead', 3, [
      chat('N2', 'opens', 'Texts notes', readers(texts.slice(0, 2))),
      chat('N3', 'opens', 'Texts editor', nested([half('Both of them', texts.slice(2, 4).map(reads)), reads(texts[4]!)], '36')),
    ]),
    ...opens('N4', 'Tool lead', 5, [chat('N5', 'opens', 'Tool notes', readers(tool.slice(0, 2))), chat('N6', 'opens', 'Tool Gemini', byGemini([reads(tool[2]!), reads(tool[3]!)]), 'chat', 3)]),
    ...opens('N7', 'Lib Gemini', 5, [chat('N8', 'opens', 'Lib counts', byGemini([reads(lib[6]!), reads(lib[7]!)]), 'chat', 3)]), // one more for an answer that comes later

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
    user('C1', 'circle', 'Lib tests', 3, { text: `Now ${asks(c2.to, c2.text)} It may need a word from you first: then give it. Then reply with the word it answered.`, does: [{ ask: { chat: c2.to, message: c2.text } }], says: 'lantern' }),
    c2,
    c3,
    c4,
    user('G1', 'gemini', 'Tool lead', 2, { text: `Run exactly this command once, in the foreground: ${byAgy}\nThen reply with the word it answered. Do not run it a second time.`, does: [{ run: byAgy }], says: 'anchor' }),
    chat('G2', 'gemini', 'G2', word('anchor'), 'command'),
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
