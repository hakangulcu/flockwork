import { wordsOf } from './words.js';

const known = new WeakMap(); // for each list of trails: the words of each one in a line, with a space before each word

function linesOf(trails) {
  if (!known.has(trails)) known.set(trails, trails.map((t) => ` ${wordsOf(`${t.name} ${t.region} ${t.about}`).join(' ')}`));
  return known.get(trails);
}

// Finds trails. Every word of the question must be the start of a word of the trail. The words of a list are read once.
export function searchTrails(trails, question) {
  const asked = wordsOf(question).map((word) => ` ${word}`);
  if (!asked.length) return [];
  const lines = linesOf(trails);
  return trails.filter((_, i) => asked.every((word) => lines[i].includes(word)));
}
