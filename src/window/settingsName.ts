// What the app wrote while the Settings page was called Setup stays in the transcripts.
export const asSettings = (text: string): string => text.replace(/\b(in|its|open|Open) Setup\b/g, '$1 Settings');
