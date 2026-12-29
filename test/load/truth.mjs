// Compares what the app has with what the test played (played.mjs). Every fault names the chat, the message and the time.
import fs from 'node:fs';
import path from 'node:path';

const fault = (what, chat, at, message = null) => ({ what, chat, message, at });

// The test cut the end off the session file of this chat, so its next line went onto the half one that was left: nobody can
// read it. The app has to say so.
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
  for (const l of lines) {
    const line = !read(l) && read(l.slice(l.lastIndexOf('{"isSidechain"')));
    if (!line) continue;
    return { chat: chat.name, order: isOrder(line), at: Date.parse(line.timestamp) };
  }
  return null;
}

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
    const bad = (what) => wrong.push(fault(`agent ${a.name}, begun then, ${what}`, a.chat, a.at));
    if (!it) {
      if (a.end === 'done') bad('was never on the map');
      continue;
    }
    if (it.ids.size > 1) bad(`was there ${it.ids.size} times`);
    if (it.chats.size > 1) bad('stood under two chats');
    if (it.parent !== a.parent) bad(`stood under ${it.parent === '?' ? 'one that the app does not know any more' : (it.parent ?? 'the chat itself')}, not under ${a.parent ?? 'the chat itself'}`);
    if (a.end === 'done' && !['done', 'gone'].includes(it.state)) bad(`is done and stood as "${it.state}" at last`);
  }
  for (const name of app.seenAgents.keys()) if (!played.agents.has(name)) wrong.push(fault(`agent "${name}" is in the app and was never started`, name, Date.now()));
  return wrong;
}

// The chats that a project shows.
const onMap = (played, project) => [...played.chats.values()].filter((c) => c.project === project && c.opened && (c.kind === 'app' || c.session));

// What the window shows of one project when all is done (page.js, map): each chat is there once, at rest, under its parent, with
// as many agents as ended, and each agent that stands beside its chat is one of its own and ended.
export function mapIsRight(played, project, map) {
  const wrong = [];
  const bad = (what, chat) => wrong.push(fault(`on the map: ${what}`, chat, Date.now()));
  if (!map || map === 'restless') return bad(map ? 'it does not come to rest within 10 s, so it cannot be compared' : 'it cannot be read', `Project ${project + 1}`), wrong;
  const chats = onMap(played, project);
  const byName = Map.groupBy(map.chats, (c) => c.name);
  for (const c of chats) {
    const mine = byName.get(c.name) ?? [];
    byName.delete(c.name);
    if (mine.length !== 1) {
      bad(mine.length ? `it is there ${mine.length} times` : 'it is not there', c.name);
      continue;
    }
    const [it] = mine;
    if (!(c.stopped ? /^Stopped/ : /^(Finished|Restarted)/).test(it.state)) bad(`it says "${it.state}"`, c.name);
    if (/^(leads \d+ chats?\. )?\d+ agents? at work/.test(it.says)) bad(`it says "${it.says}" while none works`, c.name);
    // Who leads it is a line between two cards, and no word: the map says whom he leads by name, and of a chat how many it leads.
    const his = map.his.filter((name) => name === c.name).length;
    if (his !== Number(!c.parent)) bad(c.parent ? `it stands under the user, not under ${c.parent}` : 'it does not stand under the user', c.name);
    const kids = chats.filter((x) => x.parent === c.name).length;
    if (it.leads !== kids) bad(`it leads ${it.leads} chats, and it has ${kids}`, c.name);
    // Where the card has no room for the number it says none.
    const done = [...played.agents.values()].filter((a) => a.chat === c.name && a.end === 'done').length;
    if (it.done && it.done !== done) bad(`it says that ${it.done} agents finished, and ${done} did`, c.name);
    const painted = map.painted.filter((name) => name === c.name).length;
    if (painted > 1 || (!painted && !map.outside)) bad(`it has ${painted} cards with all of the map in the window`, c.name);
  }
  for (const [name, list] of byName) bad(`"${name}" is there ${list.length} times and is no chat of this project`, name);
  if (map.older) bad(`it says that ${map.older} chats are older`, `Project ${project + 1}`);
  const seen = new Set(map.painted).size + map.outside;
  if (seen < chats.length || seen > chats.length + map.guests) bad(`${seen} chats are in the window or counted beside it, and there are ${chats.length}`, `Project ${project + 1}`);
  const names = new Set();
  for (const [name, chat, state] of map.agents) {
    const a = played.agents.get(name);
    if (names.has(name)) bad(`agent ${name} is there twice`, chat);
    names.add(name);
    if (a?.chat !== chat) bad(`agent ${name} ${a ? `of ${a.chat} stands under it` : 'was never started'}`, chat);
    else if (a.end === 'done' ? state !== 'finished' : !['stopped', 'failed'].includes(state)) bad(`agent ${name} is "${state}" and ended (${a.end})`, chat);
  }
  return wrong;
}

// All projects at once, when all is done (page.js, far): each task that has chats, and each chat
// that is in no task and that nobody opened, has a row in its project, once, and nothing works.
export function allIsRight(played, app, far) {
  const wrong = [];
  for (const i of app.projects.keys()) {
    const name = `Project ${i + 1}`;
    const bad = (what, where) => wrong.push(fault(`in All projects: ${what}`, where ?? name, Date.now()));
    const box = far?.find((b) => b.name === name);
    if (!box) {
      bad('it is not there');
      continue;
    }
    if (box.works) bad('it says that somebody is at work while nobody is');
    for (const r of box.rows) if (r.works) bad('its row says that it is at work while it is not', r.name);
    const there = Map.groupBy(box.rows, (r) => r.name);
    const chats = onMap(played, i);
    const must = new Set(chats.flatMap((c) => (c.task !== null ? `Task ${c.task + 1}` : c.parent ? [] : c.name)));
    for (const name of must) if (!there.has(name)) bad('it is not there', name);
    for (const [name, rows] of there) {
      if (rows.length > 1) bad(`it is there ${rows.length} times`, name);
      // One that another chat opened stands in the row of that one, or by itself where he wrote to it.
      if (!must.has(name) && !chats.some((c) => c.name === name)) bad(`"${name}" is there and is no work of this project`, name);
    }
  }
  return wrong;
}
