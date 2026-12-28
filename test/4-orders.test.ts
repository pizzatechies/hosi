import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { flag, pickRange } from '../server/modules/orders.ts'
import { compatible, GROUPS } from '../server/modules/blood.ts'
import { balance, item, ok, patient, refused, serviceId, store, visit, world, type World } from './helpers.ts'

let w: World, doctor: any, tech: any, pharm: any, cashier: any, keeper: any, imaging: any, shop: number
before(async () => {
  w = await world()
  ;[doctor, tech, pharm, cashier, keeper, imaging] = await Promise.all(['Doctor', 'Laboratory technologist', 'Pharmacist', 'Cashier', 'Storekeeper', 'Radiographer'].map((r) => w.as(r)))
  shop = await store(w); await serviceId(w, 'LAB-FBC', 60000); await serviceId(w, 'RAD-CXR', 120000)
  ok(await cashier('POST', '/shift/open', {}))
})
after(() => w.close())
const settle = async (visitId: number) => {
  const { id } = await w.db.one('select id from invoices where visit_id = $1', [visitId]), { balance: b } = ok(await cashier('GET', `/invoices/${id}`))
  if (b > 0) ok(await cashier('POST', `/invoices/${id}/payments`, { amount: b, method: 'cash', request_id: randomUUID() }))
  return id as number
}
const stock = (item_id: number, quantity: number, more = {}) => pharm('POST', '/stock/opening', { item_id, store_id: shop, batch_no: 'B1', expiry: '2099-01-01', quantity, unit_cost: 300, ...more }).then(ok)
const rx = (visitId: number, item_id: number, quantity = 10, more = {}) => doctor('POST', `/visits/${visitId}/prescriptions`, { lines: [{ item_id, dose: '1 tablet', route: 'Oral', frequency: 'Twice a day', days: 5, quantity, ...more }] })
const stockAgrees = async () => assert.equal(await balance(w, '1300'), (await w.db.one('select coalesce(sum(round(quantity * unit_cost)),0)::bigint v from batches')).v, 'stock value equals the ledger')

test('a lab order charges the bill, waits for payment, and stays hidden until released', async () => {
  const { visit: v, patient: p } = await visit(w), fbc = await serviceId(w, 'LAB-FBC')
  const [o] = ok(await doctor('POST', `/visits/${v.id}/orders`, { service_ids: [fbc] }))
  refused(await doctor('POST', `/visits/${v.id}/orders`, { service_ids: [fbc] }), 409, /already waiting/)
  assert.equal(ok(await tech('GET', '/laboratory/worklist')).rows[0].owes, 60000)
  refused(await tech('POST', `/orders/${o.id}/collect`), 402, /600\.00/)
  await settle(v.id)
  const c = ok(await tech('POST', `/orders/${o.id}/collect`)); assert.match(c.specimen_no, /^S-/)
  refused(await doctor('POST', `/orders/${o.id}/cancel`, { reason: 'x' }), 409)
  const { analytes } = ok(await tech('GET', `/orders/${o.id}`)), at = (n: string) => analytes.find((a: any) => a.name === n).id
  refused(await tech('POST', `/orders/${o.id}/results`, { values: [{ analyte_id: at('Haemoglobin'), value: 'abc' }] }), 400, /must be a number/)
  assert.equal(ok(await tech('POST', `/orders/${o.id}/results`, { values: [{ analyte_id: at('Haemoglobin'), value: '6.1' }] })).status, 'in_progress')
  assert.equal(ok(await tech('POST', `/orders/${o.id}/results`, { values: [['White cells', '12'], ['Neutrophils', '60'], ['Lymphocytes', '30'], ['Platelets', '200'], ['Haematocrit', '40'], ['MCV', '85']].map(([n, value]) => ({ analyte_id: at(n!), value })) })).status, 'resulted')
  assert.equal(ok(await doctor('GET', `/visits/${v.id}`)).orders[0].results, null)
  const early = ok(await doctor('GET', `/orders/${o.id}`)); assert.equal(early.released, false); assert.deepEqual(early.analytes, []); assert.equal(early.critical, false)
  assert.ok(ok(await doctor('GET', '/laboratory/worklist?show=review')).rows.every((r: any) => r.critical === null), 'the worklist does not leak it either')
  ok(await tech('POST', `/orders/${o.id}/verify`))
  const seen = ok(await doctor('GET', `/visits/${v.id}`)).orders[0].results
  assert.equal(seen.find((r: any) => r.name === 'Haemoglobin').flag, 'critical_low'); assert.equal(seen.find((r: any) => r.name === 'White cells').flag, 'high')
  assert.ok(ok(await doctor('GET', '/queue?station=consultation')).some((q: any) => q.visit_id === v.id), 'the patient goes back to the doctor')
  assert.equal(ok(await doctor('GET', '/home')).critical[0].patient_id, p.id)
  refused(await tech('POST', `/orders/${o.id}/results`, { values: [{ analyte_id: at('MCV'), value: '90' }] }), 409)
  ok(await tech('POST', `/orders/${o.id}/correct`, { reason: 'Wrong sample' }))
  const log = await w.db.one(`select detail from audit_log where action = 'reopened results for correction'`); assert.equal(log.detail.before.length, 7)
})

