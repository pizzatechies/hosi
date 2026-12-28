import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import pg from 'pg'
import { PGlite, types as T } from '@electric-sql/pglite'

type Row = Record<string, any>
export interface Tx {
  query<R = Row>(sql: string, params?: unknown[]): Promise<R[]>
  /** The first row, or undefined. */
  maybe<R = Row>(sql: string, params?: unknown[]): Promise<R | undefined>
  /** The first row. Throws when there is none. */
  one<R = Row>(sql: string, params?: unknown[]): Promise<R>
}
export interface Db extends Tx {
  kind: 'postgres' | 'embedded'
  tx<R>(fn: (t: Tx) => Promise<R>): Promise<R>
  exec(sql: string): Promise<void>
  close(): Promise<void>
  embedded?: PGlite
}
export interface ConnectOptions { url?: string; dir?: string; timezone?: string }

const toInt = (v: string) => {
  const n = Number(v)
  if (!Number.isSafeInteger(n)) throw new Error(`Number out of range: ${v}`)
  return n
}
const toIso = (v: string) => new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toISOString()
const parsers = {
  [T.INT8]: toInt, [T.NUMERIC]: Number, [T.DATE]: (v: string) => v, [T.TIMESTAMPTZ]: toIso, [T.TIME]: (v: string) => v.slice(0, 5),
}

function wrap(run: (sql: string, params: unknown[]) => Promise<Row[]>): Tx {
  const query = (sql: string, params: unknown[] = []) => run(sql, params) as Promise<any[]>
  return {
    query,
    maybe: async (sql, params) => (await query(sql, params))[0],
    one: async (sql, params) => {
      const rows = await query(sql, params)
      if (!rows[0]) throw new Error('Expected a row and found none')
      return rows[0]
    },
  }
}

export async function connect(o: ConnectOptions = {}): Promise<Db> {
  const timezone = o.timezone ?? 'Africa/Nairobi'
  if (!/^[A-Za-z0-9_+\-/]+$/.test(timezone)) throw new Error('Invalid time zone')
  if (o.url) {
    const pool = new pg.Pool({
      connectionString: o.url, max: 20, options: `-c timezone=${timezone}`,
      types: { getTypeParser: ((oid: number, fmt: any) => (parsers as any)[oid] ?? pg.types.getTypeParser(oid, fmt)) as any },
    })
    pool.on('error', (e) => console.error('Database connection lost:', e.message))
    return {
      kind: 'postgres', ...wrap(async (s, p) => (await pool.query(s, p)).rows),
      async tx(fn) {
        const c = await pool.connect()
        let broken: Error | undefined
        try {
          await c.query('begin')
          const out = await fn(wrap(async (s, p) => (await c.query(s, p)).rows))
          await c.query('commit')
          return out
        } catch (e) {
          await c.query('rollback').catch((r) => { broken = r })
          throw e
        } finally { c.release(broken) }
      },
      exec: async (s) => { await pool.query(s) },
      close: () => pool.end(),
    }
  }
  if (o.dir) mkdirSync(dirname(o.dir), { recursive: true })
  const lite = new PGlite(o.dir ?? 'memory://', { parsers })
  await lite.waitReady
  await lite.exec(`set timezone = '${timezone}'`)
  return {
    kind: 'embedded', embedded: lite, ...wrap(async (s, p) => (await lite.query(s, p as any[])).rows as Row[]),
    tx: (fn) => lite.transaction((c) => fn(wrap(async (s, p) => (await c.query(s, p as any[])).rows as Row[]))) as Promise<any>,
    exec: async (s) => { await lite.exec(s) },
    close: () => lite.close(),
  }
}
