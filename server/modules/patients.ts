import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, need, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { allRegisters } from '../registers/index.ts'
import { PATIENT_NAME } from './visits.ts'

const person = z.object({
  first_name: need, middle_name: opt(text), last_name: need, sex: z.enum(['female', 'male', 'intersex'], 'Choose one'), dob: opt(day), age: opt(z.coerce.number().min(0).max(130)),
  national_id: opt(text), sha_number: opt(text), phone: opt(z.string().trim().regex(/^\+?[\d\s-]{7,20}$/, 'Use digits only, like 0712345678')), alt_phone: opt(text), email: opt(z.email('Not a valid email address')),
  address: opt(text), county: opt(text), subcounty: opt(text), village: opt(text), occupation: opt(text), marital_status: opt(text),
  nok_name: opt(text), nok_relationship: opt(text), nok_phone: opt(text), blood_group: opt(z.enum(['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'])), notes: opt(text),
})
export type NewPatient = z.input<typeof person> & { mother_id?: number }

/** Without a birth date, an age gives 1 July of the likely year, marked as an estimate. */
async function birthDate(t: Tx, b: { dob?: string; age?: number }) {
  if (b.dob) {
    const { bad } = await t.one(`select $1::date > current_date or $1::date < current_date - interval '130 years' bad`, [b.dob])
    if (bad) throw new Refusal('Check the date of birth.', 400, { fields: { dob: 'Not a possible date' } })
    return { dob: b.dob, dob_estimated: false }
  }
  if (b.age == null) throw new Refusal('Give the date of birth, or an age if it is not known.', 400, { fields: { dob: 'Give this or an age' } })
  const { d } = await t.one(`select case when $1::numeric < 1 then current_date - ($1::numeric * 365)::int
    else (select case when x > current_date then (x - interval '1 year')::date else x end from (select make_date(extract(year from current_date)::int - $1::numeric::int, 7, 1) x) y) end d`, [b.age])
  return { dob: d as string, dob_estimated: true }
}
const FIELDS = ['first_name', 'middle_name', 'last_name', 'sex', 'national_id', 'sha_number', 'phone', 'alt_phone', 'email', 'address', 'county', 'subcounty', 'village', 'occupation', 'marital_status', 'nok_name', 'nok_relationship', 'nok_phone', 'blood_group', 'notes'] as const

