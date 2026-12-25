import { useState } from 'react';
import { call, refresh, send, useData } from '../api.ts';
import { day, plural, SERVICE, STATES, time, words } from '../format.ts';
import { act, ActionButton, Button, Check, ClientPick, copy, count, Dialog, Download, Empty, Form, Input, Loading, Mono, Page, Person, Popup, Section, Select, Text, useCan, useMe } from '../ui.tsx';
import { RecoveryCodes } from './SignIn.tsx';

const ROLES: Record<string, [string, string]> = { principal: ['Admin', 'Full access to every client and every setting. A firm can have as many as it needs.'], partner: ['CA / Partner', 'Sees only their own clients, with fees and sign-offs.'], manager: ['Manager', 'Sees only the clients they run. Assigns and reviews. No fees.'], article: ['Article assistant', 'Sees only the work assigned to them.'], admin: ['Front desk', 'Sees all clients for documents, billing and DSC.'] };

export function Settings() {
  const can = useCan();
  const [tab, setTab] = useState(new URLSearchParams(location.search).get('tab') ?? (can.admin ? 'people' : 'me'));
  const tabs: [string, string][] = [...(can.admin ? ([['people', 'People'], ['firm', 'Firm'], ['messages', 'Messages'], ['security', 'Security'], ['data', 'Data protection'], ['audit', 'Audit log']] as [string, string][]) : []), ...(can.dates ? ([['work', 'Types of work']] as [string, string][]) : []), ['me', 'My sign-in']];
  return <Page title={can.admin ? 'Settings' : 'My account'}><div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === 'people' && <People />}{tab === 'firm' && <Firm />}{tab === 'messages' && <Messages />}{tab === 'security' && <Security />}{tab === 'data' && <Data />}{tab === 'audit' && <Audit />}{tab === 'work' && <Types />}{tab === 'me' && <Mine />}</Page>;
}

/** One switch per permission. Left alone, a person can do what their role does. */
function Permissions({ u }: { u: any }) {
  const all = useData<Record<string, string>>('/api/permissions').data;
  if (!all) return null;
  return <fieldset><legend>What they may do</legend>{u.roles?.includes('principal') ? <p className="small muted">An admin can do everything. These switches count only if you take the admin role away.</p> : <p className="small muted">Only admins see and change this. It takes effect at once.</p>}
    <div className="perms">{Object.entries(all).map(([k, label]) => <label key={k}><span>{label}</span><select name={`p_${k}`} defaultValue={u.overrides?.[k] === undefined ? '' : String(u.overrides[k])}><option value="">{u.role_perms ? `As their role: ${u.role_perms.includes(k) ? 'yes' : 'no'}` : 'As their role'}</option><option value="true">Yes</option><option value="false">No</option></select></label>)}</div></fieldset>;
}
const changes = (u: any): string[] => Object.entries(u.overrides ?? {}).filter(([k, v]) => v !== u.role_perms.includes(k)).map(([k]) => k);

function UserFields({ u = {} as any }) {
  return <><div className="cols"><Input label="Name" name="name" defaultValue={u.name} required /><Input label="Email" name="email" type="email" defaultValue={u.email} required /><Input label="Phone" name="phone" type="tel" defaultValue={u.phone ?? ''} /><Input label="Designation" name="designation" defaultValue={u.designation ?? ''} /><Input label="ICAI membership no." name="icai_membership_no" defaultValue={u.icai_membership_no ?? ''} pattern="\d{6}" /><Input label="Joined" name="date_of_joining" type="date" defaultValue={u.date_of_joining ?? ''} /><Input label="Hours a week" name="hours" type="number" min={0} max={100} defaultValue={(u.weekly_capacity_minutes ?? 2400) / 60} /><Input label="Hourly rate (Rs)" name="rate" type="number" min={0} step="any" defaultValue={(u.hourly_rate_paise ?? 0) / 100} hint="For valuing work" /></div>
    <div className="field"><span>Roles</span><span className="checks">{Object.entries(ROLES).map(([k, [l, h]]) => <Check key={k} name="roles" value={k} data-list="1" label={l} hint={h} defaultChecked={(u.roles ?? ['article']).includes(k)} />)}</span></div><Check name="any_network" label="May work from outside the office" hint="Counts only if you limit sign-in to your office addresses, under Security." defaultChecked={u.any_network} /><Permissions u={u} /></>;
}
const userBody = ({ hours, rate, ...v }: any) => ({ ...Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('p_'))), overrides: Object.fromEntries(Object.entries(v).filter(([k, x]) => k.startsWith('p_') && x !== '').map(([k, x]) => [k.slice(2), x === 'true'])), weekly_capacity_minutes: Math.round((hours ?? 40) * 60), hourly_rate_paise: Math.round((rate ?? 0) * 100) });

