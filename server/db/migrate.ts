import { readdirSync, readFileSync } from 'node:fs'
import type { Db } from './index.ts'
import { tableOrder, columnSql } from '../registers/index.ts'

const dir = new URL('./migrations/', import.meta.url)

/** Brings the database up to date. Safe to run on every start: it only ever adds. */
export async function migrate(db: Db) {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
  const done = new Set((await db.query<{ name: string }>('select name from schema_migrations')).map((r) => r.name))
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue
    const sql = readFileSync(new URL(name, dir), 'utf8')
    await db.exec(`begin;\n${sql}\ninsert into schema_migrations (name) values ('${name}');\ncommit;`)
  }
  await syncRegisters(db)
}

/** Registers declare their own columns. Missing tables and columns are created; nothing is dropped or altered. */
async function syncRegisters(db: Db) {
  const have = new Map<string, Set<string>>()
  for (const r of await db.query<{ t: string; c: string }>(
    `select table_name t, column_name c from information_schema.columns where table_schema = 'public'`)) {
    if (!have.has(r.t)) have.set(r.t, new Set())
    have.get(r.t)!.add(r.c)
  }
  const sql: string[] = []
  for (const r of tableOrder) {
    const cols = have.get(r.table)
    if (r.core) {
      for (const f of r.fields) if (!cols?.has(f.name)) throw new Error(`Register ${r.key}: column ${f.name} is missing from ${r.table}`)
      continue
    }
    const base = [
      'id bigint generated always as identity primary key', 'created_at timestamptz not null default now()', 'created_by bigint references users',
      'updated_at timestamptz not null default now()', 'archived_at timestamptz',
      ...(r.branch ? ['branch_id bigint not null references branches'] : []), ...(r.visit ? ['visit_id bigint references visits'] : []),
    ]
    if (!cols) {
      sql.push(`create table ${r.table} (${[...base, ...r.fields.map(columnSql)].join(', ')})`)
      if (r.fields.some((f) => f.name === 'patient_id')) sql.push(`create index on ${r.table} (patient_id)`)
    } else for (const f of r.fields) if (!cols.has(f.name)) sql.push(`alter table ${r.table} add column ${columnSql(f).replace(' not null', '')}`)
  }
  if (sql.length) await db.exec(sql.join(';\n'))
}
