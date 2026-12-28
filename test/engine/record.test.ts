import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hide, secretsIn, uncut } from '../../src/engine/hide.js';
import { RAN_OUTSIDE, TITLED, writeRecord, type RecordAsk, type RecordDeps } from '../../src/engine/record.js';
import { Store } from '../../src/engine/store.js';
import { syncedBy } from '../../src/engine/synced.js';
import type { Chat, Message, Project, RecordResult, SharingPlan, Task, TranscriptItem } from '../../src/shared/protocol.js';
import { startHarness } from './harness.js';

let dir: string;
let folder: string;
let store: Store;
let now: number;
let deps: RecordDeps & { chats: Chat[]; tasks: Task[]; projects: Project[] };
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'orch-record-'));
  folder = path.join(dir, 'out');
  mkdirSync(folder);
  store = new Store(dir);
  now = Date.parse('2026-12-21T10:00:00.000Z');
  deps = {
    store,
    now: () => now,
    chats: [],
    projects: [{ id: 'web', name: 'Web app', repoPath: '/r' } as Project, { id: 'old', name: 'Old client', repoPath: '/old', removedAt: '2026-12-20T00:00:00.000Z' } as Project],
    tasks: [{ id: 'login', projectId: 'web', name: 'Fix login', status: 'open', branch: 'task/fix-login', baseBranch: 'main', coderChatId: null, log: [], createdAt: '2026-12-20T00:00:00.000Z' } as unknown as Task],
    accounts: [{ id: 'a', name: 'Claude Work', provider: 'claude' }, { id: 'g', name: 'Gemini', provider: 'gemini' }, { id: 's', name: 'Client X', provider: 'claude' }],
    separate: (id) => id === 's',
    home: dir,
  };
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const chat = (id: string, x: Partial<Chat> = {}) => void deps.chats.push({ id, name: id, accountId: 'a', projectId: 'web', taskId: 'login', model: 'opus', state: 'idle', createdAt: '2026-12-01T00:00:00.000Z', step: null, ...x } as Chat);
const tick = () => new Date((now += 10_000)).toISOString();
const lines = (chatId: string, ...items: TranscriptItem[]) => items.map((item) => store.appendTranscript(chatId, tick(), item).seq)[0]!;
const user = (text: string, from = 'user', messageId?: string): TranscriptItem => ({ type: 'user_text', text, from, ...(messageId ? { messageId } : {}) });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, name: string, input: unknown): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf: null });
const back = (callId: string, text = 'ok', ok = true, diff?: string): TranscriptItem => ({ type: 'tool_result', callId, ok, text, ...(diff ? { diffs: [{ path: diff, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: ['+new', '-old', '+more'] }] }] } : {}) });
const end = (accountId = 'a', model = 'opus'): TranscriptItem => ({ type: 'turn_end', costUsd: null, inputTokens: 100, outputTokens: 20, ranOn: { accountId, model } });
const message = (id: string, from: string, to: string, kind: Message['kind'], text: string, x: Partial<Message> = {}) =>
  store.putMessage({ id, from, to, kind, text, replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: tick(), ...x });

type Fact = { fact: string } & Record<string, unknown>;
async function record(ask: Partial<RecordAsk> = {}) {
  const r = await writeRecord(deps, { of: { all: true }, from: null, to: null, texts: false, also: [], folder, ...ask });
  if (!r.files.length) return { ...r, md: '', jsonl: '', facts: [] as Fact[], of: () => [] as Fact[] };
  const [md, jsonl] = r.files.map((f) => readFileSync(f, 'utf8')) as [string, string];
  const facts = jsonl.trim().split('\n').map((l) => JSON.parse(l) as Fact);
  return { ...r, md, jsonl, facts, of: (fact: string) => facts.filter((f) => f.fact === fact) };
}

// The user's order to a lead that asks Beta, changes a file, commits, and whose branch is merged.
function story(secret = '') {
  chat('Lead');
  chat('Beta', { accountId: 'g', model: 'neon', taskId: null });
  lines('Lead', user(`Fix the login ${secret}`), call('1', 'mcp__orchestrator__ask', { chat: 'Beta', message: `What is null? ${secret}` }));
  message('ask-1', 'Lead', 'Beta', 'ask', `What is null? ${secret}`);
  lines('Beta', user(`[From chat "Lead"]\nWhat is null? ${secret}`, 'Lead', 'ask-1'), says(`Nothing ${secret}`), end('g', 'neon'));
  message('ans-1', 'Beta', 'Lead', 'answer', `Nothing ${secret}`, { replyTo: 'ask-1' });
  lines('Lead', back('1', 'Nothing'), call('2', 'Edit', { file_path: '/r/a.ts' }), back('2', '', true, '/r/a.ts'), call('3', 'Bash', { command: `npm test ${secret}` }), back('3', '1 failed', false));
  lines('Lead', call('4', 'Bash', { command: 'git commit -m fix && git push' }), back('4'), says(`Fixed ${secret}`), end());
  deps.tasks[0]!.log.push({ at: tick(), level: 'info', text: 'task/fix-login was merged into main.' });
}

