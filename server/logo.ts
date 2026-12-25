import type { Tx } from './db.ts';

/** The firm's logo as a data: address, so a printed page or a client's page needs no second request and no public file. */
export async function logo(t: Tx): Promise<string | null> {
  const l = await t.one('select mime, image from firm_logos where firm_id=$1', [t.ctx.firmId]);
  return l ? `data:${l.mime};base64,${l.image.toString('base64')}` : null;
}
/** Only what really is a PNG or JPEG, whatever it claims to be. */
export const imageType = (b: Buffer): 'image/png' | 'image/jpeg' | null =>
  b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : null;
