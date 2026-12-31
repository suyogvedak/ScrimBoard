import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, addEvent, openStore } from '../server/store.ts'
import { addOrganizerProfile } from '../server/organizerVerification.ts'
import type { DB } from '../src/domain.ts'

test('profile edits, public identities and statistics stay scoped to the authenticated owner and published events', async () => {
    const db = openStore(':memory:'), password = 'synthetic-profile-password', origin = 'http://127.0.0.1'
    const owner = addAccount(db, 'north@example.test', password, 'organizer'), other = addAccount(db, 'south@example.test', password, 'organizer')
    const player = addAccount(db, 'player@example.test', password, 'captain'), another = addAccount(db, 'another@example.test', password, 'captain')
    const admin = addAccount(db, 'admin@example.test', password, 'admin')
    for (const id of [owner, other]) { addOrganizerProfile(db, id); db.prepare("UPDATE organizer_profile SET status='verified' WHERE actor=?").run(id) }
    const state: DB = { squads: [{ id: player, name: 'Falcons', tier: 'T2', players: [{ name: 'Private IGN', uid: '55555555', verified: true }], checked: true, verified: true }, { id: another, name: 'Wolves', tier: 'T2', players: [], checked: false, verified: false }], matches: [{ id: 'm', title: 'Match 1', map: 'Erangel', tier: 'T2', time: 'Tonight', status: 'Ended' }], submissions: [{ id: 'r', match: 'm', squad: player, place: 1, finishes: 4, state: 'Approved', note: 'Private review', proof: 'private-proof' }, { id: 'r2', match: 'm', squad: another, place: 2, finishes: 9, state: 'Pending', note: 'Private pending' }], published: [{ id: 'r', match: 'm', squad: player, place: 1, finishes: 3, state: 'Approved', note: '' }], moves: [{ id: 'move', squad: player, from: 'T3', to: 'T2', reason: 'Private reason', at: '2026-12-28T00:00:00Z' }], publishedAt: 'now', capacity: 25 }
    const empty: DB = { squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null, capacity: 8 }
    for (const [id, title, who, listed, st] of [['north-public', 'North Public', owner, 1, state], ['north-hidden', 'Secret Event', owner, 0, empty], ['south-public', 'South Public', other, 1, empty]] as const) { addEvent(db, { id, title, owner: who, organizer: 'Legacy ' + title, tiers: ['T2'], state: st }); db.prepare('INSERT INTO organizer_listing VALUES (?,?)').run(id, listed) }
    const app = createApp(db, { origin }).listen(0, '127.0.0.1'); await once(app, 'listening')
    const addr = app.address(); assert.ok(addr && typeof addr !== 'string')
    const request = (path: string, cookie = '', body?: object) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const check = async (r: Response, status = 200) => { assert.equal(r.status, status, await r.clone().text()); return r }
    const login = async (role: string, email: string) => { const r = await check(await request('login/' + role, '', { email, password })); return r.headers.get('set-cookie')!.split(';')[0] }
    const body = { displayName: 'North Arena', bio: 'Community scrims', ign: '', uid: '' }
    try {
        const [a, b, p, q, m] = await Promise.all([login('organizer', 'north@example.test'), login('organizer', 'south@example.test'), login('player', 'player@example.test'), login('player', 'another@example.test'), login('admin', 'admin@example.test')])
        await check(await request('profile'), 401); await check(await request('profile', m), 403); await check(await request('profile', m, body), 403)
        const original = await (await check(await request('profile', a))).json() as any
        assert.equal(original.events.length, 2); assert.ok(original.publicId)
        const edited = await (await check(await request('profile', a, { ...body, actor: other, kind: 'admin', verified: true }))).json() as any
        assert.equal(edited.displayName, 'North Arena'); assert.equal(edited.publicId, original.publicId); assert.equal(edited.kind, 'organizer')
        assert.equal(edited.events.length, 2); assert.ok(!edited.events.some((e: any) => e.id === 'south-public'))
        const north = edited.events.find((e: any) => e.id === 'north-public')
        assert.equal(north.registrations, 2); assert.equal(north.checkedIn, 1); assert.equal(north.pendingRosters, 1); assert.equal(north.pendingResults, 1); assert.equal(north.ended, 1); assert.equal(north.promotions, 1); assert.equal(north.leaders[0].points, 13)
        assert.doesNotMatch(JSON.stringify(edited), /Private IGN|55555555|private-proof|Private review|Private reason/)
        const outsider = await (await check(await request('profile', b))).json() as any
        assert.equal(outsider.events.length, 1); assert.notEqual(outsider.displayName, 'North Arena')
        const directory = await (await check(await request('events'))).json() as any
        const publicEvent = directory.find((e: any) => e.id === 'north-public')
        assert.equal(publicEvent.organizer, 'North Arena'); assert.equal(publicEvent.organizerPublicId, original.publicId)
        const publicPage = await (await check(await request('organizers/' + original.publicId))).text()
        assert.match(publicPage, /North Arena|North Public/); assert.doesNotMatch(publicPage, /Secret Event|South Public|north@example|Private IGN|55555555|pendingResults|private-proof|Private review/)
        assert.equal(JSON.parse(publicPage).events.length, 1)
        const linked = await (await check(await request('events/north-hidden'))).json() as any
        assert.equal(linked.organizerPublicId, undefined)
        await check(await request('profile', p, { ...body, uid: '123' }), 400)
        const mine = await (await check(await request('profile', p, { displayName: 'Pilot', bio: 'Private bio', ign: 'Pilot IGN', uid: '76543210' }))).json() as any
        assert.equal(mine.events.length, 1); assert.equal(mine.events[0].squad, 'Falcons'); assert.equal(mine.events[0].finishes, 3); assert.equal(mine.events[0].points, 13); assert.equal(mine.events[0].wins, 1)
        const theirs = await (await check(await request('profile', q))).json() as any
        assert.equal(theirs.events[0].squad, 'Wolves'); assert.equal(theirs.events[0].points, 0)
        assert.doesNotMatch(await (await request('organizers/' + original.publicId)).text(), /Private bio|Pilot IGN|76543210/)
        assert.equal((await (await request('session', p)).json() as { kind: string }).kind, 'captain')
        db.prepare("UPDATE organizer_listing SET listed=0 WHERE event_id='north-public'").run()
        await check(await request('organizers/' + original.publicId), 404)
        assert.equal((await (await request('profile', a)).json() as { profile: { displayName: string } }).profile.displayName, 'North Arena')
    } finally { app.closeAllConnections(); await new Promise<void>(r => app.close(() => r())); db.close() }
})

