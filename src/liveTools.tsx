import { useEffect, useState, type FormEvent } from 'react'
import type { QRCodeToDataURLOptions } from 'qrcode'
import { MAX_MATCH_SQUADS } from './domain.ts'

type Call = <T>(path: string, body?: object) => Promise<T>
type Contact = { channel: 'email' | 'phone'; address: string; verified: boolean }
type Pass = { url: string; code: string; expires: number; delivered: boolean }
type Organizer = { id: string; email: string; status?: string }
type Mode = 'captain' | 'organizer' | 'admin'
const allPortals = [['/login/player', 'Player / captain'], ['/login/organizer', 'Organizer'], ['/login/admin', 'Platform admin']] as const
export const cloudBuild = import.meta.env.MODE === 'cloud'
export const portals = allPortals.filter(([path]) => !cloudBuild || path !== '/login/admin')

export function EventSetup({ role, api, onCreated }: { role: Mode; api: Call; onCreated: (id: string) => Promise<void> }) {
    const [people, setPeople] = useState<Organizer[]>([]), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(false)
    const [search, setSearch] = useState('')
    useEffect(() => {
        if (role !== 'admin') return
        let canceled = false
        const timer = setTimeout(() => void api<Organizer[]>('admin/organizers?' + new URLSearchParams({ q: search })).then(rows => { if (!canceled) setPeople(rows) }).catch(() => { if (!canceled) { setError(true); setNote('Could not load organizer accounts.') } }), 200)
        return () => { canceled = true; clearTimeout(timer) }
    }, [role, search])
    async function create(e: FormEvent<HTMLFormElement>) {
        e.preventDefault(); const form = e.currentTarget, fields = Object.fromEntries(new FormData(form))
        setBusy(true); setNote(''); setError(false)
        try { const result = await api<{ id: string }>('events/create', { ...fields, capacity: Number(fields.capacity) }); form.reset(); await onCreated(result.id); setNote('Event created. It’s now listed in the workspace.') }
        catch (e) { setError(true); setNote(e instanceof Error ? e.message : 'Could not save the event.') } finally { setBusy(false) }
    }
    return <section className="card pad workspace-panel"><h2>{role === 'admin' ? 'Platform admin · Event setup' : 'Create an event'}</h2>
        <p>{role === 'admin' ? 'Assign an event to a provisioned organizer. Private match evidence stays with the event organizer.' : 'Create a free event and configure its matches from the workspace.'}</p>
        {role === 'admin' && <label>Find an organizer by email or account ID<input type="search" value={search} onChange={e => { setPeople([]); setSearch(e.target.value) }} maxLength={254} /></label>}
        <form className="stack" onSubmit={create}>
            <div className="form-row"><label>Event title<input name="title" required maxLength={80} /></label><label>Event URL name<input name="slug" required maxLength={64} placeholder="campus-cup" /></label></div>
            <label>Organization display name<input name="organizer" required maxLength={80} /></label>
            {role === 'admin' && <label><span id="assigned-owner">Organizer account</span><select name="owner" aria-labelledby="assigned-owner" required><option value="">Choose an organizer</option>{people.map(p => <option key={p.id} value={p.id}>{p.email}{p.status ? ' · ' + p.status : ''}</option>)}</select></label>}
            <div className="form-row"><label><span id="event-format">Format</span><select name="format" aria-labelledby="event-format"><option value="open">Open</option><option value="tiered">T1 / T2 / T3</option></select></label><label>Squad slots (max {MAX_MATCH_SQUADS})<input name="capacity" type="number" min="2" max={MAX_MATCH_SQUADS} defaultValue="8" required /></label></div>
            <p>Starter organizers: up to 8 squads. Verified organizers: up to {MAX_MATCH_SQUADS} squads (4 active players each, plus one optional substitute on the roster).</p>
            <button className="primary" disabled={busy || role === 'admin' && !people.length}>Create event</button></form>
        {note && <p role={error ? 'alert' : 'status'}>{note}</p>}</section>
}

