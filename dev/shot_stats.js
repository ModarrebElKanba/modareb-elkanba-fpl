// Screenshots of the «إحصائيات الكنبة» tab (not deployed). Usage: node dev/shot_stats.js <outDir> [lang]
const { chromium } = require("/opt/muse/assets/spaces/ts-runtime/dist/node_modules/playwright-core");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
(async () => {
  const [out, lang] = process.argv.slice(2);
  fs.mkdirSync(out, { recursive: true });
  const P = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
  const sha = crypto.createHash("sha256").update(fs.readFileSync(P)).digest("hex");
  const b = await chromium.launch({ executablePath: "/opt/meta-chromium/chrome", args: ["--no-sandbox", `--hatch-webgl-allowed-domains-file=${P}`, `--hatch-webgl-allowed-domains-sha256=${sha}`] });
  const pg = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const ROOT = path.join(__dirname, "..");
  await pg.route("https://app.test/**", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith("/api/")) {
      const r = await fetch("http://localhost:3000" + u.pathname + u.search);
      return route.fulfill({ status: r.status, contentType: "application/json", body: await r.text() });
    }
    const f = path.join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
    const ct = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" }[path.extname(f)];
    try { return route.fulfill({ status: 200, contentType: ct, body: fs.readFileSync(f) }); } catch (_) { return route.fulfill({ status: 404, body: "" }); }
  });
  await pg.route(/resources\.premierleague\.com|fonts\.(googleapis|gstatic)\.com/, async (route) => {
    try { const r = await fetch(route.request().url()); const buf = Buffer.from(await r.arrayBuffer()); return route.fulfill({ status: r.status, contentType: r.headers.get("content-type") || "", body: buf }); }
    catch (_) { return route.fulfill({ status: 404, body: "" }); }
  });
  pg.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text()); });
  pg.on("pageerror", (e) => console.log("pageerror:", e.message));
  await pg.goto("https://app.test/" + (lang === "en" ? "?lang=en" : "") + "#/stats", { waitUntil: "load", timeout: 60000 });
  await pg.waitForSelector(".ps-card", { timeout: 60000 });
  await pg.waitForTimeout(1500);
  const names = { 4: "fwd", 3: "mid", 2: "def", 1: "gk" };
  for (const p of [4, 3, 2, 1]) {
    await pg.click(`[data-pos="${p}"]`); await pg.waitForTimeout(800);
    await pg.evaluate(() => window.scrollTo(0, document.querySelector(".ps-head").offsetTop - 10));
    await pg.screenshot({ path: path.join(out, `list-${names[p]}${lang === "en" ? "-en" : ""}.png`) });
    const txt = await pg.evaluate(() => [...document.querySelectorAll(".ps-card")].slice(0, 3).map((c) => c.innerText.replace(/\s+/g, " ")).join("\n"));
    console.log(names[p], "\n" + txt);
  }
  // Haaland's player page
  await pg.click('[data-pos="4"]'); await pg.waitForTimeout(500);
  await pg.fill("#psSearch", "Haaland"); await pg.waitForTimeout(900);
  await pg.click(".ps-card");
  await pg.waitForSelector(".mc, .sheet-body .err", { timeout: 60000 }); await pg.waitForTimeout(1500);
  const sb = ".sheet-body";
  await pg.screenshot({ path: path.join(out, `haaland-1-top${lang === "en" ? "-en" : ""}.png`) });
  const shotAt = async (sel, name) => { await pg.evaluate(([sb, sel]) => { const b = document.querySelector(sb), n = b.querySelector(sel); if (n) b.scrollTop += n.getBoundingClientRect().top - b.getBoundingClientRect().top - 12; }, [sb, sel]); await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(out, name + (lang === "en" ? "-en" : "") + ".png") }); };
  await shotAt(".ps-sec:nth-of-type(2)", "haaland-2-stats");
  await shotAt(".mc-list", "haaland-3-last3");
  await shotAt(".fc", "haaland-4-next3");
  const more = await pg.$("#ppMore");
  if (more) { await more.click(); await pg.waitForTimeout(400); await shotAt("#ppMore", "haaland-5-more"); }
  await pg.evaluate(() => { const d = document.querySelector(".mc .mc-all"); if (d) d.open = true; });
  await shotAt(".mc .mc-all", "haaland-6-match-all");
  await shotAt(".sheet-body > details.ps-sec .smap", "haaland-7-shotmap");
  await shotAt(".mc .smap", "haaland-8-match-shots");
  console.log(await pg.evaluate(() => document.querySelector(".sheet-body").innerText.slice(0, 2500)));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
