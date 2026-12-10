import { readFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { addAccount, addEvent, openStore, type Actor } from './store.ts'
import { resendMailer } from './accounts.ts'
import { bindFirebaseAccount, firebasePasswordAuth } from './firebaseAuth.ts'
import { connectStaff } from './postgresStaff.ts'
import { ensureStaffReference } from './staffReference.ts'
import { accountRole } from './portals.ts'
import { organizerProfile } from './organizerVerification.ts'
import { createApp } from './http.ts'
import { tiers, type Tier } from '../src/domain.ts'
const location = resolve(process.env.SCRIM_DB ?? '.scrim-data/scrimboard.sqlite')
mkdirSync(dirname(location), { recursive: true, mode: 0o700 })
process.umask(0o077)
const db = openStore(location)
const [command, ...args] = process.argv.slice(2)
const staffUrl = process.env.SCRIM_STAFF_DATABASE_URL?.trim()
if (command === 'staff-provision') {
    if (!staffUrl) throw Error('Set SCRIM_STAFF_DATABASE_URL in .env first.')
    const [kind, inputEmail] = args
    if ((kind !== 'admin' && kind !== 'organizer') || !inputEmail) throw Error('Usage: staff-provision <organizer|admin> <email> (password from stdin)')
    const email = inputEmail.trim().toLowerCase()
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    const old = db.prepare('SELECT a.id,' + accountRole + ' AS kind FROM account a WHERE a.email=?').get(email)
    if (old && old.kind !== kind) throw Error('This email already belongs to a different ScrimBoard role.')
    const { staff, close } = connectStaff(staffUrl)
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
    if (staffUrl && kind !== 'captain') throw Error('Use staff-provision for PostgreSQL staff accounts.')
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
    const origin = new URL(process.env.SCRIM_ORIGIN ?? 'http://127.0.0.1:4317').origin
    const host = process.env.SCRIM_BIND ?? '127.0.0.1'
    const port = Number(process.env.SCRIM_PORT ?? '4317')
    if (!origin.startsWith('https://') && (!['127.0.0.1', 'localhost'].includes(new URL(origin).hostname) || host !== '127.0.0.1')) throw Error('An HTTPS origin is required outside local testing.')
    const mailKey = process.env.SCRIM_MAIL_API_KEY, mailFrom = process.env.SCRIM_MAIL_FROM
    if (Boolean(mailKey) !== Boolean(mailFrom)) throw Error('Configure both SCRIM_MAIL_API_KEY and SCRIM_MAIL_FROM, or neither.')
    if (mailKey && !origin.startsWith('https://') && !staffUrl) throw Error('Real email links require an HTTPS origin.')
    const mailer = mailKey && mailFrom ? resendMailer(mailKey, mailFrom) : undefined
    const mail = origin.startsWith('https://') ? mailer : undefined
    const apiKey = process.env.SCRIM_FIREBASE_WEB_API_KEY?.trim()
    const firebase = apiKey ? firebasePasswordAuth(apiKey) : undefined
    const connection = staffUrl ? connectStaff(staffUrl) : undefined
    if (connection) { try { await connection.staff.migrate() } catch { await connection.close(); db.close(); throw Error('Could not initialize PostgreSQL staff accounts. Check the database URL, database service and permissions.') } }
    const server = createApp(db, { origin, staticDir: resolve('dist'), mail, firebase, staff: connection?.staff, staffMail: mailer })
    server.requestTimeout = 15000; server.headersTimeout = 10000
    server.listen(port, host, () => console.log('ScrimBoard workspace: ' + origin + '/workspace'))
} else { db.close(); throw Error('Use account, firebase-account, event, or serve.') }
