// Who is on the map: from the state of the app to chats, agents and talks. Whoever was there stays the same object and keeps his
// place; who is new comes behind the others. No sizes and no drawing here.
import { IN_CLAUDE_APP, STILL_READING, isCutOff, stepText } from '../../../model';
import { asksHim, atWork, startsNow, talks, teams, wordsOf, works, type MapAgent, type MapChat, type MapEvent, type MapState, type Work } from '../../../../shared/map-data';
import { usedAccount, type Chat as Protocol, type Id, type Message, type TranscriptEvent } from '../../../../shared/protocol';
import { MIN, HALVES, WINGS, ahead, countOf, isLive, type Agent, type Chat, type ChatState, type Group, type Half, type Model, type Msg, type Part, type Say, type Saying, type Squad, type Talk, type Trip, type Wing, isSilent, level, newModel, one, wide } from './model';
import { endedWords, isShort } from '../../../counts';
import { countsOf, shownOf, together, type Question } from './questions';
import { agentsBeside, jobsOf } from '../../../../shared/jobs';
import { allOf, atWorkIn, brokenJobs, liveIn, readerOf as trackReader, silentIn, trackAt, tracksOf } from './tracks';
import { pairOfWho, buildsOf } from '../../../both/words';
import { clockOf } from '../../../calm/parts';
import { staysCutOff } from '../../../../shared/cuts';
import { askedAt, waitsSince } from '../../../waitsSince';
import { FAILED, SILENT, canceledThere, chatSays, commandFailed, endedAsking, isPresent, limitUntil, lineOf, modelOn, nameIn, nameOf, nameParts, planSays, saidNothing, silentFor, usedUp } from '../../../../shared/says';
import { NOT_HEARD } from '../../../told';
import { hisOf, rowsOf } from '../hands/column';
import { type Arranged, BUNCH, PAIR, howMany, isPair, release } from '../hands/places';
import { beyondOf, farKey } from './beyond';
import { OLDER_OF, adopt, countOf as countIn, isShown, isleBy, isleOf, isleOfOlder, titleOf } from './free';
import { gaps } from './camera';
import { telling } from './pieces';
import { clean, wrap } from './text';

export interface Input {
  app: MapState;
  transcripts: Readonly<Record<Id, readonly TranscriptEvent[]>>;
  project: Id;
  offline?: boolean;
  keeps?: ReadonlySet<Id>; // chats that never become older ones
  guests?: ReadonlySet<Id>; // chats that stand here for a while, also older ones (Model.guests)
  arranged?: Arranged; // where he put them, and his groups
  signs?: ReadonlyMap<Id, 'open' | 'failed'>; // the tasks that are not over although their chats finished (Model.signs)
  saw?: ReadonlySet<Id>; // what failed and he has seen (Model.saw)
  counts?: { left?: readonly Id[]; reads: boolean }; // of the head of the map (counts.ts): who is in no number, and whether the open chats are still looked for
}

export const TOLD = 'told:'; // the id of such lines on a card begins so (Card.told); the id of the chat follows
const NOT_FOUND = 'not-found:'; // the id of a chat that the engine did not find begins so; the name the other side gave follows
const SAYS = 14; // sentences that are kept of a chat
const CUT = 'The app quit in the middle of its turn. Your last message may not have been handled.'; // as on Home
const FEW = 9; // up to so many agents stand on one side
const MANY = 12; // from here on a chat has many: one line for each, and a list of what came out
const MARKS = 90; // of those that ended: more are only counted
const BRIEF = 20; // letters of a name
const RECENT = 6 * 60 * MIN; // work where nothing went on for longer is older
const FRESH = 60 * MIN; // and never one where something went on since then
const WORKS = 8; // pieces of work: with so many on the map one at rest is older too
const FEW_LED = 6; // up to so many that a chat leads stand in the order of their start: so one reads how the work went
export const AGAIN = 'It is open again. Write to it to go on.'; // the words of Home after Restart
const NOISE = /^(Runs a command|Wait on|[A-Z][a-z]+[A-Z]\w+|Reads \S+\.(png|jpg))$/;

// Each time is written once a day: to write one costs more than to draw it, and from the next day on it says its day too.
const clocks = new Map<number, string>();
let [from, to] = [0, 0]; // the day they were written on
export function clock(at: number): string {
  const now = Date.now();
  if (now < from || now >= to) {
    const day = new Date(now);
    [from, to] = [day.setHours(0, 0, 0, 0), day.setDate(day.getDate() + 1)];
    clocks.clear();
  }
  let s = clocks.get(at);
  if (s === undefined) {
    if (clocks.size > 5000) clocks.clear();
    clocks.set(at, (s = clockOf(at)));
  }
  return s;
}
export const lasted = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
export const plural = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
export const cap = (s: string): string => (s ? s[0]!.toLocaleUpperCase('en') + s.slice(1) : s);
const time = (iso: string | null | undefined): number | null => (iso ? Date.parse(iso) : null);

/* ---------- words ---------- */

// With its task before it, it is not split, nor when the first part alone would be the name of two.
export function parts(c: Chat): [name: string, about: string] {
  return c.name === c.role && !c.twin ? nameParts(c.name) : [c.name, ''];
}
// As the user wrote it: nameParts() begins the second part with a capital letter, because there it stands alone.
const inTwo = (name: string): [first: string, about: string] => {
  const [first, about] = nameParts(name);
  return [first, about && name.slice(first.length + 2)];
};
// The lines of its name. Where they have no room for all of a name that begins like another one, its first part gives way.
export function nameLines(c: Chat, name: string, lay: (s: string) => string[]): string[] {
  const all = lay(name);
  const [first, about] = inTwo(c.name);
  return c.twin && about && all.at(-1)!.endsWith('…') ? lay(`${upTo(first, 12)}: ${about}`) : all;
}
// What he typed can come with tags of the CLI around it.
const bare = (s: string): string => s.replace(/<\/?[a-z][\w-]*(\s[^>]*)?>/gi, ' ').replace(/\s+/g, ' ').trim() || s;
const upTo = (n: string, most: number): string => {
  const cut = n.lastIndexOf(' ', most);
  return n.length > most && cut > 0 ? `${n.slice(0, cut).replace(/[\s,;:–-]+$/, '')}…` : n;
};
// by: who says it. To one of the same task its task is no news. A long name of a task is cut, not whose chat it is.
export function short(c: Chat, by?: Chat): string {
  if (c.name === c.role) {
    const [first, about] = inTwo(c.name);
    return !c.twin || !about ? upTo(first, 28) : c.name.length <= 28 ? c.name : `${upTo(first, Math.max(12, 26 - about.length))}: ${upTo(about, 28)}`;
  }
  const role = upTo(c.role, 28);
  if (by && by.now.taskId === c.now.taskId) return role;
  return `${upTo(c.name.slice(0, -c.role.length - 3), Math.max(12, 25 - role.length))} · ${role}`;
}
export const doing = (a: Agent): string => (a.now.step && !NOISE.test(a.now.step) ? a.now.step : '');
export const why = (a: Agent): string => doing(a) || (a.now.result ? clean(a.now.result) : '');

