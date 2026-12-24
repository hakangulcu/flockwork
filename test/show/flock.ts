// The second show: four small apps at work at the same time. The heart is Mosstrail, a hiking app with four tasks, each with a lead, an
// implementer and a reviewer, and each of these with its own subagents: more than fifty of them hold together for a while (Peak in show.ts).
// The names are invented: no app, company or product of these names was found on 24 December 2026.
import { fakesIn, ordersIn, plansIn, type Do, type Job, type Part, type Script } from './script.js';
import { type Facts, type PlannedChat, type Show, type Step } from './show.js';

const PROJECTS = { mosstrail: 'Mosstrail', suppershelf: 'Suppershelf', starporch: 'Starporch', joglark: 'Joglark' };
const TASKS = {
  'faster-trail-search': { repo: 'mosstrail', name: 'Faster trail search' },
  'offline-maps': { repo: 'mosstrail', name: 'Offline maps' },
  'share-a-route': { repo: 'mosstrail', name: 'Share a route' },
  'rain-on-the-route': { repo: 'mosstrail', name: 'Rain on the route' },
  'use-it-first': { repo: 'suppershelf', name: 'Use it before it spoils' },
  'planets-tonight': { repo: 'starporch', name: 'Planets of tonight' },
};
const HIKES = 'mosstrail';

const team = (task: string, name: string, [lead, writer, reviewer]: PlannedChat['slot'][], after: number): PlannedChat[] => [
  { name: `${name} lead`, slot: lead!, repo: HIKES, task, after },
  name === 'Rain' // its task only finds out: nobody writes code yet
    ? { name: `${name} scout`, slot: writer!, repo: HIKES, task, under: `${name} lead`, opened: true }
    : { name: `${name} implementer`, slot: writer!, repo: HIKES, task, coder: true, under: `${name} lead`, opened: true },
  { name: `${name} reviewer`, slot: reviewer!, repo: HIKES, task, under: `${name} lead`, opened: true },
];
const GUIDE = 'Code guide';
const NOTES = 'Note writer';
// The tasks of Mosstrail start one after the other, so that each stands at another point when all are at work.
const CHATS: PlannedChat[] = [
  { name: GUIDE, slot: 'claude1', repo: HIKES, card: { knows: 'All of the Mosstrail code: trails, routes, map tiles, weather and sharing.', sendMe: 'What you want to know, and for which change.' } },
  ...team('faster-trail-search', 'Search', ['claude1', 'claude2', 'gemini'], 0),
  ...team('offline-maps', 'Maps', ['claude2', 'claude1', 'claude2'], 2),
  ...team('share-a-route', 'Share', ['claude1', 'claude2', 'claude1'], 20),
  ...team('rain-on-the-route', 'Rain', ['gemini', 'claude1', 'claude2'], 24),
  { name: 'Recipe lead', slot: 'claude2', repo: 'suppershelf', task: 'use-it-first', after: 4 },
  { name: 'Recipe implementer', slot: 'claude1', repo: 'suppershelf', task: 'use-it-first', coder: true, under: 'Recipe lead', opened: true },
  { name: 'Test kitchen', slot: 'claude1', repo: 'suppershelf', after: 36 },
  { name: 'Sky lead', slot: 'claude1', repo: 'starporch', task: 'planets-tonight', after: 16 },
  { name: 'Sky implementer', slot: 'claude2', repo: 'starporch', task: 'planets-tonight', coder: true, under: 'Sky lead', opened: true },
  { name: NOTES, slot: 'local', repo: 'starporch', after: 6, card: { knows: 'Short texts from what you send it: release notes, commit messages, titles.', sendMe: 'All the facts it needs. It reads no files.' } },
  { name: 'Running coach', slot: 'claude2', repo: 'joglark', after: 28 },
  { name: 'Race day', slot: 'claude1', repo: 'joglark', after: 32 },
];

/* ---------- subagents ---------- */

// Goes there and back on a trail while it reads: sim/hike.js walks until the evening.
const TRAILS: Record<string, string> = { 'ridge-loop': 'the Ridge loop', 'old-mill': 'the Old mill path', 'heron-lake': 'around Heron lake', 'fox-hill': 'up Fox hill', 'quarry-steps': 'the Quarry steps', 'chapel-way': 'the Chapel way', 'cafe-cote': 'the Côte du café', 'long-traverse': 'the Long traverse' };
const hikes = (trail: string) => [
  { command: `node sim/hike.js ${trail}`, doing: `Walks ${TRAILS[trail]}` },
  { command: `node sim/hike.js ${trail} back`, doing: `Walks ${TRAILS[trail]} back` },
];
const hiker = (name: string, trail: string, reads: string[], tells: string, says: string): Job => ({ name, reads, walks: hikes(trail), tells, says });
const writer = (name: string, trail: string, file: string, says: string): Job => ({ name, reads: [], walks: hikes(trail), writes: file, tells: 'what this file is for', says });
const sim = (name: string, reads: string[], command: string, doing: string, tells: string, says: string): Job => ({ name, reads, walks: [{ command, doing }, { command, doing: `${doing} again` }], tells, says });
// agy may ask before it runs a command, so its subagents only read: many files, one after the other.
const reader = (name: string, reads: string[], tells: string, says: string): Job => ({ name, reads, tells, says });
const ALL = ['README.md', 'src/trails/words.js', 'src/trails/trails.js', 'data/trails.js', 'src/route/route.js', 'src/route/time.js', 'src/weather/forecast.js', 'data/forecast.js', 'src/share/text.js', 'src/tiles/tiles.js'];
const around = (...first: string[]) => [...first, ...ALL.filter((f) => !first.includes(f))].slice(0, 11);

const read = (name: string, reads: string[], tells: string, says: string): Job => ({ name, reads, tells, says });

/* ---------- who does what ---------- */

