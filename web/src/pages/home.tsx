import { Link } from 'react-router'
import { useGet } from '../api.ts'
import { day, dayOf, today, weekday, when } from '../format.ts'
import { useSession } from '../session.tsx'
import { Empty, News, Page, Person, Ready, Sheet, Table } from '../ui/kit.tsx'

/** key, words, link, needs attention */
const WORK: [string, string, string, boolean?][] = [
  ['in_triage', 'waiting for triage', '/m/clinical/triage'], ['in_consultation', 'waiting for a doctor', '/m/clinical'], ['in_dental', 'waiting for the dentist', '/m/dental'], ['in_eye', 'waiting in the eye clinic', '/m/eye'], ['in_ent', 'waiting in the ENT clinic', '/m/ent'], ['glasses_ready', 'glasses ready to collect', '/m/eye/optical_orders?f_status=ready'], ['glasses_late', 'glasses orders late', '/m/eye/optical_orders?f_status=ordered', true], ['dental_late', 'dental workshop orders late', '/m/dental/dental_lab_orders', true], ['mine', 'of my patients still open', '/m/clinical/mine'], ['drafts', 'of my notes not signed', '/m/clinical/mine', true],
  ['lab_waiting', 'lab tests to do', '/m/laboratory'], ['lab_verify', 'lab results to release', '/m/laboratory?show=review'], ['imaging_waiting', 'scans and X-rays to do', '/m/radiology'], ['blood', 'blood requests', '/m/bloodbank'], ['to_dispense', 'prescriptions to dispense', '/m/pharmacy'],
  ['today_visits', 'visits today', '/m/frontdesk/visits'], ['today_appointments', 'appointments still to come today', '/m/frontdesk/appointments'], ['inpatients', 'patients in bed', '/m/wards'], ['beds_cleaning', 'beds waiting for cleaning', '/m/housekeeping'],
  ['owing', 'bills with money owing', '/m/billing'], ['claims_draft', 'insurance claims to send', '/m/claims?status=draft'], ['low_stock', 'items running low', '/m/stores?show=low', true], ['expiring', 'items expiring within 90 days', '/m/stores?show=expiring', true], ['store_requests', 'store requests to issue', '/m/stores/requests'], ['po_approve', 'purchase orders to approve', '/m/procurement'],
  ['leave', 'leave requests to answer', '/m/hr/leave_requests'], ['licences', 'staff licences ending within 60 days', '/m/hr/employees', true], ['service_due', 'machines due for service', '/m/maintenance/assets', true], ['work_orders', 'repairs open', '/m/maintenance'], ['incidents', 'incidents open', '/m/quality'],
]
export default function Home() {
  const q = useGet('/home', { every: 30_000 }), { me, can } = useSession()
  return <Page title={`Hello, ${me.user.full_name.replace(/^(Dr|Prof|Mr|Mrs|Ms)\.?\s+/, '').split(' ')[0]}`} lead={`${weekday(today()).split(' ')[0]}, ${day(today())}. Here is what is waiting for you.`}><Ready q={q}>{(d) => {
    const work = WORK.filter(([k]) => d.counts[k] > 0)
    return <>
      {d.critical.length > 0 && <Sheet title="Critical results in the last 24 hours" flush><Table rows={d.critical} keyOf={(r) => r.order_id} to={(r) => `/visit/${r.visit_id}`} cols={[{ h: 'Patient', v: (r: any) => <Person p={r} /> }, { h: 'Result', v: (r: any) => <span className="bad strong">{r.what ?? r.service}</span> }, { h: 'Released', v: (r: any) => when(r.verified_at) }]} /></Sheet>}
      {d.alerts.length > 0 && <Sheet title="Patients in bed who may be getting worse" flush><Table rows={d.alerts} keyOf={(r) => r.visit_id} to={(r) => `/visit/${r.visit_id}`} cols={[{ h: 'Patient', v: (r: any) => <Person p={r} /> }, { h: 'Bed', v: (r: any) => r.bed }, { h: 'Early warning score', v: (r: any) => <News n={r.news2} /> }, { h: 'Measured', v: (r: any) => when(r.taken_at) }]} /></Sheet>}
      <Sheet title="Waiting for you" flush>{work.length ? <div className="todo">{work.map(([k, label, to, hot]) => <Link key={k} to={to} className={hot ? 'hot' : ''}><b>{d.counts[k]}</b><span>{label}</span></Link>)}</div> : <Empty>Nothing is waiting for you right now.{can('admin.settings') && <> <Link to="/m/admin">Finish setting up the hospital</Link></>}</Empty>}</Sheet>
      {d.notices.length > 0 && <Sheet title="Notices">{d.notices.map((n: any, i: number) => <div key={n.id} style={{ marginTop: i ? 14 : 0 }}><h3>{n.title}</h3><p className="pre">{n.body}</p><p className="muted small">{[n.by_name, day(dayOf(n.created_at))].filter(Boolean).join(', ')}</p></div>)}</Sheet>}
    </>
  }}</Ready></Page>
}