function People() {
  const r = useData('/api/users');
  const labels = useData<Record<string, string>>('/api/permissions').data ?? {};
  const { user } = useMe();
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  if (!r.data) return <Loading of={r} />;
  return <><Section title="People" actions={<Popup wide label="Add person" title="Add a person" kind="main">{(close) => <Form after={close} onSave={async (v) => { const x = await send('POST', '/api/users', userBody(v)); setLink({ name: v.name, url: x.setup_link }); }}><UserFields /></Form>}</Popup>}>
    <p className="note">Admins have full access. Everyone else has the limits of their role, and an admin can switch any permission on or off for one person.</p><div className="scroll"><table className="stack"><thead><tr><th>Name</th><th>Roles and changes</th><th>Sign-in</th><th></th></tr></thead><tbody>{r.data.map((u: any) => <tr key={u.id}><td><b>{u.name}</b><div className="small muted">{u.designation} {u.email}</div></td><td>{u.roles.map((x: string) => ROLES[x]![0]).join(', ')}{u.status === 'active' && !u.roles.includes('principal') && changes(u).map((k) => <div key={k} className="small muted">{u.overrides[k] ? 'Also: ' : 'Not: '}{labels[k]?.toLowerCase()}</div>)}</td><td className="small">{u.status === 'left' ? `Left ${day(u.left_on, true)}` : !u.has_password ? <span className="wait-text">Has not set a password</span> : <>{u.mfa_enrolled ? 'Two-step on' : <span className="wait-text">Two-step not set up</span>}{u.last_login_at && <div className="muted">last {time(u.last_login_at)}</div>}</>}</td>
      <td>{u.status === 'active' && <span className="row"><Popup wide label="Edit" title={u.name}>{(close) => <Form after={close} done="Saved" onSave={(v) => send('PATCH', `/api/users/${u.id}`, userBody(v))}><UserFields u={u} /></Form>}</Popup><Popup label="Reset" title={`Reset sign-in for ${u.name}`}>{(close) => <Form submit="Sign out everywhere and get a link" after={close} onSave={async (v) => { const x = await send('POST', `/api/users/${u.id}/reset`, v); setLink({ name: u.name, url: x.setup_link }); }}><Check name="authenticator" label="They have lost their authenticator too" hint="Make sure it is really them before ticking this" /></Form>}</Popup>{u.id !== user.id && <Popup label="Mark as left" title={`${u.name} has left`} kind="quiet">{(close) => <Form submit="End access now" kind="danger" after={close} done={(x) => `Access ended. ${x.tasks_moved} tasks and ${x.tokens_moved} DSC tokens moved.`} onSave={(v) => send('POST', `/api/users/${u.id}/leave`, v)}><p>They are signed out at once. Their open work, clients and tokens go to one person, who can pass them on. Everything they did stays on record.</p><Person label="Hand over to" name="hand_to" required /></Form>}</Popup>}</span>}</td></tr>)}</tbody></table></div></Section>
    {link && <Dialog title={`Send this to ${link.name}`} onClose={() => setLink(null)}><p>They choose a password with this link. It works once and expires in 72 hours. Send it to them privately.</p><p className="message mono small">{link.url}</p><div className="actions"><Button kind="main" onClick={() => copy(link.url)}>Copy</Button></div></Dialog>}</>;
}

