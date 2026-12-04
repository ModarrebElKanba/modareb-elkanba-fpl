#!/usr/bin/env python3
"""Precompute «توب 10 آلاف» stats -> data/top10k.json
Samples every Nth entry of the top 10,000 of the Overall league (314), fetches their picks
for the current GW politely (one request at a time, small delay) and STOPS on any HTTP 429
(no retries). Usage: python3 scripts/top10k.py [--step 5] [--delay 0.3]
Run once per GW ~30+ min after the deadline (scripts/refresh_top10k.sh does this automatically).
The browser computes the live top-10k average from "entries" + event/live, so no re-run is needed for final points."""
import json, time, sys, os, urllib.request, urllib.error, collections, datetime, argparse
ap = argparse.ArgumentParser(); ap.add_argument("--step", type=int, default=5); ap.add_argument("--delay", type=float, default=0.3)
A = ap.parse_args()
H = {"User-Agent": "Mozilla/5.0 (modareb-elkanba-fpl top10k)"}
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "top10k.json")
class Stop(Exception): pass
CHIP = {"bboost": 1, "3xc": 2, "freehit": 3, "wildcard": 4, "manager": 5}
def get(u):
    for i in range(2):  # one extra try only for network errors, never for 429
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=20))
        except urllib.error.HTTPError as e:
            if e.code == 429: raise Stop("429 from FPL — stopped, no retry")
            if e.code == 404: return None
            time.sleep(2)
        except Exception:
            time.sleep(2)
    return None
B = "https://fantasy.premierleague.com/api/"
try:
    bs = get(B + "bootstrap-static/")
    cur = next(e for e in bs["events"] if e["is_current"])
    gw = cur["id"]
    ids = []
    for p in range(1, 201):
        d = get(f"{B}leagues-classic/314/standings/?page_standings={p}")
        if d: ids += [r["entry"] for r in d["standings"]["results"]]
        time.sleep(A.delay)
    sample = ids[:10000][::A.step]
    n = 0; pts = []; net = []; rows = []; cap = collections.Counter(); own = collections.Counter(); xi = collections.Counter(); eo = collections.Counter(); chips = collections.Counter()
    for i, e in enumerate(sample):
        d = get(f"{B}entry/{e}/event/{gw}/picks/")
        time.sleep(A.delay)
        if not d or not d.get("picks"): continue
        n += 1
        eh = d.get("entry_history") or {}
        pts.append(eh.get("points", 0)); net.append(eh.get("points", 0) - eh.get("event_transfers_cost", 0))
        if d.get("active_chip"): chips[d["active_chip"]] += 1
        # compact picks for live top-10k points in the browser: [15 element ids in position order, captain idx, vice idx, chip, hit]
        ps = sorted(d["picks"], key=lambda x: x["position"])
        ci = next((i for i, x in enumerate(ps) if x["is_captain"]), -1)
        vi = next((i for i, x in enumerate(ps) if x["is_vice_captain"]), -1)
        rows.append([[x["element"] for x in ps], ci, vi, CHIP.get(d.get("active_chip"), 0), eh.get("event_transfers_cost", 0)])
        for x in d["picks"]:
            own[x["element"]] += 1
            if x["position"] <= 11: xi[x["element"]] += 1
            eo[x["element"]] += x["multiplier"]
            if x["is_captain"]: cap[x["element"]] += 1
        if i % 200 == 0: print(i, n, flush=True)
except Stop as s:
    print(str(s), file=sys.stderr); sys.exit(2)
if n < 500:
    print(f"only {n} teams sampled — not writing", file=sys.stderr); sys.exit(3)
names = {e["id"]: e["web_name"] for e in bs["elements"]}
pc = lambda c: round(100 * c / n, 1)
res = {
    "gw": gw, "updated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="minutes"),
    "sample": n, "of": min(len(ids), 10000), "step": A.step,
    "avg_points": round(sum(pts) / n, 1), "avg_points_after_hits": round(sum(net) / n, 1),
    "chips": {k: pc(v) for k, v in chips.items()},
    "captains": [{"id": k, "name": names.get(k), "pct": pc(v)} for k, v in cap.most_common(5)],
    "ownership": {str(k): pc(v) for k, v in own.items() if pc(v) >= 0.1},
    "eo": {str(k): pc(v) for k, v in eo.items() if pc(v) >= 0.1},
    "chip_codes": {str(v): k for k, v in CHIP.items()},
    "entries": rows,
}
json.dump(res, open(OUT + ".tmp", "w"), ensure_ascii=False, separators=(",", ":"))
os.replace(OUT + ".tmp", OUT)
print("wrote", OUT, n, res["avg_points"], res["captains"])
