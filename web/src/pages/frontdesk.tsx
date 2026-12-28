import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { call, qs, useGet, useSend } from '../api.ts'
import { addDays, clock, day, dayOf, minutes, today, weekday, when, words } from '../format.ts'
import { useSession } from '../session.tsx'
import { useAsk } from '../ui/dialog.tsx'
import { fld, RefInput } from '../ui/fields.tsx'
import { Empty, Find, Owes, Pager, Person, Powered, Ready, Sheet, Status, Table, Triage } from '../ui/kit.tsx'
import { BookButton, RegisterPatient, useStartVisit } from './patients.tsx'
import { usePage, useParam } from './register.tsx'

export const STATIONS: [string, string][] = [['triage', 'Triage'], ['consultation', 'Doctor'], ['dental', 'Dental'], ['eye', 'Eye clinic'], ['ent', 'ENT clinic'], ['laboratory', 'Laboratory'], ['radiology', 'Imaging'], ['pharmacy', 'Pharmacy'], ['cashier', 'Cashier']]
export const SPECIAL = ['dental', 'eye', 'ent']
/** The stops a patient can be sent to: only departments that are switched on. */
export const useStations = () => { const { on } = useSession(); return STATIONS.filter(([k]) => ['triage', 'consultation', 'cashier'].includes(k) || on(k)) }
export function Queue({ station }: { station: string }) {
  const q = useGet<any[]>(`/queue?station=${station}`, { every: 10_000 }), { can } = useSession(), [send, busy] = useSend(), ask = useAsk(), go = useNavigate()
  const stations = useStations(), special = SPECIAL.includes(station)
  const act = can('frontdesk.edit', 'clinical.edit', 'laboratory.edit', 'pharmacy.edit', 'radiology.edit', 'billing.collect')
  const room = localStorage.getItem('hosi-room') ?? ''
  const see = async (r: any) => { if (r.status === 'waiting' && !await send('POST', `/queue/${r.id}/call`, { room })) return; if (station !== 'triage' && can('clinical.edit')) await call('POST', `/visits/${r.visit_id}/start`, {}).catch(() => {}); go(`/visit/${r.visit_id}${station === 'triage' ? '?tab=vitals' : special ? `?tab=${station}` : ''}`) }
  const forward = (r: any) => ask({ title: `Send ${r.patient_name} to`, button: 'Send', fields: [fld('station', 'Next stop', { type: 'select', required: true, options: stations.filter(([k]) => k !== station) })], to: ['POST', '/queue'], extra: { visit_id: r.visit_id, leave: station }, done: 'Sent on' })
  return <Sheet flush><Ready q={q}>{(rows) => <Table rows={rows} empty="Nobody is waiting here." cols={[
    { h: 'Ticket', w: 80, v: (r: any) => <span className="strong">{r.ticket}</span> }, { h: 'Patient', v: (r) => <Person p={r} hint={r.complaint} /> }, { h: 'Urgency', v: (r) => <Triage n={r.triage_level} /> },
    { h: 'Waiting', v: (r) => (r.status === 'serving' ? <Status s="serving">Called{r.room ? ` to ${r.room}` : ''}</Status> : minutes(r.waited)) }, { h: 'Owes', num: true, v: (r) => <Owes n={r.balance} /> },
    { h: '', v: (r) => act && <div className="row" style={{ justifyContent: 'flex-end' }}>{r.status === 'waiting' ? <button className="btn sm" disabled={busy} onClick={() => send('POST', `/queue/${r.id}/call`, { room }, `Called ${r.ticket}`)}>Call</button> : <button className="btn sm" disabled={busy} onClick={() => send('POST', `/queue/${r.id}/back`, {}, 'Back in the queue')}>Put back</button>}
      {['triage', 'consultation', ...SPECIAL].includes(station) && can('clinical.view') && (!special || can(`${station}.view`)) && <button className="btn sm main-act" disabled={busy} onClick={() => see(r)}>{station === 'triage' ? 'Triage' : 'See patient'}</button>}{can('frontdesk.edit', 'clinical.edit') && <button className="btn sm" onClick={() => forward(r)}>Send on</button>}<button className="btn sm quiet" disabled={busy} onClick={() => ask({ title: `${r.patient_name} left without being seen?`, button: 'Take out of the queue', to: ['POST', `/queue/${r.id}/left`], done: 'Taken out of the queue' })}>Left</button></div> },
  ]} />}</Ready></Sheet>
}
export function RoomBox() { const [v, set] = useState(localStorage.getItem('hosi-room') ?? ''); return <input style={{ width: 150 }} placeholder="Your room" aria-label="Your room, shown on the waiting-room screen" value={v} onChange={(e) => { set(e.target.value); localStorage.setItem('hosi-room', e.target.value) }} /> }

