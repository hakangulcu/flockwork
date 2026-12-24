// What others did meanwhile at the files of the demo's tasks (?task=work, conflict, answers, passed, review and ready, and ?home=noticed): every
// name and word here is made up.
import type { Id, IsoTime, Meanwhile, MeanwhileAt, MeanwhileBase, MeanwhilePull } from '../../shared/protocol';

type Ago = (min: number) => IsoTime;
const DAY = 24 * 60;
const none = { repo: 'demo/app', late: null, why: null, pulls: [], pullCount: 0, more: false, base: null };

const pull = (ago: Ago, number: number, title: string, by: string, days: number, changed: number, more: Partial<MeanwhilePull> & Pick<MeanwhilePull, 'files'>): MeanwhilePull => ({
  ...{ key: `pull ${number}`, state: `s${number}`, number, title, by, mine: false, draft: false, branch: title.toLowerCase().replace(/[^a-z]+/g, '-'), fork: false, into: 'main', commit: `${number}`.padEnd(40, 'a') },
  ...{ since: ago(days * DAY), changed: ago(changed), conflict: 'no', fileCount: more.files.length, uncommitted: more.files.filter((f) => f.uncommitted).length, news: { of: [`pull ${number}`], at: ago(changed) } },
  ...more,
});

const base = (ago: Ago): MeanwhileBase => ({
  ...{ key: 'base', state: 'b1', branch: 'main', commitCount: 2, conflict: 'no', files: [{ path: 'src/refunds/split.ts' }], fileCount: 1, uncommitted: 0 },
  commits: [
    { key: 'commit c1', id: 'c1'.padEnd(40, '0'), text: 'Say the currency in every refund (#209)', by: 'Jonas Weber', at: ago(95), pull: 209 },
    { key: 'commit c2', id: 'c2'.padEnd(40, '0'), text: 'Tidy the split', by: 'Mira Kaya', at: ago(DAY + 40), pull: null },
  ],
  news: { of: ['commit c1', 'commit c2'], at: ago(95) },
});

// One of each kind: one that conflicts and was told, a draft that is not known, his own, one at a file that many change, and the base.
export function together(ago: Ago, told: Id): Meanwhile {
  const pulls = [
    pull(ago, 214, 'Round refunds once, at the end', 'mira-k', 2, 18, {
      ...{ conflict: 'yes', files: [{ path: 'src/refunds/split.ts', conflict: true }, { path: 'docs/refunds.md' }, { path: 'test/split.test.ts', uncommitted: true }] },
      ...{ news: { of: ['pull 214', 'pull 214 conflicts'], at: ago(18) }, told: { at: ago(9), chatId: told, same: true } },
    }),
    pull(ago, 219, 'Refunds for gift cards that were paid in part and then sent back in two parcels', 'jonas-w', 1, 70, { conflict: 'unknown', draft: true, fork: true, more: true, files: [{ path: 'src/refunds/split.ts' }] }),
    pull(ago, 203, 'Try the new tax table', 'you', 6, 5 * 60, { mine: true, into: 'next', files: [{ path: 'docs/refunds.md' }] }),
    pull(ago, 198, 'Update the route list', 'review-bot', 9, 7 * 60, { usual: true, news: null, files: [{ path: 'src/routes.ts' }] }),
  ];
  return { ...none, at: ago(3), pulls, pullCount: 4, more: true, base: base(ago) };
}

// Nobody else is at these files.
export const alone = (ago: Ago): Meanwhile => ({ ...none, at: ago(4) });

// GitHub did not answer since.
export const silent = (ago: Ago): Meanwhile => ({ ...none, at: ago(42), late: { at: ago(2) }, pulls: [pull(ago, 211, 'Limits for each key', 'mira-k', 3, 90, { files: [{ path: 'src/api/limit.ts' }] })], pullCount: 1 });

// The app cannot ask there; what is in the base it reads from git.
export const noGh = (ago: Ago): Meanwhile => ({ ...none, at: null, late: { at: ago(2) }, why: "gh, GitHub's command line tool, is not installed, so the app cannot ask GitHub.", base: base(ago) });

// After his press.
export function toldOf(m: Meanwhile, key: string, chatId: Id, at: IsoTime): Meanwhile {
  const mark = <T extends MeanwhileAt>(x: T): T => (x.key === key ? { ...x, told: { at, chatId, same: true } } : x);
  return { ...m, pulls: m.pulls.map(mark), base: m.base && mark(m.base) };
}

/* ---------- one state after the other, at ?task=<any>&meanwhile=<one of these> ---------- */

