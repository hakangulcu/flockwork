// What the app noticed and nobody asked him about: a task that is busy without progress, others or two tasks at the
// same files, agents that went silent, what went wrong in a chat, what Night mode did, and what GitHub says of a pull request. All of it goes on by itself, so it is never yellow and counts in no number: he decides whether it matters. Each line
// goes once it is not true any more, or after he opened it. Pure.
import { nameOf } from '../../shared/says';
import { cutTo, named } from '../../shared/text';
import { watchedWords } from '../../shared/watched';
import type { Id, IsoTime } from '../../shared/protocol';
import { newsOf } from '../calm/task/meanwhileLines';
import { clock, type Model } from '../model';
import { whoOf } from '../night';
import { pairOf } from '../sameWork';
import { isSilent, lastSign, watchedAt } from '../side/around';
import type { Thing } from '../side/thing';
import { stalledOf } from '../taskUse';

export interface Noticed {
  key: string; // of its line: one for each task, pair or chat
  of: string[]; // what it tells of: once he opened it, it comes back only for something that is not among these
  text: string;
  whole: string; // the same with the whole names
  small: string;
  since: IsoTime;
  lasts: boolean; // the line says for how long, else since when
  thing: Thing; // that a press opens
}

export const NOTICED = 3; // lines that show; the rest is behind "2 more"
const NAME = 40; // letters of a name: what the line says of it stays in sight

const cut = (name: string) => (name.length > NAME ? `${cutTo(name, NAME).trimEnd()}…` : name);
const under = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');
const projectOf = (model: Model, id: Id) => model.project(id)?.name;

// The tasks that Night mode started, until he has merged or finished them; the newest first.
function byNight(model: Model): Noticed[] {
  return model.tasks
    .filter((t) => t.night?.did === 'started' && t.status === 'open' && !t.merged)
    .sort((a, b) => b.night!.at.localeCompare(a.night!.at))
    .map((t) => {
      const by = model.named(t.suggestedBy);
      const text = (name: string) => `Night mode started “${name}”`;
      return { key: `night ${t.id}`, of: [t.night!.at], text: text(cut(t.name)), whole: text(t.name), small: under(by && `Suggested by ${nameOf(by)}`, projectOf(model, t.projectId)), since: t.night!.at, lasts: false, thing: { kind: 'task', id: t.id } };
    });
}

// What it let go on where the app would have asked him; the largest first. Also once it is off.
function letGo(model: Model): Noticed[] {
  return [...(model.app.night?.let ?? [])]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .map((x) => {
      const messages = x.what === 'messages';
      const text = (names: string[]) => (messages ? `${named(names)} wrote each other ${x.count} messages` : `${names[0]} started ${x.count} agents in one turn`);
      const [last, other] = x.chatIds;
      return {
        key: `night ${x.id}`,
        of: [`${x.asks}`],
        text: text(whoOf(model, x, cut)),
        whole: text(whoOf(model, x)),
        small: under(`Night mode let ${messages ? 'them' : 'it'} go on`, projectOf(model, x.projectId)),
        since: x.at,
        lasts: false,
        thing: messages && x.chatIds.length === 2 ? { kind: 'talk', a: last!, b: other! } : { kind: 'chat', id: last! },
      };
    });
}

// A failed check first: he hears of who asked for changes when he opens the task.
function onGitHub(model: Model): Noticed[] {
  if (model.offline) return [];
  return model.tasks.flatMap((t) => {
    const { failed, asks } = t.pullNews ?? {};
    const news = failed ?? asks;
    if (!news || !t.pull || t.status !== 'open' || t.merged) return [];
    const says = failed ? `${failed.count === 1 ? '1 check' : `${failed.count} checks`} failed` : `${named(asks!.by)} asked for changes`;
    const text = (name: string) => `${says}: ${name}`;
    return [{ key: `pull ${t.id}`, of: [failed?.of, asks?.of].flatMap((x) => x ?? []), text: text(cut(t.name)), whole: text(t.name), small: under(`Pull request #${t.pull.number}`, projectOf(model, t.projectId)), since: news.at, lasts: false, thing: { kind: 'task', id: t.id } }];
  });
}

function busy(model: Model): Noticed[] {
  return stalledOf(model).map(({ task, since, why }) => {
    const text = (name: string) => `${name} is busy without progress`;
    return { key: `busy ${task.id}`, of: [since], text: text(cut(task.name)), whole: text(task.name), small: under(why, projectOf(model, task.projectId)), since, lasts: true, thing: { kind: 'task', id: task.id } };
  });
}