export function Queues() {
  const [st, setSt] = useParam('station', 'triage'), counts = useGet<any[]>('/queue/counts', { every: 10_000 }), { can } = useSession(), stations = useStations()
  return <><div className="tools"><div className="seg" role="group" aria-label="Station">{stations.map(([k, l]) => { const c = counts.data?.find((x) => x.station === k); return <button key={k} aria-pressed={st === k} onClick={() => setSt(k)}>{l}{c?.waiting ? ` (${c.waiting})` : ''}</button> })}</div><RoomBox /><div className="end">{can('frontdesk.view') && <a className="btn sm" href="/display" target="_blank" rel="noopener">Waiting-room screen</a>}</div></div><Queue station={st} /></>
}

export function Appointments() {
  const [from, setFrom] = useParam('from', today()), [who, setWho] = useParam('doctor'), to = addDays(from, 6), q = useGet<any[]>(`/appointments${qs({ from, to, provider_id: who })}`), { can } = useSession(), [send] = useSend(), ask = useAsk(), start = useStartVisit()
  const arrive = async (a: any) => { const p = await call('GET', `/patients/${a.patient_id}`).catch(() => null); if (p) start(p, { appointment: a }) }
  return <><div className="tools"><button className="btn sm" onClick={() => setFrom(addDays(from, -7))}>Week before</button><input type="date" aria-label="From" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /><button className="btn sm" onClick={() => setFrom(addDays(from, 7))}>Week after</button><div style={{ width: 220 }}><RefInput name="providers" placeholder="All doctors" aria-label="Doctor" value={Number(who) || null} onPick={(c) => setWho(c ? String(c.id) : '')} /></div><div className="end">{can('frontdesk.edit') && <BookButton label="Book an appointment" />}</div></div>
    <Ready q={q}>{(rows) => <>{Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => { const list = rows.filter((r) => dayOf(r.starts_at) === d); return list.length > 0 && <Sheet key={d} title={d === today() ? `Today, ${day(d)}` : `${weekday(d).split(' ')[0]}, ${day(d)}`} flush><Table rows={list} cols={[{ h: 'Time', w: 90, v: (a: any) => <span className="strong">{clock(a.starts_at)}</span> }, { h: 'Patient', v: (a) => <Link to={`/patient/${a.patient_id}`} style={{ color: 'inherit', textDecoration: 'none' }}><Person p={a} hint={a.reason} /></Link> }, { h: 'Doctor', v: (a) => a.provider ?? a.department }, { h: 'Status', v: (a) => <Status s={a.status} /> },
      { h: '', v: (a) => can('frontdesk.edit') && a.status === 'booked' && <div className="row" style={{ justifyContent: 'flex-end' }}>{d === today() && <button className="btn sm main-act" onClick={() => arrive(a)}>Arrived</button>}<button className="btn sm" onClick={() => ask({ title: 'Move appointment', values: a, labels: a.provider ? { ...a, provider_id__label: a.provider } : a, to: ['PATCH', `/appointments/${a.id}`], done: 'Appointment moved', fields: [fld('starts_at', 'Date and time', { type: 'datetime', required: true }), fld('minutes', 'Minutes', { type: 'number', required: true }), fld('provider_id', 'Doctor', { type: 'ref', ref: 'providers' }), fld('department_id', 'Department', { type: 'ref', ref: 'departments' }), fld('reason', 'Reason', { wide: true })] })}>Move</button>{d <= today() && <button className="btn sm quiet" onClick={() => send('POST', `/appointments/${a.id}/missed`, {}, 'Marked as missed')}>Missed</button>}<button className="btn sm quiet danger" onClick={() => ask({ title: `Cancel the appointment for ${a.patient_name}?`, button: 'Cancel appointment', danger: true, to: ['POST', `/appointments/${a.id}/cancel`], done: 'Appointment cancelled' })}>Cancel</button></div> }]} /></Sheet> })}{!rows.length && <Sheet><Empty>No appointments from {day(from)} to {day(to)}.</Empty></Sheet>}</>}</Ready></>
}

