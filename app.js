/* مساعد الفانتازي — مدرب الكنبة (public version)
   All FPL data comes through /api/fpl (a small proxy, because the FPL API has no CORS).
   Predictions are a simple approximate expected-points model (form/rate, minutes,
   chance of playing, fixture strength from a Poisson team model). */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const POS = { 1: ["GK", "حارس"], 2: ["DEF", "دفاع"], 3: ["MID", "وسط"], 4: ["FWD", "هجوم"] };
  const LS_KEY = "mk_fpl_team_id";
  const STAT_AR = {
    minutes: "دقايق", goals_scored: "أهداف", assists: "أسيست", clean_sheets: "كلين شيت",
    goals_conceded: "أهداف عليه", own_goals: "جول في نفسه", penalties_saved: "صد جزاء",
    penalties_missed: "ضيّع جزاء", yellow_cards: "كارت أصفر", red_cards: "كارت أحمر",
    saves: "تصديات", bonus: "بونص", defensive_contribution: "مساهمة دفاعية",
  };
  const fmtDate = new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
    timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
  });
  const nf = new Intl.NumberFormat("en-US");

  let S = { bs: null, fx: null, teamId: null, model: null, view: null, timer: null, pausedUntil: 0, pk: {}, prevPts: {}, lastRefresh: 0, t10: null };

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clean = (s) => String(s ?? "").replace(/\uFFFD/g, "").trim();

  class ApiError extends Error { constructor(code) { super(code); this.code = code; } }
  async function api(p) {
    const r = await fetch("/api/fpl?p=" + encodeURIComponent(p));
    if (r.status === 429) throw new ApiError("rate");
    if (r.status === 404) throw new ApiError("notfound");
    if (!r.ok) throw new ApiError("down");
    return r.json();
  }

  /* ---------------- model ---------------- */
  function buildModel(bs, fx, gw0, horizon = 3) {
    const gws = []; for (let g = gw0; g < Math.min(gw0 + horizon, 39); g++) gws.push(g);
    const teams = bs.teams.map((t) => t.id);
    const done = fx.filter((f) => f.finished && f.team_h_score != null);
    const gf = {}, ga = {}, n = {};
    teams.forEach((t) => { gf[t] = 0; ga[t] = 0; n[t] = 0; });
    done.forEach((f) => {
      gf[f.team_h] += f.team_h_score; ga[f.team_h] += f.team_a_score; n[f.team_h]++;
      gf[f.team_a] += f.team_a_score; ga[f.team_a] += f.team_h_score; n[f.team_a]++;
    });
    const m = Math.max(done.length, 1);
    const avgH = done.reduce((a, f) => a + f.team_h_score, 0) / m || 1.5;
    const avgA = done.reduce((a, f) => a + f.team_a_score, 0) / m || 1.2;
    const avg = (avgH + avgA) / 2;
    const att = {}, dfn = {};
    teams.forEach((t) => { att[t] = ((gf[t] + 5 * avg) / (n[t] + 5)) / avg; dfn[t] = ((ga[t] + 5 * avg) / (n[t] + 5)) / avg; });
    const tf = {}; // `${team}-${gw}` -> [{xg, cs, opp, home, fdr, kickoff}]
    fx.forEach((f) => {
      if (!gws.includes(f.event)) return;
      const lh = avgH * att[f.team_h] * dfn[f.team_a], la = avgA * att[f.team_a] * dfn[f.team_h];
      (tf[f.team_h + "-" + f.event] ||= []).push({ xg: lh, cs: Math.exp(-la), opp: f.team_a, home: true, fdr: f.team_h_difficulty, kickoff: f.kickoff_time });
      (tf[f.team_a + "-" + f.event] ||= []).push({ xg: la, cs: Math.exp(-lh), opp: f.team_h, home: false, fdr: f.team_a_difficulty, kickoff: f.kickoff_time });
    });
    const baseXg = avg, baseCs = Math.exp(-avg);
    const els = bs.elements;
    const p90 = (e) => e.total_points / (Math.max(e.minutes, 1) / 90);
    const posMean = {};
    [1, 2, 3, 4].forEach((t) => {
      const xs = els.filter((e) => e.element_type === t && e.minutes > 450).map(p90);
      posMean[t] = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 3.5;
    });
    const K = 450, played = Math.max(gw0 - 1, 1);
    const xp = {};
    els.forEach((e) => {
      const p90s = (e.total_points + posMean[e.element_type] * K / 90) / ((e.minutes + K) / 90);
      let mpg = Math.min(e.minutes / played, 90);
      const ch = e.chance_of_playing_next_round == null ? 1 : e.chance_of_playing_next_round / 100;
      if (["i", "s", "u", "n"].includes(e.status) && e.chance_of_playing_next_round == null) mpg = 0;
      if (e.status === "u") mpg = 0;
      const per = gws.map((g, i) => {
        const xm = mpg * (i === 0 ? ch : 1);
        let pts = 0;
        (tf[e.team + "-" + g] || []).forEach(({ xg, cs }) => {
          let fac;
          if (e.element_type <= 2) fac = 0.5 + 0.5 * cs / baseCs;
          else if (e.element_type === 3) fac = 0.3 + 0.4 * xg / baseXg + 0.3 * cs / baseCs;
          else fac = 0.2 + 0.8 * xg / baseXg;
          pts += p90s * (xm / 90) * fac;
        });
        return pts;
      });
      // attacking expected points for the next GW (goals + assists only) -> used to rank captains
      const m90 = Math.max(e.minutes, 1) / 90;
      const xg90 = (parseFloat(e.expected_goals) || 0) / m90, xa90 = (parseFloat(e.expected_assists) || 0) / m90;
      const gPts = { 1: 10, 2: 6, 3: 5, 4: 4 }[e.element_type];
      const xm0 = mpg * ch;
      let att0 = 0;
      (tf[e.team + "-" + gws[0]] || []).forEach(({ xg }) => { att0 += (gPts * xg90 + 3 * xa90) * (xm0 / 90) * (xg / baseXg); });
      const next = per[0] || 0;
      xp[e.id] = { next, sum: per.reduce((a, b) => a + b, 0), per, att: att0, cap: (0.5 * next + 1.5 * att0) * (e.element_type === 2 ? 0.85 : 1) };
    });
    return { gws, tf, xp };
  }

  /* ---------------- helpers ---------------- */
  const el = (id) => S.bs.elements.find((e) => e.id === id);
  const team = (id) => S.bs.teams.find((t) => t.id === id);
  const short = (id) => team(id)?.short_name || "?";
  function fixtureFor(teamId, gw) { return S.fx.filter((f) => f.event === gw && (f.team_h === teamId || f.team_a === teamId)); }
  function oppText(teamId, gw) {
    const fl = S.model.tf[teamId + "-" + gw] || [];
    if (!fl.length) return "مفيش ماتش";
    return fl.map((f) => `${short(f.opp)} (${f.home ? "على ملعبه" : "بره"})`).join(" + ");
  }
  function fdrWord(fdr) { return fdr <= 2 ? "ماتش سهل" : fdr === 3 ? "ماتش متوسط" : fdr === 4 ? "ماتش صعب" : "ماتش صعب جداً"; }
  function statusInfo(e) {
    const ch = e.chance_of_playing_next_round;
    if (e.status === "a") return { cls: "", txt: "متاح ✅" };
    if (e.status === "d") return { cls: "warn", txt: `مشكوك فيه — فرصة لعبه ${ch ?? "?"}%` };
    if (e.status === "i") return { cls: "bad", txt: `مصاب${ch != null ? ` — فرصة لعبه ${ch}%` : ""}` };
    if (e.status === "s") return { cls: "bad", txt: "موقوف" };
    if (e.status === "n") return { cls: "bad", txt: "مش متاح (معار)" };
    return { cls: "bad", txt: "مش متاح" };
  }
  const shirt = (gk) => `<svg viewBox="0 0 44 40" aria-hidden="true"><path d="M14 2l-12 7 5 9 5-3v23h20V15l5 3 5-9-12-7c-1 4-4 6-8 6s-7-2-8-6z" fill="${gk ? "#ffcc4d" : "#2bd46f"}" stroke="#05210f" stroke-width="1.5"/><path d="M14 2c1 4 4 6 8 6s7-2 8-6" fill="none" stroke="#f3fff7" stroke-width="2"/></svg>`;
  const sofa = `<svg viewBox="0 0 60 40" aria-hidden="true"><rect x="10" y="16" width="40" height="12" rx="4" fill="#1f8f4e"/><rect x="4" y="12" width="10" height="20" rx="4" fill="#39ff88"/><rect x="46" y="12" width="10" height="20" rx="4" fill="#39ff88"/><rect x="14" y="8" width="32" height="12" rx="4" fill="#2bd46f"/><rect x="8" y="32" width="4" height="6" fill="#39ff88"/><rect x="48" y="32" width="4" height="6" fill="#39ff88"/></svg>`;
  const crown = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l-2-10-4.5 4L12 5l-2.5 7L5 8z" fill="currentColor"/><rect x="3" y="19" width="18" height="2" rx="1" fill="currentColor"/></svg>`;

  /* ---------------- load ---------------- */
  async function loadBase() {
    const fresh = S.bs && Date.now() - S.bsAt < 600000;
    const [bs, fx] = await Promise.all([fresh ? S.bs : api("bootstrap-static/"), api("fixtures/")]);
    if (!fresh) S.bsAt = Date.now();
    S.bs = bs; S.fx = fx;
    const next = bs.events.find((e) => e.is_next);
    S.model = buildModel(bs, fx, next ? next.id : 38);
  }

  /* ---------------- live data (points + provisional bonus) ---------------- */
  const curGw = () => S.bs.events.find((e) => e.is_current) || [...S.bs.events].reverse().find((e) => e.finished);
  const nextGw = () => S.bs.events.find((e) => e.is_next);
  const fxDone = (f) => f.finished || f.finished_provisional;
  function gwLiveNow() { // any match of the current GW being played right now
    const c = S.bs && curGw(); if (!c || !S.fx) return false;
    return S.fx.some((f) => f.event === c.id && f.started && !fxDone(f));
  }
  function provisionalBonus(gw) { // FPL adds bonus ~1h after a match; until then rank BPS like the official rule (ties share)
    const out = {};
    S.fx.filter((f) => f.event === gw && f.started).forEach((f) => {
      const st = (id) => (f.stats || []).find((s) => s.identifier === id);
      const bonus = st("bonus"), bps = st("bps");
      if (!bps || (bonus && (bonus.h.length || bonus.a.length))) return; // already confirmed
      const all = [...bps.h, ...bps.a].filter((x) => x.value > 0);
      all.forEach((x) => {
        const rank = 1 + all.filter((y) => y.value > x.value).length;
        const b = rank === 1 ? 3 : rank === 2 ? 2 : rank === 3 ? 1 : 0;
        if (b) out[x.element] = (out[x.element] || 0) + b;
      });
    });
    return out;
  }
  async function getLive(gw) {
    if (S.live && S.live.gw === gw && Date.now() - S.live.at < 45000) return S.live;
    const d = await api(`event/${gw}/live/`);
    const prov = provisionalBonus(gw), map = {};
    (d.elements || []).forEach((x) => { const pb = prov[x.id] || 0; map[x.id] = { lv: x, pts: x.stats.total_points + pb, mins: x.stats.minutes, provBonus: pb }; });
    S.live = { gw, at: Date.now(), map };
    return S.live;
  }

  async function fetchView(id) {
    await loadBase();
    const cur = curGw(), next = nextGw();
    if (!cur) throw new ApiError("nopicks");
    const [entry, picks, hist] = await Promise.all([
      api(`entry/${id}/`),
      api(`entry/${id}/event/${cur.id}/picks/`).catch((e) => { if (e.code === "notfound") return null; throw e; }),
      api(`entry/${id}/history/`).catch(() => null),
    ]);
    if (!picks) throw new ApiError("nopicks"); // team created after the current GW (next GW picks stay private until the deadline)
    const live = await getLive(cur.id);
    return compute(entry, picks, live, hist, cur, next);
  }

  async function loadTeam(id, { quiet, own } = {}) {
    if (Date.now() < S.pausedUntil) return;
    id = String(id);
    if (!quiet) { $("#loading").hidden = false; $("#entryErr").hidden = true; if (S.teamId !== id) { $("#dash").hidden = true; S.prevPts = {}; } }
    try {
      const view = await fetchView(id);
      if (S.teamId === id && S.view) S.prevPts = Object.fromEntries(S.view.squad.map((s) => [s.e.id, s.pts])); else S.prevPts = {};
      S.teamId = id;
      const saved = localStorage.getItem(LS_KEY);
      view.isOwn = own || !saved || saved === id;
      if (view.isOwn) {
        localStorage.setItem(LS_KEY, id);
        localStorage.setItem("mk_leagues", JSON.stringify(leagueList(view.entry).sort((a, b) => (a.league_type === "s") - (b.league_type === "s")).map((l) => ({ k: l.k, id: l.id, name: l.name }))));
      }
      S.view = view; S.lastRefresh = Date.now();
      render();
      $("#entry").classList.add("compact");
    } catch (e) {
      if (quiet) { if (e.code === "rate") S.pausedUntil = Date.now() + 120000; return; }
      $("#entryErr").textContent = apiMsg(e); $("#entryErr").hidden = false;
      if (e.code === "rate") S.pausedUntil = Date.now() + 60000;
    } finally {
      $("#loading").hidden = true;
    }
  }

  function apiMsg(e) {
    return {
      notfound: "الرقم ده مش لاقيينله فريق 🤔 اتأكد منه تاني.",
      rate: "موقع الفانتازي زحمة دلوقتي 😅 جرّب كمان دقيقة.",
      nopicks: "الفريق ده لسه ملوش تشكيلة في الجولة الحالية (تشكيلة الجولة الجاية بتبان بعد الديدلاين بس).",
    }[e && e.code] || "حصلت مشكلة في جلب البيانات من موقع الفانتازي. جرّب تاني بعد شوية.";
  }

  /* auto-subs exactly like FPL: a starter with 0 minutes whose matches are all over is replaced by the first
     bench player (in bench order) who played, GK only for GK, keeping min 1 GK / 3 DEF / 2 MID / 1 FWD.
     If the captain didn't play, the vice gets the armband. */
  function applyAutoSubs(squad, chip, official) {
    const xi = squad.filter((s) => s.pick.position <= 11).sort((a, b) => a.pick.position - b.pick.position).map((s) => ({ ...s, mult: s.pick.multiplier }));
    let bench = squad.filter((s) => s.pick.position > 11).sort((a, b) => a.pick.position - b.pick.position).map((s) => ({ ...s, mult: chip === "bboost" ? 1 : 0 }));
    const subs = [];
    const swap = (i, b) => {
      const out = xi[i], inn = bench[b];
      subs.push({ out: out.e, inn: inn.e });
      xi[i] = { ...inn, mult: 1, subIn: true };
      bench[b] = { ...out, mult: 0, subOut: true };
    };
    const capPick = xi.find((s) => s.pick.is_captain);
    const capMult = capPick ? capPick.pick.multiplier : 2;
    if (official && official.length) {
      official.forEach((a) => { const i = xi.findIndex((s) => s.e.id === a.element_out), b = bench.findIndex((s) => s.e.id === a.element_in); if (i >= 0 && b >= 0) swap(i, b); });
    } else if (chip !== "bboost") {
      const count = (t) => xi.filter((s) => s.e.element_type === t).length;
      const MIN = { 1: 1, 2: 3, 3: 2, 4: 1 };
      xi.forEach((s, i) => {
        if (s.mins > 0 || !s.done) return;
        for (let b = 0; b < bench.length; b++) {
          const c = bench[b];
          if (c.subOut || c.mins === 0) continue;
          const gk = s.e.element_type === 1, cgk = c.e.element_type === 1;
          if (gk !== cgk) continue;
          if (!gk && s.e.element_type !== c.e.element_type && count(s.e.element_type) - 1 < MIN[s.e.element_type]) continue;
          swap(i, b); break;
        }
      });
    }
    // armband: captain didn't play (all his matches over) -> vice captain gets it
    let vcUsed = false;
    const cap = xi.find((s) => s.pick.is_captain) || bench.find((s) => s.pick.is_captain);
    const vc = xi.find((s) => s.pick.is_vice_captain);
    if (cap && cap.mins === 0 && cap.done && vc && vc.mins > 0) { cap.mult = 0; vc.mult = capMult; vcUsed = true; }
    else if (cap && cap.subOut) cap.mult = 0;
    bench = bench.map((s) => (chip === "bboost" ? { ...s, mult: 1 } : s));
    return { xi, bench, subs, vcUsed };
  }

  function squadFrom(picks, live, gw) {
    return picks.picks.map((p) => {
      const e = el(p.element);
      const L = live.map[p.element];
      const fxs = fixtureFor(e.team, gw);
      const started = fxs.some((f) => f.started), finished = fxs.length > 0 && fxs.every(fxDone);
      return { pick: p, e, lv: L ? L.lv : null, pts: L ? L.pts : 0, provBonus: L ? L.provBonus : 0, mins: L ? L.mins : 0, started, finished, noGame: fxs.length === 0, done: fxs.length === 0 || finished };
    });
  }
  // prevTotal = official total after the previous GW (FPL's own entry_history.total_points lags behind live points)
  function liveScore(picks, live, gw, prevTotal) {
    const squad = squadFrom(picks, live, gw);
    const subs = applyAutoSubs(squad, picks.active_chip, picks.automatic_subs);
    const gross = subs.xi.reduce((a, s) => a + s.pts * s.mult, 0) + (picks.active_chip === "bboost" ? subs.bench.reduce((a, s) => a + s.pts, 0) : 0);
    const eh = picks.entry_history;
    const net = gross - (eh.event_transfers_cost || 0);
    const base = Number.isFinite(prevTotal) ? prevTotal : eh.total_points - eh.points + (eh.event_transfers_cost || 0);
    return { squad, ...subs, gross, net, liveTotal: base + net };
  }

  function leagueList(entry) {
    const L = entry.leagues || {};
    return [
      ...(L.classic || []).map((l) => ({ ...l, k: "c" })),
      ...(L.h2h || []).map((l) => ({ ...l, k: "h" })),
    ];
  }

  function compute(entry, picks, live, hist, cur, next) {
    const eh = picks.entry_history;
    const prevH0 = hist?.current?.find((h) => h.event === cur.id - 1);
    const prevTotal = prevH0 ? prevH0.total_points : (cur.id === 1 || (hist?.current && !hist.current.some((h) => h.event < cur.id)) ? 0 : undefined);
    const sc = liveScore(picks, live, cur.id, prevTotal);
    const { squad, xi, bench } = sc;
    const benchPts = picks.active_chip === "bboost" ? 0 : bench.reduce((a, s) => a + s.pts, 0);
    const ownTeams = {}; squad.forEach((s) => (ownTeams[s.e.team] = (ownTeams[s.e.team] || 0) + 1));
    const bank = eh.bank / 10;
    const prevH = hist?.current?.find((h) => h.event === cur.id - 1) || null;

    // captain picks for next GW (from the whole squad, available players)
    const capCands = next ? squad.filter((s) => s.e.element_type > 1).map((s) => ({ s, xp: S.model.xp[s.e.id].next, score: S.model.xp[s.e.id].cap })).filter((c) => c.xp > 0).sort((a, b) => b.score - a.score).slice(0, 3) : [];

    // transfer suggestions (next 3 GWs), within bank + current price (selling price approx)
    const inSquad = new Set(squad.map((s) => s.e.id));
    const sugg = [];
    squad.forEach((s) => {
      const out = s.e, budget = out.now_cost + eh.bank;
      let best = null;
      S.bs.elements.forEach((c) => {
        if (c.element_type !== out.element_type || inSquad.has(c.id) || c.now_cost > budget) return;
        if (c.status !== "a" || !c.can_select) return;
        if (c.team !== out.team && (ownTeams[c.team] || 0) >= 3) return;
        const g = S.model.xp[c.id].sum - S.model.xp[out.id].sum;
        if (!best || g > best.gain) best = { c, gain: g };
      });
      if (best && best.gain > 1) sugg.push({ out, inn: best.c, gain: best.gain });
    });
    sugg.sort((a, b) => b.gain - a.gain);
    const used = new Set(); const transfers = [];
    const clubs = { ...ownTeams };
    for (const t of sugg) {
      if (used.has(t.inn.id) || used.has("o" + t.out.id)) continue;
      if (t.inn.team !== t.out.team && (clubs[t.inn.team] || 0) >= 3) continue;
      used.add(t.inn.id); used.add("o" + t.out.id);
      if (t.inn.team !== t.out.team) { clubs[t.inn.team] = (clubs[t.inn.team] || 0) + 1; clubs[t.out.team]--; }
      transfers.push(t); if (transfers.length === 3) break;
    }

    return {
      entry, eh, cur, next, squad, xi, bench, subs: sc.subs, vcUsed: sc.vcUsed,
      gross: sc.gross, net: sc.net, benchPts, liveTotal: sc.liveTotal, bank,
      gwRank: eh.rank || null, prevGwRank: prevH ? prevH.rank : null,
      overall: eh.overall_rank || entry.summary_overall_rank || null, prevOverall: prevH ? prevH.overall_rank : null,
      chip: picks.active_chip, capCands, transfers,
      gwFinished: cur.finished || cur.data_checked, anyLive: gwLiveNow(),
      updated: new Date(),
    };
  }

  /* ---------------- render ---------------- */
  const t10 = () => (S.t10 && S.view && S.t10.gw === S.view.cur.id ? S.t10 : null);
  function plBtn(s) {
    const e = s.e, mult = s.mult;
    let ptsTxt, dim = false;
    if (s.noGame) { ptsTxt = "مفيش ماتش"; dim = true; }
    else if (!s.started) { ptsTxt = "لسه"; dim = true; }
    else ptsTxt = String(s.pts * (mult > 1 ? mult : 1));
    const capOn = s.pick.is_captain && !(S.view.vcUsed) && mult > 0;
    const vcOn = s.pick.is_vice_captain && S.view.vcUsed;
    const cap = capOn ? `<span class="cap">${S.view.chip === "3xc" ? "3x" : "C"}</span>` : vcOn ? `<span class="cap">${S.view.chip === "3xc" ? "3x" : "C"}</span>` : s.pick.is_captain ? `<span class="cap off">C</span>` : s.pick.is_vice_captain ? `<span class="cap v">V</span>` : "";
    const warn = e.status !== "a" ? `<span class="warn">!</span>` : "";
    const sub = s.subIn ? `<span class="sub in" title="تبديل تلقائي">↑</span>` : s.subOut ? `<span class="sub out" title="تبديل تلقائي">↓</span>` : "";
    const changed = S.prevPts && S.prevPts[e.id] !== undefined && S.prevPts[e.id] !== s.pts;
    const own = t10() && t10().ownership[e.id] !== undefined ? `<span class="own">10k ${Math.round(t10().ownership[e.id])}%</span>` : "";
    const pb = s.provBonus ? `<i class="pb">+${s.provBonus}b</i>` : "";
    return `<button class="pl ${changed ? "flash" : ""}" data-id="${e.id}" aria-label="تفاصيل ${esc(e.web_name)}"><div class="shirt">${shirt(e.element_type === 1)}${cap}${warn}${sub}</div><span class="nm">${esc(e.web_name)}</span><span class="pt ${dim ? "dim" : ""}">${esc(ptsTxt)}${pb}</span>${own}</button>`;
  }
  function arrow(now, prev) {
    if (!now || !prev || now === prev) return `<span class="mv same">●</span>`;
    return now < prev ? `<span class="mv up">▲</span>` : `<span class="mv down">▼</span>`;
  }
  const timeTxt = (d) => d.toLocaleTimeString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" });

  function leaguesHtml(v) {
    const all = leagueList(v.entry);
    const row = (l) => `<a class="lg" href="#/league/${l.k}${l.id}"><span class="lg-n" dir="auto">${esc(clean(l.name))}</span><span class="lg-r">${l.entry_rank ? nf.format(l.entry_rank) : "—"} ${arrow(l.entry_rank, l.entry_last_rank)}</span></a>`;
    const priv = all.filter((l) => l.k === "c" && l.league_type !== "s");
    const h2h = all.filter((l) => l.k === "h");
    const sys = all.filter((l) => l.k === "c" && l.league_type === "s");
    return `<section class="card"><h2>🏆 دورياتك</h2><p class="note">دوس على أي دوري تشوف الترتيب وتفتح فريق أي حد فيه.</p>
      <h4 class="lg-h">دوريات كلاسيك</h4>${priv.map(row).join("") || `<p class="empty">مفيش دوريات خاصة.</p>`}
      ${h2h.length ? `<h4 class="lg-h">دوريات وش لوش (H2H)</h4>${h2h.map(row).join("")}` : ""}
      ${sys.length ? `<details class="lg-sys"><summary>دوريات عامة (${sys.length})</summary>${sys.map(row).join("")}</details>` : ""}
    </section>`;
  }

  function top10kHtml(v) {
    const T = S.t10;
    if (!T) return "";
    const same = T.gw === v.cur.id;
    const upd = new Date(T.updated);
    const caps = T.captains.map((c) => `<div class="bar-row"><span dir="ltr">${esc(c.name)}</span><div class="bar"><i style="width:${Math.min(100, c.pct)}%"></i></div><b>${c.pct}%</b></div>`).join("");
    const tAvg = T.avg_points_after_hits != null ? T.avg_points_after_hits : T.avg_points;
    const diff = v.net - tAvg;
    return `<section class="card"><h2>🔝 توب 10 آلاف</h2>
      <p class="note">عيّنة من توب 10 آلاف · ${nf.format(T.sample)} فريق · الجولة ${T.gw} · آخر تحديث ${fmtDate.format(upd)}${same ? "" : " (لسه متحدّثتش للجولة دي)"}</p>
      ${same ? `<div class="cmp3"><div class="stat"><b>${v.net}</b><span>نقطك</span></div><div class="stat"><b>${tAvg}</b><span>متوسط توب 10k</span></div><div class="stat"><b class="${diff >= 0 ? "pos" : "neg"}" dir="ltr">${diff >= 0 ? "+" : ""}${diff.toFixed(1)}</b><span>الفرق</span></div></div>
      <p class="note" style="margin-top:6px">متوسط التوب بيتحسب من النقط الرسمية وقت التحديث بعد خصم التبديلات؛ نقطك لايف بعد الخصم.</p>` : ""}
      <h4 class="lg-h">الكابتن عند التوب</h4>${caps}
      ${same ? `<p class="note" style="margin-top:6px">الرقم الصغير تحت كل لاعب في الملعب = نسبة امتلاكه عند التوب 10k.</p>` : ""}
    </section>`;
  }

  function render() {
    const v = S.view, en = v.entry;
    const teamName = clean(en.name), manager = clean(`${en.player_first_name} ${en.player_last_name}`);
    const byType = (t) => v.xi.filter((s) => s.e.element_type === t);
    const rows = [4, 3, 2, 1].map((t) => `<div class="row">${byType(t).map(plBtn).join("")}</div>`).join("");
    const formation = [2, 3, 4].map((t) => byType(t).length).join("-");
    const deadline = v.next ? `⏰ ديدلاين الجولة ${v.next.id}: ${fmtDate.format(new Date(v.next.deadline_time))} بتوقيت القاهرة` : "";
        const gwr = v.gwRank ? `<b>${nf.format(v.gwRank)}</b>` : `<b class="sm">بيتحدّث بعد الماتشات</b>`;
    const ovr = v.overall ? `<b>${nf.format(v.overall)} ${arrow(v.overall, v.prevOverall)}</b>` : `<b class="sm">بيتحدّث بعد الماتشات</b>`;
    const prov = !v.gwFinished && (v.gwRank || v.overall) ? `<p class="note c">الرانك من آخر تحديث رسمي لموقع الفانتازي — بيتحدّث بعد الماتشات.</p>` : "";
    const hi = v.cur.highest_score, avg = v.cur.average_entry_score;
    const vsAvg = avg ? v.net - avg : null;
    const subsTxt = v.subs.length ? `<div class="subs-box"><b>🔁 تبديل تلقائي</b>${v.subs.map((x) => `<span><span class="sub out">↓</span> ${esc(x.out.web_name)} ← <span class="sub in">↑</span> ${esc(x.inn.web_name)}</span>`).join("")}</div>` : "";
    const vcTxt = v.vcUsed ? `<div class="subs-box"><b>👑 الكابتن ملعبش</b><span>شارة الكابتن راحت للنايب ونقطه اتضاعفت.</span></div>` : "";
    const back = !v.isOwn ? `<div class="back-row">${sessionStorage.getItem("mk_back") ? `<a class="btn-ghost" href="${esc(sessionStorage.getItem("mk_back"))}">→ رجوع للدوري</a>` : ""}<a class="btn-ghost" href="#/team" id="myTeam">فريقي أنا</a></div>` : "";

    const caps = v.capCands.map((c, i) => {
      const e = c.s.e;
      return `<button class="cap-item ${i === 0 ? "top" : ""}" data-id="${e.id}"><div class="rank">${i === 0 ? crown : i + 1}</div>
        <div class="cap-main"><b dir="ltr">${esc(e.web_name)}</b> <small>${short(e.team)} • ${POS[e.element_type][1]} • فورمة ${esc(e.form)} • ضد ${esc(oppText(e.team, v.next.id))}</small></div>
        <div class="xp"><b>${c.xp.toFixed(1)}</b><span>نقطة متوقعة</span></div></button>`;
    }).join("") || `<p class="empty">مفيش ترشيحات دلوقتي.</p>`;

    const trs = v.transfers.map((t) => {
      const why = [];
      if (t.out.status !== "a") why.push(statusInfo(t.out).txt.replace(" ✅", ""));
      if (parseFloat(t.out.form) < 3) why.push(`فورمة ${t.out.form} بس`);
      why.push(`${t.inn.web_name} فورمته ${t.inn.form}`);
      return `<div class="tr"><div class="tr-row">
        <button class="tr-p out" data-id="${t.out.id}"><small>⬆ اطلع منه</small><b>${esc(t.out.web_name)}</b><small>${short(t.out.team)} • £${(t.out.now_cost / 10).toFixed(1)}m</small></button>
        <div class="arrow">←</div>
        <button class="tr-p in" data-id="${t.inn.id}"><small>⬇ هات</small><b>${esc(t.inn.web_name)}</b><small>${short(t.inn.team)} • £${(t.inn.now_cost / 10).toFixed(1)}m</small></button>
      </div><div class="tr-why">${esc(why.join(" • "))} — <span class="gain">+${t.gain.toFixed(1)} نقطة متوقعة</span> في الـ${S.model.gws.length} جولات الجاية</div></div>`;
    }).join("") || `<p class="empty">تشكيلتك تمام 👌 مفيش تبديل يفرق أوي في حدود فلوسك.</p>`;

    $("#dash").innerHTML = `
      ${back}
      <section class="card">
        <div class="team-bar"><div><div class="team-name" dir="auto">${esc(teamName)}</div><div class="team-sub" dir="auto">${esc(manager)}</div></div>
          ${v.isOwn ? `<button class="btn-ghost" id="change">غيّر الفريق</button>` : ""}</div>
        <div class="screen"><div class="lbl">${v.anyLive ? '<span class="live-dot"></span>لايف • ' : ""}نقط الجولة ${v.cur.id}</div>
          <div class="big">${v.net}</div>${v.eh.event_transfers_cost ? `<div class="lbl gross-note"><span dir="ltr">${v.gross}</span> قبل خصم <span dir="ltr">−${v.eh.event_transfers_cost}</span></div>` : ""}<div class="lbl">${v.chip ? `شيب: ${esc(v.chip)} • ` : ""}نقط الدكة ${v.benchPts}</div></div>
        <div class="stats">
          <div class="stat"><b>${nf.format(v.liveTotal)}</b><span>الإجمالي</span></div>
          <div class="stat">${gwr}<span>رانك الجولة</span></div>
          <div class="stat">${ovr}<span>الرانك الكلي</span></div>
        </div>
        ${prov}
        <div class="stats">
          <div class="stat"><b>${hi || "—"}</b><span>أعلى نقط الجولة</span></div>
          <div class="stat"><b>${avg || "—"}</b><span>المتوسط</span></div>
          <div class="stat"><b class="${vsAvg === null ? "" : vsAvg >= 0 ? "pos" : "neg"}" dir="ltr">${vsAvg === null ? "—" : (vsAvg >= 0 ? "+" : "") + vsAvg}</b><span>إنت ضد المتوسط</span></div>
        </div>
        <div class="stats two"><div class="stat"><b>£${v.bank.toFixed(1)}m</b><span>البنك</span></div><div class="stat"><b dir="ltr">${formation}</b><span>الخطة</span></div></div>
        ${deadline ? `<div class="deadline">${esc(deadline)}</div>` : ""}
        <div class="refresh-row"><span>${v.anyLive ? '<span class="live-dot"></span>لايف · ' : ""}آخر تحديث ${timeTxt(v.updated)}</span><button class="btn-ghost" id="refresh">حدّث دلوقتي</button></div>
      </section>
      <section class="card">
        <h2>تشكيلتك <small class="fm">${formation}</small></h2><p class="note">دوس على أي لاعب تشوف تفاصيله. النقط لايف من الماتشات، والبونص المؤقت (b) محسوب من الـBPS لحد ما يتأكد رسمياً.</p>
        ${subsTxt}${vcTxt}
        <div class="pitch">${rows}</div>
        <div class="bench"><div class="bench-title">${sofa}<span>الدكة — الكنبة</span></div><div class="row">${v.bench.map(plBtn).join("")}</div></div>
        <div class="legend">C كابتن • V نايب الكابتن • ! لاعب عليه خبر • ↑↓ تبديل تلقائي</div>
      </section>
      ${leaguesHtml(v)}
      ${top10kHtml(v)}
      ${v.next && v.isOwn ? `<section class="card"><h2>👑 كابتن الجولة ${v.next.id}؟</h2><p class="note">ترشيحات من توقعات مدرب الكنبة — <b>توقعات تقريبية</b> محسوبة من الفورمة والدقايق وصعوبة الماتش وخطورة اللاعب الهجومية، مش أرقام رسمية.</p><div class="cap-list">${caps}</div></section>
      <section class="card"><h2>🔄 تبديلات مقترحة</h2><p class="note"><b>توقعات تقريبية</b> للـ${S.model.gws.length} جولات الجاية، في حدود البنك + سعر اللاعب الحالي (سعر البيع الحقيقي ممكن يكون أقل شوية).</p>${trs}</section>` : ""}
    `;
    $("#dash").hidden = false;
    const ch = $("#change");
    if (ch) ch.onclick = () => { $("#entry").classList.remove("compact"); $("#entry").scrollIntoView({ behavior: "smooth" }); $("#teamId").focus(); };
    $("#refresh").onclick = () => loadTeam(S.teamId);
    $("#dash").querySelectorAll("[data-id]").forEach((b) => (b.onclick = () => openSheet(+b.dataset.id)));
    $("#entry").hidden = !v.isOwn;
  }

  /* ---------------- league standings ---------------- */
  async function loadLeague(key, page, { quiet } = {}) {
    const box = $("#leagueBox");
    const k = key[0], id = key.slice(1);
    if (!quiet) box.innerHTML = `<div class="loading"><div class="ball"></div><span>بنجيب الترتيب…</span></div>`;
    try {
      await loadBase();
      const cur = curGw();
      const d = await api(`${k === "h" ? "leagues-h2h" : "leagues-classic"}/${id}/standings/?page_standings=${page}`);
      const res = d.standings?.results || [];
      let liveRows = null;
      if (k === "c" && cur && !cur.data_checked && res.length <= 50) {
        const live = await getLive(cur.id);
        liveRows = {};
        let stopped = false;
        const queue = res.slice();
        const worker = async () => {
          while (queue.length && !stopped) {
            const r = queue.shift();
            try {
              const pk = S.pk[r.entry] && Date.now() - S.pk[r.entry].at < 120000 ? S.pk[r.entry].d : await api(`entry/${r.entry}/event/${cur.id}/picks/`);
              S.pk[r.entry] = { d: pk, at: Date.now() };
              // standings total/event_total stay consistent with each other; derive last GW's total from them
              const prevT = Number.isFinite(r.total) && Number.isFinite(r.event_total) ? r.total - r.event_total + (pk.entry_history?.event_transfers_cost || 0) : undefined;
              const sc = liveScore(pk, live, cur.id, prevT);
              liveRows[r.entry] = { gw: sc.net, total: sc.liveTotal };
            } catch (e) { if (e.code === "rate") stopped = true; }
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        if (stopped) S.pausedUntil = Date.now() + 120000;
      }
      S.leagueView = { key, page, d, liveRows, updated: new Date() };
      S.lastRefresh = Date.now();
      renderLeague();
    } catch (e) {
      if (quiet) return;
      box.innerHTML = `<section class="card"><p class="err">${esc(e.code === "notfound" ? "الدوري ده مش موجود أو خاص." : apiMsg(e))}</p><a class="btn-ghost" href="#/team">رجوع</a></section>`;
    }
  }
  function renderLeague() {
    const L = S.leagueView, d = L.d, k = L.key[0];
    const res = d.standings?.results || [];
    const mine = JSON.parse(localStorage.getItem("mk_leagues") || "[]");
    const myId = localStorage.getItem(LS_KEY);
    const opts = mine.map((l) => `<option value="${l.k}${l.id}" ${l.k + l.id === L.key ? "selected" : ""}>${esc(clean(l.name))}</option>`).join("");
    const live = L.liveRows && Object.keys(L.liveRows).length;
    const rows = res.map((r) => {
      const lr = L.liveRows && L.liveRows[r.entry];
      const gw = k === "h" ? r.points_for : lr ? lr.gw : r.event_total;
      const tot = k === "h" ? r.total : lr ? lr.total : r.total;
      return `<a class="st-row ${String(r.entry) === myId ? "me" : ""}" href="#/team/${r.entry}"><span class="st-rk">${nf.format(r.rank)} ${arrow(r.rank, r.last_rank)}</span><span class="st-tm"><b dir="auto">${esc(clean(r.entry_name))}</b><small dir="auto">${esc(clean(r.player_name))}</small></span><span class="st-gw">${gw ?? "—"}</span><span class="st-tot">${nf.format(tot ?? 0)}</span></a>`;
    }).join("") || `<p class="empty">الدوري لسه فاضي.</p>`;
    const note = k === "h" ? "دوري وش لوش: العمود الأول نقط الفانتازي، والإجمالي نقط الدوري." : live ? `<span class="live-dot"></span>نقط الجولة والإجمالي لايف (محسوبين بالتبديل التلقائي والبونص المؤقت) — الترتيب الرسمي بيتحدّث بعد الماتشات.` : "الأرقام الرسمية من موقع الفانتازي — بتتحدّث بعد الماتشات.";
    $("#leagueBox").innerHTML = `
      <div class="back-row"><a class="btn-ghost" href="#/team">→ فريقي</a></div>
      <section class="card">
        ${opts ? `<select id="lgSel" class="lg-sel" aria-label="اختار الدوري">${opts}</select>` : ""}
        <h2 dir="auto">${esc(clean(d.league?.name || ""))}</h2>
        <p class="note">${note}</p>
        <div class="st-head"><span>الترتيب</span><span>الفريق</span><span>الجولة</span><span>الإجمالي</span></div>
        ${rows}
        <div class="pager">${L.page > 1 ? `<a class="btn-ghost" href="#/league/${L.key}/${L.page - 1}">اللي قبله</a>` : "<span></span>"}<span class="note">صفحة ${L.page}</span>${d.standings?.has_next ? `<a class="btn-ghost" href="#/league/${L.key}/${L.page + 1}">اللي بعده</a>` : "<span></span>"}</div>
        <div class="refresh-row"><span>${gwLiveNow() ? '<span class="live-dot"></span>لايف · ' : ""}آخر تحديث ${timeTxt(L.updated)}</span></div>
      </section>`;
    const sel = $("#lgSel"); if (sel) sel.onchange = () => (location.hash = "#/league/" + sel.value);
    $("#leagueBox").querySelectorAll(".st-row").forEach((a) => (a.onclick = () => sessionStorage.setItem("mk_back", location.hash)));
  }

  /* ---------------- player sheet ---------------- */
  function openSheet(id) {
    const e = el(id), v = S.view;
    const sq = v.squad.find((s) => s.e.id === id);
    const lv = sq?.lv || null;
    const head = `<span class="pos-badge">${POS[e.element_type][0]}</span><div class="t"><h3>${esc(e.web_name)}</h3><small>${esc(team(e.team)?.name)} • ${POS[e.element_type][1]} • £${(e.now_cost / 10).toFixed(1)}m</small></div><button class="x" aria-label="اقفل">✕</button>`;

    let gw = "";
    if (sq) {
      const chips = [];
      (lv?.explain || []).forEach((fxp) => fxp.stats.forEach((st) => {
        if (st.identifier === "minutes" || !st.value) return;
        chips.push(`<span class="chip">${STAT_AR[st.identifier] || esc(st.identifier)} ×${st.value} (${st.points >= 0 ? "+" : ""}${st.points})</span>`);
      }));
      const state = sq.noGame ? "مفيش ماتش الجولة دي" : !sq.started ? "الماتش لسه مبدأش" : sq.finished ? "الماتش خلص" : "الماتش شغال دلوقتي";
      gw = `<h4>الجولة دي • ${v.cur.id}</h4><div class="gw-pts"><span class="n">${sq.pts}</span><span>نقطة • لعب ${sq.mins} دقيقة • ${state}</span></div>
        ${(() => { const x = [...v.xi, ...v.bench].find((y) => y.e.id === id); const m = x ? x.mult : 0; return (m > 1 ? `<div class="chip" style="display:inline-block;margin-top:6px">كابتن ×${m} = ${sq.pts * m}</div>` : "") + (x && x.subIn ? `<div class="chip" style="display:inline-block;margin-top:6px">↑ دخل تبديل تلقائي</div>` : "") + (x && x.subOut ? `<div class="chip" style="display:inline-block;margin-top:6px">↓ طلع تبديل تلقائي</div>` : "") + (sq.provBonus ? `<div class="chip" style="display:inline-block;margin-top:6px">بونص مؤقت +${sq.provBonus}</div>` : ""); })()}
        <div class="chips">${chips.join("") || ""}</div>`;
    } else {
      gw = `<h4>الجولة دي • ${v.cur.id}</h4><div class="gw-pts"><span class="n">${e.event_points}</span><span>نقطة</span></div>`;
    }

    const st = statusInfo(e);
    const statusHtml = `<h4>حالته</h4><div class="status ${st.cls}">${esc(st.txt)}${e.news ? `<div style="margin-top:6px;color:var(--muted);font-size:13px" dir="ltr">${esc(e.news)}</div>` : ""}</div>`;

    const cells = [
      [e.total_points, "نقط الموسم"], [e.form, "الفورمة"], [e.points_per_game, "معدل نقط / ماتش"],
      [e.goals_scored, "أهداف"], [e.assists, "أسيست"], [e.clean_sheets, "كلين شيت"],
      [e.bonus, "بونص"], [nf.format(e.minutes), "دقايق الموسم"], [e.selected_by_percent + "%", "ملكية اللاعب"], ...(t10() && t10().ownership[e.id] !== undefined ? [[t10().ownership[e.id] + "%", "ملكيته في توب 10k"]] : []),
      [e.expected_goals, "xG أهداف متوقعة"], [e.expected_assists, "xA أسيست متوقع"], [e.ict_index, "مؤشر ICT"],
    ];
    if (e.element_type === 1) cells.splice(3, 2, [e.saves, "تصديات"], [e.goals_conceded, "أهداف عليه"]);
    const season = `<h4>الموسم كله</h4><div class="grid">${cells.map(([a, b]) => `<div class="stat"><b>${esc(a)}</b><span>${b}</span></div>`).join("")}</div>`;

    const fxRows = S.model.gws.map((g, i) => {
      const fl = S.model.tf[e.team + "-" + g] || [];
      if (!fl.length) return `<div class="fx-row"><span>الجولة ${g}</span><span>مفيش ماتش</span></div>`;
      return fl.map((f) => `<div class="fx-row"><span>الجولة ${g} • ضد ${short(f.opp)} ${f.home ? "(على ملعبه)" : "(بره)"}</span><span><span class="fdr fdr-${f.fdr}">${f.fdr}</span> ${i === 0 ? `• <b>${S.model.xp[e.id].per[i].toFixed(1)}</b> متوقعة` : ""}</span></div>`).join("");
    }).join("");
    const nextHtml = `<h4>الماتشات الجاية</h4><div class="fx">${fxRows}</div><p class="note" style="margin-top:8px">الرقم الملوّن = صعوبة الماتش (1 سهل ← 5 صعب جداً). أول ماتش: ${fdrWord((S.model.tf[e.team + "-" + S.model.gws[0]] || [{ fdr: 3 }])[0].fdr)}. النقط المتوقعة <b>توقعات تقريبية</b>.</p>`;

    const sh = $("#sheet");
    sh.querySelector(".sheet-head").innerHTML = head;
    const body = sh.querySelector(".sheet-body");
    body.innerHTML = gw + statusHtml + season + nextHtml + `<div class="sheet-actions"><button class="btn-neon" id="sheetCmp">⚖️ قارن ${esc(e.web_name)} بلاعب تاني</button></div>`;
    body.querySelector("#sheetCmp").onclick = () => { closeSheet(); location.hash = "#/compare/" + e.id; };
    body.scrollTop = 0;
    sh.hidden = false; document.body.classList.add("locked");
    sh.querySelector(".x").onclick = closeSheet;
  }
  function closeSheet() { $("#sheet").hidden = true; document.body.classList.remove("locked"); }
  $("#sheet").addEventListener("click", (ev) => { if (ev.target.id === "sheet") closeSheet(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeSheet(); });


  /* ---------------- compare page ---------------- */
  const AR_ALIAS = {
    "هالاند": "Haaland", "صلاح": "M.Salah", "مرموش": "Marmoush", "فيرتز": "Wirtz", "ويرتز": "Wirtz", "ساكا": "Saka",
    "بالمر": "Palmer", "روجرز": "Rogers", "جاكسون": "N.Jackson", "ايزاك": "Isak", "إيزاك": "Isak", "برونو": "B.Fernandes",
    "اوديجارد": "Ødegaard", "أوديجارد": "Ødegaard", "رايا": "Raya", "ماكبيرني": "McBurnie", "رودوني": "Rudoni",
    "كالفرت لوين": "Calvert-Lewin", "شيركي": "Cherki", "تشيركي": "Cherki", "جيبس وايت": "Gibbs-White", "ايميجا": "Emegha",
    "إيميجا": "Emegha", "كودوس": "Kudus", "تافيرنييه": "Tavernier", "بارنز": "Barnes", "جاكيه": "Jacquet", "دي كويبر": "De Cuyper",
    "فان هيكه": "Van Hecke", "ترافورد": "Trafford", "سيمينيو": "Semenyo", "جاكبو": "Gakpo", "رايس": "Rice", "جيوكيريس": "Gyökeres",
    "فودين": "Foden", "سون": "Son", "واتكينز": "Watkins", "مبيومو": "Mbeumo", "كونيا": "Cunha", "ايكيتيكي": "Ekitiké", "إيكيتيكي": "Ekitiké",
    "جواو بيدرو": "João Pedro", "ستروان": "Strand Larsen", "فان دايك": "Virgil", "جفارديول": "Gvardiol", "دوكو": "Doku",
    "ريجنرز": "Reijnders", "ايفانيلسون": "Evanilson", "إيفانيلسون": "Evanilson", "جروس": "Groß", "كروبي": "Kroupi.Jr", "فيربروجن": "Verbruggen",
  };
  const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ø/gi, "o").replace(/ß/g, "ss").replace(/[.\-'’ ]/g, "").toLowerCase();
  const normAr = (s) => String(s || "").replace(/[\u064B-\u0652]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();
  const photoUrl = (e) => `https://resources.premierleague.com/premierleague25/photos/players/110x140/${e.code}.png`;
  const photoAlt = (e) => `https://resources.premierleague.com/premierleague/photos/players/110x140/p${e.code}.png`;
  const imgTag = (e, cls = "") => `<img class="${cls}" src="${photoUrl(e)}" alt="" loading="lazy" data-alt="${photoAlt(e)}" data-gk="${e.element_type === 1 ? 1 : 0}">`;
  function wireImgs(root) {
    root.querySelectorAll("img[data-alt]").forEach((im) => {
      im.onerror = () => {
        if (im.dataset.alt) { const a = im.dataset.alt; im.dataset.alt = ""; im.src = a; return; }
        const d = document.createElement("span"); d.className = "ph"; d.innerHTML = shirt(im.dataset.gk === "1"); im.replaceWith(d);
      };
    });
  }
  let CMP = { ids: [], loaded: false };

  async function ensureBase() {
    if (S.bs && S.fx && S.model) return true;
    $("#cmpLoading").hidden = false; $("#cmpErr").hidden = true;
    try { await loadBase(); return true; }
    catch (e) {
      $("#cmpErr").textContent = e.code === "rate" ? "موقع الفانتازي زحمة دلوقتي 😅 جرّب كمان دقيقة." : "حصلت مشكلة في جلب البيانات من موقع الفانتازي. جرّب تاني بعد شوية.";
      $("#cmpErr").hidden = false; return false;
    } finally { $("#cmpLoading").hidden = true; }
  }

  function searchPlayers(q) {
    q = (q || "").trim(); if (q.length < 2) return [];
    const qa = normAr(q);
    const aliasHits = new Set();
    Object.entries(AR_ALIAS).forEach(([ar, wn]) => { if (normAr(ar).includes(qa) || (qa.length >= 3 && qa.includes(normAr(ar)))) aliasHits.add(norm(wn)); });
    const qn = norm(q);
    const tm = S.bs.teams.filter((t) => qn.length >= 3 && (norm(t.short_name) === qn || norm(t.name).startsWith(qn))).map((t) => t.id);
    const scored = [];
    S.bs.elements.forEach((e) => {
      if (e.removed) return;
      const wn = norm(e.web_name), full = norm(e.first_name + e.second_name), sec = norm(e.second_name), kn = norm(e.known_name);
      let sc = 0;
      if (aliasHits.has(wn)) sc = 100;
      else if (qn && wn === qn) sc = 90;
      else if (qn && (wn.startsWith(qn) || sec.startsWith(qn))) sc = 70;
      else if (qn && qn.length >= 3 && (full.includes(qn) || wn.includes(qn) || (kn && kn.includes(qn)))) sc = 50;
      else if (tm.includes(e.team)) sc = 30;
      if (sc) scored.push([sc + Math.min(e.total_points, 200) / 1000, e]);
    });
    return scored.sort((a, b) => b[0] - a[0]).slice(0, 8).map((x) => x[1]);
  }

  function renderResults() {
    const q = $("#cmpSearch").value;
    const list = S.bs ? searchPlayers(q) : [];
    const box = $("#cmpResults");
    if (q.trim().length >= 2 && !list.length) { box.innerHTML = `<p class="empty">مش لاقيين لاعب بالاسم ده 🤔 جرّب الاسم بالإنجليزي.</p>`; return; }
    box.innerHTML = list.map((e) => {
      const on = CMP.ids.includes(e.id);
      return `<button class="cmp-res" data-add="${e.id}">${imgTag(e)}<div><b>${esc(e.web_name)}</b><small>${esc(team(e.team)?.name)} • ${POS[e.element_type][1]} • £${(e.now_cost / 10).toFixed(1)}m</small></div><span class="add">${on ? "✓" : "+"}</span></button>`;
    }).join("");
    wireImgs(box);
    box.querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => addCmp(+b.dataset.add)));
  }

  function addCmp(id) {
    if (CMP.ids.includes(id)) { CMP.ids = CMP.ids.filter((x) => x !== id); }
    else {
      if (CMP.ids.length >= 3) { $("#cmpErr").textContent = "أقصى حاجة 3 لاعيبة — شيل واحد الأول."; $("#cmpErr").hidden = false; return; }
      CMP.ids.push(id);
    }
    $("#cmpErr").hidden = true;
    $("#cmpSearch").value = ""; $("#cmpResults").innerHTML = "";
    syncCmpHash(); renderCompare();
  }
  function syncCmpHash() {
    const h = "#/compare" + (CMP.ids.length ? "/" + CMP.ids.join(",") : "");
    if (location.hash !== h) history.replaceState(null, "", location.pathname + location.search + h);
  }

  function renderCompare() {
    const picked = $("#cmpPicked"), out = $("#cmpOut");
    const ps = CMP.ids.map(el).filter(Boolean);
    picked.innerHTML = ps.map((e) => `<span class="pick-chip">${esc(e.web_name)}<button data-rm="${e.id}" aria-label="شيل">✕</button></span>`).join("");
    picked.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => addCmp(+b.dataset.rm)));
    if (ps.length < 2) {
      out.innerHTML = `<section class="card"><p class="empty">${ps.length ? "اختار لاعب كمان عشان نقارن 👆" : "اختار لاعبين من البحث فوق عشان نقارن بينهم 👆"}</p></section>`;
      return;
    }
    const n = ps.length, cols = `grid-template-columns:repeat(${n},1fr)`;
    const X = S.model.xp, gw1 = S.model.gws[0];
    const m90 = (e) => Math.max(e.minutes, 1) / 90;
    const best = [...ps].sort((a, b) => X[b.id].next - X[a.id].next);
    const top = best[0], gap = X[top.id].next - X[best[1].id].next;

    const heads = `<div class="cmp-heads" style="${cols}">${ps.map((e) => `<div class="cmp-head ${e.id === top.id && gap >= 0.3 ? "best" : ""}">
      <div class="photo">${imgTag(e)}</div><b>${esc(e.web_name)}</b><small>${esc(short(e.team))} • ${POS[e.element_type][1]}</small><small>£${(e.now_cost / 10).toFixed(1)}m • ملكية ${esc(e.selected_by_percent)}%</small></div>`).join("")}</div>`;

    const verdict = gap < 0.3
      ? `<div class="verdict">متقاربين أوي للجولة ${gw1} 🤝 — ${esc(top.web_name)} متقدم بشعرة<small>توقعات تقريبية من مدرب الكنبة، مش ضمان</small></div>`
      : `<div class="verdict">الأفضل للجولة الجاية: ${esc(top.web_name)} 🔥 — ${X[top.id].next.toFixed(1)} نقطة متوقعة<small>توقعات تقريبية من مدرب الكنبة، مش ضمان</small></div>`;

    // rows: [label, getter, mode] mode: "max" | "none" | "txt"
    const num = (v) => parseFloat(v) || 0;
    const rows = [
      ["sec", "التوقعات"],
      [`نقط متوقعة الجولة ${gw1}`, (e) => X[e.id].next, "max", (v) => v.toFixed(1)],
      [`نقط متوقعة آخر ${S.model.gws.length} جولات`, (e) => X[e.id].sum, "max", (v) => v.toFixed(1)],
      ["الماتشات الجاية", null, "fx"],
      ["حالته", null, "status"],
      ["sec", "الموسم كله"],
      ["نقط الموسم", (e) => e.total_points, "max"],
      ["الفورمة", (e) => num(e.form), "max", (v) => v.toFixed(1)],
      ["معدل نقط / ماتش", (e) => num(e.points_per_game), "max", (v) => v.toFixed(1)],
      ["أهداف", (e) => e.goals_scored, "max"],
      ["أسيست", (e) => e.assists, "max"],
      ["كلين شيت", (e) => e.clean_sheets, "max"],
      ["بونص", (e) => e.bonus, "max"],
      ["دقايق", (e) => e.minutes, "max", (v) => nf.format(v)],
      ["xG لكل 90 دقيقة", (e) => num(e.expected_goals) / m90(e), "max", (v) => v.toFixed(2)],
      ["xA لكل 90 دقيقة", (e) => num(e.expected_assists) / m90(e), "max", (v) => v.toFixed(2)],
      ["مؤشر ICT", (e) => num(e.ict_index), "max", (v) => v.toFixed(1)],
      ["نقط لكل مليون", (e) => e.total_points / (e.now_cost / 10), "max", (v) => v.toFixed(1)],
    ];
    const body = rows.map((r) => {
      if (r[0] === "sec") return `<h4 class="cmp-sec">${r[1]}</h4>`;
      const [lbl, get, mode, fmt] = r;
      let cells;
      if (mode === "fx") {
        cells = ps.map((e) => `<div class="v txt">${S.model.gws.map((g) => {
          const fl = S.model.tf[e.team + "-" + g] || [];
          if (!fl.length) return `<span class="fxl">GW${g} —</span>`;
          return fl.map((f) => `<span class="fxl">${esc(short(f.opp))} ${f.home ? "(H)" : "(A)"} <span class="fdr fdr-${f.fdr}">${f.fdr}</span></span>`).join("");
        }).join("")}</div>`);
      } else if (mode === "status") {
        cells = ps.map((e) => { const st = statusInfo(e); return `<div class="v txt ${st.cls}">${esc(st.txt)}</div>`; });
      } else {
        const vals = ps.map(get), mx = Math.max(...vals);
        const allEq = vals.every((v) => Math.abs(v - vals[0]) < 1e-9);
        cells = vals.map((v) => `<div class="v ${!allEq && Math.abs(v - mx) < 1e-9 ? "win" : ""}">${esc(fmt ? fmt(v) : v)}</div>`);
      }
      return `<div class="cmp-row"><div class="lbl">${lbl}</div><div class="vals" style="${cols}">${cells.join("")}</div></div>`;
    }).join("");

    out.innerHTML = `<section class="card">${heads}${verdict}${body}
      <p class="note" style="margin-top:12px">الأخضر = الأحسن في السطر ده. الأرقام من موقع الفانتازي الرسمي، والنقط المتوقعة <b>توقعات تقريبية</b>. صعوبة الماتش: 1 سهل ← 5 صعب جداً، (H) على ملعبه، (A) بره.</p></section>`;
    wireImgs(out);
  }

  async function showCompare(param) {
    if (!(await ensureBase())) return;
    if (param !== undefined) {
      const ids = param.split(",").map((x) => +x).filter((x) => x && el(x));
      ids.forEach((id) => { if (!CMP.ids.includes(id) && CMP.ids.length < 3) CMP.ids.push(id); });
      syncCmpHash();
    }
    renderResults(); renderCompare();
  }
  let searchT = null;
  $("#cmpSearch").addEventListener("input", () => { clearTimeout(searchT); searchT = setTimeout(async () => { if (await ensureBase()) renderResults(); }, 120); });


  /* ---------------- accounts (Supabase Auth) ---------------- */
  const AUTH_ENABLED = false; // accounts paused (March, 4 Dec): flip to true to bring back sign-up/sign-in + the compare gate
  const SUPABASE_URL = "https://ucxtktsjsgilsvyjtbwd.supabase.co";
  const SUPABASE_KEY = "sb_publishable_dRl6KIAVP6ItwNJrevvqjQ_jM7_msZD"; // public client key (safe in the browser)
  const GOOGLE_ENABLED = false; // flip to true once the Google provider is configured in Supabase
  const GATED = AUTH_ENABLED ? ["compare"] : []; // team search by ID stays open to everyone; add "rate" back when «قيّم تشكيلتي» ships
  const NEXT_KEY = "mk_next";
  const BOOT_HASH = location.hash, BOOT_SEARCH = location.search; // captured before Supabase cleans the URL
  let sb = null;
  try {
    if (AUTH_ENABLED && window.supabase && window.supabase.createClient) {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" },
      });
    }
  } catch (_) { sb = null; }
  const AUTH = { session: null, msg: null, recovery: false };
  const isAuthHash = () => /access_token=|error_description=|error_code=/.test(location.hash);

  async function initAuth() {
    if (!sb) return;
    const hadHash = /access_token=|error_description=|error_code=/.test(BOOT_HASH);
    const hashParams = new URLSearchParams(BOOT_HASH.replace(/^#\/?/, ""));
    const isRecovery = hashParams.get("type") === "recovery" || new URLSearchParams(BOOT_SEARCH).get("reset") === "1";
    const hashErr = hashParams.get("error_code") || hashParams.get("error");
    try {
      const { data } = await sb.auth.getSession();
      AUTH.session = data.session || null;
    } catch (_) { AUTH.session = null; }
    sb.auth.onAuthStateChange((event, session) => {
      AUTH.session = session || null;
      setTimeout(() => {
        renderAcct();
        if (event === "PASSWORD_RECOVERY") { AUTH.recovery = true; location.hash = "#/login/reset"; return; }
        if ((event === "SIGNED_IN" || event === "SIGNED_OUT") && (GATED.includes(S.page) || S.page === "login")) route();
      }, 0);
    });
    if (hadHash || isRecovery) {
      let target = sessionStorage.getItem(NEXT_KEY) || "#/team";
      if (hashErr) {
        AUTH.msg = hashErr === "otp_expired" ? "اللينك ده انتهى أو اتستخدم قبل كده 😅 سجّل دخول أو اطلب لينك جديد." : "اللينك ده مش شغال 🤔 جرّب تسجّل دخول تاني.";
        target = "#/login";
      } else if (isRecovery && AUTH.session) {
        AUTH.recovery = true; target = "#/login/reset";
      } else if (AUTH.session) {
        AUTH.msg = "تم تأكيد حسابك ✅ أهلاً بيك في استوديو الكنبة!";
        sessionStorage.removeItem(NEXT_KEY);
      }
      history.replaceState(null, "", location.pathname + target);
    }
    renderAcct();
  }

  function renderAcct() {
    const bar = $("#acctBar"); if (!bar) return;
    if (!AUTH_ENABLED) { bar.innerHTML = ""; bar.hidden = true; return; }
    const s = AUTH.session;
    if (s && s.user) {
      const em = s.user.email || "حسابي";
      bar.innerHTML = `<a href="#/login" class="acct on" title="${esc(em)}"><span class="av">👤</span><span class="em" dir="ltr">${esc(em.split("@")[0])}</span></a>`;
    } else {
      bar.innerHTML = `<a href="#/login" class="acct">دخول / حساب جديد</a>`;
    }
  }

  function goNext() {
    const n = sessionStorage.getItem(NEXT_KEY) || "#/team";
    sessionStorage.removeItem(NEXT_KEY);
    if (location.hash === n) route(); else location.hash = n;
  }

  function renderGate(page) {
    const what = page === "compare" ? "المقارنة بين اللاعيبة" : "تقييم التشكيلة";
    const box = $("#gate-" + page);
    box.innerHTML = `<section class="card gate-card"><div class="lock">🔒</div><h2>${what} محتاجة حساب</h2>
      <p>اعمل حساب مجاني في ثانية وافتح كل مزايا استوديو الكنبة. البحث عن فريقك برقمه هيفضل مفتوح للكل من غير تسجيل.</p>
      ${sb ? `<div class="gate-btns"><button class="btn-neon" data-go="signup">اعمل حساب مجاني</button><button class="btn-ghost" data-go="login">عندي حساب — دخول</button></div>`
        : `<p class="err">خدمة الحسابات مش شغالة دلوقتي 😅 جرّب تاني بعد شوية.</p>`}</section>`;
    box.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => {
      sessionStorage.setItem(NEXT_KEY, location.hash || "#/" + page);
      location.hash = b.dataset.go === "signup" ? "#/login/signup" : "#/login";
    }));
  }

  function authErr(err) {
    const code = (err && (err.code || "")) + "", msg = ((err && err.message) || "").toLowerCase();
    if (code === "invalid_credentials" || msg.includes("invalid login")) return "الإيميل أو الباسورد غلط 🤔";
    if (code === "email_not_confirmed" || msg.includes("not confirmed")) return "لسه ما أكدتش إيميلك — افتح الإيميل اللي بعتناهولك ودوس على اللينك.";
    if (code === "user_already_exists" || msg.includes("already registered")) return "الإيميل ده عنده حساب بالفعل — سجّل دخول بيه.";
    if (code === "weak_password" || msg.includes("password should")) return "الباسورد ضعيف — خليه 8 حروف على الأقل ومخلوط أرقام وحروف.";
    if (code === "over_email_send_rate_limit" || code === "email_address_not_authorized" || msg.includes("email rate limit") || msg.includes("not authorized"))
      return "مش قادرين نبعت الإيميل دلوقتي 😅 جرّب تاني بعد شوية.";
    if (code === "over_request_rate_limit" || (err && err.status === 429)) return "محاولات كتير ورا بعض — استنى دقيقة وجرّب تاني.";
    if (code === "same_password") return "ده نفس الباسورد القديم — اختار واحد جديد.";
    if (code === "email_address_invalid" || msg.includes("invalid format") || msg.includes("email address")) return "الإيميل ده شكله مش صح.";
    return "حصلت مشكلة 😅 جرّب تاني بعد شوية.";
  }
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

  function renderLogin(mode) {
    const box = $("#authBox");
    if (!sb) { box.innerHTML = `<h2>🔐 حسابك</h2><p class="err">خدمة الحسابات مش شغالة دلوقتي 😅 جرّب تاني بعد شوية.</p>`; return; }
    const flash = AUTH.msg ? `<p class="ok-msg">${esc(AUTH.msg)}</p>` : ""; AUTH.msg = null;

    if (mode === "reset" && AUTH.session) {
      box.innerHTML = `<h2>🔑 باسورد جديد</h2>${flash}<p class="note">اكتب الباسورد الجديد لحسابك.</p>
        <label class="lbl-s" for="aPw">الباسورد الجديد</label><input id="aPw" type="password" autocomplete="new-password" dir="ltr">
        <label class="lbl-s" for="aPw2">اكتبه تاني</label><input id="aPw2" type="password" autocomplete="new-password" dir="ltr">
        <p id="aErr" class="err" hidden></p><button id="aGo" class="btn-neon wide">احفظ الباسورد</button>`;
      $("#aGo").onclick = async () => {
        const pw = $("#aPw").value, pw2 = $("#aPw2").value, er = $("#aErr");
        if (pw.length < 8) { er.textContent = "الباسورد لازم يبقى 8 حروف على الأقل."; er.hidden = false; return; }
        if (pw !== pw2) { er.textContent = "الباسوردين مش زي بعض."; er.hidden = false; return; }
        busy($("#aGo"), true);
        const { error } = await sb.auth.updateUser({ password: pw });
        busy($("#aGo"), false);
        if (error) { er.textContent = authErr(error); er.hidden = false; return; }
        AUTH.recovery = false; AUTH.msg = "اتغيّر الباسورد ✅"; location.hash = "#/login";
      };
      return;
    }

    if (AUTH.session && AUTH.session.user) {
      const em = AUTH.session.user.email || "";
      box.innerHTML = `<h2>👤 حسابك</h2>${flash}<p>إنت داخل بـ <b dir="ltr">${esc(em)}</b></p>
        <div class="gate-btns"><a class="btn-neon" href="#/compare">⚖️ قارن</a><a class="btn-neon" href="#/rate">🤖 قيّم تشكيلتي</a></div>
        <button id="aOut" class="btn-ghost wide">تسجيل خروج</button>
        <p class="fine"><a href="#/privacy">سياسة الخصوصية</a> • عاوز تمسح حسابك؟ ابعتلنا على إنستجرام @modareb.elkanba</p>`;
      $("#aOut").onclick = async () => { busy($("#aOut"), true); await sb.auth.signOut(); AUTH.session = null; renderAcct(); location.hash = "#/team"; };
      return;
    }

    const m = ["signup", "forgot"].includes(mode) ? mode : "login";
    const tabs = m === "forgot" ? "" : `<div class="auth-tabs"><a href="#/login" class="${m === "login" ? "on" : ""}">دخول</a><a href="#/login/signup" class="${m === "signup" ? "on" : ""}">حساب جديد</a></div>`;
    const google = GOOGLE_ENABLED && m !== "forgot" ? `<button id="aGoogle" class="btn-google wide"><b>G</b> ${m === "signup" ? "سجّل" : "ادخل"} بجوجل</button><div class="or"><span>أو بالإيميل</span></div>` : "";
    const title = m === "signup" ? "اعمل حساب مجاني" : m === "forgot" ? "نسيت الباسورد؟" : "سجّل دخول";
    let fields = `<label class="lbl-s" for="aEm">الإيميل</label><input id="aEm" type="email" inputmode="email" autocomplete="email" dir="ltr" placeholder="name@example.com">`;
    if (m !== "forgot") fields += `<label class="lbl-s" for="aPw">الباسورد</label><input id="aPw" type="password" autocomplete="${m === "signup" ? "new-password" : "current-password"}" dir="ltr">`;
    if (m === "signup") fields += `<label class="lbl-s" for="aPw2">اكتب الباسورد تاني</label><input id="aPw2" type="password" autocomplete="new-password" dir="ltr">
      <label class="chk"><input id="aAgree" type="checkbox"> <span>قريت <a href="#/privacy">سياسة الخصوصية</a> وموافق عليها</span></label>`;
    const btn = m === "signup" ? "اعمل الحساب" : m === "forgot" ? "ابعتلي لينك تغيير الباسورد" : "ادخل";
    const links = m === "login" ? `<p class="auth-links"><a href="#/login/forgot">نسيت الباسورد؟</a></p>`
      : m === "forgot" ? `<p class="auth-links"><a href="#/login">رجوع لتسجيل الدخول</a></p>`
      : `<p class="fine">بنحفظ إيميلك بس عشان تدخل بيه. <a href="#/privacy">اعرف أكتر</a></p>`;
    box.innerHTML = `${tabs}<h2>🔐 ${title}</h2>${flash}
      <p class="note">${m === "forgot" ? "اكتب إيميلك وهنبعتلك لينك تغيّر بيه الباسورد." : "الحساب بيفتحلك «قارن» و«قيّم تشكيلتي» وكل الجديد. البحث عن الفريق برقمه مفتوح للكل."}</p>
      ${google}${fields}<p id="aErr" class="err" hidden></p><p id="aOk" class="ok-msg" hidden></p>
      <button id="aGo" class="btn-neon wide">${btn}</button>${links}`;

    if ($("#aGoogle")) $("#aGoogle").onclick = async () => {
      const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + "/" } });
      if (error) { $("#aErr").textContent = authErr(error); $("#aErr").hidden = false; }
    };
    const submitAuth = async () => {
      const er = $("#aErr"), ok = $("#aOk"); er.hidden = true; ok.hidden = true;
      const email = ($("#aEm").value || "").trim().toLowerCase();
      const fail = (t) => { er.textContent = t; er.hidden = false; };
      if (!validEmail(email)) return fail("اكتب إيميل صح.");
      const pw = $("#aPw") ? $("#aPw").value : "";
      if (m !== "forgot" && !pw) return fail("اكتب الباسورد.");
      if (m === "signup") {
        if (pw.length < 8) return fail("الباسورد لازم يبقى 8 حروف على الأقل.");
        if (pw !== $("#aPw2").value) return fail("الباسوردين مش زي بعض.");
        if (!$("#aAgree").checked) return fail("لازم توافق على سياسة الخصوصية الأول.");
      }
      busy($("#aGo"), true);
      try {
        if (m === "login") {
          const { error } = await sb.auth.signInWithPassword({ email, password: pw });
          if (error) return fail(authErr(error));
          AUTH.session = (await sb.auth.getSession()).data.session; renderAcct(); goNext();
        } else if (m === "signup") {
          const { data, error } = await sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin + "/" } });
          if (error) return fail(authErr(error));
          if (data.session) { AUTH.session = data.session; renderAcct(); goNext(); return; }
          if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) return fail("الإيميل ده عنده حساب بالفعل — سجّل دخول بيه.");
          ok.innerHTML = `بعتنالك إيميل تأكيد على <b dir="ltr">${esc(email)}</b> 📩 افتحه ودوس على اللينك، وهترجع هنا وإنت داخل. (بص في الـSpam لو مش لاقيه)`;
          ok.hidden = false; $("#aGo").hidden = true;
        } else {
          const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + "/?reset=1" });
          if (error) return fail(authErr(error));
          ok.textContent = "لو الإيميل ده عنده حساب، هيوصلك لينك تغيير الباسورد خلال دقايق 📩"; ok.hidden = false; $("#aGo").hidden = true;
        }
      } catch (e) { fail(authErr(e)); }
      finally { busy($("#aGo"), false); }
    };
    $("#aGo").onclick = submitAuth;
    box.querySelectorAll("input").forEach((i) => i.addEventListener("keydown", (ev) => { if (ev.key === "Enter") submitAuth(); }));
  }
  function busy(btn, on) { if (!btn) return; btn.disabled = on; btn.classList.toggle("busy", on); }

  const PAGES = ["team", "compare", "rate", "login", "privacy", "league"];
  function route() {
    const h = location.hash || "#/team";
    const m = h.match(/^#\/(team|compare|rate|login|privacy|league)(?:\/([\w,]+))?(?:\/(\d+))?/);
    let page = m ? m[1] : "team";
    if (page === "login" && !AUTH_ENABLED) { history.replaceState(null, "", "#/team"); page = "team"; }
    S.page = page;
    PAGES.forEach((p) => { $("#page-" + p).hidden = p !== (page === "league" ? "league" : page); });
    document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.page === (page === "league" ? "team" : page)));
    if (!$("#sheet").hidden) closeSheet();
    window.scrollTo(0, 0);
    if (GATED.includes(page)) {
      const locked = !AUTH.session;
      $("#gate-" + page).hidden = !locked;
      $("#" + page + "Inner").hidden = locked;
      if (locked) { renderGate(page); return; }
    }
    if (page === "team") {
      const other = m && m[2] && /^\d+$/.test(m[2]) ? m[2] : null;
      const saved = localStorage.getItem(LS_KEY);
      if (!other) sessionStorage.removeItem("mk_back");
      const want = other || saved;
      if (want && want !== S.teamId) loadTeam(want, { own: !other || other === saved });
      else if (S.view) { S.view.isOwn = !other || other === saved; render(); }
      if (!want) { $("#entry").hidden = false; $("#dash").hidden = true; }
    }
    if (page === "league" && m && m[2] && /^[ch]\d+$/.test(m[2])) loadLeague(m[2], +(m[3] || 1));
    if (page === "compare") showCompare(m && m[2]);
    if (page === "login") renderLogin(m && m[2]);
  }
  window.addEventListener("hashchange", () => { if (!isAuthHash()) route(); });

  /* ---------------- boot ---------------- */
  function submit() {
    const id = ($("#teamId").value || "").replace(/\D/g, "");
    if (!id) { $("#entryErr").textContent = "اكتب رقم فريقك الأول."; $("#entryErr").hidden = false; return; }
    if (location.hash !== "#/team") history.replaceState(null, "", "#/team");
    S.teamId = null;
    loadTeam(id, { own: true });
  }
  $("#go").onclick = submit;
  $("#teamId").addEventListener("keydown", (ev) => { if (ev.key === "Enter") submit(); });

  const qs = new URLSearchParams(location.search).get("team");
  if (qs && qs.replace(/\D/g, "")) localStorage.setItem(LS_KEY, qs.replace(/\D/g, ""));
  const saved = localStorage.getItem(LS_KEY);
  if (saved) $("#teamId").value = saved;
  fetch("data/top10k.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d && d.gw) { S.t10 = d; if (S.view && S.page === "team") render(); } }).catch(() => {});
  renderAcct();
  if (AUTH_ENABLED) {
    // load supabase-js only when accounts are on
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js";
    sc.onload = () => { try { sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" } }); } catch (_) { sb = null; } initAuth().finally(route); };
    sc.onerror = () => route();
    document.head.appendChild(sc);
  } else route();

  // live auto refresh: ~60s while a GW match is being played, every 10 min otherwise; paused while the tab is hidden
  function refreshNow() {
    if (Date.now() < S.pausedUntil) return;
    S.lastRefresh = Date.now();
    if (S.page === "team" && S.teamId && $("#sheet").hidden) loadTeam(S.teamId, { quiet: true, own: S.view && S.view.isOwn });
    else if (S.page === "league" && S.leagueView) loadLeague(S.leagueView.key, S.leagueView.page, { quiet: true });
  }
  S.timer = setInterval(() => {
    if (document.hidden) return;
    const every = gwLiveNow() ? 60000 : 600000;
    if (Date.now() - S.lastRefresh >= every) refreshNow();
  }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - S.lastRefresh >= (gwLiveNow() ? 60000 : 600000)) refreshNow(); });
})();