export function DeliveryContact({ email, api, eligible, event, mailEnabled }: { email: string; api: Call; eligible: boolean; event: string; mailEnabled: boolean }) {
    const [contact, setContact] = useState<Contact | null>(null), [channel, setChannel] = useState<'email' | 'phone'>('email'), [phone, setPhone] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState(false), [busy, setBusy] = useState(false)
    const [pass, setPass] = useState<Pass>(), [image, setImage] = useState('')
    useEffect(() => { let done = false; void api<Contact | null>('account/contact').then(c => { if (done) return; setContact(c); if (c) { setChannel(c.channel); if (c.channel === 'phone') setPhone(c.address) } }).catch(() => { if (!done) { setError(true); setMessage('Could not load the contact settings.') } }); return () => { done = true } }, [email])
    useEffect(() => { setPass(undefined); setImage('') }, [event, eligible])
    useEffect(() => { if (!pass) return; const timer = setTimeout(() => { setPass(undefined); setImage('') }, Math.max(0, pass.expires - Date.now())); return () => clearTimeout(timer) }, [pass])
    const passCode = pass?.code?.toUpperCase().match(/.{1,4}/g)?.join('-') ?? ''
    const run = async (fn: () => Promise<void>) => { setBusy(true); setMessage(''); setError(false); try { await fn() } catch (e) { setError(true); setMessage(e instanceof Error ? e.message : 'Could not complete the action.') } finally { setBusy(false) } }
    const create = (deliver: boolean) => run(async () => {
        const result = await api<Pass>('events/' + event + '/checkin-pass', { deliver })
        const qr = await import('qrcode')
        const opts: QRCodeToDataURLOptions = { width: 240, margin: 2, errorCorrectionLevel: 'M' }
        setImage(await qr.toDataURL(result.url, opts))
        setPass(result)
        setMessage(deliver ? 'Check-in pass sent to your verified email address.' : 'Check-in pass ready. Show it to your organizer.')
    })
    return <section className="card pad workspace-panel"><h2>QR delivery contact</h2><p>The contact you save is private to your account. Check-in QR codes do not collect payments.</p>
        <form className="stack" onSubmit={e => { e.preventDefault(); void run(async () => { setContact(await api<Contact>('account/contact', { channel, address: channel === 'email' ? email : phone })); setMessage('Delivery contact saved.') }) }}>
            <label><span id="delivery-channel">Delivery method</span><select aria-labelledby="delivery-channel" value={channel} onChange={e => setChannel(e.target.value === 'phone' ? 'phone' : 'email')}><option value="email">Email address</option><option value="phone">Phone number</option></select></label>
            {channel === 'email' ? <label>Account email<input value={email} readOnly type="email" /></label> : <label>Phone with country code<input value={phone} onChange={e => setPhone(e.target.value)} type="tel" placeholder="+91…" required maxLength={16} /></label>}
            <div className="actions"><button className="primary" disabled={busy}>Save contact</button>{contact && <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => { await api('account/contact', { channel: null }); setContact(null); setPhone(''); setMessage('Delivery contact removed.') })}>Remove contact</button>}</div></form>
        {contact?.channel === 'phone' && <p>On a supported phone, you can share the one-time code in a text draft. Nothing is sent automatically.</p>}
        {contact?.channel === 'email' && (!mailEnabled || !contact.verified) && <p>Email delivery needs a verified captain account and a configured sender.</p>}
        {eligible && <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => create(false)}>Show check-in QR</button>{mailEnabled && contact?.channel === 'email' && contact.verified && <button type="button" className="secondary" disabled={busy} onClick={() => create(true)}>Email check-in QR</button>}</div>}
        {eligible && pass && image && <div className="review stack"><img src={image} width="240" height="240" alt="Scannable event check-in pass for your organizer" /><a download="ScrimBoard-Check-In.png" href={image}>Download check-in QR</a>
            {passCode && <><p>Can’t open the QR link? Give this code to your event organizer: <code>{passCode}</code></p>
                {contact?.channel === 'phone' && <a href={'sms:' + contact.address + '?body=' + encodeURIComponent('ScrimBoard check-in code for your organizer: ' + passCode)}>Open SMS draft with check-in code</a>}</>}</div>}
        {message && <p role={error ? 'alert' : 'status'}>{message}</p>}
        <p>UPI payment QR: not enabled until an approved payment provider is connected.</p></section>
}
