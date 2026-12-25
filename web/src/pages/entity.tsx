import { useState } from 'react';
import { useData, useDebounced } from '../api.ts';
import { ENTITY, FLAG, SERVICE, STATES, TURNOVER } from '../format.ts';
import { Button, Check, Field, Input, Select, useMe, type Values } from '../ui.tsx';

export interface Gst { identifier: string; scheme: string }
export interface Draft { key: number; legal_name: string; entity_type: string; pan: string; tan: string; cin: string; state: string; turnover_band: string; profile: Record<string, any>; registrations: Gst[]; services: string[] }
let key = 0;
export const blankEntity = (state: string): Draft => ({ key: ++key, legal_name: '', entity_type: 'individual', pan: '', tan: '', cin: '', state, turnover_band: 'lt_2cr', profile: {}, registrations: [], services: ['itr'] });
export const fromStored = (e: any): Draft => ({ ...blankEntity(e.state), ...e, pan: e.pan ?? '', tan: e.tan ?? '', cin: e.cin ?? '', key: ++key });
export const toInput = ({ key: _k, ...d }: Draft) => ({ ...d, registrations: d.registrations.filter((r) => r.identifier).map((r) => ({ ...r, type: 'GSTIN' })) });

/** Checks a PAN or GSTIN as it is typed and proposes an existing match. It never merges anything. */
export function IdHint({ value }: { value: string }) {
  const v = useDebounced(value.trim());
  const r = useData(v.length >= 10 ? `/api/identify?id=${encodeURIComponent(v)}` : null).data;
  if (!r) return null;
  if (!r.valid) return <span className="risk-text">Not a valid number. Check for a typing mistake.</span>;
  if (r.match?.visible) return <span className="risk-text">Already on file: <a href={`/clients/${r.match.client_group_id}`}>{r.match.legal_name}</a></span>;
  if (r.match) return <span className="risk-text">This PAN is already on file under a client you do not have access to. Ask the administrator.</span>;
  return <>{r.state ? `PAN ${r.pan}, ${r.state}` : 'Not on file yet'}</>;
}

