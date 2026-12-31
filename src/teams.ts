import { registrationCapacity, validateRoster, type DB, type Player } from './domain.ts'
export const slots = (db: DB) => ({ filled: db.squads.filter(s => !s.withdrawn).length, capacity: registrationCapacity(db) })
export function withdraw(db: DB, id: string, by: 'Captain' | 'Organizer', reason: string): DB {
    const squad = db.squads.find(row => row.id === id)
    const note = reason.trim()
    if (!squad || squad.withdrawn) throw Error('This team no longer holds a slot.')
    if (!note || note.length > 160) throw Error('Give a reason up to 160 characters.')
    return { ...db, squads: db.squads.map(s => s.id === id ? { ...s, checked: false, withdrawn: { by, reason: note, at: new Date().toISOString() } } : s) }
}
export function updateRoster(db: DB, id: string, name: string, players: Player[]): DB {
    const squad = db.squads.find(s => s.id === id)
    if (!squad || squad.withdrawn) throw Error('Only active registrations can be edited.')
    validateRoster({ ...db, squads: db.squads.filter(s => s.id !== id) }, name, players)
    const samePlayers = squad.players.length === players.length && squad.players.every((p, i) => p.uid === players[i].uid && p.name === players[i].name)
    return { ...db, submissions: db.submissions.map(r => r.squad === id ? { ...r, squadName: r.squadName ?? squad.name } : r), published: db.published.map(r => r.squad === id ? { ...r, squadName: r.squadName ?? squad.name } : r), squads: db.squads.map(s => s.id === id ? { ...s, name: name.trim(), players: samePlayers ? s.players : players.map(p => ({ ...p, verified: false })), verified: samePlayers ? s.verified : false, checked: samePlayers ? s.checked : false } : s) }
}
