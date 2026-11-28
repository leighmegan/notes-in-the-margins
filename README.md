# Notes in the Margins

A private, offline journal and checklist app. No server, no account. Entries are encrypted on the device with one passphrase.

## Put it online (GitHub Pages)

1. Create a new public repository on GitHub, e.g. `notes-in-the-margins`.
2. Upload every file and folder in this zip to the root of the repository (keep the `js` and `icons` folders).
3. Go to Settings → Pages → Source: Deploy from a branch → `main` / root → Save.
4. Wait about a minute, then open `https://<your-username>.github.io/notes-in-the-margins/`.

The code is public, but your entries never leave your devices. GitHub only serves the empty app.

## Install

- **iPhone:** open the link in Safari → Share → Add to Home Screen.
- **Windows:** open the link in Chrome, Edge or Firefox. In Chrome/Edge you can also choose Install from the address bar.

## First run

- First device: Create journal with your passphrase. Save it in Bitwarden.
- Other devices: choose Restore from a backup or sync file and pick a file made with Sync out.

## Making changes

- `config.js` holds the name, time-of-day ranges, colors, font sizes, toolbar layout, extras, Trash length and reminder timing.
- After changing any file, bump `VERSION` in `sw.js` so devices download the update.

## Files

| File | What it does |
| --- | --- |
| `config.js` | All settings that are meant to change |
| `js/app.js` | Screens, navigation, privacy cover |
| `js/editor.js` | Editor, toolbar, extras bar, 24-hour undo |
| `js/store.js` | Entries in memory, saving, Trash, unlock |
| `js/crypto.js` | AES-256-GCM, PBKDF2, Face ID (passkey PRF) |
| `js/backup.js` | Backup, sync, conflicts, snapshots |
| `js/db.js` | Browser storage (IndexedDB) |
| `js/sanitize.js` | Keeps saved formatting to a fixed set of tags |
| `js/zip.js` | Backup file packaging |
| `sw.js` | Offline caching |