it('says who gave which work to whom, on which account, and what came of it, without any text', async () => {
  story();
  const r = await record({ of: { taskId: 'login' } });
  expect(r.orders).toBe(2);
  expect(r.of('order')).toMatchObject([
    { kind: 'order', by: 'user', to: 'Lead', partOf: null, state: 'done', tokens: { input: 100, output: 20, atLeast: false }, ranOn: [{ account: 'a', model: 'opus' }], probably: false, whole: true },
    { id: 'm:ask-1', kind: 'ask', by: 'Lead', to: 'Beta', partOf: 'o:Lead:1', state: 'done', ranOn: [{ account: 'g', model: 'neon' }] },
  ]);
  expect(r.of('file')).toEqual([{ fact: 'file', order: 'o:Lead:1', edits: 1, added: 2, removed: 1 }]);
  expect(r.of('command')).toEqual([{ fact: 'command', order: 'o:Lead:1', runs: 1, state: 'failed' }]);
  expect(r.of('git')).toEqual([{ fact: 'git', order: 'o:Lead:1', does: ['commit', 'push'], runs: 1, state: 'done' }]);
  expect(r.of('merge')).toMatchObject([{ task: 'login', branch: 'task/fix-login', into: 'main' }]);
  expect(r.facts[0]).toMatchObject({ fact: 'record', version: 1, of: 'task', texts: false, leftOut: { accounts: 0, projects: 0, orders: 0, tasks: 0, merges: 0 } });
  expect(r.facts.at(-1)).toEqual({ fact: 'end', orders: 2, tokens: { input: 200, output: 40, atLeast: false }, ordersWithoutTokens: 0, turnsWithoutOrder: 0 });
  expect(r.md).toContain('## Task Fix login, in Web app');
  expect(r.md.trimEnd().endsWith('*End of the record: 2 orders.*')).toBe(true);
  expect(r.md).toMatch(/the user gave an order to \*\*Lead\*\*\n\n- On Claude Work, opus\n- Result: done\. .*100 tokens in, 20 out\n- Did: 1 file changed \(\+2 −1 lines\); 1 command run \(1 failed\); 1 git command: commit, push\n/);
  expect(r.md).toMatch(/\*\*Lead\*\* asked \*\*Beta\*\*[^#]*- On Gemini, neon/);
  for (const text of ['the login', 'What is', 'Nothing', 'npm', 'a.ts', '/r']) expect(r.md + r.jsonl).not.toContain(text);

  // Only what was given in the span: the ask came behind the order.
  const later = await record({ from: '2026-12-21T10:00:15.000Z' });
  expect(later.of('order')).toMatchObject([{ id: 'm:ask-1', partOf: null }]);
  expect(await record({ from: '2027-01-01T00:00:00.000Z' })).toMatchObject({ orders: 0 });
});

it('has the texts when they are asked for, and never a token, a key or an environment value', async () => {
  const made = [
    'sk-ant-api03-Zm9vYmFyMTIzNDU2', 'ghp_16C7e42F292c6912E7710c838347Ae178B4a', 'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'xoxb-1234567890-abcdefghij', 'hunter2hunter2',
    'postgresvalue', 'q9Zt4Lm2Xv7Bn1Kc8Rf3Wd6Hs5Jp0Gy', 'MIIEowIBAAKCAQEA', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc', 'opensesame99', 'lowercasevalue',
  ];
  const [ant, gh, aws, awsSecret, slack, pass, env, random, pem, jwt, flag, exported] = made;
  const secret = `${ant} ${gh} ${aws} ${awsSecret} ${slack} password: ${pass} DB_URL=${env} ${random}\n-----BEGIN RSA PRIVATE KEY-----\n${pem}\n-----END RSA PRIVATE KEY-----\nBearer ${jwt} --token ${flag} export foo=${exported}`;
  story(secret);
  chat('Named', { name: `Uses ${gh}` });
  lines('Named', user('Look at ```\n# this\n<img src=x>'), says('ok'), end());
  const r = await record({ texts: true });
  for (const x of made) expect(r.md + r.jsonl, x).not.toContain(x);
  expect(r.of('order')[0]).toMatchObject({ text: expect.stringMatching(/^Fix the login /), answer: expect.stringMatching(/^Fixed /) });
  expect(r.of('order')[2]).toMatchObject({ text: expect.stringMatching(/^What is null\? /), answer: expect.stringMatching(/^Nothing /) });
  expect(r.of('file')).toMatchObject([{ path: '/r/a.ts' }]);
  expect(r.md).toContain('- Ran `git commit -m fix && git push`');
  expect(r.md).toContain('````text\nLook at ```\n# this\n<img src=x>\n````'); // a text cannot become part of the page

  // Not the beginning of a key either, where a long command is cut.
  lines('Named', user('Run it'), call('long', 'Bash', { command: `${'x '.repeat(90)}ghp_16C7e42F292c6912E7710c8` }), back('long'), end());
  expect((await record({ texts: true })).jsonl).not.toMatch(/ghp|16C7/);
});

it('hides a secret in every form that chats write one, and leaves other words alone', () => {
  const X = 'Sup3rS3cret!';
  const forms = [
    // Behind a name, with each sign and in quotes, also as JSON inside JSON.
    ...['pwd', 'passwd', 'pass', 'passphrase', 'db_pass', 'DB_PASS', 'secretKey', 'password2', 'şifre'].flatMap((k) => [`${k}=${X}`, `${k}: ${X}`, `${k} = ${X}`, `"${k}": "${X}"`, `'${k}' => '${X}'`]),
    `{\\"password\\":\\"${X}\\"}`, `{\\\\\\"password\\\\\\":\\\\\\"${X}\\\\\\"}`, `password: "my ${X}"`, `password: correct horse ${X}`, `password=a&b${X}&c`, `password: |\n  a\n  ${X}\nnext`, `Password:\n${X}`, `**Password:** ${X}`, `token is ${X}`, `password ${X}`,
    'api key 9f86d081884c7d659a2feaa0c55adS3cret', `const token = "${X}"`, `https://a.b/x?token=${X}&b=1`,
    // A name that begins like a key, a pair of name and value, and tables.
    ...['aws_secret_access_key', 'secret_access_key', 'npm_config_password', 'secret_token'].flatMap((k) => [`${k}=abcdef1!S3cret`, `${k}: abcdef1!S3cret`, `${k} = abcdef1!S3cret`, `"${k}":"abcdef1!S3cret"`]),
    `{"name": "password", "value": "${X}"}`, `{\\"name\\": \\"DB_PASS\\", \\"value\\": \\"${X}\\"}`, `{"value": "${X}", "key": "api_key"}`, `- name: DB_URL\n  value: ${X}`, `<add key="password" value="${X}"/>`, `<password>${X}</password>`,
    `| password | ${X} |`, `| Password | my ${X} | x |`, `| **DB_PASS** | \`${X}\` |`, `password | ${X}`, `| user | password | note |\n|---|:---:|---|\n| bob | ${X} | a |\n| eve | my ${X} | b |`,
    // Commands.
    `curl -u admin:${X} https://x.io`, `curl -su 'admin:${X}' https://x.io`, `curl -H "x-api-key: ${X}" https://a.b`, `mysql -u root -p${X} db`, `mysqldump --password ${X}`, `sshpass -p ${X} ssh x`, `sshpass -p '${X} two${X}' ssh x`, `redis-cli -a ${X}`, `docker login -u me -p ${X}`,
    `echo ${X} | docker login --password-stdin`, `machine x login me password ${X}`, `machine x\n  login me\n  password ${X}`, `postgres://u:Sup3r@S3cret!@h/db`, `postgres://u:Sup/S3cret@h/db`,
    // Headers and their own forms.
    `Cookie: session=${X}; b=${X}`, `Set-Cookie: a=${X}; Path=/`, `curl -H 'Cookie: a=${X}; b=${X}' https://x`, `"Authorization": "Bearer ${X}"`, 'https://hooks.slack.com/services/T00000000/B00000000/abcdefS3cret', 'whsec_S3cretabcdefgh', 'glpat-S3cretabcdefgh',
    // Environment.
    `"env": {"DB_URL": "${X}", "a": {"b": "${X}"}}`, `{\\"env\\": {\\"DB_URL\\": \\"${X}\\"}}`, `env:\n  STRIPE: ${X}\n  B:\n    - ${X}`, `environment:\n- db=${X}`, `set -x DB_URL ${X}`, `setenv A ${X}`, `NAME=${X} command`, `NAME="a ${X}" command`, `foo=${X} npm start`, `export A=1 B=${X}`, `export a=1 b=${X}`,
    `docker run -e db=${X} x`, `$env:FOO = "${X}"`, `{ HOME: '/x', DB_URL: '${X}' }`,
  ];
  expect(forms.filter((x) => /S3cret|Sup3r/.test(hide(x)))).toEqual([]);

  for (const x of [
    '98fd16a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', '0b6f3a52-1c7e-4a0e-9d53-6f2f7a1c9b10', '/Users/me/code/web-app/src/components/UserSettingsPage2.tsx', 'TestUserLoginWithTwoFactorAuthentication2', 'git commit -m "Fix the login of the author" && git push',
    'Fix the keyboard: arrows move', '| name | value |\n|---|---|\n| height | 12 |', '{"name": "height", "value": "12 px"}', 'npm test -- --run src/a.test.ts', 'The passed tests: 12', 'Look at https://github.com/a/b/pull/12?x=1', 'a compass and a token bucket',
  ]) expect(hide(x)).toBe(x);
  expect(hide('the value-of-mine-1 is here', ['value-of-mine-1'])).toBe('the [secret] is here');
});

// In front of each: what of it nobody may read. No line of a shell is code, whatever stands in it.
const IN_A_LINE = [
  ['hunter2longSecret1', 'x=$(date) pw=hunter2longSecret1 ./run'],
  ['Xk29fkQzz', 'region=$(get_region) db=Xk29fkQzz! ./deploy'],
  ['swordfish', 'host=$(hostname) dbpw=swordfish npm start'],
  ['Winter2024x', 'f="a b; c" pgpw=Winter2024x psql'],
  ['4dor&3', 'pw=Tr0ub(4dor&3'],
  ['9!mQ2', 'dbpw=xK(9!mQ2 ./run'],
  ['hunter2', 'creds="admin:hunter2; root:toor99"'],
  ['summer2024', `data='{"user": "bob", "pw": "summer2024"}'`],
  ['hunter2', 'c=connect("db","admin","hunter2")'],
  ['swordfish', 's=smtplib.SMTP(h);s.login("bob","swordfish")'],
  ['swordfish', 'pw=[swordfish]'],
  ['my dog', 'pw="my dog is <rex>"'],
  ['battery', "pw='correct horse; battery staple'"],
  ['ability', 'words=[abandon,ability,able,about]'],
  ['hunter2', 'login=("bob","hunter2")'],
  ['hunter22', 'a=$(x) login=bob:hunter22'],
  ['hunter22', 's=open(p).read() ; pw=hunter22'],
  ['Summer', 'db_pw=[Summer]'],
  ['Ab12cd', 'mypw={Ab12cd}'],
  ['x y', "env a=1 pw='x y; z'"],
  ['collapse', 'seed="witch collapse practice; feed shame open"'],
  ['hunter2', 'cfg=json.loads("{\\"pw\\":\\"hunter2\\"}")'],
  ['hunter2', 'v=${DB:-hunter2}'],
] as const;
// And in the code of a script.
const IN_A_SCRIPT = [
  ...IN_A_LINE.filter(([, line]) => !/^(?:words|x|region|host|env|a)\b/.test(line)),
  ['swordfish', 'c=connect("db", "admin", "swordfish")'],
  ['swordfish', 'c=db(host="h", user="bob", pw="swordfish")'],
  ['swordfish', 'a=[("bob", "swordfish")]; s.login(*a[0])'],
  ['swordfish', 'a=f("x"); pw=(swordfish)'],
  ['swordfish', `s=s.replace("pw='swordfish'","")`],
  ['swordfish', 'x=f("a")+"swordfish"'],
  ['swordfish', "t='''\nx=f(swordfish)\n'''"],
  ['swordfish', "it's\nx=f(swordfish)"],
  ['S3cret', 'x=f(S3cret!Pazz9)'],
  ['hunter2', 'x=f("admin:hunter2")'],
  ['S3cret', 'c=open("sk-ant-api03-Zm9vYmFyMTIzNDU2S3cret")'],
] as const;

it('leaves the code of a script readable, hides what may be a secret in it, and takes no line of a shell for code', () => {
  const script = (body: string, how = "python3 - <<'E'\n", end = '\nE') => `cd app && ${how}${body}${end}\ngit status`;
  const code = `import re
s=open(p, encoding='utf8').read()
s=s.replace("return all;", "return all.map((m) => m.rest);")
i=s.index("export"); head=[l for l in s.split("\\n")]
open(p,'w').write(s)`;
  for (const x of [script(code), script(code, "cat > fix.py <<'E'\n"), script(code.replaceAll("'", '"'), "python3 -c '", "'"), script('s=fs.readFileSync(p);t=s.replace(a, b)', 'node -e "', '"')]) expect(hide(x)).toBe(x);
  for (const [secret, line] of IN_A_LINE) for (const x of [line, `cat > .env <<'E'\n${line}\nE`, `bash <<'E'\n${line}\nE`, `python3 - <<'E'\nprint(1)\nE\n${line}`]) expect(hide(x), x).not.toContain(secret);
  for (const [secret, line] of IN_A_SCRIPT) {
    const got = hide(script(`${code}\n${line}\n${code}`));
    expect(got, line).not.toContain(secret);
    expect(got, line).toContain("s=open(p, encoding='utf8').read()\n");
  }
});

it('does not stand still at a long text without a space, in any script', async () => {
  const long = (part: string) => part.repeat(Math.ceil(100_000 / part.length)).slice(0, 100_000);
  const texts = [`şu resmi ${long('QUJD')}`, long('修正登録画面の問題'), long('değişikliğigözdengeçir'), `ş ${long('password: "x ')}`, long('a='), long('://a'), ...['a=(\' ', 'a=( ', 'a=f("b") ', 'x / ', "cat > a.py <<'F'\n"].map((part) => `python3 - <<'E'\n${long(part)}\nE`)];
  for (const text of texts) {
    let since = performance.now();
    hide(text);
    uncut(`${text}…\n… cut here`);
    expect(performance.now() - since, text.slice(0, 20)).toBeLessThan(1_000); // it takes 20 ms; what goes back takes minutes
    chat('Long');
    lines('Long', user(text), says(text), end());
    let worst = 0;
    since = performance.now();
    const look = setInterval(() => ((worst = Math.max(worst, performance.now() - since)), (since = performance.now())), 1);
    await record({ texts: true });
    clearInterval(look);
    expect(worst, text.slice(0, 20)).toBeLessThan(1_000);
    store.db.exec('DELETE FROM transcript');
    deps.chats.length = 0;
  }
}, 60_000);

it('has no name that was made of the words of an order, unless the texts are asked for', async () => {
  const secret = 'Tell Acme that John Smith is fired on Friday';
  chat('own', { name: 'Tell Acme that John Smith is fired on', createdAt: '2026-12-21T09:05:00.000Z', taskId: 'made' });
  chat('found', { name: 'A title of the CLI', found: 'terminal', taskId: null, projectId: 'found-x' });
  chat('import', { name: 'Imported once', outside: [[1, null]], taskId: null });
  chat('typed', { name: 'Release helper' });
  store.putSetting(`${TITLED}found`, 'A title of the CLI');
  deps.tasks.push({ ...deps.tasks[0]!, id: 'made', name: 'Tell Acme that John Smith', branch: 'task/tell-acme-that-john-smith', createdAt: '2026-12-21T09:05:00.000Z', log: [{ at: tick(), level: 'info', text: 'task/tell-acme-that-john-smith was merged into main.' }] });
  deps.tasks[0]!.baseBranch = 'task/tell-acme-that-john-smith'; // a task on top of the other
  deps.projects.push({ id: 'found-x', name: 'tell-acme', repoPath: '/x', found: true } as Project);
  lines('own', user(secret), says('ok'), end());
  lines('found', user(secret), says('ok'), end());
  lines('import', user('Something else'), says('ok'), end());
  lines('typed', user('Make the release'), says('ok'), end());
  // Named by a chat, in its own words for what the user asked: that is no title of the user.
  chat('byChat', { name: 'Payroll of Acme', openReason: 'x', taskId: 'asked' });
  deps.tasks.push({ ...deps.tasks[0]!, id: 'asked', name: 'Acme layoffs', branch: 'task/acme-layoffs', suggestedBy: 'typed', createdAt: '2026-12-21T09:06:00.000Z' });
  lines('byChat', user('Go'), says('ok'), end());
  const r = await record();
  expect(r.md + r.jsonl).not.toMatch(/acme|john|imported/i);
  const local = (at: string) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  expect(r.of('chat').map((c) => [c.name, c.named])).toEqual([[`A chat of 21 Dec, ${local('2026-12-21T09:05:00.000Z')}`, false], ['A title of the CLI', true], [`A chat of 1 Dec, ${local('2026-12-01T00:00:00.000Z')}`, false], ['Release helper', true], [`A Claude chat of 1 Dec, ${local('2026-12-01T00:00:00.000Z')}`, false]]);
  expect(r.of('task')).toMatchObject([{ id: 'made', named: false, branch: null }, { id: 'login', name: 'Fix login', named: true, base: null }, { id: 'asked', named: false, branch: null }]);
  expect(r.of('merge')).toMatchObject([{ task: 'made', branch: null, into: 'main' }]);
  const one = await record({ of: { taskId: 'made' } });
  expect(one.files.join()).not.toContain('acme');
  expect((await record({ texts: true })).md).toContain('**Tell Acme that John Smith is fired on**');
});

it('leaves out what an account that is kept separate or a removed project had a part in, says so, and has it when it is named', async () => {
  story();
  chat('Client chat', { accountId: 's' });
  chat('Old chat', { projectId: 'old', taskId: null });
  lines('Client chat', user('For the client'), says('ok'), end('s'));
  lines('Old chat', user('For the old one'), says('ok'), end());
  // Work of a chat that is in the record, for one that is not; and a chat that worked on the separate account before.
  message('from-s', 'Client chat', 'Lead', 'ask', 'Client words');
  lines('Lead', user('[From chat "Client chat"]\nClient words', 'Client chat', 'from-s'), says('ok'), end());
  chat('Was there');
  lines('Was there', user('Before'), says('ok'), end('s'), { type: 'note', text: 'Moved from Client X to Claude Work. Moved by you.' });
  deps.chats.at(-1)!.moved = { fromAccountId: 's', at: new Date(now).toISOString(), why: 'user', mode: 'brief' };
  lines('Was there', user('After, in Fix login'), says('ok'), end());
  const r = await record({ texts: true });
  expect(r.apart).toEqual([{ id: 's', name: 'Client X', what: 'account' }, { id: 'old', name: 'Old client', what: 'project' }]);
  expect(r.of('order').map((o) => [o.by, o.to, o.text])).toEqual([['user', 'Lead', 'Fix the login '], ['user', 'Was there', 'After, in [left out]'], ['Lead', 'Beta', 'What is null? ']]);
  expect(r.facts[0]).toMatchObject({ leftOut: { accounts: 1, projects: 1, orders: 0, tasks: 1, merges: 1 } });
  expect(r.md).toContain('**Something is left out.** It is of 1 account kept separate and 1 project that was removed from the app');
  expect(r.md).toContain('1 task without its name and branch, and 1 merge left out');
  for (const x of ['Client', 'Old c', 'Before', '"name":"Was there"', '**Was there**', 'Fix login', 'fix-login']) expect(r.md + r.jsonl).not.toContain(x);

  const named = await record({ texts: true, also: ['s', 'old'] });
  expect(named.of('order')).toHaveLength(7);
  expect(named.facts[0]).toMatchObject({ leftOut: { accounts: 0, projects: 0, orders: 0, tasks: 0, merges: 0 } });
  expect(named.md).toContain('task/fix-login was merged into main');
  expect(named.md).not.toContain('left out');
});

it('says nothing that the app does not know: tokens, a model, an account, a guessed link, an end', async () => {
  chat('Lead', { moved: { fromAccountId: 'g', at: '2026-12-21T10:01:00.000Z', why: 'user', mode: 'brief' } });
  chat('Gem', { accountId: 'g', found: 'command' });
  store.putSetting(`${TITLED}Gem`, 'Gem');
  const plainEnd: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
  lines('Lead', user('One'), says('ok'), plainEnd); // before the first of its two moves
  store.appendTranscript('Lead', '2026-12-21T10:00:35.000Z', { type: 'note', text: 'Moved from Client to Gemini. Moved by you.' });
  now = Date.parse('2026-12-21T10:00:35.000Z');
  deps.accounts = deps.accounts.filter((a) => a.id !== 's');
  lines('Lead', user('Two'), plainEnd);
  store.appendTranscript('Lead', '2026-12-21T10:01:00.000Z', { type: 'note', text: 'Moved from Gemini to Claude Work. Moved by you.' });
  now = Date.parse('2026-12-21T10:01:00.000Z');
  lines('Lead', user('Three'), call('c', 'Bash', { command: './review.sh' }));
  const seq = lines('Gem', user('review'));
  message(`run-Gem-${seq}`, 'Lead', 'Gem', 'ask', 'review', { reason: 'Probably started by "Lead": a command of that chat names this one.' });
  lines('Lead', back('c'));
  message('waits', 'user', 'Lead', 'user', 'Not read', { status: 'queued' });
  const r = await record();
  expect(r.of('order').map((o) => [o.kind, o.state, o.tokens, o.ranOn, o.probably])).toEqual([
    ['order', 'done', null, [{ account: null, model: null }], false],
    ['order', 'done', null, [{ account: 'g', model: null }], false],
    ['order', 'stopped', null, [{ account: 'a', model: null }], false],
    ['command', 'stopped', null, [{ account: 'g', model: null }], true],
    ['order', 'queued', null, [{ account: 'a', model: null }], false],
  ]);
  expect(r.facts.at(-1)).toMatchObject({ tokens: null, ordersWithoutTokens: 4 });
  expect(r.md).toContain('**Lead** probably ran, with a command, **Gem**');
  expect(r.md).toContain('- On account not known, model not recorded');
  expect(r.md).toContain('tokens not reported');
  expect(r.md).toContain('5 orders: 4 by the user, 1 by chats.');
  expect(r.md).not.toMatch(/\b0 tokens/);
});

it('looks at the account of both ends at the time, and at every chat that had a part in a task', async () => {
  // The giver was on the separate account when it asked, and moved since.
  chat('Giver', { taskId: null, moved: { fromAccountId: 's', at: '2026-12-21T12:00:00.000Z', why: 'user', mode: 'brief' } });
  chat('Got', { accountId: 'g', taskId: null });
  lines('Giver', user('CLIENT order'), call('1', 'mcp__orchestrator__ask', { chat: 'Got', message: 'CLIENT words' }));
  message('open', 'Giver', 'Got', 'open_chat', 'x', { reason: 'CLIENT why' });
  message('q', 'Giver', 'Got', 'ask', 'CLIENT words');
  lines('Got', user('[From chat "Giver"]\nCLIENT words', 'Giver', 'q'), says('CLIENT answer'), end('g'));
  message('an', 'Got', 'Giver', 'answer', 'CLIENT answer', { replyTo: 'q' });
  lines('Giver', back('1', 'CLIENT answer'), says('done'), end('s'));
  // The coder of the task was removed, so the task does not name it any more.
  chat('Coder', { accountId: 's', removedAt: '2026-12-21T11:00:00.000Z' });
  deps.tasks[0]!.log.push({ at: tick(), level: 'info', text: 'task/fix-login was merged into main.' });
  const r = await record({ texts: true });
  expect(r.md + r.jsonl).not.toMatch(/CLIENT|ogin/);
  expect(r).toMatchObject({ orders: 0, apart: [{ id: 's' }] });
  expect(r.facts[0]).toMatchObject({ leftOut: { accounts: 1, merges: 1 } });

  // Only the past of one chat has that account: the dialog still offers it.
  deps.chats = deps.chats.filter((c) => c.id === 'Got' || c.id === 'Giver');
  expect(await record({ of: { projectId: 'web' }, look: true })).toMatchObject({ files: [], apart: [{ id: 's' }] });
  expect((await record({ texts: true, also: ['s'] })).of('order')).toHaveLength(2);
});

it('counts the orders whose account nobody knows any more, when one is kept separate', async () => {
  chat('Lead', { taskId: null, moved: { fromAccountId: 'g', at: '2026-12-21T10:03:00.000Z', why: 'limit', mode: 'brief' } });
  const old: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 5, outputTokens: 5 };
  lines('Lead', user('One'), says('ok'), old, user('Two'), says('ok'), old, { type: 'note', text: 'Moved from Claude Work to Gemini. x' }, user('Three'), says('ok'), old);
  now = Date.parse('2026-12-21T10:03:00.000Z');
  store.appendTranscript('Lead', new Date(now).toISOString(), { type: 'note', text: 'Moved from Gemini to Claude Work. x' });
  lines('Lead', user('Four'), says('ok'), end());
  const r = await record({ texts: true });
  expect(r.of('order').map((o) => o.text)).toEqual(['Three', 'Four']);
  expect(r.facts[0]).toMatchObject({ leftOut: { orders: 2 } });
  expect(r.md).toContain('2 orders left out: their account is not known');
  expect(r.md).toContain('at least 105 tokens in');
  expect(r.facts.at(-1)).toMatchObject({ tokens: { atLeast: true } });
});

it('books a chat of the Claude app on the account it uses, not on that of its folder', async () => {
  const old: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
  // All lie in the folder of account a. Taken: the user took it over at 10:01:30, and went on with it on a.
  for (const [id, x] of [['Unknown', { found: 'claude_app', runsOn: null }], ['Known', { found: 'claude_app', runsOn: 'b' }], ['Terminal', { found: 'terminal' }], ['Taken', {}]] as const) {
    chat(id, { taskId: null, ...x });
    store.putSetting(TITLED + id, id);
    lines(id, user(`Order of ${id}`), says('ok'), old);
  }
  store.putSetting(`${RAN_OUTSIDE}Taken`, `${tick()} `);
  lines('Taken', user('Later'), says('ok'), end());
  deps.accounts = [...deps.accounts, { id: 'b', name: 'Second', provider: 'claude' }];
  const on = (r: Awaited<ReturnType<typeof record>>) => r.of('order').map((o) => [o.to, (o.ranOn as { account: string | null }[]).map((x) => x.account)]);

  // Nothing is kept separate: it says that nobody knows it.
  deps.separate = () => false;
  const open = await record();
  expect(on(open)).toEqual([['Unknown', [null]], ['Known', ['b']], ['Terminal', ['a']], ['Taken', [null]], ['Taken', ['a']]]);
  expect(open.of('chat').map((c) => c.account)).toEqual([null, 'b', 'a', 'a']);
  expect(open.md).toContain('| account not known | 2 |');

  // Any account is: then an account that nobody knows counts as one that is, and so does the used one.
  deps.separate = (id) => id === 'b';
  const r = await record();
  expect(on(r)).toEqual([['Terminal', ['a']], ['Taken', ['a']]]);
  expect(r.facts[0]).toMatchObject({ leftOut: { accounts: 1, orders: 2 } });
  expect(r.md + r.jsonl).not.toMatch(/Unknown|Known|Second|\*Taken/);
  expect(r.apart.map((a) => a.id)).toEqual(['b']);
  expect(on(await record({ also: ['b'] }))).toEqual(on(open));
});

it('says what a command did: not done when it went on in the background, and no push where nothing was pushed', async () => {
  chat('A');
  const bash = (id: string, command: string, text = 'ok', input = {}) => [call(id, 'Bash', { command, ...input }), back(id, text)];
  lines(
    'A', user('Go'),
    ...bash('1', 'npm test'),
    ...bash('2', 'npm run dev', 'Command running in background with ID: b1', { run_in_background: true }),
    ...bash('3', 'npm run build', 'some lines\nCommand was moved to the background (ID: b2) after running for 120s.'),
    ...bash('4', 'git commit -m "then git push; git merge"'),
    ...bash('5', 'git push --dry-run origin main'),
    ...bash('6', 'echo "git push"; git stash push'),
    ...bash('7', "git commit -F - <<'EOF'\nFirst\ngit push\nEOF"),
    ...bash('8', 'cd /r && git -C "my dir" push origin main # git merge x'),
    says('ok'), end(),
  );
  const r = await record({ texts: true });
  expect(r.of('command').map((c) => [String(c.command).slice(0, 14), c.state])).toEqual([['npm test', 'done'], ['npm run dev', 'background'], ['npm run build', 'background'], ['git push --dry', 'done'], ['echo "git push', 'done']]);
  expect(r.of('git').map((c) => c.does)).toEqual([['commit'], ['commit'], ['push']]);
  expect(r.md).toContain('5 commands run (2 went on in the background; their end is not known); 3 git commands: commit, push');
  expect(r.md).toContain('- Ran `npm run dev`, went on in the background; its end is not known');
});

it('does not stand still when many chats are left out', async () => {
  chat('Open', { taskId: null });
  for (let i = 0; i < 1_500; i++) chat(`left ${i}`, { name: `Fix ${i % 2 ? 'the' : 'a'} login of customer ${i}`, accountId: 's', taskId: null });
  lines('left 3', user('x'), says('ok'), end('s'));
  lines('Open', user(`${'Fix the words of a customer. '.repeat(300)} Look at Fix the login of customer 77, and Fix the login of customer 779x`), says('ok'), end());
  const from = performance.now();
  const r = await record({ texts: true });
  expect(performance.now() - from).toBeLessThan(1_500); // one expression of all names takes 18 s
  expect(r.md).toContain('Look at [left out], and Fix the login of customer 779x');
});

it('takes the result of a tell from the turn that read it', async () => {
  chat('A');
  chat('B');
  const tells = (id: string, cut: 'stopped' | 'error' | null, busy: boolean, ends = true) => {
    lines('A', user(`Order ${id}`), call(id, 'mcp__orchestrator__tell', { chat: 'B', message: `Do ${id}` }));
    if (busy) lines('B', user(`Own ${id}`), call(`b${id}`, 'Bash', { command: 'npm test' }));
    message(id, 'A', 'B', 'tell', `Do ${id}`);
    lines('B', user(`[From chat "A"]\nDo ${id}`, 'A', id), ...(ends ? [{ ...end(), ...(cut ? { cut } : {}) } as TranscriptItem] : []));
    lines('A', back(id), says('told'), end());
  };
  tells('own', 'stopped', false);
  tells('mid', 'stopped', true);
  tells('err', 'error', true);
  tells('fine', null, true);
  tells('open', null, true, false);
  const r = await record();
  expect(Object.fromEntries(r.of('order').filter((o) => o.kind === 'tell').map((o) => [String(o.id).slice(2), o.state]))).toEqual({ own: 'stopped', mid: 'stopped', err: 'failed', fine: 'done', open: 'delivered' });
  expect(r.md).toContain('delivered; what came of it is not known');
});

it('leaves no half of a record, and says when the folder is synced', async () => {
  chat('A');
  for (let i = 0; i < 400; i++) lines('A', user(`Order ${i} ${'word '.repeat(300)}`), says('answer '.repeat(300)), end());
  const quit = new AbortController();
  deps.signal = quit.signal;
  let going = true;
  const names = new Set<string>();
  const written = record({ texts: true }).finally(() => (going = false));
  written.catch(() => {}); // looked at below
  while (going) {
    for (const f of readdirSync(folder)) names.add(f);
    if (names.size) quit.abort();
    await new Promise((r) => setImmediate(r));
  }
  await expect(written).rejects.toThrow('The app is closing');
  expect([...names].every((f) => /^\..*\.partial$/.test(f))).toBe(true); // nobody takes it for a record meanwhile
  expect(readdirSync(folder)).toEqual([]);

  // A file of somebody else with that name stays.
  deps.signal = undefined;
  const { files } = await record();
  for (const f of files) writeFileSync(f, 'mine');
  const next = await record();
  expect(files.map((f) => readFileSync(f, 'utf8'))).toEqual(['mine', 'mine']);
  expect(next.files.every((f) => f.includes('-2.'))).toBe(true);

  const at = (...p: string[]) => (mkdirSync(path.join(dir, ...p), { recursive: true }), path.join(dir, ...p));
  writeFileSync(path.join(at('Work', 'Shared'), '.dropbox.cache'), '');
  const by = (folder: string, icloud = false) => syncedBy(folder, dir, async () => icloud);
  expect(await by(at('Library', 'Mobile Documents', 'com~apple~CloudDocs', 'x'))).toBe('iCloud');
  expect(await by(at('Documents', 'records'), true)).toBe('iCloud');
  expect(await by(at('Documents', 'records'))).toBeNull();
  expect(await by(at('Library', 'CloudStorage', 'GoogleDrive-me@x.io', 'My Drive'))).toBe('Google Drive');
  expect(await by(at('OneDrive - Firm', 'x'))).toBe('OneDrive');
  expect(await by(at('Work', 'Shared', 'deep'))).toBe('Dropbox');
  expect(await by(at('Work', 'mine'), true)).toBeNull();
});

it('writes through the engine only into the chosen folder, never over a file, and asks before it shows a separate account', async () => {
  const h = await startHarness();
  try {
    const { projectId } = await h.setup({ Alpha: 'Claude Work', Beta: 'Gemini' });
    h.scripts.set('Alpha', async (_p, ctx) => (await ctx.call('ask', { chat: 'Beta', message: 'How many?' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Alpha').id, text: 'Count' });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Alpha' && t.result) && h.chat('Alpha').state !== 'working', 'Alpha done');
    const ask = { type: 'write_record', of: { projectId }, from: null, to: null, texts: false, also: [] as string[], folder: folder as string | null } as const;
    const one = await h.cmd<RecordResult>(ask);
    const first = readFileSync(one.files[1]!, 'utf8');
    const orders = first.trim().split('\n').map((l) => JSON.parse(l) as Fact).filter((f) => f.fact === 'order');
    expect(orders.map((o) => (o.ranOn as unknown[])[0])).toEqual(['Alpha', 'Beta'].map((n) => ({ account: h.chat(n).accountId, model: h.chat(n).model })));
    const two = await h.cmd<RecordResult>(ask);
    expect(readFileSync(one.files[1]!, 'utf8')).toBe(first);
    expect(readdirSync(folder).sort()).toEqual([...one.files, ...two.files].map((f) => path.basename(f)).sort());

    const accountId = h.chat('Beta').accountId;
    const choices = { settings: false, tools: false, sessions: false, separate: true, handover: false };
    const [plan] = await h.cmd<SharingPlan[]>({ type: 'plan_sharing', targets: [{ accountId, choices }] });
    await h.cmd({ type: 'apply_sharing', plans: [{ target: { accountId, choices }, fingerprint: plan!.fingerprint }] });
    expect(await h.cmd<RecordResult>({ ...ask, folder: null })).toEqual({ files: [], orders: 0, apart: [{ id: accountId, name: 'Gemini', what: 'account' }], synced: null });
    expect((await h.cmd<RecordResult>(ask)).orders).toBe(1);
    await expect(h.cmd({ ...ask, folder: 'here' })).rejects.toThrow('There is no such folder');
    expect(readdirSync(folder)).toHaveLength(6);
  } finally {
    await h.close();
  }
});

describe('the secrets that a text names', () => {
  const found = async (text: string) => {
    const known = new Set<string>();
    await secretsIn(text, known, () => {});
    return [...known];
  };

  it('are the values behind such a name, in every form that hides them', async () => {
    const P = 'Zimt-Stern-2291';
    for (const text of [`password: '${P}'`, `+  "db_password": "${P}",`, `DB_PASS=${P} node a.js`, `export TOKEN="${P}"`, `The password is ${P}.`, `pwd: ${P} # of the till`, `Şifre: ${P}`, `| user | password |\n|---|---|\n| till | ${P} |`, `postgres://till:${P}@db/x`, `curl -u till:${P} x.org`, `{ name: 'apiKey', value: '${P}' }`, `${'x\n'.repeat(40_000)}token=${P}`, `${'x'.repeat(70_000)} token=${P}`]) {
      expect((await found(text)).some((v) => v === P || v === `till:${P}`), text.slice(-60)).toBe(true);
    }
    expect(await found(`password is ${P}!`)).toEqual([`${P}!`, P]); // the sign may be the sentence's
    expect(await found("password: 'Sommer2024'")).toEqual(['Sommer2024']);
  });

  it('are no words and no names of code: these stand all over a change', async () => {
    for (const text of ['token: string;', 'password: userPassword,', 'const token = await getToken2(user);', 'password: config.auth2.password', 'token = process.env.API_TOKEN_2', "tokenKind: 'type-2-long'", "key: 'row-item-0012'", '<li key="member-2291">', "password: '${user1.password}'", "tokenUrl: 'https://auth.example.com/v2/token'", "keyFile: 'config/keys2.json'", 'password: password1,', "password: 'short1!'", "secret: 'abcdefghij'", "password: '12345678'", 'password: [secret]', 'tokens: 1234567890']) {
      expect(await found(text), text).toEqual([]);
    }
  });
});
