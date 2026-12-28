import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connect } from '../server/db/index.ts'
import { migrate } from '../server/db/migrate.ts'
import { seedBase } from '../server/seed/base.ts'
import { seedDemo } from '../server/seed/demo.ts'
import { TOTALS } from '../server/modules/billing.ts'

test('the demo hospital loads, and its books, bills and stock agree', async () => {
  const db = await connect(); await migrate(db); await seedBase(db); await seedDemo(db)
  const n = async (sql: string) => (await db.one(sql)).n as number
  assert.equal(await n('select coalesce(sum(debit - credit),0)::bigint n from journal_lines'), 0)
  assert.equal(await n(`select coalesce(sum(debit - credit),0)::bigint n from journal_lines where account = '1300'`), await n('select sum(round(quantity * unit_cost))::bigint n from batches'), 'stock')
  assert.equal(await n(`select coalesce(sum(debit - credit),0)::bigint n from journal_lines where account = '1200'`), await n(`select sum(patient_share + moved_to_patient - paid)::bigint n from (${TOTALS}) x`), 'patients')
  assert.equal(await n(`select coalesce(sum(debit - credit),0)::bigint n from journal_lines where account = '1210'`), await n(`select sum(payer_share - claim_settled)::bigint n from (${TOTALS}) x`), 'insurers')
  assert.equal(await n(`select count(*) n from batches b where quantity <> (select sum(quantity) from stock_moves where batch_id = b.id)`), 0, 'every batch equals its movements')
  assert.equal(await n(`select count(*) n from beds b where (status = 'occupied') <> exists (select 1 from admissions where bed_id = b.id and status = 'admitted')`), 0)
  assert.ok(await n('select count(*) n from visits') > 150); assert.equal(await n('select count(*) n from visits where arrived_at > now()'), 0)
  await assert.rejects(db.query(`update journals set memo = 'x'`), /append-only/, 'the safeguards are back on after loading')
  await assert.rejects(db.query(`update notes set sections = '{}' where status = 'signed'`), /Signed notes/)
  await assert.rejects(db.query('delete from audit_log'), /append-only/); await assert.rejects(db.query('delete from stock_moves'), /append-only/); await assert.rejects(db.query('delete from journal_lines'), /append-only/)
  await db.close()
})
