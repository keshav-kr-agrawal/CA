import { randomUUID } from 'node:crypto';
import type { Tx } from '../db.ts';

const OPEN = `status not in ('filed','verified','closed','cancelled')`;
export interface Team { primary_partner_id?: string; primary_manager_id?: string; default_preparer_id?: string }

/**
 * Changes who runs these clients and moves the open work with them, so the old team loses access the same moment.
 * Works on any number of clients in one go. The caller must already have checked that this is allowed.
 */
export async function handOver(t: Tx, groupIds: string[], to: Team): Promise<void> {
  const col = { primary_partner_id: 'partner', primary_manager_id: 'manager', default_preparer_id: 'preparer' } as const;
  await t.asSystem(async () => {
    for (const c of ['primary_manager_id', 'primary_partner_id', 'default_preparer_id'] as const) {
      const next = to[c];
      if (!next) continue;
      // With nobody named to prepare the work, the manager does it.
      const was = c === 'default_preparer_id' ? 'coalesce(g.default_preparer_id, g.primary_manager_id)' : `g.${c}`;
      const roles = c === 'default_preparer_id' ? ['assigned_to'] : ['assigned_to', 'reviewer_id', 'signer_id'];
      for (const r of roles)
        await t.q(`update tasks k set ${r}=$2 from client_groups g where g.id = k.client_group_id and g.id = any($1) and k.${r} = ${was} and ${was} <> $2 and k.${OPEN}`, [groupIds, next]);
      await t.q(`select audit_event('handover','client_groups',g.id,g.id,jsonb_build_object('role',$3::text,'from',${was},'to',$2::uuid)) from client_groups g where g.id = any($1) and ${was} is distinct from $2`, [groupIds, next, col[c]]);
      await t.q(`update client_groups set ${c}=$2 where id = any($1) and ${c} is distinct from $2`, [groupIds, next]);
    }
    // Nobody reviews their own work: the client's partner takes it, unless that is also the owner.
    await t.q(`update tasks k set reviewer_id = nullif(g.primary_partner_id, k.assigned_to) from client_groups g where g.id = k.client_group_id and g.id = any($1) and k.reviewer_id = k.assigned_to and k.${OPEN}`, [groupIds]);
  });
}

export interface Grant { user_id: string; mode: 'allow' | 'deny' | 'none'; reason: string; expires_on: string | null }
export async function setAccess(t: Tx, groupIds: string[], g: Grant, by: string): Promise<void> {
  await t.q('update access_grants set revoked_at=now() where client_group_id = any($1) and user_id=$2 and revoked_at is null', [groupIds, g.user_id]);
  if (g.mode === 'none') return;
  const until = g.expires_on ? new Date(`${g.expires_on}T23:59:59+05:30`) : null;
  await t.insertMany('access_grants', groupIds.map((id) => ({ id: randomUUID(), client_group_id: id, user_id: g.user_id, mode: g.mode, reason: g.reason, granted_by: by, granted_at: new Date(), expires_at: until })));
}