const opens = (name: string, purpose: string, summary: string): Do => ({ open: name, purpose, summary });
// A chat's subagents. One goes ahead: the app answers the first call of a chat with the names of other chats (Engine.nudge), and the
// chat makes that call again when the others are back. So one of five would come too late for the peak.
const crew = (about: string, says: string, agents: Job[]): Do[] => [{ agents: [read(about === 'README.md' ? 'Scan the README' : 'Study the plan', [about], 'what we want to reach', says)] }, { agents }];
const PLAN = { search: 'plans/faster-trail-search.md', maps: 'plans/offline-maps.md', share: 'plans/share-a-route.md', rain: 'plans/rain-on-the-route.md', sky: 'plans/planets-tonight.md' };
const AIM = {
  search: 'A search must read the words of each trail once only.',
  maps: 'A hiker must see the map of a kept route without a signal.',
  share: 'A friend must see the same route from a link alone.',
  rain: 'A hiker must know where on the way it will rain.',
  sky: 'The app must say in words where each planet stands.',
};
const PARTS: Record<string, Part> = {
  [GUIDE]: {
    chat: GUIDE,
    first: 'Get to know Mosstrail so well that the other chats can ask you instead of reading it again.',
    turns: 6,
    does: [
      {
        agents: [
          read('Scout the trail search', ['src/trails/trails.js', 'src/trails/search.js', 'src/trails/words.js'], 'what searchTrails does with a question', 'searchTrails reads the words of every trail again for each question.'),
          read('Map the route code', ['src/route/route.js', 'src/route/time.js', 'src/route/route.test.js'], 'what a route holds', 'A route has a name and points; length, climb and hours are worked out from the points.'),
          read('Scout the map tiles', ['src/tiles/tiles.js', 'src/tiles/cache.js', 'src/tiles/show.js'], 'what happens without a signal', 'pictureFor asks the cache, then the network; without a signal it gives null, a white square.'),
          read('Scout the weather code', ['src/weather/forecast.js', 'data/forecast.js'], 'what an hour without a value gives', 'rainAt gives null for an hour that the forecast does not know.'),
          read('Trace a shared route', ['src/share/text.js', 'src/share/text.test.js'], 'what a friend gets today', 'A friend gets one line of text, and cannot open the route.'),
        ],
      },
    ],
    reply: 'that you know the code now, and the two things in it that surprised you most',
    says: 'I know the code now. The search reads the words of every trail again for each question, and a tile without a signal is a white square.',
  },

  /* ---------- Faster trail search: ready to merge ---------- */

  'Search lead': {
    chat: 'Search lead',
    first: 'The search through 50,000 trails is slow. Make it answer at once.',
    about: 'You lead this and write no code.',
    turns: 7,
    does: [
      opens('Search implementer', 'Writes the code of the faster trail search.', 'Opens the implementer of the faster search'),
      opens('Search reviewer', 'Checks that the faster search finds the same trails.', 'Opens a reviewer on Gemini'),
      { ask: 'Search implementer', part: 'Search implementer, part 1', words: 'Make the trail search fast.', summary: 'Asks for a search that reads each trail once' },
      { tell: 'Search reviewer', part: 'Search reviewer', words: 'Check the faster trail search before we merge it.', summary: 'Asks for a last look before the merge' },
      { tell: 'Search implementer', part: 'Search implementer, part 2', words: 'Try the faster trail search with odd questions.', summary: 'Asks for a try with odd questions' },
      ...crew(PLAN.search, AIM.search, [
        hiker('Inspect the new search', 'ridge-loop', ['src/trails/search.js', 'src/trails/words.js', 'README.md'], 'what the new search keeps', 'The new search keeps the words of a list of trails and reads them once.'),
        hiker('Hunt for other callers', 'old-mill', ['bench/search.js', 'src/trails/search.test.js', 'package.json'], 'who calls searchTrails', 'Only the bench and the tests call searchTrails.'),
        hiker('Judge the README', 'chapel-way', ['README.md', 'package.json', 'src/trails/trails.js'], 'whether the README is still true', 'The README is still true after this change.'),
        hiker('Audit the search tests', 'fox-hill', ['src/trails/search.test.js', 'src/trails/index.test.js', 'src/trails/search.js'], 'what the tests check', 'The tests check short words, accents, an empty question and the single reading.'),
        hiker('Prepare the next release', 'heron-lake', ['package.json', 'README.md', 'data/trails.js'], 'which version comes next', 'The next version is 1.4.1, as nothing else changes for hikers.'),
      ]),
    ],
    reply: 'how much faster the search is by the numbers of "Search implementer", and that the branch is ready to merge',
    says: 'A search through 50,000 trails is about eight times faster and finds the same trails. The branch is ready to merge.',
  },
  'Search implementer, part 1': {
    chat: 'Search implementer',
    does: [
      { ask: GUIDE, words: 'Who calls searchTrails, and what must a faster one still do?', summary: 'Asks who uses the trail search' },
      { run: 'npm run bench' },
      { write: 'src/trails/search.js' },
      { write: 'src/trails/index.test.js' },
      { run: 'npm test' },
      { run: 'npm run bench' },
      { commit: 'Read the words of each trail once' },
    ],
    reply: 'the time of one search before and after, and that all tests pass',
    says: 'One search took 55 ms before and takes 7 ms now. All tests pass and the work is committed.',
  },
  'Search implementer, part 2': {
    chat: 'Search implementer',
    does: [
      ...crew(PLAN.search, AIM.search, [
        hiker('Probe words with accents', 'cafe-cote', ['src/trails/words.js', 'data/trails.js', 'src/trails/search.js'], 'whether "cafe" finds the Côte du café', '"cafe" finds the Côte du café, as before.'),
        hiker('Probe two regions at once', 'long-traverse', ['data/trails.js', 'src/trails/search.js', 'src/trails/search.test.js'], 'what "upper lower" finds', '"upper lower" finds nothing, as no trail lies in both.'),
        hiker('Search by number only', 'quarry-steps', ['src/trails/words.js', 'data/trails.js', 'src/trails/search.js'], 'which trail "312" finds', '"312" finds the Quarry steps by their number.'),
        hiker('Search with no words', 'old-mill', ['src/trails/search.js', 'src/trails/search.test.js', 'src/trails/words.js'], 'what an empty question gives', 'An empty question gives an empty list, and reads no trail.'),
        hiker('Swap the trail list', 'ridge-loop', ['src/trails/index.test.js', 'src/trails/search.js', 'src/trails/trails.js'], 'whether a new list is read anew', 'A new list of trails is read anew.'),
      ]),
    ],
    reply: 'whether the odd questions found what they should',
    says: 'Accents, numbers, two regions and an empty question all find what they should.',
  },
  'Search reviewer': {
    chat: 'Search reviewer',
    does: [
      {
        agents: [
          reader('Hunt for wrong results', around('src/trails/search.js', 'src/trails/words.js'), 'whether the search can find a wrong trail', 'Each word must begin a word of the trail, so no wrong trail comes up.'),
          reader('Hunt for lost trails', around('src/trails/search.test.js', 'src/trails/search.js'), 'whether the search can lose a trail', 'No trail is lost: the old tests still hold.'),
          reader('Weigh the memory use', around('src/trails/index.test.js', 'src/trails/search.js'), 'whether an old list stays in memory', 'A WeakMap holds the words, so an old list leaves the memory.'),
          reader('Read it as newcomer', around('README.md', 'src/trails/search.js'), 'whether a newcomer understands the new search', 'The comments say what is kept and why.'),
        ],
      },
    ],
    reply: 'whether you found a fault in the new search, and which',
    says: 'I found no fault: the new search finds the same trails and forgets old lists.',
  },

  /* ---------- Offline maps: under review ---------- */

  'Maps lead': {
    chat: 'Maps lead',
    first: 'Hikers lose the map when they lose the signal. Keep the map of a route on the phone.',
    about: 'You lead this and write no code.',
    turns: 9,
    does: [
      opens('Maps implementer', 'Writes the code of the offline maps.', 'Opens the implementer of the offline maps'),
      opens('Maps reviewer', 'Looks for faults in the offline maps.', 'Opens a reviewer of the offline maps'),
      { ask: 'Maps implementer', part: 'Maps implementer, part 1', words: 'Keep all map tiles of a route on the phone.', summary: 'Asks for maps that work without a signal' },
      { tell: 'Maps reviewer', part: 'Maps reviewer', words: 'Review the offline maps: what does a hiker see when a tile did not load?', summary: 'Asks what happens when a tile does not load' },
      { tell: 'Maps implementer', part: 'Maps implementer, part 2', words: 'Try the offline maps on five trails.', summary: 'Asks for a try on five trails' },
      ...crew(PLAN.maps, AIM.maps, [
        hiker('Count tiles per trail', 'long-traverse', ['src/tiles/tiles.js', 'data/trails.js', 'src/tiles/cache.js'], 'how many tiles the Long traverse needs', 'The Long traverse needs six tiles, so 500 are more than enough.'),
        hiker('Trace who shows tiles', 'heron-lake', ['src/tiles/show.js', 'src/tiles/tiles.test.js', 'src/tiles/keep.js'], 'which function shows a tile', 'Only pictureFor shows a tile.'),
        hiker('Scout the tile cache', 'fox-hill', ['src/tiles/cache.js', 'src/tiles/tiles.test.js', 'src/tiles/keep.js'], 'which tile leaves a full cache first', 'The tile that came first leaves a full cache first.'),
        hiker('Find the dead zones', 'quarry-steps', ['data/trails.js', 'README.md', 'src/tiles/show.js'], 'which trail says that it has no signal', 'The Long traverse has no signal after the second hut.'),
        hiker('Chart the next steps', 'chapel-way', ['README.md', 'src/tiles/keep.js', 'package.json'], 'what is missing in the README', 'The README does not name src/tiles/keep.js yet.'),
      ]),
    ],
    reply: 'what hikers can do now without a signal, and what the review has found if you know it already',
    says: 'Hikers can now keep the map of a route on the phone and see it without a signal. The review runs.',
  },
  'Maps implementer, part 1': {
    chat: 'Maps implementer',
    does: [
      { ask: GUIDE, words: 'Which code loads a map tile, and what does it do without a signal?', summary: 'Asks how a map tile is loaded today' },
      { write: 'src/tiles/keep.js' },
      { write: 'src/tiles/keep.test.js' },
      { run: 'npm test' },
      { commit: 'Keep the map of a route on the phone' },
    ],
    reply: 'what keepRoute does, and that all tests pass',
    says: 'keepRoute loads all tiles of a route before the hike and keeps them on the phone. All tests pass and the work is committed.',
  },
  'Maps implementer, part 2': {
    chat: 'Maps implementer',
    does: [
      ...crew(PLAN.maps, AIM.maps, [
        hiker('Hike Ridge loop offline', 'ridge-loop', ['src/tiles/keep.js', 'src/tiles/tiles.js', 'src/tiles/show.js'], 'how many map tiles the walk crossed', 'The Ridge loop crosses four tiles, and keepRoute keeps them all.'),
        hiker('Hike Long traverse offline', 'long-traverse', ['src/tiles/keep.js', 'data/trails.js', 'src/tiles/cache.js'], 'how many map tiles the walk crossed', 'The Long traverse crosses six tiles.'),
        hiker('Fill up the phone', 'heron-lake', ['src/tiles/cache.js', 'src/tiles/keep.js', 'src/tiles/tiles.js'], 'what happens when the cache is full', 'On a full phone the oldest tiles go first.'),
        hiker('Keep one route twice', 'old-mill', ['src/tiles/keep.js', 'src/tiles/show.js', 'src/tiles/keep.test.js'], 'whether a tile is loaded twice', 'A tile that is kept is not loaded again.'),
        hiker('Keep half a route', 'quarry-steps', ['src/route/route.js', 'src/tiles/keep.js', 'src/tiles/tiles.js'], 'whether a part of a route can be kept', 'A part of a route can be kept in the same way.'),
      ]),
    ],
    reply: 'what the five trails showed',
    says: 'All five trails show their map without a signal once they are kept.',
  },
  'Maps implementer, the fix': {
    chat: 'Maps implementer',
    does: [{ write: 'src/tiles/keep.js' }, { write: 'src/tiles/keep.test.js' }, { run: 'npm test' }, { commit: 'Ask again for a tile that did not load' }],
    reply: 'that a tile that did not load is asked for again, and that all tests pass',
    says: 'A tile that did not load is asked for again now. All tests pass and the fix is committed.',
  },
  'Maps reviewer': {
    chat: 'Maps reviewer',
    does: [
      ...crew(PLAN.maps, AIM.maps, [
        hiker('Hunt for white squares', 'ridge-loop', ['src/tiles/keep.js', 'src/tiles/show.js', 'src/tiles/cache.js'], 'what keepRoute keeps when pictureFor gives null', 'keepRoute keeps null for a tile that did not load, and it stays white for ever.'),
        hiker('Catch double downloads', 'chapel-way', ['src/tiles/show.js', 'src/tiles/keep.js', 'src/tiles/tiles.js'], 'whether a tile can load twice', 'Each tile of a route is named once, so none loads twice.'),
        hiker('Challenge the tile count', 'cafe-cote', ['src/tiles/keep.js', 'src/tiles/keep.test.js', 'src/tiles/tiles.js'], 'whether the number of kept tiles is right', 'It says that all tiles are kept, also when some did not load.'),
        hiker('Break a full phone', 'long-traverse', ['src/tiles/cache.js', 'src/tiles/keep.js', 'data/trails.js'], 'whether a route can push out its own tiles', 'No trail has more tiles than fit.'),
        hiker('Find the missing tests', 'old-mill', ['src/tiles/keep.test.js', 'src/tiles/tiles.test.js', 'src/tiles/keep.js'], 'which case has no test', 'No test keeps a route while the signal is gone.'),
      ]),
      { ask: 'Maps implementer', part: 'Maps implementer, the fix', words: 'A tile that did not load is kept as a white square for ever. Mend it.', summary: 'Found a fault: a missing tile stays white for ever' },
    ],
    reply: 'the fault that you found, and that it is mended',
    says: 'I found one fault: a tile that did not load stayed white for ever. "Maps implementer" has mended it, with a test.',
  },

  /* ---------- Share a route: code is written ---------- */

  'Share lead': {
    chat: 'Share lead',
    first: 'Let hikers send a route to a friend as a link.',
    about: 'You lead this and write no code.',
    turns: 7,
    does: [
      opens('Share implementer', 'Writes the code of the share link.', 'Opens the implementer of the share link'),
      opens('Share reviewer', 'Collects what could break a share link.', 'Opens a reviewer of the share link'),
      { tell: 'Share implementer', part: 'Share implementer', words: 'Build a link that holds the whole route.', summary: 'Asks for a link that holds the whole route' },
      { tell: 'Share reviewer', part: 'Share reviewer', words: 'Collect what could break a link to a route.', summary: 'Asks what could break such a link' },
      ...crew(PLAN.share, AIM.share, [
        hiker('See what friends get', 'old-mill', ['src/share/text.js', 'src/share/text.test.js', 'README.md'], 'what a friend gets today', 'A friend gets one line of text today, and cannot open the route.'),
        hiker('Measure the longest route', 'long-traverse', ['data/trails.js', 'src/route/route.js', 'src/share/text.js'], 'how many points the longest route has', 'The longest route has eight points, so a link stays short.'),
        hiker('Hunt for private data', 'chapel-way', ['src/route/route.js', 'src/share/text.js', 'data/trails.js'], 'whether a route says anything about its hiker', 'A route holds a name and points, and nothing about its hiker.'),
        hiker('Scout for existing links', 'fox-hill', ['README.md', 'package.json', 'src/share/text.js'], 'whether the app makes links already', 'The app makes no links yet.'),
        hiker('Compare the trail names', 'cafe-cote', ['data/trails.js', 'src/trails/words.js', 'src/share/text.js'], 'which name has accents', 'Only the Côte du café has accents in its name.'),
      ]),
    ],
    reply: 'what a friend will get with the link, and that it is being built',
    says: 'A friend will get a link that opens the whole route, with nothing about the sender in it. The implementer builds it now.',
  },
  'Share implementer': {
    chat: 'Share implementer',
    does: [
      { ask: GUIDE, words: 'What does a route hold that a friend needs to see the same way?', summary: 'Asks what a route is made of' },
      ...crew(PLAN.share, AIM.share, [
        writer('Build the link encoder', 'ridge-loop', 'src/share/encode.js', 'encode.js turns the points of a route into a short text.'),
        writer('Build the link decoder', 'heron-lake', 'src/share/decode.js', 'decode.js reads that text, and gives null when it is broken.'),
        writer('Build the share link', 'quarry-steps', 'src/share/link.js', 'link.js makes the link and opens it.'),
        writer('Write the link tests', 'fox-hill', 'src/share/link.test.js', 'link.test.js sends each trail as a link and opens it again.'),
        writer('Write the sharing guide', 'old-mill', 'docs/sharing.md', 'sharing.md tells hikers what the link holds.'),
      ]),
      { run: 'npm test' },
      { commit: 'Share a route as a link' },
    ],
    reply: 'what the link holds, and that all tests pass',
    says: 'The link holds the name and all points of a route. All tests pass and the work is committed.',
  },
  'Share reviewer': {
    chat: 'Share reviewer',
    does: [
      ...crew(PLAN.share, AIM.share, [
        hiker('Break it with accents', 'cafe-cote', ['data/trails.js', 'src/share/text.js', 'src/trails/words.js'], 'which names a link could break', 'Accents and spaces in a name need care in a link.'),
        hiker('Stretch the longest route', 'long-traverse', ['data/trails.js', 'src/route/route.js', 'src/tiles/tiles.js'], 'how long the longest route is', 'The Long traverse is the longest, with eight points.'),
        hiker('Cut a link short', 'chapel-way', ['src/share/text.js', 'src/share/text.test.js', 'src/route/route.js'], 'what a link that lost its end must do', 'A link that lost its end must open nothing.'),
        hiker('Probe heights below zero', 'heron-lake', ['src/route/route.js', 'data/trails.js', 'src/route/time.js'], 'whether a point can lie below the sea', 'Heights below zero are possible, so a link needs a minus.'),
        hiker('Challenge the rounding', 'quarry-steps', ['src/route/route.js', 'src/tiles/tiles.js', 'data/trails.js'], 'how exact a point must be', 'Three digits are enough: that is less than 120 metres.'),
      ]),
    ],
    reply: 'the two things that could break a link most easily',
    says: 'Two things break a link most easily: accents in the name, and an end that was lost on the way.',
  },

  /* ---------- Rain on the route: still reads ---------- */

  'Rain lead': {
    chat: 'Rain lead',
    first: 'Tell hikers where on their way it will rain. First find out how: nobody writes code yet.',
    about: 'You lead this. Run no command and change no file.',
    turns: 7,
    does: [
      opens('Rain scout', 'Finds out where the rain belongs in the code.', 'Opens a scout for the rain'),
      opens('Rain reviewer', 'Collects the cases that a rain warning must get right.', 'Opens a reviewer of the rain'),
      { tell: 'Rain scout', part: 'Rain scout', words: 'Find out where the rain on a route belongs in our code. Write nothing yet.', summary: 'Asks where the rain belongs in the code' },
      { tell: 'Rain reviewer', part: 'Rain reviewer', words: 'Collect the cases that a rain warning must get right.', summary: 'Asks which cases a warning must get right' },
      {
        agents: [
          reader('Scout the forecast', around('src/weather/forecast.js', 'data/forecast.js'), 'which hours the forecast knows', 'The forecast knows the hours from 6 to 18.'),
          reader('Trace the walking time', around('src/route/time.js', 'src/route/route.js'), 'how the app counts the hours of a walk', 'A walk takes its length and its climb into account, without breaks.'),
          reader('Find words for rain', around('src/weather/forecast.js', 'src/share/text.js'), 'which words the app has for rain', 'The app says dry, maybe rain, rain, or not known.'),
          reader('Find the longest day', around('data/trails.js', 'src/route/time.js'), 'which trail takes longest', 'The Long traverse takes longest, and has no shelter.'),
        ],
      },
    ],
    reply: 'the plan: how we find the rain for each part of a route',
    says: 'The plan: we work out the hour at each point of the route, and look up the rain for that hour. Nobody has written code yet.',
  },
  'Rain scout': {
    chat: 'Rain scout',
    does: [
      { ask: GUIDE, words: 'Does the app know at which hour a hiker is at which point of a route?', summary: 'Asks when a hiker is at which point' },
      ...crew(PLAN.rain, AIM.rain, [
        hiker('Trace the rain lookup', 'fox-hill', ['src/weather/forecast.js', 'sim/hike.js', 'src/weather/forecast.test.js'], 'who calls rainAt', 'Only the walk in sim calls rainAt today.'),
        hiker('Match hours to points', 'long-traverse', ['src/route/time.js', 'src/route/route.js', 'data/trails.js'], 'how the hour at a point can be worked out', 'hoursOf works for a part of a route, so it gives the hour at each point.'),
        hiker('Measure the walking pace', 'ridge-loop', ['src/route/time.js', 'src/route/route.test.js', 'src/route/route.js'], 'how fast a hiker walks in the app', 'A hiker walks 4.5 km an hour, and climbs 600 m in one.'),
        hiker('Find its best place', 'chapel-way', ['src/weather/forecast.js', 'README.md', 'src/route/route.js'], 'a good file name for this change', 'src/weather/way.js is free and says what it is.'),
        hiker('Audit the weather tests', 'old-mill', ['src/weather/forecast.test.js', 'data/forecast.js', 'src/weather/forecast.js'], 'what the weather tests check', 'The tests check a dry hour, a wet one and one that is not known.'),
      ]),
    ],
    reply: 'in which file the rain on a route belongs, and why',
    says: 'It belongs in a new file src/weather/way.js: hoursOf gives the hour at each point, and rainAt the rain for it.',
  },
  'Rain reviewer': {
    chat: 'Rain reviewer',
    does: [
      ...crew(PLAN.rain, AIM.rain, [
        hiker('Walk past midnight', 'long-traverse', ['src/weather/forecast.js', 'data/forecast.js', 'src/route/time.js'], 'what rainAt does with hour 25', 'Hour 25 becomes hour 1 of the same day, which is wrong for the next one.'),
        hiker('Probe the missing hours', 'heron-lake', ['data/forecast.js', 'src/weather/forecast.js', 'src/weather/forecast.test.js'], 'what an hour without a value must say', 'An hour without a value must say "not known", never "dry".'),
        hiker('Follow a slow walker', 'old-mill', ['src/route/time.js', 'src/route/route.js', 'README.md'], 'how breaks change the hour', 'The time has no breaks in it, so slow walkers arrive later in the rain.'),
        hiker('Climb the steepest trail', 'fox-hill', ['src/route/time.js', 'data/trails.js', 'src/route/route.js'], 'how long the climb up Fox hill takes', 'The climb up Fox hill takes half an hour alone.'),
        hiker('Try the shortest walk', 'cafe-cote', ['data/trails.js', 'src/route/time.js', 'src/weather/forecast.js'], 'whether a short walk needs more than one hour', 'A short walk needs one hour of the forecast only.'),
      ]),
    ],
    reply: 'the two cases that a rain warning gets wrong most easily',
    says: 'Two cases go wrong most easily: a walk past midnight, and an hour that the forecast does not know.',
  },

  /* ---------- the other apps ---------- */

  'Recipe lead': {
    chat: 'Recipe lead',
    first: 'Offer the recipes first that use what spoils soonest.',
    about: 'You lead this and write no code.',
    turns: 4,
    does: [
      opens('Recipe implementer', 'Writes the code of the new order of recipes.', 'Opens the implementer of the new order'),
      { ask: 'Recipe implementer', part: 'Recipe implementer', words: 'Sort the recipes by what spoils soonest.', summary: 'Asks for recipes that save food first' },
    ],
    reply: 'which recipe comes first now, and that the branch is ready to merge',
    says: 'The omelette with spinach comes first now, as the spinach keeps only one more day. The branch is ready to merge.',
  },
  'Recipe implementer': {
    chat: 'Recipe implementer',
    does: [{ write: 'src/match.js' }, { write: 'src/soonest.test.js' }, { run: 'npm test' }, { commit: 'Offer first what spoils soonest' }],
    reply: 'what comes first now, and that all tests pass',
    says: 'Recipes that use what spoils soonest come first, here the omelette with spinach. All tests pass and the work is committed.',
  },
  'Test kitchen': {
    chat: 'Test kitchen',
    first: 'Cook three of our recipes and say which one a beginner should start with.',
    does: [
      ...crew('README.md', 'Suppershelf says what you can cook with what is at home.', [
        sim('Cook the tomato soup', ['data/recipes.js', 'src/shopping.js'], 'node sim/cook.js tomato-soup', 'Cooks the tomato soup', 'how long the soup takes and what is missing', 'The soup takes 25 minutes, and all of it is at home.'),
        sim('Cook the lentil stew', ['data/recipes.js', 'data/shelf.js'], 'node sim/cook.js lentil-stew', 'Cooks the lentil stew', 'how long the stew takes and what is missing', 'The stew takes 40 minutes, and the lentils are missing.'),
        sim('Bake the spinach omelette', ['data/recipes.js', 'src/shelf.js'], 'node sim/cook.js spinach-omelette', 'Bakes the omelette', 'how long the omelette takes and what is missing', 'The omelette takes 12 minutes, and all of it is at home.'),
      ]),
    ],
    reply: 'which recipe a beginner should start with, and why',
    says: 'A beginner should start with the omelette: twelve minutes, three steps, and all of it is at home.',
  },
  'Sky lead': {
    chat: 'Sky lead',
    first: 'Show which planets stand in the sky tonight, and where to look.',
    about: 'You lead this and write no code.',
    turns: 5,
    does: [
      opens('Sky implementer', 'Writes the code of the planets.', 'Opens the implementer of the planets'),
      { tell: 'Sky implementer', part: 'Sky implementer', words: 'Say in words where each planet stands tonight.', summary: 'Asks for the planets of tonight in words' },
      ...crew(PLAN.sky, AIM.sky, [
        sim('Follow Venus', ['data/planets.js', 'src/look.js'], 'node sim/night.js venus', 'Follows Venus through the night', 'where Venus stood best', 'Venus stood best high in the south.'),
        sim('Follow Vega', ['data/stars.js', 'src/sky.js'], 'node sim/night.js vega', 'Follows Vega through the night', 'where Vega stood best', 'Vega stood best high in the south.'),
        sim('Follow Arcturus', ['data/stars.js', 'src/tonight.js'], 'node sim/night.js arcturus', 'Follows Arcturus through the night', 'where Arcturus stood best', 'Arcturus stood best halfway up in the south.'),
      ]),
      { ask: NOTES, words: 'Write a release note of two sentences for people who look at the sky from their porch. Facts: Starporch now names the planets that are up tonight. It says in words where to look for each one, such as "low in the west". When no planet is up, it says so.', summary: 'Asks for a release note about the planets' },
    ],
    reply: 'what Starporch says about the planets now, and that the branch is ready to merge',
    says: 'Starporch now says in words where each planet stands tonight, such as "Venus: low in the west". The branch is ready to merge.',
  },
  [NOTES]: {
    chat: NOTES,
    first: 'Write one sentence that says what Starporch is: a star map that says in plain words what stands in the sky above you tonight.',
    does: [],
    reply: 'the sentence, and nothing else',
    says: '',
  },
  'Sky implementer': {
    chat: 'Sky implementer',
    does: [
      { write: 'src/planets.js' },
      { write: 'src/planets.test.js' },
      { run: 'npm test' },
      { commit: 'Say where the planets stand tonight' },
      ...crew(PLAN.sky, AIM.sky, [
        sim('Follow Jupiter', ['data/planets.js', 'src/planets.js'], 'node sim/night.js jupiter', 'Follows Jupiter through the night', 'where Jupiter stood best', 'Jupiter stood best high in the south.'),
        sim('Follow Saturn', ['data/planets.js', 'src/look.js'], 'node sim/night.js saturn', 'Follows Saturn through the night', 'where Saturn stood best', 'Saturn stood best low in the west.'),
        sim('Find a planetless night', ['src/planets.test.js', 'src/planets.js'], 'node sim/night.js deneb', 'Watches Deneb instead', 'what the app says when no planet is up', 'When none is up, the app says "No planet is up now".'),
      ]),
    ],
    reply: 'what planetsTonight says, and that all tests pass',
    says: 'planetsTonight names each planet that is up and where to look. All tests pass and the work is committed.',
  },
  'Running coach': {
    chat: 'Running coach',
    first: 'Runners miss a run now and then. Find out what our plan should do about it.',
    does: [
      {
        question: {
          question: 'A runner misses the run on Thursday. What should the plan do?',
          header: 'Missed run',
          options: [
            { label: 'Move it to the next day', description: 'The week stays whole' },
            { label: 'Leave it out', description: 'Rest does no harm' },
            { label: 'Ask the runner', description: 'One more question in the app' },
          ],
        },
      },
      {
        agents: [
          read('Scout the weekly plan', ['src/plan.js', 'src/plan.test.js'], 'on which days a runner runs', 'A runner runs on Tuesday, Thursday and Saturday.'),
          read('Scout the rest days', ['src/rest.js', 'data/runs.js'], 'when a runner needs a day off', 'After a hard run a runner needs a day off, after two of them two days.'),
        ],
      },
    ],
    reply: 'what the plan should do after my answer, and which file has to change',
    says: 'A missed run moves to Friday, and then Saturday has to stay easy. src/plan.js is the file to change.',
  },
  'Race day': {
    chat: 'Race day',
    first: 'Our runner has a race of 10 km. Try three speeds and say how she should start.',
    does: [
      ...crew('README.md', 'Joglark plans three runs a week, a little more each time.', [
        sim('Pace the race slowly', ['src/race.js', 'src/pace.js'], 'node sim/run.js long', 'Runs at a slow pace', 'how the slow pace went', 'At 8:00 a kilometre she arrives fresh, but late.'),
        sim('Pace the race easily', ['src/pace.js', 'data/runs.js'], 'node sim/run.js easy', 'Runs at an easy pace', 'how the easy pace went', 'At 7:30 a kilometre she runs as in her training.'),
        sim('Pace the race quickly', ['data/runs.js', 'src/race.js'], 'node sim/run.js quick', 'Runs at a quick pace', 'how the quick pace went', 'At 6:12 a kilometre she runs faster than ever in May.'),
      ]),
    ],
    reply: 'at which pace she should start and end the race',
    says: 'She should start at an easy pace and end quickly: src/race.js already plans it so.',
  },
};

