/* مساعد الفانتازي — مدرب الكنبة (public version)
   All FPL data comes through /api/fpl (a small proxy, because the FPL API has no CORS).
   Predictions are a simple approximate expected-points model (form/rate, minutes,
   chance of playing, fixture strength from a Poisson team model). */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const LANG = (() => {
    let q = null; try { q = new URLSearchParams(location.search).get("lang"); } catch (_) {}
    if (q === "en" || q === "ar") { try { localStorage.setItem("mk_lang", q); } catch (_) {} return q; }
    try { return localStorage.getItem("mk_lang") === "en" ? "en" : "ar"; } catch (_) { return "ar"; }
  })();
  const EN = LANG === "en";
  const tr = (ar, en) => (EN ? en : ar);
  const POS = { 1: ["GK", tr("حارس", "Goalkeeper")], 2: ["DEF", tr("دفاع", "Defender")], 3: ["MID", tr("وسط", "Midfielder")], 4: ["FWD", tr("هجوم", "Forward")] };
  const LS_KEY = "mk_fpl_team_id";
  const STAT_AR = {
    minutes: "دقايق", goals_scored: "أهداف", assists: "أسيست", clean_sheets: "كلين شيت",
    goals_conceded: "أهداف عليه", own_goals: "جول في نفسه", penalties_saved: "صد جزاء",
    penalties_missed: "ضيّع جزاء", yellow_cards: "كارت أصفر", red_cards: "كارت أحمر",
    saves: "تصديات", bonus: "بونص", defensive_contribution: "مساهمة دفاعية",
  };
  const STAT_EN = {
    minutes: "Minutes", goals_scored: "Goals", assists: "Assists", clean_sheets: "Clean sheet",
    goals_conceded: "Goals conceded", own_goals: "Own goal", penalties_saved: "Penalty saved",
    penalties_missed: "Penalty missed", yellow_cards: "Yellow card", red_cards: "Red card",
    saves: "Saves", bonus: "Bonus", defensive_contribution: "Defensive contribution",
  };
  const STAT_L = EN ? STAT_EN : STAT_AR;
  const fmtDate = new Intl.DateTimeFormat(EN ? "en-US" : "ar-EG-u-nu-latn", {
    timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
  });
  const nf = new Intl.NumberFormat("en-US");

  // refresh cadence: live match -> every 20s, otherwise every 60s; prices/ownership/news (bootstrap) every 3 min
  const LIVE_EVERY = 20000, IDLE_EVERY = 60000, BS_TTL = 180000, T10_EVERY = 600000;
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
    if (!fl.length) return tr("مفيش ماتش", "No match");
    return fl.map((f) => `${short(f.opp)} (${f.home ? tr("على ملعبه", "H") : tr("بره", "A")})`).join(" + ");
  }
  function fdrWord(fdr) { return fdr <= 2 ? tr("ماتش سهل", "easy match") : fdr === 3 ? tr("ماتش متوسط", "medium match") : fdr === 4 ? tr("ماتش صعب", "hard match") : tr("ماتش صعب جداً", "very hard match"); }
  function statusInfo(e) {
    const ch = e.chance_of_playing_next_round;
    if (e.status === "a") return { cls: "", txt: tr("متاح ✅", "Available ✅") };
    if (e.status === "d") return { cls: "warn", txt: tr(`مشكوك فيه — فرصة لعبه ${ch ?? "?"}%`, `Doubtful — ${ch ?? "?"}% chance of playing`) };
    if (e.status === "i") return { cls: "bad", txt: tr(`مصاب${ch != null ? ` — فرصة لعبه ${ch}%` : ""}`, `Injured${ch != null ? ` — ${ch}% chance of playing` : ""}`) };
    if (e.status === "s") return { cls: "bad", txt: tr("موقوف", "Suspended") };
    if (e.status === "n") return { cls: "bad", txt: tr("مش متاح (معار)", "Unavailable (on loan)") };
    return { cls: "bad", txt: tr("مش متاح", "Unavailable") };
  }
  const shirt = (gk) => `<svg viewBox="0 0 44 40" aria-hidden="true"><path d="M14 2l-12 7 5 9 5-3v23h20V15l5 3 5-9-12-7c-1 4-4 6-8 6s-7-2-8-6z" fill="${gk ? "#ffcc4d" : "#2bd46f"}" stroke="#05210f" stroke-width="1.5"/><path d="M14 2c1 4 4 6 8 6s7-2 8-6" fill="none" stroke="#f3fff7" stroke-width="2"/></svg>`;
  const sofa = `<svg viewBox="0 0 60 40" aria-hidden="true"><rect x="10" y="16" width="40" height="12" rx="4" fill="#1f8f4e"/><rect x="4" y="12" width="10" height="20" rx="4" fill="#39ff88"/><rect x="46" y="12" width="10" height="20" rx="4" fill="#39ff88"/><rect x="14" y="8" width="32" height="12" rx="4" fill="#2bd46f"/><rect x="8" y="32" width="4" height="6" fill="#39ff88"/><rect x="48" y="32" width="4" height="6" fill="#39ff88"/></svg>`;
  const crown = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l-2-10-4.5 4L12 5l-2.5 7L5 8z" fill="currentColor"/><rect x="3" y="19" width="18" height="2" rx="1" fill="currentColor"/></svg>`;

  /* ---------------- watchlist (stars, localStorage) ---------------- */
  const STAR_KEY = "mk_watch";
  const getStars = () => { try { return JSON.parse(localStorage.getItem(STAR_KEY) || "[]").filter((x) => Number.isFinite(x)); } catch (_) { return []; } };
  const isStar = (id) => getStars().includes(id);
  const starTxt = (id) => (isStar(id) ? tr("★ في قايمتي", "★ Watching") : tr("☆ تابعه", "☆ Watch"));
  function toggleStar(id) {
    let a = getStars();
    a = a.includes(id) ? a.filter((x) => x !== id) : [...a, id];
    try { localStorage.setItem(STAR_KEY, JSON.stringify(a)); } catch (_) {}
    if (S.page === "watch" && S.bs) renderWatch();
  }

  /* ---------------- load ---------------- */
  async function loadBase() {
    const fresh = S.bs && Date.now() - S.bsAt < BS_TTL;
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
    if (S.live && S.live.gw === gw && Date.now() - S.live.at < 12000) return S.live;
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
      if (S.page !== "home") $("#entry").classList.add("compact");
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
      notfound: tr("الرقم ده مش لاقيينله فريق 🤔 اتأكد منه تاني.", "No team found with that ID 🤔 Double-check it."),
      rate: tr("موقع الفانتازي زحمة دلوقتي 😅 جرّب كمان دقيقة.", "The FPL site is busy right now 😅 Try again in a minute."),
      nopicks: tr("الفريق ده لسه ملوش تشكيلة في الجولة الحالية (تشكيلة الجولة الجاية بتبان بعد الديدلاين بس).", "This team has no lineup in the current gameweek yet (next gameweek's picks only show after the deadline)."),
    }[e && e.code] || tr("حصلت مشكلة في جلب البيانات من موقع الفانتازي. جرّب تاني بعد شوية.", "Couldn't load data from the FPL site. Try again in a bit.");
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
    if (s.noGame) { ptsTxt = tr("مفيش ماتش", "No match"); dim = true; }
    else if (!s.started) { ptsTxt = tr("لسه", "Not yet"); dim = true; }
    else ptsTxt = String(s.pts * (mult > 1 ? mult : 1));
    const capOn = s.pick.is_captain && !(S.view.vcUsed) && mult > 0;
    const vcOn = s.pick.is_vice_captain && S.view.vcUsed;
    const cap = capOn ? `<span class="cap">${S.view.chip === "3xc" ? "3x" : "C"}</span>` : vcOn ? `<span class="cap">${S.view.chip === "3xc" ? "3x" : "C"}</span>` : s.pick.is_captain ? `<span class="cap off">C</span>` : s.pick.is_vice_captain ? `<span class="cap v">V</span>` : "";
    const warn = e.status !== "a" ? `<span class="warn">!</span>` : "";
    const sub = s.subIn ? `<span class="sub in" title="${tr("تبديل تلقائي", "Auto-sub")}">↑</span>` : s.subOut ? `<span class="sub out" title="${tr("تبديل تلقائي", "Auto-sub")}">↓</span>` : "";
    const changed = S.prevPts && S.prevPts[e.id] !== undefined && S.prevPts[e.id] !== s.pts;
    const o10 = t10() && t10().ownership[e.id] !== undefined ? Math.round(t10().ownership[e.id]) + "%" : "—";
    const own = `<span class="owns"><i class="oa" dir="${EN ? "ltr" : "rtl"}"><u>${tr("كل", "All")}</u>\u2009<bdi dir="ltr">${Math.round(parseFloat(e.selected_by_percent) || 0)}%</bdi></i><i class="ot" dir="ltr"><u>10K</u>\u2009${o10}</i></span>`;
    const pb = s.provBonus ? `<i class="pb">+${s.provBonus}b</i>` : "";
    return `<button class="pl ${changed ? "flash" : ""}" data-id="${e.id}" aria-label="${tr("تفاصيل", "Details:")} ${esc(e.web_name)}"><div class="shirt">${shirt(e.element_type === 1)}${cap}${warn}${sub}</div><span class="nm">${esc(e.web_name)}</span><span class="pt ${dim ? "dim" : ""}">${esc(ptsTxt)}${pb}</span>${own}</button>`;
  }
  function arrow(now, prev) {
    if (!now || !prev || now === prev) return `<span class="mv same">●</span>`;
    return now < prev ? `<span class="mv up">▲</span>` : `<span class="mv down">▼</span>`;
  }
  const timeTxt = (d) => d.toLocaleTimeString(EN ? "en-US" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit", second: "2-digit" });

  // live top-10k: rebuild every sampled team's GW score from its stored picks + the live points we already fetched
  const CHIPN = { 1: "bboost", 2: "3xc", 3: "freehit", 4: "wildcard", 5: "manager" };
  function t10Live(gw) {
    const T = S.t10, live = S.live;
    if (!T || !Array.isArray(T.entries) || !T.entries.length || T.gw !== gw || !live || live.gw !== gw) return null;
    if (S.t10L && S.t10L.at === live.at && S.t10L.T === T) return S.t10L;
    const base = {};
    const b = (id) => {
      if (base[id] !== undefined) return base[id];
      const e = el(id); if (!e) return (base[id] = null);
      const L = live.map[id], fxs = fixtureFor(e.team, gw);
      const finished = fxs.length > 0 && fxs.every(fxDone);
      return (base[id] = { e, lv: L ? L.lv : null, pts: L ? L.pts : 0, provBonus: L ? L.provBonus : 0, mins: L ? L.mins : 0, started: fxs.some((f) => f.started), finished, noGame: fxs.length === 0, done: fxs.length === 0 || finished });
    };
    let sum = 0, sumG = 0, n = 0;
    for (const [ids, ci, vi, cc, hit] of T.entries) {
      const chip = CHIPN[cc] || null;
      let ok = true;
      const squad = ids.map((id, i) => {
        const o = b(id); if (!o) { ok = false; return null; }
        return { ...o, pick: { element: id, position: i + 1, multiplier: i < 11 ? (i === ci ? (chip === "3xc" ? 3 : 2) : 1) : 0, is_captain: i === ci, is_vice_captain: i === vi } };
      });
      if (!ok) continue;
      const sc = applyAutoSubs(squad, chip, null);
      const g = sc.xi.reduce((a, s) => a + s.pts * s.mult, 0) + (chip === "bboost" ? sc.bench.reduce((a, s) => a + s.pts, 0) : 0);
      sumG += g; sum += g - (hit || 0); n++;
    }
    if (!n) return null;
    S.t10L = { at: live.at, T, n, avg: Math.round((sum / n) * 10) / 10, avgGross: Math.round((sumG / n) * 10) / 10 };
    return S.t10L;
  }

  function leaguesHtml(v) {
    const all = leagueList(v.entry);
    const row = (l) => `<a class="lg" href="#/league/${l.k}${l.id}"><span class="lg-n" dir="auto">${esc(clean(l.name))}</span><span class="lg-r">${l.entry_rank ? nf.format(l.entry_rank) : "—"} ${arrow(l.entry_rank, l.entry_last_rank)}</span></a>`;
    const priv = all.filter((l) => l.k === "c" && l.league_type !== "s");
    const h2h = all.filter((l) => l.k === "h");
    const sys = all.filter((l) => l.k === "c" && l.league_type === "s");
    return `<section class="card"><h2>🏆 ${tr("دورياتك", "Your leagues")}</h2><p class="note">${tr("دوس على أي دوري تشوف الترتيب وتفتح فريق أي حد فيه.", "Tap any league to see the standings and open anyone's team.")}</p>
      <h4 class="lg-h">${tr("دوريات كلاسيك", "Classic leagues")}</h4>${priv.map(row).join("") || `<p class="empty">${tr("مفيش دوريات خاصة.", "No private leagues.")}</p>`}
      ${h2h.length ? `<h4 class="lg-h">${tr("دوريات وش لوش (H2H)", "Head-to-head leagues")}</h4>${h2h.map(row).join("")}` : ""}
      ${sys.length ? `<details class="lg-sys"><summary>${tr("دوريات عامة", "Public leagues")} (${sys.length})</summary>${sys.map(row).join("")}</details>` : ""}
    </section>`;
  }

  function top10kHtml(v) {
    const T = S.t10;
    if (!T) return "";
    const same = T.gw === v.cur.id;
    const upd = new Date(T.updated);
    const caps = T.captains.map((c) => `<div class="bar-row"><span dir="ltr">${esc(c.name)}</span><div class="bar"><i style="width:${Math.min(100, c.pct)}%"></i></div><b>${c.pct}%</b></div>`).join("");
    const TL = same ? t10Live(v.cur.id) : null;
    const tAvg = TL ? TL.avg : T.avg_points_after_hits != null ? T.avg_points_after_hits : T.avg_points;
    const diff = v.net - tAvg;
    return `<section class="card"><h2>🔝 ${tr("توب 10 آلاف", "Top 10k")}</h2>
      <p class="note">${tr("عيّنة من توب 10 آلاف", "Sample of the top 10,000")} · ${nf.format(T.sample)} ${tr("فريق", "teams")} · ${tr("الجولة", "GW")} ${T.gw} · ${tr("آخر تحديث", "updated")} ${fmtDate.format(upd)}${same ? "" : tr(" (لسه متحدّثتش للجولة دي)", " (not updated for this GW yet)")}</p>
      ${same ? `<div class="cmp3"><div class="stat"><b>${v.net}</b><span>${tr("نقطك", "Your points")}</span></div><div class="stat"><b>${tAvg}</b><span>${TL && v.anyLive ? `<span class="live-dot"></span>` : ""}${tr("متوسط توب 10k", "Top 10k average")}${TL ? tr(" · لايف", " · live") : ""}</span></div><div class="stat"><b class="${diff >= 0 ? "pos" : "neg"}" dir="ltr">${diff >= 0 ? "+" : ""}${diff.toFixed(1)}</b><span>${tr("الفرق", "Difference")}</span></div></div>
      <p class="note" style="margin-top:6px">${TL ? tr("متوسط التوب بيتحسب لايف من تشكيلات العيّنة ونقط الماتشات دلوقتي (بالتبديلات التلقائية والبونص المؤقت، بعد خصم التبديلات)؛ نقطك لايف بعد الخصم. نسب الملكية والكابتن بتتغير بس عند الديدلاين.", "The top-10k average is computed live from the sampled teams' picks and current match points (auto-subs and provisional bonus included, after hits); your points are live, after hits. Ownership and captaincy only change at the deadline.") : tr("متوسط التوب بيتحسب من النقط الرسمية وقت التحديث بعد خصم التبديلات؛ نقطك لايف بعد الخصم.", "The top-10k average uses official points at update time, after hits; your points are live, after hits.")}</p>` : ""}
      <h4 class="lg-h">${tr("الكابتن عند التوب", "Top 10k captains")}</h4>${caps}
      ${same ? `<p class="note" style="margin-top:6px">${tr("تحت كل لاعب في الملعب: «كل» = ملكيته عند كل المدربين، «10K» = ملكيته عند التوب 10 آلاف.", "Under each player on the pitch: \"All\" = ownership across all managers, \"10K\" = ownership in the top 10,000.")}</p>` : ""}
    </section>`;
  }

  function render() {
    const v = S.view, en = v.entry;
    const teamName = clean(en.name), manager = clean(`${en.player_first_name} ${en.player_last_name}`);
    const byType = (t) => v.xi.filter((s) => s.e.element_type === t);
    const rows = [4, 3, 2, 1].map((t) => `<div class="row">${byType(t).map(plBtn).join("")}</div>`).join("");
    const formation = [2, 3, 4].map((t) => byType(t).length).join("-");
    const deadline = v.next ? tr(`⏰ ديدلاين الجولة ${v.next.id}: ${fmtDate.format(new Date(v.next.deadline_time))} بتوقيت القاهرة`, `⏰ GW${v.next.id} deadline: ${fmtDate.format(new Date(v.next.deadline_time))} (Cairo time)`) : "";
        const gwr = v.gwRank ? `<b>${nf.format(v.gwRank)}</b>` : `<b class="sm">${tr("بيتحدّث بعد الماتشات", "Updates after the matches")}</b>`;
    const ovr = v.overall ? `<b>${nf.format(v.overall)} ${arrow(v.overall, v.prevOverall)}</b>` : `<b class="sm">${tr("بيتحدّث بعد الماتشات", "Updates after the matches")}</b>`;
    const prov = !v.gwFinished && (v.gwRank || v.overall) ? `<p class="note c">${tr("الرانك من آخر تحديث رسمي لموقع الفانتازي — بيتحدّث بعد الماتشات.", "Ranks are from FPL's last official update — they refresh after the matches.")}</p>` : "";
    const hi = v.cur.highest_score, avg = v.cur.average_entry_score;
    const vsAvg = avg ? v.net - avg : null;
    const subsTxt = v.subs.length ? `<div class="subs-box"><b>🔁 ${tr("تبديل تلقائي", "Auto-subs")}</b>${v.subs.map((x) => `<span><span class="sub out">↓</span> ${esc(x.out.web_name)} ${tr("←", "→")} <span class="sub in">↑</span> ${esc(x.inn.web_name)}</span>`).join("")}</div>` : "";
    const vcTxt = v.vcUsed ? `<div class="subs-box"><b>👑 ${tr("الكابتن ملعبش", "Captain didn't play")}</b><span>${tr("شارة الكابتن راحت للنايب ونقطه اتضاعفت.", "The armband went to the vice-captain and his points were doubled.")}</span></div>` : "";
    const back = !v.isOwn ? `<div class="back-row">${sessionStorage.getItem("mk_back") ? `<a class="btn-ghost" href="${esc(sessionStorage.getItem("mk_back"))}">${tr("→ رجوع للدوري", "← Back to league")}</a>` : ""}<a class="btn-ghost" href="#/team" id="myTeam">${tr("فريقي أنا", "My team")}</a></div>` : "";

    const caps = v.capCands.map((c, i) => {
      const e = c.s.e;
      return `<button class="cap-item ${i === 0 ? "top" : ""}" data-id="${e.id}"><div class="rank">${i === 0 ? crown : i + 1}</div>
        <div class="cap-main"><b dir="ltr">${esc(e.web_name)}</b> <small>${short(e.team)} • ${POS[e.element_type][1]} • ${tr("فورمة", "form")} ${esc(e.form)} • ${tr("ضد", "vs")} ${esc(oppText(e.team, v.next.id))}</small></div>
        <div class="xp"><b>${c.xp.toFixed(1)}</b><span>${tr("نقطة متوقعة", "exp. pts")}</span></div></button>`;
    }).join("") || `<p class="empty">${tr("مفيش ترشيحات دلوقتي.", "No picks right now.")}</p>`;

    const trs = v.transfers.map((t) => {
      const why = [];
      if (t.out.status !== "a") why.push(statusInfo(t.out).txt.replace(" ✅", ""));
      if (parseFloat(t.out.form) < 3) why.push(tr(`فورمة ${t.out.form} بس`, `form only ${t.out.form}`));
      why.push(tr(`${t.inn.web_name} فورمته ${t.inn.form}`, `${t.inn.web_name} form ${t.inn.form}`));
      return `<div class="tr"><div class="tr-row">
        <button class="tr-p out" data-id="${t.out.id}"><small>⬆ ${tr("اطلع منه", "Sell")}</small><b>${esc(t.out.web_name)}</b><small>${short(t.out.team)} • £${(t.out.now_cost / 10).toFixed(1)}m</small></button>
        <div class="arrow">${tr("←", "→")}</div>
        <button class="tr-p in" data-id="${t.inn.id}"><small>⬇ ${tr("هات", "Buy")}</small><b>${esc(t.inn.web_name)}</b><small>${short(t.inn.team)} • £${(t.inn.now_cost / 10).toFixed(1)}m</small></button>
      </div><div class="tr-why">${esc(why.join(" • "))} — <span class="gain">+${t.gain.toFixed(1)} ${tr("نقطة متوقعة", "exp. pts")}</span> ${tr(`في الـ${S.model.gws.length} جولات الجاية`, `over the next ${S.model.gws.length} GWs`)}</div></div>`;
    }).join("") || `<p class="empty">${tr("تشكيلتك تمام 👌 مفيش تبديل يفرق أوي في حدود فلوسك.", "Your squad looks fine 👌 No transfer within budget makes a big difference.")}</p>`;

    $("#dash").innerHTML = `
      ${back}
      <section class="card">
        <div class="team-bar"><div><div class="team-name" dir="auto">${esc(teamName)}</div><div class="team-sub" dir="auto">${esc(manager)}</div></div>
          ${v.isOwn ? `<button class="btn-ghost" id="change">${tr("غيّر الفريق", "Change team")}</button>` : ""}</div>
        <div class="screen"><div class="lbl">${v.anyLive ? `<span class="live-dot"></span>${tr("لايف", "Live")} • ` : ""}${tr("نقط الجولة", "GW points")} ${v.cur.id}</div>
          <div class="big">${v.net}</div>${v.eh.event_transfers_cost ? `<div class="lbl gross-note"><span dir="ltr">${v.gross}</span> ${tr("قبل خصم", "before the")} <span dir="ltr">−${v.eh.event_transfers_cost}</span>${tr("", " hit")}</div>` : ""}<div class="lbl">${v.chip ? `${tr("شيب", "Chip")}: ${esc(v.chip)} • ` : ""}${tr("نقط الدكة", "Bench points")} ${v.benchPts}</div></div>
        <div class="stats">
          <div class="stat"><b>${nf.format(v.liveTotal)}</b><span>${tr("الإجمالي", "Total")}</span></div>
          <div class="stat">${gwr}<span>${tr("رانك الجولة", "GW rank")}</span></div>
          <div class="stat">${ovr}<span>${tr("الرانك الكلي", "Overall rank")}</span></div>
        </div>
        ${prov}
        <div class="stats">
          <div class="stat"><b>${hi || "—"}</b><span>${tr("أعلى نقط الجولة", "GW highest")}</span></div>
          <div class="stat"><b>${avg || "—"}</b><span>${tr("المتوسط", "Average")}</span></div>
          <div class="stat"><b class="${vsAvg === null ? "" : vsAvg >= 0 ? "pos" : "neg"}" dir="ltr">${vsAvg === null ? "—" : (vsAvg >= 0 ? "+" : "") + vsAvg}</b><span>${tr("إنت ضد المتوسط", "You vs average")}</span></div>
        </div>
        <div class="stats two"><div class="stat"><b>£${v.bank.toFixed(1)}m</b><span>${tr("البنك", "Bank")}</span></div><div class="stat"><b dir="ltr">${formation}</b><span>${tr("الخطة", "Formation")}</span></div></div>
        ${deadline ? `<div class="deadline">${esc(deadline)}</div>` : ""}
        <div class="refresh-row"><span>${v.anyLive ? `<span class="live-dot"></span>${tr("لايف", "Live")} · ` : ""}${tr("آخر تحديث", "Updated")} ${timeTxt(v.updated)}</span><button class="btn-ghost" id="refresh">${tr("حدّث دلوقتي", "Refresh now")}</button></div>
      </section>
      <section class="card">
        <h2>${tr("تشكيلتك", "Your lineup")} <small class="fm">${formation}</small></h2><p class="note">${tr("دوس على أي لاعب تشوف تفاصيله. النقط لايف من الماتشات، والبونص المؤقت (b) محسوب من الـBPS لحد ما يتأكد رسمياً.", "Tap any player for details. Points are live; provisional bonus (b) is worked out from BPS until it's confirmed.")}</p>
        ${subsTxt}${vcTxt}
        <div class="pitch">${rows}</div>
        <div class="bench"><div class="bench-title">${sofa}<span>${tr("الدكة — الكنبة", "Bench — The Sofa")}</span></div><div class="row">${v.bench.map(plBtn).join("")}</div></div>
        <div class="legend">${tr("C كابتن • V نايب الكابتن • ! لاعب عليه خبر • ↑↓ تبديل تلقائي", "C captain • V vice-captain • ! player news • ↑↓ auto-sub")}</div>
      </section>
      ${leaguesHtml(v)}
      ${top10kHtml(v)}
      ${v.next && v.isOwn ? `<section class="card"><h2>👑 ${tr(`كابتن الجولة ${v.next.id}؟`, `GW${v.next.id} captain?`)}</h2><p class="note">${tr("ترشيحات من توقعات مدرب الكنبة — <b>توقعات تقريبية</b> محسوبة من الفورمة والدقايق وصعوبة الماتش وخطورة اللاعب الهجومية، مش أرقام رسمية.", "Picks from the El Kanaba model — <b>approximate predictions</b> from form, minutes, fixture difficulty and attacking threat, not official numbers.")}</p><div class="cap-list">${caps}</div></section>
      <section class="card"><h2>🔄 ${tr("تبديلات مقترحة", "Suggested transfers")}</h2><p class="note">${tr(`<b>توقعات تقريبية</b> للـ${S.model.gws.length} جولات الجاية، في حدود البنك + سعر اللاعب الحالي (سعر البيع الحقيقي ممكن يكون أقل شوية).`, `<b>Approximate predictions</b> for the next ${S.model.gws.length} GWs, within bank + the player's current price (the real selling price may be a little lower).`)}</p>${trs}</section>` : ""}
    `;
    $("#dash").hidden = S.page === "home";
    const ch = $("#change");
    if (ch) ch.onclick = () => { $("#entry").classList.remove("compact"); $("#entry").scrollIntoView({ behavior: "smooth" }); $("#teamId").focus(); };
    $("#refresh").onclick = () => loadTeam(S.teamId);
    $("#dash").querySelectorAll("[data-id]").forEach((b) => (b.onclick = () => openSheet(+b.dataset.id)));
    if (S.page !== "home") $("#entry").hidden = !v.isOwn;
    if (v.isOwn) { try { localStorage.setItem("mk_team_name", clean(en.name)); } catch (_) {} }
  }

  /* ---------------- league standings ---------------- */
  async function loadLeague(key, page, { quiet } = {}) {
    const box = $("#leagueBox");
    const k = key[0], id = key.slice(1);
    if (!quiet) box.innerHTML = `<div class="loading"><div class="ball"></div><span>${tr("بنجيب الترتيب…", "Loading standings…")}</span></div>`;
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
      box.innerHTML = `<section class="card"><p class="err">${esc(e.code === "notfound" ? tr("الدوري ده مش موجود أو خاص.", "This league doesn't exist or is private.") : apiMsg(e))}</p><a class="btn-ghost" href="#/team">${tr("رجوع", "Back")}</a></section>`;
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
    }).join("") || `<p class="empty">${tr("الدوري لسه فاضي.", "This league is still empty.")}</p>`;
    const note = k === "h" ? tr("دوري وش لوش: العمود الأول نقط الفانتازي، والإجمالي نقط الدوري.", "Head-to-head: the first column is FPL points, the total is league points.") : live ? `<span class="live-dot"></span>${tr("نقط الجولة والإجمالي لايف (محسوبين بالتبديل التلقائي والبونص المؤقت) — الترتيب الرسمي بيتحدّث بعد الماتشات.", "GW points and totals are live (with auto-subs and provisional bonus) — the official order updates after the matches.")}` : tr("الأرقام الرسمية من موقع الفانتازي — بتتحدّث بعد الماتشات.", "Official FPL numbers — they update after the matches.");
    $("#leagueBox").innerHTML = `
      <div class="back-row"><a class="btn-ghost" href="#/team">${tr("→ فريقي", "← My team")}</a></div>
      <section class="card">
        ${opts ? `<select id="lgSel" class="lg-sel" aria-label="${tr("اختار الدوري", "Choose league")}">${opts}</select>` : ""}
        <h2 dir="auto">${esc(clean(d.league?.name || ""))}</h2>
        <p class="note">${note}</p>
        <div class="st-head"><span>${tr("الترتيب", "Rank")}</span><span>${tr("الفريق", "Team")}</span><span>${tr("الجولة", "GW")}</span><span>${tr("الإجمالي", "Total")}</span></div>
        ${rows}
        <div class="pager">${L.page > 1 ? `<a class="btn-ghost" href="#/league/${L.key}/${L.page - 1}">${tr("اللي قبله", "Previous")}</a>` : "<span></span>"}<span class="note">${tr("صفحة", "Page")} ${L.page}</span>${d.standings?.has_next ? `<a class="btn-ghost" href="#/league/${L.key}/${L.page + 1}">${tr("اللي بعده", "Next")}</a>` : "<span></span>"}</div>
        <div class="refresh-row"><span>${gwLiveNow() ? `<span class="live-dot"></span>${tr("لايف", "Live")} · ` : ""}${tr("آخر تحديث", "Updated")} ${timeTxt(L.updated)}</span></div>
      </section>`;
    const sel = $("#lgSel"); if (sel) sel.onchange = () => (location.hash = "#/league/" + sel.value);
    $("#leagueBox").querySelectorAll(".st-row").forEach((a) => (a.onclick = () => sessionStorage.setItem("mk_back", location.hash)));
  }

  /* ---------------- player sheet ---------------- */
  function openSheet(id) {
    const e = el(id), v = S.view && S.page === "team" ? S.view : null;
    const cur = S.bs ? curGw() : null;
    const sq = v ? v.squad.find((s) => s.e.id === id) : null;
    const liveP = S.live && cur && S.live.gw === cur.id && S.live.map[id] ? S.live.map[id].pts : null;
    const lv = sq?.lv || null;
    const head = `<span class="pos-badge">${POS[e.element_type][0]}</span><div class="t"><h3>${esc(e.web_name)}</h3><small>${esc(team(e.team)?.name)} • ${POS[e.element_type][1]} • £${(e.now_cost / 10).toFixed(1)}m</small></div><button class="x" aria-label="${tr("اقفل", "Close")}">✕</button>`;

    let gw = "";
    if (sq) {
      const chips = [];
      (lv?.explain || []).forEach((fxp) => fxp.stats.forEach((st) => {
        if (st.identifier === "minutes" || !st.value) return;
        chips.push(`<span class="chip">${STAT_L[st.identifier] || esc(st.identifier)} ×${st.value} (${st.points >= 0 ? "+" : ""}${st.points})</span>`);
      }));
      const state = sq.noGame ? tr("مفيش ماتش الجولة دي", "no match this GW") : !sq.started ? tr("الماتش لسه مبدأش", "match not started") : sq.finished ? tr("الماتش خلص", "match finished") : tr("الماتش شغال دلوقتي", "match in progress");
      gw = `<h4>${tr("الجولة دي", "This GW")} • ${v.cur.id}</h4><div class="gw-pts"><span class="n">${sq.pts}</span><span>${tr(`نقطة • لعب ${sq.mins} دقيقة`, `pts • played ${sq.mins} min`)} • ${state}</span></div>
        ${(() => { const x = [...v.xi, ...v.bench].find((y) => y.e.id === id); const m = x ? x.mult : 0; return (m > 1 ? `<div class="chip" style="display:inline-block;margin-top:6px">${tr("كابتن", "Captain")} ×${m} = ${sq.pts * m}</div>` : "") + (x && x.subIn ? `<div class="chip" style="display:inline-block;margin-top:6px">↑ ${tr("دخل تبديل تلقائي", "came on as auto-sub")}</div>` : "") + (x && x.subOut ? `<div class="chip" style="display:inline-block;margin-top:6px">↓ ${tr("طلع تبديل تلقائي", "auto-subbed off")}</div>` : "") + (sq.provBonus ? `<div class="chip" style="display:inline-block;margin-top:6px">${tr("بونص مؤقت", "Provisional bonus")} +${sq.provBonus}</div>` : ""); })()}
        <div class="chips">${chips.join("") || ""}</div>`;
    } else {
      gw = cur ? `<h4>${tr("الجولة دي", "This GW")} • ${cur.id}</h4><div class="gw-pts"><span class="n">${liveP != null ? liveP : e.event_points}</span><span>${tr("نقطة", "pts")}</span></div>` : "";
    }

    const st = statusInfo(e);
    const statusHtml = `<h4>${tr("حالته", "Status")}</h4><div class="status ${st.cls}">${esc(st.txt)}${e.news ? `<div style="margin-top:6px;color:var(--muted);font-size:13px" dir="ltr">${esc(e.news)}</div>` : ""}</div>`;

    const cells = [
      [e.total_points, tr("نقط الموسم", "Season points")], [e.form, tr("الفورمة", "Form")], [e.points_per_game, tr("معدل نقط / ماتش", "Points / match")],
      [e.goals_scored, tr("أهداف", "Goals")], [e.assists, tr("أسيست", "Assists")], [e.clean_sheets, tr("كلين شيت", "Clean sheets")],
      [e.bonus, tr("بونص", "Bonus")], [nf.format(e.minutes), tr("دقايق الموسم", "Season minutes")], [e.selected_by_percent + "%", tr("ملكية اللاعب (الكل)", "Ownership (all)")], [t10() && t10().ownership[e.id] !== undefined ? t10().ownership[e.id] + "%" : "—", tr("ملكيته في توب 10k", "Top 10k ownership")],
      [e.expected_goals, tr("xG أهداف متوقعة", "xG expected goals")], [e.expected_assists, tr("xA أسيست متوقع", "xA expected assists")], [e.ict_index, tr("مؤشر ICT", "ICT index")],
    ];
    if (e.element_type === 1) cells.splice(3, 2, [e.saves, tr("تصديات", "Saves")], [e.goals_conceded, tr("أهداف عليه", "Goals conceded")]);
    const season = `<h4>${tr("الموسم كله", "Whole season")}</h4><div class="grid">${cells.map(([a, b]) => `<div class="stat"><b>${esc(a)}</b><span>${b}</span></div>`).join("")}</div>`;

    const fxRows = S.model.gws.map((g, i) => {
      const fl = S.model.tf[e.team + "-" + g] || [];
      if (!fl.length) return `<div class="fx-row"><span>${tr("الجولة", "GW")} ${g}</span><span>${tr("مفيش ماتش", "No match")}</span></div>`;
      return fl.map((f) => `<div class="fx-row"><span>${tr("الجولة", "GW")} ${g} • ${tr("ضد", "vs")} ${short(f.opp)} ${f.home ? tr("(على ملعبه)", "(H)") : tr("(بره)", "(A)")}</span><span><span class="fdr fdr-${f.fdr}">${f.fdr}</span> ${i === 0 ? `• <b>${S.model.xp[e.id].per[i].toFixed(1)}</b> ${tr("متوقعة", "expected")}` : ""}</span></div>`).join("");
    }).join("");
    const nextHtml = `<h4>${tr("الماتشات الجاية", "Next fixtures")}</h4><div class="fx">${fxRows}</div><p class="note" style="margin-top:8px">${tr("الرقم الملوّن = صعوبة الماتش (1 سهل ← 5 صعب جداً). أول ماتش:", "Coloured number = fixture difficulty (1 easy → 5 very hard). First match:")} ${fdrWord((S.model.tf[e.team + "-" + S.model.gws[0]] || [{ fdr: 3 }])[0].fdr)}. ${tr("النقط المتوقعة <b>توقعات تقريبية</b>.", "Expected points are <b>approximate predictions</b>.")}</p>`;

    const sh = $("#sheet");
    sh.querySelector(".sheet-head").innerHTML = head;
    const body = sh.querySelector(".sheet-body");
    body.innerHTML = gw + statusHtml + season + nextHtml + `<div class="sheet-actions"><button class="btn-ghost star-btn ${isStar(e.id) ? "on" : ""}" id="sheetStar">${starTxt(e.id)}</button><button class="btn-neon" id="sheetCmp">⚖️ ${tr(`قارن ${esc(e.web_name)} بلاعب تاني`, `Compare ${esc(e.web_name)}`)}</button></div>`;
    body.querySelector("#sheetCmp").onclick = () => { closeSheet(); location.hash = "#/compare/" + e.id; };
    body.querySelector("#sheetStar").onclick = (ev) => { toggleStar(e.id); ev.currentTarget.classList.toggle("on", isStar(e.id)); ev.currentTarget.textContent = starTxt(e.id); };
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
      $("#cmpErr").textContent = apiMsg(e);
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
    if (q.trim().length >= 2 && !list.length) { box.innerHTML = `<p class="empty">${tr("مش لاقيين لاعب بالاسم ده 🤔 جرّب الاسم بالإنجليزي.", "No player found with that name 🤔")}</p>`; return; }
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
      if (CMP.ids.length >= 3) { $("#cmpErr").textContent = tr("أقصى حاجة 3 لاعيبة — شيل واحد الأول.", "Max 3 players — remove one first."); $("#cmpErr").hidden = false; return; }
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
    picked.innerHTML = ps.map((e) => `<span class="pick-chip">${esc(e.web_name)}<button data-rm="${e.id}" aria-label="${tr("شيل", "Remove")}">✕</button></span>`).join("");
    picked.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => addCmp(+b.dataset.rm)));
    if (ps.length < 2) {
      out.innerHTML = `<section class="card"><p class="empty">${ps.length ? tr("اختار لاعب كمان عشان نقارن 👆", "Pick one more player to compare 👆") : tr("اختار لاعبين من البحث فوق عشان نقارن بينهم 👆", "Pick players from the search above to compare them 👆")}</p></section>`;
      return;
    }
    const n = ps.length, cols = `grid-template-columns:repeat(${n},1fr)`;
    const X = S.model.xp, gw1 = S.model.gws[0];
    const m90 = (e) => Math.max(e.minutes, 1) / 90;
    const best = [...ps].sort((a, b) => X[b.id].next - X[a.id].next);
    const top = best[0], gap = X[top.id].next - X[best[1].id].next;

    const heads = `<div class="cmp-heads" style="${cols}">${ps.map((e) => `<div class="cmp-head ${e.id === top.id && gap >= 0.3 ? "best" : ""}">
      <div class="photo">${imgTag(e)}</div><b>${esc(e.web_name)}</b><small>${esc(short(e.team))} • ${POS[e.element_type][1]}</small><small>£${(e.now_cost / 10).toFixed(1)}m • ${tr("ملكية", "owned")} ${esc(e.selected_by_percent)}%</small><button class="star-mini ${isStar(e.id) ? "on" : ""}" data-star="${e.id}" aria-label="${tr("تابعه", "Watch")}">${isStar(e.id) ? "★" : "☆"}</button></div>`).join("")}</div>`;

    const verdict = gap < 0.3
      ? `<div class="verdict">${tr(`متقاربين أوي للجولة ${gw1} 🤝 — ${esc(top.web_name)} متقدم بشعرة`, `Too close to call for GW${gw1} 🤝 — ${esc(top.web_name)} by a whisker`)}<small>${tr("توقعات تقريبية من مدرب الكنبة، مش ضمان", "Approximate predictions from El Kanaba, not a guarantee")}</small></div>`
      : `<div class="verdict">${tr(`الأفضل للجولة الجاية: ${esc(top.web_name)} 🔥 — ${X[top.id].next.toFixed(1)} نقطة متوقعة`, `Best for next GW: ${esc(top.web_name)} 🔥 — ${X[top.id].next.toFixed(1)} expected pts`)}<small>${tr("توقعات تقريبية من مدرب الكنبة، مش ضمان", "Approximate predictions from El Kanaba, not a guarantee")}</small></div>`;

    // rows: [label, getter, mode] mode: "max" | "none" | "txt"
    const num = (v) => parseFloat(v) || 0;
    const rows = [
      ["sec", tr("التوقعات", "Predictions")],
      [tr(`نقط متوقعة الجولة ${gw1}`, `Expected pts GW${gw1}`), (e) => X[e.id].next, "max", (v) => v.toFixed(1)],
      [tr(`نقط متوقعة آخر ${S.model.gws.length} جولات`, `Expected pts next ${S.model.gws.length} GWs`), (e) => X[e.id].sum, "max", (v) => v.toFixed(1)],
      [tr("الماتشات الجاية", "Next fixtures"), null, "fx"],
      [tr("حالته", "Status"), null, "status"],
      ["sec", tr("الموسم كله", "Whole season")],
      [tr("نقط الموسم", "Season points"), (e) => e.total_points, "max"],
      [tr("الفورمة", "Form"), (e) => num(e.form), "max", (v) => v.toFixed(1)],
      [tr("معدل نقط / ماتش", "Points / match"), (e) => num(e.points_per_game), "max", (v) => v.toFixed(1)],
      [tr("أهداف", "Goals"), (e) => e.goals_scored, "max"],
      [tr("أسيست", "Assists"), (e) => e.assists, "max"],
      [tr("كلين شيت", "Clean sheets"), (e) => e.clean_sheets, "max"],
      [tr("بونص", "Bonus"), (e) => e.bonus, "max"],
      [tr("دقايق", "Minutes"), (e) => e.minutes, "max", (v) => nf.format(v)],
      [tr("xG لكل 90 دقيقة", "xG per 90"), (e) => num(e.expected_goals) / m90(e), "max", (v) => v.toFixed(2)],
      [tr("xA لكل 90 دقيقة", "xA per 90"), (e) => num(e.expected_assists) / m90(e), "max", (v) => v.toFixed(2)],
      [tr("مؤشر ICT", "ICT index"), (e) => num(e.ict_index), "max", (v) => v.toFixed(1)],
      [tr("نقط لكل مليون", "Points per £m"), (e) => e.total_points / (e.now_cost / 10), "max", (v) => v.toFixed(1)],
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
      <p class="note" style="margin-top:12px">${tr("الأخضر = الأحسن في السطر ده. الأرقام من موقع الفانتازي الرسمي، والنقط المتوقعة <b>توقعات تقريبية</b>. صعوبة الماتش: 1 سهل ← 5 صعب جداً، (H) على ملعبه، (A) بره.", "Green = best in that row. Numbers from the official FPL site; expected points are <b>approximate predictions</b>. Difficulty: 1 easy → 5 very hard, (H) home, (A) away.")}</p></section>`;
    wireImgs(out);
    out.querySelectorAll("[data-star]").forEach((b) => (b.onclick = () => { toggleStar(+b.dataset.star); b.classList.toggle("on", isStar(+b.dataset.star)); b.textContent = isStar(+b.dataset.star) ? "★" : "☆"; }));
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



  /* ---------------- players to watch (#/watch) ---------------- */
  const W = { prev: {}, finKey: null, note: "", noteAt: 0, sort: "xp", updated: null, busy: false };
  const money = (c) => `£${(c / 10).toFixed(1)}m`;
  const priceChg = (e) => {
    const c = e.cost_change_event || 0;
    if (!c) return "";
    return `<i class="pc ${c > 0 ? "up" : "down"}" dir="ltr">${c > 0 ? "▲" : "▼"}${Math.abs(c / 10).toFixed(1)}</i>`;
  };
  function fx3(e) {
    return S.model.gws.map((g) => {
      const fl = S.model.tf[e.team + "-" + g] || [];
      if (!fl.length) return `<span class="f3 none">GW${g} —</span>`;
      return fl.map((f) => `<span class="f3 fdr-${f.fdr}" dir="ltr">${esc(short(f.opp))}${f.home ? "" : tr(" (ب)", " (A)")}</span>`).join("");
    }).join("");
  }
  function liveOf(e) {
    const cur = curGw(); if (!cur || !S.live || S.live.gw !== cur.id) return null;
    const fxs = fixtureFor(e.team, cur.id);
    if (!fxs.some((f) => f.started)) return null;
    const L = S.live.map[e.id];
    return { pts: L ? L.pts : 0, live: fxs.some((f) => f.started && !fxDone(f)) };
  }
  function flagOf(e) {
    if (e.status === "a") return "";
    const st = statusInfo(e);
    return `<div class="w-flag ${st.cls}">⚠ ${esc(st.txt)}${e.news ? ` · <span dir="ltr">${esc(e.news)}</span>` : ""}</div>`;
  }
  function whyTags(e) {
    const t = [];
    const fl = S.model.tf[e.team + "-" + S.model.gws[0]] || [];
    if (e.penalties_order === 1) t.push(tr("بيشوط الجزاء", "takes penalties"));
    else if (e.direct_freekicks_order === 1 || e.corners_and_indirect_freekicks_order === 1) t.push(tr("بيلعب الكرات الثابتة", "set pieces"));
    if (fl.length > 1) t.push(tr("ماتشين الجولة دي", "double gameweek"));
    else if (fl.length && fl[0].fdr <= 2) t.push(tr("ماتش سهل", "easy fixture"));
    if (parseFloat(e.form) >= 5) t.push(tr("في الفورمة", "in form"));
    if ((e.cost_change_event || 0) > 0) t.push(tr("سعره طالع", "price rising"));
    if (e.now_cost <= 55) t.push(tr("رخيص", "cheap"));
    if (!t.length) t.push(tr("دقايق ثابتة", "regular minutes"));
    return t.slice(0, 3);
  }
  const sig = (e) => { const lv = liveOf(e); return `${S.model.xp[e.id].next.toFixed(1)}|${lv ? lv.pts : "-"}|${e.form}|${e.now_cost}|${e.selected_by_percent}|${e.status}`; };
  function starBtn(id) { return `<button class="star-mini ${isStar(id) ? "on" : ""}" data-star="${id}" aria-label="${tr("تابعه", "Watch")}">${isStar(id) ? "★" : "☆"}</button>`; }

  function differentials() {
    const X = S.model.xp, cap = { 1: 1, 2: 3, 3: 4, 4: 3 }, used = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const pool = S.bs.elements.filter((e) => !e.removed && e.status === "a" && (e.chance_of_playing_next_round == null || e.chance_of_playing_next_round >= 75)
      && parseFloat(e.selected_by_percent) < 10 && e.minutes >= 180 && X[e.id] && X[e.id].next > 0).sort((a, b) => X[b.id].next - X[a.id].next);
    const out = [];
    for (const e of pool) { if (used[e.element_type] >= cap[e.element_type]) continue; used[e.element_type]++; out.push(e); if (out.length === 10) break; }
    return out;
  }

  function diffCard(e, i) {
    const X = S.model.xp[e.id], lv = liveOf(e), s = sig(e), changed = W.prev[e.id] !== undefined && W.prev[e.id] !== s;
    const live = lv ? `<span class="w-live ${lv.live ? "on" : ""}">${lv.live ? `<span class="live-dot"></span>` : ""}${tr(`نقطه في الجولة ${curGw().id}`, `GW${curGw().id} pts`)} <b>${lv.pts}</b></span>` : "";
    return `<div class="w-card diff ${changed ? "flash" : ""}" data-open="${e.id}">
      <div class="w-rank">${i + 1}</div>${imgTag(e, "w-ph")}
      <div class="w-main"><div class="w-top"><b dir="ltr">${esc(e.web_name)}</b>${starBtn(e.id)}</div>
        <small>${esc(short(e.team))} • ${POS[e.element_type][1]} • ${money(e.now_cost)}${priceChg(e)} • ${tr("ملكية", "owned")} ${esc(e.selected_by_percent)}% • ${tr("فورمة", "form")} ${esc(e.form)}</small>
        <div class="w-fx">${fx3(e)}</div>
        <div class="w-tags">${whyTags(e).map((t) => `<span>${esc(t)}</span>`).join("")}</div>${live}</div>
      <div class="w-xp"><b>${X.next.toFixed(1)}</b><span>${tr("متوقعة", "exp.")}</span><small>${tr(`${S.model.gws.length} جولات:`, `${S.model.gws.length} GWs:`)} ${X.sum.toFixed(1)}</small></div></div>`;
  }

  function watchRow(e) {
    const X = S.model.xp[e.id], lv = liveOf(e), s = sig(e), changed = W.prev[e.id] !== undefined && W.prev[e.id] !== s;
    return `<div class="w-card ${changed ? "flash" : ""}" data-open="${e.id}">${imgTag(e, "w-ph")}
      <div class="w-main"><div class="w-top"><b dir="ltr">${esc(e.web_name)}</b>${starBtn(e.id)}</div>
        <small>${esc(short(e.team))} • ${POS[e.element_type][1]} • ${money(e.now_cost)}${priceChg(e)} • ${tr("فورمة", "form")} ${esc(e.form)} • ${tr("ملكية", "owned")} ${esc(e.selected_by_percent)}%</small>
        ${flagOf(e)}<div class="w-fx">${fx3(e)}</div>
        ${lv ? `<span class="w-live ${lv.live ? "on" : ""}">${lv.live ? `<span class="live-dot"></span>` : ""}${tr(`نقطه في الجولة ${curGw().id}`, `GW${curGw().id} pts`)} <b>${lv.pts}</b></span>` : ""}</div>
      <div class="w-xp"><b>${X.next.toFixed(1)}</b><span>${tr("متوقعة", "exp.")}</span></div></div>`;
  }

  function miniList(title, list, metric) {
    if (!list.length) return "";
    return `<section class="card"><h2 class="sm-h">${title}</h2><div class="w-mini">${list.map((e) => `<div class="w-mi" data-open="${e.id}">${imgTag(e, "w-ph sm")}<div class="w-main"><b dir="ltr">${esc(e.web_name)}</b><small>${esc(short(e.team))} • ${money(e.now_cost)} • ${esc(e.selected_by_percent)}%</small></div><span class="w-met">${metric(e)}</span>${starBtn(e.id)}</div>`).join("")}</div></section>`;
  }

  function renderWatch() {
    const box = $("#watchBox"); if (!box || !S.bs || !S.model) return;
    const next = nextGw(), cur = curGw(), gwN = next ? next.id : S.model.gws[0];
    const X = S.model.xp;
    const diffs = differentials();
    const stars = getStars().map(el).filter(Boolean);
    const sorter = { xp: (a, b) => X[b.id].next - X[a.id].next, form: (a, b) => parseFloat(b.form) - parseFloat(a.form), price: (a, b) => b.now_cost - a.now_cost }[W.sort];
    stars.sort(sorter);
    const live = gwLiveNow();
    const els = S.bs.elements.filter((e) => !e.removed);
    const tin = [...els].sort((a, b) => b.transfers_in_event - a.transfers_in_event).slice(0, 5);
    const up = els.filter((e) => e.cost_change_event > 0).sort((a, b) => b.cost_change_event - a.cost_change_event || b.transfers_in_event - a.transfers_in_event).slice(0, 5);
    const down = els.filter((e) => e.cost_change_event < 0).sort((a, b) => a.cost_change_event - b.cost_change_event || b.transfers_out_event - a.transfers_out_event).slice(0, 5);
    const inj = els.filter((e) => e.status !== "a" && parseFloat(e.selected_by_percent) > 10).sort((a, b) => parseFloat(b.selected_by_percent) - parseFloat(a.selected_by_percent)).slice(0, 5);
    const oldInp = $("#wSearch"), keepQ = oldInp ? oldInp.value : "", keepFocus = oldInp && document.activeElement === oldInp;
    const note = W.note && Date.now() - W.noteAt < 3 * 3600000 ? `<p class="w-note">🔄 ${esc(W.note)}</p>` : "";

    box.innerHTML = `
      <section class="card w-hero">
        <h2>🎯 ${tr(`دفرنشال الجولة ${gwN}`, `GW${gwN} differentials`)}</h2>
        <p class="note">${tr("لاعيبة ملكيتهم أقل من 10% ومتوقع إنهم يجيبوا — مرتّبين بالنقط المتوقعة للجولة الجاية من موديل مدرب الكنبة. <b>توقعات تقريبية</b>، مش ضمان.", "Players under 10% ownership expected to deliver — ranked by next-GW expected points from the El Kanaba model. <b>Approximate predictions</b>, not a guarantee.")}</p>
        <div class="w-status"><span class="w-badge">${tr(`اتحدّث للجولة ${gwN}`, `Updated for GW${gwN}`)}</span><span>${live ? `<span class="live-dot"></span>${tr("لايف", "Live")} · ` : ""}${tr("آخر تحديث", "Updated")} ${timeTxt(W.updated || new Date())}</span></div>
        <p class="note">${tr("النقط والدقايق بتتحدّث لايف كل 20 ثانية وقت الماتشات. الأسعار بتتغير مرة واحدة في اليوم من موقع الفانتازي نفسه (حوالي 3:30 الفجر بتوقيت القاهرة)، والملكية وأرقام الشراء والبيع كل كام دقيقة.", "Points and minutes update live every 20s during matches. Prices change only once a day on FPL's side (around 3:30 AM Cairo); ownership and transfer counts every few minutes.")}</p>
        ${note}
        <div class="w-list">${diffs.map(diffCard).join("") || `<p class="empty">${tr("مفيش دفرنشال دلوقتي.", "No differentials right now.")}</p>`}</div>
        <p class="note" style="margin-top:8px">${tr("الرقم الكبير = نقط متوقعة الجولة الجاية، وتحته مجموع الـ3 جولات. الألوان = صعوبة الماتش (أخضر سهل ← أحمر صعب). القايمة بتتحسب من جديد مع كل ماتش وكل جولة.", "Big number = next-GW expected points, below it the 3-GW total. Colours = fixture difficulty (green easy → red hard). The list is recomputed after every match and every gameweek.")}</p>
      </section>
      <section class="card">
        <h2>⭐ ${tr("قايمتي", "My watchlist")}</h2>
        <p class="note">${tr("دوّر على أي لاعب ودوس ☆ عشان تتابعه. القايمة محفوظة على موبايلك بس.", "Search any player and tap ☆ to watch him. Saved on your phone only.")}</p>
        <div class="search-box"><input id="wSearch" type="search" placeholder="${tr("مثلاً هالاند أو Haaland أو LIV", "e.g. Haaland or LIV")}" autocomplete="off" dir="auto"></div>
        <div id="wResults" class="cmp-results"></div>
        ${stars.length ? `<div class="w-sort"><span>${tr("رتّب بـ", "Sort by")}</span>${[["xp", tr("المتوقع", "Exp. pts")], ["form", tr("الفورمة", "Form")], ["price", tr("السعر", "Price")]].map(([k, l]) => `<button class="${W.sort === k ? "on" : ""}" data-sort="${k}">${l}</button>`).join("")}</div>` : ""}
        <div class="w-list">${stars.map(watchRow).join("") || `<p class="empty">${tr("لسه مفيش لاعيبة في قايمتك — دوس ☆ على أي لاعب.", "No players yet — tap ☆ on any player.")}</p>`}</div>
      </section>
      <h3 class="w-sec">👀 ${tr("عين المدرب", "Coach's picks to watch")}</h3>
      ${miniList(`🔥 ${tr("الأكتر شراء الجولة دي", "Most transferred in this GW")}`, tin, (e) => `<span dir="ltr">+${nf.format(e.transfers_in_event)}</span>`)}
      ${miniList(`📈 ${tr("سعرهم طلع", "Price risers")}`, up, (e) => `<span class="pc up" dir="ltr">▲${(e.cost_change_event / 10).toFixed(1)}</span>`)}
      ${miniList(`📉 ${tr("سعرهم نزل", "Price fallers")}`, down, (e) => `<span class="pc down" dir="ltr">▼${Math.abs(e.cost_change_event / 10).toFixed(1)}</span>`)}
      ${miniList(`🚑 ${tr("أخبار إصابات لاعيبة مشهورة", "Injury news on popular players")}`, inj, (e) => { const st = statusInfo(e); return `<span class="w-flag-s ${st.cls}">${e.chance_of_playing_next_round != null ? e.chance_of_playing_next_round + "%" : "✕"}</span>`; })}
    `;
    W.prev = {}; [...diffs, ...stars].forEach((e) => (W.prev[e.id] = sig(e)));
    wireImgs(box);
    box.querySelectorAll("[data-star]").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); toggleStar(+b.dataset.star); }));
    box.querySelectorAll("[data-open]").forEach((c) => (c.onclick = () => openSheet(+c.dataset.open)));
    box.querySelectorAll("[data-sort]").forEach((b) => (b.onclick = () => { W.sort = b.dataset.sort; renderWatch(); }));
    const inp = $("#wSearch"); let tmo = null;
    const doSearch = () => {
      const q = inp.value, list = searchPlayers(q), r = $("#wResults");
      if (q.trim().length >= 2 && !list.length) { r.innerHTML = `<p class="empty">${tr("مش لاقيين لاعب بالاسم ده 🤔 جرّب الاسم بالإنجليزي.", "No player found with that name 🤔")}</p>`; return; }
      r.innerHTML = list.map((e) => `<button class="cmp-res" data-ws="${e.id}">${imgTag(e)}<div><b>${esc(e.web_name)}</b><small>${esc(team(e.team)?.name)} • ${POS[e.element_type][1]} • ${money(e.now_cost)}</small></div><span class="add">${isStar(e.id) ? "★" : "☆"}</span></button>`).join("");
      wireImgs(r);
      r.querySelectorAll("[data-ws]").forEach((b) => (b.onclick = () => { toggleStar(+b.dataset.ws); }));
    };
    inp.oninput = () => { clearTimeout(tmo); tmo = setTimeout(doSearch, 120); };
    if (keepQ) { inp.value = keepQ; doSearch(); if (keepFocus) inp.focus(); }
  }

  async function loadWatch({ quiet } = {}) {
    const box = $("#watchBox");
    if (W.busy) return; W.busy = true;
    if (!quiet && !S.bs) box.innerHTML = `<div class="loading"><div class="ball"></div><span>${tr("بنجيب اللاعيبة…", "Loading players…")}</span></div>`;
    try {
      const fx = await api("fixtures/");
      const fin = fx.filter(fxDone);
      const finKey = fin.map((f) => f.id).join(",");
      const needBs = !S.bs || Date.now() - (S.bsAt || 0) > BS_TTL || (W.finKey !== null && finKey !== W.finKey);
      if (needBs) { S.bs = await api("bootstrap-static/"); S.bsAt = Date.now(); }
      if (W.finKey !== null && finKey !== W.finKey) {
        const old = new Set(W.finKey.split(","));
        const just = fin.filter((f) => !old.has(String(f.id)));
        if (just.length) { const f = just[just.length - 1]; W.note = tr(`اتحدّث بعد ماتش ${short(f.team_h)} × ${short(f.team_a)}`, `Updated after ${short(f.team_h)} v ${short(f.team_a)}`); W.noteAt = Date.now(); }
      }
      S.fx = fx; W.finKey = finKey;
      const next = nextGw();
      S.model = buildModel(S.bs, fx, next ? next.id : 38);
      const cur = curGw();
      if (cur && fx.some((f) => f.event === cur.id && f.started)) { if (quiet) S.live = null; await getLive(cur.id).catch(() => null); }
      W.updated = new Date(); S.lastRefresh = Date.now();
      if (S.page === "watch") renderWatch();
    } catch (e) {
      if (e.code === "rate") S.pausedUntil = Date.now() + 120000;
      if (!quiet) box.innerHTML = `<section class="card"><p class="err">${esc(apiMsg(e))}</p></section>`;
    } finally { W.busy = false; }
  }

  /* ---------------- home ---------------- */
  function showHome() {
    sessionStorage.removeItem("mk_back");
    $("#dash").hidden = true; $("#loading").hidden = true;
    $("#entry").hidden = false; $("#entry").classList.remove("compact"); $("#entryErr").hidden = true;
    const saved = localStorage.getItem(LS_KEY), box = $("#homeMy");
    if (saved) {
      const nm = localStorage.getItem("mk_team_name") || "";
      box.innerHTML = `<a class="card home-my" href="#/team"><span class="hm-ic">⚽</span><span class="hm-t"><b>${tr("فريقي", "My team")}</b><small dir="auto">${esc(nm)} <span dir="ltr">#${esc(saved)}</span></small></span><span class="hm-go">${tr("افتح ←", "Open →")}</span></a>`;
      box.hidden = false;
    } else { box.innerHTML = ""; box.hidden = true; }
  }

  /* ---------------- language + static text ---------------- */
  const I18N_EN = {
    signA: "Studio", signB: "El Kanaba", signAria: "Studio El Kanaba", title: "Fantasy Assistant",
    home: "Home", teamLabel: "Your FPL team ID", go: "Go", howSum: "Where do I find my team ID?",
    howP: 'Open the FPL site in a browser → Points. The number is in the link after <b>entry</b>, e.g. <span dir="ltr">.../entry/<b>4527390</b>/event/13</span>',
    loading: "Loading your numbers…", cmpH: "⚖️ Compare players",
    cmpNote: "Search any Premier League player by name (Arabic or English) or by club, and pick up to 3 players.",
    cmpLoading: "Loading players…", soon: "Soon 🔜", rateH: "🤖 Rate my team",
    rateNote: "El Kanaba will rate your team: a score out of 10, strengths and weaknesses, plus transfer and captain advice. Stay tuned 😉",
    follow: "Follow El Kanaba", privacyLink: "Privacy policy",
    fine: "Numbers from the official FPL site. Picks are approximate predictions from El Kanaba, not a guarantee. Unofficial app, not affiliated with the Premier League.",
    tabTeam: "My team", tabCmp: "Compare", tabWatch: "Watch", tabRate: "Rate my team", soonDot: "Soon", navAria: "App pages",
    privacy: `<h2>🔒 Privacy policy</h2>
      <p>"Fantasy Assistant" is a free, unofficial app from the <b>El Kanaba</b> page. In plain words:</p>
      <h4>What do we store?</h4>
      <ul><li>Your FPL team ID and your watchlist are saved <b>on your own phone only</b>, so you don't have to type them every time.</li>
      <li>If accounts are switched on, only <b>your email</b> (with an encrypted password) is stored with <b>Supabase</b> so you can sign in.</li>
      <li>When "Rate my team" is available, only your lineup numbers (player names and stats, no email) are sent to <b>Google Gemini</b> to produce the rating.</li></ul>
      <h4>What we don't do</h4>
      <ul><li>We don't sell or share your data.</li><li>We don't send ads or messages.</li></ul>
      <h4>Want your data deleted?</h4>
      <p>Message us on Instagram <a href="https://www.instagram.com/modareb.elkanba" target="_blank" rel="noopener" dir="ltr">@modareb.elkanba</a>.</p>
      <p class="note">Player numbers from the official FPL site. Not affiliated with the Premier League.</p>
      <a href="#/team" class="btn-ghost back-link">Back</a>`,
  };
  const I18N_PH_EN = { teamId: "e.g. 4527390", cmpSearch: "e.g. Haaland or LIV" };
  function applyStatic() {
    document.querySelectorAll(".lang-tog [data-lang]").forEach((b) => b.classList.toggle("on", b.dataset.lang === LANG));
    if (!EN) return;
    document.documentElement.lang = "en"; document.documentElement.dir = "ltr";
    document.title = "Fantasy Assistant — El Kanaba";
    document.querySelectorAll("[data-i18n]").forEach((n) => { const v = I18N_EN[n.dataset.i18n]; if (v != null) n.innerHTML = v; });
    document.querySelectorAll("[data-i18n-aria]").forEach((n) => { const v = I18N_EN[n.dataset.i18nAria]; if (v != null) n.setAttribute("aria-label", v); });
    Object.entries(I18N_PH_EN).forEach(([id, v]) => { const n = document.getElementById(id); if (n) n.placeholder = v; });
  }
  function setLang(l) {
    try { localStorage.setItem("mk_lang", l); } catch (_) {}
    const u = new URL(location.href); u.searchParams.delete("lang");
    history.replaceState(null, "", u.pathname + u.search + u.hash);
    location.reload();
  }
  applyStatic();
  document.querySelectorAll(".lang-tog [data-lang]").forEach((b) => (b.onclick = () => { if (b.dataset.lang !== LANG) setLang(b.dataset.lang); }));
  const goHome = () => { if (location.hash === "#/home") route(); else location.hash = "#/home"; };
  $("#homeBtn").addEventListener("click", (ev) => { ev.preventDefault(); goHome(); });
  $(".logo-mark").addEventListener("click", goHome);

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

  const PAGES = ["team", "compare", "watch", "rate", "login", "privacy", "league"];
  function showPage(page) {
    S.page = page;
    const shown = page === "home" ? "team" : page;
    PAGES.forEach((p) => { $("#page-" + p).hidden = p !== shown; });
    document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.page === (page === "league" ? "team" : page)));
    $("#homeBtn").classList.toggle("on", page === "home");
    if (page !== "home") $("#homeMy").hidden = true;
  }
  function route() {
    const h = location.hash || "#/team";
    const m = h.match(/^#\/(team|compare|watch|rate|login|privacy|league|home)(?:\/([\w,]+))?(?:\/(\d+))?/);
    let page = m ? m[1] : "team";
    if (page === "login" && !AUTH_ENABLED) { history.replaceState(null, "", "#/team"); page = "team"; }
    showPage(page);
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
      else if (S.view) { S.view.isOwn = !other || other === saved; render(); if (S.view.isOwn) $("#entry").classList.add("compact"); }
      if (!want) { $("#entry").hidden = false; $("#dash").hidden = true; }
    }
    if (page === "league" && m && m[2] && /^[ch]\d+$/.test(m[2])) loadLeague(m[2], +(m[3] || 1));
    if (page === "compare") showCompare(m && m[2]);
    if (page === "home") showHome();
    if (page === "watch") { if (S.bs && S.model && S.fx) renderWatch(); loadWatch(); }
    if (page === "login") renderLogin(m && m[2]);
  }
  window.addEventListener("hashchange", () => { if (!isAuthHash()) route(); });

  /* ---------------- boot ---------------- */
  function submit() {
    const id = ($("#teamId").value || "").replace(/\D/g, "");
    if (!id) { $("#entryErr").textContent = tr("اكتب رقم فريقك الأول.", "Enter your team ID first."); $("#entryErr").hidden = false; return; }
    if (location.hash !== "#/team") history.replaceState(null, "", "#/team");
    if (S.page !== "team") showPage("team");
    S.teamId = null;
    loadTeam(id, { own: true });
  }
  $("#go").onclick = submit;
  $("#teamId").addEventListener("keydown", (ev) => { if (ev.key === "Enter") submit(); });

  const qs = new URLSearchParams(location.search).get("team");
  if (qs && qs.replace(/\D/g, "")) localStorage.setItem(LS_KEY, qs.replace(/\D/g, ""));
  const saved = localStorage.getItem(LS_KEY);
  if (saved) $("#teamId").value = saved;
  function loadT10() {
    S.t10At = Date.now();
    fetch("data/top10k.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d && d.gw && (!S.t10 || d.updated !== S.t10.updated)) { S.t10 = d; if (S.view && S.page === "team") render(); } }).catch(() => {});
  }
  loadT10();
  renderAcct();
  if (AUTH_ENABLED) {
    // load supabase-js only when accounts are on
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js";
    sc.onload = () => { try { sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" } }); } catch (_) { sb = null; } initAuth().finally(route); };
    sc.onerror = () => route();
    document.head.appendChild(sc);
  } else route();

  // live auto refresh: every 20s while a GW match is being played, every 60s otherwise; paused while the tab is hidden
  function refreshNow() {
    if (Date.now() < S.pausedUntil) return;
    S.lastRefresh = Date.now();
    if (S.page === "team" && S.teamId && $("#sheet").hidden) loadTeam(S.teamId, { quiet: true, own: S.view && S.view.isOwn });
    else if (S.page === "league" && S.leagueView) loadLeague(S.leagueView.key, S.leagueView.page, { quiet: true });
    else if (S.page === "watch" && $("#sheet").hidden) loadWatch({ quiet: true });
  }
  S.timer = setInterval(() => {
    if (document.hidden) return;
    const every = gwLiveNow() ? LIVE_EVERY : IDLE_EVERY;
    if (Date.now() - S.lastRefresh >= every) refreshNow();
    if (Date.now() - (S.t10At || 0) >= T10_EVERY) loadT10();
  }, 5000);
  // back to the tab / app -> refresh right away (unless we refreshed in the last few seconds)
  const onFocus = () => { if (!document.hidden && Date.now() - S.lastRefresh >= 5000) refreshNow(); };
  document.addEventListener("visibilitychange", onFocus);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", (ev) => { if (ev.persisted) onFocus(); });
})();
