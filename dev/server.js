// Local dev server: serves the static site and emulates the Vercel /api/fpl, /api/espn and /api/kstats functions.
// Run: node dev/server.js  -> http://localhost:3000
const http = require("http");
const fs = require("fs");
const path = require("path");
const handler = require("../api/fpl.js");
const espn = require("../api/espn.js");
const kstats = require("../api/kstats.js");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/fpl") return handler(req, res);
    if (url.pathname === "/api/espn") return espn(req, res);
    if (url.pathname === "/api/kstats") return kstats(req, res);
    let file = url.pathname === "/" ? "/index.html" : url.pathname;
    file = path.normalize(path.join(ROOT, file));
    if (!file.startsWith(ROOT) || file.includes(`${path.sep}dev${path.sep}`) || file.includes(`${path.sep}api${path.sep}`)) {
      res.statusCode = 404;
      return res.end("not found");
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.statusCode = 404;
        return res.end("not found");
      }
      res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
      res.end(data);
    });
  })
  .listen(process.env.PORT || 3000, () => console.log("dev server on http://localhost:" + (process.env.PORT || 3000)));
