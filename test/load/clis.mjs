// The test's end of the `claude` and `agy` processes (cli.pl): each is a Cli here, and what it does is played in this process.
import { randomUUID } from 'node:crypto';
import net from 'node:net';

export class Cli {
  dead = new AbortController(); // aborted once the process is gone
  onInput = () => {};
  onEnd = () => {};
  early = [];
  runs = new Map();

  constructor(socket, [name, pid, ppid, tty, cwd, home, configDir, chat, ...args]) {
    Object.assign(this, { socket, name, pid: Number(pid), ppid: Number(ppid), tty: tty === '1', cwd, home, configDir, chat, args });
  }
  arg(name) {
    return this.args.includes(name) ? this.args[this.args.indexOf(name) + 1] : undefined;
  }
  frame(type, data) {
    if (this.socket.destroyed) return;
    const body = Buffer.from(data);
    const head = Buffer.alloc(5);
    head.write(type);
    head.writeUInt32BE(body.length, 1);
    this.socket.write(Buffer.concat([head, body]));
  }
  write(text) {
    this.frame('O', text);
  }
  exit(code = 0) {
    this.frame('X', String(code));
  }
  hold(file) {
    this.frame('L', file);
  }
  // Runs a command below this process, as a real CLI does.
  run(command) {
    const id = randomUUID();
    this.frame('S', `${id}\0${command}`);
    return new Promise((resolve) => this.runs.set(id, resolve));
  }
  got(type, data) {
    if (type === 'I') this.onInput(data);
    else if (type === 'E') this.onEnd();
    else if (type === 'D') {
      const [id, code, ...output] = data.toString().split('\0');
      this.runs.get(id)?.({ code: Number(code), output: output.join('\0') });
      this.runs.delete(id);
    }
  }
}

// Serves the processes. started: called with each new one.
export function serve(socketPath, started) {
  const live = new Set();
  const server = net.createServer((socket) => {
    let cli = null;
    let parts = [];
    let size = 0;
    socket.on('error', () => {});
    socket.on('data', (d) => {
      parts.push(d);
      size += d.length;
      let buf = parts.length > 1 ? Buffer.concat(parts, size) : d;
      while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(1)) {
        const end = 5 + buf.readUInt32BE(1);
        const [type, data] = [String.fromCharCode(buf[0]), buf.subarray(5, end)];
        buf = buf.subarray(end);
        if (type === 'H') {
          cli = new Cli(socket, data.toString().split('\0'));
          live.add(cli);
          started(cli);
        } else cli?.got(type, data);
      }
      parts = buf.length ? [buf] : [];
      size = buf.length;
    });
    socket.on('close', () => {
      if (!cli) return;
      live.delete(cli);
      cli.dead.abort(new Gone());
      for (const done of cli.runs.values()) done({ code: 1, output: '' });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve({ live, close: () => (server.close(), live.forEach((c) => c.socket.destroy())) }));
  });
}

// The process, or its turn, ended in the middle of what it did.
export class Gone extends Error {}

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => (clearTimeout(timer), reject(signal.reason));
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), resolve()), ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

// A call of the app's own tools, as a CLI makes it.
export async function callTool(server, name, args, signal) {
  let res;
  try {
    res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...server.headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args, _meta: { progressToken: randomUUID() } } }),
      signal,
    });
    const text = await res.text();
    const lines = res.headers.get('content-type')?.includes('event-stream') ? text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)) : [text];
    const answer = lines.filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.result || m.error);
    if (!answer?.result) return { text: `No answer: ${text.slice(0, 200)}`, isError: true };
    return { text: answer.result.content.map((c) => c.text).join('\n'), isError: !!answer.result.isError };
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    return { text: `The call failed: ${err.message}`, isError: true, cut: true }; // the engine is gone
  }
}
