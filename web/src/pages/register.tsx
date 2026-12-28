import { Download, Plus, Printer, Upload } from 'lucide-react'
import { useCallback, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Register } from '../../../server/registers/types.ts'
import { call, qs, useGet, useSend } from '../api.ts'
import { amount, day, money, num, today, when, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { useAsk } from '../ui/dialog.tsx'
import { Dialog } from '../ui/dialog.tsx'
import { MoneyInput, type Field, type Values } from '../ui/fields.tsx'
import { Facts, Find, Pager, Ready, readCsv, saveCsv, Sheet, Status, Table } from '../ui/kit.tsx'
import { toast } from '../ui/toast.tsx'

export type Reg = Pick<Register, 'key' | 'module' | 'label' | 'one' | 'fields' | 'visit' | 'charge' | 'empty' | 'import' | 'noAdd' | 'dateField'> & { can_edit: boolean; search: boolean; bulk?: { key: string; label: string }; actions?: { key: string; label: string; when?: Record<string, string[]>; tone?: 'danger'; ask?: Field[]; need?: string[] }[] }
export const useMeta = () => useGet<{ registers: Reg[]; note_kinds: Record<string, string[]> }>('/meta').data

/** Keeps filters in the address, so Back returns to the same list. */
export function useParam(name: string, fallback = ''): [string, (v: string) => void] {
  const [p, setP] = useSearchParams()
  const set = useCallback((v: string) => setP((o) => { const n = new URLSearchParams(o); if (v && v !== fallback) n.set(name, v); else n.delete(name); if (name !== 'page') n.delete('page'); return n }, { replace: true }), [name, fallback, setP])
  return [p.get(name) ?? fallback, set]
}
export const usePage = (): [number, (n: number) => void] => { const [v, set] = useParam('page', '1'); return [Number(v), (n) => set(String(n))] }

const STATES = new Set(['status', 'urgency', 'priority', 'severity', 'outcome', 'state', 'risk', 'decision'])
export function show(f: Field, r: any, plain = false): any {
  const v = r[f.name]
  if (v == null || v === '') return ''
  switch (f.type) {
    case 'ref': return f.ref === 'patients' && !plain ? <Link to={`/patient/${v}`}>{r[`${f.name}__label`]}</Link> : r[`${f.name}__label`]
    case 'money': return plain ? v / 100 : amount(v)
    case 'date': return plain ? v : day(v)
    case 'datetime': return plain ? v : when(v)
    case 'bool': return v ? 'Yes' : 'No'
    case 'select': return !plain && STATES.has(f.name) ? <Status s={String(v)} /> : words(String(v))
    case 'number': return plain ? v : num(v)
    default: return v
  }
}
const editable = (r: Reg) => r.fields.filter((f) => !f.auto) as Field[]

/** Opens the add form for a register, with some answers already filled in. */
export function useAdd() {
  const ask = useAsk()
  return (r: Reg, values: Values = {}, labels: Values = {}, then?: (row: any) => void) => ask({
    title: `New ${r.one.charAt(0).toLowerCase()}${r.one.slice(1)}`, fields: editable(r), values, labels: { ...values, ...labels }, lock: (f) => f.name === 'patient_id' && !!values.patient_id, to: ['POST', `/r/${r.key}`], done: `${r.one} saved`, large: editable(r).length > 14, then, button: 'Save',
    note: r.visit === 'needed' ? <p className="muted small">The patient needs an open visit.{r.charge ? ' The charge goes on that bill.' : ''}</p> : undefined,
  })
}

function Prices({ s, close }: { s: any; close: () => void }) {
  const q = useGet(`/services/${s.id}/prices`), [send] = useSend()
  return <Dialog title={`Insurer prices for ${s.name}`} sub={`Usual price ${money(s.price)}. Leave a box empty to use it.`} onClose={close}><div className="dl-b"><Ready q={q}>{(rows: any[]) => rows.length ? <table><tbody>{rows.map((p) => <tr key={p.payer_id}><td>{p.name}</td><td style={{ width: 160 }}><PriceBox value={p.price ?? null} label={`Price for ${p.name}`} save={(price) => send('PUT', `/services/${s.id}/prices`, { payer_id: p.payer_id, price }, 'Price saved')} /></td></tr>)}</tbody></table> : <p className="muted">Add insurers first, under Billing.</p>}</Ready></div></Dialog>
}
function PriceBox({ value, save, label }: { value: number | null; save: (v: number | null) => void; label: string }) { const [v, set] = useState(value); return <MoneyInput aria-label={label} value={v} onChange={set} onBlur={() => { if (v !== value) save(v) }} /> }

/** Records a patient takes home on paper. */
const PRINTS: Record<string, (row: any) => string> = { glasses_rx: (x) => `/print/glasses/${x.id}`, hearing_tests: (x) => `/print/hearing/${x.id}`, dental_plans: (x) => `/print/dental_plan/${x.patient_id}` }
export function Row({ r, id, close }: { r: Reg; id: number; close: () => void }) {
  const q = useGet(`/r/${r.key}/${id}`, { keep: false }), ask = useAsk(), { can } = useSession(), [send, busy] = useSend(), [prices, setPrices] = useState(false), print = q.data && PRINTS[r.key] && <Link className="btn" to={PRINTS[r.key]!(q.data)}><Printer size={16} />Print</Link>
  return <Dialog title={q.data?._title ? q.data._title[0].toUpperCase() + q.data._title.slice(1) : r.one} sub={r.one} onClose={close} large={r.fields.length > 14}><div className="dl-b"><Ready q={q}>{(row) => <Facts of={[...r.fields.map((f): [string, any, 'wide'?] => [f.label, f.type === 'bool' && !row[f.name] ? '' : show(f as Field, row), f.type === 'textarea' ? 'wide' : undefined]), ['Added', when(row.created_at)]]} />}</Ready></div>
    {q.data && !r.can_edit && print && <div className="dl-f">{print}</div>}{q.data && r.can_edit && <div className="dl-f" style={{ justifyContent: 'flex-start' }}>
      {r.actions?.filter((a) => Object.entries(a.when ?? {}).every(([k, vals]) => vals.includes(String(q.data[k])))).map((a) => <button key={a.key} disabled={busy} className={`btn ${a.tone ?? 'main-act'}`} onClick={() => (a.ask?.length || a.tone ? ask({ title: a.label, fields: (a.ask ?? []).map((f) => ({ ...f, required: f.required || a.need?.includes(f.name) })), values: q.data, labels: q.data, button: a.label, danger: a.tone === 'danger', to: ['POST', `/r/${r.key}/${id}/${a.key}`], done: (x) => x?.message ?? 'Saved' }) : send('POST', `/r/${r.key}/${id}/${a.key}`, {}, (x: any) => x?.message ?? 'Saved'))}>{a.label}</button>)}
      <button className="btn" onClick={() => ask({ title: `Change ${r.one.toLowerCase()}`, fields: editable(r), values: q.data, labels: q.data, lock: (f) => !!f.fixed, to: ['PATCH', `/r/${r.key}/${id}`], done: 'Changes saved', large: editable(r).length > 14, run: (v) => call('PATCH', `/r/${r.key}/${id}`, Object.fromEntries(Object.entries(v).filter(([k]) => !r.fields.find((f) => f.name === k)?.fixed))) })}>Change</button>
      {print}{r.key === 'services' && can('admin.settings') && <button className="btn" onClick={() => setPrices(true)}>Insurer prices</button>}
      {'active' in q.data ? <button className={`btn ${q.data.active ? 'danger' : ''}`} onClick={() => send('POST', `/r/${r.key}/${id}/remove`, {}, q.data.active ? 'Switched off' : 'Switched on')}>{q.data.active ? 'Switch off' : 'Switch on'}</button>
        : !q.data.archived_at && 'archived_at' in q.data && <button className="btn danger" onClick={() => ask({ title: `Remove this ${r.one.toLowerCase()}?`, note: 'It leaves the lists. A copy stays in the records, and the activity log keeps your name.', button: 'Remove', danger: true, to: ['POST', `/r/${r.key}/${id}/remove`], done: 'Removed', then: close })}>Remove</button>}
    </div>}{prices && <Prices s={q.data} close={() => setPrices(false)} />}</Dialog>
}

function Import({ r, close }: { r: Reg; close: () => void }) {
  const [rows, setRows] = useState<Record<string, string>[]>([]), [bad, setBad] = useState(''), [busy, setBusy] = useState(false), [send] = useSend(), fields = editable(r)
  const byHead = (h: string) => fields.find((f) => [f.label.toLowerCase(), f.name].includes(h.toLowerCase().trim()))
  const heads = Object.keys(rows[0] ?? {}), unknown = heads.filter((h) => !byHead(h)), missing = rows.length ? fields.filter((f) => f.required && f.default === undefined && !heads.some((h) => byHead(h) === f)) : []
  const go = async () => {
    setBusy(true); setBad('')
    try {
      const body = rows.map((x) => Object.fromEntries(Object.entries(x).flatMap(([h, v]) => { const f = byHead(h); if (!f || v === '') return []; return [[f.name, f.type === 'money' ? Math.round(Number(v.replace(/[^\d.-]/g, '')) * 100) : f.type === 'select' ? v.toLowerCase().replaceAll(' ', '_') : v]] })))
      const out = await call('POST', `/r/${r.key}/import`, { rows: body }); toast(`Added ${out.added}`); await send('GET', '/meta'); close()
    } catch (e: any) { setBad(e.message); setBusy(false) }
  }
  return <Dialog title={`Import ${r.label.toLowerCase()}`} onClose={close}><div className="dl-b" style={{ display: 'grid', gap: 14 }}>
    <p>Save your spreadsheet as CSV with these headings in the first row. <button className="btn quiet sm" onClick={() => saveCsv(`${r.key}-template`, fields.map((f) => f.label), [])}>Download an empty one</button></p>
    <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={async (e) => { const f = e.target.files?.[0]; setBad(''); if (f) { const x = readCsv(await f.text()); setRows(x); if (!x.length) setBad('No rows found in that file.') } }} />
    {bad && <p className="note bad" role="alert">{bad}</p>}{unknown.length > 0 && <p className="note warn">These columns will be ignored: {unknown.join(', ')}</p>}{missing.length > 0 && <p className="note bad">These columns are missing: {missing.map((f) => f.label).join(', ')}</p>}{rows.length > 0 && !missing.length && <p>{rows.length} {rows.length === 1 ? 'row' : 'rows'} ready. If one row is wrong, nothing is imported and you are told which.</p>}
  </div><div className="dl-f"><button className="btn" onClick={close}>Cancel</button><button className="btn main-act" disabled={!rows.length || !!missing.length || busy} onClick={go}>{busy ? 'Importing' : 'Import'}</button></div></Dialog>
}

export function RegisterList({ r }: { r: Reg }) {
  const [q, setQ] = useParam('q'), [from, setFrom] = useParam('from'), [to, setTo] = useParam('to'), [archived, setArchived] = useParam('archived'), [page, setPage] = usePage(), [params, setParams] = useSearchParams(), [importing, setImporting] = useState(false), add = useAdd(), [send, busy] = useSend()
  const filters = r.fields.filter((f) => f.filter && f.type === 'select'), chosen = Object.fromEntries(filters.map((f) => [`f_${f.name}`, params.get(`f_${f.name}`) ?? '']))
  const path = (more: object) => `/r/${r.key}${qs({ q, from, to, archived, ...chosen, ...more })}`, list = useGet(path({ page })), openId = Number(params.get('open')) || null, hasActive = r.fields.some((f) => f.name === 'active')
  const open = (id: number | null) => setParams((o) => { const n = new URLSearchParams(o); if (id) n.set('open', String(id)); else n.delete('open'); return n })
  const cols = r.fields.filter((f) => f.list), lead = cols[0]?.type === 'ref' && cols[0].ref === 'patients' ? [cols.find((f) => f.type !== 'ref' || f.ref !== 'patients')!, cols[0], ...cols.slice(1).filter((f) => f !== cols.find((x) => x.type !== 'ref' || x.ref !== 'patients'))] : cols
  const save = async () => { const rows: any[] = []; for (let p = 1; ; p++) { const x = await call('GET', path({ page: p, size: 200 })); rows.push(...x.rows); if (rows.length >= x.total || !x.rows.length) break } saveCsv(`${r.key}-${today()}`, r.fields.map((f) => f.label), rows.map((row) => r.fields.map((f) => show(f as Field, row, true)))) }
  return <>
    <div className="tools">{r.search && <Find value={q} set={setQ} placeholder={`Search ${r.label.toLowerCase()}`} />}
      {filters.map((f) => <select key={f.name} aria-label={f.label} value={chosen[`f_${f.name}`]} onChange={(e) => setParams((o) => { const n = new URLSearchParams(o); if (e.target.value) n.set(`f_${f.name}`, e.target.value); else n.delete(`f_${f.name}`); n.delete('page'); return n }, { replace: true })}><option value="">{f.label}: all</option>{f.options!.map((o) => <option key={o} value={o}>{words(o)}</option>)}</select>)}
      {r.dateField && <><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /><span className="muted">to</span><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></>}
      <div className="end"><label className="check small"><input type="checkbox" checked={!!archived} onChange={(e) => setArchived(e.target.checked ? '1' : '')} />{hasActive ? 'Show switched off' : 'Show removed'}</label>
        <button className="btn sm" onClick={save} disabled={!list.data?.total}><Download size={16} />Export</button>{r.can_edit && r.import && <button className="btn sm" onClick={() => setImporting(true)}><Upload size={16} />Import</button>}
        {r.can_edit && r.bulk && <button className="btn sm" disabled={busy} onClick={() => send('POST', `/r/${r.key}/bulk/${r.bulk!.key}`, {}, (x: any) => x.message)}>{r.bulk.label}</button>}
        {r.can_edit && !r.noAdd && <button className="btn sm main-act" onClick={() => add(r)}><Plus size={16} />New {r.one.toLowerCase()}</button>}</div></div>
    <Sheet flush><Ready q={list}>{(d) => <><Table rows={d.rows} stale={list.isPlaceholderData} onRow={(x: any) => open(x.id)} empty={q || from || to || Object.values(chosen).some(Boolean) ? 'Nothing matches these filters.' : r.empty ?? `No ${r.label.toLowerCase()} yet.`} cols={lead.map((f) => ({ h: f.label, num: f.type === 'money' || f.type === 'number', v: (x: any) => show(f as Field, x) }))} /><Pager total={d.total} page={page} set={setPage} /></>}</Ready></Sheet>
    {openId && <Row r={r} id={openId} close={() => open(null)} />}{importing && <Import r={r} close={() => setImporting(false)} />}
  </>
}
