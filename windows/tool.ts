import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import pg from 'pg'
import { pgEnv, stamp } from '../server/tools/files.ts'
import { addresses, answer, at, databaseUrl, loadSettings, pgTool, port, run, sleep, start, stop } from './shared.ts'

// "Look after the system" in the start menu. Also works by name: status, password <username>, backup, restore <file>, restart
loadSettings()
const own = !process.env.DATABASE_URL, url = process.env.DATABASE_URL ??= databaseUrl()

async function status() {
  const a = await answer()
  console.log(a ? `The hospital system is running.\n  On this computer: http://localhost:${port()}\n  On other devices: ${addresses().join(' or ') || 'this computer is not on a network'}` : `The hospital system is not running. Choose Restart, or read ${join(at.logs, 'hospital.log')}`)
  if (a?.needs_setup) console.log(`  Not set up yet. Open it on this computer to begin. To do it from another device, the setup code is ${process.env.SETUP_CODE}`)
  const copies = existsSync(at.backups) ? readdirSync(at.backups).filter((f) => f.endsWith('.dump')).map((f) => statSync(join(at.backups, f)).mtime).sort((x, y) => +y - +x) : []
  console.log(`  Last backup: ${copies[0]?.toLocaleString('en-GB') ?? 'none yet'}, in ${at.backups}`)
}
async function password(username: string) {
  if (spawnSync(process.execPath, [join(import.meta.dirname, '../server/tools/reset-password.ts'), username], { stdio: 'inherit' }).status) throw new Error('The password was not changed.')
}
function backup() {
  mkdirSync(at.backups, { recursive: true })
  const file = join(at.backups, `hospital-${stamp()}.dump`)
  run(pgTool('pg_dump'), ['--format=custom', '--no-owner', `--file=${file}.part`], 'The backup did not finish.', pgEnv(url))
  renameSync(`${file}.part`, file) // a half-written copy never looks finished
  console.log(`Saved ${file}\nCopy it to another place, such as a locked drive. It holds patient records.`)
}
/** Loads the copy beside the present records and only then swaps them, so nothing is lost if the copy is bad. */
async function restore(file: string) {
  if (!own) throw new Error('This hospital uses its own PostgreSQL server. Restore it there with pg_restore.')
  if (!existsSync(file)) throw new Error(`There is no file ${file}`)
  const env = pgEnv(url), tag = stamp().replace(/-/g, '_'), fresh = `hospital_restored_${tag}`, old = `hospital_before_${tag}`
  run(pgTool('pg_restore'), ['--list', file], 'That file is not a backup of this system.')
  const c = new pg.Client({ connectionString: databaseUrl('postgres') }); await c.connect()
  try {
    await c.query(`create database ${fresh}`)
    try { run(pgTool('pg_restore'), ['--no-owner', '--exit-on-error', '--single-transaction', `--dbname=${fresh}`, file], 'The backup could not be read. The present records are untouched.', env) } catch (e) { await c.query(`drop database ${fresh}`); throw e }
    const f = new pg.Client({ connectionString: databaseUrl(fresh) }); await f.connect()
    const n = (await f.query('select count(*)::int n from patients')).rows[0].n; await f.end()
    await c.query('alter database hospital with allow_connections false')
    try {
      for (let i = 0; ; i++) {
        await c.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = 'hospital'`)
        try { await c.query(`alter database hospital rename to ${old}`); break } catch (e) { if (i > 20) throw e; await sleep(250) }
      }
    } catch (e) { await c.query('alter database hospital with allow_connections true'); throw e }
    await c.query(`alter database ${fresh} rename to hospital`)
    console.log(`Restored ${n} patients. The records from before are kept in the database "${old}".`)
  } finally { await c.end() }
  await restart()
}
async function restart() { console.log('Restarting'); await stop(); console.log(await start() ? 'Running again.' : `It has not answered yet. See ${join(at.logs, 'hospital.log')}`) }

const [what, arg] = process.argv.slice(2)
try {
  if (what === 'status') await status()
  else if (what === 'password' && arg) await password(arg)
  else if (what === 'backup') backup()
  else if (what === 'restore' && arg) await restore(arg)
  else if (what === 'restart') await restart()
  else {
    const io = createInterface({ input: process.stdin, output: process.stdout }), ask = async (q: string) => (await io.question(q)).trim().replace(/^"|"$/g, '')
    await status()
    for (;;) {
      const n = await ask('\n1  Reset a password\n2  Make a backup now\n3  Go back to a backup\n4  Restart the system\n5  Close\n\nType a number: ')
      try {
        if (n === '1') await password(await ask('Username: '))
        else if (n === '2') backup()
        else if (n === '3') { const f = await ask(`Backups are in ${at.backups}\nDrag the file here, or type its full path: `); if (/^yes$/i.test(await ask('Everything entered after that backup disappears from the system. Type yes to go on: '))) await restore(f); else console.log('Nothing was changed.') }
        else if (n === '4') await restart()
        else if (n === '5') break
      } catch (e: any) { console.log(`\n${e.message}`) }
    }
    io.close()
  }
  process.exit(0)
} catch (e: any) { console.error(e.message); process.exit(1) }
