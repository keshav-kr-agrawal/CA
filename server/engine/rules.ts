import { z } from 'zod';
import { addDays, dayInMonth, periodsEnding, shiftToWorkingDay, type Day, type Period, type WorkingCalendar } from './dates.ts';

const offset = z.object({ months: z.number().int().min(0).max(24), day: z.number().int().min(1).max(31) });

/** A due-date rule, stored as data in due_rules.definition and editable by the firm. */
export const ruleDefinition = z.strictObject({
  frequency: z.enum(['monthly', 'quarterly', 'half_yearly', 'annual']),
  /** Day of the month, counted in months after the month the period ends in. Day 31 means the last day. */
  due: offset,
  /** Exceptions keyed by the month the period ends in: {"3": {...}} for March. */
  by_end_month: z.record(z.string().regex(/^([1-9]|1[0-2])$/), offset).optional(),
  only_months: z.array(z.number().int().min(1).max(12)).optional(),
  /** Counted from a date recorded on the entity for that financial year, when there is one. */
  from_event: z.object({ event: z.literal('agm'), days: z.number().int().min(1).max(365) }).optional(),
  /** A company formed in January to March closes its first year in the March after next, and may hold its first AGM later. */
  new_company: z.object({ due: offset.optional() }).optional(),
  /** One obligation per registration of this type, instead of one per entity. */
  per: z.enum(['GSTIN', 'PT']).optional(),
  schemes: z.array(z.string()).optional(),
  states: z.array(z.string()).optional(),
  entity_types: z.array(z.string()).optional(),
  turnover_bands: z.array(z.string()).optional(),
  flags: z.array(z.string()).optional(),
  /** Any one of these is enough. */
  any_flags: z.array(z.string()).optional(),
  not_flags: z.array(z.string()).optional(),
  /** Applies only when the due date falls in the year stored under this profile field. */
  due_year_field: z.string().optional(),
  lead_days: z.number().int().min(0).max(180).optional(),
  /** Only for clients ticked for this work by name (profile.own), whatever else they are engaged for. */
  chosen: z.boolean().optional(),
  /** Move the statutory date to the next working day when it falls on a holiday. Off unless the law says so. */
  shift_if_holiday: z.boolean().optional(),
});
export type RuleDefinition = z.infer<typeof ruleDefinition>;

export interface Rule {
  id: string;
  code: string;
  version: number;
  name: string;
  obligation_type: string;
  service: string;
  portal: string | null;
  definition: RuleDefinition;
  effective_from: Day;
  active: boolean;
}
export interface EntityFacts {
  id: string;
  entity_type: string;
  state: string;
  turnover_band: string;
  profile: Record<string, any>;
  incorporated_on: Day | null;
  extra_lead_days: number;
}
export interface RegistrationFacts {
  id: string;
  type: string;
  state: string | null;
  scheme: string | null;
  registered_on: Day | null;
  cancelled_on: Day | null;
}
export interface Extension {
  rule_codes: string[];
  period_key: string;
  states: string[] | null;
  entity_types: string[] | null;
  new_due_date: Day;
  created_at: string | Date;
}
export interface FirmCalendar extends WorkingCalendar {
  leadDays: number;
}

const allows = (list: string[] | undefined | null, v: string | null) => !list || (v !== null && list.includes(v));

export function applies(def: RuleDefinition, e: EntityFacts, r: RegistrationFacts | null): boolean {
  return (
    allows(def.entity_types, e.entity_type) &&
    allows(def.turnover_bands, e.turnover_band) &&
    allows(def.states, r ? r.state : e.state) &&
    allows(def.schemes, r?.scheme ?? null) &&
    (def.flags ?? []).every((f) => e.profile[f] === true) &&
    (!def.any_flags || def.any_flags.some((f) => e.profile[f] === true)) &&
    !(def.not_flags ?? []).some((f) => e.profile[f] === true)
  );
}

/** Whether this is the financial year a company closes first: formed in the calendar year before the one it ends in (section 2(41)). */
const firstYear = (e: EntityFacts, p: Period): boolean => !!e.incorporated_on && Number(e.incorporated_on.slice(0, 4)) === Number(p.end.slice(0, 4)) - 1;

