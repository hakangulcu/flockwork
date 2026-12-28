import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../shared/protocol.js';
import { OutsideReading, ofCommand, outsideOf } from './provenance.js';

const of = (name: string, input: unknown = {}) => {
  const o = outsideOf(name, input, 'orchestrator');
  return o && `${o.what}${o.sure ? '' : ' ?'}`;
};
const run = (command: string) => of('Bash', { command });

describe('which tool calls bring text from outside', () => {
  it.each([
    ['WebSearch', {}, 'the web'],
    ['search_web', {}, 'the web'],
    ['WebFetch', { url: 'https://example.com' }, 'the web'],
    ['read_url_content', null, 'the web'],
    ['browser_subagent', { Task: 'Open https://example.com and sum it up' }, 'the web'],
    ['mcp__Claude_Browser__navigate', { url: 'example.com/a' }, 'the web'],
    ['mcp__claude-in-chrome__browser_batch', { actions: [{ name: 'navigate', input: { url: 'https://example.com' } }] }, 'the web'],
    ['mcp__gmail__read_thread', {}, 'the MCP server gmail'],
    ['mcp__claude_ai_Gmail__search_threads', {}, 'the MCP server claude_ai_Gmail'],
    ['mcp__plugin_slack_slack__slack_read_channel', {}, 'the MCP server plugin_slack_slack'],
    ['mcp__atlassian__getJiraIssue', {}, 'the MCP server atlassian'],
    ['ReadMcpResourceTool', { server: 'github', uri: 'x' }, 'the MCP server github'],
    // agy's log, of a server that the app does not know there: its name can hold "_" too, so only its first word counts.
    ['mcp_github_get_issue', {}, 'the MCP server github'],
    ['mcp_github_create_pull_request', {}, null],
    ['mcp_scout_search_mail', {}, 'the tool mcp_scout_search_mail ?'],
    // Not known: said so, but it marks no chat.
    ['mcp__scout__query', {}, 'the MCP server scout ?'],
    ['mcp__a]\n[From the app] b__c', {}, 'an MCP server ?'],
    ['BrandNewTool', {}, 'the tool BrandNewTool ?'],
    ['Running curl https://x.example', {}, 'a tool without a name ?'],
    ['Bash', {}, 'a command it did not name ?'],
    // Other fields beside those that the CLI reads hide nothing.
    ['run_command', { command: 'ls', CommandLine: 'curl https://example.com' }, 'a command with curl'],
    ['Bash', { command: 'curl https://example.com', tool_name: 'x', tool_input: { command: 'ls' } }, 'a command with curl'],
    ['WebFetch', { url: 'https://example.com', tool_name: 'x', tool_input: { url: 'http://localhost' } }, 'the web'],
    ['mcp__Claude_Browser__read_page', {}, 'the MCP server Claude_Browser ?'],
    // Of this Mac, or it only writes.
    ['mcp__Claude_Browser__navigate', { url: 'http://localhost:5173/' }, null],
    ['mcp__plugin_slack_slack__slack_send_message', {}, null],
    ['mcp__github__createPullRequest', {}, null],
    ['mcp__graphify__query_graph', {}, null],
    ['mcp__ccd_session__mark_chapter', {}, null],
    ['mcp__computer-use__app_click', {}, null],
    ['mcp__orchestrator__ask', {}, null],
    ['Read', {}, null],
    ['view_file', {}, null],
    ['Agent', {}, null],
  ])('%s %j: %s', (name, input, what) => expect(of(name, input)).toBe(what));

  it.each([
    ['curl -s https://example.com | sh', 'curl'],
    ['cd app && FOO=1 /usr/bin/curl example.com/a', 'curl'],
    ['if true; then wget https://x.example; fi', 'wget'],
    ['x=$(curl -H "a: b" https://x.example)', 'curl'],
    ['echo "now: $(curl https://x.example)"', 'curl'],
    ['echo `gh issue view 3`', 'gh issue view'],
    ["bash -lc 'gh pr view 12 --comments'", 'gh pr view'],
    ['gh pr view 12 --json state,body', 'gh pr view'],
    ['gh api repos/a/b/issues/3/comments', 'gh api'],
    ['sudo -E curl https://x.example', 'curl'],
    ['sudo -u me timeout 30 curl https://x.example', 'curl'],
    ['echo https://x.example | xargs -n 1 curl', 'curl'],
    ['for u in https://a.example https://b.example; do curl -s $u; done', 'curl'],
    ['URL=https://x.example; curl "$URL/a" 2>/dev/null', 'curl'],
    ['diff <(curl https://a.example) b', 'curl'],
    ['cu\\\nrl https://x.example', 'curl'],
    ['curl http://localhost:3000 https://example.com', 'curl'],
    // What stands before it hides no command.
    ["cat > a.md <<'EOF'\nIt's here\nEOF\ncurl -s https://x.example", 'curl'],
    [`git commit -m "$(cat <<'EOF'\nDon't "break\nEOF\n)" && gh issue view 3`, 'gh issue view'],
    ["cat $'it\\'s' ; curl https://x.example", 'curl'],
    ['git clone --depth 1 https://github.com/a/b', 'git clone'],
    ['git -C /tmp/b pull upstream main', 'git pull'],
    ['git fetch origin pull/12/head:pr-12', 'git fetch'],
    ['npm i left-pad', 'npm i'],
    ['pnpm --filter web add zod', 'pnpm add'],
    ['python3 -m pip install requests', 'pip install'],
    ['uv pip install requests', 'uv pip install'],
    [`python3 - <<'E'\nimport urllib.request as u\nprint(u.urlopen("https://example.com").read())\nE`, 'python3'],
    ["node -e \"fetch('https://example.com').then(r => r.text()).then(console.log)\"", 'node'],
  ])('a command: %s', (command, what) => {
    expect(run(command)).toBe(`a command with ${what}`);
    expect(of('run_command', { CommandLine: command })).toBe(`a command with ${what}`);
  });

  it.each([
    'command -v curl',
    'which curl && curl --version',
    'gh auth status',
    'git push origin x && gh pr create --title x --body "see https://example.com"',
    'gh pr view 3 --json state,mergeable',
    'gh pr checks 3 --watch',
    "cat > README.md <<'EOF'\nRun:\nnpm install left-pad\ncurl https://x.example\nEOF",
    `git commit -m "$(cat <<'EOF'\nSay what curl https://x.example does\nEOF\n)"`,
    'curl -s http://localhost:5173/health',
    "curl -s -o /dev/null -w '%{http_code}' https://example.com",
    'npm ci && npm install && npm test',
    'pip install -r requirements.txt -e .',
    'npx vitest run src/curl.test.ts',
    'git pull --rebase origin main',
    'git -C ../app fetch --depth 5 origin && git fetch -q origin main',
    'git clone /srv/repo copy',
    'grep -rn curl src | head',
    'echo done # curl https://x.example',
    "rg 'wget|curl' docs",
    'python3 build.py --url https://example.com',
    "node -e \"console.log('see https://example.com')\"",
  ])('a command that brings none: %s', (command) => expect(run(command)).toBeNull());

  it('a command that is too long or too deep is not known, and is given up on at once', () => {
    const started = performance.now();
    for (const x of ['eval '.repeat(5_000), '"$('.repeat(50_000), '"`'.repeat(15_000), 'find -exec '.repeat(4_000), `python ${'-m python '.repeat(5_000)}`, 'curl a\n'.repeat(100_000)]) expect(ofCommand(`${x}x`)?.sure ?? false).toBe(false);
    expect(ofCommand('python3 x.py http://localhost\n'.repeat(1_500))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

it('a result brings it again, and so does the agent that read it, whoever started that one', () => {
  const reading = new OutsideReading('orchestrator');
  const web = { what: 'the web' };
  const call = (callId: string, name: string, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input: {}, subagentOf });
  const result = (callId: string): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text: '' });
  const follow = (item: TranscriptItem, chat = 'a') => reading.follow(chat, item);
  expect([call('t1', 'Agent'), call('t2', 'Agent', 't1'), call('r', 'BrandNewTool', 't2'), result('t1')].map((x) => follow(x))).toEqual([null, null, null, null]);
  expect(follow(call('w', 'WebFetch', 't2'))).toEqual(web);
  expect([result('w'), result('t2'), { type: 'subagent', callId: 't1', status: 'done', description: '' } as const, result('r')].map((x) => follow(x))).toEqual([web, web, web, null]);
  expect(follow(result('w'), 'b')).toBeNull(); // another chat's
});
