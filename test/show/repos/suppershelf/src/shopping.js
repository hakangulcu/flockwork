import { has } from './shelf.js';

// What you have to buy before you can cook this.
export const missingFor = (recipe, shelf) =>
  Object.entries(recipe.needs)
    .filter(([what, amount]) => !has(shelf, what, amount))
    .map(([what]) => what);
