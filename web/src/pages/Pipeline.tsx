import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { send, useData } from '../api.ts';
import { BASIS, day, plural, rs, SOURCE, words } from '../format.ts';
import { ActionButton, Button, ClientPick, Dialog, Empty, Form, Input, Loading, Page, Person, Popup, Section, Select, Text, useCan, useMe } from '../ui.tsx';
import { blankEntity, ContactFields, contactFrom, EntityEditor, fromStored, toInput, type Draft } from './entity.tsx';

const STAGE: Record<string, [string, string]> = { enquiry: ['Enquiry', ''], proposal_sent: ['Proposal sent', 'wait'], won: ['Client', 'done'], lost: ['Lost', 'risk'] };

export function Pipeline() {
  const [, nav] = useLocation();
  const fresh = new URLSearchParams(useSearch()).get('new');
  const [edit, setEdit] = useState<any>(fresh ? {} : null);
  const r = useData('/api/intakes');
  const g = useData('/api/growth').data;
  const { today } = useMe();
  return (
    <Page title="Enquiries" note="Fill this in when someone calls. When they say yes, it becomes the client record, the draft engagement letter, the calendar and the first tasks." actions={<Button kind="main" onClick={() => setEdit({})}>New enquiry</Button>}>
      {!r.data ? <Loading of={r} /> : !r.data.length ? <Empty>No enquiries yet.</Empty> : (
        <div className="scroll"><table className="stack"><thead><tr><th>Name</th><th>Stage</th><th>Source</th><th className="n">Quoted</th><th>Partner</th><th>Last change</th><th></th></tr></thead><tbody>{r.data.map((i: any) => (
          <tr key={i.id}><td>{i.client_group_id ? <Link href={`/clients/${i.client_group_id}`}><b>{i.name}</b></Link> : <button className="link" onClick={() => setEdit(i)}><b>{i.name}</b></button>}{i.lost_reason && <div className="small muted">{i.lost_reason}</div>}</td>
            <td><span className={`chip ${STAGE[i.stage]![1]}`}>{STAGE[i.stage]![0]}</span></td><td>{SOURCE[i.source]}<span className="muted small"> {i.referred_by ?? i.referrer_name}</span></td><td className="n">{i.quoted_fee_paise != null && <>{rs(i.quoted_fee_paise)} <span className="muted small">{BASIS[i.fee_basis]}</span></>}</td><td>{i.partner}</td><td>{day(i.stage_changed_at)}</td>
            <td><span className="row">{!['won', 'lost'].includes(i.stage) && <>
              <a className="btn plain" href={`/print/proposal/${i.id}`} target="_blank" rel="noreferrer">Proposal</a>
              {i.stage === 'enquiry' && <ActionButton run={() => send('POST', `/api/intakes/${i.id}/stage`, { stage: 'proposal_sent' })}>Mark as sent</ActionButton>}
              <Popup label="They said yes" title={`Make ${i.name} a client`} kind="main">{(close) => <Form submit="Create client" onSave={async (v) => { const x = await send('POST', `/api/intakes/${i.id}/convert`, v); close(); nav(`/clients/${x.id}`); }}><Input label="Track due dates from" name="track_from" type="date" defaultValue={today} required hint="The firm is answerable for statutory dates on or after this day." /><p className="small muted">Filing work stays closed until the engagement letter is signed and portal authorisations are recorded.</p></Form>}</Popup>
              <Popup label="Lost" title={`Why was ${i.name} lost?`}>{(close) => <Form submit="Mark as lost" after={close} onSave={(v) => send('POST', `/api/intakes/${i.id}/stage`, { stage: 'lost', lost_reason: v.reason })}><Input label="Reason" name="reason" required placeholder="Fee, went to another firm, no reply" /></Form>}</Popup></>}</span></td></tr>))}</tbody></table></div>)}
      {g && (g.channels.length > 0) && <div className="split" style={{ marginTop: '2rem' }}>
        <Section title="Which channel brings clients who stay?"><div className="scroll"><table><thead><tr><th>Channel</th><th className="n">Enquiries</th><th className="n">Won</th><th className="n">Still with us</th><th className="n">Billed</th></tr></thead><tbody>{g.channels.map((c: any) => <tr key={c.source}><td>{SOURCE[c.source] ?? words(c.source)}</td><td className="n">{c.enquiries}</td><td className="n">{c.won}</td><td className="n">{c.retained}</td><td className="n">{rs(c.billed_paise)}</td></tr>)}</tbody></table></div></Section>
        <Section title="Who refers?">{g.referrers.length ? <ul className="plain-list panel">{g.referrers.map((x: any) => <li key={x.referrer} className="between"><span>{x.referrer}</span><span className="muted">{plural(x.clients, 'client')}, {rs(x.billed_paise)}</span></li>)}</ul> : <Empty>No referrers recorded.</Empty>}{g.lost.length > 0 && <><h3>Why enquiries are lost</h3><ul className="plain-list">{g.lost.map((x: any) => <li key={x.reason} className="between"><span>{x.reason}</span><span>{x.n}</span></li>)}</ul></>}</Section></div>}
      {edit && <Dialog wide title={edit.id ? edit.name : 'New enquiry'} onClose={() => { setEdit(null); if (fresh) nav('/pipeline', { replace: true }); }}><IntakeForm i={edit} close={() => { setEdit(null); if (fresh) nav('/pipeline', { replace: true }); }} /></Dialog>}
    </Page>
  );
}

