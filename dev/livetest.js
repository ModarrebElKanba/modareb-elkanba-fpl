// Live-refresh test helper (not deployed). Usage: node dev/livetest.js <hash> <out.png> [lang] [fakeLive] [waitSec]
const { chromium } = require("/opt/muse/assets/spaces/ts-runtime/dist/node_modules/playwright-core");
const fs = require("fs"), crypto = require("crypto"), path = require("path");
(async () => {
  const [hash, out, lang = "ar", fakeLive = "0", waitSec = "0"] = process.argv.slice(2);
  const P = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
  const sha = crypto.createHash("sha256").update(fs.readFileSync(P)).digest("hex");
  const b = await chromium.launch({ executablePath: "/opt/meta-chromium/chrome", args: ["--no-sandbox", `--hatch-webgl-allowed-domains-file=${P}`, `--hatch-webgl-allowed-domains-sha256=${sha}`] });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(([l]) => { localStorage.setItem("mk_lang", l); localStorage.setItem("mk_fpl_team_id", "4527390"); }, [lang]);
  const pg = await ctx.newPage();
  const ROOT = path.join(__dirname, "..");
  const calls = [];
  await pg.route("https://app.test/**", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/api/fpl") {
      calls.push([Date.now(), u.searchParams.get("p")]);
      const r = await fetch("http://localhost:3000" + u.pathname + u.search);
      let body = await r.text();
      if (fakeLive === "1" && u.searchParams.get("p") === "fixtures/") {
        const fx = JSON.parse(body);
        const f = fx.find((x) => x.event === 13 && x.started); // pretend the last GW13 match is still being played
        const last = fx.filter((x) => x.event === 13).sort((a, b) => a.kickoff_time < b.kickoff_time ? 1 : -1)[0];
        last.finished = false; last.finished_provisional = false; last.started = true;
        body = JSON.stringify(fx);
      }
      return route.fulfill({ status: r.status, contentType: "application/json", body });
    }
    const f = path.join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
    const ct = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" }[path.extname(f)];
    try { return route.fulfill({ status: 200, contentType: ct, body: fs.readFileSync(f) }); } catch (_) { return route.fulfill({ status: 404, body: "" }); }
  });
  const errs = [];
  pg.on("pageerror", (e) => errs.push(String(e)));
  pg.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await pg.goto("https://app.test/" + (lang === "en" ? "?lang=en" : "") + hash, { waitUntil: "load", timeout: 60000 });
  await pg.waitForTimeout(6000);
  const t0 = Date.now();
  if (+waitSec) await pg.waitForTimeout(+waitSec * 1000);
  await pg.screenshot({ path: out, fullPage: true });
  const info = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, txt: document.body.innerText }));
  const after = calls.filter((c) => c[0] >= t0).map((c) => c[1]);
  const count = (k) => after.filter((p) => p.startsWith(k)).length;
  console.log(JSON.stringify({ sideways: info.sw > info.cw, during_wait: { live: count("event/"), fixtures: count("fixtures/"), bootstrap: count("bootstrap"), picks: after.filter((p) => p.includes("/picks/")).length }, errs }));
  const t = info.txt;
  const grab = (re) => (t.match(re) || [""])[0];
  console.log(grab(/(آخر تحديث|Updated)[^\n]{0,30}/));
  const i = t.search(/توب 10 آلاف|Top 10k/); if (i >= 0) console.log(t.slice(i, i + 420));
  const j = t.search(/الأسعار بتتغير|Prices change/); if (j >= 0) console.log(t.slice(j - 60, j + 160));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
