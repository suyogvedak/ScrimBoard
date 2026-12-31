import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { addAccount, openStore } from '../server/store.ts'
import { REQUIRED_PLAYERS, MAX_ROSTER_PLAYERS, register, type DB, type Squad } from '../src/domain.ts'
import { updateRoster, slots } from '../src/teams.ts'

const players = (base: number, n: number) => Array.from({ length: n }, (_, i) => ({ name: 'IGN ' + i, uid: String(base + i), verified: false }))
const empty = (): DB => ({ capacity: 25, squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null })
test('four required, optional fifth, duplicate reserve rejected, and roster edits reset verification', () => {
    const four = players(90001200, REQUIRED_PLAYERS), five = players(90003400, MAX_ROSTER_PLAYERS)
    let db = register(empty(), 'one', 'Falcons', four)
    db = register(db, 'two', 'Hawks', five)
    assert.deepEqual(slots(db), { filled: 2, capacity: 25 })
    assert.equal(db.squads[1].players.length, 5)
    assert.throws(() => register(db, 'short', 'Short', players(91000000, 3)), /four required/)
    assert.throws(() => register(db, 'long', 'Long', players(91000000, 6)), /four required/)
    assert.throws(() => register(db, 'partial', 'Partial', [...players(91000000, 4), { name: '', uid: '123456', verified: false }]), /optional substitute/)
    assert.throws(() => register(db, 'dupe', 'Duplicate', [...players(91000000, 4), five[4]]), /UID is already/)
    assert.throws(() => register(db, 'selfdupe', 'Duplicate', [...players(91000000, 4), players(91000000, 4)[0]]), /UID is already/)
    db = { ...db, squads: db.squads.map(s => ({ ...s, verified: true, checked: true, players: s.players.map(p => ({ ...p, verified: true })) })) }
    const withFifth = updateRoster(db, 'one', 'Falcons', [...four, ...players(92000000, 1)])
    assert.equal(withFifth.squads[0].players.length, 5); assert.equal(withFifth.squads[0].checked, false); assert.equal(withFifth.squads[0].verified, false)
    const withoutFifth = updateRoster(db, 'two', 'Hawks', five.slice(0, 4))
    assert.equal(withoutFifth.squads[1].players.length, 4); assert.equal(withoutFifth.squads[1].checked, false); assert.equal(withoutFifth.squads[1].verified, false)
    assert.equal(updateRoster(db, 'two', 'Hawks', five).squads[1].verified, true)
})
test('registration API supports a reserve and existing four-player squads without extra slots', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1', pw = 'synthetic-substitute-password'
    const orgId = addAccount(db, 'org@example.test', pw, 'organizer')
    const a = addAccount(db, 'a@example.test', pw, 'captain')
    const b = addAccount(db, 'b@example.test', pw, 'captain')
    addAccount(db, 'c@example.test', pw, 'captain')
    const server = createApp(db, { origin }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string')
    const req = (path: string, cookie = '', body?: object) => fetch(origin + ':' + addr.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const check = async (r: Response, status = 200) => { assert.equal(r.status, status, await r.clone().text()); return r }
    const login = async (role: string, email: string) => { const r = await check(await req('login/' + role, '', { email, password: pw })); return r.headers.get('set-cookie')!.split(';')[0] }
    try {
        const [org, ca, cb, cc] = await Promise.all([login('organizer', 'org@example.test'), login('player', 'a@example.test'), login('player', 'b@example.test'), login('player', 'c@example.test')])
        const event = await (await check(await req('events/create', org, { slug: 'substitute', title: 'Substitute test', organizer: 'Club', capacity: 25, format: 'open' }), 201)).json() as { id: string }
        const path = 'events/' + event.id, act = (cookie: string, body: object) => req(path + '/action', cookie, body)
        const four = players(90010000, 4), five = players(90020000, 5)
        await check(await act(ca, { action: 'register', name: 'Falcons', players: four }))
        await check(await act(cb, { action: 'register', name: 'Hawks', players: five }))
        await check(await act(cc, { action: 'register', name: 'Too few', players: players(90030000, 3) }), 400)
        await check(await act(cc, { action: 'register', name: 'Too many', players: players(90030000, 6) }), 400)
        await check(await act(cc, { action: 'register', name: 'Incomplete', players: [...players(90030000, 4), { name: 'Reserve', uid: '' }] }), 409)
        await check(await act(cc, { action: 'register', name: 'Duplicate reserve', players: [...players(90030000, 4), five[4]] }), 409)
        for (const [id, cookie] of [[a, ca], [b, cb]]) { await check(await act(org, { action: 'verify', squad: id })); await check(await act(cookie, { action: 'check-in' })) }
        const details = async () => await (await check(await req(path + '/workspace', org))).json() as { squads: Squad[]; event: { slots: { filled: number; capacity: number } } }
        assert.equal((await details()).squads.find(s => s.id === b)?.players.length, 5)
        await check(await act(org, { action: 'edit', squad: b, name: 'Hawks', players: five.slice(0, 4) }))
        await check(await act(org, { action: 'edit', squad: a, name: 'Falcons', players: [...four, ...players(90040000, 1)] }))
        const after = await details(); assert.deepEqual(after.event.slots, { filled: 2, capacity: 25 })
        assert.equal(after.squads.find(s => s.id === a)?.players.length, 5)
        assert.equal(after.squads.find(s => s.id === b)?.players.length, 4)
        assert.ok(after.squads.every(s => !s.verified && !s.checked))
        const publicData = await (await check(await req(path))).text()
        assert.ok(!publicData.includes(five[0].uid))
        assert.ok(orgId)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})