// A time of today by the clock, one of these days with its day, an older one by its date.
export function when(m: Model, at: number): string {
  return Math.abs(m.now - at) < 6 * 24 * 60 * MIN ? clock(at) : new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function untilThen(m: Model, c: Chat): string {
  const until = limitUntil(c.now, m.now);
  return usedUp(until ? when(m, Date.parse(until)) : '');
}
// Its CLI ended with an error, and he has not seen that yet: what the head counts, as every page does.
export const broke = (m: Model, c: Chat): boolean => c.now.state === 'crashed' && !m.saw.has(c.id);
export const badOnes = (m: Model, c: Chat): number => (c.asked ? c.asked.filter((q) => q.is === 'failed' && !m.saw.has(q.id)).length : Number(broke(m, c)));
// The chats that the head counts as failed: with one that answered a short question, their one card.
export const brokenOnes = (m: Model): Chat[] => m.chats.filter((c) => badOnes(m, c) > 0);
// Those whose last turn ended with a question to him that is still open (counts.ts, questionOf), the newest first.
export function endedOnes(m: Model): Chat[] {
  const at = (c: Chat): string => endedAsking(c.now as Protocol)?.at ?? '';
  return m.offline ? [] : m.chats.filter(at).sort((a, b) => at(b).localeCompare(at(a)) || a.id.localeCompare(b.id));
}
const resting = (c: Chat): boolean => c.now.state === 'idle' || c.now.state === 'finished_unread';
// What stands at the top right of its card.
// Who needs him steps back for nothing.
export const calls = (o: Chat | Agent | undefined): boolean => o?.is === 'chat' && (o.asks !== null || o.now.state === 'crashed');
export function stateOf(m: Model, c: Chat): ChatState {
  if (m.offline) return { k: 'rests', text: 'Not known' };
  if (c.asks !== null) return { k: 'asks', text: c.cut ? 'Cut off' : 'Asks you' };
  if (c.now.state === 'crashed') {
    const at = time(c.now.words?.failed?.at ?? c.now.lastTurnAt);
    return { k: 'failed', text: at === null ? FAILED : `${FAILED} ${when(m, at)}`, short: FAILED };
  }
  if (c.now.state === 'account_limit') return { k: 'limit', text: cap(untilThen(m, c)), short: cap(usedUp('')) };
  if (c.now.quietSince) return { k: 'silent', text: silentFor(lasted(m.now - Date.parse(c.now.quietSince))), short: SILENT };
  if (c.works) return { k: 'works', text: startsNow(c.now) ? 'Starting' : 'At work' };
  if (c.now.asksTrust) return { k: 'rests', text: 'Waits' };
  if (c.restarted !== null) return { k: 'rests', text: `Restarted ${when(m, c.restarted)}` };
  const canceled = time(canceledThere(c.now));
  if (canceled !== null) return { k: 'rests', text: `Stopped ${when(m, canceled)}` };
  if (c.now.state === 'waiting_for_chat') {
    const other = m.byId.get(c.now.waitingFor ?? '');
    return { k: 'rests', text: `Waits for ${other?.is === 'chat' ? short(other, c) : 'a chat'}`, short: 'Waits for a chat' };
  }
  if (staysCutOff(c.now)) return { k: 'rests', text: 'Cut off' };
  if (resting(c) && commandFailed(c.now)) return { k: 'failed', text: `${FAILED} ${when(m, c.last)}`, short: FAILED };
  if (c.now.state !== 'stopped') return { k: 'rests', text: c.asked || c.says.length || !saidNothing(c.now as Protocol) ? `Finished ${when(m, c.last)}` : 'New' };
  const at = time(c.now.stoppedAt); // only he stops a chat so
  return at === null ? { k: 'rests', text: `Stopped ${when(m, c.last)}` } : { k: 'rests', text: `Stopped by you ${when(m, at)}`, short: `Stopped ${when(m, at)}` };
}

const said = new WeakMap<readonly TranscriptEvent[], Say[]>();
function saysOf(lines: readonly TranscriptEvent[] = []): Say[] {
  let out = said.get(lines);
  if (!out) {
    out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < SAYS; i--) {
      const { item, at } = lines[i]!;
      const text = item.type === 'assistant_text' ? clean(item.text.slice(0, 4000)) : '';
      if (text) out.unshift({ at: Date.parse(at), text });
    }
    said.set(lines, out);
  }
  return out;
}

// Since when it waits for him. A question on its own screen comes without a time: then it is when this window first saw it, kept by the
// state in which the chat asked. After a reload that is now, so it never stands before one whose time is known.
const firstSeen = new WeakMap<MapChat, number>();
function sinceOrSeen(c: MapChat, before: MapChat, isCut: boolean, lines: readonly TranscriptEvent[] | undefined, now: number): [since: number, timed: boolean] {
  const known = waitsSince(c, isCut, lines);
  if (known !== null) return [known, true];
  const at = firstSeen.get(c) ?? firstSeen.get(before) ?? now;
  firstSeen.set(c, at);
  return [at, false];
}
// When it failed.
export const failedAt = (c: Chat): number => time(c.now.words?.failed?.at ?? c.now.lastTurnAt) ?? c.born;
// The question whether the project is trusted holds up all its chats: it comes before the others. One that was cut off asks nothing: it
// comes after all who ask.
const holdsMost = (c: Chat): number => (c.cut ? -1 : Number(c.asks !== null && !!c.now.asksTrust));
const restedAt = (c: Chat): number => time(c.now.lastTurnAt) ?? c.born;
// Those who wait for him, who waits longest first. Of several that the window saw at once and whose time nobody tells, the one whose
// last turn ended first: none began to ask before that.
export const askers = (m: Model): Chat[] => m.chats.filter((c) => c.asks !== null).sort((a, b) => holdsMost(b) - holdsMost(a) || a.since - b.since || restedAt(a) - restedAt(b) || (a.id < b.id ? -1 : 1));
// What so many of them do. cut: one of them was cut off, and asks nothing. "2 ask you", "1 waits for you".
export const wantHim = (n: number, cut: boolean): string => (cut ? `${n === 1 ? 'waits' : 'wait'} for you` : `${n === 1 ? 'asks' : 'ask'} you`);

// Nothing new for this map: only another project moved on, or a chat ran a command between two sentences.
export function sameHere(was: Input, now: Input): boolean {
  if (was.project !== now.project || was.app.messages !== now.app.messages || was.app.tasks !== now.app.tasks || was.app.removedChats !== now.app.removedChats || was.app.accounts !== now.app.accounts) return false;
  const [a, b] = [was, now].map((x) => x.app.chats.filter((c) => c.projectId === x.project)) as [MapChat[], MapChat[]];
  const jobs = (x: Input) => x.app.projects?.map((p) => p.jobs).filter((l) => l?.length) ?? [];
  const [j1, j2] = [jobs(was), jobs(now)];
  if (j1.length !== j2.length || j1.some((l, i) => l !== j2[i])) return false;
  const says = (x: Input, id: Id) => saysOf(x.transcripts[id]);
  const waits = (x: Input, c: MapChat) => (asksHim(c) ? askedAt(x.transcripts[c.id]) : isCutOff(c, x.transcripts[c.id])); // its lines can come after it
  return a.length === b.length && b.every((c, i) => c === a[i] && says(was, c.id).length === says(now, c.id).length && says(was, c.id).at(-1)?.at === says(now, c.id).at(-1)?.at && waits(was, c) === waits(now, c));
}

/* ---------- him, and who is there ---------- */

// Its last turn ended with a question to him that is still open.
const asksAtEnd = (c: MapChat | undefined): boolean => !!c && !!endedAsking(c as Protocol);

