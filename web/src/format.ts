/** Set once, when somebody signs in. */
export const place = { symbol: 'KSh', timezone: 'Africa/Nairobi' }

const nf = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 2 }), nf2 = new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const num = (n: number | null | undefined) => (n == null ? '' : nf.format(n))
/** Cents to a printed amount, without the currency. */
export const amount = (cents: number | null | undefined) => (cents == null ? '' : nf2.format(cents / 100))
export const money = (cents: number | null | undefined) => (cents == null ? '' : `${cents < 0 ? '-' : ''}${place.symbol} ${nf2.format(Math.abs(cents) / 100)}`)
/** Short form for tiles and axes: 1.2M, 45K. */
export const short = (n: number) => (Math.abs(n) >= 1e6 ? `${nf.format(Math.round(n / 1e5) / 10)}M` : Math.abs(n) >= 1e4 ? `${nf.format(Math.round(n / 1e3))}K` : nf.format(Math.round(n)))
export const shortMoney = (cents: number) => `${place.symbol} ${short(cents / 100)}`

const fmt = (o: Intl.DateTimeFormatOptions) => (v: string | Date) => new Intl.DateTimeFormat('en-GB', { timeZone: place.timezone, ...o }).format(typeof v === 'string' ? new Date(v) : v)
/** Plain dates have no time zone, so they are never shifted. */
export const day = (d?: string | null, year = true) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`)) : '')
export const weekday = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric' }).format(new Date(`${d}T00:00:00Z`))
export const month = (d: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${d.slice(0, 7)}-01T00:00:00Z`))
export const clock = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: place.timezone }).format(new Date())
export const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: place.timezone }).format(new Date(iso))
/** Today shows the time only; other days show the date too. */
export const when = (iso?: string | null) => (!iso ? '' : dayOf(iso) === today() ? `Today ${clock(iso)}` : `${day(dayOf(iso), dayOf(iso).slice(0, 4) !== today().slice(0, 4))}, ${clock(iso)}`)
export const fullWhen = (iso?: string | null) => (iso ? `${day(dayOf(iso))}, ${clock(iso)}` : '')
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5)

/** Turns what somebody typed in a date-and-time box into a moment, using the hospital's time zone rather than the device's. */
export function fromLocal(v: string) {
  const guess = new Date(`${v}Z`).getTime()
  const shown = new Date(`${toLocal(new Date(guess).toISOString())}Z`).getTime()
  return new Date(guess - (shown - guess)).toISOString()
}
export const toLocal = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: place.timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)).replace(' ', 'T')

export function age(dob?: string | null) {
  if (!dob) return ''
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number], [ty, tm, td] = today().split('-').map(Number) as [number, number, number]
  const months = (ty - y) * 12 + tm - m - (td < d ? 1 : 0)
  if (months < 1) { const n = daysBetween(dob, today()); return `${n} ${n === 1 ? 'day' : 'days'}` }
  if (months < 24) return `${months} ${months === 1 ? 'month' : 'months'}`
  return `${Math.floor(months / 12)} yrs`
}
export const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
export const minutes = (m: number) => { const n = Math.round(m); return n < 60 ? `${n} min` : n < 1440 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${Math.floor(n / 1440)} days` }
/** Stored words like "in_progress" become "In progress". */
export const words = (s?: string | null) => { const t = (s ?? '').replaceAll('_', ' '); return WORDS[s ?? ''] ?? t.charAt(0).toUpperCase() + t.slice(1) }
const WORDS: Record<string, string> = { mpesa: 'M-Pesa', iv: 'IV', cpap: 'CPAP', bipap: 'BiPAP', simv: 'SIMV', iud: 'IUD', sha: 'SHA', stat: 'Immediate', walk_in: 'Walk-in', icu: 'Intensive care', hdu: 'High dependency', ppe: 'PPE', eye: 'Eye care', ent: 'Ear, nose and throat', class_1_bite: 'Class I bite', class_2_bite: 'Class II bite', class_3_bite: 'Class III bite', '48_hours': 'First 48 hours', stock_take: 'Stock count' }
/** "1 tablet", "20 tablets". Measures such as ml stay as they are. */
export const units = (n: number, unit?: string | null) => `${num(n)} ${!unit || Number(n) === 1 || /^(ml|l|mg|g|kg|iu|mcg)$|s$/i.test(unit) ? unit ?? '' : /(x|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`}`.trim()
