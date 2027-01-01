// A full afternoon of a developer, for the pictures of the README (?afar=lander&tasks): six tasks of one project on the map, three accounts,
// jobs of agents, a command that asks, what failed and what ended with a question; and two smaller projects. Every name and word is made up.
import type { FreeMap, Id, Message, TranscriptItem, Watched } from '../../shared/protocol';
import type { Who, Work } from './afar-day';
import type { JobSpec } from './jobs-day';

export const LANDER_PROJECTS: [Id, string][] = [['p-mech', 'Night mechanic'], ['p-talk', 'Live interpreter']];

// His tasks: the name of each, and which works are in it. The code guide is in none.
export const LANDER_PLAN: [name: string, works: string[]][] = [['Softer landings', ['fuel', 'engine']], ['Rough ground', ['boulder', 'dark']], ['Faults before launch', ['faults']], ['Flight page', ['page', 'log']], ['Upgrades', ['physics', 'types']], ['Talk to Earth', ['radio', 'replay']]];

// What its terminal shows (claude-screen.ts), as the talk of the same chat.
function fuelTalk(): [number, TranscriptItem][] {
  const call = (callId: string, name: string, input: unknown): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf: null });
  const was = ['  // the whole way down at one speed', '  const want = 20;', '  const now = lander.speed;', '  if (now > want) {', '    engines.push(0.8);', '  } else {', '    engines.push(0.2);', '  }', '  return want;'];
  const is = ['  // fall first, and brake as late as the engines can', '  const height = lander.height - ground(lander.x);', '  const need = lander.speed ** 2 / (2 * BRAKE);', '  const spare = lander.speed * REACT;', '  if (height > need + spare) {', '    engines.off();', '    return null;', '  }', '  // the last metres at 1 m/s', '  const want = height < 20 ? 1 : 0;', '  const push = need / Math.max(height, 1);', '  engines.push(Math.min(push, 1));', '  log(height, lander.speed, push);', '  return want;'];
  const change = { path: 'src/control/brake.js', created: false, hunks: [{ oldStart: 12, newStart: 12, lines: [' export function brake(lander) {', ...was.map((l) => `-${l}`), ...is.map((l) => `+${l}`), ' }'] }], truncated: false };
  return [
    [24, { type: 'user_text', text: 'Land with half the fuel: fall first, brake late.', from: 'fuel-lead' }],
    [17, call('fuel-edit', 'Edit', { file_path: 'src/control/brake.js' })],
    [17, { type: 'tool_result', callId: 'fuel-edit', ok: true, text: 'updated', diffs: [change] }],
    [16, { type: 'assistant_text', text: 'It falls with the engines off now, and brakes as late as they can.' }],
    [9, call('fuel-bench', 'Bash', { command: 'npm run bench' })],
    [8, { type: 'tool_result', callId: 'fuel-bench', ok: true, text: 'before   117 kg\nnow       51 kg   lands at 1.0 m/s' }],
    [7, { type: 'assistant_text', text: '51 kg for a landing and not 117. It touches down at 1.0 m/s.' }],
    [2, { type: 'user_text', text: 'Too fast in Newton: it is 6 km deep.', from: 'fuel-fuel-reviewer' }],
    [1, { type: 'assistant_text', text: 'It brakes earlier after a long fall now. Six agents try it again, one of them in Newton.' }],
    ...['Land in Tycho', 'Land in Newton', 'Land in Plato', 'Land with 5 % fuel', 'Land with a late start', 'Compare 40 landings'].map((name): [number, TranscriptItem] => [1, call(`fuel-fuel-implementer-${name}`, 'Agent', { description: name, prompt: `${name}.` })]),
  ];
}

// Where he put them on the map, by the name of each (t0 is the first one): the code guide, whom three tasks ask, in the middle.
export const LANDER_FREE: FreeMap = {
  said: true,
  names: { t0: { x: 34, y: 30 }, t2: { x: 34, y: 96 }, t4: { x: 34, y: 146 }, t1: { x: 196, y: 18 }, other: { x: 238, y: 74 }, t3: { x: 196, y: 105 }, t5: { x: 196, y: 156 } },
  order: { t0: ['engine', 'fuel'], t1: ['dark', 'boulder'], t3: ['chat:log-which-logs-can-go?', 'page'], t5: ['radio', 'chat:replay-replay-old-landings'] },
};

