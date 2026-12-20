// Recorded sample events for demo mode: a snapshot, the transcripts behind it, and live steps.
// Every name here is made up. Times are relative to `now` so the demo always looks current.
import {
  PROTOCOL_VERSION,
  USER_LINE,
  type Account,
  type AccountLimits,
  type AppState,
  type Chat,
  type ChatAgent,
  type ChatState,
  type Effort,
  type EngineEvent,
  type ExistingChat,
  type FileDiff,
  type Id,
  type Message,
  type MessageKind,
  type ModelInfo,
  type PairCount,
  type Project,
  type RuleSet,
  type Task,
  type TranscriptItem,
} from '../../shared/protocol';
import { SKEPTIC_ANSWER, SKEPTIC_ASK, SKEPTIC_SUMMARY } from './exchange';
import { demoDiff } from './merge';

const MIN = 60_000;
const HOME = '/Users/demo';

const CLAUDE_MODELS: ModelInfo[] = [
  { id: 'opus-5.5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], contextWindow: 400_000 },
  { id: 'sonnet-5.5', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], contextWindow: 400_000 },
  { id: 'haiku-5.5', label: 'Haiku 5.5', efforts: ['low', 'medium', 'high'], contextWindow: 200_000 },
];
const GEMINI_MODELS: ModelInfo[] = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], contextWindow: 1_000_000 },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], contextWindow: 1_000_000 },
];

export interface DemoData {
  events: EngineEvent[]; // the snapshot first, then the transcripts
  live: EngineEvent[][]; // played one step at a time, in a loop
  older: Message[]; // what get_messages returns: the messages the snapshot left out
  existing: Record<Id, ExistingChat[]>; // what list_existing_chats returns, per account
}

