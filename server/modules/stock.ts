import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, money, need, none, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge } from './billing.ts'
import { moneyAccount, post } from './ledger.ts'

type MoveKind = 'receipt' | 'dispense' | 'return' | 'transfer_in' | 'transfer_out' | 'adjustment' | 'write_off' | 'ward_use'
interface Ref { type: string; id: number; note?: string }
const value = (qty: number, cost: number) => Math.round(qty * cost)

async function move(t: Tx, ctx: Ctx, batch: any, qty: number, kind: MoveKind, ref?: Ref) {
  await t.query(`insert into stock_moves (item_id, store_id, batch_id, quantity, unit_cost, kind, ref_type, ref_id, note, user_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [batch.item_id, batch.store_id, batch.id, qty, batch.unit_cost, kind, ref?.type ?? null, ref?.id ?? null, ref?.note ?? null, ctx.userId])
}
async function findStore(t: Tx, ctx: Ctx, storeId: number) {
  const s = await t.maybe('select * from stores where id = $1 and active', [storeId])
  if (!s || s.branch_id !== ctx.branchId) throw notFound('Store')
  return s
}

/** Puts stock in. The ledger entry is the caller's, because the other side differs. Batches keep whole-cent unit costs, so value is always quantity x cost. */
export async function receive(t: Tx, ctx: Ctx, b: { itemId: number; storeId: number; batchNo: string; expiry: string | null; qty: number; unitCost: number }, kind: MoveKind, ref?: Ref) {
  const same = await t.maybe(`select * from batches where item_id = $1 and store_id = $2 and batch_no = $3 and expiry is not distinct from $4 and unit_cost = $5 for update`, [b.itemId, b.storeId, b.batchNo, b.expiry, b.unitCost])
  const batch = same ? await t.one('update batches set quantity = quantity + $2 where id = $1 returning *', [same.id, b.qty])
    : await t.one('insert into batches (item_id, store_id, batch_no, expiry, quantity, unit_cost) values ($1,$2,$3,$4,$5,$6) returning *', [b.itemId, b.storeId, b.batchNo, b.expiry, b.qty, b.unitCost])
  await move(t, ctx, batch, b.qty, kind, ref)
  return batch
}

/** Takes stock out, earliest expiry first. Expired batches are never used. Rows are locked, so two people cannot take the same stock. */
export async function issueStock(t: Tx, ctx: Ctx, b: { itemId: number; storeId: number; qty: number }, kind: MoveKind, ref?: Ref) {
  const rows = await t.query(`select *, (expiry is not null and expiry <= current_date) expired from batches where item_id = $1 and store_id = $2 and quantity > 0 order by expiry nulls last, id for update`, [b.itemId, b.storeId])
  const usable = rows.filter((r) => !r.expired)
  const have = usable.reduce((s, r) => s + r.quantity, 0)
  if (have < b.qty) {
    const it = await t.one('select name from items where id = $1', [b.itemId])
    const expired = rows.length > usable.length ? ' The rest has expired.' : ''
    throw new Refusal(`Only ${have} of ${it.name} can be used here; ${b.qty} needed.${expired}`)
  }
  let left = b.qty, cost = 0
  const taken: { batch: any; qty: number }[] = []
  for (const r of usable) {
    if (left <= 0) break
    const q = Math.min(left, r.quantity)
    await t.query('update batches set quantity = quantity - $2 where id = $1', [r.id, q])
    await move(t, ctx, r, -q, kind, ref)
    taken.push({ batch: r, qty: q }); cost += value(q, r.unit_cost); left = Math.round((left - q) * 1000) / 1000
  }
  return { taken, cost }
}

/** Sells something from the shelf, such as a frame or a hearing aid: on the bill, out of stock, and in the books. */
export async function sellItem(t: Tx, ctx: Ctx, b: { visitId: number; itemId: number; quantity?: number; category: string; source: [string, number] }) {
  const qty = b.quantity ?? 1, it = await t.one('select * from items where id = $1', [b.itemId])
  const s = await t.maybe(`select s.id from stores s join batches x on x.store_id = s.id where s.branch_id = $1 and s.active and s.kind <> 'ward' and x.item_id = $2 and (x.expiry is null or x.expiry > current_date) group by s.id having sum(x.quantity) >= $3 order by (s.kind = 'pharmacy') desc, s.id limit 1`, [ctx.branchId, it.id, qty])
  if (!s) throw new Refusal(`${it.name} is out of stock.`, 409)
  await addCharge(t, ctx, { visitId: b.visitId, itemId: it.id, quantity: qty, category: b.category, source: b.source })
  const { cost } = await issueStock(t, ctx, { itemId: it.id, storeId: s.id, qty }, 'dispense', { type: b.source[0], id: b.source[1] })
  await post(t, ctx, { memo: `Sold ${it.name}`, source: b.source, lines: [{ account: '5000', debit: cost }, { account: '1300', credit: cost }] })
}
/** Puts goods back into the batches they came from, newest issue first. Returns their cost. */
export async function takeBack(t: Tx, ctx: Ctx, type: string, refId: number, note: string, quantity = Infinity) {
  let left = quantity, cost = 0
  for (const m of await t.query(`select batch_id, -sum(quantity) q, max(id) last from stock_moves where ref_type = $1 and ref_id = $2 group by batch_id having sum(quantity) < 0 order by last desc`, [type, refId])) {
    if (left <= 0) break
    const q = Math.min(left, m.q), batch = await t.one('update batches set quantity = quantity + $2 where id = $1 returning *', [m.batch_id, q])
    await move(t, ctx, batch, q, 'return', { type, id: refId, note })
    cost += value(q, batch.unit_cost); left -= q
  }
  await post(t, ctx, { memo: `Returned to stock: ${note}`, source: [type, refId], lines: [{ account: '1300', debit: cost }, { account: '5000', credit: cost }] })
  return cost
}

export function stockRoutes(route: Route) {
  route('GET', '/stores', ['stores.view', 'pharmacy.view', 'procurement.view'], none, (t, _b, ctx) => t.query(`select * from stores where branch_id = $1 and active order by array_position(array['pharmacy','main','ward'], kind), name`, [ctx.branchId]))
  route('GET', '/stock', ['stores.view', 'pharmacy.view'], z.object({ store_id: opt(id), q: opt(text), show: z.enum(['all', 'low', 'expiring', 'expired']).default('all'), ...page }), async (t, b, ctx) => {
    const inner = `select i.*, coalesce(sum(b.quantity) filter (where b.expiry is null or b.expiry > current_date),0) usable, coalesce(sum(b.quantity) filter (where b.expiry <= current_date),0) expired,
        coalesce(sum(b.quantity) filter (where b.expiry > current_date and b.expiry <= current_date + 90),0) expiring, min(b.expiry) filter (where b.quantity > 0) next_expiry, coalesce(sum(round(b.quantity * b.unit_cost)),0)::bigint value
      from items i left join (batches b join stores s on s.id = b.store_id and s.branch_id = $1 and ($2::bigint is null or s.id = $2)) on b.item_id = i.id and b.quantity > 0 where i.active group by i.id`
    const cond = { all: 'true', low: 'usable <= reorder_level', expiring: 'expiring > 0', expired: 'expired > 0' }[b.show]
    const where = `${cond} and ($3::text is null or concat_ws(' ', name, generic_name, code) ilike '%' || $3 || '%')`
    const p = [ctx.branchId, b.store_id ?? null, b.q ?? null]
    const s = await t.one(`select count(*) n, coalesce(sum(value),0)::bigint value, count(*) filter (where usable <= reorder_level) low, count(*) filter (where expiring > 0) expiring, count(*) filter (where expired > 0) expired from (${inner}) z where ($3::text is null or concat_ws(' ', name, generic_name, code) ilike '%' || $3 || '%')`, p)
    return { ...s, total: (await t.one(`select count(*) n from (${inner}) z where ${where}`, p)).n, rows: await t.query(`select * from (${inner}) z where ${where} order by name, strength limit $4 offset $5`, [...p, b.size, (b.page - 1) * b.size]) }
  })
  route('GET', '/stock/:id', ['stores.view', 'pharmacy.view'], byId, async (t, b, ctx) => ({
    item: await t.maybe('select * from items where id = $1', [b.id]) ?? (() => { throw notFound('Item') })(),
    batches: await t.query(`select b.*, s.name store, (b.expiry <= current_date) expired from batches b join stores s on s.id = b.store_id where b.item_id = $1 and s.branch_id = $2 and b.quantity > 0 order by b.expiry nulls last`, [b.id, ctx.branchId]),
    moves: await t.query(`select m.*, s.name store, b.batch_no, u.full_name by_name from stock_moves m join stores s on s.id = m.store_id join batches b on b.id = m.batch_id left join users u on u.id = m.user_id where m.item_id = $1 and s.branch_id = $2 order by m.id desc limit 100`, [b.id, ctx.branchId]),
  }))
  route('POST', '/stock/opening', 'stores.adjust', z.object({ item_id: id, store_id: id, batch_no: need, expiry: opt(day), quantity: z.coerce.number().positive().max(1e7), unit_cost: money }), async (t, b, ctx) => {
    await findStore(t, ctx, b.store_id)
    const batch = await receive(t, ctx, { itemId: b.item_id, storeId: b.store_id, batchNo: b.batch_no, expiry: b.expiry ?? null, qty: b.quantity, unitCost: b.unit_cost }, 'adjustment', { type: 'opening', id: 0, note: 'Opening stock' })
    await post(t, ctx, { memo: 'Opening stock', source: ['batch', batch.id], lines: [{ account: '1300', debit: value(b.quantity, b.unit_cost) }, { account: '3000', credit: value(b.quantity, b.unit_cost) }] })
    await audit(t, ctx, 'added opening stock', 'item', b.item_id, b)
  })
  // Counting: the person types what is on the shelf; the system works out the difference.
  route('POST', '/batches/:id/count', 'stores.adjust', z.object({ id, counted: z.coerce.number().min(0).max(1e7), reason: need }), async (t, b, ctx) => {
    const batch = await t.maybe('select b.* from batches b join stores s on s.id = b.store_id where b.id = $1 and s.branch_id = $2 for update of b', [b.id, ctx.branchId]); if (!batch) throw notFound('Batch')
    const diff = b.counted - batch.quantity
    if (!diff) throw new Refusal('The count already matches.')
    await t.query('update batches set quantity = $2 where id = $1', [batch.id, b.counted])
    await move(t, ctx, batch, diff, 'adjustment', { type: 'count', id: batch.id, note: b.reason })
    // Value is posted as the change in this batch's rounded worth, so stock and ledger never drift by a cent.
    const change = value(b.counted, batch.unit_cost) - value(batch.quantity, batch.unit_cost)
    await post(t, ctx, { memo: `Stock count: ${b.reason}`, source: ['batch', batch.id], lines: [{ account: '1300', debit: change }, { account: '5010', credit: change }] })
    await audit(t, ctx, 'corrected stock', 'item', batch.item_id, { batch: batch.batch_no, before: batch.quantity, counted: b.counted, reason: b.reason })
  })
  route('POST', '/batches/:id/write-off', 'stores.adjust', z.object({ id, quantity: z.coerce.number().positive(), reason: need }), async (t, b, ctx) => {
    const batch = await t.maybe('select b.* from batches b join stores s on s.id = b.store_id where b.id = $1 and s.branch_id = $2 for update of b', [b.id, ctx.branchId]); if (!batch) throw notFound('Batch')
    if (b.quantity > batch.quantity) throw new Refusal(`Only ${batch.quantity} left in this batch.`, 400, { fields: { quantity: 'Too much' } })
    await t.query('update batches set quantity = quantity - $2 where id = $1', [batch.id, b.quantity])
    await move(t, ctx, batch, -b.quantity, 'write_off', { type: 'write-off', id: batch.id, note: b.reason })
    const v = value(b.quantity, batch.unit_cost)
    await post(t, ctx, { memo: `Stock written off: ${b.reason}`, source: ['batch', batch.id], lines: [{ account: '5010', debit: v }, { account: '1300', credit: v }] })
    await audit(t, ctx, 'wrote off stock', 'item', batch.item_id, { batch: batch.batch_no, quantity: b.quantity, reason: b.reason })
  })
  route('POST', '/stock/use', ['stores.edit', 'wards.edit', 'theatre.edit'], z.object({ store_id: id, item_id: id, quantity: z.coerce.number().positive(), note: need }), async (t, b, ctx) => {
    await findStore(t, ctx, b.store_id)
    const { cost } = await issueStock(t, ctx, { itemId: b.item_id, storeId: b.store_id, qty: b.quantity }, 'ward_use', { type: 'ward use', id: 0, note: b.note })
    await post(t, ctx, { memo: `Supplies used: ${b.note}`, source: ['item', b.item_id], lines: [{ account: '5000', debit: cost }, { account: '1300', credit: cost }] })
    await audit(t, ctx, 'used supplies', 'item', b.item_id, b)
  })

  // Requests between stores
  const LINES = z.array(z.object({ item_id: id, quantity: z.coerce.number().positive().max(1e7) })).min(1, 'Add at least one item').max(200)
  route('GET', '/store-requests', ['stores.view', 'pharmacy.view'], z.object({ status: opt(z.string()), ...page }), async (t, b, ctx) => ({
    total: (await t.one('select count(*) n from store_requests where branch_id = $1 and ($2::text is null or status = $2)', [ctx.branchId, b.status ?? null])).n,
    rows: await t.query(`select r.*, a.name from_store, z.name to_store, u.full_name by_name, (select json_agg(json_build_object('id', l.id, 'item_id', l.item_id, 'item', concat_ws(' ', i.name, i.strength), 'quantity', l.quantity, 'issued', l.issued,
        'available', (select coalesce(sum(quantity),0) from batches where item_id = l.item_id and store_id = r.from_store_id and (expiry is null or expiry > current_date))) order by l.id) from store_request_lines l join items i on i.id = l.item_id where l.request_id = r.id) lines
      from store_requests r join stores a on a.id = r.from_store_id join stores z on z.id = r.to_store_id left join users u on u.id = r.requested_by where r.branch_id = $1 and ($2::text is null or r.status = $2) order by (r.status = 'requested') desc, r.id desc limit $3 offset $4`, [ctx.branchId, b.status ?? null, b.size, (b.page - 1) * b.size]),
  }))
  route('POST', '/store-requests', ['stores.edit', 'pharmacy.edit', 'wards.edit'], z.object({ from_store_id: id, to_store_id: id, notes: opt(text), lines: LINES }), async (t, b, ctx) => {
    if (b.from_store_id === b.to_store_id) throw new Refusal('Choose two different stores.', 400, { fields: { to_store_id: 'Choose another store' } })
    await findStore(t, ctx, b.from_store_id); await findStore(t, ctx, b.to_store_id)
    const r = await t.one('insert into store_requests (request_no, branch_id, from_store_id, to_store_id, notes, requested_by) values ($1,$2,$3,$4,$5,$6) returning *', [await nextNumber(t, 'store request', 'SRQ'), ctx.branchId, b.from_store_id, b.to_store_id, b.notes ?? null, ctx.userId])
    for (const l of b.lines) await t.query('insert into store_request_lines (request_id, item_id, quantity) values ($1,$2,$3)', [r.id, l.item_id, l.quantity])
    await audit(t, ctx, 'requested stock', 'store request', r.id)
    return r
  })
  route('POST', '/store-requests/:id/issue', 'stores.edit', z.object({ id, lines: z.array(z.object({ id, quantity: z.coerce.number().min(0) })).min(1) }), async (t, b, ctx) => {
    const r = await t.maybe('select * from store_requests where id = $1 and branch_id = $2 for update', [b.id, ctx.branchId]); if (!r) throw notFound('Request')
    if (r.status !== 'requested') throw new Refusal(`This request is already ${r.status}.`)
    let any = false
    for (const l of b.lines) {
      const line = await t.maybe('select * from store_request_lines where id = $1 and request_id = $2', [l.id, r.id]); if (!line) throw notFound('Line')
      if (l.quantity > line.quantity) throw new Refusal('You cannot issue more than was asked for.', 400)
      if (!l.quantity) continue
      any = true
      const ref = { type: 'store request', id: r.id }
      const { taken } = await issueStock(t, ctx, { itemId: line.item_id, storeId: r.from_store_id, qty: l.quantity }, 'transfer_out', ref)
      for (const x of taken) await receive(t, ctx, { itemId: line.item_id, storeId: r.to_store_id, batchNo: x.batch.batch_no, expiry: x.batch.expiry, qty: x.qty, unitCost: x.batch.unit_cost }, 'transfer_in', ref)
      await t.query('update store_request_lines set issued = $2 where id = $1', [line.id, l.quantity])
    }
    if (!any) throw new Refusal('Enter at least one quantity, or reject the request.', 400)
    await t.query(`update store_requests set status = 'issued', issued_by = $2, issued_at = now() where id = $1`, [r.id, ctx.userId])
    await audit(t, ctx, 'issued stock', 'store request', r.id)
  })
  route('POST', '/store-requests/:id/reject', 'stores.edit', z.object({ id, notes: need }), async (t, b, ctx) => {
    if (!await t.maybe(`update store_requests set status = 'rejected', notes = $2, issued_by = $3 where id = $1 and status = 'requested' and branch_id = $4 returning id`, [b.id, b.notes, ctx.userId, ctx.branchId])) throw notFound('Open request')
    await audit(t, ctx, 'rejected', 'store request', b.id, { reason: b.notes })
  })

  // Purchasing
  const PO = `select p.*, s.name supplier, st.name store, u.full_name by_name, a.full_name approved_by_name, (select coalesce(sum(round(l.quantity * l.unit_cost)),0)::bigint from purchase_order_lines l where l.po_id = p.id) total
    from purchase_orders p join suppliers s on s.id = p.supplier_id join stores st on st.id = p.store_id left join users u on u.id = p.created_by left join users a on a.id = p.approved_by`
  route('GET', '/purchase-orders', 'procurement.view', z.object({ status: opt(z.string()), ...page }), async (t, b, ctx) => ({
    total: (await t.one('select count(*) n from purchase_orders where branch_id = $1 and ($2::text is null or status = $2)', [ctx.branchId, b.status ?? null])).n,
    rows: await t.query(`${PO} where p.branch_id = $1 and ($2::text is null or p.status = $2) order by p.id desc limit $3 offset $4`, [ctx.branchId, b.status ?? null, b.size, (b.page - 1) * b.size]),
  }))
  route('GET', '/purchase-orders/:id', 'procurement.view', byId, async (t, b, ctx) => {
    const po = await t.maybe(`${PO} where p.id = $1 and p.branch_id = $2`, [b.id, ctx.branchId]); if (!po) throw notFound('Purchase order')
    return { ...po, lines: await t.query(`select l.*, concat_ws(' ', i.name, i.strength) item, i.unit from purchase_order_lines l join items i on i.id = l.item_id where po_id = $1 order by l.id`, [b.id]), receipts: await t.query('select g.*, u.full_name by_name from goods_receipts g left join users u on u.id = g.received_by where po_id = $1 order by g.id', [b.id]) }
  })
  route('POST', '/purchase-orders', 'procurement.edit', z.object({ supplier_id: id, store_id: id, notes: opt(text), lines: z.array(z.object({ item_id: id, quantity: z.coerce.number().positive().max(1e7), unit_cost: money })).min(1, 'Add at least one item').max(300) }), async (t, b, ctx) => {
    await findStore(t, ctx, b.store_id)
    const po = await t.one('insert into purchase_orders (po_no, supplier_id, branch_id, store_id, notes, created_by) values ($1,$2,$3,$4,$5,$6) returning *', [await nextNumber(t, 'purchase order', 'PO'), b.supplier_id, ctx.branchId, b.store_id, b.notes ?? null, ctx.userId])
    for (const l of b.lines) await t.query('insert into purchase_order_lines (po_id, item_id, quantity, unit_cost) values ($1,$2,$3,$4)', [po.id, l.item_id, l.quantity, l.unit_cost])
    await audit(t, ctx, 'wrote', 'purchase order', po.id)
    return po
  })
  route('GET', '/reorder', 'procurement.view', none, (t, _b, ctx) => t.query(`select i.id item_id, concat_ws(' ', i.name, i.strength) item, i.unit, i.reorder_level, x.usable, o.on_order, greatest(i.reorder_level * 2 - x.usable - o.on_order, 0) quantity,
      coalesce((select l.unit_cost from purchase_order_lines l where l.item_id = i.id order by l.id desc limit 1), (select unit_cost from batches where item_id = i.id order by id desc limit 1), 0) unit_cost
    from items i, lateral (select coalesce(sum(b.quantity),0) usable from batches b join stores s on s.id = b.store_id where b.item_id = i.id and s.branch_id = $1 and (b.expiry is null or b.expiry > current_date)) x,
      lateral (select coalesce(sum(l.quantity - l.received),0) on_order from purchase_order_lines l join purchase_orders p on p.id = l.po_id where l.item_id = i.id and p.branch_id = $1 and p.status in ('draft','approved','part_received')) o
    where i.active and i.reorder_level > 0 and x.usable <= i.reorder_level order by (x.usable + o.on_order <= i.reorder_level) desc, i.name`, [ctx.branchId]))
  const getPo = async (t: Tx, poId: number, ctx: Ctx, st: string[]) => {
    const po = await t.maybe('select * from purchase_orders where id = $1 and branch_id = $2 for update', [poId, ctx.branchId]); if (!po) throw notFound('Purchase order')
    if (!st.includes(po.status)) throw new Refusal(`This order is already ${po.status.replace('_', ' ')}.`)
    return po
  }
  route('POST', '/purchase-orders/:id/approve', 'procurement.approve', byId, async (t, b, ctx) => {
    await getPo(t, b.id, ctx, ['draft'])
    await t.query(`update purchase_orders set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [b.id, ctx.userId])
    await audit(t, ctx, 'approved', 'purchase order', b.id)
  })
  route('POST', '/purchase-orders/:id/cancel', 'procurement.edit', byId, async (t, b, ctx) => {
    await getPo(t, b.id, ctx, ['draft', 'approved'])
    await t.query(`update purchase_orders set status = 'cancelled' where id = $1`, [b.id])
    await audit(t, ctx, 'cancelled', 'purchase order', b.id)
  })
  route('POST', '/purchase-orders/:id/receive', ['procurement.edit', 'stores.edit'], z.object({ id, supplier_invoice: opt(text), lines: z.array(z.object({ id, quantity: z.coerce.number().positive(), batch_no: need, expiry: opt(day), unit_cost: opt(money) })).min(1, 'Enter what arrived') }), (t, b, ctx) => receiveOrder(t, ctx, b))

  // Suppliers' accounts
  route('GET', '/supplier-balances', 'procurement.view', none, (t) => t.query(`select s.id, s.name, s.phone, s.terms_days, coalesce(g.total,0)::bigint supplied, coalesce(p.total,0)::bigint paid, (coalesce(g.total,0) - coalesce(p.total,0))::bigint owed, g.last
    from suppliers s left join (select supplier_id, sum(total) total, max(received_at) last from goods_receipts group by 1) g on g.supplier_id = s.id left join (select supplier_id, sum(amount) total from supplier_payments group by 1) p on p.supplier_id = s.id where s.active or coalesce(g.total,0) <> coalesce(p.total,0) order by owed desc, s.name`))
  route('GET', '/suppliers/:id/statement', 'procurement.view', byId, async (t, b) => ({
    supplier: await t.maybe('select * from suppliers where id = $1', [b.id]) ?? (() => { throw notFound('Supplier') })(),
    lines: await t.query(`select * from (select received_at at, grn_no ref, supplier_invoice note, total amount from goods_receipts where supplier_id = $1 union all select paid_at, voucher_no, concat_ws(' ', method, reference), -amount from supplier_payments where supplier_id = $1) x order by at`, [b.id]),
  }))
  route('POST', '/suppliers/:id/pay', 'procurement.approve', z.object({ id, amount: money.min(1), method: z.enum(['cash', 'mpesa', 'bank', 'cheque']), reference: opt(text) }), async (t, b, ctx) => {
    const s = await t.maybe('select * from suppliers where id = $1 for update', [b.id]); if (!s) throw notFound('Supplier')
    const { owed } = await t.one(`select ((select coalesce(sum(total),0) from goods_receipts where supplier_id = $1) - (select coalesce(sum(amount),0) from supplier_payments where supplier_id = $1))::bigint owed`, [b.id])
    if (b.amount > owed) throw new Refusal('That is more than the hospital owes this supplier.', 400, { fields: { amount: 'More than is owed' } })
    const p = await t.one('insert into supplier_payments (voucher_no, supplier_id, amount, method, reference, paid_by) values ($1,$2,$3,$4,$5,$6) returning *', [await nextNumber(t, 'supplier payment', 'PV'), b.id, b.amount, b.method, b.reference ?? null, ctx.userId])
    await post(t, ctx, { memo: `${p.voucher_no} ${s.name}`, source: ['supplier payment', p.id], lines: [{ account: '2000', debit: b.amount }, { account: moneyAccount(b.method), credit: b.amount }] })
    await audit(t, ctx, 'paid', 'supplier', b.id, b)
    return p
  })
}

