export const tiers = ['T3', 'T2', 'T1', 'Open'] as const
export type Tier = (typeof tiers)[number]
export const MAX_MATCH_SQUADS = 25
export const REQUIRED_PLAYERS = 4
export const MAX_ROSTER_PLAYERS = 5
export const DEFAULT_SQUAD_CAPACITY = 16
export const placement = [10, 6, 5, 4, 3, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]
export type Player = { name: string; uid: string; verified: boolean }
export const paymentMethods = ['UPI', 'Card', 'Net banking', 'Offline desk'] as const
export type PaymentMethod = (typeof paymentMethods)[number]
export type EventFee = { paise: number; methods: PaymentMethod[] }
export type FeeRecord = EventFee & { status: 'Unpaid' | 'Failed' | 'Paid'; via?: PaymentMethod; ref?: string }
export type Squad = { id: string; name: string; tier: Tier; players: Player[]; checked: boolean; verified: boolean; payment?: FeeRecord; withdrawn?: { by: 'Captain' | 'Organizer'; reason: string; at: string } }
export type Match = { id: string; title: string; map: string; tier: Tier; time: string; stream?: string; status: 'Scheduled' | 'Live' | 'Ended' | 'Replay' }
export type Submission = { id: string; match: string; squad: string; place: number; finishes: number; state: 'Pending' | 'Approved' | 'Returned'; note: string; proof?: string; squadName?: string }
export type Move = { id: string; squad: string; from: Tier; to: Tier; at: string; reason: string }
export type DB = { squads: Squad[]; matches: Match[]; submissions: Submission[]; published: Submission[]; moves: Move[]; publishedAt: string | null; fee?: EventFee; feeConfigured?: boolean; capacity?: number }
export const rank = (tier: Tier) => tier === 'Open' ? 0 : tier === 'T3' ? 1 : tier === 'T2' ? 2 : 3
export const points = (pos: number, finishes: number) => (placement[pos - 1] ?? 0) + finishes
export function table(db: DB, tier: Tier, match?: string) {
    const rows = new Map<string, { id: string; name: string; positions: number; finishes: number; wins: number; games: number; total: number }>()
    for (const result of db.published) {
        if (result.state !== 'Approved' || !db.matches.some(m => m.id === result.match && m.tier === tier) || (match && match !== result.match)) continue
        const squad = db.squads.find(s => s.id === result.squad)
        if (!squad) continue
        const row = rows.get(squad.id) ?? { id: squad.id, name: (match ? result.squadName : undefined) ?? squad.name, positions: 0, finishes: 0, wins: 0, games: 0, total: 0 }
        row.positions += placement[result.place - 1] ?? 0; row.finishes += result.finishes; row.wins += Number(result.place === 1); row.games++; row.total += points(result.place, result.finishes)
        rows.set(squad.id, row)
    }
    return [...rows.values()].sort((a, b) => b.total - a.total || b.wins - a.wins || b.finishes - a.finishes || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
export function publish(db: DB, at = new Date().toISOString()): DB {
    const visible = db.submissions.filter(s => s.state === 'Approved')
    return { ...db, published: visible.map(({ proof: _proof, note: _note, ...row }) => ({ ...row, squadName: row.squadName ?? db.squads.find(s => s.id === row.squad)?.name, note: '' })), publishedAt: at }
}
export function moveSquad(db: DB, id: string, to: Tier, reason: string, at = new Date().toISOString()): DB {
    const s = db.squads.find(row => row.id === id)
    if (!s || s.withdrawn || s.tier === to || !tiers.includes(to) || !reason.trim() || reason.trim().length > 160) throw new Error('Choose a different tier and enter a reason (up to 160 characters).')
    return { ...db, squads: db.squads.map(row => row.id === id ? { ...row, tier: to, checked: false } : row), moves: [{ id: crypto.randomUUID(), squad: id, from: s.tier, to, at, reason: reason.trim() }, ...db.moves] }
}
export function videoId(value: string) {
    try {
        const url = new URL(value.trim())
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
        const host = url.hostname.toLowerCase(); const parts = url.pathname.split('/').filter(Boolean)
        const id = host === 'youtu.be' && parts.length === 1 ? parts[0] : ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host) ? (url.pathname === '/watch' ? url.searchParams.get('v') : parts.length === 2 && ['live', 'embed'].includes(parts[0]) ? parts[1] : null) : null
        return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null
    } catch { return null }
}
export const eligible = (s: Squad | undefined): s is Squad => !!s?.verified && !s.withdrawn && (!s.payment || s.payment.status === 'Paid')
export function submit(db: DB, captainSquad: string, input: { match: string; place: number; finishes: number; proof?: string }): DB {
    const squad = db.squads.find(s => s.id === captainSquad); const match = db.matches.find(m => m.id === input.match)
    if (!eligible(squad) || !squad.checked || !match || match.tier !== squad.tier) throw new Error('An approved, paid if applicable, checked-in squad is required for this lobby.')
    if (!Number.isInteger(input.place) || input.place < 1 || input.place > MAX_MATCH_SQUADS || !Number.isInteger(input.finishes) || input.finishes < 0 || input.finishes > 100) throw new Error(`Enter a placement from 1 to ${MAX_MATCH_SQUADS} and finishes from 0 to 100.`)
    const existing = db.submissions.find(r => r.match === match.id && r.squad === captainSquad)
    if (existing && existing.state !== 'Returned') throw new Error('This squad already submitted a result for that match.')
    return { ...db, submissions: [{ id: existing?.id ?? crypto.randomUUID(), match: match.id, squad: captainSquad, place: input.place, finishes: input.finishes, proof: input.proof, squadName: squad.name, state: 'Pending', note: '' }, ...db.submissions.filter(r => r.id !== existing?.id)] }
}
export function review(db: DB, id: string, state: 'Approved' | 'Returned', note: string): DB {
    const s = db.submissions.find(r => r.id === id)
    if (!s || s.state !== 'Pending') throw new Error('Only pending results can be reviewed.')
    if (state === 'Returned' && !note.trim()) throw new Error('Add a reason for the captain.')
    if (state === 'Approved' && db.submissions.some(r => r.id !== id && r.match === s.match && r.place === s.place && r.state === 'Approved')) throw new Error('Another squad already has that placement for this match.')
    return { ...db, submissions: db.submissions.map(r => r.id === id ? { ...r, state, note: note.trim().slice(0, 300) } : r) }
}
export const registrationCapacity = (db: DB) => Math.min(db.capacity ?? DEFAULT_SQUAD_CAPACITY, MAX_MATCH_SQUADS)
export function validateRoster(db: DB, name: string, players: Player[]) {
    if (!name.trim() || name.trim().length > 32 || (players.length < REQUIRED_PLAYERS || players.length > MAX_ROSTER_PLAYERS) || players.some(p => !p.name.trim() || p.name.length > 32 || !/^\d{5,20}$/.test(p.uid))) throw new Error('Add a squad name and four required in-game names with numeric UIDs. The optional substitute needs both an in-game name and UID.')
    const ids = players.map(p => p.uid)
    if (new Set(ids).size !== ids.length || db.squads.some(s => !s.withdrawn && s.players.some(p => ids.includes(p.uid)))) throw new Error('A player UID is already in this event.')
}
export function register(db: DB, id: string, name: string, players: Player[], tier: Tier = 'T3'): DB {
    if (db.squads.some(s => s.id === id)) throw new Error('This captain already has a registration record for this event.')
    if (db.squads.filter(s => !s.withdrawn).length >= registrationCapacity(db)) throw new Error('This event is full. A slot must open before you can register.')
    validateRoster(db, name, players)
    return { ...db, squads: [...db.squads, { id, name: name.trim(), tier, players, checked: false, verified: false, payment: db.fee?.paise ? { paise: db.fee.paise, methods: [...db.fee.methods], status: 'Unpaid' } : undefined }] }
}
