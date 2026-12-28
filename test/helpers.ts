import { connect, type Db } from '../server/db/index.ts'
import { migrate } from '../server/db/migrate.ts'
import { seedBase } from '../server/seed/base.ts'
import { buildApp } from '../server/app.ts'
import { hashPassword } from '../server/core/auth.ts'
import { system, type Ctx } from '../server/core/context.ts'
import { registerPatient } from '../server/modules/patients.ts'
import { openVisit } from '../server/modules/visits.ts'
import pg from 'pg'

export const PASSWORD = 'correct horse battery'
let n = 0
/** A fresh database per test file: embedded by default, or a real server when TEST_DATABASE_URL is set. */
export async function world() {
  const url = process.env.TEST_DATABASE_URL
  let db: Db
  if (url) {
    const name = `hosi_test_${process.pid}_${n++}`
    const c = new pg.Client(url); await c.connect(); await c.query(`create database ${name}`); await c.end()
    db = await connect({ url: Object.assign(new URL(url), { pathname: `/${name}` }).toString() })
  } else db = await connect()
  await migrate(db); await seedBase(db)
  const app = await buildApp(db, { setupCode: 'TESTCODE', rateLimits: false })
  const hash = await hashPassword(PASSWORD)
  const branch = (await db.one('select min(id) id from branches')).id as number

  const user = async (role: string, extra: Record<string, unknown> = {}) => {
    const username = `${role.toLowerCase().replace(/\W+/g, '.')}${n++}`
    const u = await db.one('insert into users (username, full_name, password_hash, branch_id, must_change_password, is_provider, all_branches) values ($1,$2,$3,$4,false,$5,$6) returning id', [username, `Test ${role}`, hash, branch, role === 'Doctor', extra.all_branches ?? false])
    await db.query('insert into user_roles select $1, id from roles where name = $2', [u.id, role])
    return { id: u.id as number, username }
  }
  const call = (cookie: string) => async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: method as any, url: `/api${url}`, headers: { cookie, 'x-hosi': '1', ...headers }, payload: body as any })
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers }
  }
  const login = async (username: string, password = PASSWORD) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-hosi': '1' }, payload: { username, password } })
    return { status: r.statusCode, body: r.json(), cookie: String(r.headers['set-cookie'] ?? '').split(';')[0]! }
  }
  const as = async (role: string, extra?: Record<string, unknown>) => {
    const u = await user(role, extra), s = await login(u.username)
    return Object.assign(call(s.cookie), u)
  }
  return { db, app, branch, user, login, as, call, ctx: system(branch) as Ctx, close: async () => { await app.close(); await db.close() } }
}
export type World = Awaited<ReturnType<typeof world>>

let seq = 0
export const patient = (w: World, extra: Record<string, unknown> = {}) => w.db.tx((t) => registerPatient(t, w.ctx, { first_name: 'Amina', last_name: `Test${seq++}`, sex: 'female', dob: '1990-05-01', ...extra } as any))
export const visit = async (w: World, extra: Record<string, unknown> = {}, p?: any) => {
  const who = p ?? await patient(w)
  return { patient: who, visit: await w.db.tx((t) => openVisit(t, w.ctx, { patientId: who.id, type: 'outpatient', ...extra } as any)) }
}
export const serviceId = async (w: World, code: string, price?: number) => (price == null ? await w.db.one('select id from services where code = $1', [code]) : await w.db.one('update services set price = $2 where code = $1 returning id', [code, price])).id as number
export const item = async (w: World, name: string, extra: Record<string, unknown> = {}) => {
  const d = { code: `I${seq++}`, name, generic_name: name, drug_class: null, price: 1000, ...extra }
  return (await w.db.one(`insert into items (${Object.keys(d).join(',')}) values (${Object.keys(d).map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(d))).id as number
}
export const store = async (w: World) => (await w.db.one(`select id from stores where kind = 'pharmacy' order by id limit 1`)).id as number
/** Balance of one ledger account, debit side positive. */
export const balance = async (w: World, account: string) => (await w.db.one('select coalesce(sum(debit - credit),0)::bigint b from journal_lines where account = $1', [account])).b as number
export const refused = (r: { status: number; body: any }, status: number, words?: RegExp) => {
  if (r.status !== status) throw new Error(`Expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`)
  if (words && !words.test(r.body.error)) throw new Error(`Expected ${words}, got "${r.body.error}"`)
}
export const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}: ${JSON.stringify(r.body).slice(0, 600)}`); return r.body }