// Says true when somebody came or left.
export function sync(m: Model, { app: whole, transcripts, project, offline = false, keeps, guests: visitors, arranged, signs, saw, counts }: Input, at: number): boolean {
  const { app, within, all: questions } = together(whole, project, transcripts);
  m.within = within;
  const guests = visitors && new Set([...visitors].map((id) => within.get(id) ?? id));
  const now = offline && m.offline ? m.now : at; // time stands still while nothing is known
  const knew = !m.offline;
  m.now = now;
  m.offline = offline;
  const accounts = new Map((app.accounts ?? []).map((a) => [a.id, a]));
  const known = new Map(app.chats.map((c) => [c.id, c]));
  const tasks = new Map(app.tasks.map((t) => [t.id, t]));
  m.tasks = tasks;
  m.signs = signs ?? new Map();
  m.saw = saw ?? new Set();
  m.uncounted = new Set(counts?.left);
  const called = (id: Id) => nameIn(known.get(id)!, tasks.get(known.get(id)!.taskId ?? ''));

  // Work of long ago is older. Who stands there already stays.
  const all = works(app, project);
  const halted = (id: Id) => ['account_limit', 'crashed'].includes(known.get(id)?.state ?? '');
  const jobs = (whole.projects ?? []).flatMap((p) => p.jobs ?? []);
  const goOn = new Set(jobs.flatMap((j) => (j.state === 'working' || j.state === 'asks' ? [j.leadId] : []))); // an agent of another chat can work on it
  const rests = all.filter((w) => !w.atWork && !w.chats.some((c) => goOn.has(c.id)) && !w.chats.some((c) => halted(c.id) || keeps?.has(c.id) || guests?.has(c.id)) && !w.asks.length && !w.chats.some((c) => (m.byId.has(c.id) && !m.guests.has(c.id)) || m.left.has(c.id) || known.get(c.id)?.unread || known.get(c.id)?.asksTrust || asksAtEnd(known.get(c.id))));
  rests.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  const busy = all.length - rests.length;
  const rested = (w: Work) => now - Date.parse(w.lastAt);
  const older = new Set(rests.filter((w, i) => busy + i > 0 && rested(w) > FRESH && (rested(w) > RECENT || busy + i >= WORKS)));
  const here = all.filter((w) => !older.has(w));
  // Who comes only because he asked who heard something goes again with the answer.
  m.guests = new Set(guests ? here.filter((w) => w.chats.some((c) => guests.has(c.id)) && w.chats.every((c) => m.guests.has(c.id) || !m.byId.has(c.id))).flatMap((w) => w.chats.map((c) => c.id)) : []);
  m.older = rests.filter((w) => older.has(w)).flatMap((w) => w.chats.map((c) => ({ id: c.id, name: known.has(c.id) ? called(c.id) : '', of: w.chats[0]!.id })));

  const orders = new Map<Id, Message>();
  for (const x of app.messages) if (x.from === 'user' && x.kind === 'user' && !x.byApp && x.status !== 'dropped' && x.status !== 'failed') orders.set(x.to, x);

  const was = m.byId;
  const hadJobs = new Map(m.jobs.map((t) => [t.id, t]));
  m.byId = new Map();
  const chats: Chat[] = [];
  m.roots = [];
  let changed = false;
  for (const w of here)
    for (const member of w.chats) {
      const now1 = known.get(member.id)!;
      const had = was.get(member.id);
      const c = had?.is === 'chat' ? had : newChat(now1, m.alive ? 0 : 1);
      if (c !== had) changed = true;
      const uses = usedAccount(now1);
      const parent = member.by && member.by !== 'user' ? m.byId.get(member.by) : undefined;
      c.parent = parent?.is === 'chat' ? parent : null;
      c.his = member.by === 'user';
      c.by = c.parent || c.his ? null : (member.by && known.has(member.by) ? called(member.by) : (member.byName ?? null));
      c.kids = [];
      // Nobody tells when a chat was started again: the window sees that it stands no longer as failed.
      if (knew && c.now.state === 'crashed' && ['starting', 'idle'].includes(now1.state) && c.now.moved?.at === now1.moved?.at) c.restarted = now;
      const before = c.now;
      c.now = now1;
      c.asked = questions.get(c.id) ?? null;
      c.name = called(c.id);
      const pair = pairOfWho(tasks.get(now1.taskId ?? ''), c.id);
      c.builds = pair ? buildsOf(pair) : '';
      const first = pair?.made ? tasks.get(pair.other) : undefined;
      if (first?.coderChatId) c.name = called(first.coderChatId); // the line below it says the rest
      c.role = nameOf(now1);
      c.vendor = accounts.get(now1.accountId)?.provider ?? null;
      c.account = uses ? (accounts.get(uses)?.name ?? '') : IN_CLAUDE_APP.name;
      // The same sentence as on the other pages, and before it what it said earlier.
      const line = chatSays(now1 as Protocol);
      const all = saysOf(transcripts[c.id]);
      const says = line?.kind === 'said' && line.at ? [...all.filter((x) => x.at < Date.parse(line.at!)), { at: Date.parse(line.at), text: line.asks ? lineOf(line) : line.text }] : line?.kind === 'failed' && line.at && commandFailed(now1) ? [...all, { at: Date.parse(line.at), text: line.text }] : all;
      const step = stepText(now1 as Protocol);
      c.says = says.length || !step || startsNow(now1) ? says : [{ at: time(now1.step!.since) ?? now, text: step }];
      const old = c.says.at(-1);
      c.doing = !atWork(now1) || offline || !old || old.at >= (time(now1.words?.orderAt) ?? 0) ? null
        : step && !startsNow(now1) && !now1.quietSince ? { text: step, step: true } // of a silent one the foot of the card says it
        : { text: lineOf({ kind: 'said', text: old.text, at: new Date(old.at).toISOString(), quoted: true, chatId: c.id, old: true }, { clock: (at) => when(m, Date.parse(at)) }), step: false };
      // The step of its own plan, where its last sentence was before its order, or tells him nothing.
      const plan = !offline && !now1.quietSince ? planSays(now1 as Protocol) : null;
      if (plan && (!old || !telling(old.text) || (c.doing && !c.doing.step))) c.doing = { text: plan, step: true };
      const order = orders.get(c.id);
      const typed = now1.words?.asked; // also what he wrote to it outside the app
      c.order = typed && !typed.byChat && (!order || typed.at > order.at) ? { at: Date.parse(typed.at), text: bare(typed.text) } : order ? { at: Date.parse(order.at), text: bare(wordsOf(order)) } : null;
      const asked = c.asks !== null;
      c.cut = !offline && !asksHim(now1) && isCutOff(now1, transcripts[c.id]);
      c.asks = c.cut ? CUT : !offline && asksHim(now1) ? (now1.openRequests?.[0]?.question ?? now1.needs?.[0]?.what ?? now1.screenWaits ?? step ?? '') : null;
      if (c.asks !== null) [c.since, c.timed] = sinceOrSeen(now1, before, c.cut, transcripts[c.id], now);
      // Nothing moves away under him when one was answered: the map stands, and the card keeps its room (layout.ts).
      if (asked && c.asks === null && !m.all) stand(m);
      c.works = !offline && atWork(now1);
      if (c.restarted !== null) {
        const since = Math.max(c.says.at(-1)?.at ?? 0, c.order?.at ?? 0, time(now1.words?.orderAt) ?? 0, time(now1.lastTurnAt) ?? 0);
        if (since > c.restarted || !['starting', 'idle'].includes(now1.state)) c.restarted = null;
      }
      c.last = Math.max(now1.found && now1.lastTurnAt ? 0 : c.born, c.says.at(-1)?.at ?? 0, time(now1.lastTurnAt) ?? 0, c.works ? (time(now1.step?.since) ?? 0) : 0);
      m.byId.set(c.id, c);
      chats.push(c);
      (c.parent ? c.parent.kids : m.roots).push(c);
      const its = jobs.length && !c.asked ? jobsOf(whole, c.id, at).stand : [];
      c.jobs = its.length ? tracksOf(m, c, its, hadJobs) : [];
      if (agentsOf(m, c, jobs.length ? { ...now1, agents: agentsBeside(whole, now1 as Protocol) } : now1, was, now)) changed = true;
    }
  changed ||= chats.length !== m.chats.length;
  m.chats = chats;
  m.jobs = chats.flatMap((c) => c.jobs);
  changed ||= m.jobs.length !== hadJobs.size || m.jobs.some((t) => !hadJobs.has(t.id));
  // What he moved and grouped. In a group stands who is not led by somebody in it.
  if (m.held) {
    // Who leaves meanwhile leaves his hand too; the rest stays in it.
    const { id } = m.held;
    m.held.all = m.held.all.filter(([c]) => m.byId.get(c.id) === c);
    if ((!m.held.all.length && !m.held.name) || (!id.startsWith(BUNCH) && !m.byId.has(id))) release(m);
  }
  m.joins = arranged?.joins ?? m.joins;
  for (const id of m.picked) if (!m.byId.has(id)) m.picked = new Set([...m.picked].filter((x) => m.byId.has(x)));
  m.places = arranged?.places ?? m.places;
  // One looks first at who asks him, then at what was cut off, then at what failed, then where most goes on.
  const urgent = (c: Chat): number => (c.asks !== null ? (c.cut ? 5e5 : 1e6) : c.now.state === 'crashed' ? 1e5 : liveIn(c) + (c.works ? 0.5 : 0));
  const most = (l: readonly Chat[]) => [...l].sort((a, b) => urgent(b) - urgent(a) || holdsMost(b) - holdsMost(a) || (a.asks !== null ? a.since - b.since : 0) || b.last - a.last)[0]?.id ?? null;
  if (chats.length || (arranged?.free && !counts?.reads)) m.opened ??= now; // while the open chats are still looked for, his tasks only seem to be empty
  if (!m.first || !m.byId.has(m.first) || opens(m)) m.first = most(chats);
  inOrder(m, !!arranged?.free);
  adopt(m, arranged?.free, (id) => !m.uncounted.has(id) && !isShort(known.get(id) ?? { found: null, parentId: null }));
  if (m.isles && m.held && (offline || (m.held.name && !isleBy(m, m.held.id)))) release(m); // the task went, or nothing that he does reaches the engine
  const old = new Map(m.bunches.map((g) => [g.id, g.frame]));
  for (const c of chats) c.bunch = null;
  const begins = chats.map((c) => (c.name === c.role ? nameParts(c.name)[0] : ''));
  chats.forEach((c, i) => (c.twin = begins[i] !== '' && begins.indexOf(begins[i]!) !== begins.lastIndexOf(begins[i]!)));
  m.bunches = (arranged?.groups ?? []).flatMap(({ id, name, chats: ids }) => {
    const all = chats.filter((c) => ids.includes(c.id));
    if (isPair(id)) all.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); // the one that asked stands above, whoever works
    const own = all.filter((c) => {
      for (let p = c.parent; p; p = p.parent) if (all.includes(p)) return m.places.has(c.id);
      return true;
    });
    if (m.isles && own.some((c) => isleOf(m, c) !== isleOf(m, own[0]!))) return [];
    for (const c of own) c.bunch = id;
    return own.length ? [{ id, name, all: ids, chats: own, frame: old.get(id) ?? { x: 0, y: 0, w: 0, h: 0 } }] : [];
  });
  const groups = m.bunches.map((g) => ({ id: g.id, chats: g.chats.map((c) => c.id), ...(isPair(g.id) ? { fixed: true as const } : {}) }));
  const his = hisOf(m.places, groups);
  const rows = rowsOf(m.roots, m.mid?.id ?? null, his, groups.filter((g) => !his.has(g.chats[0]!)));
  const column = (id: Id | '') => (rows.get(id) ?? []).filter((e) => !his.has(e.id)).map((e) => m.byId.get(e.id) as Chat);
  for (const c of chats) [c.led, c.away] = [column(c.id), !column(c.parent?.id ?? '').includes(c)];
  // One chat shows who its agents are: the one he pressed, else the first of those that have some.
  const open = m.unfolded ? m.byId.get(m.unfolded) : undefined;
  if (open?.is !== 'chat' || !open.agents.length || (opens(m) && !m.sel)) m.unfolded = most(chats.filter((c) => c.agents.length));
  m.agents = chats.flatMap((c) => c.agents);
  talksOf(m, app, project, now);
  newest(m);
  if (m.hov && !stands(m, m.hov)) m.hov = null;
  m.recount = m.fresh = true;
  return changed;
}

