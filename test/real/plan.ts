// What the run does: ten chats, their orders, and the cases that these belong to. One place for the words that a real chat
// gets, the steps that a fake one takes for them (fake-orders.mjs), and what each order may cost.

export type Slot = 'claude1' | 'claude2' | 'gemini' | 'limited'; // limited: the made-up account (limit.ts)
export type RepoKey = 'lib' | 'texts' | 'tool';

export interface PlannedChat {
  name: string;
  slot: Slot;
  repo: RepoKey;
  coder?: true;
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
  { name: 'Lib reader', slot: 'claude1', repo: 'lib' },
  { name: 'Tool second', slot: 'claude2', repo: 'tool' },
];

export interface AgentJob {
  name: string;
  prompt: string;
  agents?: AgentJob[];
}
export type Step = { ask: { chat: string; message: string } } | { askMany: { chat: string; message: string }[] } | { agents: AgentJob[] } | { run: string } | { write: { file: string; text: string } };

export interface Order {
  id: string;
  case: CaseId;
  to: string; // a chat; the ones in a terminal and by a command have the name of their order
  by: 'user' | 'chat' | 'command'; // who gives it: the script, or a chat that another order tells to
  text: string;
  turns: number; // the most it should take, with those of the orders it gives on
  does: Step[];
  says: string;
  cut?: true; // the script ends its turn on purpose
}

