import readBook, { readSheet } from 'read-excel-file/node';
import { unzipSync } from 'fflate';
import { AppError, fail } from '../errors.ts';
import { readStatementJson, readStatementSheets, type Statement } from './credit.ts';

// Reading files that came from outside. Only reader.ts runs this, in a process of its own, so nothing here may need the database or the settings.
const MAX_ROWS = 200_000;
const MAX_UNPACKED = 250e6;
/** What a zip says it unpacks to, without unpacking it. A file that lies about this is caught by the limits in reading.ts. */
function unpacked(bytes: Buffer): number {
  let n = 0;
  try { unzipSync(bytes, { filter: (f) => { n += f.originalSize; return false; } }); } catch { /* not a zip: reading it says so */ }
  return n;
}

const cell = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim().slice(0, CELL));

/** GSTR-2B as downloaded: the Excel file, the JSON, or a zip of several, which is how the portal gives a long one. */
export async function parseStatement(bytes: Buffer, filename: string): Promise<Statement> {
  const wrong = 'This is not a GSTR-2B. On the GST portal open Returns, choose the month, open GSTR-2B and download it as Excel or JSON.';
  if (unpacked(bytes) > MAX_UNPACKED) fail(422, 'This file unpacks to far more than a GSTR-2B holds.');
  if (/\.zip$/i.test(filename)) {
    const inside = Object.entries(unzipSync(bytes, { filter: (f) => /\.(xlsx|json)$/i.test(f.name) && !/__MACOSX/.test(f.name) })).slice(0, 40);
    const all: Statement[] = [];
    for (const [name, b] of inside) all.push(await parseStatement(Buffer.from(b), name));
    if (!all.length) fail(422, wrong);
    if (new Set(all.map((s) => `${s.gstin}|${s.period}`)).size > 1) fail(422, 'This zip holds statements for different GSTINs or months. Upload the one for this return.');
    return { ...all[0]!, bills: all.flatMap((s) => s.bills) };
  }
  if (/\.xlsx$/i.test(filename)) {
    let sheets;
    try { sheets = await readBook(bytes); } catch { throw new AppError(422, 'This Excel file could not be read. Download it again from the portal.'); }
    return readStatementSheets(sheets.map((s) => ({ sheet: s.sheet, rows: (s.data as unknown[][]).slice(0, MAX_ROWS).map((r) => r.slice(0, 40).map(cell)) }))) ?? fail(422, wrong);
  }
  return readStatementJson(bytes.toString('utf8').replace(/^\ufeff/, '')) ?? fail(422, wrong);
}

/** Reads the first sheet of an .xlsx, or a .csv, into rows of trimmed strings. */
export async function parseSheet(bytes: Buffer, filename: string): Promise<string[][]> {
  let rows: string[][];
  if (/\.xlsx$/i.test(filename)) {
    if (unpacked(bytes) > MAX_UNPACKED) fail(422, 'This Excel file unpacks to far more than a list needs. Copy just the list into a new file and retry.');
    try {
      rows = ((await readSheet(bytes)) as unknown[][]).map((r) => r.slice(0, COLUMNS).map(cell));
    } catch {
      throw new AppError(422, 'This Excel file could not be read. Save it again as .xlsx or CSV and retry.');
    }
  } else if (/\.csv$/i.test(filename)) rows = parseCsv(bytes.toString('utf8').replace(/^\ufeff/, ''));
  else return fail(415, 'Upload an .xlsx or .csv file');
  if (rows.length > MAX_ROWS + 1) fail(422, `Import up to ${MAX_ROWS.toLocaleString('en-IN')} rows at a time`);
  return rows;
}

/** No tracker needs more than this, and the limits keep every later step quick. */
const CELL = 1000;
const COLUMNS = 200;
export function parseCsv(s: string): string[][] {
  const rows: string[][] = [[]];
  let cur = '';
  let quoted = false;
  const end = () => { if (rows.at(-1)!.length < COLUMNS) rows.at(-1)!.push(cur.trim().slice(0, CELL)); cur = ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"' && !cur) quoted = true;
    else if (c === ',') end();
    else if (c === '\n') { end(); rows.push([]); if (rows.length > MAX_ROWS + 2) break; }
    else if (c !== '\r') cur += c;
  }
  if (cur || rows.at(-1)!.length) end();
  if (!rows.at(-1)!.length) rows.pop();
  return rows;
}

/** Pulls searchable text out of PDFs. A scan without a text layer ends up as 'none', never as a guess. */
export async function extractText(bytes: Buffer, mime: string): Promise<string> {
  if (mime !== 'application/pdf') return bytes.toString('utf8').slice(0, 1_000_000);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, verbosity: 0 } as any);
  const pdf = await task.promise;
  let out = '';
  for (let n = 1; n <= Math.min(pdf.numPages, 300) && out.length < 1_000_000; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    out += `${content.items.map((i: any) => i.str ?? '').join(' ')}\n`;
  }
  await task.destroy();
  return out.trim();
}
