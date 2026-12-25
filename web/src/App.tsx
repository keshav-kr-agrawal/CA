import { BellDot, Building2, CalendarDays, ChartNoAxesColumn, CircleHelp, ClipboardList, Files, FileStack, Inbox, IndianRupee, KeyRound, ListChecks, LogOut, Menu, MessageSquareText, Scale, Search as Glass, Settings2, Sun, TreePalm, UserPlus, Users, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { ApiError, call, signedOut, useData } from './api.ts';
import { CodeBox, MeContext, Page, Toasts, useCan, useMe, type Me } from './ui.tsx';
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
import { CreditBoard, CreditPage } from './pages/Credit.tsx';
import { Help } from './pages/Help.tsx';
import { openSearch, Search } from './pages/Search.tsx';
import { Mark } from './brand.tsx';

const Landing = lazy(() => import('./pages/Landing.tsx'));
export interface Item { to: string; label: string; icon: LucideIcon; n?: number; also?: string }

export default function App() {
  const [me, set] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState('');
  const load = () => call<Me>('GET', '/api/me').then(set, (e: ApiError) => (e.status === 401 ? set(null) : setError(e.message)));
  useEffect(() => { void load(); if ('serviceWorker' in navigator && window.isSecureContext) void navigator.serviceWorker.register('/sw.js').catch(() => {}); addEventListener('me-changed', load); const off = signedOut.on(() => set(null)); return () => { off(); removeEventListener('me-changed', load); }; }, []);
  if (location.pathname === '/setup') return <Setup />;
  if (error) return <div className="signin"><p className="error">{error}</p><button className="btn plain" onClick={() => location.reload()}>Try again</button></div>;
  if (me === undefined) return null;
  if (me === null) return location.pathname === '/' ? <Suspense fallback={null}><Landing /></Suspense> : <SignIn onDone={() => { if (/^\/(signin|register)$/.test(location.pathname)) history.replaceState(null, '', '/'); void load(); }} />;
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
  const [menu, setMenu] = useState(false);
  useEffect(() => { setMenu(false); }, [path]);
  const review: Item = { to: '/review', label: 'Waiting for me', icon: Inbox, n: waiting, also: 'review approve sign' };
  const notices: Item = { to: '/notices', label: 'Alerts', icon: BellDot, n: unread, also: 'notices' };
  const groups: [string, (Item | false)[]][] = can.office ? [
    ['Work', [{ to: '/', label: 'Today', icon: Sun, also: 'morning home' }, review, { to: '/work', label: 'All work', icon: ListChecks }, { to: '/mine', label: 'My tasks', icon: ClipboardList }, { to: '/status', label: 'Status', icon: ChartNoAxesColumn, also: 'board progress' }, { to: '/credit', label: 'GST credit', icon: Scale, also: 'itc gstr-2b 2b reconciliation purchase register input tax supplier' }, { to: '/team', label: 'Team load', icon: Users, also: 'assign capacity' }]],
    ['Clients', [{ to: '/clients', label: 'Clients', icon: Building2 }, { to: '/chase', label: 'Documents needed', icon: FileStack, also: 'missing reminders outbox' }, { to: '/documents', label: 'Documents', icon: Files, also: 'files' }, { to: '/messages', label: 'Messages', icon: MessageSquareText, also: 'whatsapp email' }, can.add && { to: '/pipeline', label: 'Enquiries', icon: UserPlus, also: 'new client proposal' }]],
    ['Firm', [can.fees && { to: '/billing', label: 'Billing', icon: IndianRupee, also: 'invoice fees receipt tally' }, { to: '/registers', label: 'DSC and UDIN', icon: KeyRound, also: 'token signature' }, { to: '/due-dates', label: 'Due dates', icon: CalendarDays, also: 'extension holiday rules' }, { to: '/leave', label: 'Leave', icon: TreePalm, also: 'holiday away' }]],
  ] : [
    ['Work', [{ to: '/', label: 'My work', icon: ClipboardList }, can.approve && review]],
    ['Clients', [{ to: '/clients', label: 'Clients', icon: Building2 }, { to: '/documents', label: 'Documents', icon: Files }, can.add && { to: '/pipeline', label: 'Enquiries', icon: UserPlus }]],
    ['Firm', [can.fees && { to: '/billing', label: 'Billing', icon: IndianRupee }, { to: '/leave', label: 'Leave', icon: TreePalm }]],
  ];
  const foot: Item[] = [notices, { to: '/settings', label: can.admin ? 'Settings' : 'My account', icon: Settings2, also: 'people security password sign-in' }, { to: '/help', label: 'Help', icon: CircleHelp }];
  const on = (to: string) => (to === '/' ? path === '/' : path.startsWith(to));
  const link = (x: Item) => <Link key={x.to} href={x.to} className={on(x.to) ? 'on' : ''} aria-current={on(x.to) ? 'page' : undefined}><x.icon className="i" aria-hidden="true" />{x.label}{!!x.n && <span className="count">{x.n > 99 ? '99+' : x.n}</span>}</Link>;
  const all = [...groups.flatMap(([, x]) => x), ...foot].filter(Boolean) as Item[];
  const [first, second] = can.office ? ['/', '/work'] : ['/', '/clients'];
  const bar = all.filter((x) => x.to === first || x.to === second).map((x) => ({ ...x, label: x.label === 'All work' ? 'Work' : x.label }));
  return (
    <div className="shell">
      <aside className={menu ? 'side open' : 'side'}>
        <Link href="/" className="firm"><Mark /><b>{firm.legal_name}</b></Link>
        <button className="find" onClick={() => { setMenu(false); openSearch(); }}><Glass className="i" aria-hidden="true" />Find anything<kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd></button>
        <nav className="nav" aria-label="Main">{groups.map(([name, items]) => { const shown = items.filter(Boolean) as Item[]; return shown.length > 0 && <div key={name}><h2>{name}</h2>{shown.map(link)}</div>; })}</nav>
        <div className="side-foot nav"><div>{foot.map(link)}<button onClick={() => call('POST', '/api/logout', {}).finally(() => location.assign('/signin'))}><LogOut className="i" aria-hidden="true" />Sign out <span className="muted">{user.name.split(' ')[0]}</span></button></div></div>
      </aside>
      <nav className="phone-bar" aria-label="Quick">{bar.map(link)}<button onClick={openSearch}><Glass className="i" aria-hidden="true" />Find</button>{link(notices)}<button className={menu ? 'on' : ''} aria-expanded={menu} onClick={() => setMenu(!menu)}><Menu className="i" aria-hidden="true" />Menu</button></nav>
      <Search pages={all} />
      <div><Jobs />
      <Switch>
        <Route path="/">{can.office ? <Morning /> : <MyWork />}</Route>
        <Route path="/mine"><MyWork /></Route>
        <Route path="/work"><WorkList /></Route>
        <Route path="/review"><WorkList waiting /></Route>
        <Route path="/t/:id">{(p) => <TaskPage id={p.id} key={p.id} />}</Route>
        <Route path="/t/:id/credit">{(p) => <CreditPage id={p.id} key={p.id} />}</Route>
        <Route path="/credit"><CreditBoard /></Route>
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
        <Route path="/help"><Help /></Route>
        <Route path="/signin"><Redirect to="/" /></Route>
        <Route path="/register"><Redirect to="/" /></Route>
        <Route><Page title="There is nothing here"><p>The address may be old or mistyped. <Link href="/">Go to the start page</Link></p></Page></Route>
      </Switch></div>
    </div>
  );
}