// He answered: a map that is cut does not go to the next one by itself. What he looks at stays where it is until he moves the map, or
// fits it, or all of it can be read (camera.ts). One that shows all goes on showing all.
function stand(m: Model): void {
  m.opened = -Infinity; // it has found its order
  if (!m.cut) return;
  if (m.auto || m.back?.auto) m.answered = gaps(m);
  if (m.back) m.back.auto = false;
  if (!m.auto || !m.alive) return;
  m.chosen = true;
  m.auto = false;
  m.aim = null;
}

// The buttons on the cards as they are now, by what they are for. A question that was answered is seen by sync; also when those of
// another card go, or others come in their place, nothing moves under him.
export function buttonsOn(m: Model, now: ReadonlyMap<Id, string>): void {
  for (const c of m.chats) {
    const of = now.get(c.id) ?? null;
    if (c.askOf !== null && c.askOf !== of && c.asks === null && !m.all) stand(m);
    if (of === null) c.askH = c.askF = c.askMore = 0;
    c.askOf = of;
  }
}

// For how many minutes nothing went on in a piece of work, with all whom that chat leads. -1: one of them is at work or asks him.
function restedIn(m: Model, c: Chat): number {
  const its = tree(c);
  if (its.some((q) => q.works || q.asks !== null || atWorkIn(m, q))) return -1;
  return Math.max(0, Math.round((m.now - Math.max(...its.flatMap((q) => [q.last, ...allOf(q).map((j) => time(j.at) ?? 0), ...q.agents.map((a) => a.end ?? 0)]))) / MIN));
}
// The later something went on in it, the nearer to the middle it stands. Those at work or asking are equal: who leads most of them
// stands in the middle (4 for each chat, 1 for each agent), around it, by turns below and above, two who lead others, two who lead
// nobody, and so on, each by the time of its start. Around them those at rest, the latest first.
function byUse(m: Model, all: readonly Chat[]): Chat[] {
  const leads = (c: Chat) => (c.kids.length + allOf(c).length) * 4 + c.agents.length + c.past.length;
  const rested = new Map(all.map((c) => [c, restedIn(m, c)]));
  const born = [...all].sort((a, b) => a.born - b.born);
  const now = born.filter((c) => rested.get(c)! < 0);
  const most = now.reduce<Chat | null>((a, b) => (leads(b) > (a ? leads(a) : 0) ? b : a), null);
  const row = now.length < 3 || !most ? now : [most];
  const put = (c: Chat) => (row.length % 2 ? row.push(c) : row.unshift(c));
  if (row !== now) {
    const [some, none] = [true, false].map((x) => now.filter((c) => c !== most && c.kids.length > 0 === x)) as [Chat[], Chat[]];
    for (let n = 0; some.length || none.length; n++) for (const c of (n % 2 ? none : some).splice(0, 2)) put(c);
  }
  born.filter((c) => rested.get(c)! >= 0).sort((a, b) => rested.get(a)! - rested.get(b)! || leads(b) - leads(a)).forEach(put);
  return row;
}

// His chats, and those that each chat leads. Settled by the first state that knows them and kept while the map is open and one of
// them is left; who is new comes outermost, on the side with fewer, and among those that a chat leads last.
// free: on the free map they stand as they came, so that nobody moves the others when he is at work, nor after a restart.
function inOrder(m: Model, free: boolean): void {
  if (free) m.led.clear();
  else for (const c of m.chats) {
    const was = m.led.get(c.id) ?? (c.kids.length > FEW_LED ? byUse(m, c.kids) : c.kids).map((k) => k.id);
    const ids = [...was, ...c.kids.map((k) => k.id).filter((id) => !was.includes(id))];
    m.led.set(c.id, ids);
    c.kids.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  }
  const born = [...m.roots].sort((a, b) => a.born - b.born);
  const all = new Map(m.roots.map((c) => [c.id, c]));
  if (!m.mid || !m.order.some((id) => all.has(id))) {
    m.roots = byUse(m, born);
    m.mid = born.length ? { id: m.roots[(born.length - 1) >> 1]!.id, y: 0 } : null;
  } else {
    // Did the one in the middle go, then the next one above it in the column holds its place, else one below, until it comes back.
    if (m.mid.instead && all.has(m.mid.instead.id)) m.mid = m.mid.instead;
    if (!all.has(m.mid.id)) {
      const i = m.order.indexOf(m.mid.id);
      const near = [...m.order.slice(0, i).reverse(), ...m.order.slice(i)].filter((x) => all.has(x));
      const id = near.find((x) => !all.get(x)!.away) ?? near[0];
      if (id !== undefined) m.mid = { id, y: m.laid?.own.get(id) ?? 0, instead: m.mid.instead ?? m.mid };
    }
    m.roots = m.order.flatMap((id) => all.get(id) ?? []);
    for (const c of born) {
      if (m.roots.includes(c)) continue;
      const above = m.roots.findIndex((x) => x.id === m.mid!.id);
      if (above >= 0 && above < m.roots.length - 1 - above) (m.roots.unshift(c), m.order.unshift(c.id));
      else (m.roots.push(c), m.order.push(c.id));
    }
    if (!all.has(m.mid.id)) m.mid = m.roots[0] ? { ...m.mid, id: m.roots[0].id } : null; // all others went
    return;
  }
  m.order = m.roots.map((c) => c.id);
}

