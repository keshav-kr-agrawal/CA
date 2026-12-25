import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { call, refresh, send, useData } from '../api.ts';
import { day, hours, num, period, plural, relative, time, words } from '../format.ts';
import { act, ActionButton, Button, Check, copy, Dialog, DocLink, Empty, Form, Input, Loading, Mono, Page, Person, Popup, Section, Select, Status, Text, Uploader, useCan, useMe } from '../ui.tsx';
import { claimed, CreditNote } from './Credit.tsx';
import { BlockDialog } from './MyWork.tsx';
import { AssignDialog } from './WorkList.tsx';

const ITEM: Record<string, [string, string]> = { not_asked: ['Not asked', ''], asked: ['Asked', 'wait'], received: ['Received', 'done'], rejected: ['Sent back', 'risk'], waived: ['Waived', ''] };
const ACK: Record<string, string> = { ARN: 'ARN', ITR_ACK: 'Acknowledgement number', SRN: 'SRN', TOKEN: 'Token number', CPIN: 'CPIN', CHALLAN: 'Challan details (BSR code, date, serial)', TRACES_REQUEST: 'TRACES request number', OTHER: 'Reference number' };
const STEP: Record<string, string> = { gst_evc: 'GST one-time code (EVC)', aadhaar_otp: 'Aadhaar OTP', dsc_sign: 'Signing with the client\'s DSC', approval: 'Client\'s approval', other: 'Something else' };

