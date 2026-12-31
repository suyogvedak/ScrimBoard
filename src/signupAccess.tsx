import { useState, type FormEvent } from 'react'

type Role = 'player' | 'organizer' | 'admin'
type Result = { verified: boolean; verificationSent: boolean }
type OrganizerMode = 'signup' | 'legacy' | 'recovery'
const publicSignupPortals = [['player', 'Player'], ['organizer', 'Organizer']] as const

export function SignupNav({ role }: { role: Role }) {
    return <nav className="sb-inline-links" aria-label="Account setup">
        {publicSignupPortals.map(([key, label]) => <a key={key} href={'/signup/' + key} aria-current={key === role ? 'page' : undefined}>{label} signup</a>)}
    </nav>
}

function OrganizerAccess({ emailReady, request, verify, requestReset, completeReset }: { emailReady: boolean; request: (body: object) => Promise<Result>; verify: (body: object) => Promise<Result>; requestReset: (body: object) => Promise<unknown>; completeReset: (body: object) => Promise<unknown> }) {
    const params = new URLSearchParams(window.location.search)
    const [mode, setMode] = useState<OrganizerMode>(params.has('recover') ? 'recovery' : params.has('legacy') ? 'legacy' : 'signup')
    const [stage, setStage] = useState<'request' | 'complete' | 'done'>('request')
    const [email, setEmail] = useState(''), [note, setNote] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
    const recovery = mode === 'recovery'
    function switchMode(next: OrganizerMode) { setMode(next); setStage('request'); setNote(''); setError('') }
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        const f = new FormData(e.currentTarget), password = f.get('password')
        const completing = stage === 'complete'
        setError('')
        if (completing && password !== f.get('confirm')) { setError('The passwords do not match.'); return }
        setBusy(true)
        try {
            if (completing) {
                const body = { email, code: f.get('code'), password }
                if (recovery) await completeReset(body); else await verify(body)
                setStage('done')
                setNote(recovery ? 'Your password has been updated. Sign in with your new password.' : 'Your organizer account is ready. Sign in with the password you just chose.')
            } else {
                if (recovery) await requestReset({ email })
                else await request({ email, ...(mode === 'legacy' ? { legacyPassword: f.get('legacyPassword') } : {}) })
                setStage('complete')
                setNote(recovery ? 'If this email belongs to an active organizer, a reset code will arrive shortly.' : 'If we can verify your request, a code will arrive shortly. Check your spam folder too.')
            }
        } catch (err) { setError(err instanceof Error ? err.message : 'Could not complete the request.') }
        finally { setBusy(false) }
    }
    return <div className="stack">
        {!emailReady ? <p>Organizer email delivery isn’t configured. If you already have a PostgreSQL organizer account, you can still sign in.</p> : <>
            <h3>{recovery ? 'Reset organizer password' : mode === 'legacy' ? 'Keep your existing organizer account' : 'Create an organizer account'}</h3>
            {note && <p role="status">{note}</p>}
            {stage !== 'done' && <form className="stack" onSubmit={submit}>
                <label>Organizer email<input type="email" name="email" autoComplete="username" maxLength={254} required value={email} onChange={e => setEmail(e.currentTarget.value)} /></label>
                {mode === 'legacy' && stage === 'request' && <><p>Enter your email and previous organizer password. After verifying the email, you can choose a new password and keep your existing events.</p><label>Previous organizer password<input type="password" name="legacyPassword" autoComplete="current-password" maxLength={4096} required /></label></>}
                {stage === 'complete' && <>
                    <label>{recovery ? 'Email reset code' : 'Email verification code'}<input name="code" autoComplete="one-time-code" spellCheck={false} minLength={64} maxLength={64} pattern="[0-9a-fA-F]{64}" required /></label>
                    <label>New password<input type="password" name="password" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
                    <label>Confirm password<input type="password" name="confirm" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
                </>}
                {error && <p role="alert">{error}</p>}
                <button className="primary" disabled={busy}>{busy ? 'Working…' : stage === 'request' ? 'Email me a code' : recovery ? 'Update password' : 'Verify and create account'}</button>
            </form>}
            {stage !== 'done' && <div className="sb-inline-links">
                <button type="button" className="secondary" disabled={busy} onClick={() => { setStage(stage === 'complete' ? 'request' : 'complete'); setNote(''); setError('') }}>{stage === 'complete' ? 'Request a fresh code' : 'I already have a code'}</button>
                {mode !== 'signup' && <button type="button" className="secondary" disabled={busy} onClick={() => switchMode('signup')}>New organizer</button>}
                {mode !== 'legacy' && <button type="button" className="secondary" disabled={busy} onClick={() => switchMode('legacy')}>I used an older organizer login</button>}
                {mode !== 'recovery' && <button type="button" className="secondary" disabled={busy} onClick={() => switchMode('recovery')}>Reset organizer password</button>}
            </div>}
        </>}
        <a href="/login/organizer">Go to organizer sign-in</a>
        <SignupNav role="organizer" />
    </div>
}

