# ScrimBoard Vercel portfolio deployment

This is a separate hosted version for fictional-data evaluation, not an upgrade of a running local database. The usual local commands and local Admin workflow stay supported. Don't deploy the real Windows database files, actual player details, evidence, or credentials.

## Architecture

- Vercel: responsive React frontend, Node.js API function.
- Firebase: distinct test Player and Organizer authentication projects.
- Dedicated Neon PostgreSQL database: `scrimboard` staff schema and `scrimboard_event` event/session/profile/proof schema.
- Admin: deliberately absent from the hosted API and navigation. Keep the private local PostgreSQL Admin account and its original local website.

The cloud backend writes directly to PostgreSQL, not to a SQLite file. Events start empty; no local data is copied. The first backend invocation initializes the two schemas without deleting existing data. Use a new, isolated Neon database with an account authorized to initialize its schemas. For portfolio traffic, mutations are serialized within database transactions; this is not a load-tested production deployment.

## Check locally before publishing

On a new branch or separate clone:

```powershell
npm ci
npm run typecheck
npm run build:cloud
npm test
```

The cloud integration test runs against isolated in-memory PostgreSQL-compatible PGlite databases, with fictional Firebase identities. It makes no network calls to real Firebase or Neon. Existing optional PostgreSQL tests can be enabled together using the same installed dev dependency:

```powershell
$env:SCRIM_TEST_PGLITE_MODULE = "@electric-sql/pglite"
npm test
Remove-Item Env:SCRIM_TEST_PGLITE_MODULE
```

The usual `npm run build` and `npm run serve` are still the local version; don't use `npm run serve` to test the hosted database adapter.

## Configure a Vercel Preview deployment

1. Push the verified changes to a dedicated cloud branch, not the working local branch. Use Preview deployment settings and review visibility before publishing.
2. Create an isolated Neon database and two separate test Firebase projects (email/password enabled). Do not reuse real player data or staff passwords.
3. Import the branch into Vercel (Vite preset, Node 24, build command `npm run build:cloud`, output `dist`). The checked-in configuration defines an API function and SPA routes.
4. In Vercel's server-side Environment Variables, set:

| Key | Value |
| --- | --- |
| SCRIM_STAFF_DATABASE_URL | Dedicated Neon PostgreSQL URL (TLS; use Neon pooled endpoint) |
| SCRIM_FIREBASE_WEB_API_KEY | Test Player Firebase Web API key |
| SCRIM_ORGANIZER_FIREBASE_WEB_API_KEY | Test Organizer Firebase Web API key |
| SCRIM_ORGANIZER_FIREBASE_PROJECT_ID | Test Organizer Firebase project ID |
| SCRIM_ORIGIN | Exact HTTPS deployment origin, with no trailing slash; if omitted the function uses Vercel's supplied deployment URL |

Do **not** configure `SCRIM_ADMIN_DATABASE_URL`, `SCRIM_DB`, or local filesystem settings on Vercel. Never commit environment values or use VITE_ variables for secrets.

5. Test the Preview URL: guest event directory, own Organizer sign-in, own Player sign-in, event creation, organizer isolation, roster check-in, match lifecycle, evidence, review and publication, refresh/new browser persistence. Open `/api/admin/dashboard` and verify 404. Test direct/reload links and mobile widths. Verify that real Firebase signup/email verification reaches the correct test project. Use only fictional identities, room details and proof images.
6. For Organizer manual verification, use the private local Admin GUI with the isolated hosted Organizer database configured in a separate local setup. The local Admin account remains in its local database. The local dashboard's event counts do not represent the hosted event store. Do not expose the local server on the internet.

No live payments, no automatic SMS or email delivery, no BGMI API. Review the deployment and database quotas before sharing the URL. The hosted project is independent and not affiliated with BGMI or KRAFTON.
