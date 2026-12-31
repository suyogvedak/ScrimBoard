import { randomBytes } from 'node:crypto'
import { organizerProfile, trialCapacity, trialEvents } from './organizerVerification.ts'
import { addEvent, tx, type Actor, type Store } from './store.ts'
import { MAX_MATCH_SQUADS, tiers, type Tier } from '../src/domain.ts'

export const portalPath: Record<Actor['kind'], string> = { captain: '/login/player', organizer: '/login/organizer', admin: '/login/admin' }
export const portalRoles: Record<string, Actor['kind']> = { player: 'captain', organizer: 'organizer', admin: 'admin' }
export const accountRole = "CASE WHEN EXISTS (SELECT 1 FROM platform_admin p WHERE p.actor=a.id) THEN 'admin' ELSE a.kind END"
export function organizerAccounts(db: Store) {
    return db.prepare("SELECT id,email FROM account WHERE kind='organizer' ORDER BY email").all()
}
export function createEventFromPortal(db: Store, user: Actor, data: Record<string, unknown>, staffProfile?: { status: string }) {
    const slug = typeof data.slug === 'string' ? data.slug.trim().toLowerCase() : ''
    const title = typeof data.title === 'string' ? data.title.trim() : ''
    const organizer = typeof data.organizer === 'string' ? data.organizer.trim() : ''
    const owner = user.kind === 'organizer' ? user.id : typeof data.owner === 'string' ? data.owner : ''
    const capacity = data.capacity
    const format = data.format
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 64 || !title || title.length > 80 || !organizer || organizer.length > 80 || typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 2 || capacity > MAX_MATCH_SQUADS || !['open', 'tiered'].includes(String(format))) return null
    const allowed: Tier[] = format === 'open' ? ['Open'] : [...tiers]
    return tx(db, () => {
        const profile = staffProfile ?? organizerProfile(db, owner)
        if (profile && profile.status !== 'verified' && (capacity > trialCapacity || Number(db.prepare('SELECT count(*) AS count FROM event WHERE owner=?').get(owner)?.count) >= trialEvents)) return null
        const id = profile ? slug.slice(0, 28).replace(/-+$/, '') + '-' + randomBytes(16).toString('hex') : slug
        if (db.prepare('SELECT 1 FROM event WHERE id=?').get(id) || !organizerAccounts(db).some(row => row.id === owner)) return null
        addEvent(db, { id, title, organizer, owner, tiers: allowed, state: { squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null, capacity } })
        if (profile) db.prepare('INSERT INTO organizer_listing VALUES (?,0)').run(id)
        db.prepare('INSERT INTO audit(event_id,actor,action,target,at) VALUES (?,?,?,?,?)').run(id, user.id, 'create-event', owner, new Date().toISOString())
        return id
    })
}
