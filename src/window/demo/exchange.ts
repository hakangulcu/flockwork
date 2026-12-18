// One long exchange between two demo chats, written as agents write to each other: a question with everything the other
// chat needs, and a long Markdown answer. Every name, path and number is made up.

export const SKEPTIC_SUMMARY = 'Find what would break first in our plan for the docs search page.';

export const SKEPTIC_ASK = `Attack the plan below before we build more of it. You know the first version, so look for what breaks **first**, not for everything that could be nicer.

## The plan
1. Build the index on every deploy with \`scripts/build-index.ts\`
2. Ship it as one static file, \`search-index.json\`
3. Load it in the browser the first time the search box gets focus

## What I need back
- the three riskiest points, worst first
- for each one: how a reader would notice, and the smallest fix
- whether we can ship this week

Do not change any files. The code is in \`docs-site/src/search\`.`;

export const SKEPTIC_ANSWER = `The plan works, but do not ship it yet: for up to an hour after a page is deleted, search still sends readers to it. The fix is small, about half a day.

## What breaks first

| Risk | What a reader sees | Fix | Effort |
|:--|:--|:--|--:|
| Deleted pages stay in the index | A result that opens a 404 page | Rebuild on delete | 0.5 day |
| The index is one big file | Search feels stuck on a phone | Split by section | 1 day |
| Renamed pages appear twice | Two results, one of them dead | Use the page id as key | 1 hour |

### 1. Deleted pages stay in the index
The index is only rebuilt **on deploy**, and the cache keeps the old file for an hour. The cause is in [build-index.ts](file:///Users/demo/.orchestrator/worktrees/docs-site/search-page/scripts/build-index.ts#L41-L58):

\`\`\`ts
export async function buildIndex(pages: Page[]) {
  const entries = pages.map(toEntry);
  // Nothing removes entries of pages that are gone.
  await write('search-index.json', entries, { maxAge: 3600 });
}
\`\`\`

The smallest fix:

1. Drop entries whose page is gone, in \`buildIndex\`
2. Lower the cache time
   - 60 seconds is enough for readers
   - keep the long time for the *versioned* files:
     - \`search-index.<hash>.json\`
     - the fonts
3. Run the build when a page is deleted, not only on deploy

### 2. The index is one big file
It is 2.4 MB today and grows by about 80 KB a week. I measured the first search on a slow phone:

- **now:** 3.1 seconds
- **split by section:** 0.4 seconds

> The numbers are from one phone. Measure again on yours before you decide.

### 3. Renamed pages appear twice
\`toEntry\` uses the path as the key, so a renamed page gets a ~~second~~ new entry and the old one stays. See [SearchBox.tsx](file:///Users/demo/.orchestrator/worktrees/docs-site/search-page/src/search/SearchBox.tsx#L112) and the [notes on page ids](https://docs.example.com/guides/page-ids).

---

## Before you ship
- [x] The search box works with the keyboard
- [ ] Deleted pages are gone within a minute
- [ ] A renamed page shows up once

**My advice:** fix 1 and 3 now, ship, and split the file next week.`;
