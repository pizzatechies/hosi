export interface Module { key: string; label: string; group: string; always?: boolean; actions?: [string, string][]; only?: boolean }

/** Every department in the system. `always` ones cannot be switched off. */
export const MODULES: Module[] = [
  { key: 'patients', label: 'Patients', group: 'Front desk', always: true },
  { key: 'frontdesk', label: 'Queues and appointments', group: 'Front desk', always: true },
  { key: 'clinical', label: 'Consultations', group: 'Clinical', always: true, actions: [['prescribe', 'Diagnose, order tests and prescribe']] },
  { key: 'emergency', label: 'Emergency', group: 'Clinical' },
  { key: 'wards', label: 'Wards and beds', group: 'Clinical', actions: [['admit', 'Admit and discharge']] },
  { key: 'theatre', label: 'Theatre', group: 'Clinical' },
  { key: 'icu', label: 'Intensive care', group: 'Clinical' },
  { key: 'maternity', label: 'Maternity', group: 'Clinical' },
  { key: 'vaccination', label: 'Vaccination', group: 'Clinical' },
  { key: 'dental', label: 'Dental', group: 'Clinical' },
  { key: 'eye', label: 'Eye care', group: 'Clinical' },
  { key: 'ent', label: 'Ear, nose and throat', group: 'Clinical' },
  { key: 'dialysis', label: 'Dialysis', group: 'Clinical' },
  { key: 'physiotherapy', label: 'Physiotherapy', group: 'Clinical' },
  { key: 'laboratory', label: 'Laboratory', group: 'Diagnostics', actions: [['verify', 'Verify and release results']] },
  { key: 'radiology', label: 'Radiology', group: 'Diagnostics', actions: [['report', 'Write imaging reports']] },
  { key: 'bloodbank', label: 'Blood bank', group: 'Diagnostics', actions: [['issue', 'Screen and issue blood']] },
  { key: 'pharmacy', label: 'Pharmacy', group: 'Pharmacy and stores', actions: [['dispense', 'Dispense medicine']] },
  { key: 'stores', label: 'Stock', group: 'Pharmacy and stores', actions: [['adjust', 'Adjust and write off stock']] },
  { key: 'procurement', label: 'Purchasing', group: 'Pharmacy and stores', actions: [['approve', 'Approve orders and pay suppliers']] },
  { key: 'billing', label: 'Billing', group: 'Money', always: true, actions: [['collect', 'Take payments'], ['adjust', 'Discount, cancel charges and change insurer share'], ['refund', 'Refund payments']] },
  { key: 'claims', label: 'Insurance claims', group: 'Money' },
  { key: 'accounting', label: 'Accounting', group: 'Money', actions: [['post', 'Post journals, expenses and lock periods']] },
  { key: 'hr', label: 'Staff', group: 'People' },
  { key: 'payroll', label: 'Payroll', group: 'People', actions: [['approve', 'Approve and pay payroll']] },
  { key: 'ambulance', label: 'Ambulance', group: 'Support' },
  { key: 'maintenance', label: 'Equipment', group: 'Support' },
  { key: 'laundry', label: 'Laundry', group: 'Support' },
  { key: 'kitchen', label: 'Kitchen', group: 'Support' },
  { key: 'housekeeping', label: 'Cleaning', group: 'Support' },
  { key: 'mortuary', label: 'Mortuary', group: 'Support' },
  { key: 'quality', label: 'Quality and safety', group: 'Management' },
  { key: 'reports', label: 'Reports', group: 'Management', always: true },
  { key: 'admin', label: 'Administration', group: 'Management', always: true, only: true,
    actions: [['users', 'Manage users and roles'], ['settings', 'Change settings, prices and departments'], ['audit', 'Read the activity log']] },
]

export const PERMISSIONS = MODULES.flatMap((m) => [
  ...(m.only ? [] : [{ key: `${m.key}.view`, label: 'See', module: m.key }, { key: `${m.key}.edit`, label: 'Add and change', module: m.key }]),
  ...(m.actions ?? []).map(([a, label]) => ({ key: `${m.key}.${a}`, label, module: m.key })),
])
const ALL = PERMISSIONS.map((p) => p.key)
const all = (...mods: string[]) => ALL.filter((p) => mods.includes(p.split('.')[0]!))
const see = (...mods: string[]) => mods.map((m) => `${m}.view`)
const work = (...mods: string[]) => mods.flatMap((m) => [`${m}.view`, `${m}.edit`])
const CARE = ['emergency', 'wards', 'theatre', 'icu', 'maternity', 'vaccination', 'dental', 'eye', 'ent', 'dialysis', 'physiotherapy']
/** A dentist, eye doctor or ENT doctor: full clinical work in one department. */
const specialist = (mod: string) => [...work('patients', 'frontdesk', 'clinical', mod, 'wards', 'theatre', 'quality'), 'clinical.prescribe', 'wards.admit', ...see('laboratory', 'radiology', 'pharmacy', 'billing', 'stores')]

