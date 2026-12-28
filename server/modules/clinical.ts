import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, id, need, opt, text, type Route } from '../core/api.ts'
import { audit, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { leaveQueue, enqueue, openVisitById, PATIENT, STATIONS } from './visits.ts'
import { invoiceTotals } from './billing.ts'

export interface Vitals { temperature?: number; pulse?: number; respiration?: number; systolic?: number; spo2?: number; on_oxygen?: boolean; avpu?: string }
/** NEWS2 (Royal College of Physicians, 2017), oxygen scale 1. Returns null unless every part was measured. */
export function news2(v: Vitals): number | null {
  if ([v.temperature, v.pulse, v.respiration, v.systolic, v.spo2, v.avpu].some((x) => x == null)) return null
  const at = (n: number, steps: [number, number][], last: number) => steps.find(([max]) => n <= max)?.[1] ?? last
  return at(v.respiration!, [[8, 3], [11, 1], [20, 0], [24, 2]], 3)
    + at(v.spo2!, [[91, 3], [93, 2], [95, 1]], 0)
    + (v.on_oxygen ? 2 : 0)
    + at(v.systolic!, [[90, 3], [100, 2], [110, 1], [219, 0]], 3)
    + at(v.pulse!, [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2]], 3)
    + (v.avpu === 'alert' ? 0 : 3)
    + at(v.temperature!, [[35, 3], [36, 1], [38, 0], [39, 1]], 2)
}

const num = (min: number, max: number) => opt(z.coerce.number().min(min, `At least ${min}`).max(max, `At most ${max}`))
const int = (min: number, max: number) => opt(z.coerce.number().int('Use a whole number').min(min, `At least ${min}`).max(max, `At most ${max}`))
const vitals = z.object({
  temperature: num(25, 45), pulse: int(0, 300), respiration: int(0, 120), systolic: int(0, 320), diastolic: int(0, 220), spo2: int(0, 100), on_oxygen: z.boolean().default(false),
  avpu: opt(z.enum(['alert', 'confused', 'voice', 'pain', 'unresponsive'])), weight_kg: num(0.2, 400), height_cm: num(20, 250), glucose: num(0, 60), pain: int(0, 10), muac_cm: num(5, 60), notes: opt(text),
})
export async function recordVitals(t: Tx, ctx: Ctx, visitId: number, input: z.input<typeof vitals>) {
  const v = await openVisitById(t, visitId), b: any = vitals.parse(input)
  if (b.systolic && b.diastolic && b.diastolic >= b.systolic) throw new Refusal('Check the blood pressure.', 400, { fields: { diastolic: 'Must be lower than systolic' } })
  if (Object.entries(b).every(([k, x]) => k === 'on_oxygen' || x == null)) throw new Refusal('Enter at least one measurement.', 400)
  // NEWS2 is validated for people aged 16 and over who are not pregnant.
  const { applies } = await t.one(`select age(p.dob) >= interval '16 years' and not exists (select 1 from pregnancies g where g.patient_id = p.id and g.status = 'active') applies from patients p where id = $1`, [v.patient_id])
  const cols = ['temperature', 'pulse', 'respiration', 'systolic', 'diastolic', 'spo2', 'on_oxygen', 'avpu', 'weight_kg', 'height_cm', 'glucose', 'pain', 'muac_cm', 'notes']
  const row = await t.one(`insert into vitals (visit_id, patient_id, taken_by, news2, ${cols.join(', ')}) values ($1,$2,$3,$4,${cols.map((_, i) => `$${i + 5}`).join(',')}) returning *`,
    [v.id, v.patient_id, ctx.userId, applies ? news2(b) : null, ...cols.map((c) => b[c] ?? null)])
  await audit(t, ctx, 'recorded vitals', 'visit', v.id, undefined, v.patient_id)
  return row
}