function Firm() {
  const r = useData('/api/firm');
  if (!r.data) return <Loading of={r} />;
  const f = r.data.firm;
  return <div style={{ maxWidth: '46rem' }}><Logo now={r.data.logo} /><Form done="Saved" onSave={(v) => send('PATCH', '/api/firm', { ...v, contact_phone: undefined, bank_details: undefined, upi_id: undefined, sac: undefined, weekend: undefined, weekend_days: v.weekend.map(Number), settings: { contact_phone: v.contact_phone, bank_details: v.bank_details, upi_id: v.upi_id, sac: v.sac } })}>
    <div className="cols"><Input label="Firm name" name="legal_name" defaultValue={f.legal_name} required /><Input label="ICAI firm registration no." name="frn" defaultValue={f.frn ?? ''} /><Input label="PAN" name="pan" defaultValue={f.pan ?? ''} className="mono" /><Input label="GSTIN" name="gstin" defaultValue={f.gstin ?? ''} className="mono" hint="Leave empty if not registered. No GST is charged then." /><Select label="State" name="state" defaultValue={f.state} options={STATES.map((s) => [s, s])} /><Input label="Phone clients can call" name="contact_phone" defaultValue={f.settings.contact_phone ?? ''} /></div>
    <Text label="Address" name="address" defaultValue={f.address ?? ''} rows={2} /><Text label="Bank details for invoices" name="bank_details" defaultValue={f.settings.bank_details ?? ''} />
    <div className="cols"><Input label="UPI ID" name="upi_id" defaultValue={f.settings.upi_id ?? ''} placeholder="yourfirm@bank" autoCapitalize="none" hint="Puts a payment code on each invoice, with the amount and invoice number filled in" /><Input label="SAC on invoices" name="sac" defaultValue={f.settings.sac ?? ''} placeholder="9982" inputMode="numeric" hint="Use the 6-digit code if your turnover requires it" /></div>
    <div className="cols"><Input label="Internal date, days before statutory" name="lead_days" type="number" min={0} max={60} defaultValue={f.lead_days} /><div className="field"><span>Weekly off</span><span className="row">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <Check key={d} name="weekend" value={i} data-list="1" label={d} defaultChecked={f.weekend_days.includes(i)} />)}</span></div></div>
    <Check name="restrict_partners" label="A CA cannot see another CA's clients" hint="ICAI's confidentiality rule applies inside the firm. Leave this on unless everyone has agreed. For one person, use the switches under People." defaultChecked={f.restrict_partners} /><Check name="front_desk_sees_all" label="The front desk can see every client" defaultChecked={f.front_desk_sees_all} /><Check name="mfa_required" label="Everyone signs in with an authenticator code" defaultChecked={f.mfa_required} />
  </Form></div>;
}

/** Made small enough to print well and load at once, whatever was chosen. */
function Logo({ now }: { now: string | null }) {
  const pick = async (f?: File) => {
    if (!f) return;
    await act(async () => {
      const img = await createImageBitmap(f).catch(() => { throw new Error('That file is not a picture this browser can open'); });
      const k = Math.min(1, 480 / img.width, 200 / img.height);
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      await send('POST', '/api/firm/logo', { image: c.toDataURL('image/png').split(',')[1] });
    }, 'Logo saved');
  };
  return <div className="logo-box"><div className="slot">{now ? <img src={now} alt="Your logo" /> : 'No logo yet'}</div><div><div className="row"><label className="btn plain">{now ? 'Change logo' : 'Add a logo'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} /></label>{now && <ActionButton kind="quiet" run={() => send('POST', '/api/firm/logo', { image: null })} done="Logo removed">Remove</ActionButton>}</div><p className="small muted">On invoices, letters, and the pages your clients open.</p></div></div>;
}

function Messages() {
  const r = useData('/api/firm');
  const t = useData('/api/message-templates');
  if (!r.data || !t.data) return <Loading of={r.data ? t : r} />;
  const c = r.data.firm.settings.chase ?? {};
  return <div style={{ maxWidth: '46rem' }}><Section title="Automatic reminders"><Form done="Saved" onSave={(v) => send('PATCH', '/api/firm', { settings: { chase: { enabled: v.enabled, every_days: v.every_days, max_reminders: v.max_reminders } } })}><Check name="enabled" label="Remind clients about missing documents by itself" hint="Starts only after someone has asked once. WhatsApp reminders wait in the outbox for one tap." defaultChecked={!!c.enabled} /><div className="cols"><Input label="Every (days)" name="every_days" type="number" min={1} max={60} defaultValue={c.every_days ?? 4} required /><Input label="At most (times)" name="max_reminders" type="number" min={1} max={30} defaultValue={c.max_reminders ?? 5} required /></div></Form></Section>
    <Section title="Wording"><p className="note">Words in braces are filled in. Keep PAN, bank details and tax figures out: these show on lock screens.</p><Form done="Saved" onSave={(v) => send('PATCH', '/api/firm', { settings: { templates: v } })}>{[['chase', 'Documents needed'], ['approval', 'Approval asked for'], ['filed', 'Return filed'], ['invoice', 'Invoice raised'], ['fee', 'Fee due'], ['notice', 'Notice received']].map(([k, l]) => <Text key={k} label={l!} name={k!} defaultValue={t.data[k!]} rows={7} required />)}</Form></Section></div>;
}