export function EntityEditor({ d, set, remove }: { d: Draft; set: (d: Draft) => void; remove?: () => void }) {
  const up = (p: Partial<Draft>) => set({ ...d, ...p });
  const company = ['private_limited', 'public_limited', 'opc'].includes(d.entity_type);
  const changeType = (t: string) => {
    const c = ['private_limited', 'public_limited', 'opc', 'llp'].includes(t);
    up({ entity_type: t, services: [...new Set([...d.services.filter((s) => s !== 'roc'), 'itr', ...(c ? ['roc'] : [])])], profile: { ...d.profile, business_income: ['proprietorship', 'partnership', 'llp'].includes(t) || undefined } });
  };
  const gst = (i: number, p: Partial<Gst>) => up({ registrations: d.registrations.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const list = (l: string[], v: string, on: boolean) => (on ? [...l, v] : l.filter((x) => x !== v));
  return (
    <fieldset><legend>{d.legal_name || 'Entity'}</legend>
      <div className="cols"><Input label="Legal name" name="" value={d.legal_name} onChange={(e) => up({ legal_name: e.target.value })} required /><Select label="Type" value={d.entity_type} onChange={(e) => changeType(e.target.value)} options={ENTITY} hint={d.entity_type === 'proprietorship' ? 'One entity for the owner and the business: they share a PAN.' : undefined} /></div>
      <div className="cols"><Input label="PAN" name="" className="mono" value={d.pan} maxLength={10} onChange={(e) => up({ pan: e.target.value.toUpperCase() })} hint={<IdHint value={d.pan} />} /><Input label="TAN" name="" className="mono" value={d.tan} maxLength={10} onChange={(e) => up({ tan: e.target.value.toUpperCase() })} />{(company || d.entity_type === 'llp') && <Input label={d.entity_type === 'llp' ? 'LLPIN' : 'CIN'} name="" className="mono" value={d.cin} maxLength={21} onChange={(e) => up({ cin: e.target.value.toUpperCase() })} />}</div>
      <div className="cols"><Select label="State" value={d.state} onChange={(e) => up({ state: e.target.value })} options={STATES.map((s) => [s, s])} /><Select label="Turnover" value={d.turnover_band} onChange={(e) => up({ turnover_band: e.target.value })} options={TURNOVER} hint="Decides GSTR-9 and 9C" /></div>
      {d.registrations.map((r, i) => <div className="cols" key={i}><Input label="GSTIN" name="" className="mono" value={r.identifier} maxLength={15} onChange={(e) => gst(i, { identifier: e.target.value.toUpperCase() })} hint={<IdHint value={r.identifier} />} /><Select label="Scheme" value={r.scheme} onChange={(e) => gst(i, { scheme: e.target.value })} options={{ regular: 'Monthly', qrmp: 'Quarterly (QRMP)', composition: 'Composition' }} /><div className="field"><span>&nbsp;</span><Button onClick={() => up({ registrations: d.registrations.filter((_, j) => j !== i) })}>Remove GSTIN</Button></div></div>)}
      <p><Button onClick={() => up({ registrations: [...d.registrations, { identifier: '', scheme: 'regular' }], services: list(d.services.filter((s) => s !== 'gst'), 'gst', true) })}>Add a GSTIN</Button></p>
      <Field label="We are engaged for"><span className="checks">{Object.entries(SERVICE).map(([k, v]) => <Check key={k} name="" label={v} checked={d.services.includes(k)} onChange={(e) => up({ services: list(d.services, k, e.target.checked) })} />)}</span></Field>
      <Facts profile={d.profile} set={(profile) => up({ profile })} />
      {remove && <Button kind="quiet" onClick={remove}>Remove this entity</Button>}
    </fieldset>
  );
}
export function Facts({ profile, set }: { profile: Record<string, any>; set: (p: Record<string, any>) => void }) {
  const [more, show] = useState(!!profile.dir3_due_year);
  const { own } = useMe();
  const picked: string[] = profile.own ?? [];
  return <><Field label="Facts that decide which due dates apply"><span className="checks">{Object.entries(FLAG).map(([k, v]) => <Check key={k} name="" label={v} checked={!!profile[k]} onChange={(e) => set({ ...profile, [k]: e.target.checked || undefined })} />)}</span></Field>
    {own.length > 0 && <Field label="Our own regular work for them"><span className="checks">{own.map((w) => <Check key={w.code} name="" label={w.name} checked={picked.includes(w.code)} onChange={(e) => set({ ...profile, own: e.target.checked ? [...picked, w.code] : picked.filter((x) => x !== w.code) })} />)}</span></Field>}
    {more ? <Input label="Year the director's KYC next falls due" name="" type="number" min={2026} max={2100} value={profile.dir3_due_year ?? ''} onChange={(e) => set({ ...profile, dir3_due_year: e.target.value ? Number(e.target.value) : undefined })} hint="Once in three years, by 30 June" /> : <button type="button" className="link small" onClick={() => show(true)}>This person is a company director</button>}</>;
}
export const contactFrom = (v: Values, p = '') => ({ name: v[`${p}name`], role: v[`${p}role`], phone: v[`${p}phone`], email: v[`${p}email`], whatsapp: v[`${p}whatsapp`], preferred_channel: v[`${p}preferred_channel`] ?? 'whatsapp', primary_for: v[`${p}primary_for`] ?? [], consent_email: v[`${p}consent_email`], consent_whatsapp: v[`${p}consent_whatsapp`] });
export function ContactFields({ p = '', c = {}, required = true }: { p?: string; c?: any; required?: boolean }) {
  return <><div className="cols"><Input label="Name" name={`${p}name`} defaultValue={c.name} required={required} /><Input label="Role" name={`${p}role`} defaultValue={c.role ?? ''} placeholder="Owner, accountant" /><Input label="Phone" name={`${p}phone`} type="tel" defaultValue={c.phone ?? ''} /><Input label="WhatsApp" name={`${p}whatsapp`} type="tel" defaultValue={c.whatsapp ?? ''} placeholder="+91" /><Input label="Email" name={`${p}email`} type="email" defaultValue={c.email ?? ''} /><Select label="Reads first" name={`${p}preferred_channel`} defaultValue={c.preferred_channel ?? 'whatsapp'} options={{ whatsapp: 'WhatsApp', email: 'Email', phone: 'Phone' }} /></div>
    <div className="checks">{[['documents', 'Send document requests here'], ['approvals', 'Gives approvals'], ['payments', 'Handles payments']].map(([k, l]) => <Check key={k} name={`${p}primary_for`} data-list="1" value={k} label={l} defaultChecked={c.primary_for ? c.primary_for.includes(k) : true} />)}</div>
    <div className="checks"><Check name={`${p}consent_whatsapp`} label="Agreed to WhatsApp messages" defaultChecked={!!c.consent?.whatsapp} /><Check name={`${p}consent_email`} label="Agreed to email" defaultChecked={!!c.consent?.email} /></div></>;
}
