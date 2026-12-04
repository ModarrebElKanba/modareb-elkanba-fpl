// Screenshot helper (not deployed). Usage: node dev/shot.js <url> <out.png> [clickSelector]
const { chromium } = require("/opt/muse/assets/spaces/ts-runtime/dist/node_modules/playwright-core");
const fs = require("fs"), crypto = require("crypto");
(async () => {
  const [url, out, click] = process.argv.slice(2);
  const P = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
  const sha = crypto.createHash("sha256").update(fs.readFileSync(P)).digest("hex");
  const b = await chromium.launch({ executablePath: "/opt/meta-chromium/chrome", args: ["--no-sandbox", `--hatch-webgl-allowed-domains-file=${P}`, `--hatch-webgl-allowed-domains-sha256=${sha}`] });
  const pg = await b.newPage({ viewport: { width: 375, height: +(process.env.VH||844) }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const ROOT = require("path").join(__dirname, "..");
  await pg.route("https://app.test/**", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/api/fpl" || u.pathname === "/api/espn") {
      const r = await fetch("http://localhost:3000" + u.pathname + u.search);
      return route.fulfill({ status: r.status, contentType: "application/json", body: await r.text() });
    }
    const f = require("path").join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
    const ct = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" }[require("path").extname(f)];
    try { return route.fulfill({ status: 200, contentType: ct, body: fs.readFileSync(f) }); } catch (_) { return route.fulfill({ status: 404, body: "" }); }
  });
  pg.on("console", (m) => console.log("console:", m.type(), m.text()));
  await pg.goto(url, { waitUntil: "load", timeout: 60000 });
  await pg.waitForSelector("#dash:not([hidden])", { timeout: 60000 });
  if (click) {
    await pg.click(click);
    await pg.waitForTimeout(600);
    const m = await pg.evaluate(() => { const b = document.querySelector(".sheet-body"); return { sh: b.scrollHeight, ch: b.clientHeight }; });
    console.log("sheet body", JSON.stringify(m));
    await pg.screenshot({ path: out.replace(".png", "-top.png") });
    await pg.evaluate(() => { const b = document.querySelector(".sheet-body"); b.scrollTop = b.scrollHeight; });
    await pg.waitForTimeout(300);
    await pg.screenshot({ path: out });
  } else {
    await pg.screenshot({ path: out, fullPage: true });
  }
  const txt = await pg.evaluate(() => document.querySelector("#dash").innerText.slice(0, 1500));
  console.log(txt);
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
