// A button can send a chat a message in the user's name that the app wrote: "Let the implementer resolve it", "Give to", "Tell", and
// what stands in front of his words when he sends a task back. Such a request is no wish for the task. Pure.
// The words themselves: askCoder in engine.ts, pull-words.ts, meanwhile-words.ts, comments.ts and unheardLines.ts of the window.
const REQUESTS = [
  /^I want to bring this task's work into \S+ Commit (?:what belongs to this task and is not committed yet|everything that belongs to it) on branch /,
  /^\S+ went on since this task started\. Merge it on branch /,
  /^A merge of \S+ is unfinished on branch /,
  /^\S+ has commits on the remote that are not here\. Fetch them and merge them on branch /,
  /^(?:Read the log of each failed check and mend what is wrong\. )?(?:Look at each comment and change what is right in it\. )?Commit it, and tell me what you changed and what you left as it is\. \[From GitHub: /,
  /^Another pull request changes files that you have changed too\. Look at whether your work fits together with it, and tell me\./,
  /^Since your branch began, .{1,200}? got new commits at files that you have changed too\. Look at whether your work still fits /,
];
const COMMENTS = /(?:^| )My comments on the change at commit [0-9a-f]{4,}\. .*$/;
// What an agent warned of, sent back with what to do about it. The quote can be cut where the line ends.
const WARNED = /^[^“”]{0,200}(?:“[^”]*”,? )?wrote: “(?:.*?” (?:Try it for real, and tell me what came out\.|Mend this, or tell me why it has to stay\.|My decision:)|[^”]*…$)/;

// What he wrote himself in an order, in one line as a trail has it. '': all of it is the app's.
export function hisOwn(order: string): string {
  let text = order.replace(/\s+/g, ' ').trim();
  if (REQUESTS.some((r) => r.test(text))) return '';
  text = text.replace(COMMENTS, '').trim();
  while (WARNED.test(text)) text = text.replace(WARNED, '').trim();
  return text;
}
