import { useEffect, useState, type FormEvent } from 'react'
import { MAX_MATCH_SQUADS } from './domain.ts'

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
            {profile.status !== 'verified' && <p>Run up to three link-only free scrims with up to eight squads each. Verification unlocks public listings and up to {MAX_MATCH_SQUADS} squad slots, not payments.</p>}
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
    const [filter, setFilter] = useState(() => new URLSearchParams(window.location.search).get('organizer') ?? ''), [items, setItems] = useState<Profile[]>([]), [notice, setNotice] = useState(''), [bad, setBad] = useState(false), [busy, setBusy] = useState(false)
    const load = () => api<Profile[]>('admin/organizer-verification').then(setItems)
    async function refresh() {
        setBusy(true); setBad(false); setNotice('')
        try { await load() } catch { setBad(true); setNotice('Could not load organizer reviews.') }
        finally { setBusy(false) }
    }
    useEffect(() => { void load().catch(() => { setBad(true); setNotice('Could not load organizer reviews.') }) }, [api])
    async function decide(e: FormEvent<HTMLFormElement>, target: string) {
        e.preventDefault(); const note = new FormData(e.currentTarget).get('note'), decision = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
        setBusy(true); setBad(false); setNotice('')
        try { await api('admin/organizer-verification', { target, note, decision }); await load(); setNotice('Review saved.') }
        catch (e) { setBad(true); setNotice(e instanceof Error ? e.message : 'Could not save review.') }
        finally { setBusy(false) }
    }
    const visible = items.filter(p => !filter.trim() || (p.actor + ' ' + (p.email ?? '')).toLowerCase().includes(filter.trim().toLowerCase()))
    return <section className="card pad workspace-panel"><h2>Organizer verification queue</h2><p>Before approving, independently check that the public page displays the matching code. This verifies page control, not authority to represent a college or publisher. Approval unlocks public listings and removes the Starter eight-squad restriction; the organizer can then set event capacity (up to {MAX_MATCH_SQUADS} squad slots). Payments stay separate.</p><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => void refresh()}>Refresh requests</button></div>
        <label>Filter by organizer email or account ID<input type="search" value={filter} onChange={e => setFilter(e.target.value)} maxLength={254} /></label>{filter && <button className="secondary" type="button" onClick={() => setFilter('')}>Clear filter</button>}
        {!visible.length && items.length > 0 && <p>No matching review records.</p>}{!items.length && !bad && <p>No organizer reviews yet. Organizers must submit a public community page proof request before they appear here.</p>}
        {visible.map(p => <form className="stack review" key={p.actor + ':' + p.status} onSubmit={e => decide(e, p.actor)}><strong>{p.email} · {p.status}</strong><p style={{ overflowWrap: 'anywhere' }}>{p.target}</p>{p.method === 'manual' && p.target.startsWith('https://') && <a href={p.target} target="_blank" rel="noopener noreferrer">Open proof page ↗</a>}{p.proof && <><p>Expected public proof code:</p><code style={{ overflowWrap: 'anywhere' }}>{p.proof}</code></>}{p.status === 'pending' && p.expires <= Date.now() && <p>Proof expired. Reject with a note so the organizer can submit a new code.</p>}<label>Review note<input name="note" maxLength={240} required /></label><div className="actions">{p.status === 'pending' ? <><button className="primary" value="approve" disabled={busy}>Approve</button><button className="secondary" value="reject" disabled={busy}>Reject</button></> : <button className="secondary" value="revoke" disabled={busy}>Revoke verification</button>}</div></form>)}
        {notice && <p role={bad ? 'alert' : 'status'}>{notice}</p>}</section>
}
