import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, addEvent, openStore } from '../server/store.ts'
import { addOrganizerProfile } from '../server/organizerVerification.ts'
import { saveIdentity } from '../server/profiles.ts'
import { ensureStaffReference } from '../server/staffReference.ts'
import { adminDirectory, adminOverview } from '../server/adminDashboard.ts'
import type { StaffStore } from '../server/postgresStaff.ts'
import type { DB } from '../src/domain.ts'
const origin = 'http://127.0.0.1', password = 'synthetic-admin-dashboard-password'
const empty: DB = { squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null, capacity: 8 }
async function stop(app: ReturnType<typeof createApp>) { app.closeAllConnections(); await new Promise<void>(r => app.close(() => r())) }

test('Admin-only overview and directory filter, paginate, and omit private proof or credentials', async () => {
    const db = openStore(':memory:'),
        a = addAccount(db, 'north@example.test', password, 'organizer'),
        b = addAccount(db, 'south@example.test', password, 'organizer'),
        p = addAccount(db, 'player@example.test', password, 'captain'),
        m = addAccount(db, 'admin@example.test', password, 'admin')
    for (const id of [a, b]) addOrganizerProfile(db, id)
    db.prepare("UPDATE organizer_profile SET status='verified',target='https://north.example.test' WHERE actor=?").run(a)
    db.prepare("UPDATE organizer_profile SET status='pending',proof='SECRET-PROOF',note='SECRET-NOTE' WHERE actor=?").run(b)
    saveIdentity(db, { id: a, email: 'north@example.test', kind: 'organizer' }, { displayName: 'North Arena', bio: 'Public domain', ign: '', uid: '' })
    for (let i = 0; i < 21; i++)addAccount(db, 'zz' + String(i).padStart(2, '0') + '@example.test', password, 'organizer')
    const state: DB = { ...empty, squads: [{ id: p, name: 'Team', tier: 'Open', players: [{ name: 'Private Player', uid: '99999999', verified: false }], checked: true, verified: false }], matches: [{ id: 'm1', title: 'Opening match', map: 'Erangel', time: 'Now', tier: 'Open', status: 'Live' }, { id: 'm2', title: 'Finished', map: 'Erangel', time: 'Earlier', tier: 'Open', status: 'Ended' }], submissions: [{ id: 'r1', match: 'm2', squad: p, place: 1, finishes: 5, state: 'Pending', proof: 'PRIVATE-SCREENSHOT', note: 'PRIVATE-REVIEW' }] }
    for (const [id, title, owner, listed, s] of [['north-public', 'North public', a, 1, state], ['north-private', 'North private', a, 0, empty], ['south-private', 'South private', b, 0, empty]] as const) { addEvent(db, { id, title, organizer: 'Old ' + title, owner, tiers: ['Open'], state: s }); db.prepare('INSERT INTO organizer_listing VALUES (?,?)').run(id, listed) }
    const app = createApp(db, { origin }).listen(0, '127.0.0.1'); await once(app, 'listening')
    const addr = app.address(); assert.ok(addr && typeof addr !== 'string')
    const req = (path: string, cookie = '', body?: object) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const login = async (role: string, email: string) => { const r = await req('login/' + role, '', { email, password }); assert.equal(r.status, 200, await r.clone().text()); return r.headers.get('set-cookie')!.split(';')[0] }
    const read = async (path: string, cookie: string) => { const r = await req(path, cookie); assert.equal(r.status, 200, await r.clone().text()); return await r.json() as any }
    try {
        const [admin, org, player] = await Promise.all([login('admin', 'admin@example.test'), login('organizer', 'north@example.test'), login('player', 'player@example.test')])
        for (const path of ['admin/dashboard', 'admin/organizer-directory']) {
            assert.equal((await req(path)).status, 401)
            for (const cookie of [org, player]) assert.equal((await req(path, cookie)).status, 403)
            assert.equal((await req(path, admin, {})).status, 404)
        }
        const totals = await read('admin/dashboard', admin)
        assert.equal(totals.organizers, 23); assert.equal(totals.players, 1); assert.equal(totals.events, 3); assert.equal(totals.publicEvents, 1)
        assert.equal(totals.byStatus.verified, 1); assert.equal(totals.byStatus.pending, 1); assert.equal(totals.byStatus.unmanaged, 21)
        assert.equal(totals.live, 1); assert.equal(totals.completed, 1); assert.equal(totals.squads, 1); assert.equal(totals.checkedIn, 1); assert.equal(totals.pendingResults, 1)
        const page1 = await read('admin/organizer-directory', admin), page2 = await read('admin/organizer-directory?page=2', admin)
        assert.equal(page1.total, 23); assert.equal(page1.organizers.length, 20); assert.equal(page2.organizers.length, 3)
        assert.equal(new Set([...page1.organizers, ...page2.organizers].map(x => x.id)).size, 23)
        for (const q of ['north arena', 'north@example.test', a, 'old north public']) {
            const response = await read('admin/organizer-directory?q=' + encodeURIComponent(q), admin)
            assert.equal(response.total, 1); assert.equal(response.organizers[0].id, a)
            assert.equal(response.organizers[0].events, 2); assert.equal(response.organizers[0].publicEvents, 1)
            assert.ok(response.organizers[0].publicId)
        }
        const pending = await read('admin/organizer-directory?status=pending', admin)
        assert.equal(pending.total, 1); assert.equal(pending.organizers[0].id, b); assert.equal(pending.organizers[0].publicId, undefined)
        assert.equal((await read('admin/organizer-directory?q=' + encodeURIComponent("' OR 1=1 --"), admin)).total, 0)
        assert.equal((await req('admin/organizer-directory?page=0', admin)).status, 400)
        assert.equal((await req('admin/organizer-directory?status=made-up', admin)).status, 400)
        const raw = JSON.stringify([page1, page2, pending, totals])
        assert.doesNotMatch(raw, /SECRET-PROOF|SECRET-NOTE|PRIVATE-SCREENSHOT|PRIVATE-REVIEW|Private Player|99999999|password_hash|synthetic-admin-dashboard-password|player@example.test|admin@example.test/)
        assert.ok((await read('admin/organizers?q=north', admin)).some((r: any) => r.id === a))
        assert.equal((await req('events/north-private/workspace', admin)).status, 403)
        assert.ok(m)
    } finally { await stop(app); db.close() }
})

