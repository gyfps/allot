// US equity market session in New York time. The tokens trade 24/7 on Solana; the shares they track do not.

export type Session = 'open' | 'pre' | 'after' | 'overnight' | 'weekend' | 'holiday';

// NYSE full-day holidays, 2026–2027.
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03',
  '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05',
  '2027-09-06', '2027-11-25', '2027-12-24',
]);

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
});

/** Wall-clock parts in America/New_York. */
export function nyParts(d: Date) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, wd: p.weekday as string, min: Number(p.hour) * 60 + Number(p.minute) };
}

export function session(d: Date = new Date()): Session {
  const { date, wd, min } = nyParts(d);
  if (wd === 'Sat' || wd === 'Sun') return 'weekend';
  if (HOLIDAYS.has(date)) return 'holiday';
  if (min >= 570 && min < 960) return 'open';        // 9:30–16:00
  if (min >= 240 && min < 570) return 'pre';         // 4:00–9:30
  if (min >= 960 && min < 1200) return 'after';      // 16:00–20:00
  return 'overnight';
}

/** Sessions where the shares themselves trade on a regular exchange. */
export const isRegular = (s: Session) => s === 'open';

export const SESSION_LABEL: Record<Session, string> = {
  open: 'US market open',
  pre: 'US pre-market',
  after: 'US after-hours',
  overnight: 'US market closed overnight',
  weekend: 'US market closed for the weekend',
  holiday: 'US market closed for a holiday',
};

/** The next regular-session open after `from`. */
export function nextOpen(from: Date = new Date()): Date {
  const start = Math.ceil(from.getTime() / 60_000) * 60_000;
  for (let i = 0; i < 60 * 24 * 10; i++) {
    const t = new Date(start + i * 60_000);
    if (session(t) === 'open') return t;
  }
  return from;
}
