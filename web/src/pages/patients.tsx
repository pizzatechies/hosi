import { FilePlus, Plus, Printer } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { call, qs, useGet, useSend } from '../api.ts'
import { age, day, dayOf, fullWhen, when, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { Dialog, useAsk } from '../ui/dialog.tsx'
import { fld, FormFields, initial, outgoing, type Field, type Values } from '../ui/fields.tsx'
import { Band, Facts, Find, Page, Pager, Ready, Sheet, Status, Table } from '../ui/kit.tsx'
import { toast } from '../ui/toast.tsx'
import { useAdd, useMeta, usePage, useParam } from './register.tsx'

export const GROUPS = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-']
export const patientFields = (isNew: boolean): Field[] => [
  fld('first_name', 'First name', { required: true }), fld('last_name', 'Last name', { required: true }), fld('middle_name', 'Middle name'), fld('sex', 'Sex', { type: 'select', required: true, options: ['female', 'male', 'intersex'] }),
  fld('dob', 'Date of birth', { type: 'date' }), ...(isNew ? [fld('age', 'Or age in years', { type: 'number', min: 0, max: 130, help: 'If the date is not known. Use 0.5 for six months.' })] : []),
  fld('phone', 'Phone'), fld('national_id', 'ID or passport number'), fld('sha_number', 'SHA number'), fld('county', 'County'), fld('subcounty', 'Sub-county'), fld('village', 'Village or estate'),
  fld('nok_name', 'Next of kin'), fld('nok_relationship', 'Relationship'), fld('nok_phone', 'Next of kin phone'),
  ...(isNew ? [] : [fld('alt_phone', 'Other phone'), fld('email', 'Email'), fld('address', 'Address'), fld('occupation', 'Occupation'), fld('marital_status', 'Marital status', { type: 'select', options: ['single', 'married', 'divorced', 'widowed', 'separated'] }), fld('blood_group', 'Blood group', { type: 'select', options: GROUPS.map((g) => [g, g]) }), fld('notes', 'Notes', { type: 'textarea' })]),
]

/** Registering warns when somebody very similar already has a record. */
export function RegisterPatient({ close, then, start = {} }: { close: () => void; then: (p: any) => void; start?: Values }) {
  const fields = patientFields(true), [v, setV] = useState<Values>(() => initial(fields, start)), [errors, setErrors] = useState<Record<string, string>>({}), [bad, setBad] = useState(''), [like, setLike] = useState<any[]>([]), [busy, setBusy] = useState(false), client = useQueryClient()
  const save = async (confirmed: boolean) => {
    if (busy) return
    setBusy(true); setErrors({}); setBad('')
    try { const p = await call('POST', '/patients', { ...outgoing(fields, v), confirmed }); toast(`Registered as ${p.mrn}`); await client.invalidateQueries(); then(p) } catch (e: any) { setErrors(e.fields ?? {}); setLike(e.extra?.similar ?? []); setBad(e.message); setBusy(false) }
  }
  return <Dialog title="Register a patient" onClose={close} large><form noValidate onSubmit={(e) => { e.preventDefault(); void save(false) }} style={{ display: 'contents' }}><div className="dl-b">
    {bad && <div className={`note ${like.length ? 'warn' : 'bad'}`} role="alert"><p>{bad}</p>{like.map((p) => <p key={p.id} className="row" style={{ marginTop: 6 }}><Link to={`/patient/${p.id}`} onClick={close}>{p.name ?? `${p.first_name} ${p.last_name}`}</Link><span>{p.mrn}, {p.dob ? day(p.dob) : ''} {p.phone}</span></p>)}{like.length > 0 && <button type="button" className="btn sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => save(true)}>This is a different person, register anyway</button>}</div>}
    <FormFields fields={fields} values={v} errors={errors} set={(k, x) => { setV((o) => ({ ...o, [k]: x })); setErrors(({ [k]: _, ...r }) => r) }} /></div>
    <div className="dl-f"><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn main-act" disabled={busy}>Register</button></div></form></Dialog>
}

export function PatientList() {
  const [q, setQ] = useParam('q'), [page, setPage] = usePage(), list = useGet(`/patients${qs({ q, page })}`), { can } = useSession(), [adding, setAdding] = useState(false), go = useNavigate()
  return <><div className="tools"><Find value={q} set={setQ} placeholder="Name, number, phone or ID" /><div className="end">{can('patients.edit') && <button className="btn main-act" onClick={() => setAdding(true)}><Plus size={17} />Register a patient</button>}</div></div>
    <Sheet flush><Ready q={list}>{(d) => <><Table rows={d.rows} stale={list.isPlaceholderData} to={(p: any) => `/patient/${p.id}`} empty={q ? `Nobody matches "${q}".` : 'No patients yet. Register the first one.'} cols={[{ h: 'Name', v: (p: any) => p.name }, { h: 'Number', v: (p) => p.mrn }, { h: 'Age', v: (p) => age(p.dob) }, { h: 'Sex', v: (p) => words(p.sex) }, { h: 'Phone', v: (p) => p.phone }, { h: 'County', v: (p) => p.county }, { h: 'Last visit', v: (p) => (p.last_visit ? day(dayOf(p.last_visit)) : '') }]} /><Pager total={d.total} page={page} set={setPage} /></>}</Ready></Sheet>
    {adding && <RegisterPatient close={() => setAdding(false)} then={(p) => go(`/patient/${p.id}`)} />}</>
}

export const ARRIVALS = ['Walked in', 'Ambulance', 'Police', 'Carried in', 'Referred']
/** Opens a visit: outpatient, emergency, or a walk-in for one service. */
export function useStartVisit() {
  const ask = useAsk(), go = useNavigate(), { can } = useSession()
  return (p: any, o: { type?: 'outpatient' | 'emergency' | 'walk_in'; appointment?: any } = {}) => {
    const emergency = o.type === 'emergency', cover = (p.cover ?? []).filter((c: any) => c.active)
    ask({
      title: emergency ? `Emergency arrival: ${p.name}` : `Start a visit for ${p.name}`, button: emergency ? 'Start treatment' : 'Start visit', to: ['POST', '/visits'], extra: { patient_id: p.id, appointment_id: o.appointment?.id }, done: 'Visit started. The patient is in the queue.',
      values: { type: o.type ?? 'outpatient', provider_id: o.appointment?.provider_id, department_id: o.appointment?.department_id, complaint: o.appointment?.reason, station: emergency ? 'consultation' : 'triage', cover_id: cover[0]?.id }, labels: o.appointment ? { provider_id: o.appointment.provider_id, provider_id__label: o.appointment.provider } : {},
      fields: [
        ...(emergency ? [fld('triage_level', 'How urgent', { type: 'select', required: true, options: [[1, '1. Resuscitation: now'], [2, '2. Emergency: within 10 minutes'], [3, '3. Urgent: within 30 minutes'], [4, '4. Less urgent: within 1 hour'], [5, '5. Not urgent']] }), fld('arrival_mode', 'How they came', { type: 'select', options: ARRIVALS.map((a) => [a, a]) })]
          : [fld('type', 'Visit type', { type: 'select', required: true, options: [['outpatient', 'Outpatient, sees a doctor'], ['walk_in', 'Walk-in, for a test or service only'], ['emergency', 'Emergency']] })]),
        fld('station', 'Send first to', { type: 'select', required: true, options: ['triage', 'consultation', 'laboratory', 'radiology', 'pharmacy', 'cashier'] }), fld('service_id', 'Charge for', { type: 'ref', ref: 'services', refFilter: { category: 'consultation' }, help: 'Added to the bill now' }),
        fld('cover_id', 'Who pays', { type: 'select', options: cover.map((c: any) => [c.id, `${c.payer_name}, ${c.member_no}`]), help: cover.length ? 'Not set means the patient pays' : 'No insurance on record, so the patient pays' }), fld('provider_id', 'Doctor', { type: 'ref', ref: 'providers' }), fld('complaint', 'Reason for coming', { wide: true }),
      ], then: (r) => { if (can('clinical.view') && emergency) go(`/visit/${r.id}`) },
    })
  }
}

export default function Patient() {
  const { id } = useParams(), q = useGet(`/patients/${id}`, { keep: false }), { can, on } = useSession(), ask = useAsk(), start = useStartVisit(), [send] = useSend(), meta = useMeta(), [tab, setTab] = useParam('tab', 'visits')
  return <Page title={q.data?.name ?? 'Patient'} module="patients"><Ready q={q}>{(p) => {
    const open = p.visits.find((v: any) => v.status === 'open'), edit = can('patients.edit', 'clinical.edit'), remove = (what: string, x: any, label: string) => ask({ title: `Remove ${label}?`, note: 'It stays in the activity log.', button: 'Remove', danger: true, to: ['POST', `/patients/${p.id}/${what}/${x.id}/remove`], done: 'Removed' })
    const charts = (meta?.registers ?? []).filter((r) => r.can_edit && !r.noAdd && r.fields.some((f) => f.name === 'patient_id' && !f.auto) && p.clinical)
    return <><Band p={p} />
      <div className="lead"><div className="row">{open ? (can('clinical.view', 'frontdesk.view') && <Link className="btn main-act" to={`/visit/${open.id}`}>Open today's visit</Link>) : can('frontdesk.edit', 'emergency.edit') && !p.deceased_at && <><button className="btn main-act" onClick={() => start(p)}>Start a visit</button>{on('emergency') && <button className="btn" onClick={() => start(p, { type: 'emergency' })}>Emergency</button>}</>}
        {can('frontdesk.edit') && !p.deceased_at && <BookButton p={p} />}{can('patients.edit') && <button className="btn" onClick={() => ask({ title: 'Change details', fields: patientFields(false), values: p, to: ['PATCH', `/patients/${p.id}`], done: 'Changes saved', large: true })}>Change details</button>}<Link className="btn" to={`/print/card/${p.id}`}><Printer size={16} />Patient card</Link></div></div>
      <div className="cols"><div>
        <div className="tabs" role="tablist">{([['visits', 'Visits', p.visits.length], ...(p.clinical ? [['records', 'Other records'], ['files', 'Files', p.files.length]] : []), ['details', 'Details']] as any[]).map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'here' : ''} onClick={() => setTab(k)}>{l}{n ? <b>{n}</b> : null}</button>)}</div>
        {tab === 'visits' && <Sheet flush><Table rows={p.visits} to={can('clinical.view', 'frontdesk.view') ? (v: any) => `/visit/${v.id}` : undefined} empty="No visits yet." cols={[{ h: 'Date', v: (v: any) => when(v.arrived_at) }, { h: 'Type', v: (v) => words(v.type) }, { h: p.clinical ? 'Diagnosis or reason' : 'Reason', v: (v) => v.diagnoses || v.complaint }, { h: 'Seen by', v: (v) => v.provider }, { h: 'Status', v: (v) => <Status s={v.status} /> }]} /></Sheet>}
        {tab === 'records' && p.clinical && <Records p={p} regs={charts} />}
        {tab === 'files' && p.clinical && <Files p={p} />}
        {tab === 'details' && <Sheet><Facts of={[['Date of birth', `${day(p.dob)}${p.dob_estimated ? ' (estimated)' : ''}`], ['ID or passport', p.national_id], ['SHA number', p.sha_number], ['Phone', p.phone], ['Other phone', p.alt_phone], ['Email', p.email], ['Home', [p.village, p.subcounty, p.county].filter(Boolean).join(', ')], ['Address', p.address], ['Occupation', p.occupation], ['Marital status', words(p.marital_status)], ['Next of kin', [p.nok_name, p.nok_relationship, p.nok_phone].filter(Boolean).join(', ')], ['Mother', p.mother_id && <Link to={`/patient/${p.mother_id}`}>{p.mother_name}</Link>], ['Children', p.children?.length > 0 && p.children.map((c: any) => <div key={c.id}><Link to={`/patient/${c.id}`}>{c.name}</Link></div>)], ['Registered', fullWhen(p.created_at)], ['Notes', p.notes, 'wide']]} /></Sheet>}
      </div><div>
        <Sheet title="Allergies" acts={edit && <button className="btn sm" onClick={() => ask({ title: 'Add an allergy', to: ['POST', `/patients/${p.id}/allergies`], done: 'Allergy added', fields: [fld('substance', 'Allergic to', { required: true, wide: true, help: 'A medicine, a group such as Penicillin, or a food' }), fld('reaction', 'What happens'), fld('severity', 'Severity', { type: 'select', required: true, default: 'moderate', options: ['mild', 'moderate', 'severe'] })] })}>Add</button>}>
          {p.allergies.length ? p.allergies.map((a: any) => <div key={a.id} className="row spread"><span><span className="strong bad">{a.substance}</span> <span className="muted small">{[a.reaction, a.severity].filter(Boolean).join(', ')}</span></span>{edit && <button className="btn quiet sm" onClick={() => remove('allergies', a, a.substance)}>Remove</button>}</div>) : <p className="muted">None recorded. Ask at every visit.</p>}</Sheet>
        {p.clinical && <Sheet title="Long-term conditions" acts={can('clinical.edit') && <button className="btn sm" onClick={() => ask({ title: 'Add a condition', to: ['POST', `/patients/${p.id}/conditions`], done: 'Condition added', fields: [fld('name', 'Condition', { required: true }), fld('since', 'Since', { type: 'date' })] })}>Add</button>}>{p.conditions.length ? p.conditions.map((c: any) => <div key={c.id} className="row spread"><span>{c.name} <span className="muted small">{c.since && `since ${day(c.since)}`}</span></span>{can('clinical.edit') && <button className="btn quiet sm" onClick={() => remove('conditions', c, c.name)}>Remove</button>}</div>) : <p className="muted">None recorded.</p>}</Sheet>}
        <Sheet title="Insurance" acts={can('patients.edit', 'billing.edit') && <button className="btn sm" onClick={() => ask({ title: 'Add insurance', to: ['POST', `/patients/${p.id}/cover`], done: 'Insurance added', fields: [fld('payer_id', 'Insurer', { type: 'ref', ref: 'payers', required: true }), fld('member_no', 'Member number', { required: true }), fld('scheme', 'Scheme or employer'), fld('principal', 'Main member, if not the patient'), fld('valid_to', 'Valid until', { type: 'date' })] })}>Add</button>}>{p.cover.length ? p.cover.map((c: any) => <div key={c.id} className="row spread"><span>{c.payer_name}<br /><span className="muted small">{[c.member_no, c.scheme, c.valid_to && `until ${day(c.valid_to)}`].filter(Boolean).join(', ')}</span></span>{can('patients.edit', 'billing.edit') && <button className="btn quiet sm" onClick={() => remove('cover', c, c.payer_name)}>Remove</button>}</div>) : <p className="muted">None. The patient pays.</p>}</Sheet>
        {p.appointments.length > 0 && <Sheet title="Appointments">{p.appointments.map((a: any) => <div key={a.id} className="row spread"><span>{when(a.starts_at)}<br /><span className="muted small">{[a.provider, a.reason].filter(Boolean).join(', ')}</span></span>{can('frontdesk.edit') && a.status === 'booked' && <button className="btn quiet sm" onClick={() => send('POST', `/appointments/${a.id}/cancel`, {}, 'Appointment cancelled')}>Cancel</button>}</div>)}</Sheet>}
      </div></div></>
  }}</Ready></Page>
}
export function BookButton({ p, label = 'Book appointment' }: { p?: any; label?: string }) {
  const ask = useAsk()
  return <button className="btn" onClick={() => ask({ title: 'Book an appointment', to: ['POST', '/appointments'], extra: p ? { patient_id: p.id } : {}, done: 'Appointment booked', button: 'Book', fields: [...(p ? [] : [fld('patient_id', 'Patient', { type: 'ref', ref: 'patients', required: true, wide: true })]), fld('starts_at', 'Date and time', { type: 'datetime', required: true }), fld('minutes', 'Minutes', { type: 'number', required: true, default: 30, min: 5, max: 480 }), fld('provider_id', 'Doctor', { type: 'ref', ref: 'providers' }), fld('department_id', 'Department', { type: 'ref', ref: 'departments' }), fld('reason', 'Reason', { wide: true })] })}>{label}</button>
}
function Records({ p, regs }: { p: any; regs: any[] }) {
  const q = useGet(`/patients/${p.id}/records`), add = useAdd()
  return <><div className="tools"><select aria-label="Add a record" value="" onChange={(e) => { const r = regs.find((x) => x.key === e.target.value); if (r) add(r, { patient_id: p.id, patient_id__label: p.name }) }}><option value="">Add a record</option>{regs.map((r) => <option key={r.key} value={r.key}>{r.one}</option>)}</select></div>
    <Ready q={q}>{(groups: any[]) => groups.length ? groups.map((g) => <Sheet key={g.key} title={g.label} flush><Table rows={g.rows} cols={[{ h: 'Record', v: (r: any) => (regs.some((x) => x.key === g.key) ? <Link to={`/m/${regs.find((x) => x.key === g.key).module}/${g.key}?open=${r.id}`}>{r.title}</Link> : r.title) }, { h: 'Date', w: 170, v: (r: any) => when(r.created_at) }]} /></Sheet>) : <p className="empty">Vaccinations, pregnancies, operations and similar records appear here.</p>}</Ready></>
}
export function useUpload() {
  const [send, busy] = useSend()
  return [async (patientId: number, file: File, orderId?: number) => {
    if (file.size > 10 * 1024 * 1024) { toast('Use a file under 10 MB.', 'bad'); return }
    const data = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = no; r.readAsDataURL(file) })
    await send('POST', `/patients/${patientId}/files`, { name: file.name, mime: file.type, data, order_id: orderId }, 'File added')
  }, busy] as const
}
export function UploadButton({ patientId, orderId }: { patientId: number; orderId?: number }) {
  const ref = useRef<HTMLInputElement>(null), [upload, busy] = useUpload()
  return <><input ref={ref} type="file" accept="image/jpeg,image/png,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(patientId, f, orderId); e.target.value = '' }} /><button className="btn sm" disabled={busy} onClick={() => ref.current?.click()}><FilePlus size={16} />{busy ? 'Adding' : 'Add a file'}</button></>
}
export const FileLinks = ({ files }: { files: any[] }) => <Table rows={files} empty="No files. Add scans, letters or photos as JPG, PNG or PDF." cols={[{ h: 'File', v: (f: any) => <a href={`/api/files/${f.id}`} target="_blank" rel="noopener">{f.name}</a> }, { h: 'Size', v: (f) => `${Math.max(1, Math.round(f.size / 1024))} KB` }, { h: 'Added', v: (f) => when(f.created_at) }]} />
const Files = ({ p }: { p: any }) => { const { can } = useSession(); return <Sheet title="Files" flush acts={can('clinical.edit', 'radiology.edit', 'laboratory.edit') && <UploadButton patientId={p.id} />}><FileLinks files={p.files} /></Sheet> }
