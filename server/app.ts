import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import statics from '@fastify/static'
import type { Db } from './db/index.ts'
import { makeRoute } from './core/api.ts'
import { authRoutes } from './core/auth.ts'
import { explain } from './core/errors.ts'
import { registers } from './registers/index.ts'
import { registerRoutes } from './registers/engine.ts'
import { adminRoutes } from './modules/admin.ts'
import { billingRoutes } from './modules/billing.ts'
import { bloodRoutes } from './modules/blood.ts'
import { clinicalRoutes } from './modules/clinical.ts'
import { ledgerRoutes } from './modules/ledger.ts'
import { orderRoutes } from './modules/orders.ts'
import { patientRoutes } from './modules/patients.ts'
import { peopleRoutes } from './modules/people.ts'
import { pharmacyRoutes } from './modules/pharmacy.ts'
import { reportRoutes } from './modules/reports.ts'
import { stockRoutes } from './modules/stock.ts'
import { visitRoutes } from './modules/visits.ts'
import { wardRoutes } from './modules/wards.ts'

export interface AppOptions { setupCode?: string; localSetup?: boolean; trustProxy?: boolean; log?: boolean; rateLimits?: boolean }
export const newSetupCode = () => randomBytes(5).toString('hex').toUpperCase()

export async function buildApp(db: Db, o: AppOptions = {}) {
  const app = Fastify({ trustProxy: o.trustProxy ?? false, bodyLimit: 15 * 1024 * 1024, logger: o.log ? { level: 'warn' } : false, routerOptions: { maxParamLength: 200 } })
  await app.register(cookie)
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: [`'self'`], styleSrc: [`'self'`, `'unsafe-inline'`], imgSrc: [`'self'`, 'data:', 'blob:'], fontSrc: [`'self'`, 'data:'], scriptSrc: [`'self'`], objectSrc: [`'none'`], frameAncestors: [`'none'`], upgradeInsecureRequests: null } },
    // Clinics often run on plain http inside the building; https redirects belong to the proxy in front.
    strictTransportSecurity: o.trustProxy ?? false, crossOriginOpenerPolicy: false, originAgentCluster: false,
  })
  if (o.rateLimits !== false) await app.register(rateLimit, { global: false })

  // Another website cannot set this header without the browser asking us first, and we never agree.
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store')
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-hosi'] !== '1') return reply.code(403).send({ error: 'This request did not come from the hospital system.' })
    }
  })
  app.setErrorHandler((e: any, req, reply) => {
    const r = explain(e)
    if (r) return reply.code(r.status).send({ error: r.message, ...r.extra })
    if (e.statusCode === 429) return reply.code(429).send({ error: 'Too many tries. Wait a minute.' })
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: 'The request could not be read.' })
    console.error(`${req.method} ${req.url}`, e)
    return reply.code(500).send({ error: 'Something went wrong on the server. Nothing was saved. Try again, and tell your administrator if it continues.' })
  })

  app.get('/api/health', async () => { await db.one('select 1 ok'); return { ok: true } })
  authRoutes(app, db, { code: o.setupCode ?? newSetupCode(), local: (o.localSetup ?? true) && !o.trustProxy })
  const route = makeRoute(app, db)
  for (const add of [patientRoutes, visitRoutes, clinicalRoutes, orderRoutes, pharmacyRoutes, stockRoutes, bloodRoutes, wardRoutes, billingRoutes, ledgerRoutes, peopleRoutes, reportRoutes, adminRoutes]) add(route)
  registerRoutes(route, registers)

  const dist = fileURLToPath(new URL('../dist', import.meta.url))
  if (existsSync(dist)) await app.register(statics, { root: dist, setHeaders: (res, path) => { if (path.includes('/assets/')) res.header('cache-control', 'public, max-age=31536000, immutable') } })
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || !existsSync(dist)) return reply.code(404).send({ error: 'Not found.' })
    return reply.sendFile('index.html')
  })
  return app
}
