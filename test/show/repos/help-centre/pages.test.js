import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const folder = new URL('./pages/', import.meta.url);

for (const name of readdirSync(folder).filter((file) => file.endsWith('.md'))) {
  test(`pages/${name} follows the rules`, () => {
    const text = readFileSync(new URL(name, folder), 'utf8');
    assert.match(text, /^# \S.*\n\n/, 'it starts with its title');
    assert.equal(text.match(/^# /gm).length, 1, 'it has one title');
    assert.doesNotMatch(text, /!(?!\[)/, 'it has no exclamation marks');
    const words = text.replace(/\]\(.*?\)/g, ']').split(/\s+/).filter((word) => /\w/.test(word)).length;
    assert.ok(words <= 150, `it has at most 150 words, not ${words}`);
    for (const [, target] of text.matchAll(/\]\(([^):#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(new URL(target, folder)), `the page it links to exists: ${target}`);
    }
  });
}
