import { randomBytes } from 'node:crypto'
import { passwordHash, type Actor, type Store } from './store.ts'
import { accountRole } from './portals.ts'

// Events and audit entries still reference a local actor ID. No new staff
// email or usable credential is stored here; authentication is PostgreSQL-only.
export function ensureStaffReference(db: Store, actor: Actor) {
    if (actor.kind === 'captain') throw Error('A player cannot have a staff reference.')
    const existing = db.prepare('SELECT ' + accountRole + ' AS kind FROM account a WHERE a.id=?').get(actor.id)
    if (existing) {
        if (existing.kind !== actor.kind) throw Error('The local actor has a different role.')
        return
    }
    const placeholder = actor.id + '@staff.invalid'
    db.exec('BEGIN IMMEDIATE')
    try {
        db.prepare('INSERT INTO account(id,email,password,kind) VALUES (?,?,?,?)').run(actor.id, placeholder, passwordHash(randomBytes(32).toString('hex')), actor.kind === 'admin' ? 'captain' : 'organizer')
        if (actor.kind === 'admin') db.prepare('INSERT INTO platform_admin(actor) VALUES (?)').run(actor.id)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
}
