// A full afternoon of a developer, for the pictures of the README (?afar=lander&tasks): five tasks of one project on the map, three accounts,
// jobs of agents, a command that asks, what failed and what ended with a question; and two smaller projects. Every name and word is made up.
import type { Id, TranscriptItem, Watched } from '../../shared/protocol';
import type { Who, Work } from './afar-day';
import type { JobSpec } from './jobs-day';

export const LANDER_PROJECTS: [Id, string][] = [['p-mech', 'Night mechanic'], ['p-talk', 'Live interpreter']];

// His tasks: the name of each, and which works are in it. The code guide is in none.
export const LANDER_PLAN: [name: string, works: string[]][] = [['Softer landings', ['fuel', 'engine']], ['Rough ground', ['boulder', 'dark']], ['Faults before launch', ['faults']], ['Flight page', ['page', 'log']], ['Upgrades', ['physics', 'types']]];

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
      { n: 'Implementer', a: 'acc-personal', by: 'Lead', coder: true, says: [[5, 'From 117 kg down to 51 kg for a landing. Six agents try it in six craters.']], x: { ...on('Running npm run bench'), runs: 'screen' }, agents: ['Land in Tycho', 'Land in Newton', 'Land in Plato', 'Land with 5 % fuel', 'Land with a late start', 'Compare 40 landings'], done: ['Read the old brake'] },
      { n: 'Reviewer', a: 'acc-gemini', by: 'Lead', says: [[12, 'In Newton it came down too fast. That is fixed; I try three more deep craters.']], x: on('Reading brake.js'), agents: ['Try the deepest crater', 'Check the units'] },
    ]),
    works('engine', 'One engine out', [
      { n: 'Lead', a: 'acc-work', order: [140, 'When an engine dies on the way down, it must still land.'], says: [[18, 'It lands on three engines, also on a slope of 12 degrees. 38 tests pass.']] },
      { n: 'Implementer', a: 'acc-personal', by: 'Lead', coder: true, tested: true, says: [[22, 'The engine across from the dead one goes off too, so it stays level.']] },
    ], { merge: READY }),
    works('boulder', 'Dodge a boulder', [
      { n: 'Lead', a: 'acc-personal', order: [52, 'A boulder can show at the last second. Step aside and land beside it.'], says: [[17, 'The step aside works at 30 metres. All craters come next.']], x: { state: 'waiting_for_chat' } },
      { n: 'Implementer', a: 'acc-personal', by: 'Lead', coder: true, says: [[4, 'It steps aside up to 40 metres and lands on the first free spot.']], x: { state: 'needs_permission' }, items: [allow] },
    ]),
    works('dark', 'Land in the dark', [
      { n: 'Lead', a: 'acc-gemini', order: [64, 'Find out how it can land without light. No code yet.'], says: [[9, 'The camera sees nothing, but the radar still measures the ground below 500 metres.']], x: on('Comparing two radars') },
      { n: 'Scout', a: 'acc-work', by: 'Lead', coder: true, says: [[8, 'Two beams, six metres apart, are enough to see a slope.']], x: on('Reading radar.js'), agents: ['Blind the camera', 'Measure a slope by radar', 'Read the crater maps'] },
    ]),
    works('faults', null, [{ n: 'Five faults before launch', a: 'acc-work', order: [42, 'Fix the five faults on the list. Each one on a branch of its own.'], jobs: JOBS, says: [[41, 'Each fault has an agent and a branch of its own.'], [5, 'Two are through. The simulator did not start for the heat shield; I look why.']], x: { ...on('Reading the log of the simulator'), watched: [wrong('w1', 'again', 'npm run sim -- --headless', 14, { times: 5 })] } }]),
    works('page', 'Watch it land', [
      { n: 'Lead', a: 'acc-personal', order: [77, 'Draw every landing in the browser, with height, speed and fuel.'], says: [[7, 'The page draws the way down. The numbers beside it come next.']], x: on('Editing scene.js') },
      { n: 'Implementer', a: 'acc-gemini', by: 'Lead', coder: true, says: [[3, 'Height and speed stand on the page now.']], x: on('Editing numbers.js'), agents: ['Take pictures of all sizes', 'Try it on a slow Mac'] },
    ]),
    works('log', null, [{ n: 'Which logs can go?', a: 'acc-gemini', order: [88, 'Which logs of old landings does nobody read?'], says: [[26, 'Nobody has read those from before version 2: 4 GB. Shall I delete them?']], x: { found: 'terminal' } }]),
    works('physics', 'Physics library 5', [
      { n: 'Implementer', a: 'acc-work', order: [58, 'Move us to version 5 of the physics library.'], coder: true, says: [[24, 'Version 5 counts fuel in kilograms. 31 of 38 tests pass again.']], x: { state: 'crashed', lastTurnAt: ago(21) }, failed: 'The CLI stopped unexpectedly (exit code 1).' },
    ]),
    works('types', null, [{ n: 'Types for the controller', a: 'acc-personal', order: [120, 'Give the controller types, one file after the other.'], says: [[33, 'All 14 files have types. The check runs in 3 seconds.']], x: { found: 'claude_app' }, done: ['Type the sensors', 'Type the engines', 'Type the crater maps'] }]),
    works('guide', null, [{ n: 'Code guide', a: 'acc-work', order: [170, 'Read all of the code, and answer the other chats.'], says: [[13, 'The brake reads the crater list only at the start.']] }]),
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

export const landerSays: [id: string, from: Id, to: Id, min: number, text: string][] = [
  ['l1', 'fuel-implementer', 'fuel-reviewer', 25, 'It brakes late now. Is it right in every crater?'],
  ['l2', 'fuel-reviewer', 'fuel-implementer', 2, 'Too fast in Newton: it is 6 km deep.'],
  ['l4', 'dark-scout', 'dark-lead', 1, 'Two beams are enough to see a slope.'],
  ['l5', 'page-lead', 'guide-code-guide', 19, 'Where does the speed come from?'],
];
