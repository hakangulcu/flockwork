# Suppershelf

Says what you can cook with what is at home, and what you still have to buy.

    npm test                         runs all tests
    npm run cook -- tomato-soup      cooks a recipe, slowly, and checks each step of it

There are no dependencies. Node 22.16 or newer is enough.

- `src/shelf.js`: what is at home, how much of it, and how long it keeps
- `src/match.js`: the recipes that you can cook with it
- `src/shopping.js`: what is missing for a recipe
- `data`: six recipes and the shelf of one kitchen
- `plans`: what we build next