// What others did at the files of a task: one line for each task, also while its implementer still works.
function meanwhile(model: Model): Noticed[] {
  if (model.offline) return [];
  return model.tasks.flatMap((t) => {
    const news = t.status === 'open' ? newsOf(t.meanwhile) : null;
    if (!news) return [];
    const text = (name: string) => `${news.text}: ${name}`;
    return [{ key: `meanwhile ${t.id}`, of: news.of, text: text(cut(t.name)), whole: text(t.name), small: under(news.small, projectOf(model, t.projectId)), since: news.at, lasts: false, thing: { kind: 'task', id: t.id } }];
  });
}

// Not of files that many tasks change: these say nothing about the work.
function same(model: Model): Noticed[] {
  if (model.offline) return [];
  return (model.app.sameWork ?? []).flatMap((s) => {
    const pair = s.usual ? null : pairOf(model, s, cut);
    return pair ? [{ key: `same ${s.id}`, of: s.files, text: pair.text, whole: pairOf(model, s)!.text, small: under(pair.small, projectOf(model, pair.projectId)), since: s.since, lasts: false, thing: pair.thing }] : [];
  });
}

// Two or more of one chat: a single one stands on the map only.
function silent(model: Model): Noticed[] {
  return model.chats.flatMap((c) => {
    if (!model.live(c)) return [];
    // First by its own last sign: the look at the agents below each one takes longer.
    const signs = (c.agents ?? []).filter((a) => isSilent(a, model.now) && isSilent(a, model.now, c.agents)).map((a) => ({ id: a.id, at: lastSign(a, c.agents) }));
    if (signs.length < 2) return [];
    const text = `${signs.length} agents silent for more than 6 min`;
    return [{ key: `silent ${c.id}`, of: signs.map((x) => `${x.id} ${x.at}`), text, whole: text, small: under(nameOf(c), model.task(c.taskId)?.name, projectOf(model, c.projectId)), since: signs.map((x) => x.at).sort()[0]!, lasts: true, thing: { kind: 'silent' as const, chatId: c.id } }];
  });
}

// What the app saw go wrong in the events of a chat, one line each.
function watched(model: Model): Noticed[] {
  return model.chats.flatMap((c) =>
    (c.watched ?? []).map((w) => {
      const text = (short: (t: string) => string) => watchedWords({ ...w, what: short(w.what) }, (at) => clock(at, model.now));
      return { key: `watched ${c.id} ${w.id}`, of: [w.id], text: text(cut), whole: text((t) => t), small: under(w.agent && w.kind !== 'lost' ? `Agent ${w.agent.name}` : undefined, nameOf(c), projectOf(model, c.projectId)), since: w.since, lasts: w.kind === 'long', thing: watchedAt(c, w) };
    }),
  );
}

// What is kept of a line that he opened.
export const openedAs = (x: Pick<Noticed, 'key' | 'of'>): string => ['noticed', x.key, ...x.of].join('\n');

// First the lines that show, then the rest, each in the order of the kinds: what Night mode did, what waits on GitHub, what uses up a limit now, what costs him at the
// merge, what often ends by itself. The oldest of each kind has a place before the second one of another.
export function noticedOf(model: Model, opened: ReadonlySet<string>): Noticed[] {
  const seen = new Map<string, Set<string>[]>();
  for (const x of opened) {
    const [what, key, ...of] = x.split('\n');
    if (what === 'noticed') seen.set(key!, [...(seen.get(key!) ?? []), new Set(of)]);
  }
  const isNew = (x: Noticed) => !seen.get(x.key)?.some((was) => x.of.every((y) => was.has(y)));
  const oldest = (of: Noticed[]) => of.sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
  const kinds = [byNight(model), letGo(model), oldest(onGitHub(model)), oldest(busy(model)), oldest(meanwhile(model)), oldest(same(model)), oldest(silent(model)), oldest(watched(model))].map((of) => of.filter(isNew));
  const shown = new Set([...kinds.flatMap((of) => of.slice(0, 1)), ...kinds.flatMap((of) => of.slice(1))].slice(0, NOTICED));
  const all = kinds.flat();
  return [...all.filter((x) => shown.has(x)), ...all.filter((x) => !shown.has(x))];
}