const [SPLIT, DOCS, TEST] = ['src/refunds/split.ts', 'docs/refunds.md', 'test/split.test.ts'];
const of = (...paths: string[]) => paths.map((path) => ({ path }));
const said = (ago: Ago, pulls: MeanwhilePull[], more: Partial<Meanwhile> = {}): Meanwhile => ({ ...none, at: ago(3), pulls, pullCount: pulls.length, ...more });
const gift = (ago: Ago, more: Partial<MeanwhilePull> = {}) => pull(ago, 214, 'Refunds for gift cards', 'mira-k', 0.2, 38, { files: of(DOCS, TEST), ...more });
const clash = { conflict: 'yes', files: [{ path: SPLIT, conflict: true }, ...of(DOCS, TEST)] } as const;
const own = (ago: Ago, more: Partial<MeanwhilePull> = {}) => pull(ago, 219, 'Try the new card provider', 'you', 2, 26 * 60, { mine: true, draft: true, conflict: 'unknown', files: of(SPLIT), ...more });
const one = (ago: Ago, more: Partial<MeanwhileBase> = {}): MeanwhileBase => {
  const files = of(DOCS, TEST);
  return { ...base(ago), commits: [{ key: 'commit c1', id: 'c1'.padEnd(40, '0'), text: 'Say which card is charged first', by: 'Jonas Weber', at: ago(71), pull: 231 }], commitCount: 1, files, fileCount: files.length, ...more };
};
const LONG = 'Upgrade the payment library to version 5 and move every shop that still uses the old way to pay over to the new one, with the refunds, the reports and the mails that name a card, and say so in the docs';
const TITLES = ['Faster checkout', LONG, 'Kargo ücretini sepette göster', 'Remove the old card form', 'Bump the types'];
const PEOPLE = ['ada-l', 'ravi-s', 'chen-y', 'lena-b', 'omar-h'];
const some = (ago: Ago, n: number) => Array.from({ length: n }, (_, i) => pull(ago, 150 + i, TITLES[i % 5]!, PEOPLE[i % 5]!, 1 + i, 90 + i * 200, { conflict: i % 9 === 4 ? 'unknown' : 'no', files: of(TEST) }));

export const MEANWHILE: Record<string, (ago: Ago, coder: Id) => Meanwhile> = {
  shares: (ago) => said(ago, [gift(ago)]),
  onefile: (ago) => said(ago, [gift(ago, { conflict: 'yes', files: [{ path: SPLIT, conflict: true }] })]),
  unknown: (ago) => said(ago, [gift(ago, { conflict: 'unknown', files: [{ path: DOCS }, { path: SPLIT, uncommitted: true }, { path: TEST }] })]),
  draft: (ago) => said(ago, [gift(ago, { draft: true })]),
  own: (ago) => said(ago, [own(ago)]),
  late: (ago) => said(ago, [gift(ago, clash as never)], { at: ago(140), late: { at: ago(1) } }),
  told: (ago, chatId) => said(ago, [gift(ago, { ...(clash as object), told: { at: ago(12), chatId, same: true } })], { base: one(ago, { told: { at: ago(55), chatId, same: false } }) }),
  baseone: (ago) => said(ago, [], { base: one(ago) }),
  basemany: (ago) => said(ago, [], { base: base(ago) }),
  nogh: (ago) => ({ ...noGh(ago), base: one(ago) }),
  several: (ago) => said(ago, [gift(ago), ...some(ago, 4).slice(0, 3)]),
  two: (ago) => said(ago, [gift(ago, clash as never)], { base: one(ago) }),
  early: (ago) => said(ago, [gift(ago, { conflict: 'unknown', files: [{ path: SPLIT, uncommitted: true }] })]),
  many: (ago) => said(ago, [gift(ago, clash as never), own(ago, { conflict: 'yes', files: [{ path: SPLIT, conflict: true }] }), ...some(ago, 18)], { base: base(ago), pullCount: 46, more: true }),
  // So many files that the box with all of it has to be scrolled.
  long: (ago) => said(ago, [gift(ago, { title: LONG, files: Array.from({ length: 48 }, (_, i) => ({ path: `src/ödeme/sayfa-${i + 1}/a-rather-long-name-of-a-file.ts` })), fileCount: 60, more: true })]),
};

// In the box of a conflict with the base: whose lines they are.
export const clashed = (ago: Ago, ...paths: string[]): Meanwhile =>
  said(ago, [], { base: one(ago, { conflict: 'yes', files: paths.map((path) => ({ path, conflict: true })), fileCount: paths.length, commits: [{ key: 'commit c3', id: 'c3'.padEnd(40, '0'), text: 'Adres satırı telefonda taşmasın', by: 'Selin Aydın', at: ago(52), pull: 187 }] }) });

// Its implementer is in a turn, and nothing is committed yet.
export const early = (ago: Ago): Meanwhile => said(ago, [pull(ago, 190, 'One limit for all shops', 'jonas-w', 0.2, 38, { conflict: 'unknown', files: [{ path: 'src/api/limit.ts', uncommitted: true }] })]);
