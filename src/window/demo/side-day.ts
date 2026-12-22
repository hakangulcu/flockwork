// A day for what opens at the right (?day=side): one chat of each kind that a side must show well, a chat that leads others and
// has agents at work, and two that write to each other. ?day=side-long adds a chat of 19,000 lines. Every word here is made up.
import type { Chat, ChatAgent, EngineEvent, Id, Message, Project, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { DemoData } from './data';

const MIN = 60_000;
type Line = [min: number, item: TranscriptItem];

const REPORT = `The old importer reads dates in **two ways**, and one of them is wrong.

- \`parseDate\` in \`src/import/dates.ts\` takes the time zone of the machine.
- \`readDay\` in \`src/import/rows.ts\` takes UTC.

| Caller | Which one | Wrong rows |
|---|---|---|
| Orders | parseDate | 0 |
| Refunds | readDay | 212 |
| Invoices | readDay | 41 |

I would keep \`parseDate\` and give it the zone of the shop. That is one change in three places, and the 253 rows come right with the next run.`;

const TURKISH = `Nedeni harf çevirme: \`toLowerCase()\` büyük **I** harfini noktalı **i** yapıyor, oysa Türkçede karşılığı **ı**. Bu yüzden dizindeki kelime ile aranan kelime hiç buluşmuyordu.

## Ne değişti

1. Arama ve dizin artık aynı işlevi kullanıyor: \`fold\`, [src/search/fold.ts](src/search/fold.ts:12) içinde.
2. Dizin bir kez yeniden kuruldu; 48.210 satır, 9 saniye sürdü.

\`\`\`ts
export const fold = (text: string, lang: 'tr' | 'en'): string =>
  text.toLocaleLowerCase(lang).normalize('NFC');
\`\`\`

| Aranan | Önce | Şimdi |
|---|---:|---:|
| ığdır | 0 | 37 |
| İzmir | 12 | 412 |
| şişli | 88 | 88 |

Bir şey açık kaldı: İngilizce müşteriler *Istanbul* yazınca hâlâ eski yoldan aranıyor. Bunu ayrı bir iş olarak yapmanızı öneririm, çünkü adres kitabını da değiştirir.`;

const COMMAND = `set -euo pipefail
cd /Users/demo/code/harbor
export DATABASE_URL="postgres://localhost:5432/harbor_copy"
for table in orders order_lines refunds refund_lines invoices invoice_lines customers addresses; do
  echo "== $table"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "\\copy (select * from $table where updated_at >= '2026-11-01') to '/tmp/harbor/$table.csv' csv header"
  node scripts/compare.mjs --left "/tmp/harbor/$table.csv" --right "exports/old/$table.csv" --key id --ignore updated_at --report "reports/$table.json"
done
node scripts/summary.mjs reports/*.json > reports/summary.md
psql "$DATABASE_URL" -c "delete from refunds where imported_at < '2026-11-01' and source = 'old-form'"
git add reports && git commit -m "Compare the old and the new tables"`;

const PARTS = ['basket', 'search', 'refunds', 'stock', 'prices', 'mail', 'sign-in', 'invoices', 'returns', 'gift cards', 'reviews', 'delivery', 'Türkçe metinler', 'tax lines'];
const FOUND = ['Dates are read in two ways; one of them is wrong', '14 callers, 3 of them without a time zone', 'Two currencies have no cents; both work now', '240 rows agree, 3 differ', '4 columns are never read', '37 çeviri hiç kullanılmıyor'];

export function withSideDay(data: DemoData, long = false, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const base = snap.state.chats[0]!;
  const project: Project = { id: 's-shop', name: 'harbor', repoPath: '/Users/demo/code/harbor', baseBranch: 'main', setupCommand: null, copyFiles: [] };
  const other: Project = { ...project, id: 's-site', name: 'web-site', repoPath: '/Users/demo/code/web-site' };
  const lines: Record<Id, Line[]> = {};
  const chat = (id: Id, name: string, accountId: Id, x: Partial<Chat>, of: Line[] = []): Chat => {
    lines[id] = of;
    const words = of.reduce<Chat['words']>((w, [min, item], i) => heard(w, item, ago(min), i + 1), undefined);
    return { ...base, id, name, accountId, projectId: project.id, taskId: null, parentId: null, isCoder: false, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id, cwd: project.repoPath, sessionId: `demo-${id}`, state: 'idle', waitingFor: null, step: null, agents: undefined, needs: [], quietSince: null, limitResetsAt: null, unread: false, openReason: null, lastTurnAt: of.length ? ago(of.at(-1)![0]) : null, createdAt: ago(130), words, ...x };
  };
  const me = (text: string): TranscriptItem => ({ type: 'user_text', text, from: 'user' });
  const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const over: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 21_000, outputTokens: 1_400 };
  let n = 0;
  const did = (min: number, name: string, input: unknown, text = 'ok', ok = true, subagentOf: string | null = null): Line[] => {
    const callId = `c${++n}`;
    return [[min, { type: 'tool_call', callId, name, input, subagentOf }], [min - 0.2, { type: 'tool_result', callId, ok, text }]];
  };

  const agents: ChatAgent[] = PARTS.map((part, i): ChatAgent => {
    const state = i < 6 ? 'done' : i === 6 ? 'failed' : i === 7 ? 'stopped' : 'working';
    return { id: `s-a${i}`, parentId: null, callId: `s-a${i}`, name: `Look at ${part}: every place where it reads or writes a date`, kind: 'Explore', state, step: state === 'working' ? 'Running npm test -- dates' : null, startedAt: ago(48 - i), endedAt: state === 'working' ? null : ago(24 - 2 * i), lastAt: ago(i > 11 ? 9 : state === 'working' ? 1 : 24 - 2 * i), ...(state === 'done' && { result: `${FOUND[i]}.` }) };
  });
  const job = 'Find every place in the old importer that reads or writes a date. For each one say which function it uses, which time zone it takes, and how many rows of November are wrong because of it.\n\nChange nothing. Give back a short report: first what you found, then a table with one line for each caller, then what you would do.';
  const ofAgent = (a: ChatAgent, i: number): Line[] => {
    const at = 47 - i;
    return [
      [at, { type: 'tool_call', callId: a.callId, name: 'Agent', input: { description: a.name, prompt: job }, subagentOf: null }],
      [at, { type: 'subagent', callId: a.callId, status: 'started', description: a.name }],
      ...did(at - 1, 'Grep', { pattern: 'parseDate|readDay' }, '14 files', true, a.callId),
      ...did(at - 2, 'Read', { file_path: '/Users/demo/code/harbor/src/import/dates.ts' }, 'export function parseDate(', true, a.callId),
      ...did(at - 3, 'Bash', { command: 'npm test -- dates' }, '1 failed, 41 passed', false, a.callId),
      ...did(at - 5, 'Bash', { command: 'node scripts/count.mjs --month 2026-11' }, '253', true, a.callId),
      ...(a.state === 'done' ? [[24 - 2 * i, { type: 'subagent', callId: a.callId, status: 'done', description: a.name, text: i ? `${FOUND[i]}.` : REPORT }] as Line] : []),
    ];
  };

  const question: TranscriptItem = {
    type: 'question',
    requestId: 's-q',
    questions: [{ header: 'Old receipts', question: 'The old receipts have no tax number. What should stand in its place when a customer asks for a copy?', multiSelect: false, options: [{ label: 'Leave the line out', description: 'The copy looks as the receipt did then' }, { label: 'Print "not known"', description: 'Nobody has to ask why it is missing' }, { label: 'Take it from the customer page', description: 'Right for 9 of 10; the rest have none there either' }, { label: 'Ask the customer first', description: 'The copy waits until they answer' }] }],
  };
  const chats = [
    chat('s-lead', 'Coordinator', 'acc-work', { state: 'working', step: { text: 'Reading the reports of its agents', since: ago(1) }, agents, contextTokens: 74_000, contextWindow: 200_000 }, [
      [120, me('Bring payments to version 5 this week. Nothing may change on old receipts.')],
      ...did(118, 'Read', { file_path: '/Users/demo/code/harbor/docs/payments.md' }),
      ...did(117, 'Grep', { pattern: 'version 4' }),
      ...did(116, 'Read', { file_path: '/Users/demo/code/harbor/src/pay/index.ts' }),
      [114, says('Three parts are open: the refund flow, the rounding, and the receipts. I open a chat for each, so that they do not wait for each other.')],
      [113, over],
      [52, me('Tarihlerde bir sorun var gibi. Eski içe aktarıcıyı da kontrol et.')],
      [50, says('Bakıyorum. Her bölüm için bir ajan başlatıyorum; tarih okuyan ve yazan bütün yerleri bulacaklar.')],
      ...agents.flatMap(ofAgent),
      [20, { type: 'user_text', text: '[From chat "Frontend lead"]\nFor the user: The receipt page needs your word on one line\nThe receipt page is ready but for the tax number. Shall it be empty, or say that it is not known?', from: 's-front', messageId: 's-m90' }],
      [6, says('Six of the fourteen parts are read. So far **253 rows of November** have a wrong date, all from one function. I wait for the other reports before I change anything, because `parseDate` has 14 callers.')],
      ...did(4, 'Bash', { command: 'node scripts/count.mjs --month 2026-10' }, '198'),
      ...did(2, 'Read', { file_path: '/Users/demo/code/harbor/reports/refunds.json' }),
    ].sort((a, b) => (b[0] as number) - (a[0] as number)) as Line[]),
    chat('s-design', 'Designer', 'acc-work', { startedBy: { chatId: 's-lead', name: 'Coordinator' }, state: 'working', step: { text: 'Editing receipt.css', since: ago(2) } }, [[70, me('Draw the receipt page for the phone first.')], [12, says('The receipt page holds all four sizes. The tax line is the only one that still moves.')]]),
    chat('s-front', 'Frontend lead', 'acc-personal', { startedBy: { chatId: 's-lead', name: 'Coordinator' } }, [[69, me('Build the receipt page from what Designer draws.')], ...did(66, 'Read', { file_path: '/Users/demo/code/harbor/design/receipt.md' }), [9, says('The page stands, with the tests for the four sizes. One line waits for an answer.')], [9, over]]),
    chat('s-perm', 'Compare the old and the new tables', 'acc-gemini', { state: 'needs_permission', parentId: 's-lead' }, [[30, me('Compare the tables of November and write down each row that differs.')], [11, says('Everything is ready. One command does the export and the comparison for all eight tables.')], [6, { type: 'permission_request', requestId: 's-p', tool: 'Bash', input: { command: COMMAND, description: 'Export and compare' } }]]),
    chat('s-perm2', 'Release text for 2.4', 'acc-work', { state: 'needs_permission' }, [[14, me('Write the release text for 2.4.')], [3, says('The text is in docs/release-2.4.md. I would like to check its links.')], [2, { type: 'permission_request', requestId: 's-p2', tool: 'Bash', input: { command: 'npm run docs:check' } }]]),
    chat('s-ask', 'Turkish and German receipts: every number, date and tax line reads right in both languages', 'acc-work', { state: 'asked_you', parentId: 's-lead' }, [[40, me('Make the receipts right in Turkish and German.')], ...did(33, 'Bash', { command: 'npm test -- receipts' }, '38 passed'), [8, says('Both languages are right for new receipts. For the old ones I need one word from you.')], [7, question]]),
    chat('s-limit', 'Price rounding', 'acc-personal', { state: 'account_limit', limitResetsAt: new Date(now + 95 * MIN).toISOString() }, [[60, me('One rule for rounding, in one place.')], [22, says('The rule stands in one place now, with 12 cases from real receipts. The last three callers are left.')], [21, { type: 'error', text: 'You have reached your limit.' }]]),
    chat('s-crash', 'Move orders to Postgres', 'acc-gemini', { state: 'crashed' }, [[90, me('Move the orders to Postgres, table by table.')], [32, says('Two of three tables are over and the counts agree. The third has 4 million rows, so I copy it in parts.')], [28, { type: 'error', text: 'The CLI ended by itself (exit code 137)' }]]),
    chat('s-read', 'Arama sayfası neden yavaş', 'acc-work', {}, [
      [190, me('The search page is slow since Monday. Find out why.')],
      ...did(188, 'Grep', { pattern: 'searchOrders' }), ...did(187, 'Read', { file_path: '/Users/demo/code/harbor/src/search/index.ts' }),
      [186, says('I measure first, on the copy of the shop.')],
      ...did(185, 'Bash', { command: 'node scripts/bench-search.mjs' }, 'p50 310 ms'),
      [184, says('The page asks the database once for each row.')],
      ...did(183, 'Edit', { file_path: '/Users/demo/code/harbor/src/search/index.ts' }), ...did(182, 'Bash', { command: 'npm test -- search' }, '2 failed', false),
      [181, { type: 'assistant_text', text: 'Two tests still count the old queries. I mend them.' }],
      ...did(180, 'Edit', { file_path: '/Users/demo/code/harbor/test/search.test.ts' }),
      [178, says('The page asks the database once now. It answers in **40 ms**, down from 310.')], [178, over],
      [25, me('Türkçe aramada sonuçlar eksik geliyor: "ığdır" yazınca hiçbir şey çıkmıyor, "IĞDIR" yazınca çıkıyor. Nedenini bul, düzelt, sonra bana ne değiştirdiğini kısaca anlat.')],
      ...did(24, 'Bash', { command: 'node scripts/try-search.mjs "ığdır"' }, '0'),
      [16, says(TURKISH)], [16, over],
    ]),
    chat('s-new', 'Refund flow', 'acc-work', { state: 'starting', createdAt: ago(0), lastTurnAt: null }),
    chat('s-empty', 'Ideas for spring', 'acc-gemini', { createdAt: ago(300), lastTurnAt: null }),
    chat('s-out', 'Find the 214 missing returns', 'acc-personal', { projectId: other.id, openElsewhere: true, found: 'terminal', closedAt: null, card: undefined, state: 'working', step: { text: WAITS_FOR_USER, since: ago(6) } }, [[45, me('The returns report for November has 214 rows fewer than the shop itself shows. Find out why, but do not change anything before you have told me.')], ...did(40, 'Grep', { pattern: 'country' }), [8, says('I found them. All 214 are returns without a country: they came in through the old return form, which did not ask for one. The report leaves out every row without a country, so nobody noticed.')], [6, { ...question, requestId: 's-q2', questions: [{ ...question.questions[0]!, question: 'What shall I do with the 214 returns that have no country?' }] }]]),
    ...(long
      ? [chat('s-long', 'A chat of 19,000 lines', 'acc-work', { startedBy: { chatId: 's-lead', name: 'Coordinator' }, state: 'working', step: { text: 'Reading', since: ago(1) } }, Array.from({ length: 2375 }, (_, i): Line[] => {
          const min = 3000 - i;
          return [[min, me(`Order ${i + 1}: look at ${PARTS[i % PARTS.length]}`)], ...did(min - 0.1, 'Read', { file_path: `/x/${i}.ts` }), ...did(min - 0.2, 'Bash', { command: `npm test -- ${i}` }), [min - 0.4, says(`Answer ${i + 1}: ${FOUND[i % FOUND.length]}. ${'It holds in all places that I looked at. '.repeat(i % 5)}`)], [min - 0.5, over]];
        }).flat())]
      : []),
  ];

  const letter = (i: number, from: Id, to: Id, min: number, summary: string, text: string, x: Partial<Message> = {}): Message => ({ id: `s-m${i}`, from, to, kind: 'tell', text, summary, replyTo: null, status: 'delivered', reason: null, at: ago(min), ...x });
  const SUBJECTS = ['The basket keeps its lines now', 'Which tax counts for a gift card?', 'Two prices were rounded twice, both mended', 'Stop here: the user wants to see it first', 'The delivery page is ready to look at', 'Take the shorter form of the address', 'Kargo satırı iki dilde de doğru'];
  const messages: Message[] = [
    ...Array.from({ length: 21 }, (_, i) => letter(i, i % 2 ? 's-front' : 's-design', i % 2 ? 's-design' : 's-front', 66 - 2.4 * i, SUBJECTS[i % SUBJECTS.length]!, i % 3 ? `${SUBJECTS[i % SUBJECTS.length]}. I looked at it in all four sizes and in both languages; nothing moves any more.` : SUBJECTS[i % SUBJECTS.length]!)),
    letter(30, 's-design', 's-front', 13, 'Seven points on section 4 and 5', 'Section 4 and 5 are what we agreed, except for seven points. The first three are about truth, so they count most.\n\n1. The date on the receipt is the day of the order, not of the print.\n2. A price without cents stays without cents.\n3. `not known` is never red.\n4. The tax line stands under the sum.\n5. Two rates are two lines.\n6. The name of the shop is no heading.\n7. The phone shows the same words, only fewer of them.'),
    letter(31, 's-front', 's-design', 10, 'All seven are in; look at the third once more', 'All seven are in. For the third one I took the quiet grey, as in the address. Please look at it on the phone in both languages, because "bilinmiyor" is longer than "not known" and the line may break there.'),
    letter(32, 's-design', 's-front', 1, 'The grey is right', 'The grey is right. The line does not break.', { status: 'queued' }),
    letter(90, 's-front', 's-lead', 20, 'The receipt page needs your word on one line', 'The receipt page is ready but for the tax number. Shall it be empty, or say that it is not known?'),
    letter(91, 's-lead', 's-design', 63, 'Start with the phone', 'Start with the phone; the desk follows from it.'),
  ].sort((a, b) => a.at.localeCompare(b.at));
  for (const id of ['s-design', 's-front']) {
    for (const m of messages) if (m.to === id && m.status === 'delivered') lines[id]!.push([(now - Date.parse(m.at)) / MIN, { type: 'user_text', text: `[From chat "${chats.find((c) => c.id === m.from)!.name}"]\nFor the user: ${m.summary}\n${m.text}`, from: m.from, messageId: m.id }]);
    lines[id]!.sort((a, b) => b[0] - a[0]);
  }
  const pair = (a: Id, b: Id, sent: number, got: number, min: number) => ({ a, b, roundTrips: 0, sent, got, firstAt: ago(66), lastAt: ago(min) });
  const pairs = [pair('s-design', 's-front', 13, 11, 1), pair('s-front', 's-lead', 1, 0, 20), pair('s-design', 's-lead', 0, 1, 63)];
  const events = Object.entries(lines).flatMap(([chatId, of]) => of.map(([min, item], i): EngineEvent => ({ type: 'transcript', event: { chatId, seq: i + 1, at: ago(min), item } })));
  const state = { ...snap.state, ownScreen: { claude: true, gemini: true, local: false, grok: false } as typeof snap.state.ownScreen, projects: [project, other], tasks: [], chats, messages, messagesHidden: 0, pairs, removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, lookedAt: ago(60), ready: [] };
}
