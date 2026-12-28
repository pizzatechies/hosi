import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { payslip } from '../server/modules/people.ts'
import { DEFAULTS } from '../server/core/context.ts'
import { registers } from '../server/registers/index.ts'
import { balance, ok, patient, refused, world, type World } from './helpers.ts'

let w: World, hr: any, boss: any, admin: any, accounts: any
before(async () => { w = await world(); [hr, boss, admin, accounts] = await Promise.all(['HR officer', 'Manager', 'Administrator', 'Accountant'].map((r) => w.as(r))) })
after(() => w.close())

test('payslips match figures worked out by hand from the 2026 KRA and NSSF tables', () => {
  const net = (s: any) => s.gross - s.nssf - s.shif - s.housing_levy - s.paye, r = DEFAULTS.payroll
  const a = payslip(50_000_00, r); assert.deepEqual([a.nssf, a.shif, a.housing_levy, a.taxable, a.paye, net(a)], [3_000_00, 1_375_00, 750_00, 44_875_00, 5_845_85, 39_029_15])
  const b = payslip(200_000_00, r); assert.deepEqual([b.nssf, b.shif, b.housing_levy, b.taxable, b.paye, net(b)], [6_480_00, 5_500_00, 3_000_00, 185_020_00, 47_889_35, 137_130_65])
  const c = payslip(8_000_00, r); assert.deepEqual([c.nssf, c.shif, c.paye], [480_00, 300_00, 0], 'low pay: the SHIF minimum applies and no PAYE')
  assert.equal(payslip(0, r).shif, 0)
  // Every band: 24,000 at 10%, 8,333 at 25%, 467,667 at 30%, 300,000 at 32.5%, and the last 151,020 at 35%
  const d = payslip(1_000_000_00, r); assert.equal(d.taxable, 1_000_000_00 - 6_480_00 - 27_500_00 - 15_000_00); assert.equal(d.paye, 2_400_00 + 2_083_25 + 140_300_10 + 97_500_00 + 52_857_00 - 2_400_00)
})

test('payroll: prepared, approved by someone else, posted and paid', async () => {
  const person = (full_name: string, more = {}) => hr('POST', '/r/employees', { full_name, job_title: 'Nurse', branch_id: w.branch, hired_on: '2024-01-15', basic_pay: 40_000_00, house_allowance: 10_000_00, ...more }).then(ok)
  const a = await person('Asha One'); assert.match(a.staff_no, /^ST-/); await person('Half Month', { hired_on: '2026-04-16' }); await person('Already Left', { left_on: '2026-03-31' }); await person('Not Yet', { hired_on: '2026-05-01' })
  ok(await hr('POST', '/r/staff_deductions', { employee_id: a.id, label: 'SACCO', amount: 5_000_00, first_month: '2026-04-01', last_month: '2026-04-30' }))
  ok(await hr('POST', '/payroll', { month: '2026-04-10' })); const run = ok(await hr('POST', '/payroll', { month: '2026-04-01' })), full = ok(await hr('GET', `/payroll/${run.id}`))
  assert.deepEqual(full.slips.map((s: any) => [s.full_name, s.gross]), [['Asha One', 50_000_00], ['Half Month', 25_000_00]]); assert.equal(full.slips[0].net, 39_029_15 - 5_000_00)
  refused(await hr('POST', `/payroll/${run.id}/approve`), 403); refused(await boss('POST', `/payroll/${run.id}/pay`, {}), 409, /Approve/); ok(await boss('POST', `/payroll/${run.id}/approve`)); refused(await hr('POST', '/payroll', { month: '2026-04-01' }), 409)
  const t = full.totals; assert.equal(await balance(w, '5100'), t.gross); assert.equal(await balance(w, '2110'), -2 * t.nssf); assert.equal(await balance(w, '2130'), -2 * t.housing_levy); assert.equal(await balance(w, '2140'), -t.net)
  ok(await boss('POST', `/payroll/${run.id}/pay`, {})); assert.equal(await balance(w, '2140'), 0); assert.equal(await balance(w, '1020'), -t.net)
  ok(await hr('POST', '/r/staff_deductions', { employee_id: a.id, label: 'Loan', amount: 90_000_00, first_month: '2026-05-01' })); const may = ok(await hr('POST', '/payroll', { month: '2026-05-01' })); refused(await boss('POST', `/payroll/${may.id}/approve`), 409, /Asha One/)
})

