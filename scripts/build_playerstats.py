#!/usr/bin/env python3
"""Build data/playerstats.json for the «إحصائيات الكنبة» tab.

Source #1 (only one so far): FPL-Core-Insights by olbauday — ONLY its raw CSV data files are downloaded
fresh from GitHub (no code from that repo is run). Premier League matches only (match_id contains "-prem-").
Players are mapped to FPL element ids through the FPL player `code` (players.csv player_code == bootstrap code).

Output (compact, extensible — another source just adds its fields to "sources"/"fields"):
  data/playerstats.json  {updated, gw, sources, fields:[csv column names], agg:{col: sum|pct|max}, empty_fields,
                          players:{"<fpl id>": [season values in `fields` order]}}
  data/pm/<fpl id>.json  {fields, gws:{"<gw>": [that GW's values]}, shot_fields, shots:{"<gw>": [[min,outcome,situation,body,xg,xgot,x,y]]}}
                         (shots.csv: x = metres from the goal line, y = % of pitch width; penalty spot = 11.5, 50)   (fetched by the site on demand; double GWs combined)
Usage: python3 scripts/build_playerstats.py [--season 2026-2027] [--out data/playerstats.json]
Stops on any HTTP 429 (no retry).
"""
import argparse, csv, io, json, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timezone
from pathlib import Path

RAW = "https://raw.githubusercontent.com/olbauday/FPL-Core-Insights/main/data/{season}/"
FPL = "https://fantasy.premierleague.com/api/bootstrap-static/"
UA = {"User-Agent": "modareb-elkanba-fpl (stats build)"}

# Every numeric column of playermatchstats.csv is kept under its own CSV name (so nothing is dropped and new
# columns from the source flow through automatically). Columns that are empty for every player all season are
# dropped and listed in "empty_fields" (the source doesn't fill them, so showing 0 would be misleading).
SKIP = {"player_id", "match_id", "start_min", "finish_min"}
MAXED = {"top_speed"}                      # season value = best match
def agg_of(col):
    return "pct" if col.endswith("_percent") else "max" if col in MAXED else "sum"
FLOATY = ("xg", "xa", "xgot", "goals_prevented", "xgot_faced", "_percent", "distance", "top_speed")

class RateLimited(Exception):
    pass


def get(url, binary=False):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise RateLimited(url)
        if e.code == 404:
            return None
        raise
    return data if binary else data.decode("utf-8-sig")


def rows(text):
    return list(csv.DictReader(io.StringIO(text))) if text else []


