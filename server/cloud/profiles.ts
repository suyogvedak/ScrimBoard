import type { Actor, EventRow, Store } from './store.ts'
import { captainSquad } from './captains.ts'
import { listingStatus } from './organizerVerification.ts'
import { points, rank, registrationCapacity, type DB } from '../../src/domain.ts'

type Identity = { public_id: string; display_name: string; bio: string; ign: string; uid: string }
const blank = { displayName: '', bio: '', ign: '', uid: '' }
export async function identity(db: Store, actor: string) {
    return (await db.prepare('SELECT public_id,display_name,bio,ign,uid FROM account_identity WHERE actor=?').get(actor)) as Identity | undefined
}
export async function ensureIdentity(db: Store, actor: string) {
    ; (await db.prepare('INSERT OR IGNORE INTO account_identity(actor,public_id) VALUES (?,lower(hex(randomblob(16))))').run(actor))
    return (await identity(db, actor))!
}
function fields(row: Identity | undefined) {
    return row ? { displayName: row.display_name, bio: row.bio, ign: row.ign, uid: row.uid } : blank
}
export async function saveIdentity(db: Store, actor: Actor, input: Record<string, unknown>) {
    const field = (key: string, max: number) => {
        const value = input[key]
        if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Invalid ' + key + '.')
        return value.trim()
    }
    const name = field('displayName', 80), bio = field('bio', 300)
    if (!name) throw Error('Enter a display name.')
    const ign = actor.kind === 'captain' ? field('ign', 32) : '', uid = actor.kind === 'captain' ? field('uid', 20) : ''
    if (!!ign !== !!uid || uid && !/^\d{5,20}$/.test(uid)) throw Error('Enter both your IGN and numeric UID, or leave both blank.')
        ; (await ensureIdentity(db, actor.id))
        ; (await db.prepare('UPDATE account_identity SET display_name=?,bio=?,ign=?,uid=? WHERE actor=?').run(name, bio, ign, uid, actor.id))
    return fields((await identity(db, actor.id)))
}
export async function ownerIdentity(db: Store, owner: string, fallback: string) {
    const row = (await identity(db, owner))
    return { name: row?.display_name || fallback, publicId: row?.public_id }
}
const stateOf = (e: EventRow) => JSON.parse(e.state) as DB
const ownedEvents = async (db: Store, owner: string) => (await db.prepare('SELECT * FROM event WHERE owner=? ORDER BY title,id').all(owner)) as EventRow[]
function scores(state: DB, squad?: string) {
    const rows = state.published.filter(r => r.state === 'Approved' && (!squad || r.squad === squad) && state.matches.some(m => m.id === r.match))
    return { games: rows.length, wins: rows.filter(r => r.place === 1).length, finishes: rows.reduce((n, r) => n + r.finishes, 0), points: rows.reduce((n, r) => n + points(r.place, r.finishes), 0) }
}
async function organizerMetrics(e: EventRow, db: Store, verified?: boolean) {
    const s = stateOf(e), active = s.squads.filter(x => !x.withdrawn), listing = (await listingStatus(db, e.id, e.owner, verified))
    const leaders = s.squads.map(x => ({ name: x.name, tier: x.tier, ...scores(s, x.id) })).filter(x => x.games > 0).sort((a, b) => b.points - a.points || b.wins - a.wins || b.finishes - a.finishes || a.name.localeCompare(b.name)).slice(0, 5)
    return { id: e.id, title: e.title, listed: listing.listed, capacity: registrationCapacity(s), registrations: active.length, checkedIn: active.filter(x => x.checked).length, pendingRosters: active.filter(x => !x.verified).length, pendingResults: s.submissions.filter(r => r.state === 'Pending').length, scheduled: s.matches.filter(m => m.status === 'Scheduled').length, live: s.matches.filter(m => m.status === 'Live').length, ended: s.matches.filter(m => m.status === 'Ended' || m.status === 'Replay').length, promotions: s.moves.filter(m => m.from !== 'Open' && m.to !== 'Open' && rank(m.to) > rank(m.from)).length, relegations: s.moves.filter(m => m.from !== 'Open' && m.to !== 'Open' && rank(m.to) < rank(m.from)).length, leaders, moves: s.moves.slice(0, 10).map(m => ({ name: s.squads.find(x => x.id === m.squad)?.name ?? 'Squad', from: m.from, to: m.to, at: m.at })), ...scores(s) }
}
export async function myProfile(db: Store, user: Actor, verified?: boolean) {
    const row = (await identity(db, user.id))
    const profile = fields(row)
    if (user.kind === 'organizer') {
        const events = (await ownedEvents(db, user.id))
        const metrics = await Promise.all(events.map(e => organizerMetrics(e, db, verified)))
        return { kind: 'organizer' as const, profile, displayName: profile.displayName || events[0]?.organizer || 'Organizer', publicId: row?.public_id, verified: verified ?? false, events: metrics }
    }
    // No assumption that a manually entered UID belongs to this user. Captain
    // statistics are based exclusively on account-linked registrations.
    const events = (await db.prepare(`SELECT e.* FROM event e WHERE EXISTS (SELECT 1 FROM json_each(e.state,'$.squads') s WHERE json_extract(s.value,'$.id')=?) OR EXISTS (SELECT 1 FROM alternate_captain a WHERE a.event_id=e.id AND a.actor=? AND a.accepted=1) ORDER BY e.title,e.id`).all(user.id, user.id)) as EventRow[]
    return {
        kind: 'captain' as const, profile, displayName: profile.displayName || 'Player', events: (await Promise.all(events.map(async e => {
            const state = stateOf(e), squad = (await captainSquad(db, state, e.id, user.id))
            if (!squad) return []
            return [{ id: e.id, title: e.title, organizer: (await ownerIdentity(db, e.owner, e.organizer)).name, squad: squad.name, tier: squad.tier, captainRole: squad.id === user.id ? 'Primary' : 'Alternate', status: squad.withdrawn ? 'Withdrawn' : squad.checked ? 'Checked in' : squad.verified ? 'Verified' : 'Pending', ...scores(state, squad.id), moves: state.moves.filter(m => m.squad === squad.id).slice(0, 10).map(({ from, to, at }) => ({ from, to, at })) }]
        }))).flat()
    }
}
export async function publicOrganizerOwner(db: Store, key: string) {
    return (await db.prepare("SELECT i.actor FROM account_identity i JOIN account a ON a.id=i.actor WHERE i.public_id=? AND a.kind='organizer'").get(key))?.actor as string | undefined
}
export async function publicOrganizer(db: Store, owner: string, verified?: boolean) {
    const events = (await Promise.all((await ownedEvents(db, owner)).map(async e => (await listingStatus(db, e.id, e.owner, verified)).listed ? e : null))).filter(e => e !== null)
    // Never expose a private-only organizer/profile or count of hidden events.
    if (!events.length) return
    const row = (await identity(db, owner))
    return {
        name: row?.display_name || events[0].organizer, bio: row?.bio ?? '', verified: verified ?? false, events: await Promise.all(events.map(async e => {
            const s = stateOf(e)
            return { id: e.id, title: e.title, organizer: row?.display_name || e.organizer, tiers: JSON.parse(e.tiers) as string[], slots: { filled: s.squads.filter(x => !x.withdrawn).length, capacity: registrationCapacity(s) }, matches: s.matches.map(m => ({ id: m.id })), verifiedOrganizer: (await listingStatus(db, e.id, e.owner, verified)).verifiedOrganizer }
        }))
    }
}
