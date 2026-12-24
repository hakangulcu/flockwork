// Measures the trail search with 50,000 trails, as the app has them when a hiker loads all countries.
import { performance } from 'node:perf_hooks';
import { searchTrails } from '../src/trails/search.js';
import { allTrails } from '../src/trails/trails.js';

const TRAILS = 50_000;
const many = Array.from({ length: TRAILS }, (_, i) => {
  const trail = allTrails()[i % allTrails().length];
  return { ...trail, id: `${trail.id}-${i}`, name: `${trail.name} ${i}` };
});
const questions = ['ridge', 'lake north', 'café', 'old mill river', 'steep view', 'high moor hut', 'chapel farms', 'loop 4000', 'quarry ferns', 'valley wind'];

searchTrails(many, 'warm up'); // the first search is not counted
const start = performance.now();
for (const question of questions) searchTrails(many, question);
const each = (performance.now() - start) / questions.length;
console.log(`${questions.length} searches in ${TRAILS.toLocaleString('en-GB')} trails: ${each.toFixed(1)} ms each`);
