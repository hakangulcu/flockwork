// What others did meanwhile at the files of the demo's tasks (?task=answers, passed, review and ready, and ?home=noticed): every name
// and word here is made up.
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
