# Personal Hub for iPhone

An offline home-screen app (installable web app) that syncs with the PC app.

- Source: `src/` (`app.html` + `sync-core.js`, which is shared with the PC app's index.html). Build: `python3 build.py` -> `dist/`.
- Hosted on GitHub Pages from the public repo `hughw2003-afk/personal-hub-phone` (code only, no personal data): https://hughw2003-afk.github.io/personal-hub-phone/
- Install: open that link in Safari > Share > Add to Home Screen.
- Offline: `sw.js` caches the app; data lives in the phone's local storage.
- Sync: both apps read/merge/write `hub-data.json` in the PRIVATE repo `hughw2003-afk/personal-hub-sync` through the GitHub API, using a fine-grained access key (Contents: read & write, that repo only) pasted into each app (stored in that app's local storage, never in the data).
  PC app: Settings > Phone sync, syncs every minute when online. Phone: on open, after each change, every 2 minutes.
- Merge: items merge by id; each item carries `_m` (last change time) and the newer change wins; deletions are kept in `deleted`. If you change `mergeData`/`trackChanges`, change `src/sync-core.js` and paste the same block into the PC app.
- Backup path with no GitHub: More > Send to PC writes a `kind: "hub-snapshot"` file; saved into `Dashboard App\data\inbox\` the PC app merges it whole.
- Ask Claude: a next step can be sent to Claude ("Claude" button by the add-step box, or start it with `@claude`). It is marked `ask: "queued"` in the sync file; a scheduled Claude run picks it up with `tools/claude_asks.py`, does it, and writes `reply` back onto the step. `keepAsks()` in `sync-core.js` keeps the newest Claude status when copies merge.
