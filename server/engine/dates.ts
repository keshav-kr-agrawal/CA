/** Dates are 'YYYY-MM-DD' strings throughout. All arithmetic is in UTC so no timezone can shift a due date. */
export type Day = string;

const utc = (d: Day) => new Date(`${d}T00:00:00Z`);
const day = (d: Date): Day => d.toISOString().slice(0, 10);

/** Every client of a firm asks about the same few hundred dates, so each answer is worked out once and kept. */
function remember<A extends (string | number)[], R>(fn: (...a: A) => R): (...a: A) => R {
  const seen = new Map<string, R>();
  return (...a) => {
    const key = a.join('|');
    let r = seen.get(key);
    if (r === undefined) {
      if (seen.size > 20_000) seen.clear();
      seen.set(key, (r = fn(...a)));
    }
    return r;
  };
}

export const addDays = remember((d: Day, n: number): Day => {
  const x = utc(d);
  x.setUTCDate(x.getUTCDate() + n);
  return day(x);
});
export const weekday = remember((d: Day): number => utc(d).getUTCDay());
export const daysBetween = (a: Day, b: Day): number => Math.round((utc(b).getTime() - utc(a).getTime()) / 86400000);

/** The given day of the month `months` after the month containing `d`, clamped to that month's length. */
export const dayInMonth = remember((d: Day, months: number, dayOfMonth: number): Day => {
  const x = utc(d);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + months + 1, 0));
  last.setUTCDate(Math.min(dayOfMonth, last.getUTCDate()));
  return day(last);
});

export type Frequency = 'monthly' | 'quarterly' | 'half_yearly' | 'annual';
export interface Period {
  key: string; // 2026-06 | 2026-27-Q1 | 2026-27-H1 | 2026-27
  start: Day;
  end: Day;
}

/** Start year of the financial year (April to March) containing the date. */
export const fyStart = (d: Day): number => Number(d.slice(0, 4)) - (Number(d.slice(5, 7)) < 4 ? 1 : 0);
export const fyLabel = (startYear: number): string => `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;

const SPAN: Record<Frequency, number> = { monthly: 1, quarterly: 3, half_yearly: 6, annual: 12 };

/** Every period of this frequency that ends within [from, to], in order. */
export const periodsEnding = remember((freq: Frequency, from: Day, to: Day): readonly Period[] => {
  const span = SPAN[freq];
  const out: Period[] = [];
  for (let y = fyStart(from); y <= fyStart(to); y++) {
    for (let i = 0; i < 12 / span; i++) {
      const start = dayInMonth(`${y}-04-01`, i * span, 1);
      const end = dayInMonth(start, span - 1, 31);
      if (end < from || end > to) continue;
      const fy = fyLabel(y);
      const key = freq === 'monthly' ? start.slice(0, 7) : freq === 'annual' ? fy : `${fy}-${freq === 'quarterly' ? 'Q' : 'H'}${i + 1}`;
      out.push({ key, start, end });
    }
  }
  return out;
});

export interface WorkingCalendar {
  weekendDays: number[];
  holidays: Set<Day>;
}
export function shiftToWorkingDay(d: Day, dir: 1 | -1, cal: WorkingCalendar): Day {
  let x = d;
  for (let i = 0; i < 31 && (cal.weekendDays.includes(weekday(x)) || cal.holidays.has(x)); i++) x = addDays(x, dir);
  return x;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A period as people say it: 2026-12 is Dec 2026, 2026-27 is FY 2026-27, 2026-27-Q3 is Q3 FY 2026-27. */
export function periodName(key: string | null | undefined): string {
  const m = key?.match(/^(\d{4})-(\d{2})(?:-(\w\d))?$/);
  if (!m) return key ?? '';
  if (m[3]) return `${m[3]} FY ${m[1]}-${m[2]}`;
  return Number(m[2]) === (Number(m[1]) + 1) % 100 ? `FY ${m[1]}-${m[2]}` : `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
