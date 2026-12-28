import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { balance, ok, patient, refused, serviceId, visit, world, type World } from './helpers.ts'
import { TOTALS } from '../server/modules/billing.ts'

let w: World, cashier: any, boss: any, clerk: any, con: number, lab: number
before(async () => { w = await world(); cashier = await w.as('Cashier'); boss = await w.as('Accountant'); clerk = await w.as('Receptionist'); con = await serviceId(w, 'CON-GEN', 50000); lab = await serviceId(w, 'LAB-FBC', 60000) })
after(() => w.close())

/** The rule everything else rests on: the ledger and the bills always say the same thing. */
async function agree() {
  const t = await w.db.one(`select coalesce(sum(patient_share + moved_to_patient - paid),0)::bigint patients, coalesce(sum(payer_share - claim_settled),0)::bigint payers from (${TOTALS}) x`)
  assert.equal(await balance(w, '1200'), t.patients, 'owed by patients'); assert.equal(await balance(w, '1210'), t.payers, 'owed by insurers')
  const { d } = await w.db.one('select coalesce(sum(debit - credit),0)::bigint d from journal_lines'); assert.equal(d, 0)
}
const invoiceOf = async (visitId: number) => (await w.db.one('select id from invoices where visit_id = $1', [visitId])).id as number
const pay = (who: any, id: number, amount: number, more = {}) => who('POST', `/invoices/${id}/payments`, { amount, method: 'cash', request_id: randomUUID(), ...more })

test('the database refuses an entry that does not balance, and any change to the books', async () => {
  await assert.rejects(w.db.tx(async (t) => {
    const j = await t.one(`insert into journals (entry_no, memo) values ('X', 'bad') returning id`)
    await t.query(`insert into journal_lines (journal_id, account, debit) values ($1, '1000', 100)`, [j.id])
  }), /does not balance/)
  ok(await boss('POST', '/journals', { date: '2026-01-05', memo: 'Capital', lines: [{ account: '1020', debit: 1000000 }, { account: '3000', credit: 1000000 }] }))
  refused(await boss('POST', '/journals', { date: '2026-01-05', memo: 'Bad', lines: [{ account: '1020', debit: 5 }, { account: '3000', credit: 4 }] }), 400, /equal/)
  await assert.rejects(w.db.query('update journal_lines set debit = 1'), /append-only/)
})

test('a cashier needs a shift, and money in equals money counted', async () => {
  const { visit: v } = await visit(w, { serviceId: con }), id = await invoiceOf(v.id)
  const r = await pay(cashier, id, 50000); refused(r, 409, /shift/); assert.equal(r.body.need_shift, true)
  ok(await cashier('POST', '/shift/open', { opening_float: 100000 }))
  refused(await cashier('POST', '/shift/open', {}), 409, /already have/)
  refused(await pay(cashier, id, 50001), 400, /more than the patient owes/)
  ok(await pay(cashier, id, 20000)); ok(await pay(cashier, id, 30000)); await agree()
  refused(await pay(cashier, id, 1), 400, /Nothing is owed/)
  const s = ok(await cashier('GET', '/shift')); assert.equal(s.cash, 50000)
  refused(await cashier('POST', '/shift/close', { counted_cash: 149000 }), 400, /does not match/)
  ok(await cashier('POST', '/shift/close', { counted_cash: 149000, note: 'KSh 10 short' }))
  assert.equal(await balance(w, '5810'), 1000); await agree()
  ok(await cashier('POST', '/shift/open', { opening_float: 0 }))
})

test('sending a payment twice gives one receipt', async () => {
  const { visit: v } = await visit(w, { serviceId: con }), id = await invoiceOf(v.id), request_id = randomUUID()
  const [a, b] = await Promise.all([pay(cashier, id, 50000, { request_id }), pay(cashier, id, 50000, { request_id })])
  assert.equal(ok(a).id, ok(b).id)
  assert.equal((await w.db.one('select count(*) n from payments where invoice_id = $1', [id])).n, 1)
  const other = await invoiceOf((await visit(w, { serviceId: con })).visit.id)
  refused(await pay(cashier, other, 50000, { request_id }), 409)
  await agree()
})

test('two people cannot both take the full amount', async () => {
  const { visit: v } = await visit(w, { serviceId: con }), id = await invoiceOf(v.id), second = await w.as('Cashier')
  ok(await second('POST', '/shift/open', {}))
  const r = await Promise.all([pay(cashier, id, 50000), pay(second, id, 50000)])
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 400]); await agree()
})

test('an M-Pesa code is checked and works once', async () => {
  const one = await invoiceOf((await visit(w, { serviceId: con })).visit.id), two = await invoiceOf((await visit(w, { serviceId: con })).visit.id)
  refused(await pay(cashier, one, 100, { method: 'mpesa' }), 400, /transaction code/)
  refused(await pay(cashier, one, 100, { method: 'mpesa', reference: 'ABC' }), 400, /10 letters/)
  ok(await pay(cashier, one, 50000, { method: 'mpesa', reference: 'tls4h7k2qx' }))
  refused(await pay(cashier, two, 50000, { method: 'mpesa', reference: 'TLS4H7K2QX' }), 409, /already been used/)
  assert.equal(await balance(w, '1010'), 50000); await agree()
})

