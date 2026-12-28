import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Db, Tx } from '../db/index.ts'
import { SIZES, MODULES } from './access.ts'
import { audit, getSettings, saveSetting, system, type Ctx } from './context.ts'
import { Refusal } from './errors.ts'
import { need, opt, parse, text } from './api.ts'

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const COOKIE = 'hosi_session'
const HOURS = 12

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('base64')}$${(await scrypt(password, salt, 32, COST)).toString('base64')}`
}
export async function checkPassword(password: string, stored: string) {
  const [, salt, hash] = stored.split('$')
  if (!salt || !hash) return false
  const want = Buffer.from(hash, 'base64')
  return timingSafeEqual(want, await scrypt(password, Buffer.from(salt, 'base64'), want.length, COST))
}
let decoy: Promise<string> | undefined

export const passwordRule = z.string().min(10, 'Use at least 10 characters').max(200)
  .refine((p) => new Set(p.toLowerCase()).size >= 5, 'Use a wider mix of characters')
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export async function currentUser(db: Tx, req: FastifyRequest): Promise<Ctx> {
  const token = req.cookies[COOKIE]
  const row = token && await db.maybe(`
    select u.id, u.full_name, u.all_branches, u.must_change_password, s.branch_id, s.last_seen_at,
      coalesce((select array_agg(distinct p) from user_roles ur join roles r on r.id = ur.role_id, unnest(r.permissions) p where ur.user_id = u.id), '{}') perms,
      coalesce((select array_agg(key) from modules where not enabled), '{}') off,
      coalesce((select (value->>'idle_minutes')::int from settings where key = 'security'), 60) idle
    from sessions s join users u on u.id = s.user_id and u.active
    where s.token_hash = $1 and s.expires_at > now()`, [sha(token)])
  const idleMs = row ? Date.now() - Date.parse(row.last_seen_at) : 0
  if (!row || idleMs > row.idle * 60_000) throw new Refusal('Sign in to continue.', 401)
  if (idleMs > 60_000) await db.query('update sessions set last_seen_at = now() where token_hash = $1', [sha(token)])
  if (row.must_change_password && !req.url.startsWith('/api/auth/')) throw new Refusal('Choose a new password first.', 403, { change_password: true })
  const perms = new Set<string>(row.perms), off = new Set<string>(row.off)
  return {
    userId: row.id, name: row.full_name, branchId: row.branch_id, allBranches: row.all_branches, ip: req.ip,
    can: (p) => perms.has(p) && !off.has(p.split('.')[0]!), on: (m) => !off.has(m),
  }
}

/** True when a request comes from the very computer this runs on: whoever sits there is already in charge of it. */
function sameComputer(req: FastifyRequest) {
  if (['forwarded', 'via', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((h) => req.headers[h])) return false // a proxy: it may speak for anyone
  const plain = (a?: string) => (a ?? '').replace(/^::ffff:/, ''), loop = (a: string) => /^(127\.[\d.]+|::1)$/.test(a)
  const from = plain(req.socket.remoteAddress), here = plain(req.socket.localAddress), host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  // The address typed must be this computer's own, so a web page elsewhere cannot do it through the browser.
  return loop(from) ? host === 'localhost' || loop(host) : !!from && from === here && host === here
}

export interface SetupOptions { code: string; /** Off where every visitor looks alike, as in Docker or behind a proxy. */ local: boolean }
export function authRoutes(app: FastifyInstance, db: Db, setup: SetupOptions) {
  const needsCode = (req: FastifyRequest) => !(setup.local && sameComputer(req))
  const cookie = { httpOnly: true, sameSite: 'lax', path: '/', secure: 'auto' } as const
  const startSession = async (t: Tx, req: FastifyRequest, userId: number, branchId: number) => {
    const token = randomBytes(32).toString('base64url')
    await t.query('delete from sessions where expires_at < now()')
    await t.query(`insert into sessions (token_hash, user_id, branch_id, expires_at, ip, user_agent) values ($1,$2,$3, now() + make_interval(hours => $4), $5, $6)`,
      [sha(token), userId, branchId, HOURS, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300)])
    return token
  }

  app.get('/api/public', async (req) => {
    const s = await getSettings(db)
    const { n } = await db.one<{ n: number }>('select count(*) n from users')
    return {
      needs_setup: n === 0, ...(n === 0 ? { needs_code: needsCode(req), code_help: setup.local ? 'No code? Open this page on the computer where the hospital system is installed. It is not asked for there.' : 'Printed in the log on the computer where the hospital system is installed' } : {}), name: s.hospital.name, tagline: s.hospital.tagline, logo: s.hospital.logo, demo: s.demo,
      demo_users: s.demo ? await db.query(`select u.username, u.full_name, string_agg(r.name, ', ') role from users u join user_roles ur on ur.user_id = u.id
        join roles r on r.id = ur.role_id where u.active group by u.id order by u.id`) : undefined,
    }
  })

  app.post('/api/setup', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    // Asked first, so a stranger learns nothing else about the form.
    if (needsCode(req)) {
      const { code } = parse(z.object({ code: opt(text) }), req.body)
      if (!timingSafeEqual(Buffer.from(sha((code ?? '').toUpperCase())), Buffer.from(sha(setup.code)))) throw new Refusal('That setup code is not right.', 403)
    }
    const b = parse(z.object({
      hospital: need, branch: need, size: z.enum(['clinic', 'hospital', 'dental', 'eye', 'ent', 'referral']),
      full_name: need, username: need.regex(/^[a-z0-9._-]{3,40}$/i, 'Use 3 or more letters, numbers, dots or dashes'), password: passwordRule,
    }), req.body)
    const password_hash = await hashPassword(b.password)
    const token = await db.tx(async (t) => {
      await t.query('lock table users in exclusive mode')
      if ((await t.one('select count(*) n from users')).n > 0) throw new Refusal('This hospital is already set up. Sign in instead.', 409)
      const s = await getSettings(t)
      await saveSetting(t, 'hospital', { ...s.hospital, name: b.hospital })
      const branch = await t.one(`update branches set name = $1 where id = (select min(id) from branches) returning id`, [b.branch])
      for (const m of MODULES) if (!m.always) await t.query('update modules set enabled = $2 where key = $1', [m.key, SIZES[b.size]!.includes(m.key)])
      const u = await t.one(`insert into users (username, full_name, password_hash, branch_id, all_branches, must_change_password) values ($1,$2,$3,$4,true,false) returning id`,
        [b.username, b.full_name, password_hash, branch.id])
      await t.query(`insert into user_roles select $1, id from roles where name = 'Administrator'`, [u.id])
      await audit(t, { ...system(branch.id, u.id, b.full_name), ip: req.ip }, 'set up', 'hospital', null)
      return startSession(t, req, u.id, branch.id)
    })
    return reply.setCookie(COOKIE, token, cookie).send({ ok: true })
  })

  // Generous, because a whole hospital can share one internet address at shift change. Guessing at one account locks that account.
  app.post('/api/auth/login', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ username: need, password: need }), req.body)
    const u = await db.maybe(`select *, locked_until > now() locked from users where lower(username) = lower($1)`, [b.username])
    // The same work is done for unknown names, so timing does not reveal who has an account.
    const good = await checkPassword(b.password, u?.password_hash ?? await (decoy ??= hashPassword(randomBytes(12).toString('hex'))))
    const who: Ctx = { ...system(u?.branch_id ?? null as any, u?.id ?? null, u?.full_name ?? b.username.slice(0, 60)), ip: req.ip }
    if (u?.locked) throw new Refusal('Too many wrong passwords. Wait 15 minutes, or ask an administrator to reset it.', 423)
    if (!u || !u.active || !good) {
      await db.tx(async (t) => {
        if (u) await t.query(`update users set failed_logins = case when failed_logins >= 4 then 0 else failed_logins + 1 end,
          locked_until = case when failed_logins >= 4 then now() + interval '15 minutes' else locked_until end where id = $1`, [u.id])
        await audit(t, who, 'failed sign-in', 'user', u?.id ?? null, { username: b.username.slice(0, 60) })
      })
      throw new Refusal('The username or password is not right.', 401)
    }
    const token = await db.tx(async (t) => {
      await t.query('update users set failed_logins = 0, locked_until = null, last_login_at = now() where id = $1', [u.id])
      await audit(t, who, 'signed in', 'user', u.id)
      return startSession(t, req, u.id, u.branch_id)
    })
    return reply.setCookie(COOKIE, token, cookie).send({ ok: true })
  })

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[COOKIE]
    if (token) await db.query('delete from sessions where token_hash = $1', [sha(token)])
    return reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true })
  })

  app.post('/api/auth/password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const ctx = await currentUser(db, req)
    const b = parse(z.object({ current: need, password: passwordRule }), req.body)
    const u = await db.one('select password_hash from users where id = $1', [ctx.userId])
    if (!await checkPassword(b.current, u.password_hash)) throw new Refusal('Your current password is not right.', 400, { fields: { current: 'Not right' } })
    if (b.current === b.password) throw new Refusal('Choose a password you have not just used.', 400, { fields: { password: 'Choose a different one' } })
    const hash = await hashPassword(b.password)
    await db.tx(async (t) => {
      await t.query('update users set password_hash = $2, must_change_password = false where id = $1', [ctx.userId, hash])
      await t.query('delete from sessions where user_id = $1 and token_hash <> $2', [ctx.userId, sha(req.cookies[COOKIE]!)])
      await audit(t, ctx, 'changed password', 'user', ctx.userId)
    })
    return { ok: true }
  })

  app.get('/api/auth/me', async (req) => {
    const ctx = await currentUser(db, req)
    const s = await getSettings(db)
    const u = await db.one(`select id, username, full_name, title, must_change_password, is_provider from users where id = $1`, [ctx.userId])
    return {
      user: u, permissions: await db.query(`select distinct p from user_roles ur join roles r on r.id = ur.role_id, unnest(r.permissions) p where ur.user_id = $1`, [ctx.userId]).then((r) => r.map((x) => x.p).filter(ctx.can)),
      roles: (await db.query('select r.name from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = $1 order by r.name', [ctx.userId])).map((r) => r.name),
      modules: MODULES.map((m) => ({ key: m.key, label: m.label, group: m.group, on: m.always || ctx.on(m.key) })),
      hospital: s.hospital, money: s.money, demo: s.demo, timezone: (await db.one('show timezone')).TimeZone, branch: await db.one('select id, name from branches where id = $1', [ctx.branchId]),
      branches: await db.query(`select id, name from branches where active and ($1 or id = $2) order by name`, [ctx.allBranches, ctx.branchId]),
    }
  })

  app.post('/api/auth/branch', async (req) => {
    const ctx = await currentUser(db, req)
    const { branch_id } = parse(z.object({ branch_id: z.coerce.number().int() }), req.body)
    if (!ctx.allBranches) throw new Refusal('Your account works in one branch only.', 403)
    if (!await db.maybe('select 1 from branches where id = $1 and active', [branch_id])) throw new Refusal('Branch not found.', 404)
    await db.query('update sessions set branch_id = $2 where token_hash = $1', [sha(req.cookies[COOKIE]!), branch_id])
    return { ok: true }
  })
}
