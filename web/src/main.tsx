import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './styles.css';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { ClientUpload } from './pages/ClientUpload.tsx';

// The client's page loads on its own, so a slow phone never downloads the firm's app.
const App = lazy(() => import('./App.tsx'));
const Platform = lazy(() => import('./pages/Platform.tsx'));
const Approve = lazy(() => import('./pages/ClientApprove.tsx').then((m) => ({ default: m.ClientApprove })));
const approve = location.pathname.match(/^\/a\/([\w-]+)$/)?.[1];
const token = location.pathname.match(/^\/u\/([\w-]+)$/)?.[1];
createRoot(document.getElementById('root')!).render(<StrictMode>{token ? <ClientUpload token={token} /> : <Suspense fallback={null}>{approve ? <Approve token={approve} /> : /^\/platform(\/|$)/.test(location.pathname) ? <Platform /> : <App />}</Suspense>}</StrictMode>);
