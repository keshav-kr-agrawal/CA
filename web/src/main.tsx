import '@fontsource-variable/anek-latin/wght.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './styles.css';
import { Component, lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClientUpload } from './pages/ClientUpload.tsx';

// The client's page loads on its own, so a slow phone never downloads the firm's app.
const App = lazy(() => import('./App.tsx'));
const Platform = lazy(() => import('./pages/Platform.tsx'));
const Approve = lazy(() => import('./pages/ClientApprove.tsx').then((m) => ({ default: m.ClientApprove })));
const approve = location.pathname.match(/^\/a\/([\w-]+)$/)?.[1];
const token = location.pathname.match(/^\/u\/([\w-]+)$/)?.[1];
const Privacy = lazy(() => import('./pages/Landing.tsx').then((m) => ({ default: m.Privacy })));

/** A fault in one screen must not leave someone looking at nothing. An old tab after an update lands here too, and reloading cures it. */
class Safe extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div className="client-page"><h1>This page stopped working</h1><p>Nothing you had already saved is lost. Loading it again usually puts it right.</p><p className="row"><button className="btn main" onClick={() => location.reload()}>Load again</button><a className="btn plain" href="/">Start page</a></p></div>;
  }
}
createRoot(document.getElementById('root')!).render(<StrictMode><Safe>{token ? <ClientUpload token={token} /> : <Suspense fallback={null}>{approve ? <Approve token={approve} /> : /^\/platform(\/|$)/.test(location.pathname) ? <Platform /> : location.pathname === '/privacy' ? <Privacy /> : <App />}</Suspense>}</Safe></StrictMode>);
