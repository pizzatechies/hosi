import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Sheet } from './kit.tsx'

const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null), [w, setW] = useState(600)
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(Math.max(240, e!.contentRect.width))); o.observe(ref.current!); return () => o.disconnect() }, [])
  return [ref, w] as const
}
const ticks = (max: number) => {
  if (max <= 0) return [0, 1]
  const raw = max / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = Math.max([1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!, max < 4 ? 1 : 0)
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step)
}
export interface Series { key: string; label: string; color: string }

/** A chart with its numbers one click away, for anyone who cannot use the picture. */
export function ChartSheet({ title, chart, table }: { title: string; chart: ReactNode; table: { head: string[]; rows: ReactNode[][] } }) {
  const [asTable, set] = useState(false)
  return <Sheet title={title} acts={<button className="btn quiet sm" onClick={() => set(!asTable)}>{asTable ? 'Show chart' : 'Show numbers'}</button>}>
    {asTable ? <div className="tw" style={{ maxHeight: 300, overflowY: 'auto' }}><table><thead><tr>{table.head.map((h, i) => <th key={h} className={i ? 'num' : ''}>{h}</th>)}</tr></thead><tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? 'num' : ''}>{c}</td>)}</tr>)}</tbody></table></div> : chart}
  </Sheet>
}

/** Values over days: columns for one count, lines for comparing two amounts. One axis only. */
export function OverTime({ rows, series, kind, label, show, axis }: { rows: any[]; series: Series[]; kind: 'columns' | 'lines'; label: (r: any) => string; show: (n: number) => string; axis: (n: number) => string }) {
  const [ref, w] = useWidth(), [at, setAt] = useState<number | null>(null), H = 210, L = 46, B = 24, T = 10, R = 8
  const max = Math.max(...rows.flatMap((r) => series.map((s) => Number(r[s.key]))), 0), ys = ticks(max), top = ys.at(-1)!, band = (w - L - R) / Math.max(rows.length, 1)
  const x = (i: number) => L + band * (i + .5), y = (v: number) => T + (H - T - B) * (1 - v / top), every = Math.ceil(rows.length / Math.max(2, Math.floor((w - L) / 64))), bar = Math.min(24, Math.max(2, band - 2))
  const move = (i: number) => setAt(Math.min(rows.length - 1, Math.max(0, i))), r = at == null ? null : rows[at]
  return <div className="chart" ref={ref}>
    {series.length > 1 && <div className="legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>}
    <svg height={H} viewBox={`0 0 ${w} ${H}`} tabIndex={0} role="img" aria-label={`${series.map((s) => s.label).join(' and ')} by day. Use the arrow keys to read each day.`} onKeyDown={(e) => { if (e.key === 'ArrowRight') move((at ?? -1) + 1); if (e.key === 'ArrowLeft') move((at ?? rows.length) - 1) }} onBlur={() => setAt(null)}
      onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); move(Math.floor((e.clientX - b.left - L) / band)) }} onPointerLeave={() => setAt(null)}>
      {ys.map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke="#e6e4ec" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{axis(v)}</text></g>)}
      {rows.map((d, i) => i % every === 0 && <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{label(d)}</text>)}
      {kind === 'columns' && rows.map((d, i) => { const v = Number(d[series[0]!.key]), h = y(0) - y(v), q = Math.min(4, h, bar / 2); return v > 0 && <path key={i} d={`M${x(i) - bar / 2} ${y(0)}v${-(h - q)}q0 ${-q} ${q} ${-q}h${bar - 2 * q}q${q} 0 ${q} ${q}v${h - q}z`} fill={series[0]!.color} opacity={at == null || at === i ? 1 : .55} /> })}
      {kind === 'lines' && <>{at != null && <line x1={x(at)} x2={x(at)} y1={T} y2={y(0)} stroke="#b9b5c6" />}{series.map((s) => <g key={s.key}><path d={rows.map((d, i) => `${i ? 'L' : 'M'}${x(i)} ${y(Number(d[s.key]))}`).join('')} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />{(at != null ? [at] : [rows.length - 1]).map((i) => rows[i] && <circle key={i} cx={x(i)} cy={y(Number(rows[i][s.key]))} r={5} fill={s.color} stroke="#fff" strokeWidth={2} />)}</g>)}</>}
    </svg>
    {r && <div className="tip" style={{ left: Math.min(Math.max(x(at!) - 70, 0), w - 170), top: -6 }}><p>{label(r)}</p>{series.map((s) => <div key={s.key}><i style={{ background: s.color }} /><strong>{show(Number(r[s.key]))}</strong><span className="muted">{s.label}</span></div>)}</div>}
  </div>
}
export function Bars({ rows, show }: { rows: { name: string; n: number; more?: string }[]; show: (n: number) => string }) {
  const max = Math.max(...rows.map((r) => r.n), 1)
  if (!rows.length) return <p className="empty">Nothing recorded in these dates.</p>
  return <ul className="bars">{rows.map((r) => <li key={r.name} title={`${r.name}: ${show(r.n)}${r.more ? `, ${r.more}` : ''}`}><span>{r.name}</span><div><i style={{ width: `calc((100% - 90px) * ${r.n / max})` }} /><b>{show(r.n)}</b></div></li>)}</ul>
}
export const ONE = '#6B47B8', TWO = '#C77700' // checked for colour-blind readers against a white background