test('leave and rota work together', async () => {
  const e = (await w.db.one(`select id from employees where full_name = 'Asha One'`)).id, l = ok(await hr('POST', '/r/leave_requests', { employee_id: e, kind: 'annual', starts_on: '2026-08-03', ends_on: '2026-08-07' })); assert.equal(l.days, 5)
  refused(await hr('POST', '/r/leave_requests', { employee_id: e, kind: 'sick', starts_on: '2026-08-07', ends_on: '2026-08-08' }), 409, /already has leave/); refused(await hr('POST', '/r/leave_requests', { employee_id: e, kind: 'sick', starts_on: '2026-09-07', ends_on: '2026-09-01' }), 400)
  ok(await hr('POST', `/r/leave_requests/${l.id}/approve`)); refused(await hr('PUT', '/rota', { employee_id: e, date: '2026-08-05', shift: 'night' }), 409, /on leave/); ok(await hr('PUT', '/rota', { employee_id: e, date: '2026-08-10', shift: 'night' })); ok(await hr('PUT', '/rota', { employee_id: e, date: '2026-08-10', shift: 'morning' }))
  const g = ok(await hr('GET', '/rota?from=2026-08-10')); assert.equal(g.people.find((p: any) => p.id === e).shifts['2026-08-10'], 'morning')
})

test('people clock themselves in and out', async () => {
  const nurse = await w.as('Nurse'); refused(await nurse('POST', '/clock', {}), 409, /not linked/); ok(await admin('POST', '/r/employees', { full_name: 'Clock Er', job_title: 'Nurse', branch_id: w.branch, hired_on: '2024-01-01', basic_pay: 0, user_id: nurse.id }))
  assert.equal(ok(await nurse('POST', '/clock', {})).time_out, null); assert.ok(ok(await nurse('POST', '/clock', {})).time_out)
})

test('importing a list is all or nothing, and says which row is wrong', async () => {
  const rows = [{ code: 'M1', name: 'Paracetamol', strength: '500 mg', price: 200 }, { code: 'M1', name: 'Duplicate', price: 100 }]
  refused(await admin('POST', '/r/items/import', { rows }), 400, /Row 2.*already exists/); assert.equal((await w.db.one('select count(*) n from items')).n, 0)
  assert.equal(ok(await admin('POST', '/r/items/import', { rows: [rows[0], { ...rows[1], code: 'M2' }] })).added, 2)
})

test('settings: tax bands must make sense, and prices change what new charges cost', async () => {
  refused(await admin('PUT', '/settings/payroll', { value: { ...DEFAULTS.payroll, paye_bands: [{ up_to: 100, percent: 10 }, { up_to: 50, percent: 20 }, { up_to: null, percent: 30 }] } }), 400, /must rise/)
  ok(await admin('PUT', '/settings/payroll', { value: { ...DEFAULTS.payroll, nssf_lower: 10_000_00 } })); refused(await boss('PUT', '/settings/money', { value: {} }), 403)
  const s = ok(await admin('GET', '/r/services?q=LAB-FBC')).rows[0]; ok(await admin('PATCH', `/r/services/${s.id}`, { price: 75000 })); assert.equal(ok(await admin('GET', `/r/services/${s.id}`)).price, 75000)
  assert.deepEqual((await w.db.one(`select detail from audit_log where entity = 'service' and action = 'changed'`)).detail, { price: [0, 75000] })
})

test('every department list and every report opens', async () => {
  for (const r of registers) { const x = await admin('GET', `/r/${r.key}?q=a&from=2026-01-01&to=2026-12-31`); assert.equal(x.status, 200, `${r.key}: ${JSON.stringify(x.body)}`) }
  const p = await patient(w)
  for (const url of ['/home', '/meta', '/reports/overview?from=2026-01-01&to=2026-01-31', '/reports/debtors', '/reports/moh717?month=2026-04', '/reports/moh705?month=2026-04&group=over5', '/vaccination/due', `/vaccination/due?patient_id=${p.id}`, `/patients/${p.id}/records`, '/controlled-register', '/reorder', '/supplier-balances', '/stock?show=low', '/claims', '/shifts', '/journals', '/expenses', '/budgets?year=2026', '/audit?q=added', '/settings', '/beds', '/admissions', '/blood/units', '/blood/requests', '/queue/counts', '/visits?on=2026-01-01', '/invoices?show=all'])
    { const x = await admin('GET', url); assert.equal(x.status, 200, `${url}: ${JSON.stringify(x.body)}`) }
  for (const name of ['patients', 'staff', 'providers', 'beds', 'services', 'items', 'employees_named', 'deliveries_named', ...registers.map((r) => r.key)]) { const x = await admin('GET', `/lookup/${name}?q=a`); assert.equal(x.status, 200, `${name}: ${JSON.stringify(x.body)}`) }
  assert.ok(ok(await admin('GET', '/lookup/services?f_category=dental')).every((s: any) => s.hint.startsWith('DEN')))
  refused(await (await w.as('Storekeeper'))('GET', '/lookup/patients?q=a'), 403)
  void accounts
})
