import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { linkToken } from '../crypto.ts';
import type { Tx } from '../db.ts';
import { fail, found } from '../errors.ts';

/** Reuses the client's current link while it has at least a week left, so old messages keep working. */
export async function clientLink(t: Tx, groupId: string, userId?: string): Promise<string> {
  const g = found(await t.one('select id, status from client_groups where id=$1', [groupId]), 'Client not found');
  if (g.status === 'exited') fail(409, 'This client has left the firm');
  let id = (await t.one(`select id from upload_links where client_group_id=$1 and revoked_at is null and expires_at > now() + interval '7 days' order by expires_at desc limit 1`, [groupId]))?.id;
  if (!id) {
    id = randomUUID();
    await t.insert('upload_links', { id, client_group_id: groupId, created_by: userId, expires_at: new Date(Date.now() + 45 * 86400_000) });
  }
  return `${config.baseUrl}/u/${linkToken(id)}`;
}
