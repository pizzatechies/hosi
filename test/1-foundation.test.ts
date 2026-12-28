import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../server/app.ts'
import { lockData } from '../server/config.ts'
import { ok, patient, PASSWORD, refused, world, type World } from './helpers.ts'

let w: World
before(async () => { w = await world() })
after(() => w.close())

test('only the computer it is installed on may be set up without the code', async () => {
  const from = async (remoteAddress: string, headers: Record<string, string>, app = w.app) => {
    const see = (await app.inject({ url: '/api/public', remoteAddress, headers })).json()
    const r = await app.inject({ method: 'POST', url: '/api/setup', remoteAddress, headers: { 'x-hosi': '1', ...headers }, payload: { size: 'clinic' } }) // incomplete on purpose, so nobody is created
    return [see.needs_code, r.statusCode]
  }
  const free = [false, 400], asked = [true, 403]
  assert.deepEqual(await from('127.0.0.1', { host: 'localhost:3000' }), free); assert.deepEqual(await from('::1', { host: '[::1]:3000' }), free)
  assert.deepEqual(await from('192.168.1.50', { host: '192.168.1.10:3000' }), asked, 'another device')
  assert.deepEqual(await from('192.168.1.50', { host: 'localhost:3000' }), asked, 'another device claiming to be this one')
  assert.deepEqual(await from('127.0.0.1', { host: 'localhost:3000', 'x-forwarded-for': '192.168.1.50' }), asked, 'through a proxy on this computer')
  assert.deepEqual(await from('127.0.0.1', { host: 'evil.example:3000' }), asked, 'a web page pretending to be this computer')
  const docker = await buildApp(w.db, { setupCode: 'TESTCODE', localSetup: false }); assert.deepEqual(await from('127.0.0.1', { host: 'localhost:3000' }, docker), asked); await docker.close()
})
test('first-run setup from another device needs the code, creates one administrator, then refuses', async () => {
  const far = { host: '192.168.1.10:3000' }, anon = (m: string, u: string, b?: unknown) => w.call('')(m, u, b, far), body = { code: 'WRONG', hospital: 'Baraka Hospital', branch: 'Nakuru', size: 'clinic', full_name: 'Asha Mwangi', username: 'asha', password: 'a long passphrase' }
  assert.equal(ok(await anon('GET', '/public')).needs_setup, true)
  refused(await anon('POST', '/setup', body), 403, /setup code/)
  refused(await anon('POST', '/setup', { ...body, code: 'testcode', password: 'short' }), 400)
  ok(await anon('POST', '/setup', { ...body, code: 'testcode' }))
  refused(await anon('POST', '/setup', { ...body, code: 'testcode', username: 'other' }), 409)
  const pub = ok(await anon('GET', '/public'))
  assert.equal(pub.name, 'Baraka Hospital'); assert.equal(pub.needs_setup, false); assert.equal(pub.demo_users, undefined)
  const s = await w.login('ASHA', 'a long passphrase'); assert.equal(s.status, 200)
  const me = ok(await w.call(s.cookie)('GET', '/auth/me'))
  assert.equal(me.modules.find((m: any) => m.key === 'theatre').on, false, 'a clinic starts without theatre')
  assert.equal(me.modules.find((m: any) => m.key === 'laboratory').on, true)
  await w.db.query('update modules set enabled = true')
})

test('five wrong passwords lock the account, even for the right password', async () => {
  const u = await w.user('Nurse')
  for (let i = 0; i < 5; i++) assert.equal((await w.login(u.username, 'nope nope nope')).status, 401)
  assert.equal((await w.login(u.username)).status, 423)
  await w.db.query(`update users set locked_until = now() - interval '1 second' where id = $1`, [u.id])
  assert.equal((await w.login(u.username)).status, 200)
  assert.equal((await w.login('nobody', 'nope nope nope')).body.error, (await w.login(u.username, 'nope nope nope')).body.error, 'unknown names and wrong passwords look the same')
})

