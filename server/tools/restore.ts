import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { config, lockData } from '../config.ts'
import { connect } from '../db/index.ts'
import { pgEnv } from './files.ts'

// npm run restore <file>. Only ever writes into an empty place, so it cannot destroy current records.
const file = process.argv[2]
try {
  if (!file || !existsSync(file)) throw new Error('Say which backup to restore, for example: npm run restore backups/hospital-2027-01-01-02-00-00.tar.gz')
  if (config.url) {
    const db = await connect({ url: config.url }), { n } = await db.one(`select count(*) n from information_schema.tables where table_schema = 'public'`); await db.close()
    if (n) throw new Error('This database already holds data. Create a new empty database, point DATABASE_URL at it, and restore there.')
    const r = spawnSync('pg_restore', ['--no-owner', '--exit-on-error', '--single-transaction', `--dbname=${pgEnv(config.url).PGDATABASE}`, file], { env: pgEnv(config.url), stdio: 'inherit' })
    if (r.error) throw new Error('pg_restore is not installed on this computer. Install the PostgreSQL client tools.')
    if (r.status) throw new Error('The restore did not finish. Nothing was changed.')
  } else {
    if (existsSync(config.dir)) throw new Error(`${config.dir} already holds data. Rename that folder first, then restore.`)
    lockData(config.dir)
    const db = await PGlite.create({ dataDir: config.dir, loadDataDir: new Blob([readFileSync(file)], { type: 'application/x-gzip' }) })
    const { rows } = await db.query<any>('select count(*)::int n from patients'); await db.close()
    console.log(`Patients found: ${rows[0].n}`)
  }
  console.log('Restored. Start the system and check a few recent records.')
  process.exit(0)
} catch (e: any) { console.error(e.message); process.exit(1) }
