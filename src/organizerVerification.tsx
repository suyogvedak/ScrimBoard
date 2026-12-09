import { useEffect, useState, type FormEvent } from 'react'

type Call = <T>(path: string, body?: object) => Promise<T>
type Profile = { actor: string; email?: string; status: 'starter' | 'pending' | 'verified' | 'rejected'; method: string; target: string; proof: string; expires: number; note: string }

export function OrganizerVerification({ api }: { api: Call }) {
    const [profile, setProfile] = useState<Profile | null | undefined>(undefined), [method, setMethod] = useState('manual'), [notice, setNotice] = useState(''), [bad, setBad] = useState(false), [busy, setBusy] = useState(false)
    useEffect(() => { void api<Profile | null>('organizer/verification').then(setProfile).catch(() => { setBad(true); setNotice('Could not load verification.') }) }, [api])
    async function send(body: object) {
        setBusy(true); setBad(false); setNotice('')
        try { setProfile(await api<Profile>('organizer/verification', body)); setNotice('Verification status updated.') }
        catch (e) { setBad(true); setNotice(e instanceof Error ? e.message : 'Could not update verification.') }
        finally { setBusy(false) }
    }
    function start(e: FormEvent<HTMLFormElement>) { e.preventDefault(); void send({ action: 'start', method, target: new FormData(e.currentTarget).get('target') }) }
    if (profile === null) return null
    return <section className="card pad workspace-panel"><h2>Organizer verification</h2>
        {profile && <><p>{profile.status === 'verified' ? 'Verified organizer' : profile.status === 'pending' ? 'Pending admin review' : 'Starter organizer'} · {profile.note || 'Email sign-in does not prove ownership of a group.'}</p>
            {profile.status !== 'verified' && <p>Run up to three link-only free scrims with up to eight squads each. Verification unlocks public listings, not payments.</p>}
            {['starter', 'rejected'].includes(profile.status) && <form className="stack" onSubmit={start}>
                <label>Verification method<select value={method} onChange={e => setMethod(e.target.value)}><option value="manual">Public community page (admin reviews)</option><option value="dns">DNS on a domain you control (automatic)</option></select></label>
                <label>{method === 'dns' ? 'Public hostname' : 'Public HTTPS page'}<input name="target" placeholder={method === 'dns' ? 'club.example.com' : 'https://…'} maxLength={300} required /></label>
                <button className="secondary" disabled={busy}>Generate proof code</button></form>}
            {profile.proof && profile.status === 'starter' && <div className="stack">
                <p>{profile.method === 'dns' ? <>Add a TXT record at <code>_scrimboard.{profile.target}</code> with this value.</> : <>Put this code visibly on {profile.target}, then request review.</>}</p>
                <code style={{ overflowWrap: 'anywhere' }}>{profile.proof}</code>
                <button className="secondary" disabled={busy} onClick={() => send({ action: profile.method === 'dns' ? 'check' : 'request-review' })}>{profile.method === 'dns' ? 'Check DNS proof' : 'Request admin review'}</button>
            </div>}</>}
        {notice && <p role={bad ? 'alert' : 'status'}>{notice}</p>}</section>
}

export function OrganizerReview({ api }: { api: Call }) {
    const [items, setItems] = useState<Profile[]>([]), [notice, setNotice] = useState(''), [bad, setBad] = useState(false), [busy, setBusy] = useState(false)
    const load = () => api<Profile[]>('admin/organizer-verification').then(setItems)
    useEffect(() => { void load().catch(() => { setBad(true); setNotice('Could not load organizer reviews.') }) }, [api])
    async function decide(e: FormEvent<HTMLFormElement>, target: string) {
        e.preventDefault(); const note = new FormData(e.currentTarget).get('note'), decision = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
        setBusy(true); setBad(false); setNotice('')
        try { await api('admin/organizer-verification', { target, note, decision }); await load(); setNotice('Review saved.') }
        catch (e) { setBad(true); setNotice(e instanceof Error ? e.message : 'Could not save review.') }
        finally { setBusy(false) }
    }
    return <section className="card pad workspace-panel"><h2>Organizer verification queue</h2><p>Before approving, independently check that the public page displays the matching code. This verifies page control, not authority to represent a college or publisher.</p>
        {!items.length && <p>No organizer reviews yet.</p>}
        {items.map(p => <form className="stack review" key={p.actor + ':' + p.status} onSubmit={e => decide(e, p.actor)}><strong>{p.email} · {p.status}</strong><p style={{ overflowWrap: 'anywhere' }}>{p.target}</p>{p.proof && <code style={{ overflowWrap: 'anywhere' }}>{p.proof}</code>}<label>Review note<input name="note" maxLength={240} required /></label><div className="actions">{p.status === 'pending' ? <><button className="primary" value="approve" disabled={busy}>Approve</button><button className="secondary" value="reject" disabled={busy}>Reject</button></> : <button className="secondary" value="revoke" disabled={busy}>Revoke verification</button>}</div></form>)}
        {notice && <p role={bad ? 'alert' : 'status'}>{notice}</p>}</section>
}