function FirebaseOrganizerAccess({ register, linkAccount }: { register: (body: object) => Promise<Result>; linkAccount: (body: object) => Promise<unknown> }) {
    const [linking, setLinking] = useState(new URLSearchParams(window.location.search).has('link'))
    const [busy, setBusy] = useState(false), [note, setNote] = useState(''), [error, setError] = useState('')
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        const f = new FormData(e.currentTarget), password = f.get('password')
        const finish = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('data-finish') === '1'
        setError(''); setNote('')
        if (!finish && password !== f.get('confirm')) { setError('The passwords do not match.'); return }
        const body = { email: f.get('email'), password, ...(linking ? { previousPassword: f.get('previousPassword') } : {}) }
        setBusy(true)
        try {
            if (finish) { await linkAccount(body); setNote('Your existing Organizer account is linked. Sign in with your new Organizer Firebase password.') }
            else {
                const result = await register(body)
                setNote(result.verified ? (linking ? 'This email is verified. Select Link account to finish.' : 'This email is verified. You can now sign in.') :
                    result.verificationSent ? (linking ? 'Open the link in your inbox, then come back here and select Link account.' : 'Open the link in your inbox, then sign in here.') :
                        'Verification email could not be sent. Try again or use Send verification email on the Organizer sign-in page.')
            }
        } catch (err) { setError(err instanceof Error ? err.message : 'Could not finish Organizer setup.') }
        finally { setBusy(false) }
    }
    return <div className="stack">
        <h3>{linking ? 'Link an existing Organizer account' : 'Verify your Organizer email'}</h3>
        <p>{linking ? 'Use the same email and your previous Organizer password to keep your events. Choose a password for your new Firebase login.' : 'Choose a password and verify your email to create your Organizer account. No admin approval is needed to run link-only starter events.'}</p>
        <form key={String(linking)} className="stack" onSubmit={submit}>
            <label>Organizer email<input type="email" name="email" autoComplete="username" maxLength={254} required /></label>
            {linking && <label>Previous Organizer password<input type="password" name="previousPassword" autoComplete="current-password" maxLength={4096} required /></label>}
            <label>New Organizer password<input type="password" name="password" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            <label>Confirm new password<input type="password" name="confirm" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            {error && <p role="alert">{error}</p>}
            {note && <p role="status">{note}</p>}
            <button className="primary" disabled={busy}>Send verification email</button>
            {linking && <button className="secondary" data-finish="1" formNoValidate disabled={busy}>Link account</button>}
        </form>
        <button type="button" className="secondary" disabled={busy} onClick={() => { setLinking(!linking); setNote(''); setError('') }}>{linking ? 'Create a new Organizer account' : 'Link an existing Organizer account'}</button>
        <a href="/login/organizer">Go to Organizer sign-in</a>
        <SignupNav role="organizer" />
    </div>
}

export function SignupAccess({ role, firebase, loading, register, postgresStaff, organizerEmail, organizerFirebase = false, linkOrganizer, staffPostgresRequired = false, verifyCode, requestOrganizerReset, completeOrganizerReset }: { role: Role; firebase: boolean; loading: boolean; register: (body: object) => Promise<Result>; postgresStaff: boolean; organizerEmail: boolean; organizerFirebase?: boolean; linkOrganizer: (body: object) => Promise<unknown>; staffPostgresRequired?: boolean; verifyCode: (body: object) => Promise<Result>; requestOrganizerReset: (body: object) => Promise<unknown>; completeOrganizerReset: (body: object) => Promise<unknown> }) {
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
    if (!loading && role === 'organizer' && postgresStaff && organizerFirebase && !(organizerEmail && new URLSearchParams(window.location.search).has('recover'))) return <FirebaseOrganizerAccess register={register} linkAccount={linkOrganizer} />
    if (!loading && role === 'organizer' && postgresStaff) return <OrganizerAccess emailReady={organizerEmail} request={register} verify={verifyCode} requestReset={requestOrganizerReset} completeReset={completeOrganizerReset} />
    return <div className="stack">
        {role === 'admin' ? <><p>Only the site owner can create an admin account. If you already have one, continue to admin sign-in.</p><p>{postgresStaff ? 'The site owner creates PostgreSQL admin accounts from the local terminal.' : 'PostgreSQL staff login is not enabled.'}</p></> : loading ? <p role="status">Checking sign-up availability…</p> : role === 'organizer' && staffPostgresRequired ? <p>Organizer sign-up needs PostgreSQL. Ask the site owner to set it up and restart ScrimBoard.</p> : !firebase ? <p>Firebase email sign-up is not configured on this computer.</p> : result ? <p role="status">{result.verified ? 'Your account is ready. You can sign in.' : result.verificationSent ? 'Check your inbox and verify your email before signing in.' : 'Account created. Open sign-in and select Send verification email.'}</p> : <form className="stack" onSubmit={submit}>
            <p>{role === 'organizer' ? 'Verify your email to run small, link-only free scrims. Organizer verification is needed for public listing.' : 'Create your player account, then verify your email.'}</p>
            {error && <p role="alert">{error}</p>}
            <label>Email<input type="email" name="email" autoComplete="username" maxLength={254} required /></label>
            <label>Password<input type="password" name="password" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            <label>Confirm password<input type="password" name="confirm" autoComplete="new-password" minLength={14} maxLength={128} required /></label>
            <button className="primary" disabled={busy}>{busy ? 'Working…' : 'Create account'}</button>
        </form>}
        <a href={'/login/' + role}>Go to {role} sign-in</a>
        <SignupNav role={role} />
    </div>
}
