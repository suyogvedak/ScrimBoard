import type { FormEvent } from 'react'
import type { Match, Submission, Tier } from './domain.ts'
import type { RoomRelease } from './roomAccess.tsx'

type Props = {
    matches: Match[]
    tiers: Tier[]
    submissions: Pick<Submission, 'match' | 'state'>[]
    rooms: RoomRelease[]
    busy: boolean
    send: (action: object, done: string) => Promise<void>
}
const value = (data: FormData, key: string) => String(data.get(key) ?? '').trim()
function matchFields(data: FormData) {
    return { title: value(data, 'title'), map: value(data, 'map'), time: value(data, 'time') }
}

export function MatchManagement({ matches, tiers, submissions, rooms, busy, send }: Props) {
    function add(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        void send({ action: 'add-match', ...matchFields(data), tier: value(data, 'tier') }, 'Match added.')
    }
    function edit(e: FormEvent<HTMLFormElement>, match: Match, locked: boolean) {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        void send({ action: 'update-match', match: match.id, ...matchFields(data), tier: locked ? match.tier : value(data, 'tier') }, 'Match updated.')
    }
    function transition(match: Match) {
        const start = match.status === 'Scheduled'
        if (!start && match.status !== 'Live') return
        if (!window.confirm(start ? 'Start this match? Match settings will be locked.' : 'Mark this match ended? It cannot be reopened, and room details will be hidden.')) return
        void send({ action: start ? 'start-match' : 'end-match', match: match.id }, start ? 'Match is live. Settings locked.' : 'Match ended. Settings are permanently locked.')
    }
    return <section className="card pad workspace-panel" aria-labelledby="match-management-heading">
        <h2 id="match-management-heading">Manage matches</h2>
        <p>{matches.length} {matches.length === 1 ? 'match' : 'matches'} in this event. Edit scheduled matches before starting them. Live matches can only be ended; ended matches cannot be reopened. Match IDs and scores are retained.</p>
        {!matches.length && <p>No matches yet. Add the first match below.</p>}
        {matches.map(match => {
            const results = submissions.filter(r => r.match === match.id)
            const room = rooms.find(r => r.matchId === match.id && r.expiresAt > Date.now())
            const locked = results.length > 0 || !!room
            return <div className="review stack" key={match.id}>
                <div><strong>{match.title}</strong> <span className="tag">{match.status === 'Replay' ? 'Ended' : match.status}</span><p>{match.map} · {match.tier} · {match.time}</p>
                    <p>{results.length} {results.length === 1 ? 'result' : 'results'} · {room ? 'Room details released' : 'Room details not released'} · {match.stream ? 'Broadcast linked' : 'No broadcast linked'}</p>
                </div>
                {match.status === 'Scheduled' ? <><details>
                    <summary>Edit match</summary>
                    <form className="stack" key={JSON.stringify([match.title, match.map, match.time, match.tier, match.status, locked])} onSubmit={e => edit(e, match, locked)}>
                        <div className="form-row"><label>Match title<input name="title" defaultValue={match.title} required maxLength={60} /></label><label>Map<input name="map" defaultValue={match.map} required maxLength={32} /></label></div>
                        <label>Time or label<input name="time" defaultValue={match.time} required maxLength={50} /></label>
                        <label>Lobby tier<select name="tier" defaultValue={match.tier} disabled={locked}>{tiers.map(t => <option key={t}>{t}</option>)}</select></label>
                        {locked && <p>The lobby tier is locked while room details are released or results exist.</p>}
                        <button type="submit" className="primary" disabled={busy}>Save match changes</button>
                    </form>
                </details>
                    <div className="actions"><button type="button" className="primary" disabled={busy} onClick={() => transition(match)}>Start match</button></div></> : match.status === 'Live' ? <><p>Match is live. Settings and status are locked.</p><div className="actions"><button type="button" className="primary" disabled={busy} onClick={() => transition(match)}>Match ended</button></div></> : <p>Match ended. Settings and status are locked. You can still review and correct results.</p>}
            </div>
        })}
        <h3>Add a match</h3>
        <form className="stack" onSubmit={add}>
            <div className="form-row"><label>Match title<input name="title" required maxLength={60} /></label><label>Map<input name="map" required maxLength={32} /></label></div>
            <label>Time or label<input name="time" required maxLength={50} /></label>
            <label>Lobby tier<select name="tier">{tiers.map(t => <option key={t}>{t}</option>)}</select></label>
            <button type="submit" className="primary" disabled={busy}>Add match</button>
        </form>
    </section>
}
