import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.ts';

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
export const sha256 = (b: string | Buffer): Buffer => createHash('sha256').update(b).digest();
const sub = (label: string) => Buffer.from(hkdfSync('sha256', config.masterKey, '', label, 32));
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** AES-256-GCM. Layout: iv (12) | tag (16) | ciphertext. `aad` ties the bytes to where they belong. */
export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12)).setAAD(Buffer.from(aad)).setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}

/** Seals the authenticator secrets of the people who run the platform; they belong to no firm. */
export const operatorKey = sub('operator-totp');
const wrapKey = sub('firm-key-wrap');
export const newWrappedFirmKey = (firmId: string): Buffer => seal(wrapKey, randomBytes(32), firmId);
export const unwrapFirmKey = (firmId: string, wrapped: Buffer): Buffer => open(wrapKey, wrapped, firmId);

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scryptAsync(pw, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$${salt.toString('base64')}$${h.toString('base64')}`;
}
const DUMMY = `scrypt$32768$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;
/** Always does the work, so response time does not reveal whether the account exists. */
export async function checkPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const [, n, salt, hash] = (stored || DUMMY).split('$');
  const h = await scryptAsync(pw, Buffer.from(salt!, 'base64'), 32, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return same(h, Buffer.from(hash!, 'base64')) && !!stored;
}

// ---- recovery codes: ten of them, each 60 random bits, stored only as a keyed hash
const recoveryKey = sub('recovery-code');
export const newRecoveryCode = (): string => Array.from(randomBytes(12), (b) => B32[b & 31]).join('').replace(/(.{4})(?=.)/g, '$1-');
export const hashRecoveryCode = (userId: string, code: string): Buffer => createHmac('sha256', recoveryKey).update(`${userId}:${code.toUpperCase().replace(/[^A-Z2-7]/g, '')}`).digest();

export const newToken = (): string => randomBytes(32).toString('base64url');

// ---- TOTP (RFC 6238, SHA-1, 30 seconds, 6 digits)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = (): string => Array.from(randomBytes(32), (b) => B32[b & 31]).join('');
function base32(s: string): Buffer {
  let bits = 0, v = 0;
  const out: number[] = [];
  for (const ch of s) {
    v = (v << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) out.push((v >>> (bits -= 8)) & 255);
  }
  return Buffer.from(out);
}
export function totp(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32(secret)).update(msg).digest();
  const o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matching time step, or 0. A step at or before lastStep is refused, so a code works once. */
export function checkTotp(secret: string, code: string, lastStep: number, now = Date.now()): number {
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) if (s > lastStep && same(Buffer.from(totp(secret, s)), Buffer.from(code))) return s;
  return 0;
}

// ---- Client upload links: the token is derived from the row id, so the same link can be sent again without storing it.
// Each purpose has a key of its own, so a link for sending files can never open a draft, or the other way round.
const linkKeys = { upload: sub('upload-link'), approval: sub('approval-link') };
const linkMac = (id: string, kind: keyof typeof linkKeys) => createHmac('sha256', linkKeys[kind]).update(id).digest().subarray(0, 16).toString('base64url');
export const linkToken = (id: string, kind: keyof typeof linkKeys = 'upload'): string => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url') + linkMac(id, kind);
export function readLinkToken(token: string, kind: keyof typeof linkKeys = 'upload'): string | null {
  if (!/^[\w-]{44}$/.test(token)) return null;
  const hex = Buffer.from(token.slice(0, 22), 'base64url').toString('hex');
  const id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return same(Buffer.from(linkMac(id, kind)), Buffer.from(token.slice(22))) ? id : null;
}
