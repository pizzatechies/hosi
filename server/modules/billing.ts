import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { audit, getSettings, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { byId, day, id, money, need, none, opt, page, text, type Route } from '../core/api.ts'
import { incomeAccount, moneyAccount, post } from './ledger.ts'

export const TOTALS = `
  select i.id invoice_id, coalesce(sum(c.amount),0)::bigint total, coalesce(sum(c.payer_share),0)::bigint payer_share, coalesce(sum(c.amount - c.payer_share),0)::bigint patient_share,
    coalesce((select sum(p.amount) from payments p where p.invoice_id = i.id),0)::bigint paid,
    coalesce((select cl.to_patient from claims cl where cl.invoice_id = i.id),0)::bigint moved_to_patient,
    coalesce((select cl.paid + cl.to_patient + cl.written_off from claims cl where cl.invoice_id = i.id),0)::bigint claim_settled
  from invoices i left join charges c on c.invoice_id = i.id and c.voided_at is null group by i.id`

export interface Totals { total: number; payer_share: number; patient_share: number; paid: number; balance: number; payer_balance: number }
const finish = (r: any): Totals => ({ ...r, balance: r.patient_share + r.moved_to_patient - r.paid, payer_balance: r.payer_share - r.claim_settled })

export async function invoiceTotals(t: Tx, invoiceId: number): Promise<Totals> {
  return finish(await t.one(`select * from (${TOTALS}) x where invoice_id = $1`, [invoiceId]))
}
/** The invoice row is locked first, so a bill never changes underneath a payment. */
async function lockInvoice(t: Tx, where: string, value: number) {
  const inv = await t.maybe(`select * from invoices where ${where} = $1 for update`, [value])
  if (!inv) throw notFound('Bill')
  return inv
}

export interface NewCharge {
  visitId: number; serviceId?: number | null; itemId?: number | null; description?: string; category?: string; quantity?: number
  unitPrice?: number; source?: [string, number]
}
/** Adds a line to the visit's bill at the price for its payer, and posts the income. */
export async function addCharge(t: Tx, ctx: Ctx, c: NewCharge) {
  const inv = await lockInvoice(t, 'visit_id', c.visitId)
  if (inv.status !== 'open') throw new Refusal('This bill is already closed. Open a new visit to charge more.')
  const payer = inv.payer_id ? await t.one('select * from payers where id = $1', [inv.payer_id]) : null
  let { description, category, unitPrice } = c
  if (c.serviceId) {
    const s = await t.maybe(`select s.*, pp.price payer_price from services s left join payer_prices pp on pp.service_id = s.id and pp.payer_id = $2 where s.id = $1`, [c.serviceId, inv.payer_id])
    if (!s) throw notFound('Service')
    description ??= s.name; category ??= s.category; unitPrice ??= s.payer_price ?? s.price
  } else if (c.itemId) {
    const it = await t.one('select * from items where id = $1', [c.itemId])
    description ??= [it.name, it.strength].filter(Boolean).join(' '); category ??= 'medicine'; unitPrice ??= it.price
  }
  if (!description || !category || unitPrice == null) throw new Error('A charge needs a description, category and price')
  const quantity = c.quantity ?? 1
  const amount = Math.round(quantity * unitPrice)
  const share = payer ? Math.round((amount * payer.cover_percent) / 100) : 0
  const row = await t.one(`insert into charges (invoice_id, service_id, item_id, description, category, quantity, unit_price, amount, payer_share, source_type, source_id, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [inv.id, c.serviceId ?? null, c.itemId ?? null, description, category, quantity, unitPrice, amount, share, c.source?.[0] ?? null, c.source?.[1] ?? null, ctx.userId])
  await post(t, ctx, { memo: `${inv.invoice_no} ${description}`, source: ['charge', row.id], lines: [
    { account: '1200', debit: amount - share }, { account: '1210', debit: share }, { account: incomeAccount(category), credit: amount }] })
  return row
}

async function chargeForUpdate(t: Tx, chargeId: number) {
  const { invoice_id } = await t.maybe('select invoice_id from charges where id = $1', [chargeId]) ?? (() => { throw notFound('Charge') })()
  const inv = await lockInvoice(t, 'id', invoice_id)
  if (inv.status !== 'open') throw new Refusal('This bill is already closed.')
  const c = await t.one('select * from charges where id = $1', [chargeId])
  if (c.voided_at) throw new Refusal('This charge has already been cancelled.')
  return { inv, c }
}
export async function voidCharge(t: Tx, ctx: Ctx, chargeId: number, reason: string) {
  const { inv, c } = await chargeForUpdate(t, chargeId)
  await t.query('update charges set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1', [c.id, ctx.userId, reason])
  await post(t, ctx, { memo: `Cancelled: ${inv.invoice_no} ${c.description}`, source: ['charge', c.id], lines: [
    { account: '1200', credit: c.amount - c.payer_share }, { account: '1210', credit: c.payer_share },
    { account: '4900', credit: c.discount }, { account: incomeAccount(c.category), debit: c.amount + c.discount }] })
  await audit(t, ctx, 'cancelled charge', 'invoice', inv.id, { charge: c.description, amount: c.amount, reason }, inv.patient_id)
}
export async function voidChargeFor(t: Tx, ctx: Ctx, source: [string, number], reason: string) {
  const c = await t.maybe('select id from charges where source_type = $1 and source_id = $2 and voided_at is null', source)
  if (c) await voidCharge(t, ctx, c.id, reason)
}
async function adjustCharge(t: Tx, ctx: Ctx, chargeId: number, discount: number, share: number | undefined, reason: string) {
  const { inv, c } = await chargeForUpdate(t, chargeId)
  const gross = c.amount + c.discount
  if (discount > gross) throw new Refusal('The discount is more than the charge.', 400, { fields: { discount: 'Too much' } })
  const amount = gross - discount
  const payerShare = Math.min(share ?? c.payer_share, amount)
  if (payerShare > 0 && !inv.payer_id) throw new Refusal('This bill has no insurer.', 400)
  await t.query('update charges set discount = $2, amount = $3, payer_share = $4 where id = $1', [c.id, discount, amount, payerShare])
  await post(t, ctx, { memo: `Adjusted: ${inv.invoice_no} ${c.description}`, source: ['charge', c.id], lines: [
    { account: '4900', debit: discount - c.discount }, { account: '1210', debit: payerShare - c.payer_share },
    { account: '1200', debit: (amount - payerShare) - (c.amount - c.payer_share) }] })
  await audit(t, ctx, 'adjusted charge', 'invoice', inv.id, { charge: c.description, discount, payer_share: payerShare, reason }, inv.patient_id)
}

export interface NewPayment { invoiceId: number; amount: number; method: 'cash' | 'mpesa' | 'card' | 'bank' | 'cheque'; reference?: string; requestId: string }
export async function takePayment(t: Tx, ctx: Ctx, p: NewPayment) {
  const inv = await lockInvoice(t, 'id', p.invoiceId)
  const again = await t.maybe('select * from payments where request_id = $1', [p.requestId])
  if (again) {
    if (again.invoice_id !== p.invoiceId) throw new Refusal('This request was already used for another bill.')
    return again
  }
  const shift = await t.maybe('select id from cashier_shifts where user_id = $1 and closed_at is null', [ctx.userId])
  if (!shift) throw new Refusal('Open your cashier shift before taking payments.', 409, { need_shift: true })
  const reference = p.reference?.trim().toUpperCase() || null
  if (p.method !== 'cash' && !reference) throw new Refusal('Enter the transaction code.', 400, { fields: { reference: 'Fill this in' } })
  if (p.method === 'mpesa' && !/^[A-Z0-9]{10}$/.test(reference!)) throw new Refusal('An M-Pesa code has 10 letters and numbers, like TLS4H7K2QX.', 400, { fields: { reference: '10 letters and numbers' } })
  const { balance } = await invoiceTotals(t, inv.id)
  if (p.amount > balance) throw new Refusal(balance > 0 ? 'That is more than the patient owes.' : 'Nothing is owed on this bill.', 400, { fields: { amount: 'More than the balance' } })
  const row = await t.one(`insert into payments (receipt_no, invoice_id, amount, method, reference, shift_id, request_id, received_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [await nextNumber(t, 'receipt', 'RCT'), inv.id, p.amount, p.method, reference, shift.id, p.requestId, ctx.userId])
  await post(t, ctx, { memo: `${row.receipt_no} for ${inv.invoice_no}`, source: ['payment', row.id], lines: [{ account: moneyAccount(p.method), debit: p.amount }, { account: '1200', credit: p.amount }] })
  await audit(t, ctx, 'took payment', 'invoice', inv.id, { receipt: row.receipt_no, amount: p.amount, method: p.method }, inv.patient_id)
  return row
}

async function refund(t: Tx, ctx: Ctx, paymentId: number, amount: number, reason: string) {
  const p = await t.maybe('select * from payments where id = $1', [paymentId])
  if (!p || p.amount < 0) throw notFound('Payment')
  const inv = await lockInvoice(t, 'id', p.invoice_id)
  const { back } = await t.one('select coalesce(-sum(amount),0)::bigint back from payments where refund_of = $1', [p.id])
  if (amount > p.amount - back) throw new Refusal('That is more than was paid on this receipt.', 400, { fields: { amount: 'Too much' } })
  const shift = await t.maybe('select id from cashier_shifts where user_id = $1 and closed_at is null', [ctx.userId])
  if (!shift) throw new Refusal('Open your cashier shift before refunding.', 409, { need_shift: true })
  const row = await t.one(`insert into payments (receipt_no, invoice_id, amount, method, reference, shift_id, refund_of, reason, received_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [await nextNumber(t, 'receipt', 'RCT'), inv.id, -amount, p.method, p.reference, shift.id, p.id, reason, ctx.userId])
  await post(t, ctx, { memo: `Refund ${row.receipt_no} for ${inv.invoice_no}`, source: ['payment', row.id], lines: [{ account: '1200', debit: amount }, { account: moneyAccount(p.method), credit: amount }] })
  await audit(t, ctx, 'refunded', 'invoice', inv.id, { receipt: p.receipt_no, amount, reason }, inv.patient_id)
  return row
}

/** Moves the bill to another payer and re-splits every charge. Prices already charged stay. */
export async function setPayer(t: Tx, ctx: Ctx, visitId: number, payerId: number | null, coverId: number | null) {
  const inv = await lockInvoice(t, 'visit_id', visitId)
  if (inv.status !== 'open') throw new Refusal('This bill is already closed.')
  const payer = payerId ? await t.maybe('select * from payers where id = $1 and active', [payerId]) : null
  if (payerId && !payer) throw notFound('Insurer')
  await t.query('update invoices set payer_id = $2 where id = $1', [inv.id, payerId])
  await t.query('update visits set payer_id = $2, cover_id = $3 where id = $1', [visitId, payerId, coverId])
  let move = 0
  for (const c of await t.query('select * from charges where invoice_id = $1 and voided_at is null', [inv.id])) {
    const share = payer ? Math.round((c.amount * payer.cover_percent) / 100) : 0
    move += share - c.payer_share
    if (share !== c.payer_share) await t.query('update charges set payer_share = $2 where id = $1', [c.id, share])
  }
  await post(t, ctx, { memo: `${inv.invoice_no} moved to ${payer?.name ?? 'patient'}`, source: ['invoice', inv.id], lines: [{ account: '1210', debit: move }, { account: '1200', credit: move }] })
  await audit(t, ctx, 'changed payer', 'invoice', inv.id, { payer: payer?.name ?? 'Cash' }, inv.patient_id)
}

/** Closes the bill. When an insurer owes a share, a claim is drafted. */
export async function finaliseInvoice(t: Tx, ctx: Ctx, visitId: number) {
  const inv = await lockInvoice(t, 'visit_id', visitId)
  if (inv.status === 'final') return
  await t.query(`update invoices set status = 'final', finalised_at = now(), finalised_by = $2 where id = $1`, [inv.id, ctx.userId])
  const { payer_share } = await invoiceTotals(t, inv.id)
  if (payer_share > 0) await t.query(`insert into claims (claim_no, invoice_id, payer_id, amount, created_by) values ($1,$2,$3,$4,$5)`,
    [await nextNumber(t, 'claim', 'CLM'), inv.id, inv.payer_id, payer_share, ctx.userId])
}

/** Cash outpatients pay before a service when the hospital asks for it. Emergencies and inpatients never wait. */
export async function requirePaid(t: Tx, visitId: number, urgent = false) {
  const s = await getSettings(t)
  if (!s.money.pay_first || urgent) return
  const v = await t.one('select v.type, i.id from visits v join invoices i on i.visit_id = v.id where v.id = $1', [visitId])
  if (v.type === 'emergency' || v.type === 'inpatient') return
  const { balance } = await invoiceTotals(t, v.id)
  if (balance > 0) throw new Refusal(`Waiting for payment: ${s.money.symbol} ${(balance / 100).toLocaleString('en-KE', { minimumFractionDigits: 2 })} is still owed.`, 402)
}

const INVOICE = `select i.*, p.mrn, concat_ws(' ', p.first_name, p.middle_name, p.last_name) patient_name, p.dob, p.dob_estimated, p.sex, v.visit_no, v.type visit_type, v.status visit_status, v.arrived_at, v.closed_at,
    py.name payer_name, pc.member_no, x.total, x.payer_share, x.patient_share, x.paid, (x.patient_share + x.moved_to_patient - x.paid)::bigint balance, (x.payer_share - x.claim_settled)::bigint payer_balance
  from invoices i join patients p on p.id = i.patient_id join visits v on v.id = i.visit_id left join payers py on py.id = i.payer_id left join patient_cover pc on pc.id = v.cover_id
  join (${TOTALS}) x on x.invoice_id = i.id`

export function billingRoutes(route: Route) {
  route('GET', '/invoices', 'billing.view', z.object({ q: opt(text), show: z.enum(['owing', 'open', 'today', 'all']).default('owing'), ...page }), async (t, b, ctx) => {
    const cond = { owing: 'balance > 0', open: `status = 'open'`, today: 'created_at::date = current_date', all: 'true' }[b.show]
    const where = `branch_id = $1 and ${b.q ? 'true' : cond} and ($2::text is null or patient_name ilike '%' || $2 || '%' or mrn ilike '%' || $2 || '%' or invoice_no ilike '%' || $2 || '%')`
    const p = [ctx.branchId, b.q ?? null]
    const sums = await t.one(`select count(*) n, coalesce(sum(greatest(balance, 0)),0)::bigint owed from (${INVOICE}) z where ${where}`, p)
    return { total: sums.n, owed: sums.owed, rows: await t.query(`select * from (${INVOICE}) z where ${where} order by id desc limit $3 offset $4`, [...p, b.size, (b.page - 1) * b.size]) }
  })
  route('GET', '/invoices/:id', 'billing.view', byId, async (t, b) => {
    const inv = await t.maybe(`select * from (${INVOICE}) z where id = $1`, [b.id])
    if (!inv) throw notFound('Bill')
    return {
      ...inv,
      charges: await t.query('select c.*, u.full_name by_name from charges c left join users u on u.id = c.created_by where invoice_id = $1 order by c.id', [b.id]),
      payments: await t.query('select p.*, u.full_name by_name from payments p left join users u on u.id = p.received_by where invoice_id = $1 order by p.id', [b.id]),
      claim: await t.maybe('select * from claims where invoice_id = $1', [b.id]) ?? null,
    }
  })
  route('POST', '/invoices/:id/charges', 'billing.edit', z.object({ id, service_id: id, quantity: z.coerce.number().positive().max(1000).default(1) }), async (t, b, ctx) => {
    const inv = await t.maybe('select * from invoices where id = $1', [b.id]); if (!inv) throw notFound('Bill')
    const c = await addCharge(t, ctx, { visitId: inv.visit_id, serviceId: b.service_id, quantity: b.quantity })
    await audit(t, ctx, 'added charge', 'invoice', inv.id, { charge: c.description, amount: c.amount }, inv.patient_id)
    return c
  })
  route('POST', '/charges/:id/adjust', 'billing.adjust', z.object({ id, discount: money.default(0), payer_share: opt(money), reason: need }), (t, b, ctx) => adjustCharge(t, ctx, b.id, b.discount, b.payer_share, b.reason))
  route('POST', '/charges/:id/void', 'billing.adjust', z.object({ id, reason: need }), async (t, b, ctx) => {
    const c = await t.maybe('select source_type from charges where id = $1', [b.id])
    if (c?.source_type === 'prescription_item' || c?.source_type === 'dispense') throw new Refusal('This medicine was handed out. Return it in the pharmacy instead, so the stock is right.')
    return voidCharge(t, ctx, b.id, b.reason)
  })
  route('POST', '/invoices/:id/payments', 'billing.collect', z.object({ id, amount: money.min(1), method: z.enum(['cash', 'mpesa', 'card', 'bank', 'cheque']), reference: opt(text), request_id: z.string().min(16).max(64) }),
    (t, b, ctx) => takePayment(t, ctx, { invoiceId: b.id, amount: b.amount, method: b.method, reference: b.reference, requestId: b.request_id }))
  route('POST', '/payments/:id/refund', 'billing.refund', z.object({ id, amount: money.min(1), reason: need }), (t, b, ctx) => refund(t, ctx, b.id, b.amount, b.reason))
  route('GET', '/payments/:id', 'billing.view', byId, async (t, b) => {
    const p = await t.maybe('select p.*, u.full_name by_name from payments p left join users u on u.id = p.received_by where p.id = $1', [b.id])
    if (!p) throw notFound('Receipt')
    return { ...p, invoice: await t.one(`select * from (${INVOICE}) z where id = $1`, [p.invoice_id]) }
  })
  route('POST', '/visits/:id/payer', ['billing.edit', 'frontdesk.edit'], z.object({ id, cover_id: opt(id) }), async (t, b, ctx) => {
    const v = await t.maybe('select * from visits where id = $1', [b.id]); if (!v) throw notFound('Visit')
    const cover = b.cover_id ? await t.maybe('select * from patient_cover where id = $1 and patient_id = $2 and active', [b.cover_id, v.patient_id]) : null
    if (b.cover_id && !cover) throw notFound('Insurance cover')
    if (cover?.valid_to && (await t.one('select $1::date < current_date ended', [cover.valid_to])).ended) throw new Refusal(`This cover ended on ${cover.valid_to}.`)
    await setPayer(t, ctx, b.id, cover?.payer_id ?? null, cover?.id ?? null)
  })

  // Cashier shifts
  const cashIn = `coalesce((select sum(amount) from payments where shift_id = s.id and method = 'cash'),0)::bigint`
  route('GET', '/shift', 'billing.collect', none, async (t, _b, ctx) => await t.maybe(`select s.*, ${cashIn} cash,
    coalesce((select json_object_agg(method, amt) from (select method, sum(amount)::bigint amt from payments where shift_id = s.id group by method) m), '{}') by_method
    from cashier_shifts s where user_id = $1 and closed_at is null`, [ctx.userId]) ?? { id: null })
  route('POST', '/shift/open', 'billing.collect', z.object({ opening_float: money.default(0) }), async (t, b, ctx) => {
    const s = await t.one('insert into cashier_shifts (user_id, branch_id, opening_float) values ($1,$2,$3) returning *', [ctx.userId, ctx.branchId, b.opening_float])
    await audit(t, ctx, 'opened shift', 'cashier shift', s.id, b)
    return s
  })
  route('POST', '/shift/close', 'billing.collect', z.object({ counted_cash: money, note: opt(text) }), async (t, b, ctx) => {
    const s = await t.maybe(`select s.*, ${cashIn} cash from cashier_shifts s where user_id = $1 and closed_at is null for update of s`, [ctx.userId])
    if (!s) throw notFound('Open shift')
    const expected = s.opening_float + s.cash, difference = b.counted_cash - expected
    if (difference !== 0 && !b.note) throw new Refusal('The cash does not match. Count again, or explain the difference in the note.', 400, { fields: { note: 'Explain the difference' }, expected, difference })
    const done = await t.one('update cashier_shifts set closed_at = now(), expected_cash = $2, counted_cash = $3, note = $4 where id = $1 returning *', [s.id, expected, b.counted_cash, b.note ?? null])
    await post(t, ctx, { memo: `Cash difference, shift ${s.id}`, source: ['cashier shift', s.id], lines: [{ account: '1000', debit: difference }, { account: '5810', credit: difference }] })
    await audit(t, ctx, 'closed shift', 'cashier shift', s.id, { expected, counted: b.counted_cash, note: b.note })
    return done
  })
  route('GET', '/shifts', ['billing.adjust', 'accounting.view'], z.object({ ...page }), async (t, b, ctx) => ({
    total: (await t.one('select count(*) n from cashier_shifts where branch_id = $1', [ctx.branchId])).n,
    rows: await t.query(`select s.*, u.full_name, ${cashIn} cash, coalesce((select sum(amount) from payments where shift_id = s.id),0)::bigint taken from cashier_shifts s join users u on u.id = s.user_id
      where s.branch_id = $1 order by s.id desc limit $2 offset $3`, [ctx.branchId, b.size, (b.page - 1) * b.size]),
  }))

  // Claims
  const CLAIM = `select c.*, py.name payer_name, i.invoice_no, i.finalised_at, i.branch_id, v.visit_no, v.type visit_type, v.arrived_at, v.closed_at, p.id patient_id, p.mrn, p.sha_number, p.national_id, p.dob, p.sex,
      concat_ws(' ', p.first_name, p.middle_name, p.last_name) patient_name, pc.member_no, pc.scheme,
      (select string_agg(coalesce(d.icd_code || ' ', '') || d.name, '; ' order by d.is_primary desc, d.id) from diagnoses d where d.visit_id = v.id and d.removed_at is null) diagnoses
    from claims c join payers py on py.id = c.payer_id join invoices i on i.id = c.invoice_id join visits v on v.id = i.visit_id join patients p on p.id = i.patient_id left join patient_cover pc on pc.id = v.cover_id`
  route('GET', '/claims', 'claims.view', z.object({ status: opt(z.string()), payer_id: opt(id), from: opt(day), to: opt(day), ...page }), async (t, b, ctx) => {
    const where = `branch_id = $1 and ($2::text is null or status = $2) and ($3::bigint is null or payer_id = $3) and ($4::date is null or finalised_at::date >= $4) and ($5::date is null or finalised_at::date <= $5)`
    const p = [ctx.branchId, b.status ?? null, b.payer_id ?? null, b.from ?? null, b.to ?? null]
    const s = await t.one(`select count(*) n, coalesce(sum(amount),0)::bigint claimed, coalesce(sum(paid),0)::bigint paid from (${CLAIM}) z where ${where}`, p)
    return { total: s.n, claimed: s.claimed, paid: s.paid, rows: await t.query(`select * from (${CLAIM}) z where ${where} order by id desc limit $6 offset $7`, [...p, b.size, (b.page - 1) * b.size]) }
  })
  route('GET', '/claims/:id', 'claims.view', byId, async (t, b) => {
    const c = await t.maybe(`select * from (${CLAIM}) z where id = $1`, [b.id]); if (!c) throw notFound('Claim')
    return { ...c, charges: await t.query('select description, category, quantity, unit_price, discount, amount, payer_share, created_at from charges where invoice_id = $1 and voided_at is null and payer_share > 0 order by id', [c.invoice_id]) }
  })
  const claimFor = async (t: Tx, claimId: number, statuses: string[]) => {
    const c = await t.maybe('select * from claims where id = $1 for update', [claimId])
    if (!c) throw notFound('Claim')
    if (!statuses.includes(c.status)) throw new Refusal(`This claim is already ${c.status}.`)
    return c
  }
  route('POST', '/claims/:id/submit', 'claims.edit', z.object({ id, preauth_no: opt(text), reference: opt(text), notes: opt(text) }), async (t, b, ctx) => {
    const c = await claimFor(t, b.id, ['draft', 'rejected'])
    const payer = await t.one('select * from payers where id = $1', [c.payer_id])
    if (payer.needs_preauth && !(b.preauth_no ?? c.preauth_no)) throw new Refusal(`${payer.name} needs a pre-authorisation number.`, 400, { fields: { preauth_no: 'Fill this in' } })
    await t.query(`update claims set status = 'submitted', submitted_at = now(), preauth_no = coalesce($2, preauth_no), reference = coalesce($3, reference), notes = coalesce($4, notes) where id = $1`, [c.id, b.preauth_no ?? null, b.reference ?? null, b.notes ?? null])
    await audit(t, ctx, 'submitted', 'claim', c.id)
  })
  route('POST', '/claims/:id/reject', 'claims.edit', z.object({ id, notes: need }), async (t, b, ctx) => {
    const c = await claimFor(t, b.id, ['submitted', 'approved'])
    await t.query(`update claims set status = 'rejected', notes = $2 where id = $1`, [c.id, b.notes])
    await audit(t, ctx, 'marked rejected', 'claim', c.id, b)
  })
  route('POST', '/claims/:id/settle', 'claims.edit', z.object({ id, paid: money, method: z.enum(['bank', 'cheque', 'mpesa']).default('bank'), reference: opt(text), shortfall: z.enum(['patient', 'write_off']).default('patient'), notes: opt(text) }), async (t, b, ctx) => {
    const c = await claimFor(t, b.id, ['submitted', 'approved', 'rejected'])
    if (b.paid > c.amount) throw new Refusal('That is more than was claimed.', 400, { fields: { paid: 'More than claimed' } })
    const inv = await lockInvoice(t, 'id', c.invoice_id)
    const short = c.amount - b.paid, toPatient = b.shortfall === 'patient' ? short : 0, off = short - toPatient
    await t.query(`update claims set status = 'settled', paid = $2, to_patient = $3, written_off = $4, reference = coalesce($5, reference), notes = coalesce($6, notes) where id = $1`, [c.id, b.paid, toPatient, off, b.reference ?? null, b.notes ?? null])
    await post(t, ctx, { memo: `${c.claim_no} settled for ${inv.invoice_no}`, source: ['claim', c.id], lines: [
      { account: moneyAccount(b.method), debit: b.paid }, { account: '1200', debit: toPatient }, { account: '5800', debit: off }, { account: '1210', credit: c.amount }] })
    await audit(t, ctx, 'settled', 'claim', c.id, b, inv.patient_id)
  })
}
