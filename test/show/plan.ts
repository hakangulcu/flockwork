// What the show run does: the projects, the tasks, the chats with their cards and orders, the scenes that must be seen, and the
// steps that a small model may skip, each with the one message that reminds it. fake.ts has what the fake CLIs do for them.
import { fakeOrders } from './fake.js';
import type { Facts, Names, PlannedChat, Show, Slot, Step } from './show.js';

export type RepoKey = 'shop-api' | 'web-shop' | 'help-centre';
export type TaskKey = 'partial-refunds' | 'faster-search' | 'order-page-returns' | 'help-page';

export const PROJECTS: Record<RepoKey, string> = { 'shop-api': 'Shop API', 'web-shop': 'Web shop', 'help-centre': 'Help centre' };
export const TASKS: Record<TaskKey, { repo: RepoKey; name: string }> = {
  'partial-refunds': { repo: 'shop-api', name: 'Partial refunds' },
  'faster-search': { repo: 'shop-api', name: 'Faster order search' },
  'order-page-returns': { repo: 'web-shop', name: 'Returns on the order page' },
  'help-page': { repo: 'help-centre', name: 'Help page for returns' },
};

export const CHATS: PlannedChat[] = [
  {
    name: 'Code guide',
    slot: 'claude1',
    repo: 'shop-api',
    card: { knows: 'All of the Shop API code: orders, payments, stock, customers and search. Ask it before you read that code yourself.', sendMe: 'What you want to know, and for which change.' },
  },
  { name: 'Small jobs', slot: 'local', repo: 'shop-api', card: { knows: 'Short texts from what you send it: release notes, commit messages, titles.', sendMe: 'All the facts it needs. It reads no files.' } },
  { name: 'Lead', slot: 'claude1', repo: 'shop-api', task: 'partial-refunds' },
  { name: 'Refund implementer', slot: 'claude2', repo: 'shop-api', task: 'partial-refunds', coder: true, under: 'Lead', opened: true },
  { name: 'Reviewer', slot: 'gemini', repo: 'shop-api', task: 'partial-refunds', under: 'Lead', opened: true },
  { name: 'Search lead', slot: 'claude2', repo: 'shop-api', task: 'faster-search' },
  { name: 'Search implementer', slot: 'claude1', repo: 'shop-api', task: 'faster-search', coder: true, under: 'Search lead', opened: true },
  { name: 'Page lead', slot: 'claude2', repo: 'web-shop', task: 'order-page-returns' },
  { name: 'Page implementer', slot: 'limited', repo: 'web-shop', task: 'order-page-returns', coder: true, under: 'Page lead' },
  { name: 'Page reviewer', slot: 'gemini', repo: 'web-shop', task: 'order-page-returns', under: 'Page lead', opened: true },
  { name: 'Help lead', slot: 'gemini', repo: 'help-centre', task: 'help-page' },
  { name: 'Help writer', slot: 'claude2', repo: 'help-centre', task: 'help-page', coder: true, under: 'Help lead', opened: true },
  { name: 'Nightly import', slot: 'claude1', repo: 'shop-api', terminal: true },
];
export const chatOf = (name: string): PlannedChat => CHATS.find((c) => c.name === name)!;

/* ---------- the words that a real chat gets ---------- */

export const RULES = `The chat "Code guide" in Shop API has read all of that code. Ask it before you read Shop API code yourself, also from another project, and start no subagents for what it knows.
The summary of an ask is one short plain sentence that the user reads on the map, such as "Asks how cancelled orders go back into stock".
Keep every reply under 60 words, in plain English. No tables, no headings.`;

export const QUESTION = 'Should we also pay back the shipping when only some items come back?';
export const OPTIONS = ['Only when everything comes back', 'Always', 'Never'];

export const GUIDE_AGENTS = ['Orders', 'Payments', 'Stock', 'Customers', 'Search'];

