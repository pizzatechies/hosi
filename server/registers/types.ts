import type { Tx } from '../db/index.ts'
import type { Ctx } from '../core/context.ts'

export interface Field {
  name: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'money' | 'date' | 'datetime' | 'time' | 'select' | 'bool' | 'ref'
  required?: boolean
  options?: string[]
  /** Lookup name for `ref` fields: another register, or one of the built-in lookups. */
  ref?: string
  /** Narrows the choices of a `ref` field, such as { category: 'dental' }. */
  refFilter?: Record<string, string>
  /** Takes the whole width of the form. */
  wide?: boolean
  /** Only asked for when another field has one of these values. Emptied otherwise. */
  when?: Record<string, string[]>
  list?: boolean
  filter?: boolean
  default?: unknown
  min?: number
  max?: number
  help?: string
  /** Set by the system or by an action, never typed in the form. */
  auto?: boolean
  /** Can be set when adding, but not changed afterwards. */
  fixed?: boolean
}
export interface Action {
  key: string
  label: string
  when?: Record<string, string[]>
  set?: Record<string, unknown>
  /** Field names to ask for, or extra fields handled by `run`. */
  ask?: (string | Field)[]
  /** Names from `ask` that must be filled in. */
  need?: string[]
  perm?: string
  tone?: 'danger'
  charge?: boolean
  run?: (t: Tx, row: any, input: any, ctx: Ctx) => Promise<unknown>
}
export interface Register {
  key: string
  module: string
  label: string
  one: string
  table: string
  /** The table is created by a migration and is used elsewhere too. */
  core?: boolean
  /** SQL expression naming a row, using the alias "r". */
  title: string
  fields: Field[]
  search: string[]
  sort?: string
  /** Rows belong to the branch they were added in. */
  branch?: boolean
  /** Rows link to the patient's open visit: `needed` refuses when there is none. */
  visit?: 'needed' | 'if open'
  /** Puts `service_id` on the bill, when added or when the named action runs. */
  charge?: 'add' | string
  actions?: Action[]
  bulk?: { key: string; label: string; run: (t: Tx, ctx: Ctx) => Promise<string> }
  /** Permission overrides. Default: `<module>.view` and `<module>.edit`. */
  view?: string | string[]
  edit?: string
  /** Rows can be created by the system only. */
  noAdd?: boolean
  /** Rows show in the patient's chart. */
  chart?: boolean
  import?: boolean
  dateField?: string
  empty?: string
  /** Runs before saving. It may refuse, or fill in `auto` fields. */
  check?: (t: Tx, data: any, ctx: Ctx, before?: any) => Promise<void>
  after?: (t: Tx, row: any, ctx: Ctx, before?: any) => Promise<void>
}
export const f = (name: string, label: string, type: Field['type'] = 'text', more: Partial<Field> = {}): Field => ({ name, label, type, ...more })
export const REQ = { required: true } as const
export const LIST = { list: true } as const
export const REQL = { required: true, list: true } as const
export const patientField: Field = { name: 'patient_id', label: 'Patient', type: 'ref', ref: 'patients', required: true, list: true, wide: true, fixed: true }
export const staff = (name: string, label: string, more: Partial<Field> = {}): Field => ({ name, label, type: 'ref', ref: 'staff', ...more })
export const service = (category: string, more: Partial<Field> = {}): Field =>
  ({ name: 'service_id', label: 'Charge for', type: 'ref', ref: 'services', refFilter: { category }, help: 'Added to the patient\'s bill', ...more })
export const status = (options: string[], more: Partial<Field> = {}): Field =>
  ({ name: 'status', label: 'Status', type: 'select', options, default: options[0], list: true, filter: true, auto: true, ...more })
