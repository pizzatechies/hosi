import { Plus, Printer } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { useGet } from '../api.ts'
import { age, amount, num, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { RefInput } from '../ui/fields.tsx'
import { Band, Empty, Ready, Sheet, Table } from '../ui/kit.tsx'
import { Row, show, useAdd, useMeta, useParam, type Reg } from './register.tsx'

/* The tooth chart. Teeth are laid out as the dentist sees them: the patient's right is on the left. */
const LETTERS: Record<string, string> = { decayed: 'D', filled: 'F', root_treated: 'R', crown: 'C', bridge: 'B', implant: 'I', broken: 'X', missing: '', watch: 'W' }
const row = (q: number, n: number, rev: boolean) => { const l = Array.from({ length: n }, (_, i) => `${q}${i + 1}`); return rev ? l.reverse() : l }
const ADULT = [row(1, 8, true), row(2, 8, false), row(4, 8, true), row(3, 8, false)], MILK = [row(5, 5, true), row(6, 5, false), row(8, 5, true), row(7, 5, false)]
const PARTS = ['Upper right', 'Upper left', 'Lower right', 'Lower left']
export function ToothChart({ records, plans, pick }: { records: any[]; plans: any[]; pick?: (tooth: string) => void }) {
  // Newest first from the server, so the first state found for a tooth is the current one.
  const now: Record<string, string> = {}, planned = new Set(plans.filter((p) => p.status === 'planned').map((p) => p.tooth))
  for (const r of records) if (r.tooth && r.tooth_state) now[r.tooth] ??= r.tooth_state
  const Set_ = ({ parts, milk }: { parts: string[][]; milk?: boolean }) => <div className={`mouth${milk ? ' milk' : ''}`}>{parts.map((teeth, i) => <div key={i} role="group" aria-label={`${PARTS[i]}${milk ? ', milk teeth' : ''}`}>{teeth.map((t) => { const s = now[t] ?? 'sound', say = `Tooth ${t}: ${words(s).toLowerCase()}${planned.has(t) ? ', treatment planned' : ''}`; return <button key={t} type="button" className={`tooth ${s}${planned.has(t) ? ' plan' : ''}`} aria-label={say} title={say} disabled={!pick} onClick={() => pick?.(t)}><b>{LETTERS[s] ?? ''}</b><span>{t}</span></button> })}</div>)}</div>
  const child = records.concat(plans).some((r) => /^[5-8]/.test(r.tooth ?? '')), [milk, setMilk] = useState(child)
  return <><Set_ parts={ADULT} />{milk && <Set_ parts={MILK} milk />}<div className="row spread" style={{ marginTop: 10 }}><p className="small tooth-key">{Object.entries(LETTERS).map(([k, l]) => <span key={k}><i className={`tooth ${k}`}><b>{l}</b></i>{words(k)}</span>)}<span><i className="tooth plan" />Planned</span></p><label className="check small"><input type="checkbox" checked={milk} onChange={(e) => setMilk(e.target.checked)} />Milk teeth</label></div></>
}

/** One patient's records in one specialty, with the buttons to add more. Used on the visit page and in the department. */
export function Specialty({ module, patient, writing }: { module: string; patient: { id: number; name: string }; writing: boolean }) {
  const regs = useMeta()?.registers.filter((r) => r.module === module && r.fields.some((f) => f.name === 'patient_id')) ?? [], add = useAdd(), [open, setOpen] = useState<[Reg, number] | null>(null), who = { patient_id: patient.id, patient_id__label: patient.name }
  const records = useGet(module === 'dental' && `/r/dental_records?patient_id=${patient.id}&size=200`), plans = useGet(module === 'dental' && `/r/dental_plans?patient_id=${patient.id}&size=200`), edit = (r: Reg) => writing && r.can_edit
  const treat = regs.find((r) => r.key === 'dental_records'), plan = regs.find((r) => r.key === 'dental_plans'), [mode, setMode] = useState<'record' | 'plan'>('record'), waiting = plans.data?.rows.filter((p: any) => p.status === 'planned') ?? []
  return <>{module === 'dental' && <Sheet title="Tooth chart" acts={<>{treat && edit(treat) && <div className="seg" role="group" aria-label="Pressing a tooth will">{([['record', 'Record treatment'], ['plan', 'Plan treatment']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}>{l}</button>)}</div>}{waiting.length > 0 && <Link className="btn sm" to={`/print/dental_plan/${patient.id}`}><Printer size={16} />Estimate</Link>}</>}>
      <Ready q={records}>{(d) => <Ready q={plans}>{(p) => <><ToothChart records={d.rows} plans={p.rows} pick={treat && edit(treat) ? (tooth) => { const r = mode === 'plan' ? plan : treat; if (r) add(r, { ...who, tooth }) } : undefined} />{waiting.length > 0 && <p style={{ marginTop: 10 }}>{waiting.length} planned, <strong>{amount(waiting.reduce((n: number, x: any) => n + (x.price ?? 0), 0))}</strong> in all.</p>}</>}</Ready>}</Ready></Sheet>}
    {regs.map((r) => <Records key={r.key} r={r} patient={patient.id} open={(id) => setOpen([r, id])} add={edit(r) && !r.noAdd ? () => add(r, who) : undefined} />)}{open && <Row r={open[0]} id={open[1]} close={() => setOpen(null)} />}</>
}
function Records({ r, patient, open, add }: { r: Reg; patient: number; open: (id: number) => void; add?: () => void }) {
  const q = useGet(`/r/${r.key}?patient_id=${patient}`), cols = r.fields.filter((f) => f.list && f.name !== 'patient_id')
  return <Sheet title={r.label} flush acts={add && <button className="btn sm" onClick={add}><Plus size={16} />Add</button>}><Ready q={q}>{(d) => <Table rows={d.rows} onRow={(x: any) => open(x.id)} empty="None yet." cols={[{ h: 'Date', v: (x: any) => show({ name: 'created_at', label: '', type: 'datetime' }, x) }, ...cols.map((f) => ({ h: f.label, num: f.type === 'money' || f.type === 'number', v: (x: any) => show(f as any, x) }))]} />}</Ready></Sheet>
}
/** The department's own page for one patient, found by name. */
export function OnePatient({ module }: { module: string }) {
  const [id, setId] = useParam('patient'), q = useGet(id && `/patients/${id}`, { keep: false }), { can } = useSession()
  return <><div className="tools"><div style={{ width: 'min(340px, 100%)' }}><RefInput name="patients" aria-label="Patient" placeholder="Find a patient by name or number" value={Number(id) || null} label={q.data?.name} onPick={(c) => setId(c ? String(c.id) : '')} /></div></div>
    {id ? <Ready q={q}>{(p) => <><Band p={{ ...p, patient_id: p.id, patient_name: p.name, allergies: p.allergies.map((a: any) => a.substance ?? a) }} /><Specialty key={p.id} module={module} patient={{ id: p.id, name: p.name }} writing={can(`${module}.edit`)} /></>}</Ready> : <Sheet><Empty>Find a patient to see and add their records.</Empty></Sheet>}</>
}

/* Printouts */
const HERTZ = [250, 500, 1000, 2000, 4000, 8000]
/** Drawn the way audiograms are read everywhere: louder sounds lower down, red circles right, blue crosses left. */
export function Audiogram({ t }: { t: any }) {
  const W = 460, H = 300, L = 46, T = 30, x = (i: number) => L + 24 + i * ((W - L - 48) / 5), y = (db: number) => T + ((db + 10) / 130) * (H - T - 10)
  const pts = (s: string) => HERTZ.map((h, i) => [i, t[`${s}_${h}`]] as const).filter(([, v]) => v != null).map(([i, v]) => [x(i), y(Number(v))] as const), line = (p: (readonly [number, number])[]) => p.map(([a, b]) => `${a},${b}`).join(' '), right = pts('right'), left = pts('left')
  return <svg viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label="Hearing chart" style={{ width: '100%', maxWidth: 380, display: 'block', margin: '10px 0' }} fontSize="11" fill="#2b2a33"><rect x={L} y={y(-10)} width={W - L} height={y(20) - y(-10)} fill="#eef6f1" />{Array.from({ length: 14 }, (_, i) => i * 10 - 10).map((d) => <g key={d}><line x1={L} x2={W} y1={y(d)} y2={y(d)} stroke="#d5d3de" strokeWidth={d === 0 ? 1.6 : 0.7} />{d % 20 === 0 && <text x={L - 6} y={y(d) + 4} textAnchor="end">{d}</text>}</g>)}{HERTZ.map((h, i) => <g key={h}><line x1={x(i)} x2={x(i)} y1={y(-10)} y2={y(120)} stroke="#d5d3de" strokeWidth=".7" /><text x={x(i)} y={T - 8} textAnchor="middle">{h}</text></g>)}<text x={L} y={11}>Pitch (Hz) across, loudness (dB) down</text>
    <polyline points={line(right)} fill="none" stroke="#c3262b" strokeWidth="1.8" />{right.map(([a, b], i) => <circle key={i} cx={a} cy={b} r="5.5" fill="#fff" stroke="#c3262b" strokeWidth="1.8" />)}<polyline points={line(left)} fill="none" stroke="#1d5fbf" strokeWidth="1.8" strokeDasharray="5 3" />{left.map(([a, b], i) => <path key={i} d={`M${a - 5} ${b - 5}l10 10m0-10l-10 10`} stroke="#1d5fbf" strokeWidth="2" fill="none" />)}</svg>
}
/** Glasses powers always carry their sign and two decimals: +1.25, -0.50. */
export const power = (v: any) => (v == null ? '' : Number(v) === 0 ? 'Plano' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}`)
export const patientLine = (p: any): [string, string][] => [['Patient', p.name], ['Number', p.mrn], ['Age and sex', `${age(p.dob)}${p.dob_estimated ? ' (estimated)' : ''}, ${p.sex}`]]
export const level = (v: any) => (v == null ? '' : `${num(v)} dB`)
