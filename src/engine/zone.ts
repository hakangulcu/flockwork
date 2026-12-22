import fs from 'node:fs';

// The time zone that the Mac is in now, for times in words. Node keeps the one that it started in, and the app runs for days.
// Undefined: Node's own.
export function zoneNow(): string | undefined {
  if (process.env.TZ) return undefined;
  try {
    const zone = fs.readlinkSync('/etc/localtime').split('/zoneinfo/')[1];
    return zone && Intl.DateTimeFormat('en', { timeZone: zone }) ? zone : undefined;
  } catch {
    return undefined;
  }
}
