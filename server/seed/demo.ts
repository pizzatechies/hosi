import type { Db, Tx } from '../db/index.ts'
import { hashPassword } from '../core/auth.ts'
import { DEFAULTS, saveSetting, system, type Ctx } from '../core/context.ts'
import { registers } from '../registers/index.ts'
import { createRow } from '../registers/engine.ts'
import { invoiceTotals, takePayment, addCharge } from '../modules/billing.ts'
import { recordVitals } from '../modules/clinical.ts'
import { collect, enterResults, placeOrder, verifyResults } from '../modules/orders.ts'
import { dispense, prescribe } from '../modules/pharmacy.ts'
import { approvePayroll, draftPayroll } from '../modules/people.ts'
import { registerPatient } from '../modules/patients.ts'
import { receive, receiveOrder } from '../modules/stock.ts'
import { closeVisit, enqueue, leaveQueue, openVisit } from '../modules/visits.ts'
import { admit, accrueBedDays, discharge } from '../modules/wards.ts'
import { post } from '../modules/ledger.ts'
import { SERVICES } from './catalogue.ts'

export const DEMO_PASSWORD = 'demo-hospital'

// The same data every time, so a demo can be rehearsed.
let seed = 20261228
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!
const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1))

const PEOPLE: [string, string, string, string, string, number, string][] = [
  // username, name, title, role, department, basic pay, licensing body
  ['admin', 'Faith Wambui', 'System administrator', 'Administrator', 'Management', 95000, ''], ['manager', 'Daniel Kiprop', 'Hospital manager', 'Manager', 'Management', 180000, ''],
  ['reception', 'Mercy Atieno', 'Receptionist', 'Receptionist', 'Records', 32000, ''], ['doctor', 'Dr James Mutua', 'Medical officer', 'Doctor', 'General outpatient', 165000, 'KMPDC'], ['doctor2', 'Dr Halima Abdi', 'Obstetrician', 'Doctor', 'Obstetrics and gynaecology', 320000, 'KMPDC'],
  ['dentist', 'Dr Grace Wangari', 'Dentist', 'Dentist', 'Dental', 210000, 'KMPDC'], ['eye', 'Dr Amos Kipchumba', 'Eye doctor', 'Eye doctor', 'Eye clinic', 310000, 'KMPDC'], ['ent', 'Dr Salma Omar', 'ENT doctor', 'ENT doctor', 'Ear, nose and throat', 310000, 'KMPDC'], ['optometrist', 'Victor Maundu', 'Optometrist', 'Optometrist', 'Eye clinic', 82000, ''], ['audiologist', 'Joy Nasimiyu', 'Audiologist', 'Audiologist', 'Ear, nose and throat', 90000, ''],
  ['nurse', 'Ruth Chepkoech', 'Nurse in charge', 'Nurse', 'Nursing', 72000, 'NCK'], ['lab', 'Kevin Otieno', 'Laboratory technologist', 'Laboratory technologist', 'Laboratory', 58000, 'KMLTTB'], ['imaging', 'Purity Njeri', 'Radiographer', 'Radiographer', 'Radiology', 64000, 'SORK'],
  ['pharmacy', 'Samuel Kariuki', 'Pharmacist', 'Pharmacist', 'Pharmacy', 98000, 'PPB'], ['cashier', 'Esther Moraa', 'Cashier', 'Cashier', 'Finance', 35000, ''], ['accounts', 'Peter Wekesa', 'Accountant', 'Accountant', 'Finance', 88000, 'ICPAK'],
  ['stores', 'Joseph Barasa', 'Storekeeper', 'Storekeeper', 'Stores', 38000, ''], ['hr', 'Lilian Nyambura', 'HR officer', 'HR officer', 'Human resources', 76000, ''], ['support', 'Moses Lekishon', 'Support supervisor', 'Support services', 'Housekeeping and laundry', 34000, ''], ['records', 'Beatrice Akinyi', 'Records officer', 'Records officer', 'Records', 42000, ''],
]
const PROVIDERS = ['Doctor', 'Dentist', 'Eye doctor', 'ENT doctor', 'Optometrist', 'Audiologist']
const FEMALE = ['Wanjiku', 'Achieng', 'Nafula', 'Chebet', 'Fatuma', 'Kerubo', 'Mumbua', 'Naliaka', 'Zainab', 'Jepkosgei', 'Akoth', 'Wairimu', 'Nyokabi', 'Halima', 'Moraa']
const MALE = ['Kamau', 'Odhiambo', 'Wafula', 'Kiptoo', 'Hassan', 'Nyamweya', 'Musyoka', 'Simiyu', 'Abdi', 'Kibet', 'Omondi', 'Mwangi', 'Njoroge', 'Yusuf', 'Ochieng']
const LAST = ['Njenga', 'Owino', 'Barasa', 'Rotich', 'Mohamed', 'Onyango', 'Mutiso', 'Wanyama', 'Kosgei', 'Maina', 'Gitau', 'Were', 'Ali', 'Muthoni', 'Cherono', 'Ndungu', 'Okello', 'Langat', 'Kilonzo', 'Makena']
const PLACES: [string, string][] = [['Nakuru', 'Nakuru Town East'], ['Nakuru', 'Naivasha'], ['Nyandarua', 'Ol Kalou'], ['Kericho', 'Ainamoi'], ['Baringo', 'Eldama Ravine'], ['Nakuru', 'Molo']]

