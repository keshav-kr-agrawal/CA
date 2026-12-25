/**
 * Runs as a process of its own, started by reading.ts: reads one file from stdin, writes what it found to stdout, and ends.
 * Files come from outside the firm, so this gets no secrets, may only read the program's own folder, and can be stopped at any moment.
 */
import { extractText, parseSheet, parseStatement } from './domain/parse.ts';
import { AppError } from './errors.ts';

const [what, name = ''] = process.argv.slice(2);
const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const bytes = Buffer.concat(chunks);
let out: unknown;
try {
  out = { ok: what === 'text' ? await extractText(bytes, name) : what === 'statement' ? await parseStatement(bytes, name) : await parseSheet(bytes, name) };
} catch (e) {
  out = { error: e instanceof AppError ? { status: e.status, message: e.message } : null };
}
process.stdout.write(JSON.stringify(out), () => process.exit(0));
