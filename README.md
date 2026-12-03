# مساعد الفانتازي — مدرب الكنبة

Public Fantasy Premier League assistant for the followers of **مدرب الكنبة**
([Instagram](https://www.instagram.com/modareb.elkanba) · [TikTok](https://www.tiktok.com/@modareb.elkanba) · [Facebook](https://www.facebook.com/Modareb.elkanaba)).

The app has three pages (bottom nav, hash routes):

- `#/team` «فريقي» — the team dashboard below
- `#/compare` «قارن» — compare 2–3 Premier League players side by side (search by English or common Arabic name, or club code like LIV); `#/compare/411,166` opens a comparison directly. The «قارن» button in a player's details sheet opens it with that player pre-filled.
- `#/rate` «قيّم تشكيلتي» — AI lineup rating (coming soon; placeholder)

On «فريقي» a visitor types their FPL team ID and gets:

- live gameweek points (live match data × captain multiplier, minus hits), total, overall rank, bank
- full lineup on a pitch + the bench «الدكة — الكنبة», each player tappable for a details sheet
  (this-GW breakdown, season stats, status/chance of playing, next 3 fixtures with difficulty and expected points)
- top-3 captain picks for the next gameweek and up to 3 transfer suggestions within budget,
  from a simple expected-points model — always labelled «توقعات تقريبية» (approximate predictions)
- next deadline in Cairo time

The team ID is remembered in the visitor's own browser (localStorage). A link like `/?team=4527390` opens a team directly.

## How it works

- `index.html`, `styles.css`, `app.js`, `icon.svg` — static frontend, no build step, Arabic RTL.
- `api/fpl.js` — Vercel serverless function. The official FPL API sends no CORS headers, so the browser
  calls `/api/fpl?p=<path>` and the function fetches `https://fantasy.premierleague.com/api/<path>`.
  Only read-only, whitelisted paths are allowed. Responses are cached at Vercel's edge
  (`s-maxage` 60–600 s depending on the endpoint) so many visitors don't hit FPL repeatedly.
  If FPL answers 429 the function passes 429 back with `Retry-After: 60` and never retries; the page then
  pauses its auto-refresh.
- The page refreshes itself every 2 minutes while it is open and visible.

### The prediction model (approximate)

Per player: season points per 90 shrunk toward the position average, expected minutes from minutes per
gameweek × chance of playing, scaled per fixture by a Poisson team model built from this season's results
(attackers by expected team goals, defenders/keepers by clean-sheet probability). Early in the season, and
for players with few minutes, it is rough — the UI says so.

## Deploy on Vercel (free)

1. Go to <https://vercel.com/signup> → **Continue with GitHub** → sign in as **ModarrebElKanba** (Hobby plan, free).
2. **Add New… → Project** → import the repository **modareb-elkanba-fpl** (grant Vercel access to it if asked).
3. Framework preset: **Other**. Leave build command and output directory empty. **No environment variables are needed.**
4. Press **Deploy**. The site goes live at `https://<project-name>.vercel.app` (e.g. `modareb-elkanba-fpl.vercel.app`).
5. Optional: Project → Settings → Domains to add a custom domain later.

Every push to the `main` branch redeploys automatically.

## Run locally

```
node dev/server.js        # http://localhost:3000  (Node 18+)
```

(`dev/` is excluded from deployment by `.vercelignore`.)

Unofficial fan project; not affiliated with the Premier League. Data © Fantasy Premier League.
