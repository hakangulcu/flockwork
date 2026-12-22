// How long a chat takes to open, by how much it holds: run it with `node test/load/long.mjs` after a build. It makes a
// database with three chats of made-up work (200, 5,000 and 50,000 lines), opens each in the hidden window of the built app,
// and says for each how long it took, what the engine sent, how long the engine and the window stood still, and what the
// window holds after it. With --walk it then scrolls up in the last one while the chat writes and the connection breaks, and
// says how far the text jumped and whether an order or an answer was missing, doubled or out of order. Costs no quota and touches nothing outside its own folder for temporary files.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { App, ROOT } from './app.mjs';

const SIZES = (process.argv.slice(2).find((a) => /^\d/.test(a)) ?? '200,5000,50000').split(',').map(Number);
const { Store } = await import(path.join(ROOT, 'dist/engine/store.js'));

let n = 7;
const random = (max) => (n = (n * 48271) % 2147483647) % max;
const WORDS = 'the parser reads a file and returns its lines so that every test of the map can see what a chat did while nobody looked at it'.split(' ');
const words = (count) => Array.from({ length: count }, () => WORDS[random(WORDS.length)]).join(' ');
const code = (lines) => Array.from({ length: lines }, (_, i) => `${i + 1}\tconst ${WORDS[random(WORDS.length)]}${i} = ${words(5)};`).join('\n');

// One turn as chats write them: the user, steps with their results, now and then a change, an agent or a long output, and
// the answer.
function* lines(total) {
  let id = 0;
  let turn = 0;
  let made = 0;
  while (made < total) {
    const out = [{ type: 'user_text', text: `Order ${++turn}: ${words(20)}`, from: 'user' }];
    for (let i = 0, steps = 4 + random(16); i < steps; i++) {
      const callId = `call-${++id}`;
      const kind = random(20);
      if (kind === 0) {
        out.push({ type: 'tool_call', callId, name: 'Agent', input: { description: words(3), prompt: words(80) }, subagentOf: null }, { type: 'subagent', callId, status: 'started', description: words(3), agentId: callId, kind: 'Explore' });
        for (let k = 0; k < 10; k++) out.push({ type: 'tool_call', callId: `${callId}-${k}`, name: 'Read', input: { file_path: `/src/${k}.ts` }, subagentOf: callId }, { type: 'tool_result', callId: `${callId}-${k}`, ok: true, text: code(40) });
        out.push({ type: 'subagent', callId, status: 'done', description: '', text: words(60) }, { type: 'tool_result', callId, ok: true, text: words(60) });
      } else if (kind < 5) {
        const [was, is] = [code(6).split('\n'), code(8).split('\n')];
        out.push({ type: 'tool_call', callId, name: 'Edit', input: { file_path: `/src/${id}.ts`, old_string: was.join('\n'), new_string: is.join('\n') }, subagentOf: null });
        out.push({ type: 'tool_result', callId, ok: true, text: 'The file was changed.', diffs: [{ path: `/src/${id}.ts`, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: [...was.map((l) => `-${l}`), ...is.map((l) => `+${l}`)] }] }] });
      } else {
        out.push({ type: 'tool_call', callId, name: kind < 12 ? 'Read' : 'Bash', input: kind < 12 ? { file_path: `/src/${id}.ts` } : { command: `npm test -- ${words(3)}` }, subagentOf: null });
        out.push({ type: 'tool_result', callId, ok: kind !== 19, text: code(random(400) === 0 ? 4_000 : 5 + random(80)) });
      }
    }
    out.push({ type: 'assistant_text', text: `Answer ${turn}: ${words(80)}\n\n- ${words(10)}\n- ${words(10)}` }, { type: 'turn_end', costUsd: 0.1, inputTokens: 1000, outputTokens: 500 });
    made += out.length;
    yield* out;
  }
}

