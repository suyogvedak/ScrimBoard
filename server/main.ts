import { readFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { addAccount, addEvent, openStore, type Actor } from './store.ts'
import { resendMailer } from './accounts.ts'
import { bindFirebaseAccount, firebasePasswordAuth } from './firebaseAuth.ts'
import { createApp } from './http.ts'
import { tiers, type Tier } from '../src/domain.ts'
const location = resolve(process.env.SCRIM_DB ?? '.scrim-data/scrimboard.sqlite')
mkdirSync(dirname(location), { recursive: true, mode: 0o700 })
process.umask(0o077)
const db = openStore(location)
const [command, ...args] = process.argv.slice(2)
if (command === 'account') {
    const [kind, email] = args
    const secret = readFileSync(0, 'utf8').replace(/\r?\n$/, '')
    if (!kind || !email) throw Error('Usage: account <captain|organizer|admin> <email> (password from stdin)')
    console.log(addAccount(db, email, secret, kind as Actor['kind']))
    db.close()
} else if (command === 'organizer-invite') {
    throw Error('Organizer invites are no longer needed. Use /signup/organizer.')
} else if (command === 'firebase-account') {
    const [kind, email, uid] = args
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
    if (mailKey && !origin.startsWith('https://')) throw Error('Real email links require an HTTPS origin.')
    const mail = mailKey && mailFrom ? resendMailer(mailKey, mailFrom) : undefined
    const apiKey = process.env.SCRIM_FIREBASE_WEB_API_KEY?.trim()
    const firebase = apiKey ? firebasePasswordAuth(apiKey) : undefined
    const server = createApp(db, { origin, staticDir: resolve('dist'), mail, firebase })
    server.requestTimeout = 15000; server.headersTimeout = 10000
    server.listen(port, host, () => console.log('ScrimBoard workspace: ' + origin + '/workspace'))
} else { db.close(); throw Error('Use account, firebase-account, event, or serve.') }