export function TaskPage({ id }: { id: string }) {
  const { today, user } = useMe();
  const can = useCan();
  const [, nav] = useLocation();
  const r = useData(`/api/tasks/${id}`);
  const [blocking, setBlocking] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const d = r.data;
  useEffect(() => { if (d && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'center' }); }, [!!d]);
  // Seeing the work is reading the notices about it.
  useEffect(() => { if (d) void call('POST', '/api/notifications/read', { task: id }).then(refresh, () => {}); }, [!!d]);
  if (r.error === 'Task not found') return <Page title="Not on your list"><p>This task does not exist, or it is no longer yours. Finished work and work handed to someone else leaves your list.</p><p><Link href="/">Back to my work</Link></p></Page>;
  if (!d) return <Page title="Task"><Loading of={r} /></Page>;
  const { item: w, task, checklist, versions, reviews, filing } = d;
  const api = (path: string) => `/api/tasks/${id}/${path}`;
  const mine = w.assigned_to === user.id || can.approve;
  const open = ['not_started', 'in_progress', 'blocked'].includes(w.status);
  const lastReturn = reviews.filter((x: any) => x.action === 'returned').at(-1);
  const progress = (body: object, done: string) => () => act(() => send('POST', api('progress'), body), done);

  return (
    <Page title={`${w.title}${w.period_key ? `, ${period(w.period_key)}` : ''}`} note={<><Link href={`/clients/${w.client_group_id}`}>{w.entity_name}</Link>{w.registration && <> · <Mono>{w.registration}</Mono></>}</>}
      actions={<><Status w={w} />{can.assign && w.is_open && <Button onClick={() => setAssigning(true)}>Assign</Button>}{open && mine && w.status !== 'blocked' && <Button onClick={() => setBlocking(true)}>Blocked</Button>}</>}>
      {w.status === 'blocked' && <div className="banner risk"><b>Blocked:</b> {w.blocked_reason} {mine && <Button kind="quiet" onClick={progress({ to: 'in_progress' }, 'Unblocked')}>It is unblocked</Button>}</div>}
      {open && lastReturn && lastReturn.version === w.current_version && <div className="banner"><b>{lastReturn.reviewer_name} sent version {lastReturn.version} back:</b> <span style={{ whiteSpace: 'pre-wrap' }}>{lastReturn.comments}</span></div>}
      {w.status !== 'cancelled' && <Track d={d} />}
      <div className="split">
        <div>
          {w.status === 'not_started' && mine && <div className="next"><h2>Next: start the work</h2><Button kind="main" onClick={progress({ to: 'in_progress' }, 'Started')}>Start</Button></div>}
          {w.status === 'in_progress' && mine && <SubmitWork d={d} api={api} />}
          {w.status === 'in_review' && <Review d={d} api={api} user={user} can={can} />}
          {w.status === 'approved' && <Filing d={d} api={api} today={today} />}
          <ClientAnswer d={d} api={api} can={can} />
          {w.status === 'filed' && w.verification_status === 'pending' && <div className="next" id="file"><h2>Next: verify the return</h2><p>It is filed but not verified. The department treats an unverified return as not filed.</p>
            <Form submit="Record verification" done="Verified" onSave={(v) => send('POST', api('verify'), v)}><div className="cols"><Select label="How" name="method" options={Object.fromEntries(['Aadhaar OTP', 'Net banking', 'Bank account EVC', 'DSC', 'ITR-V posted to CPC'].map((x) => [x, x]))} /><Input label="Date" name="verified_on" type="date" max={today} defaultValue={today} required /></div></Form></div>}
          {filing && <Section title="Filing"><div className="panel"><Evidence f={filing} doc={d.documents.find((x: any) => x.id === filing.evidence_document_id)} />{can.message && <div className="row" style={{ marginTop: '.8rem' }}><ActionButton run={() => send('POST', api('tell-client'))} done={(x) => (x.channel === 'email' ? 'Email queued' : <>Ready to send. <Link href="/chase?tab=outbox">Open the outbox</Link></>)}>Tell the client</ActionButton>{can.approve && <Popup label="Reopen" title="Reopen this work">{(close) => <Form submit="Reopen" kind="danger" after={close} done="Reopened" onSave={(v) => send('POST', api('reopen'), v)}><Select label="Reason" name="cause" options={{ defect_raised: 'The department raised a defect', notice_received: 'A notice arrived about this filing', recorded_in_error: 'The filing was recorded by mistake' }} /><Text label="Details" name="note" required /></Form>}</Popup>}</div>}</div></Section>}

          <CreditNote d={d} />
          <Section title="Documents needed" actions={<Popup label="Add item" title="Add to the checklist" kind="quiet">{(close) => <Form after={close} onSave={(v) => send('POST', api('checklist'), v)}><Input label="Document" name="label" required /><Check name="required" label="Required before review" defaultChecked /></Form>}</Popup>}>
            {checklist.length ? <ul className="plain-list panel">{checklist.map((c: any) => <Item key={c.id} c={c} d={d} can={can} open={open} />)}</ul> : <Empty>This work needs no documents from the client.</Empty>}
          </Section>

          {versions.length > 0 && w.status !== 'in_review' && <Section title="Figures"><Figures d={d} /></Section>}
          <Section title="Files" actions={<Uploader meta={{ task_id: id }} label="Add file" camera />}>
            {d.documents.length ? <ul className="plain-list panel">{d.documents.map((x: any) => <li key={x.id} className="between"><span><DocLink d={x} /></span><span className="small muted">{x.uploaded_by_name ?? words(x.source)}, {time(x.received_at)} {open && <Uploader meta={{ task_id: id, supersedes_id: x.id }} label="New version" kind="quiet" />}</span></li>)}</ul> : <Empty>No files yet.</Empty>}
          </Section>
          <Discussion d={d} api={api} />
          <History d={d} />
        </div>

        <aside>
          <Section title="Details"><div className="panel"><dl className="facts">
            <dt>Statutory date</dt><dd>{day(w.statutory_due, true)}{w.is_open && `, ${relative(w.statutory_due, today)}`}{w.extended && <span className="chip"> Extended</span>}</dd>
            <dt>Internal date</dt><dd>{day(w.due_on, true)}</dd>
            {d.late && <><dt>{d.late.days ? 'Late' : 'If late'}</dt><dd className="small"><Late x={d.late} open={w.is_open} /></dd></>}
            <dt>Owner</dt><dd>{w.assignee}</dd><dt>Reviewer</dt><dd>{w.reviewer ?? <span className="wait-text">None: nobody checks this</span>}</dd>{w.signer && <><dt>Signs</dt><dd>{w.signer}</dd></>}
            <dt>Time</dt><dd>{hours(d.minutes)} logged, {hours(w.estimate_minutes)} expected</dd>
            {task.adhoc_reason && <><dt>Why</dt><dd>{task.adhoc_reason}</dd></>}
            {d.rule && <><dt>Date from</dt><dd className="small">{d.rule.source_note}{!d.rule.confirmed_at && <p className="wait-text">Nobody at the firm has confirmed this rule yet.</p>}</dd></>}
          </dl>
            <div className="row" style={{ marginTop: '.8rem' }}><span className="small muted">Add time</span>{[15, 30, 60].map((m) => <ActionButton key={m} run={() => send('POST', api('time'), { minutes: m })} done={`${m} minutes added`}>{m} min</ActionButton>)}</div>
          </div></Section>

          <Section title="Steps only the client can do" actions={w.is_open && <Popup label="Ask" title="Ask the client" kind="quiet">{(close) => <Form after={close} done="Recorded" onSave={(v) => send('POST', api('client-actions'), v)}><Select label="What you need" name="kind" options={STEP} /><Select label="From" name="contact_id" empty="Not recorded" options={d.contacts.map((c: any) => [c.id, c.name])} /><Input label="Follow up after (hours)" name="hours" type="number" min={1} max={168} defaultValue={24} /><Input label="Note" name="note" hint="Never write the code itself here." /></Form>}</Popup>}>
            {d.actions.length ? <ul className="plain-list panel">{d.actions.map((a: any) => { const late = a.status === 'requested' && new Date(a.escalate_at) < new Date(); return <li key={a.id}><div className="between"><span>{STEP[a.kind]}</span><span className={`chip ${a.status === 'done' ? 'done' : a.status === 'failed' || late ? 'risk' : 'wait'}`}>{a.status === 'requested' ? (late ? 'No reply, escalate' : 'Waiting') : words(a.status)}</span></div><p className="small muted">{a.contact_name && `${a.contact_name}, `}asked by {a.requested_by_name} {time(a.requested_at)}{a.completed_by_name && `, entered by ${a.completed_by_name} ${time(a.completed_at)}`}{a.note && `. ${a.note}`}</p>{a.status === 'requested' && <div className="row"><ActionButton run={() => send('POST', `/api/client-actions/${a.id}`, { status: 'done' })}>Done</ActionButton><ActionButton run={() => send('POST', `/api/client-actions/${a.id}`, { status: 'failed' })}>Did not work</ActionButton></div>}</li>; })}</ul> : <p className="small muted">One-time codes and the client's DSC. Ask here so a delay is visible.</p>}
          </Section>

          {(w.requires_udin || d.udins.length > 0) && <Udin d={d} api={api} today={today} />}
          <Section title="Client contacts">{d.contacts.length ? <ul className="plain-list panel">{d.contacts.map((c: any) => <li key={c.id}><b>{c.name}</b> <span className="muted small">{c.role}</span><div className="small">{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>} {c.whatsapp && !c.phone && <a href={`tel:${c.whatsapp}`}>{c.whatsapp}</a>} {c.email}</div></li>)}</ul> : <Empty>None recorded.</Empty>}</Section>
          {can.assign && open && <Popup label="Cancel this work" title="Cancel this work" kind="quiet">{(close) => <Form submit="Cancel the work" kind="danger" onSave={async (v) => { await send('POST', api('progress'), { to: 'cancelled', reason: v.reason }); close(); nav('/work'); }}><p>The obligation is marked as not owed. This is recorded with your name.</p><Text label="Why" name="reason" required /></Form>}</Popup>}
        </aside>
      </div>
      {blocking && <BlockDialog id={id} onClose={() => setBlocking(false)} />}
      {assigning && <AssignDialog tasks={[w]} onClose={() => setAssigning(false)} />}
    </Page>
  );
}