def num(v, f):
    if v in (None, "", "nan", "None"):
        return 0.0
    try:
        return float(v)
    except ValueError:
        return 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", default="2026-2027")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "data" / "playerstats.json"))
    a = ap.parse_args()
    base = RAW.format(season=a.season)

    bs = json.loads(get(FPL))
    code2id = {e["code"]: e["id"] for e in bs["elements"]}
    last_gw = max([e["id"] for e in bs["events"] if e["finished"] or e["is_current"]] or [1])

    players = rows(get(base + "players.csv"))
    src2fpl = {}
    for p in players:
        try:
            c = int(float(p["player_code"]))
        except (KeyError, ValueError):
            continue
        if c in code2id:
            src2fpl[str(p["player_id"]).split(".")[0]] = code2id[c]

    cols, raw, data_gw, unmapped = None, {}, 0, set()   # raw[fid][gw] = list of match rows
    shots = {}   # shots[fid][gw] = [[minute, outcome, situation, body, xg, xgot, x_m_from_goal, y_pct_width], ...]
    for gw in range(1, last_gw + 1):
        pm = rows(get(base + urllib.parse.quote(f"By Gameweek/GW{gw}/playermatchstats.csv")))
        time.sleep(0.3)
        for r in pm:
            if "-prem-" not in (r.get("match_id") or ""):
                continue
            if cols is None:
                cols = [c for c in r.keys() if c not in SKIP]
            fid = src2fpl.get(str(r.get("player_id", "")).split(".")[0])
            if fid is None:
                unmapped.add(r.get("player_id"))
                continue
            if num(r.get("minutes_played"), 0) <= 0:
                continue
            raw.setdefault(fid, {}).setdefault(gw, []).append(r)
            data_gw = max(data_gw, gw)
        for r in rows(get(base + urllib.parse.quote(f"By Gameweek/GW{gw}/shots.csv"))):
            if "-prem-" not in (r.get("match_id") or ""):
                continue
            fid = src2fpl.get(str(r.get("player_id", "")).split(".")[0])
            if fid is None:
                continue
            mn = int(num(r.get("minute"), 0)); add = int(num(r.get("added_time"), 0))
            shots.setdefault(fid, {}).setdefault(gw, []).append([
                f"{mn}+{add}" if add else str(mn), r.get("outcome") or "", r.get("situation") or "", r.get("body_part") or "",
                round(num(r.get("xg"), 1), 3), round(num(r.get("xgot"), 1), 3), round(num(r.get("start_x"), 1), 1), round(num(r.get("start_y"), 1), 1)])
        time.sleep(0.3)
    if cols is None:
        sys.exit("no Premier League rows found")

    def combine(rs):
        out, mins = [], sum(num(r.get("minutes_played"), 0) for r in rs) or 1
        for c in cols:
            vals = [num(r.get(c), 0) for r in rs]
            a = agg_of(c)
            if a == "sum":
                out.append(sum(vals))
            elif a == "max":
                out.append(max(vals))
            else:  # minutes-weighted average of a per-match percentage (only matches where it was filled)
                pairs = [(num(r.get(c), 0), num(r.get("minutes_played"), 0)) for r in rs if r.get(c) not in ("", None, "nan")]
                w = sum(m for _, m in pairs)
                out.append(sum(v * m for v, m in pairs) / w if w else 0.0)
        return out

    season = {fid: combine([r for g in gws.values() for r in g]) for fid, gws in raw.items()}
    filled = [any(v[i] for v in season.values()) for i in range(len(cols))]
    keep = [i for i, f in enumerate(filled) if f]
    fields = [cols[i] for i in keep]
    empty = [cols[i] for i, f in enumerate(filled) if not f]

    def pack(arr):
        o = []
        for i in keep:
            v, c = arr[i], cols[i]
            o.append(round(v, 2) if any(t in c for t in FLOATY) else int(round(v)))
        return o

    out_dir = Path(a.out).parent
    pm_dir = out_dir / "pm"
    pm_dir.mkdir(parents=True, exist_ok=True)
    for f in pm_dir.glob("*.json"):
        f.unlink()
    for fid, gws in raw.items():
        doc = {"fields": fields, "gws": {str(g): pack(combine(rs)) for g, rs in gws.items()},
               "shot_fields": ["min", "outcome", "situation", "body", "xg", "xgot", "x", "y"],
               "shots": {str(g): v for g, v in shots.get(fid, {}).items()}}
        (pm_dir / f"{fid}.json").write_text(json.dumps(doc, separators=(",", ":")))
    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gw": data_gw,
        "sources": [{"id": "fpl-core-insights", "name": "FPL-Core-Insights (olbauday)",
                     "url": "https://github.com/olbauday/FPL-Core-Insights", "fields": fields}],
        "fields": fields,
        "agg": {c: agg_of(c) for c in fields},
        "empty_fields": empty,
        "players": {str(k): pack(v) for k, v in season.items()},
        "per_match": "data/pm/{id}.json",
    }
    Path(a.out).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {a.out}: {len(out['players'])} players, {len(fields)} fields, data through GW{data_gw}, "
          f"{Path(a.out).stat().st_size // 1024} KB; per-match files in {pm_dir}; empty in source: {empty}; unmapped: {len(unmapped)}")


if __name__ == "__main__":
    try:
        main()
    except RateLimited as e:
        print("HTTP 429 — stopping, no retry:", e, file=sys.stderr)
        sys.exit(2)
