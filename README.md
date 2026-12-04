# مساعد الفانتازي — مدرب الكنبة

Public Fantasy Premier League assistant for the followers of **مدرب الكنبة**
([Instagram](https://www.instagram.com/modareb.elkanba) · [TikTok](https://www.tiktok.com/@modareb.elkanba) · [Facebook](https://www.facebook.com/Modareb.elkanaba)).

The app has three pages (bottom nav, hash routes):

- `#/team` «فريقي» — the team dashboard below
- `#/compare` «قارن» — compare 2–3 Premier League players side by side (search by English or common Arabic name, or club code like LIV); `#/compare/411,166` opens a comparison directly. The «قارن» button in a player's details sheet opens it with that player pre-filled.
- `#/rate` «قيّم تشكيلتي» — AI lineup rating (coming soon; placeholder)

On «فريقي» (open to everyone, no login) a visitor types their FPL team ID and gets:

- big live gameweek points with the GW number, total, **رانك الجولة** (GW rank) and **الرانك الكلي** (overall rank) with ▲▼ vs last GW.
  While FPL hasn't published the GW rank yet it shows «بيتحدّث بعد الماتشات».
- GW **highest** score and **average** (bootstrap-static `events[].highest_score` / `average_entry_score`) vs the user's points.
- the starting XI as a real **formation on a pitch** (FWD top → GK bottom, e.g. 3-5-2), C/V badges, live points per player,
  and the bench «الدكة — الكنبة». Tap any player → details sheet.
- **live auto-subs** like official FPL (`applyAutoSubs` in app.js): a starter with 0 minutes whose matches are all finished
  (`finished`/`finished_provisional`, or no match) is replaced by the first bench player in bench order who played;
  GK only for GK; formation must keep ≥1 GK, ≥3 DEF, ≥2 MID, ≥1 FWD. If the captain didn't play the vice gets the armband
  (×2/×3). Shown with ↑/↓ icons and «🔁 تبديل تلقائي». After the GW, FPL's own `automatic_subs` list is used. Bench Boost → no subs.
- **provisional bonus** from BPS (fixtures `stats.bps`, official tie rules) until FPL confirms bonus — marked `+Nb`.
- **leagues** (`entry/{id}/` → `leagues.classic` / `leagues.h2h`): private classic, H2H, and big system leagues collapsed.
  Tap a league → `#/league/c{id}` (or `h{id}`) standings, 50 per page with «اللي بعده», a dropdown to switch leagues.
  During a live GW the visible page's points/totals are computed live (≤50 picks requests, 3 at a time, cached 2 min,
  stops on 429); otherwise the official numbers. Tap a manager → `#/team/{entryId}` (shareable) renders his team the same way,
  with «رجوع للدوري».
- **توب 10 آلاف** card from `data/top10k.json` (see below): top-10k average vs yours, top-5 captaincy %, and each of your
  players' top-10k ownership on the pitch and in the details sheet.
- captain picks + transfer suggestions for the next GW (own team only), always «توقعات تقريبية».

Live refresh: about every 60 s while any GW match is being played (fixture started and not finished_provisional), every
10 min otherwise; paused while the tab is hidden; players whose points changed flash. FPL only exposes another manager's
picks for the current/started GW — before the deadline the next GW's picks are private, so the app always shows the current GW.

`#/rate` «قيّم تشكيلتي» is a «قريب» placeholder for now (rating work is paused; the WIP code is kept outside the repo).

### Accounts (Supabase)

Team search stays open. «قارن» (and later «قيّم تشكيلتي») need an account: e-mail + password via Supabase
(project `ucxtktsjsgilsvyjtbwd`, publishable client key in app.js). Google sign-in is wired but hidden
(`GOOGLE_ENABLED=false`) until the Google provider is configured in Supabase. Privacy page: `#/privacy`.
**Note:** with "Confirm email" ON, Supabase's built-in mailer only sends to the project team's own addresses
(and 2 mails/hour), so public sign-ups won't receive the confirmation mail. Either turn "Confirm email" OFF
(Authentication → Sign In / Providers → Email) or add custom SMTP (Brevo/Resend…) before launch.

### Refreshing «توب 10 آلاف» (once per GW, automatic)

```
scripts/refresh_top10k.sh --push     # safe to run every 30 min; log: ~/workspace/modareb-elkanaba/public-fpl-app-logs/refresh_top10k.log
```

The runner makes one bootstrap-static call; it only re-samples when the current GW's deadline is 30+ min old and
`data/top10k.json` is for an older GW. It checks GitHub main still has the same `data/top10k.json`, runs
`scripts/top10k.py` (league 314 pages 1–200, every 5th of the top 10k, one request at a time + 0.3 s delay,
stops on any HTTP 429 with no retry, ~25–30 min), then pushes only `data/top10k.json` to main through the Muse
GitHub connector (normal write approval) and records the commit in the adjacent sync record.

`data/top10k.json` stores `gw`, `updated`, `sample`, `avg_points`, `captains`, `ownership`, `eo` **and `entries`**
(each sampled team's 15 picks in position order, captain/vice index, chip code, hit). The browser rebuilds every
sampled team's score from `entries` + `event/{gw}/live/` (auto-subs, provisional bonus, hits), so the top-10k
average moves live during matches. Ownership / captaincy % only change at the deadline.

### Refresh cadence

- Browser: every 20 s while a GW match is live, every 60 s otherwise, immediately when the tab/app comes back;
  paused while hidden. bootstrap-static (prices, ownership, transfers, news) every 3 min; top10k.json every 10 min.
- Edge cache (`api/fpl.js`): live/fixtures 15 s, picks/standings 20 s, bootstrap/entry 60 s, history 120 s.
- FPL itself changes prices once a day (~03:30 Cairo) and posts official ranks only after matches.

## How it works

- `index.html`, `styles.css`, `app.js`, `icon.svg` — static frontend, no build step, Arabic RTL.
- `api/fpl.js` — Vercel serverless function. The official FPL API sends no CORS headers, so the browser
  calls `/api/fpl?p=<path>` and the function fetches `https://fantasy.premierleague.com/api/<path>`.
  Only read-only, whitelisted paths are allowed. Responses are cached at Vercel's edge
  (`s-maxage` 60–600 s depending on the endpoint) so many visitors don't hit FPL repeatedly.
  If FPL answers 429 the function passes 429 back with `Retry-After: 60` and never retries; the page then
  pauses its auto-refresh.

### The prediction model (approximate)

Per player: season points per 90 shrunk toward the position average, expected minutes from minutes per
gameweek × chance of playing, scaled per fixture by a Poisson team model built from this season's results
(attackers by expected team goals, defenders/keepers by clean-sheet probability). Early in the season, and
for players with few minutes, it is rough — the UI says so.

## Deploy on Vercel (free)

1. Go to <https://vercel.com/signup> → **Continue with GitHub** → sign in as **ModarrebElKanba** (Hobby plan, free).
2. **Add New… → Project** → import the repository **modareb-elkanba-fpl** (grant Vercel access to it if asked).
3. Framework preset: **Other**. Leave build command and output directory empty. No environment variables are needed for the current pages.
4. Press **Deploy**. The site goes live at `https://<project-name>.vercel.app` (e.g. `modareb-elkanba-fpl.vercel.app`).
5. Optional: Project → Settings → Domains to add a custom domain later.

Every push to the `main` branch redeploys automatically.

## Run locally

```
node dev/server.js        # http://localhost:3000  (Node 18+)
```

(`dev/` is excluded from deployment by `.vercelignore`.)

Unofficial fan project; not affiliated with the Premier League. Data © Fantasy Premier League.

## «إحصائيات الكنبة» / Kanaba Stats tab (`#/stats`, added 2026-12-04, app.js v9)
- Every PL player from `bootstrap-static`, filtered by position / club / name search, sorted by any stat (asc/desc), optional "90+ min only" filter, paginated 30 at a time. Each list row is compact (photo, crest, price, ownership, form, points, 8 position-specific numbers, strength/weakness chips).
- Strengths («ميزة», green) / weakness («عيب», red) chips are rule-based vs position peers with 270+ minutes (`traits()` in stats.js), never invented.
- Tap a player → his own sheet: real FPL photo, every season stat grouped in sections (FPL / attack / creation / defence / duels / GK / discipline / physical), season shot map, last 3 matches (points + stats + per-match shot map), next 3 fixtures (crest, H/A, Cairo time, FDR) and one «عرض المزيد» button expanding both lists. `element-summary/{id}` is fetched only on tap (5-min client cache).
- Data sources:
  1. Official FPL API via `api/fpl.js` (live, same refresh tiers as the rest of the app).
  2. **FPL-Core-Insights CSV files** (olbauday/FPL-Core-Insights, data only — none of its code is run), served by the serverless function `api/kstats.js`: `/api/kstats?mode=season` (season totals, ~75 KB) and `/api/kstats?player=<fplId>` (per-match rows + shots; 404 if the source has no PL minutes for him). It fetches the current-season `players.csv` plus `By Gameweek/GW*/playermatchstats.csv` and `shots.csv` straight from raw.githubusercontent.com in parallel, keeps PL rows (`-prem-`), maps `player_code` → FPL `code` → element id, and aggregates exactly like `scripts/build_playerstats.py` (output verified identical). Module-memory cache 6 h + edge `s-maxage=21600, stale-while-revalidate=86400`, so it refreshes by itself daily with no GitHub pushes. Cold start ≈3 s locally. 429 from a source → stop, no retries; a failed refresh keeps serving the last good copy. Personal fields (birth date, height, nationality) are not included. Columns empty in the source are dropped (currently big_chances_missed, successful_dribbles, tackles, corners, offsides, …).
     `scripts/build_playerstats.py` stays as a **local tool only** (writes `data/playerstats.json` + `data/pm/`, both git/vercel-ignored, not used by the site).
  3. **ESPN unofficial keyless API** via `api/espn.js` (`/api/espn?date=YYYYMMDD`): secondary source, used only for gameweeks newer than the CSV file or for live matches (shots, shots on target, per-shot list). Sanity checks drop impossible values; edge cache 30 s live / 2 min / 6 h finished; 429/403 → stop, no retries. Client throttles to one date per 30 s.
- Daily refresh: automatic through `api/kstats.js` caching (nothing to push).
- Code layout: `app.js` (core app, shares helpers on `window.MK`), `watch.js` («لعيبة تتابعها»), `stats.js` (this tab) — loaded in that order; page modules register in `MK.pages` and show themselves if their page is already open at boot.
- Screenshots: `node dev/server.js` then `node dev/shot_stats.js <outDir> [en]`.
