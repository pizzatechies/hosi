import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, need, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge, requirePaid, voidChargeFor } from './billing.ts'
import { enqueue, leaveQueue, openVisitById, PATIENT, PATIENT_NAME, type Station } from './visits.ts'

export async function placeOrder(t: Tx, ctx: Ctx, b: { visitId: number; serviceId: number; priority?: string; clinicalInfo?: string | null }) {
  const v = await openVisitById(t, b.visitId)
  const s = await t.maybe('select * from services where id = $1 and active', [b.serviceId]); if (!s) throw notFound('Service')
  if (!['laboratory', 'radiology', 'procedure', 'dental', 'eye', 'ent', 'nursing', 'maternity'].includes(s.category)) throw new Refusal('This service is booked in its own department, not ordered here.')
  if ((s.category === 'laboratory' || s.category === 'radiology') && !ctx.on(s.category)) throw new Refusal('This department is switched off.')
  const dup = await t.maybe(`select order_no from orders where visit_id = $1 and service_id = $2 and status in ('requested','collected','in_progress')`, [v.id, s.id])
  if (dup) throw new Refusal(`${s.name} is already waiting to be done (${dup.order_no}).`)
  const o = await t.one(`insert into orders (order_no, visit_id, patient_id, branch_id, service_id, category, priority, clinical_info, ordered_by, specimen) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
    [await nextNumber(t, 'order', 'ORD'), v.id, v.patient_id, v.branch_id, s.id, s.category, b.priority ?? 'routine', b.clinicalInfo ?? null, ctx.userId, s.specimen])
  await addCharge(t, ctx, { visitId: v.id, serviceId: s.id, source: ['order', o.id] })
  if (['laboratory', 'radiology'].includes(s.category) && v.type !== 'inpatient') await enqueue(t, ctx, v.id, s.category as Station)
  await audit(t, ctx, 'ordered', 'visit', v.id, { order: o.order_no, service: s.name }, v.patient_id)
  return o
}

export async function getOrder(t: Tx, orderId: number, category: string | null, statuses: string[], ctx?: Ctx) {
  const o = await t.maybe('select o.*, s.name service from orders o join services s on s.id = o.service_id where o.id = $1 for update of o', [orderId])
  if (!o || (category && o.category !== category) || (ctx && o.branch_id !== ctx.branchId)) throw notFound('Order')
  if (!statuses.includes(o.status)) throw new Refusal(`This order is already ${o.status.replace('_', ' ')}.`)
  return o
}
async function finishStation(t: Tx, o: any) {
  const left = await t.maybe(`select 1 from orders where visit_id = $1 and category = $2 and status in ('requested') limit 1`, [o.visit_id, o.category])
  if (!left) await leaveQueue(t, o.visit_id, o.category)
}

export async function collect(t: Tx, ctx: Ctx, orderId: number, specimen?: string) {
  const o = await getOrder(t, orderId, 'laboratory', ['requested'], ctx)
  await requirePaid(t, o.visit_id, o.priority === 'stat')
  const no = await nextNumber(t, 'specimen', 'S', 7)
  const row = await t.one(`update orders set status = 'collected', specimen_no = $2, specimen = coalesce($3, specimen), collected_by = $4, collected_at = now(), rejected_reason = null where id = $1 returning *`, [o.id, no, specimen ?? null, ctx.userId])
  await finishStation(t, o)
  await audit(t, ctx, 'collected specimen', 'order', o.id, { specimen: no }, o.patient_id)
  return row
}

export interface Range { sex: string | null; min_age_days: number; max_age_days: number; low: number | null; high: number | null; critical_low: number | null; critical_high: number | null }
/** The narrowest range that fits this person: a sex-specific one wins over a general one. */
export function pickRange(ranges: Range[], sex: string, ageDays: number) {
  return ranges.filter((r) => (!r.sex || r.sex === sex) && ageDays >= r.min_age_days && ageDays <= r.max_age_days)
    .sort((a, b) => Number(!!b.sex) - Number(!!a.sex) || (a.max_age_days - a.min_age_days) - (b.max_age_days - b.min_age_days))[0]
}
export function flag(n: number, r?: Range) {
  if (!r) return null
  if (r.critical_low != null && n <= r.critical_low) return 'critical_low'
  if (r.critical_high != null && n >= r.critical_high) return 'critical_high'
  if (r.low != null && n < r.low) return 'low'
  if (r.high != null && n > r.high) return 'high'
  return null
}
export async function enterResults(t: Tx, ctx: Ctx, orderId: number, values: { analyte_id: number; value: string }[]) {
  const o = await getOrder(t, orderId, 'laboratory', ['collected', 'in_progress', 'resulted'], ctx)
  const p = await t.one('select sex, (current_date - dob) age_days from patients where id = $1', [o.patient_id])
  for (const v of values) {
    const a = await t.maybe('select * from lab_analytes where id = $1 and service_id = $2', [v.analyte_id, o.service_id])
    if (!a) throw notFound('Test part')
    const value = v.value.trim()
    if (!value) { await t.query('delete from lab_results where order_id = $1 and analyte_id = $2', [o.id, a.id]); continue }
    let f: string | null = null, r: Range | undefined
    if (a.kind === 'number') {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) throw new Refusal(`${a.name} must be a number.`, 400, { fields: { [`a${a.id}`]: 'Use a number' } })
      r = pickRange(await t.query<Range>('select * from lab_ranges where analyte_id = $1', [a.id]), p.sex, p.age_days)
      f = flag(n, r)
    } else if (a.kind === 'choice') {
      if (!a.choices?.includes(value)) throw new Refusal(`"${value}" is not a choice for ${a.name}.`, 400)
      if (a.abnormal_choices?.includes(value)) f = 'abnormal'
    }
    await t.query(`insert into lab_results (order_id, analyte_id, name, value, unit, low, high, flag, entered_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict (order_id, analyte_id) do update set value = excluded.value, low = excluded.low, high = excluded.high, flag = excluded.flag, entered_by = excluded.entered_by, entered_at = now()`,
      [o.id, a.id, a.name, value, a.unit, r?.low ?? null, r?.high ?? null, f, ctx.userId])
  }
  const { missing, n } = await t.one(`select count(*) filter (where r.id is null) missing, count(r.id) n from lab_analytes a left join lab_results r on r.analyte_id = a.id and r.order_id = $1 where a.service_id = $2 and a.active`, [o.id, o.service_id])
  const status = n === 0 ? 'collected' : missing ? 'in_progress' : 'resulted'
  await t.query('update orders set status = $2, performed_by = $3, performed_at = now() where id = $1', [o.id, status, ctx.userId])
  await audit(t, ctx, 'entered results', 'order', o.id, undefined, o.patient_id)
  return { status }
}
export async function verifyResults(t: Tx, ctx: Ctx, orderId: number) {
  const o = await getOrder(t, orderId, 'laboratory', ['resulted', 'in_progress'], ctx)
  await t.query(`update orders set status = 'verified', verified_by = $2, verified_at = now() where id = $1`, [o.id, ctx.userId])
  await audit(t, ctx, 'released results', 'order', o.id, undefined, o.patient_id)
  await returnToDoctor(t, ctx, o)
}
/** When everything an outpatient was waiting for is back, they rejoin the consultation queue. */
async function returnToDoctor(t: Tx, ctx: Ctx, o: any) {
  const v = await t.one('select * from visits where id = $1', [o.visit_id])
  if (v.status !== 'open' || !['outpatient', 'emergency'].includes(v.type)) return
  const waiting = await t.maybe(`select 1 from orders where visit_id = $1 and category in ('laboratory','radiology') and status in ('requested','collected','in_progress','resulted') limit 1`, [v.id])
  if (!waiting) await enqueue(t, ctx, v.id, 'consultation')
}

export function orderRoutes(route: Route) {
  route('POST', '/visits/:id/orders', 'clinical.prescribe', z.object({ id, service_ids: z.array(id).min(1, 'Choose at least one').max(40), priority: z.enum(['routine', 'urgent', 'stat']).default('routine'), clinical_info: opt(text) }), async (t, b, ctx) => {
    const out = []
    for (const s of new Set(b.service_ids)) out.push(await placeOrder(t, ctx, { visitId: b.id, serviceId: s, priority: b.priority, clinicalInfo: b.clinical_info }))
    return out
  })
  route('POST', '/orders/:id/cancel', ['clinical.prescribe', 'laboratory.edit', 'radiology.edit'], z.object({ id, reason: need }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, null, ['requested'], ctx)
    await t.query(`update orders set status = 'cancelled', cancelled_reason = $2 where id = $1`, [o.id, b.reason])
    await voidChargeFor(t, ctx, ['order', o.id], `Order cancelled: ${b.reason}`)
    await finishStation(t, o)
    await audit(t, ctx, 'cancelled order', 'visit', o.visit_id, { order: o.order_no, reason: b.reason }, o.patient_id)
  })
  // Procedures done in the consulting or treatment room.
  route('POST', '/orders/:id/done', 'clinical.edit', z.object({ id, outcome: opt(text) }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, null, ['requested'], ctx)
    if (['laboratory', 'radiology'].includes(o.category)) throw new Refusal('This is completed by its department.')
    await requirePaid(t, o.visit_id, o.priority === 'stat')
    await t.query(`update orders set status = 'done', performed_by = $2, performed_at = now(), outcome = $3 where id = $1`, [o.id, ctx.userId, b.outcome ?? null])
    await audit(t, ctx, 'completed procedure', 'visit', o.visit_id, { order: o.order_no }, o.patient_id)
  })

  const LIST = `select o.*, s.name service, s.code, ${PATIENT}, v.visit_no, v.type visit_type, u.full_name ordered_by_name, (select w.name || ' ' || b.label from admissions a join beds b on b.id = a.bed_id join wards w on w.id = b.ward_id where a.visit_id = v.id) bed,
      (select (coalesce(sum(c.amount - c.payer_share),0) - coalesce((select sum(amount) from payments where invoice_id = i.id),0))::bigint from charges c where c.invoice_id = i.id and c.voided_at is null) owes,
      exists (select 1 from lab_results r where r.order_id = o.id and r.flag like 'critical%') critical
    from orders o join services s on s.id = o.service_id join visits v on v.id = o.visit_id join patients p on p.id = o.patient_id join invoices i on i.visit_id = v.id left join users u on u.id = o.ordered_by`
  for (const dep of ['laboratory', 'radiology'] as const) {
    route('GET', `/${dep}/worklist`, `${dep}.view`, z.object({ show: z.enum(['waiting', 'working', 'review', 'released', 'all']).default('waiting'), q: opt(text), on: opt(day), ...page }), async (t, b, ctx) => {
      const st = { waiting: `o.status = 'requested'`, working: `o.status in ('collected','in_progress')`, review: `o.status = 'resulted'`, released: `o.status = 'verified'`, all: 'true' }[b.show]
      const where = `o.branch_id = $1 and o.category = '${dep}' and ${st} and ($2::text is null or ${PATIENT_NAME} ilike '%' || $2 || '%' or p.mrn ilike '%' || $2 || '%' or o.order_no ilike '%' || $2 || '%' or o.specimen_no ilike '%' || $2 || '%') and ($3::date is null or o.ordered_at::date = $3)`
      const p = [ctx.branchId, b.q ?? null, b.on ?? null]
      const rows = await t.query(`${LIST} where ${where} order by ${b.show === 'released' || b.show === 'all' ? 'o.id desc' : `array_position(array['stat','urgent','routine'], o.priority), o.ordered_at`} limit $4 offset $5`, [...p, b.size, (b.page - 1) * b.size])
      if (!ctx.can(`${dep}.edit`)) for (const r of rows) if (r.status !== 'verified') r.critical = null
      return {
        total: (await t.one(`select count(*) n from orders o join patients p on p.id = o.patient_id where ${where}`, p)).n,
        rows,
        counts: await t.one(`select count(*) filter (where status = 'requested') waiting, count(*) filter (where status in ('collected','in_progress')) working, count(*) filter (where status = 'resulted') review from orders where branch_id = $1 and category = '${dep}'`, [ctx.branchId]),
      }
    })
  }
  route('GET', '/orders/:id', ['laboratory.view', 'radiology.view', 'clinical.view'], byId, async (t, b, ctx) => {
    const o = await t.maybe(`${LIST} where o.id = $1`, [b.id]); if (!o) throw notFound('Order')
    // Until a result is released, only the department working on it can see values.
    const show = ['verified', 'done'].includes(o.status) || ctx.can(`${o.category}.edit`)
    await audit(t, ctx, 'opened order', 'order', o.id, undefined, o.patient_id)
    if (!show) return { ...o, critical: false, released: false, analytes: [], report: null, files: [], people: {} }
    return {
      ...o, released: ['verified', 'done'].includes(o.status), analytes: await t.query(`select a.*, r.value, r.flag, r.low, r.high from lab_analytes a left join lab_results r on r.analyte_id = a.id and r.order_id = $1 where a.service_id = $2 and (a.active or r.id is not null) order by a.sort, a.id`, [o.id, o.service_id]),
      report: await t.maybe('select r.*, u.full_name reported_by_name, u.title from imaging_reports r left join users u on u.id = r.reported_by where order_id = $1', [o.id]) ?? null,
      files: await t.query('select id, name, mime, size from files where order_id = $1 order by id', [o.id]),
      people: await t.one(`select (select full_name from users where id = $1) collected, (select full_name from users where id = $2) performed, (select full_name from users where id = $3) verified`, [o.collected_by, o.performed_by, o.verified_by]),
    }
  })
  route('POST', '/orders/:id/collect', 'laboratory.edit', z.object({ id, specimen: opt(text) }), (t, b, ctx) => collect(t, ctx, b.id, b.specimen))
  route('POST', '/orders/:id/reject', 'laboratory.edit', z.object({ id, reason: need }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, 'laboratory', ['collected', 'in_progress'], ctx)
    await t.query('delete from lab_results where order_id = $1', [o.id])
    await t.query(`update orders set status = 'requested', rejected_reason = $2, specimen_no = null, collected_at = null, collected_by = null where id = $1`, [o.id, b.reason])
    await audit(t, ctx, 'rejected specimen', 'order', o.id, { reason: b.reason }, o.patient_id)
  })
  route('POST', '/orders/:id/results', 'laboratory.edit', z.object({ id, values: z.array(z.object({ analyte_id: id, value: z.string().max(2000) })).min(1) }), (t, b, ctx) => enterResults(t, ctx, b.id, b.values))
  route('POST', '/orders/:id/verify', 'laboratory.verify', byId, (t, b, ctx) => verifyResults(t, ctx, b.id))
  route('POST', '/orders/:id/correct', 'laboratory.verify', z.object({ id, reason: need }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, 'laboratory', ['verified'], ctx)
    await audit(t, ctx, 'reopened results for correction', 'order', o.id, { reason: b.reason, before: await t.query('select name, value, flag from lab_results where order_id = $1', [o.id]) }, o.patient_id)
    await t.query(`update orders set status = 'resulted', verified_by = null, verified_at = null where id = $1`, [o.id])
  })
  route('POST', '/orders/:id/perform', 'radiology.edit', z.object({ id, technique: opt(text) }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, 'radiology', ['requested'], ctx)
    await requirePaid(t, o.visit_id, o.priority === 'stat')
    await t.query(`update orders set status = 'in_progress', performed_by = $2, performed_at = now() where id = $1`, [o.id, ctx.userId])
    await finishStation(t, o)
    await audit(t, ctx, 'took images', 'order', o.id, undefined, o.patient_id)
  })
  route('POST', '/orders/:id/report', 'radiology.report', z.object({ id, technique: opt(text), findings: need, impression: need }), async (t, b, ctx) => {
    const o = await getOrder(t, b.id, 'radiology', ['in_progress', 'verified'], ctx)
    const old = await t.maybe('select findings, impression from imaging_reports where order_id = $1', [o.id])
    await t.query(`insert into imaging_reports (order_id, technique, findings, impression, reported_by) values ($1,$2,$3,$4,$5)
      on conflict (order_id) do update set technique = excluded.technique, findings = excluded.findings, impression = excluded.impression, reported_by = excluded.reported_by, reported_at = now()`, [o.id, b.technique ?? null, b.findings, b.impression, ctx.userId])
    await t.query(`update orders set status = 'verified', verified_by = $2, verified_at = now() where id = $1`, [o.id, ctx.userId])
    await audit(t, ctx, old ? 'corrected report' : 'reported', 'order', o.id, old ? { before: old } : undefined, o.patient_id)
    if (!old) await returnToDoctor(t, ctx, o)
  })
}
