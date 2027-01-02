import { AsyncLocalStorage } from 'node:async_hooks'
import pg from 'pg'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { MAX_MATCH_SQUADS, DEFAULT_SQUAD_CAPACITY, type DB, type Tier } from '../../src/domain.ts'

export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
    return salt + ':' + scryptSync(password, salt, 64).toString('hex')
}
const dummy = passwordHash('invalid-account-fallback')
export function verifyPassword(password: string, existing?: string) {
    const record = existing ?? dummy; const [salt, hash] = record.split(':')
    return timingSafeEqual(Buffer.from(passwordHash(password, salt).split(':')[1], 'hex'), Buffer.from(hash, 'hex')) && !!existing
}
export type Actor = { id: string; email: string; kind: 'captain' | 'organizer' | 'admin' }
export type EventRow = { id: string; title: string; organizer: string; owner: string; tiers: string; state: string; revision: number }

type Row = Record<string, any>
export type SqlClient = { query: (sql: string, values?: any[]) => Promise<{ rows: Row[]; rowCount?: number | null; affectedRows?: number }>; release?: () => void }
export type SqlPool = { connect: () => Promise<SqlClient>; end?: () => Promise<void> }
const schema = `CREATE SCHEMA IF NOT EXISTS scrimboard_event;
SET LOCAL search_path = scrimboard_event, pg_catalog;
 CREATE TABLE IF NOT EXISTS account(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('captain','organizer')));
 CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES account(id),expires BIGINT NOT NULL);
 CREATE TABLE IF NOT EXISTS event(id TEXT PRIMARY KEY,title TEXT NOT NULL,organizer TEXT NOT NULL,owner TEXT NOT NULL REFERENCES account(id),tiers TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS audit(seq BIGSERIAL PRIMARY KEY,event_id TEXT NOT NULL REFERENCES event(id),actor TEXT NOT NULL REFERENCES account(id),action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS login_attempt(bucket TEXT PRIMARY KEY,hits INTEGER NOT NULL,expires BIGINT NOT NULL);
 CREATE TABLE IF NOT EXISTS proof(event_id TEXT NOT NULL REFERENCES event(id),result_id TEXT NOT NULL,actor TEXT NOT NULL REFERENCES account(id),type TEXT NOT NULL,data BYTEA NOT NULL,PRIMARY KEY(event_id,result_id));
 CREATE TABLE IF NOT EXISTS firebase_account(actor TEXT PRIMARY KEY REFERENCES account(id),uid TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS organizer_profile(actor TEXT PRIMARY KEY REFERENCES account(id),status TEXT NOT NULL,method TEXT NOT NULL,target TEXT NOT NULL,proof TEXT NOT NULL,expires BIGINT NOT NULL,checked BIGINT NOT NULL,note TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_review_log(actor TEXT NOT NULL REFERENCES account(id),reviewer TEXT NOT NULL REFERENCES account(id),decision TEXT NOT NULL,note TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_listing(event_id TEXT PRIMARY KEY REFERENCES event(id),listed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_signup_invite(code TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,expires BIGINT NOT NULL);
 CREATE TABLE IF NOT EXISTS firebase_session(token TEXT PRIMARY KEY REFERENCES session(token) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS platform_admin(actor TEXT PRIMARY KEY REFERENCES account(id));
 CREATE TABLE IF NOT EXISTS delivery_contact(actor TEXT PRIMARY KEY REFERENCES account(id),channel TEXT NOT NULL CHECK(channel IN ('email','phone')),address TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS checkin_pass(token TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,expires BIGINT NOT NULL);
 CREATE TABLE IF NOT EXISTS pass_mail(event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,sent BIGINT NOT NULL,PRIMARY KEY(event_id,squad_id));
 CREATE TABLE IF NOT EXISTS alternate_captain(event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,actor TEXT NOT NULL REFERENCES account(id),accepted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(event_id,squad_id),UNIQUE(event_id,actor));
 CREATE TABLE IF NOT EXISTS verified_account(actor TEXT PRIMARY KEY REFERENCES account(id));
 CREATE TABLE IF NOT EXISTS account_link(token TEXT PRIMARY KEY,purpose TEXT NOT NULL CHECK(purpose IN ('signup','reset')),email TEXT NOT NULL,actor TEXT REFERENCES account(id),expires BIGINT NOT NULL);
 CREATE INDEX IF NOT EXISTS account_link_email ON account_link(email,purpose);
 CREATE TABLE IF NOT EXISTS account_attempt(bucket TEXT PRIMARY KEY,hits INTEGER NOT NULL,expires BIGINT NOT NULL);
 CREATE TABLE IF NOT EXISTS account_identity(actor TEXT PRIMARY KEY REFERENCES account(id),public_id TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',ign TEXT NOT NULL DEFAULT '',uid TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS event_owner ON event(owner);
 CREATE TABLE IF NOT EXISTS match_room(event_id TEXT NOT NULL REFERENCES event(id),match_id TEXT NOT NULL,version TEXT NOT NULL,room_code TEXT NOT NULL,room_password TEXT NOT NULL,expires_at BIGINT NOT NULL,PRIMARY KEY(event_id,match_id));`