test('cancelling an order that has not started takes the charge off', async () => {
  const { visit: v } = await visit(w)
  const [o] = ok(await doctor('POST', `/visits/${v.id}/orders`, { service_ids: [await serviceId(w, 'LAB-FBC')] }))
  ok(await doctor('POST', `/orders/${o.id}/cancel`, { reason: 'Not needed' }))
  assert.equal(ok(await doctor('GET', `/visits/${v.id}`)).bill.total, 0)
  assert.equal(ok(await tech('GET', '/queue?station=laboratory')).filter((q: any) => q.visit_id === v.id).length, 0)
})

test('an emergency patient does not wait for payment', async () => {
  const { visit: v } = await visit(w, { type: 'emergency' })
  const [o] = ok(await doctor('POST', `/visits/${v.id}/orders`, { service_ids: [await serviceId(w, 'LAB-FBC')], priority: 'stat' }))
  ok(await tech('POST', `/orders/${o.id}/collect`))
  ok(await tech('POST', `/orders/${o.id}/reject`, { reason: 'Clotted' })); ok(await tech('POST', `/orders/${o.id}/collect`))
})

test('reference ranges follow sex and age', async () => {
  const ranges = await w.db.query(`select r.* from lab_ranges r join lab_analytes a on a.id = r.analyte_id join services s on s.id = a.service_id where a.name = 'Haemoglobin' and s.code = 'LAB-FBC'`) as any[]
  const hb = (n: number, sex: string, years: number) => flag(n, pickRange(ranges, sex, Math.round(years * 365.25)))
  assert.equal(hb(12.5, 'female', 30), null); assert.equal(hb(12.5, 'male', 30), 'low'); assert.equal(hb(11.2, 'male', 3), null); assert.equal(hb(12.5, 'male', 0.02), 'low'); assert.equal(hb(6.9, 'male', 40), 'critical_low'); assert.equal(hb(18, 'female', 40), 'high')
  assert.equal(flag(5, undefined), null)
})

test('imaging: taken, reported, corrected with the old report kept in the log', async () => {
  const { visit: v } = await visit(w, { type: 'emergency' })
  const [o] = ok(await doctor('POST', `/visits/${v.id}/orders`, { service_ids: [await serviceId(w, 'RAD-CXR')] }))
  refused(await imaging('POST', `/orders/${o.id}/report`, { findings: 'x', impression: 'y' }), 409)
  ok(await imaging('POST', `/orders/${o.id}/perform`))
  ok(await imaging('POST', `/orders/${o.id}/report`, { findings: 'Clear lungs', impression: 'Normal' }))
  ok(await imaging('POST', `/orders/${o.id}/report`, { findings: 'Right lower zone shadow', impression: 'Pneumonia' }))
  assert.equal(ok(await doctor('GET', `/visits/${v.id}`)).orders[0].impression, 'Pneumonia')
  assert.equal((await w.db.one(`select detail from audit_log where action = 'corrected report'`)).detail.before.impression, 'Normal')
})

