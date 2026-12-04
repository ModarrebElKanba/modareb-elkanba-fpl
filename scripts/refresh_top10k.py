#!/usr/bin/env python3
"""Auto-refresh the top-10k sample once per gameweek.

1. One bootstrap-static call: current GW + its deadline.
2. If data/top10k.json is already for that GW, or the deadline passed less than
   --min-after minutes ago -> nothing to do (exit 0).
3. Make sure GitHub main still has the same data/top10k.json we have locally
   (blob SHA compare); if someone else changed it -> stop, push nothing.
4. Re-sample with scripts/top10k.py (polite, stops on 429, no retries).
5. With --push: push ONLY data/top10k.json to main via the Muse GitHub connector
   (`github push-files`, needs the normal write approval) and append the confirmed
   commit to the adjacent sync record.

Live top-10k points are computed in the browser, so one run per GW is enough.
Exit codes: 0 ok/nothing to do, 2 FPL 429 (stop for this run), 3 sample too small,
4 remote diverged, 5 push failed/unconfirmed.
"""
import argparse, datetime, hashlib, json, os, re, subprocess, sys, tempfile, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", "top10k.json")
REL = "data/top10k.json"
SYNC = ROOT.rstrip("/") + ".muse-github-snapshot-sync.json"
OWNER, REPO, BRANCH = "ModarrebElKanba", "modareb-elkanba-fpl", "main"
GH = "/opt/hatch/bin/github"

ap = argparse.ArgumentParser()
ap.add_argument("--push", action="store_true")
ap.add_argument("--min-after", type=int, default=30, help="minutes after the deadline before sampling")
ap.add_argument("--force", action="store_true", help="re-sample even if the stored GW is current")
A = ap.parse_args()


def log(*a):
    print(datetime.datetime.now().strftime("%F %T"), *a, flush=True)


def blob_sha(path):
    d = open(path, "rb").read()
    return hashlib.sha1(b"blob %d\0" % len(d) + d).hexdigest()


def gh_read(name, args):
    r = subprocess.run([GH, "call-read-tool", "--name", name, "--arguments-json", json.dumps(args)], capture_output=True, text=True, timeout=120)
    return r.stdout


try:
    bs = json.load(urllib.request.urlopen(urllib.request.Request(
        "https://fantasy.premierleague.com/api/bootstrap-static/", headers={"User-Agent": "Mozilla/5.0 (modareb-elkanba-fpl top10k)"}), timeout=30))
except urllib.error.HTTPError as e:
    if e.code == 429:
        log("FPL 429 on bootstrap — stop, no retry"); sys.exit(2)
    raise
cur = next((e for e in bs["events"] if e["is_current"]), None)
if not cur:
    log("no current GW (pre-season) — nothing to do"); sys.exit(0)
stored = json.load(open(DATA)).get("gw") if os.path.exists(DATA) else None
dl = datetime.datetime.fromisoformat(cur["deadline_time"].replace("Z", "+00:00"))
now = datetime.datetime.now(datetime.timezone.utc)
log(f"current GW {cur['id']}, deadline {dl:%F %H:%M}Z, stored GW {stored}")
if not A.force and stored is not None and stored >= cur["id"]:
    log("top10k.json already up to date — nothing to do"); sys.exit(0)
if (now - dl).total_seconds() < A.min_after * 60:
    log(f"deadline passed less than {A.min_after} min ago — wait"); sys.exit(0)

if A.push and os.path.exists(DATA):
    out = gh_read("get_file_contents", {"owner": OWNER, "repo": REPO, "path": REL, "ref": BRANCH})
    m = re.search(r"SHA: ([0-9a-f]{40})", out)
    if not m:
        log("could not read remote data/top10k.json — stop, push nothing"); sys.exit(4)
    if m.group(1) != blob_sha(DATA):
        log("remote data/top10k.json differs from local copy (someone else changed it) — stop"); sys.exit(4)

backup = DATA + ".prev"
if os.path.exists(DATA):
    open(backup, "wb").write(open(DATA, "rb").read())
r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "top10k.py")])
if r.returncode != 0:
    log(f"top10k.py exit {r.returncode} — nothing pushed"); sys.exit(r.returncode)
new = json.load(open(DATA))
log(f"sampled GW {new['gw']}: {new['sample']} teams, avg {new['avg_points']}, entries {len(new.get('entries', []))}")
if not A.push:
    sys.exit(0)

fd, pf = tempfile.mkstemp(prefix="t10paths-"); os.write(fd, (REL + "\0").encode()); os.close(fd)
msg = f"top-10k sample GW{new['gw']} ({new['sample']} teams, {new['updated']})"
p = subprocess.run([GH, "push-files", "--owner", OWNER, "--repo", REPO, "--branch", BRANCH, "--message", msg,
                    "--source-dir", ROOT, "--paths-file", pf], capture_output=True, text=True, timeout=300)
os.unlink(pf)
print(p.stdout[-1500:]); print(p.stderr[-800:], file=sys.stderr)
shas = re.findall(r'"sha\\?"\s*:\s*\\?"([0-9a-f]{40})', p.stdout)
if p.returncode != 0 or '"ok":true' not in p.stdout.replace(" ", "") or not shas:
    log("push failed or unconfirmed — record NOT advanced; check main before trying again"); sys.exit(5)
sha = shas[0]
rec = json.load(open(SYNC)) if os.path.exists(SYNC) else []
rec.append({"owner": OWNER, "repo": REPO, "branch": BRANCH, "source_dir": ROOT, "commit_sha": sha, "paths": [REL]})
tmp = SYNC + ".tmp-" + str(os.getpid())
json.dump(rec, open(tmp, "w"), indent=2); os.replace(tmp, SYNC)
log(f"pushed https://github.com/{OWNER}/{REPO}/commit/{sha}")
