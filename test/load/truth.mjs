// Compares what the app has with what the test played (played.mjs). Every fault names the chat, the message and the time.
import fs from 'node:fs';
import path from 'node:path';

const fault = (what, chat, at, message = null) => ({ what, chat, message, at });

// The test cut the end off the session file of this chat, so its next line went onto the half one that was left: nobody can
// read it. When that was an order, nobody can know of the new turn until the next one: the agents of the turn before stay.
export function gluedLine(chat) {
  const read = (l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  };
  const isOrder = (l) => l?.type === 'user' && typeof l.message.content === 'string';
  const lines = fs.readFileSync(chat.file, 'utf8').split('\n');
  for (const [i, l] of lines.entries()) {
    const line = !read(l) && read(l.slice(l.lastIndexOf('{"isSidechain"')));
    if (!line) continue;
    const next = lines.slice(i + 1).map(read).find(isOrder);
    return { chat: chat.name, order: isOrder(line), at: Date.parse(line.timestamp), until: next ? Date.parse(next.timestamp) : Infinity };
  }
  return null;
}
// Had this chat then an order that nobody can read?
export const orderUnread = ({ glued }, chat, at) => !!glued?.order && glued.chat === chat && at >= glued.at && at < glued.until;

// Every message is in the app's log once, was read once, and got its answer or a word that it failed.
export function messagesAreRight(played, app, log, result) {
  const wrong = [];
  const rows = Map.groupBy(
    log.filter((m) => m.kind !== 'note' && /^M-\d+ /.test(m.text)),
    (m) => Number(/^M-(\d+)/.exec(m.text)[1]),
  );
  const name = (id) => (id === 'user' ? 'user' : nameOf(app, id));
  const count = (result.messages = { sent: played.messages.size, answered: 0, refused: 0, failed: 0, waits: 0 });
  for (const m of played.messages.values()) {
    const to = played.chats.get(m.to);
    const from = played.chats.get(m.from);
    const outside = m.kind === 'user' && to.kind !== 'app'; // typed in a terminal: a line of that chat, no message of the app
    const bad = (what) => wrong.push(fault(what, `${m.from} to ${m.to}`, m.at, `M-${m.id} ${m.kind}`));
    const mine = rows.get(m.id) ?? [];
    if (mine.length > 1) bad(`stands ${mine.length} times in the app's messages`);
    if (!mine.length && !outside && !m.refused && !m.cut) bad("is not in the app's messages");
    const [row] = mine;
    if (row && (name(row.from) !== m.from || name(row.to) !== m.to)) bad(`goes from ${name(row.from)} to ${name(row.to)} in the app`);

    // Again only when the turn that read it was cut, or when the chat left it for a turn of its own.
    if (m.reads.some((r) => r.chat !== m.to)) bad(`was read by ${m.reads.find((r) => r.chat !== m.to).chat}`);
    else if (tooOften(m.reads, to, m.left)) bad(`was read ${m.reads.length} times by its chat`);

    if (m.refused) count.refused++;
    else if (row?.status === 'failed' || m.named) count.failed++;
    else if (!m.reads.length) {
      if (row?.status === 'queued' && to.stopped) count.waits++;
      else if (!m.cut) bad(`never reached its chat; the app says "${row?.status}"`);
    } else if (m.answers.length) count.answered++;
    else if (m.kind === 'ask' && !from.stopped) bad(`was read and got no answer and no word of a failure; the app says "${row?.status}"`);
    if (m.kind === 'ask' && tooOften(m.answers, from)) bad(`was answered ${m.answers.length} times`);
  }
  return wrong;
}

// Did a chat read something again although the turn that read it before was not cut? left: how often it left it for later.
function tooOften(reads, chat, left = 0) {
  const again = reads.slice(1).filter((r, i) => r.turn === reads[i].turn || !chat.cuts.some((c) => c.turn === reads[i].turn));
  return again.length > left;
}

const nameOf = (app, id) => /\bc\d{3}\b/.exec((app.chats.get(id) ?? app.state.removedChats.find((c) => c.id === id))?.name ?? '')?.[0] ?? id;

