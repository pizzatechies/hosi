import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, need, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { openVisitById, PATIENT } from './visits.ts'

export const GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'] as const
type Group = (typeof GROUPS)[number]
const abo = (g: Group) => g.slice(0, -1), pos = (g: Group) => g.endsWith('+')
/** Red cells: the unit must not carry an A, B or D antigen the patient lacks. Plasma is the reverse for A and B. Whole blood needs the same ABO group. */
export function compatible(component: string, unit: Group, patient: Group) {
  const within = (a: string, b: string) => [...a.replace('O', '')].every((x) => b.includes(x))
  const rh = !pos(unit) || pos(patient)
  if (component === 'red_cells') return within(abo(unit), abo(patient)) && rh
  if (component === 'whole_blood') return abo(unit) === abo(patient) && rh
  return within(abo(patient), abo(unit))
}
const component = z.enum(['whole_blood', 'red_cells', 'plasma', 'platelets'])
const TESTS = ['hiv', 'hepatitis_b', 'hepatitis_c', 'syphilis'] as const

export async function issueBlood(t: Tx, ctx: Ctx, requestId: number, unitIds: number[], recipient: Group, crossmatched: boolean) {
  const r = await t.maybe('select * from blood_requests where id = $1 and branch_id = $2 for update', [requestId, ctx.branchId]); if (!r) throw notFound('Request')
  if (r.status !== 'requested') throw new Refusal(`This request is already ${r.status}.`)
  // In an emergency there may be no time to crossmatch. Only O negative red cells may go out that way.
  const rushed = !crossmatched && r.priority === 'emergency' && r.component === 'red_cells'
  if (!crossmatched && !rushed) throw new Refusal('Confirm that the crossmatch was done and is compatible.', 400)
  const p = await t.one('select blood_group from patients where id = $1', [r.patient_id])
  if (p.blood_group && p.blood_group !== recipient) throw new Refusal(`The patient's record says ${p.blood_group}, but the sample says ${recipient}. Stop and test a new sample.`)
  const { n } = await t.one('select count(*) n from blood_issues where request_id = $1', [r.id])
  if (!unitIds.length || n + unitIds.length > r.units) throw new Refusal(`Choose up to ${r.units - n} units.`, 400)
  for (const u of unitIds) {
    const unit = await t.maybe('select *, expires_on < current_date expired from blood_units where id = $1 and branch_id = $2 for update', [u, ctx.branchId]); if (!unit) throw notFound('Blood unit')
    if (unit.status !== 'available') throw new Refusal(`Unit ${unit.unit_no} is ${unit.status}, so it cannot be issued.`)
    if (unit.expired) throw new Refusal(`Unit ${unit.unit_no} has expired.`)
    if (unit.component !== r.component) throw new Refusal(`Unit ${unit.unit_no} is ${unit.component.replace('_', ' ')}, not ${r.component.replace('_', ' ')}.`)
    if (rushed && unit.blood_group !== 'O-') throw new Refusal('Without a crossmatch, only O- red cells can be issued.')
    if (!compatible(unit.component, unit.blood_group, recipient)) throw new Refusal(`Unit ${unit.unit_no} is ${unit.blood_group} and is not compatible with ${recipient}.`)
    await t.query(`update blood_units set status = 'issued' where id = $1`, [unit.id])
    await t.query('insert into blood_issues (request_id, unit_id, recipient_group, issued_by) values ($1,$2,$3,$4)', [r.id, unit.id, recipient, ctx.userId])
  }
  if (!p.blood_group) await t.query('update patients set blood_group = $2 where id = $1', [r.patient_id, recipient])
  if (n + unitIds.length === r.units) await t.query(`update blood_requests set status = 'issued' where id = $1`, [r.id])
  await audit(t, ctx, 'issued blood', 'blood request', r.id, { units: unitIds, recipient, crossmatched }, r.patient_id)
}

