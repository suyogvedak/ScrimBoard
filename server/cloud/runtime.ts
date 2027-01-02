import type { IncomingMessage, ServerResponse } from 'node:http'
import { openStore } from './store.ts'
import { connectStaff } from './postgresStaff.ts'
import { createApp } from './http.ts'
import { firebasePasswordAuth } from './firebaseAuth.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
const need = (name: string) => { const value = process.env[name]?.trim(); if (!value) throw Error('Missing cloud configuration: ' + name); return value }
export async function cloudRuntime(origin: string) {
    const parsed = new URL(origin)
    if (parsed.origin !== origin || !(parsed.protocol === 'https:' || parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname))) throw Error('Set a canonical SCRIM_ORIGIN.')
    if (process.env.SCRIM_ADMIN_DATABASE_URL?.trim()) throw Error('Admin database must not be configured on the public cloud instance.')
    const connection = need('SCRIM_STAFF_DATABASE_URL')
    const db = await openStore(connection)
    const staff = connectStaff(connection)
    try {
        await db.tx(async () => { await staff.staff.migrate(); await staff.staff.migrateExternalReviewers() })
        const firebase = firebasePasswordAuth(need('SCRIM_FIREBASE_WEB_API_KEY'))
        const orgProject = need('SCRIM_ORGANIZER_FIREBASE_PROJECT_ID')
        const orgKey = need('SCRIM_ORGANIZER_FIREBASE_WEB_API_KEY')
        if (orgKey === need('SCRIM_FIREBASE_WEB_API_KEY')) throw Error('Use separate Firebase projects.')
        const app = createApp(db, { origin, staff: staff.staff, staffPostgresRequired: true, splitAdmin: true, firebase, organizerFirebase: { project: orgProject, auth: firebasePasswordAuth(orgKey, fetch, orgProject) } })
        return { handle: app.listeners('request')[0] as Handler, close: () => Promise.all([db.close(), staff.close()]) }
    } catch (e) { await Promise.all([db.close(), staff.close()]); throw e }
}
