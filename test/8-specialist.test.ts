import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { hearingGrade } from '../server/registers/definitions/special.ts'
import { item, serviceId, visit, world, type World } from './helpers.ts'

let w: World, dentist: any, eye: any, ent: any, nurse: any
const ok = (r: any) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body }
const refused = (r: any, status: number, say?: RegExp) => { assert.equal(r.status, status, JSON.stringify(r.body)); if (say) assert.match(JSON.stringify(r.body), say) }
const bill = async (visitId: number) => (await w.db.one('select coalesce(sum(amount),0)::int n from charges c join invoices i on i.id = c.invoice_id where i.visit_id = $1 and c.voided_at is null', [visitId])).n
const stocked = async (name: string, kind: string, price: number, qty: number) => {
  const id = await item(w, name, { kind, price })
  await w.db.query(`insert into batches (item_id, store_id, batch_no, quantity, unit_cost) values ($1, (select min(id) from stores where kind = 'pharmacy'), 'A', $2, 400)`, [id, qty]); return id
}
const left = async (id: number) => (await w.db.one('select sum(quantity) n from batches where item_id = $1', [id])).n
before(async () => { w = await world(); [dentist, eye, ent, nurse] = await Promise.all(['Dentist', 'Eye doctor', 'ENT doctor', 'Cashier'].map((r) => w.as(r))) })
after(() => w.close())