/** What the delay costs. An estimate for an ordinary return; the portal works out the real figure. */
function Late({ x, open }: { x: any; open: boolean }) {
  return <>{x.days > 0 && <p style={{ marginTop: 0 }} className={open && !x.waived ? 'risk-text' : ''}><b>{x.waived ? `No fee until ${day(x.waived.until, true)}` : x.so_far ? `About ₹${num(x.so_far)}${open ? ' so far' : ''}` : `${plural(x.days, 'day')} late`}</b>{x.waived ? <>, under {x.waived.ref}. After that it counts from the original date.</> : x.so_far ? ` for ${plural(x.days, 'day')}, estimated.` : '.'}</p>}{x.words} <a href={x.url} target="_blank" rel="noreferrer" className="nowrap">{x.ref.length > 42 ? 'The source' : x.ref}</a></>;
}

/** Where this work has got to, and who took it there. */
function Track({ d }: { d: any }) {
  const { item: w, checklist, versions, reviews, filing } = d;
  const last = versions.at(-1);
  const ok = reviews.filter((x: any) => x.action === 'approved').at(-1);
  const need = checklist.filter((c: any) => c.required && !['received', 'waived'].includes(c.state)).length;
  const past = ['approved', 'filed', 'verified', 'closed'].includes(w.status);
  const steps: [string, string, boolean, boolean?][] = [
    ['Documents', need ? `${need} missing` : checklist.length ? 'All in' : 'None needed', !need || past],
    ['Prepared', last && w.status !== 'in_progress' ? last.submitted_by_name : '', past || w.status === 'in_review'],
    ['Reviewed', past ? (ok?.reviewer_name ?? '') : w.status === 'in_review' ? (w.review_stage === 'sign' ? w.signer : w.reviewer) ?? '' : '', past],
    [/payment|instalment/i.test(w.title) ? 'Paid' : 'Filed', filing ? day(filing.filed_on) : '', !!filing],
    ...(w.needs_verification || w.verification_status ? [['Verified', '', ['verified', 'closed'].includes(w.status)] as [string, string, boolean]] : []),
  ];
  const here = steps.findIndex((s) => !s[2]);
  return <ol className="track" aria-label="Progress">{steps.map(([name, who, done], i) => <li key={name} className={done && (here < 0 || i < here) ? 'past' : i === here ? 'here' : ''} aria-current={i === here ? 'step' : undefined}><b>{name}</b>{who}</li>)}</ol>;
}

