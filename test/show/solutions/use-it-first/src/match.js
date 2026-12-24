import { daysLeft, has } from './shelf.js';

const canCook = (shelf, recipe) => Object.entries(recipe.needs).every(([what, amount]) => has(shelf, what, amount));
const soonest = (shelf, recipe) => Math.min(...Object.keys(recipe.needs).map((what) => daysLeft(shelf, what)));

// The recipes for which everything is at home. First comes what uses the thing that keeps the shortest, then the quickest.
export const cookable = (recipes, shelf) => recipes.filter((r) => canCook(shelf, r)).sort((a, b) => soonest(shelf, a) - soonest(shelf, b) || a.minutes - b.minutes);
