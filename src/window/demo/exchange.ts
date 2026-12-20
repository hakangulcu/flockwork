// One long exchange between two demo chats, written as agents write to each other: a question with everything the other
// chat needs, and a long Markdown answer. Every name, path and number is made up.

export const SKEPTIC_SUMMARY = 'Find what would break first in our prompt caching plan.';

export const SKEPTIC_ASK = `Attack the plan below before we build more of it. You know the first version, so look for what breaks **first**, not for everything that could be nicer.

## The plan
1. Put a cache breakpoint at the end of the system prompt and tool definitions in \`src/agent/prompt.ts\`
2. Sort tool definitions by name so every turn builds the same prefix
3. Drop unused tool schemas on read-only turns

## What I need back
- the three riskiest points, worst first
- for each one: how we would notice, and the smallest fix
- whether we can ship this week

Do not change any files. The code is in \`ai-agent/src/agent\`.`;

export const SKEPTIC_ANSWER = `The plan works, but do not ship it yet: injecting the current timestamp into the system prompt busts the cache on every turn. The fix is small, about half a day.

## What breaks first

| Risk | What we see | Fix | Effort |
|:--|:--|:--|--:|
| Timestamp sits in the system prompt | Cache hit rate stays near 0% | Move the clock to the user turn | 0.5 day |
| Dropping tools changes the prefix | Half the turns miss the cache | Keep one stable tool list | 1 day |
| Tool descriptions vary per run | Two agents never share a cache | Sort and freeze schemas at boot | 1 hour |

### 1. Timestamp sits in the system prompt
The prompt builder writes \`now\` into the header on **every call**, so the prefix changes every second. The cause is in [prompt.ts](file:///Users/demo/.orchestrator/worktrees/ai-agent/cut-token-cost/src/agent/prompt.ts#L41-L58):

\`\`\`ts
export function buildSystemPrompt(tools: ToolDef[]) {
  const header = \`Current time: \${new Date().toISOString()}\`;
  // Everything after this line misses the prompt cache.
  return [header, ...tools.map(formatTool)].join('\\n');
}
\`\`\`

The smallest fix:

1. Remove the timestamp from \`buildSystemPrompt\`
2. Pass the date only when a turn needs it
   - put it in the last user message, after the cache breakpoint
   - keep the prefix *identical* across turns:
     - system instructions
     - sorted tool schemas
3. Log \`cache_read_input_tokens\` in the eval runner so regressions fail CI

### 2. Dropping tools changes the prefix
We measured a 12-turn coding run with two different tool sets:

- **per-turn tool filter:** 24% cache hit rate
- **one fixed tool list:** 81% cache hit rate

> The numbers are from one replay batch. Run the full eval set before you decide.

### 3. Tool descriptions vary per run
\`formatTool\` reads plugin metadata in map order, so a restarted worker builds a ~~second~~ different prefix. See [cache.ts](file:///Users/demo/.orchestrator/worktrees/ai-agent/cut-token-cost/src/agent/cache.ts#L112) and the [notes on stable prefixes](https://docs.example.com/guides/prompt-caching).

---

## Before you ship
- [x] Tool definitions are sorted by name
- [ ] System prompt prefix is byte-identical across turns
- [ ] Cache hit rate stays above 70% on the eval suite

**My advice:** fix 1 and 3 now, ship, and skip per-turn tool filtering until we measure again.`;
