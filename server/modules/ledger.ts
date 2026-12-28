import type { Tx } from '../db/index.ts'
import { audit, getSettings, nextNumber, type Ctx } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { day, money, need, none, opt, page, text, type Route } from '../core/api.ts'
import { z } from 'zod'

/** Accounts the system posts to by itself. They cannot be switched off. */
export const ACCOUNTS: [string, string, 'asset' | 'liability' | 'equity' | 'income' | 'expense'][] = [
  ['1000', 'Cash in hand', 'asset'], ['1010', 'M-Pesa', 'asset'], ['1020', 'Bank', 'asset'], ['1030', 'Card settlements', 'asset'],
  ['1200', 'Owed by patients', 'asset'], ['1210', 'Owed by insurers', 'asset'], ['1300', 'Medicine and supplies in stock', 'asset'],
  ['1500', 'Equipment', 'asset'], ['1510', 'Buildings and land', 'asset'],
  ['2000', 'Owed to suppliers', 'liability'], ['2100', 'PAYE payable', 'liability'], ['2110', 'NSSF payable', 'liability'],
  ['2120', 'SHIF payable', 'liability'], ['2130', 'Housing levy payable', 'liability'], ['2140', 'Net pay payable', 'liability'],
  ['2150', 'Other staff deductions payable', 'liability'], ['2300', 'Loans', 'liability'],
  ['3000', 'Capital', 'equity'], ['3100', 'Retained earnings', 'equity'],
  ['4000', 'Consultations', 'income'], ['4010', 'Laboratory', 'income'], ['4020', 'Radiology', 'income'], ['4030', 'Pharmacy', 'income'],
  ['4040', 'Wards', 'income'], ['4050', 'Theatre and procedures', 'income'], ['4060', 'Maternity', 'income'], ['4070', 'Optical shop', 'income'], ['4090', 'Other services', 'income'],
  ['4800', 'Grants and donations', 'income'], ['4900', 'Discounts given', 'income'],
  ['5000', 'Cost of medicine and supplies', 'expense'], ['5010', 'Stock written off', 'expense'], ['5100', 'Salaries and wages', 'expense'],
  ['5110', 'Employer NSSF and housing levy', 'expense'], ['5200', 'Utilities', 'expense'], ['5210', 'Rent', 'expense'],
  ['5220', 'Repairs and maintenance', 'expense'], ['5230', 'Fuel and transport', 'expense'], ['5240', 'Food and kitchen', 'expense'],
  ['5250', 'Cleaning and laundry', 'expense'], ['5260', 'Office and communication', 'expense'], ['5270', 'Licences and professional fees', 'expense'],
  ['5280', 'Bank and M-Pesa charges', 'expense'], ['5800', 'Bad debts and rejected claims', 'expense'], ['5810', 'Cash over and short', 'expense'], ['5900', 'Other expenses', 'expense'],
]
const INCOME: Record<string, string> = {
  consultation: '4000', laboratory: '4010', radiology: '4020', medicine: '4030', bed: '4040', nursing: '4040',
  theatre: '4050', procedure: '4050', dental: '4050', eye: '4050', ent: '4050', optical: '4070', maternity: '4060',
}
export const incomeAccount = (category: string) => INCOME[category] ?? '4090'
export const moneyAccount = (method: string) => ({ cash: '1000', mpesa: '1010', card: '1030' })[method] ?? '1020'

export interface Line { account: string; debit?: number; credit?: number }
export interface Entry { memo: string; lines: Line[]; source?: [string, number]; date?: string }

