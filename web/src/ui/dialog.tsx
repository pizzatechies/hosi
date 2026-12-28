import { X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { call } from '../api.ts'
import { useSession } from '../session.tsx'
import { FormFields, initial, outgoing, type Field, type Values } from './fields.tsx'
import { toast } from './toast.tsx'

export function Dialog({ title, onClose, children, large, sub }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; large?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current!; const back = document.activeElement as HTMLElement | null; d.showModal(); return () => { d.close(); back?.focus?.() } }, [])
  return <dialog ref={ref} className={large ? 'lg' : ''} onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); onClose() } }} aria-labelledby="dlt">
    <div className="dl"><div className="dl-h"><div><h2 id="dlt">{title}</h2>{sub && <p className="muted small">{sub}</p>}</div><button type="button" className="x" onClick={onClose} aria-label="Close"><X size={20} /></button></div>{children}</div>
  </dialog>
}

export interface Ask {
  title: string; note?: ReactNode; fields?: Field[]; values?: Values; labels?: Values; button?: string; danger?: boolean; large?: boolean
  lock?: (f: Field) => boolean
  /** Where to send it, or a function that does the sending itself. */
  to?: [method: string, path: string]; extra?: Values; run?: (v: Values) => Promise<any>
  done?: string | ((r: any) => string); then?: (r: any, v: Values) => void
}
const Ctx = createContext<(a: Ask) => void>(() => {})
export const useAsk = () => useContext(Ctx)

/** Every small form and every "are you sure" in the system uses this one dialog. */
function AskDialog({ a, close }: { a: Ask; close: () => void }) {
  const { me } = useSession(), fields = a.fields ?? [], client = useQueryClient()
  const [v, setV] = useState<Values>(() => initial(fields, a.values, me.user.id)), [errors, setErrors] = useState<Record<string, string>>({}), [bad, setBad] = useState(''), [busy, setBusy] = useState(false), form = useRef<HTMLFormElement>(null)
  useEffect(() => { form.current?.querySelector<HTMLElement>('.dl-b input:not([disabled]), .dl-b select:not([disabled]), .dl-b textarea')?.focus({ preventScroll: true }) }, [])
  const dirty = useRef(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); e.stopPropagation()
    if (busy) return
    const missing = Object.fromEntries(fields.filter((f) => f.required && f.type !== 'bool' && !a.lock?.(f) && f.default !== 'today' && (v[f.name] == null || v[f.name] === '')).map((f) => [f.name, 'Fill this in']))
    if (Object.keys(missing).length) { setErrors(missing); setBad(''); return }
    setBusy(true); setBad(''); setErrors({})
    try {
      const body = { ...a.extra, ...outgoing(fields, v) }, r = a.run ? await a.run(body) : await call(a.to![0], a.to![1], body)
      const said = typeof a.done === 'function' ? a.done(r) : a.done ?? r?.message
      if (said) toast(said)
      close(); await client.invalidateQueries(); a.then?.(r, body)
    } catch (x: any) {
      const wrong = x.fields ?? {}, known = Object.fromEntries(Object.entries(wrong).filter(([k]) => fields.some((f) => f.name === k))) as Record<string, string>
      setErrors(known); setBad(Object.keys(wrong).length && Object.keys(known).length === Object.keys(wrong).length && x.message.startsWith('Check the') ? '' : `${x.message}${Object.keys(wrong).length > Object.keys(known).length ? ` (${Object.values(wrong).join(', ')})` : ''}`); setBusy(false)
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus())
    }
  }
  return <Dialog title={a.title} onClose={() => { if (!dirty.current || !fields.length || confirm('Close without saving?')) close() }} large={a.large}>
    <form ref={form} onSubmit={submit} noValidate style={{ display: 'contents' }}>
      <div className="dl-b">{a.note && <div style={{ marginBottom: fields.length ? 14 : 0 }}>{a.note}</div>}{bad && <p className="note bad" role="alert">{bad}</p>}{fields.length > 0 && <FormFields fields={fields} values={v} errors={errors} labels={a.labels ?? a.values} lock={a.lock} set={(k, x) => { dirty.current = true; setV((o) => ({ ...o, [k]: x })); setErrors(({ [k]: _, ...rest }) => rest) }} />}</div>
      <div className="dl-f"><button type="button" className="btn" onClick={close}>{fields.length ? 'Cancel' : 'Go back'}</button><button className={`btn main-act${a.danger ? ' danger' : ''}`} disabled={busy}>{busy ? 'Saving' : a.button ?? 'Save'}</button></div>
    </form>
  </Dialog>
}
export function AskProvider({ children }: { children: ReactNode }) {
  const [a, setA] = useState<{ a: Ask; n: number } | null>(null), ask = useCallback((x: Ask) => setA((o) => ({ a: x, n: (o?.n ?? 0) + 1 })), [])
  return <Ctx value={ask}>{children}{a && <AskDialog key={a.n} a={a.a} close={() => setA(null)} />}</Ctx>
}
