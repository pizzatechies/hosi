import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, id, need, opt, page, text, type Route } from '../core/api.ts'
import { audit, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { addCharge, requirePaid, voidChargeFor } from './billing.ts'
import { post } from './ledger.ts'
import { issueStock, takeBack } from './stock.ts'
import { enqueue, leaveQueue, openVisitById, PATIENT, PATIENT_NAME } from './visits.ts'

export interface Warning { level: 'serious' | 'notice'; text: string }
const norm = (s: string) => s.toLowerCase().replace(/sul(ph|f)(a|ur|onamide)?s?\b|septrin|co-?trimoxazole/g, 'sulfonamide').replace(/\b(penicillin|cephalosporin|nsaid|macrolide|quinolone|sulfonamide)s\b/g, '$1').trim()
const CROSS: Record<string, string[]> = { penicillin: ['cephalosporin', 'carbapenem'] }

/** A medicine typed by name borrows the ingredient and class of the listed medicine it matches, so it is checked just the same. */
async function typedMedicine(t: Tx, name: string) {
  const known = await t.maybe(`select generic_name, drug_class from (select coalesce(generic_name, name) generic_name, drug_class from items where kind = 'medicine') i
    where char_length(generic_name) > 3 and ($1 ilike '%' || generic_name || '%' or (char_length($1) > 4 and generic_name ilike $1 || '%')) order by (drug_class is null), char_length(generic_name) desc limit 1`, [name.trim()])
  return { id: null, name: name.trim(), generic_name: known?.generic_name ?? null, drug_class: known?.drug_class ?? null, known: !!known }
}
/** Checks one medicine, from the list or typed by name, against recorded allergies, current medicines and the hospital's interaction list. */
export async function checkMedicine(t: Tx, patientId: number, medicine: number | string, alongside: (number | string)[] = []): Promise<Warning[]> {
  const it = typeof medicine === 'string' ? await typedMedicine(t, medicine) : await t.maybe('select * from items where id = $1', [medicine]); if (!it) throw notFound('Medicine')
  const out: Warning[] = [], ids = alongside.filter((x) => typeof x === 'number'), typed = alongside.filter((x) => typeof x === 'string')
  const names = [it.generic_name, it.name, it.drug_class].filter(Boolean).map(norm)
  for (const a of await t.query('select * from patient_allergies where patient_id = $1 and active', [patientId])) {
    const s = norm(a.substance)
    if (!s) continue
    // An allergy to one medicine also covers the rest of its class.
    const kin = (await t.query(`select distinct drug_class from items where drug_class is not null and ((char_length($1) > 3 and generic_name ilike '%' || $1 || '%') or $1 ilike '%' || generic_name || '%')`, [a.substance.trim()])).map((r) => norm(r.drug_class))
    if (names.some((n) => n.includes(s) || (n.length > 3 && s.includes(n))) || (it.drug_class && kin.includes(norm(it.drug_class))))
      out.push({ level: 'serious', text: `Allergic to ${a.substance}${a.reaction ? ` (${a.reaction})` : ''}` })
    else for (const [from, to] of Object.entries(CROSS))
      if ((s.includes(from) || kin.includes(from)) && to.some((x) => norm(it.drug_class ?? '').includes(x))) out.push({ level: 'notice', text: `May cross-react with recorded ${a.substance} allergy` })
  }
  const current = await t.query(`select distinct i.id, coalesce(i.name, x.medicine) name, i.generic_name from prescription_items x join prescriptions r on r.id = x.prescription_id left join items i on i.id = x.item_id
      where r.patient_id = $1 and x.status = 'active' and r.status <> 'cancelled' and r.created_at > now() - make_interval(days => coalesce(x.days, 7))
    union select id, name, generic_name from items where id = any($2::bigint[])`, [patientId, ids])
  for (const n of typed) current.push(await typedMedicine(t, n))
  const g = (x: any) => (x.generic_name ?? x.name).toLowerCase()
  for (const c of current) {
    const same = c.id !== null && c.id === it.id
    if (!same && g(c) === g(it)) out.push({ level: 'notice', text: `Already taking ${c.name}, which is the same medicine` })
    if (same && !ids.includes(c.id)) out.push({ level: 'notice', text: `Already prescribed and still running` })
    const hit = await t.maybe(`select * from drug_interactions where ($1 like '%' || lower(a) || '%' and $2 like '%' || lower(b) || '%') or ($1 like '%' || lower(b) || '%' and $2 like '%' || lower(a) || '%')`, [g(it), g(c)])
    if (hit && !same) out.push({ level: hit.severity === 'serious' ? 'serious' : 'notice', text: `With ${c.name}: ${hit.note}` })
  }
  if (it.known === false) out.push({ level: 'notice', text: `${it.name} is not on the hospital's list, so only its name was checked. Check it yourself against allergies and other medicines.` })
  return out
}

export interface RxLine { item_id?: number; medicine?: string; dose: string; route: string; frequency: string; days?: number; quantity: number; instructions?: string; override_reason?: string }
export async function prescribe(t: Tx, ctx: Ctx, visitId: number, lines: RxLine[], notes?: string) {
  const v = await openVisitById(t, visitId)
  const rx = await t.one('insert into prescriptions (rx_no, visit_id, patient_id, branch_id, prescriber_id, notes) values ($1,$2,$3,$4,$5,$6) returning *', [await nextNumber(t, 'prescription', 'RX'), v.id, v.patient_id, v.branch_id, ctx.userId, notes ?? null])
  const ids = lines.map((l) => l.item_id).filter((x): x is number => !!x)
  if (new Set(ids).size !== ids.length) throw new Refusal('The same medicine is listed twice.', 400)
  for (const [i, l] of lines.entries()) {
    const it = l.item_id ? await t.maybe('select * from items where id = $1 and active', [l.item_id]) : null
    if (l.item_id && !it) throw notFound('Medicine')
    if (!it && !l.medicine) throw new Refusal('Choose a medicine, or type its name.', 400)
    const warnings = await checkMedicine(t, v.patient_id, it?.id ?? l.medicine!, lines.filter((x) => x !== l).flatMap((x) => x.item_id ?? x.medicine ?? []))
    if (warnings.some((w) => w.level === 'serious') && !l.override_reason?.trim())
      throw new Refusal(`${it?.name ?? l.medicine}: ${warnings.find((w) => w.level === 'serious')!.text}. Choose something else, or give a reason to continue.`, 409, { line: i, warnings })
    const overrode = warnings.length ? l.override_reason?.trim() : undefined
    const row = await t.one(`insert into prescription_items (prescription_id, item_id, medicine, dose, route, frequency, days, quantity, instructions, warnings, override_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [rx.id, it?.id ?? null, it ? [it.name, it.strength].filter(Boolean).join(' ') : l.medicine, l.dose, l.route, l.frequency, l.days ?? null, l.quantity, l.instructions ?? null, JSON.stringify(warnings), overrode ?? null])
    if (it) await addCharge(t, ctx, { visitId: v.id, itemId: it.id, quantity: l.quantity, source: ['prescription_item', row.id] })
    if (overrode) await audit(t, ctx, 'overrode warning', 'visit', v.id, { medicine: row.medicine, warnings, reason: overrode }, v.patient_id)
  }
  if (!ids.length) await t.query(`update prescriptions set status = 'dispensed' where id = $1`, [rx.id])
  else if (v.type !== 'inpatient' && ctx.on('pharmacy')) await enqueue(t, ctx, v.id, 'pharmacy')
  await audit(t, ctx, 'prescribed', 'visit', v.id, { rx: rx.rx_no }, v.patient_id)
  return rx
}

async function refreshRx(t: Tx, rxId: number) {
  const { open } = await t.one(`select exists (select 1 from prescription_items where prescription_id = $1 and item_id is not null and status = 'active' and dispensed < quantity) open`, [rxId])
  const rx = await t.one(`update prescriptions set status = case when status = 'cancelled' then status when $2 then 'active' else 'dispensed' end where id = $1 returning *`, [rxId, open])
  if (!open && !await t.maybe(`select 1 from prescriptions where visit_id = $1 and status = 'active'`, [rx.visit_id])) await leaveQueue(t, rx.visit_id, 'pharmacy')
}
/** Makes the bill match what was actually handed out. */
async function rebill(t: Tx, ctx: Ctx, x: any, visitId: number, qty: number, reason: string) {
  await voidChargeFor(t, ctx, ['prescription_item', x.id], reason)
  if (qty > 0) await addCharge(t, ctx, { visitId, itemId: x.item_id, quantity: qty, source: ['prescription_item', x.id] })
}

export async function dispense(t: Tx, ctx: Ctx, rxId: number, storeId: number, lines: { id: number; quantity: number }[]) {
  const rx = await t.maybe('select * from prescriptions where id = $1 and branch_id = $2 for update', [rxId, ctx.branchId]); if (!rx) throw notFound('Prescription')
  if (rx.status !== 'active') throw new Refusal(`This prescription is already ${rx.status}.`)
  if (!await t.maybe('select 1 from stores where id = $1 and branch_id = $2 and active', [storeId, ctx.branchId])) throw notFound('Store')
  await requirePaid(t, rx.visit_id)
  let any = false
  for (const l of lines) {
    if (!l.quantity) continue
    any = true
    const x = await t.maybe('select * from prescription_items where id = $1 and prescription_id = $2', [l.id, rx.id]); if (!x) throw notFound('Medicine')
    if (x.status !== 'active' || !x.item_id) throw new Refusal(`${x.medicine} was stopped.`)
    if (l.quantity > x.quantity - x.dispensed) throw new Refusal(`Only ${x.quantity - x.dispensed} of ${x.medicine} are left on this prescription.`, 400)
    const { cost } = await issueStock(t, ctx, { itemId: x.item_id, storeId, qty: l.quantity }, 'dispense', { type: 'prescription_item', id: x.id, note: rx.rx_no })
    await post(t, ctx, { memo: `${rx.rx_no} ${x.medicine}`, source: ['prescription_item', x.id], lines: [{ account: '5000', debit: cost }, { account: '1300', credit: cost }] })
    await t.query('update prescription_items set dispensed = dispensed + $2 where id = $1', [x.id, l.quantity])
  }
  if (!any) throw new Refusal('Enter how much you are handing out.', 400)
  await refreshRx(t, rx.id)
  await audit(t, ctx, 'dispensed', 'prescription', rx.id, { rx: rx.rx_no, lines }, rx.patient_id)
}

const RX = `select r.*, ${PATIENT}, p.blood_group, v.visit_no, v.type visit_type, v.status visit_status, i.id invoice_id, u.full_name prescriber, py.name payer_name,
    (select w.name || ' ' || b.label from admissions a join beds b on b.id = a.bed_id join wards w on w.id = b.ward_id where a.visit_id = v.id and a.status = 'admitted') bed,
    (select (coalesce(sum(c.amount - c.payer_share),0) - coalesce((select sum(amount) from payments where invoice_id = i.id),0))::bigint from charges c where c.invoice_id = i.id and c.voided_at is null) owes,
    (select count(*) from prescription_items x where x.prescription_id = r.id and x.item_id is not null and x.status = 'active' and x.dispensed < x.quantity) waiting_items
  from prescriptions r join visits v on v.id = r.visit_id join patients p on p.id = r.patient_id join invoices i on i.visit_id = v.id left join users u on u.id = r.prescriber_id left join payers py on py.id = v.payer_id`

export function pharmacyRoutes(route: Route) {
  route('GET', '/medicines', ['clinical.prescribe', 'pharmacy.view'], z.object({ q: opt(text), patient_id: opt(id), with: opt(z.string().regex(/^[\d,]*$/)) }), async (t, b, ctx) => {
    const rows = await t.query(`select i.*, coalesce((select sum(b.quantity) from batches b join stores s on s.id = b.store_id where b.item_id = i.id and s.branch_id = $1 and s.kind <> 'ward' and (b.expiry is null or b.expiry > current_date)),0) available
      from items i where i.active and i.kind in ('medicine','vaccine','consumable') and ($2::text is null or concat_ws(' ', i.name, i.generic_name, i.strength) ilike '%' || $2 || '%') order by (i.kind = 'medicine') desc, i.name limit 20`, [ctx.branchId, b.q ?? null])
    return rows
  })
  route('POST', '/visits/:id/prescriptions/check', 'clinical.prescribe', z.object({ id, item_ids: z.array(id).max(40), names: z.array(need).max(40).default([]) }), async (t, b) => {
    const v = await t.maybe('select patient_id from visits where id = $1', [b.id]); if (!v) throw notFound('Visit')
    const out: Record<string, Warning[]> = {}, all = [...b.item_ids, ...b.names]
    for (const m of all) out[m] = await checkMedicine(t, v.patient_id, m, all.filter((x) => x !== m))
    return out
  })
  route('POST', '/visits/:id/prescriptions', 'clinical.prescribe', z.object({ id, notes: opt(text), lines: z.array(z.object({
    item_id: opt(id), medicine: opt(text), dose: need, route: need, frequency: need, days: opt(z.coerce.number().int().min(1).max(365)), quantity: z.coerce.number().positive('More than zero').max(10000), instructions: opt(text), override_reason: opt(text) })).min(1, 'Add at least one medicine').max(40) }),
    (t, b, ctx) => prescribe(t, ctx, b.id, b.lines, b.notes))
  route('GET', '/prescriptions', 'pharmacy.view', z.object({ show: z.enum(['active', 'dispensed', 'all']).default('active'), q: opt(text), ...page }), async (t, b, ctx) => {
    const where = `r.branch_id = $1 and ${{ active: `r.status = 'active' and r.created_at > now() - interval '30 days'`, dispensed: `r.status = 'dispensed'`, all: 'true' }[b.show]} and ($2::text is null or ${PATIENT_NAME} ilike '%' || $2 || '%' or p.mrn ilike '%' || $2 || '%' or r.rx_no ilike '%' || $2 || '%')`
    const p = [ctx.branchId, b.q ?? null]
    return { total: (await t.one(`select count(*) n from prescriptions r join patients p on p.id = r.patient_id where ${where}`, p)).n, rows: await t.query(`${RX} where ${where} order by ${b.show === 'active' ? 'r.id' : 'r.id desc'} limit $3 offset $4`, [...p, b.size, (b.page - 1) * b.size]) }
  })
  route('GET', '/prescriptions/:id', ['pharmacy.view', 'clinical.view'], byId, async (t, b, ctx) => {
    const r = await t.maybe(`${RX} where r.id = $1`, [b.id]); if (!r) throw notFound('Prescription')
    await audit(t, ctx, 'opened prescription', 'prescription', r.id, undefined, r.patient_id)
    return { ...r, items: await t.query(`select x.*, i.unit, i.price, i.controlled, (select json_agg(json_build_object('store_id', s.id, 'quantity', q)) from (select b.store_id, sum(b.quantity) q from batches b where b.item_id = x.item_id and b.quantity > 0 and (b.expiry is null or b.expiry > current_date) group by b.store_id) z join stores s on s.id = z.store_id and s.branch_id = $2) stock
      from prescription_items x left join items i on i.id = x.item_id where x.prescription_id = $1 order by x.id`, [r.id, ctx.branchId]) }
  })
  route('POST', '/prescriptions/:id/dispense', 'pharmacy.dispense', z.object({ id, store_id: id, lines: z.array(z.object({ id, quantity: z.coerce.number().min(0).max(1e6) })).min(1) }), (t, b, ctx) => dispense(t, ctx, b.id, b.store_id, b.lines))
  route('POST', '/prescription-items/:id/stop', ['clinical.prescribe', 'pharmacy.dispense'], z.object({ id, reason: need }), async (t, b, ctx) => {
    const x = await t.maybe('select x.*, r.visit_id, r.patient_id from prescription_items x join prescriptions r on r.id = x.prescription_id where x.id = $1 for update of x', [b.id]); if (!x) throw notFound('Medicine')
    if (x.status !== 'active') throw new Refusal('This medicine is already stopped.')
    await t.query(`update prescription_items set status = 'stopped', stopped_by = $2, stopped_at = now(), stop_reason = $3 where id = $1`, [x.id, ctx.userId, b.reason])
    if (x.item_id && x.dispensed < x.quantity) await rebill(t, ctx, x, x.visit_id, x.dispensed, b.reason)
    await refreshRx(t, x.prescription_id)
    await audit(t, ctx, 'stopped medicine', 'visit', x.visit_id, { medicine: x.medicine, reason: b.reason }, x.patient_id)
  })
  route('POST', '/prescription-items/:id/return', 'pharmacy.dispense', z.object({ id, quantity: z.coerce.number().positive(), reason: need }), async (t, b, ctx) => {
    const x = await t.maybe('select x.*, r.visit_id, r.patient_id from prescription_items x join prescriptions r on r.id = x.prescription_id where x.id = $1 for update of x', [b.id]); if (!x) throw notFound('Medicine')
    if (b.quantity > x.dispensed) throw new Refusal(`Only ${x.dispensed} were handed out.`, 400, { fields: { quantity: 'Too much' } })
    await t.query(`update prescription_items set dispensed = dispensed - $2, quantity = quantity - $2, status = case when quantity - $2 <= 0 then 'stopped' else status end where id = $1 and quantity > $2`, [x.id, b.quantity])
    if (b.quantity >= x.quantity) await t.query(`update prescription_items set dispensed = 0, status = 'stopped', stopped_by = $2, stopped_at = now() where id = $1`, [x.id, ctx.userId])
    await takeBack(t, ctx, 'prescription_item', x.id, b.reason, b.quantity)
    await rebill(t, ctx, x, x.visit_id, x.quantity - b.quantity, `Returned: ${b.reason}`)
    await refreshRx(t, x.prescription_id)
    await audit(t, ctx, 'took back medicine', 'visit', x.visit_id, { medicine: x.medicine, quantity: b.quantity, reason: b.reason }, x.patient_id)
  })
  route('GET', '/controlled-register', 'pharmacy.view', z.object({ item_id: opt(id), ...page }), async (t, b, ctx) => {
    const from = `from stock_moves m join items i on i.id = m.item_id and i.controlled join stores s on s.id = m.store_id and s.branch_id = $1 join batches b on b.id = m.batch_id left join users u on u.id = m.user_id
      left join prescription_items x on m.ref_type = 'prescription_item' and x.id = m.ref_id left join prescriptions r on r.id = x.prescription_id left join patients p on p.id = r.patient_id where ($2::bigint is null or i.id = $2)`
    const p = [ctx.branchId, b.item_id ?? null]
    return { total: (await t.one(`select count(*) n ${from}`, p)).n, rows: await t.query(`select m.id, m.at, m.quantity, m.kind, m.note, concat_ws(' ', i.name, i.strength) item, s.name store, b.batch_no, u.full_name by_name, r.rx_no, ${PATIENT_NAME} patient_name, p.mrn,
      sum(m.quantity) over (partition by m.item_id order by m.id) balance ${from} order by m.id desc limit $3 offset $4`, [...p, b.size, (b.page - 1) * b.size]) }
  })
}
