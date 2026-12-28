import { useEffect, useState } from 'react'
import { qs, useGet } from '../api.ts'

/** Search box over any list endpoint, adding one result at a time. */
export function PickBox<T extends Record<string, any>>({ path, query, line, hint, onPick, placeholder, label, free, id }: { path: string; query?: Record<string, any>; line: (r: T) => string; hint?: (r: T) => string; onPick: (r: T | string) => void; placeholder: string; label: string; free?: string; id?: string }) {
  const [text, setText] = useState(''), [term, setTerm] = useState(''), [open, setOpen] = useState(false), [at, setAt] = useState(0)
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 180); return () => clearTimeout(t) }, [text])
  const { data, isPlaceholderData, isError } = useGet<T[]>(open && term.length > 1 && `${path}${qs({ ...query, q: term })}`)
  // Until the search has answered for exactly what is typed, nothing can be chosen: writing free text by accident would skip the list.
  const ready = term === text.trim() && ((!!data && !isPlaceholderData) || isError)
  const list = term.length > 1 && ready ? data ?? [] : [], pick = (r: T | string) => { onPick(r); setText(''); setTerm(''); setAt(0); setOpen(false) }, extra = free && ready && term.length > 1 ? 1 : 0
  return <div className="combo" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
    <input id={id} role="combobox" aria-expanded={open && term.length > 1} aria-label={label} autoComplete="off" placeholder={placeholder} value={text} onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setOpen(true); setAt(0) }}
      onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, list.length + extra - 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) } else if (e.key === 'Enter') { e.preventDefault(); if (ready) { if (list[at]) pick(list[at]!); else if (extra && at === list.length) pick(term) } } else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false) } }} />
    {open && term.length > 1 && <ul role="listbox">{list.map((r, i) => <li key={r.id ?? r.code ?? i} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onMouseDown={(e) => { e.preventDefault(); pick(r) }}><b style={{ fontWeight: 500 }}>{line(r)}</b>{hint && <span>{hint(r)}</span>}</li>)}
      {extra ? <li role="option" aria-selected={at === list.length} onMouseDown={(e) => { e.preventDefault(); pick(term) }}>{free} "{term}"</li> : !list.length && <li className="none">{ready ? `Nothing matches "${term}"` : 'Searching'}</li>}</ul>}
  </div>
}