// By chat. turns: about how many it takes with the chats below it, for the brake.
export function ordersOf({ accounts, models }: Names): Record<string, { text: string; turns: number }> {
  const claude = `model "${models.claude.id}"`;
  const gemini = `model "${models.gemini.id}"${models.gemini.effort ? `, effort "${models.gemini.effort}"` : ''}`;
  return {
    'Code guide': {
      turns: 7,
      text: `Get to know the Shop API so well that the other chats can ask you instead of reading it again.
Start five subagents side by side in one step, each of type Explore, with run_in_background: false, named "Orders", "Payments", "Stock", "Customers" and "Search". Each one reads the folder of that name in src and its tests, and reports what it is for, which functions change data, and what must never happen there. When all five have reported, answer with one short line for each.`,
    },
    Lead: {
      turns: 8,
      text: `Customers should be able to send back some items of an order and get back exactly what they paid for them.
You lead this and write no code. Do these steps in this order, and wait for each answer:
1. Ask me with the AskUserQuestion tool: "${QUESTION}", with the options "${OPTIONS[0]}", "${OPTIONS[1]}" and "${OPTIONS[2]}".
2. Open the implementer of this task with open_chat: name "Refund implementer", account "${accounts.claude2}", ${claude}, coder true. Then ask it to build this, and tell it my answer. It asks "Code guide" how refunds and stock work today before it writes, adds tests, runs npm test and commits.
3. Open a reviewer with open_chat: name "Reviewer", account "${accounts.gemini}", ${gemini}. Ask it to read the changed files and say what could cost the shop money. It runs no commands.
4. If it found a real mistake, ask "Refund implementer" to mend it, once.
5. Ask "Small jobs" for a release note of two sentences for customers, and give it all the facts.
Then tell me what customers can do now, and that the branch is ready to merge.`,
    },
    'Search lead': {
      turns: 5,
      text: `Searching orders takes seconds in a big shop. Find out why, and make it fast.
You lead this and write no code. Do these steps in this order:
1. Start three subagents side by side in one step, with run_in_background: false: "Measure the search" (runs node bench/search.js once and reports the time), "Read the search code" (src/search: what happens for each search) and "Look for the same mistake" (other places in src that go through all orders for one answer). They change no file.
2. Open the implementer of this task with open_chat: name "Search implementer", account "${accounts.claude1}", ${claude}, coder true. Ask it to make the search fast and tell it what you found. It asks "Code guide" which functions change orders, because an index has to follow them, then writes it, runs npm test and node bench/search.js, and commits.
Then tell me the time before and after, and that the branch is ready to merge.`,
    },
    'Page lead': {
      turns: 7,
      text: `On the order page, customers should pick the items they send back and see how much they will get.
You lead this and write no code. Do these steps in this order:
1. Start two subagents side by side in one step, with run_in_background: false: "Read the order page" and "Read the page's tests". They change no file.
2. Ask the chat "Page implementer" to build it, and tell it what you found. It asks "Code guide" what an order line looks like and in which unit prices are, then writes it with tests, runs npm test and commits.
3. Open a reviewer with open_chat: name "Page reviewer", account "${accounts.gemini}", ${gemini}. Ask it whether a customer would understand the page. It reads the changed files and runs no commands.
Then tell me what the page does now.`,
    },
    'Help lead': {
      turns: 7,
      text: `Write a help page for customers who want to send back only part of an order.
You lead this and write no page yourself. Do these steps in this order:
1. Start two subagents side by side with invoke_subagent: "Read the tone of our pages" and "Find what we say about returns today". They change no file.
2. Open the writer with open_chat: name "Help writer", account "${accounts.claude2}", ${claude}, coder true. Ask it to write pages/return-some-items.md in at most 120 words, in our tone. It asks "Code guide" how many days customers have and what happens to the shipping, and commits.
3. Read the page once.
Then tell me that it is ready.`,
    },
    'Nightly import': {
      turns: 1,
      text: `The nightly import left out 14 orders. Find out why.
Start three subagents side by side in one step, each of type Explore, with run_in_background: false: "Read the import log" (data/import.log), "Read the importer" (src/import) and "Look at the orders left out" (data/left-out.json). Change no file. Then tell me the cause and the smallest fix in two sentences.`,
    },
  };
}

/* ---------- what must happen ---------- */

export const SCENES = {
  guide: 'A shared chat reads the code once, and the others ask it',
  teams: 'A lead opens its implementer and its reviewer',
  accounts: 'A chat of one Claude account asks a chat of the other',
  vendors: 'Claude asks Gemini, and Gemini asks Claude',
  question: 'A lead asks the user, and goes on with the answer',
  limit: 'An account is used up, and its chat goes on with another (the limit is made up)',
  local: 'A chat on a local model writes for a lead',
  outside: 'A chat from a plain terminal shows by itself',
  merge: 'The work of two tasks passes its tests and is merged',
} as const;
export type SceneId = keyof typeof SCENES;
export const MERGED: TaskKey[] = ['partial-refunds', 'faster-search'];

