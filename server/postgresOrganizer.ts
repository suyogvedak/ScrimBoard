import { randomBytes } from 'node:crypto'
import { proofTarget, type Profile, type TxtLookup } from './organizerVerification.ts'
import type { StaffStore } from './postgresStaff.ts'
const columns = 'actor,status,method,target,proof,expires::float8 AS expires,checked::float8 AS checked,note'
const cooldown = 30_000, ttl = 24 * 60 * 60 * 1000
function unique(e: unknown): never {
    if (e && typeof e === 'object' && 'code' in e && e.code === '23505') throw Error('This proof is already claimed. Contact an admin.')
    throw Error('The verification change could not be saved.')
}
export function postgresOrganizer(staff: StaffStore) {
    const query = staff.query
    const one = async (q: string, v: unknown[]) => (await query(q, v)).rows[0] as Profile | undefined
    const profile = (id: string) => one('SELECT ' + columns + ' FROM scrimboard.organizer_profile WHERE actor=$1', [id])
    return {
        profile,
        verified: async (ids: string[]) => new Set((await query("SELECT actor FROM scrimboard.organizer_profile WHERE actor=ANY($1::uuid[]) AND status='verified'", [ids])).rows.map(row => String(row.actor))),
        start: async (id: string, method: string, input: string) => {
            const target = proofTarget(method, input), now = Date.now()
            const row = await one("UPDATE scrimboard.organizer_profile SET status='starter',method=$2,target=$3,proof=$4,expires=$5,checked=0,note='' WHERE actor=$1 AND status IN ('starter','rejected') AND expires < $6 RETURNING " + columns, [id, method, target, 'scrimboard-' + randomBytes(20).toString('hex'), now + ttl, now + ttl - cooldown + 1])
            if (!row) throw Error('Wait 30 seconds between codes, or ask an admin to reopen a pending or verified profile.')
            return row
        },
        check: async (id: string, lookup: TxtLookup) => {
            const now = Date.now()
            const p = await one("UPDATE scrimboard.organizer_profile SET checked=$2 WHERE actor=$1 AND status='starter' AND method='dns' AND expires>$2 AND checked<=$3 RETURNING " + columns, [id, now, now - cooldown])
            if (!p) throw Error('Generate a fresh DNS challenge first, or wait 30 seconds before checking again.')
            let records: string[][]
            try { records = await lookup('_scrimboard.' + p.target) } catch { throw Error('TXT record not found yet. Try again after it is published.') }
            if (!records.some(parts => parts.join('') === p.proof)) throw Error('The TXT record does not match your current code.')
            try {
                await query("WITH changed AS (UPDATE scrimboard.organizer_profile SET status='verified',proof='',expires=0,note='Domain control confirmed.' WHERE actor=$1 AND status='starter' AND proof=$2 AND expires>$3 RETURNING actor,target) INSERT INTO scrimboard.organizer_review_log(organizer,reviewer,decision,note) SELECT actor,actor,'dns-verified',target FROM changed", [id, p.proof, Date.now()])
            } catch (e) { unique(e) }
            const result = await profile(id)
            if (result?.status !== 'verified') throw Error('The challenge expired or changed.')
            return result
        },
        request: async (id: string) => {
            const p = await one("UPDATE scrimboard.organizer_profile SET status='pending' WHERE actor=$1 AND status='starter' AND method='manual' AND expires>$2 RETURNING " + columns, [id, Date.now()])
            if (!p) throw Error('Generate and publish a fresh public-page code first.')
            return p
        },
        list: async () => (await query("SELECT p.*,a.email,p.expires::float8 AS expires,p.checked::float8 AS checked FROM scrimboard.organizer_profile p JOIN scrimboard.staff_account a ON a.id=p.actor WHERE p.status IN ('pending','verified') ORDER BY p.status,a.email")).rows,
        decide: async (admin: string, id: string, decision: string, note: string) => {
            if (!/^[0-9a-f-]{36}$/i.test(id) || !note || !['approve', 'reject', 'revoke'].includes(decision)) throw Error('Choose a valid decision and add a review note.')
            let result: unknown
            try { result = await one("WITH changed AS (UPDATE scrimboard.organizer_profile SET status=$3,note=$4,proof='',expires=0 WHERE actor=$1 AND status=$5 AND ($6 <> 'approve' OR expires>$7) RETURNING actor) INSERT INTO scrimboard.organizer_review_log(organizer,reviewer,decision,note) SELECT actor,$2,$6,$4 FROM changed RETURNING organizer AS actor", [id, admin, decision === 'approve' ? 'verified' : 'rejected', note, decision === 'revoke' ? 'verified' : 'pending', decision, Date.now()]) } catch (e) { unique(e) }
            if (!result) throw Error('This request expired or changed. Reload the queue.')
        }
    }
}
