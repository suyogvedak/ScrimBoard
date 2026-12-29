import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, addEvent, openStore } from '../server/store.ts'
import type { DB, Submission } from '../src/domain.ts'
const proof = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIgoAAAAASUVORK5CYII='
test('match score corrections are atomic, audited, match-scoped and remain private until publication', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1', password = 'synthetic-result-correction-test'
    const owner = addAccount(db, 'owner@example.test', password, 'organizer')
    addAccount(db, 'outside@example.test', password, 'organizer')
    const a = addAccount(db, 'a@example.test', password, 'captain'), b = addAccount(db, 'b@example.test', password, 'captain')
    const event = 'practice', match = 'm1', match2 = 'm2'
    const roster = (n: number) => Array.from({ length: 4 }, (_, i) => ({ name: 'Test ' + i, uid: String(n + i), verified: true }))
    const state: DB = { capacity: 25, squads: [{ id: a, name: 'Falcons', tier: 'Open', players: roster(90010000), checked: true, verified: true }, { id: b, name: 'Hawks', tier: 'Open', players: roster(90020000), checked: true, verified: true }], matches: [{ id: match, title: 'Match 1', map: 'Erangel', tier: 'Open', time: 'Today', status: 'Scheduled' }, { id: match2, title: 'Match 2', map: 'Miramar', tier: 'Open', time: 'Tomorrow', status: 'Scheduled' }], submissions: [], published: [], moves: [], publishedAt: null }
    addEvent(db, { id: event, title: 'Practice', organizer: 'Club', owner, tiers: ['Open'], state })
    const server = createApp(db, { origin }).listen(0, '127.0.0.1'); await once(server, 'listening')
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string')
    const req = (path: string, cookie = '', body?: object) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const check = async (r: Response, status = 200) => { assert.equal(r.status, status, await r.clone().text()); return r }
    const login = async (role: string, email: string) => { const r = await check(await req('login/' + role, '', { email, password })); return r.headers.get('set-cookie')!.split(';')[0] }
    const path = 'events/' + event, act = (cookie: string, body: object) => req(path + '/action', cookie, body)
    try {
        const [org, outside, ca, cb] = await Promise.all([login('organizer', 'owner@example.test'), login('organizer', 'outside@example.test'), login('player', 'a@example.test'), login('player', 'b@example.test')])
        await check(await act(ca, { action: 'submit', match, place: 1, finishes: 3, proof }))
        await check(await act(cb, { action: 'submit', match, place: 2, finishes: 5, proof }))
        await check(await act(ca, { action: 'submit', match: match2, place: 1, finishes: 2, proof }))
        const rows = async () => ((await (await check(await req(path + '/workspace', org))).json()) as { submissions: Submission[] }).submissions
        const first = (await rows()).find(r => r.match === match && r.squad === a)!, second = (await rows()).find(r => r.match === match && r.squad === b)!, other = (await rows()).find(r => r.match === match2)!
        await check(await act(org, { action: 'start-match', match }))
        await check(await act(org, { action: 'end-match', match }))
        for (const r of [first, second]) await check(await act(org, { action: 'review', result: r.id, decision: 'Approved' }))
        await check(await act(org, { action: 'publish' }))
        const get = async () => await (await check(await req(path))).json() as { matchStandings: Record<string, { scored: { id: string; place: number; positions: number; finishes: number; total: number }[] }>; standings: { Open: { scored: { id: string; total: number }[] } } }
        assert.equal((await get()).matchStandings[match].scored.find(r => r.id === a)?.total, 13)
        const change = (r: Submission, place: number, finishes: number, state = r.state) => ({ id: r.id, expectedPlace: r.place, expectedFinishes: r.finishes, expectedState: state, place, finishes })
        const command = { action: 'correct-results', match, reason: 'Corrected from result screenshot', changes: [change(first, 2, 6, 'Approved'), change(second, 1, 5, 'Approved')] }
        await check(await act(ca, command), 403); await check(await act(outside, command), 403)
        await check(await act(org, { ...command, changes: [command.changes[0]] }), 409)
        await check(await act(org, { ...command, changes: [change(first, 26, 6, 'Approved')] }), 400)
        await check(await act(org, { ...command, changes: [change(other, 3, 1)] }), 404)
        await check(await act(org, { ...command, reason: '' }), 400)
        await check(await act(org, command))
        await check(await act(org, command), 409)
        assert.equal((await rows()).find(r => r.id === first.id)?.place, 2)
        assert.equal((await get()).matchStandings[match].scored.find(r => r.id === a)?.total, 13)
        assert.equal((await check(await req(path + '/proof/' + first.id, org))).headers.get('content-type'), 'image/png')
        await check(await act(org, { action: 'publish' }))
        const published = await get()
        const row = published.matchStandings[match].scored.find(r => r.id === a)!
        assert.deepEqual({ place: row.place, positions: row.positions, finishes: row.finishes, total: row.total }, { place: 2, positions: 6, finishes: 6, total: 12 })
        assert.equal(published.matchStandings[match].scored.find(r => r.id === b)?.total, 15)
        assert.equal(published.standings.Open.scored.find(r => r.id === a)?.total, 12)
        assert.deepEqual(published.matchStandings[match2].scored, [])
        const audit = db.prepare("SELECT target FROM audit WHERE action='correct-results'").get()
        const trace = JSON.parse(String(audit?.target))
        assert.equal(trace.changes.length, 2); assert.equal(trace.changes[0].from.place, 1); assert.equal(trace.changes[0].to.place, 2)
        await check(await act(org, { action: 'correct-results', match: match2, reason: 'Fix pending finishes', changes: [change(other, 1, 4)] }))
        assert.equal((await rows()).find(r => r.id === other.id)?.state, 'Pending')
        await check(await act(org, { action: 'publish' })); assert.deepEqual((await get()).matchStandings[match2].scored, [])
        await check(await act(org, { action: 'review', result: other.id, decision: 'Approved' }))
        await check(await act(org, { action: 'publish' })); assert.equal((await get()).matchStandings[match2].scored[0].total, 14)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})