export const ROLES: { name: string; description: string; permissions: string[] }[] = [
  { name: 'Administrator', description: 'Everything', permissions: ALL },
  { name: 'Manager', description: 'Sees every department and all reports', permissions: ALL.filter((p) => p.endsWith('.view')).concat('admin.audit', 'procurement.approve', 'payroll.approve', ...work('quality')) },
  { name: 'Receptionist', description: 'Registers patients, books and queues', permissions: [...work('patients', 'frontdesk'), ...see('emergency', 'billing')] },
  { name: 'Doctor', description: 'Consults, orders, prescribes, admits', permissions: [...work('patients', 'frontdesk', 'clinical', ...CARE), 'clinical.prescribe', 'wards.admit', ...see('laboratory', 'radiology', 'bloodbank', 'pharmacy', 'billing'), ...work('quality')] },
  { name: 'Dentist', description: 'Dental care, prescribes', permissions: specialist('dental') },
  { name: 'Eye doctor', description: 'Eye care, prescribes and operates', permissions: specialist('eye') },
  { name: 'ENT doctor', description: 'Ear, nose and throat care, prescribes and operates', permissions: specialist('ent') },
  { name: 'Optometrist', description: 'Tests eyes, prescribes and orders glasses', permissions: [...work('patients', 'frontdesk', 'clinical', 'eye'), ...see('stores', 'billing'), ...work('quality')] },
  { name: 'Audiologist', description: 'Tests hearing and fits hearing aids', permissions: [...work('patients', 'frontdesk', 'clinical', 'ent'), ...see('stores', 'billing'), ...work('quality')] },
  { name: 'Nurse', description: 'Triage, ward care, medication rounds', permissions: [...work('patients', 'frontdesk', 'clinical', ...CARE, 'kitchen', 'laundry', 'housekeeping'), ...see('laboratory', 'radiology', 'bloodbank', 'pharmacy', 'stores'), ...work('quality')] },
  { name: 'Laboratory technologist', description: 'Specimens, results and blood', permissions: [...see('patients', 'frontdesk'), ...all('laboratory', 'bloodbank'), ...work('stores', 'quality')] },
  { name: 'Radiographer', description: 'Imaging', permissions: [...see('patients', 'frontdesk'), ...all('radiology'), ...work('quality')] },
  { name: 'Pharmacist', description: 'Dispensing and medicine stock', permissions: [...see('patients', 'frontdesk', 'clinical', 'procurement'), ...all('pharmacy', 'stores'), ...work('quality')] },
  { name: 'Cashier', description: 'Bills and payments', permissions: [...see('patients', 'frontdesk', 'billing', 'claims'), 'billing.edit', 'billing.collect'] },
  { name: 'Accountant', description: 'Claims, ledger, suppliers and payroll', permissions: [...see('patients', 'stores', 'reports', 'hr'), ...all('billing', 'claims', 'accounting', 'procurement', 'payroll').filter((p) => p !== 'payroll.approve')] },
  { name: 'Storekeeper', description: 'Stores and purchasing', permissions: [...all('stores'), ...work('procurement', 'maintenance')] },
  { name: 'HR officer', description: 'Staff, rotas, leave and payroll', permissions: [...work('hr', 'payroll'), ...see('reports')] },
  { name: 'Support services', description: 'Ambulance, equipment, laundry, kitchen, cleaning, mortuary', permissions: work('ambulance', 'maintenance', 'laundry', 'kitchen', 'housekeeping', 'mortuary', 'quality') },
  { name: 'Records officer', description: 'Patient records and Ministry reports', permissions: [...work('patients', 'frontdesk'), ...see('clinical', 'wards', 'maternity', 'vaccination', 'reports')] },
]

/** Starting sets of departments offered during first-run setup. */
const CLINIC = ['laboratory', 'pharmacy', 'stores', 'procurement', 'claims', 'accounting', 'hr', 'payroll', 'vaccination', 'quality']
const HOSPITAL = [...CLINIC, 'emergency', 'wards', 'theatre', 'maternity', 'radiology', 'ambulance', 'maintenance', 'laundry', 'kitchen', 'housekeeping', 'mortuary']
const SPECIAL = [...CLINIC.filter((m) => m !== 'vaccination'), 'radiology', 'maintenance', 'housekeeping']
export const SIZES: Record<string, string[]> = {
  clinic: CLINIC, hospital: HOSPITAL, dental: [...SPECIAL, 'dental'], eye: [...SPECIAL, 'eye', 'theatre', 'wards', 'laundry', 'kitchen'], ent: [...SPECIAL, 'ent', 'theatre', 'wards', 'laundry', 'kitchen'], referral: MODULES.map((m) => m.key),
}