function Data() {
  const r = useData('/api/firm');
  if (!r.data) return <Loading of={r} />;
  const k = r.data.firm.settings.retention ?? {};
  return <div style={{ maxWidth: '46rem' }}>
    <Section title="How long documents are kept"><p className="note">Each document is kept until the latest of the clocks that apply to it. Nothing can be deleted sooner. After a client leaves and the time is up, a daily job deletes it and records that it did.</p>{!k.confirmed_by && <div className="banner">These periods have not been confirmed by the firm. The seven years for audit papers comes from SQC 1. Check the other two against the current Acts.</div>}
      <Form done="Saved" onSave={(v) => send('PATCH', '/api/firm', { settings: { retention: v } })}><div className="cols"><Input label="Audit papers (years)" name="audit_years" type="number" min={7} max={30} defaultValue={k.audit_years ?? 7} required /><Input label="GST records (months)" name="gst_months" type="number" min={72} max={360} defaultValue={k.gst_months ?? 72} required hint="From the annual return date" /><Input label="Income tax records (years)" name="income_tax_years" type="number" min={6} max={30} defaultValue={k.income_tax_years ?? 8} required hint="From the end of the period" /></div><Input label="Confirmed by" name="confirmed_by" defaultValue={k.confirmed_by ?? ''} /></Form></Section>
    <Section title="Privacy notice" actions={<Popup wide label="Publish a new version" title="New privacy notice">{(close) => <Form submit="Publish" after={close} onSave={(v) => send('POST', '/api/privacy-notices', v)}><Text label="Notice" name="body" rows={16} required defaultValue={r.data.notices[0]?.body ?? ''} hint="Say what you collect, why, how long you keep it, and how to withdraw consent. Have your adviser check it." /></Form>}</Popup>}>{r.data.notices.length ? <ul className="plain-list panel">{r.data.notices.map((n: any) => <li key={n.id}><details><summary>Version {n.version}, {day(n.published_at, true)}, {n.published_by_name}</summary><div className="message">{n.body}</div></details></li>)}</ul> : <Empty>None published. Clients cannot accept a notice until there is one.</Empty>}</Section>
    <Section title="Where the data is"><p>Hosted in: <b>{r.data.region}</b></p></Section>
    <Section title="Daily jobs">{r.data.jobs.length ? <div className="scroll"><table><tbody>{r.data.jobs.map((j: any) => <tr key={j.job + j.day}><td>{day(j.day)}</td><td>{words(j.job)}</td><td className="small mono">{j.finished_at ? JSON.stringify(j.result) : 'Did not finish'}</td></tr>)}</tbody></table></div> : <Empty>None have run yet.</Empty>}</Section></div>;
}

