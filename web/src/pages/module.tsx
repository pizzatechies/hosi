import type { ComponentType } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useSession } from '../session.tsx'
import { Empty, Page, Sheet } from '../ui/kit.tsx'
import { Audit, Departments, Roles, Settings, Users } from './admin.tsx'
import { BloodRequests, BloodStock, VaccinesDue, Worklist } from './diagnostics.tsx'
import { Appointments, Emergency, Queue, Queues, RoomBox, Visits } from './frontdesk.tsx'
import { AccountList, Bills, Budgets, Claims, Debtors, Expenses, Journals, Shifts, Statements, TrialBalance } from './money.tsx'
import { PatientList } from './patients.tsx'
import { PayrollRuns, Rota } from './people.tsx'
import { RegisterList, useMeta } from './register.tsx'
import { OnePatient } from './special.tsx'
import { Moh705, Moh717, Overview } from './reports.tsx'
import { Controlled, Dispensing, PurchaseOrders, Reorder, StockList, StoreRequests, SupplierBalances } from './stock.tsx'
import { BedBoard, Discharged, Inpatients } from './wards.tsx'

const Consulting = () => <><div className="tools"><RoomBox /><span className="muted small">Your room shows on the waiting-room screen when you call a patient.</span></div><Queue station="consultation" /></>
/** A tab is a page of its own, or the name of a register. Registers not named here follow after. */
type Tab = [key: string, label: string, page: ComponentType, need?: string[]] | string
const TABS: Record<string, Tab[]> = {
  patients: [['all', 'All patients', PatientList]],
  frontdesk: [['queues', 'Queues', Queues], ['appointments', 'Appointments', Appointments], ['visits', 'Visits', () => <Visits />]],
  clinical: [['waiting', 'Waiting for a doctor', Consulting], ['mine', 'My patients', () => <Visits mine />, ['clinical.prescribe']], ['triage', 'Triage', () => <Queue station="triage" />], ['visits', 'All visits', () => <Visits />]],
  emergency: [['now', 'Patients now', Emergency], ['visits', 'All emergency visits', () => <Visits type="emergency" />]],
  wards: [['beds', 'Bed board', () => <BedBoard />], ['inpatients', 'Inpatients', Inpatients], ['discharged', 'Discharged', Discharged], 'fluids', 'wards'],
  icu: [['beds', 'Bed board', () => <BedBoard kinds={['icu', 'hdu']} />, ['wards.view', 'frontdesk.view']]],
  vaccination: [['due', 'Due and late', VaccinesDue], 'immunizations', 'vaccines'],
  dental: [['waiting', 'Waiting', () => <Queue station="dental" />, ['clinical.view', 'frontdesk.view']], ['chart', 'Tooth chart', () => <OnePatient module="dental" />], 'dental_records', 'dental_plans'],
  eye: [['waiting', 'Waiting', () => <Queue station="eye" />, ['clinical.view', 'frontdesk.view']], ['patient', 'One patient', () => <OnePatient module="eye" />], 'eye_exams', 'glasses_rx', 'optical_orders'],
  ent: [['waiting', 'Waiting', () => <Queue station="ent" />, ['clinical.view', 'frontdesk.view']], ['patient', 'One patient', () => <OnePatient module="ent" />], 'ent_exams', 'hearing_tests'],
  theatre: ['theatre_bookings', 'theatre_rooms'],
  laboratory: [['worklist', 'Worklist', () => <Worklist of="laboratory" />]], radiology: [['worklist', 'Worklist', () => <Worklist of="radiology" />]],
  bloodbank: [['requests', 'Requests', BloodRequests], ['stock', 'Blood stock', BloodStock], 'donors'],
  pharmacy: [['prescriptions', 'Prescriptions', Dispensing], ['controlled', 'Controlled medicines', Controlled]],
  stores: [['stock', 'Stock', StockList], ['requests', 'Requests between stores', StoreRequests], 'items', 'stores'],
  procurement: [['orders', 'Purchase orders', PurchaseOrders], ['reorder', 'To reorder', Reorder], ['balances', 'What we owe', SupplierBalances], 'suppliers'],
  billing: [['bills', 'Bills', Bills], ['debtors', 'Who owes us', Debtors, ['reports.view', 'accounting.view']], ['shifts', 'Cashier shifts', Shifts, ['billing.adjust', 'accounting.view']], 'services', 'payers'],
  claims: [['all', 'Claims', Claims]],
  accounting: [['statements', 'Income and balance', Statements], ['expenses', 'Money spent', Expenses], ['journals', 'Ledger', Journals], ['trial', 'Trial balance', TrialBalance], ['budgets', 'Budgets', Budgets], ['accounts', 'Accounts', AccountList]],
  hr: ['employees', ['rota', 'Rota', Rota], 'leave_requests', 'attendance', 'training'],
  payroll: [['runs', 'Payroll', PayrollRuns], 'staff_deductions'],
  ambulance: ['trips', 'vehicles'], maintenance: ['work_orders', 'assets'],
  kitchen: ['meals', ['diets', 'Diets', Inpatients, ['wards.view']]],
  reports: [['overview', 'Overview', Overview], ['moh705', 'MOH 705', Moh705], ['moh717', 'MOH 717', Moh717], ['debtors', 'Who owes us', Debtors]],
  admin: [['settings', 'Settings', Settings, ['admin.settings']], ['users', 'People', Users, ['admin.users']], ['roles', 'Roles', Roles, ['admin.users']], ['departments_on', 'Departments on or off', Departments, ['admin.settings']], 'notices', 'departments', 'branches', ['audit', 'Activity log', Audit, ['admin.audit']]],
}
export default function ModulePage() {
  const { module = '', tab } = useParams(), { can, on, label } = useSession(), meta = useMeta()
  if (!on(module)) return <Page title="Not available"><Sheet><Empty act={<Link className="btn" to="/">Go to the home page</Link>}>This department is switched off, or the address is wrong.</Empty></Sheet></Page>
  if (!meta) return <Page title={label(module)} module={module}><p className="empty" aria-busy="true">Loading</p></Page>
  const regs = meta.registers.filter((r) => r.module === module), named = TABS[module] ?? [], taken = new Set(named.map((t) => (typeof t === 'string' ? t : t[0])))
  const tabs = [...named, ...regs.filter((r) => !taken.has(r.key)).map((r) => r.key)].flatMap((t): { key: string; label: string; page: ComponentType }[] => {
    if (typeof t !== 'string') return !t[3] || can(...t[3]) ? [{ key: t[0], label: t[1], page: t[2] }] : []
    const r = regs.find((x) => x.key === t); return r ? [{ key: r.key, label: r.label, page: () => <RegisterList r={r} /> }] : []
  })
  const now = tabs.find((t) => t.key === tab) ?? (tab ? undefined : tabs[0])
  if (!now) return tabs.length ? <Navigate to={`/m/${module}`} replace /> : <Page title={label(module)} module={module}><Sheet><Empty>Your role cannot open this department. Ask an administrator.</Empty></Sheet></Page>
  const own = named.find((t) => typeof t !== 'string' && t[0] === now.key), reg = regs.find((r) => r.key === now.key), P = now.page
  return <Page title={label(module)} module={module}>{tabs.length > 1 && <nav className="tabs" aria-label={`${label(module)} pages`}>{tabs.map((t, i) => <Link key={t.key} to={`/m/${module}${i ? `/${t.key}` : ''}`} className={t === now ? 'here' : ''} aria-current={t === now ? 'page' : undefined}>{t.label}</Link>)}</nav>}{own ? <P key={now.key} /> : <RegisterList key={reg!.key} r={reg!} />}</Page>
}