export const NOTE_KINDS: Record<string, string[]> = {
  consultation: ['Presenting complaint', 'History', 'Examination', 'Assessment', 'Plan'],
  progress: ['Progress', 'Examination', 'Plan'],
  nursing: ['Nursing note', 'Care given', 'Handover'],
  discharge: ['Reason for admission', 'Course in hospital', 'Condition at discharge', 'Medicines to take home', 'Follow-up'],
  procedure: ['Procedure', 'Findings', 'Aftercare'],
  referral: ['Referred to', 'Reason', 'Summary', 'Treatment given'],
}
async function saveNote(t: Tx, ctx: Ctx, b: { visit_id: number; kind: string; sections: Record<string, string>; id?: number; sign: boolean; amends_id?: number }) {
  const order = NOTE_KINDS[b.kind] ?? [], place = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length)
  const sections = Object.fromEntries(Object.entries(b.sections).map(([k, v]) => [k, v.trim()] as const).filter(([, v]) => v).sort(([x], [y]) => place(x) - place(y)))
  if (!Object.keys(sections).length) throw new Refusal('Write something before saving.', 400)
  if (b.kind !== 'nursing' && !ctx.can('clinical.prescribe') && b.sign) throw new Refusal('Your role can only sign nursing notes.', 403)
  let row
  if (b.id) {
    const old = await t.maybe('select * from notes where id = $1 for update', [b.id])
    if (!old) throw notFound('Note')
    if (old.status === 'signed') throw new Refusal('Signed notes cannot be changed. Add an amendment.')
    if (old.author_id !== ctx.userId) throw new Refusal('Only the author can change a draft.', 403)
    row = await t.one(`update notes set sections = $2, updated_at = now(), status = $3, signed_at = case when $3 = 'signed' then now() end where id = $1 returning *`, [b.id, JSON.stringify(sections), b.sign ? 'signed' : 'draft'])
  } else {
    const v = await t.maybe('select * from visits where id = $1', [b.visit_id]); if (!v) throw notFound('Visit')
    if (v.status !== 'open' && !b.amends_id) throw new Refusal('This visit is closed. You can still amend its signed notes.')
    if (b.amends_id && !await t.maybe(`select 1 from notes where id = $1 and visit_id = $2 and status = 'signed'`, [b.amends_id, v.id])) throw notFound('Note to amend')
    row = await t.one(`insert into notes (visit_id, patient_id, kind, sections, status, signed_at, amends_id, author_id) values ($1,$2,$3,$4,$5,case when $5 = 'signed' then now() end,$6,$7) returning *`,
      [v.id, v.patient_id, b.kind, JSON.stringify(sections), b.sign ? 'signed' : 'draft', b.amends_id ?? null, ctx.userId])
  }
  await audit(t, ctx, b.sign ? 'signed note' : 'saved draft note', 'visit', row.visit_id, { note: row.id, kind: row.kind }, row.patient_id)
  return row
}

