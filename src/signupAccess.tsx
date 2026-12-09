import { useState, type FormEvent } from 'react'

type Role = 'player' | 'organizer' | 'admin'
type Result = { verified: boolean; verificationSent: boolean }
const portals = [['player', 'Player'], ['organizer', 'Organizer'], ['admin', 'Admin']] as const

export function SignupNav({ role }: { role: Role }) {
    return <nav className="sb-inline-links" aria-label="Account setup">
        {portals.map(([key, label]) => <a key={key} href={'/signup/' + key} aria-current={key === role ? 'page' : undefined}>{label} signup</a>)}
    </nav>
}

export function SignupAccess({ role, firebase, loading, register }: { role: Role; firebase: boolean; loading: boolean; register: (body: object) => Promise<Result> }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<Result>()
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        const f = new FormData(e.currentTarget), password = f.get('password')
        setError('')
        if (password !== f.get('confirm')) { setError('The passwords do not match.'); return }
        setBusy(true)
        try { setResult(await register({ email: f.get('email'), password })) }
        catch (err) { setError(err instanceof Error ? err.message : 'Account setup did not complete.') }
        finally { setBusy(false) }
    }
    return <div className="stack">
        {role === 'admin' ? <><p>Only the site owner can create an admin account. If you already have one, continue to admin sign-in.</p><p>For local testing, the site owner can follow the admin setup commands in the project instructions. PostgreSQL admin enrollment is not connected yet.</p></> : loading ? <p role="status">Checking sign-up availability…</p> : !firebase ? <p>Firebase email sign-up is not configured on this computer. Follow the local Firebase setup first.</p> : result ? <p role="status">{result.verified ? 'Your account is ready. You can sign in.' : result.verificationSent ? 'Check your inbox and verify your email before signing in.' : 'Account created. Open the sign-in page and select Send verification email.'}</p> : <form className="stack" onSubmit={submit}>
            <p>{role === 'organizer' ? 'Verify your email to run small, link-only free scrims. Organizer verification is needed for public listing.' : 'Create your player account, then verify your email.'}</p>
            {error && <p role="alert">{error}</p>}
            <label>Email<input type="email" name="email" autoComplete="username" maxLength={254} required /></label>
            <label>Password<input type="password" name="password" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            <label>Confirm password<input type="password" name="confirm" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            <button className="primary" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
        </form>}
        <a href={'/login/' + role}>Go to {role} sign-in</a>
        <SignupNav role={role} />
    </div>
}
