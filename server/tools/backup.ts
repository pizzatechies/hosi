import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { config, lockData } from '../config.ts'
import { connect } from '../db/index.ts'
import { pgEnv, saveEmbedded, stamp } from './files.ts'

// npm run backup [folder]
process.umask(0o077) // only this account can read the copies
const folder = resolve(process.argv[2] ?? 'backups')
try {
  if (config.url) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const file = join(folder, `hospital-${stamp()}.dump`)
    const r = spawnSync('pg_dump', ['--format=custom', '--no-owner', `--file=${file}`], { env: pgEnv(config.url), stdio: 'inherit' })
    if (r.error) throw new Error('pg_dump is not installed on this computer. Install the PostgreSQL client tools.')
    if (r.status) throw new Error('The backup did not finish.')
    console.log(`Saved ${file}`)
  } else {
    if (!existsSync(config.dir)) throw new Error(`There is no hospital data in ${config.dir}.`)
    lockData(config.dir)
    const db = await connect({ dir: config.dir, timezone: config.timezone })
    console.log(`Saved ${await saveEmbedded(db, folder, 'hospital')}`)
    await db.close()
  }
  console.log('Keep a copy away from this computer. It holds patient records, so store it safely.')
  process.exit(0)
} catch (e: any) { console.error(e.message); process.exit(1) }
