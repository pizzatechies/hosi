import { Printer } from 'lucide-react'
import { Link } from 'react-router'
import { qs, useGet } from '../api.ts'
import { amount, day, minutes, money, month, num, short, shortMoney, today, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { Bars, ChartSheet, ONE, OverTime, TWO } from '../ui/chart.tsx'
import { Empty, Ready, saveCsv, Seg, Sheet, Table } from '../ui/kit.tsx'
import { RangeBox, useRange } from './money.tsx'
import { useParam } from './register.tsx'

export function Overview() {
  const r = useRange(), q = useGet(`/reports/overview${qs({ from: r.from, to: r.to })}`), { me } = useSession(), STATION: Record<string, string> = { triage: 'Triage', consultation: 'Doctor', laboratory: 'Laboratory', radiology: 'Imaging', pharmacy: 'Pharmacy', cashier: 'Cashier' }
  return <><div className="tools"><RangeBox {...r} set={r.set} /></div><Ready q={q}>{(d) => {
    const sum = (k: string) => d.days.reduce((n: number, x: any) => n + x[k], 0), billed = sum('billed'), collected = sum('collected'), rows = d.days.map((x: any) => ({ ...x, visits: x.outpatient + x.emergency }))
    const list = (title: string, items: { name: string; n: number; more?: string }[], show: (n: number) => string, head: string) => <ChartSheet title={title} chart={<Bars rows={items.slice(0, 10)} show={show} />} table={{ head: ['Name', head], rows: items.map((x) => [x.name, show(x.n)]) }} />
    return <div className={q.isPlaceholderData ? 'dim' : ''}><div className="tiles"><div><span>Visits</span><b>{num(d.visits.total)}</b><span className="muted small">{num(d.visits.new)} by new patients</span></div><div><span>Emergencies</span><b>{num(d.visits.emergency)}</b></div><div><span>Admissions</span><b>{num(d.visits.inpatient)}</b><span className="muted small">{d.wards.stay ? `${num(Math.round(d.wards.stay * 10) / 10)} days on average` : ''}</span></div><div><span>Beds in use now</span><b>{d.wards.beds ? `${Math.round((d.wards.occupied / d.wards.beds) * 100)}%` : 'No beds'}</b><span className="muted small">{d.wards.beds ? `${d.wards.occupied} of ${d.wards.beds}` : ''}</span></div><div><span>Billed</span><b>{shortMoney(billed)}</b></div><div><span>Collected</span><b>{shortMoney(collected)}</b><span className="muted small">{billed ? `${Math.round((collected / billed) * 100)}% of what was billed` : ''}</span></div></div>
      <div className="halves"><ChartSheet title="Visits each day" chart={<OverTime rows={rows} kind="columns" series={[{ key: 'visits', label: 'visits', color: ONE }]} label={(x) => day(x.day, false)} show={num} axis={short} />} table={{ head: ['Day', 'Outpatient', 'Emergency', 'Admitted'], rows: d.days.map((x: any) => [day(x.day), num(x.outpatient), num(x.emergency), num(x.admitted)]) }} />
        <ChartSheet title={`Billed and collected each day, ${me.money.symbol}`} chart={<OverTime rows={rows} kind="lines" series={[{ key: 'billed', label: 'Billed', color: ONE }, { key: 'collected', label: 'Collected', color: TWO }]} label={(x) => day(x.day, false)} show={amount} axis={(n) => short(n / 100)} />} table={{ head: ['Day', 'Billed', 'Collected'], rows: d.days.map((x: any) => [day(x.day), amount(x.billed), amount(x.collected)]) }} />
        {list('Income by department', d.income.map((x: any) => ({ name: words(x.category), n: x.amount, more: `${num(x.n)} charges` })), money, 'Billed')}
        {list('Most common diagnoses', d.diagnoses.map((x: any) => ({ name: x.name, n: x.n, more: x.icd_code })), num, 'Patients')}
        {list('How patients pay', d.methods.map((x: any) => ({ name: words(x.method), n: x.amount })), money, 'Collected')}
        {list('Who the bills go to', d.payers.map((x: any) => ({ name: x.name ?? 'Patients', n: x.amount, more: `${num(x.bills)} bills` })), money, 'Billed')}
        {list('Average wait before being called', d.waits.map((x: any) => ({ name: STATION[x.station] ?? words(x.station), n: x.minutes, more: `${num(x.n)} patients` })), minutes, 'Wait')}
        {list('Patients seen by each clinician', d.clinicians.map((x: any) => ({ name: x.name, n: x.n })), num, 'Visits')}</div></div>
  }}</Ready></>
}
const MonthBox = ({ value, set }: { value: string; set: (v: string) => void }) => <input type="month" aria-label="Month" value={value} max={today().slice(0, 7)} onChange={(e) => e.target.value && set(e.target.value)} style={{ width: 'auto' }} />
export function Moh705() {
  const [m, setM] = useParam('month', today().slice(0, 7)), [g, setG] = useParam('group', 'over5'), q = useGet(`/reports/moh705${qs({ month: m, group: g })}`)
  return <><div className="tools"><MonthBox value={m} set={setM} /><Seg label="Age" value={g as any} set={setG} options={[['under5', 'Under 5 years (705A)'], ['over5', '5 years and over (705B)']]} /><div className="end">{q.data && <button className="btn sm" onClick={() => saveCsv(`moh705-${g}-${m}`, ['Condition', ...Array.from({ length: q.data.days }, (_, i) => String(i + 1)), 'Total'], q.data.rows.map((r: any) => [r.name, ...r.by, r.total]))}>Export</button>}<Link className="btn sm" to={`/print/moh705/0${qs({ month: m, group: g })}`}><Printer size={16} />Print</Link></div></div><p className="muted" style={{ marginBottom: 12 }}>Counts come from the diagnoses doctors recorded at outpatient and emergency visits. Compare them with your current MOH form before you submit.</p><Sheet flush><Ready q={q}>{(d) => <Moh705Table d={d} />}</Ready></Sheet></>
}
export const Moh705Table = ({ d }: { d: any }) => <div className="tw"><table className="grid-tight"><thead><tr><th>Condition</th>{Array.from({ length: d.days }, (_, i) => <th key={i} className="num">{i + 1}</th>)}<th className="num">Total</th></tr></thead><tbody>{d.rows.map((r: any) => <tr key={r.name}><td>{r.name}</td>{r.by.map((n: number, i: number) => <td key={i} className="num">{n || ''}</td>)}<td className="num strong">{r.total || ''}</td></tr>)}<tr><td className="strong">First visits</td><td colSpan={d.days} /><td className="num strong">{num(d.attendance.first)}</td></tr><tr><td className="strong">Repeat visits</td><td colSpan={d.days} /><td className="num strong">{num(d.attendance.again)}</td></tr></tbody></table></div>
export function Moh717() {
  const [m, setM] = useParam('month', today().slice(0, 7)), q = useGet(`/reports/moh717?month=${m}`)
  return <><div className="tools"><MonthBox value={m} set={setM} /><div className="end"><Link className="btn sm" to={`/print/moh717/0?month=${m}`}><Printer size={16} />Print</Link></div></div><p className="muted" style={{ marginBottom: 12 }}>Workload for {month(m)}. Compare it with your current MOH 717 form before you submit.</p><Ready q={q}>{(d) => <Moh717Body d={d} />}</Ready></>
}
export function Moh717Body({ d }: { d: any }) {
  const deliveries = d.maternity as any[], births = d.newborns as any[]
  return <div className="halves"><Sheet title="Outpatient visits" flush><Table rows={d.outpatient} keyOf={(_, i) => i} empty="No visits." cols={[{ h: 'Age', v: (r: any) => words(r.age_group) }, { h: 'Sex', v: (r) => words(r.sex) }, { h: 'New', num: true, v: (r) => num(r.new) }, { h: 'Again', num: true, v: (r) => num(r.again) }]} /></Sheet>
    <Sheet title="Wards" flush><Table rows={d.inpatient} keyOf={(_, i) => i} empty="No wards." cols={[{ h: 'Ward', v: (r: any) => r.ward }, { h: 'Beds', num: true, v: (r) => num(r.beds) }, { h: 'Admitted', num: true, v: (r) => num(r.admissions) }, { h: 'Discharged', num: true, v: (r) => num(r.discharges) }, { h: 'Died', num: true, v: (r) => num(r.deaths) }, { h: 'Bed days', num: true, v: (r) => num(Math.round(r.bed_days)) }]} /></Sheet>
    <Sheet title="Tests and procedures" flush><Table rows={d.orders} keyOf={(_, i) => i} empty="None done." cols={[{ h: 'Service', v: (r: any) => r.service }, { h: 'Type', v: (r) => words(r.category) }, { h: 'Done', num: true, v: (r) => num(r.n) }]} /></Sheet>
    <div><Sheet title="Maternity" flush>{deliveries.length || births.length ? <Table rows={[...deliveries.map((r) => ({ n: r.n, what: `Delivery: ${words(r.mode).toLowerCase()}` })), ...births.map((r) => ({ n: r.n, what: `Baby: ${words(r.outcome).toLowerCase()}` }))]} keyOf={(_, i) => i} cols={[{ h: 'Outcome', v: (r: any) => r.what }, { h: 'Number', num: true, v: (r) => num(r.n) }]} /> : <Empty>No deliveries this month.</Empty>}</Sheet><Sheet title="Other work" flush><Table rows={[{ id: 1, k: 'Emergency visits', n: d.emergency }, { id: 2, k: 'Operations', n: d.operations }, { id: 3, k: 'Prescriptions', n: d.prescriptions }]} cols={[{ h: 'Work', v: (r) => r.k }, { h: 'Number', num: true, v: (r) => num(r.n) }]} /></Sheet></div></div>
}
