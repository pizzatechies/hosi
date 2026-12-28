import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { news2 } from '../server/modules/clinical.ts'
import { ok, patient, refused, serviceId, visit, world, type World } from './helpers.ts'

let w: World, desk: any, doctor: any, nurse: any
before(async () => { w = await world(); desk = await w.as('Receptionist'); doctor = await w.as('Doctor'); nurse = await w.as('Nurse') })
after(() => w.close())
const year = new Date().getFullYear()

test('when the birth date is not known, an age gives an estimate that is marked', async () => {
  const p = ok(await desk('POST', '/patients', { first_name: 'Musa', last_name: 'Unknown', sex: 'male', age: 40 }))
  assert.equal(p.dob_estimated, true); assert.ok([year - 40, year - 41].includes(Number(p.dob.slice(0, 4))))
  const { age } = await w.db.one('select extract(year from age(dob))::int age from patients where id = $1', [p.id])
  assert.ok(Math.abs(age - 40) <= 1)
  refused(await desk('POST', '/patients', { first_name: 'No', last_name: 'Age', sex: 'male' }), 400, /date of birth/)
  refused(await desk('POST', '/patients', { first_name: 'Future', last_name: 'Baby', sex: 'male', dob: `${year + 2}-01-01` }), 400)
  const baby = ok(await desk('POST', '/patients', { first_name: 'Small', last_name: 'Baby', sex: 'female', age: 0.5 }))
  assert.ok((Date.now() - Date.parse(baby.dob)) / 864e5 < 190)
})

test('people who look already registered are shown before a second record is made', async () => {
  const p = ok(await desk('POST', '/patients', { first_name: 'Grace', last_name: 'Achieng', sex: 'female', dob: '1992-03-04', national_id: '29123456' }))
  const again = await desk('POST', '/patients', { first_name: 'grace', last_name: 'ACHIENG', sex: 'female', dob: '1992-03-05' })
  refused(again, 409, /already registered/); assert.equal(again.body.similar[0].id, p.id)
  ok(await desk('POST', '/patients', { first_name: 'Grace', last_name: 'Achieng', sex: 'female', dob: '1992-03-05', confirmed: true }))
  refused(await desk('POST', '/patients', { first_name: 'Other', last_name: 'Person', sex: 'female', dob: '1980-03-05', national_id: '29123456' }), 409, /ID number/)
})

test('search finds people by parts of name, number and phone in any order', async () => {
  const p = ok(await desk('POST', '/patients', { first_name: 'Wanjiru', last_name: "Ng'ang'a", sex: 'female', dob: '1970-01-01', phone: '0712 345 678' }))
  for (const q of ["ng'ang'a wanj", p.mrn, '0712 345'])
    assert.ok(ok(await desk('GET', `/patients?q=${encodeURIComponent(q)}`)).rows.some((r: any) => r.id === p.id), q)
  assert.equal(ok(await desk('GET', `/patients?q=${encodeURIComponent("'; drop table patients; --")}`)).total, 0)
})

test('one doctor cannot have two patients at the same time', async () => {
  const at = (h: string) => `${year + 1}-03-03T${h}:00+03:00`
  const book = (h: string, more = {}) => patient(w).then((p) => desk('POST', '/appointments', { patient_id: p.id, provider_id: doctor.id, starts_at: at(h), minutes: 30, ...more }))
  const a = ok(await book('09:00'))
  refused(await book('09:20'), 409, /09:00/)
  ok(await book('09:30'))
  ok(await book('09:00', { provider_id: undefined }))
  ok(await desk('POST', `/appointments/${a.id}/cancel`)); ok(await book('09:00'))
  refused(await desk('POST', `/appointments/${a.id}/cancel`), 409)
  refused(await desk('POST', '/appointments', { patient_id: (await patient(w)).id, starts_at: '2020-01-01T09:00:00Z' }), 400, /future/)
})

test('NEWS2 follows the published score', () => {
  const good = { temperature: 37, pulse: 72, respiration: 16, systolic: 120, spo2: 98, avpu: 'alert' }
  const score = (x: object) => news2({ ...good, ...x })
  assert.equal(score({}), 0)
  const table: [object, number][] = [[{ respiration: 8 }, 3], [{ respiration: 9 }, 1], [{ respiration: 12 }, 0], [{ respiration: 21 }, 2], [{ respiration: 25 }, 3], [{ spo2: 91 }, 3], [{ spo2: 92 }, 2], [{ spo2: 94 }, 1], [{ spo2: 96 }, 0], [{ on_oxygen: true }, 2],
    [{ systolic: 90 }, 3], [{ systolic: 91 }, 2], [{ systolic: 101 }, 1], [{ systolic: 111 }, 0], [{ systolic: 219 }, 0], [{ systolic: 220 }, 3], [{ pulse: 40 }, 3], [{ pulse: 41 }, 1], [{ pulse: 51 }, 0], [{ pulse: 91 }, 1], [{ pulse: 111 }, 2], [{ pulse: 131 }, 3],
    [{ avpu: 'confused' }, 3], [{ temperature: 35 }, 3], [{ temperature: 35.1 }, 1], [{ temperature: 36.1 }, 0], [{ temperature: 38.1 }, 1], [{ temperature: 39.1 }, 2]]
  for (const [x, want] of table) assert.equal(score(x), want, JSON.stringify(x))
  assert.equal(news2({ ...good, spo2: undefined }), null, 'no score from half the measurements')
})