function Item({ c, d, can, open }: { c: any; d: any; can: any; open: boolean }) {
  const [label, tone] = ITEM[c.state]!;
  const docs = d.documents.filter((x: any) => x.checklist_item_id === c.id || x.id === c.received_document_id);
  const set = (body: object) => send('POST', `/api/checklist/${c.id}`, body);
  const loose = d.documents.filter((x: any) => !x.checklist_item_id && !x.purged_at);
  return (
    <li>
      <div className="between"><span>{c.label}{!c.required && <span className="muted small"> (optional)</span>}</span><span className={`chip ${tone}`}>{label}{c.state === 'asked' && ` ${day(c.asked_at)}`}</span></div>
      {docs.map((x: any) => <div key={x.id}><DocLink d={x} /></div>)}
      {c.rejected_reason && <p className="small risk-text">{c.rejected_reason}</p>}
      {c.waived_reason && <p className="small muted">Waived by {c.waived_by_name}: {c.waived_reason}</p>}
      {open && <div className="row" style={{ marginTop: '.35rem' }}>
        {c.state !== 'waived' && <Uploader meta={{ item_id: c.id }} label={c.state === 'received' ? 'Add another' : 'Upload'} camera />}
        {['not_asked', 'asked', 'rejected'].includes(c.state) && <Popup label="Have it already" title={`${c.label} received`} kind="quiet">{(close) => <Form submit="Mark as received" after={close} onSave={(v) => set({ to: 'received', document_id: v.document_id || null })}><Select label="Which file is it?" name="document_id" empty="It is on paper, or not uploaded" options={loose.map((x: any) => [x.id, x.filename])} /></Form>}</Popup>}
        {c.state === 'not_asked' && <ActionButton kind="quiet" run={() => set({ to: 'asked' })}>Mark as asked</ActionButton>}
        {c.state === 'received' && <Popup label="Send back" title={`What is wrong with ${c.label.toLowerCase()}?`} kind="quiet">{(close) => <Form submit="Send back" after={close} onSave={(v) => set({ to: 'rejected', reason: v.reason })}><Input label="The client will see this" name="reason" required placeholder="Page 3 is missing" /></Form>}</Popup>}
        {can.approve && !['received', 'waived'].includes(c.state) && <Popup label="Waive" title={`Do without ${c.label.toLowerCase()}?`} kind="quiet">{(close) => <Form submit="Waive" after={close} onSave={(v) => set({ to: 'waived', reason: v.reason })}><Input label="Why it is not needed" name="reason" required hint="Recorded with your name and shown to the reviewer." /></Form>}</Popup>}
        {c.state === 'waived' && can.approve && <ActionButton kind="quiet" run={() => set({ to: 'not_asked' })}>Ask for it after all</ActionButton>}
      </div>}
    </li>
  );
}

