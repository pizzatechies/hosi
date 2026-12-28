import { z } from 'zod'
import { day, none, opt, id, type Route } from '../core/api.ts'
import { PATIENT, PATIENT_NAME } from './visits.ts'

const range = z.object({ from: day, to: day })
const month = z.object({ month: z.string().regex(/^\d{4}-\d\d$/) })

export function reportRoutes(route: Route) {
  /** What is waiting right now, limited to what this person may see. */
  route('GET', '/home', null, none, async (t, _b, ctx) => {
    const b = ctx.branchId, out: Record<string, any> = {}
    const n = async (key: string, perm: string, sql: string, params: unknown[] = [b]) => { if (ctx.can(perm)) out[key] = (await t.one(sql, params)).n }
    await n('today_visits', 'frontdesk.view', `select count(*) n from visits where branch_id = $1 and arrived_at::date = current_date`)
    await n('today_appointments', 'frontdesk.view', `select count(*) n from appointments where branch_id = $1 and starts_at::date = current_date and status = 'booked'`)
    await n('in_triage', 'clinical.view', `select count(*) n from queue where branch_id = $1 and station = 'triage' and status = 'waiting'`)
    await n('in_consultation', 'clinical.view', `select count(*) n from queue where branch_id = $1 and station = 'consultation' and status = 'waiting'`)
    for (const s of ['dental', 'eye', 'ent']) await n(`in_${s}`, `${s}.view`, `select count(*) n from queue where branch_id = $1 and station = '${s}' and status = 'waiting'`)
    await n('glasses_ready', 'eye.view', `select count(*) n from optical_orders where branch_id = $1 and archived_at is null and status = 'ready'`)
    await n('glasses_late', 'eye.view', `select count(*) n from optical_orders where branch_id = $1 and archived_at is null and status = 'ordered' and due_on < current_date`)
    await n('dental_late', 'dental.view', `select count(*) n from dental_lab_orders where branch_id = $1 and archived_at is null and status in ('sent','sent_again') and due_on < current_date`)
    await n('mine', 'clinical.prescribe', `select count(*) n from visits where branch_id = $1 and provider_id = $2 and status = 'open' and type <> 'inpatient'`, [b, ctx.userId])
    await n('drafts', 'clinical.edit', `select count(*) n from notes where author_id = $1 and status = 'draft'`, [ctx.userId])
    await n('lab_waiting', 'laboratory.view', `select count(*) n from orders where branch_id = $1 and category = 'laboratory' and status in ('requested','collected','in_progress')`)
    await n('lab_verify', 'laboratory.verify', `select count(*) n from orders where branch_id = $1 and category = 'laboratory' and status = 'resulted'`)
    await n('imaging_waiting', 'radiology.view', `select count(*) n from orders where branch_id = $1 and category = 'radiology' and status in ('requested','in_progress')`)
    await n('to_dispense', 'pharmacy.view', `select count(*) n from prescriptions where branch_id = $1 and status = 'active' and created_at > now() - interval '30 days'`)
    await n('low_stock', 'stores.view', `select count(*) n from items i where i.active and i.reorder_level > 0 and coalesce((select sum(b.quantity) from batches b join stores s on s.id = b.store_id where b.item_id = i.id and s.branch_id = $1 and (b.expiry is null or b.expiry > current_date)),0) <= i.reorder_level`)
    await n('expiring', 'stores.view', `select count(distinct b.item_id) n from batches b join stores s on s.id = b.store_id where s.branch_id = $1 and b.quantity > 0 and b.expiry <= current_date + 90`)
    await n('store_requests', 'stores.edit', `select count(*) n from store_requests where branch_id = $1 and status = 'requested'`)
    await n('po_approve', 'procurement.approve', `select count(*) n from purchase_orders where branch_id = $1 and status = 'draft'`)
    await n('inpatients', 'wards.view', `select count(*) n from admissions where branch_id = $1 and status = 'admitted'`)
    await n('beds_cleaning', 'housekeeping.view', `select count(*) n from beds b join wards w on w.id = b.ward_id where w.branch_id = $1 and b.status = 'cleaning'`)
    await n('owing', 'billing.collect', `select count(*) n from invoices i where branch_id = $1 and i.created_at > now() - interval '60 days' and (select coalesce(sum(amount - payer_share),0) from charges where invoice_id = i.id and voided_at is null) > (select coalesce(sum(amount),0) from payments where invoice_id = i.id)`)
    await n('claims_draft', 'claims.edit', `select count(*) n from claims c join invoices i on i.id = c.invoice_id where i.branch_id = $1 and c.status = 'draft'`)
    await n('leave', 'hr.edit', `select count(*) n from leave_requests where status = 'requested' and archived_at is null`, [])
    await n('licences', 'hr.view', `select count(*) n from employees where active and licence_expiry <= current_date + 60`, [])
    await n('service_due', 'maintenance.view', `select count(*) n from assets where archived_at is null and next_service <= current_date + 14`, [])
    await n('work_orders', 'maintenance.view', `select count(*) n from work_orders where archived_at is null and status in ('reported','in_progress')`, [])
    await n('incidents', 'quality.view', `select count(*) n from incidents where archived_at is null and status <> 'closed'`, [])
    await n('blood', 'bloodbank.view', `select count(*) n from blood_requests where branch_id = $1 and status = 'requested'`)
    const alerts = ctx.can('wards.view') ? await t.query(`select a.visit_id, ${PATIENT}, w.name || ' ' || b.label bed, x.news2, x.taken_at from admissions a join patients p on p.id = a.patient_id join beds b on b.id = a.bed_id join wards w on w.id = b.ward_id
      join lateral (select news2, taken_at from vitals where visit_id = a.visit_id order by taken_at desc, id desc limit 1) x on x.news2 >= 5 where a.status = 'admitted' and a.branch_id = $1 order by x.news2 desc limit 10`, [b]) : []
    const critical = ctx.can('clinical.view') ? await t.query(`select o.id order_id, o.visit_id, s.name service, o.verified_at, ${PATIENT}, (select string_agg(r.name || ' ' || r.value || coalesce(' ' || r.unit, ''), ', ') from lab_results r where r.order_id = o.id and r.flag like 'critical%') what
      from orders o join services s on s.id = o.service_id join patients p on p.id = o.patient_id where o.branch_id = $1 and o.status = 'verified' and o.verified_at > now() - interval '24 hours' and exists (select 1 from lab_results r where r.order_id = o.id and r.flag like 'critical%') order by o.verified_at desc limit 10`, [b]) : []
    return { counts: out, alerts, critical, notices: await t.query(`select r.id, r.title, r.body, r.created_at, u.full_name by_name from notices r left join users u on u.id = r.created_by where archived_at is null and (until is null or until >= current_date) order by r.id desc limit 5`) }
  })

  route('GET', '/reports/overview', 'reports.view', range, async (t, q, ctx) => {
    const p = [ctx.branchId, q.from, q.to], when = (c: string) => `${c}::date between $2 and $3`
    return {
      days: await t.query(`select d::date as day, (select count(*) from visits where branch_id = $1 and arrived_at::date = d and type = 'outpatient') outpatient, (select count(*) from visits where branch_id = $1 and arrived_at::date = d and type = 'emergency') emergency, (select count(*) from admissions where branch_id = $1 and admitted_at::date = d) admitted,
        (select coalesce(sum(c.amount),0)::bigint from charges c join invoices i on i.id = c.invoice_id where i.branch_id = $1 and c.voided_at is null and c.created_at::date = d) billed, (select coalesce(sum(y.amount),0)::bigint from payments y join invoices i on i.id = y.invoice_id where i.branch_id = $1 and y.at::date = d) collected
        from generate_series($2::date, $3::date, interval '1 day') d order by 1`, p),
      visits: await t.one(`select count(*) total, count(*) filter (where is_new) new, count(*) filter (where type = 'emergency') emergency, count(*) filter (where type = 'inpatient') inpatient from visits where branch_id = $1 and ${when('arrived_at')}`, p),
      income: await t.query(`select c.category, sum(c.amount)::bigint amount, count(*) n from charges c join invoices i on i.id = c.invoice_id where i.branch_id = $1 and c.voided_at is null and ${when('c.created_at')} group by 1 order by 2 desc`, p),
      methods: await t.query(`select y.method, sum(y.amount)::bigint amount, count(*) n from payments y join invoices i on i.id = y.invoice_id where i.branch_id = $1 and ${when('y.at')} group by 1 order by 2 desc`, p),
      payers: await t.query(`select coalesce(py.name, 'Paying patients') name, sum(c.amount)::bigint amount, count(distinct i.id) bills from charges c join invoices i on i.id = c.invoice_id left join payers py on py.id = i.payer_id where i.branch_id = $1 and c.voided_at is null and ${when('c.created_at')} group by 1 order by 2 desc`, p),
      diagnoses: await t.query(`select g.name, g.icd_code, count(*) n from diagnoses g join visits v on v.id = g.visit_id where v.branch_id = $1 and g.removed_at is null and ${when('g.created_at')} group by 1, 2 order by 3 desc limit 10`, p),
      clinicians: await t.query(`select u.full_name name, count(*) n from visits v join users u on u.id = v.provider_id where v.branch_id = $1 and ${when('v.arrived_at')} group by 1 order by 2 desc limit 15`, p),
      wards: await t.one(`select (select count(*) from beds b join wards w on w.id = b.ward_id where w.branch_id = $1 and w.active and b.status <> 'out_of_use') beds, (select count(*) from admissions where branch_id = $1 and status = 'admitted') occupied,
        (select round(avg(greatest(discharged_at::date - admitted_at::date, 1)), 1) from admissions where branch_id = $1 and status = 'discharged' and ${when('discharged_at')}) stay, (select count(*) from admissions where branch_id = $1 and discharge_type = 'died' and ${when('discharged_at')}) deaths, (select count(*) from admissions where branch_id = $1 and status = 'discharged' and ${when('discharged_at')}) discharged`, p),
      waits: await t.query(`select station, round(avg(extract(epoch from called_at - created_at) / 60)) minutes, count(*) n from queue where branch_id = $1 and called_at is not null and ${when('created_at')} group by 1 order by 1`, p),
    }
  })
  route('GET', '/reports/debtors', ['reports.view', 'billing.view'], none, async (t, _b, ctx) => t.query(`select i.id, i.invoice_no, ${PATIENT}, i.created_at, (current_date - i.created_at::date) days, (s.share + coalesce(cl.to_patient,0) - s.paid)::bigint balance
    from invoices i join patients p on p.id = i.patient_id left join claims cl on cl.invoice_id = i.id join lateral (select (select coalesce(sum(amount - payer_share),0) from charges where invoice_id = i.id and voided_at is null) share, (select coalesce(sum(amount),0) from payments where invoice_id = i.id) paid) s on true
    where i.branch_id = $1 and s.share + coalesce(cl.to_patient,0) - s.paid > 0 order by balance desc limit 500`, [ctx.branchId]))

  // Figures for the Ministry of Health 705 (outpatient morbidity) and 717 (workload) forms
  route('GET', '/reports/moh705', 'reports.view', month.extend({ group: z.enum(['under5', 'over5']) }), async (t, q, ctx) => {
    const first = `${q.month}-01`
    const rows = await t.query(`select coalesce(c.moh_row, 'All other diseases') row, extract(day from v.arrived_at)::int d, count(distinct v.id) n from visits v join diagnoses g on g.visit_id = v.id and g.removed_at is null join patients p on p.id = v.patient_id left join icd_codes c on c.code = g.icd_code
      where v.branch_id = $1 and v.type in ('outpatient','emergency') and v.arrived_at::date between $2::date and ($2::date + interval '1 month - 1 day')::date and (age(v.arrived_at::date, p.dob) < interval '5 years') = $3 group by 1, 2`, [ctx.branchId, first, q.group === 'under5'])
    const names = [...new Set((await t.query('select distinct moh_row from icd_codes where moh_row is not null order by 1')).map((r) => r.moh_row)), 'All other diseases']
    const { days } = await t.one(`select extract(day from $1::date + interval '1 month - 1 day')::int days`, [first])
    const att = await t.one(`select count(*) filter (where v.is_new) first, count(*) filter (where not v.is_new) again from visits v join patients p on p.id = v.patient_id where v.branch_id = $1 and v.type in ('outpatient','emergency') and v.arrived_at::date between $2::date and ($2::date + interval '1 month - 1 day')::date and (age(v.arrived_at::date, p.dob) < interval '5 years') = $3`, [ctx.branchId, first, q.group === 'under5'])
    return { days, attendance: att, rows: names.map((name) => { const by = Array.from({ length: days }, (_, i) => rows.find((r) => r.row === name && r.d === i + 1)?.n ?? 0); return { name, by, total: by.reduce((a, x) => a + x, 0) } }) }
  })
  route('GET', '/reports/moh717', 'reports.view', month, async (t, q, ctx) => {
    const p = [ctx.branchId, `${q.month}-01`], when = (c: string) => `${c}::date between $2::date and ($2::date + interval '1 month - 1 day')::date`
    return {
      outpatient: await t.query(`select case when age(v.arrived_at::date, p.dob) < interval '5 years' then 'Under 5' when age(v.arrived_at::date, p.dob) >= interval '60 years' then 'Over 60' else 'Over 5' end age_group, p.sex, count(*) filter (where v.is_new) new, count(*) filter (where not v.is_new) again from visits v join patients p on p.id = v.patient_id where v.branch_id = $1 and v.type = 'outpatient' and ${when('v.arrived_at')} group by 1, 2 order by 1, 2`, p),
      emergency: (await t.one(`select count(*) n from visits where branch_id = $1 and type = 'emergency' and ${when('arrived_at')}`, p)).n,
      inpatient: await t.query(`select w.name ward, (select count(*) from beds b where b.ward_id = w.id) beds, count(a.id) filter (where ${when('a.admitted_at')}) admissions, count(a.id) filter (where a.discharge_type <> 'died' and ${when('a.discharged_at')}) discharges, count(a.id) filter (where a.discharge_type = 'died' and ${when('a.discharged_at')}) deaths,
        (select count(*) from bed_days d join admissions x on x.id = d.admission_id join beds b on b.id = x.bed_id where b.ward_id = w.id and d.day between $2::date and ($2::date + interval '1 month - 1 day')::date) bed_days
        from wards w left join beds b on b.ward_id = w.id left join admissions a on a.bed_id = b.id where w.branch_id = $1 and w.active group by w.id order by w.id`, p),
      maternity: await t.query(`select mode, count(*) n from deliveries where branch_id = $1 and archived_at is null and ${when('delivered_at')} group by 1 order by 1`, p),
      newborns: await t.query(`select n.outcome, count(*) n from newborns n join deliveries d on d.id = n.delivery_id where d.branch_id = $1 and n.archived_at is null and ${when('d.delivered_at')} group by 1 order by 1`, p),
      special: await t.query(['Eye clinic', 'eye_exams', 'visit_id', 'true', 'ENT clinic', 'ent_exams', 'visit_id', 'true', 'Hearing tests', 'hearing_tests', 'id', 'true', 'Dental clinic', 'dental_records', 'visit_id', 'true', 'Tooth fillings', 'dental_records', 'id', `tooth_state = 'filled' and service_id is not null`, 'Teeth taken out', 'dental_records', 'id', `tooth_state = 'missing' and service_id is not null`].flatMap((x, i, a) => (i % 4 ? [] : [`select ${i} sort, '${x}' clinic, count(distinct ${a[i + 2]}) n from ${a[i + 1]} where branch_id = $1 and archived_at is null and ${a[i + 3]} and ${when('created_at')}`])).join(' union all ') + ' order by sort', p),
      operations: (await t.one(`select count(*) n from theatre_bookings where branch_id = $1 and archived_at is null and status = 'completed' and ${when('starts_at')}`, p)).n,
      orders: await t.query(`select o.category, s.name service, count(*) n from orders o join services s on s.id = o.service_id where o.branch_id = $1 and o.status in ('verified','done') and ${when('o.performed_at')} group by 1, 2 order by 1, 3 desc`, p),
      prescriptions: (await t.one(`select count(*) n from prescriptions where branch_id = $1 and status <> 'cancelled' and ${when('created_at')}`, p)).n,
    }
  })
  // Children and mothers due for a vaccine
  route('GET', '/vaccination/due', 'vaccination.view', z.object({ patient_id: opt(id) }), (t, b) => t.query(`select ${PATIENT}, v.id vaccine_id, v.name vaccine, v.dose, p.dob + v.due_days::int due_on, (current_date - (p.dob + v.due_days::int)) late from patients p join vaccines v on v.archived_at is null and v.due_days is not null and (v.sex = 'any' or v.sex = p.sex)
    where p.deceased_at is null and p.dob > current_date - interval '11 years' and p.dob + v.due_days::int <= current_date + ${b.patient_id ? '4000' : '14'} and p.dob + v.due_days::int >= p.dob and ($1::bigint is null or p.id = $1) and not exists (select 1 from immunizations m where m.patient_id = p.id and m.vaccine_id = v.id and m.archived_at is null)
      and ($1::bigint is not null or v.max_days is null or current_date <= p.dob + v.max_days::int) order by due_on, ${PATIENT_NAME} limit 300`, [b.patient_id ?? null]))
}
