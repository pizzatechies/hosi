import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { allowed, day, id, opt, page, parse, text, type Route } from '../core/api.ts'
import { audit, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge } from '../modules/billing.ts'
import { requireOpenVisit } from '../modules/visits.ts'
import type { Action, Field, Register } from './types.ts'
import { lookup } from './lookups.ts'

const TYPES: Record<Field['type'], string> = {
  text: 'text', textarea: 'text', select: 'text', number: 'numeric', money: 'bigint', date: 'date', datetime: 'timestamptz', time: 'time', bool: 'boolean', ref: 'bigint',
}
export function makeColumnSql(tableOf: (ref: string) => string) {
  return (f: Field) => `${f.name} ${TYPES[f.type]}${f.type === 'ref' ? ` references ${tableOf(f.ref!)}` : ''}${f.type === 'bool' ? ' not null default false' : f.required && !f.auto ? ' not null' : ''}`
}

export function fieldSchema(f: Field, needed = f.required): z.ZodType {
  let s: z.ZodType
  switch (f.type) {
    case 'number': { let n = z.coerce.number(); if (f.min != null) n = n.min(f.min, `At least ${f.min}`); if (f.max != null) n = n.max(f.max, `At most ${f.max}`); s = n; break }
    case 'money': s = z.coerce.number().int().min(0).max(1e13); break
    case 'date': s = day; break
    case 'datetime': s = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Use a date and time'); break
    case 'time': s = z.string().regex(/^\d\d:\d\d/, 'Use a time'); break
    case 'bool': return z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === 'yes', z.boolean())
    case 'ref': s = id; break
    case 'select': s = z.enum(f.options as [string, ...string[]], 'Choose one of the options'); break
    default: s = z.string().trim().max(5000)
  }
  if (needed) return z.preprocess((v) => (v === '' || v === null ? undefined : v), s)
  return z.preprocess((v) => (v === '' || v === undefined ? null : v), s.nullable())
}

const shape = (fields: Field[], need?: string[]) => z.object(Object.fromEntries(fields.map((f) => [f.name, fieldSchema(f, need ? need.includes(f.name) || f.required : f.required)])))
const token = (v: unknown, ctx: Ctx) => (v === 'now' ? new Date().toISOString() : v === 'me' ? ctx.userId : v)
/** `today` as a default means the hospital's date, so the database works it out. */
async function fillDefaults(t: Tx, fields: Field[], data: any, ctx: Ctx) {
  for (const f of fields) if ((data[f.name] == null || data[f.name] === '') && f.default !== undefined)
    data[f.name] = f.default === 'today' ? (await t.one('select current_date d')).d : token(f.default, ctx)
}

