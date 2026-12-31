import { useEffect, useState, type FormEvent } from 'react'
import { Activity, ArrowRight, CalendarDays, ChartNoAxesColumn, CheckCircle2, Filter, RefreshCw, Search, ShieldCheck, UsersRound } from 'lucide-react'
import { publicHref } from './profilePages.tsx'
import './adminDashboard.css'
type Api = <T>(path: string, body?: object) => Promise<T>
type Status = 'starter' | 'pending' | 'verified' | 'rejected' | 'unmanaged'
type Counts = { events: number; publicEvents: number; scheduled: number; live: number; completed: number; squads: number; checkedIn: number; pendingRosters: number; pendingResults: number }
type Overview = Counts & { source: 'postgres' | 'local'; organizers: number; emailVerified: number | null; byStatus: Record<Status, number>; players: number }
type Organizer = Counts & { id: string; email: string; name: string; status: Status; emailVerified: boolean | null; firebaseLinked: boolean | null; createdAt: string | null; publicId?: string; eventPreview: { id: string; title: string; listed: boolean; matches: number; squads: number }[] }
type Directory = { page: number; pageSize: number; total: number; source: 'postgres' | 'local'; organizers: Organizer[] }
const labels: Record<Status, string> = { starter: 'Starter', pending: 'Pending review', verified: 'Verified', rejected: 'Rejected / revoked', unmanaged: 'Legacy / no verification record' }
function Stat({ label, value, icon: Icon }: { label: string; value: number | string; icon: typeof Activity }) { return <div className="sb-admin-stat"><div><small>{label}</small><Icon size={18} /></div><strong>{value}</strong></div> }
function Badge({ status }: { status: Status }) { return <span className={'sb-admin-badge sb-admin-' + status}>{labels[status] ?? status}</span> }
export function AdminOverviewPanel({ data, onFilter }: { data: Overview; onFilter: (status: Status) => void }) {
    return <div className="sb-admin-overview">
        <section className="card pad workspace-panel"><h2><ChartNoAxesColumn size={21} /> Platform at a glance</h2><p>Counts from this application instance. Player accounts are records on this instance, not all Firebase users.</p>
            <div className="sb-admin-stats"><Stat label="Organizer accounts" value={data.organizers} icon={UsersRound} /><Stat label="Player accounts" value={data.players} icon={UsersRound} /><Stat label="Events" value={data.events} icon={CalendarDays} /><Stat label="Public events" value={data.publicEvents} icon={CalendarDays} /><Stat label="Active squad registrations" value={data.squads} icon={UsersRound} /><Stat label="Current checked-in squads" value={data.checkedIn} icon={CheckCircle2} /><Stat label="Scheduled matches" value={data.scheduled} icon={CalendarDays} /><Stat label="Live matches" value={data.live} icon={Activity} /><Stat label="Completed matches" value={data.completed} icon={ChartNoAxesColumn} /><Stat label="Pending roster reviews" value={data.pendingRosters} icon={ShieldCheck} /><Stat label="Pending result reviews" value={data.pendingResults} icon={ShieldCheck} /></div></section>
        <section className="card pad workspace-panel"><div className="sb-admin-heading"><div><h2><ShieldCheck size={21} /> Organizer access</h2><p>Email verification is separate from public-listing approval.</p></div><a className="secondary" href="/workspace?view=orgverify">Open verification queue <ArrowRight size={16} /></a></div>
            <div className="sb-admin-stats">{(Object.keys(labels) as Status[]).map(status => <button key={status} type="button" className="sb-admin-stat sb-admin-filter-stat" onClick={() => onFilter(status)}><Badge status={status} /><strong>{data.byStatus[status]}</strong><small>View organizers →</small></button>)}{data.emailVerified !== null && <Stat label="Verified email accounts" value={data.emailVerified} icon={CheckCircle2} />}</div></section>
    </div>
}
function OrganizerRow({ org }: { org: Organizer }) {
    return <article className="sb-admin-org">
        <div className="sb-admin-org-main"><div className="sb-admin-avatar" aria-hidden="true">{org.name === 'Not set' ? <UsersRound size={20} /> : Array.from(org.name)[0]?.toUpperCase()}</div><div className="sb-admin-org-identity"><h3>{org.name === 'Not set' ? 'Unnamed organizer' : org.name}</h3><p>{org.email}</p><small>Account ID: <code>{org.id}</code></small></div><Badge status={org.status} /></div>
        <div className="sb-admin-org-metrics"><span><strong>{org.events}</strong> events</span><span><strong>{org.publicEvents}</strong> public</span><span><strong>{org.squads}</strong> squads</span><span><strong>{org.live}</strong> live matches</span></div>
        <details><summary>View organizer details</summary><div className="sb-admin-details"><dl><dt>Email verified</dt><dd>{org.emailVerified === null ? 'Unknown (legacy)' : org.emailVerified ? 'Yes' : 'No'}</dd><dt>Firebase linked</dt><dd>{org.firebaseLinked === null ? 'Unknown (legacy)' : org.firebaseLinked ? 'Yes' : 'No'}</dd><dt>Created</dt><dd>{org.createdAt ? new Date(org.createdAt).toLocaleDateString() : 'Not recorded'}</dd><dt>Pending roster reviews</dt><dd>{org.pendingRosters}</dd><dt>Pending result reviews</dt><dd>{org.pendingResults}</dd></dl>
            <h4>Events ({org.events})</h4>{org.eventPreview.length ? <ul className="sb-admin-event-list">{org.eventPreview.map(e => <li key={e.id}><strong>{e.title}</strong><span>{e.listed ? 'Public' : 'Link-only'} · {e.matches} matches · {e.squads} active squads</span></li>)}</ul> : <p>No events created yet.</p>}{org.events > org.eventPreview.length && <p>Showing up to five events.</p>}
        </div></details>
        <div className="actions">{(org.status === 'pending' || org.status === 'verified') && <a className="secondary" href={'/workspace?view=orgverify&organizer=' + encodeURIComponent(org.id)}>{org.status === 'pending' ? 'Review request' : 'Manage verification'} <ArrowRight size={14} /></a>}{org.publicId && <a className="secondary" href={publicHref(org.publicId)}>Public profile <ArrowRight size={14} /></a>}</div>
    </article>
}
export function AdminDirectoryPanel({ data }: { data: Directory }) {
    return <>{data.organizers.length ? data.organizers.map(org => <OrganizerRow org={org} key={org.id} />) : <div className="sb-empty"><Search size={23} /><div><strong>No matching organizers</strong><p>Try another search or verification filter.</p></div></div>}</>
}
export function AdminDashboard({ api }: { api: Api }) {
    const [overview, setOverview] = useState<Overview | null>(null), [directory, setDirectory] = useState<Directory | null>(null)
    const [input, setInput] = useState(''), [search, setSearch] = useState(''), [status, setStatus] = useState<Status | 'all'>('all'), [page, setPage] = useState(1), [refresh, setRefresh] = useState(0)
    const [overviewError, setOverviewError] = useState(''), [directoryError, setDirectoryError] = useState(''), [loading, setLoading] = useState(true)
    useEffect(() => { let active = true; setOverviewError(''); api<Overview>('admin/dashboard').then(r => { if (active) setOverview(r) }).catch(e => { if (active) { setOverview(null); setOverviewError(e instanceof Error ? e.message : 'Could not load dashboard.') } }); return () => { active = false } }, [api, refresh])
    useEffect(() => {
        let active = true; setLoading(true); setDirectory(null); setDirectoryError('')
        const query = new URLSearchParams({ q: search, status, page: String(page) })
        api<Directory>('admin/organizer-directory?' + query.toString()).then(r => { if (active) setDirectory(r) }).catch(e => { if (active) setDirectoryError(e instanceof Error ? e.message : 'Could not load organizers.') }).finally(() => { if (active) setLoading(false) })
        return () => { active = false }
    }, [api, search, status, page, refresh])
    function filter(value: Status | 'all') { setStatus(value); setPage(1) }
    function submit(e: FormEvent<HTMLFormElement>) { e.preventDefault(); setSearch(input.trim()); setPage(1) }
    const pages = Math.max(1, Math.ceil((directory?.total ?? 0) / (directory?.pageSize ?? 20)))
    return <div className="sb-admin-stack">
        <div className="sb-admin-toolbar"><p><ShieldCheck size={17} /> Admin-only workspace · {overview?.source === 'postgres' ? 'Organizer records from PostgreSQL' : overview?.source === 'local' ? 'Local review data' : 'Loading data source'}</p><button className="secondary" type="button" onClick={() => setRefresh(n => n + 1)}><RefreshCw size={16} /> Refresh dashboard</button></div>
        {overviewError ? <p role="alert" className="flash error">{overviewError}</p> : overview ? <AdminOverviewPanel data={overview} onFilter={s => { setInput(''); setSearch(''); filter(s); document.getElementById('admin-directory')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} /> : <p role="status">Loading platform overview…</p>}
        <section id="admin-directory" className="card pad workspace-panel"><div className="sb-admin-heading"><div><h2><UsersRound size={21} /> Organizer directory</h2><p>Search registered organizer accounts, including those that have not created events. Account records and credentials remain in their existing database.</p></div></div>
            <form className="sb-admin-search" onSubmit={submit}><label>Search name, email or account ID<input type="search" value={input} onChange={e => setInput(e.target.value)} placeholder="Organization name, email or ID" maxLength={254} /></label><button className="primary" type="submit"><Search size={16} /> Search</button><label><Filter size={15} /> Verification status<select value={status} onChange={e => filter(e.target.value as Status | 'all')}><option value="all">All organizers</option>{(Object.keys(labels) as Status[]).map(s => <option key={s} value={s}>{labels[s]}</option>)}</select></label><button className="secondary" type="button" onClick={() => { setInput(''); setSearch(''); filter('all') }}>Clear filters</button></form>
            {directoryError ? <p role="alert" className="flash error">{directoryError}</p> : loading ? <p role="status">Loading organizers…</p> : directory && <><p role="status">{directory.total} {directory.total === 1 ? 'organizer' : 'organizers'} found · Page {directory.page} of {pages}</p><AdminDirectoryPanel data={directory} /><div className="actions"><button className="secondary" disabled={page <= 1} onClick={() => setPage(n => n - 1)}>Previous</button><button className="secondary" disabled={page >= pages} onClick={() => setPage(n => n + 1)}>Next</button></div></>}
        </section></div>
}
