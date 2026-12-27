import { MAX_ROSTER_PLAYERS, REQUIRED_PLAYERS, type Player } from './domain.ts'
export function readRosterFields(form: FormData, namePrefix = 'name', uidPrefix = 'uid'): Player[] {
    return Array.from({ length: MAX_ROSTER_PLAYERS }, (_, i) => ({
        name: String(form.get(namePrefix + i) ?? '').trim(),
        uid: String(form.get(uidPrefix + i) ?? '').trim(),
        verified: false
    })).filter((p, i) => i < REQUIRED_PLAYERS || !!p.name || !!p.uid)
}
export function RosterFields({ players = [], namePrefix = 'name', uidPrefix = 'uid' }: { players?: Player[]; namePrefix?: string; uidPrefix?: string }) {
    return <>
        <p>Enter four active players' BGMI in-game names (IGNs) and UIDs. A fifth player can be added as a substitute. Leave both substitute fields blank if not needed. The organizer checks these details; the substitute does not take another squad slot.</p>
        {Array.from({ length: MAX_ROSTER_PLAYERS }, (_, i) => {
            const required = i < REQUIRED_PLAYERS, label = required ? 'Player ' + (i + 1) : 'Substitute (optional)'
            return <div className="form-row" key={i}>
                <label>{label} IGN<input name={namePrefix + i} defaultValue={players[i]?.name} required={required} maxLength={32} autoComplete="off" /></label>
                <label>{label} UID<input name={uidPrefix + i} defaultValue={players[i]?.uid} required={required} inputMode="numeric" pattern="[0-9]{5,20}" maxLength={20} autoComplete="off" spellCheck={false} /></label>
            </div>
        })}
    </>
}
