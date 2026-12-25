import { useEffect, useState } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { ApiError, call, signedOut, useData } from './api.ts';
import { CodeBox, MeContext, Toasts, useCan, useMe, type Me } from './ui.tsx';
import { Setup, SignIn } from './pages/SignIn.tsx';
import { Morning } from './pages/Morning.tsx';
import { MyWork } from './pages/MyWork.tsx';
import { WorkList } from './pages/WorkList.tsx';
import { TaskPage } from './pages/Task.tsx';
import { StatusBoard } from './pages/Status.tsx';
import { Messages } from './pages/Messages.tsx';
import { Jobs } from './pages/Jobs.tsx';
import { Team } from './pages/Team.tsx';
import { Clients } from './pages/Clients.tsx';
import { ClientPage } from './pages/Client.tsx';
import { Pipeline } from './pages/Pipeline.tsx';
import { Chase } from './pages/Chase.tsx';
import { Documents, Share } from './pages/Documents.tsx';
import { Billing } from './pages/Billing.tsx';
import { Registers } from './pages/Registers.tsx';
import { DueDates } from './pages/DueDates.tsx';
import { Settings } from './pages/Settings.tsx';
import { Import } from './pages/Import.tsx';
import { Leave } from './pages/Leave.tsx';
import { Notices } from './pages/Notices.tsx';

export default function App() {
  const [me, set] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState('');
  const load = () => call<Me>('GET', '/api/me').then(set, (e: ApiError) => (e.status === 401 ? set(null) : setError(e.message)));
  useEffect(() => { void load(); if ('serviceWorker' in navigator && window.isSecureContext) void navigator.serviceWorker.register('/sw.js').catch(() => {}); addEventListener('me-changed', load); const off = signedOut.on(() => set(null)); return () => { off(); removeEventListener('me-changed', load); }; }, []);
  if (location.pathname === '/setup') return <Setup />;
  if (error) return <div className="signin"><p className="error">{error}</p><button className="btn plain" onClick={() => location.reload()}>Try again</button></div>;
  if (me === undefined) return null;
  if (me === null) return <SignIn onDone={load} />;
  return <MeContext.Provider value={me}><Shell /><Toasts /><CodeBox /></MeContext.Provider>;
}

function Shell() {
  const can = useCan();
  const { user, firm } = useMe();
  const [path] = useLocation();
  const waiting = useData<{ total: number }>('/api/work?waiting=1&slice=in_review&limit=1').data?.total;
  const [beat, setBeat] = useState(0);
  useEffect(() => { const t = setInterval(() => document.visibilityState === 'visible' && setBeat((b) => b + 1), 60_000); return () => clearInterval(t); }, []);
  const fresh = useData<{ n: number }>(`/api/notifications/count?${beat}`).data?.n;
  const [unread, setUnread] = useState(0);
  useEffect(() => { if (fresh !== undefined) setUnread(fresh); }, [fresh]);
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  const item = (to: string, label: string, n?: number) => <Link href={to} className={(to === '/' ? path === '/' : path.startsWith(to)) ? 'on' : ''}>{label}{!!n && <b>{n}</b>}</Link>;
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <strong>{firm.legal_name}</strong>
        {can.office ? <>
          <div>{item('/', 'Morning')}{item('/status', 'Status')}{item('/work', 'Work')}{item('/review', 'Waiting for me', waiting)}{item('/mine', 'My tasks')}{item('/notices', 'Notices', unread)}{item('/team', 'Team load')}{item('/leave', 'Leave')}</div>
          <div>{item('/clients', 'Clients')}{item('/chase', 'Documents needed')}{item('/documents', 'Documents')}{item('/messages', 'Messages')}{can.add && item('/pipeline', 'Enquiries')}{can.fees && item('/billing', 'Billing')}{item('/registers', 'DSC and UDIN')}</div>
          <div>{item('/due-dates', 'Due dates')}{item('/settings', can.admin ? 'Settings' : 'My account')}</div>
        </> : <div>{item('/', 'My work')}{item('/notices', 'Notices', unread)}{can.approve && item('/review', 'Waiting for me', waiting)}{item('/clients', 'Clients')}{item('/documents', 'Documents')}{can.add && item('/pipeline', 'Enquiries')}{can.fees && item('/billing', 'Billing')}{item('/leave', 'Leave')}{item('/settings', 'Account')}</div>}
        <div className="foot"><button onClick={() => call('POST', '/api/logout', {}).finally(() => location.assign('/'))}>Sign out <span className="signout-name">{user.name.split(' ')[0]}</span></button></div>
      </nav>
      <div><Jobs />
      <Switch>
        <Route path="/">{can.office ? <Morning /> : <MyWork />}</Route>
        <Route path="/mine"><MyWork /></Route>
        <Route path="/work"><WorkList /></Route>
        <Route path="/review"><WorkList waiting /></Route>
        <Route path="/t/:id">{(p) => <TaskPage id={p.id} key={p.id} />}</Route>
        <Route path="/status"><StatusBoard /></Route>
        <Route path="/team"><Team /></Route>
        <Route path="/clients"><Clients /></Route>
        <Route path="/clients/:id">{(p) => <ClientPage id={p.id} key={p.id} />}</Route>
        <Route path="/import"><Import /></Route>
        <Route path="/pipeline"><Pipeline /></Route>
        <Route path="/chase"><Chase /></Route>
        <Route path="/documents"><Documents /></Route>
        <Route path="/messages"><Messages /></Route>
        <Route path="/share"><Share /></Route>
        <Route path="/billing"><Billing /></Route>
        <Route path="/registers"><Registers /></Route>
        <Route path="/due-dates"><DueDates /></Route>
        <Route path="/notices"><Notices /></Route>
        <Route path="/leave"><Leave /></Route>
        <Route path="/settings"><Settings /></Route>
        <Route><Redirect to="/" /></Route>
      </Switch></div>
    </div>
  );
}