/** code, name, generic, class, strength, form, unit, selling price, cost, reorder, stock, kind */
const ITEMS: [string, string, string, string, string, string, string, number, number, number, number, string?][] = [
  ['MED001', 'Paracetamol', 'Paracetamol', 'Analgesics', '500 mg', 'tablet', 'tablet', 5, 1.2, 1000, 6000], ['MED002', 'Ibuprofen', 'Ibuprofen', 'NSAIDs', '400 mg', 'tablet', 'tablet', 10, 3, 500, 2400], ['MED003', 'Diclofenac', 'Diclofenac', 'NSAIDs', '75 mg/3 ml', 'injection', 'ampoule', 80, 22, 100, 350],
  ['MED004', 'Amoxicillin', 'Amoxicillin', 'Penicillins', '500 mg', 'capsule', 'capsule', 15, 5, 800, 3200], ['MED005', 'Amoxicillin + clavulanic acid', 'Amoxicillin + clavulanic acid', 'Penicillins', '625 mg', 'tablet', 'tablet', 60, 28, 300, 900], ['MED006', 'Amoxicillin syrup', 'Amoxicillin', 'Penicillins', '125 mg/5 ml', 'syrup', 'bottle', 150, 65, 40, 120],
  ['MED007', 'Ceftriaxone', 'Ceftriaxone', 'Cephalosporins', '1 g', 'injection', 'vial', 250, 70, 100, 420], ['MED008', 'Azithromycin', 'Azithromycin', 'Macrolides', '500 mg', 'tablet', 'tablet', 100, 40, 100, 260], ['MED009', 'Metronidazole', 'Metronidazole', 'Nitroimidazoles', '400 mg', 'tablet', 'tablet', 8, 2, 500, 1800], ['MED010', 'Co-trimoxazole', 'Sulfamethoxazole + trimethoprim', 'Sulfonamides', '960 mg', 'tablet', 'tablet', 10, 3, 400, 1500],
  ['MED011', 'Ciprofloxacin', 'Ciprofloxacin', 'Quinolones', '500 mg', 'tablet', 'tablet', 20, 6, 300, 900], ['MED012', 'Artemether + lumefantrine', 'Artemether + lumefantrine', 'Antimalarials', '20/120 mg', 'tablet', 'tablet', 10, 4, 600, 1440], ['MED013', 'Artesunate', 'Artesunate', 'Antimalarials', '60 mg', 'injection', 'vial', 350, 160, 50, 38],
  ['MED014', 'Amlodipine', 'Amlodipine', 'Calcium channel blockers', '5 mg', 'tablet', 'tablet', 10, 2.5, 500, 2100], ['MED015', 'Enalapril', 'Enalapril', 'ACE inhibitors', '5 mg', 'tablet', 'tablet', 10, 3, 400, 1300], ['MED016', 'Losartan', 'Losartan', 'Angiotensin blockers', '50 mg', 'tablet', 'tablet', 15, 5, 400, 1100], ['MED017', 'Hydrochlorothiazide', 'Hydrochlorothiazide', 'Diuretics', '25 mg', 'tablet', 'tablet', 5, 1, 300, 900], ['MED018', 'Furosemide', 'Furosemide', 'Diuretics', '40 mg', 'tablet', 'tablet', 8, 2, 200, 700], ['MED019', 'Spironolactone', 'Spironolactone', 'Diuretics', '25 mg', 'tablet', 'tablet', 20, 8, 100, 300],
  ['MED020', 'Metformin', 'Metformin', 'Biguanides', '500 mg', 'tablet', 'tablet', 8, 2, 800, 2600], ['MED021', 'Glibenclamide', 'Glibenclamide', 'Sulfonylureas', '5 mg', 'tablet', 'tablet', 5, 1, 300, 800], ['MED022', 'Insulin, soluble', 'Insulin', 'Insulins', '100 IU/ml', 'injection', 'vial', 900, 480, 20, 34], ['MED023', 'Omeprazole', 'Omeprazole', 'Proton pump inhibitors', '20 mg', 'capsule', 'capsule', 15, 4, 500, 1600],
  ['MED024', 'Salbutamol inhaler', 'Salbutamol', 'Bronchodilators', '100 mcg', 'inhaler', 'inhaler', 450, 210, 20, 46], ['MED025', 'Prednisolone', 'Prednisolone', 'Corticosteroids', '5 mg', 'tablet', 'tablet', 5, 1, 300, 900], ['MED026', 'Cetirizine', 'Cetirizine', 'Antihistamines', '10 mg', 'tablet', 'tablet', 10, 2, 300, 1100], ['MED027', 'Oral rehydration salts', 'Oral rehydration salts', 'Rehydration', '20.5 g', 'other', 'sachet', 20, 8, 200, 640], ['MED028', 'Zinc sulfate', 'Zinc sulfate', 'Minerals', '20 mg', 'tablet', 'tablet', 10, 3, 200, 500],
  ['MED029', 'Morphine', 'Morphine', 'Opioids', '10 mg/ml', 'injection', 'ampoule', 300, 120, 20, 60], ['MED030', 'Diazepam', 'Diazepam', 'Benzodiazepines', '10 mg/2 ml', 'injection', 'ampoule', 120, 45, 20, 55], ['MED031', 'Tramadol', 'Tramadol', 'Opioids', '50 mg', 'capsule', 'capsule', 20, 6, 100, 300], ['MED032', 'Oxytocin', 'Oxytocin', 'Uterotonics', '10 IU/ml', 'injection', 'ampoule', 150, 55, 50, 140], ['MED033', 'Magnesium sulfate', 'Magnesium sulfate', 'Anticonvulsants', '50%', 'injection', 'ampoule', 200, 80, 30, 24],
  ['MED034', 'Normal saline', 'Sodium chloride', 'IV fluids', '500 ml', 'infusion', 'bottle', 250, 75, 150, 480], ['MED035', 'Ringer\'s lactate', 'Ringer\'s lactate', 'IV fluids', '500 ml', 'infusion', 'bottle', 250, 78, 150, 390], ['MED036', 'Warfarin', 'Warfarin', 'Anticoagulants', '5 mg', 'tablet', 'tablet', 15, 6, 60, 180], ['MED037', 'Aspirin', 'Aspirin', 'NSAIDs', '75 mg', 'tablet', 'tablet', 5, 1, 300, 900], ['MED038', 'Ferrous sulfate + folic acid', 'Ferrous sulfate + folic acid', 'Haematinics', '200/0.4 mg', 'tablet', 'tablet', 3, 0.8, 600, 2400],
  ['SUP001', 'Gloves, examination', '', '', 'Medium', 'other', 'pair', 20, 9, 1000, 4200, 'consumable'], ['SUP002', 'Syringe', '', '', '5 ml', 'device', 'piece', 15, 6, 800, 2600, 'consumable'], ['SUP003', 'Cannula', '', '', '20 G', 'device', 'piece', 80, 32, 200, 150, 'consumable'], ['SUP004', 'Gauze roll', '', '', '90 cm', 'other', 'roll', 350, 180, 40, 95, 'consumable'],
  ['EYE001', 'Timolol eye drops', 'Timolol', 'Beta blockers', '0.5%', 'drops', 'bottle', 350, 140, 20, 60], ['EYE002', 'Chloramphenicol eye drops', 'Chloramphenicol', 'Antibiotics, eye', '0.5%', 'drops', 'bottle', 120, 45, 30, 110], ['EYE003', 'Artificial tears', 'Hypromellose', 'Eye lubricants', '0.3%', 'drops', 'bottle', 250, 110, 20, 75], ['EAR001', 'Ciprofloxacin ear drops', 'Ciprofloxacin', 'Quinolones', '0.3%', 'drops', 'bottle', 300, 130, 20, 64], ['EAR002', 'Xylometazoline nose drops', 'Xylometazoline', 'Decongestants', '0.1%', 'drops', 'bottle', 200, 80, 20, 58],
  ['OPT001', 'Frame, metal', '', '', 'Black, adult', 'other', 'piece', 2500, 900, 5, 18, 'optical'], ['OPT002', 'Frame, plastic', '', '', 'Brown, adult', 'other', 'piece', 1800, 600, 5, 22, 'optical'], ['OPT003', 'Frame, flexible', '', '', 'Blue, child', 'other', 'piece', 2000, 700, 5, 9, 'optical'], ['OPT004', 'Ready reading glasses', '', '', '+2.00', 'other', 'piece', 600, 180, 10, 40, 'optical'],
  ['HEA001', 'Hearing aid, behind the ear', '', '', 'Digital', 'device', 'piece', 45000, 21000, 2, 6, 'hearing'], ['HEA002', 'Hearing aid batteries', '', '', 'Size 13, pack of 6', 'other', 'pack', 800, 350, 5, 24, 'hearing'],
  ['VAC001', 'BCG vaccine', 'BCG vaccine', 'Vaccines', '20 doses', 'injection', 'vial', 0, 0, 10, 24, 'vaccine'], ['VAC002', 'Pentavalent vaccine', 'Pentavalent vaccine', 'Vaccines', '10 doses', 'injection', 'vial', 0, 0, 10, 18, 'vaccine'],
]
/** complaint, ICD code, tests, medicines (code, dose, frequency, days, quantity), share of children */
const CASES: [string, string, string[], [string, string, string, number, number][], boolean?][] = [
  ['Fever, chills and headache for two days', 'B50.9', ['LAB-MAL', 'LAB-FBC'], [['MED012', '4 tablets', 'Twice a day', 3, 24], ['MED001', '2 tablets', 'Three times a day', 3, 18]]], ['Cough and runny nose', 'J06.9', [], [['MED001', '1 tablet', 'Three times a day', 3, 9], ['MED026', '1 tablet', 'Once a day', 5, 5]], true],
  ['Pain when passing urine', 'N39.0', ['LAB-URI'], [['MED011', '1 tablet', 'Twice a day', 5, 10]]], ['Blood pressure review', 'I10', ['LAB-UE'], [['MED014', '1 tablet', 'Once a day', 30, 30], ['MED017', '1 tablet', 'Once a day', 30, 30]]], ['Diabetes review, tired and thirsty', 'E11.9', ['LAB-RBS', 'LAB-A1C'], [['MED020', '1 tablet', 'Twice a day', 30, 60]]],
  ['Watery diarrhoea since yesterday', 'A09', ['LAB-STO'], [['MED027', '1 sachet in 500 ml', 'After each stool', 3, 6], ['MED028', '1 tablet', 'Once a day', 10, 10]], true], ['Burning stomach pain at night', 'K29.7', ['LAB-HPY'], [['MED023', '1 capsule', 'Twice a day', 14, 28]]], ['Cough and difficult breathing', 'J18.9', ['LAB-FBC'], [['MED004', '1 capsule', 'Three times a day', 7, 21]]], ['Wheezing at night', 'J45.9', [], [['MED024', '2 puffs', 'When needed', 30, 1], ['MED025', '4 tablets', 'Once a day', 5, 20]]],
  ['Low back pain after lifting', 'M54.5', [], [['MED002', '1 tablet', 'Three times a day', 5, 15]]], ['Itchy rash on the arms', 'L20.9', [], [['MED026', '1 tablet', 'Once a day', 7, 7]]], ['Sore throat and fever', 'J03.9', [], [['MED004', '1 capsule', 'Three times a day', 7, 21], ['MED001', '1 tablet', 'Three times a day', 3, 9]], true], ['High fever and stomach pain for a week', 'A01.0', ['LAB-FBC'], [['MED008', '1 tablet', 'Once a day', 5, 5]]],
]