// Every chat is there once, in its project and task, under its parent, on its account and at rest; every agent was there
// once, under its parent, and ended. again: after a new start, which keeps no agents.
export function chatsAreRight(played, app, tasks, again = false) {
  const wrong = [];
  const known = [...app.chats.values()];
  for (const c of played.chats.values()) {
    if (!c.opened || (c.kind !== 'app' && !c.session)) continue;
    const bad = (what) => wrong.push(fault(what, c.name, Date.now()));
    const mine = app.chatNamed(c.name);
    if (mine.length !== 1) {
      bad(mine.length ? `is there ${mine.length} times` : 'is not in the app');
      continue;
    }
    const [it] = mine;
    if (it.projectId !== app.projects[c.project]) bad('is in another project');
    if (it.taskId !== (c.task === null ? null : tasks[c.project][c.task].id)) bad(`is in ${it.taskId ? 'another task' : 'no task'}`);
    const parent = it.parentId ? nameOf(app, it.parentId) : null;
    if (parent !== c.parent) bad(`is under ${parent ?? 'no chat'}, not under ${c.parent ?? 'none'}`);
    if (c.kind === 'app' && c.session === undefined && it.found) bad('is taken for a chat outside the app');
    const { provider, configDir } = app.state.accounts.find((a) => a.id === it.accountId) ?? {};
    const on = provider === 'gemini' ? 'gemini' : path.basename(configDir ?? '').endsWith('personal') ? 'personal' : 'work';
    // One that was at its limit went on elsewhere.
    if (on !== (c.moved ?? c.account)) bad(`is on the account "${on}", not on "${c.moved ?? c.account}"`);
    const rests = c.stopped ? ['stopped'] : ['idle', 'finished_unread'];
    if (!rests.includes(it.state)) bad(`is "${it.state}" while it does nothing`);
    if (c.kind !== 'app' && !again) {
      const over = c.cli.dead.signal.aborted;
      if (!!it.closedAt !== over) bad(over ? 'ended and still stands as open' : 'is open and stands as closed');
    }
  }
  const names = new Set(played.chats.keys());
  for (const it of known) if (![...names].some((n) => it.name.includes(n))) wrong.push(fault(`"${it.name}" is in the app and was never opened`, it.name, Date.now()));
  if (again) return wrong;

  for (const a of played.agents.values()) {
    const it = app.seenAgents.get(a.name);
    const bad = (what) => wrong.push(fault(`agent ${a.name} ${what}`, a.chat, a.at));
    if (!it) {
      if (a.end === 'done') bad('was never on the map');
      continue;
    }
    if (it.ids.size > 1) bad(`was there ${it.ids.size} times`);
    if (it.chats.size > 1) bad('stood under two chats');
    if (it.parent !== a.parent) bad(`stood under ${it.parent ?? 'the chat itself'}, not under ${a.parent ?? 'the chat itself'}`);
    if (a.end === 'done' && !['done', 'gone'].includes(it.state)) bad(`is done and stood as "${it.state}" at last`);
  }
  for (const name of app.seenAgents.keys()) if (!played.agents.has(name)) wrong.push(fault(`agent "${name}" is in the app and was never started`, name, Date.now()));
  return wrong;
}

// The area of the map that a chat stands in: its task's, or one of the two for the chats outside tasks. One that a command
// started stands with the chat that ran the command.
function areaOf(played, app, tasks, c) {
  if (c.kind === 'command') return areaOf(played, app, tasks, played.chats.get(c.parent));
  return c.task !== null ? tasks[c.project][c.task].id : `${c.kind === 'app' ? 'lone' : 'term'}:${app.projects[c.project]}`;
}
const onMap = (played, project) => [...played.chats.values()].filter((c) => c.project === project && c.opened && (c.kind === 'app' || c.session));

