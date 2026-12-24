// What the implementer is told when the user tells it what others did meanwhile, in the words that the user reads before.
import type { Meanwhile, MeanwhileBase, MeanwhilePull } from './protocol.js';
import { othersName } from './others.js';

export const TELL_MAX = 10_000; // letters that the user can add

const count = (n: number, more: boolean | undefined, one: string): string => `${more ? 'at least ' : ''}${n} ${one}${n === 1 ? '' : 's'}`;

export interface TellParts {
  ask: string; // the user's own words to begin with; what he adds stands below them
  about: string; // what others wrote and did, which goes marked as text from outside
}

// Null when there is nothing by that key.
export function tellParts(m: Meanwhile, key: string): TellParts | null {
  const x: MeanwhilePull | MeanwhileBase | undefined | null = m.base?.key === key ? m.base : m.pulls.find((p) => p.key === key);
  if (!x) return null;
  const pull = 'number' in x ? x : null;
  const base = 'number' in x ? null : x;
  const left = x.fileCount - x.files.length;
  const files = [
    `Files that you have changed too (${count(x.fileCount, pull?.more, 'file')}):`,
    ...x.files.map((f) => `- ${othersName(f.path)}${f.conflict ? ' (conflicts)' : ''}${f.uncommitted ? ' (your changes in it are not committed yet)' : ''}`),
    ...(left > 0 ? [`- and ${left} more`] : []),
    x.conflict === 'yes' ? 'A merge with what you have committed would conflict.' : x.conflict === 'no' ? 'A merge with what you have committed would not conflict in them.' : 'It is not known whether a merge with your work would conflict.',
  ];
  if (pull) {
    return {
      ask: 'Another pull request changes files that you have changed too. Look at whether your work fits together with it, and tell me. Do not change that pull request.',
      about: [
        `${pull.draft ? 'Draft pull request' : 'Pull request'} ${pull.number} of ${othersName(pull.by)}: ${othersName(pull.title)}`,
        `https://github.com/${m.repo}/pull/${pull.number}`,
        `From ${othersName(pull.branch)}${pull.fork ? ' in a fork' : ''} into ${othersName(pull.into)}, last commit ${pull.commit}`,
        '',
        ...files,
      ].join('\n'),
    };
  }
  const more = base!.commitCount - base!.commits.length;
  return {
    ask: `Since your branch began, ${othersName(base!.branch)} got new commits at files that you have changed too. Look at whether your work still fits together with them, and tell me.`,
    about: [
      `New on ${othersName(base!.branch)} (${count(base!.commitCount, base!.more, 'commit')}):`,
      ...base!.commits.map((c) => `- ${c.id.slice(0, 10)} ${othersName(c.text)} (${othersName(c.by)}${c.pull === null ? '' : `, pull request ${c.pull}`})`),
      ...(more > 0 ? [`- and ${more} more`] : []),
      '',
      ...files,
    ].join('\n'),
  };
}
