import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { emailValid, passwordValid, tokenValid, type Mailer } from './accounts.ts'
import { digest, passwordHash, verifyPassword, type Actor } from './store.ts'
import type { Profile } from './organizerVerification.ts'

type Role = 'organizer' | 'admin'
type QueryResult = { rows: Record<string, unknown>[] }
export type PgQuery = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> }
type Account = Actor & { password_hash: string; verified_at: unknown; kind: Role; session_version: number; firebase_project: string | null; firebase_uid: string | null }
const SQL = readFileSync(new URL('./postgresStaff.sql', import.meta.url), 'utf8')
const safeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const staffSessionSeconds = 3600
const prefixed = 'staff.'
export const isStaffSession = (token: string) => token.startsWith(prefixed)
const actorFields = 'id,email,kind'
export function staffQueries(sql: PgQuery) {
    const first = async<T>(statement: string, values: unknown[] = []) => (await sql.query(statement, values)).rows[0] as T | undefined
    const get = (email: string) => first<Account>('SELECT ' + actorFields + ',password_hash,verified_at,session_version,firebase_project,firebase_uid FROM scrimboard.staff_account WHERE email=$1', [email])
    const create = async (input: { id?: string; email: string; password: string; kind: Role; ownerApproved: boolean }) => {
        const { kind, password, ownerApproved } = input, email = input.email.trim().toLowerCase()
        const id = input.id ?? randomUUID()
        if (!safeId.test(id) || !emailValid(email) || !passwordValid(password) || (kind !== 'organizer' && kind !== 'admin') || (kind === 'admin' && !ownerApproved)) throw Error('Choose a valid staff role and email, and a password of 14 to 128 characters.')
        const q = kind === 'organizer'
            ? 'WITH created AS (INSERT INTO scrimboard.staff_account(id,email,kind,password_hash,verified_at) VALUES ($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() ELSE NULL END) ON CONFLICT (email) DO NOTHING RETURNING id) INSERT INTO scrimboard.organizer_profile(actor) SELECT id FROM created RETURNING actor AS id'
            : 'INSERT INTO scrimboard.staff_account(id,email,kind,password_hash,verified_at) VALUES ($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() ELSE NULL END) ON CONFLICT (email) DO NOTHING RETURNING id'
        const result = await first<{ id: string }>(q, [id, email, kind, passwordHash(ownerApproved ? password : randomBytes(32).toString('hex')), ownerApproved])
        return result ? { id, email, kind } satisfies Actor : null
    }
    const authenticate = async (email: string, password: string, expected: Role) => {
        const a = await get(email)
        if (!verifyPassword(password, a?.password_hash) || a?.kind !== expected || a.firebase_uid) return null
        return { actor: { id: a.id, email: a.email, kind: a.kind } satisfies Actor, verified: !!a.verified_at, sessionVersion: a.session_version }
    }
    return {
        migrate: () => sql.query(SQL).then(() => undefined),
        // The review actor is authenticated in a separate local database; keep its UUID in
        // the audit record without copying its account or credential to the Organizer DB.
        migrateExternalReviewers: () => sql.query('ALTER TABLE scrimboard.organizer_review_log DROP CONSTRAINT IF EXISTS organizer_review_log_reviewer_fkey').then(() => undefined),
        create, authenticate,
        organizerProvider: async (email: string) => {
            const a = await get(email)
            return a ? { kind: a.kind, verified: !!a.verified_at, linked: !!a.firebase_uid } : undefined
        },
        firebaseOrganizer: async (project: string, uid: string, email: string) => {
            const a = await get(email)
            if (a?.kind !== 'organizer' || !a.verified_at || a.firebase_project !== project || a.firebase_uid !== uid) return null
            return { actor: { id: a.id, email: a.email, kind: a.kind } satisfies Actor, sessionVersion: a.session_version }
        },
        linkFirebaseOrganizer: async (actorId: string, email: string, version: number, project: string, uid: string) => {
            const result = await first<{ id: string }>(`UPDATE scrimboard.staff_account SET firebase_project=$4,firebase_uid=$5,session_version=session_version+1
    WHERE id=$1 AND email=$2 AND session_version=$3 AND kind='organizer' AND verified_at IS NOT NULL AND firebase_uid IS NULL
    RETURNING id`, [actorId, email, version, project, uid])
            return !!result
        },
        createFirebaseOrganizer: async (email: string, project: string, uid: string, legacyId?: string, profile?: Profile) => {
            if (!emailValid(email) || !uid || uid.length > 128 || (legacyId && !safeId.test(legacyId))) return false
            const answer = await first<{ id: string }>(`WITH created AS (
    INSERT INTO scrimboard.staff_account(id,email,kind,password_hash,verified_at,firebase_project,firebase_uid)
    VALUES ($1,$2,'organizer',$3,now(),$4,$5)
    ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,verified_at=now(),
     firebase_project=excluded.firebase_project,firebase_uid=excluded.firebase_uid,session_version=scrimboard.staff_account.session_version+1
    WHERE scrimboard.staff_account.kind='organizer' AND scrimboard.staff_account.verified_at IS NULL AND scrimboard.staff_account.firebase_uid IS NULL
     AND ($6::uuid IS NULL OR scrimboard.staff_account.id=$6::uuid)
    RETURNING id
   ), profiled AS (
    INSERT INTO scrimboard.organizer_profile(actor,status,method,target,proof,expires,checked,note)
    SELECT id,$7,$8,$9,$10,$11,$12,$13 FROM created ON CONFLICT(actor) DO NOTHING
   ) SELECT id FROM created`, [legacyId ?? randomUUID(), email, passwordHash(randomBytes(32).toString('hex')), project, uid, legacyId ?? null, profile?.status ?? 'starter', profile?.method ?? '', profile?.target ?? '', profile?.proof ?? '', profile?.expires ?? 0, profile?.checked ?? 0, profile?.note ?? ''])
            return !!answer
        },
        requestOrganizerSignup: async (email: string, legacyId: string | null, mail: Mailer) => {
            const code = randomBytes(32).toString('hex'), key = digest(code)
            const available = await first<{ email: string }>(`INSERT INTO scrimboard.organizer_signup_challenge(email,token_hash,legacy_actor,expires_at)
    SELECT $1,$2,$3,now()+interval '30 minutes' WHERE NOT EXISTS (
     SELECT 1 FROM scrimboard.staff_account WHERE email=$1 AND (kind<>'organizer' OR verified_at IS NOT NULL)
    ) ON CONFLICT (email) DO UPDATE SET token_hash=excluded.token_hash,legacy_actor=excluded.legacy_actor,expires_at=excluded.expires_at
    WHERE scrimboard.organizer_signup_challenge.expires_at<=now()+interval '29 minutes' RETURNING email`, [email, key, legacyId])
            if (!available) return
            try { await mail({ to: email, subject: 'Verify your ScrimBoard organizer email', text: 'Paste this one-time code into Organizer signup. It expires in 30 minutes. If you did not request this, ignore it.\n\n' + code }) }
            catch (e) { await sql.query('DELETE FROM scrimboard.organizer_signup_challenge WHERE token_hash=$1', [key]); throw e }
        },
        completeOrganizerSignup: async (email: string, password: string, code: string, legacyId: string | null, profile?: Profile) => {
            if (!tokenValid(code) || !passwordValid(password) || (legacyId && !safeId.test(legacyId))) return false
            const key = digest(code)
            const challenge = await first<{ email: string }>(`SELECT email FROM scrimboard.organizer_signup_challenge
    WHERE email=$1 AND token_hash=$2 AND legacy_actor IS NOT DISTINCT FROM $3::uuid AND expires_at>now()`, [email, key, legacyId])
            if (!challenge) return false
            const changed = await first<{ id: string }>(`WITH consumed AS (
    DELETE FROM scrimboard.organizer_signup_challenge
    WHERE email=$1 AND token_hash=$2 AND legacy_actor IS NOT DISTINCT FROM $3::uuid AND expires_at>now() RETURNING email
   ), created AS (
    INSERT INTO scrimboard.staff_account(id,email,kind,password_hash,verified_at)
    SELECT $4,email,'organizer',$5,now() FROM consumed
    ON CONFLICT (email) DO UPDATE SET password_hash=excluded.password_hash,verified_at=excluded.verified_at
    WHERE scrimboard.staff_account.kind='organizer' AND scrimboard.staff_account.verified_at IS NULL
      AND ($3::uuid IS NULL OR scrimboard.staff_account.id=$3::uuid)
    RETURNING id
   ), profiled AS (
    INSERT INTO scrimboard.organizer_profile(actor,status,method,target,proof,expires,checked,note)
    SELECT id,$6,$7,$8,$9,$10,$11,$12 FROM created ON CONFLICT (actor) DO NOTHING
   ) SELECT id FROM created`, [email, key, legacyId, legacyId ?? randomUUID(), passwordHash(password), profile?.status ?? 'starter', profile?.method ?? '', profile?.target ?? '', profile?.proof ?? '', profile?.expires ?? 0, profile?.checked ?? 0, profile?.note ?? ''])
            return !!changed
        },
        requestOrganizerReset: async (email: string, mail: Mailer) => {
            const code = randomBytes(32).toString('hex'), key = digest(code)
            const available = await first<{ actor: string }>(`INSERT INTO scrimboard.organizer_password_reset(actor,token_hash,expires_at)
    SELECT id,$2,now()+interval '30 minutes' FROM scrimboard.staff_account WHERE email=$1 AND kind='organizer' AND verified_at IS NOT NULL AND firebase_uid IS NULL
    ON CONFLICT (actor) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at
    WHERE scrimboard.organizer_password_reset.expires_at<=now()+interval '29 minutes' RETURNING actor`, [email, key])
            if (!available) return
            try { await mail({ to: email, subject: 'Reset your ScrimBoard organizer password', text: 'Enter this one-time reset code on the ScrimBoard Organizer password reset page. It expires in 30 minutes. If you did not request a reset, ignore this email.\n\n' + code }) }
            catch (e) { await sql.query('DELETE FROM scrimboard.organizer_password_reset WHERE token_hash=$1', [key]); throw e }
        },
        completeOrganizerReset: async (email: string, password: string, code: string) => {
            if (!tokenValid(code) || !passwordValid(password)) return false
            const key = digest(code)
            const challenge = await first<{ actor: string }>(`SELECT r.actor FROM scrimboard.organizer_password_reset r
    JOIN scrimboard.staff_account s ON s.id=r.actor WHERE s.email=$1 AND s.kind='organizer' AND s.verified_at IS NOT NULL AND s.firebase_uid IS NULL
    AND r.token_hash=$2 AND r.expires_at>now()`, [email, key])
            if (!challenge) return false
            const changed = await first<{ id: string }>(`WITH consumed AS (
    DELETE FROM scrimboard.organizer_password_reset WHERE actor=$1 AND token_hash=$2 AND expires_at>now() RETURNING actor
   ), updated AS (
    UPDATE scrimboard.staff_account s SET password_hash=$3,session_version=session_version+1 FROM consumed c
    WHERE s.id=c.actor AND s.kind='organizer' AND s.verified_at IS NOT NULL AND s.firebase_uid IS NULL RETURNING s.id
   ), invalidated AS (
    DELETE FROM scrimboard.staff_session WHERE actor IN (SELECT id FROM updated)
   ) SELECT id FROM updated`, [challenge.actor, key, passwordHash(password)])
            return !!changed
        },
        hasEmail: async (email: string) => !!await first("SELECT id FROM scrimboard.staff_account WHERE email=$1", [email]),
        startSession: async (actor: Actor, sessionVersion = 0) => {
            if (Math.random() < 0.02) await sql.query('DELETE FROM scrimboard.staff_session WHERE expires_at<=now()')
            const token = prefixed + randomBytes(32).toString('hex')
            await sql.query("INSERT INTO scrimboard.staff_session(token_hash,actor,expires_at,session_version) VALUES($1,$2,now()+interval '1 hour',$3)", [digest(token), actor.id, sessionVersion])
            return token
        },
        session: async (token: string) => {
            if (!/^staff\.[0-9a-f]{64}$/.test(token)) return undefined
            return first<Actor>('SELECT a.id,a.email,a.kind FROM scrimboard.staff_session s JOIN scrimboard.staff_account a ON s.actor=a.id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.verified_at IS NOT NULL AND a.session_version=s.session_version', [digest(token)])
        },
        signOut: async (token: string) => { if (/^staff\.[0-9a-f]{64}$/.test(token)) await sql.query('DELETE FROM scrimboard.staff_session WHERE token_hash=$1', [digest(token)]) },
        staffOrganizer: (id: string) => first<Actor>("SELECT id,email,kind FROM scrimboard.staff_account WHERE id=$1 AND kind='organizer' AND verified_at IS NOT NULL", [id]),
        organizerList: async (search: string) => (await sql.query("SELECT a.id,a.email,p.status FROM scrimboard.staff_account a JOIN scrimboard.organizer_profile p ON a.id=p.actor WHERE a.verified_at IS NOT NULL AND ($1='' OR starts_with(a.email,$1) OR a.id::text=$1) ORDER BY a.email LIMIT 50", [search])).rows,
        query: sql.query.bind(sql)
    }
}
export type StaffStore = ReturnType<typeof staffQueries>
export function connectStaff(connectionString: string) {
    const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3000, statement_timeout: 5000, max: 5 })
    pool.on('error', () => console.error('ScrimBoard PostgreSQL idle connection closed.'))
    return { staff: staffQueries(pool), close: () => pool.end() }
}
