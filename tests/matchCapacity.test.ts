import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { MAX_MATCH_SQUADS, register, submit, review, publish, table, type DB } from '../src/domain.ts'
import { slots, updateRoster } from '../src/teams.ts'
import { createApp } from '../server/http.ts'
import { addAccount, openStore } from '../server/store.ts'
import { addOrganizerProfile } from '../server/organizerVerification.ts'

const roster = (k: number) => Array.from({ length: 4 }, (_, i) => ({ name: 'Player ' + i, uid: String(90000000 + k * 4 + i), verified: true }))
const empty = (): DB => ({ squads: [], matches: [{ id: 'm', title: 'Match', map: 'Erangel', tier: 'Open', time: 'Today', status: 'Scheduled' }], submissions: [], published: [], moves: [], publishedAt: null, capacity: MAX_MATCH_SQUADS })

test('25 squad slots, 100 roster entries, placements through 25, and legacy registrations preserved', () => {
    let db = empty()
    for (let k = 0; k < 25; k++)db = register(db, 's' + k, 'Squad ' + k, roster(k), 'Open')
    assert.deepEqual(slots(db), { filled: 25, capacity: 25 })
    assert.equal(db.squads.flatMap(s => s.players).length, 100)
    assert.throws(() => register(db, 'extra', 'Extra', roster(26), 'Open'), /full/)
    db = { ...db, squads: db.squads.map(s => ({ ...s, verified: true, checked: true })) }
    assert.throws(() => submit(db, 's0', { match: 'm', place: 26, finishes: 3 }), /1 to 25/)
    db = submit(db, 's0', { match: 'm', place: 25, finishes: 3 })
    db = review(db, db.submissions[0].id, 'Approved', '')
    db = publish(db)
    assert.equal(table(db, 'Open')[0].total, 3)
    const old = { ...db, capacity: 100, squads: [...db.squads, { ...db.squads[1], id: 'legacy', name: 'Legacy', players: roster(26) }] }
    assert.deepEqual(slots(old), { filled: 26, capacity: 25 })
    assert.throws(() => register(old, 'extra', 'Extra', roster(27), 'Open'), /full/)
    assert.equal(updateRoster(old, 'legacy', 'Updated legacy', roster(26)).squads.length, 26)
})

test('verified organizers can create and resize to 25 slots but not 26; starter remains limited', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1', password = 'synthetic-capacity-check'
    const org = addAccount(db, 'org@example.test', password, 'organizer')
    addOrganizerProfile(db, org)
    addAccount(db, 'admin@example.test', password, 'admin')
    const server = createApp(db, { origin }).listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address(); assert.ok(address && typeof address !== 'string')
    const req = (path: string, cookie = '', body?: object) => fetch(origin + ':' + address.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    try {
        const cookie = async (role: string, email: string) => { const r = await req('login/' + role, '', { email, password }); assert.equal(r.status, 200); return r.headers.get('set-cookie')!.split(';')[0] }
        const organizer = await cookie('organizer', 'org@example.test'), admin = await cookie('admin', 'admin@example.test')
        const event = { slug: 'practice', title: 'Practice Scrim', organizer: 'Club', format: 'open', capacity: 8 }
        assert.equal((await req('events/create', organizer, { ...event, capacity: 25 })).status, 400)
        const created = await req('events/create', organizer, event); assert.equal(created.status, 201)
        const { id } = await created.json() as { id: string }
        const settings = (capacity: number) => req('events/' + id + '/action', organizer, { action: 'event-settings', title: event.title, organizer: event.organizer, capacity })
        assert.equal((await settings(25)).status, 403)
        assert.equal((await req('organizer/verification', organizer, { action: 'start', method: 'manual', target: 'https://example.test/proof' })).status, 200)
        assert.equal((await req('organizer/verification', organizer, { action: 'request-review' })).status, 200)
        assert.equal((await req('admin/organizer-verification', admin, { target: org, decision: 'approve', note: 'Synthetic test proof' })).status, 200)
        assert.equal((await settings(26)).status, 400)
        assert.equal((await settings(25)).status, 200)
        const saved = await (await req('events/' + id, organizer)).json() as { slots: { capacity: number } }
        assert.equal(saved.slots.capacity, 25)
        assert.equal((await req('events/create', organizer, { ...event, slug: 'too-large', capacity: 26 })).status, 400)
        assert.equal((await req('events/create', organizer, { ...event, slug: 'max', capacity: 25 })).status, 201)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})
