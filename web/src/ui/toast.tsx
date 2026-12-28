import { X } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'

interface T { id: number; text: string; tone?: 'bad' }
let list: T[] = [], n = 0
const subs = new Set<() => void>()
const set = (next: T[]) => { list = next; subs.forEach((f) => f()) }
export function toast(text: string, tone?: 'bad') {
  const id = ++n
  set([...list.filter((t) => t.text !== text), { id, text, tone }].slice(-4))
  setTimeout(() => close(id), tone ? 9000 : 4000)
}
const close = (id: number) => set(list.filter((t) => t.id !== id))

export function Toasts() {
  const all = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f) }, () => list), ref = useRef<HTMLDivElement>(null)
  // Shown as a popover, so messages stay above open dialogs.
  useEffect(() => { const e = ref.current; if (!e?.showPopover) return; if (e.matches(':popover-open')) e.hidePopover(); if (all.length) e.showPopover() }, [all])
  return <div className="toasts" popover="manual" ref={ref} role="status" aria-live="polite">{all.map((t) => <div key={t.id} className={t.tone}><span>{t.text}</span><button type="button" onClick={() => close(t.id)} aria-label="Close message"><X size={16} /></button></div>)}</div>
}
