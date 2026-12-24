# Joglark

A running coach for people who start: three runs a week, a little more each time.

    npm test                 runs all tests
    npm run run -- easy      runs one training, slowly

There are no dependencies. Node 22.16 or newer is enough.

- `src/plan.js`: the trainings of a week
- `src/pace.js`: how fast a run was, and in which words we say it
- `src/rest.js`: when a runner needs a day off
- `src/race.js`: the plan for the day of a race
- `data`: the runs of one runner in May
