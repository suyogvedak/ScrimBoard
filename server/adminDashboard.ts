import type { Store, EventRow } from './store.ts'
import type { StaffStore } from './postgresStaff.ts'
import { listingStatus, organizerVerified } from './organizerVerification.ts'
import { ownerIdentity } from './profiles.ts'
import { postgresOrganizer } from './postgresOrganizer.ts'
import type { DB } from '../src/domain.ts'

export const directoryStatuses = ['all', 'starter', 'pending', 'verified', 'rejected', 'unmanaged'] as const
export type DirectoryStatus = (typeof directoryStatuses)[number]
const pageSize = 20
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const statusExpr = "COALESCE(p.status,'unmanaged')"
const localFrom = "FROM account a LEFT JOIN organizer_profile p ON p.actor=a.id WHERE a.kind='organizer'"
const remoteFrom = "FROM scrimboard.staff_account a LEFT JOIN scrimboard.organizer_profile p ON p.actor=a.id WHERE a.kind='organizer'"
type StatusRow = { status: string; total: unknown; email_verified?: unknown }
type DirectoryRow = { id: string; email: string; status: string; email_verified: boolean | null; firebase_linked: boolean | null; created_at?: unknown }
type Counts = { events: number; publicEvents: number; scheduled: number; live: number; completed: number; squads: number; checkedIn: number; pendingRosters: number; pendingResults: number }
const zero = (): Counts => ({ events: 0, publicEvents: 0, scheduled: 0, live: 0, completed: 0, squads: 0, checkedIn: 0, pendingRosters: 0, pendingResults: 0 })
const number = (v: unknown) => Number(v ?? 0)
function eventCounts(row: EventRow, db: Store, verified: boolean) {
    const s = JSON.parse(row.state) as DB, active = s.squads.filter(x => !x.withdrawn)
    return { events: 1, publicEvents: Number(listingStatus(db, row.id, row.owner, verified).listed), scheduled: s.matches.filter(x => x.status === 'Scheduled').length, live: s.matches.filter(x => x.status === 'Live').length, completed: s.matches.filter(x => x.status === 'Ended' || x.status === 'Replay').length, squads: active.length, checkedIn: active.filter(x => x.checked).length, pendingRosters: active.filter(x => !x.verified).length, pendingResults: s.submissions.filter(x => x.state === 'Pending').length }
}
function add(a: Counts, b: Counts) { for (const key of Object.keys(a) as (keyof Counts)[]) a[key] += b[key] }
export async function adminOverview(db: Store, staff?: StaffStore) {
    // Organizers come from the authoritative staff database, never the local Admin
    // database or SQLite placeholder emails. The local fallback is for review mode.
    const rows = staff ? (await staff.query(`SELECT ${statusExpr} AS status,COUNT(*)::int AS total,COUNT(*) FILTER(WHERE a.verified_at IS NOT NULL)::int AS email_verified ${remoteFrom} GROUP BY 1`)).rows as StatusRow[] : db.prepare(`SELECT ${statusExpr} AS status,COUNT(*) AS total ${localFrom} GROUP BY 1`).all() as StatusRow[]
    const byStatus = { starter: 0, pending: 0, verified: 0, rejected: 0, unmanaged: 0 }
    for (const r of rows) if (Object.hasOwn(byStatus, r.status)) byStatus[r.status as keyof typeof byStatus] = number(r.total)
    const events = db.prepare('SELECT * FROM event').all() as EventRow[]
    const verified = staff ? await postgresOrganizer(staff).verified([...new Set(events.map(e => e.owner).filter(id => uuid.test(id)))]) : undefined
    const totals = zero()
    for (const e of events) add(totals, eventCounts(e, db, verified ? verified.has(e.owner) : organizerVerified(db, e.owner)))
    const players = number(db.prepare("SELECT COUNT(*) AS n FROM account a WHERE a.kind='captain' AND NOT EXISTS (SELECT 1 FROM platform_admin p WHERE p.actor=a.id)").get()?.n)
    return { source: staff ? 'postgres' : 'local', organizers: rows.reduce((n, r) => n + number(r.total), 0), emailVerified: staff ? rows.reduce((n, r) => n + number(r.email_verified), 0) : null, byStatus, players, ...totals }
}
function nameMatches(db: Store, search: string) {
    if (!search) return []
    return (db.prepare("SELECT actor AS id FROM account_identity WHERE instr(lower(display_name),?)>0 OR public_id=? UNION SELECT owner AS id FROM event WHERE instr(lower(organizer),?)>0").all(search, search, search) as { id: string }[]).map(r => r.id)
}
export async function adminDirectory(db: Store, staff: StaffStore | undefined, input: { search: string; status: DirectoryStatus; page: number }) {
    const { search, status, page } = input, offset = (page - 1) * pageSize
    const ids = nameMatches(db, search)
    let total: number, rows: DirectoryRow[]
    if (staff) {
        const predicate = ` AND ($1='' OR strpos(lower(a.email),$1)>0 OR strpos(a.id::text,$1)>0 OR lower(a.firebase_uid)=$1 OR a.id=ANY($2::uuid[])) AND ($3='all' OR ${statusExpr}=$3)`
        const args = [search, ids.filter(id => uuid.test(id)), status]
        const count = await staff.query('SELECT COUNT(*)::int AS total ' + remoteFrom + predicate, args)
        total = number(count.rows[0]?.total)
        const result = await staff.query(`SELECT a.id,a.email,${statusExpr} AS status,(a.verified_at IS NOT NULL) AS email_verified,(a.firebase_uid IS NOT NULL) AS firebase_linked,a.created_at ${remoteFrom}${predicate} ORDER BY a.email,a.id LIMIT $4 OFFSET $5`, [...args, pageSize, offset])
        rows = result.rows as DirectoryRow[]
    } else {
        const predicate = ` AND (?='' OR instr(lower(a.email),?)>0 OR instr(a.id,?)>0 OR a.id IN(SELECT value FROM json_each(?))) AND (?='all' OR ${statusExpr}=?)`
        const args = [search, search, search, JSON.stringify(ids), status, status]
        total = number(db.prepare('SELECT COUNT(*) AS total ' + localFrom + predicate).get(...args)?.total)
        // Legacy local accounts were provisioned directly; email verification is unknown.
        rows = db.prepare(`SELECT a.id,a.email,${statusExpr} AS status,NULL AS email_verified,NULL AS firebase_linked ${localFrom}${predicate} ORDER BY a.email,a.id LIMIT ? OFFSET ?`).all(...args, pageSize, offset) as DirectoryRow[]
    }
    const eventRows = db.prepare('SELECT * FROM event WHERE owner IN(SELECT value FROM json_each(?)) ORDER BY title,id').all(JSON.stringify(rows.map(r => r.id))) as EventRow[]
    const grouped = new Map<string, EventRow[]>()
    for (const e of eventRows) { const group = grouped.get(e.owner) ?? []; group.push(e); grouped.set(e.owner, group) }
    return {
        page, pageSize, total, source: staff ? 'postgres' : 'local', organizers: rows.map(r => {
            const events = grouped.get(r.id) ?? [], counts = zero(), identity = ownerIdentity(db, r.id, events[0]?.organizer || 'Not set')
            const summaries = events.map(e => { const metrics = eventCounts(e, db, r.status === 'verified'); add(counts, metrics); return { id: e.id, title: e.title, listed: metrics.publicEvents === 1, matches: metrics.scheduled + metrics.live + metrics.completed, squads: metrics.squads } })
            return { id: r.id, email: r.email, name: identity.name, status: r.status, emailVerified: r.email_verified, firebaseLinked: r.firebase_linked, createdAt: r.created_at ?? null, publicId: counts.publicEvents ? identity.publicId : undefined, ...counts, eventPreview: summaries.slice(0, 5) }
        })
    }
}
