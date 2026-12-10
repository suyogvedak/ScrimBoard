import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { emailValid, passwordValid, tokenValid, type Mailer } from './accounts.ts'
import { digest, passwordHash, verifyPassword, type Actor } from './store.ts'

type Role = 'organizer' | 'admin'
type QueryResult = { rows: Record<string, unknown>[] }
export type PgQuery = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> }
type Account = Actor & { password_hash: string; verified_at: unknown; kind: Role }
const SQL = readFileSync(new URL('./postgresStaff.sql', import.meta.url), 'utf8')
const safeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const staffSessionSeconds = 3600
const prefixed = 'staff.'
export const isStaffSession = (token: string) => token.startsWith(prefixed)
const actorFields = 'id,email,kind'
export function staffQueries(sql: PgQuery) {
    const first = async<T>(statement: string, values: unknown[] = []) => (await sql.query(statement, values)).rows[0] as T | undefined
    const get = (email: string) => first<Account>('SELECT ' + actorFields + ',password_hash,verified_at FROM scrimboard.staff_account WHERE email=$1', [email])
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
        if (!verifyPassword(password, a?.password_hash) || a?.kind !== expected) return null
        return { actor: { id: a.id, email: a.email, kind: a.kind } satisfies Actor, verified: !!a.verified_at }
    }
    return {
        migrate: () => sql.query(SQL).then(() => undefined),
        create, authenticate,
        hasEmail: async (email: string) => !!await first("SELECT id FROM scrimboard.staff_account WHERE email=$1", [email]),
        pendingOrganizer: async (email: string) => {
            const account = await get(email)
            return account?.kind === 'organizer' && !account.verified_at ? { id: account.id, email: account.email, kind: 'organizer' } satisfies Actor : null
        },
        requestEmail: async (actor: Actor, mail: Mailer) => {
            if (actor.kind !== 'organizer') throw Error('Only organizers use email verification.')
            const code = randomBytes(32).toString('hex'), key = digest(code)
            const available = await first<{ actor: string }>("INSERT INTO scrimboard.staff_email_challenge(token_hash,actor,expires_at) VALUES($1,$2,now()+interval '30 minutes') ON CONFLICT (actor) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at WHERE scrimboard.staff_email_challenge.expires_at<=now()+interval '29 minutes' RETURNING actor", [key, actor.id])
            if (!available) return
            try { await mail({ to: actor.email, subject: 'Verify your ScrimBoard organizer email', text: 'Paste this one-time code into the Organizer signup page. It expires in 30 minutes. If you did not sign up, ignore this email.\n\n' + code }) }
            catch (e) { await sql.query('DELETE FROM scrimboard.staff_email_challenge WHERE token_hash=$1', [key]); throw e }
        },
        verifyEmail: async (email: string, password: string, code: string) => {
            if (!tokenValid(code) || !passwordValid(password)) return false
            const challenge = await first<{ actor: string }>("SELECT c.actor FROM scrimboard.staff_email_challenge c JOIN scrimboard.staff_account s ON s.id=c.actor WHERE s.email=$1 AND c.token_hash=$2 AND c.expires_at>now() AND s.kind='organizer' AND s.verified_at IS NULL", [email, digest(code)])
            if (!challenge) return false
            const row = await first<{ id: string }>("WITH consumed AS (DELETE FROM scrimboard.staff_email_challenge WHERE actor=$1 AND token_hash=$2 AND expires_at>now() RETURNING actor) UPDATE scrimboard.staff_account s SET verified_at=now(),password_hash=$3 FROM consumed c WHERE s.id=c.actor AND s.kind='organizer' AND s.verified_at IS NULL RETURNING s.id", [challenge.actor, digest(code), passwordHash(password)])
            return !!row
        },
        startSession: async (actor: Actor) => {
            if (Math.random() < 0.02) await sql.query('DELETE FROM scrimboard.staff_session WHERE expires_at<=now()')
            const token = prefixed + randomBytes(32).toString('hex')
            await sql.query("INSERT INTO scrimboard.staff_session(token_hash,actor,expires_at) VALUES($1,$2,now()+interval '1 hour')", [digest(token), actor.id])
            return token
        },
        session: async (token: string) => {
            if (!/^staff\.[0-9a-f]{64}$/.test(token)) return undefined
            return first<Actor>('SELECT a.id,a.email,a.kind FROM scrimboard.staff_session s JOIN scrimboard.staff_account a ON s.actor=a.id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.verified_at IS NOT NULL', [digest(token)])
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
