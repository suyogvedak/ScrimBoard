import { randomBytes } from 'node:crypto'
import { addAccount, digest, tx, verifyPassword, type Store } from './store.ts'
import { accountRole } from './portals.ts'
import { addOrganizerProfile } from './organizerVerification.ts'

export type FirebaseIdentity = { uid: string; email: string; verified: boolean }
export type FirebaseAuth = {
    authenticate(email: string, password: string): Promise<FirebaseCredential | null>
    register(email: string, password: string): Promise<FirebaseCredential | null>
    requestPasswordReset?(email: string): Promise<void>
}
type FirebaseCredential = FirebaseIdentity & { sendVerification: () => Promise<void> }
type ProviderReply = {
    idToken?: unknown
    localId?: unknown
    users?: { localId?: unknown; email?: unknown; disabled?: unknown; emailVerified?: unknown }[]
    error?: { message?: unknown }
}
export function firebasePasswordAuth(apiKey: string, fetcher: typeof fetch = fetch, projectId?: string): FirebaseAuth {
    if (!/^[\w-]{20,128}$/.test(apiKey)) throw Error('SCRIM_FIREBASE_WEB_API_KEY is not a Firebase Web API key.')
    async function call(method: string, body: object) {
        const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:' + method)
        url.searchParams.set('key', apiKey)
        const r = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000), redirect: 'error' })
        const data = await r.json() as ProviderReply
        if (!r.ok) {
            if ((r.status === 400 || r.status === 403) && typeof data?.error?.message === 'string' && /^(?:INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND|INVALID_PASSWORD|USER_DISABLED|MISSING_PASSWORD|INVALID_ID_TOKEN|TOKEN_EXPIRED|EMAIL_EXISTS|INVALID_EMAIL|WEAK_PASSWORD)$/.test(data.error.message)) return null
            throw Error('Firebase request failed.')
        }
        return data
    }
    async function credentials(method: 'signInWithPassword' | 'signUp', email: string, password: string) {
        const auth = await call(method, { email, password, returnSecureToken: true })
        if (!auth) return null
        if (typeof auth.idToken !== 'string' || typeof auth.localId !== 'string') throw Error('Unexpected Firebase response.')
        const { idToken, localId } = auth
        // Only inspect tokens returned to this server by Firebase over HTTPS.
        // No caller-provided JWT is trusted; Firebase lookup checks the actual token.
        if (projectId) {
            let claims: { aud?: unknown; iss?: unknown; sub?: unknown }
            try { claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()) } catch { throw Error('Unexpected Firebase token.') }
            if (claims.aud !== projectId || claims.iss !== 'https://securetoken.google.com/' + projectId || claims.sub !== localId) throw Error('Wrong Firebase project.')
        }
        const account = (await call('lookup', { idToken }))?.users?.[0]
        if (!account || account.localId !== localId || typeof account.email !== 'string' || account.disabled === true) return null
        return {
            uid: account.localId, email: account.email.toLowerCase(), verified: account.emailVerified === true, sendVerification: async () => {
                if (!await call('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken })) throw Error('Could not request verification.')
            }
        }
    }
    return { authenticate: (email, password) => credentials('signInWithPassword', email, password), register: (email, password) => credentials('signUp', email, password), requestPasswordReset: async (email) => { await call('sendOobCode', { requestType: 'PASSWORD_RESET', email }) } }
}

// Keep reset quotas separate from login attempts so recovery requests cannot
// lock a player out of sign-in. Return the same public response when throttled.
export function allowFirebasePlayerReset(db: Store, ip: string, email: string, now = Date.now(), scope: 'player' | 'organizer' = 'player') {
    return tx(db, () => {
        const prefix = scope === 'organizer' ? 'organizer-firebase-reset:' : 'firebase-reset:'
        const buckets = [[prefix + 'ip:' + digest(ip), 20], [prefix + 'email:' + digest(email), 3]] as const
        db.prepare('DELETE FROM account_attempt WHERE expires<=?').run(now)
        for (const [key, limit] of buckets) {
            if (Number(db.prepare('SELECT hits FROM account_attempt WHERE bucket=?').get(key)?.hits ?? 0) >= limit) return false
        }
        for (const [key] of buckets) {
            db.prepare('INSERT INTO account_attempt VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1').run(key, 1, now + 900_000)
        }
        return true
    })
}