test('each specialist works in one department', async () => {
  ok(await dentist('GET', '/r/dental_records')); refused(await dentist('GET', '/r/eye_exams'), 403)
  ok(await eye('GET', '/r/eye_exams')); refused(await eye('GET', '/r/hearing_tests'), 403)
  ok(await ent('GET', '/r/hearing_tests')); refused(await nurse('GET', '/r/ent_exams'), 403)
})
test('a treatment plan is charged only when the work is done', async () => {
  const { patient, visit: v } = await visit(w), service = await serviceId(w, 'DEN-FIL', 250000)
  refused(await dentist('POST', '/r/dental_plans', { patient_id: patient.id, tooth: '99', finding: 'caries', service_id: service }), 400, /FDI/)
  const plan = ok(await dentist('POST', '/r/dental_plans', { patient_id: patient.id, tooth: '36', finding: 'caries', service_id: service }))
  assert.equal(plan.price, 250000); assert.equal(await bill(v.id), 0)
  await serviceId(w, 'DEN-FIL', 300000)
  assert.equal(ok(await dentist('PATCH', `/r/dental_plans/${plan.id}`, { step: 2 })).price, 250000)
  ok(await dentist('POST', `/r/dental_plans/${plan.id}/do`, { tooth_state: 'filled' }))
  const [row] = ok(await dentist('GET', `/r/dental_records?patient_id=${patient.id}`)).rows
  assert.equal(row.tooth, '36'); assert.equal(row.tooth_state, 'filled'); assert.equal(await bill(v.id), 300000)
  refused(await dentist('POST', `/r/dental_plans/${plan.id}/do`, {}), 409)
})
test('the tooth chart follows the finding when the dentist does not say', async () => {
  const { patient } = await visit(w), say = async (tooth: string | undefined, finding: string, more = {}) => dentist('POST', '/r/dental_records', { patient_id: patient.id, tooth, finding, ...more })
  assert.equal(ok(await say('11', 'caries')).tooth_state, 'decayed'); assert.equal(ok(await say('48', 'missing')).tooth_state, 'missing'); assert.equal(ok(await say(undefined, 'check_up')).tooth_state, null)
  refused(await say(undefined, 'caries', { tooth_state: 'filled' }), 400, /which tooth/)
})
test('eye pressure and poor sight raise a warning, and a correction updates it', async () => {
  const { patient } = await visit(w), x = ok(await eye('POST', '/r/eye_exams', { patient_id: patient.id, reason: 'Blurred sight', finding: 'possible_glaucoma', right_pressure: 28, left_pressure: 16, right_sight: '6/18', left_sight: 'counts_fingers' }))
  assert.equal(x.warning, 'High pressure, right eye. Very poor sight, left eye')
  assert.equal(ok(await eye('PATCH', `/r/eye_exams/${x.id}`, { right_pressure: 18, left_best: '6/9' })).warning, null)
})
test('a glasses prescription must make sense', async () => {
  const { patient } = await visit(w), rx = (x: object) => eye('POST', '/r/glasses_rx', { patient_id: patient.id, ...x })
  refused(await rx({}), 400, /at least one eye/); refused(await rx({ right_sph: -1.3 }), 400, /0\.25/); refused(await rx({ right_sph: -1, right_cyl: -0.5 }), 400, /axis/); refused(await rx({ right_sph: -1, right_axis: 90 }), 400, /cylinder/)
  const good = ok(await rx({ right_sph: -1.25, right_cyl: -0.5, right_axis: 90, left_sph: 0 })); assert.equal(Number(good.right_sph), -1.25)
})
test('a glasses order needs a prescription, sells the frame, and gives it back when cancelled', async () => {
  const { patient, visit: v } = await visit(w), lenses = await serviceId(w, 'OPT-SVL', 300000), frame = await stocked('Metal frame', 'optical', 200000, 1), order = (id = patient.id) => eye('POST', '/r/optical_orders', { patient_id: id, what: 'full_glasses', frame_id: frame, service_id: lenses, due_on: '2030-01-01' })
  refused(await order(), 409, /prescription first/); assert.equal(await bill(v.id), 0)
  const rx = ok(await eye('POST', '/r/glasses_rx', { patient_id: patient.id, right_sph: -2, left_sph: -2 })), o = ok(await order())
  assert.equal(o.rx_id, rx.id); assert.equal(await bill(v.id), 500000); assert.equal(await left(frame), 0)
  const other = await visit(w); ok(await eye('POST', '/r/glasses_rx', { patient_id: other.patient.id, right_sph: 1 }))
  refused(await order(other.patient.id), 409, /out of stock/); assert.equal(await bill(other.visit.id), 0)
  refused(await eye('POST', `/r/optical_orders/${o.id}/collect`), 409)
  refused(await eye('POST', `/r/optical_orders/${o.id}/cancel`), 400)
  ok(await eye('POST', `/r/optical_orders/${o.id}/cancel`, { reason: 'Changed their mind' })); assert.equal(await bill(v.id), 0); assert.equal(await left(frame), 1)
})
test('hearing is graded from the better ear', async () => {
  assert.deepEqual([[10, 15], [10, 40], [20, 60], [35, 35], [50, 90], [65, 70], [80, 80], [95, 100]].map(([r, l]) => hearingGrade(r!, l!)), ['Normal', 'Loss in one ear', 'Mild loss', 'Moderate loss', 'Moderately severe loss', 'Severe loss', 'Profound loss', 'Complete loss'])
  const { patient } = await visit(w), tones = (s: string, v: number[]) => Object.fromEntries([500, 1000, 2000, 4000].map((h, i) => [`${s}_${h}`, v[i]])), t = (x: object) => ent('POST', '/r/hearing_tests', { patient_id: patient.id, ...x })
  refused(await t({ right_500: 20 }), 400, /2000/); refused(await t({ kind: 'newborn_screening' }), 400)
  const x = ok(await t({ ...tones('right', [30, 40, 45, 50]), ...tones('left', [60, 60, 65, 70]) })); assert.equal(Number(x.right_average), 41.3); assert.equal(x.hearing, 'Moderate loss')
  assert.equal(ok(await t({ kind: 'newborn_screening', right_screen: 'pass', left_screen: 'refer' })).hearing, 'Refer for a full test')
})
test('two hearing aids are two from stock, and a return undoes both', async () => {
  const { patient, visit: v } = await visit(w), aid = await stocked('Hearing aid', 'hearing', 4000000, 3), fit = await serviceId(w, 'ENT-FIT', 300000)
  const x = ok(await ent('POST', '/r/hearing_aids', { patient_id: patient.id, ear: 'both', item_id: aid, serial_no: 'S1, S2', service_id: fit })); assert.equal(await bill(v.id), 8300000); assert.equal(await left(aid), 1)
  ok(await ent('POST', `/r/hearing_aids/${x.id}/return`, { reason: 'Too loud' })); assert.equal(await bill(v.id), 0); assert.equal(await left(aid), 3)
})
test('eye treatment needs consent, and the books still balance', async () => {
  const { patient } = await visit(w), laser = await serviceId(w, 'EYE-LAS', 1200000)
  refused(await eye('POST', '/r/eye_treatments', { patient_id: patient.id, eye: 'left', service_id: laser, findings: 'Laser' }), 400, /consent/)
  ok(await eye('POST', '/r/eye_treatments', { patient_id: patient.id, eye: 'left', service_id: laser, findings: 'Laser', consent: true }))
  const b = await w.db.one('select sum(debit)::bigint d, sum(credit)::bigint c from journal_lines'); assert.equal(b.d, b.c)
})
test('each specialty has its own queue and the counts reach the monthly report', async () => {
  const { visit: v } = await visit(w); for (const s of ['dental', 'eye', 'ent']) ok(await eye('POST', '/queue', { visit_id: v.id, station: s }))
  assert.equal(ok(await eye('GET', '/queue?station=eye'))[0].ticket, 'E-001'); assert.equal(ok(await eye('GET', '/queue?station=ent'))[0].ticket, 'N-001'); assert.equal(ok(await eye('GET', '/home')).counts.in_eye, 1)
  const boss = await w.as('Manager'), m = (await w.db.one(`select to_char(current_date, 'YYYY-MM') m`)).m, special = ok(await boss('GET', `/reports/moh717?month=${m}`)).special, n = (c: string) => special.find((x: any) => x.clinic === c).n
  assert.equal(n('Tooth fillings'), 1); assert.equal(n('Eye clinic'), 1); assert.equal(n('Hearing tests'), 2)
})
test('answers that do not belong to the chosen hearing test are not kept', async () => {
  const { patient } = await visit(w), x = ok(await ent('POST', '/r/hearing_tests', { patient_id: patient.id, kind: 'newborn_screening', right_screen: 'pass', left_screen: 'pass', right_500: 80 }))
  assert.equal(x.right_500, null); assert.equal(x.hearing, 'Passed')
})
test('every kind of hospital starts with departments that exist', async () => {
  const { MODULES, SIZES } = await import('../server/core/access.ts'), known = new Set(MODULES.map((m) => m.key))
  for (const [size, list] of Object.entries(SIZES)) { for (const m of list) assert.ok(known.has(m), `${size}: ${m}`); if (['dental', 'eye', 'ent'].includes(size)) assert.ok(list.includes(size)) }
})
test('a note keeps its headings in order, and a bill says whose it is', async () => {
  const doc = await w.as('Doctor'), { visit: v } = await visit(w)
  ok(await doc('POST', `/visits/${v.id}/notes`, { kind: 'consultation', sections: { Plan: 'Rest', 'Presenting complaint': 'Cough', Examination: 'Clear chest' }, sign: true }))
  assert.deepEqual(Object.keys(ok(await doc('GET', `/visits/${v.id}`)).notes[0].sections), ['Presenting complaint', 'Examination', 'Plan'])
  const boss = await w.as('Manager'), b = ok(await boss('GET', `/invoices/${(await w.db.one('select id from invoices where visit_id = $1', [v.id])).id}`)); assert.equal(b.sex, 'female'); assert.ok(b.dob)
})