export function makeData(dir, sizes) {
  const store = new Store(dir);
  const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const project = { id: randomUUID(), name: 'Project 1', repoPath: path.join(dir, 'repo'), baseBranch: 'main', setupCommand: null, copyFiles: [] };
  fs.mkdirSync(project.repoPath, { recursive: true });
  store.putProject(project);
  const accountId = randomUUID();
  store.putAccount('claude:~/.claude', { id: accountId, name: 'Claude Work', provider: 'claude', configDir: null });
  const chats = sizes.map((size) => {
    const id = randomUUID();
    let last = 0;
    store.atomic(() => {
      for (const item of lines(size)) last = store.appendTranscript(id, at(60 * 24 * 7 - (last * 60 * 24 * 7) / (size * 1.1)), item).seq;
      const name = `Long ${size}`;
      store.putChat({ id, name, accountId, projectId: project.id, taskId: null, parentId: null, isCoder: false, model: '', effort: null, permissionMode: 'auto', cwd: project.repoPath, sessionId: null, state: 'idle', waitingFor: null, step: null, quietSince: null, card: { knows: '', sendMe: '', asksUserFirst: '' }, contextTokens: null, contextWindow: null, lastTurnAt: at(1), warmUntil: null, openElsewhere: false, limitResetsAt: null, unread: false, openReason: null, commands: [], imageInput: true, createdAt: at(9_000), removedAt: null });
    });
    return { id, size, last };
  });
  const { size } = store.db.prepare('SELECT page_count * page_size AS size FROM pragma_page_count, pragma_page_size').get();
  console.log(`database: ${(Number(size) / 1e6).toFixed(1)} MB`);
  store.close();
  return chats;
}

if (process.argv[1] !== import.meta.filename) SIZES.length = 0;
else await run();

