import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, dirname } from 'node:path'
import { buildApp, newSetupCode } from './app.ts'
import { config, lockData } from './config.ts'
import { connect } from './db/index.ts'
import { migrate } from './db/migrate.ts'
import { accrueAll } from './modules/wards.ts'
import { seedBase } from './seed/base.ts'
import { saveEmbedded } from './tools/files.ts'

async function start() {
  if (!config.url) lockData(config.dir)
  const db = await connect({ url: config.url, dir: config.dir, timezone: config.timezone })
  await migrate(db); await seedBase(db)
  if (config.demo) await (await import('./seed/demo.ts')).seedDemo(db)

  const setupCode = config.setupCode ?? newSetupCode()
  const docker = existsSync('/.dockerenv') // the addresses seen inside a container are of no use outside it
  const localSetup = !docker && !config.trustProxy
  const app = await buildApp(db, { setupCode, localSetup, trustProxy: config.trustProxy, log: true })
  await app.listen({ port: config.port, host: config.host })

  const lan = config.host === '0.0.0.0' && !docker ? Object.values(networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => `http://${n!.address}:${config.port}`) : []
  console.log(docker ? '\nHospital system running. Open http://<this computer>:<PORT from .env> in a browser.' : `\nHospital system running at http://localhost:${config.port}`)
  if (lan.length) console.log(`On other devices in the building: ${lan.join(' or ')}`)
  if (!(await db.one('select count(*) n from users')).n) console.log(localSetup ? `\nFirst time here? Open that address on this computer and fill in the form. To do it from another device, use this setup code: ${setupCode}` : `\nFirst time here? Open that address and enter this setup code: ${setupCode}`)
  if (!config.url && !config.demo) console.log(`\nUsing the built-in database in ${config.dir}. It is meant for trying things out: a power cut can damage it. For real patients use the Windows installer, Docker, or set DATABASE_URL to a PostgreSQL server.`)

  let busy = false, saved = ''
  const hourly = async () => {
    if (busy) return
    busy = true
    try {
      await accrueAll(db)
      await db.query(`delete from sessions where last_seen_at < now() - interval '2 days'`)
      const today = new Date().toISOString().slice(0, 10)
      if (!config.url && !config.demo && saved !== today) { await saveEmbedded(db, join(dirname(config.dir), 'backups'), 'daily', 14); saved = today }
    } catch (e: any) { console.error('Hourly work:', e.message) } finally { busy = false }
  }
  void hourly()
  const timer = setInterval(hourly, 60 * 60 * 1000)

  let closing = false
  const stop = async () => {
    if (closing) return
    closing = true
    clearInterval(timer); await app.close(); await db.close(); process.exit(0)
  }
  process.on('SIGINT', stop); process.on('SIGTERM', stop)
  if (process.platform === 'win32') process.on('SIGHUP', stop) // the window was closed
}
start().catch((e) => { console.error(`\nCould not start: ${e.message}`); process.exit(1) })