const PLAN_OF: Record<string, string> = { 'Maps implementer, part 1': 'offline-maps-first' }; // the solution of a part, where it is not that of its task
const SCRIPT: Script = {
  chats: CHATS,
  parts: PARTS,
  answers: [
    { question: 'Who calls searchTrails, and what must a faster one still do?', reads: ['src/trails/search.js', 'bench/search.js'], says: 'Only the bench and the tests call it. It must still find a trail by the start of its words, without accents and capitals.' },
    { question: 'Which code loads a map tile, and what does it do without a signal?', reads: ['src/tiles/show.js'], says: 'pictureFor in src/tiles/show.js: it asks the cache, then the network. Without a signal it gives null, and the map shows a white square.' },
    { question: 'What does a route hold that a friend needs to see the same way?', reads: ['src/route/route.js'], says: 'A name and its points, each with latitude, longitude and height. Length, climb and time are worked out from these.' },
    { question: 'Does the app know at which hour a hiker is at which point of a route?', reads: ['src/route/time.js'], says: 'Not yet, but hoursOf in src/route/time.js works for a part of a route too, so it can give the hour at each point.' },
  ],
  planOf: (part) => {
    const { chat, first } = PARTS[part]!;
    const { task } = CHATS.find((c) => c.name === chat)!;
    return first || !task ? null : { file: `plans/${task}.md`, solution: PLAN_OF[part] ?? task };
  },
};

