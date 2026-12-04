/* مساعد الفانتازي — «إحصائيات الكنبة» / Kanaba Stats page (#/stats)
   Loaded after app.js; uses the helpers app.js shares on window.MK and registers itself in MK.pages. */
(() => {
  "use strict";
  const MK = window.MK;
  if (!MK) return;
  const { $, AR_ALIAS, BS_TTL, EN, POS, S, api, apiMsg, buildModel, clean, closeSheet, curGw, el, esc, fixtureFor, fxDone, getLive, getStars, gwLiveNow, imgTag, isStar, nextGw, nf, norm, normAr, openSheet, searchPlayers, short, starTxt, statusInfo, team, timeTxt, toggleStar, tr, wireImgs } = MK;
  const { money, starBtn } = MK;
  /* ---------------- player stats page («إحصائيات الكنبة» / Kanaba Stats) ---------------- */
  // All PL players from bootstrap-static; per-match rows from element-summary/{id}/ on demand only (cached 5 min).
  // Sources: FPL API (points, xG, defence…) + /api/kstats (FPL-Core-Insights CSVs, read fresh daily)
  // (shots, passing, duels, GK, physical — main source for those, per match from /api/kstats?player={id}) + ESPN via /api/espn
  // (secondary: live shots / shots on target and per-shot details only for matches the CSVs don't have yet).
  const ST = { pos: 4, team: 0, q: "", sort: null, shown: 30, minMins: 90, updated: null, busy: false, sum: {}, ext: null, extAt: 0, extTried: false, pm: {}, espn: { byGw: {}, dates: {}, stopUntil: 0 }, peers: null, peersKey: "" };
  const crestUrl = (t) => (t ? `https://resources.premierleague.com/premierleague25/badges/${t.code}.svg` : "");
  const crest = (tid, cls = "crest") => { const t = team(tid); return t ? `<img class="${cls}" src="${crestUrl(t)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ""; };
  const num = (v) => (v == null || v === "" ? null : +v);
  const p90 = (e, v) => (e.minutes >= 90 && v != null ? (v * 90) / e.minutes : null);
  const f1 = (v) => (v == null || !isFinite(v) ? "—" : (+v).toFixed(1));
  const f2 = (v) => (v == null || !isFinite(v) ? "—" : (+v).toFixed(2));
  const fi = (v) => (v == null ? "—" : nf.format(v));
  const gwsDone = () => { if (!S.bs) return 1; const d = S.bs.events.filter((e) => e.finished || e.is_current).length; return Math.max(1, d); };
  const xv = (id, col) => { const X = ST.ext; if (!X || X.idx[col] == null) return null; const r = X.players[id]; return r ? r[X.idx[col]] : X.loaded ? 0 : null; };
  const espnAdd = (id, k) => { let t = 0; Object.entries(ST.espn.byGw).forEach(([g, m]) => { if (+g > (ST.ext ? ST.ext.gw : 0) && m[id] && m[id][k] != null) t += m[id][k]; }); return t; };
  const xs = (id, col, ek) => { const v = xv(id, col); if (v == null && !ST.ext) return null; return (v || 0) + (ek ? espnAdd(id, ek) : 0); };
  const csRate = (e) => (e.starts > 0 ? (100 * e.clean_sheets) / e.starts : null);

  // stat definitions: [key, AR label, EN label, value(e), format]
  const SD = {
    pts: ["نقط", "Pts", (e) => e.total_points, fi],
    price: ["السعر", "Price", (e) => e.now_cost / 10, (v) => "£" + v.toFixed(1)],
    own: ["ملكية", "Owned", (e) => num(e.selected_by_percent), (v) => v.toFixed(1) + "%"],
    form: ["فورمة", "Form", (e) => num(e.form), f1],
    min: ["دقايق", "Mins", (e) => e.minutes, fi],
    g: ["أهداف", "Goals", (e) => e.goals_scored, fi],
    a: ["أسيست", "Assists", (e) => e.assists, fi],
    xg: ["xG", "xG", (e) => num(e.expected_goals), f1],
    xa: ["xA", "xA", (e) => num(e.expected_assists), f1],
    xgi: ["xGI", "xGI", (e) => num(e.expected_goal_involvements), f1],
    xg90: ["xG/90", "xG/90", (e) => num(e.expected_goals_per_90), f2],
    xa90: ["xA/90", "xA/90", (e) => num(e.expected_assists_per_90), f2],
    xgi90: ["xGI/90", "xGI/90", (e) => num(e.expected_goal_involvements_per_90), f2],
    g90: ["أهداف/90", "Goals/90", (e) => p90(e, e.goals_scored), f2],
    thr: ["خطورة هجومية", "Threat", (e) => num(e.threat), f1],
    cre: ["صناعة لعب", "Creativity", (e) => num(e.creativity), f1],
    sh: ["تسديدات", "Shots", (e) => xs(e.id, "total_shots", "sh"), fi],
    sot: ["على المرمى", "On target", (e) => xs(e.id, "shots_on_target", "sot"), fi],
    sh90: ["تسديد/90", "Shots/90", (e) => p90(e, xs(e.id, "total_shots", "sh")), f1],
    cc: ["فرص صنعها", "Chances created", (e) => xv(e.id, "chances_created"), fi],
    box: ["لمسات في الصندوق", "Touches in box", (e) => xv(e.id, "touches_opposition_box"), fi],
    pass: ["دقة التمرير", "Pass %", (e) => xv(e.id, "accurate_passes_percent"), (v) => Math.round(v) + "%"],
    tw: ["تدخلات ناجحة", "Tackles won", (e) => xv(e.id, "tackles_won"), fi],
    duel: ["التحامات كسبها", "Duels won", (e) => xv(e.id, "duels_won"), fi],
    gp: ["أهداف منعها", "Goals prevented", (e) => xv(e.id, "goals_prevented"), (v) => (v > 0 ? "+" : "") + (+v).toFixed(1)],
    tk: ["تدخلات", "Tackles", (e) => e.tackles, fi],
    dc: ["مساهمة دفاعية", "Def. contrib.", (e) => e.defensive_contribution, fi],
    dc90: ["دفاعية/90", "DC/90", (e) => num(e.defensive_contribution_per_90), f1],
    rec: ["استخلاص", "Recoveries", (e) => e.recoveries, fi],
    cbi: ["قطع وتشتيت", "CBI", (e) => e.clearances_blocks_interceptions, fi],
    cs: ["كلين شيت", "Clean sheets", (e) => e.clean_sheets, fi],
    csp: ["نسبة الكلين", "CS %", (e) => csRate(e), (v) => Math.round(v) + "%"],
    gc: ["أهداف عليه", "Conceded", (e) => e.goals_conceded, fi],
    xgc: ["xGC", "xGC", (e) => num(e.expected_goals_conceded), f1],
    xgc90: ["xGC/90", "xGC/90", (e) => num(e.expected_goals_conceded_per_90), f2],
    sv: ["تصديات", "Saves", (e) => e.saves, fi],
    sv90: ["تصدي/90", "Saves/90", (e) => num(e.saves_per_90), f1],
    ps: ["صد جزاء", "Pens saved", (e) => e.penalties_saved, fi],
    bonus: ["بونص", "Bonus", (e) => e.bonus, fi],
  };
  // per position: the cells shown on each row + the sort options (first = default)
  const POS_COLS = {
    4: ["g", "sh", "sot", "xg", "a", "xa", "xgi90", "box"],
    3: ["g", "a", "sh", "cc", "xgi90", "tk", "dc", "rec"],
    2: ["cs", "gc", "dc", "tk", "cbi", "a", "xgi", "xgc90"],
    1: ["cs", "csp", "sv", "sv90", "gp", "ps", "gc", "xgc90"],
  };
  const SORTS = {
    4: ["pts", "g", "sh", "sot", "sh90", "xg", "xg90", "xgi", "a", "box", "thr", "form", "price", "own"],
    3: ["pts", "a", "cc", "xa", "g", "sh", "sot", "xgi90", "cre", "thr", "tk", "tw", "dc", "dc90", "rec", "cbi", "pass", "form", "price", "own"],
    2: ["pts", "cs", "dc", "dc90", "tk", "tw", "cbi", "rec", "duel", "a", "xgi", "cc", "xgc90", "gc", "form", "price", "own"],
    1: ["pts", "cs", "csp", "sv", "sv90", "gp", "ps", "xgc90", "gc", "form", "price", "own"],
  };
  const LOW_GOOD = new Set(["gc", "xgc", "xgc90", "price"]); // sort ascending makes sense first for these? keep desc default except these
  const lbl = (k) => (EN ? SD[k][1] : SD[k][0]);
  const val = (k, e) => { const v = SD[k][2](e); return v == null || (typeof v === "number" && !isFinite(v)) ? null : v; };
  const fmt = (k, e) => { const v = val(k, e); return v == null ? "—" : SD[k][3](v); };

  /* ---- data-based strengths («ميزة») / weakness («عيب») vs position peers ---- */
  function peers() {
    const key = (S.bsAt || 0) + "|" + (ST.extAt || 0);
    if (ST.peers && ST.peersKey === key) return ST.peers;
    const by = { 1: [], 2: [], 3: [], 4: [] };
    S.bs.elements.forEach((e) => { if (!e.removed && e.minutes >= 270) by[e.element_type].push(e); });
    const metrics = { xg90: (e) => num(e.expected_goals_per_90), xa90: (e) => num(e.expected_assists_per_90), dc90: (e) => num(e.defensive_contribution_per_90),
      xgc90: (e) => num(e.expected_goals_conceded_per_90), sv90: (e) => num(e.saves_per_90), csp: (e) => (e.starts >= 3 ? csRate(e) : null), thr90: (e) => p90(e, num(e.threat)) };
    const out = {};
    Object.entries(by).forEach(([pos, list]) => {
      out[pos] = {};
      Object.entries(metrics).forEach(([m, fn]) => { out[pos][m] = list.map(fn).filter((v) => v != null).sort((a, b) => a - b); });
    });
    ST.peers = out; ST.peersKey = key; return out;
  }
  const pct = (arr, v) => { if (!arr || arr.length < 10 || v == null) return null; let lo = 0; while (lo < arr.length && arr[lo] < v) lo++; return lo / arr.length; };
  function traits(e) {
    const P = peers()[e.element_type], pos = e.element_type, good = [], bad = [];
    const reg = e.minutes >= 270, share = e.minutes / (gwsDone() * 90);
    const P_ = (m, v) => (reg ? pct(P[m], v) : null);
    const xg90 = num(e.expected_goals_per_90), xa90 = num(e.expected_assists_per_90), dc90 = num(e.defensive_contribution_per_90), xgc90 = num(e.expected_goals_conceded_per_90);
    const g = e.goals_scored, xg = num(e.expected_goals) || 0;
    // strengths, in priority order
    if (pos >= 3 && P_("xg90", xg90) >= 0.9) good.push(tr("بيوصل للجول كتير", "Gets lots of chances"));
    if (pos >= 2 && P_("xa90", xa90) >= 0.9) good.push(tr("بيصنع فرص كتير", "Creates lots of chances"));
    if (pos >= 3 && reg && g - xg >= 2) good.push(tr("بيسجّل أكتر من المتوقع", "Finishing above xG"));
    if (pos === 1 && e.starts >= 3 && P_("csp", csRate(e)) >= 0.85) good.push(tr("كلين شيت كتير", "Lots of clean sheets"));
    if (pos === 2 && e.starts >= 3 && pct(peers()[2].csp, csRate(e)) >= 0.85) good.push(tr("كلين شيت كتير", "Lots of clean sheets"));
    if (pos <= 2 && P_("xgc90", xgc90) != null && P_("xgc90", xgc90) <= 0.15) good.push(tr("فريقه مش بيسمح بفرص", "Team allows few chances"));
    if (pos === 1 && P_("sv90", num(e.saves_per_90)) >= 0.85) good.push(tr("بيصد كتير", "Makes lots of saves"));
    if (pos === 1 && e.penalties_saved >= 1) good.push(tr(`صد ${e.penalties_saved} جزاء`, `Saved ${e.penalties_saved} pen${e.penalties_saved > 1 ? "s" : ""}`));
    if ((pos === 2 || pos === 3) && P_("dc90", dc90) >= 0.9) good.push(tr("شغّال دفاعياً جامد", "Big defensive output"));
    if (e.penalties_order === 1) good.push(tr("بيشوط الجزاء", "On penalties"));
    else if (e.direct_freekicks_order === 1 || e.corners_and_indirect_freekicks_order === 1) good.push(tr("بيلعب الكرات الثابتة", "On set pieces"));
    if (num(e.form) >= 6) good.push(tr("في الفورمة", "In form"));
    if (share >= 0.9 && e.status === "a") good.push(tr("أساسي ثابت", "Nailed starter"));
    // one weakness, first clear one wins
    if (e.status === "i") bad.push(tr("مصاب", "Injured"));
    else if (e.status === "s") bad.push(tr("موقوف", "Suspended"));
    else if (e.status === "d") bad.push(tr(`مشكوك فيه ${e.chance_of_playing_next_round ?? "?"}%`, `Doubtful ${e.chance_of_playing_next_round ?? "?"}%`));
    else if (e.status === "u" || e.status === "n") bad.push(tr("مش متاح", "Unavailable"));
    else if (e.minutes > 0 && share < 0.5) bad.push(tr("دقايق قليلة / مش أساسي", "Low minutes / rotation"));
    else if (pos <= 2 && P_("xgc90", xgc90) >= 0.85) bad.push(tr("فريقه بيستقبل فرص كتير", "Team concedes lots of chances"));
    else if (pos === 4 && reg && xg - g >= 2) bad.push(tr("بيضيّع فرص", "Wasteful (below xG)"));
    else if (pos === 4 && P_("xg90", xg90) != null && P_("xg90", xg90) <= 0.2) bad.push(tr("فرصه قليلة", "Few chances"));
    else if (e.yellow_cards >= 4) bad.push(tr(`${e.yellow_cards} كروت صفرا`, `${e.yellow_cards} yellow cards`));
    return { good: [...new Set(good)].slice(0, 2), bad: bad.slice(0, 1) };
  }
  const traitChips = (e) => { const t = traits(e); return t.good.map((x) => `<span class="tr-chip good">✓ ${esc(x)}</span>`).join("") + t.bad.map((x) => `<span class="tr-chip bad">✕ ${esc(x)}</span>`).join(""); };

  function statsList() {
    const qn = norm(ST.q), qa = normAr(ST.q);
    let list;
    if (ST.q.trim().length >= 2) {
      // full search (searchPlayers caps at 8) — reuse its alias logic loosely
      const alias = new Set(); Object.entries(AR_ALIAS).forEach(([ar, wn]) => { if (normAr(ar).includes(qa)) alias.add(norm(wn)); });
      list = S.bs.elements.filter((e) => !e.removed && e.element_type === ST.pos && (alias.has(norm(e.web_name)) || norm(e.web_name).includes(qn) || norm(e.first_name + e.second_name).includes(qn) || norm(team(e.team)?.short_name) === qn));
    } else list = S.bs.elements.filter((e) => !e.removed && e.element_type === ST.pos && e.minutes >= ST.minMins);
    if (ST.team) list = list.filter((e) => e.team === ST.team);
    const k = ST.sort || SORTS[ST.pos][0];
    list.sort((a, b) => { const va = val(k, a), vb = val(k, b); if (va == null && vb == null) return b.total_points - a.total_points; if (va == null) return 1; if (vb == null) return -1; return (vb - va) * (ST.asc ? -1 : 1) || b.total_points - a.total_points; });
    return list;
  }

  function statRow(e, rank) {
    const k = ST.sort || SORTS[ST.pos][0];
    const cols = POS_COLS[e.element_type];
    return `<div class="ps-card" data-ps="${e.id}">
      <div class="ps-top"><span class="ps-rank">${rank}</span>${imgTag(e, "w-ph")}
        <div class="w-main"><div class="w-top"><b dir="ltr">${esc(e.web_name)}</b>${starBtn(e.id)}</div>
          <small>${crest(e.team, "crest sm")} ${esc(short(e.team))} • ${money(e.now_cost)} • ${tr("ملكية", "owned")} ${esc(e.selected_by_percent)}% • ${tr("فورمة", "form")} ${esc(e.form)}</small>
          <div class="ps-tr">${traitChips(e)}</div></div>
        <div class="w-xp"><b>${e.total_points}</b><span>${tr("نقطة", "pts")}</span></div></div>
      <div class="ps-grid">${cols.map((c) => `<div class="ps-c ${c === k ? "on" : ""} ${val(c, e) == null ? "na" : ""}"><b>${fmt(c, e)}</b><span>${lbl(c)}</span></div>`).join("")}</div>
    </div>`;
  }

  function renderStats() {
    const box = $("#statsBox"); if (!box || !S.bs) return;
    const keepQ = $("#psSearch")?.value ?? ST.q, keepFocus = document.activeElement && document.activeElement.id === "psSearch";
    ST.q = keepQ;
    const list = statsList(), k = ST.sort || SORTS[ST.pos][0];
    const teams = [...S.bs.teams].sort((a, b) => a.name.localeCompare(b.name));
    const posBtns = [[4, tr("هجوم", "FWD")], [3, tr("وسط", "MID")], [2, tr("دفاع", "DEF")], [1, tr("حراس", "GK")]];
    const hasExt = !!(ST.ext && ST.ext.players);
    box.innerHTML = `
      <section class="card ps-head">
        <h2>📊 ${tr("إحصائيات الكنبة", "Kanaba Stats")}</h2>
        <p class="note">${tr("كل لاعيبة الدوري الإنجليزي بأرقام الموسم من موقع الفانتازي الرسمي. دوس على أي لاعب تشوف أرقامه ماتش بماتش.", "Every Premier League player with season numbers from the official FPL site. Tap a player for match-by-match numbers.")}</p>
        <div class="ps-pos">${posBtns.map(([p, l]) => `<button class="${ST.pos === p ? "on" : ""}" data-pos="${p}">${l}</button>`).join("")}</div>
        <div class="ps-filters">
          <input id="psSearch" type="search" placeholder="${tr("دوّر باسم اللاعب…", "Search player…")}" autocomplete="off" dir="auto">
          <select id="psTeam" aria-label="${tr("النادي", "Club")}"><option value="0">${tr("كل الأندية", "All clubs")}</option>${teams.map((t) => `<option value="${t.id}" ${ST.team === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>
          <select id="psSort" aria-label="${tr("رتّب بـ", "Sort by")}">${SORTS[ST.pos].map((s) => `<option value="${s}" ${k === s ? "selected" : ""}>${tr("رتّب بـ", "Sort:")} ${lbl(s)}</option>`).join("")}</select>
          <button id="psDir" class="ps-dir" aria-label="${tr("عكس الترتيب", "Reverse order")}">${ST.asc ? "↑" : "↓"}</button>
        </div>
        <label class="ps-min"><input type="checkbox" id="psMin" ${ST.minMins ? "checked" : ""}> ${tr("اللي لعبوا 90 دقيقة على الأقل بس", "Only players with 90+ minutes")}</label>
        <div class="w-status"><span class="w-badge">${tr(`${list.length} لاعب`, `${list.length} players`)}</span><span>${gwLiveNow() ? `<span class="live-dot"></span>${tr("لايف", "Live")} · ` : ""}${tr("آخر تحديث", "Updated")} ${timeTxt(ST.updated || new Date())}</span></div>
        <ul class="note ps-src"><li>${tr("المصادر:", "Sources:")}</li><li>• ${tr("موقع الفانتازي الرسمي: النقط والأرقام الأساسية (لايف)", "Official FPL: points & core stats (live)")}</li><li>• <bdi dir="ltr">FPL-Core-Insights</bdi>: ${tr("التسديدات والتمرير والالتحامات والحراسة — كل يوم" + (hasExt ? `، لحد الجولة ${ST.ext.gw}` : ""), "shots, passing, duels, GK — daily" + (hasExt ? `, through GW${ST.ext.gw}` : ""))}</li><li>• <bdi dir="ltr">ESPN</bdi>: ${tr("التسديدات لايف وقت الماتشات", "live shots during matches")}</li></ul>
      </section>
      <div class="ps-list">${list.slice(0, ST.shown).map((e, i) => statRow(e, i + 1)).join("") || `<p class="empty">${tr("مفيش لاعيبة بالفلتر ده.", "No players match.")}</p>`}</div>
      ${list.length > ST.shown ? `<button class="btn-ghost ps-more" id="psMore">${tr(`اعرض أكتر (${list.length - ST.shown} كمان)`, `Show more (${list.length - ST.shown} left)`)}</button>` : ""}
      <p class="note ps-legend">${tr("✓ أخضر = ميزة، ✕ أحمر = عيب — محسوبين من أرقامه مقارنة بلاعيبة نفس المركز (اللي لعبوا 270 دقيقة+)، مش رأي.", "Green ✓ = strength, red ✕ = weakness — computed from his numbers vs same-position players (270+ min), not opinion.")}</p>`;
    wireImgs(box);
    const inp = $("#psSearch"); inp.value = keepQ; if (keepFocus) { inp.focus(); try { inp.setSelectionRange(keepQ.length, keepQ.length); } catch (_) {} }
    let tmo; inp.oninput = () => { clearTimeout(tmo); tmo = setTimeout(() => { ST.q = inp.value; ST.shown = 30; renderStats(); }, 200); };
    box.querySelectorAll("[data-pos]").forEach((b) => (b.onclick = () => { ST.pos = +b.dataset.pos; ST.sort = null; ST.asc = false; ST.shown = 30; renderStats(); }));
    $("#psTeam").onchange = (ev) => { ST.team = +ev.target.value; ST.shown = 30; renderStats(); };
    $("#psSort").onchange = (ev) => { ST.sort = ev.target.value; ST.asc = LOW_GOOD.has(ST.sort); ST.shown = 30; renderStats(); };
    $("#psDir").onclick = () => { ST.asc = !ST.asc; renderStats(); };
    $("#psMin").onchange = (ev) => { ST.minMins = ev.target.checked ? 90 : 0; ST.shown = 30; renderStats(); };
    const more = $("#psMore"); if (more) more.onclick = () => { ST.shown += 30; const y = window.scrollY; renderStats(); window.scrollTo(0, y); };
    box.querySelectorAll("[data-star]").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); toggleStar(+b.dataset.star); b.classList.toggle("on", isStar(+b.dataset.star)); b.textContent = isStar(+b.dataset.star) ? "★" : "☆"; }));
    box.querySelectorAll("[data-ps]").forEach((c) => (c.onclick = () => openStatsSheet(+c.dataset.ps)));
  }

  /* ---- sources: FPL-Core-Insights (via /api/kstats, daily) + ESPN (live, via /api/espn) ---- */
  async function loadExt() {
    if (ST.extTried && Date.now() - ST.extAt < 600000) return;
    ST.extTried = true;
    try {
      const r = await fetch("/api/kstats?mode=season");
      if (r.ok) {
        const d = await r.json(), idx = {};
        d.fields.forEach((f, i) => (idx[f] = i));
        if (!ST.ext || ST.ext.updated !== d.updated) { ST.ext = { ...d, idx, loaded: true }; ST.extAt = Date.now(); ST.pm = {}; }
      }
    } catch (_) {}
  }
  const ESPN_ABBR = { MAN: "MUN", MNC: "MCI", NOT: "NFO", NOTT: "NFO", BRI: "BHA", WHU: "WHU" };
  function espnTeam(abbr, name) {
    const a = ESPN_ABBR[abbr] || abbr, t = S.bs.teams.find((x) => x.short_name === a);
    if (t) return t.id;
    const n = norm(name); const t2 = S.bs.teams.find((x) => n.includes(norm(x.name)) || norm(x.name).includes(n));
    return t2 ? t2.id : null;
  }
  function espnPlayer(teamId, name) { // careful name match inside the club; ambiguous -> no match
    if (!teamId || !name) return null;
    const n = norm(name), last = norm(String(name).split(" ").slice(-1)[0]);
    const squad = S.bs.elements.filter((e) => e.team === teamId);
    let hit = squad.filter((e) => norm(e.first_name + e.second_name) === n || (e.known_name && norm(e.known_name) === n));
    if (hit.length !== 1) hit = squad.filter((e) => norm(e.web_name) === n);
    if (hit.length !== 1) hit = squad.filter((e) => norm(e.second_name).endsWith(last) || norm(e.web_name) === last || norm(e.web_name).endsWith(last));
    if (hit.length !== 1) { const toks = String(name).split(/\s+/).map(norm).filter((t) => t.length >= 3); hit = squad.filter((e) => toks.includes(norm(e.web_name)) || toks.some((t) => norm(e.second_name).includes(t))); }
    return hit.length === 1 ? hit[0].id : null;
  }
  const espnDate = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)).replace(/-/g, "");
  async function loadEspnDate(date, gw, { force } = {}) {
    const c = ST.espn.dates[date];
    if (!force && c && (c.done || Date.now() - c.at < 30000)) return;
    if (Date.now() < (ST.espn.stopUntil || 0)) return;
    let d;
    try { const r = await fetch("/api/espn?date=" + date); if (r.status === 429) { ST.espn.stopUntil = Date.now() + 600000; return; } if (!r.ok) return; d = await r.json(); }
    catch (_) { return; }
    const m = (ST.espn.byGw[gw] ||= {});
    let allDone = d.events.length > 0;
    d.events.forEach((ev) => {
      if (ev.state !== "post") allDone = false;
      const tids = {}; ev.teams.forEach((t) => (tids[t.abbr] = espnTeam(t.abbr, t.name)));
      const byName = {};
      ev.players.forEach((p) => {
        const fid = espnPlayer(tids[p.abbr], p.n); if (!fid) return;
        byName[p.n] = fid;
        m[fid] = { sh: p.sh, sot: p.sot, g: p.g, a: p.a, live: ev.state === "in", clock: ev.clock, shots: [] };
      });
      ev.shots.forEach((s) => { const fid = byName[s.n]; if (fid && m[fid]) m[fid].shots.push(s); });
    });
    ST.espn.dates[date] = { at: Date.now(), done: allDone };
  }
  async function loadEspnGw(gw) { // only matches the CSVs don't cover yet (or live), one date at a time
    if (!S.fx || (ST.ext && gw <= ST.ext.gw)) return;
    const dates = [...new Set(S.fx.filter((f) => f.event === gw && f.started && f.kickoff_time).map((f) => espnDate(f.kickoff_time)))];
    for (const dt of dates) await loadEspnDate(dt, gw);
  }

  async function loadStats({ quiet } = {}) {
    const box = $("#statsBox");
    if (ST.busy) return; ST.busy = true;
    if (!quiet && !S.bs) box.innerHTML = `<div class="loading"><div class="ball"></div><span>${tr("بنجيب اللاعيبة…", "Loading players…")}</span></div>`;
    try {
      const fx = await api("fixtures/");
      if (!S.bs || Date.now() - (S.bsAt || 0) > BS_TTL) { S.bs = await api("bootstrap-static/"); S.bsAt = Date.now(); }
      S.fx = fx; const next = nextGw(); S.model = buildModel(S.bs, fx, next ? next.id : 38);
      await loadExt();
      const cur = curGw(); if (cur) await loadEspnGw(cur.id);
      ST.updated = new Date(); S.lastRefresh = Date.now();
      if (S.page === "stats" && $("#sheet").hidden) renderStats();
    } catch (e) {
      if (e.code === "rate") S.pausedUntil = Date.now() + 120000;
      if (!quiet) box.innerHTML = `<section class="card"><p class="err">${esc(apiMsg(e))}</p></section>`;
    } finally { ST.busy = false; }
  }

  /* ---- full stat catalogue for the player page, grouped so it stays readable on a phone ---- */
  // item: [AR, EN, source, fmt]; source "f:<FPL field>" | "x:<CSV column>" | fn(e)
  const pctF = (v) => Math.round(v) + "%", kmF = (v) => (v / 1000).toFixed(1) + (EN ? " km" : " كم"), spF = (v) => (+v).toFixed(1) + (EN ? " km/h" : " كم/س");
  const CAT = [
    ["fpl", "⭐ فانتازي", "⭐ FPL", [
      ["نقط الموسم", "Total points", "f:total_points", fi], ["معدل / ماتش", "Pts / match", "f:points_per_game", f1], ["الفورمة", "Form", "f:form", f1],
      ["السعر", "Price", (e) => e.now_cost / 10, (v) => "£" + v.toFixed(1)], ["ملكية", "Owned", "f:selected_by_percent", (v) => (+v).toFixed(1) + "%"],
      ["بونص", "Bonus", "f:bonus", fi], ["BPS", "BPS", "f:bps", fi], ["مؤشر ICT", "ICT index", "f:ict_index", f1], ["تأثير", "Influence", "f:influence", f1],
      ["متوقع الجولة الجاية", "Exp. next GW", "f:ep_next", f1], ["دقايق", "Minutes", "f:minutes", fi], ["أساسي", "Starts", "f:starts", fi],
      ["دريم تيم", "Dream team", "f:dreamteam_count", fi], ["اشتروه الجولة دي", "Bought this GW", "f:transfers_in_event", fi], ["باعوه الجولة دي", "Sold this GW", "f:transfers_out_event", fi]]],
    ["att", "⚽ هجوم", "⚽ Attack", [
      ["أهداف", "Goals", "f:goals_scored", fi], ["xG", "xG", "f:expected_goals", f2], ["xG/90", "xG/90", "f:expected_goals_per_90", f2],
      ["تسديدات", "Shots", (e) => val("sh", e), fi], ["على المرمى", "Shots on target", (e) => val("sot", e), fi], ["تسديد/90", "Shots/90", (e) => val("sh90", e), f1],
      ["xGOT", "xGOT", "x:xgot", f2], ["لمسات في صندوق الخصم", "Touches in opp. box", "x:touches_opposition_box", fi],
      ["جزاء سجّلها", "Pens scored", "x:penalties_scored", fi], ["جزاء ضيّعها", "Pens missed", "f:penalties_missed", fi], ["خطورة هجومية", "Threat", "f:threat", f1]]],
    ["cre", "🎯 صناعة لعب", "🎯 Creation", [
      ["أسيست", "Assists", "f:assists", fi], ["xA", "xA", "f:expected_assists", f2], ["xA/90", "xA/90", "f:expected_assists_per_90", f2], ["xGI", "xGI", "f:expected_goal_involvements", f2],
      ["فرص صنعها", "Chances created", "x:chances_created", fi], ["تمريرات صحيحة", "Accurate passes", "x:accurate_passes", fi], ["دقة التمرير", "Pass accuracy", "x:accurate_passes_percent", pctF],
      ["تمريرات في التلت الأخير", "Final-third passes", "x:final_third_passes", fi], ["عرضيات صحيحة", "Accurate crosses", "x:accurate_crosses", fi], ["دقة العرضيات", "Cross accuracy", "x:accurate_crosses_percent", pctF],
      ["طوال صحيحة", "Accurate long balls", "x:accurate_long_balls", fi], ["دقة الطوال", "Long-ball accuracy", "x:accurate_long_balls_percent", pctF],
      ["لمسات", "Touches", "x:touches", fi], ["صناعة لعب (ICT)", "Creativity", "f:creativity", f1]]],
    ["def", "🛡️ دفاع", "🛡️ Defence", [
      ["كلين شيت", "Clean sheets", "f:clean_sheets", fi], ["أهداف على فريقه وهو في الملعب", "Goals conceded", "f:goals_conceded", fi], ["xGC", "xGC", "f:expected_goals_conceded", f2], ["xGC/90", "xGC/90", "f:expected_goals_conceded_per_90", f2],
      ["مساهمة دفاعية", "Def. contribution", "f:defensive_contribution", fi], ["مساهمة دفاعية/90", "DC/90", "f:defensive_contribution_per_90", f1],
      ["تدخلات", "Tackles", "f:tackles", fi], ["تدخلات ناجحة", "Tackles won", "x:tackles_won", fi], ["قطع كورة", "Interceptions", "x:interceptions", fi],
      ["استخلاص", "Recoveries", "f:recoveries", fi], ["بلوكات", "Blocks", "x:blocks", fi], ["تشتيت", "Clearances", "x:clearances", fi], ["تشتيت بالراس", "Headed clearances", "x:headed_clearances", fi],
      ["قطع + بلوك + تشتيت", "CBI", "f:clearances_blocks_interceptions", fi], ["اتراوغ منه", "Dribbled past", "x:dribbled_past", fi]]],
    ["duel", "💪 التحامات", "💪 Duels", [
      ["التحامات كسبها", "Duels won", "x:duels_won", fi], ["التحامات خسرها", "Duels lost", "x:duels_lost", fi], ["أرضية كسبها", "Ground duels won", "x:ground_duels_won", fi],
      ["نسبة الأرضية", "Ground duel %", "x:ground_duels_won_percent", pctF], ["هوائية كسبها", "Aerial duels won", "x:aerial_duels_won", fi], ["نسبة الهوائية", "Aerial duel %", "x:aerial_duels_won_percent", pctF],
      ["اتعمل عليه فاول", "Was fouled", "x:was_fouled", fi], ["الكورة اتاخدت منه", "Dispossessed", "x:dispossessed", fi]]],
    ["gk", "🧤 حراسة", "🧤 Goalkeeping", [
      ["تصديات", "Saves", "f:saves", fi], ["تصدي/90", "Saves/90", "f:saves_per_90", f1], ["تصديات جوه الصندوق", "Saves inside box", "x:saves_inside_box", fi],
      ["نسبة الكلين", "Clean-sheet %", (e) => csRate(e), pctF], ["صد جزاء", "Pens saved", "f:penalties_saved", fi], ["xGOT اتسدد عليه", "xGOT faced", "x:xgot_faced", f2],
      ["أهداف منعها", "Goals prevented", "x:goals_prevented", (v) => (v > 0 ? "+" : "") + (+v).toFixed(2)], ["طلعات (Sweeper)", "Sweeper actions", "x:sweeper_actions", fi],
      ["كرات عالية مسكها", "High claims", "x:high_claim", fi], ["تمريرات صحيحة للحارس", "GK accurate passes", "x:gk_accurate_passes", fi], ["طوال صحيحة للحارس", "GK long balls", "x:gk_accurate_long_balls", fi]]],
    ["disc", "🟨 انضباط", "🟨 Discipline", [
      ["كروت صفرا", "Yellow cards", "f:yellow_cards", fi], ["كروت حمرا", "Red cards", "f:red_cards", fi], ["فاولات عملها", "Fouls committed", "x:fouls_committed", fi], ["جول في نفسه", "Own goals", "f:own_goals", fi]]],
    ["phy", "🏃 بدني", "🏃 Physical", [
      ["مسافة جريها", "Distance covered", "x:distance_covered", kmF], ["جري سريع", "Running distance", "x:running_distance", kmF], ["سبرنت (مسافة)", "Sprinting distance", "x:sprinting_distance", kmF],
      ["عدد السبرنتات", "Sprints", "x:number_of_sprints", fi], ["أعلى سرعة", "Top speed", "x:top_speed", spF]]],
  ];
  const GK_ONLY = new Set(["gk"]);
  function catVal(src, e, row) { // row: per-match {fpl history row, x: {col:val}} or null for season
    if (typeof src === "function") return row ? null : src(e);
    const [k, f] = src.split(":");
    if (k === "f") { const v = row ? row.h[f] : e[f]; return v == null || v === "" ? null : +v; }
    if (row) return row.x && row.x[f] != null ? row.x[f] : null;
    return xv(e.id, f);
  }
  function catHtml(e, row, openKeys) {
    const pos = e.element_type;
    return CAT.filter(([key]) => (pos === 1 ? true : !GK_ONLY.has(key))).map(([key, ar, en, items]) => {
      const cells = items.map(([a, b, src, f]) => { const v = catVal(src, e, row); return v == null ? "" : `<div class="stat"><b>${f(v)}</b><span>${row && src === "f:total_points" ? tr("نقط الماتش", "Match points") : EN ? b : a}</span></div>`; }).join("");
      if (!cells) return "";
      return `<details class="ps-sec" ${openKeys.includes(key) ? "open" : ""}><summary>${EN ? en : ar}</summary><div class="grid">${cells}</div></details>`;
    }).join("");
  }
  const OPEN_BY_POS = { 1: ["fpl", "gk"], 2: ["fpl", "def"], 3: ["fpl", "att", "cre"], 4: ["fpl", "att"] };

  async function getSummary(id) {
    const c = ST.sum[id];
    if (c && Date.now() - c.at < 300000) return c.d;
    const d = await api(`element-summary/${id}/`);
    ST.sum[id] = { d, at: Date.now() }; return d;
  }
  async function getPm(id) { // per-match CSV stats for one player (via /api/kstats, fetched on demand)
    if (!ST.ext) return null;
    if (ST.pm[id] !== undefined) return ST.pm[id];
    try { const r = await fetch(`/api/kstats?player=${id}`); ST.pm[id] = r.ok ? await r.json() : null; } catch (_) { ST.pm[id] = null; }
    return ST.pm[id];
  }
  const fmtKick = new Intl.DateTimeFormat(EN ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const SHOT_L = { goal: tr("جول", "Goal"), on: tr("على المرمى", "On target"), off: tr("بره", "Off target"), blk: tr("اتصدّت (بلوك)", "Blocked"), post: tr("القائم", "Woodwork") };
  const BODY_L = { right: tr("يمين", "right foot"), left: tr("شمال", "left foot"), head: tr("راس", "header") };
  const LOC_L = { in: tr("من جوه الصندوق", "inside box"), out: tr("من بره الصندوق", "outside box"), six: tr("من الـ6 ياردة", "six-yard box") };

  // Shot map from FPL-Core-Insights shots.csv: x = metres from goal line, y = % of pitch width (68 m)
  const SO_L = { goal: tr("جول", "Goal"), save: tr("اتصدّت", "Saved"), miss: tr("بره", "Off target"), block: tr("بلوك", "Blocked"), post: tr("القائم", "Woodwork"), "blocked-off-line": tr("اتشالت من على الخط", "Cleared off line") };
  const SIT_L = { assisted: tr("من باص", "assisted"), regular: tr("لعب مفتوح", "open play"), "fast-break": tr("مرتدة", "counter"), corner: tr("ركنية", "corner"), "set-piece": tr("كرة ثابتة", "set piece"), "free-kick": tr("فاول مباشر", "free kick"), "throw-in-set-piece": tr("رمية", "throw-in"), penalty: tr("جزاء", "penalty") };
  const BP_L = { "right-foot": tr("يمين", "right"), "left-foot": tr("شمال", "left"), head: tr("راس", "header"), other: tr("حاجة تانية", "other") };
  const shotsOf = (pm, gw) => (pm && pm.shots && pm.shots[gw]) || [];
  function shotMap(list, title) {
    if (!list.length) return "";
    const K = 100 / 68, D = 32 * K; // show the 32 m nearest the goal (longer shots are pinned to the edge)
    const dots = list.map((s) => {
      const [, o, , , xg] = s, cx = Math.max(1, Math.min(99, s[7])), cy = Math.min(D - 1, s[6] * K), r = 1 + Math.sqrt(Math.max(0, xg)) * 3.2;
      return `<circle class="so-${o === "blocked-off-line" ? "block" : o}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}"/>`;
    }).join("");
    const n = (o) => list.filter((s) => s[1] === o).length, xg = list.reduce((a, s) => a + (+s[4] || 0), 0);
    return `<div class="smap"><b>${title}</b><svg viewBox="0 0 100 ${D.toFixed(1)}" role="img" aria-label="${tr("خريطة التسديدات", "Shot map")}">
      <rect x="0.3" y="0.3" width="99.4" height="${(D - 0.6).toFixed(1)}" rx="1.5" class="pl"/>
      <rect x="${(50 - 20.16 * K).toFixed(1)}" y="0.3" width="${(40.32 * K).toFixed(1)}" height="${(16.5 * K).toFixed(1)}" class="pl"/>
      <rect x="${(50 - 9.16 * K).toFixed(1)}" y="0.3" width="${(18.32 * K).toFixed(1)}" height="${(5.5 * K).toFixed(1)}" class="pl"/>
      <rect x="${(50 - 3.66 * K).toFixed(1)}" y="-0.5" width="${(7.32 * K).toFixed(1)}" height="1.6" class="gl"/>
      <circle cx="50" cy="${(11 * K).toFixed(1)}" r="0.6" class="spot"/>${dots}</svg>
      <div class="smap-k" dir="${EN ? "ltr" : "rtl"}"><span><i class="so-goal"></i>${SO_L.goal} ${n("goal")}</span><span><i class="so-save"></i>${SO_L.save} ${n("save")}</span><span><i class="so-miss"></i>${SO_L.miss} ${n("miss")}</span><span><i class="so-block"></i>${SO_L.block} ${n("block") + n("blocked-off-line")}</span>${n("post") ? `<span><i class="so-post"></i>${SO_L.post} ${n("post")}</span>` : ""}<span>xG ${xg.toFixed(2)}</span></div></div>`;
  }
  const shotLine = (list) => list.length ? `<div class="mc-shots"><b>${tr("تسديداته", "His shots")}</b>${[...list].sort((a, b) => parseInt(a[0]) - parseInt(b[0])).map((s) => `<span class="sh-${s[1] === "goal" ? "goal" : s[1] === "save" ? "on" : "off"}">${esc(s[0])}' ${SO_L[s[1]] || esc(s[1])} · ${BP_L[s[3]] || esc(s[3])} · ${SIT_L[s[2]] || esc(s[2])} · xG ${(+s[4]).toFixed(2)}</span>`).join("")}</div>` : "";

  function matchCard(e, h, pmRow, es, hidden, shotList) {
    const opp = team(h.opponent_team), my = h.was_home ? h.team_h_score : h.team_a_score, th = h.was_home ? h.team_a_score : h.team_h_score;
    const res = my == null ? "" : my > th ? "w" : my < th ? "l" : "d";
    const x = pmRow ? { ...pmRow } : {};
    let espnTag = "";
    if (es) { // ESPN only fills what the main CSV source doesn't have for this match
      if (x.total_shots == null && es.sh != null) { x.total_shots = es.sh; espnTag = " · ESPN"; }
      if (x.shots_on_target == null && es.sot != null) x.shots_on_target = es.sot;
    }
    const row = { h, x };
    const key = [
      [tr("دقايق", "Min"), h.minutes], [tr("أهداف", "G"), h.goals_scored], [tr("أسيست", "A"), h.assists],
      [tr("تسديدات", "Shots"), x.total_shots], [tr("على المرمى", "SoT"), x.shots_on_target], ["xG", h.expected_goals != null ? (+h.expected_goals).toFixed(2) : null],
      ["xA", h.expected_assists != null ? (+h.expected_assists).toFixed(2) : null], [tr("فرص صنعها", "Chances"), x.chances_created],
      [tr("تدخلات", "Tkl"), h.tackles], [tr("دفاعية", "DC"), h.defensive_contribution], [tr("تصديات", "Saves"), e.element_type === 1 ? h.saves : null],
      [tr("كلين", "CS"), h.clean_sheets ? "✓" : null], [tr("بونص", "Bonus"), h.bonus || null], [tr("كروت", "Cards"), h.yellow_cards ? "🟨" : h.red_cards ? "🟥" : null],
    ].filter(([, v]) => v != null && v !== 0 && v !== "0.00");
    const shots = es && es.shots && es.shots.length ? `<div class="mc-shots"><b>${tr("تسديداته", "His shots")} (ESPN)</b>${es.shots.map((s) => `<span class="sh-${s.t}">${esc(s.m)} ${SHOT_L[s.t] || ""}${s.body ? " · " + BODY_L[s.body] : ""}${s.loc ? " · " + LOC_L[s.loc] : ""}${s.pen ? " · " + tr("جزاء", "pen") : ""}</span>`).join("")}</div>` : "";
    return `<div class="mc ${hidden ? "more-item" : ""} ${h.minutes ? "" : "dnp"}" ${hidden ? "hidden" : ""}>
      <div class="mc-top">${crest(h.opponent_team, "crest")}<div class="mc-t"><b>${tr("ضد", "vs")} <span dir="ltr">${esc(opp?.short_name || "?")}</span> <i>${h.was_home ? tr("(أرضه)", "(H)") : tr("(بره)", "(A)")}</i> <span class="res ${res}" dir="ltr">${my ?? "-"}–${th ?? "-"}</span>${es && es.live ? ` <span class="live-dot"></span>` : ""}</b>
        <small>${tr("الجولة", "GW")} ${h.round} · ${h.kickoff_time ? fmtKick.format(new Date(h.kickoff_time)) : ""}${espnTag}</small></div>
        <div class="mc-pts"><b>${h.total_points}</b><span>${tr("نقطة", "pts")}</span></div></div>
      <div class="chips">${key.map(([l, v]) => `<span class="chip">${l} <b>${v}</b></span>`).join("") || `<span class="note">${tr("ملعبش", "Didn't play")}</span>`}</div>
      ${shotList && shotList.length ? shotMap(shotList, "") + shotLine(shotList) : shots}
      ${h.minutes ? `<details class="ps-sec mc-all"><summary>${tr("كل أرقام الماتش", "All match stats")}</summary>${catHtml(e, row, ["fpl", "att", "cre", "def", "duel", "gk", "disc", "phy"])}</details>` : ""}
    </div>`;
  }
  function fixtureCard(f, hidden) {
    const oppId = f.is_home ? f.team_a : f.team_h, opp = team(oppId);
    return `<div class="fc ${hidden ? "more-item" : ""}" ${hidden ? "hidden" : ""}>${crest(oppId, "crest")}<div class="mc-t"><b>${tr("ضد", "vs")} <span dir="ltr">${esc(opp?.short_name || "?")}</span> <i>${f.is_home ? tr("(أرضه)", "(H)") : tr("(بره)", "(A)")}</i></b>
      <small>${tr("الجولة", "GW")} ${f.event ?? "—"} · ${f.kickoff_time ? fmtKick.format(new Date(f.kickoff_time)) + tr(" بتوقيت القاهرة", " Cairo") : tr("الميعاد لسه", "TBC")}</small></div><span class="fdr fdr-${f.difficulty}">${f.difficulty}</span></div>`;
  }

  async function openStatsSheet(id) {
    const e = el(id); if (!e) return;
    const sh = $("#sheet"), body = sh.querySelector(".sheet-body");
    const st = statusInfo(e);
    sh.querySelector(".sheet-head").innerHTML = `<span class="pos-badge">${POS[e.element_type][0]}</span><div class="t"><h3 dir="ltr">${esc(e.web_name)}</h3><small>${esc(team(e.team)?.name)} • ${POS[e.element_type][1]}</small></div><button class="x" aria-label="${tr("اقفل", "Close")}">✕</button>`;
    sh.querySelector(".sheet-head .x").onclick = closeSheet;
    const hero = `<div class="pp-hero">${imgTag(e, "pp-photo")}<div class="pp-info"><b dir="ltr">${esc(e.first_name)} ${esc(e.second_name)}</b>
        <span>${crest(e.team, "crest sm")} ${esc(team(e.team)?.name)} · ${POS[e.element_type][1]}</span>
        <span>${money(e.now_cost)} · ${tr("ملكية", "owned")} ${esc(e.selected_by_percent)}% · ${tr("فورمة", "form")} ${esc(e.form)}</span>
        <span class="status ${st.cls}">${esc(st.txt)}</span></div><div class="pp-pts"><b>${e.total_points}</b><span>${tr("نقطة", "pts")}</span></div></div>
      ${e.news ? `<p class="note" dir="ltr">${esc(e.news)}</p>` : ""}
      <div class="ps-tr big">${traitChips(e) || `<span class="note">${tr("مفيش ميزة أو عيب واضحين في أرقامه لسه.", "No clear strength or weakness in his numbers yet.")}</span>`}</div>
      <h4>${tr("كل أرقامه في الموسم", "All his season stats")}</h4>${catHtml(e, null, OPEN_BY_POS[e.element_type])}`;
    body.innerHTML = hero + `<div class="loading"><div class="ball"></div><span>${tr("بنجيب ماتشاته…", "Loading matches…")}</span></div>`;
    wireImgs(body);
    body.scrollTop = 0; sh.hidden = false; document.body.classList.add("locked");
    let d, pm;
    try { [d, pm] = await Promise.all([getSummary(id), getPm(id)]); }
    catch (err) { body.innerHTML = hero + `<p class="err">${esc(apiMsg(err))}</p>`; wireImgs(body); return; }
    if ($("#sheet").hidden) return;
    const hist = [...(d.history || [])].reverse(); // latest first
    // ESPN for recent matches the CSVs don't cover yet (or live)
    const extGw = ST.ext ? ST.ext.gw : 0;
    for (const h of hist.slice(0, 3)) if (h.round > extGw && h.kickoff_time) await loadEspnDate(espnDate(h.kickoff_time), h.round);
    if ($("#sheet").hidden) return;
    const pmRow = (gw) => { if (!pm || !pm.gws[gw]) return null; const o = {}; pm.fields.forEach((f, i) => (o[f] = pm.gws[gw][i])); return o; };
    const espnOf = (gw) => (ST.espn.byGw[gw] || {})[id] || null;
    const fx = d.fixtures || [];
    const past = hist.map((h, i) => matchCard(e, h, pmRow(h.round), h.round > extGw ? espnOf(h.round) : null, i >= 3, shotsOf(pm, h.round))).join("");
    const next = fx.map((f, i) => fixtureCard(f, i >= 3)).join("");
    const moreN = Math.max(0, hist.length - 3) + Math.max(0, fx.length - 3);
    const allShots = pm && pm.shots ? Object.values(pm.shots).flat() : [];
    body.innerHTML = hero
      + (allShots.length ? `<details class="ps-sec" ${e.element_type >= 3 ? "open" : ""}><summary>🎯 ${tr("خريطة تسديداته في الموسم", "Season shot map")} (${allShots.length})</summary>${shotMap(allShots, "")}</details>` : "")
      + `<h4>${tr("آخر ماتشاته", "Last matches")}</h4><div class="mc-list">${past || `<p class="empty">${tr("لسه ملعبش ماتشات الموسم ده.", "No matches this season yet.")}</p>`}</div>`
      + `<h4>${tr("الماتشات الجاية", "Next fixtures")}</h4><div class="mc-list">${next || `<p class="empty">${tr("مفيش ماتشات جاية متسجّلة.", "No upcoming fixtures listed.")}</p>`}</div>`
      + (moreN ? `<button class="btn-ghost ps-more" id="ppMore">${tr("عرض المزيد", "See more")} (${moreN})</button>` : "")
      + `<p class="note">${tr("الأرقام من: موقع الفانتازي + <bdi dir=\"ltr\">FPL-Core-Insights</bdi> كل يوم" + (extGw ? ` (لحد الجولة ${extGw})` : "") + " + <bdi dir=\"ltr\">ESPN</bdi> للماتشات اللي لسه متحدّثتش أو اللي شغالة لايف. الرقم الملوّن = صعوبة الماتش (1 سهل ← 5 صعب جداً).", "Numbers from FPL + FPL-Core-Insights (daily" + (extGw ? `, through GW${extGw}` : "") + ") + ESPN for matches not in the daily file yet or live. Coloured number = fixture difficulty (1 easy → 5 very hard).")}</p>`
      + `<div class="sheet-actions"><button class="btn-ghost star-btn ${isStar(e.id) ? "on" : ""}" id="sheetStar">${starTxt(e.id)}</button><button class="btn-neon" id="sheetCmp">⚖️ ${tr(`قارن ${esc(e.web_name)}`, `Compare ${esc(e.web_name)}`)}</button></div>`;
    wireImgs(body);
    const mb = body.querySelector("#ppMore");
    if (mb) mb.onclick = () => {
      const open = mb.dataset.open === "1";
      body.querySelectorAll(".more-item").forEach((n) => (n.hidden = open));
      mb.dataset.open = open ? "0" : "1";
      mb.textContent = open ? `${tr("عرض المزيد", "See more")} (${moreN})` : tr("عرض أقل", "See less");
    };
    body.querySelector("#sheetCmp").onclick = () => { closeSheet(); location.hash = "#/compare/" + e.id; };
    body.querySelector("#sheetStar").onclick = (ev) => { toggleStar(e.id); ev.currentTarget.classList.toggle("on", isStar(e.id)); ev.currentTarget.textContent = starTxt(e.id); };
  }

  MK.pages.stats = { render: renderStats, load: loadStats, show() { if (S.bs) renderStats(); loadStats(); } };
  if (S.page === "stats") MK.pages.stats.show();
})();
