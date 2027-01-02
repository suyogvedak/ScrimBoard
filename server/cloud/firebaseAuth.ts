/// <reference types="node" />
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
    error?: { message?: unknown; details?: unknown }
}
type FirebaseMethod = 'signInWithPassword' | 'signUp' | 'lookup' | 'sendOobCode'
const diagnosticProviderCodes = new Set([
    'API_KEY_INVALID', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
    'CONFIGURATION_NOT_FOUND', 'PROJECT_NOT_FOUND', 'OPERATION_NOT_ALLOWED', 'ADMIN_ONLY_OPERATION',
    'SERVICE_DISABLED', 'PERMISSION_DENIED', 'QUOTA_EXCEEDED', 'TOO_MANY_ATTEMPTS_TRY_LATER',
    'MISSING_RECAPTCHA_TOKEN', 'INVALID_RECAPTCHA_TOKEN', 'RECAPTCHA_CHECK_FAILED',
    'EMAIL_EXISTS', 'INVALID_EMAIL', 'WEAK_PASSWORD', 'PASSWORD_DOES_NOT_MEET_REQUIREMENTS',
    'INVALID_ID_TOKEN', 'TOKEN_EXPIRED', 'USER_NOT_FOUND', 'INVALID_LOGIN_CREDENTIALS',
    'EMAIL_NOT_FOUND', 'INVALID_PASSWORD', 'USER_DISABLED', 'MISSING_PASSWORD',
])
function safeProviderCode(error: ProviderReply['error']) {
    const details = Array.isArray(error?.details) ? error.details : []
    const candidates: unknown[] = [...details.map((detail: unknown) =>
        typeof detail === 'object' && detail !== null && 'reason' in detail ? detail.reason : undefined), error?.message]
    for (const value of candidates) {
        const code = typeof value === 'string' ? /^[A-Z][A-Z0-9_]*(?=$|[\s:])/.exec(value)?.[0] : undefined
        if (code && diagnosticProviderCodes.has(code)) return code
    }
    return 'PROVIDER_REJECTED'
}
export function firebasePasswordAuth(apiKey: string, fetcher: typeof fetch = fetch, projectId?: string): FirebaseAuth {
    if (!/^[\w-]{20,128}$/.test(apiKey)) throw Error('SCRIM_FIREBASE_WEB_API_KEY is not a Firebase Web API key.')
    const report = (method: FirebaseMethod, reason: string, status?: number) => {
        // Only fixed stage names, allowlisted labels, and numeric status. Never print the request or token.
        if (projectId) console.warn('[Organizer Firebase]', method, reason, ...(status === undefined ? [] : [status]))
    }
    async function call(method: FirebaseMethod, body: object) {
        const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:' + method)
        url.searchParams.set('key', apiKey)
        const signal = AbortSignal.timeout(5000)
        let r: Response
        try { r = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, redirect: 'error' }) }
        catch (e) { report(method, signal.aborted || e instanceof Error && e.name === 'TimeoutError' ? 'TIMEOUT' : 'REQUEST_FAILED'); throw e }
        let data: ProviderReply
        try { data = await r.json() as ProviderReply }
        catch (e) { report(method, signal.aborted ? 'TIMEOUT' : 'RESPONSE_NOT_JSON', r.status); throw e }
        if (!r.ok) {
            report(method, safeProviderCode(data?.error), r.status)
            if ((r.status === 400 || r.status === 403) && typeof data?.error?.message === 'string' && /^(?:INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND|INVALID_PASSWORD|USER_DISABLED|MISSING_PASSWORD|INVALID_ID_TOKEN|TOKEN_EXPIRED|EMAIL_EXISTS|INVALID_EMAIL|WEAK_PASSWORD)$/.test(data.error.message)) return null
            throw Error('Firebase request failed.')
        }
        return data
    }
    async function credentials(method: 'signInWithPassword' | 'signUp', email: string, password: string) {
        const auth = await call(method, { email, password, returnSecureToken: true })
        if (!auth) return null
        if (typeof auth.idToken !== 'string' || typeof auth.localId !== 'string') { report(method, 'CREDENTIAL_FIELDS_MISSING'); throw Error('Unexpected Firebase response.') }
        const { idToken, localId } = auth
        // Only inspect tokens returned to this server by Firebase over HTTPS.
        // No caller-provided JWT is trusted; Firebase lookup checks the actual token.
        if (projectId) {
            let claims: { aud?: unknown; iss?: unknown; sub?: unknown }
            try { claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()) } catch { report(method, 'TOKEN_NOT_READABLE'); throw Error('Unexpected Firebase token.') }
            if (claims?.aud !== projectId || claims.iss !== 'https://securetoken.google.com/' + projectId || claims.sub !== localId) {
                report(method, claims?.aud !== projectId || claims.iss !== 'https://securetoken.google.com/' + projectId ? 'TOKEN_PROJECT_MISMATCH' : 'TOKEN_SUBJECT_MISMATCH')
                throw Error('Wrong Firebase project.')
            }
        }
        const account = (await call('lookup', { idToken }))?.users?.[0]
        if (!account || account.localId !== localId || typeof account.email !== 'string' || account.disabled === true) { report('lookup', 'ACCOUNT_NOT_USABLE'); return null }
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
export async function allowFirebasePlayerReset(db: Store, ip: string, email: string, now = Date.now(), scope: 'player' | 'organizer' = 'player') {
    return (await tx(db, async () => {
        const prefix = scope === 'organizer' ? 'organizer-firebase-reset:' : 'firebase-reset:'
        const buckets = [[prefix + 'ip:' + digest(ip), 20], [prefix + 'email:' + digest(email), 3]] as const
            ; (await db.prepare('DELETE FROM account_attempt WHERE expires<=?').run(now))
        for (const [key, limit] of buckets) {
            if (Number((await db.prepare('SELECT hits FROM account_attempt WHERE bucket=?').get(key))?.hits ?? 0) >= limit) return false
        }
        for (const [key] of buckets) {
            ; (await db.prepare('INSERT INTO account_attempt VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1').run(key, 1, now + 900_000))
        }
        return true
    }))
}

