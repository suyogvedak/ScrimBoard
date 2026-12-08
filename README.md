# ScrimBoard

A match-day dashboard for BGMI scrims. This is the **full project**: the React + TypeScript frontend is in `src/`, and the Node + SQLite backend is in `server/`. No second download is needed.

## Start here on Windows

Install Node.js 24. Open a terminal in the extracted folder that contains `package.json`, then run:

```powershell
npm ci
npm run build
npm run serve
```

Open [ScrimBoard home](http://127.0.0.1:4317/). The navbar leads to Events, Standings and Watch. The signed-in navbar adds Match Day for captains and Control Room and Review Queue for organizers. Start in Events and select an event. It starts with an empty database; see [Authenticated development build](#authenticated-development-build-node-24) for the commands to create test accounts and an event. To try the click-through sample instead, open [the local preview](http://127.0.0.1:4317/preview). The preview uses fictional browser-only data and simulated roles; it does not share records with the signed-in workspace. Do not use actual player information.

## Walkthrough
1. See seeded standings and tier history; change tier or match to filter past results.
2. In Squads, use Nova Pulse to submit Match 02, placement 1, finishes 5. Or choose New squad to try registration, then verify the sample roster in Control room and check in.
3. In Control room, approve the result and publish. Only then will it appear in Standings.
4. Move Nova Pulse T3 → T2 with a reason. Its past T3 scores stay in T3, and the change appears under Tier movement.
5. Attach an embeddable YouTube URL to a match. Watch loads the provider's player on demand and offers a YouTube fallback. ScrimBoard never ingests the stream or requests a stream key. For actual scrims, the organizer should set a delay independently if they need to reduce stream sniping.

Scoring is illustrative, not an official rule configuration. Open lobbies support the campus use case independently of T1/T2/T3. The demo uses one mutable current tier per squad, matches with fixed historical tiers, an approval queue and a separate publication snapshot.

## Before using with real players
Implement verified sign-in and account recovery with a managed identity provider; enforce event and squad membership and invite-only organizer roles on every server route. Move rosters, immutable match/lobby assignments, score reviews, and tier history to a database. Use private object storage with checked access for screenshots, explicit audit events, and short-lived access to room details. A stream URL belongs to an event/match, not a player account. Never accept a stream key. Re-check privacy and abuse controls before a real event.

## Multi-event preview

The homepage is an event directory with Community Scrims and Campus Esports Club. Each event has its own browser storage key for matches, standings, submissions, streams, and movement history. Event links are navigable by hash; the original community event retains its original storage key. The new captain's saved squad profile is reusable, but each event takes a separate registration and verification. Organizer controls separate roster review from score approval. Preview isolation is for sample data only, not server-side authorization between organizers.

## Registration, fees and slots

Accepted squads that have satisfied any entry fee appear unranked before scoring. The Campus Cup sample asks new registrations for a ₹150 entry fee; its seeded teams represent slots already granted. Fee settings and their allowed methods are per event, and captured registration fee settings are not retroactive. Online success/failure and organizer-recorded desk payments are **local simulations only**. ScrimBoard does not collect any bank or card data. Withdrawals and staff releases open a slot, keep match history, and do not process refunds. Staff roster edits that change player identities reset verification and check-in. In this preview updates appear immediately in the current browser and other tabs on the same origin, not across devices.

Production before any collection: authenticate organizer and captain roles, restrict actions to their events and teams, use DB transactions for seats and registration state, create orders using the stored INR amount on the server, and confirm only captured payments after signature, order, amount and currency checks. Apply provider events idempotently, keep an audit trail, and set up the organizer's approved merchant, receipts and refund workflow. No provider account or live credentials are connected in this preview.

## Authenticated development build (Node 24)

The hosted Site remains a private static preview. The actual SQLite and Node implementation runs separately. From the source folder, run `npm ci`, `npm test`, and `npm run build`. Use `npm run serve`, then open `http://127.0.0.1:4317/workspace`. The SQLite file is under .scrim-data by default. It starts empty and never imports demo-browser records.

Provision an organizer and a captain using the command below once per account. The command expects the password on stdin, not in the command arguments. Choose unique passwords (14+ characters), do not use these addresses for real email, and don't paste passwords into chat. Example for PowerShell 7+:

```powershell
Read-Host "Organizer password" -MaskInput | npm run --silent admin -- account organizer staff@example.test
Read-Host "Captain password" -MaskInput | npm run --silent admin -- account captain captain@example.test
npm run --silent admin -- event campus "Campus Cup" "Campus Esports Club" ORGANIZER_ID open 12
npm run serve
```

Replace ORGANIZER_ID with the ID printed by the first command. Sign in as the organizer to add a match. Use a separate browser profile to sign in as the captain, register the squad, and submit a screenshot after staff verify and the captain checks in. The organizer approves and publishes. Other browser sessions poll the shared server every five seconds.

Current boundaries: organizer accounts are provisioned by an operator; verified captain signup and recovery need an HTTPS deployment with a configured email sender; one owning organizer account per event; no production deployment, merchant integration, live payment, or refund processing. Event scope, role checks, seat updates and audit records are enforced on the server. Before production, configure HTTPS, add managed identity or verified onboarding/recovery, put the database on backed-up persistent storage, and verify hosting and abuse controls. Do not use real names or IDs in an unsecured local-network deployment.

### Separate portals and live event setup

- [Player / Captain](http://127.0.0.1:4317/login/player): register a squad as primary captain, or accept an invitation to act as the alternate on one existing squad. The alternate can check in, view released room details, and submit results for that same squad. The alternate cannot withdraw it or appoint another alternate.
- [Organizer](http://127.0.0.1:4317/login/organizer): create free events, edit event title, organizer display name and slot capacity, manage rosters, and check in eligible squads. Other organizers cannot access your private event workspace.
- [Platform admin](http://127.0.0.1:4317/login/admin): create events and assign them to provisioned organizers. Admin credentials are provisioned by the operator, not through public signup. The admin portal does not expose private proof or roster information.

For a local admin, run this in PowerShell 7 from the project folder while the server is stopped:

```powershell
Read-Host "Admin password" -MaskInput | npm run --silent admin -- account admin admin@example.test
```

Reopen the server and use the appropriate portal. The hosted preview URL is separate and won't acquire the behavior of this local ZIP.

### Check-in QR and delivery contact

A captain with a verified roster can generate a QR for their current event under **QR delivery contact**. Only the event's organizer can redeem it, once, within 30 minutes. An organizer opens the link using a scanner or camera and confirms check-in. A captain may still check in through the existing match-day controls. The QR is not a payment or a BGMI room password.

Save a verified account email or a phone number with its country code. An approved mail sender can deliver the check-in QR as an attachment to the verified account email. On a compatible phone, **Open SMS draft with check-in link** opens the device's composer; the user decides whether to send it. Automatic SMS, phone verification, and the real UPI payment QR are not connected. Live UPI should be implemented and enabled only for the specific event structure after confirming applicable rules, merchant approval, server-side payment verification, and refund handling. Never upload a personal UPI QR as a substitute.

### Email verification and recovery

With email configured, captains request a verification link before setting a password. Verified captains can also request a password reset. Links expire after 15 minutes, work once, and a successful reset ends all existing sessions for that account. CLI-provisioned accounts, including organizers, are not eligible for public signup or recovery. Email verification establishes access to a mailbox, not ownership of a BGMI account.

Email is off in the local ZIP by default; keep using CLI-created test accounts. The automated test exercises signup and recovery with a fake sender and sends no external mail. See the [staging email setup](docs/staging.md#enable-test-account-email) to configure real delivery on an approved HTTPS service.

### BGMI room release

Create the room in BGMI, then use **Release BGMI room details** to add its ID and password to the intended match. Verified, checked-in captains in the matching lobby can reveal it under **BGMI room access** for up to one hour. The public event page and Review Queue do not expose the password. Withdrawing, removing a team, or changing its roster eligibility stops new reads. Hiding a release blocks new reads too, but does not recall a password someone already saw. To exclude a departed team from a live room, change its password in BGMI and replace the release here. ScrimBoard does not assign numbered in-game slots or make changes in BGMI.

### Review a free event end to end

Use an empty test database, a free event, synthetic player UIDs, and a sample PNG under 350 KB. Keep organizer and captain signed in using separate browser profiles so both are using the same server but have different session cookies.

1. As organizer, select the event and add a match. As captain, register a four-player squad for that event. The slot count should update in the organizer's browser after a poll (about five seconds), without a reload. Check-in must stay unavailable before roster verification.
2. Verify the roster as organizer. The squad should appear under **Awaiting results**, and the captain should be able to check in and upload a screenshot with placement and finishes.
3. Release fictional room details and check that only eligible captains in that match’s lobby can reveal them. Open the screenshot from **Review Queue**, then approve. An unrelated organizer must not see that queue, and opening the same screenshot URL in their signed-in profile should return 404. The score should show in standings only after **Publish approved standings**.
4. Withdraw as captain. The room access disappears, the organizer should see a free slot, and the published score should remain. A second captain can register for the freed slot, complete roster verification and check-in, and receive the next match’s room details. The automated HTTP test also checks that only one of two simultaneous registrations gets the final slot.
5. Restart the server with the same database file and select the event again. The published standings should still be there.

For the hosted sample-data pilot, see the [staging deployment and recovery checklist](docs/staging.md).
