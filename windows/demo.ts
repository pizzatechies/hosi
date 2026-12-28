import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { answer, sleep } from './shared.ts'

// "Try the demo" in the start menu: made-up patients, only on this computer, kept apart from the real hospital.
const open = (p: number) => { console.log(`\nThe demo is open at http://localhost:${p}. Everyone's password is demo-hospital.\nClose this window to stop it.`); spawn('explorer.exe', [`http://localhost:${p}`], { stdio: 'ignore', detached: true }).on('error', () => {}).unref() }
const P = Number(process.env.DEMO_PORT || 3100)
if ((await answer(P))?.demo) { open(P); await sleep(4000); process.exit(0) }
Object.assign(process.env, { DEMO: 'true', PORT: String(P), HOST: '127.0.0.1', DATA_DIR: process.env.DATA_DIR ?? join(process.env.LOCALAPPDATA ?? '.', 'Hospital System', 'demo'), DATABASE_URL: '' })
void (async () => { while (!await answer(P)) await sleep(500); open(P) })()
await import('../server/index.ts')
