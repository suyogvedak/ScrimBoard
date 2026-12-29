import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, openStore } from '../server/store.ts'
import type { DB } from '../src/domain.ts'
const proof = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIgoAAAAASUVORK5CYII='
test('match management enforces one-way lifecycle without breaking scores and streams', async () => {
    const db = openStore(':memory:'), password = 'synthetic-password-edit-match', origin = 'http://127.0.0.1'
    const organizerId = addAccount(db, 'owner@example.test', password, 'organizer')
    const captainId = addAccount(db, 'captain@example.test', password, 'captain')
    addAccount(db, 'outside@example.test', password, 'organizer')
    addAccount(db, 'admin@example.test', password, 'admin')
    const app = createApp(db, { origin }).listen(0, '127.0.0.1')
    await once(app, 'listening')
    const addr = app.address(); assert.ok(addr && typeof addr !== 'string')
    const request = (path: string, cookie = '', body?: object) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const check = async (r: Response, status = 200) => { assert.equal(r.status, status, await r.clone().text()); return r }
    const login = async (role: string, email: string) => { const r = await check(await request('login/' + role, '', { email, password })); return r.headers.get('set-cookie')!.split(';')[0] }
    try {
        const [org, cap, outside, admin] = await Promise.all([login('organizer', 'owner@example.test'), login('player', 'captain@example.test'), login('organizer', 'outside@example.test'), login('admin', 'admin@example.test')])
        const payload = { slug: 'test-edit', title: 'Test Match Edit', organizer: 'Club', capacity: 25, format: 'tiered' }
        const event = await (await check(await request('events/create', org, payload), 201)).json() as { id: string }
        const path = 'events/' + event.id, act = (cookie: string, body: object) => request(path + '/action', cookie, body)
        const details = async () => await (await check(await request(path))).json() as { matches: DB['matches']; standings: Record<string, { scored: { total: number }[] }> }
        await check(await act(org, { action: 'add-match', title: 'Practice 1', map: 'Erangel', time: 'Today', tier: 'T3' }))
        const id = (await details()).matches[0].id
        const edit = { action: 'update-match', match: id, title: 'Practice 1 revised', map: 'Miramar', time: 'Tomorrow 8 PM', tier: 'T2', status: 'Scheduled' }
        await check(await act(outside, edit), 403); await check(await act(cap, edit), 403); await check(await act(admin, edit), 403)
        await check(await act(org, { ...edit, match: 'not-present' }), 404)
        await check(await act(org, { ...edit, tier: 'Unknown' }), 400)
        await check(await act(org, { ...edit, title: ' ' }), 400)
        await check(await act(org, edit))
        let match = (await details()).matches[0]
        assert.deepEqual(match, { id, title: edit.title, map: edit.map, time: edit.time, tier: 'T2', status: 'Scheduled' })
        // Restore intended lobby before any room is released or play begins.
        await check(await act(org, { ...edit, tier: 'T3' }))
        await check(await act(org, { action: 'stream', match: id, url: 'https://youtu.be/abcdefghijk', status: 'Scheduled' }))
        const players = Array.from({ length: 4 }, (_, i) => ({ name: 'Test ' + i, uid: String(90001234 + i) }))
        await check(await act(cap, { action: 'register', name: 'Falcons', players }))
        await check(await act(org, { action: 'verify', squad: captainId }))
        await check(await act(cap, { action: 'check-in' }))
        await check(await act(org, { action: 'release-room', match: id, roomCode: '123456', roomPassword: 'SyntheticRoom' }))
        await check(await act(org, { ...edit, tier: 'T2' }), 409)
        await check(await act(org, { ...edit, tier: 'T3', time: 'Tonight 9 PM' }))
        const start = { action: 'start-match', match: id }, end = { action: 'end-match', match: id }
        await check(await act(org, end), 409)
        await check(await act(org, { ...edit, tier: 'T3', status: 'Live' }), 409)
        await check(await act(org, { action: 'stream', match: id, url: 'https://youtu.be/abcdefghijk', status: 'Live' }), 409)
        for (const s of [outside, cap, admin]) await check(await act(s, start), 403)
        await check(await act(org, start))
        assert.equal((await details()).matches[0].status, 'Live')
        await check(await act(org, start), 409)
        await check(await act(org, { ...edit, tier: 'T3', title: 'Forbidden change' }), 409)
        await check(await act(org, { action: 'stream', match: id, url: 'https://youtu.be/abcdefghijk', status: 'Scheduled' }), 409)
        assert.equal((await (await check(await request(path + '/room/' + id, cap))).json() as { roomPassword: string }).roomPassword, 'SyntheticRoom')
        for (const s of [outside, cap, admin]) await check(await act(s, end), 403)
        await check(await act(org, end))
        await check(await request(path + '/room/' + id, cap), 404)
        await check(await act(org, { action: 'release-room', match: id, roomCode: '123456', roomPassword: 'SyntheticRoom' }), 409)
        await check(await act(org, start), 409)
        await check(await act(org, end), 409)
        await check(await act(org, { ...edit, tier: 'T3', title: 'Forbidden change', status: 'Scheduled' }), 409)
        await check(await act(org, { action: 'stream', match: id, url: 'https://youtu.be/abcdefghijk', status: 'Replay' }), 409)
        await check(await act(org, { action: 'stream', match: id, url: 'https://youtu.be/abcdefghijk' }))
        await check(await act(cap, { action: 'submit', match: id, place: 1, finishes: 3, proof }))
        const work = await (await check(await request(path + '/workspace', org))).json() as { submissions: DB['submissions'] }
        await check(await act(org, { action: 'review', result: work.submissions[0].id, decision: 'Approved' }))
        await check(await act(org, { action: 'publish' }))
        match = (await details()).matches[0]
        assert.equal(match.id, id); assert.equal(match.title, edit.title); assert.equal(match.time, 'Tonight 9 PM'); assert.equal(match.tier, 'T3'); assert.equal(match.status, 'Ended'); assert.equal(match.stream, 'abcdefghijk')
        assert.equal((await details()).standings.T3.scored[0].total, 13)
        assert.deepEqual((await details()).standings.T2.scored, [])
        assert.ok(db.prepare("SELECT 1 FROM audit WHERE event_id=? AND actor=? AND action='update-match' AND target=?").get(event.id, organizerId, id))
    } finally { app.closeAllConnections(); await new Promise<void>(r => app.close(() => r())); db.close() }
})
