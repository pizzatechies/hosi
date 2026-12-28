import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Db, Tx } from '../db/index.ts'
import type { Ctx } from './context.ts'
import { MODULES } from './access.ts'
import { currentUser } from './auth.ts'
import { Refusal } from './errors.ts'

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
/** Path parameters, query string and body arrive as one checked object. */
export type Route = <S extends z.ZodType>(method: Method, path: string, perm: string | string[] | null, schema: S,
  handler: (t: Tx, input: z.output<S>, ctx: Ctx) => Promise<unknown>) => void

export const none = z.object({})
export const id = z.coerce.number().int().positive()
export const byId = z.object({ id })
export const money = z.coerce.number().int().min(0).max(1e13)
export const day = z.string().regex(/^\d{4}-\d\d-\d\d$/, 'Use a date')
export const text = z.string().trim().max(5000)
export const need = z.string().trim().min(1, 'Fill this in').max(5000)
/** Optional values: an empty box counts as "not given". */
export const opt = <S extends z.ZodType>(s: S) => z.preprocess((v) => (v === '' || v === null ? undefined : v), s.optional())
export const page = { page: z.coerce.number().int().min(1).default(1), size: z.coerce.number().int().min(1).max(200).default(50) }

const always = new Set(MODULES.filter((m) => m.always).map((m) => m.key))

export function allowed(ctx: Ctx, perm: string | string[] | null) {
  if (perm === null) return
  const perms = [perm].flat()
  const live = perms.filter((p) => { const m = p.split('.')[0]!; return always.has(m) || ctx.on(m) })
  if (!live.length) throw new Refusal('This department is switched off. An administrator can turn it on in Settings.', 404)
  if (!live.some((p) => ctx.can(p))) throw new Refusal('Your role does not allow this. Ask an administrator if you need it.', 403)
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value)
  if (r.success) return r.data
  const fields: Record<string, string> = {}
  for (const i of r.error.issues) fields[i.path.join('.')] ??= /expected (string|number)|received (undefined|NaN)/i.test(i.message) ? 'Fill this in' : i.message
  throw new Refusal('Check the highlighted boxes.', 400, { fields })
}

export function makeRoute(app: FastifyInstance, db: Db): Route {
  return (method, path, perm, schema, handler) => {
    app.route({
      method, url: `/api${path}`,
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        const ctx = await currentUser(db, req)
        ctx.reply = reply
        allowed(ctx, perm)
        const input = parse(schema, { ...(req.query as object), ...(req.body as object ?? {}), ...(req.params as object) })
        const out = await db.tx((t) => handler(t, input, ctx))
        if (!reply.sent) return reply.send(out ?? { ok: true })
      },
    })
  }
}
