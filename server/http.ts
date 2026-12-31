import { adminDirectory, adminOverview, directoryStatuses, type DirectoryStatus } from './adminDashboard.ts'
import { ensureIdentity, myProfile, ownerIdentity, publicOrganizer, publicOrganizerOwner, saveIdentity } from './profiles.ts'
import QRCode from 'qrcode'
import { checkDnsProof, decideOrgReview, listOrgReviews, listingStatus, lookupTxt, organizerProfile, organizerVerified, requestOrgReview, startProof, trialCapacity, type TxtLookup } from './organizerVerification.ts'
import { allowFirebasePlayerReset, registerFirebaseIdentity, resolveFirebasePlayer, type FirebaseAuth } from './firebaseAuth.ts'
import { isStaffSession, staffSessionSeconds, type StaffStore } from './postgresStaff.ts'
import { postgresOrganizer } from './postgresOrganizer.ts'
import { ensureStaffReference } from './staffReference.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { digest, loadEvent, tx, verifyPassword, type Actor, type Store, type EventRow } from './store.ts'
import { MAX_MATCH_SQUADS, REQUIRED_PLAYERS, MAX_ROSTER_PLAYERS, eligible, register, submit, review, publish, moveSquad, videoId, type DB, type Player, type Tier } from '../src/domain.ts'
import { board, checkIn, configureFee } from '../src/fees.ts'
import { slots, updateRoster, withdraw } from '../src/teams.ts'
import { completeAccountLink, emailValid, passwordValid, requestAccountLink, tokenValid, type Mailer } from './accounts.ts'
import { alternateFor, alternateOn, captainSquad, inviteAlternate } from './captains.ts'
import { accountRole, createEventFromPortal, organizerAccounts, portalPath, portalRoles } from './portals.ts'
import { activeRooms, canJoinRoom, hideRoom, releaseRoom, roomDetails } from './rooms.ts'