export function clinicalRoutes(route: Route) {
  route('GET', '/visits/:id', ['clinical.view', 'frontdesk.view'], byId, async (t, { id: vid }, ctx) => {
    const v = await t.maybe(`select v.*, ${PATIENT}, p.blood_group, p.sha_number, p.deceased_at, d.name department, u.full_name provider, py.name payer_name, i.id invoice_id, i.invoice_no,
        a.id admission_id, a.admission_no, a.status admission_status, a.admitted_at, a.diet, a.discharge_type, a.reason admission_reason, (select w.name || ' ' || b.label from beds b join wards w on w.id = b.ward_id where b.id = a.bed_id) bed
      from visits v join patients p on p.id = v.patient_id left join departments d on d.id = v.department_id left join users u on u.id = v.provider_id left join payers py on py.id = v.payer_id
      left join invoices i on i.visit_id = v.id left join admissions a on a.visit_id = v.id where v.id = $1`, [vid])
    if (!v) throw notFound('Visit')
    await audit(t, ctx, 'opened visit record', 'visit', vid, undefined, v.patient_id)
    const base = { ...v, bill: await invoiceTotals(t, v.invoice_id), queue: await t.query(`select * from queue where visit_id = $1 order by id`, [vid]) }
    if (!ctx.can('clinical.view')) return { ...base, clinical: false }
    return {
      ...base, clinical: true,
      conditions: await t.query('select * from patient_conditions where patient_id = $1 and active order by id', [v.patient_id]),
      vitals: await t.query('select x.*, u.full_name by_name from vitals x left join users u on u.id = x.taken_by where visit_id = $1 order by taken_at desc, x.id desc limit 200', [vid]),
      notes: await t.query('select n.*, u.full_name author, u.title author_title from notes n join users u on u.id = n.author_id where visit_id = $1 order by n.id desc', [vid]),
      diagnoses: await t.query('select g.*, u.full_name by_name from diagnoses g left join users u on u.id = g.recorded_by where visit_id = $1 and removed_at is null order by is_primary desc, g.id', [vid]),
      orders: await t.query(`select o.*, s.name service, s.code, u.full_name ordered_by_name, r.findings, r.impression, ru.full_name reported_by_name,
          case when o.status = 'verified' then (select json_agg(json_build_object('name', l.name, 'value', l.value, 'unit', l.unit, 'low', l.low, 'high', l.high, 'flag', l.flag) order by la.sort, l.id) from lab_results l join lab_analytes la on la.id = l.analyte_id where l.order_id = o.id) end results
        from orders o join services s on s.id = o.service_id left join users u on u.id = o.ordered_by left join imaging_reports r on r.order_id = o.id and o.status = 'verified' left join users ru on ru.id = r.reported_by where o.visit_id = $1 order by o.id desc`, [vid]),
      prescriptions: await t.query(`select x.*, r.rx_no, r.created_at, r.status rx_status, u.full_name prescriber from prescription_items x join prescriptions r on r.id = x.prescription_id left join users u on u.id = r.prescriber_id where r.visit_id = $1 order by x.id desc`, [vid]),
      blood: await t.query('select * from blood_requests where visit_id = $1 order by id desc', [vid]),
      rounds: v.admission_id ? await t.query('select m.*, u.full_name by_name from medication_rounds m left join users u on u.id = m.given_by where admission_id = $1 order by given_at desc limit 300', [v.admission_id]) : [],
    }
  })
  route('POST', '/visits/:id/vitals', ['clinical.edit', 'emergency.edit'], vitals.extend({ id, triage_level: opt(z.coerce.number().int().min(1).max(5)), station: opt(z.enum(STATIONS)), complaint: opt(text) }), async (t, b, ctx) => {
    const row = await recordVitals(t, ctx, b.id, b as any)
    if (b.complaint) await t.query('update visits set complaint = $2 where id = $1', [b.id, b.complaint])
    if (b.triage_level) await t.query('update visits set triage_level = $2 where id = $1', [b.id, b.triage_level])
    if (b.station) { await leaveQueue(t, b.id, 'triage'); await enqueue(t, ctx, b.id, b.station, b.triage_level) }
    return row
  })
  route('POST', '/visits/:id/notes', 'clinical.edit', z.object({ id, note_id: opt(id), kind: z.enum(Object.keys(NOTE_KINDS) as [string]), sections: z.record(z.string().max(100), z.string().max(20000)), sign: z.boolean().default(false), amends_id: opt(id) }),
    (t, b, ctx) => saveNote(t, ctx, { visit_id: b.id, id: b.note_id, kind: b.kind, sections: b.sections, sign: b.sign, amends_id: b.amends_id }))
  route('POST', '/visits/:id/start', 'clinical.edit', byId, async (t, b, ctx) => {
    const v = await openVisitById(t, b.id)
    await t.query('update visits set provider_id = coalesce(provider_id, $2) where id = $1', [v.id, ctx.userId])
    await t.query(`update queue set status = 'serving', called_at = now(), served_by = $2 where visit_id = $1 and station = 'consultation' and status = 'waiting'`, [v.id, ctx.userId])
  })
  route('GET', '/icd', 'clinical.view', z.object({ q: opt(text) }), (t, b) => t.query(`select * from icd_codes where $1::text is null or name ilike '%' || $1 || '%' or code ilike $1 || '%' order by (code ilike $1 || '%') desc, name limit 25`, [b.q ?? null]))
  route('POST', '/visits/:id/diagnoses', 'clinical.prescribe', z.object({ id, icd_code: opt(text), name: opt(text), certainty: z.enum(['provisional', 'confirmed']).default('provisional') }), async (t, b, ctx) => {
    const v = await openVisitById(t, b.id)
    const icd = b.icd_code ? await t.maybe('select * from icd_codes where code = $1', [b.icd_code]) : null
    const name = icd?.name ?? b.name
    if (!name) throw new Refusal('Choose or type a diagnosis.', 400, { fields: { name: 'Fill this in' } })
    const { n } = await t.one('select count(*) n from diagnoses where visit_id = $1 and removed_at is null', [v.id])
    const g = await t.one('insert into diagnoses (visit_id, patient_id, icd_code, name, certainty, is_primary, recorded_by) values ($1,$2,$3,$4,$5,$6,$7) returning *', [v.id, v.patient_id, icd?.code ?? null, name, b.certainty, n === 0, ctx.userId])
    await audit(t, ctx, 'added diagnosis', 'visit', v.id, { name }, v.patient_id)
    return g
  })
  route('POST', '/diagnoses/:id/:act', 'clinical.prescribe', z.object({ id, act: z.enum(['remove', 'confirm', 'primary']) }), async (t, b, ctx) => {
    const g = await t.maybe('select * from diagnoses where id = $1 and removed_at is null', [b.id]); if (!g) throw notFound('Diagnosis')
    if (b.act === 'remove') await t.query('update diagnoses set removed_at = now(), removed_by = $2 where id = $1', [g.id, ctx.userId])
    if (b.act === 'confirm') await t.query(`update diagnoses set certainty = 'confirmed' where id = $1`, [g.id])
    if (b.act === 'primary') await t.query('update diagnoses set is_primary = (id = $2) where visit_id = $1 and removed_at is null', [g.visit_id, g.id])
    await audit(t, ctx, { remove: 'removed diagnosis', confirm: 'confirmed diagnosis', primary: 'set main diagnosis' }[b.act], 'visit', g.visit_id, { name: g.name }, g.patient_id)
  })
}
