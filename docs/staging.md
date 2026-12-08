# Host a ScrimBoard sample event

This is a runbook for a short, sample-data pilot, not a production approval. Use the agreed private source repository and an approved HTTPS hosting account. Do not enter actual player details, private screenshots, fees, or reusable passwords. The current workspace's read-only event directory and standings are visible to anyone who can reach the service. Keep the existing private static preview separate.

## Deploy one instance with a persistent volume

- Use Node 24, the same major as local testing. Build with `npm ci && npm run build`, and start with `npm run serve`. Pin the tested patch during pilot setup and verify the runtime's version before provisioning data.
- Set `SCRIM_ORIGIN` to the exact public HTTPS origin, `SCRIM_BIND=0.0.0.0`, and `SCRIM_PORT` to the internal port expected by the host. For a host that supplies `PORT`, use `SCRIM_PORT="$PORT" npm run serve` as the start command. Terminate TLS at the host's proxy and never expose the internal HTTP listener directly.
- Attach one persistent disk. For a mount at `/var/data`, set `SCRIM_DB=/var/data/scrimboard.sqlite`. SQLite's WAL and journal files must be on that same volume. Do not scale this configuration to multiple independent instances. Build without the live disk, then provision test accounts and events from the running service with the admin CLI. Do not put account passwords in a repository, build command, or environment variable.
- Render's free web services do not preserve SQLite or uploaded files across restarts or redeployments. Use a paid instance with a disk only after confirming access and cost, or an approved alternative with an equivalent mount. [Render free service limits](https://render.com/docs/free#local-files-lost-on-redeploy) · [Render persistent disks](https://render.com/docs/disks) · [Railway volumes](https://docs.railway.com/volumes/reference)

## Acceptance and recovery

1. Run the README walkthrough with separate organizer and captain sessions, plus an unrelated organizer. Register and verify a synthetic roster, submit a dummy PNG, approve and publish the score, and withdraw the squad. Confirm the place reopens without erasing the score.
2. Restart and then redeploy the same branch without changing the mount or database path. Verify the score and freed slot are still visible. Sign in as the owning organizer and open the same private proof; the unrelated organizer must still receive a 404. Do not call the pilot ready until both checks pass on the host.
3. With `SCRIM_DB` still set on the running service, use `npm run backup -- /path/to/private-backups/scrimboard-YYYY-MM-DD.sqlite`. The parent directory must already exist and be private. The command reads a consistent SQLite snapshot, checks it, and refuses to overwrite a file. The copy contains account records, sessions, proof images, and any room details still in the database. Store it in an approved private backup location that is separate from the live volume, never in Git or an ordinary shared folder.
4. Verify recovery using a separate private test instance and a copy of the backup as its database. Never overwrite the running pilot database for a drill. Repeat the score and proof checks. Remove the test copy and temporary accounts when finished.

## Verify a replay on Watch

Use an embeddable video the user or organizer is comfortable sharing; use a replay before arranging a live test. Set it on a sample match from the organizer workspace, then open that match in Watch in signed-out desktop and mobile browsers. Check both in-page playback and the fallback link. The embed loads only after the viewer asks and is configured to forward the site's origin, not the event path, to YouTube. An unlisted link can be reshared. Livestream embedding is a separate YouTube channel eligibility setting. Do not change channel settings or upload a video on the organizer's behalf. [YouTube embed requirements](https://developers.google.com/youtube/terms/required-minimum-functionality#api-client-identity-and-credentials) · [YouTube channel eligibility](https://support.google.com/youtube/answer/9890437)

## Enable test-account email

1. Use an approved [Resend sender](https://resend.com/docs/api-reference/emails/send-email) on a verified domain or subdomain. Leave [click and open tracking](https://resend.com/blog/introducing-custom-tracking-domain) off so verification links go directly to ScrimBoard rather than through a tracking redirect.
2. On the host, set the secret `SCRIM_MAIL_API_KEY` and `SCRIM_MAIL_FROM` (for example, `ScrimBoard <accounts@your-verified-domain.example>`). Set `SCRIM_ORIGIN` to the final HTTPS URL. The server rejects partially configured mail settings and will not send real mail for a non-HTTPS origin.
3. With an approved test inbox, verify receipt and confirm the link opens the correct site. Complete captain signup, sign in, request a reset, and check that the previous browser session loses access. Do not test using real player or partner addresses without permission.
4. Rate limits are enforced per recipient and source connection. In a reverse-proxy deployment the server may see one shared proxy IP; validate limits and abuse protection at the edge before a busy event rather than trusting arbitrary forwarded headers.