function Audit() {
  const [f, set] = useState<Record<string, string>>({});
  const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const r = useData(`/api/audit?${q}`);
  const v = useData('/api/audit/verify').data;
  const { people } = useMe();
  return <><div className="banner" style={v && !v.broken_at && !v.last_full?.broken_at ? { borderColor: 'var(--done)', background: 'var(--done-soft)' } : undefined}>{!v ? 'Checking the log…' : (v.broken_at ?? v.last_full?.broken_at) ? <b className="risk-text">The log has been altered. The first broken entry is number {v.broken_at ?? v.last_full.broken_at}.</b> : <>{count(v.entries)} entries, unbroken{v.entries > 20000 && ' in the latest 20,000'}.{v.last_full && ` All ${count(v.last_full.entries)} up to ${time(v.last_full.checked_at)} were checked in full.`} Latest seal: <Mono>{v.head.slice(0, 16)}…</Mono> Keep a copy of this outside the system now and then: it proves the log up to today. <ActionButton kind="quiet" run={async () => { await call('GET', '/api/audit/verify?full=1'); refresh(); }} done="Every entry checked">Check every entry now</ActionButton></>}</div>
    <div className="filters"><select aria-label="Person" value={f.user ?? ''} onChange={(e) => set({ ...f, user: e.target.value })}><option value="">Anyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><ClientPick label="" placeholder="Any client" onPick={(c) => set({ ...f, group: c?.id ?? '' })} /><input type="date" aria-label="From" value={f.from ?? ''} onChange={(e) => set({ ...f, from: e.target.value })} /><input type="date" aria-label="To" value={f.to ?? ''} onChange={(e) => set({ ...f, to: e.target.value })} /><Download href={`/api/audit.csv?${q}`}>Download</Download></div>
    {!r.data ? <Loading of={r} /> : <div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Client</th><th>From</th></tr></thead><tbody>{r.data.map((l: any) => <tr key={l.id}><td className="nowrap">{time(l.created_at)}</td><td>{l.actor}</td><td>{words(l.action)} <span className="muted">{l.object_type.replaceAll('_', ' ')}{l.changed && `: ${l.changed.join(', ').replaceAll('_', ' ')}`}</span>{l.detail && <div className="small mono muted">{JSON.stringify(l.detail)}</div>}</td><td>{l.group_name}</td><td className="small mono">{l.ip}</td></tr>)}</tbody></table></div>}</>;
}

function Types() {
  const r = useData('/api/templates');
  if (!r.data) return <Loading of={r} />;
  return <><div className="between"><p className="note">The checklist and estimate that new work of each type starts with. Changes do not touch work already open.</p><NewType /></div><div className="scroll"><table className="stack"><thead><tr><th>Type</th><th>Documents asked for</th><th className="n">Estimate</th><th></th></tr></thead><tbody>{r.data.map((t: any) => <tr key={t.id}><td><b>{t.title}</b><div className="small muted">{[t.requires_signer && 'partner signs', t.requires_udin && 'UDIN', t.needs_verification && 'needs verification'].filter(Boolean).join(', ')}</div></td><td className="small">{t.checklist.map((c: any) => c.label + (c.required ? '' : ' (optional)')).join(', ') || 'None'}</td><td className="n">{t.estimate_minutes} min</td><td><Popup label="Edit" title={t.title}>{(close) => <Form after={close} done="Saved" onSave={(v) => send('PATCH', `/api/templates/${t.id}`, { estimate_minutes: v.estimate_minutes, requires_signer: v.requires_signer, checklist: v.list.split('\n').map((l: string) => l.trim()).filter(Boolean).map((l: string) => ({ label: l.replace(/\s*\(optional\)$/i, ''), required: !/\(optional\)$/i.test(l) })) })}><Text label="Documents, one per line" name="list" rows={7} defaultValue={t.checklist.map((c: any) => c.label + (c.required ? '' : ' (optional)')).join('\n')} hint="End a line with (optional) if review can go ahead without it" /><Input label="Usual time (minutes)" name="estimate_minutes" type="number" min={0} defaultValue={t.estimate_minutes} required /><Check name="requires_signer" label="A partner signs off after review" defaultChecked={t.requires_signer} /></Form>}</Popup></td></tr>)}</tbody></table></div></>;
}

