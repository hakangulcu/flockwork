// How the Mac writes times. Chromium knows the language of the Mac only, not the region that is set beside it nor the
// switch for 24 hours, so the window is told. English words, as all of the app: "en-BE-u-hc-h23".
export function timesOf(locale: string, force24: boolean, force12: boolean): string {
  try {
    const own = /\brg=([a-z]{2}|\d{3})/i.exec(locale)?.[1]; // "en-US@rg=bezzzz": another region than the language's
    const region = own?.toUpperCase() ?? new Intl.Locale(locale.split('@')[0]!.replaceAll('_', '-')).maximize().region!;
    const there = `${new Intl.Locale(`und-${region}`).maximize().language}-${region}`;
    const twelve = force24 ? false : force12 || new Intl.DateTimeFormat(there, { hour: 'numeric' }).resolvedOptions().hour12;
    return `en-${region}-u-hc-${twelve ? 'h12' : 'h23'}`;
  } catch {
    return 'en';
  }
}
