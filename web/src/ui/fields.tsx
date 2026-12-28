import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Field as RegisterField } from '../../../server/registers/types.ts'
import { useGet, qs } from '../api.ts'
import { fromLocal, place, toLocal, words } from '../format.ts'

export interface Field extends Omit<RegisterField, 'type' | 'options'> {
  type: RegisterField['type'] | 'password' | 'month'
  options?: (string | [string | number, string])[]
  wide?: boolean
  /** Only shown when another field has one of these values. */
  when?: Record<string, string[]>
  placeholder?: string
  auto?: boolean
}
export type Values = Record<string, any>
/** A field in one line: `fld('name', 'Name', { required: true })` */
export const fld = (name: string, label: string, more: Partial<Field> = {}): Field => ({ name, label, type: 'text', ...more })

/** Money is typed in shillings and kept in cents. */
export function MoneyInput({ value, onChange, ...rest }: { value: number | null | undefined; onChange: (v: number | null) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value == null ? '' : String(value / 100)), last = useRef(value)
  useEffect(() => { if (value !== last.current) { last.current = value; setText(value == null ? '' : String(value / 100)) } }, [value])
  return <input {...rest} inputMode="decimal" value={text} onChange={(e) => {
    const t = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').replace(/(\.\d\d).+/, '$1')
    setText(t); last.current = t === '' || t === '.' ? null : Math.round(Number(t) * 100); onChange(last.current)
  }} />
}

