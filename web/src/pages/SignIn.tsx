import { useEffect, useState, type ReactNode } from 'react';
import { call } from '../api.ts';
import { day, STATES } from '../format.ts';
import { PRODUCT, Wordmark } from '../brand.tsx';
import { statutoryDates, todayIST } from '../dates.ts';
import { addDays } from '../../../server/engine/dates.ts';
import { Button, Check, Form, Input, Select, Text } from '../ui.tsx';

type Step = 'password' | 'code' | 'enrol' | 'forgot' | 'mailed' | 'register' | 'asked' | 'recover' | 'codes';
/** Used by firms and, with `platform`, by whoever runs the platform. The two never share an account or a session. */
export function SignIn(p: { onDone: () => void; platform?: boolean }) {
  return p.platform ? <div className="lonely"><Steps {...p} /></div> : <Door><Steps {...p} /></Door>;
}
/** The way in: what is coming on one side, the form on the other. */
function Door({ children }: { children: ReactNode }) {
  const next = statutoryDates(todayIST(), addDays(todayIST(), 45)).slice(0, 5);
  return <div className="door"><aside className="door-side"><div><Wordmark /></div><div><p className="display">The next dates are already on your list.</p><div className="door-dates" style={{ marginTop: '2rem' }}>{next.map((d) => <div key={d.day}><b>{Number(d.day.slice(8))}</b><span>{d.what.slice(0, 2).join(', ')}{d.what.length > 2 && ` and ${d.what.length - 2} more`}</span><span>{day(d.day).split(' ')[1]}</span></div>)}</div></div><footer><p className="small">Usual statutory dates. Extensions are not shown here.</p></footer></aside><main className="door-form">{children}</main></div>;
}
function Steps({ onDone, platform }: { onDone: () => void; platform?: boolean }) {
  const api = platform ? '/api/platform' : '/api';
  const [step, set] = useState<Step>(location.pathname === '/register' && !platform ? 'register' : 'password');
  const [enrol, setEnrol] = useState<{ secret: string; qr: string }>();
  const [codes, setCodes] = useState<string[]>([]);
  const [offer, setOffer] = useState<{ signup: boolean; reset: boolean }>();
  useEffect(() => { if (!platform) { document.title = `${step === 'register' ? 'Register your firm' : 'Sign in'} · ${PRODUCT}`; void call('GET', '/api/public').then(setOffer, () => {}); } }, [step === 'register']);
  const back = <p><button className="link" onClick={() => { if (location.pathname === '/register') history.replaceState(null, '', '/signin'); set('password'); }}>Back to sign in</button></p>;
  if (step === 'password')
    return <div className="signin"><h1>{platform ? 'Platform sign-in' : 'Sign in'}</h1><Form submit="Sign in" onSave={async (v) => {
      const r = await call('POST', `${api}/login`, v);
      if (r.next === 'done') return onDone();
      if (r.next === 'enrol') setEnrol(await call('POST', `${api}/mfa/enrol`, {}));
      set(r.next);
    }}><Input label="Email" name="email" type="email" autoComplete="username" required autoFocus /><Input label="Password" name="password" type="password" autoComplete="current-password" required />{!platform && <Check name="shared" label="This is a shared computer" hint="Signs you out after 30 minutes without use" />}</Form>
      {offer && <div className="signin-more">{offer.reset ? <button className="link" onClick={() => set('forgot')}>I forgot my password</button> : <span className="small muted">Forgot your password? Ask an administrator of your firm for a new link.</span>}{offer.signup && <button className="link" onClick={() => set('register')}>Register your firm</button>}</div>}</div>;
  if (step === 'forgot')
    return <div className="signin"><h1>Choose a new password</h1><Form submit="Send me a link" onSave={async (v) => { await call('POST', '/api/forgot', v); set('mailed'); }}><Input label="The email you sign in with" name="email" type="email" autoComplete="username" required autoFocus /></Form>{back}</div>;
  if (step === 'mailed') return <div className="signin"><h1>Check your email</h1><p>If that address has an account, a link is on its way. It works once and for one hour. You will still need your authenticator app.</p><p>Nothing after a few minutes? Look in spam, or ask an administrator of your firm for a link.</p>{back}</div>;
  if (step === 'register')
    return <div className="signin wide"><h1>Register your firm</h1><p>Tell us about the firm. We check each one before opening it, then send its first administrator a private link. That person adds everyone else.</p><Form submit="Send" onSave={async (v) => { await call('POST', '/api/register', v); set('asked'); }}>
      <Input label="Firm name" name="firm_name" required maxLength={200} autoFocus /><div className="cols"><Select label="State" name="state" empty="Choose" required defaultValue="" options={STATES.map((s) => [s, s])} /><Input label="ICAI firm registration no." name="frn" placeholder="123456W" /></div>
      <div className="cols"><Input label="Your name" name="admin_name" autoComplete="name" required /><Input label="Your email" name="admin_email" type="email" autoComplete="email" required /><Input label="Phone" name="phone" type="tel" autoComplete="tel" /></div><Text label="Anything we should know" name="note" rows={2} hint="For example how many people and clients. Do not write about a client here." /><p className="small muted">We use this only to check the firm and to write back. <a href="/privacy">How we handle data</a></p></Form>{back}</div>;
  if (step === 'asked') return <div className="signin"><h1>Thank you</h1><p>We have your details and will check them. If all is well, the link to choose your password goes to the email you gave.</p>{back}</div>;
  if (step === 'recover')
    return <div className="signin"><h1>Use a recovery code</h1><p>These are the codes you were given when you set up your authenticator. Each works once, and lets you set up a new one.</p><Form submit="Continue" onSave={async (v) => { await call('POST', '/api/mfa/recover', v); setEnrol(await call('POST', '/api/mfa/enrol', {})); set('enrol'); }}><Input label="Recovery code" name="code" className="mono" autoComplete="off" placeholder="ABCD-EFGH-JKLM" required autoFocus /></Form><p className="small muted">No codes left? An administrator of your firm can reset your sign-in.</p><p><button className="link" onClick={() => set('code')}>Back</button></p></div>;
  if (step === 'codes') return <div className="signin"><h1>Keep these safe</h1><RecoveryCodes codes={codes} /><Button kind="main" onClick={onDone}>I have saved them</Button></div>;
  return (
    <div className="signin">
      <h1>{step === 'enrol' ? 'Set up your authenticator' : 'Enter your code'}</h1>
      {enrol && step === 'enrol' && <><p>Scan this with Google Authenticator, Microsoft Authenticator or any similar app. You will need a code from it each time you sign in.</p><img className="qr" src={enrol.qr} alt="QR code for your authenticator app" width={220} height={220} /><p className="small muted">Cannot scan? Type this key into the app: <span className="mono" style={{ overflowWrap: 'anywhere' }}>{enrol.secret}</span></p></>}
      <Form submit="Continue" onSave={async (v) => { await call('POST', `${api}/mfa/verify`, v); if (step !== 'enrol' || platform) return onDone(); setCodes((await call('POST', '/api/recovery-codes', {})).codes); set('codes'); }}><Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus /></Form>
      {step === 'code' && !platform && <p><button className="link" onClick={() => set('recover')}>I do not have my phone</button></p>}
    </div>
  );
}
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const save = () => { const a = document.createElement('a'); a.href = `data:text/plain;charset=utf-8,${encodeURIComponent(`Recovery codes. Each works once.\n\n${codes.join('\n')}\n`)}`; a.download = 'recovery-codes.txt'; a.click(); };
  return <><p>If you lose your phone, one of these codes lets you back in. Each works once. Print them or keep them somewhere that is not this computer. They are not shown again.</p><ul className="codes mono">{codes.map((c) => <li key={c}>{c}</li>)}</ul><div className="row" style={{ margin: '.8rem 0' }}><Button onClick={save}>Save as a file</Button><Button onClick={() => print()}>Print</Button></div></>;
}

export function Setup(p: { url?: string; home?: string }) { return p.url ? <div className="lonely"><Choose {...p} /></div> : <Door><Choose {...p} /></Door>; }
function Choose({ url = '/api/setup', home = '/signin' }: { url?: string; home?: string }) {
  const [done, set] = useState(false);
  if (done) return <div className="signin"><h1>Password saved</h1><p>Keep your phone near you. The first time you sign in, you connect it to your account.</p><p><a className="btn main" href={home}>Sign in</a></p></div>;
  return (
    <div className="signin"><h1>Choose your password</h1><Form submit="Save password" onSave={async (v) => {
      if (v.password !== v.again) throw new Error('The two passwords do not match');
      await call('POST', url, { token: location.hash.slice(1), password: v.password });
      set(true);
    }}><Input label="Password" name="password" type="password" autoComplete="new-password" minLength={12} required hint="At least 12 characters. A few unrelated words work well." /><Input label="Type it again" name="again" type="password" autoComplete="new-password" required /></Form></div>
  );
}