test('the early warning score is only given to adults who are not pregnant', async () => {
  const full = { temperature: 39.5, pulse: 120, respiration: 26, systolic: 88, diastolic: 50, spo2: 90, avpu: 'alert' }
  const adult = await visit(w), child = await visit(w, {}, await patient(w, { dob: `${year - 6}-01-01` }))
  assert.equal(ok(await nurse('POST', `/visits/${adult.visit.id}/vitals`, full)).news2, 13)
  assert.equal(ok(await nurse('POST', `/visits/${child.visit.id}/vitals`, full)).news2, null)
  ok(await nurse('POST', '/r/pregnancies', { patient_id: adult.patient.id, lmp: new Date(Date.now() - 100 * 864e5).toISOString().slice(0, 10), gravida: 1, para: 0 }))
  assert.equal(ok(await nurse('POST', `/visits/${adult.visit.id}/vitals`, full)).news2, null)
  refused(await nurse('POST', `/visits/${adult.visit.id}/vitals`, { systolic: 80, diastolic: 90 }), 400, /blood pressure/)
  refused(await nurse('POST', `/visits/${adult.visit.id}/vitals`, { temperature: 370 }), 400)
  refused(await nurse('POST', `/visits/${adult.visit.id}/vitals`, {}), 400, /at least one/)
})

test('signed notes are fixed; corrections are added as amendments', async () => {
  const { visit: v } = await visit(w)
  const draft = ok(await doctor('POST', `/visits/${v.id}/notes`, { kind: 'consultation', sections: { 'Presenting complaint': 'Fever', Plan: '' } }))
  assert.deepEqual(draft.sections, { 'Presenting complaint': 'Fever' })
  const other = await w.as('Doctor')
  refused(await other('POST', `/visits/${v.id}/notes`, { note_id: draft.id, kind: 'consultation', sections: { Plan: 'x' } }), 403)
  ok(await doctor('POST', `/visits/${v.id}/notes`, { note_id: draft.id, kind: 'consultation', sections: { 'Presenting complaint': 'Fever for 3 days' }, sign: true }))
  refused(await doctor('POST', `/visits/${v.id}/notes`, { note_id: draft.id, kind: 'consultation', sections: { Plan: 'changed' } }), 409, /amendment/)
  await assert.rejects(w.db.query(`update notes set sections = '{}' where id = $1`, [draft.id]), /Signed notes/)
  ok(await desk('POST', `/visits/${v.id}/close`, {}))
  refused(await doctor('POST', `/visits/${v.id}/notes`, { kind: 'progress', sections: { Progress: 'late' } }), 409, /closed/)
  ok(await doctor('POST', `/visits/${v.id}/notes`, { kind: 'consultation', sections: { Plan: 'Correction' }, amends_id: draft.id, sign: true }))
  refused(await nurse('POST', `/visits/${(await visit(w)).visit.id}/notes`, { kind: 'consultation', sections: { Plan: 'x' }, sign: true }), 403)
})

test('a visit moves through the queues in order of urgency', async () => {
  const a = await visit(w, { station: 'consultation' }), b = await visit(w, { station: 'triage' })
  ok(await nurse('POST', `/visits/${b.visit.id}/triage`, { triage_level: 1, station: 'consultation' }))
  const q = ok(await doctor('GET', '/queue?station=consultation'))
  assert.equal(q[0].visit_id, b.visit.id, 'the urgent patient is first'); assert.ok(q.some((x: any) => x.visit_id === a.visit.id))
  ok(await doctor('POST', `/queue/${q[0].id}/call`, { room: 'Room 2' }))
  const board = ok(await desk('GET', '/queue/board'))
  assert.equal(board.calling[0].room, 'Room 2'); assert.ok(!JSON.stringify(board).includes('Amina'), 'the public screen shows no names')
  ok(await desk('POST', `/visits/${b.visit.id}/close`, {}))
  refused(await doctor('POST', `/queue/${q[0].id}/done`), 409)
  assert.equal(ok(await nurse('GET', '/queue?station=triage')).length, 0)
})

test('one open visit per patient; a forgotten one from another day closes itself', async () => {
  const { patient: p, visit: v } = await visit(w)
  refused(await desk('POST', '/visits', { patient_id: p.id, type: 'outpatient' }), 409, /already has an open visit/)
  await w.db.query(`update visits set arrived_at = now() - interval '2 days' where id = $1`, [v.id])
  const next = ok(await desk('POST', '/visits', { patient_id: p.id, type: 'outpatient', service_id: await serviceId(w, 'CON-GEN', 50000) }))
  assert.equal(next.is_new, false)
  assert.equal((await w.db.one('select status from visits where id = $1', [v.id])).status, 'closed')
})

test('files are checked by content, not by name', async () => {
  const p = await patient(w), png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64')
  refused(await doctor('POST', `/patients/${p.id}/files`, { name: 'x.png', mime: 'image/png', data: Buffer.from('<script>').toString('base64') }), 400, /not what its name says/)
  refused(await doctor('POST', `/patients/${p.id}/files`, { name: 'x.html', mime: 'text/html', data: png }), 400)
  const f = ok(await doctor('POST', `/patients/${p.id}/files`, { name: 'scan "1".png', mime: 'image/png', data: png }))
  const got = await doctor('GET', `/files/${f.id}`)
  assert.equal(got.status, 200); assert.match(String(got.headers['content-security-policy']), /sandbox/); assert.equal(got.headers['content-type'], 'image/png')
})
