import { useState, type FormEvent } from 'react'

type Role = 'player' | 'organizer' | 'admin'
type Result = { verified: boolean; verificationSent: boolean }
const portals = [['player', 'Player'], ['organizer', 'Organizer'], ['admin', 'Admin']] as const

export function SignupNav({ role }: { role: Role }) {
    return <nav className="sb-inline-links" aria-label="Account setup">
        {portals.map(([key, label]) => <a key={key} href={'/signup/' + key} aria-current={key === role ? 'page' : undefined}>{label} signup</a>)}
    </nav>
}

export function SignupAccess({ role, firebase, loading, register, postgresStaff, organizerEmail, verifyCode }: { role: Role; firebase: boolean; loading: boolean; register: (body: object) => Promise<Result>; postgresStaff: boolean; organizerEmail: boolean; verifyCode: (body: object) => Promise<Result> }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<Result>()
    const codeFlow = role === 'organizer' && postgresStaff
    const [verifying, setVerifying] = useState(false)
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        const f = new FormData(e.currentTarget), password = f.get('password')
        setError('')
        if (!verifying && password !== f.get('confirm')) { setError('The passwords do not match.'); return }
        setBusy(true)
        try {
            const reply = verifying ? await verifyCode({ email: f.get('email'), password, code: f.get('code') }) : await register({ email: f.get('email'), password })
            setResult(reply)
            if (codeFlow && !reply.verified) setVerifying(true)
        }
        catch (err) { setError(err instanceof Error ? err.message : 'Account setup did not complete.') }
        finally { setBusy(false) }
    }
    return <div className="stack">
        {role === 'admin' ? <><p>Only the site owner can create an admin account. If you already have one, continue to admin sign-in.</p><p>{postgresStaff ? 'The site owner creates PostgreSQL admin accounts from the local terminal.' : 'PostgreSQL staff login is not enabled.'}</p></> : loading ? <p role="status">Checking sign-up availability…</p> : codeFlow && !organizerEmail ? <p>Organizer email delivery isn’t configured here. Ask the site owner for a local test organizer account.</p> : !codeFlow && !firebase ? <p>Firebase email sign-up is not configured on this computer.</p> : result && (!codeFlow || result.verified) ? <p role="status">{result.verified ? 'Your account is ready. You can sign in.' : result.verificationSent ? 'Check your inbox and verify your email before signing in.' : 'Account created. Open sign-in and select Send verification email.'}</p> : <form className="stack" onSubmit={submit}>
            <p>{verifying ? 'Paste the one-time code from your email and enter the password you want to sign in with.' : role === 'organizer' ? 'Verify your email to run small, link-only free scrims. Organizer verification is needed for public listing.' : 'Create your player account, then verify your email.'}</p>
            {error && <p role="alert">{error}</p>}
            <label>Email<input type="email" name="email" autoComplete="username" maxLength={254} required /></label>
            <label>Password<input type="password" name="password" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            {verifying ? <label>Email verification code<input name="code" autoComplete="one-time-code" minLength={64} maxLength={64} required /></label> : <label>Confirm password<input type="password" name="confirm" autoComplete="new-password" minLength={14} maxLength={128} required /></label>}
            <button className="primary" disabled={busy}>{busy ? 'Working…' : verifying ? 'Verify email' : 'Create account'}</button>
        </form>}
        {codeFlow && organizerEmail && !result?.verified && <button type="button" className="secondary" disabled={busy} onClick={() => { setVerifying(!verifying); setError('') }}>{verifying ? 'Request a code again' : 'I already have a code'}</button>}
        <a href={'/login/' + role}>Go to {role} sign-in</a>
        <SignupNav role={role} />
    </div>
}
