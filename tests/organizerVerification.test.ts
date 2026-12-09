import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, openStore } from '../server/store.ts'
import { addOrganizerProfile } from '../server/organizerVerification.ts'

test('starter listings, DNS verification, manual review and revocation are server enforced', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1:4317', password = 'test-organizer-password'
    const org = addAccount(db, 'org@example.test', password, 'organizer')
    const manual = addAccount(db, 'manual@example.test', password, 'organizer')
    addAccount(db, 'admin@example.test', password, 'admin')
    addAccount(db, 'player@example.test', password, 'captain')
    addOrganizerProfile(db, org); addOrganizerProfile(db, manual)
    let publishedCode = ''
    const server = createApp(db, {
        origin, dns: async hostname => {
            assert.equal(hostname, '_scrimboard.club.example.com')
            return [[publishedCode.slice(0, 14), publishedCode.slice(14)]]
        }
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('No test listener.')
    const call = (path: string, cookie = '', body?: object) => fetch('http://127.0.0.1:' + addr.port + '/api/' + path,
        { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    async function sign(role: string, user: string) {
        const r = await call('login/' + role, '', { email: user + '@example.test', password })
        assert.equal(r.status, 200)
        return r.headers.get('set-cookie')!.split(';')[0]
    }
    try {
        const [organizer, reviewer, player, community] = await Promise.all([sign('organizer', 'org'), sign('admin', 'admin'), sign('player', 'player'), sign('organizer', 'manual')])
        const payload = { slug: 'practice', title: 'Practice scrim', organizer: 'Practice club', capacity: 8, format: 'open' }
        assert.equal((await call('events/create', organizer, { ...payload, capacity: 9 })).status, 400)
        const created = await call('events/create', organizer, payload)
        assert.equal(created.status, 201)
        const { id } = await created.json() as { id: string }
        assert.match(id, /^practice-[0-9a-f]{32}$/)
        assert.equal((await call('events', player)).status, 200)
        assert.deepEqual(await (await call('events', player)).json(), [])
        assert.equal((await (await call('events?event=' + id, player)).json() as unknown[]).length, 1)
        assert.equal((await (await call('events', organizer)).json() as unknown[]).length, 1)
        const act = (body: object, cookie = organizer) => call('events/' + id + '/action', cookie, body)
        assert.equal((await act({ action: 'set-listing', listed: true })).status, 403)
        assert.equal((await act({ action: 'event-settings', ...payload, capacity: 9 })).status, 403)
        assert.equal((await act({ action: 'fee', rupees: '100' })).status, 409)
        assert.equal((await call('admin/organizer-verification', organizer)).status, 403)
        assert.equal((await call('organizer/verification', player, { action: 'start', method: 'dns', target: 'club.example.com' })).status, 403)
        const dns = await call('organizer/verification', organizer, { action: 'start', method: 'dns', target: 'Club.Example.Com' })
        assert.equal(dns.status, 200)
        const info = await dns.json() as { proof: string }
        assert.equal((await call('organizer/verification', organizer, { action: 'check' })).status, 409)
        db.prepare('UPDATE organizer_profile SET checked=0 WHERE actor=?').run(org)
        publishedCode = info.proof
        assert.equal((await call('organizer/verification', organizer, { action: 'check' })).status, 200)
        assert.deepEqual(await (await call('events', player)).json(), [])
        assert.equal((await act({ action: 'set-listing', listed: true }, community)).status, 403)
        assert.equal((await act({ action: 'set-listing', listed: true })).status, 200)
        assert.equal((await (await call('events', player)).json() as unknown[]).length, 1)
        const publicEvent = await (await call('events/' + id, player)).json() as Record<string, unknown>
        assert.equal(publicEvent.verifiedOrganizer, true)
        assert.equal('proof' in publicEvent, false)
        assert.equal((await call('organizer/verification', community, { action: 'start', method: 'manual', target: 'https://www.youtube.com/@example' })).status, 200)
        assert.equal((await call('organizer/verification', community, { action: 'request-review' })).status, 200)
        assert.equal((await call('admin/organizer-verification', reviewer, { target: manual, decision: 'approve', note: 'Matched public page code.' })).status, 200)
        assert.equal((await call('admin/organizer-verification', reviewer, { target: org, decision: 'revoke', note: 'Group ownership changed.' })).status, 200)
        assert.deepEqual(await (await call('events', player)).json(), [])
        assert.equal((await act({ action: 'set-listing', listed: true })).status, 403)
        assert.equal((await call('events/create', organizer, { ...payload, slug: 'second' })).status, 201)
        assert.equal((await call('events/create', organizer, { ...payload, slug: 'third' })).status, 201)
        assert.equal((await call('events/create', organizer, { ...payload, slug: 'fourth' })).status, 400)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})
