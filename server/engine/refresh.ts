import { createHash, randomUUID } from 'node:crypto';
import type { Tx } from '../db.ts';
import { RULES } from './catalogue.ts';

/**
 * A firm owns its rules, so a correction to the starting ones cannot simply overwrite them.
 * What nobody at the firm has touched is corrected for them and stays unconfirmed. Where someone has confirmed or
 * changed a rule, the correction is offered, and the firm takes it or keeps its own.
 * Rules for the same filing go together: one alone could ask for a return twice, or not at all.
 */
const canon = (v: any): string => (Array.isArray(v) ? `[${v.map(canon)}]` : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${k}:${canon(v[k])}`)}}` : JSON.stringify(v));
const TYPES = Map.groupBy(RULES, (r) => r.type);
const markOf = (type: string): string => createHash('sha256').update(TYPES.get(type)!.map((r) => `${r.code}${r.from}${canon(r.def)}`).sort().join('\n')).digest('hex').slice(0, 16);

async function state(t: Tx) {
  const rows = await t.q(`select r.* from due_rules r where version = (select max(version) from due_rules x where x.code = r.code)`);
  const now = new Map(rows.map((r) => [r.code as string, r]));
  return [...TYPES].flatMap(([type, list]) => {
    const differ = list.filter((r) => { const h = now.get(r.code); return !h || canon(h.definition) !== canon(r.def); });
    if (!differ.length) return [];
    // A filing the firm switched off, or changed itself, counts as touched.
    const touched = rows.some((r) => r.obligation_type === type && (r.version > 1 || r.confirmed_at || r.created_by || !r.active));
    return [{ type, differ, touched, now }];
  });
}

/** Puts right what the firm has never looked at. Run every day, before the calendar. */
export async function refreshRules(t: Tx): Promise<number> {
  let n = 0;
  for (const { differ, touched, now } of await state(t)) {
    if (touched) continue;
    for (const r of differ) {
      const had = now.get(r.code);
      const row = { name: r.name, obligation_type: r.type, service: r.service, portal: r.portal, effective_from: r.from, source_note: r.note };
      if (had) await t.q('update due_rules set name=$2, service=$3, portal=$4, effective_from=$5, source_note=$6, definition=$7::jsonb where id=$1', [had.id, r.name, r.service, r.portal, r.from, r.note, JSON.stringify(r.def)]);
      else await t.insert('due_rules', { id: randomUUID(), code: r.code, version: 1, ...row, definition: r.def, active: true });
      n++;
    }
  }
  return n;
}

export async function corrections(t: Tx) {
  const kept = (await t.one('select kept_rules from firms'))!.kept_rules;
  return (await state(t)).filter((s) => s.touched && kept[s.type] !== markOf(s.type)).map((s) => ({ type: s.type, rules: s.differ.map((r) => ({ code: r.code, name: r.name, now: s.now.get(r.code)?.definition ?? null, starting: r.def, note: r.note })) }));
}

export async function acceptCorrection(t: Tx, type: string, by: string): Promise<string[]> {
  const s = (await state(t)).find((x) => x.type === type);
  for (const r of s?.differ ?? []) await t.insert('due_rules', { id: randomUUID(), code: r.code, version: (s!.now.get(r.code)?.version ?? 0) + 1, name: r.name, obligation_type: r.type, service: r.service, portal: r.portal, definition: r.def, effective_from: r.from, source_note: r.note, active: true, created_by: by, confirmed_by: by, confirmed_at: new Date() });
  return s?.differ.map((r) => r.name) ?? [];
}
/** The firm has its own way of doing this one. It is not asked again until the starting rule changes once more. */
export async function keepOwn(t: Tx, type: string): Promise<void> {
  if (TYPES.has(type)) await t.q('update firms set kept_rules = kept_rules || jsonb_build_object($1::text, $2::text)', [type, markOf(type)]);
}
