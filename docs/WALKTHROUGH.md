# CodeSync: a complete walkthrough

This document explains the whole project: what each part does, how it works underneath, why it
was built this way instead of another way, and how to run, test and deploy it. Read it top to
bottom once, then use it as a reference.

- **Live demo:** <https://codesync-weld.vercel.app>
- **Code:** <https://github.com/Ajmaldeenv4/codesync>
- **Short version:** [README.md](../README.md). **Deploying:** [DEPLOY.md](DEPLOY.md).

## Contents

1. [What CodeSync is](#1-what-codesync-is)
2. [The big picture](#2-the-big-picture)
3. [A tour of the repository](#3-a-tour-of-the-repository)
4. [Why these technologies](#4-why-these-technologies)
5. [How each part works](#5-how-each-part-works)
6. [Running it on your computer](#6-running-it-on-your-computer)
7. [Testing](#7-testing)
8. [Measurements](#8-measurements)
9. [Deployment](#9-deployment)
10. [Security, in one place](#10-security-in-one-place)
11. [Known limitations and what would come next](#11-known-limitations-and-what-would-come-next)
12. [Explaining it in an interview](#12-explaining-it-in-an-interview)
13. [Glossary](#13-glossary)

---

## 1. What CodeSync is

A real-time collaborative code editor, like Google Docs for code.

1. You sign in with GitHub and create a **room**: a name plus a language (JavaScript or Python).
2. You share the room's link. Anyone signed in who opens it joins.
3. Everyone edits the same file at once. Edits never conflict, and each person's cursor and
   selection appear in their own colour with their name.
4. A chat panel sits beside the editor.
5. **Run** executes the code in a locked-down, throwaway container and shows the output.
6. Everything is saved. Leave and come back later and the room is as you left it, with a history
   of earlier versions the owner can restore.

On the free live deployment, Run is switched off: no free host offers Docker, which the sandbox
needs. It works locally and is tested in CI.

---

## 2. The big picture

There are three programs and one database.

```mermaid
flowchart LR
  A["Browser A<br/>Monaco + Yjs"] & B["Browser B<br/>Monaco + Yjs"]
  W["Web app (Next.js)<br/>pages, sign-in, REST API"]
  C["Collab server (Node)<br/>WebSockets, one Y.Doc per room"]
  R["Runner (Node)<br/>drives Docker"]
  S["Sandbox container<br/>one per run, then deleted"]
  P[("PostgreSQL")]
  A & B -- "HTTPS" --> W
  A & B -- "WebSocket + room token<br/>edits, cursors, chat" --> C
  W -- "signed: run code" --> R
  W -- "signed: restore, remove member" --> C
  R --> S
  W --> P
  C -- "edits, snapshots, chat" --> P
```

| Program           | What it does                                                                   | Where it runs live |
| ----------------- | ------------------------------------------------------------------------------ | ------------------ |
| **Web app**       | Pages, GitHub sign-in, the REST API, minting room tokens, checking permissions | Vercel (Singapore) |
| **Collab server** | Holds each open room's document in memory and relays edits between browsers    | Render (Singapore) |
| **Runner**        | Receives code, runs it in a fresh Docker container, returns the output         | Local and CI only  |
| **PostgreSQL**    | Users, rooms, members, saved documents, history, chat                          | Neon (Singapore)   |

### Why three programs and not one?

Each does a different kind of work:

- The **web app** answers short HTTP requests. That suits serverless hosting like Vercel, where
  each request may run on a different short-lived machine.
- The **collab server** holds long-lived WebSocket connections and keeps each room's document in
  memory. Serverless functions can do neither, so it needs an always-on process.
- The **runner** controls Docker, which is the same as having root on its machine. It must be
  isolated from everything else, so it is its own process and, in production, needs its own
  machine.

### Life of one keystroke

1. You type `x` in Monaco, the editor.
2. The **y-monaco** binding turns that into a change to a shared **Y.Text** (a Yjs CRDT text).
3. Yjs encodes the change as a small binary **update**, typically a few dozen bytes.
4. The **y-websocket** client sends it over the room's WebSocket.
5. The collab server checks you're allowed to send it (size and rate limits), applies it to its
   copy of the room's document, and sends it to everyone else in the room.
6. Each other browser applies it. Yjs guarantees everyone ends up with identical text, whatever
   order edits arrive in.
7. Within half a second the server writes the update to Postgres.

Measured on one laptop over loopback, step 1 to step 6 takes under 1 ms (p95 1.0 ms). Through the live server over the internet it takes about 44 ms.

---

## 3. A tour of the repository

It's a **pnpm monorepo**: several packages in one Git repository, sharing one lockfile and one set
of tools.

```text
apps/
  web/        Next.js app: pages, sign-in, REST API, the editor UI
  collab/     Collaboration server: ws + y-protocols, persistence, limits
  runner/     Sandbox service: dockerode, container spec, isolation self-test
packages/
  db/         Prisma schema, migrations, and the database client
  shared/     Code used by more than one app: room tokens, request signing, limits, doc shape
e2e/          Playwright browser tests, and the script that records docs/demo.gif
load/         Measurement scripts; they write load/results.md
docs/         DEPLOY.md, this walkthrough, demo.gif
.github/      CI workflow, Dependabot
render.yaml   Render Blueprint for the collab server
docker-compose.yml   Local Postgres (and optionally the services)
```

### The files that matter most

| File                                                                          | Read it to understand                                    |
| ----------------------------------------------------------------------------- | -------------------------------------------------------- |
| [apps/web/auth.ts](../apps/web/auth.ts)                                       | Sign-in setup                                            |
| [apps/web/proxy.ts](../apps/web/proxy.ts)                                     | Which URLs need a signed-in user                         |
| [apps/web/lib/rooms.ts](../apps/web/lib/rooms.ts)                             | Creating, joining and removing people from rooms         |
| [apps/web/lib/collab-session.ts](../apps/web/lib/collab-session.ts)           | The browser's connection to the collab server            |
| [apps/web/components/code-editor.tsx](../apps/web/components/code-editor.tsx) | How Monaco is tied to the shared document                |
| [apps/collab/src/server.ts](../apps/collab/src/server.ts)                     | Who may connect; the internal API                        |
| [apps/collab/src/room.ts](../apps/collab/src/room.ts)                         | One room: syncing, presence, chat, limits                |
| [apps/collab/src/persistence.ts](../apps/collab/src/persistence.ts)           | When and how a room is saved                             |
| [apps/collab/src/prisma-store.ts](../apps/collab/src/prisma-store.ts)         | The SQL side of saving                                   |
| [apps/collab/src/limits.ts](../apps/collab/src/limits.ts)                     | Every limit on users, rooms and connections              |
| [apps/runner/src/spec.ts](../apps/runner/src/spec.ts)                         | The exact container a program runs in                    |
| [apps/runner/src/sandbox.ts](../apps/runner/src/sandbox.ts)                   | Running one program, timeouts, cleanup                   |
| [apps/runner/src/isolation.ts](../apps/runner/src/isolation.ts)               | The startup check that the sandbox really is locked down |
| [packages/shared/src/token.ts](../packages/shared/src/token.ts)               | Room tokens                                              |
| [packages/shared/src/hmac.ts](../packages/shared/src/hmac.ts)                 | Signed service-to-service requests                       |
| [packages/db/prisma/schema.prisma](../packages/db/prisma/schema.prisma)       | Every database table                                     |

### The database tables

| Table                                                  | Holds                                                            |
| ------------------------------------------------------ | ---------------------------------------------------------------- |
| `users`, `accounts`, `sessions`, `verification_tokens` | Auth.js's standard tables. `accounts` links a user to GitHub.    |
| `rooms`                                                | id (10 random characters), name, language, owner                 |
| `room_members`                                         | Who has joined which room, and when they last visited            |
| `room_bans`                                            | People the owner removed; they can't rejoin through the link     |
| `doc_updates`                                          | Recent edits to a room, in order, not yet folded into a snapshot |
| `snapshots`                                            | The full document at points in time: the room's history          |
| `chat_messages`                                        | A queryable copy of each room's chat                             |

---

## 4. Why these technologies

Every choice below had real alternatives. This section says what was picked and why.

### Real-time editing: Yjs, a CRDT

Two people typing in the same place at once is the core problem. There are two families of
solutions:

- **Operational transformation (OT)**, used by Google Docs. A central server receives every edit
  and rewrites ("transforms") each one against the edits made at the same time. Correct OT is
  notoriously hard to implement, and the server must process every edit in order.
- **CRDTs (conflict-free replicated data types).** Each character gets a unique, permanent id and
  a position relative to its neighbours. Edits can be applied in any order, any number of times,
  and every copy still ends up identical. No central rewriting is needed.

**Picked: Yjs, a CRDT.** It's the most widely used CRDT for text editing, it's fast and compact,
and it comes with a Monaco binding (y-monaco), a standard WebSocket protocol, and a presence
("awareness") protocol for cursors. Because merging is automatic, offline edits simply merge when
you reconnect.

- _Automerge_, the other major CRDT, is excellent for JSON-like data but heavier for
  character-by-character text, and has no maintained Monaco binding.
- _Hosted services_ (Liveblocks, PartyKit) would do the hard parts for us, which defeats the point
  of a project meant to show how it works.

### The collaboration server: written from scratch on `ws` and `y-protocols`

The y-websocket package ships a ready-made server, and Hocuspocus is a full-featured one. **Picked:
our own**, about 1,500 lines with persistence and limits, because the project needed things a
stock server doesn't do:

- checking a signed room token before accepting a connection;
- saving to Postgres with batching, compaction and safe behaviour when two servers overlap during a
  deploy;
- correcting chat authors, limiting what each user can send, and removing members.

It still speaks the standard y-websocket wire protocol, so the browser uses the stock client.

### The editor: Monaco

Monaco is VS Code's editor component: syntax highlighting, IntelliSense for JavaScript, familiar
shortcuts. _CodeMirror 6_ is lighter, also has a Yjs binding, and would be a fine choice. Monaco
won because it feels like VS Code to the people using it, which suits a coding tool. The cost is
size: several MB, loaded only on the room page.

### The web app: Next.js (App Router) and React

One framework provides the pages, server-side data loading and the REST API, all in TypeScript,
and it deploys to Vercel without configuration. The alternative, a React single-page app plus a
separate Express API, means two things to build and host instead of one.

### Sign-in: Auth.js (NextAuth v5) with GitHub

The users are programmers, who all have GitHub accounts, so there are no passwords to store or
reset. Auth.js handles the OAuth flow and stores users in Postgres through its Prisma adapter.

- Sessions are **JWTs in an HTTP-only cookie** rather than rows in a sessions table, so checking
  who you are needs no database query.
- GitHub's access tokens are thrown away after sign-in. The app never calls GitHub on your behalf,
  so there's no reason to keep them.
- Auth.js v5 is still labelled beta. That's a known trade-off; v4 supports the current Next.js App
  Router less well.

### Database: PostgreSQL with Prisma

The data is relational (users have rooms, rooms have members and snapshots), and Postgres also
offers advisory locks, which the save path relies on (5.4). Documents are stored as binary
(`bytea`) Yjs updates.

- _Redis_ is faster but isn't a durable primary store.
- _MongoDB_ would work, but nothing here benefits from a document database, and relations would
  have to be enforced in code.
- _Prisma_ gives typed queries and managed migrations. Raw SQL is used where Prisma can't express
  something: the advisory lock and the history size query.

### The sandbox: Docker containers driven by `dockerode`

Running strangers' code is the riskiest feature. Options considered:

| Option                                  | Verdict                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Run it in the browser (WebAssembly)     | Safe, but Python in the browser is heavy and behaves unlike real Python     |
| A hosted service (Judge0, Piston)       | Hides the interesting part, and free tiers are limited                      |
| Firecracker micro-VMs, gVisor           | Stronger isolation, but much more setup and not available on cheap hosts    |
| **Docker with every limit switched on** | **Picked.** Well understood, runs anywhere Docker does, each limit testable |

Every run gets a new container with no network, 128 MB of memory, half a CPU, 64 processes, a
read-only disk, no Linux capabilities and an unprivileged user, and it's killed after 5 seconds.
Section 5.7 covers each limit.

### Service-to-service security: JWTs and HMAC signatures

- **Browser → collab server:** a **room token**, a JWT signed with a secret the web app and the
  collab server share. It names one user and one room and expires after 5 minutes. The web app
  mints it only for room members, so the collab server never has to query the database to decide
  who may connect.
- **Web app → runner, and → the collab server's internal API:** an **HMAC signature** of the
  request body plus a timestamp. Only the web app knows the key, and a captured request stops
  working after 60 seconds.

Mutual TLS or an API gateway would be the "enterprise" answer. For three services owned by one
person, one shared secret per link is simpler and just as sound.

### Validation: zod

Every input from outside (request bodies, chat messages, presence data) is checked against a zod
schema before use. One library serves the browser, the web server and the collab server.

### Tooling

| Tool                    | Why                                                                |
| ----------------------- | ------------------------------------------------------------------ |
| **pnpm workspaces**     | Fast installs, strict dependencies, one lockfile for every package |
| **TypeScript** (strict) | Every package, tests included; `noUncheckedIndexedAccess` is on    |
| **Vitest**              | Fast unit and integration tests; runs ESM and TypeScript directly  |
| **Playwright**          | Real browsers, several users at once; also records the demo GIF    |
| **ESLint, Prettier**    | Enforced in CI                                                     |
| **tsx**                 | Runs the Node services' TypeScript directly, with no build step    |

### Hosting: Vercel, Render and Neon, all free

The goal was to pay nothing.

| Piece         | Host       | Why                                                                                                       |
| ------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| Web app       | **Vercel** | Made by the Next.js team; free; deploys on every push                                                     |
| Collab server | **Render** | The free plan runs a Docker container with WebSockets and needs no card. It sleeps after 15 idle minutes. |
| Database      | **Neon**   | Free serverless Postgres that pauses at its limits instead of charging                                    |
| Runner        | (none)     | Needs a machine that can run Docker; no free host offers one without a card                               |

_Fly.io_ was the first plan; its configuration is still in the `fly.toml` files. It was dropped
because it needs a card and bills from the first cent if a month exceeds its free allowance.

All three hosts are in **Singapore**, so requests between them don't cross an ocean.

---

## 5. How each part works

### 5.1 Signing in

1. **Sign in with GitHub** posts a form to a Next.js _server action_
   ([app/actions.ts](../apps/web/app/actions.ts)), which calls Auth.js's `signIn("github")`.
2. Auth.js sends you to GitHub, GitHub sends you back to `/api/auth/callback/github`, and Auth.js
   creates or finds your user in Postgres and sets a signed session cookie.
3. Where you return to afterwards is checked by `safeCallbackPath`: only paths on this site, so a
   link can't send you to another website after signing in.

**Checking who you are.** [proxy.ts](../apps/web/proxy.ts) (what Next.js 16 calls middleware) turns
signed-out visitors away from `/room/*` and `/api/rooms/*` early. It's only a first filter: every
page and API route also calls `getCurrentUser()` itself ([lib/session.ts](../apps/web/lib/session.ts)),
so a gap in the proxy can't open anything up.

**Test users.** Browser tests can't sign in to real GitHub. With `AUTH_TEST_MODE=1` _and_ a
non-production build, a "Sign in as test user" form appears that signs in by name. Production
builds ignore the setting entirely, and a unit test checks that.

### 5.2 Rooms and membership

- **Creating** ([lib/rooms.ts](../apps/web/lib/rooms.ts)): the room gets a random 10-character id
  (`nanoid`, about 60 bits, so ids can't be guessed), and the owner becomes its first member. One
  person may own 50 rooms and create 20 an hour. The check runs in a transaction holding a per-user
  lock, so sending many requests at once can't slip past it.
- **Joining:** opening `/room/<id>` while signed in makes you a member. Having the link is the
  invitation.
- **Removing:** the owner can remove a member from the member list. That deletes the membership,
  records a ban so the link no longer works for them, and asks the collab server to disconnect them
  at once.

Every room API (token, history, run, restore) checks membership first; restore and removal also
check ownership.

### 5.3 Real-time editing

#### What the browser does

[lib/collab-session.ts](../apps/web/lib/collab-session.ts) owns the room's connection:

1. It fetches a **room token** from `/api/rooms/<id>/token`. The web app checks you're a member,
   then signs a JWT naming you and the room, valid for 5 minutes.
2. It opens a WebSocket to the collab server with `?token=...` and starts y-websocket's sync.
3. It fetches a fresh token every 4 minutes and before every reconnect, so a reconnect never
   carries an expired one.
4. It reports the state shown in the header: connected, connecting, reconnecting, offline, "not
   saving: the file is too large", or "removed from this room".

[components/code-editor.tsx](../apps/web/components/code-editor.tsx) ties Monaco to the shared text
with `new MonacoBinding(yText, model, editors, awareness)`. Two details matter:

- The editor uses `\n` line endings everywhere. Windows defaults to `\r\n`, and mixing the two in
  one shared document causes phantom edits.
- Monaco is bundled with the app rather than loaded from a CDN. y-monaco must use the _same_ copy
  of Monaco, so `next.config.ts` points y-monaco's import at it.

**Cursors and names** come from Yjs _awareness_: each browser publishes `{name, colour, cursor}`.
[lib/presence.ts](../apps/web/lib/presence.ts) turns that into CSS, so each remote cursor shows its
owner's colour with their name above it. Names are escaped before going into CSS, so a name can't
inject styles.

#### The wire protocol

Messages are binary. The first number says what kind of message it is:

| Type | Name      | Meaning                                                                                                        |
| ---- | --------- | -------------------------------------------------------------------------------------------------------------- |
| 0    | sync      | _Step 1:_ "here's what I have" (a state vector). _Step 2:_ "here's what you're missing". _Update:_ a new edit. |
| 1    | awareness | Presence: names, colours, cursors                                                                              |
| 4    | notice    | Ours: "I'm about to disconnect you, and here's why" (see 5.8)                                                  |

On connecting, client and server each send step 1 and answer the other's with step 2. After that
both have exactly the same document, however long either side was offline.

#### What the server does

[server.ts](../apps/collab/src/server.ts) handles the WebSocket _upgrade_ request:

1. Was it opened by one of our pages (`COLLAB_ALLOWED_ORIGINS`)? If not, 403. This stops another
   website from using a visitor's token.
2. Is the room id well formed, and is there a token? Is the token validly signed, unexpired, and
   for _this_ room? If not, 401 or 403.
3. Is this user within their connection limits? If not, 429.
4. Load the room (from memory, or from Postgres if nobody is in it), then accept the connection.

[room.ts](../apps/collab/src/room.ts) holds each room: one `Y.Doc`, its awareness, and its
connections. Every message is checked against the limits, applied to the document, and broadcast
to the other connections.

The **RoomManager** keeps one `Room` per id. Two people opening an empty room at the same moment
must not load it twice, and a room must not be unloaded while someone is still connecting. So each
connection _reserves_ the room before loading starts and releases it once attached. A room is saved
and unloaded only when it has no connections and no reservations.

A ping every 30 seconds drops connections that stopped answering, such as a closed laptop.

### 5.4 Saving rooms (persistence)

The goal: never lose an edit, without writing to the database on every keystroke.

1. **Batching.** Updates are collected for 500 ms, merged, and written as one `doc_updates` row.
   Continuous typing still reaches the database every half second.
2. **Compaction.** After 200 rows, 2 MB written, or when the last person leaves, the server folds
   the latest snapshot, every stored row and its in-memory document into one new **snapshot**,
   then deletes the rows, all in one transaction.
3. **Loading** an empty room reads the newest snapshot plus any newer rows.
4. **Shutdown.** On `SIGTERM`, which every deploy sends, the server saves every open room before
   exiting. In Docker the server runs as process 1, so the signal reaches it directly.
5. **Failures.** A failed write goes back in the queue and is retried. If the server is killed
   without warning, up to 500 ms of edits may be missing on the server. The browsers still have
   them and send them again when they reconnect, because that's what sync step 2 does.

**Two servers at once.** Render starts the new version before stopping the old one, so for a moment
two servers may hold the same room. Early on this lost every edit made through one of them: each
server numbered its rows itself, the numbers collided, and duplicates were silently dropped. Now:

- Postgres assigns each row's number while holding a **per-room advisory lock**
  (`pg_advisory_xact_lock`), so the two servers take turns.
- Compaction merges what's _stored_ as well as what the server holds, so it never discards edits
  that came through the other server.

A test runs two servers against the same room and checks nothing is lost.

**History.** The snapshots are the history. Each room keeps at most 50 versions and 4 MB. When it
has too many, the version whose neighbours are closest in time is removed first, so someone making
dozens of versions in a minute mostly pushes out their own rather than the room's older history.
The newest version is always kept.

### 5.5 History and restore

The History drawer lists a room's snapshots; picking one shows it read-only in a second editor.

**Restore** (owner only) can't simply rewind: a CRDT can't go back in time, and everyone connected
holds the current state. So the web app sends the collab server a signed request naming the room
and version, and the server replaces the current text with the old text _as a new edit_. Everyone
sees it happen live, and the restore is saved like any edit and can be undone by restoring again.

### 5.6 Chat

Chat messages live in the same `Y.Doc` as the code, in a `Y.Array`. So chat syncs, survives
reconnects and is saved exactly like the code, with no second system. The server also copies each
message into the `chat_messages` table, so chat can be queried without loading documents.

**Who sent it.** Any client can write anything into the array, including a message claiming to be
from someone else. The server knows who is really on each connection from their token, so:

- a message whose author doesn't match its sender is taken out before anyone else receives it;
- it's put back under the real sender's name, unless the database shows the claimed author really
  wrote it (a client re-sending other people's messages after a server crash).

A subtler trick is blocked too. Yjs holds back an update that depends on one it hasn't seen yet,
and applies it when the missing one arrives, as part of whoever sent _that_. An attacker could send
a message that depends on a victim's next keystroke and have it credited to the victim. The server
now drops held-back updates as soon as someone else sends an edit.

Messages are checked before display: at most 2,000 characters, a valid date, no NUL characters,
and each shown once.

### 5.7 Running code (the sandbox)

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web app
  participant R as Runner
  participant D as Docker
  B->>W: POST /api/run {roomId, code, stdin}
  W->>W: signed in? member? within size limits?
  W->>R: POST /run, HMAC-signed, with the room's language
  R->>R: signature fresh? rate limit? capacity?
  R->>D: create container (all limits), attach, start
  D-->>R: output, exit code
  R->>D: remove container
  R-->>W: stdout, stderr, exit code, duration, flags
  W-->>B: result
```

The language comes from the room, not from the browser, so a client can't choose something else.

**The container** ([spec.ts](../apps/runner/src/spec.ts)):

| Setting                                                  | Stops                                         |
| -------------------------------------------------------- | --------------------------------------------- |
| No network                                               | Stealing data, attacking other machines       |
| 128 MB memory, no swap                                   | Memory bombs (killed and reported)            |
| Half a CPU; killed after 5 s                             | Infinite loops                                |
| At most 64 processes                                     | Fork bombs                                    |
| Read-only disk; a 16 MB `/tmp` where nothing can execute | Tampering, filling the disk                   |
| User `nobody`, no capabilities, no privilege escalation  | Becoming root                                 |
| No host folders, no Docker socket, no secrets            | Reading the host                              |
| 64 KB of output per stream                               | Flooding the service (the program is stopped) |
| 100 KB of code, 64 KB of input                           | Huge requests                                 |

**Getting the code in** without mounting a host folder: the code and input are base64-encoded into
environment variables. A tiny shell script decodes them into `/tmp`, removes the variables, and
replaces itself with `node` or `python3`. This works the same on any Docker host, including Docker
running inside Docker.

**Proving the limits work.** Some hosts accept these settings and silently ignore them. So on
startup the runner runs a probe program inside a sandbox that reports its own limits: memory,
processes, CPU, network interfaces, user, capabilities and whether the disk is writable. If any is
wrong, the runner logs which and refuses all code. Until the probe passes, `/health` says
`ready: false`.

**Other protections:** each user may run 5 programs in a burst, then one every 5 seconds. At most 4
containers run at once. On startup, any sandbox container left over from a crash is removed.

**Hosting it.** Controlling Docker is equivalent to root on that machine, so the runner must have a
machine to itself. `Dockerfile.fly` builds a version that runs its own private Docker daemon inside
one VM.

### 5.8 Limits: what one user is allowed to do

Anyone with a GitHub account can sign in and connect, and the collab server has 512 MB of memory.
A security audit showed that one person could exhaust that memory, or crash the server outright.
Now every input is bounded ([limits.ts](../apps/collab/src/limits.ts)):

| Limit                      | Value                                                           |
| -------------------------- | --------------------------------------------------------------- |
| Connections                | 10 per user, 250 per room, 500 in total                         |
| New connections            | 30 in a burst, then 1 a second, per user                        |
| Document size              | 1 MB; small edits allowed up to 1.25 MB, so you can delete text |
| Data sent                  | 4 MB burst, then 256 KB a second, per user                      |
| Whole-document requests    | 16 MB burst, then 512 KB a second, per user                     |
| Messages                   | 3,000 burst, then 300 a second, per user                        |
| Presence                   | 4 cursors per connection, 4 KB each                             |
| Slow readers               | Dropped once 4 MB is waiting to be sent to them                 |
| Chat saved to the database | 20 burst, then 1 a second, per user                             |

Most limits disconnect the client, which reconnects and resyncs, so nothing is lost. "Document too
large" is permanent for that page, and the header says so.

**A proxy detail.** Render's proxy doesn't pass a WebSocket's close code on to the browser; the
browser noticed about 20 seconds later and never learned why. So the server first sends a
**notice** (message type 4) with the reason, then closes. This was found by testing against the
live server, not locally.

The effect, measured with the same attacks on a local server:

| Attack                      | Before the limits | After       |
| --------------------------- | ----------------- | ----------- |
| One huge document           | 468 MB of memory  | 133 MB      |
| A client that stops reading | 691 MB            | 103 MB      |
| Thousands of fake cursors   | 459 MB            | 108 MB      |
| 1,500 connections, one user | 1,500 accepted    | 10 accepted |

---

## 6. Running it on your computer

### What you need

- **Node.js 24 or newer**
- **pnpm 12**: `npm install -g pnpm@12.21.0`
- **Docker** (Docker Desktop on Windows or Mac), for Postgres and the sandbox
- **Git**

> **Windows, PowerShell:** if `pnpm` says "running scripts is disabled", use `pnpm.cmd` and
> `npx.cmd`, or run the commands in Git Bash.

### Steps

```bash
git clone https://github.com/Ajmaldeenv4/codesync.git
cd codesync
pnpm install
cp .env.example .env
```

Fill in these four secrets in `.env`. Generate each with `openssl rand -base64 32` (Git Bash) or
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`:

- `AUTH_SECRET`
- `WS_TOKEN_SECRET`
- `COLLAB_INTERNAL_SECRET`
- `RUNNER_HMAC_KEY`

Then:

```bash
docker compose up -d postgres     # the database, on localhost:5432 only
pnpm db:generate                  # build the typed database client
pnpm db:migrate                   # create the tables
pnpm dev                          # web :3000, collab :1234, runner :4000
```

Open <http://localhost:3000>. The first time, the runner downloads the Node and Python images, so
Run may say the sandbox is starting for a minute.

### Signing in locally

Pick one:

- **Test users (easiest):** set `AUTH_TEST_MODE=1` in `.env` and restart. A "Sign in as test user"
  form appears; type any name. Use a private window as the second person.
- **GitHub:** create an OAuth app at <https://github.com/settings/developers> with homepage
  `http://localhost:3000` and callback `http://localhost:3000/api/auth/callback/github`, then put
  its id and secret in `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`.

### Every environment variable

| Variable                               | Used by                 | What it is                                                    |
| -------------------------------------- | ----------------------- | ------------------------------------------------------------- |
| `DATABASE_URL`                         | web, collab, migrations | Postgres connection string                                    |
| `AUTH_SECRET`                          | web                     | Signs session cookies                                         |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | web                     | The GitHub OAuth app                                          |
| `AUTH_TEST_MODE`                       | web                     | `1` enables test sign-in (ignored by production builds)       |
| `AUTH_TRUST_HOST`                      | web                     | Needed for `next start` outside Vercel                        |
| `NEXT_PUBLIC_COLLAB_URL`               | web, browser            | The collab server's WebSocket address                         |
| `WS_TOKEN_SECRET`                      | web, collab             | Signs room tokens; must match on both                         |
| `COLLAB_INTERNAL_SECRET`               | web, collab             | Signs restore and remove-member requests; protects `/metrics` |
| `COLLAB_INTERNAL_URL`                  | web                     | Optional: the collab server's HTTP address                    |
| `COLLAB_ALLOWED_ORIGINS`               | collab                  | Production: which sites may open WebSockets                   |
| `COLLAB_PORT` / `PORT`                 | collab                  | Port (default 1234; Render sets `PORT`)                       |
| `RUNNER_URL`                           | web                     | Where the runner is                                           |
| `RUNNER_HMAC_KEY`                      | web, runner             | Signs run requests; must match on both                        |
| `RUNNER_PORT`                          | runner                  | Port (default 4000)                                           |
| `RUNNER_MAX_CONCURRENCY`               | runner                  | Containers at once (default 4)                                |

Locally, one `.env` at the repo root serves every app. In production each service gets its values
from its host's settings instead.

### Useful commands

| Command                                                         | Does                                         |
| --------------------------------------------------------------- | -------------------------------------------- |
| `pnpm dev`                                                      | Runs all three services with live reload     |
| `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test` | The quick checks, as CI runs them            |
| `pnpm --filter @codesync/runner test:docker`                    | The sandbox's real-Docker and security tests |
| `pnpm e2e`                                                      | Browser tests (starts the services itself)   |
| `pnpm load`                                                     | Measurements; rewrites `load/results.md`     |
| `pnpm --filter @codesync/e2e demo`                              | Re-records `docs/demo.gif`                   |
| `docker compose --profile full up --build`                      | Runs collab and runner in containers too     |

First time only, for the browser tests: `pnpm --filter @codesync/e2e exec playwright install
chromium`.

### When something goes wrong

| Symptom                           | Likely cause                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `Bind for 127.0.0.1:5432 failed`  | Another Postgres is using the port. Stop it, or change the port and `DATABASE_URL`.   |
| The header stays on "Connecting…" | The collab server isn't running, or `WS_TOKEN_SECRET` differs between web and collab. |
| "The sandbox is unreachable"      | The runner isn't running, or Docker Desktop isn't started.                            |
| "The sandbox is starting up"      | Images are still downloading, or the isolation check failed: read the runner's log.   |
| Sign-in returns to the home page  | `AUTH_SECRET` is missing, or the GitHub callback URL doesn't match exactly.           |
| `DATABASE_URL is not set`         | `.env` isn't at the repo root, or the variable is empty.                              |

---

## 7. Testing

| Kind                     | Where                                     | How many | What it proves                                                                                                 |
| ------------------------ | ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| Unit and integration     | `*/test`, `*.test.ts`                     | ~150     | Tokens, signing, rooms, persistence, sync between real clients, limits, chat authors                           |
| Attacks on a real server | `apps/collab/test/abuse.test.ts`          | 21       | Each audit finding stays fixed                                                                                 |
| Crash recovery           | `apps/collab/test/recovery.test.ts`       |          | `kill -9` mid-edit; the document survives                                                                      |
| Overlapping servers      | `apps/collab/test/overlap.test.ts`        |          | Two servers on one room lose nothing                                                                           |
| Sandbox, real Docker     | `apps/runner/test/docker`                 | 16       | Programs run correctly; 10 attacks are contained                                                               |
| The deployed images      | `apps/collab/test/image`, CI `images` job |          | Stopping the container saves rooms; the runner image proves its own isolation                                  |
| Browsers                 | `e2e/tests`                               | 5        | Two people editing and seeing cursors, history and restore, run and timeout, the size limit, removing a member |

**The 10 sandbox security tests:** network blocked (Python, and JavaScript `fetch`), a fork bomb
contained, no more than 64 processes, a memory bomb killed at 128 MB, an infinite loop killed at 5
seconds, writes outside `/tmp` fail, `/tmp` capped at 16 MB, host files and secrets unreachable,
and code running as `nobody` with no capabilities or privilege escalation.

**CI** ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs on every push, in four jobs:
`check` (dependency audit, format, lint, types, tests, build), `sandbox` (real Docker), `images`
(builds and tests the production images) and `e2e` (browsers). Actions are pinned to exact commits,
and Dependabot proposes updates weekly.

---

## 8. Measurements

From [load/results.md](../load/results.md), produced by `pnpm load`. Everything ran on one laptop
(i7-13700HX, 16 GB, Windows 11) over loopback, so **internet latency is not included**.

Through the **live** server on Render in Singapore, from a home connection in another country, a change sent by one
client reached another in **41.6 ms (p50) / 44.9 ms (p95)**; 500 of 500 arrived. That figure
includes the internet both ways.

| Metric                                                 | Result       |
| ------------------------------------------------------ | ------------ |
| Edit in one browser to visible in another, p50 / p95   | 0.6 / 1.0 ms |
| 200 clients in one room: lost edits                    | 0 of 39,800  |
| 200 clients: dropped connections                       | 0            |
| 200 clients: edit to visible everywhere, p50 / p95     | 3.2 / 6.5 ms |
| `kill -9`, restart to first synced document, p50 / p95 | 543 / 564 ms |
| Documents intact after `kill -9`                       | 10 of 10     |
| JavaScript run, request to result, p50 / p95           | 275 / 332 ms |
| Python run, request to result, p50 / p95               | 260 / 278 ms |
| Sandbox security tests passed                          | 10 of 10     |

The numbers vary between runs. Over the last four runs the 200-client p95 ranged from 6.5 to 9.3 ms
and recovery p95 from 564 to 897 ms; no run lost an edit or a document.

How each is measured:

- **Latency:** each edit carries its own id; the clock runs from the local insert to the change
  event in another client, through the real server process writing to Postgres.
- **200 clients:** all join one room, each as a different user; 10 of them make 2 edits a second
  for 10 seconds. Every edit must reach every other client, no connection may drop, and every copy
  must end identical.
- **Recovery:** a 20 KB document is saved, the server is killed with `SIGKILL` and restarted, and
  the clock runs until a new client has the whole document.
- **Sandbox:** 100 runs of a one-line program per language, including creating and removing the
  container.

The numbers move a little between runs; the README always has the latest.

---

## 9. Deployment

[DEPLOY.md](DEPLOY.md) has the exact commands. In outline:

1. **Neon:** create a Singapore project. The _direct_ connection string goes to the collab server
   and migrations; the _pooled_ one goes to Vercel, whose functions open many short connections.
2. **Tables:** run the migrations once from your computer against Neon.
3. **Render:** New → Blueprint on this repo. [render.yaml](../render.yaml) describes the service,
   and Render asks for the four secret values.
4. **GitHub OAuth app** for the live address.
5. **Vercel:** import the repo with root directory `apps/web`, add the environment variables (the
   secrets as the _Secret_ type), and connect Git.

After that, **every push to `main` deploys**: Vercel at once, Render once CI passes.

### What the free plans mean in practice

- **Render sleeps after 15 minutes without traffic** and takes about a minute to wake. Open a room
  a minute or two before showing it to someone.
- **Neon** pauses when idle and wakes in a second or two; the code waits up to 15 seconds for it.
- **Vercel** has no limits that matter at this scale.
- **Database migrations** are run by hand before a deploy that needs them, because Render's free
  plan has no release step.

### The secrets

Four secrets connect the services. Each must be identical everywhere it's used:

| Secret                   | Web (Vercel) | Collab (Render) | Runner |
| ------------------------ | :----------: | :-------------: | :----: |
| `AUTH_SECRET`            |      ✓       |                 |        |
| `WS_TOKEN_SECRET`        |      ✓       |        ✓        |        |
| `COLLAB_INTERNAL_SECRET` |      ✓       |        ✓        |        |
| `RUNNER_HMAC_KEY`        |      ✓       |                 |   ✓    |

---

## 10. Security, in one place

| Attacker                       | Protection                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| Someone not signed in          | Every page and API checks the session; the collab server needs a room token              |
| A signed-in stranger           | Rooms need their random link; membership is checked everywhere; owners can remove people |
| A member trying to impersonate | Chat authors are corrected to the real sender; nobody can change another person's cursor |
| A member trying to overload    | The limits in 5.8, plus room and history caps                                            |
| Malicious code in Run          | The sandbox in 5.7, verified on startup and attacked in CI                               |
| Another website                | Origin checks on WebSockets, `SameSite` cookies, pages can't be framed                   |
| Someone who captures a request | Signatures expire after 60 s and name the room they're for                               |
| A leaked database              | No passwords stored; GitHub tokens discarded                                             |

**Response headers:** `X-Frame-Options: DENY` and `frame-ancestors 'none'` (no framing),
`X-Content-Type-Options: nosniff`, a strict referrer policy, and a permissions policy turning off
camera, microphone and location. There's no full script Content-Security-Policy: Next.js's inline
scripts and Monaco's workers would need per-request nonces.

**The repository:** secret scanning with push protection, Dependabot alerts, private vulnerability
reporting ([SECURITY.md](../SECURITY.md)), `main` protected from force-pushes and deletion, and a
dependency audit in CI.

The project went through a security audit with attack tests. Every finding was fixed except one,
the database account (section 11).

---

## 11. Known limitations and what would come next

| Limitation                                                                         | Why it's acceptable now, or what would fix it                                                                                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One collab server.** Rooms live in its memory.                                   | Fine at this scale. More servers would need each room routed to one server (consistent hashing), or updates shared between servers through Redis. |
| **Up to 500 ms of edits can be lost on the server** if it's killed without warning | Browsers resend them on reconnect. Writing every update immediately would remove the gap, at the cost of far more database writes.                |
| **Run is off on the live site**                                                    | No free Docker host. A small VPS or a Fly.io machine would host it.                                                                               |
| **Cursor names come from the browser**                                             | Someone could show a false name on their cursor. The server could overwrite names from the token, as it does for chat.                            |
| **Anyone in a room can delete anything in it**                                     | That's what a shared editor is. The owner can restore and remove people; per-person permissions would come next.                                  |
| **Documents are limited to 1 MB**                                                  | Keeps one room from exhausting the server.                                                                                                        |
| **Both services use the database owner account**                                   | A separate account with fewer rights would limit the damage of a leak. It needs new credentials in Neon, Render and Vercel.                       |
| **Auth.js v5 is a beta release**                                                   | Pinned to an exact version and covered by tests.                                                                                                  |
| **Chat and members are hidden on narrow screens**                                  | A mobile layout would fix it.                                                                                                                     |
| **Rooms can't be deleted**                                                         | Not built yet.                                                                                                                                    |

---

## 12. Explaining it in an interview

**One sentence:** "A real-time collaborative code editor: Monaco and Yjs in the browser, a custom
WebSocket server that keeps rooms in Postgres, and a Docker sandbox that runs JavaScript and Python
safely."

**Two minutes:** the three services and why they're separate (section 2); the CRDT and why it beats
OT here (4); how a room is saved and survives crashes and deploys (5.4); how the sandbox is locked
down and proves it on startup (5.7). Finish with the numbers (8).

**Questions you may be asked:**

- _What happens if two people type in the same spot?_ Both insertions are kept. Yjs orders them the
  same way on every copy (by the characters' ids), so everyone sees the same result.
- _What if someone goes offline?_ They keep editing. On reconnect, sync steps 1 and 2 exchange only
  what each side is missing, and Yjs merges it.
- _How do you know no data is lost?_ Tests kill the server with `kill -9` mid-edit and check the
  document; another runs two servers on one room; the load test checks 39,800 deliveries.
- _Why not let the browser write to the database directly?_ Every edit must be checked (who sent
  it, how big) and shared with the room. The server is the one place that can do both.
- _How would you scale it?_ Route each room to one server and add servers behind that router; share
  updates through Redis if rooms ever span servers; give the runner dedicated machines with a queue
  in front.
- _Is Docker enough isolation?_ Containers share the host's kernel, so a kernel exploit could
  escape one. That's why the runner gets its own machine. For more, gVisor or Firecracker.
- _What was the hardest bug?_ Edits silently lost when two servers overlapped during a deploy,
  because each server numbered its saved rows itself. The fix: Postgres numbers them under a
  per-room lock, and compaction merges what's stored.
- _What did the security audit find?_ That one signed-in user could crash or overload the server,
  and could fake chat authors. Sections 5.6 and 5.8 show the fixes; each attack is now a test.

---

## 13. Glossary

| Term              | Meaning                                                                                |
| ----------------- | -------------------------------------------------------------------------------------- |
| **CRDT**          | A data structure that merges concurrent edits automatically and identically everywhere |
| **Yjs / Y.Doc**   | The CRDT library / one shared document, which can hold text, arrays and maps           |
| **Update**        | Yjs's compact binary description of a change                                           |
| **State vector**  | A summary of what a copy of the document has seen, used to find what's missing         |
| **Awareness**     | Yjs's channel for temporary data like cursors and names; never saved                   |
| **Snapshot**      | The whole document saved at one moment; the room's history                             |
| **Compaction**    | Folding many saved updates into one snapshot                                           |
| **Room token**    | A 5-minute JWT that lets one user open one room's WebSocket                            |
| **HMAC**          | A signature made with a shared secret, proving a request came from the web app         |
| **Advisory lock** | A Postgres lock on a name you choose (here, a room id), so servers take turns          |
| **Sandbox**       | The locked-down container a program runs in                                            |
| **p50 / p95**     | Half the measurements were faster than p50; 95% were faster than p95                   |
| **OAuth**         | The protocol behind "Sign in with GitHub"                                              |
| **Serverless**    | Hosting where each request runs on a short-lived machine, like Vercel functions        |
