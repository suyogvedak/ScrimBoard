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
        <p className="sb-roster-help">Enter BGMI in-game names (IGNs) and UIDs manually. Four players are required; the fifth is an optional substitute and does not use another squad slot. The organizer checks all roster details.</p>
        {Array.from({ length: MAX_ROSTER_PLAYERS }, (_, i) => {
            const required = i < REQUIRED_PLAYERS, label = required ? 'Player ' + (i + 1) : 'Substitute (optional)'
            return <fieldset className={'sb-roster-player' + (required ? '' : ' sb-roster-optional')} key={i}><legend>{label}</legend><div className="form-row">
                <label>IGN<input aria-label={label + ' IGN'} name={namePrefix + i} defaultValue={players[i]?.name} required={required} maxLength={32} autoComplete="off" /></label>
                <label>UID<input aria-label={label + ' UID'} name={uidPrefix + i} defaultValue={players[i]?.uid} required={required} inputMode="numeric" pattern="[0-9]{5,20}" maxLength={20} autoComplete="off" spellCheck={false} /></label>
            </div>{!required && <small>Leave both fields blank if no substitute is needed.</small>}</fieldset>
        })}
    </>
}
