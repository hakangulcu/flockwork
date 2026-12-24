import { wordsOf } from './words.js';

const textOf = (trail) => `${trail.name} ${trail.region} ${trail.about}`;

// Finds trails. Every word of the question must be the start of a word of the trail.
export function searchTrails(trails, question) {
  const asked = wordsOf(question);
  if (!asked.length) return [];
  return trails.filter((trail) => {
    const words = wordsOf(textOf(trail));
    return asked.every((word) => words.some((w) => w.startsWith(word)));
  });
}
