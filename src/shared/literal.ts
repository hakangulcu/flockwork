// A text as it really is, for a place where the user allows it or gives it on: what cannot be seen (a control sign, a space that is no
// plain one) or turns the reading direction is written out, so nothing hides or stands elsewhere than where it runs.
// With the class `literal`, which keeps its lines and spaces and the order of its signs.
const HIDDEN = /(?![ \n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export const literal = (text: string): string => text.replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);
