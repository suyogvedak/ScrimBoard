import { AdminDashboard } from './adminDashboard.tsx'
import { ProfilePage, PublicOrganizerPage } from './profilePages.tsx'
import React, { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { MAX_MATCH_SQUADS, REQUIRED_PLAYERS, type DB, type Squad, type Tier } from './domain.ts'
import type { board } from './fees.ts'
import { DeliveryContact, EventSetup, portals, cloudBuild } from './liveTools.tsx'
import { CalendarDays, ChevronRight, CircleHelp, Radio, Trophy } from 'lucide-react'
import { EventCards, EventHost, Home, SiteFrame, eventHref, initialView, isPublicView, names, type View } from './siteFrame.tsx'
import './website.css'
import './arena-login.css'
import arenaArt from './assets/arena-view.webp?inline'
import { AccountAccess } from './accountAccess.tsx'
import { OrganizerReview, OrganizerVerification } from './organizerVerification.tsx'
import { SignupAccess } from './signupAccess.tsx'
import { CaptainRooms, ManageRooms, type RoomDetails, type RoomRelease } from './roomAccess.tsx'
import { MatchManagement } from './matchManagement.tsx'
import { MatchStandingsEditor } from './matchStandingsEditor.tsx'
import { RosterFields, readRosterFields } from './rosterFields.tsx'
type Session = { email: string; kind: 'captain' | 'organizer' | 'admin' }
type PublicEvent = { managed: boolean; listed: boolean; verifiedOrganizer: boolean; id: string; title: string; organizer: string; eventOrganizer?: string; organizerPublicId?: string; tiers: Tier[]; revision: number; slots: { filled: number; capacity: number }; matches: DB['matches']; moves: (Omit<DB['moves'][number], 'reason'> & { name: string })[]; standings: Record<Tier, ReturnType<typeof board>>; matchStandings?: Record<string, { scored: (ReturnType<typeof board>['scored'][number] & { place?: number })[]; awaiting: ReturnType<typeof board>['awaiting'] }> }
type Workspace = { event: PublicEvent; role: Session['kind']; squad?: Squad; squads?: Squad[]; captainRole?: 'primary' | 'alternate'; alternate?: { email: string; accepted: number }; invitation?: { squadName: string }; rooms: RoomRelease[]; submissions: (DB['submissions'][number] & { hasProof: boolean })[] }
async function api<T>(path: string, body?: object): Promise<T> {
    const res = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
    const data = await res.json()
    if (!res.ok) throw Error(data.error ?? 'Request failed.')
    return data as T
}
const str = (f: FormData, key: string) => String(f.get(key) ?? '')
const playerForm = (f: FormData) => readRosterFields(f)
const fileAsData = (f: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(Error('Could not read the screenshot.')); r.readAsDataURL(f) })
function ArenaAuth({ children }: { children: ReactNode }) {
    return <main id="main-content" className="sb-container sb-arena-login">
        <div className="sb-arena-stage">
            <div className="sb-arena-scene" aria-hidden="true"><img src={arenaArt} alt="" decoding="async" /></div>
            <section className="sb-auth-card sb-arena-card" aria-labelledby="sb-arena-title">{children}</section>
        </div>
    </main>
}
function CaptainLink({ event }: { event: string }) {
    const href = eventHref(event, 'matchday'), url = new URL(href, window.location.origin)
    const local = /^(?:localhost|127\.|\[::1\]$)/.test(url.hostname)
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
    async function copy() {
        try { await navigator.clipboard.writeText(url.href); setCopyState('copied') }
        catch { setCopyState('manual') }
    }
    return <>
        <nav className="sb-inline-links" aria-label="Share event links"><a href={href}>Link for captains</a><a href={eventHref(event, 'standings')}>Standings link</a><a href={eventHref(event, 'watch')}>Watch link</a></nav>
        <div className="actions"><button className="secondary" type="button" onClick={() => void copy()}>Copy captain link</button></div>
        <p role="status">{copyState === 'copied' ? 'Captain link copied. Paste it into a message for your players.' : copyState === 'manual' ? 'Clipboard unavailable. Select and copy the link below.' : ''}</p>
        {copyState === 'manual' && <label>Captain link<input type="url" readOnly value={url.href} onFocus={e => e.currentTarget.select()} /></label>}
        {local && <p>This link works only on this computer, including in Incognito. Players on other devices need a hosted ScrimBoard address.</p>}
    </>
}
export function ServerWorkspace() {
    const [session, setSession] = useState<Session | null>(null), [events, setEvents] = useState<PublicEvent[]>([]), [id, setId] = useState(() => new URLSearchParams(window.location.search).get('event') ?? ''), [loadedWork, setWork] = useState<Workspace | null>(null), [notice, setNotice] = useState(''), [error, setError] = useState(false), [busy, setBusy] = useState(false)
    const [view, setView] = useState<View>(initialView)
    const [search, setSearch] = useState(''), [loading, setLoading] = useState(true), [authUnavailable, setAuthUnavailable] = useState(false)
    const [eventsLoading, setEventsLoading] = useState(true), [eventsError, setEventsError] = useState(false)
    const eventRequest = useRef(0)
    function navigate(next: View, eventId = id) {
        if (['orgverify', 'profile', 'account', 'admindash'].includes(next)) eventId = ''
        setView(next)
        const url = eventHref(eventId, next)
        setId(eventId)
        if (url !== window.location.pathname + window.location.search) window.history.pushState(window.history.state, '', url)
        if (next !== view) window.scrollTo(0, 0)
    }
    useEffect(() => {
        const restore = () => { setView(initialView()); setId(new URLSearchParams(window.location.search).get('event') ?? '') }
        window.addEventListener('popstate', restore)
        return () => window.removeEventListener('popstate', restore)
    }, [])
    const signupPath = /^\/signup\/(player|organizer|admin)$/.exec(window.location.pathname)?.[1] as 'player' | 'organizer' | 'admin' | undefined
    const signup = cloudBuild && signupPath === 'admin' ? undefined : signupPath
    const portal = portals.find(([path]) => path === window.location.pathname)
    const portalKind: Session['kind'] | undefined = portal ? (portal[0].endsWith('/player') ? 'captain' : portal[0].endsWith('/admin') ? 'admin' : 'organizer') : undefined
    const active = session && (!portalKind || session.kind === portalKind) ? session : null
    const work = loadedWork?.event.id === id && active?.kind === loadedWork?.role ? loadedWork : null
    const [scan, setScan] = useState<{ token: string; event: string }>()
    const passToken = scan?.event === id ? scan.token : ''
    useEffect(() => {
        if (portalKind !== 'organizer') return
        const readScan = () => {
            const hash = new URLSearchParams(window.location.hash.slice(1)), token = hash.get('checkin'), event = hash.get('event')
            if (token && event && /^(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(token) && /^[a-z0-9-]{1,64}$/.test(event)) {
                setScan({ token, event }); setId(event); setView('control'); window.history.replaceState(window.history.state, '', window.location.pathname)
            }
        }
        readScan()
        window.addEventListener('hashchange', readScan)
        return () => window.removeEventListener('hashchange', readScan)
    }, [portalKind])
    const [emailLinks, setEmailLinks] = useState(false), [firebasePasswordReset, setFirebasePasswordReset] = useState(false), [firebaseEmail, setFirebaseEmail] = useState(false), [postgresStaff, setPostgresStaff] = useState(false), [organizerEmail, setOrganizerEmail] = useState(false), [organizerFirebase, setOrganizerFirebase] = useState(false), [staffPostgresRequired, setStaffPostgresRequired] = useState(false)
    const [selectedTier, setTier] = useState<Tier>('Open'); const [standingsMatch, setStandingsMatch] = useState(''); const [watch, setWatch] = useState(''); const [play, setPlay] = useState(false)
    const refresh = useCallback(async () => {
        const request = ++eventRequest.current
        try {
            const directory = await api<PublicEvent[]>('events' + (id ? '?event=' + encodeURIComponent(id) : ''))
            if (request === eventRequest.current) { setEvents(directory); setEventsError(false) }
        } catch (error) { if (request === eventRequest.current) setEventsError(true); throw error }
        finally { if (request === eventRequest.current) setEventsLoading(false) }
    }, [id])
    useEffect(() => {
        void Promise.allSettled([
            api<Session | null>('session').then(setSession),
            api<{ emailLinks: boolean; firebaseEmail: boolean; firebasePasswordReset?: boolean; postgresStaff?: boolean; organizerEmail?: boolean; organizerFirebase?: boolean; staffPostgresRequired?: boolean }>('account/options').then(r => {
                setEmailLinks(r.emailLinks); setFirebaseEmail(r.firebaseEmail); setFirebasePasswordReset(!!r.firebasePasswordReset); setPostgresStaff(!!r.postgresStaff); setOrganizerEmail(!!r.organizerEmail); setOrganizerFirebase(!!r.organizerFirebase); setStaffPostgresRequired(!!r.staffPostgresRequired)
            })
        ]).then(results => { setAuthUnavailable(results.some(r => r.status === 'rejected')); setLoading(false) })
    }, [])
    const publicOptions = events.filter(e => e.listed || e.id === id)
    const eventOptions = isPublicView(view) ? publicOptions : events
    const event = eventOptions.find(e => e.id === id) ?? (!id && view === 'watch' ? publicOptions.find(e => e.matches.some(m => m.stream)) ?? publicOptions[0] : !id && view === 'standings' ? publicOptions[0] : undefined)
    const firstTier = event?.tiers[0] ?? 'Open'
    useEffect(() => { setTier(firstTier); setStandingsMatch(''); setWatch(''); setPlay(false) }, [event?.id, firstTier])
    const matchBoard = standingsMatch && event?.matches.some(m => m.id === standingsMatch && m.tier === selectedTier) ? event.matchStandings?.[standingsMatch] : undefined
    const activeBoard = matchBoard ?? event?.standings[selectedTier]
    useEffect(() => {
        if (!id || !active || active.kind === 'admin') { setWork(null); return }
        let stopped = false
        const sync = () => api<Workspace>('events/' + id + '/workspace').then(d => { if (!stopped) setWork(d) }).catch(() => { if (!stopped) setWork(null) })
        setWork(null); void sync(); const timer = setInterval(sync, 5000); return () => { stopped = true; clearInterval(timer) }
    }, [id, active])
    useEffect(() => { if (view === 'admindash') return; void refresh().catch(() => { }); const timer = setInterval(() => refresh().catch(() => { }), 5000); return () => clearInterval(timer) }, [refresh, session, view])
    const act = async (fn: () => Promise<unknown>, done: string) => { setBusy(true); setError(false); setNotice(''); try { await fn(); setNotice(done) } catch (e) { setError(true); setNotice(e instanceof Error ? e.message : 'Could not complete action.') } finally { setBusy(false) } }
    const send = (data: object, done = 'Saved.') => act(async () => { await api('events/' + id + '/action', data); await Promise.all([refresh(), api<Workspace>('events/' + id + '/workspace').then(setWork)]) }, done)
    const submitForm = (e: FormEvent<HTMLFormElement>, fn: (f: FormData) => void) => { e.preventDefault(); fn(new FormData(e.currentTarget)) }
    const squad = work?.squad
    const broadcast = event?.matches.find(m => m.id === watch) ?? event?.matches.find(m => m.status === 'Live' && m.stream) ?? event?.matches.find(m => m.stream)
    const players = (s?: Squad) => <RosterFields players={s?.players} />
    const choose = (eventId: string) => { setId(eventId); navigate(view, eventId) }
    const openEvent = (eventId: string) => { setId(eventId); navigate(active?.kind === 'organizer' || active?.kind === 'admin' ? 'control' : active?.kind === 'captain' ? 'matchday' : 'standings', eventId) }
    const visibleEvents = (active?.kind === 'organizer' ? events : publicOptions).filter(e => (e.title + ' ' + e.organizer).toLowerCase().includes(search.trim().toLowerCase()))
    const status = notice && <p className={'flash sb-notice ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'}>{notice}</p>
    const authStatus = authUnavailable && <p className="flash sb-notice error" role="alert">Could not check sign-in. Try reloading the page.</p>
    const account = <AccountAccess busy={busy} passwordVisibility={!!portal && !active} passwordMax={firebaseEmail && portalKind === 'captain' || organizerFirebase && portalKind === 'organizer' ? 4096 : 128} resetFirebase={(firebasePasswordReset && portalKind === 'captain' || organizerFirebase && portalKind === 'organizer') ? async (email) => { setNotice(''); setError(false); await api(portalKind === 'organizer' ? 'organizer/firebase/reset' : 'account/player/reset/request', { email }) } : undefined} verifyFirebase={(firebaseEmail && (portalKind === 'captain' || portalKind === 'organizer' && !postgresStaff && !staffPostgresRequired) || organizerFirebase && portalKind === 'organizer') ? async (email, password) => { await api('login/' + (portalKind === 'captain' ? 'player' : 'organizer'), { email, password, sendVerification: true }) } : undefined} emailLinks={emailLinks && portalKind === 'captain'} signIn={(email, password) => { void act(async () => { const p = portalKind === 'captain' ? 'player' : portalKind; if (!p) return; setSession(await api<Session>('login/' + p, { email, password })) }, 'Signed in.') }} sendLink={async (purpose, email) => { await api('account/' + purpose + '/request', { email }) }} finish={async (purpose, token, password) => { await api('account/' + purpose + '/complete', { token, password }); if (purpose === 'reset') { setSession(null); setWork(null) } }} signedIn={session ? <><p>{session.email} · {session.kind}</p>{!active && <p>Sign out before switching to a different account type.</p>}<button className="secondary" disabled={busy} onClick={() => act(async () => { await api('logout', {}); setSession(null); setWork(null) }, 'Signed out.')}>Sign out</button></> : undefined} />
    const home = window.location.pathname === '/' && !session && !loading && !window.location.search
    const signIn = !!portal && !active
    const title = view === 'control' && active?.kind === 'admin' ? 'Admin Tools' : names[view]
    const roleViewAllowed = view === 'admindash' ? active?.kind === 'admin' : view === 'profile' ? active?.kind === 'captain' || active?.kind === 'organizer' : view === 'matchday' ? active?.kind === 'captain' : view === 'review' ? active?.kind === 'organizer' : view === 'orgverify' ? active?.kind === 'admin' : view === 'control' ? active?.kind === 'organizer' || active?.kind === 'admin' : true
    if (home) return <SiteFrame active={false} view={view} onNavigate={navigate}>{status && <div className="sb-container">{status}</div>}<Home events={events.filter(event => event.listed)} /></SiteFrame>
    if (signup) {
        const label = signup === 'player' ? 'Player' : signup === 'organizer' ? 'Organizer' : 'Admin'
        const heading = signup === 'admin' ? 'Admin account setup' : signup === 'organizer' ? 'Create an organizer account' : 'Create a player account'
        return <SiteFrame active={false} view={view} onNavigate={navigate}>
            <ArenaAuth>
                <p className="sb-kicker">{label.toUpperCase()} PORTAL</p>
                <h1 id="sb-arena-title">{heading}</h1>
                {authStatus}{status}<SignupAccess role={signup} loading={loading} firebase={firebaseEmail} postgresStaff={postgresStaff} organizerEmail={organizerEmail} organizerFirebase={organizerFirebase} linkOrganizer={body => api('organizer/firebase/link', body)} staffPostgresRequired={staffPostgresRequired} register={body => api('signup/' + signup, body)} verifyCode={body => api('signup/organizer/verify', body)} requestOrganizerReset={body => api('organizer/recovery/request', body)} completeOrganizerReset={body => api('organizer/recovery/complete', body)} />
            </ArenaAuth>
        </SiteFrame>
    }
    if (signIn) return <SiteFrame active={false} view={view} onNavigate={navigate}><ArenaAuth>
        <nav className="sb-arena-portals" aria-label="Sign-in portals">
            {portals.map(([path]) => <a key={path} href={path} aria-current={portal[0] === path ? 'page' : undefined}>{path.endsWith('/player') ? 'Player' : path.endsWith('/organizer') ? 'Organizer' : 'Admin'}</a>)}
        </nav>
        <h1 id="sb-arena-title">{portalKind === 'captain' ? 'Player' : portalKind === 'organizer' ? 'Organizer' : 'Admin'} sign-in</h1>
        <p className="sb-arena-summary">{portalKind === 'captain' ? 'Register your squad, check in, and track your results.' : portalKind === 'organizer' ? 'Manage events, verify squads, and publish standings.' : 'Manage organizer access and the event directory.'}</p>{authStatus}{status}{account}{!session && portalKind === 'organizer' && organizerFirebase && <p><a href="/signup/organizer?link=1">Link an existing Organizer account</a></p>}{!session && portalKind === 'organizer' && postgresStaff && organizerEmail && <nav className="sb-inline-links" aria-label="Organizer account help"><a href="/signup/organizer?recover=1">{organizerFirebase ? 'Reset an unlinked Organizer password' : 'Forgot organizer password?'}</a>{!organizerFirebase && <a href="/signup/organizer?legacy=1">Moving an older organizer account?</a>}</nav>}{!session && portalKind !== 'admin' && <p><a href={portal[0].replace('/login/', '/signup/')}>{portalKind === 'organizer' ? 'Create an organizer account' : 'Create a player account'}</a></p>}
    </ArenaAuth></SiteFrame>
    return <SiteFrame active view={view} role={active?.kind} onNavigate={navigate}><main id="main-content" className="sb-container sb-workspace">
        <div className="sb-breadcrumb"><a href="/">ScrimBoard</a><ChevronRight size={15} /><span>{title}</span></div>
        <section className="sb-work-head"><div><p className="sb-kicker"><span /> {active ? 'YOUR WORKSPACE' : 'EVENT DIRECTORY'}</p><h1>{title}<span>.</span></h1><p>{view === 'events' ? 'Find a scrim, meet its organizer, and open Match Day or standings.' : view === 'watch' ? 'Follow organizer-provided live streams and replays.' : view === 'standings' ? 'Track published scores and tier movement.' : view === 'review' ? 'Verify submissions before releasing scores to the board.' : view === 'orgverify' ? 'Review Organizer proof requests and manage verification status.' : view === 'matchday' ? 'Get your squad ready, check in, and submit your results.' : view === 'account' ? 'Manage your sign-in session.' : view === 'profile' ? 'Manage your identity and view account-linked performance.' : view === 'orgprofile' ? 'Explore this organizer’s public events.' : view === 'admindash' ? 'Monitor platform activity and manage organizer access.' : 'Set up events and manage match-day operations.'}</p></div>
            {active && view === 'events' && (active.kind === 'organizer' || active.kind === 'admin') && <button className="primary" type="button" onClick={() => navigate('control')}>Create an event <ChevronRight size={17} /></button>}
        </section>
        {!(view === 'matchday' && work?.role === 'captain' && !squad && !work.invitation) && status}
        {isPublicView(view) && eventsError && <p role="alert" className="flash sb-notice error">Could not load events. <button type="button" className="secondary" onClick={() => void refresh().catch(() => { })}>Retry</button></p>}
        {view === 'events' && <section className="sb-section" aria-label="Event directory"><div className="sb-directory-tools"><label>Search events<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Event or organizer" /></label><p>{visibleEvents.length} {visibleEvents.length === 1 ? 'event' : 'events'}</p></div>
            {eventsLoading ? <p role="status">Loading events…</p> : eventsError && !visibleEvents.length ? null : search && !visibleEvents.length ? <div className="sb-empty"><CircleHelp size={22} /><div><strong>No matching events</strong><p>Try another event or organizer name.</p></div></div> : <EventCards events={visibleEvents} onOpen={openEvent} role={active?.kind} />}</section>}
        {view === 'admindash' && active?.kind === 'admin' && <AdminDashboard api={api} />}
        {view === 'profile' && active && (active.kind === 'captain' || active.kind === 'organizer') && <ProfilePage key={active.kind + ':' + active.email} api={api} email={active.email} onSaved={() => void refresh().catch(() => { })} />}
        {view === 'orgprofile' && <PublicOrganizerPage api={api} id={new URLSearchParams(window.location.search).get('org') ?? ''} role={active?.kind} />}
        {view === 'account' && <section className="card pad workspace-panel"><h2>Account</h2>{authStatus}{session ? account : <nav className="sb-inline-links" aria-label="Sign-in portals">{portals.map(([path, label]) => <a key={path} href={path}>{label} sign-in</a>)}</nav>}</section>}
        {!['events', 'account', 'orgverify', 'profile', 'orgprofile', 'admindash'].includes(view) && roleViewAllowed && <section className="sb-event-picker" aria-label="Find an event"><CalendarDays size={21} /><label htmlFor="active-event">Active event</label><select id="active-event" value={event?.id ?? ''} onChange={e => choose(e.target.value)}><option value="" disabled={isPublicView(view) && eventOptions.length > 0}>Choose an event</option>{eventOptions.map(e => <option value={e.id} key={e.id}>{e.organizer} · {e.title}</option>)}</select>{event && <span>{event.slots.filled}/{event.slots.capacity} slots used</span>}</section>}
        {event && (view === 'standings' || view === 'matchday') && <section className="sb-event-context" aria-label="Selected event"><div><p className="sb-kicker">SELECTED EVENT</p><h2>{event.title}</h2><EventHost event={event} /><p>{event.slots.filled}/{event.slots.capacity} squad slots used · {event.tiers.join(' / ')}</p></div><div className="sb-event-actions">{view === 'standings' && (!active || active.kind === 'captain') && <a className="primary" href={eventHref(event.id, 'matchday')}>{active || event.slots.filled >= event.slots.capacity ? 'Match Day' : 'Register squad'} <ChevronRight size={17} /></a>}{view === 'matchday' && <a className="secondary" href={eventHref(event.id)}>View standings</a>}</div></section>}
        {!roleViewAllowed && <div className="sb-empty"><CircleHelp size={23} /><div><strong>{view === 'matchday' && !active ? 'Player sign-in required' : 'Sign in to this workspace'}</strong><p>{view === 'matchday' && !active ? 'Sign in with your existing Player account to register a squad or open your Match Day workspace.' : 'This area is available only to the matching account type.'}</p></div><a href={view === 'matchday' ? '/login/player?' + new URLSearchParams({ view, event: id }) : view === 'orgverify' || view === 'admindash' ? '/login/admin?view=' + view : '/login/organizer'}>{view === 'matchday' ? 'Player sign-in' : 'Go to sign-in'}</a></div>}
        {roleViewAllowed && !event && ['standings', 'watch', 'matchday', 'review'].includes(view) && (!isPublicView(view) || !eventsError) && (eventsLoading ? <p role="status">Loading events…</p> : <div className="sb-empty"><CalendarDays size={23} /><div><strong>{id ? 'Event not available' : isPublicView(view) && !eventOptions.length ? 'No public events yet' : 'Choose an event to get started'}</strong><p>{id ? 'Check the organizer’s link or choose a listed event.' : isPublicView(view) && !eventOptions.length ? 'Use the organizer’s link for a link-only event.' : 'The event’s information will appear here.'}</p></div></div>)}
        {view === 'control' && active?.kind === 'organizer' && <OrganizerVerification api={api} />}
        {view === 'orgverify' && active?.kind === 'admin' && <OrganizerReview api={api} />}
        {view === 'control' && active?.kind === 'admin' && <section className="card pad workspace-panel"><h2>Organizer access</h2><p>Review verification requests to unlock larger scrims and public listings for eligible organizers.</p><button type="button" className="primary" onClick={() => navigate('orgverify')}>Open Organizer Verification <ChevronRight size={17} /></button></section>}
        {view === 'control' && work?.role === 'organizer' && event?.managed && <section className="card pad workspace-panel"><h2>Event visibility</h2><p>{event.listed ? 'Publicly listed' : 'Link-only. Anyone with this link can find the event, so share it only with intended squads.'}</p><CaptainLink key={id} event={id} />{event.verifiedOrganizer && <div className="actions"><button className="secondary" disabled={busy} onClick={() => send({ action: 'set-listing', listed: !event.listed }, event.listed ? 'Event is link-only.' : 'Event listed publicly.')}>{event.listed ? 'Remove public listing' : 'List event publicly'}</button></div>}</section>}
        {view === 'control' && (active?.kind === 'organizer' || active?.kind === 'admin') && <EventSetup api={api} role={active.kind} onCreated={async id => { await refresh(); setId(id); navigate('control', id) }} />}
        {view === 'control' && work?.role === 'organizer' && <MatchManagement key={id} matches={work.event.matches} tiers={work.event.tiers} submissions={work.submissions} rooms={work.rooms} busy={busy} send={send} />}
        {passToken && work?.role === 'organizer' && <section className="card pad workspace-panel"><h2>Scanned event pass</h2><p>Confirm the check-in for this event.</p><button className="primary" disabled={busy} onClick={() => act(async () => { await api('events/' + id + '/action', { action: 'redeem-pass', token: passToken }); setScan(undefined); await Promise.all([refresh(), api<Workspace>('events/' + id + '/workspace').then(setWork)]) }, 'Squad checked in from QR.')}>Confirm QR check-in</button></section>}
        {view === 'standings' && event && <><section className="card pad workspace-panel"><h2><Trophy size={20} /> {event.title} standings</h2><div className="form-row"><label>Tier<select value={selectedTier} onChange={e => { setTier(e.target.value as Tier); setStandingsMatch('') }}>{event.tiers.map(t => <option key={t}>{t}</option>)}</select></label><label>Match<select value={matchBoard ? standingsMatch : ''} onChange={e => setStandingsMatch(e.target.value)}><option value="">Overall standings</option>{event.matches.filter(m => m.tier === selectedTier).map(m => <option key={m.id} value={m.id} disabled={!event.matchStandings?.[m.id]}>{m.title}</option>)}</select></label></div>
            {!activeBoard?.scored.length && !activeBoard?.awaiting.length && <p>No squads on this board yet.</p>}<div className="table-scroll"><table><thead><tr><th>RANK</th><th>SQUAD</th>{matchBoard && <th>PLACEMENT</th>}<th>PLACEMENT PTS</th><th>FINISH PTS</th><th>TOTAL</th></tr></thead><tbody>{activeBoard?.scored.map((s, i) => <tr key={s.id}><td>{i + 1}</td><td>{s.name}</td>{matchBoard && <td>{matchBoard.scored.find(r => r.id === s.id)?.place ?? '–'}</td>}<td>{s.positions}</td><td>{s.finishes}</td><td>{s.total}</td></tr>)}{activeBoard?.awaiting.map(s => <tr key={s.id}><td>–</td><td>{s.name}</td>{matchBoard && <td>–</td>}<td colSpan={3}>Awaiting results</td></tr>)}</tbody></table></div></section><section className="card pad workspace-panel"><h2>Tier movement</h2>{event.moves.length === 0 && <p>No movements yet.</p>}{event.moves.map(m => <p key={m.id}>{m.name}: {m.from} → {m.to}</p>)}</section></>}
        {view === 'watch' && event && <section className="card pad workspace-panel sb-watch"><h2><Radio size={20} /> Watch matches</h2><label>Broadcast<select value={broadcast?.id ?? ''} onChange={e => { setWatch(e.target.value); setPlay(false) }}><option value="" disabled={!!broadcast}>Choose a match</option>{event.matches.map(m => <option value={m.id} key={m.id}>{m.title} · {m.status}</option>)}</select></label>{broadcast?.stream ? <div className="stack"><p><a href={'https://www.youtube.com/watch?v=' + broadcast.stream} target="_blank" rel="noreferrer">Open on YouTube</a></p>{play ? <div className="player"><iframe referrerPolicy="strict-origin-when-cross-origin" src={'https://www.youtube-nocookie.com/embed/' + broadcast.stream} title={broadcast.title + ' stream'} allowFullScreen /></div> : <button className="secondary" onClick={() => setPlay(true)}>Load player</button>}</div> : broadcast ? <p>No stream has been attached for this match.</p> : <p>{event.matches.length ? 'Choose a match to see its broadcast details.' : 'No matches are scheduled for this event yet.'}</p>}</section>}
        {event && active?.kind === 'organizer' && !work && ['control', 'review'].includes(view) && <div className="sb-empty"><CircleHelp size={22} /><div><strong>Event controls are restricted</strong><p>Only the event’s assigned organizer can manage it.</p></div></div>}
        {view === 'matchday' && work?.role === 'captain' && <section className="card pad workspace-panel"><h2>Squad & results</h2>{work.invitation && <section className="review"><h3>Alternate captain invitation</h3><p>Join {work.invitation.squadName} as a backup captain without creating another squad or taking another spot.</p><div className="actions"><button className="primary" disabled={busy} onClick={() => send({ action: 'accept-alternate' }, 'Alternate captain invitation accepted.')}>Accept alternate invitation</button><button className="secondary" disabled={busy} onClick={() => send({ action: 'decline-alternate' }, 'Invitation declined.')}>Decline invitation</button></div></section>}{!squad && !work.invitation ? <form className="stack sb-squad-registration" key={id} onSubmit={e => submitForm(e, f => { void send({ action: 'register', name: str(f, 'team'), players: playerForm(f) }, 'Registration sent.') })}><label>Squad name<input name="team" required maxLength={32} /></label>{players()}<button className="primary" disabled={busy}>{busy ? 'Registering…' : 'Register new squad as primary captain'}</button>{status}</form> : squad ? <><h3>{squad.name}</h3><p>{work.captainRole === 'alternate' ? 'Alternate captain' : 'Primary captain'}</p><p>{squad.withdrawn ? 'Withdrawn' : squad.checked ? 'Checked in' : squad.verified ? 'Roster verified' : 'Awaiting roster verification'}</p><ul className="roster">{squad.players.map((p, i) => <li key={p.uid}>{p.name} ({p.uid}){i >= REQUIRED_PLAYERS ? ' · Substitute' : ''}</li>)}</ul>
            {!squad.withdrawn && squad.verified && !squad.checked && <button disabled={busy} className="primary" onClick={() => send({ action: 'check-in' }, 'Checked in.')}>Check in</button>}
            {!squad.withdrawn && squad.checked && <form className="stack" onSubmit={e => submitForm(e, f => { const file = f.get('proof'); void act(async () => { if (!(file instanceof File) || !file.size || file.size > 350000) throw Error('Choose a screenshot under 350 KB.'); await api('events/' + id + '/action', { action: 'submit', match: str(f, 'match'), place: Number(f.get('place')), finishes: Number(f.get('finishes')), proof: await fileAsData(file) }); await api<Workspace>('events/' + id + '/workspace').then(setWork) }, 'Result submitted.') })}><label>Match<select name="match" required><option value="">Choose a match</option>{event?.matches.filter(m => m.tier === squad.tier).map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label><div className="form-row"><label>Placement<input name="place" type="number" min="1" max={MAX_MATCH_SQUADS} required /></label><label>Finishes<input name="finishes" type="number" min="0" max="100" required /></label></div><label>Results screenshot<input name="proof" type="file" accept="image/png,image/jpeg,image/webp" required /></label><button disabled={busy} className="primary">Submit match result</button></form>}
            {work.submissions.map(r => <p key={r.id}>{event?.matches.find(m => m.id === r.match)?.title} · {r.state}{r.note ? ' · ' + r.note : ''}</p>)}
            {!squad.withdrawn && work.captainRole === 'primary' && <form className="stack team-edit" onSubmit={e => submitForm(e, f => { void send({ action: 'withdraw', reason: str(f, 'reason') }, 'Registration withdrawn.') })}><label>Withdrawal reason<input name="reason" maxLength={160} required /></label><button disabled={busy} className="secondary">Release my slot</button></form>}
            {work.captainRole === 'primary' && !squad.withdrawn && <div className="review stack"><h3>Alternate captain</h3><p>An alternate can check in, reveal room details, and submit results for this same squad. Only the primary can withdraw it.</p>{work.alternate ? <><p>{work.alternate.email} · {work.alternate.accepted ? 'Accepted' : 'Invitation pending'}</p><button className="secondary" disabled={busy} onClick={() => send({ action: 'revoke-alternate' }, 'Alternate access removed.')}>Remove alternate</button></> : <form className="stack" onSubmit={e => submitForm(e, f => { void send({ action: 'invite-alternate', email: str(f, 'email') }, 'Alternate invitation is waiting in the player’s event workspace.') })}><label>Alternate account email<input name="email" type="email" required maxLength={254} /></label><button className="secondary" disabled={busy}>Invite alternate captain</button></form>}</div>}
            {work.captainRole === 'alternate' && <button className="secondary" disabled={busy} onClick={() => send({ action: 'decline-alternate' }, 'You left the alternate captain role.')}>Leave alternate role</button>}
        </> : null}</section>}
        {view === 'matchday' && active?.kind === 'captain' && <DeliveryContact key={active.email + ':' + id} email={active.email} api={api} eligible={!!squad?.verified && !squad.withdrawn && (!squad.payment || squad.payment.status === 'Paid')} event={id} mailEnabled={emailLinks} />}
        {view === 'matchday' && work?.role === 'captain' && <CaptainRooms key={id} matches={work.event.matches} rooms={work.rooms} load={match => api<RoomDetails>('events/' + id + '/room/' + match)} />}
        {work?.role === 'organizer' && <>{view === 'control' && <div className="sb-control-grid"><section className="card pad workspace-panel"><h2>Redeem a check-in code</h2><p>Use the code the captain shows you or sends by text. Select the captain’s event above first.</p><form key={id} className="stack" onSubmit={e => { const form = e.currentTarget; submitForm(e, f => { void act(async () => { await api('events/' + id + '/action', { action: 'redeem-pass', token: str(f, 'token') }); form.reset(); await Promise.all([refresh(), api<Workspace>('events/' + id + '/workspace').then(setWork)]) }, 'Squad checked in from pass.') }) }}><label>Check-in code<input name="token" type="text" autoComplete="off" spellCheck={false} maxLength={80} placeholder="XXXX-XXXX-XXXX-XXXX" required /></label><button className="secondary" disabled={busy}>Redeem code</button></form></section><section className="card pad workspace-panel"><h2>Roster verification</h2>{work.squads?.filter(s => !s.withdrawn && !s.verified).map(s => <div className="review" key={s.id}><strong>{s.name}</strong><p>{s.players.map((p, i) => p.name + ' (' + p.uid + ')' + (i >= REQUIRED_PLAYERS ? ' [Substitute]' : '')).join(' · ')}</p><button className="secondary" disabled={busy} onClick={() => send({ action: 'verify', squad: s.id }, 'Roster verified.')}>Verify {s.name}</button></div>)}</section>
            <section className="card pad workspace-panel"><h2>Event settings</h2><form className="stack" key={id + ':' + work.event.title + ':' + work.event.organizer + ':' + work.event.slots.capacity} onSubmit={e => submitForm(e, f => { void send({ action: 'event-settings', title: str(f, 'title'), organizer: str(f, 'organizer'), capacity: Number(f.get('capacity')) }, 'Event settings saved.') })}><div className="form-row"><label>Published event title<input name="title" defaultValue={work.event.title} required maxLength={80} /></label><label>Event organizer label (profile name takes precedence)<input name="organizer" defaultValue={work.event.eventOrganizer ?? work.event.organizer} required maxLength={80} /></label></div><label>Registration capacity (squads)<input name="capacity" type="number" min={Math.max(2, work.event.slots.filled)} max={work.event.managed && !work.event.verifiedOrganizer ? Math.min(MAX_MATCH_SQUADS, Math.max(8, work.event.slots.capacity)) : MAX_MATCH_SQUADS} defaultValue={work.event.slots.capacity} required /></label><p>Maximum {MAX_MATCH_SQUADS} squads per event with four active players each; one optional substitute per squad does not take an extra room slot. Starter organizers can create up to 8 slots.</p><button className="primary" disabled={busy}>Save event settings</button></form></section>
            {work.event.matches.some(m => m.status === 'Scheduled' || m.status === 'Live') && <ManageRooms key={id + ':' + work.event.matches.filter(m => m.status === 'Scheduled' || m.status === 'Live').map(m => m.id).join(',')} matches={work.event.matches.filter(m => m.status === 'Scheduled' || m.status === 'Live')} rooms={work.rooms} busy={busy} send={send} />}

            <section className="card pad workspace-panel"><h2>Manage teams</h2>{work.squads?.map(s => <details key={s.id} className="review"><summary>{s.name}{s.withdrawn ? ' · Withdrawn' : ''}</summary>{!s.withdrawn && <><form className="stack" key={JSON.stringify(s.players) + s.name} onSubmit={e => submitForm(e, f => { void send({ action: 'edit', squad: s.id, name: str(f, 'team'), players: playerForm(f) }, 'Team details saved.') })}><label>Squad name<input name="team" defaultValue={s.name} required maxLength={32} /></label>{players(s)}<button className="primary" disabled={busy}>Save roster</button></form><form className="stack team-edit" onSubmit={e => submitForm(e, f => { void send({ action: 'release', squad: s.id, reason: str(f, 'reason') }, 'Slot released.') })}><label>Release reason<input name="reason" required maxLength={160} /></label><button className="secondary" disabled={busy}>Release slot</button></form></>}</details>)}</section>
            {event && event.tiers.length > 1 && <section className="card pad workspace-panel"><h2>Tier moves</h2><form className="stack" onSubmit={e => submitForm(e, f => { void send({ action: 'move', squad: str(f, 'squad'), tier: str(f, 'tier'), reason: str(f, 'reason') }, 'Tier move saved.') })}><label>Squad<select name="squad" required><option value="">Choose a squad</option>{work.squads?.filter(s => !s.withdrawn).map(s => <option value={s.id} key={s.id}>{s.name} · {s.tier}</option>)}</select></label><label>New tier<select name="tier">{event.tiers.map(t => <option key={t}>{t}</option>)}</select></label><label>Reason<input name="reason" required maxLength={160} /></label><button className="primary" disabled={busy}>Record movement</button></form></section>}
            {event && event.matches.length > 0 && <section className="card pad workspace-panel"><h2>Organizer broadcast settings</h2><form className="stack" onSubmit={e => submitForm(e, f => { void send({ action: 'stream', match: str(f, 'match'), url: str(f, 'url') }, 'Broadcast saved.') })}><label>Match<select name="match" required><option value="" disabled={!!broadcast}>Choose a match</option>{event.matches.map(m => <option value={m.id} key={m.id}>{m.title}</option>)}</select></label><label>YouTube URL (blank to clear)<input name="url" type="url" maxLength={500} /></label><p>Broadcast links do not change match status. Use Manage matches to start or end a match.</p><button className="primary" disabled={busy}>Save broadcast</button></form></section>}
        </div>}{view === 'review' && <><MatchStandingsEditor key={id} eventId={id} matches={work.event.matches} submissions={work.submissions} busy={busy} send={send} /><section className="card pad workspace-panel"><h2>Review Queue</h2>{!work.submissions.some(r => r.state === 'Pending') && <p>No pending match results.</p>}{work.submissions.filter(r => r.state === 'Pending').map(r => <form className="review stack" key={r.id} onSubmit={e => submitForm(e, f => { const btn = (e.nativeEvent as SubmitEvent).submitter; void send({ action: 'review', result: r.id, decision: btn?.getAttribute('value'), note: str(f, 'note') }, 'Score reviewed.') })}><strong>{r.squadName} · Placement {r.place} · {r.finishes} finishes</strong>{r.hasProof && <a href={'/api/events/' + id + '/proof/' + r.id} target="_blank" rel="noreferrer">Open private screenshot</a>}<label>Review note<input name="note" maxLength={300} /></label><div className="actions"><button className="primary" value="Approved" disabled={busy}>Approve</button><button className="secondary" value="Returned" disabled={busy}>Return</button></div></form>)}<button className="primary" disabled={busy} onClick={() => send({ action: 'publish' }, 'Standings published.')}>Publish approved standings</button></section></>}</>}
    </main></SiteFrame>
}