/** Tables whose rows are stamped "now" by the normal functions, and the columns to move when building history. */
const STAMPS: [string, string[], string?][] = [
  ...['dental_records', 'dental_plans', 'braces', 'dental_lab_orders', 'eye_exams', 'glasses_rx', 'optical_orders', 'eye_treatments', 'ent_exams', 'hearing_tests', 'hearing_aids', 'ent_treatments'].map((x): [string, string[]] => [x, ['created_at']]), ['patients', ['created_at']], ['visits', ['arrived_at', 'closed_at']], ['queue', ['created_at', 'called_at', 'finished_at']], ['vitals', ['taken_at']], ['notes', ['created_at', 'updated_at', 'signed_at']], ['diagnoses', ['created_at']], ['orders', ['ordered_at', 'collected_at', 'performed_at', 'verified_at']], ['lab_results', ['entered_at']], ['prescriptions', ['created_at']], ['stock_moves', ['at']],
  ['invoices', ['created_at', 'finalised_at']], ['charges', ['created_at', 'voided_at']], ['payments', ['at']], ['claims', ['created_at', 'submitted_at']], ['journals', ['created_at', 'date']], ['admissions', ['admitted_at', 'discharged_at']], ['bed_moves', ['moved_at']], ['cleaning_tasks', ['created_at', 'finished_at']], ['audit_log', ['at']], ['purchase_orders', ['created_at', 'approved_at']], ['goods_receipts', ['received_at']],
]
const FIXED = ['audit_log', 'stock_moves', 'journals', 'notes']

/** Runs normal hospital work, then moves everything it created back in time. Only ever used on a new demo database. */
async function inThePast<R>(t: Tx, daysAgo: number, hour: number, work: () => Promise<R>): Promise<R> {
  const marks = await t.one(`select ${STAMPS.map(([n]) => `(select coalesce(max(id),0) from ${n}) ${n}`).join(', ')}`)
  const out = await work()
  const { by } = await t.one(`select (now() - (current_date - $1::int + make_interval(mins => $2::int)))::text as by`, [daysAgo, Math.round(hour * 60)])
  for (const [n, cols] of STAMPS) await t.query(`update ${n} set ${cols.map((c) => (c === 'date' ? `date = date - $2::int` : `${c} = ${c} - $1::interval`)).join(', ')} where id > $3 ${n === 'journals' ? '' : 'and $2::int >= 0'}`, [by, daysAgo, marks[n]])
  return out
}

export async function seedDemo(db: Db) {
  if ((await db.one('select count(*) n from users')).n) return
  try { await load(db) }
  finally { for (const x of FIXED) await db.query(`alter table ${x} enable trigger user`) }
}

