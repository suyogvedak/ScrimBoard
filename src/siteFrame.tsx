import { ArrowRight, CalendarDays, Crosshair, Film, Gamepad2, LayoutGrid, Menu, ShieldCheck, SlidersHorizontal, Trophy, UsersRound, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { portals, cloudBuild } from './liveTools.tsx'

export type View = 'events' | 'standings' | 'watch' | 'matchday' | 'control' | 'review' | 'orgverify' | 'account' | 'profile' | 'orgprofile' | 'admindash'
export type EventSummary = { verifiedOrganizer?: boolean; organizerPublicId?: string; id: string; title: string; organizer: string; tiers: string[]; slots: { filled: number; capacity: number }; matches: { id: string; stream?: string }[] }
export const publicViews = ['events', 'standings', 'watch'] as const
export const isPublicView = (view: View): view is (typeof publicViews)[number] => publicViews.some(item => item === view)
const icons = { events: CalendarDays, standings: Trophy, watch: Film, matchday: Gamepad2, control: SlidersHorizontal, review: ShieldCheck, orgverify: ShieldCheck, account: UsersRound, profile: UsersRound, orgprofile: UsersRound, admindash: LayoutGrid }
export const names: Record<View, string> = { events: 'Events', standings: 'Standings', watch: 'Watch', matchday: 'Match Day', control: 'Control Room', review: 'Review Queue', orgverify: 'Organizer Verification', account: 'Account', profile: 'My Profile', orgprofile: 'Organizer Profile', admindash: 'Dashboard' }
export function initialView(): View {
    const path = window.location.pathname.slice(1)
    if (publicViews.some(view => view === path)) return path as (typeof publicViews)[number]
    const v = new URLSearchParams(window.location.search).get('view')
    return v && Object.hasOwn(names, v) && (!cloudBuild || v !== 'admindash' && v !== 'orgverify') ? v as View : path === 'login/admin' && !cloudBuild ? 'admindash' : 'events'
}
export function eventHref(id: string, view: View = 'standings') {
    const query = new URLSearchParams(isPublicView(view) ? {} : { view })
    if (id) query.set('event', id)
    const suffix = query.toString()
    return (isPublicView(view) ? '/' + view : '/workspace') + (suffix ? '?' + suffix : '')
}

export function SiteFrame({ children, active, view, role, onNavigate }: { children: ReactNode; active: boolean; view: View; role?: string; onNavigate: (view: View) => void }) {
    const [mobile, setMobile] = useState(false)
    const roleLinks: View[] = role === 'organizer' ? ['control', 'review', 'profile'] : role === 'captain' ? ['matchday', 'profile'] : role === 'admin' ? ['admindash', 'orgverify', 'control'] : []
    const links = [...publicViews, ...roleLinks, ...(role ? ['account' as const] : [])]
    const home = window.location.pathname === '/' && !active
    return <div className="sb-site"><a className="sb-skip" href="#main-content">Skip to content</a>
        <header className="sb-header" onKeyDown={e => { if (e.key === 'Escape' && mobile) { setMobile(false); e.currentTarget.querySelector<HTMLButtonElement>('.sb-menu-toggle')?.focus() } }}><div className="sb-header-inner">
            <a href="/" className="sb-brand" aria-label="ScrimBoard home"><span className="sb-mark"><Crosshair size={21} strokeWidth={2.25} /></span><span>Scrim<span>Board</span><small>ESPORTS OPERATIONS</small></span></a>
            <button type="button" className="sb-menu-toggle" aria-expanded={mobile} aria-controls="site-nav" aria-label={mobile ? 'Close navigation' : 'Open navigation'} onClick={() => setMobile(!mobile)}>{mobile ? <X size={22} /> : <Menu size={22} />}</button>
            <nav id="site-nav" aria-label="Main navigation" className={'sb-nav' + (mobile ? ' is-open' : '')}>
                {home && <a href="/" aria-current="page">Home</a>}
                {links.map(key => { const Icon = icons[key]; return <a key={key} href={eventHref('', key)} aria-current={active && view === key ? 'page' : undefined} onClick={e => { if (!active || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); setMobile(false); onNavigate(key) }}><Icon size={16} />{key === 'control' && role === 'admin' ? 'Admin Tools' : names[key]}</a> })}
            </nav>
            {!role && <a className="sb-top-cta" href="/login/player">Sign in <ArrowRight size={15} /></a>}
            {role && <span className="sb-role"><span />{role === 'captain' ? 'Captain' : role === 'admin' ? 'Admin' : 'Organizer'}</span>}
        </div></header>
        {cloudBuild && <div className="sb-container" style={{ paddingTop: 12, paddingBottom: 8, color: '#aebcb8', fontSize: 13 }}>Portfolio demo • Use fictional player details and match evidence only. Live payments are disabled.</div>}
        {children}
        <footer className="sb-footer"><div className="sb-footer-inner"><div><strong>ScrimBoard</strong><small>Built for community and campus scrims.</small></div><nav aria-label="Footer links"><a href="/events">Events</a><a href="/login/organizer">Organizer sign-in</a>{!cloudBuild && <a href="/login/admin">Admin sign-in</a>}</nav><span>{cloudBuild ? "Portfolio instance" : "Local instance"}</span></div></footer>
    </div>
}

export function Home({ events }: { events: EventSummary[] }) {
    const open = events.reduce((a, e) => a + Math.max(0, e.slots.capacity - e.slots.filled), 0)
    const broadcasts = events.flatMap(e => e.matches).filter(m => m.stream).length
    return <main id="main-content" className="sb-container sb-home">
        <section className="sb-landing-hero">
            <div className="sb-hero-copy"><p className="sb-kicker"><span /> BGMI · COMMUNITY & CAMPUS</p>
                <h1>Match day,<br /> <em>under control.</em></h1>
                <p>Find a scrim, get your squad checked in, and follow results as organizers publish them. One place from registration to the final standings.</p>
                <div className="actions"><a className="primary" href="/events">Explore events <ArrowRight size={17} /></a><a className="secondary" href="/login/organizer">Organizer sign-in</a></div>
            </div>
            <div className="sb-hero-art"><div className="sb-orbit sb-orbit-a" /><div className="sb-orbit sb-orbit-b" /><div className="sb-orbit sb-orbit-c" /><Crosshair className="sb-art-target" size={224} strokeWidth={.5} />
                <div className="sb-radar-dot sb-dot-1" /><div className="sb-radar-dot sb-dot-2" />
                <div className="sb-brief"><div className="sb-brief-top"><LayoutGrid size={17} /> MATCH DAY BOARD <span>{cloudBuild ? "DEMO" : "LOCAL"}</span></div><div><span>Events on this instance</span><strong>{String(events.length).padStart(2, '0')}</strong></div><div><span>Open squad spots</span><strong>{String(open).padStart(2, '0')}</strong></div><div><span>Watch links</span><strong>{String(broadcasts).padStart(2, '0')}</strong></div></div>
            </div>
        </section>
        <section className="sb-section"><div className="sb-section-title"><p className="sb-kicker">01 / EVENT DIRECTORY</p><h2>Find your next scrim</h2><p>Browse community and campus events on this ScrimBoard instance.</p></div>
            <EventCards events={events.slice(0, 3)} />
        </section>
        <section className="sb-section"><div className="sb-section-title"><p className="sb-kicker">02 / WORKSPACES</p><h2>Pick your role</h2></div>
            <div className="sb-card-grid">{portals.map(([path, label], i) => { const Icon = [UsersRound, CalendarDays, ShieldCheck][i]; return <a key={path} className="sb-role-card" href={path}><Icon size={25} /><div><strong>{label}</strong><p>{['Register a squad and get ready to play.', 'Run events, manage rooms, and review results.', 'Assign events to authorized organizers.'][i]}</p></div><ArrowRight size={18} /></a> })}</div>
        </section>
    </main>
}

export function EventHost({ event }: { event: EventSummary }) {
    return <div className="sb-event-host"><span className="sb-host-label">Hosted by</span>{event.organizerPublicId ? <a className="sb-organizer-link" href={'/workspace?view=orgprofile&org=' + encodeURIComponent(event.organizerPublicId)}>{event.organizer} <ArrowRight size={14} aria-hidden="true" /></a> : <strong>{event.organizer}</strong>}{event.verifiedOrganizer && <span className="sb-verified-host"><ShieldCheck size={14} aria-hidden="true" /> Verified organizer</span>}</div>
}
export function EventCards({ events, onOpen, role }: { events: EventSummary[]; onOpen?: (event: string) => void; role?: string }) {
    if (!events.length) return <div className="sb-empty"><CalendarDays size={23} /><div><strong>No events yet</strong><p>Public events appear here after an organizer lists them. For a link-only event, use the organizer’s shared link.</p></div><a href="/login/organizer">Organizer sign-in <ArrowRight size={15} /></a></div>
    return <div className="sb-card-grid sb-event-grid">{events.map(event => {
        const full = event.slots.filled >= event.slots.capacity, percent = Math.round(event.slots.filled / event.slots.capacity * 100)
        return <article key={event.id} className="sb-event-card">
            <div className="sb-event-top"><span className="sb-mini-mark"><CalendarDays size={18} /></span><span className="sb-pill">{full ? 'Full' : 'Spots available'}</span></div><h3>{event.title}</h3><EventHost event={event} />
            <div className="sb-event-meta"><span>{event.tiers.length === 1 ? event.tiers[0] : event.tiers.join(' / ')}</span><span>{event.matches.length} {event.matches.length === 1 ? 'match' : 'matches'}</span></div>
            <div className="sb-progress" aria-hidden="true"><span style={{ width: Math.max(0, Math.min(100, percent)) + '%' }} /></div><div className="sb-event-bottom"><span>{event.slots.filled}/{event.slots.capacity} squad slots used</span></div>
            <div className="sb-event-actions">
                {(!role || role === 'captain') ? <a className="primary" href={eventHref(event.id, 'matchday')} onClick={role === 'captain' && onOpen ? e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); onOpen(event.id) } : undefined}>{role === 'captain' || full ? 'Match Day' : 'Register squad'} <ArrowRight size={15} /></a> : onOpen ? <a className="primary" href={eventHref(event.id, 'control')} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); onOpen(event.id) }}>Open event <ArrowRight size={15} /></a> : null}
                <a className="secondary" href={eventHref(event.id)}>View standings</a>
            </div>
        </article>
    })}</div>
}

export function PortalIntro({ label, role }: { label: string; role?: string }) {
    const Icon = role === 'admin' ? ShieldCheck : role === 'organizer' ? SlidersHorizontal : Gamepad2
    return <aside className="sb-auth-intro"><span className="sb-mini-mark"><Icon size={24} /></span><p className="sb-kicker">SECURE WORKSPACE</p>
        <h1>{label} sign-in<span>.</span></h1><p>{role === 'admin' ? 'Oversee the event directory and assign events to provisioned organizers.' : role === 'organizer' ? 'Configure your events, verify squads, and publish standings from one control room.' : 'Register your squad, get your team checked in, and track your match results.'}</p>
        <nav aria-label="Switch sign-in portal">{portals.filter(([, name]) => name !== label).map(([path, name]) => <a key={path} href={path}>{name} sign-in <ArrowRight size={15} /></a>)}</nav>
    </aside>
}
