import { randomUUID } from 'node:crypto';
import type { Tx } from '../db.ts';
import { addDays, type Day } from './dates.ts';
import { computeDues, type Due, type EntityFacts, type Extension, type RegistrationFacts, type Rule } from './rules.ts';

/** Obligations are created this many days before their statutory date. */
export const HORIZON_DAYS = 75;
const NONE = '00000000-0000-0000-0000-000000000000';
const PORTAL_NAMES: Record<string, string> = { gst: 'GST', incometax: 'income tax', mca: 'MCA', traces: 'TRACES' };

interface Entity extends EntityFacts {
  client_group_id: string;
  legal_name: string;
  track_from: Day;
  partner: string;
  manager: string;
  preparer: string | null;
}
interface Existing {
  id: string;
  entity_id: string;
  registration_id: string | null;
  client_group_id: string;
  rule_id: string;
  obligation_type: string;
  period_key: string;
  statutory_due: Day;
  internal_due: Day;
  base_due: Day;
  status: string;
  hold_reason: string | null;
  task_id: string | null;
  task_status: string | null;
  touched: boolean;
}

export interface SyncResult {
  created: number;
  tasksOpened: number;
  held: number;
  moved: number;
  cancelled: number;
}

export async function loadEngineInputs(t: Tx) {
  const rules = await t.q<Rule>('select id, code, version, name, obligation_type, service, portal, definition, effective_from, active from due_rules');
  const extensions = await t.q<Extension>('select * from extensions where revoked_at is null');
  const firm = (await t.one('select lead_days, weekend_days from firms'))!;
  const holidays = new Set((await t.q<{ day: Day }>('select day from holidays')).map((h) => h.day));
  return { rules, extensions, calendar: { leadDays: firm.lead_days as number, weekendDays: firm.weekend_days as number[], holidays } };
}

/**
 * Brings obligations and tasks in line with the rules, the extensions and what is recorded about each client.
 * Creates what is missing, moves dates that changed (with a history row), opens tasks whose hold has cleared,
 * and cancels untouched obligations that no longer apply. Safe to run any number of times.
 */