const replacements: Record<string, string> = { match_room: 'event_id,match_id', delivery_contact: 'actor', pass_mail: 'event_id,squad_id', proof: 'event_id,result_id' }
const replacedColumns: Record<string, string[]> = { match_room: ['version', 'room_code', 'room_password', 'expires_at'], delivery_contact: ['channel', 'address'], pass_mail: ['sent'], proof: ['actor', 'type', 'data'] }
function sqlForPg(input: string) {
    let q = input.replace(/lower\(hex\(randomblob\(16\)\)\)/g, "replace(gen_random_uuid()::text, '-', '')")
        .replace(/\bAS (matchId|expiresAt|roomCode|roomPassword|firebaseUid|firebaseSession|firebaseLinked)\b/g, 'AS "$1"')
        .replace(/\binstr\(/g, 'strpos(')
        .replace(/json_each\(e\.state,'\$\.squads'\)/g, "jsonb_array_elements(e.state::jsonb->'squads')")
        .replace(/json_extract\(s\.value,'\$\.id'\)/g, "s.value->>'id'")
        .replace(/json_each\(\?\)/g, 'jsonb_array_elements_text(?::jsonb)')
    if (/^INSERT OR IGNORE /i.test(q)) q = q.replace(/^INSERT OR IGNORE /i, 'INSERT ') + ' ON CONFLICT DO NOTHING'
    const replace = /^INSERT OR REPLACE INTO (\w+) /i.exec(q)
    if (replace) { const table = replace[1]; if (!replacements[table]) throw Error('Unsupported replacement table.'); q = q.replace(/^INSERT OR REPLACE /i, 'INSERT ') + ' ON CONFLICT (' + replacements[table] + ') DO UPDATE SET ' + replacedColumns[table].map(c => c + '=excluded.' + c).join(',') }
    if (/INSERT INTO (login_attempt|account_attempt) /i.test(q)) q = q.replace('SET hits=hits+1', 'SET hits=' + (/INSERT INTO (login_attempt|account_attempt) /i.exec(q)![1]) + '.hits+1')
    let n = 0; return q.replace(/\?/g, () => '$' + (++n))
}
export class Store {
    private readonly context = new AsyncLocalStorage<SqlClient>()
    private readonly pool: SqlPool; constructor(pool: SqlPool) { this.pool = pool }
    async initialize() { await this.tx(async () => { await this.context.getStore()!.query(schema) }, false) }
    async tx<T>(fn: () => T | Promise<T>, setPath = true, lock = true): Promise<T> {
        if (this.context.getStore()) return await fn()
        const c = await this.pool.connect()
        try {
            await c.query('BEGIN')
            // Serialize mutation transactions across serverless instances to protect seats, scores and sessions.
            if (lock) await c.query('SELECT pg_advisory_xact_lock(1935772121)')
            if (setPath) await c.query('SET LOCAL search_path = scrimboard_event, pg_catalog')
            const result = await this.context.run(c, fn)
            await c.query('COMMIT'); return result
        } catch (e) { try { await c.query('ROLLBACK') } catch { }; throw e } finally { c.release?.() }
    }
    private async statement(query: string, values: any[]) {
        const run = async () => this.context.getStore()!.query(sqlForPg(query), values)
        return this.context.getStore() ? run() : this.tx(run, true, !/^SELECT\b/i.test(query))
    }
    prepare(query: string) {
        return {
            get: async (...values: any[]) => { const r = await this.statement(query, values); return r.rows[0] },
            all: async (...values: any[]) => { const r = await this.statement(query, values); return r.rows },
            run: async (...values: any[]) => { const r = await this.statement(query, values); return { changes: r.rowCount ?? r.affectedRows ?? 0 } },
        }
    }
    async close() { await this.pool.end?.() }
}
export async function openStore(connectionString: string) {
    const pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 10000, types: { getTypeParser: (oid, format) => oid === 20 ? ((v: string) => Number(v)) : pg.types.getTypeParser(oid, format) } })
    const db = new Store(pool as unknown as SqlPool)
    try { await db.initialize(); return db } catch (e) { await db.close(); throw e }
}
export function tx<T>(db: Store, fn: () => T | Promise<T>) { return db.tx(fn) }
export async function addAccount(db: Store, email: string, password: string, kind: Actor['kind']) {
    email = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 14 || password.length > 128 || !['captain', 'organizer', 'admin'].includes(kind)) throw Error('Enter a valid email and a password of 14 to 128 characters.')
    const id = crypto.randomUUID()
    const hash = passwordHash(password)
    const insert = async () => {
        ; (await db.prepare('INSERT INTO account VALUES (?,?,?,?)').run(id, email, hash, kind === 'admin' ? 'captain' : kind))
        if (kind === 'admin') (await db.prepare('INSERT INTO platform_admin VALUES (?)').run(id))
    }
    if (kind === 'admin') (await tx(db, insert)); else (await insert())
    return id
}
export async function addEvent(db: Store, event: { id: string; title: string; organizer: string; owner: string; tiers: Tier[]; state: DB }) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.id) || !event.title.trim() || !event.organizer.trim()) throw Error('Invalid event name or slug.')
    const cap = event.state.capacity ?? DEFAULT_SQUAD_CAPACITY
    if (!Number.isInteger(cap) || cap < 2 || cap > MAX_MATCH_SQUADS) throw Error(`Event capacity must be 2 to ${MAX_MATCH_SQUADS} squads.`)
    const owner = (await db.prepare("SELECT id FROM account WHERE id=? AND kind='organizer'").get(event.owner))
    if (!owner) throw Error('An organizer account must own the event.')
        ; (await db.prepare('INSERT INTO event(id,title,organizer,owner,tiers,state) VALUES(?,?,?,?,?,?)').run(event.id, event.title, event.organizer, event.owner, JSON.stringify(event.tiers), JSON.stringify(event.state)))
        ; (await db.prepare('INSERT OR IGNORE INTO account_identity(actor,public_id) VALUES (?,lower(hex(randomblob(16))))').run(event.owner))
}
export async function loadEvent(db: Store, id: string) {
    return (await db.prepare('SELECT * FROM event WHERE id=?').get(id)) as EventRow | undefined
}
