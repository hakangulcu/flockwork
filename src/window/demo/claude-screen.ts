// What Claude Code 2.1.358 draws in a terminal, drawn by hand with invented words, for a chat of the README's day (lander-day.ts). No CLI runs.
const E = '\x1b[';
const rgb = (r: number, g: number, b: number) => (t: string) => `${E}38;2;${r};${g};${b}m${t}${E}39m`;
const [claude, grey, dark, green, amber, code] = [rgb(215, 119, 87), rgb(153, 153, 153), rgb(110, 110, 110), rgb(78, 186, 101), rgb(255, 193, 7), rgb(177, 185, 249)];
const bold = (t: string) => `${E}1m${t}${E}22m`;
const lengthOf = (t: string) => t.replace(/\x1b\[[0-9;]*m/g, '').length;

// Words with `code`, wrapped: the first line behind `lead`, the others behind as many spaces.
function wrap(text: string, cols: number, lead: string): string[] {
  const pad = ' '.repeat(lengthOf(lead));
  const lines: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line && `${line} ${w}`.replaceAll('`', '').length > cols - pad.length - 1) (lines.push(line), (line = w));
    else line = line ? `${line} ${w}` : w;
  }
  return [...lines, line].map((l, i) => (i ? pad : lead) + l.replace(/`([^`]*)`/g, (_, c) => code(c)));
}

export function fuelScreen(cols: number, rows: number): string {
  const he = (t: string) => wrap(t, cols, '⏺ ');
  const asked = (t: string) => wrap(t, cols, '❯ ').map((l) => `${E}48;2;55;55;55m${l}${' '.repeat(Math.max(0, cols - lengthOf(l)))}${E}49m`);
  const tool = (name: string, arg: string) => `${green('⏺')} ${bold(name)}(${arg})`;
  const agent = (last: boolean, name: string, does: string) => `   ${dark(last ? '└' : '├')} ${name} ${grey(`· ${does}`)}`;
  const top = [
    ` ${claude('▐▛███▜▌')}   ${bold('Claude Code')} ${grey('v2.1.358')}`,
    `${claude('▝▜█████▛▘')}  ${grey('Opus 5.5 with medium effort · Claude Max')}`,
    `  ${claude('▘▘ ▝▝')}    ${grey('~/code/worktrees/half-the-fuel')}`,
    '',
    ...asked('Land with half the fuel: fall first, brake late.'),
    '',
    tool('Update', 'src/control/brake.js'),
    `  ${grey('⎿')}  Added ${bold('14')} lines, removed ${bold('9')} lines`,
    '',
    tool('Bash', 'npm run bench'),
    `  ${grey('⎿')}  before   117 kg`,
    '     now       51 kg   lands at 1.0 m/s',
    '',
    ...he('Less than half. The reviewer found one fault: in `Newton`, 6 km deep, it came down too fast. It brakes earlier after a long fall now.'),
    '',
    `${claude('⏺')} ${bold('Running 6 agents…')} ${grey('(ctrl+o to expand)')}`,
    agent(false, 'Land in Tycho', '6 tool uses · 14.2k tokens'),
    agent(false, 'Land in Newton', '9 tool uses · 21.7k tokens'),
    agent(false, 'Land in Plato', '5 tool uses · 12.9k tokens'),
    agent(false, 'Land with 5 % fuel', '8 tool uses · 18.3k tokens'),
    agent(false, 'Land with a late start', '4 tool uses · 11.0k tokens'),
    agent(true, 'Compare 40 landings', '7 tool uses · 16.4k tokens'),
    '',
    `${claude('✻ Landing…')} ${grey('(2m 7s · ↓ 4.1k tokens)')}`,
  ];
  const line = grey('─'.repeat(cols));
  const foot = ['', line, '❯ ', line, `  ${amber('⏵⏵ auto mode on')} ${grey('(shift+tab to cycle)')}`];
  const all = [...top, ...Array.from({ length: Math.max(0, rows - top.length - foot.length) }, () => ''), ...foot].slice(-rows);
  return `${E}2J${E}H${all.join('\r\n')}${E}${all.length - 2};3H`;
}
