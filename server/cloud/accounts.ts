import { randomBytes } from 'node:crypto'
import { addAccount, digest, passwordHash, tx, type Store } from './store.ts'

export type Purpose = 'signup' | 'reset'
export type Message = { to: string; subject: string; text: string; attachment?: { filename: string; content: string } }
export type Mailer = (message: Message) => Promise<void>
const ttl = 15 * 60 * 1000
export const emailValid = (email: string) => email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)
export const passwordValid = (password: string) => password.length >= 14 && password.length <= 128
export const tokenValid = (token: string) => /^[a-f0-9]{64}$/.test(token)

export async function requestAccountLink(db: Store, mail: Mailer, origin: string, purpose: Purpose, email: string, ip: string) {
    const now = Date.now(), token = randomBytes(32).toString('hex'), key = digest(token)
    const decision = (await tx(db, async () => {
        ; (await db.prepare('DELETE FROM account_link WHERE expires<=?').run(now))
            ; (await db.prepare('DELETE FROM account_attempt WHERE expires<=?').run(now))
        const buckets = [['ip:' + digest(ip), 40], ['email:' + digest(email), 3]] as const
        for (const [bucket, max] of buckets) {
            const row = (await db.prepare('SELECT hits FROM account_attempt WHERE bucket=?').get(bucket))
            if (Number(row?.hits ?? 0) >= max) return 'limited'
        }
        for (const [bucket] of buckets) (await db.prepare('INSERT INTO account_attempt VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1').run(bucket, 1, now + ttl))
        const account = (await db.prepare('SELECT a.id,v.actor AS verified FROM account a LEFT JOIN verified_account v ON v.actor=a.id WHERE a.email=?').get(email))
        if (purpose === 'signup' ? !!account : !account?.verified) return 'skip'
            ; (await db.prepare('INSERT INTO account_link VALUES (?,?,?,?,?)').run(key, purpose, email, account?.id ?? null, now + ttl))
        return 'send'
    }))
    if (decision === 'send') {
        const link = new URL('/login/player', origin)
        link.hash = purpose + '=' + token
        const subject = purpose === 'signup' ? 'Verify your ScrimBoard email' : 'Reset your ScrimBoard password'
        void Promise.resolve().then(() => mail({ to: email, subject, text: subject + ' using this link within 15 minutes:\n\n' + link.href + '\n\nIf you did not request this, you can ignore this email.' })).catch(async () => {
            // Do not log recipient, token, message body or provider response.
            try { (await db.prepare('DELETE FROM account_link WHERE token=?').run(key)) } catch { /* shutting down */ }
            console.error('ScrimBoard account email could not be sent.')
        })
    }
}

export async function completeAccountLink(db: Store, purpose: Purpose, token: string, password: string) {
    return (await tx(db, async () => {
        const link = (await db.prepare('SELECT email,actor FROM account_link WHERE token=? AND purpose=? AND expires>?').get(digest(token), purpose, Date.now())) as { email: string; actor: string | null } | undefined
        if (!link) return false
        if (purpose === 'signup') {
            if ((await db.prepare('SELECT 1 FROM account WHERE email=?').get(link.email))) return false
            const actor = (await addAccount(db, link.email, password, 'captain'))
                ; (await db.prepare('INSERT INTO verified_account VALUES (?)').run(actor))
        } else {
            if (!link.actor || !(await db.prepare('SELECT 1 FROM account a JOIN verified_account v ON v.actor=a.id WHERE a.id=? AND a.email=?').get(link.actor, link.email))) return false
                ; (await db.prepare('UPDATE account SET password=? WHERE id=?').run(passwordHash(password), link.actor))
                ; (await db.prepare('DELETE FROM session WHERE actor=?').run(link.actor))
                ; (await db.prepare('DELETE FROM login_attempt WHERE bucket=?').run('account:' + digest(link.email)))
        }
        ; (await db.prepare('DELETE FROM account_link WHERE email=? AND purpose=?').run(link.email, purpose))
        return true
    }))
}

export function resendMailer(key: string, from: string): Mailer {
    return async ({ to, subject, text, attachment }) => {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to: [to], subject, text, ...(attachment ? { attachments: [attachment] } : {}) }), signal: AbortSignal.timeout(7000), redirect: 'error'
        })
        await res.body?.cancel()
        if (!res.ok) throw Error('Mail rejected.')
    }
}
