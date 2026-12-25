import { RULES } from '../../server/engine/catalogue.ts';
import { addDays, dayInMonth, periodsEnding } from '../../server/engine/dates.ts';

/** Today in India, wherever the reader is. */
export const todayIST = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const plain = (s: string) => s.replace(/ \((?!QRMP|quarterly)[^)]*\)/g, '').replace('GSTR-9 annual return', 'GSTR-9').replace('GSTR-9C reconciliation', 'GSTR-9C');

/** The common dates between two days, from the same rules every new firm starts with. Dates that hang on something only the client knows, such as its AGM, are left out. */
export function statutoryDates(from: string, to: string): { day: string; what: string[] }[] {
  const out = new Map<string, Set<string>>();
  for (const r of RULES) {
    // Professional tax differs in every State, so it belongs to a client's list and not to a list for everyone.
    if (r.def.per === 'PT' || r.def.from_event || r.def.due_year_field) continue;
    for (const p of periodsEnding(r.def.frequency, addDays(from, -400), to)) {
      if (p.start < r.from) continue;
      const month = Number(p.end.slice(5, 7));
      if (r.def.only_months && !r.def.only_months.includes(month)) continue;
      const o = r.def.by_end_month?.[String(month)] ?? r.def.due;
      const day = dayInMonth(p.end, o.months, o.day);
      if (day >= from && day <= to) out.set(day, (out.get(day) ?? new Set()).add(plain(r.name)));
    }
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, what]) => ({ day, what: [...what] }));
}