// He went to another project and comes back: all stand in the order in which he left them.
export function asLeft(m: Model, was: Model): void {
  m.seats = was.seats;
  [m.order, m.mid, m.led, m.left] = [[...was.order], was.mid, new Map(was.led), new Set(was.chats.map((c) => c.id).filter((id) => !was.guests.has(id)))];
  m.lists = was.lists;
}
// Whether a map that opens now would show other chats, or the same ones in another order.
export function isPast(m: Model, input: Input, at: number): boolean {
  const now = newModel(m.v, m.measure, at);
  sync(now, input, at);
  const rows = (all: readonly Chat[]): unknown[] => all.map((c) => [c.id, rows(c.kids)]);
  return JSON.stringify(rows(now.roots)) !== JSON.stringify(rows(m.roots));
}
// Nothing may change its place now: somebody asks him, he holds a card, or he writes the name of a group. One that was cut off does not
// count: it can wait for days.
export const isBusy = (m: Model): boolean => !!m.held || !!m.naming || !!m.heard || m.chats.some((c) => c.asks !== null && !c.cut);

const OPENS = 1500; // ms in which it is still opening: what comes later has no movement
// A map at rest draws nothing, so its own clock stands: the time since it opened counts too.
export const opens = (m: Model): boolean => m.opened === null || (m.now - m.opened < OPENS && m.clock < OPENS);
const tree = (c: Chat): Chat[] => [c, ...c.kids.flatMap(tree)];
const stands = (m: Model, id: string) => m.byId.has(id) || !!trackAt(m, id) || m.within.has(id) || m.talks.has(id) || m.far.some((f) => farKey(f) === id.replace(/^beyond:/, '')) || id === 'you' || id === 'older' || !!isleOfOlder(m, id) || !!isleBy(m, id) || id.startsWith('done:') || id.startsWith(TOLD) || m.bunches.some((g) => BUNCH + g.id === id) || (id.startsWith('you|') && m.byId.has(id.slice(4)));

function newChat(now: MapChat, vis: number): Chat {
  const born = Date.parse(now.createdAt);
  return {
    is: 'chat', id: now.id, now, name: now.name, role: now.name, builds: '', twin: false, vendor: null, account: '', parent: null, by: null, his: true, kids: [], jobs: [], born, ends: [], says: [], doing: null, order: null, asks: null, cut: false, since: 0, timed: false, asked: null, told: null, inShort: '', folded: false, works: false, restarted: null, last: born, agents: [], done: [], past: [], teams: [], groups: [],
    up: { L: [], R: [] }, dn: { L: [], R: [] }, teamed: false, big: false, squads: [], parts: [], dotStep: 0, low: { L: 0, R: 0 }, brief: { L: false, R: false },
    away: false, bunch: null, led: [], t: { h: 0, st: { k: 'rests', text: '' }, n: { work: 0, done: 0, stopped: 0, failed: 0 }, name: [], about: [], say: [], end: '', foot: [] },
    open: 0, foldW: 0, foldH: 0, x: NaN, y: NaN, X: 0, Y: 0, vis, inside: 1, shut: null, begins: null, opens: null, steps: {}, wordy: false, kept: 0, askH: 0, askF: 0, askMore: 0, askOf: null, askY: 0, mute: false, tall: 0, U: 0, D: 0, card: { up: 0, dn: 0 }, wing: { up: 0, dn: 0 }, ext: { L: 0, R: 0 }, bow: { L: 0, R: 0 }, lev: { L: 0, R: 0 }, lone: false, listOn: false, listN: 0, roomKey: '', room: 0, headW: 0, words: '', fresh: 1, list: [], rows: new Map(),
  };
}

/* ---------- the agents of a chat, and on which wing each stands ---------- */

// from: the chat with only those of its agents that belong to no job.
function agentsOf(m: Model, c: Chat, from: MapChat, was: ReadonlyMap<Id, Chat | Agent>, now: number): boolean {
  c.teams = teams(from, now, c.teams);
  const groupOf = new Map<Id, string>();
  const startOf = new Map<Id, string>();
  for (const t of c.teams) {
    if (!/^(run|start):/.test(t.key)) continue;
    for (const a of t.agents) {
      groupOf.set(a.id, t.name);
      startOf.set(a.id, t.name);
    }
  }
  const list = c.teams.flatMap((t) => t.agents);
  const ended = list.filter((a) => a.state === 'done' || a.state === 'stopped');
  const shown = new Set(ended.sort((a, b) => ((a.endedAt ?? '') < (b.endedAt ?? '') ? 1 : -1)).slice(0, MARKS));
  c.past = ended.filter((a) => !shown.has(a));
  const old = c.agents;
  c.agents = list
    .filter((a) => a.state === 'working' || a.state === 'failed' || shown.has(a))
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.id < b.id ? -1 : 1))
    .map((a) => {
      const had = was.get(a.id);
      const x = had?.is === 'agent' ? had : newAgent(a, c, m.alive ? 0 : 1);
      x.now = a;
      x.chat = c;
      x.full = a.name;
      x.group = groupOf.get(a.id) ?? null;
      x.name = shorter(a.name, startOf.get(a.id));
      x.end = time(a.endedAt);
      x.st = a.state === 'working' ? 'work' : a.state;
      x.last = time(a.lastAt);
      x.sub = [];
      x.up = null;
      x.head = null;
      m.byId.set(a.id, x);
      return x;
    });
  // One that waits for its own agents is as silent as they are. Below a chat there are two steps, not more.
  for (const a of c.agents) {
    let up: Agent | undefined;
    const seen = new Set<Id>([a.id]);
    for (let id = a.now.parentId; id && !seen.has(id); ) {
      seen.add(id);
      const o = m.byId.get(id);
      if (o?.is !== 'agent' || o.chat !== c) break;
      if (a.st === 'work' && a.last !== null && o.last !== null) o.last = Math.max(o.last, a.last);
      up = o;
      id = o.now.parentId;
    }
    if (up && !up.group && !a.group) (a.up = up).sub.push(a);
  }
  c.done = ended.filter((a) => a.state === 'done').flatMap((a) => (m.byId.get(a.id)?.is === 'agent' ? [m.byId.get(a.id) as Agent] : []));
  c.big = c.agents.length > MANY;
  place(c);
  if (c.big) squadsOf(c);
  return old.length !== c.agents.length || old.some((a, i) => a !== c.agents[i]);
}