test('split Admin session reads Organizer directory from staff source, never staff placeholder or Admin database', async () => {
    const db = openStore(':memory:'), owner = crypto.randomUUID(), admin = crypto.randomUUID()
    const staffToken = 'staff.' + 'b'.repeat(64), adminToken = 'admin.' + 'a'.repeat(64)
    const a = { id: owner, email: 'real-organizer@example.test', kind: 'organizer' as const }
    ensureStaffReference(db, a)
    saveIdentity(db, a, { displayName: 'Real Arena', bio: '', ign: '', uid: '' })
    addEvent(db, { id: 'neon-event', title: 'Neon Event', organizer: 'Old name', owner, tiers: ['Open'], state: empty })
    db.prepare('INSERT INTO organizer_listing VALUES (?,1)').run('neon-event')
    const statements: string[] = []
    const staff = {
        session: async (t: string) => t === staffToken ? a : undefined,
        query: async (q: string, values?: unknown[]) => {
            statements.push(q)
            if (q.includes('GROUP BY 1')) return { rows: [{ status: 'verified', total: 1, email_verified: 1 }] }
            if (q.includes('ANY($1::uuid[])')) return { rows: [{ actor: owner }] }
            if (q.startsWith('SELECT COUNT')) { assert.deepEqual(values, ['real arena', [owner], 'all']); return { rows: [{ total: 1 }] } }
            if (q.startsWith('SELECT a.id,a.email')) { assert.deepEqual(values, ['real arena', [owner], 'all', 20, 0]); return { rows: [{ id: owner, email: a.email, status: 'verified', email_verified: true, firebase_linked: true, created_at: '2026-12-29' }] } }
            assert.fail(q)
        }
    } as unknown as StaffStore
    const adminStaff = { session: async (t: string) => t === 'staff.' + 'a'.repeat(64) ? { id: admin, email: 'private-admin@example.test', kind: 'admin' } : undefined, query: async () => assert.fail('Admin DB must never supply organizer directory') } as unknown as StaffStore
    const app = createApp(db, { origin, staff, adminStaff, splitAdmin: true, staffPostgresRequired: true }).listen(0, '127.0.0.1'); await once(app, 'listening')
    const addr = app.address(); assert.ok(addr && typeof addr !== 'string')
    const req = (path: string, token: string) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: 'scrim_session=' + token } })
    try {
        assert.equal((await req('admin/dashboard', staffToken)).status, 403)
        const totals = await req('admin/dashboard', adminToken); assert.equal(totals.status, 200, await totals.clone().text())
        const stats = await totals.json() as any
        assert.equal(stats.organizers, 1); assert.equal(stats.source, 'postgres'); assert.equal(stats.publicEvents, 1)
        const directory = await req('admin/organizer-directory?q=real%20arena', adminToken); assert.equal(directory.status, 200, await directory.clone().text())
        const raw = await directory.text(); assert.match(raw, /real-organizer@example.test|Real Arena/); assert.doesNotMatch(raw, /@staff.invalid|private-admin@example.test/)
        assert.ok(statements.some(q => q.includes("a.kind='organizer'")))
    } finally { await stop(app); db.close() }
})

const engine = process.env.SCRIM_TEST_PGLITE_MODULE
test('real PostgreSQL semantics: directory search by email, name, Firebase UID and status', { skip: !engine }, async () => {
    const { PGlite } = await import(engine!)
    const { staffQueries } = await import('../server/postgresStaff.ts')
    const pg = new PGlite(), db = openStore(':memory:')
    const staff = staffQueries({ query: (s: string, v?: unknown[]) => s.includes('CREATE SCHEMA IF NOT EXISTS') ? pg.exec(s) : pg.query(s, v) })
    try {
        await staff.migrate()
        const a = await staff.create({ email: 'first@example.test', password, kind: 'organizer', ownerApproved: true }), b = await staff.create({ email: 'second@example.test', password, kind: 'organizer', ownerApproved: true })
        assert.ok(a && b)
        await staff.create({ email: 'admin@example.test', password, kind: 'admin', ownerApproved: true })
        await staff.query("UPDATE scrimboard.staff_account SET firebase_uid='synthetic-firebase-uid' WHERE id=$1", [a.id])
        await staff.query("UPDATE scrimboard.organizer_profile SET status='pending' WHERE actor=$1", [a.id])
        ensureStaffReference(db, a); saveIdentity(db, a, { displayName: 'First Arena', bio: '', ign: '', uid: '' })
        assert.equal((await adminOverview(db, staff)).organizers, 2)
        for (const search of ['first arena', 'first@example.test', 'synthetic-firebase-uid', a.id]) {
            const response = await adminDirectory(db, staff, { search, status: 'pending', page: 1 })
            assert.equal(response.total, 1); assert.equal(response.organizers[0].id, a.id)
        }
        assert.equal((await adminDirectory(db, staff, { search: '', status: 'all', page: 1 })).total, 2)
    } finally { db.close(); await pg.close() }
})
