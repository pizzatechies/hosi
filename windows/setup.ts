import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addresses, answer, at, DATA, loadSettings, PROGRAM, port, run, start, stop, TASK, wait } from './shared.ts'

// Called by the installer, the uninstaller and the start menu: install [--network] [--out file], wait [seconds] [port], stop, remove
const free = (p: number, host: string) => new Promise<boolean>((done) => { const s = createServer(); s.once('error', () => done(false)); s.listen(p, host, () => s.close(() => done(true))) })
const firstFree = async (from: number, host: string) => { for (let p = from; p < from + 100; p++) if (await free(p, host)) return p; throw new Error(`No free port near ${from}.`) }
const secret = () => randomBytes(24).toString('hex')

async function settings() {
  mkdirSync(DATA, { recursive: true })
  // System, administrators and the account the service runs under. Nobody else on this computer can read patient data.
  run('icacls', [DATA, '/setowner', '*S-1-5-32-544'], 'The data folder could not be protected.')
  run('icacls', [DATA, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-19:(OI)(CI)M'], 'The data folder could not be protected.')
  if (existsSync(at.settings)) return
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', code = Array.from(randomBytes(8), (b) => letters[b % 32]).join('')
  writeFileSync(at.settings, [
    '# Settings of the hospital system. After a change, choose Restart in "Look after the system".',
    '# The port staff open in the browser', `PORT=${await firstFree(3000, '0.0.0.0')}`,
    `TIMEZONE=${Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Nairobi'}`,
    '# Asked for once, when the first administrator is created', `SETUP_CODE=${code}`,
    '# The built-in PostgreSQL. To use another PostgreSQL server instead, add DATABASE_URL=postgres://user:password@server:5432/database',
    `DB_PORT=${await firstFree(54320, '127.0.0.1')}`, `DB_PASSWORD=${secret()}`, `DB_ADMIN_PASSWORD=${secret()}`, '',
  ].join('\r\n'), { flag: 'wx' })
}
function schedule() {
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Author>Pizza Technologies</Author><Description>Runs the hospital system whenever this computer is on.</Description></RegistrationInfo>
  <Triggers><BootTrigger><Enabled>true</Enabled></BootTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-19</UserId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>${x(join(PROGRAM, 'service.cmd'))}</Command><WorkingDirectory>${x(DATA)}</WorkingDirectory></Exec></Actions>
</Task>`
  const dir = mkdtempSync(join(tmpdir(), 'hospital-')), file = join(dir, 'task.xml')
  writeFileSync(file, `\ufeff${xml}`, 'utf16le')
  try { run('schtasks', ['/create', '/tn', TASK, '/xml', file, '/f'], 'Windows did not accept the start-up task.') } finally { rmSync(dir, { recursive: true, force: true }) }
}
const closeFirewall = () => run('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${TASK}`])
function firewall(open: boolean) {
  closeFirewall()
  if (open) run('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${TASK}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${port()}`, 'profile=private,domain'], 'The Windows firewall could not be set.')
}

try {
  const [what, ...rest] = process.argv.slice(2)
  try { loadSettings() } catch { /* not installed yet, or opened by staff, who cannot read the settings */ }
  if (what === 'install') {
    await settings(); loadSettings(); schedule(); firewall(rest.includes('--network'))
    console.log('Starting for the first time. This can take two minutes.')
    const up = await start(), out = rest[rest.indexOf('--out') + 1]!
    const lan = rest.includes('--network') ? addresses() : []
    writeFileSync(out, `\ufeff[system]\r\nport=${port()}\r\ncode=${(await answer())?.needs_setup ? process.env.SETUP_CODE : ''}\r\nlan=${lan.join(' or ')}\r\n`, 'utf16le')
    writeFileSync(join(PROGRAM, 'address.ini'), `[system]\r\nport=${port()}\r\n`)
    if (!up) throw new Error(`It is installed but has not answered yet. See ${join(at.logs, 'hospital.log')}`)
    console.log('Running.')
  } else if (what === 'wait') { if (rest[1]) process.env.PORT = rest[1]; if (!await wait(Number(rest[0] ?? 45))) process.exit(1) }
  else if (what === 'stop') await stop()
  else if (what === 'remove') { await stop(); run('schtasks', ['/delete', '/tn', TASK, '/f']); closeFirewall() }
  else throw new Error('Say install, wait, stop or remove.')
  process.exit(0)
} catch (e: any) { console.error(e.message); process.exit(1) }
