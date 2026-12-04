// Vercel serverless proxy for ESPN's public (unofficial, keyless) soccer API — secondary source for LIVE shots /
// shots on target and per-shot details. Main stats source stays FPL-Core-Insights (data/playerstats.json).
// Usage: /api/espn?date=YYYYMMDD  -> compact JSON for all Premier League matches that day (started or finished).
// Polite: one scoreboard call + one summary call per started match, all shared through the edge cache
// (30 s while a match is live, 6 h once every match that day is finished). Any 429/403 -> stop, no retries.
const BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/";
const UA = { "User-Agent": "Mozilla/5.0 (modareb-elkanba-fpl)", Accept: "application/json" };
const STAT_KEYS = { totalShots: "sh", shotsOnTarget: "sot", totalGoals: "g", goalAssists: "a", saves: "sv", shotsFaced: "sf",
  goalsConceded: "gc", foulsCommitted: "fc", foulsSuffered: "fs", yellowCards: "yc", redCards: "rc", ownGoals: "og", offsides: "off" };
const SHOT_TYPES = { goal: "goal", "shot-on-target": "on", "shot-off-target": "off", "shot-blocked": "blk", "shot-hit-woodwork": "post" };

class Stop extends Error {}
async function get(path) {
  const r = await fetch(BASE + path, { headers: UA });
  if (r.status === 429 || r.status === 403) throw new Stop(String(r.status));
  if (!r.ok) throw new Error("upstream_" + r.status);
  return r.json();
}

function parseShot(c) {
  const type = SHOT_TYPES[c.play && c.play.type && c.play.type.type];
  if (!type) return null;
  const t = String(c.text || "");
  const m = t.match(/(?:Goal!.*?\.\s|Attempt \w+\.\s)(.+?) \((.+?)\)/);
  if (!m) return null;
  const body = /header/i.test(t) ? "head" : /left footed/i.test(t) ? "left" : /right footed/i.test(t) ? "right" : "";
  const loc = /outside the box/i.test(t) ? "out" : /six yard box/i.test(t) ? "six" : /box|penalty/i.test(t) ? "in" : "";
  const ast = (t.match(/Assisted by (.+?)(?: with| following|\.|$)/) || [])[1] || "";
  return { m: (c.time && c.time.displayValue) || "", t: type, n: m[1], team: m[2], body, loc, pen: /penalty/i.test(t) ? 1 : 0, ast };
}

function compact(ev, sum) {
  const comp = ev.competitions[0];
  const teams = comp.competitors.map((t) => ({ ha: t.homeAway, abbr: t.team.abbreviation, name: t.team.displayName, score: t.score }));
  const players = [];
  (sum.rosters || []).forEach((r) => {
    (r.roster || []).forEach((p) => {
      const o = { abbr: r.team.abbreviation, n: p.athlete && p.athlete.displayName, j: p.jersey, st: p.starter ? 1 : 0, in: p.subbedIn ? 1 : 0 };
      let app = 1;
      (p.stats || []).forEach((s) => { if (s.name === "appearances") app = s.value; const k = STAT_KEYS[s.name]; if (k) o[k] = s.value; });
      // sanity: drop obviously wrong shot values instead of showing them
      if (o.sh != null && (o.sh < 0 || o.sh > 15 || (o.sot != null && o.sot > o.sh) || (o.g != null && o.g > o.sh + (o.og || 0)))) { delete o.sh; delete o.sot; }
      if (!app) return; // unused substitute
      players.push(o);
    });
  });
  const shots = (sum.commentary || []).map(parseShot).filter(Boolean);
  return { id: ev.id, date: ev.date, state: ev.status.type.state, clock: ev.status.displayClock, teams, players, shots };
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  let date = "";
  try { date = new URL(req.url, "http://x").searchParams.get("date") || ""; } catch (_) {}
  if (!/^20\d{6}$/.test(date)) { res.statusCode = 400; return res.end(JSON.stringify({ error: "bad_date" })); }
  try {
    const sb = await get(`scoreboard?dates=${date}`);
    const evs = (sb.events || []).filter((e) => e.status && e.status.type && e.status.type.state !== "pre");
    const out = [];
    for (const ev of evs) { // one at a time — gentle on ESPN
      const sum = await get(`summary?event=${ev.id}`);
      out.push(compact(ev, sum));
    }
    const live = out.some((e) => e.state === "in");
    const allDone = (sb.events || []).length > 0 && (sb.events || []).every((e) => e.status.type.state === "post");
    const ttl = live ? 30 : allDone ? 21600 : 120;
    res.statusCode = 200;
    res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${live ? 30 : 600}`);
    return res.end(JSON.stringify({ date, source: "ESPN", events: out }));
  } catch (e) {
    if (e instanceof Stop) {
      res.statusCode = 429;
      res.setHeader("Retry-After", "300");
      res.setHeader("Cache-Control", "public, s-maxage=300");
      return res.end(JSON.stringify({ error: "espn_blocked_" + e.message }));
    }
    res.statusCode = 502;
    res.setHeader("Cache-Control", "public, s-maxage=60");
    return res.end(JSON.stringify({ error: "espn_unreachable" }));
  }
};