export async function syncObligations(
  t: Tx,
  opts: { entityIds?: string[]; cause?: 'extension' | 'extension_revoked' | 'rule' | 'client'; note?: string; extensionId?: string } = {},
): Promise<SyncResult> {
  return t.asSystem(async () => {
    // One sync at a time per firm: two running together would race to create the same obligations.
    await t.q(`select pg_advisory_xact_lock(hashtextextended('sync:' || $1, 0))`, [t.ctx.firmId]);
    const today = await t.today();
    const horizon = addDays(today, HORIZON_DAYS);
    const { rules, extensions, calendar } = await loadEngineInputs(t);
    const ids = opts.entityIds ?? null;

    const entities = await t.q<Entity>(
      `select e.id, e.client_group_id, e.legal_name, e.entity_type, e.state, e.turnover_band, e.profile, e.incorporated_on, e.extra_lead_days, e.track_from,
              g.primary_partner_id partner, g.primary_manager_id manager, g.default_preparer_id preparer
         from entities e join client_groups g on g.id = e.client_group_id
        where e.status = 'active' and g.status = 'active' and ($1::uuid[] is null or e.id = any($1))`, [ids]);
    const entityIds = entities.map((e) => e.id);
    const by = <T extends { entity_id: string }>(rows: T[]) => Map.groupBy(rows, (r) => r.entity_id);
    const regs = by(await t.q<RegistrationFacts & { entity_id: string }>('select * from registrations where entity_id = any($1)', [entityIds]));
    const engagements = by(await t.q(
      `select g.id, g.entity_id, g.type, g.starts_on, g.ends_on, l.status letter_status from engagements g left join engagement_letters l on l.id = g.letter_id
        where g.entity_id = any($1) and g.status = 'active'`, [entityIds]));
    const auths = by(await t.q(
      `select entity_id, portal, registration_id from portal_connections where entity_id = any($1) and withdrawn_at is null and (expires_on is null or expires_on >= $2)`,
      [entityIds, today]));
    const overrides = by(await t.q('select entity_id, rule_code, lead_days, excluded from rule_overrides where entity_id = any($1)', [entityIds]));
    const existing = by(await t.q<Existing>(
      `select o.id, o.entity_id, o.registration_id, o.client_group_id, o.rule_id, o.obligation_type, o.period_key, o.statutory_due, o.internal_due, o.base_due,
              o.status, o.hold_reason, k.id task_id, k.status task_status,
              coalesce(k.status not in ('not_started'), false) or exists (select 1 from documents d where d.task_id = k.id) touched
         from obligations o left join tasks k on k.obligation_id = o.id and k.status <> 'cancelled'
        where o.entity_id = any($1) and o.status <> 'cancelled'`, [entityIds]));
    const templates = new Map((await t.q('select * from task_templates')).map((x) => [x.task_type as string, x]));

    const newObligations: Record<string, unknown>[] = [];
    const newTasks: Record<string, unknown>[] = [];
    const newItems: Record<string, unknown>[] = [];
    const moves: Record<string, unknown>[] = [];
    const changes: Record<string, unknown>[] = [];
    const result: SyncResult = { created: 0, tasksOpened: 0, held: 0, moved: 0, cancelled: 0 };

    const openTask = (e: Entity, d: Due, obligationId: string) => {
      const tpl = templates.get(d.rule.obligation_type);
      const id = randomUUID();
      const preparer = e.preparer ?? e.manager;
      const reviewer = preparer === e.manager ? e.partner : e.manager;
      newTasks.push({
        id, client_group_id: e.client_group_id, entity_id: e.id, obligation_id: obligationId, origin: 'calendar',
        task_type: d.rule.obligation_type, title: d.rule.name, assigned_to: preparer, reviewer_id: reviewer === preparer ? null : reviewer,
        signer_id: tpl?.requires_signer && reviewer !== e.partner ? e.partner : null,
        status: 'not_started', priority: 0, estimate_minutes: tpl?.estimate_minutes ?? 60, due_on: d.internal_due, statutory_due: d.statutory_due,
        requires_udin: tpl?.requires_udin ?? false, requires_dsc: tpl?.requires_dsc ?? false, needs_verification: tpl?.needs_verification ?? false,
        requires_filing: tpl ? !!tpl.ack_type || !!d.rule.portal : true, current_version: 0, created_at: new Date(), status_changed_at: new Date(),
      });
      newItems.push(...checklistRows(tpl?.checklist ?? [], id, e.client_group_id, e.entity_type));
      result.tasksOpened++;
    };

    for (const e of entities) {
      const eng = new Map((engagements.get(e.id) ?? []).map((g) => [g.type as string, g]));
      // Work picked for a client by name needs a signed letter like any other, but not a particular service.
      const engagement = (r: Rule) => eng.get(r.service) ?? (r.definition.chosen ? eng.values().next().value : undefined);
      const dues = computeDues({
        rules, entity: e, registrations: regs.get(e.id) ?? [], extensions, calendar,
        overrides: new Map((overrides.get(e.id) ?? []).map((o) => [o.rule_code, o])),
        from: addDays(e.track_from, -400), to: addDays(horizon, 400), // wide, so a moved date is still recognised
      }).filter((d) => {
        const g = engagement(d.rule);
        return g && (!g.ends_on || d.period.start <= g.ends_on);
      });
      const have = new Map((existing.get(e.id) ?? []).map((o) => [`${o.obligation_type}|${o.period_key}|${o.registration_id ?? NONE}`, o]));
      const holdFor = (d: Due): string | null => {
        const letter = engagement(d.rule)?.letter_status;
        if (letter !== 'signed' && letter !== 'on_record') return 'engagement letter is not signed';
        const p = d.rule.portal;
        if (p && !(auths.get(e.id) ?? []).some((a) => a.portal === p && (p !== 'gst' || a.registration_id === d.registration?.id)))
          return `${PORTAL_NAMES[p]} portal authorisation is not recorded`;
        return null;
      };

      for (const d of dues) {
        const key = `${d.rule.obligation_type}|${d.period.key}|${d.registration?.id ?? NONE}`;
        const o = have.get(key);
        have.delete(key);
        const hold = holdFor(d);
        if (!o) {
          if (d.statutory_due < e.track_from || d.statutory_due > horizon) continue;
          const id = randomUUID();
          newObligations.push({
            id, client_group_id: e.client_group_id, entity_id: e.id, registration_id: d.registration?.id ?? null, engagement_id: engagement(d.rule)!.id,
            rule_id: d.rule.id, rule_code: d.rule.code, obligation_type: d.rule.obligation_type, name: d.rule.name, portal: d.rule.portal,
            period_key: d.period.key, period_start: d.period.start, period_end: d.period.end,
            base_due: d.base_due, statutory_due: d.statutory_due, internal_due: d.internal_due, status: 'not_started', hold_reason: hold, created_at: new Date(),
          });
          result.created++;
          if (hold) result.held++;
          else openTask(e, d, id);
          continue;
        }
        const done = o.status === 'filed' || o.status === 'verified';
        if (!done && (o.statutory_due !== d.statutory_due || o.internal_due !== d.internal_due || o.rule_id !== d.rule.id)) {
          moves.push({ id: o.id, task_id: o.task_id, rule_id: d.rule.id, rule_code: d.rule.code, name: d.rule.name, base_due: d.base_due, statutory_due: d.statutory_due, internal_due: d.internal_due });
          if (o.statutory_due !== d.statutory_due || o.internal_due !== d.internal_due) {
            changes.push({
              id: randomUUID(), client_group_id: e.client_group_id, obligation_id: o.id, old_statutory: o.statutory_due, new_statutory: d.statutory_due,
              old_internal: o.internal_due, new_internal: d.internal_due, cause: opts.cause ?? 'rule', extension_id: opts.extensionId ?? null,
              note: opts.note ?? 'Recalculated', changed_by: t.ctx.userId ?? null, changed_at: new Date(),
            });
            result.moved++;
          }
        }
        if (!done && !o.task_id && o.hold_reason !== hold) {
          await t.q('update obligations set hold_reason=$2 where id=$1', [o.id, hold]);
          if (!hold) openTask(e, d, o.id);
        }
        if (!o.task_id && hold) result.held++;
      }

      // Whatever is left no longer follows from the facts. Leave it alone if anyone has worked on it.
      for (const o of have.values()) {
        if (o.touched || o.status !== 'not_started') continue;
        const reason = 'No longer applies after a change to the client, engagement or rules';
        if (o.task_id) await t.q(`update tasks set status='cancelled', cancelled_reason=$2 where id=$1`, [o.task_id, reason]);
        await t.q(`update obligations set status='cancelled', cancelled_reason=$2 where id=$1`, [o.id, reason]);
        result.cancelled++;
      }
    }

    if (moves.length) {
      const rows = JSON.stringify(moves);
      const shape = 'x(id uuid, task_id uuid, rule_id uuid, rule_code text, name text, base_due date, statutory_due date, internal_due date)';
      await t.q(`update obligations o set rule_id=x.rule_id, rule_code=x.rule_code, name=x.name, base_due=x.base_due, statutory_due=x.statutory_due, internal_due=x.internal_due from jsonb_to_recordset($1::jsonb) as ${shape} where o.id = x.id`, [rows]);
      await t.q(`update tasks k set title=x.name, statutory_due=x.statutory_due, due_on=x.internal_due from jsonb_to_recordset($1::jsonb) as ${shape} where k.id = x.task_id`, [rows]);
      await t.insertMany('due_date_changes', changes);
    }
    await t.set('app.bulk', 'on');
    await t.insertMany('obligations', newObligations);
    await t.insertMany('tasks', newTasks);
    await t.insertMany('checklist_items', newItems);
    await t.set('app.bulk', '');
    if (result.created || result.tasksOpened || result.moved || result.cancelled)
      await t.event('calendar_sync', 'obligations', null, entities.length === 1 ? entities[0]!.client_group_id : null, { ...result, cause: opts.cause, note: opts.note });
    return result;
  });
}

export function checklistRows(items: any[], taskId: string, groupId: string, entityType: string): Record<string, unknown>[] {
  return items
    .filter((i) => !i.entity_types || i.entity_types.includes(entityType))
    .map((i, sort) => ({ id: randomUUID(), client_group_id: groupId, task_id: taskId, label: i.label, required: i.required !== false, sort, state: 'not_asked' }));
}
