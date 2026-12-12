# GTA 6 Story Mission Tracker

A private web tracker for the GTA 6 story missions (109 missions across Prologue and Chapters 1 to 5).
Mission data was extracted from https://www.gtabase.com/gta-6/missions/ (ads, navigation, and comments removed).

## Features
- Checkbox per story mission, grouped by chapter, progress bar.
- Completion is stored in SQLite (data/tracker.db, created automatically).
- Rule: marking a mission as completed also marks all earlier missions (lower number) as completed.
- Unchecking a mission only unchecks that mission.
- Reset button clears all progress.

## Run locally
Requires Node.js 22.5 or newer (uses the built-in node:sqlite module; no npm install needed).

    npm start

Then open http://localhost:3000. Set PORT or DB_PATH environment variables to override defaults.

## Pages
- / : landing page with buttons to each page.
- /missions : main story mission tracker.
- /optional : optional missions (same database, same page code).
- /jh, /919, /daylight : dancer lists for Jack of Hearts, NINE1NINE and Delights Cabaret. Tap a name to mark it as met; met names are dimmed.

## API
- GET /api/missions returns all missions with completion state.
- PUT /api/missions/:num with body {"completed": true|false} updates one mission.
- POST /api/reset clears all progress.
- GET /api/clubs/:key returns a club's dancers (keys: jh, 919, daylight).
- PUT /api/clubs/:key/dancers/:name with body {"met": true|false} marks one dancer.
- POST /api/clubs/:key/reset clears one club's marks.

## Files
- server.js: HTTP server and SQLite logic.
- public/index.html: mission tracker (used for /missions and /optional).
- public/landing.html: home page.
- public/club.html: dancer tracker (used for /jh, /919, /daylight).
- data/clubs.json: dancer names for each club.
- data/missions.json: extracted mission list (num, chapter, name, description).