const READY = { step: 'ready' as const, commits: 3 };
const JOBS: JobSpec[] = [
  { branch: 'lost-radio', state: 'working', at: 38, went: [38, 30], agents: [['Lost radio on the way down', 'working', 'Editing radio.js', 1], ['Find who waits for the radio', 'done', 'Three places wait for it without an end.', 31], ['Cut it at 80 metres', 'working', 'Running npm test -- radio', 1]] },
  { branch: 'clock-drift', state: 'pull_open', at: 9, went: [40, 33, 10, 9], pull: 231, agents: [['Clock runs 2 ms late', 'done', 'The clock is set again at each step. 400 landings end in the same millisecond.', 9]] },
  { branch: 'tank-gauge', state: 'working', at: 36, went: [36, 21], agents: [['Fuel gauge jumps', 'working', 'Reading gauge.js', 1], ['Play 40 old landings', 'working', 'Playing landing 31 of 40', 1]] },
  { branch: 'heat-shield', state: 'failed', at: 14, went: [35, 24], agents: [['Heat shield opens late', 'failed', 'The simulator did not start.', 14]] },
  { branch: 'landing-lights', state: 'merged', at: 6, went: [39, 32, 12, 11, 6], pull: 229, agents: [['Lights go off too soon', 'done', 'They stay on until it stands still.', 6]] },
];