export interface Choice { id: number; label: string; hint?: string; price?: number }
/** Type to search a list kept on the server, then pick one. */
export function RefInput({ name, value, label, onPick, filter, disabled, id, placeholder, clearAfter, ...aria }: {
  name: string; value?: number | null; label?: string | null; onPick: (c: Choice | null) => void; filter?: Record<string, string>; disabled?: boolean; id?: string; placeholder?: string; clearAfter?: boolean; 'aria-label'?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean
}) {
  const own = useId(), [open, setOpen] = useState(false), [text, setText] = useState<string | null>(null), [term, setTerm] = useState(''), [at, setAt] = useState(0), [picked, setPicked] = useState<Choice | null>(null), box = useRef<HTMLDivElement>(null)
  useEffect(() => { const t = setTimeout(() => setTerm(text ?? ''), 180); return () => clearTimeout(t) }, [text])
  const params = Object.fromEntries(Object.entries(filter ?? {}).map(([k, v]) => [`f_${k}`, v]))
  const { data: options, isFetching, isPlaceholderData } = useGet<Choice[]>(open && `/lookup/${name}${qs({ q: term, ...params })}`)
  const { data: current } = useGet<Choice[]>(value && !label && picked?.id !== value ? `/lookup/${name}?id=${value}` : null, { keep: false })
  const shown = !value ? '' : picked?.id === value ? picked.label : label ?? current?.[0]?.label ?? ''
  const pick = (c: Choice | null) => { setPicked(clearAfter ? null : c); setText(null); setTerm(''); setOpen(false); onPick(c) }
  return (
    <div className="combo" ref={box} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) { setOpen(false); if (text === '' && value) pick(null); setText(null) } }}>
      <input id={id} role="combobox" aria-expanded={open} aria-controls={`${own}l`} aria-autocomplete="list" aria-activedescendant={open && options?.[at] ? `${own}${at}` : undefined} autoComplete="off" {...aria} disabled={disabled} placeholder={placeholder ?? 'Type to search'}
        value={text ?? shown} onFocus={(e) => { e.target.select(); setOpen(true); setAt(0) }} onClick={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setOpen(true); setAt(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, (options?.length ?? 1) - 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (options?.[at] && !isPlaceholderData && term === (text ?? '')) pick(options[at]) } else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setText(null) }
        }} />
      {open && <ul id={`${own}l`} role="listbox">
        {options?.map((o, i) => <li key={o.id} id={`${own}${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onMouseDown={(e) => { e.preventDefault(); pick(o) }}><b style={{ fontWeight: 500 }}>{o.label}</b>{o.hint && <span>{o.hint}</span>}</li>)}
        {!options?.length && <li className="none">{isFetching ? 'Searching' : term ? `Nothing matches "${term}"` : 'Nothing here yet'}</li>}
      </ul>}
    </div>
  )
}

export function Labelled({ label, help, error, required, children, wide }: { label: ReactNode; help?: ReactNode; error?: string; required?: boolean; wide?: boolean; children: (a: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId(), about = error || help ? `${id}h` : undefined
  return <div className={`f${error ? ' wrong' : ''}${wide ? ' wide' : ''}`}><label htmlFor={id}>{label}{required === false && <span className="opt"> (optional)</span>}</label>{children({ id, 'aria-describedby': about, 'aria-invalid': !!error || undefined })}{error ? <span className="err" id={about}>{error}</span> : help && <span className="help" id={about}>{help}</span>}</div>
}

export function FieldInput({ f, value, set, error, label, lock }: { f: Field; value: any; set: (v: any, choice?: Choice | null) => void; error?: string; label?: string; lock?: boolean }) {
  if (f.type === 'bool') return <div className={`f wide${error ? ' wrong' : ''}`}><label className="check" style={{ fontWeight: 400, margin: 0 }}><input type="checkbox" checked={!!value} disabled={lock} onChange={(e) => set(e.target.checked)} /><span>{f.label}{f.help && <span className="help">{f.help}</span>}</span></label>{error && <span className="err">{error}</span>}</div>
  return <Labelled label={f.type === 'money' ? `${f.label} (${place.symbol})` : f.label} help={f.help} error={error} required={!!f.required} wide={f.wide || f.type === 'textarea'}>{(a) => {
    const on = (e: { target: { value: string } }) => set(e.target.value)
    switch (f.type) {
      case 'textarea': return <textarea {...a} value={value ?? ''} onChange={on} disabled={lock} />
      case 'select': return <select {...a} value={value ?? ''} onChange={on} disabled={lock}>{(!f.required || value == null || value === '') && <option value="">{f.required ? 'Choose' : 'Not set'}</option>}{f.options?.map((o) => (typeof o === 'string' ? <option key={o} value={o}>{words(o)}</option> : <option key={o[0]} value={o[0]}>{o[1]}</option>))}</select>
      case 'money': return <MoneyInput {...a} value={value === '' ? null : value} onChange={set} disabled={lock} />
      case 'ref': return <RefInput {...a} name={f.ref!} value={value ? Number(value) : null} label={label} filter={f.refFilter} disabled={lock} onPick={(c) => set(c?.id ?? null, c)} />
      case 'datetime': return <input {...a} type="datetime-local" value={value ? (value.length > 16 ? toLocal(value) : value) : ''} onChange={on} disabled={lock} />
      case 'number': return <input {...a} type="number" inputMode="decimal" step="any" min={f.min} max={f.max} value={value ?? ''} onChange={on} disabled={lock} placeholder={f.placeholder} onWheel={(e) => e.currentTarget.blur()} />
      default: return <input {...a} type={f.type === 'text' ? 'text' : f.type} value={value ?? ''} onChange={on} disabled={lock} placeholder={f.placeholder} autoComplete={f.type === 'password' ? 'new-password' : 'off'} />
    }
  }}</Labelled>
}

export const initial = (fields: Field[], from: Values = {}, me?: number): Values => Object.fromEntries(fields.map((f) => {
  const d = f.default === 'me' ? me : f.default === 'today' || f.default === 'now' ? undefined : f.default
  return [f.name, from[f.name] ?? d ?? (f.type === 'bool' ? false : null)]
}))
/** Prepares typed values for the server: moments get the hospital's time zone, empty boxes become nothing. */
export const outgoing = (fields: Field[], v: Values): Values => Object.fromEntries(fields.map((f) => [f.name, v[f.name] === '' || v[f.name] == null ? null : f.type === 'datetime' && v[f.name].length === 16 ? fromLocal(v[f.name]) : v[f.name]]))

export function FormFields({ fields, values, set, errors, labels, lock }: { fields: Field[]; values: Values; set: (name: string, v: any, c?: Choice | null) => void; errors?: Record<string, string>; labels?: Values; lock?: (f: Field) => boolean }) {
  return <div className="form">{fields.filter((f) => !f.when || Object.entries(f.when).every(([k, v]) => v.includes(values[k]))).map((f) => <FieldInput key={f.name} f={f} value={values[f.name]} set={(v, c) => set(f.name, v, c)} error={errors?.[f.name]} label={labels?.[f.name] === values[f.name] ? labels?.[`${f.name}__label`] : undefined} lock={lock?.(f)} />)}</div>
}
