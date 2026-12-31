# Will Keeper

A private, installable web app for writing down what should happen when you die and sharing it only with people you invite by Google email. Friends can read and comment, a co-will can edit, parts of lines can be hidden (tap to reveal, password, after death, only for chosen people), and when 3 trusted people confirm the owner's passing everything hidden unlocks (the owner can undo with "I'm alive"). **It is not a legal will.**

Static files only (GitHub Pages, no build step). Firebase Auth (Google) + Cloud Firestore (Doha, me-central1) on the free Spark plan; Firebase JS SDK 13.5.1 from the official CDN. No will data is cached on the device (memory-only Firestore cache).

## Files
| File | Purpose |
|---|---|
| `index.html` | App shell, PWA meta tags, 15 s load-failure fallback |
| `styles.css` | Themes as CSS custom properties (default Navy & Brass; picked in Profile → Appearance), mobile-first |
| `app.js` | Entry module: auth, router, Login, Home, Notifications, Profile, Who can create a will (admin), Privacy |
| `will.js` | Will screen, line details, add/edit line, hide/unhide/assign, people & unlock, access log |
| `state.js` | Session state, notifications/log writers, batched writes |
| `ui.js` | Safe DOM helper, icons, sheets, toasts, time formatting |
| `crypto.js` | Password mode: PBKDF2-SHA-256 (250k) → AES-GCM-256 |
| `fb.js` | Firebase init + SDK re-exports |
| `firestore.rules` | Security rules (the real access control) |
| `manifest.webmanifest` | Install-to-home-screen manifest |
| `icons/` | Home-screen icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`); binary, so they are uploaded through the GitHub website |

When you change any `.js`/`.css` file, bump the `?v=` number (currently `?v=6`) in `index.html` and in every `import … from './x.js?v=6'` so phones fetch the new version.

The version (`APP_VERSION` and `APP_DATE` in `state.js`) shows on the sign-in screen and at the bottom of Profile; bump `APP_VERSION` and the `?v=` number together on every release.

## Data model (Firestore)
- `users/{uid}` — profile + notification settings + `theme` (private).
- `wills/{ownerUid}` — owner, last edited by/at, `unlocked`, `unlockedAt`, `unlockedBy`.
  - `people/{email}` — `role` (`cowill`/`viewer`), `trusted`, `name`, `lastSeenAt`.
  - `lines/{id}` — public part of a line (`tab`, `kind`, `order`, text, contact, assignee, status, `hidden` map, comment count).
    - `secret/{line|contact|assignment}` — reveal copy per hidden part (`mode`, `visibleTo`, plain `payload` or encrypted `enc`).
    - `sealed/{part}` — plain copy for owner/co-wills (and everyone after unlock).
    - `comments/{id}`
  - `confirmations/{email}` — passing confirmations by trusted people.
  - `log/{id}` — access log (owner-only).
- `access/{email}/wills/{willId}` — "shared with me" index.
- `inbox/{email}/items/{id}` — in-app notifications.
- `allowed/{email}` — who may create a will (`email`, `addedAt`); only the admin can change it.

Emails are trimmed and lowercased; a person's will id is their Firebase uid.

## Invite-only
Only the admin (Dheen, uid `X235had9uTa2a9YU1jWU92hLY8g2`, hard-coded as `ADMIN_UID` in `state.js` and in `isAdmin()` in `firestore.rules`) and approved people can create a will and change their own will. Anyone can still sign in and use wills they are invited to; invited people need no approval.

To approve someone: sign in as Dheen → Profile → **Who can create a will** → type their exact Google email → **Approve**. To take approval away, tap **Remove** next to the email. A removed owner can still view and delete their own will but cannot change it.

Any change to `firestore.rules` only takes effect after it is published again in the Firebase console (see below).

## Updating access rules
Firebase console → Firestore Database → Rules → paste `firestore.rules` → Publish.
