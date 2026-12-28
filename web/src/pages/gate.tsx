import { useState } from 'react'
import { call } from '../api.ts'
import { FormFields, fld, Labelled, type Values } from '../ui/fields.tsx'
import { Powered } from '../ui/kit.tsx'

const Wall = () => <div className="wall" aria-hidden><ul className="signs">{([['desk', 'Front desk'], ['clinical', 'Consultation and wards'], ['diag', 'Laboratory and imaging'], ['pharm', 'Pharmacy and stores'], ['money', 'Billing and insurance'], ['people', 'Staff and payroll'], ['support', 'Support services']] as const).map(([c, t]) => <li key={c} style={{ '--line': `var(--${c})` } as any}>{t}</li>)}</ul></div>

export function Login({ pub }: { pub: any }) {
  const [v, setV] = useState({ username: '', password: '' }), [bad, setBad] = useState(''), [busy, setBusy] = useState(false)
  const enter = async (who: typeof v) => { setBusy(true); setBad(''); try { await call('POST', '/auth/login', who); location.reload() } catch (e: any) { setBad(e.message); setBusy(false) } }
  return <div className="gate"><div className="panel">
    <form onSubmit={(e) => { e.preventDefault(); void enter(v) }}>
      <div>{pub.logo && <img src={pub.logo} alt="" style={{ maxHeight: 64, maxWidth: 200, marginBottom: 12 }} />}<h1>{pub.name}</h1>{pub.tagline && <p className="muted">{pub.tagline}</p>}</div>
      {bad && <p className="note bad" role="alert" style={{ margin: 0 }}>{bad}</p>}
      <Labelled label="Username">{(a) => <input {...a} autoFocus autoComplete="username" autoCapitalize="none" value={v.username} onChange={(e) => setV({ ...v, username: e.target.value })} />}</Labelled>
      <Labelled label="Password">{(a) => <input {...a} type="password" autoComplete="current-password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />}</Labelled>
      <button className="btn main-act" disabled={busy || !v.username || !v.password}>{busy ? 'Signing in' : 'Sign in'}</button>
    </form>
    {pub.demo_users && <div className="demo-users"><h2>Try the demo as</h2><ul>{pub.demo_users.map((u: any) => <li key={u.username}><button disabled={busy} onClick={() => enter({ username: u.username, password: 'demo-hospital' })}><span className="strong">{u.role}</span><br /><span className="muted">{u.full_name}</span></button></li>)}</ul></div>}
    <footer><Powered /></footer></div><Wall /></div>
}

export function Setup({ pub }: { pub: any }) {
  const [v, setV] = useState<Values>({ size: 'hospital' }), [errors, setErrors] = useState<Record<string, string>>({}), [bad, setBad] = useState(''), [busy, setBusy] = useState(false)
  const fields = [...(pub.needs_code ? [fld('code', 'Setup code', { required: true, help: pub.code_help, wide: true })] : []), fld('hospital', 'Hospital or clinic name', { required: true, wide: true }), fld('branch', 'Town or branch', { required: true, wide: true }),
    fld('size', 'Kind of hospital', { type: 'select', wide: true, required: true, options: [['clinic', 'Clinic: outpatients, lab, pharmacy'], ['hospital', 'Hospital: adds wards, theatre, maternity, support'], ['dental', 'Dental hospital or clinic'], ['eye', 'Eye hospital or clinic'], ['ent', 'Ear, nose and throat hospital or clinic'], ['referral', 'Referral hospital: everything']], help: 'You can switch departments on or off later' }),
    fld('full_name', 'Your full name', { required: true }), fld('username', 'Your username', { required: true }), fld('password', 'Your password', { type: 'password', required: true, help: 'At least 10 characters', wide: true })]
  return <div className="gate"><div className="panel"><form style={{ maxWidth: 560 }} noValidate onSubmit={async (e) => { e.preventDefault(); setBusy(true); setBad(''); setErrors({}); try { await call('POST', '/setup', v); location.reload() } catch (x: any) { setErrors(x.fields ?? {}); setBad(x.message); setBusy(false) } }}>
    <div><h1>Set up your hospital</h1><p className="muted">This makes you the administrator. You add everyone else after.</p></div>{bad && <p className="note bad" role="alert" style={{ margin: 0 }}>{bad}</p>}
    <FormFields fields={fields} values={v} errors={errors} set={(k, x) => setV((o) => ({ ...o, [k]: x }))} /><button className="btn main-act" disabled={busy}>{busy ? 'Setting up' : 'Set up'}</button></form><footer><Powered /></footer></div><Wall /></div>
}

export function Password({ forced }: { forced?: boolean }) {
  const [v, setV] = useState<Values>({}), [errors, setErrors] = useState<Record<string, string>>({}), [bad, setBad] = useState(''), [busy, setBusy] = useState(false)
  return <form style={{ maxWidth: 420, display: 'grid', gap: 16 }} noValidate onSubmit={async (e) => {
    e.preventDefault(); setBad(''); setErrors({}); if (v.password !== v.again) { setErrors({ again: 'The two do not match' }); return }
    setBusy(true); try { await call('POST', '/auth/password', { current: v.current, password: v.password }); location.assign('/') } catch (x: any) { setErrors(x.fields ?? {}); setBad(x.message); setBusy(false) }
  }}>{forced && <div><h1>Choose your own password</h1><p className="muted">The one you were given works only once.</p></div>}{bad && <p className="note bad" role="alert" style={{ margin: 0 }}>{bad}</p>}
    <FormFields fields={[fld('current', 'Password now', { type: 'password', required: true, wide: true }), fld('password', 'New password', { type: 'password', required: true, wide: true, help: 'At least 10 characters. A few words together are easy to remember.' }), fld('again', 'New password again', { type: 'password', required: true, wide: true })]} values={v} errors={errors} set={(k, x) => setV((o) => ({ ...o, [k]: x }))} />
    <div className="row"><button className="btn main-act" disabled={busy}>Change password</button></div></form>
}
export const Gate = ({ children }: { children: React.ReactNode }) => <div className="gate"><div className="panel">{children}<footer><Powered /></footer></div><Wall /></div>
