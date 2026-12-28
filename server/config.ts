import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const yes = (v?: string) => /^(1|true|yes|on)$/i.test(v ?? '')
const demo = yes(process.env.DEMO)

/** Everything the installation can change from outside. See README.md. */
export const config = {
  demo,
  url: process.env.DATABASE_URL || undefined,
  /** Used only when there is no DATABASE_URL. The demo never shares a folder with a real hospital. */
  dir: resolve(process.env.DATA_DIR ?? (demo ? 'data/demo' : 'data/hospital')),
  timezone: process.env.TIMEZONE || 'Africa/Nairobi',
  port: Number(process.env.PORT ?? 3000),
  // The demo has known passwords, so unless told otherwise only this computer can open it.
  host: process.env.HOST ?? (demo ? '127.0.0.1' : '0.0.0.0'),
  trustProxy: yes(process.env.TRUST_PROXY),
  setupCode: process.env.SETUP_CODE || undefined,
}

/** The built-in database allows one program at a time. Two at once would damage it. */
export function lockData(dir: string) {
  const file = `${dir}.lock`
  mkdirSync(dirname(dir), { recursive: true })
  const running = (pid: number) => { try { process.kill(pid, 0); return true } catch (e: any) { return e.code === 'EPERM' } }
  for (let i = 0; i < 2; i++) {
    try {
      const f = openSync(file, 'wx'); writeSync(f, String(process.pid)); closeSync(f)
      const release = () => rmSync(file, { force: true })
      process.once('exit', release)
      return release
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e
      const pid = Number(readFileSync(file, 'utf8'))
      if (pid && pid !== process.pid && running(pid)) throw new Error('The hospital system is already running on this data. Stop it first, then try again.')
      rmSync(file, { force: true }) // left behind by a crash
    }
  }
  throw new Error('Could not lock the data folder.')
}
