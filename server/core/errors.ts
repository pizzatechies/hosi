/** A request the system understood and will not carry out. The message is shown to the person. */
export class Refusal extends Error {
  status: number
  extra?: Record<string, unknown>
  constructor(message: string, status = 409, extra?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.extra = extra
  }
}
export const notFound = (what: string) => new Refusal(`${what} not found.`, 404)

const UNIQUE: Record<string, string> = {
  patients_national_id: 'Another patient is already registered with this ID number.',
  users_username: 'That username is taken.',
  visits_one_open: 'This patient already has an open visit.',
  queue_once: 'This patient is already in that queue.',
  mpesa_code_once: 'This M-Pesa code has already been used on another receipt.',
  one_patient_per_bed: 'That bed is already occupied.',
  one_open_shift: 'You already have an open cashier shift.',
  charges_once: 'This has already been charged.',
}

/** Turns database refusals into something a person can act on. Returns undefined for real faults. */
export function explain(e: any): Refusal | undefined {
  if (e instanceof Refusal) return e
  switch (e?.code) {
    case '23505': return new Refusal(UNIQUE[e.constraint] ?? 'That already exists. Use a different name, code or number.')
    case '23503': return new Refusal('This is linked to other records, or points to one that does not exist.')
    case '23514': return new Refusal('One of the values is outside what is allowed.', 400)
    case '23502': return new Refusal(`"${String(e.column).replaceAll('_', ' ')}" is needed.`, 400)
    case '22P02': case '22007': case '22008': case '22003': return new Refusal('One of the values is not in the right format.', 400)
    case '40001': case '40P01': return new Refusal('Someone else changed this at the same moment. Try again.')
    case 'P0001': return new Refusal(e.message)
  }
}
