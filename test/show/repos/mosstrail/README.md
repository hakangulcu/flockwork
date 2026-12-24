# Mosstrail

A hiking app. It finds a trail, shows the way on a map, and says how long it takes and whether it will rain.

    npm test                      runs all tests
    npm run bench                 measures the trail search
    npm run hike -- ridge-loop    walks a trail, slowly, and checks each point of it

There are no dependencies. Node 22.16 or newer is enough.

## Where things are

| Folder | What it does |
|---|---|
| `src/trails` | the trails, and the search for them |
| `src/route` | the points of a route, its length, its climb and its time |
| `src/tiles` | the pictures that the map is made of, and the cache for them |
| `src/weather` | the forecast by the hour, and the words for it |
| `src/share` | a route as text, to send to a friend |
| `data` | eight trails and the forecast of one day |
| `plans` | what we build next, a file for each task |
