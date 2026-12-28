import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { accrueBedDays, discharge } from '../server/modules/wards.ts'
import { ok, patient, refused, serviceId, visit, world, type World } from './helpers.ts'

let w: World, doctor: any, nurse: any, desk: any, support: any, admin: any, bedService: number, ward: number, beds: number[]
before(async () => {
  w = await world(); [doctor, nurse, desk, support, admin] = await Promise.all(['Doctor', 'Nurse', 'Receptionist', 'Support services', 'Administrator'].map((r) => w.as(r)))
  bedService = await serviceId(w, 'BED-GEN', 250000)
  ward = ok(await admin('POST', '/r/wards', { name: 'Female ward', kind: 'general', sex: 'female', service_id: bedService })).id
  ok(await admin('POST', `/r/wards/${ward}/beds`, { count: 4 }))
  beds = (await w.db.query('select id from beds where ward_id = $1 order by id', [ward])).map((b) => b.id)
})
after(() => w.close())
const admit = (patient_id: number, bed_id: number, more = {}) => doctor('POST', '/admissions', { patient_id, bed_id, reason: 'Pneumonia', ...more })
const bill = async (visitId: number) => ok(await doctor('GET', `/visits/${visitId}`)).bill.total

test('a bed holds one patient, of the right sex', async () => {
  const a = await patient(w), b = await patient(w), man = await patient(w, { sex: 'male' })
  refused(await nurse('POST', '/admissions', { patient_id: a.id, bed_id: beds[0], reason: 'x' }), 403)
  const adm = ok(await admit(a.id, beds[0]!))
  refused(await admit(b.id, beds[0]!), 409, /occupied/); refused(await admit(a.id, beds[1]!), 409, /already admitted/); refused(await admit(man.id, beds[1]!), 409, /female ward/)
  const both = await Promise.all([admit(b.id, beds[1]!), admit((await patient(w)).id, beds[1]!)]); assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  refused(await desk('POST', `/visits/${adm.visit_id}/close`, {}), 409, /still in a bed/)
})

test('nights are charged once each; the bed goes for cleaning; the patient can come back the same day', async () => {
  const p = await patient(w), a = ok(await admit(p.id, beds[2]!))
  assert.equal(await bill(a.visit_id), 250000, 'the first night is charged on arrival')
  await w.db.query(`update admissions set admitted_at = now() - interval '3 days' where id = $1`, [a.id]); await w.db.query('delete from bed_days where admission_id = $1', [a.id])
  const add = () => w.db.tx((t) => accrueBedDays(t, w.ctx, a.id))
  assert.equal(await add(), 3); assert.equal(await add(), 0, 'running again adds nothing')
  ok(await doctor('POST', `/admissions/${a.id}/discharge`, { type: 'home' }))
  assert.equal(await bill(a.visit_id), 250000 * 4)
  refused(await doctor('POST', `/admissions/${a.id}/discharge`, { type: 'home' }), 409, /already been discharged/)
  assert.equal((await w.db.one('select status from beds where id = $1', [beds[2]])).status, 'cleaning')
  refused(await admit((await patient(w)).id, beds[2]!), 409, /cleaned/)
  const task = ok(await support('GET', '/r/cleaning?f_status=waiting')).rows[0]; ok(await support('POST', `/r/cleaning/${task.id}/finish`)); assert.equal((await w.db.one('select status from beds where id = $1', [beds[2]])).status, 'free')
  const back = ok(await desk('POST', '/visits', { patient_id: p.id, type: 'emergency' })); assert.notEqual(back.id, a.visit_id)
  const again = ok(await admit(p.id, beds[2]!)); assert.equal(again.visit_id, back.id, 'an emergency visit becomes the inpatient visit')
  ok(await doctor('POST', `/admissions/${again.id}/transfer`, { bed_id: beds[3], reason: 'Near the window' }))
  assert.equal((await w.db.one('select count(*) n from bed_moves where admission_id = $1', [again.id])).n, 2)
  ok(await doctor('POST', `/admissions/${again.id}/discharge`, { type: 'home' })); assert.equal(await bill(again.visit_id), 250000, 'a stay of a few hours is one night')
})

test('a death closes the record and stops new visits', async () => {
  const p = await patient(w); await w.db.query(`update beds set status = 'free' where id = $1`, [beds[3]])
  const a = ok(await admit(p.id, beds[3]!)); await w.db.tx((t) => discharge(t, w.ctx, a.id, 'died'))
  refused(await desk('POST', '/visits', { patient_id: p.id, type: 'outpatient' }), 409, /deceased/)
})

