# Starporch

A star map for your porch: what stands in the sky tonight, and where to look for it.

    npm test                      runs all tests
    npm run night -- vega         follows a star through the night, slowly

There are no dependencies. Node 22.16 or newer is enough.

- `src/sky.js`: where a star stands at a place and an hour
- `src/look.js`: the same in words, such as "high in the south"
- `src/tonight.js`: the stars that are up, the brightest first
- `data`: the brightest stars, and the planets of May 2026
- `plans`: what we build next