export async function bindFirebaseAccount(db: Store, kind: 'captain' | 'organizer', email: string, uid: string) {
    email = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !uid || uid.length > 128 || /[\s\x00-\x1f]/.test(uid)) throw Error('Enter the Firebase email and exact UID.')
    return (await tx(db, async () => {
        const existing = (await db.prepare(`SELECT a.id,${accountRole} AS kind FROM account a WHERE a.email=?`).get(email))
        if (existing && existing.kind !== kind) throw Error('That email already has a different ScrimBoard role.')
        const bound = (await db.prepare('SELECT actor FROM firebase_account WHERE uid=?').get(uid))
        if (bound && bound.actor !== existing?.id) throw Error('That Firebase UID is linked to a different account.')
        const id = existing ? String(existing.id) : (await addAccount(db, email, randomBytes(32).toString('hex'), kind))
        const old = (await db.prepare('SELECT uid FROM firebase_account WHERE actor=?').get(id))
        if (old && old.uid !== uid) throw Error('That account already has a different Firebase UID.')
        if (!old) {
            ; (await db.prepare('INSERT INTO firebase_account VALUES (?,?)').run(id, uid))
                ; (await db.prepare('DELETE FROM session WHERE actor=?').run(id))
                ; (await db.prepare('DELETE FROM account_link WHERE actor=? OR email=?').run(id, email))
        }
        return id
    }))
}

export async function registerFirebaseIdentity(db: Store, role: 'captain' | 'organizer', identity: FirebaseIdentity) {
    return (await tx(db, async () => {
        if ((await db.prepare('SELECT id FROM account WHERE email=?').get(identity.email))) return false
        const id = (await addAccount(db, identity.email, randomBytes(32).toString('hex'), role))
            ; (await db.prepare('INSERT INTO firebase_account VALUES (?,?)').run(id, identity.uid))
        if (role === 'organizer') (await addOrganizerProfile(db, id))
        return true
    }))
}

type PlayerAccount = { id: string; email: string; kind: 'captain' }

// The provider has authenticated the submitted password. A returning account is
// matched by both its existing UID and email, not by email alone. Only a verified
// Firebase account with no conflicting local record can create a new profile.
export async function resolveFirebasePlayer(db: Store, identity: FirebaseIdentity, password: string, createProfile: boolean): Promise<{ actor?: PlayerAccount } | null> {
    const { uid, email, verified } = identity
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || email !== email.toLowerCase() || !uid || uid.length > 128 || /[\s\x00-\x1f]/.test(uid)) return null
    return (await tx(db, async () => {
        const existing = (await db.prepare(`SELECT a.id,a.email,a.password,${accountRole} AS kind,
    f.uid AS firebaseUid FROM account a LEFT JOIN firebase_account f ON f.actor=a.id WHERE a.email=?`).get(email))
        if (existing && (existing.kind !== 'captain' || existing.firebaseUid !== null && existing.firebaseUid !== uid)) return null
        const binding = (await db.prepare('SELECT actor FROM firebase_account WHERE uid=?').get(uid))
        if (binding && binding.actor !== existing?.id) return null
        if (existing?.firebaseUid === uid) return { actor: { id: String(existing.id), email, kind: 'captain' } }
        // Require the existing SQLite password as well if linking an older player.
        // A different password on an unlinked local account requires owner migration.
        if (existing && (!/^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(String(existing.password)) || !verifyPassword(password, String(existing.password)))) return null
        if (!verified || !createProfile) return {}
        const id = existing ? String(existing.id) : (await addAccount(db, email, randomBytes(32).toString('hex'), 'captain'))
            ; (await db.prepare('INSERT INTO firebase_account (actor,uid) VALUES (?,?)').run(id, uid))
        if (existing) {
            ; (await db.prepare('DELETE FROM session WHERE actor=?').run(id))
                ; (await db.prepare('DELETE FROM account_link WHERE actor=? OR email=?').run(id, email))
        }
        return { actor: { id, email, kind: 'captain' } }
    }))
}
