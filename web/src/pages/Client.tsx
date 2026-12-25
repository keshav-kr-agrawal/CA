import { useState } from 'react';
import { Link } from 'wouter';
import { send, useData } from '../api.ts';
import { BASIS, day, ENTITY, FLAG, period, PORTAL, rs, SERVICE, SOURCE, STATES, time, TURNOVER, words } from '../format.ts';
import { Download, ActionButton, Check, copy, DocLink, Due, Empty, Form, Input, Loading, Mono, Page, Person, Popup, Section, Select, Status, Text, Uploader, useCan, useMe } from '../ui.tsx';
import { Why } from './WorkList.tsx';
import { blankEntity, ContactFields, contactFrom, EntityEditor, Facts, toInput } from './entity.tsx';
import { NewWork } from './WorkList.tsx';

const LETTER: Record<string, [string, string]> = { draft: ['Draft', 'risk'], sent: ['Sent, not signed', 'wait'], signed: ['Signed', 'done'], on_record: ['Held on record', 'done'] };
const synced = (r: any) => { const s = r?.sync; if (!s) return 'Saved'; const p = [s.tasksOpened && `${s.tasksOpened} tasks opened`, s.moved && `${s.moved} dates moved`, s.cancelled && `${s.cancelled} no longer apply`, s.held && `${s.held} on hold`].filter(Boolean); return p.length ? `Saved. ${p.join(', ')}.` : 'Saved'; };

export function ClientPage({ id }: { id: string }) {
  const can = useCan();
  const { today } = useMe();
  const r = useData(`/api/clients/${id}`);
  const work = useData(`/api/work?group=${id}&slice=open&limit=500`);
  const done = useData(`/api/work?group=${id}&slice=done&limit=50`);
  const [tab, setTab] = useState('work');
  const c = r.data;
  if (!c) return <Page title="Client"><Loading of={r} /></Page>;
  const g = c.group;
  const held = (work.data?.rows ?? []).filter((w: any) => !w.task_id);
  const reasons = [...new Set(held.map((w: any) => w.hold_reason))] as string[];
  const tabs: [string, string][] = [['work', 'Work'], ['entities', `Entities and access to portals`], ['documents', `Documents ${c.documents.length || ''}`], ['messages', `Messages ${c.messages.length || ''}`], ...(c.fees ? [['money', 'Fees'] as [string, string]] : []), ...(can.office ? [['people', 'Contacts, access and data'] as [string, string]] : [])];
  return (
    <Page title={g.name} note={<>CA {g.partner} · manager {g.manager}{g.preparer && ` · prepared by ${g.preparer}`} · client since {day(g.onboarded_on, true)}{g.status !== 'active' && <span className="chip risk"> {g.status === 'exited' ? 'Left the firm' : words(g.status)}</span>}{g.legal_hold_reason && <span className="chip wait"> Legal hold</span>}</>}
      actions={g.status !== 'exited' && <>{can.message && <ActionButton run={async () => copy((await send('POST', `/api/clients/${id}/link`)).url, 'Upload link copied')}>Copy upload link</ActionButton>}{can.assign && <NewWork groupId={id} />}</>}>
      {held.length > 0 && <div className="banner risk"><b>{held.length} filings are on hold:</b> {reasons.join('; ')}. {can.edit && <button className="link" onClick={() => setTab('entities')}>Record what is missing</button>}</div>}
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>

      {tab === 'work' && <>
        <Section title="Open">{!work.data ? <Loading of={work} /> : <WorkTable rows={work.data.rows} today={today} empty="Nothing is open." />}</Section>
        {(done.data?.rows.length ?? 0) > 0 && <Section title="Finished" actions={can.office && <Popup label="Filing record" title="A record of what was filed" kind="quiet">{() => <FilingRecord c={c} today={today} />}</Popup>}><WorkTable rows={done.data!.rows} today={today} empty="" /></Section>}
      </>}
      {tab === 'entities' && <Entities c={c} can={can} id={id} today={today} />}
      {tab === 'documents' && <Section title="Documents" actions={g.status !== 'exited' && <Uploader meta={{ client_group_id: id }} label="Add file" camera />}>{c.documents.length ? <div className="scroll"><table className="stack"><thead><tr><th>File</th><th>For</th><th>Received</th><th>Keep until</th></tr></thead><tbody>{c.documents.map((d: any) => <tr key={d.id}><td><DocLink d={d} /></td><td>{d.task ? <Link href={`/t/${d.task_id}`}>{d.task}</Link> : <span className="muted">Not filed</span>}</td><td>{day(d.received_at, true)} <span className="muted small">{words(d.source)}</span></td><td data-l="Keep until">{day(d.retention_until, true)} <span className="muted small">{d.retention_basis}</span></td></tr>)}</tbody></table></div> : <Empty>No documents yet.</Empty>}</Section>}
      {tab === 'messages' && <Messages c={c} id={id} can={can} />}
      {tab === 'money' && <Money c={c} id={id} today={today} />}
      {tab === 'people' && <People c={c} id={id} can={can} today={today} />}
    </Page>
  );
}

