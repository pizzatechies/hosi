import type { FastifyReply } from 'fastify'
import type { Tx } from '../db/index.ts'

export interface Ctx {
  userId: number | null
  name: string
  branchId: number
  allBranches: boolean
  can: (perm: string) => boolean
  on: (module: string) => boolean
  ip?: string
  reply?: FastifyReply
}
/** Used by set-up, demo data and nightly jobs. */
export const system = (branchId: number, userId: number | null = null, name = 'System'): Ctx =>
  ({ userId, name, branchId, allBranches: true, can: () => true, on: () => true })

export async function audit(t: Tx, ctx: Ctx, action: string, entity: string, id: unknown, detail?: unknown, patientId?: number | null) {
  await t.query(
    `insert into audit_log (user_id, user_name, branch_id, action, entity, entity_id, patient_id, detail, ip) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [ctx.userId, ctx.name, ctx.branchId, action, entity, id == null ? null : String(id), patientId ?? null, detail === undefined ? null : JSON.stringify(detail), ctx.ip ?? null])
}

/** Gapless numbers: V-000123. The counter row is locked until the transaction ends. */
export async function nextNumber(t: Tx, key: string, prefix: string, width = 6) {
  const { value } = await t.one<{ value: number }>(
    'insert into counters (key, value) values ($1, 1) on conflict (key) do update set value = counters.value + 1 returning value', [key])
  return `${prefix}-${String(value).padStart(width, '0')}`
}

export interface Settings {
  hospital: { name: string; tagline: string; address: string; phone: string; email: string; tax_pin: string; licence: string; bill_note: string; logo: string }
  money: { currency: string; symbol: string; pay_first: boolean; mpesa_till: string }
  security: { idle_minutes: number }
  ledger: { locked_to: string | null }
  payroll: PayrollRates
  demo: boolean
  confirmed: Record<'lab' | 'vaccines' | 'prices' | 'tax', boolean>
}
export interface PayrollRates {
  /** Upper edge of each monthly band in cents; null for the last. */
  paye_bands: { up_to: number | null; percent: number }[]
  personal_relief: number
  shif_percent: number
  shif_minimum: number
  housing_percent: number
  nssf_percent: number
  nssf_lower: number
  nssf_upper: number
  pension_cap: number
}
export const DEFAULTS: Settings = {
  hospital: { name: 'Your hospital', tagline: '', address: '', phone: '', email: '', tax_pin: '', licence: '', bill_note: '', logo: '' },
  money: { currency: 'KES', symbol: 'KSh', pay_first: true, mpesa_till: '' },
  security: { idle_minutes: 60 },
  ledger: { locked_to: null },
  // PAYE: KRA PAYE brochure 2026/27. NSSF: Act No. 45 of 2013, third schedule, year 4 (from 1 February 2026).
  payroll: {
    paye_bands: [
      { up_to: 24_000_00, percent: 10 }, { up_to: 32_333_00, percent: 25 }, { up_to: 500_000_00, percent: 30 },
      { up_to: 800_000_00, percent: 32.5 }, { up_to: null, percent: 35 },
    ],
    personal_relief: 2_400_00, shif_percent: 2.75, shif_minimum: 300_00, housing_percent: 1.5,
    nssf_percent: 6, nssf_lower: 9_000_00, nssf_upper: 108_000_00, pension_cap: 30_000_00,
  },
  demo: false,
  // Starting values a professional at the hospital must agree to before use.
  confirmed: { lab: false, vaccines: false, prices: false, tax: false },
}
export async function getSettings(t: Tx): Promise<Settings> {
  const rows = await t.query<{ key: string; value: any }>('select key, value from settings')
  const out: any = structuredClone(DEFAULTS)
  for (const { key, value } of rows) out[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...out[key], ...value } : value
  return out
}
export async function saveSetting(t: Tx, key: string, value: unknown) {
  await t.query('insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()', [key, JSON.stringify(value)])
}
