import type { Tx } from '../../db/index.ts'
import type { Ctx } from '../../core/context.ts'
import { Refusal } from '../../core/errors.ts'
import { requirePaid, voidChargeFor } from '../../modules/billing.ts'
import { sellItem, takeBack } from '../../modules/stock.ts'
import { createRow } from '../engine.ts'
import { f, LIST, patientField, REQ, REQL, service, staff, status, type Field, type Register } from '../types.ts'

// Dental, eye, and ear, nose and throat care.
const by = (label: string) => staff('staff_id', label, { default: 'me', list: true })
const notes = f('notes', 'Notes', 'textarea'), nextVisit = f('next_visit', 'Next visit', 'date', LIST)
/** Why something was stopped, cancelled or sent back. Kept apart from the notes, so those are never overwritten. */
const reason = f('reason', 'Reason', 'text', { auto: true })
const fits = (name: string, message: string) => new Refusal(message, 400, { fields: { [name]: message } })
/** The same question for the right and the left side. */
const both = (name: string, label: string, type: Field['type'], more: Partial<Field> = {}): Field[] => [f(`right_${name}`, `Right: ${label}`, type, more), f(`left_${name}`, `Left: ${label}`, type, more)]

/* Dental */
const TOOTH = /^([1-4][1-8]|[5-8][1-5])$/
const tooth = f('tooth', 'Tooth (FDI number)', 'text', { list: true, help: '11 to 48, or 51 to 85 for milk teeth' })
const checkTooth = (d: any) => { if (d.tooth && !TOOTH.test(d.tooth)) throw fits('tooth', 'Use an FDI tooth number, like 36.') }
const FINDINGS = ['caries', 'fracture', 'pulpitis', 'abscess', 'gum_disease', 'missing', 'impacted', 'calculus', 'crooked', 'check_up', 'other']
export const TOOTH_STATES = ['sound', 'decayed', 'filled', 'root_treated', 'crown', 'bridge', 'implant', 'broken', 'missing', 'watch']
const FOUND: Record<string, string> = { caries: 'decayed', fracture: 'broken', missing: 'missing', impacted: 'watch' }
const toothState = f('tooth_state', 'Tooth is now', 'select', { options: TOOTH_STATES, help: 'Shows on the tooth chart' })
const dentalRecords: Register = {
  key: 'dental_records', module: 'dental', label: 'Dental treatment', one: 'Dental treatment', table: 'dental_records', title: `coalesce('Tooth ' || r.tooth || ': ', '') || replace(r.finding, '_', ' ')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.finding', 'r.tooth'],
  fields: [patientField, tooth, f('surfaces', 'Surfaces', 'text', { help: 'M, O, D, B, L' }), f('finding', 'Finding', 'select', { options: FINDINGS, required: true, list: true, filter: true }), service('dental', { label: 'Treatment', list: true }), toothState, f('anaesthetic', 'Anaesthetic'), f('gum_depth', 'Deepest gum pocket (mm)', 'number', { min: 0, max: 20 }), notes, nextVisit, by('Dentist')],
  check: async (_t, d) => { checkTooth(d); if (d.tooth_state && !d.tooth) throw fits('tooth', 'Say which tooth.'); if (d.tooth) d.tooth_state ??= FOUND[d.finding] ?? null },
}
const dental: Register[] = [
  dentalRecords,
  { key: 'dental_plans', module: 'dental', label: 'Treatment plans', one: 'Planned treatment', table: 'dental_plans', title: `(select s.name from services s where s.id = r.service_id) || coalesce(', tooth ' || r.tooth, '')`, branch: true, visit: 'if open', chart: true, sort: 'r.patient_id desc, r.step, r.id', search: ['r.tooth', 'r.notes'],
    empty: 'No treatment is planned. Plan it from the patient\'s tooth chart.',
    fields: [patientField, f('step', 'Visit number', 'number', { required: true, default: 1, min: 1, max: 30, list: true, help: 'What to do first, second and so on' }), tooth, f('finding', 'Because of', 'select', { options: FINDINGS, required: true, list: true }), service('dental', { label: 'Treatment', required: true, list: true, help: 'Charged when it is done, not now' }), f('price', 'Price given', 'money', { auto: true, list: true }), notes, status(['planned', 'done', 'declined'])],
    check: async (t, d, _c, before) => { checkTooth(d); if (d.service_id !== before?.service_id) d.price = (await t.one('select price from services where id = $1', [d.service_id])).price },
    actions: [
      { key: 'do', label: 'Done today', when: { status: ['planned'] }, set: { status: 'done' }, ask: [toothState, f('anaesthetic', 'Anaesthetic'), nextVisit],
        run: async (t, r, x, ctx) => { await createRow(t, ctx, dentalRecords, { patient_id: r.patient_id, tooth: r.tooth, finding: r.finding, service_id: r.service_id, notes: r.notes, tooth_state: r.tooth ? x.tooth_state : null, anaesthetic: x.anaesthetic, next_visit: x.next_visit }); return { message: 'Recorded and added to the bill' } } },
      { key: 'decline', label: 'Patient said no', tone: 'danger', when: { status: ['planned'] }, set: { status: 'declined' } }, { key: 'again', label: 'Plan it again', when: { status: ['declined'] }, set: { status: 'planned' } }] },
  { key: 'braces', module: 'dental', label: 'Braces', one: 'Braces treatment', table: 'braces', title: `replace(r.appliance, '_', ' ')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.problem', 'r.appliance'], dateField: 'next_adjustment',
    fields: [patientField, f('problem', 'Problem', 'select', { options: ['crowding', 'spacing', 'class_1_bite', 'class_2_bite', 'class_3_bite', 'open_bite', 'cross_bite', 'other'], required: true, list: true }), f('appliance', 'Appliance', 'select', { options: ['metal_braces', 'ceramic_braces', 'clear_aligners', 'removable_plate', 'expander', 'retainer'], required: true, list: true, filter: true }), f('arches', 'Fitted to', 'select', { options: ['upper', 'lower', 'both'], default: 'both', required: true }), service('dental', { label: 'Charge for' }), f('started_on', 'Started', 'date', { required: true, default: 'today', list: true }), f('months', 'Expected months', 'number', { min: 1, max: 60 }), f('next_adjustment', 'Next adjustment', 'date', LIST), notes, reason, status(['in_treatment', 'retainer', 'finished', 'stopped']), by('Dentist')],
    actions: [{ key: 'adjust', label: 'Adjusted today', when: { status: ['in_treatment', 'retainer'] }, ask: ['next_adjustment'], need: ['next_adjustment'] }, { key: 'retain', label: 'Move to retainer', when: { status: ['in_treatment'] }, set: { status: 'retainer' } }, { key: 'finish', label: 'Finish', when: { status: ['retainer', 'in_treatment'] }, set: { status: 'finished' } }, { key: 'stop', label: 'Stop early', tone: 'danger', when: { status: ['in_treatment'] }, set: { status: 'stopped' }, ask: ['reason'], need: ['reason'] }] },
  { key: 'dental_lab_orders', module: 'dental', label: 'Crowns and dentures', one: 'Dental workshop order', table: 'dental_lab_orders', title: `replace(r.work, '_', ' ')`, branch: true, chart: true, search: ['r.lab', 'r.teeth'], dateField: 'due_on',
    empty: 'Crowns, bridges and dentures sent to a workshop show here until they are fitted.',
    fields: [patientField, f('work', 'Work', 'select', { options: ['crown', 'bridge', 'full_denture', 'partial_denture', 'veneer', 'night_guard', 'retainer', 'brace', 'other'], required: true, list: true, filter: true }), f('teeth', 'Teeth', 'text', LIST), f('shade', 'Shade', 'text', { help: 'Such as A2' }), f('lab', 'Workshop', 'text', REQL), f('sent_on', 'Sent', 'date', { required: true, default: 'today' }), f('due_on', 'Due back', 'date', REQL), f('cost', 'Workshop\'s price', 'money'), notes, reason, status(['sent', 'back', 'fitted', 'sent_again', 'cancelled'])],
    actions: [{ key: 'back', label: 'It is back', when: { status: ['sent', 'sent_again'] }, set: { status: 'back' } }, { key: 'fit', label: 'Fitted', when: { status: ['back'] }, set: { status: 'fitted' } }, { key: 'redo', label: 'Send it again', when: { status: ['back'] }, set: { status: 'sent_again' }, ask: ['due_on', 'reason'], need: ['due_on', 'reason'] }, { key: 'cancel', label: 'Cancel', tone: 'danger', when: { status: ['sent', 'sent_again'] }, set: { status: 'cancelled' } }] },
]