test('allergies stop a prescription until the doctor gives a reason', async () => {
  const p = await patient(w), { visit: v } = await visit(w, {}, p)
  const amox = await item(w, 'Amoxicillin', { drug_class: 'Penicillins' }), flu = await item(w, 'Flucloxacillin', { drug_class: 'Penicillins' }), cef = await item(w, 'Ceftriaxone', { drug_class: 'Cephalosporins' }), para = await item(w, 'Paracetamol', { drug_class: 'Analgesics' }), sep = await item(w, 'Co-trimoxazole', { generic_name: 'Sulfamethoxazole + trimethoprim', drug_class: 'Sulfonamides' })
  ok(await doctor('POST', `/patients/${p.id}/allergies`, { substance: 'penicillin', reaction: 'Rash', severity: 'severe' })); ok(await doctor('POST', `/patients/${p.id}/allergies`, { substance: 'Sulpha drugs' }))
  const r = await rx(v.id, amox); refused(r, 409, /Allergic to penicillin/); assert.equal(r.body.line, 0)
  refused(await rx(v.id, sep), 409, /Sulpha/)
  const checks = ok(await doctor('POST', `/visits/${v.id}/prescriptions/check`, { item_ids: [cef, para] }))
  assert.equal(checks[cef][0].level, 'notice'); assert.deepEqual(checks[para], [])
  ok(await rx(v.id, para)); ok(await rx(v.id, amox, 10, { override_reason: 'Tolerated before, discussed with patient' }))
  assert.equal((await w.db.one(`select count(*) n from audit_log where action = 'overrode warning' and patient_id = $1`, [p.id])).n, 1)
  // Allergy recorded as one medicine still covers its class.
  const q = await patient(w), qv = (await visit(w, {}, q)).visit
  ok(await doctor('POST', `/patients/${q.id}/allergies`, { substance: 'Amoxicillin' })); refused(await rx(qv.id, flu), 409, /Allergic to Amoxicillin/)
})

test('dangerous pairs are caught, also inside one prescription', async () => {
  const war = await item(w, 'Warfarin'), asp = await item(w, 'Aspirin'), { visit: v } = await visit(w)
  const line = (item_id: number, more = {}) => ({ item_id, dose: '1', route: 'Oral', frequency: 'Daily', days: 5, quantity: 5, ...more })
  refused(await doctor('POST', `/visits/${v.id}/prescriptions`, { lines: [line(war), line(asp)] }), 409, /bleeding/)
  ok(await rx(v.id, war)); refused(await rx(v.id, asp), 409, /bleeding/)
  refused(await doctor('POST', `/visits/${v.id}/prescriptions`, { lines: [line(war), line(war)] }), 400, /twice/)
})

test('dispensing uses the earliest expiry, skips expired stock, and matches bill and ledger', async () => {
  const med = await item(w, 'Metformin', { price: 500 }), { visit: v } = await visit(w)
  await stock(med, 6, { batch_no: 'LATE', expiry: '2099-12-31' }); await stock(med, 5, { batch_no: 'SOON', expiry: '2098-01-01' }); await stock(med, 50, { batch_no: 'OLD', expiry: '2020-01-01' })
  const r = ok(await rx(v.id, med, 12)), items = ok(await pharm('GET', `/prescriptions/${r.id}`)).items
  const give = (quantity: number) => pharm('POST', `/prescriptions/${r.id}/dispense`, { store_id: shop, lines: [{ id: items[0].id, quantity }] })
  refused(await give(1), 402); await settle(v.id)
  refused(await give(12), 409, /Only 11.*expired/); refused(await give(13), 400, /Only 12/)
  ok(await give(7)); await stockAgrees()
  const left = await w.db.query('select batch_no, quantity from batches where item_id = $1 order by batch_no', [med])
  assert.deepEqual(left.map((b) => [b.batch_no, b.quantity]), [['LATE', 4], ['OLD', 50], ['SOON', 0]])
  assert.equal(await balance(w, '5000'), 7 * 300)
  ok(await pharm('POST', `/prescription-items/${items[0].id}/return`, { quantity: 2, reason: 'Side effects' })); await stockAgrees()
  ok(await pharm('POST', `/prescription-items/${items[0].id}/stop`, { reason: 'Out of stock' }))
  const bill = ok(await doctor('GET', `/visits/${v.id}`)).bill
  assert.equal(bill.total, 5 * 500, 'the patient pays for the five they kept'); assert.equal(bill.balance, 5 * 500 - 12 * 500)
  assert.equal(ok(await pharm('GET', `/prescriptions/${r.id}`)).status, 'dispensed')
})

test('two people dispensing the last stock: one succeeds, one is told', async () => {
  const med = await item(w, 'Insulin'), two = await w.as('Pharmacist'); await stock(med, 10)
  const make = async () => { const { visit: v } = await visit(w, { type: 'emergency' }); const r = ok(await rx(v.id, med, 10)); return [r.id, ok(await pharm('GET', `/prescriptions/${r.id}`)).items[0].id] as const }
  const [a, b] = [await make(), await make()]
  const r = await Promise.all([[pharm, a], [two, b]].map(([who, [id, line]]: any) => who('POST', `/prescriptions/${id}/dispense`, { store_id: shop, lines: [{ id: line, quantity: 10 }] })))
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]); assert.match(r.find((x) => x.status === 409)!.body.error, /Only 0/)
  assert.equal((await w.db.one('select sum(quantity) q from batches where item_id = $1', [med])).q, 0); await stockAgrees()
})

