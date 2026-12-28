import { createContext, useContext } from 'react'

export interface Me {
  user: { id: number; username: string; full_name: string; title: string | null; must_change_password: boolean; is_provider: boolean }
  permissions: string[]; roles: string[]; modules: { key: string; label: string; group: string; on: boolean }[]
  hospital: { name: string; tagline: string; address: string; phone: string; email: string; tax_pin: string; licence: string; bill_note: string; logo: string }
  money: { currency: string; symbol: string; pay_first: boolean; mpesa_till: string }
  demo: boolean; timezone: string; branch: { id: number; name: string }; branches: { id: number; name: string }[]
}
export interface Session { me: Me; can: (...any: string[]) => boolean; on: (module: string) => boolean; label: (module: string) => string }
const Ctx = createContext<Session | null>(null)
export const SessionProvider = Ctx.Provider
export const useSession = () => useContext(Ctx)!
export function makeSession(me: Me): Session {
  const perms = new Set(me.permissions), mods = new Map(me.modules.map((m) => [m.key, m]))
  return { me, can: (...any) => any.some((p) => perms.has(p)), on: (m) => mods.get(m)?.on ?? false, label: (m) => mods.get(m)?.label ?? m }
}
