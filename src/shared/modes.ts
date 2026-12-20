// The switches of a terminal ("\x1b[?1049h": the second screen, the mouse, the cursor) as they were last set.
const MODE = /\x1b\[\?([\d;]+)([hl])/g;

export class Modes {
  readonly set = new Map<string, 'h' | 'l'>();
  private tail = ''; // a switch may come in two pieces

  read(data: string): void {
    const seen = this.tail + data;
    for (const [, names, on] of seen.matchAll(MODE)) for (const name of names!.split(';')) this.set.set(name, on as 'h' | 'l');
    this.tail = /\x1b[^a-zA-Z]{0,30}$/.exec(seen.slice(-31))?.[0] ?? '';
  }

  on(name: string): boolean {
    return this.set.get(name) === 'h';
  }

  get secondScreen(): boolean {
    return ['1049', '1047', '47'].some((name) => this.on(name));
  }
}
