import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openLog, windowError } from './log.js';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'orch-log-'));

describe('the log file', () => {
  it('gets one line per event with the local time, is readable by the user only, and keeps one old file', () => {
    const dir = path.join(tmp(), 'logs');
    const printed: string[] = [];
    const write = openLog(dir, { maxBytes: 200, print: (l) => printed.push(l) });
    const file = path.join(dir, 'orchestrator.log');
    expect(existsSync(dir)).toBe(false);
    write('[engine] first\nand its second line');
    const line = readFileSync(file, 'utf8');
    expect(line).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} [+-]\d\d:\d\d \[engine\] first \| and its second line\n$/);
    expect(Math.abs(Date.parse(line.slice(0, 30).replace(' ', 'T').replace(' ', '')) - Date.now())).toBeLessThan(60_000);
    for (let i = 0; i < 20; i++) write(`[app] line ${i}`);
    expect(readdirSync(dir).sort()).toEqual(['orchestrator.1.log', 'orchestrator.log']);
    for (const f of readdirSync(dir)) {
      expect(statSync(path.join(dir, f)).size).toBeLessThanOrEqual(200);
      expect(statSync(path.join(dir, f)).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(file, 'utf8')).toContain('line 19');
    expect(printed).toHaveLength(21);
  });

  it('that cannot be written is said once, and the lines still go to the terminal', () => {
    const inTheWay = path.join(tmp(), 'logs');
    writeFileSync(inTheWay, '');
    const printed: string[] = [];
    const write = openLog(inTheWay, { print: (l) => printed.push(l) });
    write('one');
    write('two');
    expect(printed).toEqual(['one', expect.stringContaining('no log file from here on'), 'two']);
  });

  it.each([
    [`not a ready line: {"type":"ready","port":1,"token":"${'ab'.repeat(20)}`, 'ab'.repeat(10)],
    ['connect to ws://127.0.0.1:4000/?token=hush-hush failed', 'hush'],
    ['{"headers":{"Authorization":"Bearer abc.def-123"}}', 'abc.def'],
    ['ANTHROPIC_API_KEY=violet is set', 'violet'],
    ['bad key sk-ant-api03-AbCdEf_123', 'AbCdEf'],
    ['SyntaxError: Unexpected token \'O\', "Our plan f"... is not valid JSON', 'plan'],
  ])('holds no secret of %s', (line, secret) => {
    const printed: string[] = [];
    openLog(path.join(tmp(), 'logs'), { print: (l) => printed.push(l) })(line);
    expect(printed[0]).not.toContain(secret);
  });
});

it("keeps the text of the window's uncaught errors only where it is about the code", () => {
  expect(windowError("Uncaught TypeError: Cannot read properties of null (reading 'id')")).toBe("TypeError: Cannot read properties of null (reading 'id')");
  expect(windowError('Uncaught (in promise) Error: Our plan for spring')).toBe('Error, its text left out');
  expect(windowError('Uncaught Error: Minified React error #31; visit https://react.dev/errors/31?args[]=Our%20plan')).toBe('Minified React error #31');
  expect(windowError('Failed to load resource')).toBeNull();
});
