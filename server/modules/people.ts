import { z } from 'zod'
import type { Tx } from '../db/index.ts'
import { byId, day, id, none, opt, text, type Route } from '../core/api.ts'
import { audit, getSettings, type Ctx, type PayrollRates } from '../core/context.ts'
import { Refusal, notFound } from '../core/errors.ts'
import { moneyAccount, post } from './ledger.ts'

export interface Slip { gross: number; nssf: number; shif: number; housing_levy: number; taxable: number; paye: number; employer_nssf: number; employer_housing_levy: number }
const pct = (n: number, p: number) => Math.round((n * p) / 100)

/** One month's statutory deductions, all in cents. NSSF, SHIF and the housing levy come off before PAYE. */
export function payslip(gross: number, r: PayrollRates): Slip {
  if (gross <= 0) return { gross: 0, nssf: 0, shif: 0, housing_levy: 0, taxable: 0, paye: 0, employer_nssf: 0, employer_housing_levy: 0 }
  const tier1 = pct(Math.min(gross, r.nssf_lower), r.nssf_percent)
  const tier2 = pct(Math.max(0, Math.min(gross, r.nssf_upper) - r.nssf_lower), r.nssf_percent)
  const nssf = tier1 + tier2, shif = Math.max(pct(gross, r.shif_percent), r.shif_minimum), housing_levy = pct(gross, r.housing_percent)
  const taxable = Math.max(0, gross - Math.min(nssf, r.pension_cap) - shif - housing_levy)
  let tax = 0, from = 0
  for (const b of r.paye_bands) {
    const to = b.up_to ?? Infinity
    if (taxable > from) tax += ((Math.min(taxable, to) - from) * b.percent) / 100
    from = to
  }
  return { gross, nssf, shif, housing_levy, taxable, paye: Math.max(0, Math.round(tax) - r.personal_relief), employer_nssf: nssf, employer_housing_levy: housing_levy }
}