/* Eyes */
const SIGHT = ['6/4', '6/5', '6/6', '6/7.5', '6/9', '6/12', '6/18', '6/24', '6/36', '6/60', '3/60', '1/60', 'counts_fingers', 'sees_hand_move', 'sees_light', 'no_light']
const quarter = (n: number) => Math.abs(n * 4 - Math.round(n * 4)) < 1e-9
const eye = f('eye', 'Eye', 'select', { options: ['right', 'left', 'both'], required: true, list: true })
const lens = (side: 'right' | 'left', label: string) => [f(`${side}_sph`, `${label}: sphere`, 'number', { min: -30, max: 30, list: true }), f(`${side}_cyl`, `${label}: cylinder`, 'number', { min: -12, max: 12 }), f(`${side}_axis`, `${label}: axis`, 'number', { min: 0, max: 180 }), f(`${side}_add`, `${label}: reading addition`, 'number', { min: 0, max: 4.5 })]
const eyes: Register[] = [
  { key: 'eye_exams', module: 'eye', label: 'Eye examinations', one: 'Eye examination', table: 'eye_exams', title: `replace(r.finding, '_', ' ') || coalesce(', right ' || replace(r.right_sight, '_', ' '), '') || coalesce(', left ' || replace(r.left_sight, '_', ' '), '')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.reason', 'r.finding', 'r.plan'],
    fields: [patientField, f('reason', 'Problem', 'text', { ...REQ, wide: true }), ...both('sight', 'sight without glasses', 'select', { options: SIGHT, list: true }), ...both('best', 'best sight, with glasses or pinhole', 'select', { options: SIGHT }), ...both('pressure', 'eye pressure (mmHg)', 'number', { min: 0, max: 80 }), ...both('front', 'front of the eye', 'textarea', { help: 'Lids, conjunctiva, cornea, pupil, lens' }), ...both('back', 'back of the eye', 'textarea', { help: 'Disc, cup-to-disc ratio, macula, vessels' }),
      f('colour', 'Colour vision', 'select', { options: ['normal', 'red_green_weak', 'other_weakness'] }), f('finding', 'Main finding', 'select', { options: ['normal', 'needs_glasses', 'cataract', 'glaucoma', 'possible_glaucoma', 'infection', 'allergy', 'diabetic_eye_disease', 'cornea', 'squint', 'injury', 'retina', 'other'], required: true, list: true, filter: true }), f('warning', 'Warning', 'text', { auto: true, list: true }), f('plan', 'Plan', 'textarea'), service('eye'), nextVisit, by('Examiner')],
    check: async (_t, d) => {
      const high = (['right', 'left'] as const).filter((s) => Number(d[`${s}_pressure`]) > 21), lost = (['right', 'left'] as const).filter((s) => SIGHT.indexOf(d[`${s}_best`] ?? d[`${s}_sight`]) > SIGHT.indexOf('3/60'))
      const say = (l: string[]) => (l.length === 2 ? 'both eyes' : `${l[0]} eye`)
      d.warning = [high.length && `High pressure, ${say(high)}`, lost.length && `Very poor sight, ${say(lost)}`].filter(Boolean).join('. ') || null
    } },
  { key: 'glasses_rx', module: 'eye', label: 'Glasses prescriptions', one: 'Glasses prescription', table: 'glasses_rx', title: `'Glasses, ' || replace(r.used_for, '_', ' ')`, branch: true, visit: 'if open', chart: true, search: ['r.notes'],
    fields: [patientField, ...lens('right', 'Right'), ...lens('left', 'Left'), f('pd', 'Distance between pupils (mm)', 'number', { min: 40, max: 80 }), f('used_for', 'Glasses for', 'select', { options: ['distance', 'reading', 'distance_and_reading', 'computer', 'all_day'], default: 'distance', required: true, list: true }), notes, by('Prescribed by')],
    check: async (_t, d) => {
      if (!['right_sph', 'right_cyl', 'left_sph', 'left_cyl'].some((k) => d[k] != null)) throw fits('right_sph', 'Fill in at least one eye.')
      for (const s of ['right', 'left']) {
        for (const k of ['sph', 'cyl', 'add']) if (d[`${s}_${k}`] != null && !quarter(Number(d[`${s}_${k}`]))) throw fits(`${s}_${k}`, 'Use steps of 0.25.')
        if (Number(d[`${s}_cyl`]) && d[`${s}_axis`] == null) throw fits(`${s}_axis`, 'A cylinder needs an axis.')
        if (!Number(d[`${s}_cyl`]) && d[`${s}_axis`] != null) throw fits(`${s}_cyl`, 'An axis needs a cylinder.')
      }
    } },
  { key: 'optical_orders', module: 'eye', label: 'Glasses orders', one: 'Glasses order', table: 'optical_orders', title: `replace(r.what, '_', ' ')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.coating', 'r.workshop'], dateField: 'due_on',
    empty: 'Glasses being made show here until the patient collects them.',
    fields: [patientField, f('what', 'What', 'select', { options: ['full_glasses', 'lenses_only', 'frame_only', 'contact_lenses', 'ready_readers'], default: 'full_glasses', required: true, list: true, filter: true }), f('frame_id', 'Frame or item from stock', 'ref', { ref: 'items', refFilter: { kind: 'optical' }, help: 'Taken out of stock and added to the bill', fixed: true }), service('optical', { label: 'Lenses', help: 'Added to the patient\'s bill', fixed: true }), f('coating', 'Tint or coating'), f('workshop', 'Made by'), f('due_on', 'Ready by', 'date', REQL), notes, f('rx_id', 'Made to', 'ref', { ref: 'glasses_rx', auto: true }), reason, status(['ordered', 'ready', 'handed_over', 'cancelled'])],
    check: async (t, d, _c, before) => {
      if (before) return
      if (!d.frame_id && !d.service_id) throw fits('service_id', 'Choose lenses, a frame, or both.')
      const rx = await t.maybe('select id from glasses_rx where patient_id = $1 and archived_at is null order by id desc limit 1', [d.patient_id])
      if (!rx && !['frame_only', 'ready_readers'].includes(d.what)) throw new Refusal('Write the glasses prescription first. The lenses are made to it.', 409)
      d.rx_id = rx?.id ?? null
    },
    after: async (t, r, ctx, before) => { if (!before && r.frame_id) await sellItem(t, ctx, { visitId: r.visit_id, itemId: r.frame_id, category: 'optical', source: ['optical_frame', r.id] }) },
    actions: [{ key: 'ready', label: 'Ready to collect', when: { status: ['ordered'] }, set: { status: 'ready' } }, { key: 'collect', label: 'Hand over to patient', when: { status: ['ready'] }, set: { status: 'handed_over' }, run: async (t, r) => { await requirePaid(t, r.visit_id) } },
      { key: 'cancel', label: 'Cancel order', tone: 'danger', when: { status: ['ordered', 'ready'] }, set: { status: 'cancelled' }, ask: ['reason'], need: ['reason'], run: async (t, r, x, ctx) => { await undoSale(t, ctx, r, ['optical_orders', 'optical_frame'], x.reason); return { message: 'Cancelled. The frame is back in stock and the charges are off the bill.' } } }] },
  { key: 'eye_treatments', module: 'eye', label: 'Eye treatments', one: 'Eye treatment', table: 'eye_treatments', title: `(select s.name from services s where s.id = r.service_id) || ', ' || r.eye`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.findings'],
    empty: 'Lasers, injections and small procedures. Cataract and other operations are booked in Theatre.',
    fields: [patientField, eye, service('eye', { label: 'Treatment', required: true, list: true }), f('consent', 'Patient agreed and the eye was marked', 'bool'), f('anaesthetic', 'Anaesthetic', 'select', { options: ['none', 'drops', 'local'] }), f('findings', 'What was done', 'textarea', REQ), f('complications', 'Complications', 'textarea'), nextVisit, by('Done by')],
    check: async (_t, d) => { if (!d.consent) throw fits('consent', 'Confirm consent and the marked eye first.') } },
]
async function undoSale(t: Tx, ctx: Ctx, r: any, sources: string[], reason: string) { for (const s of sources) await voidChargeFor(t, ctx, [s, r.id], reason); await takeBack(t, ctx, sources[1]!, r.id, reason) }