function IntakeForm({ i, close }: { i: any; close: () => void }) {
  const { firm, user, people } = useMe();
  const can = useCan();
  const [entities, setEntities] = useState<Draft[]>(() => i.details?.entities?.map(fromStored) ?? [blankEntity(firm.state)]);
  const [source, setSource] = useState(i.source ?? 'referral');
  const c = i.details?.contacts?.[0];
  const me = people.find((p) => p.id === user.id)!;
  return (
    <Form submit={i.id ? 'Save' : 'Save enquiry'} after={close} done="Saved" onSave={(v) => send(i.id ? 'PATCH' : 'POST', i.id ? `/api/intakes/${i.id}` : '/api/intakes', {
      name: v.name, source, referred_by_group_id: v.referred_by_group_id, referrer_name: v.referrer_name, partner_id: v.partner_id, manager_id: v.manager_id, preparer_id: v.preparer_id,
      quoted_fee_paise: v.fee == null ? null : Math.round(v.fee * 100), fee_basis: v.fee_basis,
      details: { entities: entities.filter((e) => e.legal_name).map(toInput), contacts: v.c_name ? [contactFrom(v, 'c_')] : [], scope_note: v.scope_note, documents_promised: v.documents_promised },
    })}>
      <div className="cols"><Input label="Client name" name="name" defaultValue={i.name} required hint="How the firm refers to them, such as Sharma family" /><Select label="How they came" value={source} onChange={(e) => setSource(e.target.value)} options={SOURCE} />{source !== 'digital' && source !== 'walk_in' && <><ClientPick label="Referred by client" name="referred_by_group_id" value={i.referred_by_group_id ? { id: i.referred_by_group_id, name: i.referred_by ?? 'A client' } : null} hint="Leave empty if not a client" /><Input label="Or someone else" name="referrer_name" defaultValue={i.referrer_name ?? ''} /></>}</div>
      <div className="cols"><Person label="CA in charge" name="partner_id" roles={['partner', 'principal']} defaultValue={i.partner_id ?? (me.roles.includes('partner') ? me.id : '')} required /><Person label="Manager" name="manager_id" roles={['manager', 'partner']} defaultValue={i.manager_id} empty="Decide later" /><Person label="Prepared by" name="preparer_id" defaultValue={i.preparer_id} empty="Same as manager" /></div>
      {entities.map((e, n) => <EntityEditor key={e.key} d={e} set={(d) => setEntities(entities.map((x, j) => (j === n ? d : x)))} remove={entities.length > 1 ? () => setEntities(entities.filter((_, j) => j !== n)) : undefined} />)}
      <p><Button onClick={() => setEntities([...entities, blankEntity(firm.state)])}>Add another entity</Button></p>
      <fieldset><legend>Main contact</legend><ContactFields p="c_" c={c && { ...c, consent: { email: c.consent_email, whatsapp: c.consent_whatsapp } }} required={false} /></fieldset>
      {can.fees && <div className="cols"><Input label="Fee quoted (Rs)" name="fee" type="number" min={0} step="any" defaultValue={i.quoted_fee_paise != null ? i.quoted_fee_paise / 100 : ''} /><Select label="Basis" name="fee_basis" defaultValue={i.fee_basis ?? 'annual'} options={BASIS} /></div>}
      <Text label="What was discussed" name="scope_note" defaultValue={i.details?.scope_note} /><Text label="Documents they promised" name="documents_promised" defaultValue={i.details?.documents_promised} />
    </Form>
  );
}