export async function receiveOrder(t: Tx, ctx: Ctx, b: { id: number; supplier_invoice?: string; lines: { id: number; quantity: number; batch_no: string; expiry?: string; unit_cost?: number }[] }) {
  const po = await t.maybe('select * from purchase_orders where id = $1 and branch_id = $2 for update', [b.id, ctx.branchId]); if (!po) throw notFound('Purchase order')
  if (!['approved', 'part_received'].includes(po.status)) throw new Refusal(po.status === 'draft' ? 'This order has not been approved yet.' : `This order is already ${po.status}.`)
  const grn = await t.one('insert into goods_receipts (grn_no, po_id, supplier_id, store_id, supplier_invoice, total, received_by) values ($1,$2,$3,$4,$5,0,$6) returning *', [await nextNumber(t, 'goods receipt', 'GRN'), po.id, po.supplier_id, po.store_id, b.supplier_invoice ?? null, ctx.userId])
  let total = 0
  for (const l of b.lines) {
    const line = await t.maybe('select l.*, i.kind, i.name from purchase_order_lines l join items i on i.id = l.item_id where l.id = $1 and l.po_id = $2', [l.id, po.id]); if (!line) throw notFound('Line')
    if (l.quantity > line.quantity - line.received) throw new Refusal(`Only ${line.quantity - line.received} of ${line.name} are still expected.`, 400)
    if (['medicine', 'vaccine'].includes(line.kind) && !l.expiry) throw new Refusal(`Enter the expiry date of ${line.name}.`, 400)
    if (l.expiry && (await t.one('select $1::date <= current_date x', [l.expiry])).x) throw new Refusal(`${line.name}, batch ${l.batch_no}, has already expired. Do not accept it.`, 400)
    const cost = l.unit_cost ?? line.unit_cost
    await receive(t, ctx, { itemId: line.item_id, storeId: po.store_id, batchNo: l.batch_no, expiry: l.expiry ?? null, qty: l.quantity, unitCost: cost }, 'receipt', { type: 'goods receipt', id: grn.id })
    await t.query('update purchase_order_lines set received = received + $2 where id = $1', [line.id, l.quantity])
    total += value(l.quantity, cost)
  }
  await t.query('update goods_receipts set total = $2 where id = $1', [grn.id, total])
  await t.query(`update purchase_orders set status = case when exists (select 1 from purchase_order_lines where po_id = $1 and received < quantity) then 'part_received' else 'received' end where id = $1`, [po.id])
  await post(t, ctx, { memo: `${grn.grn_no} against ${po.po_no}`, source: ['goods receipt', grn.id], lines: [{ account: '1300', debit: total }, { account: '2000', credit: total }] })
  await audit(t, ctx, 'received goods', 'purchase order', po.id, { grn: grn.grn_no, total })
  return { ...grn, total }
}
