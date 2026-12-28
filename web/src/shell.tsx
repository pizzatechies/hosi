import { Clock, KeyRound, LogOut, Menu, Search, UserRound } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { call, qs, useGet, useSend } from './api.ts'
import { age, clock } from './format.ts'
import { ICONS } from './nav.ts'
import { useSession } from './session.tsx'
import { LINES, Powered, TitleSlot, Where } from './ui/kit.tsx'

function PatientSearch() {
  const [q, setQ] = useState(''), [term, setTerm] = useState(''), [open, setOpen] = useState(false), go = useNavigate(), at = useLocation(), box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 200); return () => clearTimeout(t) }, [q])
  useEffect(() => { setQ(''); setOpen(false) }, [at.pathname])
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === '/' && !/^(input|textarea|select)$/i.test((e.target as HTMLElement).tagName)) { e.preventDefault(); input.current?.focus() } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [])
  const { data } = useGet(term.length > 1 && open && `/patients${qs({ q: term, size: 8 })}`)
  return <div ref={box} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) setOpen(false) }} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
    <form className="find-box" role="search" onSubmit={(e) => { e.preventDefault(); if (data?.rows.length === 1) go(`/patient/${data.rows[0].id}`); else go(`/m/patients${qs({ q })}`) }}><Search size={17} aria-hidden />
      <input ref={input} type="search" placeholder="Find a patient" aria-label="Find a patient by name, number or phone" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} />
      {open && term.length > 1 && data && <div className="results">{data.rows.map((p: any) => <Link key={p.id} to={`/patient/${p.id}`}>{p.name}<span>{p.mrn}, {age(p.dob)}</span></Link>)}{!data.rows.length && <p className="none">Nobody matches "{term}"</p>}</div>}
    </form></div>
}

function Account() {
  const { me } = useSession(), [open, setOpen] = useState(false), [send] = useSend(), { data } = useGet(open && '/clock'), box = useRef<HTMLDivElement>(null), at = useLocation()
  useEffect(() => setOpen(false), [at.pathname])
  const inside = data?.last && !data.last.time_out
  return <div className="acct" ref={box} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) setOpen(false) }} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
    <button aria-expanded={open} aria-label={`Account: ${me.user.full_name}`} onClick={() => setOpen(!open)}><UserRound size={22} /><span className="nm"><strong>{me.user.full_name}</strong><br /><span className="muted small">{me.branch.name}</span></span></button>
    {open && <div className="pop">
      <p className="small muted" style={{ padding: '4px 10px' }}>{me.roles.join(', ')}</p>
      {me.branches.length > 1 && <label>Branch<select value={me.branch.id} onChange={async (e) => { await call('POST', '/auth/branch', { branch_id: Number(e.target.value) }); location.assign('/') }}>{me.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
      {data?.employee && <button onClick={() => send('POST', '/clock', {}, inside ? 'Signed out of work' : 'Signed in to work')}><Clock size={17} />{inside ? `End work (since ${clock(data.last.time_in)})` : 'Start work'}</button>}
      <Link to="/password"><KeyRound size={17} />Change password</Link>
      <button onClick={async () => { await call('POST', '/auth/logout', {}).catch(() => {}); location.assign('/') }}><LogOut size={17} />Sign out</button>
    </div>}
  </div>
}

/** Hospitals paint lines on the floor to lead people to a department. This one leads from the menu to the page. */
function FloorLine({ side, title, stamp }: { side: HTMLElement | null; title: HTMLElement | null; stamp: string }) {
  const [y, setY] = useState<[number, number] | null>(null)
  useLayoutEffect(() => {
    if (!side || !title) return
    const nav = side.querySelector('nav')!
    const measure = () => {
      const a = side.querySelector('a.here')?.getBoundingClientRect(), n = nav.getBoundingClientRect(), t = title.getBoundingClientRect()
      const from = a && a.bottom > n.top && a.top < n.bottom ? a.top + a.height / 2 : null
      setY(from == null ? [-1, t.top + t.height / 2] : [from, t.top + t.height / 2])
    }
    side.querySelector('a.here')?.scrollIntoView({ block: 'nearest' }); measure()
    const o = new ResizeObserver(measure); o.observe(side); nav.addEventListener('scroll', measure, { passive: true })
    return () => { o.disconnect(); nav.removeEventListener('scroll', measure) }
  }, [side, title, stamp])
  if (!y) return null
  const [a, b] = y, near = a < 0 || Math.abs(a - b) < 16
  return <svg className="floor" aria-hidden><path d={near ? `M0 ${b}H20` : `M0 ${a}H2q8 0 8 ${a > b ? -8 : 8}V${a > b ? b + 8 : b - 8}q0 ${a > b ? -8 : 8} 8 ${a > b ? -8 : 8}h4`} /><circle cx="26" cy={b} r="6" /></svg>
}

export function Shell() {
  const { me, can } = useSession(), [open, setOpen] = useState(false), [find, setFind] = useState(false), [where, setWhere] = useState(''), at = useLocation()
  const [slot, setSlot] = useState<HTMLElement | null>(null), [side, setSide] = useState<HTMLElement | null>(null)
  useEffect(() => { setOpen(false); setFind(false); scrollTo(0, 0) }, [at.pathname])
  const shown = me.modules.filter((m) => m.on && (m.key === 'admin' ? can('admin.users', 'admin.settings', 'admin.audit') : can(`${m.key}.view`))), groups = [...new Set(shown.map((m) => m.group))]
  const here = me.modules.find((m) => m.key === where), line = `var(--${here ? LINES[here.group] : 'gentian'})`
  return <TitleSlot value={slot}><Where value={setWhere}><div className="shell" style={{ '--line': line } as any}>
    {open && <button className="veil" aria-label="Close menu" onClick={() => setOpen(false)} />}
    <aside className={`side${open ? ' open' : ''}`} ref={setSide} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
      <NavLink to="/" className="home">{me.hospital.logo && <img src={me.hospital.logo} alt="" />}<span>{me.hospital.name}</span></NavLink>
      <nav aria-label="Departments">{groups.map((g) => <div className="grp" key={g} style={{ '--line': `var(--${LINES[g]})` } as any}><p>{g}</p><ul>{shown.filter((m) => m.group === g).map((m) => { const I = ICONS[m.key]!; return <li key={m.key}><Link to={`/m/${m.key}`} className={where === m.key ? 'here' : ''} aria-current={where === m.key ? 'page' : undefined}><I size={18} aria-hidden />{m.label}</Link></li> })}</ul></div>)}</nav>
    </aside>
    <FloorLine side={side} title={slot} stamp={where + at.pathname} />
    <div className="main">
      <header className="top"><button className="btn quiet menu-btn" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={22} /></button><div className="title" ref={setSlot} />
        {can('patients.view') && <><button className="btn quiet only-small" aria-label="Find a patient" aria-expanded={find} onClick={() => setFind(!find)}><Search size={20} /></button><div className={`find${find ? ' open' : ''}`}><PatientSearch /></div></>}<Account /></header>
      {me.demo && <p className="demo">Demonstration. Every name and figure is made up. Do not enter real patients here.</p>}
      <main className="body"><Outlet /></main>
      <footer className="foot"><span>{me.hospital.name}, {me.branch.name}</span><Powered /></footer>
    </div></div></Where></TitleSlot>
}
