import { z } from 'zod'
import type { Db, Tx } from '../db/index.ts'
import { byId, id, need, none, opt, text, type Route } from '../core/api.ts'
import { audit, nextNumber, system, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge } from './billing.ts'
import { closeVisit, openVisit, PATIENT, requireOpenVisit } from './visits.ts'

async function takeBed(t: Tx, ctx: Ctx, bedId: number, sex: string) {
  const b = await t.maybe('select b.*, w.name ward, w.sex ward_sex, w.branch_id from beds b join wards w on w.id = b.ward_id where b.id = $1 for update of b', [bedId])
  if (!b || b.branch_id !== ctx.branchId) throw notFound('Bed')
  if (b.status !== 'free') throw new Refusal(`${b.ward} ${b.label} is ${{ occupied: 'already occupied', cleaning: 'still being cleaned', out_of_use: 'out of use' }[b.status as string]}.`)
  if (b.ward_sex !== 'any' && sex !== 'intersex' && b.ward_sex !== sex) throw new Refusal(`${b.ward} is a ${b.ward_sex} ward.`)
  await t.query(`update beds set status = 'occupied' where id = $1`, [b.id])
  return b
}
async function vacate(t: Tx, ctx: Ctx, bedId: number) {
  const clean = ctx.on('housekeeping')
  await t.query('update beds set status = $2 where id = $1', [bedId, clean ? 'cleaning' : 'free'])
  if (clean) await t.query(`insert into cleaning_tasks (branch_id, area, kind, bed_id, status, created_by) select w.branch_id, w.name || ' ' || b.label, 'after_discharge', b.id, 'waiting', $2 from beds b join wards w on w.id = b.ward_id where b.id = $1`, [bedId, ctx.userId])
}

/** One bed charge per night, and at least one. The day in progress is not charged until midnight has passed. */
export async function accrueBedDays(t: Tx, ctx: Ctx, admissionId: number, today?: string) {
  const a = await t.one('select a.*, a.admitted_at::date first, w.service_id, w.name ward from admissions a join beds b on b.id = a.bed_id join wards w on w.id = b.ward_id where a.id = $1', [admissionId])
  if (!a.service_id) return 0
  const days = await t.query(`select d::date as day from generate_series($1::date, greatest($1::date, coalesce($2::date, current_date) - 1), interval '1 day') d where not exists (select 1 from bed_days x where x.admission_id = $3 and x.day = d::date)`, [a.first, today ?? null, a.id])
  for (const { day } of days) {
    const c = await addCharge(t, ctx, { visitId: a.visit_id, serviceId: a.service_id, description: `${a.ward}, night of ${day}` })
    await t.query('insert into bed_days (admission_id, day, charge_id) values ($1,$2,$3)', [a.id, day, c.id])
  }
  return days.length
}
/** Runs every hour. Each admission is its own transaction, so one problem does not stop the rest. */
export async function accrueAll(db: Db) {
  for (const a of await db.query(`select id, branch_id from admissions where status = 'admitted'`))
    await db.tx((t) => accrueBedDays(t, system(a.branch_id), a.id)).catch((e) => console.error(`Bed charges for admission ${a.id}:`, e.message))
}