/* ---------- what must happen ---------- */

const SCENES = {
  peak: 'More than fifty subagents work at the same time in Mosstrail',
  teams: 'The leads of four tasks open their implementer and their reviewer',
  guide: 'A shared chat reads the code once, and the others ask it',
  accounts: 'A chat of one Claude account asks a chat of the other',
  vendors: 'A Claude chat works with a Gemini chat, and a Gemini chat with a Claude chat',
  review: 'A review finds a fault, and the implementer mends it',
  question: 'A chat asks the user, and goes on with the answer',
  local: 'A chat on a local model writes for a lead',
  merge: 'The work of four tasks passes its tests and is merged',
} as const;
type SceneId = keyof typeof SCENES;
const MERGED = ['faster-trail-search', 'offline-maps', 'share-a-route', 'use-it-first'];
const LEADS = CHATS.filter((c) => c.repo === HIKES && !c.under && c.task).map((c) => c.name);

const planned = (name: string) => CHATS.find((c) => c.name === name)!;
const sceneOf = (a: PlannedChat, b?: PlannedChat): SceneId => {
  if (!b) return a.name === GUIDE ? 'guide' : a.slot === 'local' ? 'local' : a.repo === HIKES ? 'peak' : a.name === 'Running coach' ? 'question' : 'teams';
  if (b.name === GUIDE) return 'guide';
  if (b.slot === 'local') return 'local';
  if (a.name === 'Maps reviewer') return 'review';
  if ((a.slot === 'gemini') !== (b.slot === 'gemini')) return 'vendors';
  return a.slot === b.slot ? 'teams' : 'accounts';
};

