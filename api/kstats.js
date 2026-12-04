// Vercel serverless function for the «إحصائيات الكنبة» / Kanaba Stats tab.
// Main stats source: FPL-Core-Insights by olbauday — ONLY its raw CSV data files, fetched straight from
// raw.githubusercontent.com (no code from that repo is run). Same mapping/aggregation as scripts/build_playerstats.py
// (that script stays as a local tool), so the data refreshes by itself every day without any GitHub push.
//   /api/kstats?mode=season     -> {updated, gw, sources, fields, agg, empty_fields, players:{fplId:[season values]}, per_match}
//   /api/kstats?player=<fplId>  -> {fields, gws:{gw:[values]}, shot_fields, shots:{gw:[[min,outcome,situation,body,xg,xgot,x,y]]}}
// Premier League matches only (match_id contains "-prem-"); players mapped to FPL ids through the FPL player `code`.
// Cached in module memory (6 h) and at the edge (s-maxage 6 h, stale-while-revalidate 1 day).
// Any HTTP 429 from a source -> stop, no retries.
const RAW = "https://raw.githubusercontent.com/olbauday/FPL-Core-Insights/main/data/";
const FPL = "https://fantasy.premierleague.com/api/bootstrap-static/";
const UA = { "User-Agent": "modareb-elkanba-fpl (stats)" };
const TTL_MS = 6 * 3600 * 1000;
const EDGE = "public, max-age=0, s-maxage=21600, stale-while-revalidate=86400";

const SKIP = new Set(["player_id", "match_id", "start_min", "finish_min"]);
const MAXED = new Set(["top_speed"]); // season value = best match
const aggOf = (c) => (c.endsWith("_percent") ? "pct" : MAXED.has(c) ? "max" : "sum");
const FLOATY = ["xg", "xa", "xgot", "goals_prevented", "xgot_faced", "_percent", "distance", "top_speed"];
const SHOT_FIELDS = ["min", "outcome", "situation", "body", "xg", "xgot", "x", "y"];

class RateLimited extends Error {}

async function get(url, json = false) {
  const r = await fetch(url, { headers: UA });
  if (r.status === 429) throw new RateLimited(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("upstream_" + r.status);
  return json ? r.json() : (await r.text()).replace(/^\uFEFF/, "");
}

// Small RFC 4180 CSV parser -> array of objects keyed by the header row (like Python's csv.DictReader).
function parseCsv(text) {
  if (!text) return [];
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0];
  return rows.slice(1).map((r) => { const o = {}; head.forEach((h, i) => (o[h] = r[i] === undefined ? null : r[i])); return o; });
}

const EMPTY = new Set(["", "nan", "None"]);
function num(v) {
  if (v == null || EMPTY.has(v)) return 0;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : 0;
}
const rnd = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p; };
const idOf = (v) => String(v == null ? "" : v).split(".")[0];