function SubmitWork({ d, api }: { d: any; api: (p: string) => string }) {
  const figures = d.template?.figures ?? [];
  const last = d.versions.at(-1)?.figures ?? {};
  const missing = d.checklist.filter((c: any) => c.required && !['received', 'waived'].includes(c.state));
  return (
    <div className="next" id="submit"><h2>Next: send for review</h2>
      {missing.length > 0 ? <p>First: {missing.map((m: any) => m.label.toLowerCase()).join(', ')}. Upload what the client sent below, or mark this as blocked.</p> : (
        <Form submit={`Send version ${d.item.current_version + 1} for review`} done="Sent for review" onSave={(v) => { const { note, minutes, ...f } = v; return send('POST', api('submit'), { figures: f, note, minutes }); }}>
          {figures.length > 0 && <div className="cols">{figures.map((f: any) => <Input key={f.key} label={f.label} name={f.key} type="number" step="any" required defaultValue={last[f.key] ?? (f.key === 'itc' && d.credit ? claimed(d.credit) / 100 : undefined)} hint={f.key === 'itc' && d.credit ? `The GSTR-2B check supports ${num(claimed(d.credit) / 100)}` : d.previous?.figures?.[f.key] !== undefined ? `${period(d.previous.period_key)}: ${num(d.previous.figures[f.key])}` : undefined} />)}</div>}
          <div className="cols"><Text label="Note for the reviewer" name="note" rows={2} /><Input label="Minutes spent" name="minutes" type="number" min={1} max={1440} hint="Optional" /></div>
        </Form>)}
    </div>
  );
}

/** The numbers, side by side, with what moved highlighted. */
function Figures({ d }: { d: any }) {
  const figures = d.template?.figures ?? [];
  const now = d.versions.at(-1);
  const reviewed = d.reviews.at(-1)?.version;
  const before = d.versions.find((v: any) => v.version === (reviewed && reviewed < now.version ? reviewed : now.version - 1));
  if (!figures.length) return <p className="muted">Version {now.version}. This type of work has no key figures.</p>;
  return (
    <div className="scroll"><table><thead><tr><th></th><th className="n">Version {now.version}</th>{before && <th className="n">Version {before.version}</th>}{d.previous && <th className="n">{period(d.previous.period_key)}</th>}{d.previous && <th className="n">Change</th>}</tr></thead>
      <tbody>{figures.map((f: any) => { const a = now.figures[f.key]; const b = before?.figures[f.key]; const p = d.previous?.figures[f.key]; return <tr key={f.key}><td>{f.label}</td><td className="n"><span className={before && a !== b ? 'changed' : ''}>{num(a)}</span></td>{before && <td className="n muted">{b === undefined ? '' : num(b)}</td>}{d.previous && <td className="n muted">{p === undefined ? '' : num(p)}</td>}{d.previous && <td className="n">{p ? `${a >= p ? '+' : ''}${num(Math.round(((a - p) / Math.abs(p)) * 100))}%` : ''}</td>}</tr>; })}</tbody></table></div>
  );
}

