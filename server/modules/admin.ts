import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, money, need, none, opt, page, text, type Route } from '../core/api.ts'
import { MODULES, PERMISSIONS } from '../core/access.ts'
import { hashPassword, passwordRule } from '../core/auth.ts'
import { audit, getSettings, saveSetting } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { lookup } from '../registers/lookups.ts'
import { allRegisters } from '../registers/index.ts'
import { allowed } from '../core/api.ts'
import { NOTE_KINDS } from './clinical.ts'

/** Someone must always be able to manage users, or the hospital is locked out of its own system. */
async function keepAdministrator(t: Tx) {
  const { n } = await t.one(`select count(distinct u.id) n from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where u.active and 'admin.users' = any(r.permissions)`)
  if (!n) throw new Refusal('At least one active person must be able to manage users.')
}
const user = z.object({ username: need.regex(/^[a-z0-9._-]{3,40}$/i, 'Use 3 or more letters, numbers, dots or dashes'), full_name: need, title: opt(text), phone: opt(text), email: opt(z.email('Not a valid email address')), branch_id: id, all_branches: z.boolean().default(false), department_id: opt(id), is_provider: z.boolean().default(false), role_ids: z.array(id).min(1, 'Choose at least one role') })

export function adminRoutes(route: Route) {
  // What the screens need to draw registers and forms
  route('GET', '/meta', null, none, async (_t, _b, ctx) => ({
    registers: allRegisters().filter((r) => ctx.on(r.module) && [r.view ?? `${r.module}.view`].flat().some(ctx.can)).map((r) => ({
      key: r.key, module: r.module, label: r.label, one: r.one, fields: r.fields, visit: r.visit, charge: r.charge, bulk: r.bulk && { key: r.bulk.key, label: r.bulk.label }, empty: r.empty, import: r.import, noAdd: r.noAdd, dateField: r.dateField,
      can_edit: ctx.can(r.edit ?? `${r.module}.edit`), search: r.search.length > 0,
      actions: r.actions?.filter((a) => !a.perm || ctx.can(a.perm)).map((a) => ({ key: a.key, label: a.label, when: a.when, tone: a.tone, ask: a.ask?.map((x) => (typeof x === 'string' ? r.fields.find((f) => f.name === x) : x)), need: a.need })),
    })),
    note_kinds: NOTE_KINDS,
  }))
  route('GET', '/lookup/:name', null, z.object({ name: z.string(), q: opt(text), id: opt(id) }).loose(), async (t, b, ctx) => {
    let l; try { l = lookup(b.name) } catch { throw notFound('List') }
    if (l.perm) allowed(ctx, l.perm)
    const p: unknown[] = [], where = ['true']
    if (b.id) { p.push(b.id); where.push('r.id = $1') } else {
      if (l.where) where.push(l.where)
      if (l.branch) { p.push(ctx.branchId); where.push(`r.branch_id = $${p.length}`) }
      for (const w of (b.q ?? '').split(/\s+/).filter(Boolean).slice(0, 5)) { p.push(w); where.push(`(${l.search}) ilike '%' || $${p.length} || '%'`) }
      const cols = new Set(allRegisters().find((r) => r.key === b.name)?.fields.map((f) => f.name) ?? [])
      for (const [k, v] of Object.entries(b)) if (k.startsWith('f_') && typeof v === 'string' && cols.has(k.slice(2))) { p.push(v); where.push(`r.${k.slice(2)}::text = $${p.length}`) }
    }
    return t.query(`select r.id, ${l.label} label${l.hint ? `, ${l.hint} hint` : ''}${b.name === 'services' ? ', r.price' : ''} from ${l.table} r where ${where.join(' and ')} order by 2 limit 30`, p)
  })

  route('GET', '/settings', 'admin.settings', none, async (t, _b, ctx) => ({
    ...await getSettings(t), modules: await t.query('select * from modules'), catalogue: MODULES,
    checklist: await t.one(`select (select count(*) from services where active and price = 0) unpriced_services, (select count(*) from services where active) services, (select count(*) from items where active) items, (select count(*) from users where active) users,
      (select count(*) from wards where active and branch_id = $1) wards, (select count(*) from stores where active and branch_id = $1) stores, (select count(*) from payers where active) payers`, [ctx.branchId]),
  }))
  const rates = z.object({ paye_bands: z.array(z.object({ up_to: z.number().int().positive().nullable(), percent: z.number().min(0).max(100) })).min(1).max(12), personal_relief: money, shif_percent: z.number().min(0).max(100), shif_minimum: money, housing_percent: z.number().min(0).max(100), nssf_percent: z.number().min(0).max(100), nssf_lower: money, nssf_upper: money, pension_cap: money })
    .refine((r) => r.paye_bands.every((b, i, all) => (i === all.length - 1 ? b.up_to === null : b.up_to !== null && (i === 0 || b.up_to > all[i - 1]!.up_to!))), 'Tax bands must rise, and the last has no upper limit').refine((r) => r.nssf_upper >= r.nssf_lower, 'The upper NSSF limit is below the lower one')
  const SETTINGS: Record<string, z.ZodType> = {
    hospital: z.object({ name: need, tagline: text.default(''), address: text.default(''), phone: text.default(''), email: text.default(''), tax_pin: text.default(''), licence: text.default(''), bill_note: text.default(''), logo: z.string().max(400_000, 'Use a logo under 300 KB').regex(/^(data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+)?$/, 'Use a PNG or JPG').default('') }),
    money: z.object({ currency: need.max(5), symbol: need.max(5), pay_first: z.boolean(), mpesa_till: text.default('') }),
    security: z.object({ idle_minutes: z.coerce.number().int().min(5).max(720) }), payroll: rates,
    confirmed: z.object({ lab: z.boolean(), vaccines: z.boolean(), prices: z.boolean(), tax: z.boolean() }),
  }
  route('PUT', '/settings/:key', 'admin.settings', z.object({ key: z.enum(['hospital', 'money', 'security', 'payroll', 'confirmed']), value: z.any() }), async (t, b, ctx) => {
    const r = SETTINGS[b.key]!.safeParse(b.value)
    if (!r.success) throw new Refusal(r.error.issues[0]!.message, 400, { fields: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message])) })
    await saveSetting(t, b.key, r.data)
    const { logo: _logo, ...shown } = r.data as any
    await audit(t, ctx, 'changed settings', b.key, null, shown)
  })
  route('PUT', '/modules/:key', 'admin.settings', z.object({ key: z.string(), enabled: z.boolean() }), async (t, b, ctx) => {
    const m = MODULES.find((x) => x.key === b.key)
    if (!m || m.always) throw new Refusal('This part cannot be switched off.')
    await t.query('update modules set enabled = $2 where key = $1', [b.key, b.enabled])
    await audit(t, ctx, b.enabled ? 'switched on' : 'switched off', 'department', b.key)
  })
  route('GET', '/services/:id/prices', 'admin.settings', byId, (t, b) => t.query('select p.id payer_id, p.name, pp.price from payers p left join payer_prices pp on pp.payer_id = p.id and pp.service_id = $1 where p.active order by p.name', [b.id]))
  route('PUT', '/services/:id/prices', 'admin.settings', z.object({ id, payer_id: id, price: opt(money) }), async (t, b, ctx) => {
    if (b.price == null) await t.query('delete from payer_prices where service_id = $1 and payer_id = $2', [b.id, b.payer_id])
    else await t.query('insert into payer_prices (payer_id, service_id, price) values ($1,$2,$3) on conflict (payer_id, service_id) do update set price = excluded.price', [b.payer_id, b.id, b.price])
    await audit(t, ctx, 'set insurer price', 'service', b.id, b)
  })

  // People who can sign in
  route('GET', '/users', 'admin.users', none, async (t) => ({
    users: await t.query(`select u.id, u.username, u.full_name, u.title, u.phone, u.email, u.branch_id, b.name branch, u.all_branches, u.department_id, u.is_provider, u.active, u.last_login_at, u.must_change_password, u.locked_until > now() locked,
      (select json_agg(json_build_object('id', r.id, 'name', r.name) order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id) roles from users u join branches b on b.id = u.branch_id order by u.active desc, u.full_name`),
    roles: await t.query('select r.*, (select count(*) from user_roles where role_id = r.id) people from roles r order by r.id'), permissions: PERMISSIONS, modules: MODULES,
  }))
  const setRoles = async (t: Tx, userId: number, roles: number[]) => {
    await t.query('delete from user_roles where user_id = $1', [userId])
    for (const r of new Set(roles)) await t.query('insert into user_roles (user_id, role_id) values ($1,$2)', [userId, r])
  }
  route('POST', '/users', 'admin.users', user.extend({ password: passwordRule }), async (t, b, ctx) => {
    const u = await t.one('insert into users (username, full_name, title, phone, email, branch_id, all_branches, department_id, is_provider, password_hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [b.username, b.full_name, b.title ?? null, b.phone ?? null, b.email ?? null, b.branch_id, b.all_branches, b.department_id ?? null, b.is_provider, await hashPassword(b.password)])
    await setRoles(t, u.id, b.role_ids)
    await audit(t, ctx, 'added', 'user', u.id, { username: b.username, roles: b.role_ids })
    return u
  })
  route('PATCH', '/users/:id', 'admin.users', user.extend({ id, active: z.boolean().default(true) }), async (t, b, ctx) => {
    if (!await t.maybe('update users set username = $2, full_name = $3, title = $4, phone = $5, email = $6, branch_id = $7, all_branches = $8, department_id = $9, is_provider = $10, active = $11 where id = $1 returning id', [b.id, b.username, b.full_name, b.title ?? null, b.phone ?? null, b.email ?? null, b.branch_id, b.all_branches, b.department_id ?? null, b.is_provider, b.active])) throw notFound('User')
    await setRoles(t, b.id, b.role_ids)
    if (!b.active) await t.query('delete from sessions where user_id = $1', [b.id])
    await keepAdministrator(t)
    await audit(t, ctx, 'changed', 'user', b.id, { active: b.active, roles: b.role_ids })
  })
  route('POST', '/users/:id/password', 'admin.users', z.object({ id, password: passwordRule }), async (t, b, ctx) => {
    if (!await t.maybe('update users set password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = null where id = $1 returning id', [b.id, await hashPassword(b.password)])) throw notFound('User')
    await t.query('delete from sessions where user_id = $1', [b.id])
    await audit(t, ctx, 'reset password', 'user', b.id)
  })
  const role = z.object({ name: need, description: opt(text), permissions: z.array(z.enum(PERMISSIONS.map((p) => p.key) as [string])).max(200) })
  route('POST', '/roles', 'admin.users', role, async (t, b, ctx) => {
    const r = await t.one('insert into roles (name, description, permissions) values ($1,$2,$3) returning id', [b.name, b.description ?? null, b.permissions])
    await audit(t, ctx, 'added', 'role', r.id, b)
    return r
  })
  route('PATCH', '/roles/:id', 'admin.users', role.extend({ id }), async (t, b, ctx) => {
    const old = await t.maybe('select * from roles where id = $1 for update', [b.id]); if (!old) throw notFound('Role')
    if (old.name === 'Administrator') throw new Refusal('The Administrator role always has every permission.')
    await t.query('update roles set name = $2, description = $3, permissions = $4 where id = $1', [b.id, b.name, b.description ?? null, b.permissions])
    await keepAdministrator(t)
    await audit(t, ctx, 'changed', 'role', b.id, { name: b.name, added: b.permissions.filter((p) => !old.permissions.includes(p)), removed: old.permissions.filter((p: string) => !b.permissions.includes(p)) })
  })
  route('POST', '/roles/:id/delete', 'admin.users', byId, async (t, b, ctx) => {
    if (await t.maybe('select 1 from user_roles where role_id = $1', [b.id])) throw new Refusal('People still have this role. Give them another one first.')
    if (!await t.maybe('delete from roles where id = $1 and not is_system returning id', [b.id])) throw new Refusal('Built-in roles cannot be deleted.')
    await audit(t, ctx, 'deleted', 'role', b.id)
  })
  route('GET', '/audit', 'admin.audit', z.object({ q: opt(text), user_id: opt(id), patient_id: opt(id), from: opt(day), to: opt(day), ...page }), async (t, b) => {
    const where = `($1::text is null or concat_ws(' ', a.user_name, a.action, a.entity) ilike '%' || $1 || '%') and ($2::bigint is null or a.user_id = $2) and ($3::bigint is null or a.patient_id = $3) and ($4::date is null or a.at >= $4::date) and ($5::date is null or a.at < $5::date + 1)`
    const p = [b.q ?? null, b.user_id ?? null, b.patient_id ?? null, b.from ?? null, b.to ?? null]
    return { total: (await t.one(`select count(*) n from audit_log a where ${where}`, p)).n, rows: await t.query(`select a.*, p.mrn, concat_ws(' ', p.first_name, p.last_name) patient_name from audit_log a left join patients p on p.id = a.patient_id where ${where} order by a.id desc limit $6 offset $7`, [...p, b.size, (b.page - 1) * b.size]) }
  })
}