async function build() {
  // season folder from today's date (a PL season starts in August) so players.csv can load alongside bootstrap
  const now = new Date(), y = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const base = RAW + `${y}-${y + 1}/`;
  const [bs, playersTxt] = await Promise.all([get(FPL, true), get(base + "players.csv")]);
  if (!bs) throw new Error("no_bootstrap");
  const code2id = new Map(bs.elements.map((e) => [e.code, e.id]));
  const done = bs.events.filter((e) => e.finished || e.is_current).map((e) => e.id);
  const lastGw = done.length ? Math.max(...done) : 1;

  const enc = (p) => base + p.split("/").map(encodeURIComponent).join("/");
  const gws = Array.from({ length: lastGw }, (_, i) => i + 1);
  // every GW file in parallel (one playermatchstats.csv and one shots.csv per finished/current GW)
  const gwTxt = await Promise.all(
    gws.flatMap((g) => [get(enc(`By Gameweek/GW${g}/playermatchstats.csv`)), get(enc(`By Gameweek/GW${g}/shots.csv`))]));

  const src2fpl = new Map();
  for (const p of parseCsv(playersTxt)) {
    const c = Math.trunc(Number(p.player_code));
    if (!Number.isFinite(c) || p.player_code == null || p.player_code === "") continue;
    if (code2id.has(c)) src2fpl.set(idOf(p.player_id), code2id.get(c));
  }

  let cols = null, dataGw = 0;
  const raw = new Map(); // fid -> Map(gw -> [rows])
  const shots = new Map(); // fid -> Map(gw -> [[...]])
  const push = (m, fid, gw, v) => { if (!m.has(fid)) m.set(fid, new Map()); const g = m.get(fid); if (!g.has(gw)) g.set(gw, []); g.get(gw).push(v); };
  gws.forEach((gw, i) => {
    for (const r of parseCsv(gwTxt[2 * i])) {
      if (!(r.match_id || "").includes("-prem-")) continue;
      if (cols === null) cols = Object.keys(r).filter((c) => !SKIP.has(c));
      const fid = src2fpl.get(idOf(r.player_id));
      if (fid === undefined) continue;
      if (num(r.minutes_played) <= 0) continue;
      push(raw, fid, gw, r);
      dataGw = Math.max(dataGw, gw);
    }
    for (const r of parseCsv(gwTxt[2 * i + 1])) {
      if (!(r.match_id || "").includes("-prem-")) continue;
      const fid = src2fpl.get(idOf(r.player_id));
      if (fid === undefined) continue;
      const mn = Math.trunc(num(r.minute)), add = Math.trunc(num(r.added_time));
      push(shots, fid, gw, [add ? `${mn}+${add}` : String(mn), r.outcome || "", r.situation || "", r.body_part || "",
        rnd(num(r.xg), 3), rnd(num(r.xgot), 3), rnd(num(r.start_x), 1), rnd(num(r.start_y), 1)]);
    }
  });
  if (cols === null) throw new Error("no_premier_league_rows");

  const combine = (rs) => {
    return cols.map((c) => {
      const a = aggOf(c);
      if (a === "sum") return rs.reduce((t, r) => t + num(r[c]), 0);
      if (a === "max") return Math.max(...rs.map((r) => num(r[c])));
      // minutes-weighted average of a per-match percentage (only matches where it was filled)
      const pairs = rs.filter((r) => r[c] != null && r[c] !== "" && r[c] !== "nan").map((r) => [num(r[c]), num(r.minutes_played)]);
      const w = pairs.reduce((t, [, m]) => t + m, 0);
      return w ? pairs.reduce((t, [v, m]) => t + v * m, 0) / w : 0;
    });
  };

  const season = new Map();
  raw.forEach((g, fid) => season.set(fid, combine([...g.values()].flat())));
  const keep = [], empty = [];
  cols.forEach((c, i) => { let any = false; season.forEach((v) => { if (v[i]) any = true; }); (any ? keep : empty).push(any ? i : c); });
  const fields = keep.map((i) => cols[i]);
  const pack = (arr) => keep.map((i) => { const v = arr[i], c = cols[i]; return FLOATY.some((t) => c.includes(t)) ? rnd(v, 2) : Math.round(v); });

  const players = {};
  season.forEach((v, fid) => (players[fid] = pack(v)));
  const pm = new Map();
  raw.forEach((g, fid) => {
    const gwsOut = {};
    g.forEach((rs, gw) => (gwsOut[gw] = pack(combine(rs))));
    const sh = {};
    (shots.get(fid) || new Map()).forEach((v, gw) => (sh[gw] = v));
    pm.set(fid, JSON.stringify({ fields, gws: gwsOut, shot_fields: SHOT_FIELDS, shots: sh }));
  });
  const seasonDoc = JSON.stringify({
    updated: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
    gw: dataGw,
    sources: [{ id: "fpl-core-insights", name: "FPL-Core-Insights (olbauday)", url: "https://github.com/olbauday/FPL-Core-Insights", fields }],
    fields,
    agg: Object.fromEntries(fields.map((c) => [c, aggOf(c)])),
    empty_fields: empty,
    players,
    per_match: "/api/kstats?player={id}",
  });
  return { at: Date.now(), seasonDoc, pm };
}

let CACHE = null, INFLIGHT = null;
async function data() {
  if (CACHE && Date.now() - CACHE.at < TTL_MS) return CACHE;
  if (!INFLIGHT) INFLIGHT = build().then((d) => (CACHE = d)).finally(() => (INFLIGHT = null));
  try { return await INFLIGHT; }
  catch (e) { if (CACHE) return CACHE; throw e; } // keep serving the last good copy if a refresh fails
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  let q;
  try { q = new URL(req.url, "http://x").searchParams; } catch (_) { q = new URLSearchParams(); }
  const mode = q.get("mode"), player = q.get("player");
  if (mode !== "season" && !/^\d{1,4}$/.test(player || "")) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "bad_request" }));
  }
  try {
    const d = await data();
    if (mode === "season") { res.statusCode = 200; res.setHeader("Cache-Control", EDGE); return res.end(d.seasonDoc); }
    const doc = d.pm.get(+player);
    res.setHeader("Cache-Control", EDGE);
    if (!doc) { res.statusCode = 404; return res.end(JSON.stringify({ error: "no_data" })); }
    res.statusCode = 200;
    return res.end(doc);
  } catch (e) {
    if (e instanceof RateLimited) {
      res.statusCode = 429;
      res.setHeader("Retry-After", "600");
      res.setHeader("Cache-Control", "public, s-maxage=600");
      return res.end(JSON.stringify({ error: "source_rate_limited" }));
    }
    res.statusCode = 502;
    res.setHeader("Cache-Control", "public, s-maxage=60");
    return res.end(JSON.stringify({ error: "source_unreachable" }));
  }
};
