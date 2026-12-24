import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { Check, Form, Input } from '../ui.tsx';

export function SignIn({ onDone }: { onDone: () => void }) {
  const [step, set] = useState<'password' | 'code' | 'enrol'>('password');
  const [enrol, setEnrol] = useState<{ secret: string; qr: string }>();
  useEffect(() => { document.title = 'Sign in'; }, []);
  if (step === 'password')
    return <div className="signin"><h1>Sign in</h1><Form submit="Sign in" onSave={async (v) => {
      const r = await call('POST', '/api/login', v);
      if (r.next === 'done') return onDone();
      if (r.next === 'enrol') setEnrol(await call('POST', '/api/mfa/enrol', {}));
      set(r.next);
    }}><Input label="Email" name="email" type="email" autoComplete="username" required autoFocus /><Input label="Password" name="password" type="password" autoComplete="current-password" required /><Check name="shared" label="This is a shared computer" hint="Signs you out after 30 minutes without use" /></Form></div>;
  return (
    <div className="signin">
      <h1>{step === 'enrol' ? 'Set up your authenticator' : 'Enter your code'}</h1>
      {enrol && step === 'enrol' && <><p>Scan this with Google Authenticator, Microsoft Authenticator or any similar app. You will need a code from it each time you sign in.</p><img className="qr" src={enrol.qr} alt="QR code for your authenticator app" width={220} height={220} /><p className="small muted">Cannot scan? Type this key into the app: <span className="mono" style={{ overflowWrap: 'anywhere' }}>{enrol.secret}</span></p></>}
      <Form submit="Continue" onSave={async (v) => { await call('POST', '/api/mfa/verify', v); onDone(); }}><Input label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus /></Form>
    </div>
  );
}

export function Setup() {
  const [done, set] = useState(false);
  if (done) return <div className="signin"><h1>Password saved</h1><p><a className="btn main" href="/">Sign in</a></p></div>;
  return (
    <div className="signin"><h1>Choose your password</h1><Form submit="Save password" onSave={async (v) => {
      if (v.password !== v.again) throw new Error('The two passwords do not match');
      await call('POST', '/api/setup', { token: location.hash.slice(1), password: v.password });
      set(true);
    }}><Input label="Password" name="password" type="password" autoComplete="new-password" minLength={12} required hint="At least 12 characters. A few unrelated words work well." /><Input label="Type it again" name="again" type="password" autoComplete="new-password" required /></Form></div>
  );
}