test('discounts, cancelled charges and refunds keep the books right', async () => {
  const { visit: v } = await visit(w, { serviceId: con }), id = await invoiceOf(v.id)
  const c = ok(await cashier('POST', `/invoices/${id}/charges`, { service_id: lab, quantity: 2 })); assert.equal(c.amount, 120000)
  refused(await cashier('POST', `/charges/${c.id}/adjust`, { discount: 100, reason: 'friend' }), 403)
  ok(await boss('POST', `/charges/${c.id}/adjust`, { discount: 20000, reason: 'Hardship' })); await agree()
  assert.equal(await balance(w, '4900'), 20000)
  ok(await boss('POST', `/charges/${c.id}/adjust`, { discount: 5000, reason: 'Corrected' })); await agree()
  const p = ok(await pay(cashier, id, 165000)); await agree()
  ok(await boss('POST', `/charges/${c.id}/void`, { reason: 'Not done' })); await agree()
  refused(await boss('POST', `/charges/${c.id}/void`, { reason: 'Again' }), 409)
  assert.equal(await balance(w, '4900'), 0); assert.equal(ok(await boss('GET', `/invoices/${id}`)).balance, -115000)
  refused(await cashier('POST', `/payments/${p.id}/refund`, { amount: 115000, reason: 'Test cancelled' }), 403)
  ok(await boss('POST', '/shift/open', { opening_float: 200000 }))
  ok(await boss('POST', `/payments/${p.id}/refund`, { amount: 115000, reason: 'Test cancelled' })); await agree()
  refused(await boss('POST', `/payments/${p.id}/refund`, { amount: 60000, reason: 'More' }), 400, /more than was paid/)
  assert.equal(ok(await boss('GET', `/invoices/${id}`)).balance, 0)
})

test('insurance: own prices, split bills, and short-paid claims', async () => {
  const payer = (await w.db.one(`insert into payers (name, kind, cover_percent, needs_preauth) values ('Jubilee', 'insurer', 80, true) returning id`)).id
  await w.db.query('insert into payer_prices (payer_id, service_id, price) values ($1,$2,$3)', [payer, lab, 40000])
  const settle = async (shortfall: string, paid: number) => {
    const p = await patient(w)
    const cover = ok(await clerk('POST', `/patients/${p.id}/cover`, { payer_id: payer, member_no: 'JB-1' }))
    const v = ok(await clerk('POST', '/visits', { patient_id: p.id, type: 'outpatient', cover_id: cover.id, service_id: con })), id = await invoiceOf(v.id)
    ok(await cashier('POST', `/invoices/${id}/charges`, { service_id: lab }))
    const bill = ok(await cashier('GET', `/invoices/${id}`))
    assert.equal(bill.total, 90000); assert.equal(bill.payer_share, 72000); assert.equal(bill.balance, 18000); await agree()
    ok(await pay(cashier, id, 18000)); ok(await clerk('POST', `/visits/${v.id}/close`, {})); await agree()
    refused(await cashier('POST', `/invoices/${id}/charges`, { service_id: lab }), 409, /closed/)
    const claim = (await w.db.one('select * from claims where invoice_id = $1', [id])); assert.equal(claim.amount, 72000)
    refused(await boss('POST', `/claims/${claim.id}/settle`, { paid: 1 }), 409)
    refused(await boss('POST', `/claims/${claim.id}/submit`, {}), 400, /pre-authorisation/)
    ok(await boss('POST', `/claims/${claim.id}/submit`, { preauth_no: 'PA1' }))
    refused(await boss('POST', `/claims/${claim.id}/settle`, { paid: 72001, shortfall }), 400, /more than was claimed/)
    ok(await boss('POST', `/claims/${claim.id}/settle`, { paid, shortfall })); await agree()
    return ok(await cashier('GET', `/invoices/${id}`))
  }
  assert.equal((await settle('patient', 60000)).balance, 12000, 'the patient owes what the insurer did not pay')
  const before = await balance(w, '5800')
  assert.equal((await settle('write_off', 60000)).balance, 0); assert.equal(await balance(w, '5800') - before, 12000)
})

test('changing who pays moves the debt', async () => {
  const p = await patient(w), v = (await visit(w, { serviceId: con }, p)).visit, id = await invoiceOf(v.id)
  const cover = ok(await clerk('POST', `/patients/${p.id}/cover`, { payer_id: 1, member_no: 'SHA-1' }))
  ok(await clerk('POST', `/visits/${v.id}/payer`, { cover_id: cover.id })); await agree()
  assert.equal(ok(await cashier('GET', `/invoices/${id}`)).balance, 0)
  ok(await clerk('POST', `/visits/${v.id}/payer`, {})); await agree()
  assert.equal(ok(await cashier('GET', `/invoices/${id}`)).balance, 50000)
  await w.db.query(`update patient_cover set valid_to = current_date - 1 where id = $1`, [cover.id])
  refused(await clerk('POST', `/visits/${v.id}/payer`, { cover_id: cover.id }), 409, /ended/)
})

test('closed months cannot be posted to, and the statements add up', async () => {
  ok(await boss('POST', '/expenses', { date: '2026-02-10', account: '5200', amount: 250000, method: 'bank', payee: 'Kenya Power' }))
  ok(await boss('PUT', '/ledger/lock', { locked_to: '2026-06-30' }))
  refused(await boss('POST', '/expenses', { date: '2026-06-30', account: '5200', amount: 1, method: 'bank', payee: 'Late' }), 409, /closed/)
  ok(await boss('POST', '/expenses', { date: '2026-07-01', account: '5200', amount: 1, method: 'bank', payee: 'In time' }))
  const s = ok(await boss('GET', '/ledger/statements?from=2026-01-01&to=2099-12-31'))
  assert.equal(s.total_assets, s.total_claims)
  const tb = ok(await boss('GET', '/ledger/trial-balance')); assert.equal(tb.reduce((n: number, r: any) => n + r.debit - r.credit, 0), 0)
})