/** Posts one balanced entry. Negative amounts swap sides; zero lines are dropped. */
export async function post(t: Tx, ctx: Ctx, e: Entry) {
  const lines = e.lines.map((l) => (l.debit ?? 0) - (l.credit ?? 0)).map((n, i) => ({ account: e.lines[i]!.account, n })).filter((l) => l.n !== 0)
  if (!lines.length) return null
  const total = lines.reduce((s, l) => s + l.n, 0)
  if (total !== 0) throw new Error(`Unbalanced entry "${e.memo}": ${total}`)
  const { locked, date } = await t.one(`select coalesce($1::date, current_date) date,
    coalesce($1::date, current_date) <= (select (value->>'locked_to')::date from settings where key = 'ledger') locked`, [e.date ?? null])
  if (locked) throw new Refusal(`The books are closed up to and including ${date}. Choose a later date.`)
  const entry_no = await nextNumber(t, 'journal', 'JE', 7)
  const j = await t.one(`insert into journals (entry_no, date, memo, source_type, source_id, branch_id, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [entry_no, date, e.memo, e.source?.[0] ?? null, e.source?.[1] ?? null, ctx.branchId, ctx.userId])
  for (const l of lines) await t.query('insert into journal_lines (journal_id, account, debit, credit) values ($1,$2,$3,$4)',
    [j.id, l.account, Math.max(l.n, 0), Math.max(-l.n, 0)])
  return j.id as number
}

export async function balances(t: Tx, from: string | null, to: string | null) {
  return t.query(`select a.code, a.name, a.kind, coalesce(sum(l.debit),0)::bigint debit, coalesce(sum(l.credit),0)::bigint credit
    from accounts a left join (journal_lines l join journals j on j.id = l.journal_id and ($1::date is null or j.date >= $1) and ($2::date is null or j.date <= $2)) on l.account = a.code
    group by a.code order by a.code`, [from, to])
}

const method = z.enum(['cash', 'mpesa', 'card', 'bank', 'cheque'])
const range = z.object({ from: opt(day), to: opt(day) })

export function ledgerRoutes(route: Route) {
  route('GET', '/accounts', ['accounting.view', 'procurement.view'], none, (t) => t.query('select * from accounts order by code'))
  route('POST', '/accounts', 'accounting.post', z.object({ code: need.regex(/^\d{4}$/, 'Use four digits'), name: need, kind: z.enum(['asset', 'liability', 'equity', 'income', 'expense']) }), async (t, b, ctx) => {
    await t.query('insert into accounts (code, name, kind) values ($1,$2,$3)', [b.code, b.name, b.kind])
    await audit(t, ctx, 'added', 'account', b.code, b)
  })
  route('GET', '/journals', 'accounting.view', range.extend({ account: opt(z.string()), ...page }), async (t, q) => {
    const where = `($1::date is null or j.date >= $1) and ($2::date is null or j.date <= $2) and ($3::text is null or exists (select 1 from journal_lines x where x.journal_id = j.id and x.account = $3))`
    const p = [q.from ?? null, q.to ?? null, q.account ?? null]
    return {
      total: (await t.one(`select count(*) n from journals j where ${where}`, p)).n,
      rows: await t.query(`select j.*, u.full_name by_name, (select json_agg(json_build_object('account', l.account, 'name', a.name, 'debit', l.debit, 'credit', l.credit) order by l.id)
        from journal_lines l join accounts a on a.code = l.account where l.journal_id = j.id) lines
        from journals j left join users u on u.id = j.created_by where ${where} order by j.id desc limit $4 offset $5`, [...p, q.size, (q.page - 1) * q.size]),
    }
  })
  route('POST', '/journals', 'accounting.post', z.object({ date: day, memo: need, lines: z.array(z.object({ account: need, debit: money.default(0), credit: money.default(0) })).min(2).max(50) }), async (t, b, ctx) => {
    const d = b.lines.reduce((s, l) => s + l.debit, 0), c = b.lines.reduce((s, l) => s + l.credit, 0)
    if (d !== c || d === 0) throw new Refusal('Debits and credits must be equal and more than zero.', 400)
    if (b.lines.some((l) => l.debit && l.credit)) throw new Refusal('Put each line on one side only.', 400)
    const jid = await post(t, ctx, { ...b, source: undefined })
    await audit(t, ctx, 'posted', 'journal', jid, { memo: b.memo, amount: d })
    return { id: jid }
  })
  route('GET', '/expenses', 'accounting.view', range.extend(page), async (t, q) => ({
    total: (await t.one('select count(*) n from expenses where ($1::date is null or date >= $1) and ($2::date is null or date <= $2)', [q.from ?? null, q.to ?? null])).n,
    rows: await t.query(`select e.*, a.name account_name, u.full_name by_name from expenses e join accounts a on a.code = e.account left join users u on u.id = e.created_by
      where ($1::date is null or date >= $1) and ($2::date is null or date <= $2) order by e.id desc limit $3 offset $4`, [q.from ?? null, q.to ?? null, q.size, (q.page - 1) * q.size]),
  }))
  route('POST', '/expenses', 'accounting.post', z.object({ date: day, account: need, amount: money.min(1), method, payee: need, reference: opt(text), description: opt(text) }), async (t, b, ctx) => {
    const a = await t.maybe(`select * from accounts where code = $1 and kind in ('expense','asset') and active`, [b.account])
    if (!a) throw notFound('Account')
    const e = await t.one(`insert into expenses (voucher_no, date, account, amount, method, payee, reference, description, branch_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [await nextNumber(t, 'expense', 'EXP'), b.date, b.account, b.amount, b.method, b.payee, b.reference ?? null, b.description ?? null, ctx.branchId, ctx.userId])
    await post(t, ctx, { date: b.date, memo: `${e.voucher_no} ${a.name}: ${b.payee}`, source: ['expense', e.id], lines: [{ account: b.account, debit: b.amount }, { account: moneyAccount(b.method), credit: b.amount }] })
    await audit(t, ctx, 'recorded', 'expense', e.id, b)
    return e
  })
  route('GET', '/ledger/trial-balance', 'accounting.view', range, (t, q) => balances(t, q.from ?? null, q.to ?? null))
  route('GET', '/ledger/statements', 'accounting.view', z.object({ from: day, to: day }), async (t, q) => {
    const flow = await balances(t, q.from, q.to), stand = await balances(t, null, q.to)
    const signed = (r: any) => (r.kind === 'asset' || r.kind === 'expense' ? r.debit - r.credit : r.credit - r.debit)
    const pick = (rows: any[], kind: string) => rows.filter((r) => r.kind === kind).map((r) => ({ code: r.code, name: r.name, amount: signed(r) })).filter((r) => r.amount)
    const sum = (rows: any[]) => rows.reduce((s, r) => s + r.amount, 0)
    const income = pick(flow, 'income'), expense = pick(flow, 'expense')
    const assets = pick(stand, 'asset'), liabilities = pick(stand, 'liability'), equity = pick(stand, 'equity')
    const earned = sum(pick(stand, 'income')) - sum(pick(stand, 'expense'))
    return { income, expense, surplus: sum(income) - sum(expense), assets, liabilities, equity: [...equity, { code: '', name: 'Surplus to date', amount: earned }], total_assets: sum(assets), total_claims: sum(liabilities) + sum(equity) + earned }
  })
  route('GET', '/budgets', 'accounting.view', z.object({ year: z.coerce.number().int().min(2000).max(2100) }), (t, q) => t.query(`
    select a.code, a.name, a.kind, coalesce(b.amount, 0) budget,
      coalesce((select sum(case when a.kind = 'income' then l.credit - l.debit else l.debit - l.credit end) from journal_lines l join journals j on j.id = l.journal_id
        where l.account = a.code and extract(year from j.date) = $1), 0)::bigint actual
    from accounts a left join budgets b on b.account = a.code and b.year = $1 where a.kind in ('income','expense') order by a.code`, [q.year]))
  route('PUT', '/budgets', 'accounting.post', z.object({ year: z.number().int().min(2000).max(2100), account: need, amount: money }), async (t, b, ctx) => {
    await t.query('insert into budgets (account, year, amount) values ($1,$2,$3) on conflict (account, year) do update set amount = excluded.amount', [b.account, b.year, b.amount])
    await audit(t, ctx, 'set budget', 'account', b.account, b)
  })
  route('PUT', '/ledger/lock', 'accounting.post', z.object({ locked_to: opt(day) }), async (t, b, ctx) => {
    await t.query(`insert into settings (key, value) values ('ledger', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ locked_to: b.locked_to ?? null })])
    await audit(t, ctx, 'closed books to', 'ledger', null, b)
  })
  route('GET', '/ledger/lock', 'accounting.view', none, async (t) => (await getSettings(t)).ledger)
}