export async function draftPayroll(t: Tx, ctx: Ctx, month: string) {
  const { first, last, days } = await t.one(`select date_trunc('month', $1::date)::date first, (date_trunc('month', $1::date) + interval '1 month - 1 day')::date last, extract(day from date_trunc('month', $1::date) + interval '1 month - 1 day')::int days`, [month])
  const old = await t.maybe('select * from payroll_runs where month = $1 for update', [first])
  if (old && old.status !== 'draft') throw new Refusal('Payroll for this month is already approved.')
  if (old) await t.query('delete from payroll_runs where id = $1', [old.id])
  const rates = (await getSettings(t)).payroll
  const run = await t.one('insert into payroll_runs (month, rates, created_by) values ($1,$2,$3) returning *', [first, JSON.stringify(rates), ctx.userId])
  const people = await t.query(`select e.*, (least(coalesce(left_on, $2::date), $2::date) - greatest(hired_on, $1::date) + 1) worked from employees e where active and hired_on <= $2 and (left_on is null or left_on >= $1) order by staff_no`, [first, last])
  if (!people.length) throw new Refusal('There are no staff to pay in this month.')
  for (const e of people) {
    // Someone who joined or left during the month is paid for the days employed.
    const share = (n: number) => Math.round((n * e.worked) / days)
    const lines = [['Basic pay', share(e.basic_pay)], ['House allowance', share(e.house_allowance)], ['Other allowances', share(e.other_allowance)]].filter(([, n]) => n)
    const s = payslip(lines.reduce((a, [, n]) => a + (n as number), 0), rates)
    const own = await t.query('select label, amount from staff_deductions where employee_id = $1 and first_month <= $3 and (last_month is null or last_month >= $2) order by id', [e.id, first, last])
    const other = own.reduce((a, d) => a + d.amount, 0)
    const net = s.gross - s.nssf - s.shif - s.housing_levy - s.paye - other
    await t.query(`insert into payslips (run_id, employee_id, gross, nssf, shif, housing_levy, taxable, paye, other_deductions, net, employer_nssf, employer_housing_levy, lines) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [run.id, e.id, s.gross, s.nssf, s.shif, s.housing_levy, s.taxable, s.paye, other, net, s.employer_nssf, s.employer_housing_levy, JSON.stringify({ earnings: lines, deductions: own.map((d) => [d.label, d.amount]), days: e.worked, of: days })])
  }
  await audit(t, ctx, 'prepared', 'payroll', run.id, { month: first })
  return run
}
const SUMS = `select count(*) people, coalesce(sum(gross),0)::bigint gross, coalesce(sum(nssf),0)::bigint nssf, coalesce(sum(shif),0)::bigint shif, coalesce(sum(housing_levy),0)::bigint housing_levy, coalesce(sum(paye),0)::bigint paye,
  coalesce(sum(other_deductions),0)::bigint other_deductions, coalesce(sum(net),0)::bigint net, coalesce(sum(employer_nssf),0)::bigint employer_nssf, coalesce(sum(employer_housing_levy),0)::bigint employer_housing_levy from payslips where run_id = $1`

export async function approvePayroll(t: Tx, ctx: Ctx, runId: number) {
  const run = await t.maybe('select * from payroll_runs where id = $1 for update', [runId]); if (!run) throw notFound('Payroll')
  if (run.status !== 'draft') throw new Refusal('This payroll is already approved.')
  const short = await t.maybe('select e.full_name from payslips p join employees e on e.id = p.employee_id where run_id = $1 and net < 0', [run.id])
  if (short) throw new Refusal(`${short.full_name}'s deductions are more than their pay. Reduce them and prepare the payroll again.`)
  const s = await t.one(SUMS, [run.id])
  await post(t, ctx, { memo: `Payroll ${run.month.slice(0, 7)}`, source: ['payroll', run.id], lines: [
    { account: '5100', debit: s.gross }, { account: '5110', debit: s.employer_nssf + s.employer_housing_levy }, { account: '2100', credit: s.paye }, { account: '2110', credit: s.nssf + s.employer_nssf },
    { account: '2120', credit: s.shif }, { account: '2130', credit: s.housing_levy + s.employer_housing_levy }, { account: '2150', credit: s.other_deductions }, { account: '2140', credit: s.net }] })
  await t.query(`update payroll_runs set status = 'approved', approved_by = $2, approved_at = now() where id = $1`, [run.id, ctx.userId])
  await audit(t, ctx, 'approved', 'payroll', run.id)
}

export function peopleRoutes(route: Route) {
  route('GET', '/payroll', 'payroll.view', none, async (t) => {
    const runs = await t.query('select r.id, r.month, r.status, r.approved_at, r.paid_at, u.full_name approved_by_name from payroll_runs r left join users u on u.id = r.approved_by order by month desc limit 36')
    for (const r of runs) Object.assign(r, await t.one(SUMS, [r.id]))
    return runs
  })
  route('POST', '/payroll', 'payroll.edit', z.object({ month: day }), (t, b, ctx) => draftPayroll(t, ctx, b.month))
  route('GET', '/payroll/:id', 'payroll.view', byId, async (t, b) => {
    const run = await t.maybe('select * from payroll_runs where id = $1', [b.id]); if (!run) throw notFound('Payroll')
    return { ...run, totals: await t.one(SUMS, [run.id]), slips: await t.query('select p.*, e.staff_no, e.full_name, e.job_title, e.kra_pin, e.nssf_no, e.sha_no, e.national_id, e.bank_name, e.bank_account from payslips p join employees e on e.id = p.employee_id where run_id = $1 order by e.staff_no', [run.id]) }
  })
  route('POST', '/payroll/:id/approve', 'payroll.approve', byId, (t, b, ctx) => approvePayroll(t, ctx, b.id))
  route('POST', '/payroll/:id/pay', 'payroll.approve', z.object({ id, method: z.enum(['bank', 'mpesa', 'cash']).default('bank') }), async (t, b, ctx) => {
    const run = await t.maybe('select * from payroll_runs where id = $1 for update', [b.id]); if (!run) throw notFound('Payroll')
    if (run.status !== 'approved') throw new Refusal(run.status === 'draft' ? 'Approve this payroll first.' : 'This payroll is already paid.')
    const s = await t.one(SUMS, [run.id])
    await post(t, ctx, { memo: `Net pay ${run.month.slice(0, 7)}`, source: ['payroll', run.id], lines: [{ account: '2140', debit: s.net }, { account: moneyAccount(b.method), credit: s.net }] })
    await t.query(`update payroll_runs set status = 'paid', paid_at = now() where id = $1`, [run.id])
    await audit(t, ctx, 'paid', 'payroll', run.id, b)
  })
  route('GET', '/payslips/:id', 'payroll.view', byId, async (t, b) => {
    const s = await t.maybe('select p.*, r.month, r.status, e.staff_no, e.full_name, e.job_title, e.kra_pin, e.nssf_no, e.sha_no, e.bank_name, e.bank_account, d.name department from payslips p join payroll_runs r on r.id = p.run_id join employees e on e.id = p.employee_id left join departments d on d.id = e.department_id where p.id = $1', [b.id])
    if (!s) throw notFound('Payslip')
    return s
  })
  // The week's rota as a grid
  route('GET', '/rota', 'hr.view', z.object({ from: day }), async (t, b, ctx) => ({
    days: (await t.query(`select d::date as day from generate_series($1::date, $1::date + 6, interval '1 day') d`, [b.from])).map((r) => r.day),
    people: await t.query(`select e.id, e.full_name, e.job_title, d.name department, coalesce((select json_object_agg(s.date, s.shift) from rota s where s.employee_id = e.id and s.archived_at is null and s.date between $1 and $1::date + 6), '{}') shifts,
      coalesce((select json_agg(json_build_object('from', l.starts_on, 'to', l.ends_on)) from leave_requests l where l.employee_id = e.id and l.status = 'approved' and l.archived_at is null and l.starts_on <= $1::date + 6 and l.ends_on >= $1), '[]') leave
      from employees e left join departments d on d.id = e.department_id where e.active and e.branch_id = $2 order by d.name nulls last, e.full_name`, [b.from, ctx.branchId]),
  }))
  route('PUT', '/rota', 'hr.edit', z.object({ employee_id: id, date: day, shift: opt(z.enum(['morning', 'afternoon', 'night', 'day', 'off'])) }), async (t, b, ctx) => {
    const away = b.shift && b.shift !== 'off' && await t.maybe(`select 1 from leave_requests where employee_id = $1 and status = 'approved' and archived_at is null and $2::date between starts_on and ends_on`, [b.employee_id, b.date])
    if (away) throw new Refusal('This person is on leave that day.')
    await t.query('delete from rota where employee_id = $1 and date = $2', [b.employee_id, b.date])
    if (b.shift) await t.query('insert into rota (branch_id, employee_id, date, shift, created_by) values ($1,$2,$3,$4,$5)', [ctx.branchId, b.employee_id, b.date, b.shift, ctx.userId])
    await audit(t, ctx, 'set rota', 'employee', b.employee_id, b)
  })
  // Everyone clocks themselves in and out.
  route('GET', '/clock', null, none, async (t, _b, ctx) => ({
    employee: await t.maybe('select id, full_name from employees where user_id = $1 and active', [ctx.userId]) ?? null,
    last: await t.maybe('select a.* from attendance a join employees e on e.id = a.employee_id where e.user_id = $1 and a.archived_at is null order by a.id desc limit 1', [ctx.userId]) ?? null,
  }))
  route('POST', '/clock', null, z.object({ note: opt(text) }), async (t, b, ctx) => {
    const e = await t.maybe('select * from employees where user_id = $1 and active for update', [ctx.userId]); if (!e) throw new Refusal('Your sign-in is not linked to a staff record. Ask HR to link it.')
    const open = await t.maybe(`update attendance set time_out = now() where id = (select id from attendance where employee_id = $1 and time_out is null and archived_at is null and time_in > now() - interval '20 hours' order by id desc limit 1) returning *`, [e.id])
    return open ?? await t.one('insert into attendance (branch_id, employee_id, date, time_in, notes, created_by) values ($1,$2,current_date,now(),$3,$4) returning *', [ctx.branchId, e.id, b.note ?? null, ctx.userId])
  })
}