const agents = (chat: string, scene: SceneId, n: number, names: string): Step => ({
  id: `${chat}: subagents`,
  scene,
  chat,
  what: `starts ${n} subagents`,
  reminder: `You have not started all your subagents yet. Start them now, side by side in one step: ${names}. When they have reported, go on.`,
  happened: (f) => f.agents(chat) >= n,
});
const opens = (chat: string, name: string, now: string): Step => ({
  id: `${chat}: opens ${name}`,
  scene: 'teams',
  chat,
  what: `opens "${name}"`,
  reminder: `The chat "${name}" is not open yet. Open it with open_chat, with the account and the model that I named, ${now} Then go on.`,
  happened: (f) => f.opened(name),
});
const asks = (chat: string, name: string, scene: SceneId, what: string, needs?: string): Step => ({
  id: `${chat}: asks ${name}`,
  scene,
  chat,
  what: `asks "${name}"`,
  reminder: `You have not asked "${name}" yet. Ask it ${what}, then go on.`,
  ...(needs ? { needs } : {}),
  happened: (f) => f.asked(chat, name),
});
const commits = (task: TaskKey): Step => {
  const { name } = CHATS.find((c) => c.task === task && c.coder)!;
  return {
    id: `${name}: commits`,
    scene: 'merge',
    chat: name,
    what: 'commits its work',
    reminder: `Your work is not committed yet. ${task === 'help-page' ? 'Read the page once more' : 'Run npm test'}, and commit all of it on this branch.`,
    happened: (f) => f.committed(task),
  };
};

// Of each chat in their order.
export const STEPS: Step[] = [
  agents('Code guide', 'guide', 5, GUIDE_AGENTS.map((n) => `"${n}"`).join(', ')),

  { id: 'Lead: question', scene: 'question', chat: 'Lead', what: 'asks the user', reminder: 'You have not asked me about the shipping yet. Ask me now with the AskUserQuestion tool, tell "Refund implementer" what I say, then go on.', happened: (f) => f.question() !== 'none' },
  opens('Lead', 'Refund implementer', 'and ask it to build this.'),
  asks('Lead', 'Refund implementer', 'teams', 'to build this, and tell it my answer about the shipping', 'Lead: opens Refund implementer'),
  opens('Lead', 'Reviewer', 'and ask it what could cost the shop money.'),
  asks('Lead', 'Reviewer', 'vendors', 'to read the changed files and to say what could cost the shop money', 'Lead: opens Reviewer'),
  asks('Lead', 'Small jobs', 'local', 'for a release note of two sentences for customers, and give it all the facts'),
  asks('Refund implementer', 'Code guide', 'guide', 'how refunds and stock work today'),
  commits('partial-refunds'),

  agents('Search lead', 'teams', 3, '"Measure the search", "Read the search code" and "Look for the same mistake"'),
  opens('Search lead', 'Search implementer', 'and ask it to make the search fast.'),
  asks('Search lead', 'Search implementer', 'accounts', 'to make the search fast, and tell it what you found', 'Search lead: opens Search implementer'),
  asks('Search implementer', 'Code guide', 'guide', 'which functions change orders'),
  commits('faster-search'),

  agents('Page lead', 'teams', 2, '"Read the order page" and "Read the page\'s tests"'),
  asks('Page lead', 'Page implementer', 'limit', 'to build this, and tell it what you found'),
  opens('Page lead', 'Page reviewer', 'and ask it whether a customer would understand the page.'),
  asks('Page lead', 'Page reviewer', 'vendors', 'whether a customer would understand the page', 'Page lead: opens Page reviewer'),
  asks('Page implementer', 'Code guide', 'guide', 'what an order line looks like and in which unit prices are'),
  commits('order-page-returns'),

  agents('Help lead', 'teams', 2, '"Read the tone of our pages" and "Find what we say about returns today"'),
  opens('Help lead', 'Help writer', 'and ask it to write the page.'),
  asks('Help lead', 'Help writer', 'vendors', 'to write pages/return-some-items.md', 'Help lead: opens Help writer'),
  asks('Help writer', 'Code guide', 'guide', 'how many days customers have, and what happens to the shipping'),
  commits('help-page'),
];