// What a chat can leave out, from its orders: of each part in their order, each reminder in the words of that step. A part that
// another chat gives counts only once it was given.
const STEPS: Step[] = Object.entries(PARTS).flatMap(([part, { chat, does }]) => {
  const given = Object.entries(PARTS).flatMap(([, p]) => p.does.filter((d) => ('ask' in d || 'tell' in d) && d.part === part).map((d) => ({ by: p.chat, id: `${p.chat}: ${'summary' in d ? d.summary : ''}` })))[0];
  const where = SCRIPT.planOf(part) ? `as "${part}" in ${SCRIPT.planOf(part)!.file} says` : 'as my first message says';
  const order = PARTS[part]!;
  const gives = Object.keys(PARTS).filter((p) => PARTS[p]!.chat === chat && p !== part);
  return does.flatMap((d, i): Step[] => {
    const base = { chat, ...(given ? { needs: given.id } : {}) };
    if ('open' in d) return [{ ...base, id: `${chat}: opens ${d.open}`, scene: 'teams', what: `opens "${d.open}"`, reminder: `The chat "${d.open}" is not open yet. Do step ${i + 1} now, ${where}, and then the steps after it.`, happened: (f) => f.opened(d.open) }];
    if ('ask' in d || 'tell' in d) {
      const to = 'ask' in d ? d.ask : d.tell;
      const before = order.does.slice(0, i).filter((x) => ('ask' in x && x.ask === to) || ('tell' in x && x.tell === to)).length;
      const opened = does.some((x) => 'open' in x && x.open === to);
      return [{ ...base, ...(opened ? { needs: `${chat}: opens ${to}` } : {}), id: `${chat}: ${d.summary}`, scene: sceneOf(planned(chat), planned(to)), what: `writes to "${to}": ${d.summary}`, reminder: `You have not written to "${to}" yet as step ${i + 1} says. Do it now, ${where}, and then the steps after it.`, happened: (f) => f.asked(chat, to, before + 1) }];
    }
    const n = does.slice(0, i + 1).reduce((sum, x) => sum + ('agents' in x ? x.agents.length : 0), 0); // it has started so many after this step
    if ('agents' in d) return [{ ...base, id: `${part}: ${n} subagents`, scene: sceneOf(planned(chat)), what: d.agents.length === 1 ? 'starts one subagent' : `starts ${d.agents.length} subagents`, reminder: `You have not started all your subagents yet. Do step ${i + 1} now, ${where}${d.agents.length === 1 ? '' : `: start all ${d.agents.length} side by side in one step`}. Then do the steps after it.`, happened: (f) => f.agents(chat) >= n }];
    if ('commit' in d) {
      const { task } = planned(chat);
      const nth = gives.filter((p) => Object.keys(PARTS).indexOf(p) < Object.keys(PARTS).indexOf(part) && PARTS[p]!.does.some((x) => 'commit' in x)).length + 1;
      return [{ ...base, id: `${part}: commits`, scene: 'merge', what: 'commits its work', reminder: `Your work is not committed yet. Run npm test, and then step ${i + 1}, ${where}.`, happened: (f) => f.committed(task!) && f.commits(task!) >= nth }];
    }
    return 'question' in d ? [{ ...base, id: `${chat}: question`, scene: 'question', what: 'asks the user', reminder: 'You have not asked me yet. Ask me now with the AskUserQuestion tool, as my first message says, and then go on.', happened: (f) => f.question() !== 'none' }] : [];
  });
});