test('roles limit what people can do', async () => {
  const cashier = await w.as('Cashier'), nurse = await w.as('Nurse')
  refused(await cashier('POST', '/patients', { first_name: 'A', last_name: 'B', sex: 'female', age: 3 }), 403, /role/)
  refused(await nurse('GET', '/users'), 403)
  refused(await nurse('GET', '/payroll'), 403)
  refused(await nurse('GET', '/r/employees'), 403)
  refused(await w.call('')('GET', '/patients'), 401)
  const p = await patient(w)
  const seen = ok(await cashier('GET', `/patients/${p.id}`))
  assert.equal(seen.clinical, false); assert.equal(seen.conditions, undefined); assert.equal(seen.files, undefined)
})

test('requests from other websites are refused', async () => {
  const u = await w.user('Receptionist'), s = await w.login(u.username)
  const r = await w.app.inject({ method: 'POST', url: '/api/patients', headers: { cookie: s.cookie, origin: 'https://evil.example' }, payload: { first_name: 'X' } })
  assert.equal(r.statusCode, 403)
})

test('the activity log cannot be changed, and opening a chart is logged', async () => {
  const doctor = await w.as('Doctor'), p = await patient(w)
  ok(await doctor('GET', `/patients/${p.id}`))
  const row = await w.db.one(`select * from audit_log where patient_id = $1 and action = 'opened record'`, [p.id])
  assert.equal(row.user_id, doctor.id)
  await assert.rejects(w.db.query('update audit_log set user_name = $1', ['nobody']), /append-only/)
  await assert.rejects(w.db.query('delete from audit_log'), /append-only/)
})

test('a department that is switched off cannot be used', async () => {
  const doctor = await w.as('Doctor')
  ok(await doctor('GET', '/r/dental_records'))
  await w.db.query(`update modules set enabled = false where key = 'dental'`)
  refused(await doctor('GET', '/r/dental_records'), 404, /switched off/)
  assert.ok(!ok(await doctor('GET', '/meta')).registers.some((r: any) => r.key === 'dental_records'))
  await w.db.query(`update modules set enabled = true where key = 'dental'`)
})

test('a new user must choose a password before doing anything else', async () => {
  const admin = await w.as('Administrator'), role = (await w.db.one(`select id from roles where name = 'Nurse'`)).id
  ok(await admin('POST', '/users', { username: 'new.nurse', full_name: 'New Nurse', branch_id: w.branch, role_ids: [role], password: 'first password' }))
  const nurse = w.call((await w.login('new.nurse', 'first password')).cookie)
  const r = await nurse('GET', '/patients'); refused(r, 403); assert.equal(r.body.change_password, true)
  refused(await nurse('POST', '/auth/password', { current: 'wrong one here', password: 'second password' }), 400)
  ok(await nurse('POST', '/auth/password', { current: 'first password', password: 'second password' }))
  ok(await nurse('GET', '/patients'))
})

test('the last person who can manage users cannot be removed', async () => {
  const admin = await w.as('Administrator')
  await w.db.query('update users set active = false where id <> $1', [admin.id])
  const nurse = (await w.db.one(`select id from roles where name = 'Nurse'`)).id, adm = (await w.db.one(`select id from roles where name = 'Administrator'`)).id
  const me = { username: admin.username, full_name: 'Admin', branch_id: w.branch, role_ids: [nurse] }
  refused(await admin('PATCH', `/users/${admin.id}`, me), 409, /At least one/)
  refused(await admin('PATCH', `/users/${admin.id}`, { ...me, role_ids: [adm], active: false }), 409, /At least one/)
  refused(await admin('PATCH', `/roles/${adm}`, { name: 'Administrator', permissions: [] }), 409)
})

test('an idle session ends', async () => {
  const u = await w.user('Nurse'); await w.db.query('update users set active = true where id = $1', [u.id])
  const s = await w.login(u.username, PASSWORD)
  await w.db.query(`update sessions set last_seen_at = now() - interval '2 hours' where user_id = $1`, [u.id])
  refused(await w.call(s.cookie)('GET', '/patients'), 401)
})

test('a lock left behind by a power cut does not stop the next start', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'hosi-')), 'db'), sh = spawn('sleep', ['30'])
  try {
    writeFileSync(`${dir}.lock`, String(sh.pid)) // the number now belongs to another program
    lockData(dir)(); assert.equal(existsSync(`${dir}.lock`), false)
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'])
    try { writeFileSync(`${dir}.lock`, String(other.pid)); assert.throws(() => lockData(dir), /already running/) } finally { other.kill() }
  } finally { sh.kill() }
})
