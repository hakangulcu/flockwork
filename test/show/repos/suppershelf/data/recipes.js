// Amounts are in grams, or in pieces where nobody weighs.
export const recipes = [
  { id: 'tomato-soup', name: 'Tomato soup', minutes: 25, needs: { tomatoes: 600, onions: 1, cream: 100 }, steps: ['Cut the onion', 'Fry it gently', 'Add the tomatoes', 'Let it cook', 'Add the cream'] },
  { id: 'pea-risotto', name: 'Risotto with peas', minutes: 35, needs: { rice: 300, peas: 200, onions: 1, cheese: 60 }, steps: ['Fry the onion', 'Add the rice', 'Stir', 'Add the peas', 'Add the cheese'] },
  { id: 'potato-pan', name: 'Potato pan', minutes: 30, needs: { potatoes: 800, onions: 2, eggs: 3 }, steps: ['Cook the potatoes', 'Slice them', 'Fry them', 'Add the eggs'] },
  { id: 'spinach-omelette', name: 'Omelette with spinach', minutes: 12, needs: { eggs: 4, spinach: 150, cheese: 40 }, steps: ['Beat the eggs', 'Warm the spinach', 'Bake it'] },
  { id: 'lentil-stew', name: 'Lentil stew', minutes: 40, needs: { lentils: 250, carrots: 3, onions: 1, potatoes: 300 }, steps: ['Cut the vegetables', 'Fry them', 'Add the lentils', 'Let it cook'] },
  { id: 'carrot-salad', name: 'Carrot salad', minutes: 10, needs: { carrots: 4, apples: 1 }, steps: ['Grate the carrots', 'Grate the apple', 'Mix'] },
];
