import { readFileSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { addAccount, addEvent, openStore, type Actor } from './store.ts'
import { resendMailer } from './accounts.ts'
import { bindFirebaseAccount, firebasePasswordAuth } from './firebaseAuth.ts'
import { connectStaff } from './postgresStaff.ts'
import { ensureStaffReference } from './staffReference.ts'
import { accountRole } from './portals.ts'
import { organizerProfile } from './organizerVerification.ts'
import { createApp } from './http.ts'
import { tiers, type Tier } from '../src/domain.ts'
const [command, ...args] = process.argv.slice(2)
const staffUrl = process.env.SCRIM_STAFF_DATABASE_URL?.trim()
const adminUrl = process.env.SCRIM_ADMIN_DATABASE_URL?.trim()
const apiKey = process.env.SCRIM_FIREBASE_WEB_API_KEY?.trim()
const organizerKey = process.env.SCRIM_ORGANIZER_FIREBASE_WEB_API_KEY?.trim()
const organizerProject = process.env.SCRIM_ORGANIZER_FIREBASE_PROJECT_ID?.trim()
const mailKey = process.env.SCRIM_MAIL_API_KEY?.trim(), mailFrom = process.env.SCRIM_MAIL_FROM?.trim()
const host = process.env.SCRIM_BIND ?? '127.0.0.1'
const port = Number(process.env.SCRIM_PORT ?? '4317')
if (command === 'serve' && (!Number.isInteger(port) || port < 1 || port > 65535)) throw Error('Set SCRIM_PORT to an integer from 1 to 65535.')
const origin = new URL(command === 'serve' ? (process.env.SCRIM_ORIGIN ?? `http://127.0.0.1:${port}`) : 'http://127.0.0.1:4317')
const loopback = (hostname: string) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(hostname)
if (adminUrl) {
    let url: URL
    try { url = new URL(adminUrl) } catch { throw Error('Set SCRIM_ADMIN_DATABASE_URL to a local PostgreSQL URL.') }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopback(url.hostname) || url.searchParams.has('host') || url.searchParams.has('hostaddr') || url.searchParams.has('service')) throw Error('SCRIM_ADMIN_DATABASE_URL must point to PostgreSQL on this computer.')
    if (adminUrl === staffUrl) throw Error('Use separate PostgreSQL databases for Admins and Organizers.')
}
const deployment = command === 'serve' && (process.env.SCRIM_DEPLOYMENT === '1' || process.env.NODE_ENV === 'production' || !loopback(origin.hostname) || !loopback(host))
if (command === 'serve') {
    if (origin.protocol !== 'https:' && (origin.protocol !== 'http:' || !loopback(origin.hostname) || !loopback(host) || deployment)) throw Error('Set SCRIM_ORIGIN to the public HTTPS URL for deployment.')
    if (Boolean(mailKey) !== Boolean(mailFrom)) throw Error('Configure both SCRIM_MAIL_API_KEY and SCRIM_MAIL_FROM, or neither.')
    if (Boolean(organizerKey) !== Boolean(organizerProject)) throw Error('Configure both Organizer Firebase settings, or neither.')
    if (organizerKey && organizerKey === apiKey) throw Error('The Organizer and Player Firebase Web API keys must be different.')
    if (organizerProject && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(organizerProject)) throw Error('Enter the exact Organizer Firebase project ID.')
    if (organizerKey && !staffUrl) throw Error('Organizer Firebase requires SCRIM_STAFF_DATABASE_URL.')
    if (deployment) {
        if (!staffUrl || !apiKey || (!organizerKey && !(mailKey && mailFrom))) throw Error('Deployment requires SCRIM_STAFF_DATABASE_URL, SCRIM_FIREBASE_WEB_API_KEY and either Organizer Firebase or an email sender.')
        if (!process.env.SCRIM_DB || !isAbsolute(process.env.SCRIM_DB)) throw Error('Set SCRIM_DB to an absolute file path on persistent storage for deployment.')
    }
}
const location = resolve(process.env.SCRIM_DB ?? '.scrim-data/scrimboard.sqlite')
mkdirSync(dirname(location), { recursive: true, mode: 0o700 })
process.umask(0o077)
const db = openStore(location)
if (command === 'staff-provision') {
    const [kind, inputEmail] = args
    if ((kind !== 'admin' && kind !== 'organizer') || !inputEmail) throw Error('Usage: staff-provision <organizer|admin> <email> (password from stdin)')
    const roleUrl = kind === 'admin' ? adminUrl : staffUrl
    if (!roleUrl) throw Error(kind === 'admin' ? 'Set SCRIM_ADMIN_DATABASE_URL in .env first.' : 'Set SCRIM_STAFF_DATABASE_URL in .env first.')
    const email = inputEmail.trim().toLowerCase()
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    const old = db.prepare('SELECT a.id,' + accountRole + ' AS kind FROM account a WHERE a.email=?').get(email)
    if (old && old.kind !== kind) throw Error('This email already belongs to a different ScrimBoard role.')
    const { staff, close } = connectStaff(roleUrl)
    try {
        await staff.migrate()
        const actor = await staff.create({ id: old ? String(old.id) : undefined, email, password, kind, ownerApproved: true })
        if (!actor) throw Error('This PostgreSQL account already exists.')
        ensureStaffReference(db, actor)
        const profile = kind === 'organizer' && old ? organizerProfile(db, actor.id) : undefined
        if (profile) await staff.query("UPDATE scrimboard.organizer_profile SET status=$2,method=$3,target=$4,proof=$5,expires=$6,checked=$7,note=$8 WHERE actor=$1", [actor.id, profile.status, profile.method, profile.target, profile.proof, profile.expires, profile.checked, profile.note])
        console.log('Staff account ready: ' + kind)
    } finally { await close(); db.close() }
} else if (command === 'account') {
    const [kind, email] = args
    const secret = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    if ((staffUrl || adminUrl) && kind !== 'captain') throw Error('Use staff-provision for PostgreSQL staff accounts.')
    if (!kind || !email) throw Error('Usage: account <captain|organizer|admin> <email> (password from stdin)')
    console.log(addAccount(db, email, secret, kind as Actor['kind']))
    db.close()
} else if (command === 'organizer-invite') {
    throw Error('Organizer invites are no longer needed. Use /signup/organizer.')
} else if (command === 'firebase-account') {
    const [kind, email, uid] = args
    if (staffUrl && kind === 'organizer') throw Error('Organizer accounts use PostgreSQL, not Firebase.')
    if ((kind !== 'captain' && kind !== 'organizer') || !email || !uid) throw Error('Usage: firebase-account <captain|organizer> <email> <Firebase UID>')
    console.log(bindFirebaseAccount(db, kind, email, uid))
    db.close()
} else if (command === 'event') {
    const [id, title, organizer, owner, format, capacity = '16'] = args
    const cap = Number(capacity)
    if (!id || !title || !organizer || !owner || (format !== 'open' && format !== 'tiered') || !Number.isInteger(cap) || cap < 2 || cap > 100) throw Error('Usage: event <slug> <title> <organizer name> <organizer account ID> <open|tiered> [capacity 2–100]')
    const allowed: Tier[] = format === 'open' ? ['Open'] : [...tiers]
    addEvent(db, { id, title, organizer, owner, tiers: allowed, state: { squads: [], matches: [], submissions: [], published: [], moves: [], publishedAt: null, capacity: cap } })
    console.log('Created event ' + id)
    db.close()
} else if (command === 'serve') {
    const mailer = mailKey && mailFrom ? resendMailer(mailKey, mailFrom) : undefined
    const mail = origin.protocol === 'https:' ? mailer : undefined
    const firebase = apiKey ? firebasePasswordAuth(apiKey) : undefined
    const organizerFirebase = organizerKey && organizerProject ? { project: organizerProject, auth: firebasePasswordAuth(organizerKey, fetch, organizerProject) } : undefined
    const connection = staffUrl ? connectStaff(staffUrl) : undefined
    const adminConnection = adminUrl ? connectStaff(adminUrl) : undefined
    try {
        if (connection) { await connection.staff.migrate(); if (adminConnection) await connection.staff.migrateExternalReviewers() }
        if (adminConnection) await adminConnection.staff.migrate()
    } catch (error) {
        console.error('PostgreSQL initialization:', error instanceof Error ? error.message : 'Unknown error');
        await Promise.all([connection?.close(), adminConnection?.close()]);
        db.close();
        throw Error('Could not initialize PostgreSQL accounts. Check both database URLs, services and permissions.');
    }
    const server = createApp(db, { origin: origin.origin, staticDir: resolve('dist'), mail, firebase, organizerFirebase, staff: connection?.staff, adminStaff: adminConnection?.staff, splitAdmin: true, staffMail: mailer, staffPostgresRequired: true })
    server.requestTimeout = 15000; server.headersTimeout = 10000
    server.listen(port, host, () => console.log('ScrimBoard workspace: ' + origin.origin + '/workspace'))
} else { db.close(); throw Error('Use account, firebase-account, event, or serve.') }
