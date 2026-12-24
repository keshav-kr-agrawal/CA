import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { config } from './config.ts';
import { open, seal, unwrapFirmKey } from './crypto.ts';
import type { Tx } from './db.ts';

/** Files on disk, each encrypted with the owning firm's key. Swap this module to use object storage. */
const path = (key: string) => join(config.dataDir, key);

export async function firmKey(t: Tx): Promise<Buffer> {
  const row = await t.one<{ data_key_wrapped: Buffer }>('select data_key_wrapped from firms');
  return unwrapFirmKey(t.ctx.firmId, row!.data_key_wrapped);
}
export async function put(key: Buffer, storageKey: string, plain: Buffer): Promise<void> {
  await mkdir(dirname(path(storageKey)), { recursive: true });
  const tmp = `${path(storageKey)}.tmp`;
  await writeFile(tmp, seal(key, plain, storageKey), { mode: 0o600, flush: true });
  await rename(tmp, path(storageKey));
}
export const get = async (key: Buffer, storageKey: string): Promise<Buffer> => open(key, await readFile(path(storageKey)), storageKey);
export const remove = (storageKey: string): Promise<void> => rm(path(storageKey), { recursive: true, force: true });