export async function registerPatient(t: Tx, ctx: Ctx, input: NewPatient) {
  const b: any = person.parse(input)
  const data: Record<string, unknown> = { ...Object.fromEntries(FIELDS.map((k) => [k, b[k] ?? null])), ...await birthDate(t, b), mother_id: input.mother_id ?? null, branch_id: ctx.branchId, created_by: ctx.userId, mrn: await nextNumber(t, 'mrn', 'P') }
  const cols = Object.keys(data)
  const p = await t.one(`insert into patients (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(data))
  await audit(t, ctx, 'registered', 'patient', p.id, { mrn: p.mrn }, p.id)
  return p
}

export function patientRoutes(route: Route) {
  route('GET', '/patients', 'patients.view', z.object({ q: opt(text), ...page }), async (t, b) => {
    const words = (b.q ?? '').split(/\s+/).filter(Boolean).slice(0, 5)
    const hay = `${PATIENT_NAME} || ' ' || p.mrn || ' ' || coalesce(p.phone,'') || ' ' || coalesce(p.national_id,'') || ' ' || coalesce(p.sha_number,'')`
    const where = words.map((_, i) => `(${hay}) ilike '%' || $${i + 1} || '%'`).join(' and ') || 'true'
    return {
      total: (await t.one(`select count(*) n from patients p where ${where}`, words)).n,
      rows: await t.query(`select p.id, p.mrn, ${PATIENT_NAME} name, p.sex, p.dob, p.dob_estimated, p.phone, p.county, p.deceased_at, p.created_at,
          (select v.id from visits v where v.patient_id = p.id and v.status = 'open') open_visit, (select max(arrived_at) from visits v where v.patient_id = p.id) last_visit
        from patients p where ${where} order by ${b.q ? 'last_visit desc nulls last, p.id desc' : 'p.id desc'} limit ${b.size} offset ${(b.page - 1) * b.size}`, words),
    }
  })
  route('POST', '/patients', 'patients.edit', person.extend({ confirmed: z.boolean().default(false) }), async (t, b, ctx) => {
    if (!b.confirmed) {
      const { dob } = await birthDate(t, b)
      const like = await t.query(`select id, mrn, ${PATIENT_NAME} name, dob, phone, village from patients p where (lower(first_name) = lower($1) and lower(last_name) = lower($2) and sex = $3 and abs(dob - $4::date) < 400) or ($5::text is not null and phone = $5 and lower(first_name) = lower($1)) limit 5`,
        [b.first_name, b.last_name, b.sex, dob, b.phone ?? null])
      if (like.length) throw new Refusal('Someone very similar is already registered. Check before adding a second record.', 409, { similar: like })
    }
    return registerPatient(t, ctx, b as NewPatient)
  })
  route('PATCH', '/patients/:id', 'patients.edit', person.extend({ id }), async (t, b: any, ctx) => {
    const before = await t.maybe('select * from patients where id = $1 for update', [b.id]); if (!before) throw notFound('Patient')
    const birth = b.dob === before.dob ? { dob: before.dob, dob_estimated: before.dob_estimated } : await birthDate(t, b)
    const data: Record<string, unknown> = { ...Object.fromEntries(FIELDS.map((k) => [k, b[k] ?? null])), ...birth }
    const cols = Object.keys(data)
    const p = await t.one(`update patients set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`, [b.id, ...Object.values(data)])
    await audit(t, ctx, 'changed', 'patient', p.id, Object.fromEntries(cols.filter((c) => before[c] !== p[c]).map((c) => [c, [before[c], p[c]]])), p.id)
    return p
  })

  // The chart. Clinical parts are only sent to people whose role includes them, and every opening is logged.
  route('GET', '/patients/:id', 'patients.view', byId, async (t, { id: pid }, ctx) => {
    const p = await t.maybe(`select p.*, ${PATIENT_NAME} name, (select ${PATIENT_NAME.replaceAll('p.', 'm.')} from patients m where m.id = p.mother_id) mother_name from patients p where p.id = $1`, [pid])
    if (!p) throw notFound('Patient')
    await audit(t, ctx, 'opened record', 'patient', pid, undefined, pid)
    const clinical = ctx.can('clinical.view')
    return {
      ...p, clinical,
      allergies: await t.query('select * from patient_allergies where patient_id = $1 and active order by id', [pid]),
      cover: await t.query('select c.*, py.name payer_name, c.valid_to < current_date expired from patient_cover c join payers py on py.id = c.payer_id where patient_id = $1 and c.active order by c.id', [pid]),
      visits: await t.query(`select v.*, d.name department, u.full_name provider, i.id invoice_id, i.invoice_no, py.name payer_name, a.id admission_id, a.status admission_status, (select w.name || ' ' || b.label from beds b join wards w on w.id = b.ward_id where b.id = a.bed_id) bed
        ${clinical ? `, (select string_agg(g.name, '; ' order by g.is_primary desc, g.id) from diagnoses g where g.visit_id = v.id and g.removed_at is null) diagnoses` : ''}
        from visits v left join departments d on d.id = v.department_id left join users u on u.id = v.provider_id left join invoices i on i.visit_id = v.id left join payers py on py.id = v.payer_id left join admissions a on a.visit_id = v.id
        where v.patient_id = $1 order by v.id desc limit 200`, [pid]),
      appointments: await t.query(`select a.*, u.full_name provider from appointments a left join users u on u.id = a.provider_id where patient_id = $1 and starts_at > now() - interval '1 day' order by starts_at limit 20`, [pid]),
      conditions: clinical ? await t.query('select * from patient_conditions where patient_id = $1 and active order by id', [pid]) : undefined,
      children: await t.query(`select p.id, p.mrn, ${PATIENT_NAME} name, p.dob from patients p where mother_id = $1`, [pid]),
      files: clinical ? await t.query('select f.id, f.name, f.mime, f.size, f.created_at, u.full_name by_name from files f left join users u on u.id = f.uploaded_by where patient_id = $1 order by f.id desc', [pid]) : undefined,
    }
  })
  route('GET', '/patients/:id/records', 'clinical.view', byId, async (t, { id: pid }, ctx) => {
    const out: any[] = []
    for (const r of allRegisters().filter((x) => x.chart && ctx.on(x.module))) {
      const rows = await t.query(`select r.id, r.created_at, (${r.title}) title from ${r.table} r where r.patient_id = $1 ${r.core ? '' : 'and r.archived_at is null'} order by r.id desc limit 50`, [pid])
      if (rows.length) out.push({ key: r.key, label: r.label, rows })
    }
    return out
  })
  route('POST', '/patients/:id/allergies', ['clinical.edit', 'patients.edit'], z.object({ id, substance: need, reaction: opt(text), severity: z.enum(['mild', 'moderate', 'severe']).default('moderate') }), async (t, b, ctx) => {
    await t.query('insert into patient_allergies (patient_id, substance, reaction, severity, noted_by) values ($1,$2,$3,$4,$5)', [b.id, b.substance, b.reaction ?? null, b.severity, ctx.userId])
    await audit(t, ctx, 'added allergy', 'patient', b.id, { substance: b.substance }, b.id)
  })
  route('POST', '/patients/:id/conditions', 'clinical.edit', z.object({ id, name: need, icd_code: opt(text), since: opt(day) }), async (t, b, ctx) => {
    await t.query('insert into patient_conditions (patient_id, name, icd_code, since, noted_by) values ($1,$2,$3,$4,$5)', [b.id, b.name, b.icd_code ?? null, b.since ?? null, ctx.userId])
    await audit(t, ctx, 'added condition', 'patient', b.id, { name: b.name }, b.id)
  })
  route('POST', '/patients/:id/cover', ['patients.edit', 'billing.edit'], z.object({ id, payer_id: id, member_no: need, scheme: opt(text), principal: opt(text), valid_to: opt(day) }), async (t, b, ctx) => {
    const c = await t.one('insert into patient_cover (patient_id, payer_id, member_no, scheme, principal, valid_to) values ($1,$2,$3,$4,$5,$6) returning id', [b.id, b.payer_id, b.member_no, b.scheme ?? null, b.principal ?? null, b.valid_to ?? null])
    await audit(t, ctx, 'added cover', 'patient', b.id, undefined, b.id)
    return c
  })
  route('POST', '/patients/:id/:what/:item/remove', ['clinical.edit', 'patients.edit'], z.object({ id, what: z.enum(['allergies', 'conditions', 'cover']), item: id }), async (t, b, ctx) => {
    const table = { allergies: 'patient_allergies', conditions: 'patient_conditions', cover: 'patient_cover' }[b.what]
    if (!await t.maybe(`update ${table} set active = false where id = $1 and patient_id = $2 returning id`, [b.item, b.id])) throw notFound('Entry')
    await audit(t, ctx, `removed from ${b.what}`, 'patient', b.id, { entry: b.item }, b.id)
  })

  // Files are kept in the database so that one backup holds everything.
  const KINDS: Record<string, number[]> = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'application/pdf': [0x25, 0x50, 0x44, 0x46] }
  route('POST', '/patients/:id/files', ['clinical.edit', 'radiology.edit', 'laboratory.edit'], z.object({ id, name: need, mime: z.enum(['image/jpeg', 'image/png', 'application/pdf'], 'Use a JPG, PNG or PDF file'), data: z.string().max(14_000_000, 'Use a file under 10 MB'), order_id: opt(id) }), async (t, b, ctx) => {
    const buf = Buffer.from(b.data, 'base64')
    if (!KINDS[b.mime]!.every((x, i) => buf[i] === x)) throw new Refusal('This file is not what its name says. Use a JPG, PNG or PDF.', 400)
    const row = await t.one('insert into files (patient_id, order_id, name, mime, size, data, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7) returning id, name', [b.id, b.order_id ?? null, b.name.slice(0, 200), b.mime, buf.length, buf, ctx.userId])
    await audit(t, ctx, 'added file', 'patient', b.id, { name: b.name }, b.id)
    return row
  })
  route('GET', '/files/:id', ['clinical.view', 'radiology.view', 'laboratory.view'], byId, async (t, b, ctx) => {
    const x = await t.maybe('select * from files where id = $1', [b.id]); if (!x) throw notFound('File')
    await audit(t, ctx, 'opened file', 'patient', x.patient_id, { name: x.name }, x.patient_id)
    ctx.reply!.header('content-type', x.mime).header('content-disposition', `inline; filename="${x.name.replace(/[^\w.\- ]/g, '_')}"`).header('content-security-policy', `default-src 'none'; sandbox`)
    return Buffer.from(x.data)
  })
}
