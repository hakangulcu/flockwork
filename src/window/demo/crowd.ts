// Busier demo projects for trying the map with many chats (open the window with ?crowd):
// a master with eight helpers among fifteen shared chats, and a three-level tree in a task.
// Every name here is made up.
import type { AccountLimits, Chat, ChatState, EngineEvent, Id, Message, MessageKind, PairCount, RuleSet, Task, TranscriptItem } from '../../shared/protocol';
import type { DemoData } from './data';

const MIN = 60_000;
const P = 'p-mobile';
const REPO = '/Users/demo/code/mobile-app';
const P2 = 'p-settings';
const REPO2 = '/Users/demo/code/settings-app';

// `inTask`: the busy project's fifteen chats work in a task instead of as shared chats.
export function withCrowd(data: DemoData, now = Date.now(), inTask = false): DemoData {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const app = snap.state;

  const task: Task = {
    id: 't-settings',
    projectId: P2,
    name: 'Settings redesign',
    status: 'open',
    baseBranch: 'main',
    worktreePath: `/Users/demo/.orchestrator/worktrees/settings-app/settings-redesign`,
    branch: 'task/settings-redesign',
    codeBranch: 'task/settings-redesign',
    codeWorktreePath: `/Users/demo/.orchestrator/worktrees/settings-app/settings-redesign`,
    coderChatId: 'm-screens',
    suggestedBy: null,
    reason: null,
    log: [{ at: ago(40), level: 'info', text: 'Fetched origin; started from origin/main.' }],
    createdAt: ago(40),
  };

  const acc: Record<string, Id> = { W: 'acc-work', P: 'acc-personal', G: 'acc-gemini' };
  const models: Record<string, string> = { W: 'haiku-5.5', P: 'sonnet-5.5', G: 'gemini-4-carbon' };
  const chat = (id: Id, name: string, a: 'W' | 'P' | 'G', parentId: Id | null, state: ChatState, x: Partial<Chat> = {}): Chat => ({
    id,
    name,
    accountId: acc[a]!,
    projectId: P,
    taskId: null,
    parentId,
    isCoder: false,
    model: models[a]!,
    effort: a === 'G' ? 'medium' : 'low',
    permissionMode: 'auto',
    cwd: REPO,
    sessionId: `demo-${id}`,
    state,
    waitingFor: null,
    step: null,
    quietSince: null,
    card: { knows: name.toLowerCase(), sendMe: 'One question per message.', asksUserFirst: 'Pushing.' },
    contextTokens: 12_000,
    contextWindow: a === 'G' ? 1_000_000 : 200_000,
    lastTurnAt: ago(5),
    warmUntil: a === 'G' ? null : ago(1),
    openElsewhere: false,
    limitResetsAt: null,
    unread: false,
    openReason: null,
    commands: [],
    imageInput: a !== 'G',
    createdAt: ago(50),
    removedAt: null,
    ...x,
  });
  const helpers: [Id, string][] = [
    ['m-build', 'Build helper'],
    ['m-store', 'App listing'],
    ['m-crash', 'Crash reports'],
    ['m-push', 'Push alerts'],
    ['m-sync', 'Offline sync'],
    ['m-signin', 'Sign-in flow'],
    ['m-profile', 'Profile screen'],
    ['m-i18n', 'Translations'],
  ];
  const inSettings = { taskId: task.id, cwd: task.worktreePath!, projectId: P2 };
  const release: Task = { ...task, id: 't-release', projectId: P, name: 'Release 2.0', branch: 'task/release-2', codeBranch: 'task/release-2', coderChatId: null, worktreePath: '/Users/demo/.orchestrator/worktrees/mobile-app/release-2', codeWorktreePath: null };
  const all: Chat[] = [
    chat('m-master', 'Release master', 'W', null, 'working', { model: 'sonnet-5.5' }),
    ...helpers.map(([id, name], i) => chat(id, name, 'W', 'm-master', i === 2 ? 'finished_unread' : i === 5 ? 'working' : 'idle', { unread: i === 2 })),
    chat('m-scout', 'Gemini scout', 'G', null, 'idle'),
    chat('m-design', 'Design notes', 'P', null, 'idle'),
    chat('m-asker', 'Asker', 'W', null, 'waiting_for_chat', { waitingFor: 'm-expert' }),
    chat('m-expert', 'Expert', 'P', null, 'working'),
    chat('m-rule', 'Rule check', 'W', null, 'idle'),
    chat('m-old', 'Old question', 'P', null, 'stopped'),
    chat('m-lead', 'Settings lead', 'P', null, 'idle', { ...inSettings, model: 'opus-5.5', effort: 'high' }),
    chat('m-screens', 'Screens', 'P', 'm-lead', 'needs_permission', { ...inSettings, isCoder: true, permissionMode: 'manual' }),
    chat('m-copy', 'Copy review', 'G', 'm-lead', 'idle', inSettings),
    chat('m-icons', 'Icons', 'W', 'm-screens', 'idle', inSettings),
    chat('m-tests', 'Tests', 'W', 'm-screens', 'finished_unread', { ...inSettings, unread: true }),
  ];
  const chats = inTask ? all.map((c) => (c.projectId === P ? { ...c, taskId: release.id, cwd: release.worktreePath! } : c)) : all;

  let n = 0;
  const msg = (from: Id, to: Id, kind: MessageKind, text: string, min: number, reason: string | null = null, x: Partial<Message> = {}): Message => ({
    id: `mm${++n}`,
    from,
    to,
    kind,
    text,
    replyTo: null,
    status: kind === 'ask' ? 'answered' : 'delivered',
    reason,
    at: ago(min),
    ...x,
  });
  const messages: Message[] = [
    ...helpers.map(([id, name], i) => msg('m-master', id, 'open_chat', `Own the ${name.toLowerCase()} part of the release.`, 48 - i, `No open chat knows ${name.toLowerCase()}.`)),
    msg('m-master', 'm-build', 'ask', 'Does the release build sign with the new key?', 30, 'It set up the build.', { id: 'ask-key' }),
    msg('m-build', 'm-master', 'answer', 'Yes. The key is read from the keychain at build time.', 29, null, { replyTo: 'ask-key' }),
    msg('m-master', 'm-crash', 'ask', 'Which crash grew most this week?', 20, 'It reads the crash reports.', { id: 'ask-crash' }),
    msg('m-crash', 'm-master', 'answer', '1. A null session on resume, 41 reports.\n2. A timeout in sync, 12 reports.', 18, null, { replyTo: 'ask-crash' }),
    msg('m-master', 'm-signin', 'tell', 'Look at the null session on resume next.', 12, 'It wrote the sign-in flow.'),
    msg('m-asker', 'm-expert', 'ask', 'What is the build label for this week?', 9),
    msg('m-expert', 'm-scout', 'ask', 'Which channel is the build on?', 8),
    msg('m-scout', 'm-asker', 'ask', 'Is the label for beta or release?', 7),
    msg('m-rule', 'm-sync', 'ask', 'Do you keep data on the device when offline?', 6),
    msg('m-lead', 'm-screens', 'open_chat', 'Build the new settings screens.', 38, 'First work on the screens.'),
    msg('m-lead', 'm-copy', 'open_chat', 'Review every label on the settings screens.', 36, 'Another model reads copy differently.'),
    msg('m-screens', 'm-icons', 'open_chat', 'Draw the icons for the six settings groups.', 30, 'Icons are their own job.'),
    msg('m-screens', 'm-tests', 'open_chat', 'Write screen tests for the settings pages.', 29, 'Tests are their own job.'),
    msg('m-tests', 'm-screens', 'answer', '```ts\nexpect(screen).toMatchSnapshot();\n```\nSnapshot tests pass for all six pages.', 4),
    msg('m-copy', 'm-lead', 'answer', 'Two labels read as commands. Suggested fixes are in the notes.', 3),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const pair = (a: Id, b: Id, roundTrips: number): PairCount => (a < b ? { a, b, roundTrips } : { a: b, b: a, roundTrips });
  const pairs = [pair('m-master', 'm-build', 1), pair('m-master', 'm-crash', 1), pair('m-asker', 'm-expert', 1), pair('m-lead', 'm-copy', 1)];

  // Gemini is not allowed in this project; a five-hour window Personal does not report; an old reading.
  const rules: RuleSet[] = [
    {
      scope: { level: 'project', projectId: P },
      allowedAccounts: null,
      allowedProviders: ['claude'],
      defaults: { accountId: null, model: null, effort: null },
      mayPublish: null,
      maxChatAgeMinutes: null,
      text: '',
    },
  ];
  const limits: AccountLimits[] = app.limits
    .filter((l) => l.accountId !== 'acc-gemini')
    .map((l) => (l.accountId === 'acc-personal' ? { ...l, fiveHour: null, updatedAt: ago(180) } : l));

  const seq: Record<Id, number> = {};
  const say = (chatId: Id, min: number, ...items: TranscriptItem[]): EngineEvent[] =>
    items.map((item) => ({ type: 'transcript', event: { chatId, seq: (seq[chatId] = (seq[chatId] ?? 0) + 1), at: ago(min), item } }));
  const transcripts: EngineEvent[] = [
    ...say('m-crash', 18, { type: 'assistant_text', text: '1. A null session on resume, 41 reports.\n2. A timeout in sync, 12 reports.' }),
    ...say('m-tests', 4, { type: 'assistant_text', text: '```ts\nexpect(screen).toMatchSnapshot();\n```\nSnapshot tests pass for all six pages.' }),
    ...say(
      'm-screens',
      2,
      { type: 'user_text', text: 'Build the new settings screens.', from: 'm-lead' },
      {
        type: 'permission_request',
        requestId: 'perm-write',
        tool: 'Write',
        input: {
          file_path: `${task.worktreePath}/src/settings/SettingsScreen.tsx`,
          content: [
            "import { Group } from './Group';",
            '',
            'export function SettingsScreen() {',
            '  return (',
            '    <Group title="Account">',
            '      <Row label="Name" />',
            '      <Row label="Email" />',
            '    </Group>',
            '  );',
            '}',
            '',
            'export default SettingsScreen;',
          ].join('\n'),
        },
      },
    ),
    ...say(
      'm-design',
      10,
      { type: 'user_text', text: 'Ask me which theme to start with.', from: 'user' },
      { type: 'question', requestId: 'q-theme', questions: [{ question: 'Which theme first?', header: 'Theme', options: [{ label: 'Light', description: '' }, { label: 'Dark', description: '' }], multiSelect: false }] },
      { type: 'question_answered', requestId: 'q-theme', text: 'Dark' },
      { type: 'assistant_text', text: 'Starting with the dark theme.' },
      { type: 'turn_end', costUsd: null, inputTokens: 900, outputTokens: 40 },
    ),
  ];

  const state = {
    ...app,
    limits,
    projects: [
      { id: P, name: 'Mobile app', repoPath: REPO, baseBranch: 'main', setupCommand: null, copyFiles: [] },
      { id: P2, name: 'Settings app', repoPath: REPO2, baseBranch: 'main', setupCommand: null, copyFiles: [] },
      ...app.projects,
    ],
    tasks: [...app.tasks, task, ...(inTask ? [release] : [])],
    chats: [...app.chats, ...chats],
    messages: [...app.messages, ...messages].sort((a, b) => a.at.localeCompare(b.at)),
    pairs: [...app.pairs, ...pairs],
    rules: [...app.rules, ...rules],
  };
  return { ...data, events: [{ type: 'snapshot', state }, ...data.events.slice(1), ...transcripts] };
}
