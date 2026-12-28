import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { pgEnv } from '../server/tools/files.ts'
import { answer, at, databaseUrl, loadSettings, pgTool, port, run } from './shared.ts'

// Windows starts this with the computer. It looks after the hospital's own PostgreSQL, then runs the hospital system.
loadSettings()
for (const d of [at.logs, at.backups]) mkdirSync(d, { recursive: true })
rmSync(at.stop, { force: true })
if (await answer()) { console.log('The hospital system is already running.'); process.exit(0) }
writeFileSync(at.pid, String(process.pid))
process.on('exit', () => rmSync(at.pid, { force: true }))

function createDatabase() {
  console.log('First start: preparing the database')
  const fresh = `${at.database}.new`, secret = `${at.database}.pw`
  rmSync(fresh, { recursive: true, force: true }) // only ever a first start that was cut short
  writeFileSync(secret, process.env.DB_ADMIN_PASSWORD!, { mode: 0o600 })
  try {
    run(pgTool('initdb'), ['-D', fresh, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${secret}`, '-E', 'UTF8', '--locale=C', '--locale-provider=icu', '--icu-locale=en-US'], 'The database could not be prepared.')
  } finally { rmSync(secret, { force: true }) }
  appendFileSync(join(fresh, 'postgresql.conf'), `\n# Hospital System: only this computer may reach the database directly.\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\n`)
  renameSync(fresh, at.database)
}
const master = async () => { const c = new pg.Client({ connectionString: databaseUrl('postgres', 'postgres', process.env.DB_ADMIN_PASSWORD) }); c.on('error', () => {}); await c.connect(); return c }
async function ownDatabase() {
  if (!existsSync(join(at.database, 'PG_VERSION'))) createDatabase()
  // Still running after a crash of this program? Then carry on with it. Only a real connection proves that: after a
  // power cut the old process number may belong to something else.
  const running = await master().then(async (c) => { await c.end(); return true }, () => false)
  if (!running) {
    const log = join(at.logs, 'database.log')
    // pg_ctl leaves the database holding its output open, so nothing may wait for that output.
    const code = await new Promise((done) => spawn(pgTool('pg_ctl'), ['start', '-D', at.database, '-l', log, '-w', '-t', '180', '-o', `-p ${process.env.DB_PORT}`], { stdio: 'ignore', windowsHide: true }).on('exit', done).on('error', (e) => done(e.message)))
    if (code !== 0) throw new Error(`The database did not start (${code}). See ${log}`)
  }
  process.on('exit', () => run(pgTool('pg_ctl'), ['stop', '-D', at.database, '-m', 'fast', '-w', '-t', '60']))
  const c = await master()
  try {
    // The hospital system signs in with an ordinary account, not the database administrator's.
    if (!(await c.query(`select 1 from pg_roles where rolname = 'hospital'`)).rowCount) await c.query(`create role hospital login createdb password ${c.escapeLiteral(process.env.DB_PASSWORD!)}`)
    if (!(await c.query(`select 1 from pg_database where datname = 'hospital'`)).rowCount) await c.query('create database hospital owner hospital')
  } finally { await c.end() }
}

/** One file for each day of the week and one for each month, each replaced in turn. */
let copying = false
async function backup() {
  const now = new Date(), same = (f: string) => existsSync(f) && statSync(f).size > 0 && statSync(f).mtime.toDateString() === now.toDateString()
  const day = join(at.backups, `day-${now.getDay() || 7}-${now.toLocaleDateString('en-GB', { weekday: 'short' })}.dump`), month = join(at.backups, `month-${String(now.getMonth() + 1).padStart(2, '0')}.dump`), part = join(at.backups, 'unfinished.dump')
  if (copying || same(day)) return
  copying = true
  try {
    await new Promise<void>((done, fail) => {
      let said = ''
      const p = spawn(pgTool('pg_dump'), ['--format=custom', '--no-owner', `--file=${part}`], { env: pgEnv(process.env.DATABASE_URL!), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      p.stderr.on('data', (d) => { said += d }); p.on('error', fail); p.on('exit', (c) => (c ? fail(new Error(said.trim() || `stopped with ${c}`)) : done()))
    })
    renameSync(part, day); copyFileSync(day, part); renameSync(part, month)
    console.log(`Backup saved: ${day}`)
  } catch (e: any) { console.error(`BACKUP FAILED. Trying again in an hour. ${e.message}`) } finally { copying = false }
}

try {
  if (!process.env.DATABASE_URL) { await ownDatabase(); process.env.DATABASE_URL = databaseUrl() }
  await import(pathToFileURL(join(import.meta.dirname, '../server/index.ts')).href)
} catch (e: any) { console.error(`Could not start: ${e.message}`); process.exit(1) }

setTimeout(backup, 2 * 60_000); setInterval(backup, 60 * 60_000)
const watch = setInterval(() => {
  if (!existsSync(at.stop)) return
  clearInterval(watch); rmSync(at.stop, { force: true }); console.log('Closing down')
  process.emit('SIGTERM'); setTimeout(() => process.exit(0), 15_000)
}, 1000)
console.log(`Started ${new Date().toLocaleString('en-GB')} on port ${port()}`)