export const CASES = {
  start: 'Ten chats start side by side',
  levels: 'Three levels of subagents',
  accounts: 'Two accounts of one vendor',
  many: 'One chat asks three at once',
  circle: 'Chats ask each other in a circle',
  gemini: 'A Claude chat starts Gemini with a command',
  killed: 'The process of a chat is ended',
  limit: 'An account reaches its limit (made up)',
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

const reads = (file: string): AgentJob => ({ name: `Lines of ${file.split('/')[1]}`, prompt: `Read the file ${file} once and answer with its number of lines, as one number. Do nothing else.` });
const goOn = 'The app may answer the first call with the names of other chats: then make the same calls again.';

// Subagents side by side, one for each file.
const readers = (repo: RepoKey, n: number, how: string) => {
  const files = FILES[repo].slice(0, n);
  return {
    text:
      `Start ${n} subagents side by side in one step, ${how}, one for each of these files: ${files.join(', ')}. ` +
      `Name each "Lines of <file name>". The whole job of each: read its file once and answer with its number of lines. ${goOn} ` +
      'Wait for all of them, then reply with the sum as one number. Start no other subagents, ask no other chat, change no file.',
    does: [{ agents: files.map(reads) }] as Step[],
  };
};
const claudeWay = 'each of type Explore with model haiku';
const geminiWay = 'with invoke_subagent';

// Three levels: one, two below it, two below each of these.
const [a, b, c, d] = FILES.lib.map(reads) as [AgentJob, AgentJob, AgentJob, AgentJob];
const half = (name: string, two: AgentJob[]): AgentJob => ({
  name,
  prompt: `Start two subagents side by side, each of type Explore with model haiku: ${two.map((x) => `one named "${x.name}" with the job "${x.prompt}"`).join(' and ')} Wait for both, then answer with the sum of their numbers. Do nothing else.`,
  agents: two,
});
const halves = [half('First half', [a, b]), half('Second half', [c, d])];
const tree: AgentJob = {
  name: 'All lines',
  prompt: `Start two subagents side by side, each of type general-purpose with model haiku. ${halves.map((h) => `One is named "${h.name}" and has this job: «${h.prompt}»`).join(' ')} Wait for both, then answer with the sum of their numbers. Do nothing else.`,
  agents: halves,
};

// What an order that a chat gives on says. The job itself stands in a file of the repository, so that nobody quotes it wrong.
export const passedOn = (id: string): string => `Order ${id}. Do what the file orders/${id}.md says, and answer with the result only.`;
const ask = (chat: string, id: string) => ({ chat, message: passedOn(id) });
const asks = (chat: string, id: string): string => `use the app's tool "ask" once: ask the chat "${chat}" exactly this: ${passedOn(id)}`;

const WAIT_S = { real: 90, fake: 20 };

// commands: how the CLIs are started by a chat; the same words as a user would type.
export function ordersOf(models: { claude: string; gemini: string }, fake: boolean): Order[] {
  const wait = `node wait.mjs ${fake ? WAIT_S.fake : WAIT_S.real}`;
  const byAgy = `agy -p "Order G2. Answer with exactly one word: anchor" --model ${models.gemini} --output-format json`;
  const byClaude = `claude -p --model ${models.claude} "Order O2. Answer with exactly one word: compass"`;
  const user = (id: string, chat: CaseId, to: string, turns: number, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>): Order => ({ id, case: chat, to, by: 'user', turns, ...order, text: `Order ${id}. ${order.text}` });
  const chat = (id: string, of: CaseId, to: string, order: Omit<Order, 'id' | 'case' | 'to' | 'turns' | 'by'>): Order => ({ id, case: of, to, by: 'chat', turns: 1, ...order, text: `Order ${id}. ${order.text}` });
  const word = (w: string, by: 'chat' | 'command' = 'chat') => ({ text: `Answer with exactly one word: ${w}`, does: [], says: w, by });
  const clamp = 'export const clamp = (n, low, high) => Math.min(high, Math.max(low, n));\n';
  const clampTest = "import assert from 'node:assert/strict';\nimport { clamp } from '../src/clamp.js';\n\nassert.equal(clamp(9, 1, 5), 5);\nassert.equal(clamp(-9, 1, 5), 1);\n";
  const few = readers('lib', 4, claudeWay);
  return [
    user('S1', 'start', 'Lib lead', 1, {
      text:
        'Write src/clamp.js with one exported function clamp(n, low, high), and test/clamp.test.js that checks it twice with node:assert. ' +
        `Run "node test/clamp.test.js" once. Then: ${few.text.replace('change no file', 'change no other file')} Do not commit, do not push, open no pull request.`,
      does: [{ write: { file: 'src/clamp.js', text: clamp } }, { write: { file: 'test/clamp.test.js', text: clampTest } }, { run: 'node test/clamp.test.js' }, ...few.does],
      says: '48',
    }),
    user('S2', 'start', 'Lib tests', 1, { ...readers('lib', 8, claudeWay), says: '96' }),
    user('S3', 'start', 'Lib Gemini', 1, {
      text:
        `Start 2 subagents side by side ${geminiWay}. The first has the Role "First half" and this job: «Start one subagent with the Role "${a.name}" and this job: ${a.prompt} ` +
        `Wait for it, then answer with its number.» The second has the Role "${b.name}" and this job: «${b.prompt}» Wait for both, then reply with the sum as one number. Start no others, ask no other chat, change no file.`,
      does: [{ agents: [{ name: 'First half', prompt: `Start one subagent: ${a.prompt}`, agents: [a] }, b] }],
      says: '24',
    }),
    user('S4', 'start', 'Texts lead', 1, { ...readers('texts', 8, claudeWay), says: '96' }),
    user('S5', 'start', 'Texts Gemini', 1, { ...readers('texts', 2, geminiWay), says: '24' }),
    user('L1', 'limit', 'Texts limit', 2, { text: 'Read texts/train.md and reply with one sentence that says what it is about. Start no subagents, ask no other chat, change no file.', does: [], says: 'A train is late, and nobody minds.' }),
    user('S7', 'start', 'Tool lead', 1, { ...readers('tool', 8, claudeWay), says: '96' }),
    user('S8', 'start', 'Tool Gemini', 1, { ...readers('tool', 2, geminiWay), says: '24' }),
    user('T1', 'levels', 'Lib reader', 1, {
      text: `Start one subagent of type general-purpose with model haiku, named "${tree.name}". Give it exactly this job: «${tree.prompt}» ${goOn} Wait for it, then reply with its number. Start no others yourself, ask no other chat, change no file.`,
      does: [{ agents: [tree] }],
      says: '48',
    }),
    user('S10', 'start', 'Tool second', 1, { ...readers('tool', 8, claudeWay), says: '96' }),

    user('P1', 'accounts', 'Lib tests', 2, { text: `Now ${asks('Lib reader', 'P2')} Then reply with its answer.`, does: [{ ask: ask('Lib reader', 'P2') }], says: 'copper' }),
    chat('P2', 'accounts', 'Lib reader', word('copper')),
    user('M1', 'many', 'Lib lead', 4, {
      text: `Now use the app's tool "ask_many" once, with these three asks. To the chat "Lib tests": ${passedOn('M2')} To the chat "Lib reader": ${passedOn('M3')} To the chat "Lib Gemini": ${passedOn('M4')} Then reply with the three answers in one line.`,
      does: [{ askMany: [ask('Lib tests', 'M2'), ask('Lib reader', 'M3'), ask('Lib Gemini', 'M4')] }],
      says: 'maple, birch, cedar',
    }),
    chat('M2', 'many', 'Lib tests', word('maple')),
    chat('M3', 'many', 'Lib reader', word('birch')),
    chat('M4', 'many', 'Lib Gemini', word('cedar')),
    user('C1', 'circle', 'Tool lead', 3, { text: `Now ${asks('Tool second', 'C2')} It may need an answer from you first: then give it. Then reply with its answer.`, does: [{ ask: ask('Tool second', 'C2') }], says: 'lantern' }),
    chat('C2', 'circle', 'Tool second', { text: `First ${asks('Tool Gemini', 'C3')} Then answer with what it said.`, does: [{ ask: ask('Tool Gemini', 'C3') }], says: 'lantern' }),
    chat('C3', 'circle', 'Tool Gemini', { text: `First ${asks('Tool lead', 'C4')} Then answer with what it said.`, does: [{ ask: ask('Tool lead', 'C4') }], says: 'lantern' }),
    chat('C4', 'circle', 'Tool lead', word('lantern')),
    user('G1', 'gemini', 'Tool lead', 2, { text: `Run exactly this command once, in the foreground: ${byAgy}\nThen reply with the word it answered. Do not run it a second time.`, does: [{ run: byAgy }], says: 'anchor' }),
    chat('G2', 'gemini', 'G2', word('anchor', 'command')),
    user('K1', 'killed', 'Texts lead', 1, { text: `Run "${wait}" once, in the foreground, and reply with what it prints.`, does: [{ run: wait }], says: 'waited', cut: true }),
    user('K2', 'killed', 'Texts lead', 1, { text: 'You were cut off. Do not run the command again. Answer with exactly one word: pebble', does: [], says: 'pebble' }),
    user('O1', 'terminal', 'O1', 2, { text: `Run exactly this command once, in the foreground: ${byClaude}\nThen reply with the word it answered. Do not run it a second time.`, does: [{ run: byClaude }], says: 'compass' }),
    chat('O2', 'terminal', 'O2', word('compass', 'command')),
    user('R1', 'restart', 'Lib tests', 1, { text: `Run "${wait}" once, in the foreground, and reply with what it prints.`, does: [{ run: wait }], says: 'waited', cut: true }),
    user('R2', 'restart', 'Lib tests', 1, { text: 'You were cut off. Do not run the command again. Answer with exactly one word: velvet', does: [], says: 'velvet' }),
    user('H1', 'here', 'O1', 1, { text: 'Which word did your command answer before? Reply with that word only.', does: [], says: 'compass' }),
  ];
}
