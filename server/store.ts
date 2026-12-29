import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { MAX_MATCH_SQUADS, DEFAULT_SQUAD_CAPACITY, type DB, type Tier } from '../src/domain.ts'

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

export function openStore(path: string) {
    const db = new DatabaseSync(path)
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS account(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('captain','organizer')));
 CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES account(id),expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS event(id TEXT PRIMARY KEY,title TEXT NOT NULL,organizer TEXT NOT NULL,owner TEXT NOT NULL REFERENCES account(id),tiers TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY,event_id TEXT NOT NULL REFERENCES event(id),actor TEXT NOT NULL REFERENCES account(id),action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS login_attempt(bucket TEXT PRIMARY KEY,hits INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS proof(event_id TEXT NOT NULL REFERENCES event(id),result_id TEXT NOT NULL,actor TEXT NOT NULL REFERENCES account(id),type TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(event_id,result_id));
 CREATE TABLE IF NOT EXISTS firebase_account(actor TEXT PRIMARY KEY REFERENCES account(id),uid TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS organizer_profile(actor TEXT PRIMARY KEY REFERENCES account(id),status TEXT NOT NULL,method TEXT NOT NULL,target TEXT NOT NULL,proof TEXT NOT NULL,expires INTEGER NOT NULL,checked INTEGER NOT NULL,note TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_review_log(actor TEXT NOT NULL REFERENCES account(id),reviewer TEXT NOT NULL REFERENCES account(id),decision TEXT NOT NULL,note TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_listing(event_id TEXT PRIMARY KEY REFERENCES event(id),listed INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS organizer_signup_invite(code TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS firebase_session(token TEXT PRIMARY KEY REFERENCES session(token) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS platform_admin(actor TEXT PRIMARY KEY REFERENCES account(id));
 CREATE TABLE IF NOT EXISTS delivery_contact(actor TEXT PRIMARY KEY REFERENCES account(id),channel TEXT NOT NULL CHECK(channel IN ('email','phone')),address TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS checkin_pass(token TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS pass_mail(event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,sent INTEGER NOT NULL,PRIMARY KEY(event_id,squad_id));
 CREATE TABLE IF NOT EXISTS alternate_captain(event_id TEXT NOT NULL REFERENCES event(id),squad_id TEXT NOT NULL,actor TEXT NOT NULL REFERENCES account(id),accepted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(event_id,squad_id),UNIQUE(event_id,actor));
 CREATE TABLE IF NOT EXISTS verified_account(actor TEXT PRIMARY KEY REFERENCES account(id));
 CREATE TABLE IF NOT EXISTS account_link(token TEXT PRIMARY KEY,purpose TEXT NOT NULL CHECK(purpose IN ('signup','reset')),email TEXT NOT NULL,actor TEXT REFERENCES account(id),expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS account_link_email ON account_link(email,purpose);
 CREATE TABLE IF NOT EXISTS account_attempt(bucket TEXT PRIMARY KEY,hits INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS account_identity(actor TEXT PRIMARY KEY REFERENCES account(id),public_id TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',ign TEXT NOT NULL DEFAULT '',uid TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS event_owner ON event(owner);
 CREATE TABLE IF NOT EXISTS match_room(event_id TEXT NOT NULL REFERENCES event(id),match_id TEXT NOT NULL,version TEXT NOT NULL,room_code TEXT NOT NULL,room_password TEXT NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(event_id,match_id));`)
    db.exec("INSERT OR IGNORE INTO account_identity(actor,public_id) SELECT owner,lower(hex(randomblob(16))) FROM event GROUP BY owner")
    return db
}
export type Store = ReturnType<typeof openStore>
export function tx<T>(db: Store, fn: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try { const out = fn(); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e }
}
export function addAccount(db: Store, email: string, password: string, kind: Actor['kind']) {
    email = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 14 || password.length > 128 || !['captain', 'organizer', 'admin'].includes(kind)) throw Error('Enter a valid email and a password of 14 to 128 characters.')
    const id = crypto.randomUUID()
    const hash = passwordHash(password)
    const insert = () => {
        db.prepare('INSERT INTO account VALUES (?,?,?,?)').run(id, email, hash, kind === 'admin' ? 'captain' : kind)
        if (kind === 'admin') db.prepare('INSERT INTO platform_admin VALUES (?)').run(id)
    }
    if (kind === 'admin') tx(db, insert); else insert()
    return id
}
export function addEvent(db: Store, event: { id: string; title: string; organizer: string; owner: string; tiers: Tier[]; state: DB }) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.id) || !event.title.trim() || !event.organizer.trim()) throw Error('Invalid event name or slug.')
    const cap = event.state.capacity ?? DEFAULT_SQUAD_CAPACITY
    if (!Number.isInteger(cap) || cap < 2 || cap > MAX_MATCH_SQUADS) throw Error(`Event capacity must be 2 to ${MAX_MATCH_SQUADS} squads.`)
    const owner = db.prepare("SELECT id FROM account WHERE id=? AND kind='organizer'").get(event.owner)
    if (!owner) throw Error('An organizer account must own the event.')
    db.prepare('INSERT INTO event(id,title,organizer,owner,tiers,state) VALUES(?,?,?,?,?,?)').run(event.id, event.title, event.organizer, event.owner, JSON.stringify(event.tiers), JSON.stringify(event.state))
    db.prepare('INSERT OR IGNORE INTO account_identity(actor,public_id) VALUES (?,lower(hex(randomblob(16))))').run(event.owner)
}
export function loadEvent(db: Store, id: string) {
    return db.prepare('SELECT * FROM event WHERE id=?').get(id) as EventRow | undefined
}