/* Ear, nose and throat */
const TONES = [250, 500, 1000, 2000, 4000, 8000]
/** Hearing grades of the World Health Organization (2021), from the average at 500, 1000, 2000 and 4000 Hz in the better ear. */
export function hearingGrade(right: number | null, left: number | null) {
  if (right == null && left == null) return null
  const better = Math.min(right ?? 999, left ?? 999), worse = right != null && left != null ? Math.max(right, left) : null
  if (better < 20) return worse != null && worse >= 35 ? 'Loss in one ear' : 'Normal'
  return [[35, 'Mild loss'], [50, 'Moderate loss'], [65, 'Moderately severe loss'], [80, 'Severe loss'], [95, 'Profound loss']].find(([n]) => better < (n as number))?.[1] as string ?? 'Complete loss'
}
const fork = { options: ['positive', 'negative', 'not_done'] }
const ent: Register[] = [
  { key: 'ent_exams', module: 'ent', label: 'ENT examinations', one: 'ENT examination', table: 'ent_exams', title: `replace(r.finding, '_', ' ')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.reason', 'r.finding', 'r.plan'],
    fields: [patientField, f('reason', 'Problem', 'text', { ...REQL, wide: true }), ...both('ear', 'ear', 'textarea', { help: 'Outer ear, canal, drum' }), f('nose', 'Nose', 'textarea', { help: 'Septum, turbinates, polyps, discharge' }), f('throat', 'Mouth and throat', 'textarea', { help: 'Tonsils, palate, back of the throat' }), f('neck', 'Voice box and neck', 'textarea', { help: 'Voice, vocal cords, lumps' }), ...both('rinne', 'Rinne test', 'select', fork), f('weber', 'Weber test', 'select', { options: ['middle', 'to_the_right', 'to_the_left', 'not_done'] }), f('balance', 'Balance', 'select', { options: ['normal', 'unsteady', 'eye_jerks', 'not_done'] }),
      f('finding', 'Main finding', 'select', { options: ['normal', 'ear_wax', 'outer_ear_infection', 'middle_ear_infection', 'burst_ear_drum', 'hearing_loss', 'vertigo', 'nose_allergy', 'sinusitis', 'nosebleed', 'bent_septum', 'nasal_polyps', 'tonsillitis', 'large_adenoids', 'voice_problem', 'foreign_body', 'lump_or_growth', 'other'], required: true, list: true, filter: true }), f('plan', 'Plan', 'textarea'), service('ent'), nextVisit, by('Examiner')] },
  { key: 'hearing_tests', module: 'ent', label: 'Hearing tests', one: 'Hearing test', table: 'hearing_tests', title: `coalesce(r.hearing, replace(r.kind, '_', ' '))`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.hearing', 'r.notes'],
    fields: [patientField, f('kind', 'Test', 'select', { options: ['tone_test', 'newborn_screening', 'middle_ear_pressure', 'speech_test'], default: 'tone_test', required: true, list: true, filter: true, wide: true }), ...TONES.flatMap((h) => both(String(h), `${h} Hz (dB)`, 'number', { min: -10, max: 120, when: { kind: ['tone_test'] } })),
      ...both('screen', 'newborn screening', 'select', { options: ['pass', 'refer'], when: { kind: ['newborn_screening'] } }), ...both('drum', 'middle ear curve', 'select', { options: ['Type A', 'Type As', 'Type Ad', 'Type B', 'Type C'], when: { kind: ['tone_test', 'middle_ear_pressure'] } }), ...both('speech', 'words repeated correctly (%)', 'number', { min: 0, max: 100, when: { kind: ['tone_test', 'speech_test'] } }), f('right_average', 'Right average (dB)', 'number', { auto: true, list: true }), f('left_average', 'Left average (dB)', 'number', { auto: true, list: true }), f('hearing', 'Result', 'text', { auto: true, list: true }), notes, service('ent'), nextVisit, by('Tester')],
    check: async (_t, d) => {
      const average = (s: string) => { const v = [500, 1000, 2000, 4000].map((h) => d[`${s}_${h}`]); return v.every((x) => x != null) ? Math.round((v.reduce((n, x) => n + Number(x), 0) / 4) * 10) / 10 : null }
      const right = average('right'), left = average('left'), need: Record<string, string> = { tone_test: '500', newborn_screening: 'screen', middle_ear_pressure: 'drum', speech_test: 'speech' }, k = need[d.kind]!
      if (d.kind === 'tone_test' && right == null && left == null) throw fits('right_500', 'Fill in 500, 1000, 2000 and 4000 Hz for at least one ear.')
      if (d[`right_${k}`] == null && d[`left_${k}`] == null) throw fits(`right_${k}`, 'Fill in at least one ear.')
      d.right_average = right; d.left_average = left
      d.hearing = d.kind === 'newborn_screening' ? ([d.right_screen, d.left_screen].includes('refer') ? 'Refer for a full test' : 'Passed') : hearingGrade(right, left)
    } },
  { key: 'hearing_aids', module: 'ent', label: 'Hearing aids', one: 'Hearing aid', table: 'hearing_aids', title: `coalesce((select concat_ws(' ', i.name, i.strength) from items i where i.id = r.item_id), r.model, 'Hearing aid') || ', ' || r.ear`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.model', 'r.serial_no'],
    fields: [patientField, f('ear', 'Ear', 'select', { options: ['right', 'left', 'both'], required: true, list: true }), f('item_id', 'Hearing aid from stock', 'ref', { ref: 'items', refFilter: { kind: 'hearing' }, help: 'Taken out of stock and added to the bill. Leave empty if it was bought elsewhere', fixed: true }), f('model', 'Model, if not from stock'), f('serial_no', 'Serial number', 'text', REQL), service('ent', { label: 'Fitting charge', fixed: true }), f('fitted_on', 'Fitted', 'date', { required: true, default: 'today', list: true }), f('warranty_until', 'Warranty ends', 'date', LIST), notes, reason, status(['fitted', 'in_repair', 'returned']), by('Fitted by')],
    check: async (_t, d) => { if (!d.item_id && !d.model) throw fits('model', 'Choose one from stock or write the model.') },
    after: async (t, r, ctx, before) => { if (!before && r.item_id) await sellItem(t, ctx, { visitId: r.visit_id, itemId: r.item_id, quantity: r.ear === 'both' ? 2 : 1, category: 'ent', source: ['hearing_aid', r.id] }) },
    actions: [{ key: 'repair', label: 'Send for repair', when: { status: ['fitted'] }, set: { status: 'in_repair' }, ask: ['reason'], need: ['reason'] }, { key: 'repaired', label: 'Back from repair', when: { status: ['in_repair'] }, set: { status: 'fitted' } },
      { key: 'return', label: 'Patient returned it', tone: 'danger', when: { status: ['fitted'] }, set: { status: 'returned' }, ask: ['reason'], need: ['reason'], run: async (t, r, x, ctx) => { await undoSale(t, ctx, r, ['hearing_aids', 'hearing_aid'], x.reason); return { message: 'Returned. The charges are off the bill.' } } }] },
  { key: 'ent_treatments', module: 'ent', label: 'ENT treatments', one: 'ENT treatment', table: 'ent_treatments', title: `(select s.name from services s where s.id = r.service_id) || ', ' || replace(r.site, '_', ' ')`, branch: true, visit: 'needed', chart: true, charge: 'add', search: ['r.findings'],
    empty: 'Ear cleaning, scopes and small procedures. Tonsil, sinus and ear operations are booked in Theatre.',
    fields: [patientField, f('site', 'Where', 'select', { options: ['right_ear', 'left_ear', 'both_ears', 'nose', 'throat', 'neck'], required: true, list: true }), service('ent', { label: 'Treatment', required: true, list: true }), f('anaesthetic', 'Anaesthetic', 'select', { options: ['none', 'spray', 'local'] }), f('findings', 'What was done', 'textarea', REQ), f('complications', 'Complications', 'textarea'), nextVisit, by('Done by')] },
]
export const special: Register[] = [...dental, ...eyes, ...ent]
