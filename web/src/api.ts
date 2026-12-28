import { keepPreviousData, QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'
import { toast } from './ui/toast.tsx'

export class ApiError extends Error {
  status: number
  extra: any
  constructor(message: string, status: number, extra: any = {}) { super(message); this.status = status; this.extra = extra }
  get fields(): Record<string, string> { return this.extra.fields ?? {} }
}

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api${path}`, { method, headers: { 'x-hosi': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch { throw new ApiError('Cannot reach the hospital server. Check the network, then try again.', 0) }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null
  if (r.ok) return data as T
  if (r.status === 401 && !path.startsWith('/auth/login')) window.dispatchEvent(new Event('hosi:signed-out'))
  throw new ApiError(data?.error ?? `The server answered with an error (${r.status}).`, r.status, data ?? {})
}

export const queries = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true, retry: (n, e) => n < 2 && e instanceof ApiError && (e.status === 0 || e.status >= 500) } },
})

export function useGet<T = any>(path: string | null | false | undefined, o: { every?: number; keep?: boolean } = {}) {
  return useQuery<T, ApiError>({ queryKey: [path], queryFn: () => call<T>('GET', path as string), enabled: !!path, refetchInterval: o.every, placeholderData: o.keep === false ? undefined : (keepPreviousData as any) })
}

export type Send = <T = any>(method: string, path: string, body?: unknown, done?: string | ((r: T) => string)) => Promise<T | undefined>
/** Sends a change, shows the outcome, and refreshes everything on screen. Returns undefined when it was refused. */
export function useSend(): [Send, boolean] {
  const client = useQueryClient(), [busy, setBusy] = useState(false), running = useRef(false)
  const send = useCallback(async (method: string, path: string, body?: unknown, done?: any) => {
    if (running.current) return undefined // a double tap never sends twice
    running.current = true; setBusy(true)
    try {
      const r = await call(method, path, body)
      if (done) toast(typeof done === 'function' ? done(r) : done)
      await client.invalidateQueries()
      return r ?? {}
    } catch (e: any) { toast(e.message, 'bad'); return undefined } finally { running.current = false; setBusy(false) }
  }, [client]) as Send
  return [send, busy]
}

export const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}
