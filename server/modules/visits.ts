import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, need, none, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge, finaliseInvoice, invoiceTotals } from './billing.ts'

export const STATIONS = ['triage', 'consultation', 'dental', 'eye', 'ent', 'laboratory', 'radiology', 'pharmacy', 'cashier'] as const
export type Station = (typeof STATIONS)[number]
export const PATIENT_NAME = `concat_ws(' ', p.first_name, p.middle_name, p.last_name)`
export const PATIENT = `p.id patient_id, p.mrn, ${PATIENT_NAME} patient_name, p.sex, p.dob, p.dob_estimated, p.phone,
  (select coalesce(json_agg(a.substance order by a.id), '[]') from patient_allergies a where a.patient_id = p.id and a.active) allergies`

export async function requireOpenVisit(t: Tx, patientId: number, optional = false) {
  const v = await t.maybe(`select * from visits where patient_id = $1 and status = 'open'`, [patientId])
  if (!v && !optional) throw new Refusal('This patient has no open visit. Open one at the front desk first.')
  return v
}
export async function openVisitById(t: Tx, visitId: number) {
  const v = await t.maybe('select * from visits where id = $1', [visitId])
  if (!v) throw notFound('Visit')
  if (v.status !== 'open') throw new Refusal('This visit is closed.')
  return v
}

const LETTER: Record<Station, string> = { triage: 'T', consultation: 'C', dental: 'D', eye: 'E', ent: 'N', laboratory: 'L', radiology: 'R', pharmacy: 'P', cashier: 'K' }
/** Tickets restart every day per station: T-007. */
export async function enqueue(t: Tx, ctx: Ctx, visitId: number, station: Station, priority?: number) {
  const open = await t.maybe(`select id from queue where visit_id = $1 and station = $2 and status in ('waiting','serving')`, [visitId, station])
  if (open) return open.id as number
  const v = await t.one(`select v.branch_id, v.type, v.triage_level, to_char(current_date, 'YYYYMMDD') d from visits v where id = $1`, [visitId])
  const ticket = await nextNumber(t, `ticket:${v.branch_id}:${station}:${v.d}`, LETTER[station], 3)
  const q = await t.one('insert into queue (visit_id, branch_id, station, ticket, priority) values ($1,$2,$3,$4,$5) returning id',
    [visitId, v.branch_id, station, ticket, priority ?? v.triage_level ?? (v.type === 'emergency' ? 2 : 4)])
  return q.id as number
}
export const leaveQueue = (t: Tx, visitId: number, station: Station) =>
  t.query(`update queue set status = 'done', finished_at = now() where visit_id = $1 and station = $2 and status in ('waiting','serving')`, [visitId, station])

