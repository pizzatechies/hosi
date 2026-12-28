import '@fontsource-variable/atkinson-hyperlegible-next/wght.css'
import './styles.css'
import { StrictMode, useEffect, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, Link, Outlet, useRouteError } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { queries, useGet } from './api.ts'
import { place } from './format.ts'
import { makeSession, SessionProvider, type Me } from './session.tsx'
import { Shell } from './shell.tsx'
import { AskProvider } from './ui/dialog.tsx'
import { Empty, Page, Powered, Problem, Sheet } from './ui/kit.tsx'
import { Toasts } from './ui/toast.tsx'
import { Board } from './pages/frontdesk.tsx'
import { Gate, Login, Password, Setup } from './pages/gate.tsx'

/** Who is using this, and what they may see. Everything else waits for the answer. */
function Entry() {
  const pub = useGet('/public'), me = useGet<Me>(pub.data && !pub.data.needs_setup && '/auth/me', { keep: false })
  useEffect(() => {
    const out = () => { queries.setQueryData(['/auth/me'], null); void queries.invalidateQueries({ queryKey: ['/auth/me'] }) }, changed = () => void queries.invalidateQueries({ queryKey: ['/auth/me'] })
    addEventListener('hosi:signed-out', out); addEventListener('hosi:changed', changed)
    return () => { removeEventListener('hosi:signed-out', out); removeEventListener('hosi:changed', changed) }
  }, [])
  const session = useMemo(() => { if (!me.data) return null; place.symbol = me.data.money.symbol; place.timezone = me.data.timezone; return makeSession(me.data) }, [me.data])
  if (pub.error) return <Gate><Problem error={pub.error} retry={pub.refetch} /></Gate>
  if (!pub.data) return null
  if (pub.data.needs_setup) return <Setup pub={pub.data} />
  if (me.error && me.error.status !== 401) return <Gate><Problem error={me.error} retry={me.refetch} /></Gate>
  if (!session) return me.isPending && me.fetchStatus !== 'idle' ? null : <Login pub={pub.data} />
  if (session.me.user.must_change_password) return <Gate><Password forced /></Gate>
  return <SessionProvider value={session}><AskProvider><Outlet /></AskProvider></SessionProvider>
}
function Missing() { return <Page title="Page not found"><Sheet><Empty act={<Link className="btn" to="/">Go to the home page</Link>}>There is nothing at this address.</Empty></Sheet></Page> }
function Broken() { const e = useRouteError(); console.error(e); return <div className="center"><h1>This screen stopped working</h1><p className="muted" style={{ margin: '8px 0 16px' }}>Nothing you saved is lost. Open it again, and tell your administrator if it keeps happening.</p><button className="btn main-act" onClick={() => location.assign('/')}>Go to the home page</button><p className="muted small" style={{ marginTop: 32 }}><Powered /></p></div> }

const page = (load: () => Promise<{ default: React.ComponentType }>) => ({ lazy: async () => ({ Component: (await load()).default }) })
const router = createBrowserRouter([{ Component: Entry, ErrorBoundary: Broken, HydrateFallback: () => null, children: [
  { path: '/display', element: <Board /> },
  { Component: Shell, children: [{ ErrorBoundary: Broken, children: [
    { index: true, ...page(() => import('./pages/home.tsx')) },
    { path: 'm/:module/:tab?', ...page(() => import('./pages/module.tsx')) },
    { path: 'patient/:id', ...page(() => import('./pages/patients.tsx')) }, { path: 'visit/:id', ...page(() => import('./pages/visit.tsx')) }, { path: 'order/:id', ...page(() => import('./pages/diagnostics.tsx')) },
    { path: 'rx/:id', ...page(async () => ({ default: (await import('./pages/stock.tsx')).Prescription })) }, { path: 'item/:id', ...page(async () => ({ default: (await import('./pages/stock.tsx')).Item })) }, { path: 'po/:id', ...page(async () => ({ default: (await import('./pages/stock.tsx')).PurchaseOrder })) },
    { path: 'bill/:id', ...page(async () => ({ default: (await import('./pages/money.tsx')).BillPage })) }, { path: 'claim/:id', ...page(async () => ({ default: (await import('./pages/money.tsx')).ClaimPage })) }, { path: 'payroll/:id', ...page(async () => ({ default: (await import('./pages/people.tsx')).PayrollRun })) },
    { path: 'print/:kind/:id', ...page(() => import('./pages/print.tsx')) }, { path: 'password', element: <Page title="Change password"><Sheet><Password /></Sheet></Page> }, { path: '*', element: <Missing /> },
  ] }] },
] }])

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={queries}><RouterProvider router={router} /><Toasts /></QueryClientProvider></StrictMode>)
