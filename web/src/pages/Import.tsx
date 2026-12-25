import { useState } from 'react';
import { Link } from 'wouter';
import { call, refresh } from '../api.ts';
import { plural, STATES } from '../format.ts';
import { Button, Check, Form, Input, Page, Person, Section, Select, useCan, useMe } from '../ui.tsx';

const FIELD: Record<string, string> = { name: 'Client or entity name', group: 'Group or family', type: 'Type of entity', pan: 'PAN', gstin: 'GSTIN', tan: 'TAN', cin: 'CIN or LLPIN', state: 'State', scheme: 'GST scheme', partner: 'Partner', manager: 'Manager', contact: 'Contact person', phone: 'Phone', email: 'Email', fee: 'Fee (Rs, before GST)', fee_basis: 'Fee is for (month, quarter, year)' };

const SAMPLE = `data:text/csv;charset=utf-8,${encodeURIComponent('Client or entity name,Group or family,Type of entity,PAN,GSTIN,State,GST scheme,Contact person,Phone,Email\nExample Traders,Example family,Proprietorship,,,Maharashtra,Regular,A. Example,,\n')}`;

/** Accepts the tracker as it is. The original file is kept and nothing is saved until the preview looks right. */
export function Import() {
  const { firm, today } = useMe();
  const can = useCan();
  const [f, setF] = useState<any>();
  const [error, setError] = useState('');
  const [result, setResult] = useState<any>();
  const [body, setBody] = useState<any>();
  const [saved, setSaved] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(''); setF(undefined); setResult(undefined);
    try { setF(await call('POST', `/api/import?filename=${encodeURIComponent(file.name)}`, file, 'application/x-tracker')); } catch (e) { setError((e as Error).message); }
  };
  if (saved && result.job) return <Page title="Importing"><p>This file is large, so it is being saved in the background. You can carry on working or close this page: it continues by itself, and the bar at the top shows how far it has got.</p><p>When it finishes, any rows that were left out are listed there with the reason.</p><p>Contacts from the file cannot be messaged until you record that they agreed.</p><p className="row"><Link className="btn main" href="/clients">Clients</Link></p></Page>;
  if (saved) return <Page title="Imported"><p>{plural(result.clients, 'client')} and {plural(result.entities, 'entity', 'entities')} added. {result.sync && `${plural(result.sync.tasksOpened, 'task')} opened${result.sync.held ? `, ${result.sync.held} filings on hold until letters and authorisations are recorded` : ''}.`}</p><p>Contacts from the file cannot be messaged until you record that they agreed.</p><p className="row"><Link className="btn main" href="/">See the morning screen</Link><Link className="btn plain" href="/clients">Clients</Link></p><Rows rows={result.rows.filter((r: any) => !r.ok || r.note)} title="Rows to look at" /></Page>;
  return (
    <Page title="Import your tracker" note="Excel or CSV, as messy as it is. One row per client, or one per GSTIN. The original is kept.">
      <p><label className="btn main">{f ? 'Choose another file' : 'Choose file'}<input type="file" accept=".xlsx,.csv" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label></p>
      {!f && <p className="note">Useful columns, under any heading: {Object.values(FIELD).join(', ')}. Only the name is needed. No tracker yet? <a download="clients.csv" href={SAMPLE}>Start from a sample sheet</a></p>}
      {error && <p className="error">{error}</p>}
      {f && !result && <Form submit="Preview" onSave={async (v) => {
        const mapping = Object.fromEntries(Object.keys(FIELD).filter((k) => v[`m_${k}`]).map((k) => [k, Number(v[`m_${k}`])]));
        const b = { header: f.header, mapping, partner_id: v.partner_id, manager_id: v.manager_id, state: v.state, track_from: v.track_from, letters_on_record: v.letters_on_record, authorisations_on_record: v.authorisations_on_record };
        setResult(await call('POST', `/api/import/${f.id}/run`, { ...b, dry_run: true })); setBody(b);
      }}>
        <Section title={`What each column means (${plural(f.rows, 'row')}, headings on row ${f.header + 1})`}><div className="cols">{Object.entries(FIELD).filter(([k]) => can.fees || !k.startsWith('fee')).map(([k, l]) => <Select key={k} label={l} name={`m_${k}`} defaultValue={f.mapping[k] ?? ''} empty="Not in the file" options={f.columns.map((c: string, i: number) => [String(i), `${c}${f.sample[0]?.[i] ? ` (${String(f.sample[0][i]).slice(0, 20)})` : ''}`])} />)}</div></Section>
        <Section title="Where the file does not say"><div className="cols"><Person label="CA in charge" name="partner_id" roles={['partner', 'principal']} required /><Person label="Manager" name="manager_id" roles={['manager', 'partner', 'principal']} required /><Select label="State" name="state" defaultValue={firm.state} options={STATES.map((s) => [s, s])} /><Input label="Track due dates from" name="track_from" type="date" defaultValue={today} required hint="Earlier dates are taken as already dealt with" /></div>
          <Check name="letters_on_record" label="We hold signed engagement letters for these clients" hint="Recorded with your name. Without this, filing work stays closed until each letter is recorded." /><Check name="authorisations_on_record" label="These clients have authorised us on the portals we use for them" hint="Recorded with your name." /></Section>
      </Form>}
      {result && <><div className="banner"><b>Nothing is saved yet.</b> {result.large ? <>This file holds {plural(result.large.clients, 'client')} and {plural(result.large.entities, 'entity', 'entities')}. Every row was read, and the first {result.large.tried} clients were tried in full: they are listed below, with every row that cannot be read.</> : <>This would add {plural(result.clients, 'client')}, {plural(result.entities, 'entity', 'entities')} and {plural(result.sync?.created ?? 0, 'filing')}.</>} {plural(result.rows.filter((r: any) => !r.ok).length, 'row')} would be left out.</div>
        <div className="row" style={{ marginBottom: '1.5rem', alignItems: 'end' }}><Form submit="Import" onSave={async () => { setResult(await call('POST', `/api/import/${f.id}/run`, { ...body, dry_run: false })); setSaved(true); refresh(); }}><></></Form><Button onClick={() => setResult(undefined)}>Back</Button></div><Rows rows={result.rows} title="Row by row" preview /></>}
    </Page>
  );
}
export function Rows({ rows, title, preview }: { rows: any[]; title: string; preview?: boolean }) {
  if (!rows.length) return null;
  return <Section title={title}><div className="scroll"><table><thead><tr><th className="n">Row</th><th>Name</th><th></th><th>Note</th></tr></thead><tbody>{rows.slice(0, 500).map((r) => <tr key={r.row}><td className="n">{r.row}</td><td>{r.name}</td><td>{r.ok ? <span className="chip done">{preview ? 'Will be added' : 'Added'}</span> : <span className="chip risk">{preview ? 'Will be left out' : 'Left out'}</span>}</td><td className="small">{r.note}</td></tr>)}</tbody></table></div>{rows.length > 500 && <p className="muted">The first 500 of {rows.length} are shown.</p>}</Section>;
}