class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status } }
const fail = (code: number, msg: string): never => { throw new ApiError(code, msg) }
const duration = 12 * 3600
const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
type Data = Record<string, unknown>
const asText = (p: unknown, limit = 200): string => typeof p === 'string' && p.length <= limit ? p : fail(400, 'Invalid text field.')
const asPlayers = (p: unknown): Player[] => Array.isArray(p) && p.length >= REQUIRED_PLAYERS && p.length <= MAX_ROSTER_PLAYERS ? p.map(row => ({ name: asText(row?.name, 32).trim(), uid: asText(row?.uid, 20).trim(), verified: false })) : fail(400, 'Four players are required; one substitute is optional.')
function asNumber(x: unknown) { return typeof x === 'number' && Number.isInteger(x) ? x : fail(400, 'Expected an integer.') }
function parseProof(x: unknown) {
    if (x === undefined || x === '') return null
    const s = asText(x, 470000); const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(s)
    if (!m) return fail(400, 'Invalid image.')
    const data = Buffer.from(m[2], 'base64'); if (data.length > 350000 || data.length < 12 || data.toString('base64') !== m[2]) return fail(400, 'Invalid image or image too large.')
    const valid = m[1] === 'png' ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) : m[1] === 'jpeg' ? data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
    return valid ? { data, type: 'image/' + m[1] } : fail(400, 'Unrecognized image.')
}
async function jsonBody(req: IncomingMessage): Promise<Data> {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return fail(415, 'Use application/json.')
    let size = 0; const chunks: Buffer[] = []
    for await (const chunk of req) { size += chunk.length; if (size > 500000) return fail(413, 'Request too large.'); chunks.push(chunk) }
    try { const v = JSON.parse(Buffer.concat(chunks).toString()); if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(400, 'Expected an object.'); return v } catch { return fail(400, 'Invalid JSON.') }
}
function limitAccountRequest(db: Store, req: IncomingMessage, email: string, now = Date.now(), scope = '') {
    tx(db, () => {
        db.prepare('DELETE FROM login_attempt WHERE expires<=?').run(now)
        const prefix = scope ? scope + ':' : ''
        const buckets = [prefix + 'ip:' + digest(req.socket.remoteAddress ?? 'unknown'), prefix + 'account:' + digest(email)]
        for (const [i, bucket] of buckets.entries()) { const a = db.prepare('SELECT hits FROM login_attempt WHERE bucket=?').get(bucket) as { hits: number } | undefined; if ((a?.hits ?? 0) >= (i === 0 ? 40 : 12)) fail(429, 'Try again later.') }
        for (const bucket of buckets) db.prepare('INSERT INTO login_attempt VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1').run(bucket, now + 15 * 60000)
    })
}
function legacyOrganizerRecord(db: Store, email: string) {
    return db.prepare(`SELECT a.id,a.email,a.password,${accountRole} AS kind,f.uid AS firebaseUid
  FROM account a LEFT JOIN firebase_account f ON f.actor=a.id WHERE a.email=?`).get(email) as (Actor & { password: string; firebaseUid: string | null }) | undefined
}
function actor(db: Store, req: IncomingMessage, cookieName: string, firebaseEnabled: boolean): Actor | undefined {
    const raw = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
    if (!raw || !/^[0-9a-f]{64}$/.test(raw)) return
    const row = db.prepare(`SELECT a.id,a.email,${accountRole} AS kind,
  EXISTS (SELECT 1 FROM firebase_session WHERE token=s.token) AS firebaseSession,
  EXISTS (SELECT 1 FROM firebase_account WHERE actor=a.id) AS firebaseLinked
  FROM session s JOIN account a ON s.actor=a.id WHERE s.token=? AND s.expires>?`).get(digest(raw), Date.now()) as (Actor & { firebaseSession: number; firebaseLinked: number }) | undefined
    if (!row || row.kind !== 'admin' && (firebaseEnabled ? !row.firebaseSession : !!(row.firebaseLinked || row.firebaseSession))) return
    return row
}
const decode = (e: EventRow) => ({ state: JSON.parse(e.state) as DB, allowed: JSON.parse(e.tiers) as Tier[] })
function publicEvent(db: Store, e: EventRow, verified?: boolean) {
    const { state, allowed } = decode(e)
    const listing = listingStatus(db, e.id, e.owner, verified), identity = ownerIdentity(db, e.owner, e.organizer)
    return {
        ...listing, id: e.id, title: e.title, organizer: identity.name, eventOrganizer: e.organizer, organizerPublicId: listing.listed ? identity.publicId : undefined, tiers: allowed, revision: e.revision, slots: slots(state), fee: state.fee, matches: state.matches, standings: Object.fromEntries(allowed.map(t => [t, board(state, t)])), matchStandings: Object.fromEntries(state.matches.map(m => {
            const b = board(state, m.tier, m.id)
            return [m.id, { ...b, scored: b.scored.map(row => ({ ...row, place: state.published.find(r => r.state === 'Approved' && r.match === m.id && r.squad === row.id)?.place })) }]
        })), moves: state.moves.map(({ reason, ...m }) => ({ ...m, name: state.squads.find(s => s.id === m.squad)?.name })), publishedAt: state.publishedAt
    }
}
export function createApp(db: Store, { origin, staticDir, mail, reviewMode = false, firebase, organizerFirebase, staff, adminStaff, splitAdmin = false, staffMail = mail, staffPostgresRequired = false, dns = lookupTxt }: { origin: string; staticDir?: string; mail?: Mailer; reviewMode?: boolean; firebase?: FirebaseAuth; organizerFirebase?: { project: string; auth: FirebaseAuth }; staff?: StaffStore; adminStaff?: StaffStore; splitAdmin?: boolean; staffMail?: Mailer; staffPostgresRequired?: boolean; dns?: TxtLookup }) {
    const org = staff ? postgresOrganizer(staff) : undefined
    const localAdminToken = (token: string) => /^admin\.[0-9a-f]{64}$/.test(token)
    const internalAdminToken = (token: string) => 'staff.' + token.slice(6)
    const split = splitAdmin || !!adminStaff
    const secure = new URL(origin).protocol === 'https:'
    const cookieName = reviewMode ? 'scrim_review_session' : 'scrim_session'
    const assets = new Map<string, { body: Buffer; type: string }>()
    if (staticDir) { const html = readFileSync(join(staticDir, 'index.html')); for (const route of ['/', '/events', '/standings', '/watch', '/workspace', '/preview', ...Object.values(portalPath), '/signup/player', '/signup/organizer', '/signup/admin']) assets.set(route, { body: html, type: 'text/html; charset=utf-8' }); for (const file of readdirSync(join(staticDir, 'assets'))) { if (/^[a-zA-Z0-9_.-]+\.(js|css)$/.test(file)) assets.set('/assets/' + file, { body: readFileSync(join(staticDir, 'assets', file)), type: file.endsWith('.js') ? 'text/javascript' : 'text/css' }) } }
    const send = (res: ServerResponse, code: number, data: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)) }
    const cookie = (token: string, age: number) => cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '')
    return createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
        res.setHeader('Content-Security-Policy', "default-src 'self'; frame-src https://www.youtube-nocookie.com; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
        try {
            if (!req.url?.startsWith('/') || req.url.startsWith('//')) return fail(400, 'Invalid path.')
            const { pathname: path, searchParams } = new URL(req.url, origin); const method = req.method
            if (method === 'GET' && assets.has(path)) { const a = assets.get(path)!; res.writeHead(200, { 'Content-Type': a.type }); res.end(a.body); return }
            if (method === 'POST' && req.headers.origin !== origin) return fail(403, 'Origin not allowed.')
            if (path === '/api/account/options' && method === 'GET') {
                const options = firebase ? { emailLinks: false, firebaseEmail: true, ...(firebase.requestPasswordReset ? { firebasePasswordReset: true } : {}) } : { emailLinks: !!mail }
                return send(res, 200, { ...options, ...(staff ? { postgresStaff: true, organizerEmail: !!staffMail, organizerFirebase: !!organizerFirebase } : {}), ...(staffPostgresRequired ? { staffPostgresRequired: true } : {}) })
            }
            if (path === '/api/account/player/reset/request' && method === 'POST') {
                const reset = firebase?.requestPasswordReset?.bind(firebase)
                if (!reset) return fail(503, 'Firebase Player password reset is not configured.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase()
                if (!emailValid(email)) return fail(400, 'Enter a valid email address.')
                if (allowFirebasePlayerReset(db, req.socket.remoteAddress ?? 'unknown', email)) {
                    // Let Firebase send its hosted reset link. Return the same response for
                    // registered, missing, provider-rejected and throttled requests.
                    void Promise.resolve().then(() => reset(email)).catch(() => console.error('ScrimBoard Player password reset mail could not be requested.'))
                }
                return send(res, 202, { ok: true })
            }
            if (path === '/api/organizer/firebase/reset' && method === 'POST') {
                const reset = organizerFirebase?.auth.requestPasswordReset
                if (!staff || !reset) return fail(503, 'Organizer Firebase password reset is not configured.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase()
                if (!emailValid(email)) return fail(400, 'Enter a valid email address.')
                if (allowFirebasePlayerReset(db, req.socket.remoteAddress ?? 'unknown', email, Date.now(), 'organizer')) {
                    void Promise.resolve().then(() => reset(email)).catch(() => console.error('Organizer Firebase reset email could not be requested.'))
                }
                return send(res, 202, { ok: true })
            }
            if (path === '/api/organizer/firebase/link' && method === 'POST') {
                if (!staff || !organizerFirebase) return fail(503, 'Organizer Firebase is not configured.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase(), password = asText(data.password, 4096), previous = asText(data.previousPassword, 4096)
                if (!emailValid(email) || !password || !previous) return fail(400, 'Enter your email and both passwords.')
                limitAccountRequest(db, req, email, Date.now(), 'organizer-firebase-link')
                const staffAccount = await staff.organizerProvider(email)
                const legacy = legacyOrganizerRecord(db, email)
                if (legacy && legacy.kind !== 'organizer') return fail(401, 'Could not verify the previous Organizer account.')
                const old = staffAccount ? await staff.authenticate(email, previous, 'organizer') : null
                let legacyOk = false
                if (!staffAccount && legacy) {
                    if (legacy.firebaseUid && firebase) {
                        try { const identity = await firebase.authenticate(email, previous); legacyOk = !!identity && identity.uid === legacy.firebaseUid && identity.email === email && identity.verified } catch { return fail(503, 'The older login provider is temporarily unavailable.') }
                    } else if (!legacy.firebaseUid) legacyOk = verifyPassword(previous, legacy.password)
                }
                if (!old?.verified && !legacyOk) return fail(401, 'Could not verify the previous Organizer account.')
                let identity: Awaited<ReturnType<FirebaseAuth['authenticate']>>
                try { identity = await organizerFirebase.auth.authenticate(email, password) } catch { return fail(503, 'Organizer Firebase is temporarily unavailable.') }
                if (!identity || identity.email !== email) return fail(401, 'Could not verify the new Organizer credentials.')
                if (!identity.verified) return fail(403, 'Open the verification link in your inbox first.')
                const linked = old?.verified
                    ? await staff.linkFirebaseOrganizer(old.actor.id, email, old.sessionVersion, organizerFirebase.project, identity.uid)
                    : legacyOk && legacy && await staff.createFirebaseOrganizer(email, organizerFirebase.project, identity.uid, legacy.id, organizerProfile(db, legacy.id))
                if (!linked) return fail(409, 'Could not link this Organizer account. Try signing in or contact the site owner.')
                return send(res, 200, { ok: true })
            }
            const organizerRecovery = /^\/api\/organizer\/recovery\/(request|complete)$/.exec(path)
            if (organizerRecovery && method === 'POST') {
                if (!staff || !staffMail) return fail(503, 'Organizer password recovery is not configured.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase()
                if (!emailValid(email)) return fail(400, 'Enter a valid email address.')
                limitAccountRequest(db, req, email, Date.now(), 'organizer-recovery-' + organizerRecovery[1])
                if (organizerRecovery[1] === 'request') {
                    try { await staff.requestOrganizerReset(email, staffMail) } catch {/* Keep existing-account and delivery states private. */ }
                    return send(res, 202, { ok: true })
                }
                const password = asText(data.password, 128), code = asText(data.code, 64).trim().toLowerCase()
                if (!passwordValid(password)) return fail(400, 'Choose a password of 14 to 128 characters.')
                if (!await staff.completeOrganizerReset(email, password, code)) return fail(400, 'Invalid or expired reset code. Request a fresh code on this page.')
                return send(res, 200, { ok: true })
            }
            if (staff && method === 'POST' && path === '/api/signup/organizer/verify') {
                if (!staffMail) return fail(503, 'Organizer email verification is not configured.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase(), password = asText(data.password, 128), code = asText(data.code, 64).trim().toLowerCase()
                if (!emailValid(email) || !passwordValid(password)) return fail(400, 'Enter a valid email and password.')
                limitAccountRequest(db, req, email, Date.now(), 'organizer-confirm')
                const legacy = legacyOrganizerRecord(db, email)
                if (legacy && legacy.kind !== 'organizer') return fail(400, 'Invalid or expired verification code. Request a fresh code on this page.')
                if (!await staff.completeOrganizerSignup(email, password, code, legacy?.id ?? null, legacy ? organizerProfile(db, legacy.id) : undefined)) return fail(400, 'Invalid or expired verification code. Request a fresh code on this page.')
                return send(res, 200, { verified: true, verificationSent: false })
            }
            const accountRoute = /^\/api\/account\/(signup|reset)\/(request|complete)$/.exec(path)
            if (accountRoute && method === 'POST') {
                if (!mail || firebase) return fail(503, 'Email sign-up and recovery are not configured.')
                const purpose = accountRoute[1] === 'signup' ? 'signup' : 'reset'
                const data = await jsonBody(req)
                if (accountRoute[2] === 'request') {
                    const email = asText(data.email, 254).trim().toLowerCase()
                    if (!emailValid(email)) return fail(400, 'Enter a valid email address.')
                    requestAccountLink(db, mail, origin, purpose, email, req.socket.remoteAddress ?? 'unknown')
                    return send(res, 202, { ok: true })
                }
                const token = asText(data.token, 64), password = asText(data.password, 128)
                if (!passwordValid(password)) return fail(400, 'Use a password of 14 to 128 characters.')
                if (!tokenValid(token) || !completeAccountLink(db, purpose, token, password)) return fail(400, 'This link is invalid or expired. Request a new one.')
                if (purpose === 'reset') res.setHeader('Set-Cookie', cookie('', 0))
                return send(res, 200, { ok: true })
            }
            const signupRoute = /^\/api\/signup\/(player|organizer|admin)$/.exec(path)
            if (signupRoute && method === 'POST') {
                if (signupRoute[1] === 'admin') return fail(403, 'Admin accounts must be provisioned by the site owner.')
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase()
                if (!emailValid(email)) return fail(400, 'Enter a valid email address.')
                const role = signupRoute[1] === 'organizer' ? 'organizer' : 'captain'
                limitAccountRequest(db, req, email, Date.now(), staff && role === 'organizer' ? 'organizer-signup' : '')
                if (role === 'organizer' && !staff && staffPostgresRequired) return fail(503, 'PostgreSQL organizer signup is not configured.')
                if (staff && role === 'organizer') {
                    if (organizerFirebase) {
                        const password = asText(data.password, 128)
                        if (!passwordValid(password)) return fail(400, 'Use a password of 14 to 128 characters.')
                        const previous = data.previousPassword === undefined ? null : asText(data.previousPassword, 4096)
                        const existing = await staff.organizerProvider(email)
                        const legacy = legacyOrganizerRecord(db, email)
                        if (existing?.kind === 'admin' || existing?.linked || legacy && legacy.kind !== 'organizer') return fail(409, 'This email cannot start a new Organizer account. Try the appropriate sign-in page.')
                        if (existing?.verified || legacy) {
                            const old = existing ? await staff.authenticate(email, previous ?? '', 'organizer') : null
                            let allowed = !!old?.verified
                            if (!existing && legacy && previous) {
                                if (legacy.firebaseUid && firebase) {
                                    try { const identity = await firebase.authenticate(email, previous); allowed = !!identity && identity.uid === legacy.firebaseUid && identity.email === email && identity.verified } catch { return fail(503, 'The older login provider is temporarily unavailable.') }
                                } else if (!legacy.firebaseUid) allowed = verifyPassword(previous, legacy.password)
                            }
                            if (!allowed) return fail(409, 'For an existing Organizer account, use Link an existing Organizer account with your previous password.')
                        }
                        let credential: Awaited<ReturnType<FirebaseAuth['register']>>
                        try { credential = await organizerFirebase.auth.register(email, password) ?? await organizerFirebase.auth.authenticate(email, password) } catch { return fail(503, 'Organizer Firebase is temporarily unavailable.') }
                        if (!credential || credential.email !== email) return fail(400, 'Could not start signup. If you started before, use the password you chose or reset it.')
                        let verificationSent = false
                        if (!credential.verified) { try { await credential.sendVerification(); verificationSent = true } catch {/* Login can resend. */ } }
                        return send(res, 201, { verified: credential.verified, verificationSent })
                    }
                    if (data.activationCode !== undefined) return fail(400, 'Organizer signup now uses a code sent by email.')
                    if (!staffMail) return fail(503, 'Organizer signup needs configured email delivery.')
                    const legacy = legacyOrganizerRecord(db, email)
                    const legacyPassword = data.legacyPassword === undefined ? null : asText(data.legacyPassword, 4096)
                    let provenLegacy = false
                    if (legacy?.kind === 'organizer' && legacyPassword) {
                        if (legacy.firebaseUid && firebase) {
                            try { const identity = await firebase.authenticate(email, legacyPassword); provenLegacy = !!identity && identity.uid === legacy.firebaseUid && identity.email === email && identity.verified }
                            catch {/* Do not announce account or credential status. */ }
                        } else if (!legacy.firebaseUid) provenLegacy = verifyPassword(legacyPassword, legacy.password)
                    }
                    if (legacy ? provenLegacy : legacyPassword === null) {
                        try { await staff.requestOrganizerSignup(email, legacy?.id ?? null, staffMail) } catch {/* Keep existing-account and delivery states private. */ }
                    }
                    return send(res, 202, { verified: false, verificationSent: true })
                }
                if (!firebase) return fail(503, 'Firebase sign-up is not configured.')
                const password = asText(data.password, 128)
                if (!passwordValid(password)) return fail(400, 'Use a password of 14 to 128 characters.')
                if (db.prepare('SELECT 1 FROM account WHERE email=?').get(email)) return fail(409, 'This account cannot be created here. Try signing in or contact the site owner.')
                let identity: Awaited<ReturnType<FirebaseAuth['register']>>
                try { identity = await firebase.register(email, password) ?? await firebase.authenticate(email, password) }
                catch { return fail(503, 'Firebase sign-up is temporarily unavailable.') }
                if (!identity || identity.email !== email || !registerFirebaseIdentity(db, role, identity)) return fail(409, 'Could not create that account. Check your details or contact the site owner.')
                let verificationSent = false
                if (!identity.verified) { try { await identity.sendVerification(); verificationSent = true } catch {/* Sign-in page can resend. */ } }
                return send(res, 201, { verified: identity.verified, verificationSent })
            }
            const loginRoute = /^\/api\/login(?:\/(player|organizer|admin))?$/.exec(path)
            if (loginRoute && method === 'POST') {
                const expected = portalRoles[loginRoute[1] ?? 'player']
                const data = await jsonBody(req), email = asText(data.email, 254).trim().toLowerCase(), password = asText(data.password, (expected === 'captain' && firebase || expected === 'organizer' && organizerFirebase) ? 4096 : 128)
                const now = Date.now()
                limitAccountRequest(db, req, email, now)
                const loginStaff = expected === 'admin' && split ? adminStaff : staff
                if (expected === 'admin' && split && !loginStaff) return fail(503, 'Local PostgreSQL Admin login is not configured.')
                if (!loginStaff && staffPostgresRequired && expected !== 'captain') return fail(503, 'PostgreSQL staff login is not configured.')
                if (loginStaff && expected !== 'captain') {
                    if (!emailValid(email) || !password) return fail(401, 'Invalid credentials.')
                    const fb = expected === 'organizer' ? organizerFirebase : undefined
                    const verification = data.sendVerification === true
                    if (verification && !fb) return fail(400, 'Organizer Firebase verification is not configured.')
                    let auth = !verification && passwordValid(password) ? await loginStaff.authenticate(email, password, expected) : null
                    if (!auth?.verified && fb) {
                        let identity: Awaited<ReturnType<FirebaseAuth['authenticate']>>
                        try { identity = await fb.auth.authenticate(email, password) } catch { return fail(503, 'Organizer Firebase is temporarily unavailable.') }
                        if (!identity || identity.email !== email) return fail(401, 'Invalid credentials.')
                        if (verification) {
                            if (!identity.verified) { try { await identity.sendVerification() } catch { return fail(503, 'Verification email could not be sent. Try again later.') } }
                            return send(res, 200, { ok: true })
                        }
                        if (!identity.verified) return fail(403, 'Verify your Organizer email before signing in. Use Send verification email below.')
                        let organizer = await loginStaff.firebaseOrganizer(fb.project, identity.uid, email)
                        if (!organizer) {
                            const existing = await loginStaff.organizerProvider(email)
                            const legacy = legacyOrganizerRecord(db, email)
                            if (existing?.linked || existing?.kind === 'admin' || legacy && legacy.kind !== 'organizer') return fail(401, 'Invalid credentials.')
                            if (existing?.verified || legacy) return fail(409, 'Use Link an existing Organizer account to keep your existing record and events.')
                            await loginStaff.createFirebaseOrganizer(email, fb.project, identity.uid)
                            organizer = await loginStaff.firebaseOrganizer(fb.project, identity.uid, email)
                        }
                        if (organizer) auth = { ...organizer, verified: true }
                    }
                    if (!auth) return fail(401, 'Invalid credentials.')
                    if (!auth.verified) return fail(403, 'Verify your Organizer email from the Organizer signup page.')
                    ensureStaffReference(db, auth.actor)
                    const token = await loginStaff.startSession(auth.actor, auth.sessionVersion)
                    const outward = expected === 'admin' && split ? 'admin.' + token.slice(6) : token
                    res.setHeader('Set-Cookie', cookie(outward, staffSessionSeconds))
                    return send(res, 200, { email: auth.actor.email, kind: auth.actor.kind })
                }
                const row = db.prepare(`SELECT a.id,a.email,a.password,${accountRole} AS kind,
    f.uid AS firebaseUid FROM account a LEFT JOIN firebase_account f ON f.actor=a.id WHERE a.email=?`).get(email) as (Actor & { password: string; firebaseUid: string | null }) | undefined
                if (expected === 'captain' && !firebase && (staffPostgresRequired || row?.firebaseUid)) return fail(503, 'Firebase Player login is not configured. Check the Firebase setting in .env and restart ScrimBoard.')
                let authenticated: Actor | undefined = row
                const usesFirebase = !!firebase && expected !== 'admin'
                const verification = data.sendVerification === true
                if (usesFirebase && firebase) {
                    let identity: Awaited<ReturnType<FirebaseAuth['authenticate']>>
                    try { identity = await firebase.authenticate(email, password) } catch { return fail(503, 'Firebase sign-in is temporarily unavailable.') }
                    if (!identity || identity.email !== email) return fail(401, 'Invalid credentials.')
                    if (expected === 'captain') {
                        if (!row && !verification && identity.verified && staff) {
                            let reserved: boolean
                            try { reserved = await staff.hasEmail(email) } catch { return fail(503, 'Could not check the role for this account. Try again later.') }
                            if (reserved) return fail(401, 'Invalid credentials.')
                        }
                        const match = resolveFirebasePlayer(db, identity, password, !verification && identity.verified)
                        if (!match) return fail(401, 'Invalid credentials.')
                        authenticated = match.actor
                    } else if (!row || row.kind !== expected || row.firebaseUid !== identity.uid) return fail(401, 'Invalid credentials.')
                    if (verification) {
                        if (!identity.verified) { try { await identity.sendVerification() } catch { return fail(503, 'The verification email could not be requested. Try again later.') } }
                        return send(res, 200, { ok: true })
                    }
                    if (!identity.verified) return fail(403, 'Verify your email before signing in. Use Send verification email below.')
                } else {
                    if (verification) return fail(400, 'Firebase email verification is not enabled here.')
                    if (!verifyPassword(password, row?.password) || !row || row.kind !== expected || row.firebaseUid) return fail(401, 'Invalid credentials.')
                }
                if (!authenticated) return fail(401, 'Invalid credentials.')
                const token = randomBytes(32).toString('hex'), sessionDigest = digest(token), age = usesFirebase ? 3600 : duration
                tx(db, () => {
                    db.prepare('DELETE FROM session WHERE expires<=?').run(now)
                    db.prepare('INSERT INTO session VALUES(?,?,?)').run(sessionDigest, authenticated.id, now + age * 1000)
                    if (usesFirebase) db.prepare('INSERT INTO firebase_session VALUES(?)').run(sessionDigest)
                })
                res.setHeader('Set-Cookie', cookie(token, age)); return send(res, 200, { email: authenticated.email, kind: authenticated.kind })
            }
            const raw = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
            let storedActor: Actor | undefined
            if (raw && localAdminToken(raw)) {
                const found = split ? await adminStaff?.session(internalAdminToken(raw)) : undefined
                if (found?.kind === 'admin') storedActor = found
            } else if (raw && isStaffSession(raw)) {
                const found = await staff?.session(raw)
                if (found && (!split || found.kind === 'organizer')) storedActor = found
            } else {
                const found = actor(db, req, cookieName, !!firebase)
                if (found && (found.kind === 'captain' || !(staff || staffPostgresRequired || split))) storedActor = found
            }
            const user = storedActor
            if (path === '/api/profile' && (method === 'GET' || method === 'POST')) {
                if (!user || user.kind === 'admin') return fail(user ? 403 : 401, 'Player or Organizer access required.')
                if (user.kind === 'organizer' && staff) ensureStaffReference(db, user)
                if (method === 'POST') {
                    const data = await jsonBody(req)
                    try { saveIdentity(db, user, data) } catch (e) { return fail(400, e instanceof Error ? e.message : 'Invalid profile.') }
                }
                ensureIdentity(db, user.id)
                const verified = user.kind === 'organizer' ? (org ? (await org.verified([user.id])).has(user.id) : organizerVerified(db, user.id)) : undefined
                return send(res, 200, myProfile(db, user, verified))
            }
            const publicOrg = /^\/api\/organizers\/([a-f0-9]{32})$/.exec(path)
            if (publicOrg && method === 'GET') {
                const owner = publicOrganizerOwner(db, publicOrg[1])
                if (!owner) return fail(404, 'Organizer profile not found.')
                const verified = org ? isUuid(owner) && (await org.verified([owner])).has(owner) : organizerVerified(db, owner)
                const profile = publicOrganizer(db, owner, verified)
                return profile ? send(res, 200, profile) : fail(404, 'Organizer profile not found.')
            }
            if (path === '/api/session' && method === 'GET') return send(res, 200, user ? { email: user.email, kind: user.kind } : null)
            if (path === '/api/logout' && method === 'POST') {
                const token = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
                if (token && user) { if (split && localAdminToken(token)) await adminStaff?.signOut(internalAdminToken(token)); else if (staff && isStaffSession(token)) await staff.signOut(token); else db.prepare('DELETE FROM session WHERE token=?').run(digest(token)) }
                res.setHeader('Set-Cookie', cookie('', 0)); return send(res, 200, { ok: true })
            }
            if (path === '/api/organizer/verification') {
                if (user?.kind !== 'organizer') return fail(user ? 403 : 401, 'Organizer access required.')
                if (method === 'GET') return send(res, 200, (org ? await org.profile(user.id) : organizerProfile(db, user.id)) ?? null)
                if (method === 'POST') {
                    const data = await jsonBody(req)
                    try {
                        if (data.action === 'start') return send(res, 200, org ? await org.start(user.id, asText(data.method, 10), asText(data.target, 300)) : startProof(db, user.id, asText(data.method, 10), asText(data.target, 300)))
                        if (data.action === 'check') return send(res, 200, org ? await org.check(user.id, dns) : await checkDnsProof(db, user.id, dns))
                        if (data.action === 'request-review') return send(res, 200, org ? await org.request(user.id) : requestOrgReview(db, user.id))
                    } catch (e) { return fail(409, e instanceof Error ? e.message : 'Verification could not be updated.') }
                    return fail(400, 'Unknown verification action.')
                }
            }
            if (path === '/api/admin/organizer-verification') {
                if (user?.kind !== 'admin') return fail(user ? 403 : 401, 'Admin access required.')
                if (method === 'GET') return send(res, 200, org ? await org.list() : listOrgReviews(db))
                if (method === 'POST') {
                    const data = await jsonBody(req)
                    try {
                        const target = asText(data.target, 64), decision = asText(data.decision, 10), note = asText(data.note, 240).trim()
                        if (org) { await org.decide(user.id, target, decision, note); if (decision === 'revoke') db.prepare('UPDATE organizer_listing SET listed=0 WHERE event_id IN (SELECT id FROM event WHERE owner=?)').run(target) }
                        else decideOrgReview(db, user.id, target, decision, note)
                    }
                    catch (e) { return fail(409, e instanceof Error ? e.message : 'Review could not be saved.') }
                    return send(res, 200, { ok: true })
                }
            }
            if ((path === '/api/admin/dashboard' || path === '/api/admin/organizer-directory') && method === 'GET') {
                if (user?.kind !== 'admin') return fail(user ? 403 : 401, 'Admin access required.')
                if (staffPostgresRequired && !staff) return fail(503, 'Organizer database is unavailable.')
                if (path === '/api/admin/dashboard') return send(res, 200, await adminOverview(db, staff))
                const search = searchParams.get('q') ?? '', status = searchParams.get('status') ?? 'all', page = Number(searchParams.get('page') ?? '1')
                if (search.length > 254 || !directoryStatuses.includes(status as DirectoryStatus) || !Number.isSafeInteger(page) || page < 1 || page > 100000) return fail(400, 'Invalid directory filters.')
                return send(res, 200, await adminDirectory(db, staff, { search: search.trim().toLowerCase(), status: status as DirectoryStatus, page }))
            }
            if (path === '/api/admin/organizers' && method === 'GET') {
                if (user?.kind !== 'admin') return fail(user ? 403 : 401, 'Admin access required.')
                return send(res, 200, staff ? await staff.organizerList((searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 254)) : organizerAccounts(db).filter(r => String(r.email).toLowerCase().startsWith((searchParams.get('q') ?? '').trim().toLowerCase()) || r.id === searchParams.get('q')).slice(0, 50))
            }
            if (path === '/api/events/create' && method === 'POST') {
                if (user?.kind !== 'admin' && user?.kind !== 'organizer') return fail(user ? 403 : 401, 'Staff access required.')
                const data = await jsonBody(req)
                if (typeof data.capacity !== 'number' || !Number.isInteger(data.capacity) || data.capacity < 2 || data.capacity > MAX_MATCH_SQUADS) return fail(400, `Enter a squad capacity from 2 to ${MAX_MATCH_SQUADS}.`)
                const owner = user.kind === 'organizer' ? user.id : data.owner
                if (org && (typeof owner !== 'string' || !isUuid(owner))) return fail(400, 'Choose an organizer.')
                const profile = org ? await org.profile(String(owner)) : undefined
                if (org && !profile) return fail(400, 'Choose an organizer with a PostgreSQL account.')
                if (staff && typeof owner === 'string') {
                    const found = await staff.staffOrganizer(owner)
                    if (!found) return fail(400, 'Choose a verified organizer account.')
                    ensureStaffReference(db, found)
                }
                const event = createEventFromPortal(db, user, data, profile)
                if (!event) return fail(400, 'Check the event fields. Starter organizers can create up to 3 events with up to 8 slots each.')
                return send(res, 201, { id: event })
            }
            if (path === '/api/account/contact' && (method === 'GET' || method === 'POST')) {
                if (user?.kind !== 'captain') return fail(user ? 403 : 401, 'Player access required.')
                if (method === 'POST') {
                    const data = await jsonBody(req)
                    if (data.channel === null) {
                        db.prepare('DELETE FROM delivery_contact WHERE actor=?').run(user.id)
                        return send(res, 200, null)
                    }
                    const channel = data.channel, address = asText(data.address, 254).trim()
                    if (channel === 'email') {
                        if (address.toLowerCase() !== user.email) return fail(400, 'Use the email address you sign in with.')
                    } else if (channel !== 'phone' || !/^\+[1-9][0-9]{7,14}$/.test(address)) return fail(400, 'Enter a phone number with country code (such as +91).')
                    db.prepare('INSERT OR REPLACE INTO delivery_contact VALUES (?,?,?)').run(user.id, channel, channel === 'email' ? user.email : address)
                }
                const contact = db.prepare('SELECT channel,address FROM delivery_contact WHERE actor=?').get(user.id)
                const confirmed = !!db.prepare('SELECT 1 FROM verified_account WHERE actor=?').get(user.id)
                return send(res, 200, contact ? { ...contact, verified: contact.channel === 'email' && confirmed } : null)
            }
            if (path === '/api/events' && method === 'GET') {
                const wanted = searchParams.get('event')
                const events = db.prepare('SELECT * FROM event ORDER BY title').all() as EventRow[]
                const verified = org ? await org.verified([...new Set(events.map(e => e.owner).filter(isUuid))]) : undefined
                return send(res, 200, events.filter(e => listingStatus(db, e.id, e.owner, verified?.has(e.owner)).listed || user?.id === e.owner || wanted === e.id).map(e => publicEvent(db, e, verified?.has(e.owner))))
            }
            const match = /^\/api\/events\/([a-z0-9-]+)(?:\/(workspace|action|proof|room|checkin-pass)(?:\/([a-zA-Z0-9-]+))?)?$/.exec(path)
            if (!match) return fail(404, 'Not found.')
            const [, id, route, file] = match
            const e = loadEvent(db, id); if (!e) return fail(404, 'Not found.')
            const { state, allowed } = decode(e)
            const verifiedOwner = org ? isUuid(e.owner) && (await org.verified([e.owner])).has(e.owner) : organizerVerified(db, e.owner)
            if (!route && method === 'GET') return send(res, 200, publicEvent(db, e, verifiedOwner))
            if (!user) return fail(401, 'Sign in required.')
            const current = user!
            const owns = current.kind === 'organizer' && current.id === e.owner
            const squad = current.kind === 'captain' ? captainSquad(db, state, id, current.id) : undefined
            if (route === 'workspace' && method === 'GET' && !file) {
                if (current.kind !== 'captain' && !owns) return fail(403, 'This event belongs to another organizer.')
                const rooms = activeRooms(db, id).filter(r => owns || canJoinRoom(squad, state.matches.find(m => m.id === r.matchId)))
                const incoming = current.kind === 'captain' ? alternateFor(db, id, current.id) : undefined
                const invitingSquad = incoming && !incoming.accepted ? state.squads.find(s => !s.withdrawn && s.id === incoming.squad_id) : undefined
                const captainRole = squad ? (squad.id === current.id ? 'primary' : 'alternate') : undefined
                const alternate = captainRole === 'primary' && !squad?.withdrawn ? alternateOn(db, id, current.id) : undefined
                return send(res, 200, { event: publicEvent(db, e, verifiedOwner), role: current.kind, squad, captainRole, alternate, invitation: invitingSquad ? { squadName: invitingSquad.name } : undefined, squads: owns ? state.squads : undefined, rooms, submissions: state.submissions.filter(r => owns || r.squad === squad?.id).map(({ proof, ...r }) => ({ ...r, hasProof: !!proof })) })
            }
            if (route === 'room' && method === 'GET' && file) {
                const match = state.matches.find(m => m.id === file)
                if (current.kind !== 'captain' || !canJoinRoom(squad, match)) return fail(404, 'Room details are not available.')
                const details = roomDetails(db, id, file)
                if (!details) return fail(404, 'Room details are not available.')
                return send(res, 200, details)
            }
            if (route === 'proof' && method === 'GET' && file) {
                const row = db.prepare('SELECT actor,type,data FROM proof WHERE event_id=? AND result_id=?').get(id, file) as { actor: string; type: string; data: Uint8Array } | undefined
                if (!row || (!owns && !state.submissions.some(r => r.id === file && r.squad === squad?.id))) return fail(404, 'Not found.')
                res.writeHead(200, { 'Content-Type': row.type, 'Content-Disposition': 'inline' }); res.end(row.data); return
            }
            if (route === 'checkin-pass' && method === 'POST' && !file) {
                if (!squad || !eligible(squad)) return fail(403, 'A verified active squad is required.')
                const data = await jsonBody(req)
                const deliver = data.deliver === true
                const destination = deliver ? db.prepare("SELECT address FROM delivery_contact WHERE actor=? AND channel='email' AND address=? AND EXISTS (SELECT 1 FROM verified_account WHERE actor=?)").get(current.id, current.email, current.id) : undefined
                if (deliver && (!mail || !destination)) return fail(409, 'A configured sender and a verified email contact are required.')
                const token = randomBytes(8).toString('hex'), now = Date.now(), expires = now + 30 * 60 * 1000
                tx(db, () => {
                    const latest = captainSquad(db, decode(loadEvent(db, id)!).state, id, current.id)
                    if (!eligible(latest)) return fail(403, 'A verified active squad is required.')
                    if (deliver) {
                        const prev = db.prepare('SELECT sent FROM pass_mail WHERE event_id=? AND squad_id=?').get(id, latest.id)
                        if (prev && now - Number(prev.sent) < 60000) return fail(429, 'Wait one minute before sending another pass.')
                        db.prepare('INSERT OR REPLACE INTO pass_mail VALUES (?,?,?)').run(id, latest.id, now)
                    }
                    db.prepare('DELETE FROM checkin_pass WHERE expires<=?').run(now)
                    const count = db.prepare('SELECT count(*) AS total FROM checkin_pass WHERE event_id=? AND squad_id=?').get(id, latest.id)
                    if (Number(count?.total) > 9) return fail(429, 'Too many active passes. Try again after older passes expire.')
                    db.prepare('INSERT INTO checkin_pass VALUES (?,?,?,?)').run(digest(token), id, latest.id, expires)
                })
                const link = new URL('/login/organizer', origin)
                link.hash = 'event=' + encodeURIComponent(id) + '&checkin=' + token
                if (deliver && mail) {
                    try {
                        const image = await QRCode.toBuffer(link.href, { width: 360, margin: 2 })
                        await mail({ to: current.email, subject: 'Your ScrimBoard check-in pass', text: 'Show the attached QR to your event organizer. It expires in 30 minutes. Only the organizer can redeem it.\n\n' + link.href, attachment: { filename: 'ScrimBoard-Check-In.png', content: image.toString('base64') } })
                    }
                    catch { db.prepare('DELETE FROM checkin_pass WHERE token=?').run(digest(token)); return fail(503, 'The email could not be sent. You can still show the pass on screen.') }
                }
                return send(res, 200, { url: link.href, code: token, expires, delivered: deliver })
            }
            if (route !== 'action' || file || method !== 'POST') return fail(404, 'Not found.')
            const b = await jsonBody(req), action = asText(b.action, 32)
            const staffActions = ['verify', 'review', 'correct-results', 'publish', 'edit', 'release', 'move', 'fee', 'stream', 'add-match', 'update-match', 'start-match', 'end-match', 'release-room', 'hide-room', 'redeem-pass', 'event-settings', 'set-listing']
            const captain = ['register', 'check-in', 'submit', 'withdraw', 'invite-alternate', 'accept-alternate', 'decline-alternate', 'revoke-alternate']
            if (staffActions.includes(action) && !owns || captain.includes(action) && current.kind !== 'captain') return fail(403, 'Not permitted for this event.')
            if (!staffActions.includes(action) && !captain.includes(action)) return fail(400, 'Unknown action.')
            const proof = action === 'submit' ? parseProof(b.proof) : null
            const revision = tx(db, () => {
                const latest = loadEvent(db, id)!; const { state: old } = decode(latest)
                let next: DB; let target = current.id
                const team = current.kind === 'captain' ? captainSquad(db, old, id, current.id) : undefined
                try {
                    switch (action) {
                        case 'register':
                            if (listingStatus(db, id, e.owner, verifiedOwner).managed && !verifiedOwner && slots(old).filled >= trialCapacity) return fail(409, 'This starter event has reached its registration limit.')
                            if (alternateFor(db, id, current.id)) return fail(409, 'Respond to or leave the alternate captain assignment before creating a squad.')
                            next = register(old, current.id, asText(b.name, 32), asPlayers(b.players), allowed[0]); break
                        case 'invite-alternate': {
                            if (!team || team.id !== current.id || team.withdrawn) return fail(403, 'Only the active primary captain can invite an alternate.')
                            const email = asText(b.email, 254).trim().toLowerCase()
                            if (!emailValid(email) || !inviteAlternate(db, old, id, team.id, email)) return fail(409, 'Choose a different player account that has not joined a squad in this event.')
                            next = old; break
                        }
                        case 'accept-alternate':
                        case 'decline-alternate': {
                            const pending = alternateFor(db, id, current.id)
                            if (!pending || !old.squads.some(s => s.id === pending.squad_id && !s.withdrawn) || (action === 'accept-alternate' && pending.accepted)) return fail(404, 'No alternate invitation is available.')
                            if (action === 'accept-alternate') db.prepare('UPDATE alternate_captain SET accepted=1 WHERE event_id=? AND actor=?').run(id, current.id)
                            else db.prepare('DELETE FROM alternate_captain WHERE event_id=? AND actor=?').run(id, current.id)
                            target = pending.squad_id; if (action === 'decline-alternate') db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, target); next = old; break
                        }
                        case 'revoke-alternate': {
                            if (!team || team.id !== current.id || team.withdrawn) return fail(403, 'Only the active primary captain can remove the alternate.')
                            db.prepare('DELETE FROM alternate_captain WHERE event_id=? AND squad_id=?').run(id, current.id)
                            db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, current.id)
                            next = old; break
                        }
                        case 'check-in': target = team?.id ?? current.id; next = checkIn(old, target); break
                        case 'submit': {
                            if (!proof) return fail(400, 'A results screenshot is required.')
                            next = submit(old, team?.id ?? current.id, { match: asText(b.match, 64), place: asNumber(b.place), finishes: asNumber(b.finishes), proof: 'private' }); target = next.submissions[0].id
                            db.prepare('INSERT OR REPLACE INTO proof VALUES (?,?,?,?,?)').run(id, target, current.id, proof.type, proof.data); break
                        }
                        case 'withdraw':
                            if (!team || team.id !== current.id) return fail(403, 'Only the primary captain can withdraw the squad.')
                            next = withdraw(old, current.id, 'Captain', asText(b.reason, 160))
                            db.prepare('DELETE FROM alternate_captain WHERE event_id=? AND squad_id=?').run(id, current.id)
                            db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, current.id)
                            break
                        case 'verify': {
                            target = asText(b.squad, 64); if (!old.squads.some(s => s.id === target && !s.withdrawn && !s.verified)) return fail(409, 'No pending roster for this squad.')
                            next = { ...old, squads: old.squads.map(s => s.id === target ? { ...s, verified: true, players: s.players.map(p => ({ ...p, verified: true })) } : s) }; break
                        }
                        case 'review': {
                            target = asText(b.result, 64); const decision = b.decision; if (decision !== 'Approved' && decision !== 'Returned') return fail(400, 'Invalid review decision.')
                            next = review(old, target, decision, asText(b.note ?? '', 300)); break
                        }
                        case 'correct-results': {
                            const matchId = asText(b.match, 64), reason = asText(b.reason, 300).trim()
                            if (!old.matches.some(m => m.id === matchId)) return fail(404, 'Match not found for this event.')
                            if (!reason || !Array.isArray(b.changes) || b.changes.length < 1 || b.changes.length > MAX_MATCH_SQUADS) return fail(400, 'Choose results and enter a correction reason.')
                            const updates = new Map<string, { place: number; finishes: number }>()
                            const trace: { result: string; from: { place: number; finishes: number; state: string }; to: { place: number; finishes: number; state: string } }[] = []
                            for (const v of b.changes) {
                                if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(400, 'Invalid result correction.')
                                const rid = asText(v.id, 64), place = asNumber(v.place), finishes = asNumber(v.finishes)
                                if (updates.has(rid) || place < 1 || place > MAX_MATCH_SQUADS || finishes < 0 || finishes > 100) return fail(400, `Enter a placement from 1 to ${MAX_MATCH_SQUADS} and finishes from 0 to 100.`)
                                const row = old.submissions.find(r => r.id === rid && r.match === matchId)
                                if (!row) return fail(404, 'Result not found for this match.')
                                if (row.place !== v.expectedPlace || row.finishes !== v.expectedFinishes || row.state !== v.expectedState) return fail(409, 'A result changed. Reload and review the current scores.')
                                if (row.place === place && row.finishes === finishes) continue
                                updates.set(rid, { place, finishes })
                                trace.push({ result: rid, from: { place: row.place, finishes: row.finishes, state: row.state }, to: { place, finishes, state: row.state === 'Returned' ? 'Pending' : row.state } })
                            }
                            if (!updates.size) return fail(400, 'No score changes to save.')
                            const submissions = old.submissions.map(r => {
                                const change = updates.get(r.id)
                                return change ? { ...r, ...change, state: (r.state === 'Returned' ? 'Pending' : r.state) as typeof r.state, note: reason } : r
                            })
                            const approved = submissions.filter(r => r.match === matchId && r.state === 'Approved')
                            if (new Set(approved.map(r => r.place)).size !== approved.length) return fail(409, 'Two approved squads cannot have the same placement. Correct both ranks in one save.')
                            next = { ...old, submissions }
                            target = JSON.stringify({ match: matchId, reason, changes: trace })
                            break
                        }
                        case 'publish': next = publish(old); target = id; break
                        case 'edit': target = asText(b.squad, 64); next = updateRoster(old, target, asText(b.name, 32), asPlayers(b.players)); if (!eligible(next.squads.find(s => s.id === target))) db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, target); break
                        case 'release': target = asText(b.squad, 64); next = withdraw(old, target, 'Organizer', asText(b.reason, 160)); db.prepare('DELETE FROM alternate_captain WHERE event_id=? AND squad_id=?').run(id, target); db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, target); break
                        case 'move': { target = asText(b.squad, 64); const t = b.tier as Tier; if (!allowed.includes(t)) return fail(400, 'Invalid lobby tier.'); next = moveSquad(old, target, t, asText(b.reason, 160)); break }
                        case 'set-listing': {
                            if (!listingStatus(db, id, e.owner).managed) return fail(409, 'This event uses the existing listing rules.')
                            if (typeof b.listed !== 'boolean' || (b.listed && !verifiedOwner)) return fail(403, 'Organizer verification is required before public listing.')
                            db.prepare('UPDATE organizer_listing SET listed=? WHERE event_id=?').run(b.listed ? 1 : 0, id)
                            next = old; target = id; break
                        }
                        case 'event-settings': {
                            const title = asText(b.title, 80).trim(), organizer = asText(b.organizer, 80).trim(), capacity = asNumber(b.capacity)
                            if (!title || !organizer || capacity < 2 || capacity > MAX_MATCH_SQUADS) return fail(400, `Enter a title, organizer name, and 2 to ${MAX_MATCH_SQUADS} squad slots.`)
                            if (listingStatus(db, id, e.owner, verifiedOwner).managed && !verifiedOwner && capacity > trialCapacity && capacity > (old.capacity ?? 0)) return fail(403, 'Starter events are limited to 8 slots.')
                            if (capacity < slots(old).filled) return fail(409, 'Capacity cannot be lower than the number of squads already registered.')
                            db.prepare('UPDATE event SET title=?,organizer=? WHERE id=?').run(title, organizer, id)
                            next = { ...old, capacity }; target = id; break
                        }
                        case 'fee': {
                            // Live collection intentionally disabled; only free events mutate here.
                            if (b.rupees !== '0') return fail(409, 'Live entry fees are disabled until a payment provider is configured.')
                            next = configureFee(old, '0', []); target = id; break
                        }
                        case 'add-match': {
                            const tier = b.tier as Tier; const title = asText(b.title, 60).trim(), map = asText(b.map, 32).trim(), time = asText(b.time, 50).trim()
                            if (!allowed.includes(tier) || !title || !map || !time) return fail(400, 'Fill in a title, map, time, and valid tier.')
                            target = crypto.randomUUID(); next = { ...old, matches: [...old.matches, { id: target, tier, title, map, time, status: 'Scheduled' }] }; break
                        }
                        case 'update-match': {
                            target = asText(b.match, 64)
                            const match = old.matches.find(m => m.id === target)
                            if (!match) return fail(404, 'Match not found for this event.')
                            if (match.status !== 'Scheduled') return fail(409, 'Match settings are locked once a match goes live.')
                            if (b.status !== undefined && b.status !== match.status) return fail(409, 'Use Start match or Match ended to change status.')
                            const tier = b.tier as Tier, title = asText(b.title, 60).trim(), map = asText(b.map, 32).trim(), time = asText(b.time, 50).trim()
                            if (!allowed.includes(tier) || !title || !map || !time) return fail(400, 'Fill in a title, map, time, and valid tier.')
                            const locked = old.submissions.some(r => r.match === target) || old.published.some(r => r.match === target) || activeRooms(db, id).some(r => r.matchId === target)
                            if (tier !== match.tier && locked) return fail(409, 'The lobby tier is locked while room details are released or results exist.')
                            next = { ...old, matches: old.matches.map(m => m.id === target ? { ...m, title, map, time, tier } : m) }
                            break
                        }
                        case 'start-match':
                        case 'end-match': {
                            target = asText(b.match, 64)
                            const match = old.matches.find(m => m.id === target)
                            if (!match) return fail(404, 'Match not found for this event.')
                            const expected = action === 'start-match' ? 'Scheduled' : 'Live'
                            if (match.status !== expected) return fail(409, action === 'start-match' ? 'Only a scheduled match can go live.' : 'Only a live match can be ended.')
                            const status = action === 'start-match' ? 'Live' as const : 'Ended' as const
                            if (action === 'end-match') hideRoom(db, id, target)
                            next = { ...old, matches: old.matches.map(m => m.id === target ? { ...m, status } : m) }
                            break
                        }
                        case 'redeem-pass': {
                            const token = asText(b.token, 80).replace(/[\s-]/g, '').toLowerCase()
                            if (!/^(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(token)) return fail(400, 'Invalid check-in pass.')
                            const pass = db.prepare('SELECT squad_id FROM checkin_pass WHERE token=? AND event_id=? AND expires>?').get(digest(token), id, Date.now())
                            if (!pass) return fail(404, 'This check-in pass is invalid, expired, or already used.')
                            target = String(pass.squad_id)
                            next = checkIn(old, target)
                            db.prepare('DELETE FROM checkin_pass WHERE event_id=? AND squad_id=?').run(id, target)
                            break
                        }
                        case 'release-room':
                        case 'hide-room': {
                            target = asText(b.match, 64)
                            const match = old.matches.find(m => m.id === target)
                            if (!match) return fail(404, 'Match not found for this event.')
                            if (action === 'release-room') {
                                if (match.status !== 'Scheduled' && match.status !== 'Live') return fail(409, 'Room details cannot be released for an ended match.')
                                const roomCode = asText(b.roomCode, 32), roomPassword = asText(b.roomPassword, 32)
                                if (!/^[a-zA-Z0-9-]{1,32}$/.test(roomCode) || !/^[!-~]{1,32}$/.test(roomPassword)) return fail(400, 'Enter the BGMI room ID and room password without spaces.')
                                releaseRoom(db, id, target, roomCode, roomPassword)
                            } else if (!hideRoom(db, id, target)) return fail(404, 'No room release to hide.')
                            next = old; break
                        }
                        case 'stream': {
                            target = asText(b.match, 64); const raw = asText(b.url, 500).trim(); const v = raw ? videoId(raw) : undefined
                            const match = old.matches.find(m => m.id === target)
                            if (!match || raw && !v) return fail(400, 'Invalid match or YouTube URL.')
                            if (b.status !== undefined && b.status !== match.status) return fail(409, 'Broadcast settings cannot change the match status. Use Start match or Match ended.')
                            next = { ...old, matches: old.matches.map(m => m.id === target ? { ...m, stream: v || undefined } : m) }; break
                        }
                        default: return fail(400, 'Unknown action.')
                    }
                } catch (err) { if (err instanceof ApiError) throw err; return fail(409, err instanceof Error ? err.message : 'Action not available.') }
                db.prepare('UPDATE event SET state=?,revision=revision+1 WHERE id=?').run(JSON.stringify(next), id)
                db.prepare('INSERT INTO audit(event_id,actor,action,target,at) VALUES(?,?,?,?,?)').run(id, current.id, action, target, new Date().toISOString())
                return latest.revision + 1
            })
            return send(res, 200, { ok: true, revision })
        } catch (err) { if (res.headersSent) { res.end(); return } if (err instanceof ApiError) send(res, err.status, { error: err.message }); else { console.error('ScrimBoard request failed', err instanceof Error ? err.name : 'Error'); send(res, 500, { error: 'The request could not be completed.' }) } }
    })
}