export function bindFirebaseAccount(db: Store, kind: 'captain' | 'organizer', email: string, uid: string) {
    email = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !uid || uid.length > 128 || /[\s\x00-\x1f]/.test(uid)) throw Error('Enter the Firebase email and exact UID.')
    return tx(db, () => {
        const existing = db.prepare(`SELECT a.id,${accountRole} AS kind FROM account a WHERE a.email=?`).get(email)
        if (existing && existing.kind !== kind) throw Error('That email already has a different ScrimBoard role.')
        const bound = db.prepare('SELECT actor FROM firebase_account WHERE uid=?').get(uid)
        if (bound && bound.actor !== existing?.id) throw Error('That Firebase UID is linked to a different account.')
        const id = existing ? String(existing.id) : addAccount(db, email, randomBytes(32).toString('hex'), kind)
        const old = db.prepare('SELECT uid FROM firebase_account WHERE actor=?').get(id)
        if (old && old.uid !== uid) throw Error('That account already has a different Firebase UID.')
        if (!old) {
            db.prepare('INSERT INTO firebase_account VALUES (?,?)').run(id, uid)
            db.prepare('DELETE FROM session WHERE actor=?').run(id)
            db.prepare('DELETE FROM account_link WHERE actor=? OR email=?').run(id, email)
        }
        return id
    })
}

export function registerFirebaseIdentity(db: Store, role: 'captain' | 'organizer', identity: FirebaseIdentity) {
    return tx(db, () => {
        if (db.prepare('SELECT id FROM account WHERE email=?').get(identity.email)) return false
        const id = addAccount(db, identity.email, randomBytes(32).toString('hex'), role)
        db.prepare('INSERT INTO firebase_account VALUES (?,?)').run(id, identity.uid)
        if (role === 'organizer') addOrganizerProfile(db, id)
        return true
    })
}

type PlayerAccount = { id: string; email: string; kind: 'captain' }

// The provider has authenticated the submitted password. A returning account is
// matched by both its existing UID and email, not by email alone. Only a verified
// Firebase account with no conflicting local record can create a new profile.
export function resolveFirebasePlayer(db: Store, identity: FirebaseIdentity, password: string, createProfile: boolean): { actor?: PlayerAccount } | null {
    const { uid, email, verified } = identity
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || email !== email.toLowerCase() || !uid || uid.length > 128 || /[\s\x00-\x1f]/.test(uid)) return null
    return tx(db, () => {
        const existing = db.prepare(`SELECT a.id,a.email,a.password,${accountRole} AS kind,
    f.uid AS firebaseUid FROM account a LEFT JOIN firebase_account f ON f.actor=a.id WHERE a.email=?`).get(email)
        if (existing && (existing.kind !== 'captain' || existing.firebaseUid !== null && existing.firebaseUid !== uid)) return null
        const binding = db.prepare('SELECT actor FROM firebase_account WHERE uid=?').get(uid)
        if (binding && binding.actor !== existing?.id) return null
        if (existing?.firebaseUid === uid) return { actor: { id: String(existing.id), email, kind: 'captain' } }
        // Require the existing SQLite password as well if linking an older player.
        // A different password on an unlinked local account requires owner migration.
        if (existing && (!/^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(String(existing.password)) || !verifyPassword(password, String(existing.password)))) return null
        if (!verified || !createProfile) return {}
        const id = existing ? String(existing.id) : addAccount(db, email, randomBytes(32).toString('hex'), 'captain')
        db.prepare('INSERT INTO firebase_account (actor,uid) VALUES (?,?)').run(id, uid)
        if (existing) {
            db.prepare('DELETE FROM session WHERE actor=?').run(id)
            db.prepare('DELETE FROM account_link WHERE actor=? OR email=?').run(id, email)
        }
        return { actor: { id, email, kind: 'captain' } }
    })
}
