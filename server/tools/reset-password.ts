import { randomBytes } from 'node:crypto'
import { config, lockData } from '../config.ts'
import { hashPassword } from '../core/auth.ts'
import { audit, system } from '../core/context.ts'
import { connect } from '../db/index.ts'

// npm run reset-password <username>. For when nobody can sign in.
const username = process.argv[2]
try {
  if (!username) throw new Error('Say whose password to reset, for example: npm run reset-password asha')
  if (!config.url) lockData(config.dir)
  const db = await connect({ url: config.url, dir: config.dir, timezone: config.timezone }), password = randomBytes(9).toString('base64url'), hash = await hashPassword(password)
  await db.tx(async (t) => {
    const u = await t.maybe('update users set password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = null, active = true where lower(username) = lower($1) returning id, branch_id', [username, hash])
    if (!u) throw new Error(`There is no user called ${username}.`)
    await t.query('delete from sessions where user_id = $1', [u.id])
    await audit(t, system(u.branch_id), 'reset password from the server', 'user', u.id)
  })
  await db.close()
  console.log(`New password for ${username}: ${password}\nThey must choose their own when they sign in.`)
  process.exit(0)
} catch (e: any) { console.error(e.message); process.exit(1) }