test('medicine rounds: no double dose, a reason when not given, nothing after stopping', async () => {
  await w.db.query(`update beds set status = 'free' where id = $1`, [beds[3]]); const p = await patient(w), a = ok(await admit(p.id, beds[3]!))
  ok(await doctor('POST', `/visits/${a.visit_id}/prescriptions`, { lines: [{ medicine: 'Paracetamol 1 g', dose: '1 g', route: 'IV', frequency: 'Every 8 hours', quantity: 9 }] }))
  const x = ok(await nurse('GET', `/visits/${a.visit_id}`)).prescriptions[0].id, give = (more: object) => nurse('POST', `/admissions/${a.id}/medication`, { prescription_item_id: x, status: 'given', ...more })
  ok(await give({})); refused(await give({}), 409, /already given/); refused(await give({ status: 'refused' }), 400, /why/); ok(await give({ status: 'held', note: 'Vomiting' }))
  ok(await doctor('POST', `/prescription-items/${x}/stop`, { reason: 'Better' })); refused(await give({ status: 'held', note: 'x' }), 409, /stopped/)
})

test('work after midnight in Nairobi counts to the Nairobi day', async () => {
  const { visit: v } = await visit(w, {}, await patient(w, { dob: '2024-06-01' }))
  await w.db.query(`update visits set arrived_at = '2026-03-31T22:30:00Z' where id = $1`, [v.id])
  ok(await doctor('POST', `/visits/${v.id}/diagnoses`, { icd_code: 'B50.9' }))
  const boss = await w.as('Records officer'), n = async (month: string) => ok(await boss('GET', `/reports/moh705?month=${month}&group=under5`)).rows.find((r: any) => r.name === 'Confirmed malaria')
  assert.equal((await n('2026-03')).total, 0); const april = await n('2026-04'); assert.equal(april.total, 1); assert.equal(april.by[0], 1)
  assert.equal(ok(await boss('GET', '/reports/moh705?month=2026-04&group=over5')).rows.find((r: any) => r.name === 'Confirmed malaria').total, 0)
})

test('dialysis is charged when the session is completed, and needs an open visit', async () => {
  const p = await patient(w), dia = await serviceId(w, 'DIA-HD', 1000000), body = { patient_id: p.id, service_id: dia, machine: 'M1', access: 'fistula', pre_weight: 70, pre_bp: '150/90' }
  refused(await nurse('POST', '/r/dialysis_sessions', body), 409, /no open visit/)
  const { visit: v } = await visit(w, {}, p), s = ok(await nurse('POST', '/r/dialysis_sessions', body)); assert.equal(await bill(v.id), 0)
  refused(await nurse('POST', `/r/dialysis_sessions/${s.id}/complete`, {}), 400); ok(await nurse('POST', `/r/dialysis_sessions/${s.id}/complete`, { post_weight: 68, post_bp: '130/80' })); assert.equal(await bill(v.id), 1000000)
  refused(await nurse('POST', `/r/dialysis_sessions/${s.id}/complete`, { post_weight: 68, post_bp: '130/80' }), 409); assert.equal(await bill(v.id), 1000000)
})

test('theatre: one case per room at a time, and the safety checks come first', async () => {
  const room = ok(await admin('POST', '/r/theatre_rooms', { name: 'Theatre 1' })).id, cs = await serviceId(w, 'THE-CS', 4500000), { patient: p, visit: v } = await visit(w)
  const body = { patient_id: p.id, service_id: cs, room_id: room, starts_at: '2027-05-01T09:00:00+03:00', minutes: 60, diagnosis: 'Fetal distress', surgeon_id: doctor.id, urgency: 'emergency' }
  const o = ok(await doctor('POST', '/r/theatre_bookings', body)); refused(await doctor('POST', '/r/theatre_bookings', { ...body, starts_at: '2027-05-01T09:30:00+03:00' }), 409, /09:00/)
  refused(await doctor('POST', `/r/theatre_bookings/${o.id}/start`, { sign_in: true }), 400, /time out/); assert.equal(ok(await doctor('GET', `/r/theatre_bookings/${o.id}`)).status, 'booked', 'nothing is half saved')
  ok(await doctor('POST', `/r/theatre_bookings/${o.id}/start`, { sign_in: true, time_out: true })); refused(await doctor('POST', `/r/theatre_bookings/${o.id}/finish`, { findings: 'Live baby' }), 400, /sign out/)
  ok(await doctor('POST', `/r/theatre_bookings/${o.id}/finish`, { findings: 'Live baby', sign_out: true })); assert.equal(await bill(v.id), 4500000)
})

