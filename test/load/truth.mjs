// Compares what the app has with what the test played (played.mjs). Every fault names the chat, the message and the time.
import path from 'node:path';

const fault = (what, chat, at, message = null) => ({ what, chat, message, at });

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

// What the window shows of one project when all is done.
export function mapIsRight(played, project, cards) {
  const wrong = [];
  const bad = (what, chat) => wrong.push(fault(`on the map: ${what}`, chat, Date.now()));
  const byName = Map.groupBy(cards, (c) => /\bc\d{3}\b/.exec(c.name)?.[0]);
  for (const c of played.chats.values()) {
    if (c.project !== project || !c.opened || (c.kind !== 'app' && !c.session)) continue;
    const mine = byName.get(c.name) ?? [];
    byName.delete(c.name);
    if (mine.length !== 1) {
      bad(mine.length ? `it has ${mine.length} cards` : 'it has no card', c.name);
      continue;
    }
    const [card] = mine;
    if (!(c.stopped ? /, Stopped$/ : /, Done(, not read yet)?$/).test(card.label)) bad(`its card says "${card.label}"`, c.name);
    const last = new Map([...played.agents.values()].filter((a) => a.chat === c.name && a.turn === c.turn).map((a) => [a.name, a.end]));
    const shown = card.agents.map((a) => a.name);
    // They leave with their CLI, for example when the user stops the chat.
    for (const [a, end] of last) if (end === 'done' && !c.cli.dead.signal.aborted && shown.filter((x) => x === a).length !== 1) bad(`agent ${a} stands there ${shown.filter((x) => x === a).length} times`, c.name);
    for (const a of card.agents) {
      const { chat, turn } = played.agents.get(a.name) ?? {};
      if (chat !== c.name || turn < c.from) bad(`agent ${a.name} is not of its last turn`, c.name);
      else if (last.get(a.name) === 'done' ? a.state !== 'done' : a.state === 'working') bad(`agent ${a.name} is "${a.state}" and ended (${last.get(a.name)})`, c.name);
    }
  }
  for (const [name, list] of byName) bad(`a card "${list[0].name}" of no chat in this project`, name);
  return wrong;
}
