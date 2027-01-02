import type { DB } from '../../src/domain.ts'
import type { Store } from './store.ts'

type Alternate = { squad_id: string; actor: string; accepted: number }
export async function alternateFor(db: Store, event: string, actor: string) {
    return (await db.prepare('SELECT squad_id,actor,accepted FROM alternate_captain WHERE event_id=? AND actor=?').get(event, actor)) as Alternate | undefined
}
export async function alternateOn(db: Store, event: string, squad: string) {
    return (await db.prepare('SELECT a.email,c.accepted FROM alternate_captain c JOIN account a ON a.id=c.actor WHERE c.event_id=? AND c.squad_id=?').get(event, squad)) as { email: string; accepted: number } | undefined
}
export async function captainSquad(db: Store, state: DB, event: string, actor: string) {
    const own = state.squads.find(s => s.id === actor)
    if (own) return own
    const alternate = (await alternateFor(db, event, actor))
    if (alternate?.accepted) return state.squads.find(s => s.id === alternate.squad_id && !s.withdrawn)
}
export async function inviteAlternate(db: Store, state: DB, event: string, squad: string, email: string) {
    const candidate = (await db.prepare("SELECT id FROM account a WHERE email=? AND kind='captain' AND NOT EXISTS (SELECT 1 FROM platform_admin p WHERE p.actor=a.id)").get(email)) as { id: string } | undefined
    if ((await alternateOn(db, event, squad)) || !candidate || state.squads.some(s => s.id === candidate.id) || (await alternateFor(db, event, candidate.id))) return false
        ; (await db.prepare('INSERT INTO alternate_captain(event_id,squad_id,actor) VALUES (?,?,?) ON CONFLICT(event_id,squad_id) DO UPDATE SET actor=excluded.actor,accepted=0').run(event, squad, candidate.id))
    return true
}
