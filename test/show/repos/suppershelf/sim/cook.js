// node sim/cook.js <recipe>: cooks a recipe, slowly, one step a second and again until it is dark. Then it says how it went.
import { recipes } from '../data/recipes.js';
import { shelf } from '../data/shelf.js';
import { missingFor } from '../src/shopping.js';
import { second, untilDark } from './clock.js';

const [id = 'tomato-soup'] = process.argv.slice(2);
const recipe = recipes.find((r) => r.id === id);
if (!recipe) throw new Error(`There is no recipe ${id}`);
let done = 0;
await untilDark(() => done++);
for (const _ of recipe.steps) await second();
const missing = missingFor(recipe, shelf);
console.log(`${recipe.name}: ${recipe.minutes} minutes, ${recipe.steps.length} steps, ${done} done in all`);
console.log(missing.length ? `Not at home: ${missing.join(', ')}` : 'Everything for it is at home');
