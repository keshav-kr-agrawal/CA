import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { app, Client, close, newClient, newFirm, TODAY, type Firm } from './helpers.ts';
import { existsSync } from 'node:fs';
import { PRODUCT } from '../server/brand.ts';
import { addDays } from '../server/engine/dates.ts';
import { rupeesInWords } from '../server/words.ts';
import { statutoryDates } from '../web/src/dates.ts';

let F: Firm, G: Firm, c: Awaited<ReturnType<typeof newClient>>;
before(async () => { F = await newFirm('brand'); G = await newFirm('brandtwo'); c = await newClient(F); });
after(close);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500)]);

test('a logo shows on what clients see, only for its own firm, and only an administrator can set it', async () => {
  const boss = F.as.principal!;
  const set = (who: Client, image: string | null) => who.call('POST', '/api/firm/logo', { image });
  for (const who of ['partner', 'manager', 'article', 'desk']) assert.equal((await set(F.as[who]!, png.toString('base64'))).status, 403, who);
  assert.equal((await set(boss, Buffer.from('<svg onload="alert(1)"/>').toString('base64'))).status, 415);
  assert.equal((await set(boss, Buffer.concat([png, Buffer.alloc(200_000)]).toString('base64'))).status, 413);
  assert.equal((await set(boss, png.toString('base64'))).status, 200);
  const url = `data:image/png;base64,${png.toString('base64')}`;
  assert.equal((await boss.get('/api/firm')).logo, url);
  assert.equal((await G.as.principal!.get('/api/firm')).logo, null);
  const token = (await F.as.manager!.post(`/api/clients/${c.id}/link`)).url.split('/u/')[1];
  assert.equal((await new Client().get(`/api/public/${token}`)).logo, url);
  assert.ok((await boss.get(`/print/letter/${c.client.letters[0].id}`)).includes(url));
  await set(boss, null);
  assert.equal((await boss.get('/api/firm')).logo, null);
});

test('an invoice says the total in words and carries a payment code only once it is issued and unpaid', async () => {
  const boss = F.as.principal!;
  assert.equal((await boss.call('PATCH', '/api/firm', { settings: { upi_id: 'not a upi id' } })).status, 422);
  assert.equal((await boss.call('PATCH', '/api/firm', { settings: { sac: '99823' } })).status, 422);
  await boss.patch('/api/firm', { settings: { upi_id: 'brand@examplebank', sac: '998231' } });
  const { id } = await boss.post('/api/invoices', { entity_id: c.client.entities[0].id, issued_on: TODAY, due_on: addDays(TODAY, 30), lines: [{ description: 'Returns for the year', amount_paise: 6000000 }] });
  const print = () => boss.get(`/print/invoice/${id}`) as Promise<string>;
  const draft = await print();
  assert.ok(draft.includes('Draft') && !draft.includes('Scan with any UPI app'));
  await boss.post(`/api/invoices/${id}/issue`);
  const sent = await print();
  for (const s of ['Rupees Seventy Thousand Eight Hundred only', '998231', 'Scan with any UPI app', 'brand@examplebank']) assert.ok(sent.includes(s), s);
  await boss.post(`/api/invoices/${id}/receipts`, { amount_paise: 7080000, received_on: TODAY, mode: 'UPI' });
  assert.ok(!(await print()).includes('Scan with any UPI app'));
});

test('amounts read the Indian way', () => {
  for (const [paise, words] of [[0, 'Rupees Zero only'], [105, 'Rupees One and Five Paise only'], [1900, 'Rupees Nineteen only'], [10000000, 'Rupees One Lakh only'], [1234567890, 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Paise only'], [12500000000000, 'Rupees Twelve Thousand Five Hundred Crore only']] as const) assert.equal(rupeesInWords(paise), words);
});

test('a new firm is shown its first steps until they are done or put away, and nobody else is', async () => {
  const boss = G.as.principal!;
  const steps = async (who = boss) => (await who.get('/api/morning')).setup;
  assert.deepEqual(await steps(), { firm: false, people: true, clients: false, dates: false });
  assert.equal(await steps(G.as.partner!), null);
  await boss.patch('/api/firm', { address: '1 Example Road, Pune', settings: { bank_details: 'Example Bank' } });
  await newClient(G);
  assert.deepEqual(await steps(), { firm: true, people: true, clients: true, dates: false });
  await boss.patch('/api/firm', { settings: { setup_done: true } });
  assert.equal(await steps(), null);
  assert.equal((await boss.get('/api/firm')).firm.settings.bank_details, 'Example Bank'); // putting it away touches nothing else
});

test('the dates on the first screen add up to the work behind each of them', async () => {
  for (const [who, any] of [['principal', true], ['partner', true], ['partner2', false]] as const) {
    const me = F.as[who]!;
    const m = await me.get('/api/morning');
    assert.equal(m.ahead.length > 0, any, `${who} sees dates only for their own clients`);
    for (const d of [...m.days.filter((x: any) => x.risk + x.ok), ...m.ahead]) {
      const list = await me.get(`/api/work?day=${d.day}`);
      assert.equal(list.total, d.n ?? d.risk + d.ok, d.day);
      assert.equal(new Set(list.rows.map((w: any) => w.title)).size, d.kinds, d.day);
      for (const t of d.titles) assert.ok(list.rows.some((w: any) => w.title === t));
    }
  }
  // An article's screens never include another person's numbers.
  assert.equal((await F.as.article!.call('GET', '/api/morning')).status, 403);
});

test('the front page shows the dates a new firm would get', () => {
  const on = Object.fromEntries(statutoryDates('2027-01-01', '2027-01-31').map((d) => [d.day.slice(8), d.what]));
  assert.ok(on['07']!.includes('TDS payment'));
  assert.deepEqual(on['11'], ['GSTR-1']);
  assert.ok(on['20']!.includes('GSTR-3B'));
  assert.ok(on['13']!.includes('GSTR-1 (quarterly)'));
  assert.ok(!Object.values(on).flat().some((x) => x.startsWith('Professional tax')));
  assert.ok(!statutoryDates('2027-04-01', '2027-04-30').some((d) => d.day.endsWith('-07') && d.what.includes('TDS payment')), 'March tax is due on 30 April');
});

test('anyone may read who runs the platform, and nothing more', async () => {
  assert.deepEqual(Object.keys(await new Client().get('/api/public')).sort(), ['company', 'region', 'reset', 'signup', 'support']);
  assert.match(PRODUCT, /^\S.*\S$/);
});

test('every address a person can type opens the app, and a shared link shows its picture', { skip: !existsSync(new URL('../web/dist/index.html', import.meta.url)) && 'needs npm run build' }, async () => {
  for (const url of ['/', '/signin', '/u/anything', '/work?day=2027-01-11']) {
    const r = await app.inject({ url });
    assert.equal(r.statusCode, 200, url);
    assert.ok(r.body.includes(`<title>${PRODUCT}</title>`) && /og:image" content="https?:\/\/[^"]+\/share\.png"/.test(r.body), url);
  }
  assert.equal((await app.inject({ url: '/share.png' })).headers['content-type'], 'image/png');
  assert.equal((await app.inject({ url: '/api/nothing' })).statusCode, 404);
  assert.ok(!(await app.inject({ url: '/../server/config.ts' })).body.includes('MASTER_KEY'));
});
