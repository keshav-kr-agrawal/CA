import { connect } from 'node:net';
import { config } from './config.ts';
import { tx, type Tx } from './db.ts';
import { fail } from './errors.ts';
import { admins, tell } from './tell.ts';

/** Sends the bytes to ClamAV (clamd INSTREAM). Returns the name of what it found, or null when clean. */
export function scan(bytes: Buffer, server = config.clamav, ms = 60_000): Promise<string | null> {
  const [host, port] = server.split(':');
  return new Promise((done, broken) => {
    const s = connect(Number(port ?? 3310), host!);
    let answer = '';
    s.setTimeout(ms, () => s.destroy(new Error('the virus scanner did not answer')));
    s.on('error', broken);
    s.on('data', (d) => (answer += d));
    s.on('close', () => {
      const text = answer.replace(/\0/g, '').trim();
      const found = /^stream: (.+) FOUND$/.exec(text);
      if (found) done(found[1]!);
      else if (text === 'stream: OK') done(null);
      else broken(new Error(`the virus scanner said: ${text.slice(0, 80) || 'nothing'}`));
    });
    s.write('zINSTREAM\0');
    for (let i = 0; i < bytes.length; i += 1 << 18) {
      const part = bytes.subarray(i, i + (1 << 18));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(part.length);
      s.write(size);
      s.write(part);
    }
    s.write(Buffer.alloc(4));
  });
}

/** With a scanner set up, nothing is kept unscanned: if the scanner is down, sending waits rather than going round it. */
export async function mustBeClean(t: Tx, bytes: Buffer, filename: string, source: string): Promise<void> {
  if (!config.clamav) return;
  let virus: string | null;
  try {
    virus = await scan(bytes);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', job: 'virus scan', message: (e as Error).message }));
    return fail(503, 'Files cannot be checked for viruses at the moment, so none are being accepted. Try again in a few minutes.');
  }
  if (!virus) return;
  // The upload itself is about to be undone, so this is written separately.
  await tx({ ...t.ctx, system: true }, async (n) => {
    await n.event('virus', 'documents', null, null, { virus, source });
    await tell(n, await admins(n), 'security', { detail: { what: 'virus', says: `A file sent ${source === 'client_link' ? 'by a client' : source === 'email' ? 'by email' : 'by a member of staff'} had a virus (${virus}) and was refused.` } });
  });
  fail(422, `${filename} has a virus (${virus}) and was not kept. Check the device it came from.`);
}
