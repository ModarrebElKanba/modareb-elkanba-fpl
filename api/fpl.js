// Vercel serverless proxy for the official FPL API (which sends no CORS headers).
// Usage: /api/fpl?p=bootstrap-static/   (only whitelisted read-only paths are allowed)
const BASE = "https://fantasy.premierleague.com/api/";

// [regex, CDN cache seconds]
// [regex, CDN cache seconds, stale-while-revalidate seconds]
// Live-moving data is cached only ~15-20s at the edge so every visitor shares one upstream call per window.
const ROUTES = [
  [/^bootstrap-static\/$/, 60, 60],
  [/^fixtures\/$/, 15, 10],
  [/^entry\/\d{1,10}\/$/, 60, 60],
  [/^entry\/\d{1,10}\/history\/$/, 120, 120],
  [/^entry\/\d{1,10}\/event\/\d{1,2}\/picks\/$/, 20, 20],
  [/^event\/\d{1,2}\/live\/$/, 15, 10],
  [/^leagues-classic\/\d{1,9}\/standings\/\?page_standings=\d{1,5}$/, 20, 20],
  [/^leagues-h2h\/\d{1,9}\/standings\/\?page_standings=\d{1,5}$/, 20, 20],
  [/^element-summary\/\d{1,4}\/$/, 300, 300],
];

module.exports = async function handler(req, res) {
  let p = "";
  try {
    p = new URL(req.url, "http://x").searchParams.get("p") || "";
  } catch (_) {}
  const route = ROUTES.find(([re]) => re.test(p));
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!route) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "bad_path" }));
  }
  const ttl = route[1], swr = route[2];
  try {
    const r = await fetch(BASE + p, {
      headers: { "User-Agent": "Mozilla/5.0 (modareb-elkanba-fpl)", Accept: "application/json" },
    });
    if (r.status === 429) {
      // Never retry-loop: tell the client to back off.
      res.statusCode = 429;
      res.setHeader("Retry-After", "60");
      res.setHeader("Cache-Control", "public, s-maxage=30");
      return res.end(JSON.stringify({ error: "rate_limited" }));
    }
    if (r.status === 404) {
      res.statusCode = 404;
      res.setHeader("Cache-Control", "public, s-maxage=60");
      return res.end(JSON.stringify({ error: "not_found" }));
    }
    if (!r.ok) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: "upstream_" + r.status }));
    }
    const body = await r.text();
    res.statusCode = 200;
    res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${swr}`);
    return res.end(body);
  } catch (e) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: "upstream_unreachable" }));
  }
};