const PEAK = { repo: HIKES, agents: 50, seconds: 50, still: 45, latest: 210 };
const between = (from: (c: PlannedChat) => boolean, to: (c: PlannedChat) => boolean, f: Facts) => CHATS.filter(from).some((a) => CHATS.filter(to).some((b) => f.answered(a.name, b.name)));
const gemini = (c: PlannedChat) => c.slot === 'gemini';
const claude = (c: PlannedChat) => c.slot === 'claude1' || c.slot === 'claude2';
const NEEDS: Record<SceneId, (f: Facts) => string[]> = {
  peak: (f) => (f.most() >= PEAK.agents ? [] : [`${f.most()} worked at the same time at the most`]),
  teams: (f) => CHATS.filter((c) => c.repo === HIKES && c.opened && !f.opened(c.name)).map((c) => `"${c.under}" did not open "${c.name}"`),
  guide: (f) => [...(f.agents(GUIDE) >= 5 ? [] : [`"${GUIDE}" did not start its five subagents`]), ...(between((c) => !!c.coder, (c) => c.name === GUIDE, f) ? [] : ['no implementer got an answer from it'])],
  accounts: (f) => (between((c) => c.slot === 'claude1', (c) => c.slot === 'claude2', f) || between((c) => c.slot === 'claude2', (c) => c.slot === 'claude1' && c.name !== GUIDE, f) ? [] : ['no such question was answered']),
  vendors: (f) => [...(between(claude, gemini, f) ? [] : ['no Gemini chat answered a Claude chat']), ...(between(gemini, claude, f) ? [] : ['no Claude chat answered a Gemini chat'])],
  review: (f) => [...(f.answered('Maps reviewer', 'Maps implementer') ? [] : ['"Maps reviewer" got no answer from "Maps implementer"']), ...(f.commits('offline-maps') >= 2 ? [] : ['the fault was not mended'])],
  question: (f) => (f.question() === 'went on' ? [] : [f.question() === 'none' ? '"Running coach" asked the user nothing' : '"Running coach" did not go on after the answer']),
  local: (f) => (f.answered('Sky lead', NOTES) ? [] : [`"${NOTES}" answered no question of "Sky lead"`]),
  merge: (f) => MERGED.filter((t) => !f.merged(t)).map((t) => `"${TASKS[t as keyof typeof TASKS].name}" was not merged`),
};