test('buying: approve, receive in parts, refuse expired goods, pay the supplier', async () => {
  const med = await item(w, 'Cefuroxime'), main = (await w.db.one(`select id from stores where kind = 'main'`)).id
  const sup = ok(await keeper('POST', '/r/suppliers', { name: 'MEDS Ltd', phone: '0700' })).id
  const po = ok(await keeper('POST', '/purchase-orders', { supplier_id: sup, store_id: main, lines: [{ item_id: med, quantity: 100, unit_cost: 2000 }] })), line = ok(await keeper('GET', `/purchase-orders/${po.id}`)).lines[0].id
  const get = (quantity: number, more = {}) => keeper('POST', `/purchase-orders/${po.id}/receive`, { supplier_invoice: 'INV9', lines: [{ id: line, quantity, batch_no: 'C1', expiry: '2099-01-01', ...more }] })
  refused(await get(10), 409, /not been approved/); refused(await keeper('POST', `/purchase-orders/${po.id}/approve`), 403)
  const boss = await w.as('Manager'); ok(await boss('POST', `/purchase-orders/${po.id}/approve`))
  refused(await get(10, { expiry: '2020-01-01' }), 400, /already expired/); refused(await get(10, { expiry: undefined }), 400, /expiry/); refused(await get(101), 400, /Only 100/)
  ok(await get(60)); assert.equal(ok(await keeper('GET', `/purchase-orders/${po.id}`)).status, 'part_received'); ok(await get(40, { unit_cost: 2100 }))
  assert.equal(ok(await keeper('GET', `/purchase-orders/${po.id}`)).status, 'received')
  assert.equal(await balance(w, '2000'), -(60 * 2000 + 40 * 2100)); await stockAgrees()
  refused(await boss('POST', `/suppliers/${sup}/pay`, { amount: 204001, method: 'bank' }), 400, /more than/); ok(await boss('POST', `/suppliers/${sup}/pay`, { amount: 204000, method: 'bank', reference: 'EFT1' })); assert.equal(await balance(w, '2000'), 0)
  // Move some to the pharmacy
  const req = ok(await pharm('POST', '/store-requests', { from_store_id: main, to_store_id: shop, lines: [{ item_id: med, quantity: 70 }] })), rl = ok(await keeper('GET', '/store-requests')).rows[0].lines[0]
  assert.equal(rl.available, 100); ok(await keeper('POST', `/store-requests/${req.id}/issue`, { lines: [{ id: rl.id, quantity: 70 }] }))
  assert.equal((await w.db.one('select sum(quantity) q from batches where item_id = $1 and store_id = $2', [med, shop])).q, 70); await stockAgrees()
  const b = (await w.db.one('select id from batches where item_id = $1 and store_id = $2 order by id limit 1', [med, shop])).id
  ok(await pharm('POST', `/batches/${b}/count`, { counted: 58, reason: 'Two broken' })); ok(await pharm('POST', `/batches/${b}/write-off`, { quantity: 8, reason: 'Water damage' })); await stockAgrees()
  assert.equal(await balance(w, '5010'), 10 * 2000)
})

test('blood groups: the full red cell table, and plasma in reverse', () => {
  const give: Record<string, string[]> = { 'O-': [...GROUPS], 'O+': ['O+', 'A+', 'B+', 'AB+'], 'A-': ['A-', 'A+', 'AB-', 'AB+'], 'A+': ['A+', 'AB+'], 'B-': ['B-', 'B+', 'AB-', 'AB+'], 'B+': ['B+', 'AB+'], 'AB-': ['AB-', 'AB+'], 'AB+': ['AB+'] }
  for (const u of GROUPS) for (const p of GROUPS) assert.equal(compatible('red_cells', u, p), give[u]!.includes(p), `${u} to ${p}`)
  assert.equal(compatible('plasma', 'AB+', 'O-'), true); assert.equal(compatible('plasma', 'O+', 'A+'), false); assert.equal(compatible('whole_blood', 'O-', 'A+'), false); assert.equal(compatible('whole_blood', 'A-', 'A+'), true)
})

