// The engine and the shell still call the Settings page by its old name.
export const asSettings = (text: string): string => text.replace(/\b(in|its|open|Open) Setup\b/g, '$1 Settings');
