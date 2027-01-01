# Will Keeper

A private, installable web app for writing down what should happen when you die and sharing it only with people you invite by Google email. Friends can read and comment, a co-will can edit, parts of lines can be hidden (tap to reveal, password, after death, only for chosen people), and when 3 trusted people confirm the owner's passing everything hidden unlocks (the owner can undo with "I'm alive"). **It is not a legal will.**

Static files only (GitHub Pages, no build step). Firebase Auth (Google) + Cloud Firestore (Doha, me-central1) on the free Spark plan; Firebase JS SDK 13.5.1 from the official CDN. No will data is cached on the device (memory-only Firestore cache).

## Files
| File | Purpose |
|---|---|
| `index.html` | App shell, PWA meta tags, 15 s load-failure fallback |
| `styles.css` | Themes as CSS custom properties (default Navy & Brass; picked in Profile → Appearance), mobile-first |
| `app.js` | Entry module: auth, router, Login, Home, Notifications, Profile, Who can create a will (admin), Privacy |
| `will.js` | Will screen (with the Filter sheet), line details, add/edit line, hide/unhide/assign/tag, people & unlock, access log, passwords & secrets |
| `state.js` | Session state, notifications/log writers, batched writes |
| `ui.js` | Safe DOM helper, icons, sheets, toasts, time formatting |
| `csv.js` | CSV import: decoding (UTF-8, windows-1252 fallback), parsing and validation of will lines |
| `linetext.js` | What the will list shows as a line's heading (the Header, else the first line of the Description) |
| `linefilter.js` | The will list's Filter: matching and counting lines by tag, type, status and assignee; and the Settlements order (lines you can see you owe first, Done ones too, otherwise in their usual order) (no imports) |
| `contact-pick.js` | "Pick from contacts" on add/edit line: Contact Picker API detection and reading the picked name and numbers (shown only where the browser supports it, e.g. Chrome on Android) |
| `import-template.csv` | Empty import template (UTF-8 with BOM, three [Example] rows), downloaded from Import on the will screen |
| `crypto.js` | Password mode: PBKDF2-SHA-256 (250k) → AES-GCM-256 |
| `fb.js` | Firebase init + SDK re-exports |
| `firestore.rules` | Security rules (the real access control) |
| `manifest.webmanifest` | Install-to-home-screen manifest |
| `icons/` | Home-screen icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`); binary, so they are uploaded through the GitHub website |

When you change any `.js`/`.css` file, bump the `?v=` number (currently `?v=14`) in `index.html` and in every `import … from './x.js?v=14'` so phones fetch the new version.

The version (`APP_VERSION` and `APP_DATE` in `state.js`) shows on the sign-in screen and at the bottom of Profile; bump `APP_VERSION` and the `?v=` number together on every release.

## Data model (Firestore)
- `users/{uid}` — profile + notification settings + `theme` (private).
- `wills/{ownerUid}` — owner, last edited by/at, `unlocked`, `unlockedAt`, `unlockedBy`.
  - `people/{email}` — `role` (`cowill`/`viewer`), `trusted`, `name`, `lastSeenAt`.
  - `lines/{id}` — public part of a line (`tab`, `kind`, `direction` (settlement tag: `owe`/`owed`/`return`, or empty; hidden with the line like `title`), `order`, header `title` (optional) and description `text`, contact, assignee, status, `hidden` map, comment count).
    - `secret/{line|contact|assignment}` — reveal copy per hidden part (`mode`, `visibleTo`, plain `payload` or encrypted `enc`).
    - `sealed/{part}` — plain copy for owner/co-wills (and everyone after unlock).
    - `comments/{id}`
  - `confirmations/{email}` — passing confirmations by trusted people.
  - `log/{id}` — access log (owner-only).
  - `secrets/{id}` — passwords & secrets (`title`, `username`, `secret`, `notes`, `order`, `createdAt`, `updatedAt`); only the owner can read or change them; everyone with access (co-wills and viewers) can read them once the will is unlocked.
- `access/{email}/wills/{willId}` — "shared with me" index.
- `inbox/{email}/items/{id}` — in-app notifications.
- `allowed/{email}` — who may create a will (`email`, `addedAt`, `addedBy`); only admins can change it.
- `requests/{email}` — access requests (`email`, `name`, `uid`, `at`, `status` `pending`/`rejected`, plus `decidedAt`, `decidedBy` once rejected); created by the requester, rejected or deleted by an admin, cancelled by the requester while pending.

Emails are trimmed and lowercased; a person's will id is their Firebase uid.

## Invite-only and Admin
Admins are `dheenjaabir@gmail.com` and `chatmealways@gmail.com` (lower-case; listed as `ADMIN_EMAILS` in `state.js` and in `isAdmin()` in `firestore.rules`, which must match). Admins are always approved. Only admins and approved people can create a will and change their own will. Anyone can still sign in and use wills they are invited to; invited people need no approval.

- **Request access:** a signed-in person without approval taps **Request access** on Home (stored in `requests/{email}`), and can cancel it while it is pending. After a rejection they can ask again, any number of times, once 24 hours have passed (enforced by the rules).
- **Admin area** (shield button in the Home header, with a badge for pending requests; route `#/admin`, admins only):
  - **Requests** (pending only): Approve (adds `allowed/{email}` with `addedBy` and deletes the request in one batch) or Reject (marks it rejected; they can ask again after 24 hours).
  - **Approved:** approve by exact Google email, or Remove. A removed owner can still view and delete their own will but cannot change it.
  - **All accounts:** the newest 200 accounts that have signed in, with their status (Admin, Approved, Requested, Rejected, Not approved) and a quick Approve / Remove approval.
- Admins can read every `users/{uid}` profile, `allowed` and `requests`, but never wills or anything under them.

Any change to `firestore.rules` only takes effect after it is published again in the Firebase console (see below).

## Updating access rules
Firebase console → Firestore Database → Rules → paste `firestore.rules` → Publish.
