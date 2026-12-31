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
  type FinishBlocker,
  type FileDiff,
  type Id,
  type MergeState, PullSaid,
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
import { UNHEARD_SETTING } from './unheard-day';

const MIN = 60_000;
export const HOME = '/Users/demo';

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
  tick?(chats: Chat[], step: number): Chat[]; // the chats that changed by the next step
  stream?: { everyMs: number; next(app: AppState, n: number): EngineEvent }; // instead of both, also while the window is hidden, as the engine does
  older: Message[]; // what get_messages returns: the messages the snapshot left out
  existing: Record<Id, ExistingChat[]>; // what list_existing_chats returns, per account
  lookedAt?: string; // when its user last looked
  looksMs?: number; // who_heard has read only some of the chats at first, and all of them after so long (heard-day.ts)
  ready?: Id[]; // the only tasks with work to merge; missing: every one has some
  pulls?: Record<Id, PullSaid>; // what GitHub says of the pull requests of tasks (pull-day.ts)
  keeps?: Record<Id, FinishBlocker>; // what Finish finds in a task that would be lost (both-day.ts)
  screens?: Record<Id, (cols: number, rows: number) => string>; // what the terminals of chats show (claude-screen.ts); of the others one line that says that no CLI runs
  merges?: Record<Id, Partial<MergeState>>; // where the branches of tasks stand, when a day says so (task-days.ts)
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
    project('p-web', 'Web app', 'web-app'),
    project('p-ai', 'AI agent', 'ai-agent'),
    project('p-docs', 'Docs', 'docs'),
    project('p-cli', 'CLI', 'cli'),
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
    task('t-dark', 'p-web', 'Add dark mode', 'add-dark-mode', 50, { coderChatId: 'c-code' }),
    task('t-login', 'p-web', 'Fix flaky login test', 'fix-flaky-login-test', 400, { status: 'done' }),
    task('t-tokens', 'p-ai', 'Cut token cost', 'cut-token-cost', 60, { coderChatId: 'c-tcode', codeBranch: 'task/cut-token-cost-cache' }),
    task('t-evals', 'p-ai', 'Add evals for tool calls', 'add-evals-for-tool-calls', 40, { coderChatId: 'c-ecode', merged: { head: 'a1', at: ago(2) } }),
    task('t-docs', 'p-docs', 'Update quickstart', 'update-quickstart', 30, { coderChatId: 'c-dcode' }),
    task('t-react', 'p-docs', 'Upgrade React', 'upgrade-react', 3, {
      status: 'suggested',
      worktreePath: null,
      branch: null,
      codeBranch: null,
      codeWorktreePath: null,
      log: [],
      suggestedBy: 'c-dlead',
      reason: 'The docs site is still on React 18. Upgrade it in its own task.',
    }),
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
    // Web app
    chat('c-lead', 'Lead', 'acc-work', 'p-web', 't-dark', null, 'opus-5.5', 'high', 'working', 41, 'theme tokens, component layout'),
    chat('c-code', 'UI engineer', 'acc-personal', 'p-web', 't-dark', 'c-lead', 'sonnet-5.5', 'high', 'working', 44, 'theme.ts, button styles', {
      isCoder: true,
      agents: [helper('s-theme', null, 'Find every use of theme.ts', 'Explore', 14, null)],
    }),
    chat('c-review', 'Reviewer', 'acc-gemini', 'p-web', 't-dark', 'c-lead', 'gemini-4-neon', 'high', 'idle', 18, 'dark mode diff', {
      openReason: 'Fresh eyes. The chat that wrote the code should not review it.',
    }),
    chat('c-guide', 'Codebase guide', 'acc-work', 'p-web', null, null, 'sonnet-5.5', 'medium', 'idle', 27, 'project layout, theme storage, auth flow'),
    chat('c-login', 'Debugger', 'acc-personal', 'p-web', 't-login', null, 'sonnet-5.5', 'medium', 'stopped', 20, 'login tests, fake timers'),
    // AI agent
    chat('c-tlead', 'Lead', 'acc-work', 'p-ai', 't-tokens', null, 'opus-5.5', 'high', 'working', 48, 'token budget, prompt cache plan'),
    chat('c-tcode', 'Implementer', 'acc-work', 'p-ai', 't-tokens', 'c-tlead', 'sonnet-5.5', 'high', 'needs_permission', 57, 'prompt builder, cache headers', {
      isCoder: true,
      permissionMode: 'manual',
      agents: [
        helper('s1', null, 'Cache system prompt', 'implementer', 9, 'Running a subagent'),
        helper('s4', 's1', 'Measure cache hits', 'Explore', 6, null),
        helper('s5', 's1', 'Test cache headers', 'general-purpose', 5, 'Running a subagent'),
        helper('s6', 's5', 'Why tool order shifts', 'Explore', 3, 'Searching the code'),
        helper('s7', null, 'Trim tool schemas', 'implementer', 2, 'Editing src/agent/cache.ts'),
      ],
    }),
    chat('c-tres', 'Researcher', 'acc-personal', 'p-ai', 't-tokens', 'c-tlead', 'opus-5.5', 'high', 'idle', 38, 'token traces, tool schemas', {
      agents: [helper('s2', null, 'Check tool descriptions', 'Explore', 12, null)],
    }),
    chat('c-tskep', 'Skeptic', 'acc-gemini', 'p-ai', 't-tokens', 'c-tlead', 'gemini-4-neon', 'xhigh', 'account_limit', 22, 'the prompt cache plan', {
      openReason: 'Another model spots other failure modes.',
    }),
    chat('c-elead', 'Eval lead', 'acc-personal', 'p-ai', 't-evals', null, 'opus-5.5', 'high', 'working', 52, 'eval suite, tool mocks', {
      agents: [
        helper('g1', null, 'Compare grading prompts', 'general-purpose', 5, 'Running a subagent'),
        helper('g2', 'g1', 'Check failing cases', 'Explore', 4, 'Running a subagent'),
        helper('g3', 'g2', 'Read trace 14', 'Explore', 2, 'Reading evals/traces/14.json'),
      ],
    }),
    chat('c-ecode', 'Eval engineer', 'acc-personal', 'p-ai', 't-evals', 'c-elead', 'sonnet-5.5', 'high', 'idle', 11, 'eval runner, fixtures', { isCoder: true }),
    chat('c-erev', 'Reviewer', 'acc-gemini', 'p-ai', 't-evals', 'c-elead', 'gemini-4-neon', 'high', 'idle', 16, 'eval cases'),
    chat('c-traces', 'Trace guide', 'acc-work', 'p-ai', null, null, 'sonnet-5.5', 'medium', 'idle', 25, 'eval logs, token traces', {
      needs: [{ id: 'need-1', what: 'Set EVAL_API_KEY in .env so I can run the live eval set', mergeOf: null, at: ago(4) }],
    }),
    chat('c-cguide', 'Code guide', 'acc-personal', 'p-ai', null, null, 'sonnet-5.5', 'medium', 'idle', 32, 'agent architecture, tool registry, runner mocks'),
    // Docs
    chat('c-dlead', 'Docs lead', 'acc-personal', 'p-docs', 't-docs', null, 'opus-5.5', 'high', 'waiting_for_chat', 35, 'quickstart guide, CLI flags', {
      waitingFor: 'c-elead',
    }),
    chat('c-dcode', 'Implementer', 'acc-personal', 'p-docs', 't-docs', 'c-dlead', 'sonnet-5.5', 'high', 'working', 46, 'quickstart.md, code samples', {
      isCoder: true,
      step: { text: 'Running npm run check-links', since: ago(8) },
      agents: [helper('s3', null, 'Check code samples', 'Explore', 19, null)],
      quietSince: ago(6),
    }),
    chat('c-dedit', 'Writer', 'acc-personal', 'p-docs', 't-docs', 'c-dlead', 'haiku-5.5', 'medium', 'crashed', 14, 'release notes', {
      openReason: 'A different kind of work. Release notes share nothing with the quickstart.',
    }),
    chat('c-style', 'Style guide', 'acc-personal', 'p-docs', null, null, 'opus-5.5', 'high', 'asked_you', 61, 'docs tone, wording rules'),
    // CLI
    chat('c-out', 'Config migration', 'acc-work', 'p-cli', null, null, 'opus-5.5', 'high', 'working', 33, 'YAML config, migration script', {
      openElsewhere: true,
      warmUntil: null,
      step: { text: 'Running npm test -- config', since: ago(0.4) },
      called: [{ accountId: 'acc-gemini', sessionId: 'ex-5', title: 'Review the eval rubric' }],
    }),
    chat('c-cli', 'CLI helper', 'acc-personal', 'p-cli', null, null, 'sonnet-5.5', 'medium', 'finished_unread', 18, 'config loader, flag parser', {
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
    msg('c-lead', 'c-guide', 'ask', 'Where is the theme stored?', 120, {
      id: 'ask-theme',
      reason: 'It knows the project layout.',
    }),
    msg('c-guide', 'c-lead', 'answer', 'The theme lives in src/theme.ts and is saved in localStorage under app-theme.', 116, { replyTo: 'ask-theme' }),
    msg('c-elead', 'c-traces', 'ask', 'How many tool-call traces fail on timeout? Only a rough count.', 100, {
      id: 'ask-timeouts',
      reason: 'It reads the eval logs.',
    }),
    msg('c-traces', 'c-elead', 'answer', 'About one in forty. Most of them hit the search tool.', 97, { replyTo: 'ask-timeouts' }),
    msg('c-tlead', 'c-tres', 'tell', 'Check the system prompt too. Half the tokens may sit there.', 90, {
      reason: 'It already read the token traces.',
    }),
    msg('c-dlead', 'c-dcode', 'tell', 'Start with the install commands. Leave the examples for later.', 80, {
      reason: 'It owns quickstart.md.',
    }),
  ];
  mid = 100;

  const messages: Message[] = [
    // Web app: one clean line inside Add dark mode between UI engineer and Reviewer
    msg('c-code', 'c-review', 'ask', 'Review the diff: colours only.', 14, {
      id: 'ask-diff',
      reason: 'Fresh eyes on the theme diff.',
    }),
    msg('c-review', 'c-code', 'answer', 'Contrast on disabled buttons is too low.', 9, { replyTo: 'ask-diff' }),
    msg('c-code', 'c-review', 'ask', 'Fixed, look again.', 3, {
      id: 'ask-recheck',
      status: 'delivered',
      reason: 'Same reviewer, same diff.',
    }),
    // AI agent
    msg('c-tlead', 'c-tcode', 'open_chat', 'Add prompt caching for the system prompt and tool schemas. Write a failing test first.', 47, {
      reason: 'First work on the prompt builder.',
    }),
    msg('c-tlead', 'c-tres', 'open_chat', 'Find where most input tokens go across recent runs.', 46, {
      reason: 'First look at the token traces.',
    }),
    msg('c-tlead', 'c-tskep', 'open_chat', 'Attacks plans: says what breaks first, and why.', 31, {
      reason: 'Another model spots other failure modes.',
    }),
    msg('c-tlead', 'c-tskep', 'ask', SKEPTIC_ASK, 30, {
      id: 'ask-skep',
      summary: SKEPTIC_SUMMARY,
      reason: 'It knows the first version of the plan and runs on another model.',
    }),
    msg('c-tskep', 'c-tlead', 'answer', SKEPTIC_ANSWER, 26, { replyTo: 'ask-skep' }),
    msg('c-tlead', 'c-tcode', 'tell', 'Sort tool names before caching. Otherwise the cache misses every turn.', 14, {
      reason: 'Same files, already open.',
    }),
    msg('c-tcode', 'c-tres', 'ask', 'Which tool schema is the largest? I want to trim that one first.', 8, {
      id: 'ask-schema',
      status: 'delivered',
      summary: 'Which tool schema uses the most tokens?',
      reason: 'It already profiled the tool schemas.',
    }),
    msg('c-ecode', 'c-erev', 'ask', 'Check the new tool mock cases. Only evals/tools.test.ts changed.', 7, {
      id: 'ask-evals',
      status: 'delivered',
    }),
    msg('c-elead', 'c-traces', 'ask', 'Which tool calls fail most often in recent traces?', 11, {
      id: 'ask-fails',
      reason: 'It has the eval logs open.',
    }),
    msg('c-traces', 'c-elead', 'answer', 'Three tools: read_file on missing paths, grep with bad regex, and slow web fetches.', 6, {
      replyTo: 'ask-fails',
    }),
    msg('c-tres', 'c-traces', 'ask', 'What is the median input prompt size across recent traces?', 9, {
      id: 'ask-size',
      reason: 'It reads the token traces.',
    }),
    msg('c-traces', 'c-tres', 'answer', '18.4k tokens per turn; 41% is tool schemas.', 5, {
      replyTo: 'ask-size',
    }),
    msg('c-ecode', 'c-cguide', 'ask', 'How does the runner mock tool calls in tests?', 7, {
      id: 'ask-mock',
      reason: 'It knows the agent codebase.',
    }),
    msg('c-cguide', 'c-ecode', 'answer', 'The runner takes its mocks from a map: pass one to createRunner, as evals/stub.ts does.', 4, {
      replyTo: 'ask-mock',
    }),
    msg('c-tlead', 'c-cguide', 'ask', 'Where are tool schemas registered before a turn?', 36, {
      id: 'ask-reg',
      reason: 'It knows the agent codebase.',
    }),
    msg('c-cguide', 'c-tlead', 'answer', 'Tool schemas are registered in src/agent/registry.ts, once at startup.', 33, {
      replyTo: 'ask-reg',
    }),
    msg('user', 'c-elead', 'user', 'task/add-evals-for-tool-calls was merged into main. "Merge the evals task" is done: go on.', 2, { byApp: true }),
    // Docs & cross-project ask to AI agent
    msg('c-dlead', 'c-dedit', 'open_chat', 'Write the release notes. Short enough to read before an upgrade.', 20, {
      reason: 'A different kind of work. Release notes share nothing with the quickstart.',
    }),
    msg('c-dlead', 'c-dcode', 'tell', 'Update the quickstart examples to the new --model flag.', 19, {
      reason: 'It owns quickstart.md.',
    }),
    msg('c-dlead', 'c-elead', 'ask', 'Which env var sets the model in the new eval runner? The quickstart still lists the old one.', 12, {
      id: 'ask-env',
      status: 'delivered',
    }),
    msg('c-dlead', 'user', 'new_task', 'Upgrade React. The docs site is still on React 18.', 3, {
      reason: 'The docs site is still on React 18. Upgrade it in its own task.',
    }),
    // CLI
    msg('user', 'c-cli', 'user', 'Why does the CLI skip empty config files?', 15),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const pair = (a: Id, b: Id, roundTrips: number): PairCount => (a < b ? { a, b, roundTrips } : { a: b, b: a, roundTrips });
  const pairs: PairCount[] = [
    pair('c-code', 'c-review', 1),
    pair('c-lead', 'c-guide', 1),
    pair('c-tlead', 'c-tskep', 1),
    pair('c-tlead', 'c-tcode', 2),
    pair('c-elead', 'c-traces', 2),
    pair('c-tres', 'c-traces', 1),
    pair('c-tlead', 'c-cguide', 1),
    pair('c-ecode', 'c-cguide', 1),
    pair('c-dlead', 'c-dcode', 1),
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
      scope: { level: 'task', taskId: 't-docs' },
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
    ownScreen: { claude: false, gemini: false, local: false, grok: false, codex: false },
    grokOn: false,
    codexOn: false,
    loopBrake: true,
    showOpenChats: true,
    watches: true,
    unheard: UNHEARD_SETTING,
    openWith: { editors: [{ id: 'vscode', name: 'VS Code' }, { id: 'zed', name: 'Zed' }], terminals: [{ id: 'iterm', name: 'iTerm' }, { id: 'terminal', name: 'Terminal' }], editor: 'vscode', terminal: 'iterm' },
    apiKeySet: false,
    use: {
      chats: [],
      accounts: [],
      tasks: [
        { taskId: 't-dark', today: { tokens: { input: 1_240_000, output: 86_000, cached: 14_200_000 }, agents: 7, workMs: 96 * MIN }, week: { tokens: { input: 3_900_000, output: 240_000, cached: 41_000_000 }, workMs: 310 * MIN }, shares: [{ accountId: 'acc-work', week: 9, fiveHours: 21 }] },
        { taskId: 't-tokens', today: { tokens: { input: 620_000, output: 31_000, cached: null }, gaps: true, workMs: 58 * MIN }, week: { tokens: { input: 620_000, output: 31_000, cached: null }, gaps: true, workMs: 58 * MIN }, shares: [] },
      ],
    },
    progress: [
      { taskId: 't-dark', last: { at: ago(4), kind: 'file', text: 'theme.ts' }, stalled: null },
      { taskId: 't-tokens', last: { at: ago(44), kind: 'commit', text: 'Cache the tool list' }, stalled: { since: ago(44), why: 'Lead ran the same command 14 times with the same result: npm test' } },
    ],
    setup: {
      completedAt: null,
      openedAt: null,
      chatsCrossAccount: true,
      accounts: {
        'acc-work': {
          accountId: 'acc-work',
          isSecondary: false,
          folder: '~/.claude',
          primaryFolder: '~/.claude',
          settings: { on: false, linkedAlready: false },
          tools: { on: false, linkedAlready: false },
          sessions: { on: false, linkedAlready: false },
          otherChats: { on: false, status: 'own', file: '~/.claude/CLAUDE.md' },
          separate: false,
          group: 'default',
          decidedAt: null,
          unansweredCapabilities: [],
          needsReview: false,
          hasPreShare: false,
        },
        'acc-personal': {
          accountId: 'acc-personal',
          isSecondary: true,
          folder: '~/.claude-personal',
          primaryFolder: '~/.claude',
          settings: { on: false, linkedAlready: false },
          tools: { on: false, linkedAlready: false },
          sessions: { on: true, linkedAlready: true },
          otherChats: { on: false, status: 'own', file: '~/.claude-personal/CLAUDE.md' },
          separate: false,
          group: 'default',
          decidedAt: null,
          unansweredCapabilities: [],
          needsReview: false,
          hasPreShare: false,
        },
        'acc-gemini': {
          accountId: 'acc-gemini',
          isSecondary: false,
          folder: '~/.gemini',
          primaryFolder: '~/.gemini',
          settings: { on: false, linkedAlready: false },
          tools: { on: false, linkedAlready: false },
          sessions: { on: false, linkedAlready: false },
          separate: false,
          group: 'default',
          decidedAt: null,
          unansweredCapabilities: [],
          needsReview: false,
          hasPreShare: false,
        },
      },
    },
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

  // Web app transcripts
  say('c-lead', 45, you('Add dark mode to the web app. Keep colours in theme.ts and check contrast.'));
  say('c-lead', 12, me('UI engineer updated the theme tokens and fixed disabled button contrast. Reviewer is checking the diff on Gemini.'), end());
  say('c-lead', 1, me('Dark mode works on every page. One contrast fix is with Reviewer for a second look.'));
  say('c-code', 38, from('c-lead', 'Add dark mode tokens in src/theme.ts and wire the toggle.'));
  say('c-code', 18, ...agent('s-theme', 'Find every use of theme.ts', 'Explore', 'Find every file that imports theme.ts or hardcodes button colours.'), ...answered('s-theme', '14 files import theme.ts. Only Button.tsx hardcodes a grey hex.'));
  say('c-code', 15, tool('w1', 'Edit', { file_path: 'src/theme.ts' }), done('w1', 'updated', [demoDiff('task/add-dark-mode', 'src/theme.ts')]), me('Done, sent the diff to Reviewer.'), end());
  say('c-code', 9, from('c-review', 'Contrast on disabled buttons is too low.'));
  say('c-code', 4, tool('w2', 'Edit', { file_path: 'src/components/Button.tsx' }), done('w2', 'updated'), tool('w3', 'Bash', { command: 'npm test -- theme' }), done('w3', 'Tests: 14 passed'));
  say('c-code', 3, me('Fixed disabled button contrast and sent it back to Reviewer.'));
  say('c-review', 14, from('c-code', 'Review the diff: colours only.'), tool('r1', 'Read', { file_path: 'src/theme.ts' }), done('r1'), me('Contrast on disabled buttons is too low.'), end());
  say('c-review', 3, from('c-code', 'Fixed, look again.'));
  say('c-guide', 120, from('c-lead', 'Where is the theme stored?'));
  say('c-guide', 116, me('The theme lives in src/theme.ts and is saved in localStorage under app-theme.'), end());
  say('c-login', 390, you('Fix the flaky login test. It fails when the token expires mid-run.'));
  say('c-login', 385, tool('l1', 'Bash', { command: 'npm test -- login' }), {
    type: 'tool_result',
    callId: 'l1',
    ok: false,
    text: ['FAIL  test/login.test.ts', '  refreshes expired token: expected 200, got 401', ...Array.from({ length: 8 }, (_, i) => `  ok ${i + 1}`), 'Tests: 1 failed, 8 passed'].join('\n'),
  });
  say('c-login', 380, tool('l2', 'Edit', { file_path: 'test/login.test.ts' }), done('l2', 'updated'), me('The flaky login test is fixed with fake timers. Ran npm test -- login 20 times, all green.'), end());

  // AI agent transcripts
  say('c-tlead', 50, you('Cut token cost by half without hurting eval scores.'));
  say('c-tlead', 10, me('Implementer is adding prompt caching and trimming schemas. Skeptic reviewed the plan on Gemini.'), end());
  say('c-tlead', 1, me('The sorted prefix lifts cache hits from 0% to 78%. I compare the eval scores before and after now.'));
  say('c-tcode', 47, from('c-tlead', 'Add prompt caching for the system prompt and tool schemas. Write a failing test first.'));
  say('c-tcode', 20, me('Sorting tool definitions now so the prompt prefix stays stable.'));
  say('c-tcode', 9, ...agent('s1', 'Cache system prompt', 'implementer', 'Add a cache breakpoint after the system prompt and sorted tool definitions. Write tests.'));
  say('c-tcode', 8, tool('s1-r', 'Read', { file_path: 'src/agent/prompt.ts' }, 's1'), done('s1-r', 'export function buildSystemPrompt() {'));
  say('c-tcode', 7, tool('e1', 'Edit', { file_path: 'src/agent/prompt.ts' }, 's1'), done('e1', 'updated', [
    { path: 'src/agent/prompt.ts', created: false, truncated: false, hunks: [{ oldStart: 12, newStart: 12, lines: [' export function buildSystemPrompt(tools: ToolDef[]) {', '-  const ordered = tools;', '+  const ordered = [...tools].sort((a, b) => a.name.localeCompare(b.name));', '+  return withCacheControl(SYSTEM_TEXT, ordered);'] }] },
  ]));
  say('c-tcode', 6, ...agent('s4', 'Measure cache hits', 'Explore', 'Replay 20 traces with the sorted prefix. What is the cache hit rate?', 's1'));
  say('c-tcode', 5, ...agent('s5', 'Test cache headers', 'general-purpose', 'Write tests for stable prompt prefixes and run them until they pass.', 's1'), ...answered('s4', 'Hit rate jumps from 0% to 78%.'));
  say('c-tcode', 4, tool('s5-t', 'Bash', { command: 'npm test -- cache' }, 's5'), { type: 'tool_result', callId: 's5-t', ok: false, text: 'FAIL  test/cache.test.ts\n  prefix stays stable across restarts: cache key changed' });
  say('c-tcode', 3, ...agent('s6', 'Why tool order shifts', 'Explore', 'The test "prefix stays stable across restarts" fails. Find what mutates tool order.', 's5'), tool('s6-g', 'Grep', { pattern: 'registerTool' }, 's6'));
  say('c-tcode', 2, ...agent('s7', 'Trim tool schemas', 'implementer', 'Drop verbose examples from tool descriptions.'), tool('s7-e', 'Edit', { file_path: 'src/agent/cache.ts' }, 's7'));
  say('c-tcode', 2, me('Prefix sorting is in. I need your permission to run the prompt test suite.'), {
    type: 'permission_request',
    requestId: 'perm-1',
    tool: 'Bash',
    input: { command: 'npm test -- prompt' },
    about: {
      place: 'AI agent · Cut token cost',
      folder: `${HOME}/.orchestrator/worktrees/ai-agent/cut-token-cost`,
      branch: 'task/cut-token-cost-cache',
      why: { text: 'I need your permission to run the prompt test suite.', from: 'text' },
      order: { from: 'c-tlead', text: 'Sort tool names before caching.' },
      waits: [],
      facts: [],
      tellsAll: false,
    },
  });
  say('c-tres', 46, from('c-tlead', 'Find where most input tokens go across recent runs.'), ...agent('s2', 'Check tool descriptions', 'Explore', 'Measure token count per section of the system prompt.'), ...answered('s2', 'Tool schemas take 41% of every prompt.'));
  say('c-tres', 22, me('Tool schemas take 41% of every prompt; search_code alone is 1,800 tokens.'), end());
  say('c-tskep', 30, from('c-tlead', `[From chat "Lead", project AI agent, account Claude Work]\n${USER_LINE}${SKEPTIC_SUMMARY}\n${SKEPTIC_ASK}`));
  say('c-tskep', 26, me(SKEPTIC_ANSWER), end());
  say('c-tskep', 9, from('c-tlead', 'Check the updated cache key plan.'), tool('r2', 'Read', { file_path: 'src/agent/cache.ts' }), done('r2'));
  say('c-tskep', 8, { type: 'error', text: 'The Gemini account reached its five-hour limit.' });
  say('c-elead', 35, you('Add evals for tool calls. Ask Trace guide which tools fail most often.'));
  say('c-elead', 5, me('Strict matching marks 4 of 30 correct calls as wrong. I compare it with rubric grading now.'), ...agent('g1', 'Compare grading prompts', 'general-purpose', 'Compare strict JSON matching against rubric grading on 30 tool-call traces.'));
  say('c-elead', 4, ...agent('g2', 'Check failing cases', 'Explore', 'List every trace where the model picked the wrong tool.', 'g1'));
  say('c-elead', 2, ...agent('g3', 'Read trace 14', 'Explore', 'Why did trace 14 call grep twice?', 'g2'), tool('g3-r', 'Read', { file_path: 'evals/traces/14.json' }, 'g3'));
  say('c-ecode', 30, me('The eval runner has its 30 fixtures, and all of them load.'), end());
  say('c-erev', 7, from('c-ecode', 'Check the new tool mock cases. Only evals/tools.test.ts changed.'), me('No open notes.'), end());
  say('c-traces', 11, from('c-elead', 'Which tool calls fail most often in recent traces?'));
  say('c-traces', 6, me('Three tools: read_file on missing paths, grep with bad regex, and slow web fetches.'), end());
  say('c-traces', 9, from('c-tres', 'What is the median input prompt size across recent traces?'));
  say('c-traces', 5, me('18.4k tokens per turn; 41% is tool schemas.'), end());
  say('c-cguide', 36, from('c-tlead', 'Where are tool schemas registered before a turn?'));
  say('c-cguide', 33, me('Tool schemas are registered in src/agent/registry.ts, once at startup.'), end());
  say('c-cguide', 7, from('c-ecode', 'How does the runner mock tool calls in tests?'));
  say('c-cguide', 4, me('The runner takes its mocks from a map: pass one to createRunner, as evals/stub.ts does.'), end());

  // Docs transcripts
  say('c-dlead', 25, you('Update the quickstart for the new CLI flags. Ask AI agent which env var the eval runner expects.'));
  say('c-dlead', 4, me('Asked Eval lead in AI agent which env var sets the model.'), tool('a1', 'mcp__orchestrator__ask', { to: 'Eval lead' }));
  say('c-dcode', 19, from('c-dlead', 'Update the quickstart examples to the new --model flag.'), ...agent('s3', 'Check code samples', 'Explore', 'Find every docs snippet still using the old --engine flag.'), ...answered('s3', 'Two snippets still use the old flag.'));
  say('c-dcode', 1, tool('e2', 'Edit', { file_path: 'docs/quickstart.md' }));
  say('c-dedit', 20, from('c-dlead', 'Write the release notes. Short enough to read before an upgrade.'));
  say('c-dedit', 18, { type: 'error', text: 'The CLI stopped unexpectedly (exit code 1).' });
  say('c-style', 40, you('The error docs read too stiff.'));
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

  // CLI transcripts
  const todos = (done: number): TranscriptItem =>
    tool(`o-t${done}`, 'TodoWrite', { todos: ['Read the loader', 'Accept YAML', 'Migrate old files'].map((content, i) => ({ content, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })) });
  say('c-out', 9, you('Move the config loader to YAML and migrate the old files.'), me('I will read the loader first, then change it and its tests.'), todos(0), done('o-t0', 'Todos have been modified'));
  say('c-out', 8, tool('o-r', 'Read', { file_path: 'src/config.ts' }), done('o-r', Array.from({ length: 84 }, (_, i) => `line ${i + 1}`).join('\n')), tool('o-a', 'Task', { description: 'Find every config reader', prompt: 'Who reads the config?' }));
  say('c-out', 7, tool('o-a1', 'Grep', { pattern: 'loadConfig', path: 'src' }, 'o-a'), done('o-a1', 'src/cli.ts\nsrc/run.ts'), done('o-a', 'Two files read it: src/cli.ts and src/run.ts.'));
  say('c-out', 3, tool('o-e', 'Edit', { file_path: 'src/config.ts' }), done('o-e', 'updated', [
    { path: 'src/config.ts', created: false, truncated: false, hunks: [{ oldStart: 8, newStart: 8, lines: [' export function loadConfig(file: string) {', '-  return JSON.parse(readFileSync(file, "utf8"));', '+  return parseYaml(readFileSync(file, "utf8"));', ' }'] }] },
  ]), todos(2), done('o-t2', 'Todos have been modified'));
  say('c-out', 0.4, me('The loader reads YAML now. I run its tests.'), tool('o-b', 'Bash', { command: 'npm test -- config' }));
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
      m('c-review', 'c-code', 'answer', 'Looks good. Disabled buttons pass contrast now.', null, { replyTo: 'ask-recheck' }),
      as('c-review', 'idle'),
      t('c-review', me('Looks good. Disabled buttons pass contrast now.')),
    ],
    [
      m('c-code', 'c-lead', 'tell', 'Reviewer signed off. Dark mode is ready to merge.', 'Lead manages this task.'),
      as('c-code', 'idle'),
      as('c-lead', 'idle'),
      t('c-code', me('Reviewer signed off. Dark mode is ready to merge.')),
    ],
    [
      m('c-elead', 'c-traces', 'ask', 'Do tool timeouts happen more on large files?', 'It reads the eval logs.', { id: 'live-timeout' }),
      as('c-traces', 'working'),
      t('c-traces', tool('live-q', 'Grep', { pattern: 'timeout', path: 'evals/traces' })),
    ],
    [
      m('c-traces', 'c-elead', 'answer', 'Mostly on web fetches over 10 seconds, not file reads.', null, { replyTo: 'live-timeout' }),
      as('c-traces', 'idle'),
      t('c-traces', me('Mostly on web fetches over 10 seconds, not file reads.')),
    ],
    [
      m('c-tlead', 'c-cguide', 'ask', 'Does any tool mutate its schema at runtime?', 'It knows the tool registry.', { id: 'live-mutate' }),
      as('c-cguide', 'working'),
      t('c-cguide', tool('live-cg', 'Grep', { pattern: 'registerTool', path: 'src/agent' })),
    ],
    [
      m('c-cguide', 'c-tlead', 'answer', 'Only registerPluginTools, once on load. Safe to cache after that.', null, { replyTo: 'live-mutate' }),
      as('c-cguide', 'idle'),
      t('c-cguide', me('Only registerPluginTools, once on load. Safe to cache after that.')),
    ],
    [
      m('c-tlead', 'c-elead', 'ask', 'Does sorting tool names break any eval fixture?', 'Eval lead owns the tool-call suite.', { id: 'live-sort' }),
      as('c-elead', 'working'),
      t('c-elead', me('Checking sorted tool order against the eval fixtures.')),
    ],
    [
      m('c-elead', 'c-tlead', 'answer', 'All 30 fixtures pass with sorted tools.', null, { replyTo: 'live-sort' }),
      t('c-elead', me('All 30 fixtures pass with sorted tools.')),
    ],
    [m('c-tres', 'c-tcode', 'answer', 'search_code is the largest at 1,800 tokens. Trim its examples first.', null, { replyTo: 'ask-schema' })],
    [
      m('c-elead', 'c-ecode', 'tell', 'Add a regression case for missing paths in read_file.', 'It already owns the eval fixtures.'),
      as('c-ecode', 'working'),
      t('c-ecode', me('Adding the missing-path eval case.')),
    ],
    [m('c-erev', 'c-ecode', 'answer', 'Looks good. One small note on an unused mock.', null, { replyTo: 'ask-evals' })],
    [
      m('c-elead', 'c-dlead', 'answer', 'Use EVAL_MODEL. The old MODEL_NAME flag is gone.', null, { replyTo: 'ask-env' }),
      as('c-dlead', 'working'),
      t('c-dlead', me('Passing EVAL_MODEL to Implementer for quickstart.md.')),
    ],
    [m('c-dcode', 'c-dlead', 'tell', 'Quickstart examples are updated to EVAL_MODEL.'), as('c-ecode', 'idle')],
  ];

  const existing: Record<Id, ExistingChat[]> = {
    'acc-work': [
      { accountId: 'acc-work', sessionId: 'ex-1', cwd: `${HOME}/code/web-app`, title: 'Audit keyboard focus in modals', model: 'opus-5.5', lastUsedAt: ago(60 * 26), openElsewhere: false, branch: 'main' },
      { accountId: 'acc-work', sessionId: 'ex-2', cwd: `${HOME}/code/ai-agent`, title: 'Compare system prompt layouts', model: 'claude-sonnet-5-5', lastUsedAt: ago(35), openElsewhere: true, branch: 'feat/prompt-cache' },
    ],
    'acc-personal': [
      { accountId: 'acc-personal', sessionId: 'ex-3', cwd: `${HOME}/code/docs`, title: 'Draft the docs navigation', model: 'opus-5.5', lastUsedAt: ago(60 * 5), openElsewhere: false, branch: 'main' },
      { accountId: 'acc-personal', sessionId: 'ex-4', cwd: `${HOME}/code/cli`, title: 'Make the config loader accept YAML', model: 'sonnet-5.5', lastUsedAt: ago(60 * 50), openElsewhere: false, branch: 'feat/yaml' },
    ],
    'acc-gemini': [
      { accountId: 'acc-gemini', sessionId: 'ex-5', cwd: `${HOME}/code/ai-agent`, title: 'Review the eval rubric', model: 'gemini-4-neon', lastUsedAt: ago(60 * 3), openElsewhere: false, branch: 'main' },
    ],
  };

  return { events: [{ type: 'snapshot', state }, ...transcripts], live, older, existing, lookedAt: ago(95) };
}
