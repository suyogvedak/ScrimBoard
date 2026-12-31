import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/http.ts'
import { openStore } from '../server/store.ts'
import { staffQueries, type PgQuery } from '../server/postgresStaff.ts'
import type { FirebaseAuth } from '../server/firebaseAuth.ts'

const engine = process.env.SCRIM_TEST_PGLITE_MODULE
test('separate databases: only local Admin can review a Neon Organizer, with audit and isolated sessions', { skip: !engine }, async () => {
    const { PGlite } = await import(engine!)
    const cloud = new PGlite(), local = new PGlite(), db = openStore(':memory:')
    const connect = (pg: any) => staffQueries({ query: (s: string, v?: unknown[]) => s.includes('CREATE SCHEMA IF NOT EXISTS') ? pg.exec(s) : pg.query(s, v) } as PgQuery)
    const staff = connect(cloud), adminStaff = connect(local)
    await staff.migrate(); await staff.migrateExternalReviewers(); await adminStaff.migrate()
    const pw = 'synthetic-split-password-2026', orgEmail = 'org@example.test', adminEmail = 'local-admin@example.test'
    const localAdmin = await adminStaff.create({ email: adminEmail, password: pw, kind: 'admin', ownerApproved: true })
    assert.ok(localAdmin)
    const bogusCloudAdmin = await staff.create({ email: 'cloud-admin@example.test', password: pw, kind: 'admin', ownerApproved: true }); assert.ok(bogusCloudAdmin)
    const oldCloudToken = await staff.startSession(bogusCloudAdmin)
    const bogusLocalOrg = await adminStaff.create({ email: 'local-org@example.test', password: pw, kind: 'organizer', ownerApproved: true }); assert.ok(bogusLocalOrg)
    const localOrgToken = await adminStaff.startSession(bogusLocalOrg)
    const identity = (email: string) => ({ uid: 'uid-' + email, email, verified: true, sendVerification: async () => { } })
    const orgAuth: FirebaseAuth = { authenticate: async (e, p) => e === orgEmail && p === pw ? identity(e) : null, register: async () => null }
    const playerAuth: FirebaseAuth = { authenticate: async (e, p) => e === 'player@example.test' && p === pw ? identity(e) : null, register: async () => null }
    const origin = 'http://127.0.0.1'
    const app = createApp(db, { origin, staff, adminStaff, splitAdmin: true, staffPostgresRequired: true, firebase: playerAuth, organizerFirebase: { project: 'synthetic-organizers', auth: orgAuth } }).listen(0, '127.0.0.1')
    await once(app, 'listening')
    try {
        const address = app.address(); assert.ok(address && typeof address !== 'string')
        const base = origin + ':' + address.port + '/api/'
        const call = (path: string, cookie = '', body?: object) => fetch(base + path, { headers: { Cookie: cookie, ...(body ? { origin, 'Content-Type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
        const login = (role: string, email: string) => call('login/' + role, '', { email, password: pw })
        const cookie = async (role: string, email: string) => { const r = await login(role, email); assert.equal(r.status, 200, await r.clone().text()); return r.headers.get('set-cookie')!.split(';')[0] }
        assert.equal((await login('admin', 'cloud-admin@example.test')).status, 401)
        assert.equal((await login('organizer', 'local-org@example.test')).status, 401)
        assert.equal((await login('organizer', adminEmail)).status, 401)
        const admin = await cookie('admin', adminEmail), org = await cookie('organizer', orgEmail), player = await cookie('player', 'player@example.test')
        assert.match(admin, /=admin\./); assert.match(org, /=staff\./)
        assert.equal(await staff.hasEmail(adminEmail), false)
        assert.equal(await adminStaff.hasEmail(orgEmail), false)
        assert.equal((await call('admin/organizer-verification', 'scrim_session=' + oldCloudToken)).status, 401)
        assert.equal((await call('admin/organizer-verification', 'scrim_session=admin.' + localOrgToken.slice(6))).status, 401)
        assert.equal((await call('admin/organizer-verification', org)).status, 403)
        assert.equal((await call('admin/organizer-verification', player)).status, 403)
        assert.equal((await call('signup/admin', '', { email: 'fake@example.test', password: pw })).status, 403)
        assert.equal((await call('events/create', org, { slug: 'split-test', title: 'Split test', organizer: 'Test club', capacity: 4, format: 'open' })).status, 201)
        assert.equal((await call('organizer/verification', org, { action: 'start', method: 'manual', target: 'https://example.test/public-proof' })).status, 200)
        assert.equal((await call('organizer/verification', org, { action: 'request-review' })).status, 200)
        const queue = await (await call('admin/organizer-verification', admin)).json() as { actor: string; email: string; status: string }[]
        assert.equal(queue.length, 1); assert.equal(queue[0].email, orgEmail)
        assert.equal((await call('admin/organizer-verification', admin, { target: queue[0].actor, decision: 'approve', note: 'Synthetic proof verified locally.' })).status, 200)
        assert.equal((await (await call('organizer/verification', org)).json() as { status: string }).status, 'verified')
        const audit = await staff.query('SELECT reviewer,decision FROM scrimboard.organizer_review_log')
        assert.equal(audit.rows[0].reviewer, localAdmin.id); assert.equal(audit.rows[0].decision, 'approve')
        const events = await (await call('events', org)).json() as { id: string }[]
        assert.equal((await call('events/' + events[0].id + '/action', org, { action: 'set-listing', listed: true })).status, 200)
        assert.equal((await (await call('events', player)).json() as unknown[]).length, 1)
        assert.equal((await (await call('events')).json() as unknown[]).length, 1)
        assert.equal((await call('logout', admin, {})).status, 200)
        assert.equal((await call('admin/organizer-verification', admin)).status, 401)
        assert.equal((await call('organizer/verification', org)).status, 200)
    } finally { app.closeAllConnections(); await new Promise<void>(res => app.close(() => res())); db.close(); await Promise.all([cloud.close(), local.close()]) }
})
