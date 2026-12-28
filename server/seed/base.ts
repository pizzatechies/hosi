import type { Db } from '../db/index.ts'
import { MODULES, ROLES } from '../core/access.ts'
import { ACCOUNTS } from '../modules/ledger.ts'
import { ANALYTES, DEPARTMENTS, FREE_TEXT, ICD, INTERACTIONS, SERVICES, VACCINES } from './catalogue.ts'

/** Fills a new database once. New departments and built-in accounts are also added when an older installation is updated. */
export async function seedBase(db: Db) {
  await db.tx(async (t) => {
    for (const m of MODULES) await t.query('insert into modules (key) values ($1) on conflict do nothing', [m.key])
    for (const [code, name, kind] of ACCOUNTS) await t.query('insert into accounts (code, name, kind, is_system) values ($1,$2,$3,true) on conflict do nothing', [code, name, kind])
    const { n } = await t.one('select count(*) n from roles')
    if (n) {
      await t.query(`update roles set permissions = $1 where name = 'Administrator'`, [ROLES[0]!.permissions])
      return
    }
    for (const r of ROLES) await t.query('insert into roles (name, description, is_system, permissions) values ($1,$2,true,$3)', [r.name, r.description, [...new Set(r.permissions)]])
    const branch = await t.one(`insert into branches (name, code) values ('Main branch', 'MAIN') returning id`)
    await t.query(`insert into stores (branch_id, name, kind) values ($1, 'Pharmacy', 'pharmacy'), ($1, 'Main store', 'main')`, [branch.id])
    for (const [name, kind] of DEPARTMENTS) await t.query('insert into departments (name, kind) values ($1,$2)', [name, kind])
    for (const [code, name, row] of ICD) await t.query('insert into icd_codes (code, name, moh_row) values ($1,$2,$3)', [code, name, row ?? null])
    for (const [name, dose, due, max, sex, route] of VACCINES) await t.query('insert into vaccines (name, dose, due_days, max_days, sex, route) values ($1,$2,$3,$4,$5,$6)', [name, dose, due, max, sex, route])
    for (const [a, b, severity, note] of INTERACTIONS) await t.query('insert into drug_interactions (a, b, severity, note) values ($1,$2,$3,$4)', [a, b, severity, note])
    await t.query(`insert into payers (name, kind) values ('Social Health Authority (SHA)', 'sha')`)
    for (const [code, name, category, , specimen] of SERVICES) {
      const s = await t.one('insert into services (code, name, category, specimen) values ($1,$2,$3,$4) returning id', [code, name, category, specimen ?? null])
      let sort = 0
      for (const [part, second, third] of ANALYTES[code] ?? []) {
        const choice = Array.isArray(second)
        const a = await t.one('insert into lab_analytes (service_id, name, unit, kind, choices, abnormal_choices, sort) values ($1,$2,$3,$4,$5,$6,$7) returning id',
          [s.id, part, choice ? null : second, choice ? 'choice' : 'number', choice ? second : null, choice ? third : null, sort++])
        if (!choice) for (const [sex, lo, hi, low, high, cl, ch] of third as any[]) await t.query('insert into lab_ranges (analyte_id, sex, min_age_days, max_age_days, low, high, critical_low, critical_high) values ($1,$2,$3,$4,$5,$6,$7,$8)', [a.id, sex, lo, hi, low, high, cl ?? null, ch ?? null])
      }
      for (const part of FREE_TEXT[code] ?? []) await t.query(`insert into lab_analytes (service_id, name, kind, sort) values ($1,$2,'text',$3)`, [s.id, part, sort++])
    }
  })
}