/** A list on the firm's letterhead of what was filed and when, for the client or their bank. */
function FilingRecord({ c, today }: { c: any; today: string }) {
  const [e, setE] = useState(c.entities[0]?.id ?? '');
  const [from, setFrom] = useState(`${Number(today.slice(0, 4)) - (today.slice(5) < '04' ? 1 : 0)}-04-01`);
  const [to, setTo] = useState(today);
  return <><p>Every filing in this time with its due date, the day it was done and its acknowledgement number. Late and open ones are shown too. It is a list, not a certificate.</p>
    {c.entities.length > 1 && <Select label="For" value={e} onChange={(x) => setE(x.target.value)} options={c.entities.map((x: any) => [x.id, x.legal_name])} />}
    <div className="cols"><Input label="Due from" name="from" type="date" value={from} onChange={(x) => setFrom(x.target.value)} /><Input label="Until" name="to" type="date" value={to} onChange={(x) => setTo(x.target.value)} /></div>
    <div className="actions"><a className="btn main" href={`/print/record/${e}?from=${from}&to=${to}`} target="_blank" rel="noreferrer">Open it</a></div></>;
}

function WorkTable({ rows, today, empty }: { rows: any[]; today: string; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className="scroll"><table className="stack"><thead><tr><th>Work</th><th>Entity</th><th>Due date</th><th>Owner</th><th>Status</th></tr></thead><tbody>{rows.map((w) => <tr key={w.id}><td>{w.task_id ? <Link href={`/t/${w.task_id}`}>{w.title}</Link> : w.title} <span className="muted">{period(w.period_key)}</span></td><td>{w.entity_name}{w.registration && <div className="mono small muted">{w.registration}</div>}</td><td data-l="Due"><Due w={w} today={today} year /></td><td data-l="Owner">{w.assignee}</td><td><Status w={w} />{w.is_open && <Why w={w} />}{w.ack_value && <div className="mono small muted">{w.ack_value}</div>}</td></tr>)}</tbody></table></div>;
}

function Entities({ c, can, id, today }: { c: any; can: any; id: string; today: string }) {
  const [draft, setDraft] = useState(() => blankEntity(c.entities[0]?.state ?? 'Maharashtra'));
  const [letter] = c.letters;
  const edit = can.edit && c.group.status !== 'exited';
  return <>
    <Section title="Engagement letter"><div className="panel">
      {letter ? <><p><span className={`chip ${LETTER[letter.status]![1]}`}>{LETTER[letter.status]![0]}</span> {letter.signed_by_name && <>by {letter.signed_by_name}</>} {day(letter.signed_on ?? letter.sent_on, true)}</p>
        <div className="row"><a className="btn plain" href={`/print/letter/${letter.id}`} target="_blank" rel="noreferrer">Open the letter</a>
          {edit && letter.status === 'draft' && <ActionButton run={() => send('POST', `/api/letters/${letter.id}`, { status: 'sent', on: today })} done="Marked as sent">Mark as sent</ActionButton>}
          {edit && ['draft', 'sent'].includes(letter.status) && <Popup label="Record signature" title="Record the signed letter" kind="main">{(close) => <Form after={close} done={synced} onSave={(v) => send('POST', `/api/letters/${letter.id}`, { ...v, status: 'signed' })}><Input label="Signed for the client by" name="signed_by_name" required /><Input label="Date" name="on" type="date" max={today} defaultValue={today} required /><Select label="Signed copy" name="document_id" empty="Not uploaded" options={c.documents.map((d: any) => [d.id, d.filename])} /></Form>}</Popup>}</div></> : <p>None recorded.</p>}
      {edit && !(letter && ['signed', 'on_record'].includes(letter.status)) && <p><Popup label="We already hold a signed letter" title="Letter already held" kind="quiet">{(close) => <Form after={close} done={synced} onSave={(v) => send('POST', `/api/clients/${id}/letters`, { ...v, status: 'on_record' })}><Input label="Signed by" name="signed_by_name" required /><Input label="Date signed" name="signed_on" type="date" max={today} /><p className="small muted">Recorded with your name.</p></Form>}</Popup></p>}
    </div></Section>
    {c.entities.map((e: any) => <EntityCard key={e.id} e={e} c={c} can={can} edit={edit} today={today} />)}
    {edit && <Popup wide label="Add an entity" title="Add an entity">{(close) => <Form submit="Add" done={synced} after={() => { close(); setDraft(blankEntity(draft.state)); }} onSave={() => send('POST', `/api/clients/${id}/entities`, toInput(draft))}><EntityEditor d={draft} set={setDraft} /></Form>}</Popup>}
  </>;
}

function EntityCard({ e, c, can, edit, today }: { e: any; c: any; can: any; edit: boolean; today: string }) {
  const regs = c.registrations.filter((r: any) => r.entity_id === e.id);
  const engaged = c.engagements.filter((g: any) => g.entity_id === e.id && g.status === 'active').map((g: any) => g.type);
  const auths = c.authorisations.filter((a: any) => a.entity_id === e.id);
  const needed: [string, any][] = [...(engaged.includes('gst') ? regs.filter((r: any) => r.type === 'GSTIN' && !r.cancelled_on).map((r: any) => ['gst', r] as [string, any]) : []), ...(engaged.some((s: string) => ['itr', 'tds', 'tax_audit'].includes(s)) ? [['incometax', null] as [string, any]] : []), ...(engaged.includes('tds') ? [['traces', null] as [string, any]] : []), ...(engaged.includes('roc') ? [['mca', null] as [string, any]] : [])];
  const { own } = useMe();
  const flags = Object.keys(FLAG).filter((f) => e.profile[f]);
  const gap = [regs.some((r: any) => r.type === 'GSTIN' && !r.cancelled_on) && !engaged.includes('gst') && 'has a GSTIN but we are not engaged for GST', e.tan && !engaged.includes('tds') && 'has a TAN but we are not engaged for TDS', engaged.includes('gst') && !regs.some((r: any) => r.type === 'GSTIN' && !r.cancelled_on) && 'has no GSTIN recorded, so no GST dates are tracked', engaged.includes('tds') && !['tds_deductor', 'tds_salary', 'tds_non_resident', 'tcs_collector'].some((f) => e.profile[f]) && 'has no TDS facts ticked, so no TDS dates are tracked', engaged.includes('pt') && !regs.some((r: any) => r.type === 'PT') && 'has no professional tax registration recorded, so none is tracked'].filter(Boolean);
  const [profile, setProfile] = useState(e.profile);
  const [showCalendar, setShow] = useState(false);
  return (
    <Section title={<>{e.legal_name} <span className="muted small">{ENTITY[e.entity_type]}{e.status === 'closed' && ', closed'}</span></>} actions={edit && <span className="row">
      <Popup label="Edit" title={e.legal_name} wide>{(close) => <Form after={close} done={synced} onSave={(v) => send('PATCH', `/api/entities/${e.id}`, { ...v, profile: { ...Object.fromEntries(Object.entries(profile).filter(([, x]) => x !== undefined && x !== false)), agm_dates: v.agm ? { ...(e.profile.agm_dates ?? {}), [v.agm_fy]: v.agm } : e.profile.agm_dates }, agm: undefined, agm_fy: undefined })}>
        <div className="cols"><Input label="Legal name" name="legal_name" defaultValue={e.legal_name} required /><Select label="Type" name="entity_type" defaultValue={e.entity_type} options={ENTITY} /><Input label="PAN" name="pan" className="mono" defaultValue={e.pan ?? ''} maxLength={10} /><Input label="TAN" name="tan" className="mono" defaultValue={e.tan ?? ''} maxLength={10} /><Input label="CIN or LLPIN" name="cin" className="mono" defaultValue={e.cin ?? ''} maxLength={21} /><Input label="Incorporated on" name="incorporated_on" type="date" defaultValue={e.incorporated_on ?? ''} /><Select label="State" name="state" defaultValue={e.state} options={STATES.map((s) => [s, s])} /><Select label="Turnover" name="turnover_band" defaultValue={e.turnover_band} options={TURNOVER} /><Input label="Start earlier by (days)" name="extra_lead_days" type="number" min={0} max={180} defaultValue={e.extra_lead_days} hint="For clients whose books always arrive late" /></div>
        <Text label="Address" name="address" defaultValue={e.address ?? ''} rows={2} /><Facts profile={profile} set={setProfile} />
        {['private_limited', 'public_limited', 'opc'].includes(e.entity_type) && <div className="cols"><Select label="AGM for" name="agm_fy" options={[-2, -1, 0].map((n) => { const y = Number(today.slice(0, 4)) + n; const k = `${y}-${String((y + 1) % 100).padStart(2, '0')}`; return [k, `FY ${k}`] as [string, string]; })} defaultValue={`${Number(today.slice(0, 4)) - 1}-${today.slice(2, 4)}`} /><Input label="AGM held on" name="agm" type="date" hint="AOC-4 and MGT-7 run from this date" /></div>}
      </Form>}</Popup></span>}>
      <div className="panel">
        <dl className="facts">
          <dt>PAN</dt><dd>{e.pan ? <Mono>{e.pan}</Mono> : <span className="wait-text">Not recorded</span>}</dd>{e.tan && <><dt>TAN</dt><dd><Mono>{e.tan}</Mono></dd></>}{e.cin && <><dt>CIN / LLPIN</dt><dd><Mono>{e.cin}</Mono></dd></>}
          <dt>State, turnover</dt><dd>{e.state}, {TURNOVER[e.turnover_band]!.toLowerCase()}</dd>
          <dt>Registrations</dt><dd>{regs.length ? regs.map((r: any) => <div key={r.id}>{r.type} <Mono>{r.identifier}</Mono> <span className="muted small">{r.state}{r.scheme && `, ${({ qrmp: 'quarterly', regular: 'monthly', yearly: 'once a year' } as any)[r.scheme] ?? r.scheme}`}{r.cancelled_on && `, cancelled ${day(r.cancelled_on, true)}`}</span> {edit && !r.cancelled_on && <Popup label="Change" title={r.identifier} kind="quiet">{(close) => <Form after={close} done={synced} onSave={(v) => send('PATCH', `/api/registrations/${r.id}`, v)}>{r.type === 'GSTIN' && <Select label="Scheme" name="scheme" defaultValue={r.scheme} options={{ regular: 'Monthly', qrmp: 'Quarterly (QRMP)', composition: 'Composition' }} />}{r.type === 'PT' && <Select label="Files" name="scheme" defaultValue={r.scheme} options={{ regular: 'Monthly', ...(r.state === 'Karnataka' ? { quarterly: 'Every quarter' } : {}), ...(r.state === 'Maharashtra' ? { yearly: 'Once a year' } : {}) }} />}<Input label="Cancelled on" name="cancelled_on" type="date" /></Form>}</Popup>}</div>) : 'None'}</dd>
          <dt>Engaged for</dt><dd>{engaged.map((s: string) => SERVICE[s]).join(', ') || <span className="wait-text">Nothing, so no work is tracked</span>}{gap.length > 0 && <p className="wait-text small">This entity {gap.join(' and ')}.</p>}</dd>
          {e.profile.own?.length > 0 && <><dt>Our own work</dt><dd>{own.filter((w) => e.profile.own.includes(w.code)).map((w) => w.name).join(', ')}</dd></>}
          {flags.length > 0 && <><dt>Facts</dt><dd>{flags.map((f) => FLAG[f]).join(', ')}</dd></>}{e.extra_lead_days > 0 && <><dt>Starts earlier</dt><dd>{e.extra_lead_days} days</dd></>}
          {c.overrides.filter((o: any) => o.entity_id === e.id).map((o: any) => <span key={o.id} style={{ display: 'contents' }}><dt>Exception</dt><dd>{o.rule_code}: {o.excluded ? 'not tracked' : `${o.lead_days} days before the statutory date`}. {o.reason} ({o.created_by_name})</dd></span>)}
        </dl>
        <h3>Authorised to act on</h3>
        <ul className="plain-list">{needed.map(([p, r]) => { const a = auths.find((x: any) => x.portal === p && (p !== 'gst' || x.registration_id === r.id)); const expired = a?.expires_on && a.expires_on < today; return <li key={p + (r?.id ?? '')} className="between"><span>{PORTAL[p]} {r && <Mono>{r.identifier}</Mono>}</span>{a && !expired ? <span className="row"><span className="small muted">{a.authorised_by_name}, {day(a.authorised_on, true)}{a.expires_on && `, until ${day(a.expires_on, true)}`}</span>{edit && <ActionButton kind="quiet" run={() => send('POST', `/api/authorisations/${a.id}/withdraw`)} done={synced}>Withdrawn</ActionButton>}</span> : <span className="row"><span className="chip risk">{expired ? 'Expired' : 'Not recorded'}</span>{edit && <Popup label="Record" title={`${PORTAL[p]} authorisation`}>{(close) => <Form after={close} done={synced} onSave={(v) => send('POST', `/api/entities/${e.id}/authorisations`, { ...v, portal: p, registration_id: r?.id })}><Input label="Given by" name="authorised_by_name" required /><div className="cols"><Input label="On" name="authorised_on" type="date" max={today} defaultValue={today} required /><Input label="Valid until" name="expires_on" type="date" /></div><Input label="Where the login is kept" name="credential_reference" hint="A pointer such as a password-manager entry. Never the password." /></Form>}</Popup>}</span>}</li>; })}{!needed.length && <li className="muted">No portal is needed for this work.</li>}</ul>
        <div className="row" style={{ marginTop: '.8rem' }}>
          <button className="link" onClick={() => setShow(!showCalendar)}>{showCalendar ? 'Hide' : 'Show'} the next twelve months</button>
          {edit && <><Popup label="Services" title={`What we do for ${e.legal_name}`} kind="quiet">{(close) => <Form after={close} done="Saved" onSave={async (v) => { for (const s of Object.keys(SERVICE)) { const on = v.s.includes(s); if (on !== engaged.includes(s)) await send('POST', `/api/entities/${e.id}/services`, { type: s, active: on }); } }}><div className="checks">{Object.entries(SERVICE).map(([k, l]) => <Check key={k} name="s" value={k} data-list="1" label={l} defaultChecked={engaged.includes(k)} />)}</div></Form>}</Popup>
            <Popup label="Add registration" title="Add a registration" kind="quiet">{(close) => <Form after={close} done={synced} onSave={(v) => send('POST', `/api/entities/${e.id}/registrations`, v)}><Select label="Type" name="type" options={{ GSTIN: 'GSTIN', PT: 'Professional tax', IEC: 'IEC', 'S&E': 'Shop and establishment', OTHER: 'Other' }} /><Input label="Number" name="identifier" className="mono" required /><div className="cols"><Select label="Files" name="scheme" empty="Does not apply" options={{ regular: 'Monthly', qrmp: 'GST, quarterly (QRMP)', composition: 'GST, composition', quarterly: 'Professional tax, every quarter (Karnataka)', yearly: 'Professional tax, once a year (Maharashtra)' }} /><Select label="State" name="state" empty="From the GSTIN" options={STATES.map((s) => [s, s])} /></div><Input label="Registered on" name="registered_on" type="date" /></Form>}</Popup></>}
        </div>
        {showCalendar && <Calendar id={e.id} regs={regs} can={can} />}
      </div>
    </Section>
  );
}

function Calendar({ id, regs, can }: { id: string; regs: any[]; can: any }) {
  const r = useData(`/api/entities/${id}/calendar`);
  if (!r.data) return <Loading of={r} />;
  return <div className="scroll" style={{ marginTop: '.8rem' }}><table><thead><tr><th>Due</th><th>Internal</th><th>What</th><th></th></tr></thead><tbody>{r.data.map((d: any, i: number) => <tr key={i} className={d.engaged ? '' : 'muted'}><td className="nowrap">{day(d.statutory_due, true)}{d.extended && <span className="chip"> Extended</span>}</td><td className="nowrap">{day(d.internal_due)}</td><td>{d.name}, {period(d.period)} {d.registration_id && <Mono>{regs.find((x) => x.id === d.registration_id)?.identifier}</Mono>}{!d.engaged && ' (not engaged)'}</td><td>{can.approve && d.engaged && <Popup label="Exception" title={`${d.name} for this client`} kind="quiet">{(close) => <Form after={close} done={synced} onSave={(v) => send('POST', `/api/entities/${id}/overrides`, { ...v, rule_code: d.code })}><Input label="Internal date, days before statutory" name="lead_days" type="number" min={0} max={180} hint="Leave empty for the usual" /><Check name="excluded" label="Do not track this for this client" /><Input label="Why" name="reason" required /></Form>}</Popup>}</td></tr>)}</tbody></table></div>;
}

function Messages({ c, id, can }: { c: any; id: string; can: any }) {
  const address = useData(can.office ? `/api/clients/${id}/address` : null).data?.address;
  return <Section title="Messages" actions={can.message && <span className="row">
    <Popup label="Record a call or message" title="Record what was said">{(close) => <Form after={close} done="Recorded" onSave={(v) => send('POST', `/api/clients/${id}/messages`, v)}><div className="cols"><Select label="By" name="channel" options={{ phone: 'Phone', whatsapp: 'WhatsApp', email: 'Email' }} /><Select label="Direction" name="direction" options={{ in: 'They contacted us', out: 'We called them' }} /></div><Text label="What was said" name="body" required /></Form>}</Popup>
    <Popup label="Write" title="Write to the client" kind="main">{(close) => <Form submit="Queue message" after={close} done={<>Queued. <Link href="/chase?tab=outbox">Outbox</Link></>} onSave={(v) => send('POST', `/api/clients/${id}/messages`, v)}><div className="cols"><Select label="To" name="contact_id" options={c.contacts.map((x: any) => [x.id, x.name])} /><Select label="By" name="channel" options={{ whatsapp: 'WhatsApp', email: 'Email' }} /></div><Input label="Subject" name="subject" hint="Email only" /><Text label="Message" name="body" rows={5} required hint="Leave out PAN, bank and tax figures. This can show on a lock screen." /></Form>}</Popup></span>}>
    {address && <p className="small muted">Mail sent to <Mono>{address}</Mono> is filed here with its attachments. <button className="link" onClick={() => copy(address, 'Address copied')}>Copy</button></p>}
    {c.messages.length ? c.messages.map((m: any) => <div key={m.id} className={`message ${m.direction}`}><div className="small muted">{m.direction === 'in' ? 'Received' : m.status === 'to_send' ? 'Waiting to be sent' : m.status === 'failed' ? 'Not sent' : 'Sent'} by {m.channel}, {time(m.sent_at ?? m.created_at)}{m.sent_by_name && `, ${m.sent_by_name}`}{m.read_at && `, link opened ${time(m.read_at)}`}</div>{m.subject && <b>{m.subject}{'\n'}</b>}{m.body}{m.document_ids.length > 0 && `\n(${m.document_ids.length} attachments, under Documents)`}</div>) : <Empty>No messages yet.</Empty>}
  </Section>;
}

function Money({ c, id, today }: { c: any; id: string; today: string }) {
  return <><Section title="Fee arrangement" actions={<Popup label="Add" title="Add a fee">{(close) => <Form after={close} onSave={(v) => send('POST', `/api/clients/${id}/fees`, { description: v.description, basis: v.basis, amount_paise: Math.round(v.amount * 100), starts_on: v.starts_on })}><Input label="For" name="description" required /><div className="cols"><Input label="Amount (Rs)" name="amount" type="number" min={0} step="any" required /><Select label="Basis" name="basis" options={BASIS} /></div><Input label="From" name="starts_on" type="date" defaultValue={today} required /></Form>}</Popup>}>{c.fees.length ? <ul className="plain-list panel">{c.fees.map((f: any) => <li key={f.id} className="between"><span>{f.description} <span className="muted small">from {day(f.starts_on, true)}{f.ends_on && ` to ${day(f.ends_on, true)}`}</span></span><span className="row">{rs(f.amount_paise)} {BASIS[f.basis]}{!f.ends_on && <Popup label="End" title={`End this fee`} kind="quiet">{(close) => <Form submit="End it" after={close} done="Saved" onSave={(v) => send('POST', `/api/fees/${f.id}/end`, v)}><p>To change the amount, end this fee and add the new one. What was billed stays as it is.</p><Input label="Last day" name="ends_on" type="date" min={f.starts_on} defaultValue={today < f.starts_on ? f.starts_on : today} required /></Form>}</Popup>}</span></li>)}</ul> : <Empty>No fee recorded.</Empty>}</Section>
    <Section title="Invoices" actions={<Link href="/billing">Billing</Link>}>{c.invoices.length ? <div className="scroll"><table><thead><tr><th>Number</th><th>Date</th><th className="n">Total</th><th className="n">Outstanding</th></tr></thead><tbody>{c.invoices.map((i: any) => <tr key={i.id}><td><a href={`/print/invoice/${i.id}`} target="_blank" rel="noreferrer">{i.number ?? 'Draft'}</a>{i.status === 'cancelled' && ' (cancelled)'}</td><td>{day(i.issued_on, true)}</td><td className="n">{rs(i.total_paise)}</td><td className="n">{i.status === 'sent' ? rs(i.balance_paise) : ''}{i.status === 'sent' && i.balance_paise > 0 && i.days_over > 0 && <span className="risk-text small"> {i.days_over} days late</span>}</td></tr>)}</tbody></table></div> : <Empty>No invoices.</Empty>}</Section></>;
}

function People({ c, id, can, today }: { c: any; id: string; can: any; today: string }) {
  const g = c.group;
  const gone = g.status === 'exited';
  return <>
    <Section title="Contacts" actions={!gone && can.edit && <Popup wide label="Add contact" title="Add a contact">{(close) => <Form after={close} onSave={(v) => send('POST', `/api/clients/${id}/contacts`, contactFrom(v))}><ContactFields /></Form>}</Popup>}>{c.contacts.length ? <ul className="plain-list panel">{c.contacts.map((x: any) => <li key={x.id} className="between"><span><b>{x.name}</b> <span className="muted">{x.role}</span><div className="small">{[x.phone, x.whatsapp && `WhatsApp ${x.whatsapp}`, x.email].filter(Boolean).join(' · ')}</div><div className="small muted">{Object.keys(x.consent).length ? `Agreed to ${Object.keys(x.consent).map((k) => (k === 'email' ? 'email' : 'WhatsApp')).join(' and ')}` : 'Has not agreed to be messaged'}</div></span>{can.edit && <Popup wide label="Edit" title={x.name}>{(close) => <Form after={close} onSave={(v) => send('PATCH', `/api/contacts/${x.id}`, contactFrom(v))}><ContactFields c={x} /></Form>}</Popup>}</li>)}</ul> : <Empty>Nobody to write to yet.</Empty>}</Section>
    <Section title="Who can see this client" actions={can.share && <Popup label="Give or remove access" title="Access for one person">{(close) => <Form after={close} done="Saved" onSave={(v) => send('POST', `/api/clients/${id}/access`, v)}><Person name="user_id" required /><Select label="Access" name="mode" options={{ allow: 'Give access', deny: 'Block, whatever their role allows', none: 'Back to normal' }} /><Input label="Reason" name="reason" required /><Input label="Until" name="expires_on" type="date" min={today} /></Form>}</Popup>}><div className="panel"><p>{g.partner} and {g.manager}, every admin, and anyone with open work here for as long as they have it. {can.share ? '' : 'An admin can change this.'}</p>{c.access.length > 0 && <ul className="plain-list">{c.access.map((a: any) => <li key={a.id}><b>{a.name}</b> {a.mode === 'allow' ? 'has been given access' : 'is blocked'}: {a.reason} <span className="muted small">({a.granted_by_name}{a.expires_at && `, until ${day(a.expires_at, true)}`})</span></li>)}</ul>}</div></Section>
    <Section title="Who runs this client" actions={!gone && can.share && <Popup label="Hand over" title="Hand this client over">{(close) => <Form after={close} done="Handed over, with the open work" onSave={(v) => send('PATCH', `/api/clients/${id}`, { primary_partner_id: v.p, primary_manager_id: v.m, default_preparer_id: v.d || null })}><Person label="CA in charge" name="p" roles={['partner', 'principal']} defaultValue={g.primary_partner_id} required /><Person label="Manager" name="m" roles={['manager', 'partner', 'principal']} defaultValue={g.primary_manager_id} required /><Person label="Prepared by" name="d" defaultValue={g.default_preparer_id} empty="Same as manager" /><p className="small muted">Open work moves with the client. The previous manager loses access straight away.</p></Form>}</Popup>}><dl className="facts panel"><dt>CA in charge</dt><dd>{g.partner}</dd><dt>Manager</dt><dd>{g.manager}</dd><dt>Prepared by</dt><dd>{g.preparer ?? g.manager}</dd><dt>Came through</dt><dd>{SOURCE[g.source]} {g.referred_by ?? g.referrer_name}</dd></dl></Section>
    <Section title="Personal data"><div className="panel">
      <dl className="facts"><dt>Our role</dt><dd>{{ both: 'Fiduciary for the relationship, processor for data inside their books', fiduciary: 'Data fiduciary', processor: 'Data processor' }[g.data_posture as string]}</dd><dt>Privacy notice</dt><dd>{c.privacy[0] ? `Version ${c.privacy[0].version} accepted by ${c.privacy[0].accepted_by_name}, ${day(c.privacy[0].accepted_at, true)}` : <span className="wait-text">Not accepted yet</span>}</dd>{g.legal_hold_reason && <><dt>Legal hold</dt><dd>{g.legal_hold_reason}</dd></>}</dl>
      <div className="row" style={{ marginTop: '.8rem' }}>{can.edit && <Popup label="Record acceptance" title="Privacy notice accepted">{(close) => <Form after={close} onSave={(v) => send('POST', `/api/clients/${id}/privacy`, v)}><Input label="Accepted by" name="accepted_by_name" required /><Select label="How" name="channel" options={{ email: 'Email', whatsapp: 'WhatsApp', paper: 'Paper', 'in person': 'In person' }} /></Form>}</Popup>}
        {can.export && <Download href={`/api/clients/${id}/export`}>Export everything</Download>}{can.share && <Popup label={g.legal_hold_reason ? 'Lift legal hold' : 'Legal hold'} title="Legal hold">{(close) => <Form after={close} onSave={(v) => send('POST', `/api/clients/${id}/hold`, { reason: g.legal_hold_reason ? null : v.reason })}>{g.legal_hold_reason ? <p>Documents will again be deleted when their retention period ends.</p> : <Input label="Reason" name="reason" required hint="Nothing of theirs is deleted while a hold is in place." />}</Form>}</Popup>}
        {!gone && can.message && <Popup label="Cancel upload link" title="Cancel the upload link">{(close) => <Form submit="Cancel the link" after={close} done="The old link no longer works" onSave={() => send('POST', `/api/clients/${id}/link/revoke`)}><p>Use this if the link reached someone it should not have. It stops working at once. The next reminder carries a new one.</p></Form>}</Popup>}
        {!gone && can.share && <Popup label="Client is leaving" title={`${g.name} is leaving`} kind="danger">{(close) => <Form submit="Close the client" kind="danger" after={close} done="Client closed" onSave={(v) => send('POST', `/api/clients/${id}/exit`, v)}><p>Unstarted work is cancelled, upload links stop working and portal authorisations are marked withdrawn. Documents are kept until the law allows them to go, then deleted with a record. Export first if the client wants a copy.</p><Text label="Why" name="reason" required /></Form>}</Popup>}</div>
    </div></Section>
  </>;
}
