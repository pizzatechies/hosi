import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../db/index.ts'

export const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')

/** Copies the built-in database into one file, then keeps only the newest `keep` automatic copies. */
export async function saveEmbedded(db: Db, folder: string, name: string, keep?: number) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = join(folder, `${name}-${stamp()}.tar.gz`), part = `${file}.part`
  const blob = await db.embedded!.dumpDataDir('gzip')
  writeFileSync(part, Buffer.from(await blob.arrayBuffer()), { mode: 0o600 })
  renameSync(part, file) // a half-written copy never looks finished
  if (keep) for (const old of readdirSync(folder).filter((f) => f.startsWith(`${name}-`) && f.endsWith('.tar.gz')).sort().slice(0, -keep)) rmSync(join(folder, old))
  return file
}
/** Connection details for pg_dump, passed through the environment so the password never shows in the process list. */
export function pgEnv(url: string) {
  const u = new URL(url)
  return {
    ...process.env, PGHOST: u.hostname || 'localhost', PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    ...(u.searchParams.get('sslmode') ? { PGSSLMODE: u.searchParams.get('sslmode')! } : {}),
  }
}