export function makeDemo(now = Date.now()): DemoData {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const later = (min: number) => new Date(now + min * MIN).toISOString();

  const accounts: Account[] = [
    {
      id: 'acc-work',
      name: 'Claude Work',
      provider: 'claude',
      configDir: null,
      look: { color: 'blue', icon: 'briefcase' },
      installed: true,
      signedIn: true,
      plan: 'Team plan',
      email: 'alex@acme.example',
      orgName: 'Acme Corp',
      loginExpiresAt: later(14 * 24 * 60),
      models: CLAUDE_MODELS,
      cliVersion: '2.1.352',
      testedVersion: true,
    },
    {
      id: 'acc-personal',
      name: 'Claude Personal',
      provider: 'claude',
      configDir: `${HOME}/.claude-personal`,
      look: { color: 'orange', icon: 'person' },
      installed: true,
      signedIn: true,
      plan: 'Max plan',
      email: 'alex@personal.example',
      orgName: null,
      loginExpiresAt: null,
      models: CLAUDE_MODELS,
      cliVersion: '2.1.352',
      testedVersion: true,
    },
    {
      id: 'acc-gemini',
      name: 'Gemini',
      provider: 'gemini',
      configDir: null,
      look: { color: 'green', icon: 'star' },
      installed: true,
      signedIn: true,
      plan: 'Antigravity',
      email: 'alex@acme.example',
      orgName: null,
      loginExpiresAt: null,
      models: GEMINI_MODELS,
      cliVersion: '1.6.0',
      testedVersion: true,
    },
  ];

  const limits: AccountLimits[] = [
    { accountId: 'acc-work', fiveHour: { usedPct: 42, resetsAt: later(130) }, weekly: { usedPct: 31, resetsAt: later(4 * 24 * 60) }, updatedAt: ago(1) },
    { accountId: 'acc-personal', fiveHour: { usedPct: 67, resetsAt: later(75) }, weekly: { usedPct: 58, resetsAt: later(2 * 24 * 60) }, updatedAt: ago(1) },
    { accountId: 'acc-gemini', fiveHour: { usedPct: 100, resetsAt: later(38) }, weekly: { usedPct: 74, resetsAt: later(5 * 24 * 60) }, updatedAt: ago(2) },
  ];

  const project = (id: Id, name: string, dir: string): Project => ({
    id,
    name,
    repoPath: `${HOME}/code/${dir}`,
    baseBranch: 'main',
    setupCommand: null,
    copyFiles: [],
  });
  const projects: Project[] = [
    project('p-docs', 'Docs site', 'docs-site'),
    project('p-shop', 'Shop API', 'shop-api'),
    project('p-billing', 'Billing worker', 'billing-worker'),
    project('p-cli', 'CLI tools', 'cli-tools'),
  ];
  const dirOf = (p: Id) => projects.find((x) => x.id === p)!.repoPath.split('/').pop()!;

  const task = (id: Id, projectId: Id, name: string, slug: string, minAgo: number, x: Partial<Task> = {}): Task => ({
    id,
    projectId,
    name,
    status: 'open',
    baseBranch: 'main',
    worktreePath: `${HOME}/.orchestrator/worktrees/${dirOf(projectId)}/${slug}`,
    branch: `task/${slug}`,
    codeBranch: `task/${slug}`,
    codeWorktreePath: `${HOME}/.orchestrator/worktrees/${dirOf(projectId)}/${slug}`,
    coderChatId: null,
    suggestedBy: null,
    reason: null,
    log: [{ at: ago(minAgo), level: 'info', text: `Fetched origin; started from origin/main.` }],
    createdAt: ago(minAgo),
    ...x,
  });
  const tasks: Task[] = [
    task('t-search', 'p-docs', 'Search page', 'search-page', 60, { coderChatId: 'c-ui', codeBranch: 'task/search-page-ui' }),
    task('t-links', 'p-docs', 'Check broken links', 'broken-links', 400, { status: 'done' }),
    task('t-totals', 'p-shop', 'Fix checkout totals', 'fix-checkout-totals', 50, { coderChatId: 'c-code' }),
    task('t-schema', 'p-shop', 'New order schema', 'new-order-schema', 40, { coderChatId: 'c-scode', merged: { head: 'a1', at: ago(2) } }),
    task('t-refund', 'p-shop', 'Refund rounding', 'refund-rounding', 3, {
      status: 'suggested',
      worktreePath: null,
      branch: null,
      codeBranch: null,
      codeWorktreePath: null,
      log: [],
      suggestedBy: 'c-fix',
      reason: 'Refunds use the same per-order rounding as checkout. Fix them in their own task.',
    }),
    task('t-retry', 'p-billing', 'Retry failed invoices', 'retry-failed-invoices', 30, { coderChatId: 'c-bcode' }),
  ];

  const modelOf: Record<Id, ModelInfo[]> = { 'acc-work': CLAUDE_MODELS, 'acc-personal': CLAUDE_MODELS, 'acc-gemini': GEMINI_MODELS };
  const chat = (
    id: Id,
    name: string,
    accountId: Id,
    projectId: Id,
    taskId: Id | null,
    parentId: Id | null,
    model: string,
    effort: Effort,
    state: ChatState,
    ctxPct: number,
    knows: string,
    x: Partial<Chat> = {},
  ): Chat => {
    const window = modelOf[accountId]!.find((m) => m.id === model)?.contextWindow ?? null;
    const t = tasks.find((k) => k.id === taskId);
    const gemini = accountId === 'acc-gemini';
    const active = state === 'working' || state === 'needs_permission' || state === 'waiting_for_chat';
    return {
      id,
      name,
      accountId,
      projectId,
      taskId,
      parentId,
      isCoder: false,
      model,
      effort,
      permissionMode: 'auto',
      cwd: t?.worktreePath ?? projects.find((p) => p.id === projectId)!.repoPath,
      sessionId: `demo-${id}`,
      state,
      waitingFor: null,
      step: null,
      quietSince: null,
      card: { knows, sendMe: 'One clear question or job per message.', asksUserFirst: 'Pushing or deleting files.' },
      contextTokens: window ? Math.round((window * ctxPct) / 100) : null,
      contextWindow: window,
      lastTurnAt: ago(active ? 1 : 25),
      warmUntil: gemini ? null : active ? later(4) : ago(20),
      openElsewhere: false,
      limitResetsAt: null,
      unread: false,
      openReason: null,
      commands: [
        { name: 'compact', description: 'Free up context by summarizing the conversation so far', hint: '<optional instructions>' },
        { name: 'review', description: 'Review the changes on this branch', hint: '' },
      ],
      imageInput: !gemini,
      createdAt: ago(60),
      removedAt: null,
      ...x,
    };
  };

  const helper = (id: string, parentId: string | null, name: string, kind: string, startedAgo: number, step: string | null): ChatAgent => ({
    id,
    parentId,
    callId: id,
    name,
    kind,
    state: step ? 'working' : 'done',
    step,
    startedAt: ago(startedAgo),
    endedAt: step ? null : ago(startedAgo - 1),
  });
  const chats: Chat[] = [
    // Docs site
    chat('c-lead', 'Docs lead', 'acc-personal', 'p-docs', 't-search', null, 'opus-5.5', 'high', 'working', 48, 'the whole search plan, the docs layout'),
    chat('c-ui', 'Search UI', 'acc-personal', 'p-docs', 't-search', 'c-lead', 'sonnet-5.5', 'high', 'working', 57, 'search components, keyboard shortcuts', {
      isCoder: true,
      agents: [
        helper('s1', null, 'Keyboard shortcuts', 'implementer', 9, 'Running a subagent'),
        helper('s4', 's1', 'Colour contrast', 'Explore', 6, null),
        helper('s5', 's1', 'Test the shortcuts', 'general-purpose', 5, 'Running a subagent'),
        helper('s6', 's5', 'Why Esc times out', 'Explore', 3, 'Searching the code'),
        helper('s7', null, 'Clear button', 'implementer', 2, 'Editing ClearButton.tsx'),
      ],
    }),
    chat('c-index', 'Index research', 'acc-personal', 'p-docs', 't-search', 'c-lead', 'opus-5.5', 'high', 'working', 46, 'how the index is built, deploy scripts', {
      step: { text: 'Running node --test test/index', since: ago(8) },
      agents: [helper('s2', null, 'Page renames', 'Explore', 12, null)],
      quietSince: ago(6),
    }),
    chat('c-skep', 'Skeptic', 'acc-gemini', 'p-docs', 't-search', 'c-lead', 'gemini-4-neon', 'xhigh', 'idle', 22, 'the first search plan'),
    chat('c-deploy', 'Deploy notes', 'acc-personal', 'p-docs', 't-search', 'c-lead', 'haiku-5.5', 'medium', 'crashed', 14, 'release steps', {
      openReason: 'A different kind of work. Deploy notes share nothing with the search code.',
    }),
    chat('c-style', 'Style guide', 'acc-personal', 'p-docs', null, null, 'opus-5.5', 'high', 'asked_you', 61, 'every wording decision so far'),
    chat('c-links', 'Link check', 'acc-personal', 'p-docs', 't-links', null, 'sonnet-5.5', 'medium', 'stopped', 20, 'the link checker'),
    // Shop API
    chat('c-fix', 'Checkout fix', 'acc-work', 'p-shop', 't-totals', null, 'opus-5.5', 'high', 'working', 41, 'checkout rules, coupon logic'),
    chat('c-code', 'Coder', 'acc-work', 'p-shop', 't-totals', 'c-fix', 'sonnet-5.5', 'high', 'needs_permission', 44, 'checkout code, checkout tests', {
      isCoder: true,
      permissionMode: 'manual',
    }),
    chat('c-review', 'Reviewer', 'acc-gemini', 'p-shop', 't-totals', 'c-fix', 'gemini-4-neon', 'high', 'account_limit', 12, 'this diff only', {
      openReason: 'Fresh eyes. The chat that wrote the fix should not review it.',
    }),
    chat('c-schema', 'Schema lead', 'acc-personal', 'p-shop', 't-schema', null, 'opus-5.5', 'high', 'working', 52, 'old schema, field plan', {
      agents: [
        helper('g1', null, 'Compare the layouts', 'general-purpose', 5, 'Running a subagent'),
        helper('g2', 'g1', 'Who reads the fields', 'Explore', 4, 'Running a subagent'),
        helper('g3', 'g2', 'Read the old reports', 'Explore', 2, 'Reading weekly.sql'),
      ],
    }),
    chat('c-research', 'Research', 'acc-gemini', 'p-shop', 't-schema', 'c-schema', 'gemini-4-neon', 'high', 'idle', 38, 'old schema'),
    chat('c-scode', 'Coder', 'acc-personal', 'p-shop', 't-schema', 'c-schema', 'sonnet-5.5', 'high', 'idle', 9, 'schema files', { isCoder: true }),
    chat('c-data', 'Payments data', 'acc-work', 'p-shop', null, null, 'sonnet-5.5', 'medium', 'idle', 27, 'payments tools, order fields', {
      needs: [{ id: 'need-1', what: 'Allow me to export the orders of last month', mergeOf: null, at: ago(4) }],
    }),
    // Billing worker
    chat('c-blead', 'Billing lead', 'acc-work', 'p-billing', 't-retry', null, 'opus-5.5', 'high', 'waiting_for_chat', 35, 'billing rules', {
      waitingFor: 'c-schema',
    }),
    chat('c-bcode', 'Coder', 'acc-personal', 'p-billing', 't-retry', 'c-blead', 'sonnet-5.5', 'high', 'working', 49, 'invoice reader', {
      isCoder: true,
      step: { text: 'Running pytest billing/tests', since: ago(3) },
      agents: [helper('s3', null, 'Guard empty fields', 'implementer', 19, 'Editing invoice_reader.py')],
    }),
    chat('c-brev', 'Reviewer', 'acc-gemini', 'p-billing', 't-retry', 'c-blead', 'gemini-4-neon', 'high', 'idle', 16, 'last diff'),
    // CLI tools
    chat('c-cli', 'CLI chat', 'acc-personal', 'p-cli', null, null, 'sonnet-5.5', 'medium', 'finished_unread', 18, 'config loader, parser', {
      unread: true,
      warmUntil: later(3),
    }),
  ];

  let mid = 0;
  const msg = (from: Id | 'user', to: Id | 'user', kind: MessageKind, text: string, minAgo: number, x: Partial<Message> = {}): Message => ({
    id: `m${++mid}`,
    from,
    to,
    kind,
    text,
    replyTo: null,
    status: kind === 'ask' ? 'answered' : 'delivered',
    reason: null,
    at: ago(minAgo),
    ...x,
  });

  const older: Message[] = [
    msg('c-fix', 'c-data', 'ask', 'Are coupon totals stored per line? I need to know before changing the rounding.', 120, {
      id: 'ask-coupon',
      reason: 'The only chat with the payments tools.',
    }),
    msg('c-data', 'c-fix', 'answer', 'Per line. The order total is a sum of the lines.', 116, { replyTo: 'ask-coupon' }),
    msg('c-schema', 'c-data', 'ask', 'How many orders have no currency? Only a rough count.', 100, { id: 'ask-currency', reason: 'It knows the order fields.' }),
    msg('c-data', 'c-schema', 'answer', 'About one in fifty. All of them are test orders.', 97, { replyTo: 'ask-currency' }),
    msg('c-lead', 'c-index', 'tell', 'Look at the deploy script too. The index is built there.', 90, { reason: 'It already read the build code.' }),
    msg('c-blead', 'c-bcode', 'tell', 'Start with the retry queue. Leave the reader for later.', 80, { reason: 'It wrote the queue.' }),
  ];
  mid = 100;

  const messages: Message[] = [
    msg('c-lead', 'c-ui', 'open_chat', 'Build the search page. A reader should find any page in two keystrokes.', 47, { reason: 'First work on the search page.' }),
    msg('c-lead', 'c-index', 'open_chat', 'Find out how the index is built today.', 46, { reason: 'First work on the index.' }),
    msg('c-lead', 'c-skep', 'open_chat', 'Attacks plans: says what breaks first, and why.', 31, { reason: 'Another model sees other problems.' }),
    msg('c-lead', 'c-skep', 'ask', SKEPTIC_ASK, 30, {
      id: 'ask-skep',
      summary: SKEPTIC_SUMMARY,
      reason: 'It knows the first version of the plan and runs on another model.',
    }),
    msg('c-skep', 'c-lead', 'answer', SKEPTIC_ANSWER, 26, { replyTo: 'ask-skep' }),
    msg('c-lead', 'c-deploy', 'open_chat', 'Write the deploy notes. Short enough to read before a release.', 20, {
      reason: 'A different kind of work. Deploy notes share nothing with the search code.',
    }),
    msg('c-lead', 'c-index', 'tell', 'Check the page-by-page update. Use the same shape as the full build.', 12, { reason: 'It read the index code an hour ago.' }),
    msg('c-ui', 'c-index', 'ask', 'What is in an index entry? I need the title and the path to show results.', 6, {
      id: 'ask-entry',
      status: 'delivered',
      summary: 'What does the index keep for each page? The results need the title and the path.',
      reason: 'It read how the index is built.',
    }),
    msg('c-fix', 'c-code', 'open_chat', 'Keep the coupon discount per line. Write a failing test first.', 38, { reason: 'First work on the checkout code.' }),
    msg('c-fix', 'c-code', 'tell', 'Also round per line, not per order. Same place in the code.', 14, { reason: 'Same files, already read.' }),
    msg('c-fix', 'c-review', 'open_chat', 'Review the fix. Look for totals we still get wrong.', 9, {
      reason: 'Fresh eyes. The chat that wrote the fix should not review it.',
    }),
    msg('c-fix', 'user', 'new_task', 'Refund rounding. Refunds use the same per-order rounding as checkout.', 3, {
      reason: 'Refunds use the same per-order rounding as checkout. Fix them in their own task.',
    }),
    msg('c-schema', 'c-research', 'open_chat', 'Reads the old schema.', 34, { reason: 'First look at the old schema.' }),
    msg('c-schema', 'c-research', 'ask', 'Read the old schema. List every field that other services read.', 33, {
      id: 'ask-old',
      summary: 'Which fields of the old schema do other services still use?',
      reason: 'It has the old schema open.',
    }),
    msg('c-research', 'c-schema', 'answer', '12 fields are read. Three of them only by the billing worker.', 21, { replyTo: 'ask-old' }),
    msg('c-schema', 'c-data', 'ask', 'Which fields are always filled? Check the live orders with the payments tools.', 11, {
      id: 'ask-filled',
      reason: 'It has the payments tools and knows the order fields.',
    }),
    msg('c-data', 'c-schema', 'answer', 'Four fields, always set. Total, currency, customer and created time.', 8, { replyTo: 'ask-filled' }),
    msg('c-blead', 'c-bcode', 'tell', 'Guard missing fields. Do not fail when a field is empty.', 19, { reason: 'It wrote the invoice reader.' }),
    msg('c-bcode', 'c-brev', 'ask', 'Check my change. Only the invoice reader changed.', 7, { id: 'ask-check', status: 'delivered' }),
    msg('c-blead', 'c-schema', 'ask', 'Which fields are safe? Invoices fail on empty fields. Which ones will the new schema always fill in?', 4, {
      id: 'ask-safe',
      status: 'delivered',
    }),
    msg('user', 'c-cli', 'user', 'Why does the CLI skip empty config files?', 15),
    msg('user', 'c-schema', 'user', 'task/new-order-schema was merged into main. "Merge the schema task" is done: go on.', 2, { byApp: true }),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const pair = (a: Id, b: Id, roundTrips: number): PairCount => (a < b ? { a, b, roundTrips } : { a: b, b: a, roundTrips });
  const pairs: PairCount[] = [
    pair('c-lead', 'c-skep', 1),
    pair('c-lead', 'c-index', 2),
    pair('c-schema', 'c-research', 1),
    pair('c-schema', 'c-data', 2),
    pair('c-fix', 'c-code', 2),
    pair('c-fix', 'c-data', 1),
  ];

  const rules: RuleSet[] = [
    {
      scope: { level: 'app' },
      allowedAccounts: null,
      allowedProviders: null,
      defaults: { accountId: 'acc-personal', model: 'sonnet-5.5', effort: 'high' },
      mayPublish: true,
      maxChatAgeMinutes: null,
      text: 'Write in plain English. Run the tests before you finish.',
    },
    {
      scope: { level: 'task', taskId: 't-retry' },
      allowedAccounts: null,
      allowedProviders: ['claude'],
      defaults: { accountId: null, model: null, effort: null },
      mayPublish: null,
      maxChatAgeMinutes: 240,
      text: '',
    },
  ];

  const state: AppState = {
    protocolVersion: PROTOCOL_VERSION,
    accounts,
    removedAccounts: [],
    limits,
    projects,
    tasks,
    chats,
    removedChats: [],
    messages,
    messagesHidden: older.length,
    pairs,
    rules,
    accountsFile: `${HOME}/Library/Application Support/Orchestrator/accounts.json`,
    ownScreen: { claude: false, gemini: false },
    loopBrake: true,
    apiKeySet: false,
  };

  // Transcripts: what each chat said and did. The cards read their current activity from these.
  const seqs: Record<Id, number> = {};
  const transcripts: EngineEvent[] = [];
  const say = (chatId: Id, minAgo: number, ...items: TranscriptItem[]) => {
    for (const item of items) {
      seqs[chatId] = (seqs[chatId] ?? 0) + 1;
      transcripts.push({ type: 'transcript', event: { chatId, seq: seqs[chatId]!, at: ago(minAgo), item } });
    }
  };
  const you = (text: string): TranscriptItem => ({ type: 'user_text', text, from: 'user' });
  const from = (chatId: Id, text: string): TranscriptItem => ({ type: 'user_text', text, from: chatId });
  const me = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const tool = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({
    type: 'tool_call',
    callId,
    name,
    input,
    subagentOf,
  });
  const done = (callId: string, text = 'ok', diffs?: FileDiff[]): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text, ...(diffs && { diffs }) });
  // An agent: the call that starts it (named as the agent), its start, and for one that is done its answer.
  const agent = (id: string, name: string, kind: string, prompt: string, by: string | null = null): TranscriptItem[] => [
    tool(id, 'Agent', { description: name, subagent_type: kind, prompt }, by),
    { type: 'subagent', callId: id, status: 'started', description: name, agentId: id, kind },
  ];
  const answered = (id: string, text: string): TranscriptItem[] => [{ type: 'subagent', callId: id, status: 'done', description: '', text }, done(id, text)];
  const end = (): TranscriptItem => ({ type: 'turn_end', costUsd: null, inputTokens: 12_400, outputTokens: 900 });

  say('c-lead', 50, you('Build the search page: the index, the UI and the deploy notes.'));
  say('c-lead', 10, me('Search UI and Index research are working. I keep giving each one the work it already knows.'), end());
  say('c-lead', 1, me('Planning the next step.'));
  say('c-ui', 47, from('c-lead', 'Build the search page. A reader should find any page in two keystrokes.'));
  say('c-ui', 20, me('The page works. I am adding keyboard shortcuts now.'));
  say('c-ui', 9, ...agent('s1', 'Keyboard shortcuts', 'implementer', 'Add two shortcuts to the search page: `/` puts the cursor into the box, `Esc` empties it. Keep the ones of the browser. Write tests.'));
  say('c-ui', 8, tool('s1-r', 'Read', { file_path: 'src/search/SearchBox.tsx' }, 's1'), done('s1-r', 'export function SearchBox() {'));
  say('c-ui', 7, tool('e1', 'Edit', { file_path: 'src/search/SearchBox.tsx' }, 's1'), done('e1', 'updated', [
    { path: 'src/search/SearchBox.tsx', created: false, truncated: false, hunks: [{ oldStart: 12, newStart: 12, lines: [' useEffect(() => {', "-  box.current?.focus();", "+  const keys = (e: KeyboardEvent) => e.key === '/' && box.current?.focus();", "+  addEventListener('keydown', keys);"] }] },
  ]));
  say('c-ui', 6, ...agent('s4', 'Colour contrast', 'Explore', 'Is the marked result readable in the dark theme? Give the ratio.', 's1'));
  say('c-ui', 5, ...agent('s5', 'Test the shortcuts', 'general-purpose', 'Write tests for both shortcuts and run them until they pass.', 's1'), ...answered('s4', 'Yes: 7.2 to 1.'));
  say('c-ui', 4, tool('s5-t', 'Bash', { command: 'npm test -- shortcuts' }, 's5'), { type: 'tool_result', callId: 's5-t', ok: false, text: 'FAIL  test/shortcuts.test.ts\n  Esc empties the box: timed out' });
  say('c-ui', 3, ...agent('s6', 'Why Esc times out', 'Explore', 'The test "Esc empties the box" times out. Find out who else listens to Esc.', 's5'), tool('s6-g', 'Grep', { pattern: "key === 'Escape'" }, 's6'));
  say('c-ui', 2, ...agent('s7', 'Clear button', 'implementer', 'Put a small button into the box that empties it.'), tool('s7-e', 'Edit', { file_path: 'src/search/ClearButton.tsx' }, 's7'));
  say('c-index', 46, from('c-lead', 'Find out how the index is built today.'), me('It is rebuilt in full on every deploy.'), end());
  say('c-index', 12, from('c-lead', 'Check the page-by-page update. Use the same shape as the full build.'), ...agent('s2', 'Page renames', 'Explore', 'What happens to the index when a page is renamed?'), ...answered('s2', 'Nothing: the old entry stays until the next full build.'));
  say('c-index', 1, tool('g1', 'Grep', { pattern: 'buildIndex' }));
  say('c-skep', 30, from('c-lead', `[From chat "Docs lead", project Docs site, account Claude Personal]\n${USER_LINE}${SKEPTIC_SUMMARY}\n${SKEPTIC_ASK}`));
  say('c-skep', 26, me(SKEPTIC_ANSWER), end());
  say('c-deploy', 20, from('c-lead', 'Write the deploy notes. Short enough to read before a release.'));
  say('c-deploy', 18, { type: 'error', text: 'The CLI stopped unexpectedly (exit code 1).' });
  say('c-style', 40, you('The error pages read too harsh.'));
  say('c-style', 5, me('Every error page now says what happened and what to do next. One question before the 404 page.'), {
    type: 'question',
    requestId: 'q-style',
    questions: [
      {
        question: 'Which tone do you want for the 404 page?',
        header: 'Tone',
        options: [
          { label: 'Plain', description: 'Says what happened and links home' },
          { label: 'Playful', description: 'A light line, then the same links' },
        ],
        multiSelect: false,
      },
    ],
  });
  say('c-links', 380, you('Find broken links in the docs.'), me('Finished. Four links were broken and are fixed.'), end());
  say('c-fix', 45, you('Totals are off by a cent when a coupon is applied. Find out why and fix it.'));
  say('c-fix', 12, me('The Coder fixed it. I gave the second bug to the same chat, because it had already read those files. The review goes to a fresh chat.'), end());
  say('c-fix', 1, me('Reading the review.'));
  say('c-code', 38, from('c-fix', 'Keep the coupon discount per line. Write a failing test first.'), tool('k1', 'Bash', { command: 'npm test -- totals' }), {
    type: 'tool_result',
    callId: 'k1',
    ok: false,
    text: ['FAIL  test/totals.test.ts', '  coupon on two lines: expected 18.49, got 18.50', ...Array.from({ length: 12 }, (_, i) => `  ok ${i + 1}`), 'Tests: 1 failed, 12 passed'].join('\n'),
  });
  say('c-code', 34, tool('k2', 'Edit', { file_path: 'src/checkout/totals.ts' }), done('k2', 'updated', [demoDiff('task/fix-checkout-totals', 'src/checkout/totals.ts')]), me('Done, with a test.'), end());
  say('c-code', 14, from('c-fix', 'Also round per line, not per order. Same place in the code.'));
  say('c-code', 2, me('Same files, so I only changed two lines. I need your permission to run the tests.'), {
    type: 'permission_request',
    requestId: 'perm-1',
    tool: 'Bash',
    input: { command: 'npm test -- checkout' },
  });
  say('c-review', 9, from('c-fix', 'Review the fix. Look for totals we still get wrong.'), tool('r1', 'Read', { file_path: 'src/checkout/totals.ts' }), done('r1'));
  say('c-review', 8, { type: 'error', text: 'The Gemini account reached its five-hour limit.' });
  say('c-schema', 35, you('Plan the new order schema. Ask Payments data for anything that needs the payments tools.'));
  say('c-schema', 5, me('Comparing two field layouts.'), ...agent('g1', 'Compare the layouts', 'general-purpose', 'Compare the flat and the nested field layout. Which one breaks fewer readers?'));
  say('c-schema', 4, ...agent('g2', 'Who reads the fields', 'Explore', 'List every service that reads an order field.', 'g1'));
  say('c-schema', 2, ...agent('g3', 'Read the old reports', 'Explore', 'Do the old reports read order fields?', 'g2'), tool('g3-r', 'Read', { file_path: 'reports/weekly.sql' }, 'g3'));
  say('c-research', 33, from('c-schema', 'Read the old schema. List every field that other services read.'));
  say('c-research', 21, me('12 fields are read. Three of them only by the billing worker.'), end());
  say('c-scode', 30, me('Waiting for the plan.'), end());
  say('c-data', 11, from('c-schema', 'Which fields are always filled? Check the live orders with the payments tools.'));
  say('c-data', 8, me('Four fields, always set: total, currency, customer and created time.'), end());
  say('c-blead', 25, you('Invoices fail when a field is missing. Ask Shop API which fields are always set.'));
  say('c-blead', 4, me('Asked Schema lead in Shop API which fields are safe.'), tool('a1', 'mcp__orchestrator__ask', { to: 'Schema lead' }));
  say('c-bcode', 19, from('c-blead', 'Guard missing fields. Do not fail when a field is empty.'), ...agent('s3', 'Guard empty fields', 'implementer', 'Make the invoice reader skip empty fields. One test for each field.'));
  say('c-bcode', 1, tool('e2', 'Edit', { file_path: 'billing/invoice_reader.py' }, 's3'));
  say('c-brev', 7, from('c-bcode', 'Check my change. Only the invoice reader changed.'), me('No open notes.'), end());
  say('c-cli', 15, you('Why does the CLI skip empty config files?'));
  say('c-cli', 13, me('The loader stops at the first missing key, so empty files never reach the parser.'), end());

  // Live steps. Chats and messages here are rebased by the demo engine when played.
  const base = (id: Id) => chats.find((c) => c.id === id)!;
  const as = (id: Id, state: ChatState): EngineEvent => ({ type: 'chat', chat: { ...base(id), state, lastTurnAt: ago(0) } });
  const m = (from: Id, to: Id, kind: MessageKind, text: string, reason: string | null = null, x: Partial<Message> = {}): EngineEvent => ({
    type: 'message',
    message: { id: `live${++mid}`, from, to, kind, text, replyTo: null, status: 'delivered', reason, at: ago(0), ...x },
  });
  const t = (chatId: Id, item: TranscriptItem): EngineEvent => ({ type: 'transcript', event: { chatId, seq: 0, at: ago(0), item } });

  const live: EngineEvent[][] = [
    [
      m('c-schema', 'c-data', 'ask', 'Is the currency always set? Check it with the payments tools, please.', 'It has the payments tools and knows the order fields.', { id: 'live-currency' }),
      as('c-data', 'working'),
      t('c-data', tool('live-q', 'mcp__payments__query', { table: 'orders' })),
    ],
    [m('c-data', 'c-schema', 'answer', 'Currency can be empty. About one order in fifty has none.', null, { replyTo: 'live-currency' }), as('c-data', 'idle'), t('c-data', me('Currency can be empty in about one order in fifty.'))],
    [m('c-lead', 'c-ui', 'tell', 'Make the results calmer. Fewer colours until something is selected.', 'It built the search UI and knows the code.'), as('c-ui', 'working')],
    [m('c-index', 'c-ui', 'answer', 'Title, path and a short summary. All three are in every entry.', null, { replyTo: 'ask-entry' })],
    [
      m('c-schema', 'c-scode', 'tell', 'Start with four fields. Total, currency, customer and created time.', 'It already opened the schema files.'),
      as('c-scode', 'working'),
      t('c-scode', me('Adding the required fields.')),
    ],
    [m('c-lead', 'c-skep', 'ask', 'Check the index plan. Same question as before: what breaks first?', 'It attacked the first plan and remembers it.', { id: 'live-index' }), as('c-skep', 'working'), t('c-skep', me('Reading the index plan.'))],
    [m('c-skep', 'c-lead', 'answer', 'One gap. Nobody rebuilds the index when a page is renamed.', null, { replyTo: 'live-index' }), as('c-skep', 'idle'), t('c-skep', me('One gap: nobody rebuilds the index when a page is renamed.'))],
    [m('c-brev', 'c-bcode', 'answer', 'Looks good. One small note on an unused check.', null, { replyTo: 'ask-check' })],
    [m('c-schema', 'c-blead', 'answer', 'Four fields are safe. Total, currency, customer and created time are always filled in.', null, { replyTo: 'ask-safe' }), as('c-blead', 'working'), t('c-blead', me('Passing the safe fields to the Coder.'))],
    [m('c-bcode', 'c-blead', 'tell', 'Invoice reader is done. It no longer fails on empty fields.'), as('c-scode', 'idle')],
  ];

  const existing: Record<Id, ExistingChat[]> = {
    'acc-work': [
      { accountId: 'acc-work', sessionId: 'ex-1', cwd: `${HOME}/code/shop-api`, title: 'Why are refunds slow on Mondays?', model: 'opus-5.5', lastUsedAt: ago(60 * 26), openElsewhere: false, branch: 'main' },
      { accountId: 'acc-work', sessionId: 'ex-2', cwd: `${HOME}/code/billing-worker`, title: 'Plan the invoice retry queue', model: 'claude-sonnet-5-5', lastUsedAt: ago(35), openElsewhere: true, branch: 'feat/retry-backoff' },
    ],
    'acc-personal': [
      { accountId: 'acc-personal', sessionId: 'ex-3', cwd: `${HOME}/code/docs-site`, title: 'Draft the docs navigation', model: 'opus-5.5', lastUsedAt: ago(60 * 5), openElsewhere: false, branch: 'main' },
      { accountId: 'acc-personal', sessionId: 'ex-4', cwd: `${HOME}/code/cli-tools`, title: 'Make the config loader accept YAML', model: 'sonnet-5.5', lastUsedAt: ago(60 * 50), openElsewhere: false, branch: 'feat/yaml' },
    ],
    'acc-gemini': [
      { accountId: 'acc-gemini', sessionId: 'ex-5', cwd: `${HOME}/code/docs-site`, title: 'Review the search plan', model: 'gemini-4-neon', lastUsedAt: ago(60 * 3), openElsewhere: false, branch: 'main' },
    ],
  };

  return { events: [{ type: 'snapshot', state }, ...transcripts], live, older, existing };
}