const listOf = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => ({ label: l.replace(/\s*\(optional\)$/i, ''), required: !/\(optional\)$/i.test(l) }));
/** A type of work the firm makes up: on request, or repeating for a set of clients. */
function NewType() {
  const { today } = useMe();
  const can = useCan();
  const [repeat, setRepeat] = useState('');
  const [who, setWho] = useState('chosen');
  return <Popup label="Add a type of work" title="Add a type of work" kind="main" wide>{(close) => <Form submit="Add" after={close} done={(r) => (r.job ? 'Added. The calendar is being filled in now.' : who === 'chosen' && repeat ? 'Added. Now tick it for each client, under Edit on their entity.' : 'Added')} onSave={async (v) => {
    const r = await send('POST', '/api/templates', { title: v.title, checklist: listOf(v.list), estimate_minutes: v.estimate_minutes, requires_signer: v.requires_signer, ...(repeat ? { repeat: { frequency: repeat, due: { months: v.months, day: v.day }, service: v.service ?? 'advisory', chosen: who === 'chosen', effective_from: v.effective_from } } : {}) });
    dispatchEvent(new Event('job-started'));
    dispatchEvent(new Event('me-changed'));
    return r;
  }}>
    <Input label="Name" name="title" required placeholder="Monthly bookkeeping" /><Text label="Documents to ask for, one per line" name="list" rows={4} hint="End a line with (optional) if review can go ahead without it" />
    <div className="cols"><Input label="Usual time (minutes)" name="estimate_minutes" type="number" min={0} defaultValue={60} required /><Select label="How often" value={repeat} onChange={(e) => setRepeat(e.target.value)} options={{ '': 'When someone asks for it', ...(can.admin ? { monthly: 'Every month', quarterly: 'Every quarter', half_yearly: 'Every half year', annual: 'Every year' } : {}) }} /></div>
    {repeat && <><div className="cols"><Input label="Due: months after the period ends" name="months" type="number" min={0} max={24} defaultValue={1} required /><Input label="Due: day of the month" name="day" type="number" min={1} max={31} defaultValue={10} required hint="31 means the last day" /><Input label="For periods starting on or after" name="effective_from" type="date" defaultValue={`${today.slice(0, 7)}-01`} required /></div>
      <div className="cols"><Select label="For which clients" value={who} onChange={(e) => setWho(e.target.value)} options={{ chosen: 'Only the clients I tick', all: 'Every client with a service' }} />{who === 'all' && <Select label="Service" name="service" options={SERVICE} />}</div></>}
    <Check name="requires_signer" label="A partner signs off after review" /></Form>}</Popup>;
}

function Mine() {
  const r = useData('/api/sessions');
  const { session, mine, mail } = useMe();
  const [codes, setCodes] = useState<string[]>([]);
  const [fresh, setFresh] = useState<{ secret: string; qr: string } | null>(null);
  const again = () => dispatchEvent(new Event('me-changed'));
  return <div style={{ maxWidth: '46rem' }}>
    <Section title="Your authenticator">{!mine.mfa_enrolled ? <p className="note">Not set up. Your firm does not ask for one.</p> : <div className="panel"><p>{mine.recovery_left ? `You have ${plural(mine.recovery_left, 'recovery code')} left for the day you lose your phone.` : <b className="wait-text">You have no recovery codes. Without them a lost phone means waiting for an administrator.</b>}</p><div className="row">
      <ActionButton kind={mine.recovery_left ? 'plain' : 'main'} run={async () => { setCodes((await call('POST', '/api/recovery-codes', {})).codes); again(); }}>{mine.recovery_left ? 'Make new codes' : 'Make recovery codes'}</ActionButton>
      <ActionButton run={async () => { await call('POST', '/api/authenticator', {}); setFresh(await call('POST', '/api/mfa/enrol', {})); }}>Move to a new phone</ActionButton></div></div>}</Section>
    <Section title="Where you are signed in" actions={(r.data?.length ?? 0) > 1 && <ActionButton run={() => send('POST', '/api/sessions/revoke-others')} done={(x) => `${plural(x.ended, 'device')} signed out`}>Sign out everywhere else</ActionButton>}>{!r.data ? <Loading of={r} /> : <ul className="plain-list panel">{r.data.map((s: any) => <li key={s.id} className="between"><span>{(s.user_agent ?? '').match(/(Android|iPhone|Windows|Mac OS|Linux)/)?.[0] ?? 'Unknown device'}{s.shared_device && ' (shared computer)'} {s.id === session && <span className="chip done">This one</span>}<div className="small muted">{s.ip}, last used {time(s.last_seen_at)}</div></span>{s.id !== session && <ActionButton run={() => send('POST', `/api/sessions/${s.id}/revoke`)} done="Signed out">Sign out</ActionButton>}</li>)}</ul>}</Section>
    {mail.email && <Section title="Morning email"><div className="panel"><Check name="digest" label="Email me each working morning if I have something to do" hint={`Goes to ${mine.email}. It has numbers only, nothing about a client.`} checked={mine.digest} onChange={async (e) => { await send('PATCH', '/api/me', { digest: e.target.checked }); again(); }} /></div></Section>}
    {codes.length > 0 && <Dialog title="Recovery codes" onClose={() => setCodes([])}><RecoveryCodes codes={codes} /></Dialog>}
    {fresh && <Dialog title="Move to a new phone" onClose={() => setFresh(null)}><p>Scan this with the authenticator app on the new phone, then type the code it shows. The old phone stops working, and your other devices are signed out.</p><img className="qr" src={fresh.qr} alt="QR code for your authenticator app" width={220} height={220} /><p className="small muted">Cannot scan? Type this key: <span className="mono" style={{ overflowWrap: 'anywhere' }}>{fresh.secret}</span></p><Form submit="Switch" done="The new phone is set up" after={() => { setFresh(null); again(); refresh(); }} onSave={(v) => call('POST', '/api/mfa/verify', v)}><Input label="6-digit code from the new phone" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required /></Form></Dialog>}
  </div>;
}