/** Everything the decision rests on, in one view: numbers that moved, what was waived, what is still open. */
function Review({ d, api, user, can }: { d: any; api: (p: string) => string; user: any; can: any }) {
  const w = d.item;
  const v = d.versions.at(-1);
  const sign = w.review_stage === 'sign';
  const named = sign ? w.signer_id : w.reviewer_id;
  const allowed = v.submitted_by !== user.id && (named ? (named === user.id && can.approve) || can.admin : can.approve);
  const waived = d.checklist.filter((c: any) => c.state === 'waived');
  const optional = d.checklist.filter((c: any) => !c.required && !['received', 'waived'].includes(c.state));
  const last = d.reviews.at(-1);
  const newFiles = last ? d.documents.filter((x: any) => x.received_at > last.created_at) : [];
  const [action, setAction] = useState<'approved' | 'returned' | 'review_skipped'>('approved');
  const shown = { figures: v.figures, waived: waived.map((c: any) => `${c.label}: ${c.waived_reason}`), files: d.documents.map((x: any) => x.id) };
  return (
    <div className="next"><h2>{sign ? 'Next: signature' : 'Next: review'} <span className="muted">version {v.version} from {v.submitted_by_name}, {time(v.submitted_at)}</span></h2>
      {v.note && <p className="message">{v.note}</p>}
      <Figures d={d} />
      {last && <><h3>Since {last.reviewer_name} last looked</h3><p className="small">{last.action === 'returned' ? <>Asked for: “{last.comments}” </> : 'Approved the earlier stage. '}{newFiles.length ? `New files: ${newFiles.map((x: any) => x.filename).join(', ')}.` : 'No new files.'}</p></>}
      <h3>Waived documents</h3>{waived.length ? <ul className="small">{waived.map((c: any) => <li key={c.id}>{c.label}: {c.waived_reason} ({c.waived_by_name})</li>)}</ul> : <p className="small muted">None.</p>}
      {optional.length > 0 && <p className="small muted">Optional and not received: {optional.map((c: any) => c.label).join(', ')}.</p>}
      {d.actions.some((a: any) => a.status === 'requested') && <p className="small wait-text">Still waiting for the client: {d.actions.filter((a: any) => a.status === 'requested').map((a: any) => STEP[a.kind]).join(', ')}.</p>}
      {allowed || (can.partner && can.approve) ? (
        <Form submit={action === 'approved' ? (sign ? 'Sign off' : 'Approve') : action === 'returned' ? 'Send back' : 'Record that review was skipped'} kind={action === 'approved' ? 'main' : 'danger'} done={action === 'approved' ? 'Approved' : action === 'returned' ? 'Sent back' : 'Recorded'} onSave={(x) => send('POST', api('review'), { version: v.version, action, comments: x.comments, shown })}>
          <div className="row" role="radiogroup" aria-label="Decision" style={{ margin: '.8rem 0' }}>{([['approved', sign ? 'Sign off' : 'Approve'], ['returned', 'Send back'], ...((can.partner && can.approve) && !allowed ? [['review_skipped', 'Accept without a second review']] : [])] as [typeof action, string][]).filter(([a]) => allowed || a === 'review_skipped').map(([a, l]) => <label key={a} className="check"><input type="radio" name="decision" checked={action === a || (!allowed && a === 'review_skipped')} onChange={() => setAction(a)} /><span>{l}</span></label>)}</div>
          <Text label={action === 'approved' ? 'Comment (optional)' : action === 'returned' ? 'What has to be corrected' : 'Why there is no second review'} name="comments" key={action} required={action !== 'approved'} onFocus={() => !allowed && setAction('review_skipped')} />
        </Form>
      ) : <p className="muted">Waiting for {sign ? w.signer : (w.reviewer ?? 'a manager or partner')}.</p>}
    </div>
  );
}

function Filing({ d, api, today }: { d: any; api: (p: string) => string; today: string }) {
  const [none, setNone] = useState(false);
  const w = d.item;
  const needsUdin = w.requires_udin && !d.udins.some((u: any) => !u.revoked_at);
  const [ack, setAck] = useState('');
  const [copyId, setCopyId] = useState('');
  if (!d.task.requires_filing) return <div className="next"><h2>Next: finish</h2>{needsUdin ? <p>Record the UDIN first.</p> : <ActionButton kind="main" run={() => send('POST', api('progress'), { to: 'closed' })} done="Closed">Close this work</ActionButton>}</div>;
  return (
    <div className="next" id="file"><h2>Next: {/payment|instalment/i.test(w.title) ? 'pay' : 'file'} it, then record the proof</h2>
      {needsUdin && <p className="wait-text">Record the UDIN before the filing.</p>}
      {d.approvals[0]?.status === 'waiting' && <p className="wait-text">The client has not answered yet. See below.</p>}{d.approvals[0]?.status === 'changes' && d.approvals[0].version === w.current_version && <p className="risk-text">The client asked for changes to these figures. See below before filing.</p>}
      {!none && !ack && d.found_ack.map((a: any) => <div key={a.value} className="found"><p>Read from <DocLink d={a.document} />: <span className="mono">{a.around.split(a.value)[0]}<mark>{a.value}</mark>{a.around.split(a.value).slice(1).join(a.value)}</span></p><Button onClick={() => { setAck(a.value); setCopyId(a.document.id); }}>I checked it, use this number</Button></div>)}
      <Form submit="Record filing" done="Filing recorded" onSave={(v) => send('POST', api('file'), v)}>
        <div className="cols">{!none && <Input label={ACK[d.template?.ack_type ?? 'OTHER']!} name="ack_value" required className="mono" autoComplete="off" value={ack} onChange={(e) => setAck(e.target.value)} />}<Input label="Filed on" name="filed_on" type="date" max={today} defaultValue={today} required /></div>
        {none ? <Input label="Who filed it, and why is there no number?" name="staff_note" required hint="It will be shown as reported by staff, not as evidence." /> : <Select label="Filed copy" name="evidence_document_id" value={copyId} onChange={(e) => setCopyId(e.target.value)} empty="Not attached" options={d.documents.filter((x: any) => !x.purged_at).map((x: any) => [x.id, x.filename])} />}
        <button type="button" className="link small" onClick={() => setNone(!none)}>{none ? 'I have the number' : 'There is no number'}</button>
      </Form>
    </div>
  );
}

