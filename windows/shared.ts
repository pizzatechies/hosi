import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const win = process.platform === 'win32'
/** Where the installer put the program: node.exe, app\ and pgsql\ sit side by side. */
export const PROGRAM = fileURLToPath(new URL('../../', import.meta.url))
/** Patient data and settings. Only administrators and the service account can open this folder. */
export const DATA = process.env.HOSPITAL_DATA ?? join(process.env.ProgramData ?? 'C:\\ProgramData', 'Hospital System')
export const at = {
  settings: join(DATA, 'settings.env'), database: join(DATA, 'database'), backups: join(DATA, 'backups'), logs: join(DATA, 'logs'),
  /** Creating this file asks the running system to close down tidily. */
  stop: join(DATA, 'stop'), pid: join(DATA, 'running.pid'),
}
export const TASK = 'Hospital System'
export const pgTool = (name: string) => join(process.env.PG_BIN ?? join(PROGRAM, 'pgsql', 'bin'), win ? `${name}.exe` : name)
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Runs a program to the end and returns what it said. Throws `trouble` when it fails. */
export function run(file: string, args: string[], trouble?: string, env?: NodeJS.ProcessEnv) {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, env: env ?? process.env }), said = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`.trim()
  if (trouble && (r.error || r.status)) throw new Error(`${trouble}\n${said}`)
  return { ok: !r.error && !r.status, said }
}
export const loadSettings = () => process.loadEnvFile(at.settings)
export const port = () => Number(process.env.PORT || 3000)
export const databaseUrl = (name = 'hospital', user = 'hospital', password = process.env.DB_PASSWORD) => `postgres://${user}:${password}@127.0.0.1:${process.env.DB_PORT}/${name}`
/** What the hospital system on this port says about itself, or undefined when nothing answers. */
export const answer = async (p = port()): Promise<any> => fetch(`http://127.0.0.1:${p}/api/public`, { signal: AbortSignal.timeout(2500) }).then((r) => (r.ok ? r.json() : undefined)).catch(() => undefined)
/** Where other devices can open it. Adapters that only exist inside this computer come last, if they are all there is. */
export function addresses() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((n) => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')).map((n) => ({ name, url: `http://${n.address}:${port()}` })))
  const real = all.filter((n) => !/vEthernet|VirtualBox|VMware|WSL|Docker|Hyper-V/i.test(n.name))
  return (real.length ? real : all).map((n) => n.url)
}

export async function wait(seconds: number) { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(700)) if (await answer()) return true; return false }
export async function start() { run('schtasks', ['/run', '/tn', TASK], 'Windows did not start the hospital system.'); return wait(180) }
/** Asks the system to close down tidily, and only then insists. */
export async function stop() {
  const databaseUp = () => existsSync(join(at.database, 'postmaster.pid'))
  if (await answer()) { writeFileSync(at.stop, ''); for (let i = 0; i < 100 && (await answer() || databaseUp()); i++) await sleep(500) }
  run('schtasks', ['/end', '/tn', TASK])
  const pid = existsSync(at.pid) ? readFileSync(at.pid, 'utf8') : ''
  if (pid) run('taskkill', ['/f', '/fi', `PID eq ${pid}`, '/fi', 'IMAGENAME eq node.exe'])
  if (databaseUp()) run(pgTool('pg_ctl'), ['stop', '-D', at.database, '-m', 'fast', '-w', '-t', '60'])
  await sleep(500)
}
