import { AlertTriangle, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router'
import { age, amount, money, words } from '../format.ts'
import { useSession } from '../session.tsx'

export const LINES: Record<string, string> = { 'Front desk': 'desk', Clinical: 'clinical', Diagnostics: 'diag', 'Pharmacy and stores': 'pharm', Money: 'money', People: 'people', Support: 'support', Management: 'manage' }
export const TitleSlot = createContext<HTMLElement | null>(null)
export const Where = createContext<(module: string) => void>(() => {})

/** The title sits in the bar at the top, at the end of the department's floor line. */
export function Page({ title, module, lead, acts, children }: { title: string; module?: string; lead?: ReactNode; acts?: ReactNode; children: ReactNode }) {
  const slot = useContext(TitleSlot), where = useContext(Where), { me } = useSession()
  useEffect(() => { document.title = `${title} - ${me.hospital.name}` }, [title, me.hospital.name])
  useEffect(() => { where(module ?? '') }, [module, where])
  return <>{slot && createPortal(<h1 title={title}>{title}</h1>, slot)}{(lead || acts) && <div className="lead">{lead ? <p>{lead}</p> : null}{acts && <div className="row acts">{acts}</div>}</div>}{children}</>
}
export const Sheet = ({ title, acts, children, flush }: { title?: ReactNode; acts?: ReactNode; children: ReactNode; flush?: boolean }) =>
  <section className="sheet">{(title || acts) && <header><h2>{title}</h2>{acts && <div className="row">{acts}</div>}</header>}{flush ? children : <div className="in">{children}</div>}</section>
export const Empty = ({ children, act }: { children: ReactNode; act?: ReactNode }) => <div className="empty"><p>{children}</p>{act}</div>
export const Problem = ({ error, retry }: { error: Error; retry?: () => void }) => <div className="note bad" role="alert"><p>{error.message}</p>{retry && <button className="btn sm" style={{ marginTop: 8 }} onClick={retry}>Try again</button>}</div>
/** Handles the three states every screen has: loading, failed, ready. */
export function Ready<T>({ q, children }: { q: { data?: T; error: Error | null; refetch: () => void }; children: (d: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>
  if (q.error) return <Problem error={q.error} retry={q.refetch} />
  return <p className="empty" aria-busy="true">Loading</p>
}

export interface Col<T> { h: string; v: (r: T) => ReactNode; num?: boolean; w?: number | string }
export function Table<T extends Record<string, any>>({ rows, cols, empty = 'Nothing here yet.', onRow, to, foot, stale, keyOf, act }: { rows: T[] | undefined; cols: Col<T>[]; empty?: ReactNode; act?: ReactNode; onRow?: (r: T) => void; to?: (r: T) => string; foot?: ReactNode[]; stale?: boolean; keyOf?: (r: T, i: number) => string | number }) {
  const go = useNavigate()
  if (!rows) return <p className="empty" aria-busy="true">Loading</p>
  if (!rows.length) return <Empty act={act}>{empty}</Empty>
  const open = (r: T) => (to ? go(to(r)) : onRow?.(r))
  return <div className={`tw${stale ? ' dim' : ''}`}><table className="fold"><thead><tr>{cols.map((c, i) => <th key={i} className={c.num ? 'num' : ''} style={{ width: c.w }}>{c.h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={keyOf?.(r, i) ?? r.id ?? i} className={to || onRow ? 'go' : ''} onClick={to || onRow ? (e) => { if (!(e.target as HTMLElement).closest('a,button,input,select') && !getSelection()?.toString()) open(r) } : undefined}>
      {cols.map((c, j) => <td key={j} data-h={c.h} className={c.num ? 'num' : ''}>{j === 0 && to ? <Link className="cell" to={to(r)}>{c.v(r)}</Link> : j === 0 && onRow ? <button className="linkish" onClick={() => open(r)}>{c.v(r)}</button> : c.v(r)}</td>)}</tr>)}</tbody>
    {foot && <tfoot><tr>{foot.map((f, i) => <td key={i} data-h={i ? cols[i]?.h : ''} className={cols[i]?.num ? 'num' : ''}>{f}</td>)}</tr></tfoot>}</table></div>
}
export function Pager({ total, page, set, size = 50 }: { total: number | undefined; page: number; set: (n: number) => void; size?: number }) {
  if (!total || total <= size) return null
  const last = Math.ceil(total / size)
  return <div className="pager"><span>{(page - 1) * size + 1} to {Math.min(page * size, total)} of {total}</span><div className="row"><button className="btn sm" disabled={page <= 1} onClick={() => set(page - 1)}><ChevronLeft size={16} />Back</button><button className="btn sm" disabled={page >= last} onClick={() => set(page + 1)}>Next<ChevronRight size={16} /></button></div></div>
}
/** A search box that waits until you stop typing. */
export function Find({ value, set, placeholder = 'Search', label }: { value: string; set: (v: string) => void; placeholder?: string; label?: string }) {
  const [t, setT] = useState(value), last = useRef(value)
  useEffect(() => { if (value !== last.current) { last.current = value; setT(value) } }, [value])
  useEffect(() => { if (t === last.current) return; const x = setTimeout(() => { last.current = t; set(t) }, 250); return () => clearTimeout(x) }, [t, set])
  return <div className="find-box"><Search size={17} aria-hidden /><input type="search" value={t} onChange={(e) => setT(e.target.value)} placeholder={placeholder} aria-label={label ?? placeholder} /></div>
}
export const Seg = <T extends string>({ value, set, options, label }: { value: T; set: (v: T) => void; options: [T, ReactNode][]; label: string }) =>
  <div className="seg" role="group" aria-label={label}>{options.map(([k, l]) => <button key={k} type="button" aria-pressed={k === value} onClick={() => set(k)}>{l}</button>)}</div>
export const Facts = ({ of }: { of: [string, ReactNode, 'wide'?][] }) => <dl className="facts">{of.filter(([, v]) => v != null && v !== '' && v !== false).map(([k, v, w]) => <div key={k} className={w}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>

const TONES: Record<string, 'good' | 'warn' | 'bad'> = {}
for (const s of 'paid completed verified released done approved free available dispensed delivered active settled received final issued live_birth working arrived seen given ready returned accepted resolved closed finished clean matched negative fitted handed_over yes success registered normal agreed'.split(' ')) TONES[s] = 'good'
for (const s of 'waiting requested draft submitted part_received part_dispensed collected in_progress resulted booked reported open sent cleaning untested new running in_theatre inside held urgent washing assigned on_scene picked_up needs_repair scheduled high provisional medium part_paid preparing moderate investigating planned ordered sent_again back in_treatment retainer in_repair'.split(' ')) TONES[s] = 'warn'
for (const s of 'rejected cancelled expired discarded declined positive failed missed died out_of_order out_of_use refused stat emergency severe serious death stillbirth overdue stopped stopped_early lost'.split(' ')) TONES[s] = 'bad'
export const Status = ({ s, children }: { s?: string | null; children?: ReactNode }) => (s ? <span className={`st ${TONES[s] ?? ''}`}>{children ?? words(s)}</span> : null)
export const TRIAGE: Record<number, string> = { 1: 'Resuscitation', 2: 'Emergency', 3: 'Urgent', 4: 'Less urgent', 5: 'Not urgent' }
export const Triage = ({ n }: { n?: number | null }) => (n ? <span className={`st ${n <= 2 ? 'bad' : n === 3 ? 'warn' : 'good'}`}>{n}. {TRIAGE[n]}</span> : <span className="muted">Not triaged</span>)
export const News = ({ n }: { n?: number | null }) => (n == null ? null : <span className={`score ${n >= 7 ? 'high' : n >= 5 ? 'mid' : ''}`} title="Early warning score (NEWS2)">{n}</span>)
export const Owes = ({ n }: { n: number }) => (n > 0 ? <span className="strong bad nowrap">{amount(n)}</span> : n < 0 ? <span className="nowrap">{amount(-n)} credit</span> : <span className="good">Paid</span>)
export const Person = ({ p, hint }: { p: any; hint?: ReactNode }) => <><span className="strong">{p.patient_name ?? p.name}</span> <span className="muted small nowrap">{p.mrn}, {age(p.dob)} {p.sex}</span>{p.allergies?.length > 0 && <span className="bad small nowrap" title={`Allergic to ${p.allergies.join(', ')}`}> <AlertTriangle size={13} style={{ verticalAlign: -1 }} aria-hidden /> Allergy</span>}{hint && <div className="muted small">{hint}</div>}</>

/** Who this screen is about. Looks like the band on the patient's wrist, and shows allergies first. */
export function Band({ p, children }: { p: any; children?: ReactNode }) {
  const { can } = useSession(), name = p.patient_name ?? p.name, allergies: string[] = (p.allergies ?? []).map((a: any) => (typeof a === 'string' ? a : a.substance)), pid = p.patient_id ?? p.id
  return <div className="band" role="group" aria-label="Patient"><div className="who">{can('patients.view') ? <Link to={`/patient/${pid}`}>{name}</Link> : <strong>{name}</strong>}<span className="nowrap">{p.mrn}</span><span className="nowrap">{age(p.dob)}{p.dob_estimated ? ' (estimated)' : ''}, {p.sex}</span>{p.blood_group && <span className="nowrap">Blood {p.blood_group}</span>}{p.phone && <span className="nowrap">{p.phone}</span>}{p.deceased_at && <span className="strong bad">Deceased</span>}{children}</div>
    <div className={`alg${allergies.length ? '' : ' none'}`}>{allergies.length ? <><AlertTriangle size={18} aria-hidden /><span>Allergic to {allergies.join(', ')}</span></> : 'No known allergies'}</div><div className="holes" aria-hidden /></div>
}
export const Bill = ({ b, owes }: { b: any; owes?: string }) => <div className="sum"><div><span>Total</span><span className="num">{amount(b.total)}</span></div>{b.payer_share > 0 && <div><span>Insurer pays</span><span className="num">{amount(b.payer_share)}</span></div>}<div><span>Paid</span><span className="num">{amount(b.paid)}</span></div><div className="big"><span>{b.balance < 0 ? 'To refund' : owes ?? 'Patient owes'}</span><span className={b.balance > 0 ? 'bad' : ''}>{money(Math.abs(b.balance))}</span></div></div>

/** Saves rows as a spreadsheet file. Cells that look like formulas are made harmless. */
export function saveCsv(name: string, head: string[], rows: unknown[][]) {
  const cell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?[\d.]+$/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s }
  const url = URL.createObjectURL(new Blob([`\ufeff${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv' }))
  const a = document.createElement('a'); a.href = url; a.download = `${name}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function readCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]]; let cell = '', q = false
  const src = text.replace(/^\ufeff/, ''), sep = (src.split('\n')[0]!.match(/;/g)?.length ?? 0) > (src.split('\n')[0]!.match(/,/g)?.length ?? 0) ? ';' : ','
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (q) { if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false; else cell += c } else if (c === '"') q = true
    else if (c === sep) { rows.at(-1)!.push(cell); cell = '' } else if (c === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]) } else cell += c
  }
  rows.at(-1)!.push(cell); const [head = [], ...body] = rows.filter((r) => r.some((c) => c.trim()))
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}
export const Powered = () => <span>Powered by <a href="https://pizzatechnologies.dpdns.org" target="_blank" rel="noopener">Pizza Technologies</a></span>