test('from pregnancy to a baby with its own record, due for its first vaccines', async () => {
  const mum = await patient(w, { last_name: 'Chebet' }), { visit: v } = await visit(w, {}, mum)
  refused(await nurse('POST', '/r/anc_visits', { patient_id: mum.id }), 400, /pregnancy first/); refused(await nurse('POST', '/r/pregnancies', { patient_id: (await patient(w, { sex: 'male' })).id, lmp: '2026-01-01', gravida: 1, para: 0 }), 400, /male/)
  const lmp = (await w.db.one('select current_date - 275 d')).d, g = ok(await nurse('POST', '/r/pregnancies', { patient_id: mum.id, lmp, gravida: 2, para: 1 })); assert.equal((Date.parse(g.edd) - Date.parse(lmp)) / 864e5, 280)
  const anc = ok(await nurse('POST', '/r/anc_visits', { patient_id: mum.id, systolic: 120, diastolic: 80 })); assert.equal(anc.weeks, 39); assert.equal(anc.contact, 1)
  const d = ok(await nurse('POST', '/r/deliveries', { patient_id: mum.id, delivered_at: new Date().toISOString(), mode: 'normal', service_id: await serviceId(w, 'MAT-SVD', 1500000), mother_condition: 'well' })); assert.equal(await bill(v.id), 1500000)
  assert.equal(ok(await nurse('GET', `/r/pregnancies/${g.id}`)).status, 'delivered')
  const b = ok(await nurse('POST', '/r/newborns', { delivery_id: d.id, sex: 'female', weight_g: 3200, apgar_1: 9, apgar_5: 10 })); assert.match(ok(await nurse('POST', `/r/newborns/${b.id}/register`, {})).message, /Registered as P-/); refused(await nurse('POST', `/r/newborns/${b.id}/register`, {}), 409)
  const baby = await w.db.one('select * from patients where mother_id = $1', [mum.id]); assert.equal(baby.last_name, 'Chebet')
  const due = async () => ok(await nurse('GET', '/vaccination/due')).filter((x: any) => x.patient_id === baby.id).map((x: any) => x.vaccine)
  assert.deepEqual(await due(), ['BCG', 'OPV']); const bcg = (await w.db.one(`select id from vaccines where name = 'BCG'`)).id, shot = { patient_id: baby.id, vaccine_id: bcg, batch_no: 'V1' }
  ok(await nurse('POST', '/r/immunizations', shot)); assert.deepEqual(await due(), ['OPV']); refused(await nurse('POST', '/r/immunizations', shot), 409, /already recorded/)
})

test('support departments: ambulance, kitchen, laundry and mortuary rules', async () => {
  const van = ok(await support('POST', '/r/vehicles', { plate: 'KDA 001A' })).id, trip = async () => ok(await support('POST', '/r/trips', { caller: 'Ali', caller_phone: '07', problem: 'Fall', pickup: 'Town' })).id, [a, b] = [await trip(), await trip()]
  ok(await support('POST', `/r/trips/${a}/send`, { vehicle_id: van, driver: 'Otieno' })); refused(await support('POST', `/r/trips/${b}/send`, { vehicle_id: van, driver: 'Otieno' }), 409, /not ready/); ok(await support('POST', `/r/trips/${a}/finish`, { km: 12 })); ok(await support('POST', `/r/trips/${b}/send`, { vehicle_id: van, driver: 'Otieno' }))
  const first = ok(await support('POST', '/r/meals/bulk/today')).message; assert.match(first, /Added \d+ meals/); assert.match(ok(await support('POST', '/r/meals/bulk/today')).message, /already/)
  const l = ok(await support('POST', '/r/laundry', { source: 'Female ward', pieces: 20 })).id; for (const k of ['wash', 'ready']) ok(await support('POST', `/r/laundry/${l}/${k}`)); refused(await support('POST', `/r/laundry/${l}/return`, { returned: 18 }), 400, /missing/); refused(await support('POST', `/r/laundry/${l}/return`, { returned: 21 }), 400, /More pieces/); ok(await support('POST', `/r/laundry/${l}/return`, { returned: 18, missing_reason: 'Torn' }))
  const body = { tag: 'M1', full_name: 'Unknown', sex: 'male', received_at: new Date().toISOString(), brought_from: 'Road', brought_by: 'Police', compartment: 'C1', postmortem: 'waiting' }, m = ok(await support('POST', '/r/mortuary', body)).id
  refused(await support('POST', '/r/mortuary', { ...body, tag: 'M2', compartment: 'c1' }), 409, /in use/); const out = { permit_no: 'BP1', released_to: 'Brother', released_id: '123', released_relationship: 'Brother' }
  refused(await support('POST', `/r/mortuary/${m}/release`, { released_to: 'x' }), 400); refused(await support('POST', `/r/mortuary/${m}/release`, out), 409, /post-mortem/); ok(await support('PATCH', `/r/mortuary/${m}`, { postmortem: 'done' })); ok(await support('POST', `/r/mortuary/${m}/release`, out))
})
