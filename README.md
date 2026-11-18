# Paper Notes

**Minimal, self-hosted notes that work on every device you own.**

> **En español:** Paper Notes es una app de notas minimalista que corre en tu
> propio servidor. Igual que Jellyfin hace con tu música y tus películas, aquí
> tus notas viven en tu casa y las abres desde cualquier aparato: iPhone,
> Android, una PC con Windows o una Mac. Sin cuentas de terceros, sin
> suscripciones, sin vueltas: abres y escribes.

---

## The idea

Most good note apps lock you into one ecosystem. Apple Notes is great until
you also use a Windows PC; Google Keep is fine until you'd rather your notes
didn't live on someone else's servers.

Paper Notes borrows one idea from [Jellyfin](https://jellyfin.org): **you run
the server, every device is just a client.** That's where the similarity
ends. Jellyfin streams media; Paper Notes is a quiet place to write things
down. No AI writing assistant, no databases-inside-pages, no workspace to
configure. Open it, type, close it.

- **Any device.** It's an installable web app (PWA): add it to the home
  screen on iPhone or Android, or install it from Chrome/Edge on Windows,
  macOS and Linux. On Android there is also a [native app](#android-app).
- **Works offline.** Notes live in the browser (IndexedDB) and sync when the
  connection comes back. Edits from two devices don't silently overwrite each
  other: the losing version is kept in the history.
- **Clean writing.** A rich editor (ProseMirror) that stores plain
  **Markdown**. Type `# `, `- `, `[] `, `> ` or `**bold**` and it formats
  as you go. Headings, to-do lists, quotes, code, images, `#tags` and
  `[[links between notes]]`.
- **Folders, pins, trash, version history.** Drag a note onto a folder to
  move it; right-click anywhere for the app's own menu.
- **Share a note read-only** with a link (`/shared/<token>`) that anyone can
  open without an account, and revoke it any time.
- **Works without the server.** The web app and the Android app keep
  everything on the device: read, write, search and see images offline (or
  with the server down), and they sync on their own when it is back. You can
  even start without an account and connect one later.
- **Fast search, on the device.** Instant search as you type, with typo
  tolerance, plus "search by meaning" with a small multilingual model
  (multilingual-e5-small) that runs in the browser and on the phone. Your
  notes never leave the device for it; the model (~135 MB) is downloaded
  once, from your own server or from Hugging Face.
- **Your data, plain and portable.** Every note is a Markdown string in
  SQLite. Export everything as JSON from Settings. Back up one folder.
- **Optional MCP connector** so Claude can search, read and append to your
  notes (it never deletes anything).

The interface is in Spanish for now.

## Android app

A native Android client lives in [`android/`](android): Kotlin and Jetpack
Compose, drawn by hand with the same look as the web app (no Material
library), talking to the same server.

- **Download:** the APK is attached to the
  [Android releases](https://github.com/samuelvelero/paper-notes/releases)
  (tags `android-v*`). [Obtainium](https://github.com/ImranR98/Obtainium)
  can track them for updates. Requires Android 8 or newer.
- **First launch:** type your server's address (the one you run with
  `docker compose`) and log in with a user from the `users` collection.
- **Offline-first:** notes are kept on the phone and synced in the
  background; live updates while the app is open.
- **Native editor** for the same Markdown dialect as the web: headings,
  lists, to-dos, quotes, code, images. Opening a note on the phone never
  rewrites it.
- **Quick capture everywhere:** "Share to Paper Notes" from any app, two
  Quick Settings tiles ("New note", "Search notes") and two home-screen
  widgets (your notes, and a "New note" pill).
- **Smooth:** asks the display for its highest refresh rate (120/144 Hz)
  and ships as an optimized R8 build.

Build it yourself with `cd android && ./gradlew assembleBeta` (JDK 17+ and the
Android SDK). Details in [`android/CLAUDE.md`](android/CLAUDE.md).

## Stack

No framework, no build step for the app.

| Piece | What it does |
|---|---|
| [PocketBase](https://pocketbase.io) 0.39 | Auth, REST API, realtime (SSE), SQLite; also serves the web app |
| `pb_hooks/` (JS) | Ownership, derived fields (title, plain text, tags, links), versions, conflicts, trash, shared notes |
| `pb_public/` | The web app: vanilla JS, IndexedDB + sync queue, ProseMirror editor, service worker, on-device search (ONNX Runtime Web) |
| [Caddy](https://caddyserver.com) | Compression and caching; a trusted entry (LAN/VPN) and a locked-down public one for a tunnel |
| `mcp/` (Node, optional) | MCP server for Claude, zero dependencies |
| `importers/` | iCloud Notes and Obsidian importers (text, folders, images) |

## Run it

You need a machine with Docker (a home server, a NAS, a small VPS).

```bash
git clone https://github.com/samuelvelero/paper-notes.git
cd paper-notes
cp .env.example .env      # set the admin email/password and the tokens
docker compose up -d --build
sh scripts/modelos.sh     # optional: serve the search model from your server
```

- `http://<server>:8093` → the app and API (meant for your LAN or a VPN such
  as Tailscale).
- `127.0.0.1:8094` → the public entry, for a tunnel (Cloudflare Tunnel or
  similar). The admin panel and sign-ups are closed there.
- Admin panel: `http://<server>:8093/_/`.

Accounts are created by the admin (public sign-up is off): create a user in
the `users` collection from the panel, then log in to the app with it.

To publish shared notes under your own domain, change `PUBLIC_ORIGIN` in
`pb_public/js/actions.js`.

### Local development (no Docker)

```bash
pocketbase serve --http=127.0.0.1:8790 --dir ./pb_data --publicDir pb_public --hooksDir pb_hooks --migrationsDir pb_migrations
```

## Tests

```bash
node --test tests/*.test.js
PB_URL=http://127.0.0.1:8790 PB_ADMIN_EMAIL=… PB_ADMIN_PASSWORD=… node tests/api-smoke.mjs
```

The smoke tests create throwaway users, check ownership, isolation between
users, versions, conflicts, folders, trash and shared links, then clean up.

## Layout

```
caddy/            reverse proxy: compression, cache, private + public entries
pocketbase/       Dockerfile (PocketBase pinned)
pb_migrations/    the schema, versioned (applied on start)
pb_hooks/         server logic: owner, derived fields, versions, trash, sharing
pb_public/        the web app (PWA)
mcp/              optional MCP server for Claude
android/          native Android app (Kotlin + Compose)
importers/        iCloud Notes importer
docs/             UI notes
tests/            unit tests and API smoke tests
scripts/          vendoring ProseMirror, icons, pre-push hook
```

[PLAN.md](PLAN.md) and [CLAUDE.md](CLAUDE.md) are the (Spanish) design notes
the project was built from.

## License

[MIT](LICENSE). Bundled third-party code keeps its own license: ProseMirror
(MIT, `pb_public/js/prosemirror-LICENSE.txt`), morphdom (MIT, `pb_public/js/morphdom-LICENSE.txt`) and the Geist
font (SIL OFL, `pb_public/fonts/geist-OFL.txt`).
