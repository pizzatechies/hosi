import type { Register } from './types.ts'
import { care } from './definitions/care.ts'
import { special } from './definitions/special.ts'
import { support } from './definitions/support.ts'
import { setup } from './definitions/setup.ts'
import { extraLookup, tableOf, useRegisters } from './lookups.ts'
import { makeColumnSql } from './engine.ts'

// On a new database a table must exist before another points to it. The screens keep the order of the definitions.
const BEFORE = ['theatre_rooms', 'vaccines', 'donors', 'vehicles', 'assets', 'deliveries', 'glasses_rx']
export const registers: Register[] = [...setup, ...care, ...special, ...support]
export const tableOrder = [...registers].sort((a, b) => Number(BEFORE.includes(b.key)) - Number(BEFORE.includes(a.key)))
useRegisters(registers)
extraLookup('employees_named', { table: 'employees', label: 'r.full_name', hint: 'r.job_title', search: `r.full_name || ' ' || r.staff_no`, where: 'r.active', perm: ['hr.view', 'payroll.view'] })
extraLookup('deliveries_named', { table: 'deliveries', label: `(select concat_ws(' ', p.first_name, p.last_name) from patients p where p.id = r.patient_id) || ', ' || to_char(r.delivered_at, 'DD Mon HH24:MI')`, search: `(select concat_ws(' ', p.first_name, p.last_name) from patients p where p.id = r.patient_id)`, where: 'r.archived_at is null', perm: 'maternity.view', branch: true })
export const allRegisters = () => registers
export const columnSql = makeColumnSql(tableOf)