test('blood is screened, matched and never issued twice', async () => {
  const p = await patient(w, { blood_group: 'B+' }), { visit: v } = await visit(w, { type: 'emergency' }, p)
  const unit = async (unit_no: string, blood_group: string, expires_on = '2099-01-01') => ok(await tech('POST', '/blood/units', { unit_no, blood_group, component: 'red_cells', collected_on: '2020-01-01', expires_on })).id
  const good = await unit('U1', 'O-'), wrong = await unit('U2', 'A+'), old = await unit('U3', 'B+', '2020-02-01'), hiv = await unit('U4', 'B+'), clean = { hiv: 'negative', hepatitis_b: 'negative', hepatitis_c: 'negative', syphilis: 'negative' }
  const req = ok(await doctor('POST', `/visits/${v.id}/blood`, { component: 'red_cells', units: 1, indication: 'Hb 4' }))
  const issue = (u: number, more = {}) => tech('POST', `/blood/requests/${req.id}/issue`, { unit_ids: [u], recipient_group: 'B+', crossmatched: true, ...more })
  refused(await issue(good), 409, /untested/)
  for (const u of [good, wrong, old]) ok(await tech('POST', `/blood/units/${u}/screen`, clean)); assert.equal(ok(await tech('POST', `/blood/units/${hiv}/screen`, { ...clean, hiv: 'positive' })).status, 'discarded')
  refused(await issue(wrong), 409, /not compatible/); refused(await issue(old), 409, /expired/); refused(await issue(hiv), 409, /discarded/); refused(await issue(good, { crossmatched: false }), 400, /crossmatch/); refused(await issue(good, { recipient_group: 'A+' }), 409, /record says B\+/)
  assert.deepEqual(ok(await tech('GET', `/blood/requests/${req.id}/matches?group=${encodeURIComponent('B+')}`)).map((u: any) => u.unit_no), ['U1'])
  ok(await issue(good)); refused(await issue(good), 409)
})

test('an emergency can have O negative red cells before the crossmatch, and nothing else', async () => {
  const p = await patient(w), { visit: v } = await visit(w, { type: 'emergency' }, p), clean = { hiv: 'negative', hepatitis_b: 'negative', hepatitis_c: 'negative', syphilis: 'negative' }
  const unit = async (unit_no: string, blood_group: string) => { const u = ok(await tech('POST', '/blood/units', { unit_no, blood_group, component: 'red_cells', collected_on: '2020-01-01', expires_on: '2099-01-01' })); ok(await tech('POST', `/blood/units/${u.id}/screen`, clean)); return u.id }
  const neg = await unit('E1', 'O-'), same = await unit('E2', 'A+'), ask = async (priority: string) => ok(await doctor('POST', `/visits/${v.id}/blood`, { component: 'red_cells', units: 1, indication: 'Bleeding', priority })).id
  const issue = (r: number, u: number) => tech('POST', `/blood/requests/${r}/issue`, { unit_ids: [u], recipient_group: 'A+', crossmatched: false }), now = await ask('emergency')
  refused(await issue(await ask('urgent'), neg), 400, /crossmatch/); refused(await issue(now, same), 409, /only O- red cells/); ok(await issue(now, neg))
})
test('a medicine typed by name is checked like one from the list', async () => {
  const doctor = await w.as('Doctor'), { patient: p, visit: v } = await visit(w)
  ok(await doctor('POST', `/patients/${p.id}/allergies`, { substance: 'penicillin' }))
  const typed = (medicine: string, more: object = {}) => doctor('POST', `/visits/${v.id}/prescriptions`, { lines: [{ medicine, dose: '1', route: 'Oral', frequency: 'Once a day', quantity: 5, ...more }] })
  refused(await typed('Amoxicillin'), 409, /Allergic to penicillin/)
  refused(await typed('amoxicillin 250 mg syrup'), 409, /Allergic to penicillin/)
  const seen = ok(await doctor('POST', `/visits/${v.id}/prescriptions/check`, { item_ids: [], names: ['Amoxicillin', 'Zzyrtol', 'Paracetamol'] }))
  assert.equal(seen.Amoxicillin[0].level, 'serious'); assert.equal(seen.Zzyrtol[0].level, 'notice'); assert.match(seen.Zzyrtol[0].text, /not on the hospital's list/); assert.equal(seen.Paracetamol.length, 0)
  ok(await typed('Amoxicillin', { override_reason: 'Tolerated last year' })); ok(await typed('Zzyrtol'))
})