async function run() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-long-')));
  const at = (...p) => path.join(root, ...p);
  for (const d of ['home', 'data', 'bin', 'worktrees', 'home/.claude/projects']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(at('bin/claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const chats = makeData(at('data'), SIZES);
  const app = new App({ home: at('home'), data: at('data'), bin: at('bin'), control: at('control'), worktrees: at('worktrees'), log: fs.openSync(at('log'), 'w'), env: { LOAD_BLOCK: '1' } });
  try {
    await app.listen();
    await app.start();
    const page = (code) => app.order('run', { code });
    await page(`(() => {
      sessionStorage.setItem('chat:tab', '"chat"');
      const parse = JSON.parse;
      window.sent = 0;
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (data) { window.socket = this; return send.call(this, data); };
      JSON.parse = (s, ...more) => { if (typeof s === 'string') window.sent += s.length; return parse(s, ...more); };
    })()`);
    for (const c of chats) {
      await page('load.turn(0)');
      await sleep(2_000);
      app.blocks.length = 0;
      await page('load.take()');
      const got = await page(`(async () => {
        window.sent = 0;
        const from = performance.now();
        const card = document.querySelector('.world [data-at="${c.id}"]') ?? document.querySelector('.world [data-p="${c.id}"]');
        if (!card) return { error: 'no card: ' + document.querySelector('.world')?.innerHTML.slice(0, 2000) };
        card.click();
        const tab = () => [...document.querySelectorAll('.cp-tabs [role=tab]')].find((t) => t.textContent === 'Chat');
        while (!tab()) await new Promise((r) => setTimeout(r, 1));
        if (tab().getAttribute('aria-selected') !== 'true') tab().click();
        const rows = () => document.querySelectorAll('.cp .scroll [data-key]');
        const there = () => [...rows()].some((r) => /Answer \\d+/.test(r.textContent));
        while (!there() && performance.now() - from < 28_000) await new Promise((r) => requestAnimationFrame(r));
        const ms = performance.now() - from;
        await new Promise((r) => setTimeout(r, 1_500));
        return { ms: Math.round(ms), there: there(), sent: window.sent, drawn: rows().length };
      })()`);
      await sleep(500);
      const seen = await page('load.take()');
      const heap = await page('performance.memory.usedJSHeapSize');
      const { window } = await app.measure([]);
      console.log(
        JSON.stringify({
          lines: c.last,
          opens_ms: got?.there ? got.ms : `not within ${got?.ms ?? 30_000}`,
          sent_kB: Math.round((got?.sent ?? 0) / 1000),
          engine_block_ms: Math.max(0, ...app.blocks.map((b) => b.ms)),
          window_block_ms: Math.max(0, ...(seen?.pauses ?? []).filter((p) => p.kind === 'task').map((p) => p.ms)),
          heap_MB: Math.round(heap / 1e6),
          window_MB: window.mb,
        }),
        got?.error ?? '',
      );
      if (process.argv.includes('--walk') && c === chats.at(-1)) await walk(app, page, c);
      await page(`document.querySelector('.cp [aria-label=Close]')?.click()`);
    }
  } finally {
    await app.stop();
    app.close();
    if (!process.argv.includes('--keep')) fs.rmSync(root, { recursive: true, force: true });
    else console.log(root);
  }
}

// Scrolls up through a chat as a user does, 300 px at a time, and looks at each step whether the text stands where it must.
// Then goes to the beginning, and down from there.
async function walk(app, page, chat) {
  let going = true;
  const writes = (async () => {
    for (let i = 0; going; i++) {
      await app.command({ type: 'run_shell', chatId: chat.id, command: `echo live ${i}` }).catch(() => {});
      await sleep(300);
    }
  })();
  await page(`(() => {
    const box = document.querySelector('.cp .scroll');
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const rows = () => [...box.querySelectorAll('[data-key]')];
    const inView = (r) => { const [a, b] = [r.getBoundingClientRect(), box.getBoundingClientRect()]; return a.bottom > b.top && a.top < b.bottom; };
    const numbers = (of) => rows().flatMap((r) => { const m = /(Order|Answer) (\\d+):/.exec(r.textContent); return m && (!of || of(r)) ? [m[2] * 2 + (m[1] === 'Answer' ? 1 : 0)] : []; });
    window.steps = async (count, by, cut) => {
      const [jumps, wrong, seen] = [[], new Set(), new Set()];
      let missing = 0;
      for (let i = 0; i < count; i++) {
        const { top, height } = box.getBoundingClientRect();
        const el = rows().find((r) => r.getBoundingClientRect().bottom > top + height / 2);
        const [key, was, from] = [el?.dataset.key, el?.getBoundingClientRect().top, box.scrollTop];
        box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: by }));
        box.scrollTop += by;
        const moved = box.scrollTop - from;
        if (i === cut) window.socket.close();
        for (let k = 0; k < 4; k++) await frame();
        const now = rows().find((r) => r.dataset.key === key);
        const jump = now ? Math.round(Math.abs(now.getBoundingClientRect().top - was + moved)) : 0;
        if (jump > 2) jumps.push([i, jump]);
        if (!now && key && !/gap:|lent:/.test(key)) wrong.add('gone ' + key.slice(-12));
        if (rows().some((r) => r.dataset.key.includes('/gap:') && inView(r))) missing++;
        const n = numbers();
        numbers(inView).forEach((x) => seen.add(x));
        for (let k = 1; k < n.length; k++) if (n[k] !== n[k - 1] + 1 && !rows().some((r) => r.dataset.key.includes('/gap:'))) wrong.add(n[k - 1] + '>' + n[k]);
      }
      const all = [...seen].sort((a, b) => a - b);
      return { jumps, steps_that_saw_missing_lines: missing, orders_and_answers: all.length, never_seen: all.filter((n, k) => k && n !== all[k - 1] + 1).length, wrong: [...wrong].slice(0, 10) };
    };
    window.first = async () => {
      for (let i = 0; i < 100 && !box.querySelector('[data-key*="/gap:"] button'); i++) { box.scrollTop = 0; await frame(); }
      box.querySelector('[data-key*="/gap:"] button')?.click();
      for (let i = 0; i < 60; i++) await frame();
      return numbers(inView)[0];
    };
    window.last = async () => {
      box.scrollTop = box.scrollHeight;
      for (let k = 0; k < 90; k++) await frame();
      const live = rows().flatMap((r) => { const m = /echo live (\\d+)/.exec(r.textContent); return m ? [Number(m[1])] : []; });
      return { live: live.length, in_order: live.every((n, k) => !k || n === live[k - 1] + 1), newest: live.at(-1) };
    };
  })()`);
  console.log('up:', JSON.stringify(await page('steps(200, -300, 80)')));
  console.log('the end again:', JSON.stringify(await page('last()')));
  await page('steps(20, -300)');
  console.log('the beginning, first in view (2 is the first order):', await page('first()'));
  console.log('down from it:', JSON.stringify(await page('steps(150, 300)')));
  going = false;
  await writes;
}