export function landerOf(ago: (min: number) => string): Work[] {
  const on = (text: string): Who['x'] => ({ state: 'working', step: { text, since: ago(1) } });
  const works = (id: string, name: string | null, who: Who[], more: Partial<Work> = {}): Work => ({ id, name, who, ...more });
  const wrong = (id: Id, kind: Watched['kind'], what: string, min: number, x: Partial<Watched>): Watched => ({ id, kind, what, since: ago(min), seq: 1, ...x });
  const allow: TranscriptItem = {
    ...{ type: 'permission_request', requestId: 'l1', tool: 'Bash', input: { command: 'node sim/land.js --all-craters --drop-boulder 30' } },
    about: { place: 'Moon lander · Dodge a boulder', folder: '/Users/demo/code/moon-lander', branch: 'task/dodge-a-boulder', why: { text: 'I want to land in all 40 craters, each time with a boulder.', from: 'text' }, order: null, waits: [], facts: [], tellsAll: false },
  };
  const ask: TranscriptItem = {
    ...{ type: 'question', requestId: 'l2' },
    questions: [{ question: 'Two people speak at once. Whose words come first?', header: 'Order', multiSelect: false, options: [{ label: 'Who began first', description: 'The other one follows right after' }, { label: 'Both, in two columns', description: 'Needs a wider window' }] }],
  };
  return [
    works('fuel', 'Half the fuel', [
      { n: 'Lead', a: 'acc-work', order: [96, 'The lander brakes all the way down. Land with half the fuel.'], says: [[31, 'It falls first and brakes late now. The reviewer looks at the deep craters.']], x: on('Reading bench.json') },
      { n: 'Fuel implementer', a: 'acc-personal', by: 'Lead', coder: true, talk: fuelTalk(), x: { ...on('Waiting for six agents'), runs: 'screen' }, agents: ['Land in Tycho', ['Land in Newton', ['Start at 9 km', 'Start at 12 km', 'Start with a tilt']], 'Land in Plato', 'Land with 5 % fuel', 'Land with a late start', ['Compare 40 landings', ['Read the old ones', 'Count the fuel', 'Draw both curves']]], done: ['Read the old brake'] },
      { n: 'Fuel reviewer', a: 'acc-gemini', by: 'Lead', says: [[2, 'In Newton it comes down too fast. I try three more deep craters.']], x: on('Reading brake.js'), agents: [['Try the deepest crater', ['Brake at 900 m', 'Brake at 700 m']], 'Check the units', 'Read the moon numbers'] },
      { n: 'Bench runner', a: 'acc-work', by: 'Lead', says: [[6, 'The bench lands 40 times and writes down each one.']], x: on('Running bench 31 of 40'), agents: ['Land 10 times at night', 'Land 10 times on a slope', 'Land 10 times with dust', 'Land 10 times by hand'] },
    ]),
    works('engine', 'One engine out', [
      { n: 'Lead', a: 'acc-work', order: [140, 'When an engine dies on the way down, it must still land.'], says: [[18, 'It lands on three engines, also on a slope of 12 degrees. 38 tests pass.']] },
      { n: 'Engine implementer', a: 'acc-personal', by: 'Lead', coder: true, tested: true, says: [[22, 'The engine across from the dead one goes off too, so it stays level.']] },
    ], { merge: READY }),
    works('boulder', 'Dodge a boulder', [
      { n: 'Lead', a: 'acc-personal', order: [52, 'A boulder can show at the last second. Step aside and land beside it.'], says: [[17, 'The step aside works at 30 metres. All craters come next.']], x: { state: 'waiting_for_chat' } },
      { n: 'Boulder implementer', a: 'acc-personal', by: 'Lead', coder: true, says: [[4, 'It steps aside up to 40 metres and lands on the first free spot.']], x: { state: 'needs_permission' }, items: [allow] },
      { n: 'Boulder reviewer', a: 'acc-gemini', by: 'Lead', says: [[3, 'I read how it steps aside, and try two boulders at once.']], x: on('Asking Code guide'), agents: ['Put two boulders side by side', 'Put one in the shade', 'Land between two'] },
    ]),
    works('dark', 'Land in the dark', [
      { n: 'Lead', a: 'acc-gemini', order: [64, 'Find out how it can land without light. No code yet.'], says: [[9, 'The camera sees nothing, but the radar still measures the ground below 500 metres.']], x: on('Comparing two radars') },
      { n: 'Dark scout', a: 'acc-work', by: 'Lead', coder: true, says: [[8, 'Two beams, six metres apart, are enough to see a slope.']], x: on('Reading radar.js'), agents: ['Blind the camera', ['Measure a slope by radar', ['One beam', 'Two beams', 'Four beams']], 'Read the crater maps'] },
      { n: 'Dark skeptic', a: 'acc-personal', by: 'Lead', says: [[6, 'I look for what goes wrong when the radar fails too.']], x: on('Reading radar.test.js'), agents: ['Switch the radar off', 'Put dust on the radar', 'Land on the night side'] },
    ]),
    works('faults', null, [{ n: 'Five faults before launch', a: 'acc-work', order: [42, 'Fix the five faults on the list. Each one on a branch of its own.'], jobs: JOBS, says: [[41, 'Each fault has an agent and a branch of its own.'], [5, 'Two are through. The simulator did not start for the heat shield; I look why.']], x: { ...on('Reading the log of the simulator'), watched: [wrong('w1', 'again', 'npm run sim -- --headless', 14, { times: 5 })] } }]),
    works('page', 'Watch it land', [
      { n: 'Lead', a: 'acc-personal', order: [77, 'Draw every landing in the browser, with height, speed and fuel.'], says: [[7, 'The page draws the way down. The numbers beside it come next.']], x: on('Editing scene.js') },
      { n: 'Page implementer', a: 'acc-gemini', by: 'Lead', coder: true, says: [[3, 'Height and speed stand on the page now.']], x: on('Editing numbers.js'), agents: ['Take pictures of all sizes', 'Try it on a slow Mac', ['Draw the numbers', ['Height', 'Speed', 'Fuel']]] },
      { n: 'Page tester', a: 'acc-work', by: 'Lead', says: [[4, 'I watch ten landings beside the numbers of the bench.']], x: on('Watching landing 6 of 10'), agents: ['Watch it in Tycho', 'Watch it in Newton', 'Watch it at night', 'Watch it twice as fast'] },
    ]),
    works('log', null, [{ n: 'Which logs can go?', a: 'acc-gemini', order: [88, 'Which logs of old landings does nobody read?'], says: [[26, 'Nobody has read those from before version 2: 4 GB. Shall I delete them?']], x: { found: 'terminal' } }]),
    works('physics', 'Physics library 5', [
      { n: 'Lead', a: 'acc-personal', order: [58, 'Move us to version 5 of the physics library.'], says: [[25, 'The implementer changes every landing that counts fuel in litres.']], x: { state: 'waiting_for_chat' } },
      { n: 'Physics implementer', a: 'acc-work', by: 'Lead', coder: true, says: [[24, 'Version 5 counts fuel in kilograms. 31 of 38 tests pass again.']], x: { state: 'crashed', lastTurnAt: ago(21) }, failed: 'The CLI stopped unexpectedly (exit code 1).' },
    ]),
    works('types', null, [{ n: 'Types for the controller', a: 'acc-personal', order: [120, 'Give the controller types, one file after the other.'], says: [[33, 'All 14 files have types. The check runs in 3 seconds.']], x: { found: 'claude_app' }, done: ['Type the sensors', 'Type the engines', 'Type the crater maps'] }]),
    works('radio', 'Call out the height', [
      { n: 'Lead', a: 'acc-work', order: [49, 'Say height and speed aloud over the last hundred metres.'], says: [[8, 'It says both every ten metres. The reviewer listens now.']], x: on('Reading report.js') },
      { n: 'Radio implementer', a: 'acc-personal', by: 'Lead', coder: true, says: [[3, 'It says each number half a second before it is true.']], x: on('Editing report.js'), agents: ['Say it in a noisy room', 'Say it twice as fast', ['Lose the radio', ['For one second', 'For ten seconds']], 'Time each word'] },
      { n: 'Radio reviewer', a: 'acc-gemini', by: 'Lead', says: [[1, 'When the radio is gone it says nothing at all.']], x: on('Listening to landing 4'), agents: ['Listen to 20 landings', 'Compare with the log', 'Read the old calls'] },
    ]),
    works('replay', null, [{ n: 'Replay old landings', a: 'acc-gemini', order: [37, 'Play all landings of last month again, and say what changed.'], says: [[5, '212 of 340 are through. Nine land softer than before.']], x: { ...on('Playing landing 213'), found: 'terminal' }, agents: ['Week 1', 'Week 2', 'Week 3', 'Week 4'] }]),
    works('guide', null, [{ n: 'Code guide', a: 'acc-work', order: [170, 'Read all of the code, and answer the other chats.'], says: [[2, 'Only thrust.js sets how hard the engines push.']], x: on('Reading craters.js') }]),
    // The two other projects.
    works('tokens', 'Half the token cost', [
      { n: 'Lead', a: 'acc-work', order: [70, 'Send each file only once, not with every question.'], says: [[6, 'From 631 tokens down to 307 for a usual question.']], x: on('Running npm run count') },
      { n: 'Implementer', a: 'acc-personal', by: 'Lead', coder: true, says: [[5, 'A file that changed is sent again.']], x: on('Editing send.js'), agents: ['Change a file in between', 'Ask 40 questions', 'Count the tokens'] },
    ], { project: 'p-mech' }),
    works('shot', 'Bug from a screenshot', [{ n: 'Implementer', a: 'acc-personal', order: [150, 'Find the line of code from a picture of the error.'], coder: true, tested: true, says: [[44, 'It finds the line for 19 of 20 pictures. The tests pass.']] }], { project: 'p-mech', merge: READY }),
    works('delay', 'Answer in 300 ms', [{ n: 'Implementer', a: 'acc-work', order: [61, 'The translation comes a second late. Get it under 300 ms.'], coder: true, says: [[4, 'Smaller pieces of speech bring it to 265 ms.']], x: on('Running npm run delay'), agents: ['Try a slow line', 'Try fast speakers'] }], { project: 'p-talk' }),
    works('two', null, [{ n: 'Two people at once', a: 'acc-gemini', order: [35, 'What happens when both people speak at the same time?'], says: [[7, 'Today the second one is lost.']], x: { state: 'asked_you' }, items: [ask] }], { project: 'p-talk' }),
  ];
}

