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

  let S = { bs: null, fx: null, teamId: null, model: null, view: null, timer: null, pausedUntil: 0 };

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

  async function loadTeam(id, { quiet } = {}) {
    if (Date.now() < S.pausedUntil) return;
    if (!quiet) { $("#loading").hidden = false; $("#entryErr").hidden = true; }
    try {
      await loadBase();
      const cur = S.bs.events.find((e) => e.is_current) || [...S.bs.events].reverse().find((e) => e.finished);
      const next = S.bs.events.find((e) => e.is_next);
      const entry = await api(`entry/${id}/`);
      let picks = null, live = null;
      if (cur) {
        try { picks = await api(`entry/${id}/event/${cur.id}/picks/`); } catch (e) { if (e.code !== "notfound") throw e; }
        live = await api(`event/${cur.id}/live/`);
      }
      if (!picks) { // team created after current GW: use next GW picks are private, so show basic info
        throw new ApiError("nopicks");
      }
      S.teamId = id; localStorage.setItem(LS_KEY, id);
      S.view = compute(entry, picks, live, cur, next);
      render();
      $("#entry").classList.add("compact");
    } catch (e) {
      if (quiet) { if (e.code === "rate") S.pausedUntil = Date.now() + 120000; return; }
      const msg = {
        notfound: "الرقم ده مش لاقيينله فريق 🤔 اتأكد منه تاني.",
        rate: "موقع الفانتازي زحمة دلوقتي 😅 جرّب كمان دقيقة.",
        nopicks: "الفريق ده لسه ملوش تشكيلة في الجولة الحالية.",
      }[e.code] || "حصلت مشكلة في جلب البيانات من موقع الفانتازي. جرّب تاني بعد شوية.";
      $("#entryErr").textContent = msg; $("#entryErr").hidden = false;
      if (e.code === "rate") S.pausedUntil = Date.now() + 60000;
    } finally {
      $("#loading").hidden = true;
    }
  }

  function compute(entry, picks, live, cur, next) {
    const liveMap = {}; (live?.elements || []).forEach((x) => (liveMap[x.id] = x));
    const eh = picks.entry_history;
    const squad = picks.picks.map((p) => {
      const e = el(p.element);
      const lv = liveMap[p.element];
      const fxs = fixtureFor(e.team, cur.id);
      const started = fxs.some((f) => f.started), finished = fxs.length > 0 && fxs.every((f) => f.finished || f.finished_provisional);
      return { pick: p, e, lv, pts: lv ? lv.stats.total_points : 0, mins: lv ? lv.stats.minutes : 0, started, finished, noGame: fxs.length === 0 };
    });
    const starters = squad.filter((s) => s.pick.position <= 11);
    const bench = squad.filter((s) => s.pick.position > 11);
    const gross = starters.reduce((a, s) => a + s.pts * s.pick.multiplier, 0);
    const benchPts = bench.reduce((a, s) => a + s.pts, 0);
    const liveTotal = eh.total_points - eh.points + gross;
    const ownTeams = {}; squad.forEach((s) => (ownTeams[s.e.team] = (ownTeams[s.e.team] || 0) + 1));
    const bank = eh.bank / 10;

    // captain picks for next GW (from the whole squad, available players)
    // ranked by captain score (attack-weighted: goal/assist expected points count more), shown with total xPts
    const capCands = squad.filter((s) => s.e.element_type > 1).map((s) => ({ s, xp: S.model.xp[s.e.id].next, score: S.model.xp[s.e.id].cap })).filter((c) => c.xp > 0).sort((a, b) => b.score - a.score).slice(0, 3);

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
      entry, eh, cur, next, squad, starters, bench, gross, benchPts, liveTotal, bank,
      chip: picks.active_chip, capCands, transfers,
      gwFinished: cur.finished || cur.data_checked, anyLive: squad.some((s) => s.started && !s.finished),
      updated: new Date(),
    };
  }

  /* ---------------- render ---------------- */
  function plBtn(s) {
    const e = s.e, mult = s.pick.multiplier;
    let ptsTxt, dim = false;
    if (s.noGame) { ptsTxt = "مفيش ماتش"; dim = true; }
    else if (!s.started) { ptsTxt = "لسه"; dim = true; }
    else ptsTxt = String(s.pts * (s.pick.position <= 11 ? Math.max(mult, 1) : 1));
    const cap = s.pick.is_captain ? `<span class="cap">${S.view.chip === "3xc" ? "3x" : "C"}</span>` : s.pick.is_vice_captain ? `<span class="cap v">V</span>` : "";
    const warn = e.status !== "a" ? `<span class="warn">!</span>` : "";
    return `<button class="pl" data-id="${e.id}" aria-label="تفاصيل ${esc(e.web_name)}"><div class="shirt">${shirt(e.element_type === 1)}${cap}${warn}</div><span class="nm">${esc(e.web_name)}</span><span class="pt ${dim ? "dim" : ""}">${esc(ptsTxt)}</span></button>`;
  }

  function render() {
    const v = S.view, en = v.entry;
    const teamName = clean(en.name), manager = clean(`${en.player_first_name} ${en.player_last_name}`);
    const rows = [1, 2, 3, 4].map((t) => `<div class="row">${v.starters.filter((s) => s.e.element_type === t).map(plBtn).join("")}</div>`).join("");
    const deadline = v.next ? `⏰ ديدلاين الجولة ${v.next.id}: ${fmtDate.format(new Date(v.next.deadline_time))} بتوقيت القاهرة` : "";
    const hit = v.eh.event_transfers_cost ? ` • تبديلات <span dir="ltr">−${v.eh.event_transfers_cost}</span>` : "";
    const rank = v.eh.overall_rank ? nf.format(v.eh.overall_rank) : "—";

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
      <section class="card">
        <div class="team-bar"><div><div class="team-name" dir="auto">${esc(teamName)}</div><div class="team-sub" dir="auto">${esc(manager)}</div></div>
          <button class="btn-ghost" id="change">غيّر الفريق</button></div>
        <div class="screen"><div class="lbl">${v.anyLive ? '<span class="live-dot"></span>لايف • ' : ""}نقط الجولة ${v.cur.id}</div>
          <div class="big">${v.gross}</div><div class="lbl">${v.chip ? `شيب: ${esc(v.chip)} • ` : ""}نقط الدكة ${v.benchPts}${hit}</div></div>
        <div class="stats">
          <div class="stat"><b>${nf.format(v.liveTotal)}</b><span>الإجمالي</span></div>
          <div class="stat"><b>${rank}</b><span>الترتيب العالمي</span></div>
          <div class="stat"><b>£${v.bank.toFixed(1)}m</b><span>البنك</span></div>
        </div>
        ${deadline ? `<div class="deadline">${esc(deadline)}</div>` : ""}
        <div class="refresh-row"><span>آخر تحديث ${v.updated.toLocaleTimeString("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" })}</span><button class="btn-ghost" id="refresh">حدّث دلوقتي</button></div>
      </section>
      <section class="card">
        <h2>تشكيلتك</h2><p class="note">دوس على أي لاعب تشوف تفاصيله. النقط لايف من الماتشات، والتبديل التلقائي من الدكة مش محسوب لحد ما الجولة تخلص.</p>
        <div class="pitch">${rows}</div>
        <div class="bench"><div class="bench-title">${sofa}<span>الدكة — الكنبة</span></div><div class="row">${v.bench.map(plBtn).join("")}</div></div>
        <div class="legend">C كابتن • V نايب الكابتن • ! لاعب عليه خبر</div>
      </section>
      ${v.next ? `<section class="card"><h2>👑 كابتن الجولة ${v.next.id}؟</h2><p class="note">ترشيحات من توقعات مدرب الكنبة — <b>توقعات تقريبية</b> محسوبة من الفورمة والدقايق وصعوبة الماتش وخطورة اللاعب الهجومية، مش أرقام رسمية.</p><div class="cap-list">${caps}</div></section>
      <section class="card"><h2>🔄 تبديلات مقترحة</h2><p class="note"><b>توقعات تقريبية</b> للـ${S.model.gws.length} جولات الجاية، في حدود البنك + سعر اللاعب الحالي (سعر البيع الحقيقي ممكن يكون أقل شوية).</p>${trs}</section>` : ""}
    `;
    $("#dash").hidden = false;
    $("#change").onclick = () => { $("#entry").classList.remove("compact"); $("#entry").scrollIntoView({ behavior: "smooth" }); $("#teamId").focus(); };
    $("#refresh").onclick = () => loadTeam(S.teamId);
    $("#dash").querySelectorAll("[data-id]").forEach((b) => (b.onclick = () => openSheet(+b.dataset.id)));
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
        ${sq.pick.multiplier > 1 ? `<div class="chip" style="display:inline-block;margin-top:6px">كابتن ×${sq.pick.multiplier} = ${sq.pts * sq.pick.multiplier}</div>` : ""}
        <div class="chips">${chips.join("") || ""}</div>`;
    } else {
      gw = `<h4>الجولة دي • ${v.cur.id}</h4><div class="gw-pts"><span class="n">${e.event_points}</span><span>نقطة</span></div>`;
    }

    const st = statusInfo(e);
    const statusHtml = `<h4>حالته</h4><div class="status ${st.cls}">${esc(st.txt)}${e.news ? `<div style="margin-top:6px;color:var(--muted);font-size:13px" dir="ltr">${esc(e.news)}</div>` : ""}</div>`;

    const cells = [
      [e.total_points, "نقط الموسم"], [e.form, "الفورمة"], [e.points_per_game, "معدل نقط / ماتش"],
      [e.goals_scored, "أهداف"], [e.assists, "أسيست"], [e.clean_sheets, "كلين شيت"],
      [e.bonus, "بونص"], [nf.format(e.minutes), "دقايق الموسم"], [e.selected_by_percent + "%", "ملكية اللاعب"],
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

  /* ---------------- router ---------------- */
  function route() {
    const h = location.hash || "#/team";
    const m = h.match(/^#\/(team|compare|rate)(?:\/([\d,]+))?/);
    const page = m ? m[1] : "team";
    S.page = page;
    ["team", "compare", "rate"].forEach((p) => { $("#page-" + p).hidden = p !== page; });
    document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.page === page));
    if (!$("#sheet").hidden) closeSheet();
    window.scrollTo(0, 0);
    if (page === "compare") showCompare(m && m[2]);
  }
  window.addEventListener("hashchange", route);

  /* ---------------- boot ---------------- */
  function submit() {
    const id = ($("#teamId").value || "").replace(/\D/g, "");
    if (!id) { $("#entryErr").textContent = "اكتب رقم فريقك الأول."; $("#entryErr").hidden = false; return; }
    loadTeam(id);
  }
  $("#go").onclick = submit;
  $("#teamId").addEventListener("keydown", (ev) => { if (ev.key === "Enter") submit(); });

  const qs = new URLSearchParams(location.search).get("team");
  const saved = (qs && qs.replace(/\D/g, "")) || localStorage.getItem(LS_KEY);
  if (saved) { $("#teamId").value = saved; loadTeam(saved); }
  route();

  // gentle auto refresh every 2 minutes while visible (cached at the edge, so cheap)
  S.timer = setInterval(() => { if (S.teamId && !document.hidden && $("#sheet").hidden && S.page === "team") loadTeam(S.teamId, { quiet: true }); }, 120000);
})();