export interface NewVisit {
  patientId: number; type: 'outpatient' | 'emergency' | 'inpatient' | 'walk_in'; departmentId?: number | null; providerId?: number | null
  coverId?: number | null; complaint?: string | null; arrivalMode?: string | null; triageLevel?: number | null; serviceId?: number | null; station?: Station | null
}
export async function openVisit(t: Tx, ctx: Ctx, b: NewVisit) {
  const p = await t.maybe('select * from patients where id = $1 for update', [b.patientId])
  if (!p) throw notFound('Patient')
  if (p.deceased_at) throw new Refusal('This patient is recorded as deceased.')
  const old = await t.maybe(`select *, arrived_at::date < current_date stale from visits where patient_id = $1 and status = 'open'`, [p.id])
  // An outpatient visit nobody closed on an earlier day must not block today's.
  if (old && old.stale && old.type !== 'inpatient' && old.branch_id === ctx.branchId) await closeVisit(t, ctx, old.id, 'Closed when the patient came back')
  else if (old) throw new Refusal(`This patient already has an open visit (${old.visit_no}).`)
  const cover = b.coverId ? await t.maybe('select *, valid_to < current_date ended from patient_cover where id = $1 and patient_id = $2 and active', [b.coverId, p.id]) : null
  if (b.coverId && !cover) throw notFound('Insurance cover')
  if (cover?.ended) throw new Refusal(`This cover ended on ${cover.valid_to}.`)
  const { seen } = await t.one('select exists (select 1 from visits where patient_id = $1) seen', [p.id])
  const v = await t.one(`insert into visits (visit_no, patient_id, branch_id, type, department_id, provider_id, payer_id, cover_id, is_new, complaint, triage_level, arrival_mode, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`,
    [await nextNumber(t, 'visit', 'V'), p.id, ctx.branchId, b.type, b.departmentId ?? null, b.providerId ?? null, cover?.payer_id ?? null, cover?.id ?? null, !seen, b.complaint ?? null, b.triageLevel ?? null, b.arrivalMode ?? null, ctx.userId])
  await t.query('insert into invoices (invoice_no, visit_id, patient_id, branch_id, payer_id) values ($1,$2,$3,$4,$5)', [await nextNumber(t, 'invoice', 'INV'), v.id, p.id, ctx.branchId, v.payer_id])
  if (b.serviceId) await addCharge(t, ctx, { visitId: v.id, serviceId: b.serviceId })
  if (b.station) await enqueue(t, ctx, v.id, b.station)
  await audit(t, ctx, 'opened visit', 'visit', v.id, { visit: v.visit_no, type: b.type }, p.id)
  return v
}
export async function closeVisit(t: Tx, ctx: Ctx, visitId: number, outcome: string | null) {
  const v = await openVisitById(t, visitId)
  if (await t.maybe(`select 1 from admissions where visit_id = $1 and status = 'admitted'`, [v.id])) throw new Refusal('This patient is still in a bed. Discharge them first.')
  await t.query(`update visits set status = 'closed', closed_at = now(), closed_by = $2, outcome = coalesce($3, outcome) where id = $1`, [v.id, ctx.userId, outcome])
  await t.query(`update queue set status = case when status = 'serving' then 'done' else 'left' end, finished_at = now() where visit_id = $1 and status in ('waiting','serving')`, [v.id])
  await t.query(`update appointments set status = 'completed' where visit_id = $1 and status = 'arrived'`, [v.id])
  await finaliseInvoice(t, ctx, v.id)
  await audit(t, ctx, 'closed visit', 'visit', v.id, { outcome }, v.patient_id)
}