/** What the rule itself says, before any extension. */
export function baseDue(def: RuleDefinition, p: Period, e: EntityFacts, cal: FirmCalendar): Day {
  const eventDate: Day | undefined = def.from_event && e.profile.agm_dates?.[p.key];
  const o = (firstYear(e, p) && def.new_company?.due) || (def.by_end_month?.[String(Number(p.end.slice(5, 7)))] ?? def.due);
  const d = eventDate ? addDays(eventDate, def.from_event!.days) : dayInMonth(p.end, o.months, o.day);
  return def.shift_if_holiday ? shiftToWorkingDay(d, 1, cal) : d;
}

/** The most recently issued matching extension wins. */
export function extendedDue(code: string, periodKey: string, base: Day, e: EntityFacts, r: RegistrationFacts | null, extensions: Extension[]): Day {
  let hit: Extension | undefined;
  for (const x of extensions) {
    if (!x.rule_codes.includes(code) || x.period_key !== periodKey) continue;
    if (!allows(x.states, r ? r.state : e.state) || !allows(x.entity_types, e.entity_type)) continue;
    if (!hit || new Date(x.created_at) > new Date(hit.created_at)) hit = x;
  }
  return hit ? hit.new_due_date : base;
}

/** Internal date: always earlier than the statutory date, and always a working day. */
export function internalDue(statutory: Day, def: RuleDefinition, e: EntityFacts, overrideLead: number | null | undefined, cal: FirmCalendar): Day {
  const lead = (overrideLead ?? def.lead_days ?? cal.leadDays) + e.extra_lead_days;
  return shiftToWorkingDay(addDays(statutory, -lead), -1, cal);
}

/** The version in force for a period: the highest version whose effective date is on or before the period start. */
export function versionFor(versions: Rule[], periodStart: Day): Rule | undefined {
  return versions.filter((v) => v.effective_from <= periodStart).sort((a, b) => b.version - a.version)[0];
}

export interface Due {
  rule: Rule;
  registration: RegistrationFacts | null;
  period: Period;
  base_due: Day;
  statutory_due: Day;
  internal_due: Day;
}

const grouped = new WeakMap<Rule[], Map<string, Rule[]>>();

/** Everything the entity owes with a statutory date in [from, to]. Pure: the same inputs always give the same calendar. */
export function computeDues(input: {
  rules: Rule[];
  entity: EntityFacts;
  registrations: RegistrationFacts[];
  extensions: Extension[];
  overrides: Map<string, { lead_days: number | null; excluded: boolean }>;
  calendar: FirmCalendar;
  from: Day;
  to: Day;
}): Due[] {
  const { entity, calendar } = input;
  const byCode = grouped.get(input.rules) ?? Map.groupBy(input.rules, (r) => r.code);
  grouped.set(input.rules, byCode);
  const out: Due[] = [];
  for (const [code, versions] of byCode) {
    const override = input.overrides.get(code);
    if (override?.excluded) continue;
    // Extensions can push a date well past the period, so look back two years of period ends.
    for (const freq of new Set(versions.map((v) => v.definition.frequency))) {
      for (const period of periodsEnding(freq, addDays(input.from, -730), addDays(input.to, 92))) {
        const rule = versionFor(versions, period.start);
        if (!rule || !rule.active || rule.definition.frequency !== freq) continue;
        const def = rule.definition;
        if (def.chosen && !entity.profile.own?.includes(code)) continue;
        if (def.only_months && !def.only_months.includes(Number(period.end.slice(5, 7)))) continue;
        if (entity.incorporated_on && (entity.incorporated_on > period.end || (def.new_company && entity.incorporated_on.slice(0, 4) >= period.end.slice(0, 4)))) continue;
        const targets = def.per ? input.registrations.filter((r) => r.type === def.per) : [null];
        for (const reg of targets) {
          if (!applies(def, entity, reg)) continue;
          if (reg?.registered_on && reg.registered_on > period.end) continue;
          if (reg?.cancelled_on && reg.cancelled_on < period.start) continue;
          const base = baseDue(def, period, entity, calendar);
          const statutory = extendedDue(code, period.key, base, entity, reg, input.extensions);
          if (statutory < input.from || statutory > input.to) continue;
          if (def.due_year_field && Number(entity.profile[def.due_year_field]) !== Number(base.slice(0, 4))) continue;
          out.push({ rule, registration: reg, period, base_due: base, statutory_due: statutory,
            internal_due: internalDue(statutory, def, entity, override?.lead_days, calendar) });
        }
      }
    }
  }
  return out.sort((a, b) => a.statutory_due.localeCompare(b.statutory_due) || a.rule.code.localeCompare(b.rule.code));
}