export function bloodRoutes(route: Route) {
  route('GET', '/blood/units', 'bloodbank.view', z.object({ status: opt(z.string()), ...page }), async (t, b, ctx) => ({
    total: (await t.one('select count(*) n from blood_units where branch_id = $1 and ($2::text is null or status = $2)', [ctx.branchId, b.status ?? null])).n,
    summary: await t.query(`select blood_group, component, count(*) n from blood_units where branch_id = $1 and status = 'available' and expires_on >= current_date group by 1, 2`, [ctx.branchId]),
    rows: await t.query('select *, expires_on < current_date expired from blood_units where branch_id = $1 and ($2::text is null or status = $2) order by expires_on, id limit $3 offset $4', [ctx.branchId, b.status ?? null, b.size, (b.page - 1) * b.size]),
  }))
  route('POST', '/blood/units', 'bloodbank.edit', z.object({ unit_no: need, blood_group: z.enum(GROUPS, 'Choose one'), component, volume_ml: opt(z.coerce.number().int().positive()), donor_id: opt(id), source: opt(text), collected_on: day, expires_on: day }), async (t, b, ctx) => {
    if (b.expires_on <= b.collected_on) throw new Refusal('The expiry must be after the collection date.', 400, { fields: { expires_on: 'Check this date' } })
    const u = await t.one('insert into blood_units (unit_no, branch_id, blood_group, component, volume_ml, donor_id, source, collected_on, expires_on) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [b.unit_no.toUpperCase(), ctx.branchId, b.blood_group, b.component, b.volume_ml ?? null, b.donor_id ?? null, b.source ?? null, b.collected_on, b.expires_on])
    await audit(t, ctx, 'added', 'blood unit', u.id)
    return u
  })
  route('POST', '/blood/units/:id/screen', 'bloodbank.issue', z.object({ id, ...Object.fromEntries(TESTS.map((x) => [x, z.enum(['negative', 'positive'], 'Choose one')])) as Record<(typeof TESTS)[number], z.ZodEnum<{ negative: 'negative'; positive: 'positive' }>> }), async (t, b, ctx) => {
    const ok = TESTS.every((x) => b[x] === 'negative')
    const u = await t.maybe(`update blood_units set status = $2, screened_by = $3, screened_at = now(), screening = $4, discard_reason = $5 where id = $1 and status = 'untested' returning id`,
      [b.id, ok ? 'available' : 'discarded', ctx.userId, JSON.stringify(Object.fromEntries(TESTS.map((x) => [x, b[x]]))), ok ? null : 'Positive screening test'])
    if (!u) throw new Refusal('This unit has already been screened.')
    await audit(t, ctx, ok ? 'screened, safe' : 'screened, discarded', 'blood unit', b.id)
    return { status: ok ? 'available' : 'discarded' }
  })
  route('POST', '/blood/units/:id/discard', 'bloodbank.issue', z.object({ id, reason: need }), async (t, b, ctx) => {
    if (!await t.maybe(`update blood_units set status = 'discarded', discard_reason = $2 where id = $1 and status in ('untested','available') returning id`, [b.id, b.reason])) throw new Refusal('This unit has already left the store.')
    await audit(t, ctx, 'discarded', 'blood unit', b.id, { reason: b.reason })
  })
  route('GET', '/blood/requests', 'bloodbank.view', z.object({ status: opt(z.string()) }), (t, b, ctx) => t.query(`select r.*, ${PATIENT}, p.blood_group, u.full_name by_name, v.visit_no, (select coalesce(json_agg(json_build_object('id', x.id, 'unit_no', bu.unit_no, 'blood_group', bu.blood_group, 'issued_at', x.issued_at, 'reaction', x.reaction) order by x.id), '[]') from blood_issues x join blood_units bu on bu.id = x.unit_id where x.request_id = r.id) issued
    from blood_requests r join patients p on p.id = r.patient_id join visits v on v.id = r.visit_id left join users u on u.id = r.requested_by where r.branch_id = $1 and ($2::text is null or r.status = $2) order by (r.status = 'requested') desc, r.id desc limit 200`, [ctx.branchId, b.status ?? null]))
  route('POST', '/visits/:id/blood', 'clinical.prescribe', z.object({ id, component, units: z.coerce.number().int().min(1).max(20), indication: need, priority: z.enum(['routine', 'urgent', 'emergency']).default('routine') }), async (t, b, ctx) => {
    const v = await openVisitById(t, b.id)
    const r = await t.one('insert into blood_requests (request_no, visit_id, patient_id, branch_id, component, units, indication, priority, requested_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [await nextNumber(t, 'blood request', 'BLD'), v.id, v.patient_id, v.branch_id, b.component, b.units, b.indication, b.priority, ctx.userId])
    await audit(t, ctx, 'requested blood', 'visit', v.id, { request: r.request_no }, v.patient_id)
    return r
  })
  route('GET', '/blood/requests/:id/matches', 'bloodbank.view', z.object({ id, group: z.enum(GROUPS) }), async (t, b, ctx) => {
    const r = await t.maybe('select * from blood_requests where id = $1', [b.id]); if (!r) throw notFound('Request')
    const units = await t.query(`select * from blood_units where branch_id = $1 and component = $2 and status = 'available' and expires_on >= current_date order by expires_on`, [ctx.branchId, r.component])
    return units.filter((u) => compatible(u.component, u.blood_group, b.group)).sort((a, z) => Number(z.blood_group === b.group) - Number(a.blood_group === b.group))
  })
  route('POST', '/blood/requests/:id/issue', 'bloodbank.issue', z.object({ id, unit_ids: z.array(id).max(20), recipient_group: z.enum(GROUPS, 'Choose one'), crossmatched: z.boolean().default(false) }), (t, b, ctx) => issueBlood(t, ctx, b.id, b.unit_ids, b.recipient_group, b.crossmatched))
  route('POST', '/blood/requests/:id/cancel', ['clinical.prescribe', 'bloodbank.issue'], byId, async (t, b, ctx) => {
    if (!await t.maybe(`update blood_requests set status = 'cancelled' where id = $1 and status = 'requested' returning id`, [b.id])) throw new Refusal('This request is already closed.')
    await audit(t, ctx, 'cancelled', 'blood request', b.id)
  })
  route('POST', '/blood/issues/:id/reaction', ['clinical.edit', 'bloodbank.edit'], z.object({ id, reaction: need }), async (t, b, ctx) => {
    await t.query('update blood_issues set reaction = $2 where id = $1', [b.id, b.reaction])
    await audit(t, ctx, 'recorded reaction', 'blood issue', b.id, b)
  })
}