async function insert(t: Tx, table: string, data: Record<string, unknown>) {
  const cols = Object.keys(data)
  return t.one(`insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(data))
}
async function update(t: Tx, table: string, rowId: number, data: Record<string, unknown>) {
  const cols = Object.keys(data)
  return t.one(`update ${table} set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1 returning *`, [rowId, ...Object.values(data)])
}

export async function chargeRow(t: Tx, ctx: Ctx, r: Register, row: any) {
  if (!row.service_id) return
  if (!row.visit_id) throw new Refusal('This patient has no open visit to charge. Open one first.')
  await addCharge(t, ctx, { visitId: row.visit_id, serviceId: row.service_id, source: [r.table, row.id] })
}

/** Empties answers to questions that do not apply, such as tones on a newborn screening. */
const clearHidden = (fields: Field[], data: any) => { for (const f of fields) if (f.when && !Object.entries(f.when).every(([k, v]) => v.includes(data[k]))) data[f.name] = null }
export async function createRow(t: Tx, ctx: Ctx, r: Register, input: any) {
  const fields = r.fields.filter((f) => !f.auto)
  const given: any = { ...input }
  await fillDefaults(t, fields, given, ctx)
  const data: any = parse(shape(fields), given)
  await fillDefaults(t, r.fields, data, ctx)
  if (r.branch) data.branch_id = ctx.branchId
  if (r.visit) {
    const v = data.patient_id ? await requireOpenVisit(t, data.patient_id, r.visit === 'if open') : null
    data.visit_id = v?.id ?? null
  }
  if (!r.core) data.created_by = ctx.userId
  clearHidden(fields, data)
  await r.check?.(t, data, ctx)
  const row = await insert(t, r.table, data)
  if (r.charge === 'add') await chargeRow(t, ctx, r, row)
  await r.after?.(t, row, ctx)
  await audit(t, ctx, 'added', r.one.toLowerCase(), row.id, undefined, row.patient_id)
  return row
}

function selectSql(r: Register) {
  // The lookup's own row is also called "r"; the inner query reaches the outer row before that name is taken.
  const labels = r.fields.filter((f) => f.type === 'ref').map((f) => {
    const l = lookup(f.ref!)
    return `(select ${l.label} from (select x.* from ${l.table} x where x.id = r.${f.name}) r) as ${f.name}__label`
  })
  return `select ${['r.*', `(${r.title}) as _title`, ...labels].join(', ')} from ${r.table} r`
}

export function registerRoutes(route: Route, registers: Register[]) {
  const find = (key: string, ctx: Ctx, kind: 'view' | 'edit') => {
    const r = registers.find((x) => x.key === key)
    if (!r) throw notFound('Page')
    allowed(ctx, kind === 'view' ? r.view ?? `${r.module}.view` : r.edit ?? `${r.module}.edit`)
    return r
  }
  const load = async (t: Tx, r: Register, rowId: number, ctx: Ctx, lock = false) => {
    const row = await t.maybe(`select * from ${r.table} where id = $1 ${r.branch ? 'and branch_id = $2' : ''} ${lock ? 'for update' : ''}`, r.branch ? [rowId, ctx.branchId] : [rowId])
    if (!row) throw notFound(r.one)
    return row
  }
  const list = z.object({ reg: z.string(), q: opt(text), from: opt(day), to: opt(day), patient_id: opt(id), archived: opt(z.string()), ...page }).loose()

  route('GET', '/r/:reg', null, list, async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'view')
    const where: string[] = ['true'], p: unknown[] = []
    const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replaceAll('?', `$${p.length}`)) }
    if (r.branch) add('r.branch_id = ?', ctx.branchId)
    if (r.fields.some((f) => f.name === 'active')) { if (!b.archived) where.push('r.active') } else if (!r.core) where.push(b.archived ? 'true' : 'r.archived_at is null')
    if (b.q) add(`(${r.search.map((s) => `(${s})::text ilike '%' || ? || '%'`).join(' or ')})`, b.q)
    if (b.patient_id && r.fields.some((f) => f.name === 'patient_id')) add('r.patient_id = ?', b.patient_id)
    const when = r.dateField ?? (r.core ? null : 'created_at')
    if (when && b.from) add(`r.${when}::date >= ?`, b.from)
    if (when && b.to) add(`r.${when}::date <= ?`, b.to)
    for (const f of r.fields) {
      const v = (b as any)[`f_${f.name}`]
      if (typeof v === 'string' && v !== '') add(f.type === 'ref' ? `r.${f.name} = ?::bigint` : f.type === 'bool' ? `r.${f.name} = ?::boolean` : `r.${f.name}::text = ?`, v)
    }
    const w = where.join(' and ')
    return {
      total: (await t.one(`select count(*) n from ${r.table} r where ${w}`, p)).n,
      rows: await t.query(`${selectSql(r)} where ${w} order by ${r.sort ?? 'r.id desc'} limit ${b.size} offset ${(b.page - 1) * b.size}`, p),
    }
  })
  route('GET', '/r/:reg/:id', null, z.object({ reg: z.string(), id }), async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'view')
    const raw = await load(t, r, b.id, ctx)
    if (raw.patient_id) await audit(t, ctx, 'viewed', r.one.toLowerCase(), b.id, undefined, raw.patient_id)
    return t.one(`${selectSql(r)} where r.id = $1`, [b.id])
  })
  route('POST', '/r/:reg', null, z.object({ reg: z.string() }).loose(), (t, b, ctx) => {
    const r = find(b.reg, ctx, 'edit')
    if (r.noAdd) throw new Refusal('These records are added by the system.')
    return createRow(t, ctx, r, b)
  })
  route('POST', '/r/:reg/import', null, z.object({ reg: z.string(), rows: z.array(z.record(z.string(), z.any())).min(1).max(5000) }), async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'edit')
    if (!r.import) throw notFound('Import')
    for (const [i, row] of b.rows.entries()) {
      try {
        for (const f of r.fields) if (f.type === 'ref' && row[f.name] && !/^\d+$/.test(row[f.name])) {
          const l = lookup(f.ref!)
          const hit = await t.maybe(`select id from ${l.table} r where lower(${l.label}) = lower($1)`, [String(row[f.name]).trim()])
          if (!hit) throw new Refusal(`"${row[f.name]}" is not a known ${f.label.toLowerCase()}`, 400)
          row[f.name] = hit.id
        }
        await createRow(t, ctx, r, row)
      } catch (e: any) {
        const why = e instanceof Refusal && e.extra?.fields ? Object.entries(e.extra.fields as any).map(([k, v]) => `${r.fields.find((f) => f.name === k)?.label ?? k}: ${v}`).join(', ') : e.code === '23505' ? 'already exists' : e.message
        throw new Refusal(`Row ${i + 1}: ${why}. Nothing was imported.`, 400)
      }
    }
    return { added: b.rows.length }
  })
  route('POST', '/r/:reg/bulk/:key', null, z.object({ reg: z.string(), key: z.string() }), async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'edit')
    if (r.bulk?.key !== b.key) throw notFound('Action')
    const message = await r.bulk.run(t, ctx)
    await audit(t, ctx, r.bulk.label.toLowerCase(), r.label.toLowerCase(), null, { message })
    return { message }
  })
  route('PATCH', '/r/:reg/:id', null, z.object({ reg: z.string(), id }).loose(), async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'edit')
    const before = await load(t, r, b.id, ctx, true)
    const fields = r.fields.filter((f) => !f.auto && !f.fixed && f.name in b)
    if (!fields.length) return before
    const data: any = parse(shape(fields), b)
    const merged: any = { ...before, ...data }
    clearHidden(r.fields, merged)
    await r.check?.(t, merged, ctx, before)
    for (const f of r.fields) if ((f.auto || f.when) && merged[f.name] !== before[f.name]) data[f.name] = merged[f.name]
    if (!r.core) data.updated_at = new Date().toISOString()
    const row = await update(t, r.table, b.id, data)
    await r.after?.(t, row, ctx, before)
    const changed = Object.fromEntries(fields.filter((f) => JSON.stringify(before[f.name]) !== JSON.stringify(row[f.name])).map((f) => [f.name, [before[f.name], row[f.name]]]))
    await audit(t, ctx, 'changed', r.one.toLowerCase(), b.id, changed, row.patient_id)
    return row
  })
  route('POST', '/r/:reg/:id/:action', null, z.object({ reg: z.string(), id, action: z.string() }).loose(), async (t, b, ctx) => {
    const r = find(b.reg, ctx, 'edit')
    const row = await load(t, r, b.id, ctx, true)
    if (b.action === 'remove') {
      if (r.fields.some((f) => f.name === 'active')) await t.query(`update ${r.table} set active = not active where id = $1`, [b.id])
      else if (r.core) throw new Refusal('This record cannot be removed.')
      else await t.query(`update ${r.table} set archived_at = now() where id = $1`, [b.id])
      await audit(t, ctx, 'removed', r.one.toLowerCase(), b.id, undefined, row.patient_id)
      return
    }
    const a: Action | undefined = r.actions?.find((x) => x.key === b.action)
    if (!a) throw notFound('Action')
    if (a.perm) allowed(ctx, a.perm)
    for (const [k, vals] of Object.entries(a.when ?? {})) if (!vals.includes(String(row[k]))) throw new Refusal(`"${a.label}" is not possible now. The record may have just changed.`)
    const asked = (a.ask ?? []).map((x) => (typeof x === 'string' ? r.fields.find((f) => f.name === x)! : x))
    const input: any = parse(shape(asked, a.need ?? []), b)
    const own = Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== null && r.fields.some((f) => f.name === k)))
    const data: any = { ...own, ...Object.fromEntries(Object.entries(a.set ?? {}).map(([k, v]) => [k, token(v, ctx)])) }
    if (!r.core) data.updated_at = new Date().toISOString()
    const next = Object.keys(data).length ? await update(t, r.table, b.id, data) : row
    if (a.charge) await chargeRow(t, ctx, r, next)
    const out = await a.run?.(t, next, input, ctx)
    await audit(t, ctx, a.label.toLowerCase(), r.one.toLowerCase(), b.id, Object.keys(input).length ? input : undefined, row.patient_id)
    return out ?? next
  })
}
