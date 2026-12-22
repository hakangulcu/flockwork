// Whether an editor opens a file of this name as a file. Others can name a whole project, with folders and hosts of its own
// (app.code-workspace, Package.swift, pom.xml): what is not known to be plain is only shown in Finder.
const PLAIN = new Set(
  'c cc cpp cs css dart ex go graphql h hpp html java js json jsx kt less lua m md mdx mjs cjs mm mts cts php pl proto py rb rs scala scss sh sql svelte svg swift ts tsx txt vue yaml yml'.split(' '),
);
const PROJECT = /^(package(@.*)?\.swift|cmakelists\.txt|compile_commands\.json|project\.json|workspace\.json)$/;

export function opensAsFile(file: string): boolean {
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase(); // a Mac's disk does not tell upper case from lower
  const dot = name.lastIndexOf('.');
  return dot > 0 && PLAIN.has(name.slice(dot + 1)) && !PROJECT.test(name);
}
