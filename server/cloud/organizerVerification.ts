import { randomBytes } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { domainToASCII } from 'node:url'
import { tx, type Store } from './store.ts'

export const trialCapacity = 8
export const trialEvents = 3
export type Profile = { actor: string; status: 'starter' | 'pending' | 'verified' | 'rejected'; method: string; target: string; proof: string; expires: number; checked: number; note: string }
export async function organizerProfile(db: Store, actor: string) {
    return (await db.prepare('SELECT * FROM organizer_profile WHERE actor=?').get(actor)) as Profile | undefined
}
export async function addOrganizerProfile(db: Store, actor: string) {
    ; (await db.prepare("INSERT OR IGNORE INTO organizer_profile VALUES (?,'starter','','','',0,0,'')").run(actor))
}
export async function organizerManaged(db: Store, actor: string) { return !!(await organizerProfile(db, actor)) }
export async function organizerVerified(db: Store, actor: string) { return (await organizerProfile(db, actor))?.status === 'verified' }
export function proofTarget(method: string, input: string) {
    let target: string
    if (method === 'dns') {
        target = domainToASCII(input.trim().toLowerCase().replace(/\.$/, ''))
        if (target.length > 220 || ! /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(target) || /\.(?:localhost|local|test|invalid|example|internal|onion|lan|corp)$/.test(target)) throw Error('Enter a public hostname you control, without https://.')
    } else if (method === 'manual') {
        const url = new URL(input.trim()), host = url.hostname.toLowerCase().replace(/\.$/, '')
        if (url.protocol !== 'https:' || url.username || url.password || url.port || host.length > 253 ||
            !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host) ||
            /\.(?:localhost|local|test|invalid|example|internal|onion|lan|corp|intranet|home|arpa)$/.test(host)) throw Error('Enter a public HTTPS domain page for the group, not a local or IP address.')
        url.hostname = host; url.hash = ''; url.search = ''
        target = url.href
        if (target.length > 300) throw Error('The link is too long.')
    } else throw Error('Choose a verification method.')
    return target
}
export async function startProof(db: Store, actor: string, method: string, input: string) {
    return (await tx(db, async () => {
        const profile = (await organizerProfile(db, actor))
        if (!profile) throw Error('This account uses the existing organizer setup.')
        if (profile.status === 'verified' || profile.status === 'pending') throw Error('Ask an admin to reopen your existing verification before switching proof.')
        const now = Date.now()
        if (profile.expires > now && profile.expires - 24 * 3600 * 1000 + 30_000 > now) throw Error('Wait 30 seconds before issuing another code.')
        const target = proofTarget(method, input)
        const proof = 'scrimboard-' + randomBytes(20).toString('hex')
            ; (await db.prepare("UPDATE organizer_profile SET status='starter',method=?,target=?,proof=?,expires=?,checked=0,note='' WHERE actor=?").run(method, target, proof, now + 24 * 3600 * 1000, actor))
        return (await organizerProfile(db, actor))
    }))
}
export type TxtLookup = (name: string) => Promise<string[][]>
export const lookupTxt: TxtLookup = (name) => new Resolver({ timeout: 1800, tries: 2 }).resolveTxt(name)
export async function checkDnsProof(db: Store, actor: string, lookup: TxtLookup) {
    const profile = (await organizerProfile(db, actor)), now = Date.now()
    if (!profile || profile.status !== 'starter' || profile.method !== 'dns' || profile.expires <= now) throw Error('Generate a fresh DNS challenge first.')
    if (now - profile.checked < 30_000) throw Error('Wait 30 seconds before checking again.')
        ; (await db.prepare('UPDATE organizer_profile SET checked=? WHERE actor=?').run(now, actor))
    let records: string[][]
    try { records = await lookup('_scrimboard.' + profile.target) } catch { throw Error('TXT record not found yet. Confirm it is published and try again.') }
    if (!records.some(parts => parts.join('') === profile.proof)) throw Error('The TXT record does not match your current code.')
    return (await tx(db, async () => {
        const latest = (await organizerProfile(db, actor))
        if (!latest || latest.status !== 'starter' || latest.proof !== profile.proof || latest.expires <= Date.now()) throw Error('The challenge expired or changed.')
            ; (await checkDuplicate(db, latest))
            ; (await db.prepare("UPDATE organizer_profile SET status='verified',proof='',expires=0,note='Domain control confirmed.' WHERE actor=?").run(actor))
            ; (await db.prepare("INSERT INTO organizer_review_log VALUES (?,?,?,?,?)").run(actor, actor, 'dns-verified', latest.target, new Date().toISOString()))
        return (await organizerProfile(db, actor))
    }))
}
async function checkDuplicate(db: Store, p: Profile) {
    if ((await db.prepare("SELECT 1 FROM organizer_profile WHERE target=? AND status='verified' AND actor<>?").get(p.target, p.actor))) throw Error('This proof is already claimed. Contact an admin.')
}
export async function requestOrgReview(db: Store, actor: string) {
    const p = (await organizerProfile(db, actor))
    if (!p || p.status !== 'starter' || p.method !== 'manual' || p.expires <= Date.now()) throw Error('Generate and publish a fresh public-page code first.')
        ; (await db.prepare("UPDATE organizer_profile SET status='pending' WHERE actor=?").run(actor))
    return (await organizerProfile(db, actor))
}
export async function listOrgReviews(db: Store) {
    return (await db.prepare("SELECT p.*,a.email FROM organizer_profile p JOIN account a ON a.id=p.actor WHERE p.status IN ('pending','verified') ORDER BY p.status,a.email").all())
}
export async function decideOrgReview(db: Store, admin: string, actor: string, decision: string, note: string) {
    return (await tx(db, async () => {
        const p = (await organizerProfile(db, actor))
        if (!p || !note || !((p.status === 'pending' && ['approve', 'reject'].includes(decision)) || (p.status === 'verified' && decision === 'revoke'))) throw Error('Choose a valid decision and add a review note.')
        if (decision === 'approve' && p.expires <= Date.now()) throw Error('This code expired. Reject it so the organizer can retry.')
        if (decision === 'approve') (await checkDuplicate(db, p))
            ; (await db.prepare('UPDATE organizer_profile SET status=?,note=?,proof=\'\',expires=0 WHERE actor=?').run(decision === 'approve' ? 'verified' : 'rejected', note, actor))
            ; (await db.prepare('INSERT INTO organizer_review_log VALUES (?,?,?,?,?)').run(actor, admin, decision, note, new Date().toISOString()))
        if (decision === 'revoke') (await db.prepare('UPDATE organizer_listing SET listed=0 WHERE event_id IN (SELECT id FROM event WHERE owner=?)').run(actor))
    }))
}
export async function listingStatus(db: Store, event: string, owner: string, verified?: boolean) {
    verified = verified ?? (await organizerVerified(db, owner))
    const row = (await db.prepare('SELECT listed FROM organizer_listing WHERE event_id=?').get(event))
    return row ? { managed: true, listed: row.listed === 1 && verified, verifiedOrganizer: verified } : { managed: false, listed: true, verifiedOrganizer: false }
}