test('PostgreSQL staff session drives profile ownership without changing staff identity', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1'
    const owner = crypto.randomUUID(), token = 'staff.' + 'a'.repeat(64), email = 'staff@example.test'
    const { ensureStaffReference } = await import('../server/staffReference.ts')
    const { isStaffSession } = await import('../server/postgresStaff.ts')
    assert.ok(isStaffSession(token))
    let verified = true
    const staff = {
        session: async (t: string) => t === token ? { id: owner, email, kind: 'organizer' as const } : undefined,
        query: async (_s: string, values?: unknown[]) => ({ rows: verified && Array.isArray(values?.[0]) && (values![0] as string[]).includes(owner) ? [{ actor: owner }] : [] })
    } as unknown as import('../server/postgresStaff.ts').StaffStore
    ensureStaffReference(db, { id: owner, email, kind: 'organizer' })
    addEvent(db, { id: 'staff-public', title: 'Staff event', organizer: 'Old Name', owner, tiers: ['Open'], state: { squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null } })
    db.prepare('INSERT INTO organizer_listing VALUES (?,1)').run('staff-public')
    const app = createApp(db, { origin, staff, staffPostgresRequired: true, splitAdmin: true }).listen(0, '127.0.0.1')
    await once(app, 'listening')
    const addr = app.address(); assert.ok(addr && typeof addr !== 'string')
    const base = origin + ':' + addr.port + '/api/'
    try {
        const res = await fetch(base + 'profile', { method: 'POST', headers: { Cookie: 'scrim_session=' + token, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'New Public Name', bio: '', ign: '', uid: '' }) })
        assert.equal(res.status, 200, await res.clone().text())
        const data = await res.json() as { publicId: string; verified: boolean; events: { listed: boolean }[] }
        assert.equal(data.verified, true); assert.equal(data.events[0].listed, true)
        assert.equal(db.prepare('SELECT email FROM account WHERE id=?').get(owner)?.email, owner + '@staff.invalid')
        assert.equal((await fetch(base + 'organizers/' + data.publicId)).status, 200)
        verified = false
        assert.equal((await fetch(base + 'organizers/' + data.publicId)).status, 404)
    } finally { app.closeAllConnections(); await new Promise<void>(r => app.close(() => r())); db.close() }
})