function Evidence({ f, doc }: { f: any; doc: any }) {
  return <dl className="facts">
    <dt>How we know</dt><dd>{f.basis === 'staff' ? <span className="chip word">Reported by {f.recorded_by_name}, no proof held</span> : f.basis === 'evidence' ? <><span className="chip done">{doc ? 'Acknowledgement on file' : 'Acknowledgement number held'}</span> <span className="small muted">not checked on the portal</span></> : <span className="chip done">Read from the portal</span>}</dd>
    {f.ack_value && <><dt>{ACK[f.ack_type] ?? 'Reference'}</dt><dd><Mono>{f.ack_value}</Mono></dd></>}{f.staff_note && <><dt>Note</dt><dd>{f.staff_note}</dd></>}
    <dt>Filed</dt><dd>{day(f.filed_on, true)}, recorded by {f.recorded_by_name}</dd>{doc && <><dt>Copy</dt><dd><DocLink d={doc} /></dd></>}
    {f.verification_status !== 'not_required' && <><dt>Verification</dt><dd>{f.verification_status === 'verified' ? `${f.verification_method}, ${day(f.verified_on, true)}` : <span className="risk-text">Not verified</span>}</dd></>}
  </dl>;
}

function Udin({ d, api, today }: { d: any; api: (p: string) => string; today: string }) {
  const dsc = useData('/api/dsc').data?.tokens?.filter((t: any) => t.status === 'active') ?? [];
  return (
    <Section title="UDIN" actions={<Popup label="Record" title="Record a UDIN" kind="quiet">{(close) => <Form after={close} done="UDIN recorded" onSave={(v) => send('POST', api('udin'), v)}><p className="small muted">Generate it on ICAI's portal first. There are 60 days from signing, counting the day of signing.</p><Input label="UDIN" name="udin" required maxLength={18} className="mono" autoComplete="off" /><Input label="Document" name="document_type" required defaultValue={d.item.title} /><div className="cols"><Input label="Signed on" name="signed_on" type="date" max={today} required defaultValue={today} /><Input label="Generated on" name="generated_on" type="date" max={today} required defaultValue={today} /></div><Person label="Signed by" name="signer_id" roles={['partner', 'principal']} defaultValue={d.item.signer_id} required /><Select label="DSC used" name="dsc_id" empty="None" options={dsc.map((t: any) => [t.id, t.holder_name])} /></Form>}</Popup>}>
      {d.udins.length ? <ul className="plain-list panel">{d.udins.map((u: any) => <li key={u.id}><Mono>{u.udin}</Mono>{u.revoked_at && <span className="chip risk"> Revoked</span>}<p className="small muted">{u.document_type}, signed {day(u.signed_on, true)} by {u.signer_name}</p></li>)}</ul> : <p className="wait-text">Needed before this can be completed.</p>}
    </Section>
  );
}

/** The client's own yes, asked for once the figures are final and before they are filed. */
function ClientAnswer({ d, api, can }: { d: any; api: (p: string) => string; can: any }) {
  const a = d.approvals[0];
  const ready = d.item.status === 'approved' && can.message;
  const [sent, setSent] = useState<any>(null);
  if (!a && !ready) return null;
  const files = d.documents.filter((x: any) => !x.purged_at);
  return <Section title="The client's approval" actions={ready && <Popup label={a ? 'Ask again' : 'Ask the client'} title="Ask the client to approve this">{(close) => <Form submit="Send" after={close} onSave={async (v) => setSent(await send('POST', api('ask-client'), v))}><p>The client gets a link to a page with the key figures{files.length > 0 && ' and the file you choose'}. It opens with the last 5 characters of the PAN and works for 14 days.</p>{files.length > 0 && <Select label="File to show" name="document_id" empty="None, only the figures" options={files.map((x: any) => [x.id, x.filename])} />}<Text label="Note to the client" name="note" maxLength={1000} hint="Optional" /></Form>}</Popup>}>
    {!a ? <p className="small muted">Not asked. The client can say yes to the figures through a link, and it is kept here with the name, time and address.</p> : <div className="panel">
      {a.status === 'approved' ? <p><span className="chip done">Approved</span> version {a.version} by <b>{a.answered_name}</b>, {time(a.answered_at)} <span className="muted small">from {a.answered_ip}</span></p>
        : a.status === 'changes' ? <p><span className="chip risk">Asked for changes</span> to version {a.version}: {a.answered_name}, {time(a.answered_at)}</p>
        : a.status === 'withdrawn' ? <p><span className="chip">Withdrawn</span> version {a.version} was sent {time(a.asked_at)} and is no longer the one to approve.</p>
        : a.tries >= 5 ? <p><span className="chip risk">Link closed</span> after five wrong tries at the PAN. Ask again to send a new one.</p>
        : a.expired ? <p><span className="chip risk">No answer</span> The link sent {time(a.asked_at)} has expired.</p>
        : <div className="between"><p><span className="chip wait">Waiting</span> {a.contact ?? 'The client'} was sent version {a.version} {time(a.asked_at)} by {a.asked_by}{a.opened_at ? `, opened ${time(a.opened_at)}` : ', not opened yet'}</p>{can.message && <ActionButton kind="quiet" run={() => send('POST', `/api/approvals/${a.id}/withdraw`)} done="Withdrawn">Withdraw</ActionButton>}</div>}
      {a.comment && <p className="message">{a.comment}</p>}</div>}
    {sent && <Dialog title={sent.channel === 'email' ? 'Email queued' : 'Ready to send'} onClose={() => setSent(null)}><p>{sent.channel === 'email' ? `${sent.contact} gets it in a moment.` : <>The WhatsApp message to {sent.contact} waits in the <Link href="/chase?tab=outbox">outbox</Link> for one tap.</>} If they ask what to type: <Mono>{sent.pan_ends}</Mono></p><p className="message mono small">{sent.url}</p><div className="actions"><Button kind="main" onClick={() => copy(sent.url)}>Copy the link</Button></div></Dialog>}
  </Section>;
}

function Discussion({ d, api }: { d: any; api: (p: string) => string }) {
  const { people, user } = useMe();
  const [who, setWho] = useState<string[]>([]);
  const [round, setRound] = useState(0);
  const others = people.filter((p) => p.status === 'active' && p.id !== user.id && !who.includes(p.id));
  return <Section title="Discussion">
    {d.comments.length > 0 && <ul className="plain-list panel">{d.comments.map((c: any) => <li key={c.id}><span className="small muted"><b>{c.name}</b> {time(c.created_at)}{c.mentions.length > 0 && `, to ${c.mentions.join(', ')}`}</span><div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.body}</div></li>)}</ul>}
    <Form key={round} submit="Post" onSave={async (v) => { await send('POST', api('comments'), { body: v.body, mentions: who }); setWho([]); setRound(round + 1); }}><Text label={d.comments.length ? 'Reply' : 'Write to the people on this work'} name="body" rows={2} required maxLength={4000} hint="The owner, reviewer and signer are told. The client never sees this." />
      <div className="row">{who.map((id) => <button type="button" key={id} className="chip" onClick={() => setWho(who.filter((x) => x !== id))}>{people.find((p) => p.id === id)?.name} ×</button>)}<select aria-label="Tell someone else too" value="" onChange={(e) => setWho([...who, e.target.value])}><option value="">Tell someone else too</option>{others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div></Form>
  </Section>;
}

function History({ d }: { d: any }) {
  const events = [
    ...d.versions.map((v: any) => ({ at: v.submitted_at, text: <>{v.submitted_by_name} sent version {v.version} for review{v.note && <>: {v.note}</>}</> })),
    ...d.reviews.map((r: any) => ({ at: r.created_at, text: <>{r.reviewer_name} {r.action === 'approved' ? (r.stage === 'sign' ? 'signed off' : 'approved') : r.action === 'returned' ? 'sent back' : 'accepted, with no second review,'} version {r.version}{r.comments && <>: {r.comments}</>}</> })),
    ...d.dates.map((x: any) => ({ at: x.changed_at, text: <>Due date moved from {day(x.old_statutory)} to {day(x.new_statutory)} (internal {day(x.new_internal)}): {x.note}</> })),
    ...d.messages.map((m: any) => ({ at: m.created_at, text: <>{m.direction === 'in' ? 'From' : 'To'} the client by {m.channel}: {m.body.slice(0, 140)}</> })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return <Section title="History">{events.length ? <ul className="plain-list panel">{events.map((e, i) => <li key={i}><span className="small muted">{time(e.at)}</span><div>{e.text}</div></li>)}</ul> : <Empty>Nothing yet.</Empty>}</Section>;
}