// What they say to each other: a question and its answer, a fault, what another task needs to know. Three of them ask the code guide.
export function landerSays(ago: (min: number) => string): Message[] {
  const tell = (id: string, from: Id, to: Id, min: number, text: string): Message => ({ id, from, to, kind: 'tell', text, replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  const ask = (id: string, from: Id, to: Id, min: number, text: string, answer: string): Message[] => [{ ...tell(id, from, to, min, text), kind: 'ask', status: 'answered' }, { ...tell(`${id}a`, to, from, min - 1, answer), kind: 'answer', replyTo: id }];
  return [
    tell('l1', 'fuel-fuel-implementer', 'fuel-fuel-reviewer', 25, 'It brakes late now. Is it right in every crater?'),
    tell('l2', 'fuel-fuel-reviewer', 'fuel-fuel-implementer', 2, 'Too fast in Newton: it is 6 km deep.'),
    tell('l3', 'page-page-tester', 'page-page-implementer', 3, 'The speed jumps at 80 metres.'),
    tell('l4', 'dark-dark-scout', 'dark-lead', 1, 'Two beams are enough to see a slope.'),
    tell('l5', 'radio-radio-reviewer', 'radio-radio-implementer', 1, 'No radio, and it says nothing.'),
    { ...tell('l6', 'boulder-boulder-reviewer', 'guide-code-guide', 1, 'Where do the craters come from?'), kind: 'ask' },
    ...ask('l7', 'page-page-implementer', 'guide-code-guide', 5, 'Where does the speed come from?', 'From brake.js, at each step.'),
    ...ask('l9', 'radio-radio-implementer', 'page-page-tester', 4, 'When shall it say zero?', 'When all four legs touch.'),
    ...ask('l10', 'faults-five-faults-before-launch', 'physics-lead', 4, 'Does the simulator run with version 5?', 'Not yet: the clock is new.'),
    ...ask('l8', 'fuel-bench-runner', 'guide-code-guide', 3, 'Who sets how hard the engines push?', 'Only thrust.js does.'),
  ];
}
