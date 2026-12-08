import { backup, DatabaseSync } from 'node:sqlite'
import { chmodSync, linkSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const [target, ...extra] = process.argv.slice(2)
if (!target || extra.length) throw Error('Usage: npm run backup -- <new-backup-file>')
process.umask(0o077)
const source = resolve(process.env.SCRIM_DB ?? '.scrim-data/scrimboard.sqlite')
const destination = resolve(target)
const tempDir = mkdtempSync(join(dirname(destination), '.scrim-backup-'))
const tempFile = join(tempDir, 'copy.sqlite')
try {
 const live = new DatabaseSync(source, { readOnly: true })
 try { await backup(live, tempFile) } finally { live.close() }
 const copy = new DatabaseSync(tempFile, { readOnly: true })
 try {
  const rows = copy.prepare('PRAGMA quick_check').all()
  if (rows.length !== 1 || rows[0].quick_check !== 'ok') throw Error('Backup validation failed.')
 } finally { copy.close() }
 chmodSync(tempFile, 0o600)
 // A hard link publishes the completed copy without ever overwriting an existing destination.
 linkSync(tempFile, destination)
 console.log('SQLite backup created and checked.')
} finally {
 rmSync(tempDir, { recursive: true, force: true })
}
