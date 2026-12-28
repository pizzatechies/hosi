import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useGet, useSend } from '../api.ts'
import { age, amount, daysBetween, day, dayOf, today, when, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { Dialog, useAsk } from '../ui/dialog.tsx'
import { fld } from '../ui/fields.tsx'
import { Empty, Facts, News, Person, Ready, Sheet, Status, Table } from '../ui/kit.tsx'

export function BedBoard({ kinds }: { kinds?: string[] }) {
  const q = useGet<any[]>('/beds', { every: 20_000 }), go = useNavigate(), { can } = useSession(), [bed, setBed] = useState<any>(null)
  return <Ready q={q}>{(all) => {
    const wards = kinds ? all.filter((w) => kinds.includes(w.kind)) : all, beds = wards.flatMap((w) => w.beds), count = (s: string) => beds.filter((b: any) => b.status === s).length
    if (!wards.length) return <Sheet><Empty>{kinds ? 'No intensive care beds yet. Add a ward of that kind under Wards and beds, Wards.' : 'No beds yet. Add a ward under the Wards tab, then add its beds.'}</Empty></Sheet>
    return <><div className="tiles"><div><span>Occupied</span><b>{count('occupied')} of {beds.length}</b></div><div><span>Free</span><b>{count('free')}</b></div><div><span>Waiting for cleaning</span><b>{count('cleaning')}</b></div><div><span>Out of use</span><b>{count('out_of_use')}</b></div></div>
      {wards.map((w) => <Sheet key={w.id} title={<>{w.name} <span className="muted small" style={{ fontWeight: 400 }}>{[w.sex !== 'any' && `${words(w.sex)} only`, w.nightly && `${amount(w.nightly)} a night`].filter(Boolean).join(', ')}</span></>}><div className="beds">{w.beds.map((b: any) => <button key={b.id} className={`bed ${b.status}`} onClick={() => (b.visit_id && can('clinical.view') ? go(`/visit/${b.visit_id}`) : setBed({ ...b, ward: w.name }))}>
        <span className="row spread"><b>{b.label}</b>{b.patient ? <News n={b.patient.news2} /> : <Status s={b.status} />}</span>{b.patient && <><span className="strong">{b.patient.name}</span><span className="muted small">{age(b.patient.dob)} {b.patient.sex}, {(() => { const n = daysBetween(dayOf(b.patient.since), today()); return n < 1 ? 'came today' : n === 1 ? '1 night' : `${n} nights` })()}</span>{b.patient.allergies.length > 0 && <span className="bad small">Allergic to {b.patient.allergies.join(', ')}</span>}</>}</button>)}</div></Sheet>)}
      {bed && <BedDialog b={bed} close={() => setBed(null)} />}</>
  }}</Ready>
}
function BedDialog({ b, close }: { b: any; close: () => void }) {
  const { can } = useSession(), [send, busy] = useSend(), edit = can('wards.edit', 'housekeeping.edit'), set = async (status: string, said: string) => { if (await send('POST', `/beds/${b.id}/status`, { status }, said)) close() }
  return <Dialog title={`${b.ward}, ${b.label}`} onClose={close}><div className="dl-b">{b.patient ? <Facts of={[['Patient', `${b.patient.name}, ${b.patient.mrn}`], ['Since', when(b.patient.since)], ['Reason', b.patient.reason], ['Doctor', b.patient.attending], ['Diet', b.patient.diet]]} /> : <p>{({ free: 'This bed is free. Admit a patient from their visit.', cleaning: 'This bed is waiting to be cleaned after the last patient.', out_of_use: 'This bed is out of use.' } as any)[b.status]}</p>}</div>
    {edit && !b.patient && <div className="dl-f">{b.status !== 'free' && <button className="btn main-act" disabled={busy} onClick={() => set('free', 'The bed is free')}>{b.status === 'cleaning' ? 'Cleaned, ready to use' : 'Put back in use'}</button>}{b.status !== 'out_of_use' && <button className="btn" disabled={busy} onClick={() => set('out_of_use', 'The bed is out of use')}>Take out of use</button>}</div>}</Dialog>
}
export function Inpatients() {
  const q = useGet<any[]>('/admissions?status=admitted'), ask = useAsk(), { can } = useSession()
  return <Sheet flush><Ready q={q}>{(rows) => <Table rows={rows} to={can('clinical.view') ? (a: any) => `/visit/${a.visit_id}` : undefined} empty="Nobody is admitted." cols={[{ h: 'Patient', v: (a: any) => <Person p={a} hint={a.reason} /> }, { h: 'Bed', v: (a) => a.bed }, { h: 'Admitted', v: (a) => when(a.admitted_at) }, { h: 'Days', num: true, v: (a) => daysBetween(dayOf(a.admitted_at), today()) }, { h: 'Diet', v: (a) => <span className="row">{a.diet ?? <span className="muted">Not set</span>}{can('wards.edit', 'kitchen.edit') && <button className="btn quiet sm" onClick={() => ask({ title: `Diet for ${a.patient_name}`, values: { diet: a.diet }, fields: [fld('diet', 'Diet', { required: true, wide: true })], to: ['POST', `/admissions/${a.id}/diet`], done: 'Diet changed' })}>Change</button>}</span> }]} />}</Ready></Sheet>
}
export function Discharged() {
  const q = useGet<any[]>('/admissions?status=discharged'), { can } = useSession()
  return <Sheet flush><Ready q={q}>{(rows) => <Table rows={rows} to={can('clinical.view') ? (a: any) => `/visit/${a.visit_id}` : undefined} empty="Nobody has been discharged yet." cols={[{ h: 'Patient', v: (a: any) => <Person p={a} hint={a.reason} /> }, { h: 'Bed', v: (a) => a.bed }, { h: 'Admitted', v: (a) => day(dayOf(a.admitted_at)) }, { h: 'Discharged', v: (a) => when(a.discharged_at) }, { h: 'How', v: (a) => words(a.discharge_type) }]} />}</Ready></Sheet>
}