export const FLOCK: Show = {
  projects: PROJECTS,
  tasks: TASKS,
  chats: CHATS,
  rules: `The files in the folder plans are written by the user. When a chat asks you to do the steps under a name there, read that file and do exactly those steps, one after the other. Do nothing that no step says, and look for nothing else.
Start the subagents of a step all side by side, in one message with that many calls. The app may answer the first call with the names of other chats: then make that call again.
When a subagent runs a command that takes a minute, that is right: wait for it.
Keep every reply under 40 words, in plain English. No tables, no headings, no lists.
When an answer comes after your last word, say in one short sentence what is new, and do nothing else.`,
  first: { chat: GUIDE, agents: 5 },
  question: { chat: 'Running coach', option: 'Move it to the next day', like: /move|next day/i },
  scenes: SCENES,
  sceneOf,
  steps: STEPS,
  lacks: (id, f) => NEEDS[id as SceneId](f),
  merged: MERGED,
  peak: PEAK,
  most: { turns: 160, points: 12 },
  // Measured in one run: docs/show-run.md.
  cost: 'Cost       about 45 turns and 90 subagents on the cheapest models. One run on 24 December took 8.8 and 6.9 million tokens of the\n           two Claude accounts and 2 million of Gemini, most of them read again from the cache; no weekly limit went up',
  time: { real: 'about 3 minutes after the trust questions, in the one run so far', fake: 'about 2 minutes' },
  ordersOf: (names) => ordersIn(SCRIPT, names),
  files: (names, repo) => plansIn(SCRIPT, names, TASKS, repo),
  fakes: (names, forgets) => fakesIn(SCRIPT, names, forgets ? 'Rain reviewer' : undefined),
  notes: ['Starporch is a star map for your porch: it says in plain words what stands in the sky above you tonight.', 'Starporch now tells you which planets are up tonight, and in plain words where to look for each one. When none is up, it says so.'],
};
export { LEADS, PARTS, SCRIPT };