const PREFIX = /^(\w[\w ]*):\s*(\S.*)$/;
function shorter(name: string, team: string | undefined): string {
  if (!team) return name;
  const own = PREFIX.exec(name)?.[2] ?? (name.toLowerCase().startsWith(team.toLowerCase()) ? name.slice(team.length).replace(/^[\s,:#–—-]+/, '') : name);
  return /\p{L}{2}/u.test(own) ? cap(own.replace(/(?<=\p{L})-(?=\p{L})/gu, ' ')) : name; // a number alone is no name
}

function newAgent(now: MapAgent, chat: Chat, app: number): Agent {
  return {
    is: 'agent', id: now.id, chat, now, name: now.name, full: now.name, group: null, up: null, sub: [], born: Date.parse(now.startedAt), end: null, last: null, st: 'work', side: null, half: 'up', indent: false, listed: false, head: null,
    x: 0, y: 0, fx: 0, fy: 0, gx: 0, gy: 0, rx: 0, ry: 0, sg: 1, app, nw: 0, fold: false, spot: null, slot: 0, note: null,
  };
}

// The first team stands on the right on both sides of the spine, the others under it; who is in no team on the left. Without
// teams a few stand on the right, many on all four. Who has a place keeps it.
function place(c: Chat): void {
  const top = c.agents.filter((a) => !a.up);
  const groups = [...new Set(top.flatMap((a) => (a.group ? [a.group] : [])))];
  if (c.teamed !== groups.length > 0) {
    c.teamed = groups.length > 0;
    for (const a of c.agents) a.side = null;
  }
  c.up = { L: [], R: [] };
  c.dn = { L: [], R: [] };
  const put = (half: Half, side: Wing, a: Agent) => {
    for (const x of [a, ...a.sub]) {
      x.half = half;
      x.side = side;
      x.indent = x !== a;
      c[half][side].push(x);
    }
  };
  c.groups = groups.map((name, i): Group => {
    const list = top.filter((a) => a.group === name);
    list.forEach((a, n) => put(i || n % 2 ? 'dn' : 'up', 'R', a));
    if (i) list[0]!.head = name;
    return { name, list, up: !i };
  });
  const own = top.filter((a) => !a.group);
  const spots: [Half, Wing][] = groups.length ? [['up', 'L'], ['dn', 'L']] : own.length <= FEW ? [['up', 'R'], ['dn', 'R']] : [['up', 'R'], ['dn', 'L'], ['up', 'L'], ['dn', 'R']];
  for (const a of own) {
    if (a.side) {
      put(a.half, a.side, a);
      continue;
    }
    const load = ([h, s]: [Half, Wing]) => c[h][s].reduce((n, o) => n + (o.indent ? 0 : o.end === null || o.end > a.born ? 1 : 0.16), 0);
    let best = spots[0]!;
    for (const s of spots) if (load(s) < load(best) - 0.01) best = s;
    put(best[0], best[1], a);
  }
  for (const side of WINGS) {
    const l = HALVES.flatMap((h) => c[h][side]);
    c.brief[side] = l.length > 0 && l.reduce((n, a) => n + a.name.length, 0) / l.length < BRIEF;
  }
}

// The same agents as dots: a team is a step of a workflow, else those of one kind. Two steps of one piece of work mirror each
// other: the same area stands at the same height above and below.
const KINDS: Record<string, string> = { implementer: 'Builders', reviewer: 'Reviews' };
const areaOf = (a: Agent) => /:\s*(.*)$/.exec(a.full)?.[1] ?? a.full;
const teamOf = ({ run, kind }: MapAgent): string => (run ? [run.name, run.phase].filter(Boolean).join(', ') : (KINDS[kind.split(':').at(-1)!] ?? 'Research'));
function squadsOf(c: Chat): void {
  const all = new Map<string, Squad>();
  for (const a of c.agents) {
    const { now } = a.up ?? a;
    const key = teamOf(now);
    if (!all.has(key)) all.set(key, { key, flow: !!now.run, list: [], past: [] });
    all.get(key)!.list.push(a);
  }
  for (const a of c.past) all.get(teamOf(a))?.past.push(a);
  // Who has a ground keeps it; of the new ones the largest first.
  const was = c.squads.map((s) => s.key);
  const place = (s: Squad) => (was.includes(s.key) ? was.indexOf(s.key) : was.length);
  c.squads = [...all.values()].sort((a, b) => place(a) - place(b) || (a.flow && b.flow ? 0 : b.list.length - a.list.length));
  const old = new Map(c.parts.map((p) => [`${p.squad.key}|${p.half}${p.side}`, p.len]));
  c.parts = [];
  const set = (squad: Squad | undefined, ...at: [Half, Wing][]) =>
    at.forEach(([half, side], i) => {
      if (!squad) return;
      const list = squad.list.filter((_, n) => n % at.length === i);
      const part: Part = { squad, half, side, list, goesOn: i > 0, len: old.get(`${squad.key}|${half}${side}`), head: 0, n: list.length };
      list.forEach((a, n) => {
        a.spot = part;
        a.slot = n;
      });
      c.parts.push(part);
    });
  const [uL, uR, dL, dR] = [['up', 'L'], ['up', 'R'], ['dn', 'L'], ['dn', 'R']] as [[Half, Wing], [Half, Wing], [Half, Wing], [Half, Wing]];
  const [flow, own] = [c.squads.filter((s) => s.flow), c.squads.filter((s) => !s.flow)];
  if (c.squads.length > 4) {
    // Many teams: each on the part of the wings that is emptiest.
    const load = new Map([uL, uR, dL, dR].map((q) => [q, 0]));
    for (const s of c.squads) {
      const at = [...load].reduce((x, y) => (y[1] < x[1] ? y : x))[0];
      load.set(at, load.get(at)! + s.list.length + 6);
      set(s, at);
    }
  } else if (flow.length) {
    own.forEach((s, i) => set(s, i ? dL : uL));
    flow.forEach((s, i) => (own.length ? set(s, i ? dR : uR) : set(s, [uR, dR, uL, dL][i]!)));
    const first = new Map(flow[0]!.list.map((a) => [areaOf(a), a.slot]));
    const next = flow[1]?.list ?? [];
    if (new Set(next.map(areaOf)).size === next.length && next.every((a) => first.has(areaOf(a)))) for (const a of next) a.slot = first.get(areaOf(a))!;
  } else if (own.length === 1) set(own[0], uL, uR, dL, dR);
  else {
    set(own[0], uL, dL);
    if (own.length === 2) set(own[1], uR, dR);
    else {
      set(own[1], uR);
      set(own[2], dR);
    }
  }
}

/* ---------- who talks with whom ---------- */

function talksOf(m: Model, app: MapState, project: Id, now: number): void {
  const lists = new Map<string, Msg[]>();
  for (const x of app.messages) {
    const [from, to] = [m.byId.get(x.from), m.byId.get(x.to)];
    if (from?.is !== 'chat' || to?.is !== 'chat' || from === to || x.kind === 'note' || x.kind === 'shell' || x.status === 'dropped' || x.status === 'failed') continue;
    const key = from.id < to.id ? `${from.id}|${to.id}` : `${to.id}|${from.id}`;
    const list = lists.get(key);
    const msg = { at: Date.parse(x.at), from, to, text: wordsOf(x, app.messages), of: x };
    if (list) list.push(msg);
    else lists.set(key, [msg]);
  }
  // A chat that was closed and nobody found has no place here, but its name on the card.
  const ends = new Map<Chat, Map<string, { at: number; text: string }>>();
  for (const x of app.messages) {
    if (x.kind === 'note' || x.kind === 'shell' || x.status === 'dropped' || x.status === 'failed') continue;
    for (const [here, there, word] of [[x.from, x.to, 'to'], [x.to, x.from, 'from']] as const) {
      const c = m.byId.get(here);
      if (c?.is !== 'chat' || !there.startsWith(NOT_FOUND)) continue;
      const mine = ends.get(c) ?? new Map<string, { at: number; text: string }>();
      ends.set(c, mine.set(there, { at: Date.parse(x.at), text: `${word} ${there.slice(NOT_FOUND.length)}, not found` }));
    }
  }
  for (const c of m.chats) c.ends = [...(ends.get(c)?.values() ?? [])].sort((a, b) => b.at - a.at);
  const was = m.talks;
  m.talks = new Map();
  const all = talks(app, project, now);
  for (const t of all) {
    const [a, b] = [m.byId.get(t.a), m.byId.get(t.b)];
    if (a?.is !== 'chat' || b?.is !== 'chat') continue;
    const old = was.get(t.key);
    const before = new Map(old?.list.map((x) => [x.of, x]));
    const list = (lists.get(t.key) ?? []).map((x) => Object.assign(before.get(x.of) ?? x, { text: x.text })); // a later message can show what this one is about
    const [first, second] = a.born <= b.born ? [a, b] : [b, a];
    list.sort((x, y) => x.at - y.at);
    const asked = t.owed.findLast((x) => (m.byId.get(x.from) as Chat | undefined)?.now.waitingFor === x.by);
    m.talks.set(t.key, { key: t.key, a: first, b: second, list, count: Math.max(list.length, t.sent + t.got), last: Date.parse(t.lastAt), owed: list.find((x) => x.of.id === asked?.messageId) ?? null, now: false });
  }
  beyondOf(m, app, all);
}

// Which word is the newest one around one lead: it is the large one. Asked again as time goes on.
export const leadOf = (t: Talk): Chat | null => (t.a.parent === t.b ? t.b : t.b.parent === t.a ? t.a : null);
export const around = (t: Talk): string => leadOf(t)?.id ?? (t.a.parent === t.b.parent ? (t.a.parent?.id ?? 'you') : t.key);
export function newest(m: Model): void {
  m.newest = new Map();
  m.loud = new Set();
  for (const t of m.talks.values()) {
    t.now = !!t.owed || m.now - t.last < one(m, 'fresh') * MIN;
    const last = latest(t);
    if (!last) continue;
    const had = m.newest.get(around(t));
    if (!had || last.at >= had.at) m.newest.set(around(t), last);
    const lead = leadOf(t);
    if (t.now && lead) m.loud.add(lead === t.a ? t.b.id : t.a.id);
  }
}
// What a talk is about now: the question that is still open, else its last word.
export const latest = (t: Talk): Msg | undefined => t.owed ?? t.list.at(-1);
export const isLarge = (m: Model, t: Talk, msg: Msg): boolean => m.newest.get(around(t)) === msg && m.now - msg.at < one(m, 'large') * MIN && m.chats.length <= one(m, 'many'); // among many no letter is louder than a name
// What somebody said: large when it is the newest around that lead, and whole in any case.
export function saying(m: Model, msg: Msg, room: number, large: boolean, last: boolean): Saying {
  const words = one(m, 'type-words');
  let size = large ? level(m, 'type-newest') : words;
  let weight = large || last ? 600 : 400;
  let lines = wrap(m, msg.text, size, weight, room, 3);
  if (large && lines.at(-1)?.endsWith('…')) [size, weight, lines] = [words, 600, wrap(m, msg.text, words, 600, room, 5)];
  return { key: `${msg.at}|${size}|${weight}`, msg, lines, size, weight, large, lh: (size > words ? size * 1.3 : 20) * m.Z };
}
// How far apart two stand below each other that talk: far while they do, so that the last words of both stand between them.
export function talkRoom(m: Model, t: Talk): number {
  const last = latest(t);
  if (!last || !t.now) return level(m, 'talk-shut') * m.Z;
  const other = lastOf(t, last.to);
  const high = (msg: Msg | null) => {
    if (!msg) return 0;
    const { lines, lh } = saying(m, msg, wide(m, 'card-w') * m.Z - 81, msg === last && isLarge(m, t, msg), msg === last);
    return lines.length * lh + 34 * m.Z;
  };
  return Math.max(level(m, 'talk-open') * m.Z * (other ? 1 : 0.6), high(last) + high(other) + 34 * m.Z);
}
// When it was said, or how long it waits for its answer.
export function since(m: Model, t: Talk, msg: Msg): string {
  const ms = m.now - msg.at;
  return msg !== t.owed ? when(m, msg.at) : ms < MIN ? 'not answered yet' : `not answered for ${lasted(ms)}`;
}
export const lastOf = (t: Talk, c: Chat): Msg | null => (t.owed?.from === c ? t.owed : null) ?? t.list.findLast((x) => x.from === c) ?? null;

/* ---------- what is joined to the one that is open ---------- */

export const silentOnes = (m: Model, of?: Id): Agent[] => m.agents.filter((a) => isSilent(m, a) && (!of || a.chat.id === of)).sort((a, b) => a.last! - b.last!);
export const failedOnes = (m: Model, of?: Id): Agent[] => m.agents.filter((a) => a.st === 'failed' && !m.saw.has(a.id) && isPresent(a.chat.now, a.now) && (!of || a.chat.id === of));

export function joinedTo(m: Model, id: string | null): Set<string> | null {
  if (!id) return null;
  const on = new Set([id]);
  if (id.startsWith(BUNCH + PAIR)) {
    const two = m.bunches.find((b) => id === BUNCH + b.id)?.chats;
    if (!two) return null;
    for (const c of two) on.add(c.id).add(c.parent?.id ?? 'you');
    return on;
  }
  const o = m.byId.get(id);
  const t = m.talks.get(id);
  const job = trackAt(m, id);
  if (job) return on.add(job.lead.id).add(job.lead.parent?.id ?? 'you');
  const its = id === 'failed' ? m.jobs.filter((j) => j.now?.is === 'failed') : id === 'silent' ? m.jobs.filter((j) => silentIn(m, j).length) : [];
  for (const j of its) on.add(j.id).add(j.lead.id);
  const some = id === 'silent' ? silentOnes(m) : id === 'failed' ? failedOnes(m) : null;
  if (some) for (const a of some) on.add(a.id).add(a.chat.id);
  else if (id === 'you') for (const r of m.roots) on.add(r.id);
  else if (id.startsWith('done:')) {
    const c = m.byId.get(id.slice(5));
    if (c?.is === 'chat') for (const a of [c, ...c.done]) on.add(a.id);
  } else if (t) on.add(t.a.id).add(t.b.id);
  else if (id.includes('|')) {
    for (const f of m.beyond) if (farKey(f) === id) on.add(f.here.id);
  }
  else if (o?.is === 'agent') {
    on.add(o.chat.id);
    if (o.up) on.add(o.up.id);
    for (const s of o.sub) on.add(s.id);
  } else if (o) {
    on.add(`done:${o.id}`).add(o.parent?.id ?? 'you');
    if (o.is === 'chat' && o.builds) for (const g of m.bunches) if (isPair(g.id) && g.chats.includes(o)) for (const c of g.chats) on.add(c.id);
    for (const x of [...o.agents, ...o.kids, ...(o.is === 'chat' ? o.jobs : [])]) on.add(x.id);
    for (const x of m.talks.values()) if (x.a === o || x.b === o) on.add(x.a.id).add(x.b.id).add(x.key);
    for (const f of m.beyond) if (f.here === o) on.add(farKey(f));
  } else if (id !== 'older') return null; // it is not on this map: nothing steps back for it
  return on;
}

/* ---------- what is on its way ---------- */

const MOST_TRIPS = 24;
export function send(m: Model, all: readonly MapEvent[]): void {
  for (const e of all) {
    const [who, other] = [m.byId.get(e.who), e.other ? m.byId.get(e.other) : undefined];
    let path: Trip['path'] | null = null;
    if (e.is === 'gave' && e.agent) path = who?.is === 'agent' ? { result: who } : null;
    else if (e.is !== 'said' && e.is !== 'gave') path = null;
    else if (e.who === 'user') path = other?.is === 'chat' && other.his ? { order: other } : null;
    else if (who?.is !== 'chat') path = null;
    else if (other?.is === 'chat') {
      path = { from: who, to: other };
      const last = m.talks.get(who.id < other.id ? `${who.id}|${other.id}` : `${other.id}|${who.id}`)?.list.at(-1);
      if (last?.from === who) last.sent = m.clock;
    }
    else if (e.other === 'user' && who.his) path = { back: who };
    if (path && m.trips.length < MOST_TRIPS) m.trips.push({ path, t0: m.clock, ms: 'from' in path || 'order' in path ? 1300 : 1000 });
  }
}

// "At work for 5 min", "Answered 12:50 PM".
export const questionState = (m: Model, q: Question): string => (q.is === 'works' ? `At work for ${lasted(m.now - q.at)}` : `${q.is === 'failed' ? FAILED : 'Answered'} ${when(m, q.at)}`);

/* ---------- the sentence at the top ---------- */

export interface Top {
  title: string;
  asks: { id: Id; text: string } | null;
  ended: { id: Id; text: string } | null; // chats that ended with a question to him: the newest, and the words of Home. Yellow as who asks: it needs him
  limits: string; // '' or what is used up
  failed: number;
  hush: { id: Id; text: string } | null; // chats without a sign
  silent: string | null; // the same of agents
  rest: boolean; // nobody waits for him, no question is open, and nothing on the map failed
}
export const doneIn = (c: Chat): number => c.done.length + c.past.filter((a) => a.state === 'done').length;
// All that ended and did not fail, by their ids, and how many they are in words. Of those that the chat's own list has no room for the
// app knows only that they ended.
export const overIds = (c: Chat): Id[] => [...c.done.map((a) => a.id), ...c.agents.filter((a) => a.st === 'stopped').map((a) => a.id), ...c.past.map((a) => a.id)];
export function overWords(m: Model, c: Chat, what = ''): string[] {
  const { done, stopped } = countOf(m, c.agents, c.past);
  return [done && `${what ? plural(done, what) : done} finished`, stopped && `${stopped} stopped`, c.now.agentsMore && `${c.now.agentsMore} more ended`].filter((x): x is string => !!x);
}
// at: who waits for him and who is at work, as all pages count it (counts.ts). What failed stands beside it, and is counted only there.
export function topOf(m: Model, at?: { asks: readonly { id: Id }[]; ended?: readonly { id: Id }[]; chats: number; agents: number; left?: readonly Id[]; reads: boolean }, fits: (title: string) => boolean = () => true): Top {
  const work = at?.chats ?? m.chats.filter((c) => c.works && !isShort(c.now)).length;
  const agents = at?.agents ?? countOf(m, m.agents).work + (m.offline ? 0 : m.jobs.reduce((n, t) => n + (t.now?.atWork ?? 0), 0));
  const asks = askers(m);
  const waits = at?.asks.length ?? asks.length;
  const silent = [...silentOnes(m).map((a) => a.last!), ...m.jobs.flatMap((t) => silentIn(m, t))].sort((a, b) => a - b);
  const hush = m.chats.filter((c) => stateOf(m, c).k === 'silent').sort((a, b) => (a.now.quietSince! < b.now.quietSince! ? -1 : 1));
  const crashed = m.chats.reduce((n, c) => n + badOnes(m, c), 0);
  const own = m.chats.filter((c) => !isShort(c.now) && !at?.left?.includes(c.id)); // short questions are no chats, on no page
  const asking = m.chats.reduce((n, c) => n + (c.asked ? c.asked.filter((q) => q.is === 'works').length : Number(c.works && isShort(c.now))), 0);
  const held = m.offline ? [] : m.chats.filter((c) => c.now.state === 'account_limit');
  const out = new Set(held.map((c) => `${modelOn(c.now.limitModel, c.account)} ${untilThen(m, c)}`));
  const who = work < own.length ? `${work} of ${plural(own.length, 'chat')}` : plural(work, 'chat');
  const jobs = m.offline ? 0 : m.jobs.filter((t) => t.now?.is === 'works').length;
  // Longest first: what has no room goes.
  const words = [[work && who, jobs && plural(jobs, 'job'), agents && plural(agents, 'agent')], [work && who, jobs && plural(jobs, 'job')], [work && who]].map((l) => l.filter((x): x is string => !!x));
  const titles = words.filter((l) => l.length).map((l) => `${l.join(', ').replace(/, ([^,]*)$/, ' and $1')} at work`);
  return {
    title: m.offline ? 'Who is at work is not known' : at?.reads ? STILL_READING : work || jobs ? (titles.find(fits) ?? titles.at(-1)!) : asking ? `${plural(asking, 'short question')} at work` : m.chats.length ? 'Nobody is at work' : 'Nothing has started yet',
    asks: asks[0] ? { id: asks[0].id, text: waits > 1 ? `${waits} chats wait for you` : `${short(asks[0])} ${wantHim(1, asks[0].cut)}` } : null,
    ended: at?.ended?.[0] ? { id: at.ended[0].id, text: endedWords(at.ended.length) } : null,
    limits: held.length ? (out.size === 1 ? [...out][0]! : `${plural(held.length, 'chat')} ${usedUp('')}`) : '',
    failed: m.offline ? 0 : failedOnes(m).length + crashed + brokenJobs(m).length, // not connected: nobody knows
    hush: hush[0] ? { id: hush[0].id, text: hush.length > 1 ? `${hush.length} chats silent` : `${short(hush[0])} silent for ${lasted(m.now - Date.parse(hush[0].now.quietSince!))}` } : null,
    silent: silent.length > 1 ? `${silent.length} agents silent for more than ${one(m, 'silent')} min` : silent[0] ? `One agent silent for ${lasted(m.now - silent[0])}` : null,
    rest: !asks.length && !at?.ended?.length && !crashed && !m.agents.some((a) => a.st === 'failed') && !m.jobs.some((t) => t.now?.is === 'failed'), // also one of an earlier order: its card says so
  };
}

// What a screen reader says of each, in reading order: him, leads, chats, talks, teams, agents.
export function readerOf(m: Model): { id: string; name: string }[] {
  const chat = (c: Chat) => [[c.name, m.heard?.words.get(c.id)?.text, stateOf(m, c).text].filter(Boolean).join(', '), c.builds, c.asks, c.asked ? countsOf(c).map((x) => x.text).join(', ') : '', c.kids.some((q) => !q.asked) ? `leads ${plural(c.kids.filter((q) => !q.asked).length, 'chat')}` : '', c.t.n.work ? `${plural(c.t.n.work, 'agent')} at work` : '', allOf(c).length ? `leads ${plural(allOf(c).length, 'job')}` : '', c.doing?.text ?? c.says.at(-1)?.text].filter(Boolean).join('. ');
  const leads = m.chats.filter((c) => ahead(c) || c.agents.length);
  const out = [{ id: 'you', name: `You${m.roots.length ? `. You lead ${m.roots.map((c) => c.name).join(', ')}` : ''}` }];
  for (const c of [...leads, ...m.chats.filter((c) => !leads.includes(c))]) {
    out.push({ id: c.id, name: chat(c) });
    for (const t of c.jobs) out.push({ id: t.id, name: trackReader(m, t) });
  }
  for (const c of m.chats) for (const q of shownOf(m, c)) out.push({ id: q.id, name: `${q.text} ${questionState(m, q)}` });
  for (const t of m.talks.values()) out.push({ id: t.key, name: `${t.a.name} and ${t.b.name}, ${plural(t.count, 'message')}${latest(t) ? `. ${latest(t)!.from.name}: ${latest(t)!.text}` : ''}${t.owed ? `, ${since(m, t, t.owed)}` : ''}` });
  for (const f of m.far) {
    out.push({ id: farKey(f), name: `${f.here.name} and ${f.name} in ${f.project}, ${plural(f.count, 'message')}${f.text ? `. ${f.mine ? f.here.name : f.name}: ${f.text}` : ''}` });
    out.push({ id: `beyond:${farKey(f)}`, name: `${f.name}, on the map of ${f.project}` });
  }
  for (const c of m.chats) if (c.done.length) out.push({ id: `done:${c.id}`, name: `${doneIn(c)} finished for ${c.name}` });
  for (const c of m.chats) if (c.told && c.t.told) out.push({ id: TOLD + c.id, name: `${NOT_HEARD}: ${c.told.text} ${c.name}` });
  for (const a of m.agents) {
    const is = a.st === 'work' ? (isSilent(m, a) ? `silent for ${lasted(m.now - a.last!)}` : doing(a) || 'at work') : { done: 'finished', stopped: 'stopped', failed: 'failed' }[a.st];
    out.push({ id: a.id, name: `${a.full}, agent of ${a.chat.name}: ${is}` });
  }
  for (const g of m.bunches) out.push({ id: BUNCH + g.id, name: isPair(g.id) ? `${g.name} ${g.chats.map((c) => c.builds).join(', ')}. ${howMany(m, g)}` : `Group ${g.name}: ${g.chats.map((c) => c.name).join(', ')}` });
  for (const t of m.isles?.all.filter(isShown) ?? []) {
    const { text, asks } = countIn(m, t);
    out.push({ id: BUNCH + t.id, name: `${t.other ? titleOf(t) : `Task ${titleOf(t)}`}: ${[text, asks].filter(Boolean).join(', ')}` });
    if (t.older.length) out.push({ id: OLDER_OF + t.id, name: `${plural(t.older.length, 'older chat')} of ${titleOf(t)}` });
  }
  if (m.older.length && !m.isles) out.push({ id: 'older', name: plural(m.older.length, 'older chat') });
  return out;
}