const EVENT: Record<string, string> = { password_set: 'chose a new password', password_reset_asked: 'asked to reset the password', authenticator_changed: 'set up a new authenticator', recovery_code_used: 'used a recovery code', recovery_codes_made: 'made recovery codes', export: 'downloaded data', virus: 'sent a file with a virus', email_refused: 'tried an email address that is taken' };
/** Everything an administrator has to look at to know the firm is safe. */
function Security() {
  const r = useData('/api/security');
  if (!r.data) return <Loading of={r} />;
  const { people, events, networks, you, documents_a_day, scanning } = r.data;
  const old = Date.now() - 60 * 86400_000;
  const worry = (p: any) => [p.has_password && !p.mfa_enrolled && 'No authenticator', p.locked && 'Locked after wrong codes', p.failed >= 5 && `${p.failed} failed sign-ins this week`, p.has_password && (!p.last_login_at || new Date(p.last_login_at).getTime() < old) && 'Not used for 60 days', p.mfa_enrolled && !p.recovery_left && 'No recovery codes'].filter(Boolean) as string[];
  const flagged = people.filter((p: any) => worry(p).length);
  return <div>
    <Section title="People to look at">{!flagged.length ? <Empty>Everyone has an authenticator and recovery codes, and nobody is locked out.</Empty> : <ul className="plain-list panel">{flagged.map((p: any) => <li key={p.id} className="between"><span><b>{p.name}</b><div className="small">{worry(p).map((w) => <span key={w} className={`chip ${/authenticator|Locked|failed/.test(w) ? 'risk' : 'wait'}`} style={{ marginRight: '.3rem' }}>{w}</span>)}</div></span>{p.sessions > 0 && <ActionButton run={() => send('POST', `/api/users/${p.id}/sign-out`)} done={`${p.name} was signed out everywhere`}>Sign out everywhere</ActionButton>}</li>)}</ul>}</Section>
    <div style={{ maxWidth: '46rem' }}><Section title="Limits"><Form done="Saved" onSave={(v) => send('PATCH', '/api/security', { networks: v.networks.split(/[\n,]/).map((x: string) => x.trim()).filter(Boolean), documents_a_day: v.documents_a_day })}>
      <Text label="Sign in only from these addresses, one per line" name="networks" rows={4} className="mono" defaultValue={networks.join('\n')} placeholder="Empty: from anywhere" hint={<>For a firm that works only from its offices. You are at <span className="mono">{you}</span> now. Ask your internet provider for a fixed address first, or everyone is locked out when it changes. People who travel can be let through one by one, under People.</>} />
      <Input label="Documents one person can open in a day" name="documents_a_day" type="number" min={20} max={100000} defaultValue={documents_a_day} required hint="Admins get a notice at half of this. At the limit it stops until the next day." /></Form></Section></div>
    <Section title="What happened lately">{events.length ? <div className="scroll"><table><tbody>{events.map((e: any) => <tr key={e.id}><td className="nowrap">{time(e.created_at)}</td><td>{e.actor ?? e.about ?? 'Someone'} {EVENT[e.action] ?? words(e.action)}</td><td className="small mono">{e.ip}</td></tr>)}</tbody></table></div> : <Empty>Nothing yet.</Empty>}</Section>
    <p className="small muted">{scanning ? 'Every file is scanned for viruses before it is kept.' : 'Files are not scanned for viruses. Whoever runs the server can switch it on.'}</p>
  </div>;
}