async function load(db: Db) {
  const say = (s: string) => { if (!process.env.NODE_TEST_CONTEXT) console.log(`  ${s}`) }
  console.log('Preparing the demo hospital. This happens once and takes under a minute.')
  const hash = await hashPassword(DEMO_PASSWORD), KES = (n: number) => Math.round(n * 100)
  const who: Record<string, Ctx> = {}, users: Record<string, number> = {}, svc: Record<string, number> = {}, items: Record<string, number> = {}, deps: Record<string, number> = {}
  let boss!: Ctx, branch = 0, shop = 0, main = 0, sha = 0, jubilee = 0
  const add = (t: Tx, ctx: Ctx, key: string, data: any) => createRow(t, ctx, registers.find((r) => r.key === key)!, data)

  await db.tx(async (t) => {
    branch = (await t.one(`update branches set name = 'Nakuru', code = 'NKR', county = 'Nakuru', address = 'Kenyatta Avenue, Nakuru', phone = '0700 000 000' returning id`)).id; boss = system(branch)
    await saveSetting(t, 'demo', true)
    await saveSetting(t, 'hospital', { ...DEFAULTS.hospital, name: 'Kilele Hospital', tagline: 'Sample hospital for demonstration', address: 'Kenyatta Avenue, Nakuru', phone: '0700 000 000', email: 'info@example.org', tax_pin: 'P000000000X', licence: 'DEMO/0001', bill_note: 'Demonstration only. Not a real bill.' })
    await saveSetting(t, 'money', { ...DEFAULTS.money, mpesa_till: '000000' })
    for (const r of await t.query('select id, name from departments')) deps[r.name] = r.id
    for (const [username, name, title, role, dep, pay, body] of PEOPLE) {
      const u = await t.one(`insert into users (username, full_name, title, password_hash, branch_id, department_id, all_branches, must_change_password, is_provider) values ($1,$2,$3,$4,$5,$6,$7,false,$8) returning id`, [username, name, title, hash, branch, deps[dep], ['admin', 'manager', 'accounts'].includes(username), PROVIDERS.includes(role)])
      await t.query('insert into user_roles select $1, id from roles where name = $2', [u.id, role]); users[username] = u.id; who[username] = system(branch, u.id, name)
      await add(t, boss, 'employees', { full_name: name, job_title: title, branch_id: branch, department_id: deps[dep], user_id: u.id, hired_on: `202${between(0, 4)}-0${between(1, 9)}-01`, phone: `0722${between(100000, 999999)}`, kra_pin: `A00${between(1000000, 9999999)}X`, licence_body: body || undefined, licence_no: body ? `${body}/${between(1000, 9999)}` : undefined, licence_expiry: body ? (await t.one(`select (current_date + ${between(20, 330)})::date d`)).d : undefined, basic_pay: KES(pay), house_allowance: KES(Math.round(pay * 0.15)), other_allowance: KES(body ? 10000 : 3000), bank_name: 'Sample Bank', bank_account: `01${between(10000000, 99999999)}` })
    }
    for (const [name, title, dep, pay] of [['Jane Cherotich', 'Ward nurse', 'Nursing', 52000], ['Ali Noor', 'Ward nurse', 'Nursing', 52000], ['Grace Mumo', 'Midwife', 'Maternal and child health', 58000], ['Brian Oloo', 'Ambulance driver', 'Emergency', 30000], ['Susan Wairimu', 'Cook', 'Kitchen', 24000], ['Tom Njuguna', 'Cleaner', 'Housekeeping and laundry', 20000], ['Isaac Rono', 'Maintenance technician', 'Maintenance', 36000]] as const)
      await add(t, boss, 'employees', { full_name: name, job_title: title, branch_id: branch, department_id: deps[dep], hired_on: '2023-02-01', phone: `0733${between(100000, 999999)}`, basic_pay: KES(pay), house_allowance: KES(5000), other_allowance: 0, bank_name: 'Sample Bank', bank_account: `01${between(10000000, 99999999)}` })
    for (const [code, , , price] of SERVICES) svc[code] = (await t.one('update services set price = $2 where code = $1 returning id', [code, KES(price)])).id
    sha = (await t.one(`select id from payers where kind = 'sha'`)).id
    jubilee = (await t.one(`insert into payers (name, kind, cover_percent, needs_preauth, phone) values ('Tumaini Insurance (sample)', 'insurer', 90, true, '0700 111 111') returning id`)).id
    await t.query(`insert into payers (name, kind, cover_percent) values ('Rift Growers Ltd (sample employer)', 'corporate', 100)`)
    for (const s of await t.query('select id, kind from stores')) { if (s.kind === 'pharmacy') shop = s.id; else main = s.id }
    let worth = 0
    for (const [code, name, generic, klass, strength, form, unit, price, cost, reorder, qty, kind] of ITEMS) {
      const it = await t.one(`insert into items (code, name, generic_name, drug_class, strength, form, unit, price, reorder_level, controlled, kind) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`, [code, name, generic || null, klass || null, strength, form, unit, KES(price), reorder, ['MED029', 'MED030'].includes(code), kind ?? 'medicine']); items[code] = it.id
      const { soon, later } = ['optical', 'hearing'].includes(kind ?? '') ? { soon: null, later: null } : await t.one(`select (current_date + ${between(25, 85)})::date soon, (current_date + ${between(250, 900)})::date later`)
      const few = Math.round(qty * 0.1)
      for (const [batchNo, expiry, q, storeId] of [[`N${between(1000, 9999)}`, soon, few, shop], [`N${between(1000, 9999)}`, later, qty - few, shop], [`N${between(1000, 9999)}`, later, qty * 2, main]] as const) if (q > 0) { await receive(t, boss, { itemId: it.id, storeId, batchNo, expiry, qty: q, unitCost: KES(cost) }, 'adjustment', { type: 'opening', id: 0, note: 'Opening stock' }); worth += q * KES(cost) }
    }
    await post(t, boss, { memo: 'Opening balances', lines: [{ account: '1300', debit: worth }, { account: '1020', debit: KES(4_500_000) }, { account: '1500', debit: KES(12_000_000) }, { account: '3000', credit: worth + KES(16_500_000) }] })
    for (const [name, kind, sex, code, n] of [['Male ward', 'general', 'male', 'BED-GEN', 8], ['Female ward', 'general', 'female', 'BED-GEN', 8], ['Children\'s ward', 'paediatric', 'any', 'BED-PAE', 6], ['Maternity', 'maternity', 'female', 'BED-MAT', 6], ['Intensive care', 'icu', 'any', 'BED-ICU', 3], ['Private wing', 'general', 'any', 'BED-PVT', 4]] as const) {
      const w = await t.one('insert into wards (branch_id, name, kind, sex, service_id) values ($1,$2,$3,$4,$5) returning id', [branch, name, kind, sex, svc[code]])
      for (let i = 1; i <= n; i++) await t.query('insert into beds (ward_id, label) values ($1,$2)', [w.id, `Bed ${i}`])
    }
    await t.query('set constraints all immediate')
    for (const x of FIXED) await t.query(`alter table ${x} disable trigger user`)
    await t.query(`update journals set date = date - 45, created_at = created_at - interval '45 days'`); await t.query(`update stock_moves set at = at - interval '45 days'`)
  })

  // Patients
  say('Patients')
  const people: { id: number; child: boolean; sex: string; cover: number | null }[] = []
  let allergic!: (typeof people)[number] // kept free all day, to show the allergy warning
  await db.tx(async (t) => {
    for (let i = 0; i < 70; i++) {
      const sex = rnd() < 0.56 ? 'female' : 'male', child = i % 4 === 0, [county, subcounty] = pick(PLACES)
      const p = await inThePast(t, between(32, 44), 9, () => registerPatient(t, who.reception!, { first_name: pick(sex === 'female' ? FEMALE : MALE), last_name: pick(LAST), sex: sex as 'female', age: child ? pick([0.2, 0.5, 0.8, 1, 2, 3, 4]) : between(18, 82), phone: `07${between(10000000, 99999999)}`, county, subcounty, nok_name: `${pick(FEMALE)} ${pick(LAST)}`, nok_relationship: child ? 'Mother' : pick(['Wife', 'Husband', 'Sister', 'Brother', 'Son']), nok_phone: `07${between(10000000, 99999999)}` }))
      let cover: number | null = null
      if (rnd() < 0.55) cover = (await t.one('insert into patient_cover (patient_id, payer_id, member_no) values ($1,$2,$3) returning id', [p.id, rnd() < 0.7 ? sha : jubilee, `M${between(100000, 999999)}`])).id
      people.push({ id: p.id, child, sex, cover })
    }
    allergic = people.filter((p) => !p.child && p.sex === 'female')[14]!
    await t.query(`insert into patient_allergies (patient_id, substance, reaction, severity) values ($1,'Penicillin','Rash and swelling','severe'), ($2,'Ibuprofen','Stomach bleeding','moderate')`, [allergic.id, people[6]!.id])
    for (const [i, name] of [[2, 'High blood pressure (hypertension)'], [3, 'Type 2 diabetes'], [5, 'Asthma']] as const) await t.query('insert into patient_conditions (patient_id, name) values ($1,$2)', [people[i]!.id, name])
    await t.query('insert into cashier_shifts (user_id, branch_id, opening_float) values ($1,$2,$3)', [users.cashier, branch, KES(5000)])
  })

  const analytes = await db.query(`select a.*, s.code from lab_analytes a join services s on s.id = a.service_id where a.active order by a.sort`)
  const results = (code: string, icd: string) => analytes.filter((a) => a.code === code).map((a) => {
    const normal: Record<string, () => string> = { Haemoglobin: () => (11 + rnd() * 4).toFixed(1), 'White cells': () => (icd === 'J18.9' || icd === 'A01.0' ? 12 + rnd() * 6 : 5 + rnd() * 5).toFixed(1), Neutrophils: () => String(between(48, 72)), Lymphocytes: () => String(between(22, 42)), Platelets: () => String(between(icd === 'B50.9' ? 80 : 180, 340)), Haematocrit: () => String(between(36, 46)), MCV: () => String(between(80, 96)), Sodium: () => String(between(136, 144)), Potassium: () => (3.6 + rnd() * 1.3).toFixed(1), Chloride: () => String(between(98, 106)), Urea: () => (3 + rnd() * 5).toFixed(1), Creatinine: () => String(between(55, 118)), Glucose: () => (icd === 'E11.9' ? 9 + rnd() * 6 : 4.2 + rnd() * 3).toFixed(1), HbA1c: () => (7 + rnd() * 3).toFixed(1), pH: () => (5.5 + rnd() * 2).toFixed(1) }
    const value = a.kind === 'choice' && a.code !== 'LAB-URI' ? (a.abnormal_choices?.length && ['B50.9', 'A09', 'K29.7'].includes(icd) && rnd() < 0.8 ? a.abnormal_choices[0] : a.choices[0]) : a.kind === 'choice' ? (['Leucocytes', 'Nitrite'].includes(a.name) && icd === 'N39.0' ? a.abnormal_choices.at(-1) : a.choices[0]) : a.kind === 'text' ? 'None' : (normal[a.name] ?? (() => '1'))()
    return { analyte_id: a.id, value }
  })
  const linesOf = (t: Tx, rxId: number) => t.query('select id, quantity from prescription_items where prescription_id = $1', [rxId]) as Promise<any[]>
  let codes = 0
  const settle = async (t: Tx, visitId: number) => {
    const { id } = await t.one('select id from invoices where visit_id = $1', [visitId]), { balance } = await invoiceTotals(t, id)
    if (balance <= 0) return
    codes++
    const method = rnd() < 0.58 ? 'mpesa' : rnd() < 0.8 ? 'cash' : 'card'
    await takePayment(t, who.cashier!, { invoiceId: id, amount: balance, method, reference: method === 'cash' ? undefined : `DEM${String(codes).padStart(4, '0')}${pick(['QXR', 'KTW', 'ZBN'])}`, requestId: `demo-payment-${codes}` })
  }
  const note = async (t: Tx, ctx: Ctx, v: any, kind: string, sections: object) => { await t.query(`insert into notes (visit_id, patient_id, kind, sections, status, signed_at, author_id) values ($1,$2,$3,$4,'signed',now(),$5)`, [v.id, v.patient_id, kind, JSON.stringify(sections), ctx.userId]) }
  const vit = (t: Tx, visitId: number, more: object = {}) => recordVitals(t, who.nurse!, visitId, { temperature: Math.round((36.4 + rnd() * 1.4) * 10) / 10, pulse: between(66, 98), respiration: between(14, 20), systolic: between(108, 142), diastolic: between(64, 88), spo2: between(95, 99), avpu: 'alert', weight_kg: between(48, 88), ...more })
  /** One outpatient visit, taken as far as `until`. */
  const outpatient = async (t: Tx, p: (typeof people)[number], until: 'triage' | 'consultation' | 'lab' | 'review' | 'pharmacy' | 'closed') => {
    const c = pick(CASES.filter((x) => !!x[4] === p.child || rnd() < 0.3)), [complaint, icd, tests, meds] = c, doc = rnd() < 0.7 ? who.doctor! : who.doctor2!
    const v = await openVisit(t, who.reception!, { patientId: p.id, type: 'outpatient', departmentId: deps['General outpatient'], coverId: p.cover, serviceId: svc['CON-GEN'], complaint, station: 'triage' })
    if (until === 'triage') return v
    if (rnd() < 0.93) await settle(t, v.id)
    await vit(t, v.id, p.child ? { weight_kg: between(6, 18), systolic: between(88, 104), diastolic: between(52, 64), temperature: Math.round((37.2 + rnd() * 1.9) * 10) / 10 } : icd === 'I10' ? { systolic: between(148, 176), diastolic: between(92, 104) } : {})
    await t.query('update visits set triage_level = $2 where id = $1', [v.id, pick([3, 4, 4, 4, 5])]); await leaveQueue(t, v.id, 'triage'); await enqueue(t, who.nurse!, v.id, 'consultation')
    if (until === 'consultation') return v
    await t.query('update visits set provider_id = $2 where id = $1', [v.id, doc.userId]); await leaveQueue(t, v.id, 'consultation')
    await note(t, doc, v, 'consultation', { 'Presenting complaint': complaint, Examination: 'Stable. No danger signs.', Assessment: (await t.one('select name from icd_codes where code = $1', [icd])).name, Plan: tests.length ? 'Tests as ordered, then review.' : 'Medicine as prescribed. Return if not better.' })
    const placed = []
    for (const code of tests) placed.push([code, await placeOrder(t, doc, { visitId: v.id, serviceId: svc[code]! })] as const)
    if (until === 'lab') return v
    if (placed.length && rnd() < 0.97) await settle(t, v.id)
    for (const [code, o] of placed) { await settle(t, v.id); await collect(t, who.lab!, o.id); await enterResults(t, who.lab!, o.id, results(code, icd)); if (until !== 'review') await verifyResults(t, who.lab!, o.id) }
    if (until === 'review') return v
    await leaveQueue(t, v.id, 'consultation')
    await diagnose(t, doc, v, icd)
    const warned = await t.maybe('select 1 from patient_allergies where patient_id = $1', [p.id])
    const rx = warned ? null : await prescribe(t, doc, v.id, meds.map(([code, dose, frequency, days, quantity]) => ({ item_id: items[code]!, dose, route: 'Oral', frequency, days, quantity, override_reason: 'Reviewed with the patient' })))
    if (until === 'pharmacy') return v
    if (rx) { await settle(t, v.id); await dispense(t, who.pharmacy!, rx.id, shop, await linesOf(t, rx.id)) }
    // A few people leave with something still to pay.
    if (rnd() < 0.05) await addCharge(t, doc, { visitId: v.id, serviceId: svc['PRO-DRE'] })
    await closeVisit(t, doc, v.id, 'Went home')
    return v
  }

  const diagnose = async (t: Tx, ctx: Ctx, v: any, code: string) => { await t.query(`insert into diagnoses (visit_id, patient_id, icd_code, name, certainty, is_primary, recorded_by) select $1, $2, code, name, 'confirmed', true, $4 from icd_codes where code = $3`, [v.id, v.patient_id, code, ctx.userId]) }
  const REASONS: Record<string, string> = { 'Severe malaria': 'B50.9', Pneumonia: 'J18.9', 'Severe pneumonia': 'J18.9', Dehydration: 'E86', 'Infected wound': 'T14.1', Cellulitis: 'L03.9', 'Diabetic foot ulcer': 'E11.9', 'Fractured leg after a road accident': 'S82.9', 'High blood pressure with headache': 'I10', 'Acute appendicitis': 'K35.8', 'Septic shock': 'A41.9' }

  say('Six weeks of visits')
  let turn = 7
  // New faces keep arriving through the six weeks.
  const next = (daysAgo: number) => people[turn++ % Math.ceil(people.length * (0.4 + 0.6 * (42 - daysAgo) / 42))]!
  for (let d = 42; d >= 1; d--) {
    const { dow } = await db.one('select extract(dow from current_date - $1::int)::int dow', [d]), n = dow === 0 ? 2 : between(4, 8)
    for (let i = 0; i < n; i++) await db.tx(async (t) => {
      const p = next(d)
      if (await t.maybe(`select 1 from visits where patient_id = $1 and (status = 'open' or arrived_at > current_date - $2::int)`, [p.id, d])) return
      await inThePast(t, d, 8 + rnd() * 9, () => outpatient(t, p, 'closed'))
    })
  }
  await db.query(`update queue set called_at = created_at + make_interval(mins => (6 + (id * 7919) % 34)::int) where called_at is null and status = 'done'`)
  await db.query(`update visits set is_new = not exists (select 1 from visits o where o.patient_id = visits.patient_id and o.arrived_at < visits.arrived_at)`)

  say('Dental, eye, and ear, nose and throat clinics')
  /** A visit to one specialist: who comes, why, what is done, and the diagnosis. */
  const clinic = async (daysAgo: number, dep: string, ctx: Ctx, complaint: string, icd: string, p: (typeof people)[number], work: (t: Tx, rec: (key: string, data: object) => Promise<any>, v: any) => Promise<unknown>) => {
    if (await db.maybe(`select 1 from visits where patient_id = $1 and status = 'open'`, [p.id])) return
    await db.tx((t) => inThePast(t, daysAgo, 8.5 + rnd() * 5, async () => {
      const v = await openVisit(t, who.reception!, { patientId: p.id, type: 'outpatient', departmentId: deps[dep], coverId: p.cover, providerId: ctx.userId!, complaint, station: 'consultation' })
      await work(t, (key, data) => add(t, ctx, key, { patient_id: p.id, ...data }), v)
      await diagnose(t, ctx, v, icd); await settle(t, v.id); await closeVisit(t, ctx, v.id, 'Went home')
    }))
  }
  const { soon, late, ago } = await db.one(`select (current_date + 6)::date soon, (current_date - 2)::date late, (current_date - 20)::date ago`), grown = people.filter((p) => !p.child && p !== allergic), young = people.filter((p) => p.child), g = (n: number) => grown[(n * 3 + 12) % grown.length]!
  const D = who.dentist!, E = who.eye!, N = who.ent!, tones = (s: string, v: number[]) => Object.fromEntries([250, 500, 1000, 2000, 4000, 8000].map((h, k) => [`${s}_${h}`, v[k]]))
  await clinic(24, 'Dental', D, 'Toothache at night', 'K04.0', g(0), async (_t, rec) => { await rec('dental_records', { finding: 'check_up', service_id: svc['DEN-CHK'], gum_depth: 3 }); await rec('dental_records', { tooth: '36', surfaces: 'MO', finding: 'caries', service_id: svc['DEN-FIL'], tooth_state: 'filled', anaesthetic: 'Lidocaine 2%' }); await rec('dental_records', { tooth: '18', finding: 'missing' }); await rec('dental_records', { tooth: '46', finding: 'caries' }); await rec('dental_records', { tooth: '26', finding: 'pulpitis', tooth_state: 'decayed' }); await rec('dental_plans', { step: 1, tooth: '26', finding: 'pulpitis', service_id: svc['DEN-RCT'] }); await rec('dental_plans', { step: 2, tooth: '26', finding: 'pulpitis', service_id: svc['DEN-CRO'] }); await rec('dental_plans', { step: 2, tooth: '46', finding: 'caries', service_id: svc['DEN-FIL'] }) })
  await clinic(17, 'Dental', D, 'Painful wisdom tooth', 'K01.1', g(1), async (_t, rec) => { await rec('dental_records', { tooth: '48', finding: 'impacted', service_id: svc['DEN-SUR'], tooth_state: 'missing', anaesthetic: 'Lidocaine 2%', notes: 'Two stitches. Advice sheet given.' }) })
  await clinic(11, 'Dental', D, 'Wants straight teeth', 'K07.4', g(2), async (_t, rec) => { await rec('braces', { problem: 'crowding', appliance: 'metal_braces', arches: 'both', service_id: svc['DEN-BRA'], started_on: ago, months: 18, next_adjustment: soon }) })
  await clinic(9, 'Dental', D, 'Front tooth broke in a fall', 'S02.5', g(3), async (_t, rec) => { await rec('dental_records', { tooth: '11', finding: 'fracture', service_id: svc['DEN-CRO'], tooth_state: 'crown' }); await rec('dental_lab_orders', { work: 'crown', teeth: '11', shade: 'A2', lab: 'Rift Dental Workshop (sample)', due_on: late, cost: KES(9000) }) })
  await clinic(21, 'Eye clinic', E, 'Cannot see far away', 'H52.1', g(4), async (_t, rec) => { await rec('eye_exams', { reason: 'Cannot see far away', right_sight: '6/24', left_sight: '6/18', right_best: '6/6', left_best: '6/6', right_pressure: 14, left_pressure: 15, finding: 'needs_glasses', service_id: svc['EYE-EXM'] }); await rec('glasses_rx', { right_sph: -1.75, right_cyl: -0.5, right_axis: 90, left_sph: -1.5, pd: 63, used_for: 'distance' }); const o = await rec('optical_orders', { what: 'full_glasses', frame_id: items.OPT001, service_id: svc['OPT-SVL'], coating: 'Anti-glare', workshop: 'Own workshop', due_on: ago }); await _t.query(`update optical_orders set status = 'handed_over' where id = $1`, [o.id]) })
  await clinic(13, 'Eye clinic', E, 'Halos around lights', 'H40.9', g(5), async (_t, rec) => { await rec('eye_exams', { reason: 'Halos around lights', right_sight: '6/18', left_sight: '6/9', right_best: '6/12', left_best: '6/6', right_pressure: 29, left_pressure: 24, right_back: 'Cup-to-disc ratio 0.7', left_back: 'Cup-to-disc ratio 0.5', finding: 'glaucoma', plan: 'Timolol drops twice a day. Visual field test.', service_id: svc['EYE-EXM'], next_visit: soon }) })
  await clinic(5, 'Eye clinic', who.optometrist!, 'Trouble reading', 'H52.4', g(6), async (_t, rec) => { await rec('eye_exams', { reason: 'Trouble reading', right_sight: '6/6', left_sight: '6/6', finding: 'needs_glasses', service_id: svc['EYE-REF'] }); await rec('glasses_rx', { right_sph: 0.25, left_sph: 0.25, right_add: 2, left_add: 2, pd: 61, used_for: 'reading' }); const o = await rec('optical_orders', { what: 'full_glasses', frame_id: items.OPT002, service_id: svc['OPT-BIF'], workshop: 'Own workshop', due_on: late }); await _t.query(`update optical_orders set status = 'ready' where id = $1`, [o.id]) })
  await clinic(4, 'Eye clinic', E, 'Cloudy sight in the left eye', 'H26.9', g(7), async (_t, rec) => { await rec('eye_exams', { reason: 'Cloudy sight in the left eye', right_sight: '6/12', left_sight: 'counts_fingers', right_pressure: 15, left_pressure: 16, left_front: 'Dense cataract', finding: 'cataract', plan: 'Cataract operation, left eye.', service_id: svc['EYE-EXM'] }) })
  await clinic(19, 'Ear, nose and throat', N, 'Blocked ears', 'H61.2', g(8), async (_t, rec) => { await rec('ent_exams', { reason: 'Blocked ears', right_ear: 'Wax filling the canal', left_ear: 'Wax filling the canal', finding: 'ear_wax', service_id: svc['ENT-EXM'] }); await rec('ent_treatments', { site: 'both_ears', service_id: svc['ENT-WAX'], findings: 'Wax removed. Both drums normal.' }) })
  await clinic(12, 'Ear, nose and throat', who.audiologist!, 'Asks people to repeat themselves', 'H91.9', g(9), async (_t, rec) => { await rec('hearing_tests', { ...tones('right', [30, 35, 40, 50, 60, 65]), ...tones('left', [35, 40, 50, 60, 70, 75]), right_drum: 'Type A', left_drum: 'Type A', service_id: svc['ENT-PTA'], notes: 'Loss is worse for high sounds. Hearing aid advised.' }); await rec('hearing_aids', { ear: 'left', item_id: items.HEA001, serial_no: 'KL-20931', service_id: svc['ENT-FIT'], fitted_on: ago }) })
  await clinic(6, 'Ear, nose and throat', N, 'Sore throats every month', 'J35.0', young[3]!, async (_t, rec) => { await rec('ent_exams', { reason: 'Sore throats every month', throat: 'Large tonsils, nearly touching', nose: 'Breathes through the mouth', finding: 'tonsillitis', plan: 'Tonsil removal. Explained to the parent.', service_id: svc['ENT-EXM'] }) })
  await clinic(3, 'Ear, nose and throat', who.audiologist!, 'Newborn hearing check', 'Z01.1', young[1]!, async (_t, rec) => { await rec('hearing_tests', { kind: 'newborn_screening', right_screen: 'pass', left_screen: 'pass', service_id: svc['ENT-OAE'] }) })

  say('Wards, theatre and maternity')
  const free = (ward: string) => db.one(`select b.id from beds b join wards w on w.id = b.ward_id where w.name = $1 and b.status = 'free' order by b.id limit 1`, [ward]).then((r) => r.id as number)
  const adults = (sex: string) => people.filter((p) => !p.child && p.sex === sex)
  const women = adults('female'), men = adults('male'), kids = people.filter((p) => p.child)
  // Finished stays
  for (const [p, ward, reason, nights, ago] of [[men[9], 'Male ward', 'Severe malaria', 3, 20], [women[9], 'Female ward', 'Pneumonia', 4, 16], [kids[6], 'Children\'s ward', 'Dehydration', 2, 12], [men[10], 'Male ward', 'Infected wound', 5, 8], [women[10], 'Female ward', 'Cellulitis', 3, 4]] as const) {
    const bedId = await free(ward)
    await db.tx((t) => inThePast(t, ago, 11, async () => {
      const a = await admit(t, who.doctor!, { patientId: p!.id, bedId, reason, attendingId: users.doctor, coverId: p!.cover })
      await t.query('update admissions set admitted_at = admitted_at - make_interval(days => $2) where id = $1', [a.id, nights]); await t.query('update bed_days set day = day - $2::int where admission_id = $1', [a.id, nights]); await t.query('update visits set arrived_at = arrived_at - make_interval(days => $2), provider_id = $3 where id = $1', [a.visit_id, nights, users.doctor])
      const v = await t.one('select * from visits where id = $1', [a.visit_id]); await diagnose(t, who.doctor!, v, REASONS[reason]!)
      await note(t, who.doctor!, v, 'discharge', { 'Reason for admission': reason, 'Course in hospital': 'Treated on the ward and improved steadily.', 'Condition at discharge': 'Well, eating and walking.', 'Follow-up': 'Outpatient clinic in one week, or sooner if not well.' })
      await vit(t, a.visit_id); await discharge(t, who.doctor!, a.id, 'home'); await t.query(`update bed_days set day = day - $2::int where admission_id = $1`, [a.id, ago]); await settle(t, a.visit_id)
    }))
    await db.query(`update cleaning_tasks set status = 'done', finished_at = created_at + interval '1 hour', assigned_to = 'Tom Njuguna' where bed_id = $1`, [bedId]); await db.query(`update beds set status = 'free' where id = $1`, [bedId])
  }
  // People in bed now
  const inBed: any[] = []
  for (const [p, ward, reason, nights, bad, diet] of [[men[0], 'Male ward', 'Severe pneumonia', 2, true, 'Soft diet'], [men[1], 'Male ward', 'Diabetic foot ulcer', 5, false, 'Diabetic'], [men[2], 'Male ward', 'Fractured leg after a road accident', 3, false, null], [women[0], 'Female ward', 'High blood pressure with headache', 1, false, 'Low salt'], [women[2], 'Female ward', 'Acute appendicitis', 1, false, 'Nothing by mouth'], [kids[0], 'Children\'s ward', 'Severe malaria', 1, false, null], [kids[1], 'Children\'s ward', 'Pneumonia', 2, false, null], [women[3], 'Maternity', 'Labour', 1, false, null], [men[3], 'Intensive care', 'Septic shock', 2, true, 'Tube feed']] as const) {
    const bedId = await free(ward)
    await db.tx(async (t) => {
      const a = await inThePast(t, nights, 14, async () => { const x = await admit(t, who.doctor!, { patientId: p!.id, bedId, reason, attendingId: ward === 'Maternity' ? users.doctor2 : users.doctor, diet, coverId: p!.cover }); await t.query('update visits set provider_id = $2 where id = $1', [x.visit_id, users.doctor]); await vit(t, x.visit_id, p!.child ? { weight_kg: 12 } : {}); return x })
      await t.query('update bed_days set day = day - $2::int where admission_id = $1', [a.id, nights]); await accrueBedDays(t, boss, a.id)
      const v = await t.one('select * from visits where id = $1', [a.visit_id])
      if (REASONS[reason]) await diagnose(t, who.doctor!, v, REASONS[reason])
      await note(t, who.doctor!, v, 'progress', { Progress: bad ? 'Still unwell. Fever overnight and breathing fast.' : 'Improving. Ate breakfast.', Plan: bad ? 'Continue IV antibiotics. Repeat blood tests.' : 'Continue treatment.' })
      await vit(t, a.visit_id, bad ? { temperature: 38.9, pulse: 118, respiration: 25, systolic: 98, diastolic: 58, spo2: 92, on_oxygen: true } : {})
      const rx = await prescribe(t, who.doctor!, a.visit_id, [...(reason.includes('malaria') ? [{ item_id: items.MED013!, dose: '2.4 mg/kg', route: 'IV', frequency: 'Every 12 hours', days: 2, quantity: 4 }] : [{ item_id: items.MED007!, dose: '1 g', route: 'IV', frequency: 'Every 12 hours', days: 5, quantity: 10, override_reason: 'Reviewed' }]), { item_id: items.MED001!, dose: '2 tablets', route: 'Oral', frequency: 'Every 8 hours', days: 5, quantity: 30 }, { item_id: items.MED034!, dose: '500 ml', route: 'IV', frequency: 'Every 8 hours', days: 1, quantity: 3 }])
      await dispense(t, who.pharmacy!, rx.id, shop, await linesOf(t, rx.id))
      const x = await t.one('select min(id) id from prescription_items where prescription_id = $1', [rx.id]); await t.query(`insert into medication_rounds (prescription_item_id, admission_id, status, given_by, given_at) values ($1,$2,'given',$3, now() - interval '5 hours')`, [x.id, a.id, users.nurse])
      inBed.push({ ...a, p, bad })
    })
  }
  await db.tx(async (t) => {
    const room = (await add(t, boss, 'theatre_rooms', { name: 'Theatre 1' })).id, room2 = (await add(t, boss, 'theatre_rooms', { name: 'Theatre 2' })).id
    const { a, b } = await t.one(`select (current_date + interval '15 hours')::text a, (current_date + interval '1 day 9 hours')::text b`)
    await add(t, who.doctor!, 'theatre_bookings', { patient_id: women[2]!.id, service_id: svc['THE-APP'], room_id: room, starts_at: a, minutes: 90, urgency: 'urgent', side: 'right', diagnosis: 'Acute appendicitis', surgeon_id: users.doctor, anaesthesia: 'general' })
    await add(t, who.doctor!, 'theatre_bookings', { patient_id: men[2]!.id, service_id: svc['THE-ORF'], room_id: room2, starts_at: b, minutes: 120, urgency: 'elective', side: 'left', diagnosis: 'Broken lower leg', surgeon_id: users.doctor, anaesthesia: 'spinal' })
    const lmp = async (days: number) => (await t.one('select (current_date - $1::int)::date d', [days])).d
    for (const [w, days, risk] of [[women[3], 278, 'low'], [women[4], 190, 'high'], [women[5], 120, 'low'], [women[6], 245, 'low']] as const) { await add(t, who.nurse!, 'pregnancies', { patient_id: w!.id, lmp: await lmp(days), gravida: between(1, 4), para: 0, risk, risk_notes: risk === 'high' ? 'High blood pressure in last pregnancy' : undefined, hiv: 'negative', syphilis: 'negative' }); await add(t, who.nurse!, 'anc_visits', { patient_id: w!.id, systolic: between(108, 128), diastolic: between(66, 82), weight_kg: between(58, 80), fetal_heart: between(130, 150), fundal_height: Math.round(days / 7) - 1, iron_folate: true, next_visit: await lmp(-14) }) }
    const icu = inBed.find((x) => x.reason === 'Septic shock'); await add(t, who.nurse!, 'icu_observations', { patient_id: icu.patient_id, mode: 'pressure_support', fio2: 40, peep: 6, tidal_volume: 420, gcs_eye: 3, gcs_verbal: 1, gcs_motor: 5, map: 66, urine_ml: 35, infusions: 'Noradrenaline 0.1 mcg/kg/min' })
    for (const [dir, route, ml] of [['in', 'iv', 500], ['in', 'oral', 300], ['out', 'urine', 420]] as const) await add(t, who.nurse!, 'fluids', { patient_id: icu.patient_id, direction: dir, route, ml })
  })

  say('Today')
  await db.tx(async (t) => {
    const busy = new Set((await t.query(`select patient_id from visits where status = 'open'`)).map((r) => r.patient_id)), idle = people.filter((p) => !busy.has(p.id) && p !== allergic)
    let i = 0
    for (const stage of ['closed', 'closed', 'closed', 'pharmacy', 'pharmacy', 'review', 'review', 'lab', 'lab', 'lab', 'consultation', 'consultation', 'consultation', 'triage', 'triage'] as const) await outpatient(t, idle[i++]!, stage)
    // The patient with a penicillin allergy waits for the doctor, ready to show the warning.
    await outpatient(t, allergic, 'consultation')
    // Two emergencies
    const e1 = await openVisit(t, who.reception!, { patientId: idle[i++]!.id, type: 'emergency', departmentId: deps.Emergency, triageLevel: 2, arrivalMode: 'Ambulance', complaint: 'Road accident, chest and leg pain', serviceId: svc['CON-EMG'], station: 'consultation' }); await vit(t, e1.id, { pulse: 112, respiration: 22, systolic: 102, diastolic: 64 }); await placeOrder(t, who.doctor!, { visitId: e1.id, serviceId: svc['RAD-CXR']!, priority: 'stat', clinicalInfo: 'Chest injury. Any broken ribs or air leak?' }); await placeOrder(t, who.doctor!, { visitId: e1.id, serviceId: svc['RAD-LIM']!, priority: 'urgent', clinicalInfo: 'Swollen right lower leg' })
    await openVisit(t, who.reception!, { patientId: idle[i++]!.id, type: 'emergency', departmentId: deps.Emergency, triageLevel: 4, arrivalMode: 'Walked in', complaint: 'Cut hand while cooking', serviceId: svc['CON-EMG'], station: 'triage' })
    // A critical potassium result for a patient in bed
    const bad = inBed[1], o = await placeOrder(t, who.doctor!, { visitId: bad.visit_id, serviceId: svc['LAB-UE']!, priority: 'urgent' }); await collect(t, who.lab!, o.id); await enterResults(t, who.lab!, o.id, results('LAB-UE', '').map((r) => ({ ...r, value: analytes.find((a) => a.id === r.analyte_id)!.name === 'Potassium' ? '6.7' : r.value }))); await verifyResults(t, who.lab!, o.id)
    await t.query(`insert into blood_requests (request_no, visit_id, patient_id, branch_id, component, units, indication, priority, requested_by) values ('BLD-000001',$1,$2,$3,'red_cells',2,'Haemoglobin 6.2 before operation','urgent',$4)`, [inBed[4].visit_id, inBed[4].patient_id, branch, users.doctor]); await t.query(`insert into counters values ('blood request', 1)`); await t.query(`update patients set blood_group = 'A+' where id = $1`, [inBed[4].patient_id])
    for (const [no, g, comp, days, st] of [['NBS-1001', 'O+', 'red_cells', 21, 'available'], ['NBS-1002', 'O-', 'red_cells', 9, 'available'], ['NBS-1003', 'A+', 'red_cells', 18, 'available'], ['NBS-1004', 'A+', 'red_cells', 25, 'available'], ['NBS-1005', 'B+', 'red_cells', 14, 'available'], ['NBS-1006', 'AB+', 'plasma', 200, 'available'], ['NBS-1007', 'O+', 'red_cells', 30, 'untested'], ['NBS-1008', 'O+', 'platelets', 2, 'available']] as const) await t.query(`insert into blood_units (unit_no, branch_id, blood_group, component, volume_ml, source, collected_on, expires_on, status) values ($1,$2,$3,$4,$5,'Regional blood centre',current_date - 8,current_date + $6::int,$7)`, [no, branch, g, comp, comp === 'red_cells' ? 280 : 200, days, st])
    // Waiting in the special clinics
    for (const [station, dep, complaint] of [['dental', 'Dental', 'Filling came out'], ['dental', 'Dental', 'Bleeding gums'], ['eye', 'Eye clinic', 'Red, itchy eyes'], ['eye', 'Eye clinic', 'New glasses'], ['ent', 'Ear, nose and throat', 'Ringing in the right ear']] as const) await openVisit(t, who.reception!, { patientId: idle[i++]!.id, type: 'outpatient', departmentId: deps[dep], complaint, station })
    // Appointments
    for (let d = 0; d < 6; d++) for (let k = 0; k < 4; k++) { const p = idle[(i + d * 4 + k) % idle.length]!; await t.query(`insert into appointments (patient_id, provider_id, department_id, branch_id, starts_at, minutes, reason, created_by) select $1,$2,$3,$4, current_date + $5::int + make_interval(hours => $6), 30, $7, $8 where not exists (select 1 from visits where patient_id = $1 and status = 'open')`, [p.id, k % 2 ? users.doctor2 : users.doctor, k % 2 ? deps['Obstetrics and gynaecology'] : deps['General outpatient'], branch, d, 9 + k * 2, pick(['Follow-up', 'Test results', 'Blood pressure review', 'Antenatal check']), users.reception]) }
  })

  say('Stores, support, staff and accounts')
  await db.tx(async (t) => {
    const s1 = await add(t, boss, 'suppliers', { name: 'Rift Medical Supplies (sample)', contact: 'Anne', phone: '0700 222 222', terms_days: 30 }), s2 = await add(t, boss, 'suppliers', { name: 'Highland Pharma (sample)', contact: 'John', phone: '0700 333 333', terms_days: 45 })
    const order = async (no: string, supplier: number, st: string, lines: [string, number, number][]) => { const p = await t.one(`insert into purchase_orders (po_no, supplier_id, branch_id, store_id, status, created_by, approved_by, approved_at) values ($1,$2,$3,$4,$5,$6,case when $5 <> 'draft' then $7::bigint end,case when $5 <> 'draft' then now() end) returning id`, [no, supplier, branch, main, st, users.stores, users.manager]); for (const [c, q, cost] of lines) await t.query('insert into purchase_order_lines (po_id, item_id, quantity, unit_cost) values ($1,$2,$3,$4)', [p.id, items[c], q, KES(cost)]); return p.id as number }
    await inThePast(t, 10, 10, async () => { const p = await order('PO-000001', s1.id, 'approved', [['MED007', 200, 70], ['MED034', 300, 75]]); const { x } = await t.one(`select (current_date + 600)::date x`); await receiveOrder(t, who.stores!, { id: p, supplier_invoice: 'RMS-5521', lines: (await t.query('select id, quantity from purchase_order_lines where po_id = $1', [p])).map((l, k) => ({ id: l.id, quantity: l.quantity, batch_no: `R${900 + k}`, expiry: x })) }) })
    await order('PO-000002', s2.id, 'approved', [['MED013', 100, 158], ['MED033', 60, 80]]); await order('PO-000003', s1.id, 'draft', [['SUP003', 500, 31]]); await t.query(`insert into counters values ('purchase order', 3)`)
    const r = await t.one(`insert into store_requests (request_no, branch_id, from_store_id, to_store_id, requested_by) values ('SRQ-000001',$1,$2,$3,$4) returning id`, [branch, main, shop, users.pharmacy]); await t.query(`insert into store_request_lines (request_id, item_id, quantity) values ($1,$2,60), ($1,$3,200)`, [r.id, items.MED013, items.SUP003]); await t.query(`insert into counters values ('store request', 1)`)
    // Support
    await add(t, boss, 'vehicles', { plate: 'KDA 000A', model: 'Toyota Hiace', kind: 'advanced_life_support', insurance_to: '2027-06-30' }); await add(t, boss, 'vehicles', { plate: 'KCB 000B', model: 'Land Cruiser', kind: 'basic_life_support' })
    await add(t, who.support!, 'trips', { caller: 'Molo Health Centre', caller_phone: '0700 444 444', patient_name: 'Woman in labour', problem: 'Labour not progressing, needs theatre', priority: 'emergency', pickup: 'Molo Health Centre' })
    for (const [tag, name, category, every, next, state] of [['EQ-001', 'Ventilator', 'medical', 180, 12, 'working'], ['EQ-002', 'X-ray machine', 'imaging', 365, 200, 'working'], ['EQ-003', 'Blood analyser', 'laboratory', 90, 5, 'working'], ['EQ-004', 'Backup generator', 'power', 90, 40, 'working'], ['EQ-005', 'Autoclave', 'medical', 180, 70, 'working'], ['EQ-006', 'Patient monitor', 'medical', 365, 150, 'working']] as const) await add(t, who.support!, 'assets', { tag, name, category, service_every: every, next_service: (await t.one('select (current_date + $1::int)::date d', [next])).d, state })
    await add(t, who.nurse!, 'work_orders', { asset_id: (await t.one(`select id from assets where tag = 'EQ-006'`)).id, location: 'Female ward', problem: 'Screen goes blank', priority: 'urgent' })
    await add(t, who.support!, 'laundry', { source: 'Male ward', pieces: 42, kg: 18 }); await add(t, who.support!, 'laundry', { source: 'Theatre 1', kind: 'theatre', pieces: 26, kg: 12 })
    await registers.find((x) => x.key === 'meals')!.bulk!.run(t, who.support!)
    await add(t, who.support!, 'cleaning', { area: 'Outpatient corridor', assigned_to: 'Tom Njuguna' }); const dirty = await t.one(`update beds set status = 'cleaning' where id = (select b.id from beds b join wards w on w.id = b.ward_id where w.name = 'Female ward' and b.status = 'free' order by b.id desc limit 1) returning id, label`); await t.query(`insert into cleaning_tasks (branch_id, area, kind, bed_id, status) values ($1, $2, 'after_discharge', $3, 'waiting')`, [branch, `Female ward ${dirty.label}`, dirty.id])
    const { t1, t2, d5, d9 } = await t.one(`select (now() - interval '2 days')::text t1, (now() - interval '6 hours')::text t2, (current_date + 5)::date d5, (current_date + 9)::date d9`)
    await add(t, who.support!, 'mortuary', { tag: 'M-014', full_name: 'Unknown', sex: 'male', age: 'About 60', received_at: t1, brought_from: 'Nakuru to Naivasha road', brought_by: 'Police', police_ob: 'OB 12/2026', compartment: 'C3', postmortem: 'waiting' })
    await add(t, who.nurse!, 'incidents', { happened_at: t2, kind: 'near_miss', severity: 'none', place: 'Male ward', summary: 'Wrong label on an IV bag. Noticed before it was given.', action_now: 'Bag replaced and pharmacy told.' }); await add(t, who.support!, 'waste', { category: 'sharps', source: 'Laboratory', kg: 3.5, disposal: 'incinerated' }); await add(t, who.nurse!, 'feedback', { kind: 'compliment', from_name: 'A patient\'s family', message: 'Thank you to the night nurses in the children\'s ward.' })
    await add(t, who.reception!, 'visitors', { full_name: 'Paul Karanja', visiting: 'Male ward, Bed 2', purpose: 'patient', badge: 'V-12' }); await add(t, who.reception!, 'visitors', { full_name: 'Lucy Adhiambo', visiting: 'Stores', purpose: 'delivery', badge: 'V-13' })
    await add(t, who.admin!, 'notices', { title: 'Welcome to the demo', body: 'All names and figures here are made up. Try registering a patient, ordering a test and taking a payment.' })
    for (const [n, g, s] of [['Collins Ruto', 'O+', 'male'], ['Naomi Auma', 'A-', 'female'], ['Dennis Mwenda', 'B+', 'male']] as const) await add(t, who.lab!, 'donors', { full_name: n, phone: `0711${between(100000, 999999)}`, sex: s, dob: `199${between(0, 9)}-05-12`, blood_group: g, weight_kg: between(58, 90) })
    // Vaccines already given to the children
    for (const k of kids.slice(2, 12)) for (const v of await t.query(`select v.id, least(p.dob + v.due_days::int + 2, current_date)::date d from vaccines v, patients p where p.id = $1 and v.due_days is not null and p.dob + v.due_days::int < current_date - ${between(5, 60)} and v.sex = 'any'`, [k.id])) await t.query(`insert into immunizations (branch_id, patient_id, vaccine_id, given_on, batch_no, staff_id) values ($1,$2,$3,$4,'KEMSA-22',$5)`, [branch, k.id, v.id, v.d, users.nurse])
    // Staff
    const staffIds = (await t.query('select id from employees order by id')).map((r) => r.id); const { mon } = await t.one(`select date_trunc('week', current_date)::date mon`)
    await add(t, who.hr!, 'leave_requests', { employee_id: staffIds[16], kind: 'annual', starts_on: d5, ends_on: d9, reason: 'Family' })
    for (const e of [5, 15, 16, 17, 18, 21]) for (let d = 0; d < 7; d++) await t.query(`insert into rota (branch_id, employee_id, date, shift) values ($1,$2,$3::date + $4::int,$5)`, [branch, staffIds[e], mon, d, ['morning', 'morning', 'afternoon', 'afternoon', 'night', 'off', 'off'][(d + e) % 7]])
    for (const e of [0, 2, 3, 5, 6, 8, 9]) await t.query(`insert into attendance (branch_id, employee_id, date, time_in) values ($1,$2,current_date, current_date + interval '7 hours' + make_interval(mins => $3))`, [branch, staffIds[e], between(20, 70)])
    // Money out
    const cost = async (days: number, account: string, amount: number, payee: string) => inThePast(t, days, 12, async () => { const x = await t.one(`insert into expenses (voucher_no, date, account, amount, method, payee, branch_id, created_by) values ($1, current_date - $2::int, $3, $4, 'bank', $5, $6, $7) returning id, voucher_no`, [`EXP-${String(100 - days).padStart(6, '0')}`, days, account, KES(amount), payee, branch, users.accounts]); await post(t, who.accounts!, { memo: `${x.voucher_no} ${payee}`, source: ['expense', x.id], lines: [{ account, debit: KES(amount) }, { account: '1020', credit: KES(amount) }] }) })
    await cost(38, '5200', 84500, 'Electricity'); await cost(30, '5230', 32000, 'Ambulance fuel'); await cost(21, '5240', 46800, 'Kitchen supplies'); await cost(9, '5200', 78200, 'Electricity'); await cost(6, '5220', 18500, 'Generator service'); await cost(3, '5260', 12400, 'Internet'); await t.query(`insert into counters values ('expense', 100)`)
    const { last, year } = await t.one(`select (date_trunc('month', current_date) - interval '1 month')::date last, extract(year from current_date)::int as year`)
    await inThePast(t, 25, 9, () => post(t, who.accounts!, { memo: 'Income from before this system was installed', lines: [{ account: '1020', debit: KES(3_900_000) }, ...([['4000', 650000], ['4010', 700000], ['4020', 400000], ['4030', 950000], ['4040', 800000], ['4050', 400000]] as const).map(([account, n]) => ({ account, credit: KES(n) }))] }))
    const run = await draftPayroll(t, who.hr!, last); await approvePayroll(t, who.manager!, run.id)
    for (const [a, n] of [['4000', 1800000], ['4010', 1500000], ['4020', 900000], ['4030', 2200000], ['4040', 3000000], ['5000', 1600000], ['5100', 24000000], ['5200', 960000]] as const) await t.query('insert into budgets (account, year, amount) values ($1,$2,$3)', [a, year, KES(n)])
    await t.query(`update claims set status = 'submitted', submitted_at = created_at + interval '1 day', preauth_no = 'PA-' || id, reference = 'BATCH-1' where created_at < now() - interval '12 days'`)
  })
  console.log(`Demo hospital ready. Every account uses the password "${DEMO_PASSWORD}".`)
}
