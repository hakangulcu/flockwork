import { has } from './shelf.js';

const canCook = (shelf, recipe) => Object.entries(recipe.needs).every(([what, amount]) => has(shelf, what, amount));

// The recipes for which everything is at home, the quickest first.
export const cookable = (recipes, shelf) => recipes.filter((r) => canCook(shelf, r)).sort((a, b) => a.minutes - b.minutes);
