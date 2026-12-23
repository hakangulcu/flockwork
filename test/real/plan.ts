// What the run does: ten chats, their orders, and the cases that these belong to. One place for the words that a real chat
// gets, the steps that a fake one takes for them (fake-orders.mjs), and what each order may cost.

export type Slot = 'claude1' | 'claude2' | 'gemini' | 'limited'; // limited: the made-up account (limit.ts)
export type RepoKey = 'lib' | 'texts' | 'tool';

export interface PlannedChat {
  name: string;
  slot: Slot;
  repo: RepoKey;
  coder?: true;
  master?: string; // the chat that it stands under: one of the first of its account and folder
}

// The first chat of each account in each folder comes first: it is the one that asks whether the folder is trusted.
export const CHATS: PlannedChat[] = [
  { name: 'Lib lead', slot: 'claude1', repo: 'lib', coder: true },
  { name: 'Lib tests', slot: 'claude2', repo: 'lib' },
  { name: 'Lib Gemini', slot: 'gemini', repo: 'lib' },
  { name: 'Texts lead', slot: 'claude1', repo: 'texts' },
  { name: 'Texts Gemini', slot: 'gemini', repo: 'texts' },
  { name: 'Texts limit', slot: 'limited', repo: 'texts' },
  { name: 'Tool lead', slot: 'claude2', repo: 'tool' },
  { name: 'Tool Gemini', slot: 'gemini', repo: 'tool' },
  { name: 'Lib reader', slot: 'claude1', repo: 'lib', master: 'Lib lead' },
  { name: 'Tool second', slot: 'claude2', repo: 'tool' },
];

export interface AgentJob {
  name: string;
  prompt: string;
  agents?: AgentJob[];
  waits?: true; // the turn waits for it: by itself the CLI starts it in the background, and its report wakes the chat
}
export type Step = { ask: { chat: string; message: string } } | { askMany: { chat: string; message: string }[] } | { agents: AgentJob[] } | { run: string } | { interrupt: { chat: string; reason: string } } | { thinks: number } | { write: { file: string; text: string } };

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
}

