import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { STATES } from '../format.ts';
import { Check, Form, Input, Select, Text } from '../ui.tsx';

type Step = 'password' | 'code' | 'enrol' | 'forgot' | 'mailed' | 'register' | 'asked';
/** Used by firms and, with `platform`, by whoever runs the platform. The two never share an account or a session. */
export function SignIn({ onDone, platform }: { onDone: () => void; platform?: boolean }) {
  const api = platform ? '/api/platform' : '/api';
  const [step, set] = useState<Step>(location.pathname === '/register' && !platform ? 'register' : 'password');
  const [enrol, setEnrol] = useState<{ secret: string; qr: string }>();
  const [offer, setOffer] = useState<{ signup: boolean; reset: boolean }>();
  useEffect(() => { if (!platform) { document.title = step === 'register' ? 'Register your firm' : 'Sign in'; void call('GET', '/api/public').then(setOffer, () => {}); } }, [step === 'register']);
  const back = <p><button className="link" onClick={() => { if (location.pathname === '/register') history.replaceState(null, '', '/'); set('password'); }}>Back to sign in</button></p>;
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
      <Input label="Firm name" name="firm_name" required maxLength={200} autoFocus /><div className="cols"><Select label="State" name="state" options={STATES.map((s) => [s, s])} /><Input label="ICAI firm registration no." name="frn" placeholder="123456W" /></div>
      <div className="cols"><Input label="Your name" name="admin_name" autoComplete="name" required /><Input label="Your email" name="admin_email" type="email" autoComplete="email" required /><Input label="Phone" name="phone" type="tel" autoComplete="tel" /></div><Text label="Anything we should know" name="note" rows={2} hint="For example how many people and clients. Do not write about a client here." /></Form>{back}</div>;
  if (step === 'asked') return <div className="signin"><h1>Thank you</h1><p>We have your details and will check them. If all is well, the link to choose your password goes to the email you gave.</p>{back}</div>;
  return (
    <div className="signin">
      <h1>{step === 'enrol' ? 'Set up your authenticator' : 'Enter your code'}</h1>
      {enrol && step === 'enrol' && <><p>Scan this with Google Authenticator, Microsoft Authenticator or any similar app. You will need a code from it each time you sign in.</p><img className="qr" src={enrol.qr} alt="QR code for your authenticator app" width={220} height={220} /><p className="small muted">Cannot scan? Type this key into the app: <span className="mono" style={{ overflowWrap: 'anywhere' }}>{enrol.secret}</span></p></>}
      <Form submit="Continue" onSave={async (v) => { await call('POST', `${api}/mfa/verify`, v); onDone(); }}><Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus /></Form>
    </div>
  );
}

export function Setup({ url = '/api/setup', home = '/' }: { url?: string; home?: string }) {
  const [done, set] = useState(false);
  if (done) return <div className="signin"><h1>Password saved</h1><p><a className="btn main" href={home}>Sign in</a></p></div>;
  return (
    <div className="signin"><h1>Choose your password</h1><Form submit="Save password" onSave={async (v) => {
      if (v.password !== v.again) throw new Error('The two passwords do not match');
      await call('POST', url, { token: location.hash.slice(1), password: v.password });
      set(true);
    }}><Input label="Password" name="password" type="password" autoComplete="new-password" minLength={12} required hint="At least 12 characters. A few unrelated words work well." /><Input label="Type it again" name="again" type="password" autoComplete="new-password" required /></Form></div>
  );
}
