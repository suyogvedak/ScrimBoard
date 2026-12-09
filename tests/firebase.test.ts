import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { addAccount, digest, openStore } from '../server/store.ts'
import { createApp } from '../server/http.ts'
import { bindFirebaseAccount, firebasePasswordAuth } from '../server/firebaseAuth.ts'

test('Firebase verifies email and UID; only locally assigned roles can sign in', async () => {
    const db = openStore(':memory:'), pw = 'synthetic-local-password'
    const player = addAccount(db, 'player@example.test', pw, 'captain')
    bindFirebaseAccount(db, 'organizer', 'staff@example.test', 'staff-id')
    bindFirebaseAccount(db, 'captain', 'player@example.test', 'player-id')
    addAccount(db, 'admin@example.test', pw, 'admin')
    const legacy = addAccount(db, 'legacy@example.test', pw, 'captain')
    const legacyToken = '7'.repeat(64)
    db.prepare('INSERT INTO session VALUES (?,?,?)').run(digest(legacyToken), legacy, Date.now() + 3_600_000)
    assert.throws(() => bindFirebaseAccount(db, 'organizer', 'admin@example.test', 'admin-id'))
    assert.throws(() => bindFirebaseAccount(db, 'captain', 'another@example.test', 'staff-id'))
    assert.equal(bindFirebaseAccount(db, 'captain', 'player@example.test', 'player-id'), player)
    assert.throws(() => bindFirebaseAccount(db, 'captain', 'player@example.test', 'different-id'))
    let verified = false, calls = 0, emails = 0, available = true, uidMismatch = false
    const firebase = firebasePasswordAuth('fake_testing_key_0123456789', async (input, opts) => {
        calls++
        const url = new URL(String(input))
        assert.equal(url.hostname, 'identitytoolkit.googleapis.com')
        if (!available) return Response.json({}, { status: 503 })
        const body = JSON.parse(String(opts?.body))
        if (url.pathname.endsWith(':signInWithPassword')) {
            if (body.password !== 'fake-firebase-password') return Response.json({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, { status: 400 })
            const id = body.email.split('@')[0] + '-id'
            return Response.json({ idToken: id, localId: id })
        }
        if (url.pathname.endsWith(':lookup')) {
            const prefix = body.idToken.replace('-id', '')
            return Response.json({ users: [{ localId: uidMismatch ? 'invalid-id' : body.idToken, email: prefix + '@example.test', emailVerified: prefix !== 'player' || verified }] })
        }
        assert.equal(body.requestType, 'VERIFY_EMAIL'); emails++; return Response.json({ email: 'player@example.test' })
    })
    const origin = 'http://127.0.0.1:4317'
    const server = createApp(db, { origin, firebase }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No test listener.')
    const call = (path: string, body?: object, cookie = '') => fetch('http://127.0.0.1:' + address.port + '/api/' + path, { headers: { Cookie: cookie, ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
    const enter = (portal: string, user: string, password = 'fake-firebase-password', sendVerification = false) => call('login/' + portal, { email: user + '@example.test', password, sendVerification })
    try {
        assert.equal(await (await call('session', undefined, 'scrim_session=' + legacyToken)).json(), null)
        assert.equal((await enter('player', 'player', pw)).status, 401)
        assert.equal((await enter('player', 'player')).status, 403)
        assert.equal((await enter('organizer', 'player', 'fake-firebase-password', true)).status, 401)
        assert.equal(emails, 0)
        const verify = await enter('player', 'player', 'fake-firebase-password', true)
        assert.equal(verify.status, 200)
        assert.equal(verify.headers.get('set-cookie'), null)
        assert.equal(emails, 1)
        verified = true
        assert.equal((await enter('player', 'legacy')).status, 401)
        assert.equal((await enter('organizer', 'staff')).status, 200)
        uidMismatch = true
        assert.equal((await enter('player', 'player')).status, 401)
        uidMismatch = false
        const r = await enter('player', 'player')
        assert.equal(r.status, 200)
        assert.match(r.headers.get('set-cookie')!, /HttpOnly.*Max-Age=3600/)
        const cookie = r.headers.get('set-cookie')!.split(';')[0]
        assert.deepEqual(await (await call('session', undefined, cookie)).json(), { email: 'player@example.test', kind: 'captain' })
        assert.equal((await call('admin/organizers', undefined, cookie)).status, 403)
        const beforeAdmin = calls
        assert.equal((await enter('admin', 'admin', pw)).status, 200)
        assert.equal((await enter('admin', 'staff')).status, 401)
        assert.equal(calls, beforeAdmin)
        available = false
        assert.equal((await enter('player', 'player')).status, 503)
        await call('logout', {}, cookie)
        assert.equal(await (await call('session', undefined, cookie)).json(), null)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})

test('public player and starter organizer signup, with no public admin signup', async () => {
    const db = openStore(':memory:'), origin = 'http://127.0.0.1:4317', password = 'synthetic-firebase-password'

    const people = new Map<string, { uid: string; email: string; verified: boolean }>()
    let sends = 0
    const firebase = firebasePasswordAuth('fake_testing_key_0123456789', async (input, opts) => {
        const action = new URL(String(input)).pathname.split(':')[1], body = JSON.parse(String(opts?.body))
        if (action === 'signUp') {
            if (people.has(body.email)) return Response.json({ error: { message: 'EMAIL_EXISTS' } }, { status: 400 })
            people.set(body.email, { uid: 'uid-' + body.email, email: body.email, verified: false })
        }
        if (action === 'signUp' || action === 'signInWithPassword') {
            const person = people.get(body.email)
            return person ? Response.json({ localId: person.uid, idToken: person.email }) : Response.json({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, { status: 400 })
        }
        if (action === 'lookup') {
            const p = people.get(body.idToken)!
            return Response.json({ users: [{ localId: p.uid, email: p.email, emailVerified: p.verified }] })
        }
        assert.equal(body.requestType, 'VERIFY_EMAIL'); sends++; return Response.json({})
    })
    const server = createApp(db, { origin, firebase }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No test listener.')
    const post = (path: string, email: string, code?: string) => fetch('http://127.0.0.1:' + address.port + '/api/' + path,
        { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, invite: code, role: 'admin' }) })
    try {
        assert.equal((await post('signup/admin', 'person@example.test')).status, 403)
        assert.equal(people.size, 0)
        assert.equal((await post('signup/player', 'player@example.test')).status, 201)
        assert.equal((await post('login/player', 'player@example.test')).status, 403)
        people.get('player@example.test')!.verified = true
        assert.equal((await post('login/player', 'player@example.test')).status, 200)
        assert.equal((await post('login/admin', 'player@example.test')).status, 401)
        assert.equal((await post('signup/organizer', 'staff@example.test')).status, 201)
        assert.equal((await post('login/organizer', 'staff@example.test')).status, 403)
        assert.equal((await post('signup/organizer', 'staff@example.test')).status, 409)
        people.get('staff@example.test')!.verified = true
        assert.equal((await post('login/organizer', 'staff@example.test')).status, 200)
        assert.equal((await post('login/player', 'staff@example.test')).status, 401)
        assert.equal(sends, 2)
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); db.close() }
})