export function Visits({ type, mine }: { type?: string; mine?: boolean }) {
  const [on, setOn] = useParam('on', today()), [q, setQ] = useParam('q'), [status, setStatus] = useParam('status'), [page, setPage] = usePage(), { me } = useSession(), list = useGet(`/visits${qs(mine ? { status: 'open', size: 200 } : { on: q ? '' : on, q, status, type, page })}`)
  return <>{!mine && <div className="tools"><Find value={q} set={setQ} placeholder="Patient or visit number" /><input type="date" aria-label="Day" value={on} disabled={!!q} onChange={(e) => setOn(e.target.value)} /><select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Open and closed</option><option value="open">Open</option><option value="closed">Closed</option></select></div>}
    <Sheet flush><Ready q={list}>{(d) => { const rows = mine ? d.rows.filter((v: any) => v.provider_id === me.user.id && v.type !== 'inpatient') : d.rows; return <><Table rows={rows} stale={list.isPlaceholderData} to={(v: any) => `/visit/${v.id}`} empty={mine ? 'You have no open patients. Pick the next one from the queue.' : 'No visits on this day.'} cols={[{ h: 'Patient', v: (v: any) => <Person p={v} hint={v.complaint} /> }, { h: 'Visit', v: (v) => v.visit_no }, { h: 'Type', v: (v) => words(v.type) }, { h: 'Arrived', v: (v) => when(v.arrived_at) }, { h: 'Doctor', v: (v) => v.provider }, { h: 'Pays', v: (v) => v.payer_name ?? 'Patient' }, { h: 'Status', v: (v) => <Status s={v.status} /> }]} />{!mine && <Pager total={d.total} page={page} set={setPage} />}</> }}</Ready></Sheet></>
}

export function Emergency() {
  const q = useGet('/visits?type=emergency&status=open&size=200', { every: 15_000 }), { can } = useSession(), [adding, setAdding] = useState(false), [pick, setPick] = useState(false), start = useStartVisit()
  return <><div className="tools"><div className="end">{can('emergency.edit') && <>{pick ? <div style={{ width: 280 }}><RefInput name="patients" clearAfter aria-label="Registered patient" placeholder="Name, number or phone" onPick={async (c) => { if (c) { setPick(false); start(await call('GET', `/patients/${c.id}`), { type: 'emergency' }) } }} /></div> : <button className="btn" onClick={() => setPick(true)}>Registered patient</button>}{can('patients.edit') && <button className="btn main-act" onClick={() => setAdding(true)}><Plus size={17} />New arrival</button>}</>}</div></div>
    <Sheet flush><Ready q={q}>{(d) => <Table rows={[...d.rows].sort((a: any, b: any) => (a.triage_level ?? 0) - (b.triage_level ?? 0))} to={(v: any) => `/visit/${v.id}`} empty="No emergency patients right now." cols={[{ h: 'Patient', v: (v: any) => <Person p={v} hint={v.complaint} /> }, { h: 'Urgency', v: (v) => <Triage n={v.triage_level} /> }, { h: 'Came by', v: (v) => v.arrival_mode }, { h: 'Arrived', v: (v) => when(v.arrived_at) }, { h: 'Doctor', v: (v) => v.provider }]} />}</Ready></Sheet>
    {adding && <RegisterPatient close={() => setAdding(false)} start={{ first_name: 'Unknown', last_name: `Patient ${clock(new Date())}` }} then={(p) => { setAdding(false); start({ ...p, name: [p.first_name, p.last_name].join(' ') }, { type: 'emergency' }) }} />}</>
}

/** For a television in the waiting room. Ticket numbers only, never names. */
export function Board() {
  const q = useGet('/queue/board', { every: 5_000 }), { me } = useSession(), COLOR: Record<string, string> = { triage: 'clinical', consultation: 'clinical', dental: 'clinical', eye: 'clinical', ent: 'clinical', laboratory: 'diag', radiology: 'diag', pharmacy: 'pharm', cashier: 'money' }, name = (s: string) => STATIONS.find(([k]) => k === s)?.[1] ?? s
  return <div className="board"><h1>{me.hospital.name}</h1><Ready q={q}>{(d) => <><div className="now" aria-live="polite">{d.calling.map((c: any) => <div className="call" key={c.ticket + c.station} style={{ '--line': `var(--${COLOR[c.station]})` } as any}><b>{c.ticket}</b><span>{c.room || name(c.station)}</span></div>)}{!d.calling.length && <p style={{ fontSize: '1.5rem' }}>Please wait. Your ticket number will show here.</p>}</div>
    <div className="next">{d.waiting.map((w: any) => <p key={w.station}><strong>{name(w.station)}</strong>, waiting: {w.tickets.slice(0, 8).join(', ')}{w.tickets.length > 8 ? ` and ${w.tickets.length - 8} more` : ''}</p>)}</div></>}</Ready><footer><span>{day(today())}</span><Powered /></footer></div>
}