export const CASES = {
  start: 'Ten chats start side by side',
  levels: 'Three levels of subagents',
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

// Subagents side by side, one for each file. behind: in the background, as most users have them: each report is a turn more.
const readers = (repo: RepoKey, behind = false) => {
  const files = FILES[repo];
  return {
    text:
      `Start ${files.length} subagents side by side in one step, each of type Explore with model haiku, one for each of these files: ${files.join(', ')}. ` +
      `Name each "Lines of <file name>". The whole job of each: read its file once and answer with its number of lines. ${behind ? 'Give every call of the Agent tool run_in_background: true.' : WAITS} ${goOn} ` +
      (behind ? 'Never use SendMessage. After each report, write only the word waiting as your own reply here; after the last one, the sum as one number.' : 'Wait for all of them, then reply with the sum as one number.') +
      ' Start no other subagents, ask no other chat, change no file.',
    does: [{ agents: files.map(reads).map((job) => (behind ? { ...job, waits: undefined } : job)) }] as Step[],
  };
};
// agy sends about 16,000 tokens with every step, at a higher price: its chats get jobs of two steps.
const small = (file: string) => ({ text: `Read ${file} once and reply with its number of lines, as one number. Start no subagents, ask no other chat, change no file.`, does: [], says: '2' });

// Three levels: one, two below it, two below each of these.
const [a, b, c, d] = FILES.lib.map(reads) as [AgentJob, AgentJob, AgentJob, AgentJob];
const half = (name: string, two: AgentJob[]): AgentJob => ({
  name,
  prompt: `Start two subagents side by side, each of type Explore with model haiku: ${two.map((x) => `one named "${x.name}" with the job "${x.prompt}"`).join(' and ')} ${WAITS} Wait for both, then answer with the sum of their numbers. Do nothing else.`,
  agents: two,
  waits: true,
});
const halves = [half('First half', [a, b]), half('Second half', [c, d])];
const tree: AgentJob = {
  name: 'All lines',
  prompt: `Start two subagents side by side, each of type general-purpose with model haiku. ${halves.map((h) => `One is named "${h.name}" and has this job: «${h.prompt}»`).join(' ')} ${WAITS} Wait for both, then answer with the sum of their numbers. Do nothing else.`,
  agents: halves,
  waits: true,
};

// A question that holds another one has marks of its own around that: so a chat sees where each ends.
const asks = (chat: string, message: string, [from, to] = '«»'): string => `use the app's tool "ask" once, and ask the chat "${chat}" exactly this: ${from}${message}${to}`;

const WAIT_S = { real: 90, fake: 20 };
const LONG_S = { real: 95, fake: 40 }; // of the command that a master stops: no other has this time, so its process is known by it

// geminiHome: where agy finds the Gemini account; null: its default.
export function ordersOf(models: { claude: string; gemini: string }, geminiHome: string | null, fake: boolean): Order[] {
  const wait = `node wait.mjs ${fake ? WAIT_S.fake : WAIT_S.real}`;
  const byAgy = `${geminiHome ? `HOME='${geminiHome}' ` : ''}agy -p "Order G2. Answer with exactly one word: anchor" --model ${models.gemini} --output-format json`;
  const byClaude = `claude -p --model ${models.claude} "Order O2. Answer with exactly one word: compass"`;
  const user = (id: string, chat: CaseId, to: string, turns: number, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>): Order => ({ id, case: chat, to, by: 'user', turns, ...order, text: `Order ${id}. ${order.text}` });
  const chat = (id: string, of: CaseId, to: string, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>, by: Order['by'] = 'chat'): Order => ({ id, case: of, to, by, turns: 1, ...order, text: `Order ${id}. ${order.text}` });
  const word = (w: string) => ({ text: `Answer with exactly one word: ${w}`, does: [], says: w });
  // The orders that a chat gives on, from the last of the circle to its first.
  const p2 = chat('P2', 'accounts', 'Lib reader', word('copper'));
  const [m2, m3, m4] = [chat('M2', 'many', 'Lib tests', word('maple')), chat('M3', 'many', 'Lib reader', word('birch')), chat('M4', 'many', 'Lib Gemini', word('cedar'))];
  const c4 = chat('C4', 'circle', 'Tool lead', word('lantern'));
  const c3 = chat('C3', 'circle', 'Tool Gemini', { text: `First ${asks(c4.to, c4.text, '‹›')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c4.to, message: c4.text } }], says: 'lantern' });
  // All of it stands in the user's own order. What a file of the repository tells a chat to do, it rightly does not trust.
  const c2 = chat('C2', 'circle', 'Tool second', { text: `First ${asks(c3.to, c3.text, '“”')} Then answer with the word it said, and nothing else.`, does: [{ ask: { chat: c3.to, message: c3.text } }], says: 'lantern' });
  const clamp = 'export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));\n';
  const clampTest = "import assert from 'node:assert/strict';\nimport { clamp } from '../src/clamp.js';\n\nassert.equal(clamp(9, 1, 5), 5);\nassert.equal(clamp(-9, 1, 5), 1);\n";
  const eight = readers('lib');
  const long = `node wait.mjs ${fake ? LONG_S.fake : LONG_S.real}`;
  const enough = 'not needed any more';
  return [
    user('S1', 'start', 'Lib lead', 1, {
      text:
        'Write src/clamp.js with one exported function clamp(n, low, high), and test/clamp.test.js that checks it twice with node:assert. ' +
        `Run "node test/clamp.test.js" once. Then: ${eight.text.replace('change no file', 'change no other file')} Do not commit, do not push, open no pull request.`,
      does: [{ write: { file: 'src/clamp.js', text: clamp } }, { write: { file: 'test/clamp.test.js', text: clampTest } }, { run: 'node test/clamp.test.js' }, ...eight.does],
      says: '96',
    }),
    user('S2', 'start', 'Lib tests', 1, { ...readers('lib'), says: '96' }),
    user('S3', 'start', 'Lib Gemini', 2, {
      text:
        `Start one subagent with invoke_subagent, with the Role "Both halves" and this job: «Start one subagent with the Role "${a.name}" and this job: ${a.prompt} ` +
        'Wait for it, then answer with its number.» Wait for it, then reply with that number. Start no others, ask no other chat, change no file.',
      does: [{ agents: [{ name: 'Both halves', prompt: `Start one subagent: ${a.prompt}`, agents: [a] }] }],
      says: '12',
    }),
    user('S4', 'behind', 'Texts lead', 1 + FILES.texts.length, { ...readers('texts', true), says: '96' }),
    user('S5', 'start', 'Texts Gemini', 1, small('texts/clock.md')),
    user('L1', 'limit', 'Texts limit', 2, { text: 'Read texts/train.md and reply with one sentence that says what it is about. Start no subagents, ask no other chat, change no file.', does: [], says: 'A train is late, and nobody minds.' }),
    user('S7', 'start', 'Tool lead', 1, { ...readers('tool'), says: '96' }),
    user('S8', 'start', 'Tool Gemini', 1, small('src/sum.js')),
    user('T1', 'levels', 'Lib reader', 1, {
      text: `Start one subagent of type general-purpose with model haiku, named "${tree.name}". Give it exactly this job: «${tree.prompt}» ${WAITS} ${goOn} Wait for it, then reply with its number. Start no others yourself, ask no other chat, change no file.`,
      does: [{ agents: [tree] }],
      says: '48',
    }),
    user('S10', 'start', 'Tool second', 1, { ...readers('tool'), says: '96' }),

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
    user('C1', 'circle', 'Tool lead', 3, { text: `Now ${asks(c2.to, c2.text)} It may need a word from you first: then give it. Then reply with the word it answered.`, does: [{ ask: { chat: c2.to, message: c2.text } }], says: 'lantern' }),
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
}

// The order of the user's that each order comes from. A case in which a chat or a command gives one on has only one of the user's.
export const rootsOf = (orders: Order[]): Map<string, string> => new Map(orders.map((o) => [o.id, o.by === 'user' ? o.id : orders.find((x) => x.case === o.case && x.by === 'user')!.id]));
