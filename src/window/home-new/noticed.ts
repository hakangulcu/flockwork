// What the app noticed and nobody asked him about: a task that is busy without progress, others or two tasks at the
// same files, agents that went silent, what went wrong in a chat while it works, what Night mode did, and what GitHub says of a pull
// request. All of it goes on by itself, so it is never yellow and counts in no number: he decides whether it matters. Each has the name
// of its work first. It goes once it is not true any more, after he opened it, with Seen, and after three days. Pure.
import { literal } from '../../shared/literal';
import { nameOf } from '../../shared/says';
import { cutTo, named } from '../../shared/text';
import { watchedWords } from '../../shared/watched';
import type { Id, IsoTime, Watched } from '../../shared/protocol';
import { newsOf } from '../calm/task/meanwhileLines';
import { clock, type Model } from '../model';
import { whoOf } from '../night';
import { pairOf } from '../sameWork';
import { isSilent, lastSign, watchedAt } from '../side/around';
import type { Thing } from '../side/thing';
import { stalledOf } from '../taskUse';

export interface Noticed {
  key: string; // of its row: one for each task, pair or chat
  of: string[]; // what it tells of: once he opened it, it comes back only for something that is not among these
  matter: string[]; // the same after Seen: another file or commit is the same matter, a first conflict is another one
  name: string; // of the work, or of both
  says: string;
  projectId: Id;
  project: string; // its name
  since: IsoTime;
  thing: Thing; // that a press opens
  watched?: { chatId: Id; ids: Id[] }; // of Chat.watched: those that the row shows. "I know" puts them away, and the engine says how long they stand
}

export const NOTICED = 3; // rows that show; the rest is behind "2 more"
export const NEWS_FOR = 3 * 24 * 60 * 60_000;

const projectOf = (model: Model, projectId: Id) => ({ projectId, project: model.project(projectId)?.name ?? '' });
const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

// The tasks that Night mode started, until he has merged or finished them; the newest first.
function byNight(model: Model): Noticed[] {
  return model.tasks
    .filter((t) => t.night?.did === 'started' && t.status === 'open' && !t.merged)
    .sort((a, b) => b.night!.at.localeCompare(a.night!.at))
    .map((t) => {
      const by = model.named(t.suggestedBy);
      return { key: `night ${t.id}`, of: [t.night!.at], matter: ['started'], name: t.name, says: `Night mode started it.${by ? ` ${nameOf(by)} suggested it.` : ''}`, ...projectOf(model, t.projectId), since: t.night!.at, thing: { kind: 'task', id: t.id } };
    });
}

// What it let go on where the app would have asked him; the largest first. Also once it is off.
function letGo(model: Model): Noticed[] {
  return [...(model.app.night?.let ?? [])]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .map((x) => {
      const messages = x.what === 'messages';
      const [last, other] = x.chatIds;
      return {
        key: `night ${x.id}`,
        of: [`${x.asks}`],
        matter: ['let'],
        name: whoOf(model, x).join(', '),
        says: messages ? `They wrote each other ${x.count} messages, and Night mode let them go on.` : `It started ${x.count} agents in one turn, and Night mode let it go on.`,
        ...projectOf(model, x.projectId),
        since: x.at,
        thing: messages && x.chatIds.length === 2 ? { kind: 'talk', a: last!, b: other! } : { kind: 'chat', id: last! },
      };
    });
}

// A failed check first: he hears of who asked for changes when he opens the task.
const FAILED = 'failed';
function onGitHub(model: Model): Noticed[] {
  if (model.offline) return [];
  return model.tasks.flatMap((t) => {
    const { failed, asks } = t.pullNews ?? {};
    const news = failed ?? asks;
    if (!news || !t.pull || t.status !== 'open' || t.merged) return [];
    const says = failed ? `${failed.count === 1 ? '1 check' : `${failed.count} checks`} of pull request ${t.pull.number} failed.` : `${named(asks!.by)} asked for changes in pull request ${t.pull.number}.`;
    return [{ key: `pull ${t.id}`, of: [failed?.of, asks?.of].flatMap((x) => x ?? []), matter: [failed && FAILED, asks && 'asks'].flatMap((x) => x || []), name: t.name, says, ...projectOf(model, t.projectId), since: news.at, thing: { kind: 'task', id: t.id } }];
  });
}

const busy = (model: Model): Noticed[] =>
  stalledOf(model).map(({ task, since, why }) => ({ key: `busy ${task.id}`, of: [since], matter: [since], name: task.name, says: `Busy without progress. ${ended(why)}`, ...projectOf(model, task.projectId), since, thing: { kind: 'task', id: task.id } }));

// What others did at the files of a task: one row for each task, also while its implementer still works.
function meanwhile(model: Model): Noticed[] {
  if (model.offline) return [];
  return model.tasks.flatMap((t) => {
    const news = t.status === 'open' ? newsOf(t.meanwhile) : null;
    if (!news) return [];
    const conflict = [t.meanwhile?.base, ...(t.meanwhile?.pulls ?? [])].some((x) => x?.news && x.conflict === 'yes');
    return [{ key: `meanwhile ${t.id}`, of: news.of, matter: ['files', ...(conflict ? ['conflict'] : [])], name: t.name, says: [news.text, news.small].filter(Boolean).join(' · '), ...projectOf(model, t.projectId), since: news.at, thing: { kind: 'task', id: t.id } }];
  });
}

// Not of files that many tasks change: these say nothing about the work.
function same(model: Model): Noticed[] {
  if (model.offline) return [];
  return (model.app.sameWork ?? []).flatMap((s) => {
    const pair = s.usual ? null : pairOf(model, s);
    return pair ? [{ key: `same ${s.id}`, of: s.files, matter: ['same'], name: pair.names.join(', '), says: pair.says, ...projectOf(model, pair.projectId), since: s.since, thing: pair.thing }] : [];
  });
}