export async function admit(t: Tx, ctx: Ctx, b: { patientId: number; bedId: number; reason: string; attendingId?: number | null; diet?: string | null; coverId?: number | null }) {
  const p = await t.maybe('select * from patients where id = $1 for update', [b.patientId]); if (!p) throw notFound('Patient')
  let v = await requireOpenVisit(t, p.id, true)
  if (v?.type === 'inpatient') throw new Refusal('This patient is already admitted.')
  if (v && v.branch_id !== ctx.branchId) throw new Refusal('This patient has an open visit at another branch.')
  if (v) await t.query(`update visits set type = 'inpatient' where id = $1`, [v.id])
  else v = await openVisit(t, ctx, { patientId: p.id, type: 'inpatient', coverId: b.coverId, complaint: b.reason })
  const bed = await takeBed(t, ctx, b.bedId, p.sex)
  const a = await t.one('insert into admissions (admission_no, visit_id, patient_id, branch_id, bed_id, attending_id, reason, diet, admitted_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [await nextNumber(t, 'admission', 'ADM'), v.id, p.id, ctx.branchId, bed.id, b.attendingId ?? null, b.reason, b.diet ?? null, ctx.userId])
  await t.query('insert into bed_moves (admission_id, to_bed, reason, moved_by) values ($1,$2,$3,$4)', [a.id, bed.id, 'Admission', ctx.userId])
  await t.query(`update queue set status = 'done', finished_at = now() where visit_id = $1 and status in ('waiting','serving')`, [v.id])
  await accrueBedDays(t, ctx, a.id)
  await audit(t, ctx, 'admitted', 'visit', v.id, { bed: `${bed.ward} ${bed.label}`, reason: b.reason }, p.id)
  return a
}
async function current(t: Tx, admissionId: number, ctx: Ctx) {
  const a = await t.maybe('select a.*, p.sex from admissions a join patients p on p.id = a.patient_id where a.id = $1 and a.branch_id = $2 for update of a', [admissionId, ctx.branchId]); if (!a) throw notFound('Admission')
  if (a.status !== 'admitted') throw new Refusal('This patient has already been discharged.')
  return a
}
export async function transferBed(t: Tx, ctx: Ctx, admissionId: number, bedId: number, reason: string) {
  const a = await current(t, admissionId, ctx)
  await accrueBedDays(t, ctx, a.id)
  const bed = await takeBed(t, ctx, bedId, a.sex)
  await t.query('update admissions set bed_id = $2 where id = $1', [a.id, bed.id])
  await vacate(t, ctx, a.bed_id)
  await t.query('insert into bed_moves (admission_id, from_bed, to_bed, reason, moved_by) values ($1,$2,$3,$4,$5)', [a.id, a.bed_id, bed.id, reason, ctx.userId])
  await audit(t, ctx, 'moved bed', 'visit', a.visit_id, { to: `${bed.ward} ${bed.label}`, reason }, a.patient_id)
}
export async function discharge(t: Tx, ctx: Ctx, admissionId: number, type: 'home' | 'referred' | 'against_advice' | 'absconded' | 'died', today?: string) {
  const a = await current(t, admissionId, ctx)
  await accrueBedDays(t, ctx, a.id, today)
  await t.query(`update admissions set status = 'discharged', discharged_at = now(), discharged_by = $2, discharge_type = $3 where id = $1`, [a.id, ctx.userId, type])
  await vacate(t, ctx, a.bed_id)
  if (type === 'died') await t.query('update patients set deceased_at = now() where id = $1', [a.patient_id])
  await audit(t, ctx, 'discharged', 'visit', a.visit_id, { type }, a.patient_id)
  await closeVisit(t, ctx, a.visit_id, type)
}

export function wardRoutes(route: Route) {
  route('GET', '/beds', ['wards.view', 'frontdesk.view'], none, async (t, _b, ctx) => t.query(`select w.id, w.name, w.kind, w.sex, s.price nightly, json_agg(json_build_object('id', b.id, 'label', b.label, 'status', b.status, 'admission_id', a.id, 'visit_id', a.visit_id,
      'patient', case when a.id is not null then json_build_object('id', p.id, 'mrn', p.mrn, 'name', concat_ws(' ', p.first_name, p.last_name), 'sex', p.sex, 'dob', p.dob, 'since', a.admitted_at, 'reason', a.reason, 'diet', a.diet, 'attending', u.full_name,
        'allergies', (select coalesce(json_agg(substance), '[]') from patient_allergies x where x.patient_id = p.id and x.active),
        'news2', (select news2 from vitals x where x.visit_id = a.visit_id order by taken_at desc, x.id desc limit 1), 'vitals_at', (select max(taken_at) from vitals x where x.visit_id = a.visit_id)) end) order by length(b.label), b.label) beds
    from wards w join beds b on b.ward_id = w.id left join services s on s.id = w.service_id left join admissions a on a.bed_id = b.id and a.status = 'admitted' left join patients p on p.id = a.patient_id left join users u on u.id = a.attending_id
    where w.branch_id = $1 and w.active group by w.id, s.price order by w.id`, [ctx.branchId]))
  route('POST', '/admissions', 'wards.admit', z.object({ patient_id: id, bed_id: id, reason: need, attending_id: opt(id), diet: opt(text), cover_id: opt(id) }), (t, b, ctx) => admit(t, ctx, { patientId: b.patient_id, bedId: b.bed_id, reason: b.reason, attendingId: b.attending_id, diet: b.diet, coverId: b.cover_id }))
  route('GET', '/admissions', 'wards.view', z.object({ status: z.enum(['admitted', 'discharged']).default('discharged') }), (t, b, ctx) => t.query(`select a.*, ${PATIENT}, w.name || ' ' || b.label bed from admissions a join patients p on p.id = a.patient_id join beds b on b.id = a.bed_id join wards w on w.id = b.ward_id where a.branch_id = $1 and a.status = $2 order by coalesce(a.discharged_at, a.admitted_at) desc limit 200`, [ctx.branchId, b.status]))
  route('POST', '/admissions/:id/transfer', 'wards.edit', z.object({ id, bed_id: id, reason: need }), (t, b, ctx) => transferBed(t, ctx, b.id, b.bed_id, b.reason))
  route('POST', '/admissions/:id/discharge', 'wards.admit', z.object({ id, type: z.enum(['home', 'referred', 'against_advice', 'absconded', 'died'], 'Choose one') }), (t, b, ctx) => discharge(t, ctx, b.id, b.type))
  route('POST', '/admissions/:id/diet', ['wards.edit', 'kitchen.edit'], z.object({ id, diet: need }), async (t, b, ctx) => {
    const a = await current(t, b.id, ctx)
    await t.query('update admissions set diet = $2 where id = $1', [a.id, b.diet])
    await audit(t, ctx, 'changed diet', 'visit', a.visit_id, { diet: b.diet }, a.patient_id)
  })
  route('POST', '/beds/:id/status', ['wards.edit', 'housekeeping.edit'], z.object({ id, status: z.enum(['free', 'out_of_use']) }), async (t, b, ctx) => {
    const bed = await t.maybe(`update beds set status = $2 where id = $1 and status <> 'occupied' returning *`, [b.id, b.status]); if (!bed) throw new Refusal('This bed is occupied.')
    await t.query(`update cleaning_tasks set status = 'done', finished_at = now() where bed_id = $1 and status <> 'done'`, [bed.id])
    await audit(t, ctx, 'set bed', 'bed', b.id, { status: b.status })
  })
  route('POST', '/admissions/:id/medication', ['wards.edit', 'icu.edit'], z.object({ id, prescription_item_id: id, status: z.enum(['given', 'refused', 'held']), note: opt(text) }), async (t, b, ctx) => {
    const a = await current(t, b.id, ctx)
    const x = await t.maybe(`select x.* from prescription_items x join prescriptions r on r.id = x.prescription_id where x.id = $1 and r.visit_id = $2`, [b.prescription_item_id, a.visit_id]); if (!x) throw notFound('Medicine')
    if (x.status !== 'active') throw new Refusal('This medicine has been stopped. Do not give it.')
    if (b.status !== 'given' && !b.note) throw new Refusal('Say why it was not given.', 400, { fields: { note: 'Fill this in' } })
    const just = await t.maybe(`select to_char(given_at, 'HH24:MI') at from medication_rounds where prescription_item_id = $1 and status = 'given' and given_at > now() - interval '30 minutes'`, [x.id])
    if (just && b.status === 'given') throw new Refusal(`${x.medicine} was already given at ${just.at}.`)
    const m = await t.one('insert into medication_rounds (prescription_item_id, admission_id, status, note, given_by) values ($1,$2,$3,$4,$5) returning *', [x.id, a.id, b.status, b.note ?? null, ctx.userId])
    await audit(t, ctx, `medicine ${b.status}`, 'visit', a.visit_id, { medicine: x.medicine }, a.patient_id)
    return m
  })
}