// What the window shows of one project when all is done (page.js, map): each chat has one card, in its area, under its
// parent and at rest, with its agents as they were. again: after a new start, which keeps no agents.
export function mapIsRight(played, app, tasks, project, map, again = false) {
  const wrong = [];
  const bad = (what, chat) => wrong.push(fault(`on the map: ${what}`, chat, Date.now()));
  if (!map) return bad('it cannot be read', `Project ${project + 1}`), wrong;
  const chats = onMap(played, project);
  for (const { area, said } of map.folded) {
    const there = chats.filter((c) => areaOf(played, app, tasks, c) === area).length;
    if (said !== there) bad(`a folded area says that it has ${said} chats, and it has ${there}`, area);
  }
  const byName = Map.groupBy(map.cards, (c) => c.name);
  for (const c of chats) {
    const mine = byName.get(c.name) ?? [];
    byName.delete(c.name);
    if (mine.length !== 1) {
      bad(mine.length ? `it has ${mine.length} cards` : 'it has no card', c.name);
      continue;
    }
    const [card] = mine;
    if (!card.seen) bad('its card cannot be seen', c.name);
    if (card.area !== areaOf(played, app, tasks, c)) bad('its card stands in another area', c.name);
    const parents = map.lines.filter(([, to]) => to === c.name).map(([from]) => from);
    if (parents.join() !== (c.parent ?? '')) bad(`a line leads to it from ${parents.join(' and ') || 'no chat'}, not from ${c.parent ?? 'none'}`, c.name);
    if (!(c.stopped ? /, Stopped$/ : /, Done(, not read yet)?$/).test(card.label)) bad(`its card says "${card.label}"`, c.name);
    if (!(c.stopped ? ['paused'] : ['done', 'unread']).includes(card.sign)) bad(`its card has the sign "${card.sign}"`, c.name);
    if (/ #\d+|at work/.test(card.says)) bad(`its card says "${card.says}" while it does nothing`, c.name);

    const { agents } = card;
    const last = new Map([...played.agents.values()].filter((a) => a.chat === c.name && a.turn === c.turn).map((a) => [a.name, a]));
    const shown = agents.named.map(([name]) => name);
    if (agents.twice) bad('its agents stand under its card and once more as a tree', c.name);
    if (agents.inGroups) bad(`${agents.inGroups} of its agents stay folded`, c.name);
    if (agents.as && agents.working + agents.done + agents.failed !== shown.length) bad(`it says that it has ${agents.working + agents.done + agents.failed} agents, and shows ${shown.length}`, c.name);
    // They leave with their CLI, for example when the user stops the chat.
    if (!again && !c.cli.dead.signal.aborted)
      for (const [a, { end }] of last) {
        const times = shown.filter((x) => x === a).length;
        if (end === 'done' && times !== 1) bad(`agent ${a} stands there ${times} times`, c.name);
      }
    for (const [name, state, parent] of agents.named) {
      const a = played.agents.get(name);
      if (a && a.chat !== c.name) bad(`agent ${name} of ${a.chat} stands under it`, c.name);
      else if (!a || (a.turn < c.from && !(a.turn === c.turn - 1 && a.end === 'done' && orderUnread(played, c.name, Date.now())))) bad(`agent ${name} is not of its last turn`, c.name);
      else if (last.get(name)?.end === 'done' ? state !== 'done' : state === 'working') bad(`agent ${name} is "${state}" and ended (${a.end})`, c.name);
      if (a?.chat === c.name && parent !== a.parent) bad(`agent ${name} stands under ${parent ?? 'the chat itself'}, not under ${a.parent ?? 'the chat itself'}`, c.name);
    }
  }
  for (const [name, list] of byName) bad(`${list.length} cards "${name}" of no chat in this project`, name);
  return wrong;
}

// All projects at once, when all is done (page.js, far): each task is one card with a sign for each of its chats, or, in a
// small project, each chat is one; what has no card is counted. maps: what the map of each project showed.
export function allIsRight(played, app, tasks, maps, far) {
  const wrong = [];
  const bad = (what, where) => wrong.push(fault(`in All projects: ${what}`, where, Date.now()));
  const cards = Map.groupBy(far?.cards ?? [], (c) => c.at);
  for (const [i, id] of app.projects.entries()) {
    const name = `Project ${i + 1}`;
    const band = far?.bands.find((b) => b.name === name);
    if (!band) {
      bad('it is not there', name);
      continue;
    }
    const areas = new Map([...tasks[i].map((t) => t.id), `lone:${id}`, `term:${id}`].map((key) => [key, []]));
    for (const c of onMap(played, i)) areas.get(areaOf(played, app, tasks, c)).push(c);
    for (const [key, chats] of areas) if (!chats.length && key.includes(':')) areas.delete(key);
    // As tasks, or as chats: then a task without any stands for itself.
    const asTasks = [...areas].some(([key, chats]) => chats.length && cards.has(key));
    const items = new Map([...areas].flatMap(([key, chats]) => (asTasks || !chats.length ? [[key, chats]] : chats.map((c) => [app.chatNamed(c.name)[0]?.id, [c]]))));
    let there = 0;
    for (const [key, chats] of items) {
      const mine = cards.get(key) ?? [];
      cards.delete(key);
      there += mine.length;
      if (mine.length > 1) bad(`it has ${mine.length} cards`, mine[0].name);
      if (!mine.length || !asTasks || !chats.length) continue;
      const [{ name: task, signs, says }] = mine;
      // Agents that failed stand there in place of the signs, until the user looks at them.
      const failed = (maps[i]?.cards ?? []).filter((c) => c.area === key).reduce((n, c) => n + (c.agents.failed ?? 0), 0);
      if (failed && says === `${failed} ${failed === 1 ? 'agent' : 'agents'} failed`) continue;
      const rest = signs.filter((s) => ['done', 'unread', 'paused'].includes(s)).length;
      if (signs.length !== chats.length) bad(`its card has ${signs.length} signs${says && ` and says "${says}"`}, and ${chats.length} chats are in it`, `${name}, ${task}`);
      else if (rest !== signs.length) bad(`its card has the signs ${signs.join(', ')} while nothing works`, `${name}, ${task}`);
    }
    if (there + band.more !== items.size) bad(`it shows ${there} and says ${band.more} more, and it has ${items.size} ${asTasks ? 'tasks' : 'chats'}`, name);
  }
  for (const [key, [card]] of cards) bad(`a card "${card.name}" of nothing that is there`, key);
  return wrong;
}