// Two or more of one chat: a single one stands on the map only.
function silent(model: Model): Noticed[] {
  return model.chats.flatMap((c) => {
    if (!model.live(c)) return [];
    // First by its own last sign: the look at the agents below each one takes longer.
    const signs = (c.agents ?? []).filter((a) => isSilent(a, model.now) && isSilent(a, model.now, c.agents)).map((a) => ({ id: a.id, at: lastSign(a, c.agents) }));
    if (signs.length < 2) return [];
    const task = model.task(c.taskId);
    return [{ key: `silent ${c.id}`, of: signs.map((x) => `${x.id} ${x.at}`), matter: signs.map((x) => x.id), name: task?.name ?? nameOf(c), says: `${task ? `${nameOf(c)}: ` : ''}${signs.length} agents silent for more than 6 min.`, ...projectOf(model, c.projectId), since: signs.map((x) => x.at).sort()[0]!, thing: { kind: 'silent' as const, chatId: c.id } }];
  });
}

// What the app saw go wrong in the events of a chat: one row for each kind, with the newest first.
const MOST_WATCHED = 3;
const MOST_SAID = 60; // letters of a command where several stand in the row
function watched(model: Model): Noticed[] {
  return model.chats.flatMap((c) =>
    [...new Set(c.watched?.map((w) => w.kind))].map((kind): Noticed => {
      const all = c.watched!.filter((w) => w.kind === kind);
      const shown = all.slice(-MOST_WATCHED).reverse();
      const words = (w: Watched) => {
        const what = literal(w.what.replace(/\s+/g, ' ').trim());
        const short = all.length > 1 && what.length > MOST_SAID ? `${cutTo(what, MOST_SAID).trimEnd()}…` : what;
        return `${w.agent && w.kind !== 'lost' ? `Agent ${w.agent.name}: ` : ''}${watchedWords({ ...w, what: short }, (at) => clock(at, model.now))}`;
      };
      const task = model.task(c.taskId);
      const more = all.length - shown.length;
      return {
        key: `watched ${c.id} ${kind}`,
        of: all.map((w) => w.id),
        matter: [],
        name: task?.name ?? nameOf(c),
        says: `${task ? `${nameOf(c)}: ` : ''}${[...shown.map(words), ...(more ? [`${more} more`] : [])].join(' · ')}`,
        ...projectOf(model, c.projectId),
        since: shown[0]!.since,
        thing: watchedAt(c, shown[0]!),
        watched: { chatId: c.id, ids: shown.map((w) => w.id) },
      };
    }),
  );
}

// What is kept of a line that he opened.
export const openedAs = (x: Pick<Noticed, 'key' | 'of'>): string => ['noticed', x.key, ...x.of].join('\n');

/* ---------- Seen ---------- */

// What is kept of those that he put away: the key of each with its matters. One entry for each key.
export type Away = readonly string[];
const read = (away: Away): Map<string, Set<string>> => new Map(away.map((x) => x.split('\n')).map(([key, ...matter]) => [key!, new Set(matter)]));
const written = (all: Map<string, Set<string>>): string[] => [...all].map(([key, matter]) => [key, ...matter].join('\n'));

export function putAway(away: Away, x: Pick<Noticed, 'key' | 'matter'>): Away {
  const all = read(away);
  const was = all.get(x.key) ?? [];
  all.delete(x.key); // the newest stands last
  return written(all.set(x.key, new Set([...was, ...x.matter])));
}
// A check that fails again after the failed ones were gone is another matter. The same list when nothing changed.
export function forgets(away: Away, model: Model): Away {
  if (model.offline) return away;
  const all = read(away);
  let changed = false;
  for (const t of model.tasks) {
    const key = `pull ${t.id}`;
    if (!t.pullNews || t.pullNews.failed || !all.get(key)?.delete(FAILED)) continue;
    changed = true;
    if (!all.get(key)!.size) all.delete(key);
  }
  return changed ? written(all) : away;
}

// First the lines that show, then the rest, each in the order of the kinds: what Night mode did, what waits on GitHub, what uses up a limit now, what costs him at the
// merge, what often ends by itself. The oldest of each kind has a place before the second one of another.
export function noticedOf(model: Model, opened: ReadonlySet<string>, away: Away = []): Noticed[] {
  const seen = new Map<string, Set<string>[]>();
  for (const x of opened) {
    const [what, key, ...of] = x.split('\n');
    if (what === 'noticed') seen.set(key!, [...(seen.get(key!) ?? []), new Set(of)]);
  }
  const put = read(away);
  const isNew = (x: Noticed) =>
    (!!x.watched || model.now - Date.parse(x.since) < NEWS_FOR) && !seen.get(x.key)?.some((was) => x.of.every((y) => was.has(y))) && !(!x.watched && put.has(x.key) && x.matter.every((y) => put.get(x.key)!.has(y)));
  const oldest = (of: Noticed[]) => of.sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
  const kinds = [byNight(model), letGo(model), oldest(onGitHub(model)), oldest(busy(model)), oldest(meanwhile(model)), oldest(same(model)), oldest(silent(model)), oldest(watched(model))].map((of) => of.filter(isNew));
  const shown = new Set([...kinds.flatMap((of) => of.slice(0, 1)), ...kinds.flatMap((of) => of.slice(1))].slice(0, NOTICED));
  const all = kinds.flat();
  return [...all.filter((x) => shown.has(x)), ...all.filter((x) => !shown.has(x))];
}
