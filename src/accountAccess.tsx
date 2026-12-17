import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'

type Purpose = 'signup' | 'reset'
type Mode = 'login' | 'firebase-reset' | Purpose
type Link = { purpose: Purpose; token: string }
type AccountProps = {
    busy: boolean
    signedIn?: ReactNode
    emailLinks: boolean
    verifyFirebase?: (email: string, password: string) => Promise<void>
    resetFirebase?: (email: string) => Promise<void>
    passwordMax?: number
    passwordVisibility?: boolean
    signIn: (email: string, password: string) => void
    sendLink: (purpose: Purpose, email: string) => Promise<void>
    finish: (purpose: Purpose, token: string, password: string) => Promise<void>
}

function consumeLink(): Link | undefined {
    const hash = new URLSearchParams(window.location.hash.slice(1))
    for (const purpose of ['signup', 'reset'] as const) {
        const token = hash.get(purpose)
        if (token !== null) {
            window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
            return { purpose, token }
        }
    }
}

export function AccountAccess({ busy, emailLinks, signIn, sendLink, finish, signedIn, verifyFirebase, resetFirebase, passwordMax = 128, passwordVisibility = false }: AccountProps) {
    const [visible, setVisible] = useState(false)
    const [mode, setMode] = useState<Mode>('login'), [link, setLink] = useState<Link>(), [note, setNote] = useState(''), [error, setError] = useState(false), [working, setWorking] = useState(false)
    useEffect(() => {
        const check = () => { const next = consumeLink(); if (next) { setVisible(false); setLink(next); setNote('') } }
        check(); window.addEventListener('hashchange', check)
        return () => window.removeEventListener('hashchange', check)
    }, [])
    const go = (next: Mode) => { setVisible(false); setMode(next); setLink(undefined); setNote('') }
    const submit = async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget), email = String(f.get('email') ?? ''), password = String(f.get('password') ?? '')
        setNote(''); setError(false)
        if (!link && mode === 'login') {
            const btn = (e.nativeEvent as SubmitEvent).submitter
            if (verifyFirebase && btn?.getAttribute('value') === 'firebase-verify') {
                setWorking(true)
                try { await verifyFirebase(email, password); setNote('If verification is needed, check your inbox and spam folder for the Firebase email.') }
                catch (e) { setError(true); setNote(e instanceof Error ? e.message : 'Could not request verification.') }
                finally { setWorking(false) }
            } else signIn(email, password)
            return
        }
        if (link && password !== String(f.get('confirm') ?? '')) { setError(true); setNote('The passwords don’t match.'); return }
        setWorking(true)
        try {
            if (link) {
                await finish(link.purpose, link.token, password)
                go('login'); setNote(link.purpose === 'signup' ? 'Email verified. You can now sign in.' : 'Password changed. Sign in with your new password.')
            } else if (mode === 'firebase-reset') {
                if (!resetFirebase) throw new Error('Password reset is not configured.')
                await resetFirebase(email)
                go('login'); setNote('If this email is registered, Firebase will send a password reset link. Check your inbox and spam folder.')
            } else if (mode !== 'login') {
                await sendLink(mode, email)
                go('login'); setNote('If this email can be used for that request, a link will arrive shortly. Check spam if needed.')
            }
        } catch (e) { setError(true); setNote(e instanceof Error ? e.message : 'The request could not be completed.') }
        finally { setWorking(false) }
    }
    if (signedIn && !link) return <>{note && <p role="status">{note}</p>}{signedIn}</>
    return <>
        {note && <p role={error ? 'alert' : 'status'}>{note}</p>}
        <form key={link?.purpose ?? mode} className="stack" onSubmit={submit}>
            {link ? <><p>{link.purpose === 'signup' ? 'Verify your email and choose a captain password.' : 'Choose a new password for your account.'}</p>
                <label>New password<input name="password" type="password" autoComplete="new-password" required minLength={14} maxLength={128} /></label>
                <label>Confirm password<input name="confirm" type="password" autoComplete="new-password" required minLength={14} maxLength={128} /></label>
            </> : <>
                {mode !== 'login' && <p>{mode === 'signup' ? 'Create a captain account by verifying your email.' : mode === 'firebase-reset' ? 'Enter the email for your existing account. Change your password using the link Firebase sends you.' : 'Request a password reset link for a verified captain account.'}</p>}
                <label>Email<input name="email" type="email" autoComplete={mode === 'login' ? 'username' : 'email'} required maxLength={254} /></label>
                {mode === 'login' && (passwordVisibility ? <div className="sb-arena-password">
                    <label htmlFor="sb-signin-password">Password</label>
                    <div>
                        <input id="sb-signin-password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" required maxLength={passwordMax} />
                        <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(value => !value)}>
                            {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                        </button>
                    </div>
                </div> : <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={passwordMax} /></label>)}
            </>}
            <button className="primary" disabled={busy || working}>{link ? (link.purpose === 'signup' ? 'Verify and create account' : 'Set new password') : mode === 'signup' ? 'Email verification link' : mode === 'reset' || mode === 'firebase-reset' ? 'Email reset link' : 'Sign in'}</button>
            {verifyFirebase && !link && mode === 'login' && <button className="secondary" type="submit" value="firebase-verify" disabled={busy || working}>Send verification email</button>}
        </form>
        {emailLinks && !link && mode === 'login' && <div className="actions"><button className="secondary" type="button" disabled={working} onClick={() => go('signup')}>Create captain account</button><button className="secondary" type="button" disabled={working} onClick={() => go('reset')}>Forgot password?</button></div>}
        {resetFirebase && !link && mode === 'login' && <button className="secondary" type="button" disabled={busy || working} onClick={() => go('firebase-reset')}>Forgot password?</button>}
        {(link || mode !== 'login') && <button className="secondary" type="button" disabled={working} onClick={() => go('login')}>Back to sign in</button>}
    </>
}