const NEEDS: Record<SceneId, [string, (f: Facts) => boolean][]> = {
  guide: [
    ['"Code guide" did not start its five subagents', (f) => f.agents('Code guide') >= 5],
    ['no implementer of the same project got an answer from it', (f) => f.answered('Refund implementer', 'Code guide') || f.answered('Search implementer', 'Code guide')],
    ['no chat of another project got an answer from it', (f) => f.answered('Page implementer', 'Code guide') || f.answered('Help writer', 'Code guide')],
  ],
  teams: [['"Lead" did not open "Refund implementer" and "Reviewer"', (f) => f.opened('Refund implementer') && f.opened('Reviewer')]],
  accounts: [['no such question was answered', (f) => pairs('claude2', 'claude1').some(([from, to]) => f.answered(from, to))]],
  vendors: [
    ['no question of a Claude chat to a Gemini chat was answered', (f) => pairs('claude1', 'gemini').concat(pairs('claude2', 'gemini')).some(([from, to]) => f.answered(from, to))],
    ['no question of a Gemini chat to a Claude chat was answered', (f) => pairs('gemini', 'claude1').concat(pairs('gemini', 'claude2')).some(([from, to]) => f.answered(from, to))],
  ],
  question: [
    ['"Lead" asked the user nothing', (f) => f.question() !== 'none'],
    ['"Lead" did not go on after the answer', (f) => f.question() === 'went on'],
  ],
  limit: [
    ['"Page implementer" did not move to another account', (f) => f.moved('Page implementer')],
    ['it did not finish its work there', (f) => f.committed('order-page-returns') && f.answered('Page lead', 'Page implementer')],
  ],
  local: [['"Small jobs" answered no question of "Lead"', (f) => f.answered('Lead', 'Small jobs')]],
  outside: [
    ['the app did not show the chat in the terminal', (f) => f.opened('Nightly import')],
    ['its three subagents were not seen', (f) => f.agents('Nightly import') >= 3],
  ],
  merge: MERGED.map((task): [string, (f: Facts) => boolean] => [`"${TASKS[task].name}" was not merged`, (f) => f.merged(task)]),
};
const pairs = (from: Slot, to: Slot): [string, string][] => CHATS.filter((c) => c.slot === from).flatMap((a) => CHATS.filter((b) => b.slot === to).map((b): [string, string] => [a.name, b.name]));

// Why a scene was not seen. Empty: it was.
export const lacks = (id: SceneId, f: Facts): string[] => NEEDS[id].flatMap(([why, seen]) => (seen(f) ? [] : [why]));

export const SHOP: Show = {
  projects: PROJECTS,
  tasks: TASKS,
  chats: CHATS,
  rules: RULES,
  first: { chat: 'Code guide', agents: GUIDE_AGENTS.length },
  question: { chat: 'Lead', option: OPTIONS[0]!, like: /everything|only when/i },
  scenes: SCENES,
  sceneOf: (a, b): SceneId => {
    if (!b) return a.terminal ? 'outside' : a.name === 'Code guide' ? 'guide' : a.name === 'Small jobs' ? 'local' : a.name === 'Page implementer' ? 'limit' : 'teams';
    if (b.name === 'Code guide') return 'guide';
    if (b.slot === 'local') return 'local';
    if (b.slot === 'limited') return 'limit';
    if ((a.slot === 'gemini') !== (b.slot === 'gemini')) return 'vendors';
    return a.slot === b.slot ? 'teams' : 'accounts';
  },
  steps: STEPS,
  lacks: (id, f) => lacks(id as SceneId, f),
  merged: MERGED,
  most: { turns: 140, points: 10 },
  cost: 'Cost       about 40 turns and 20 subagents on the cheapest models',
  time: { real: 'about 5 minutes after the trust questions', fake: 'about 3 minutes' },
  ordersOf,
  fakes: (names, forgets) => fakeOrders(names, forgets),
  notes: ['You can now send back single items of an order within 30 days and get back what you paid for them. The shipping is paid back when you send back everything.'],
};
