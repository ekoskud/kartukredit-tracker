# Setup notes

## Preview (bootstrap)
- `.figma/make/install`: `npm ci` (the project has no npm dependencies).
- `.figma/make/dev`: `node --watch server.js` with `HOST=0.0.0.0`. The server reads `PORT` itself.
  It serves `public/` from disk on every request, so frontend edits appear on reload.
- No environment variables are required. `PORT`, `HOST`, `DB_PATH` and `COOKIE_SECURE` all have defaults.

## Publishing (deploy / deploy-preview): intentionally not configured
- The app is a Node.js server with an API, PIN authentication and an SQLite database file
  (`data/tracker.db`). Figma Make publishing only hosts static files, so a published copy couldn't log in or store data.
- The owner chose to leave `.figma/make/deploy` unconfigured. Deploy-preview was skipped for the same reason.
- To host it, use the included `Dockerfile` with a persistent `/data` volume, behind an HTTPS reverse proxy,
  with `COOKIE_SECURE=1`. Set the PIN right after the first start, because until a PIN exists anyone can claim the instance.