export function visitRoutes(route: Route) {
  route('POST', '/visits', ['frontdesk.edit', 'emergency.edit'], z.object({
    patient_id: id, type: z.enum(['outpatient', 'emergency', 'walk_in']), department_id: opt(id), provider_id: opt(id), cover_id: opt(id), service_id: opt(id),
    complaint: opt(text), arrival_mode: opt(text), triage_level: opt(z.coerce.number().int().min(1).max(5)), station: opt(z.enum(STATIONS)), appointment_id: opt(id),
  }), async (t, b, ctx) => {
    const v = await openVisit(t, ctx, { patientId: b.patient_id, type: b.type, departmentId: b.department_id, providerId: b.provider_id, coverId: b.cover_id, serviceId: b.service_id,
      complaint: b.complaint, arrivalMode: b.arrival_mode, triageLevel: b.triage_level, station: b.station ?? (b.type === 'walk_in' ? null : 'triage') })
    if (b.appointment_id) {
      const a = await t.maybe(`update appointments set status = 'arrived', visit_id = $2 where id = $1 and status = 'booked' and patient_id = $3 returning id`, [b.appointment_id, v.id, b.patient_id])
      if (!a) throw new Refusal('This appointment has already been used or cancelled.')
    }
    return v
  })
  route('GET', '/visits', ['frontdesk.view', 'clinical.view'], z.object({ type: opt(z.string()), status: opt(z.string()), on: opt(day), q: opt(text), ...page }), async (t, b, ctx) => {
    const where = `v.branch_id = $1 and ($2::text is null or v.type = $2) and ($3::text is null or v.status = $3) and ($4::date is null or v.arrived_at::date = $4)
      and ($5::text is null or ${PATIENT_NAME} ilike '%' || $5 || '%' or p.mrn ilike '%' || $5 || '%' or v.visit_no ilike '%' || $5 || '%')`
    const p = [ctx.branchId, b.type ?? null, b.status ?? null, b.on ?? null, b.q ?? null]
    return {
      total: (await t.one(`select count(*) n from visits v join patients p on p.id = v.patient_id where ${where}`, p)).n,
      rows: await t.query(`select v.*, ${PATIENT}, d.name department, py.name payer_name, u.full_name provider from visits v join patients p on p.id = v.patient_id
        left join departments d on d.id = v.department_id left join payers py on py.id = v.payer_id left join users u on u.id = v.provider_id
        where ${where} order by v.status desc, v.triage_level nulls last, v.arrived_at desc limit $6 offset $7`, [...p, b.size, (b.page - 1) * b.size]),
    }
  })
  route('POST', '/visits/:id/close', ['frontdesk.edit', 'clinical.edit'], z.object({ id, outcome: opt(text) }), (t, b, ctx) => closeVisit(t, ctx, b.id, b.outcome ?? null))
  route('POST', '/visits/:id/triage', ['clinical.edit', 'emergency.edit'], z.object({ id, triage_level: z.coerce.number().int().min(1).max(5), station: opt(z.enum(STATIONS)) }), async (t, b, ctx) => {
    const v = await openVisitById(t, b.id)
    await t.query('update visits set triage_level = $2 where id = $1', [v.id, b.triage_level])
    await t.query(`update queue set priority = $2 where visit_id = $1 and status in ('waiting','serving')`, [v.id, b.triage_level])
    await leaveQueue(t, v.id, 'triage')
    if (b.station) await enqueue(t, ctx, v.id, b.station, b.triage_level)
    await audit(t, ctx, 'triaged', 'visit', v.id, { level: b.triage_level }, v.patient_id)
  })

  // Queues
  route('GET', '/queue', ['frontdesk.view', 'clinical.view'], z.object({ station: z.enum(STATIONS) }), async (t, b, ctx) => {
    const rows = await t.query(`select q.*, extract(epoch from now() - q.created_at)::int / 60 waited, v.visit_no, v.type visit_type, v.triage_level, v.complaint, v.payer_id, py.name payer_name, i.id invoice_id, s.full_name served_by_name, ${PATIENT}
      from queue q join visits v on v.id = q.visit_id join patients p on p.id = v.patient_id join invoices i on i.visit_id = v.id left join payers py on py.id = v.payer_id left join users s on s.id = q.served_by
      where q.branch_id = $1 and q.station = $2 and q.status in ('waiting','serving') order by q.status, q.priority, q.created_at`, [ctx.branchId, b.station])
    if (ctx.can('billing.view') || ctx.can('frontdesk.view')) for (const r of rows) r.balance = (await invoiceTotals(t, r.invoice_id)).balance
    return rows
  })
  route('GET', '/queue/counts', ['frontdesk.view', 'clinical.view'], none, (t, _b, ctx) =>
    t.query(`select station, count(*) filter (where status = 'waiting') waiting, count(*) filter (where status = 'serving') serving,
      coalesce(max(extract(epoch from now() - created_at)) filter (where status = 'waiting'), 0)::int / 60 longest from queue where branch_id = $1 and status in ('waiting','serving') group by station`, [ctx.branchId]))
  route('POST', '/queue', ['frontdesk.edit', 'clinical.edit', 'laboratory.edit', 'pharmacy.edit', 'radiology.edit'], z.object({ visit_id: id, station: z.enum(STATIONS), leave: opt(z.enum(STATIONS)) }), async (t, b, ctx) => {
    await openVisitById(t, b.visit_id)
    if (b.leave) await leaveQueue(t, b.visit_id, b.leave)
    return { id: await enqueue(t, ctx, b.visit_id, b.station) }
  })
  route('POST', '/queue/:id/:act', ['frontdesk.edit', 'clinical.edit', 'laboratory.edit', 'pharmacy.edit', 'radiology.edit', 'billing.collect'], z.object({ id, act: z.enum(['call', 'done', 'left', 'back']), room: opt(text) }), async (t, b, ctx) => {
    const set = { call: `status = 'serving', called_at = now(), served_by = $2, room = $3`, done: `status = 'done', finished_at = now()`, left: `status = 'left', finished_at = now()`, back: `status = 'waiting', called_at = null, served_by = null` }[b.act]
    const q = await t.maybe(`update queue set ${set} where id = $1 and status in ('waiting','serving') returning *`, b.act === 'call' ? [b.id, ctx.userId, b.room ?? null] : [b.id])
    if (!q) throw new Refusal('This patient is no longer in the queue.')
    return q
  })
  // The waiting-room screen shows ticket numbers only, never names.
  route('GET', '/queue/board', 'frontdesk.view', none, async (t, _b, ctx) => ({
    calling: await t.query(`select ticket, station, room, called_at from queue where branch_id = $1 and status = 'serving' and called_at > now() - interval '2 hours' order by called_at desc limit 8`, [ctx.branchId]),
    waiting: await t.query(`select station, json_agg(ticket order by priority, created_at) tickets from queue where branch_id = $1 and status = 'waiting' group by station order by station`, [ctx.branchId]),
  }))

  // Appointments
  const clash = async (t: Tx, providerId: number, startsAt: string, minutes: number, except = 0) => {
    await t.query('select id from users where id = $1 for update', [providerId])
    const hit = await t.maybe(`select to_char(starts_at, 'HH24:MI') at from appointments where provider_id = $1 and id <> $4 and status in ('booked','arrived')
      and starts_at < $2::timestamptz + make_interval(mins => $3) and starts_at + make_interval(mins => minutes) > $2::timestamptz limit 1`, [providerId, startsAt, minutes, except])
    if (hit) throw new Refusal(`This clinician already has an appointment at ${hit.at}.`, 409, { fields: { starts_at: 'Choose another time' } })
  }
  const booking = z.object({ provider_id: opt(id), department_id: opt(id), starts_at: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Use a date and time'), minutes: z.coerce.number().int().min(5).max(480).default(20), reason: opt(text) })
  route('GET', '/appointments', 'frontdesk.view', z.object({ from: day, to: day, provider_id: opt(id) }), (t, b, ctx) =>
    t.query(`select a.*, ${PATIENT}, u.full_name provider, d.name department from appointments a join patients p on p.id = a.patient_id left join users u on u.id = a.provider_id left join departments d on d.id = a.department_id
      where a.branch_id = $1 and a.starts_at::date between $2 and $3 and ($4::bigint is null or a.provider_id = $4) order by a.starts_at`, [ctx.branchId, b.from, b.to, b.provider_id ?? null]))
  route('POST', '/appointments', 'frontdesk.edit', booking.extend({ patient_id: id }), async (t, b, ctx) => {
    const { past } = await t.one(`select $1::timestamptz < now() - interval '5 minutes' past`, [b.starts_at])
    if (past) throw new Refusal('Choose a time in the future.', 400, { fields: { starts_at: 'In the past' } })
    if (b.provider_id) await clash(t, b.provider_id, b.starts_at, b.minutes)
    const a = await t.one(`insert into appointments (patient_id, provider_id, department_id, branch_id, starts_at, minutes, reason, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [b.patient_id, b.provider_id ?? null, b.department_id ?? null, ctx.branchId, b.starts_at, b.minutes, b.reason ?? null, ctx.userId])
    await audit(t, ctx, 'booked', 'appointment', a.id, undefined, b.patient_id)
    return a
  })
  route('PATCH', '/appointments/:id', 'frontdesk.edit', booking.extend({ id }), async (t, b, ctx) => {
    if (b.provider_id) await clash(t, b.provider_id, b.starts_at, b.minutes, b.id)
    const a = await t.maybe(`update appointments set provider_id = $2, department_id = $3, starts_at = $4, minutes = $5, reason = $6 where id = $1 and status = 'booked' returning *`, [b.id, b.provider_id ?? null, b.department_id ?? null, b.starts_at, b.minutes, b.reason ?? null])
    if (!a) throw new Refusal('Only booked appointments can be moved.')
    await audit(t, ctx, 'moved', 'appointment', a.id, undefined, a.patient_id)
    return a
  })
  route('POST', '/appointments/:id/:act', 'frontdesk.edit', z.object({ id, act: z.enum(['cancel', 'missed']) }), async (t, b, ctx) => {
    const a = await t.maybe(`update appointments set status = $2 where id = $1 and status = 'booked' returning *`, [b.id, b.act === 'cancel' ? 'cancelled' : 'missed'])
    if (!a) throw new Refusal('This appointment has already been used or cancelled.')
    await audit(t, ctx, b.act === 'cancel' ? 'cancelled' : 'marked missed', 'appointment', a.id, undefined, a.patient_id)
  })
}
