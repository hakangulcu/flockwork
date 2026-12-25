// The words around a question of which the user takes both answers (go_both), the same in the engine and in the window.

// The label of an answer without the mark that a chat puts at the one it would take, also in Turkish.
export const answerName = (label: string): string => label.replace(/\s*\((?:recommended|önerilen)\)\s*$/i, '').trim() || label.trim();

// What nobody can do with one of two tasks while both are there.
export const KEEP_FIRST = 'Keep one of the two first.';

export interface Twin {
  question: string;
  here: string; // its answer
  there: string; // the one that the chat that asked builds
  folder: string;
  branch: string;
  first: string; // the folder of the chat that asked
}

// What the copy of the chat gets first. It has read all that the chat that asked had read, also the paths, so it must hear which
// folder is its own. The question may hold any text of the chat: it stands there as a quote.
export const toldTwin = (t: Twin): string => `The user was asked: "${t.question.trim()}"
His answer for you: "${answerName(t.here)}".

He wants to see two of the answers built before he chooses. So you are now a copy of the chat that asked: you build this answer, and the chat that asked builds "${answerName(t.there)}" at the same time.

Your folder is ${t.folder} now, on the branch ${t.branch}. It holds the same files as the first one, also those that were not committed yet; files that git ignores can be missing.
${t.first} is the folder of the other chat from now on. Do not write there, and run nothing that does. Paths that you know from before lie in it: use the same files in your own folder instead.

The question is answered, so do not ask it again. Go on with the work.`;
