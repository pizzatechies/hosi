import type { Register } from './types.ts'

export interface Lookup { table: string; label: string; hint?: string; search: string; where?: string; perm?: string | string[]; branch?: boolean }
const name = `concat_ws(' ', r.first_name, r.middle_name, r.last_name)`

/** `r` is the row's alias in every expression. */
const BUILT_IN: Record<string, Lookup> = {
  patients: { table: 'patients', label: name, hint: `r.mrn || ', ' || extract(year from age(r.dob)) || ' yrs ' || r.sex`, search: `${name} || ' ' || r.mrn || ' ' || coalesce(r.phone,'') || ' ' || coalesce(r.national_id,'')`, perm: 'patients.view' },
  staff: { table: 'users', label: `r.full_name`, hint: `coalesce(r.title,'')`, search: 'r.full_name', where: 'r.active' },
  providers: { table: 'users', label: `r.full_name`, hint: `coalesce(r.title,'')`, search: 'r.full_name', where: 'r.active and r.is_provider' },
  beds: { table: 'beds', label: `(select w.name || ' ' || r.label from wards w where w.id = r.ward_id)`, search: 'r.label', branch: false },
  services: { table: 'services', label: 'r.name', hint: 'r.code', search: `r.name || ' ' || r.code`, where: 'r.active' },
  items: { table: 'items', label: `concat_ws(' ', r.name, r.strength)`, hint: `coalesce(r.form, r.unit)`, search: `concat_ws(' ', r.name, r.generic_name, r.strength, r.code)`, where: 'r.active' },
}
export const extraLookup = (name: string, l: Lookup) => { BUILT_IN[name] = l }
let registers: Register[] = []
export const useRegisters = (all: Register[]) => { registers = all }

export function lookup(ref: string): Lookup {
  const hit = BUILT_IN[ref]
  if (hit) return hit
  const r = registers.find((x) => x.key === ref)
  if (!r) throw new Error(`Unknown lookup ${ref}`)
  const active = r.fields.some((f) => f.name === 'active') ? 'r.active' : r.core ? undefined : 'r.archived_at is null'
  return { table: r.table, label: `(${r.title})`, search: `(${r.title})`, where: active, branch: r.branch, perm: r.fields.some((f) => f.name === 'patient_id') ? r.view ?? `${r.module}.view` : undefined }
}
export const tableOf = (ref: string) => lookup(ref).table
