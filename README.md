# ScrimBoard

**An esports match-day management platform for BGMI community scrims.**

ScrimBoard brings squad registrations, organizer verification, match operations, result reviews and standings into a single responsive web application.

Matches are played in BGMI, while ScrimBoard manages the surrounding competitive workflow.

## Key Features

### Player / Captain
- Browse publicly listed scrims and verified organizer profiles.
- Register four required players and an optional fifth substitute.
- Check in and access released match room details when eligible.
- Submit match results with screenshot evidence.
- View published standings, tier movement and account-linked squad statistics.
- Manage player profile, in-game name and UID.

### Organizer
- Create and manage events, lobbies, matches and squad registrations.
- Host up to 25 squads per verified event, with a limited starter tier.
- Manage roster verification and check-ins.
- Control the one-way match lifecycle: Scheduled → Live → Ended.
- Review results, correct placement and finish points, and publish standings separately.
- Manage public organization profiles, event visibility and event statistics.
- Attach YouTube streams and replays.

### Platform Admin
- Access a dedicated Admin dashboard and searchable Organizer directory.
- Review Organizer verification requests and manage verification status.
- Monitor platform activity through centralized statistics.
- Use a separate Admin authentication system with no public Admin signup.

## Match-Day Workflow

1. Organizer creates an event and configures matches.
2. Captain registers a squad.
3. Organizer verifies the roster.
4. Captain checks in and accesses eligible room details.
5. Match is played in BGMI.
6. Captain submits placement, finishes and screenshot evidence.
7. Organizer reviews the submission and publishes approved standings.

Tier-specific standings support T1, T2, T3 and Open events. Historical results remain associated with their original match tier even after a squad moves to another tier.

## Technology Stack

| Layer | Technologies |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| UI | Motion, Radix UI, Lucide React, CSS |
| Backend | Node.js, TypeScript, HTTP APIs |
| Authentication | Separate Firebase Authentication projects for Players and Organizers |
| Organizer database | PostgreSQL (Neon) |
| Admin database | Separate local PostgreSQL |
| Event data | SQLite |
| Testing | Node.js test runner, TypeScript |

## Architecture

```text
Player / Captain     Organizer          Platform Admin
        |                |                    |
        +----------------+--------------------+
                         |
                React + TypeScript
                         |
                   Node.js API
          +--------------+--------------+
          |              |              |
        SQLite     Organizer DB     Local Admin DB
    Events, squads   PostgreSQL       PostgreSQL
    matches, scores     (Neon)
```

Firebase handles Player and Organizer identity verification. The backend enforces role permissions, event ownership, roster eligibility and score publication.

## Try the Local Demo

The interactive sample is available without Firebase credentials or PostgreSQL services. It uses fictional data and simulated roles stored in the browser.

### Prerequisites

- Git
- Node.js 24
- npm

```bash
git clone https://github.com/suyogvedak/ScrimBoard.git
cd ScrimBoard
npm ci
npm run build
npm run serve
```

Open the [Community Scrim Night demo](http://127.0.0.1:4317/preview#community-scrim-night).

The demo is a browser-only simulation, distinct from the authenticated workspace and its databases.

## Full Authenticated Workspace

For local development with real account authentication, configure your own test services in a private `.env` file:

| Environment variable | Purpose |
| --- | --- |
| `SCRIM_FIREBASE_WEB_API_KEY` | Player Firebase project |
| `SCRIM_ORGANIZER_FIREBASE_WEB_API_KEY` | Organizer Firebase project |
| `SCRIM_ORGANIZER_FIREBASE_PROJECT_ID` | Organizer Firebase project ID |
| `SCRIM_STAFF_DATABASE_URL` | Organizer PostgreSQL connection |
| `SCRIM_ADMIN_DATABASE_URL` | Separate local Admin PostgreSQL connection |

Enable the appropriate Firebase authentication methods and use dedicated test databases. Admin accounts must be provisioned privately; there is no public Admin registration. The Admin database connection must point to a local PostgreSQL server.

After configuration, run `npm run build` and `npm run serve`.

| Portal | Local URL |
| --- | --- |
| Events | http://127.0.0.1:4317/ |
| Player | http://127.0.0.1:4317/login/player |
| Organizer | http://127.0.0.1:4317/login/organizer |
| Admin | http://127.0.0.1:4317/login/admin |

Never commit environment files, database contents, account credentials or private match evidence.

## Project Structure

```text
ScrimBoard/
├── src/             # React application, pages and components
├── server/          # APIs, authentication and database logic
├── tests/           # Automated test suites
├── docs/            # Deployment and recovery notes
├── package.json
└── README.md
```

## Testing

```bash
npm run typecheck
npm run build
npm test
```

Baseline validation: **30 tests passed, 0 failed, 2 PostgreSQL-dependent tests skipped.** The local application was also checked using Player, Organizer and Admin accounts.

## Project Status

ScrimBoard is a functional local portfolio project with a responsive website. A public hosted demo is planned. It does not connect to an official BGMI game API, automatically retrieve in-game identities, or process live payments.

This is an independent project and is not affiliated with KRAFTON or BGMI.
