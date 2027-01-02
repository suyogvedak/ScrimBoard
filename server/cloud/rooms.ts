import { eligible, type Match, type Squad } from '../../src/domain.ts'
import type { Store } from './store.ts'

type Release = { matchId: string; version: string; expiresAt: number }
export const roomDurationMs = 60 * 60 * 1000

export function canJoinRoom(squad: Squad | undefined, match: Match | undefined) {
    return eligible(squad) && squad.checked && !!match && (match.status === 'Scheduled' || match.status === 'Live') && squad.tier === match.tier
}

export async function activeRooms(db: Store, eventId: string, at = Date.now()) {
    return (await db.prepare('SELECT match_id AS matchId, version, expires_at AS expiresAt FROM match_room WHERE event_id=? AND expires_at>?').all(eventId, at)) as Release[]
}

export async function roomDetails(db: Store, eventId: string, matchId: string, at = Date.now()) {
    return (await db.prepare('SELECT room_code AS roomCode, room_password AS roomPassword, version, expires_at AS expiresAt FROM match_room WHERE event_id=? AND match_id=? AND expires_at>?').get(eventId, matchId, at)) as (Omit<Release, 'matchId'> & { roomCode: string; roomPassword: string }) | undefined
}

export async function releaseRoom(db: Store, eventId: string, matchId: string, roomCode: string, roomPassword: string, at = Date.now()) {
    ; (await db.prepare('DELETE FROM match_room WHERE expires_at<=?').run(at))
        ; (await db.prepare('INSERT OR REPLACE INTO match_room VALUES (?,?,?,?,?,?)').run(eventId, matchId, crypto.randomUUID(), roomCode, roomPassword, at + roomDurationMs))
}

export async function hideRoom(db: Store, eventId: string, matchId: string) {
    return Number((await db.prepare('DELETE FROM match_room WHERE event_id=? AND match_id=?').run(eventId, matchId)).changes) > 0
}
