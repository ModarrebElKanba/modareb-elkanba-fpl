/* مساعد الفانتازي — «لعيبة تتابعها» page (#/watch)
   Loaded after app.js; uses the helpers app.js shares on window.MK and registers itself in MK.pages. */
(() => {
  "use strict";
  const MK = window.MK;
  if (!MK) return;
  const { $, AR_ALIAS, BS_TTL, EN, POS, S, api, apiMsg, buildModel, clean, closeSheet, curGw, el, esc, fixtureFor, fxDone, getLive, getStars, gwLiveNow, imgTag, isStar, nextGw, nf, norm, normAr, openSheet, searchPlayers, short, starTxt, statusInfo, team, timeTxt, toggleStar, tr, wireImgs } = MK;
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

  MK.money = money; MK.starBtn = starBtn; // also used by stats.js
  MK.pages.watch = { render: renderWatch, load: loadWatch, show() { if (S.bs && S.model && S.fx) renderWatch(); loadWatch(); } };
  if (S.page === "watch") MK.pages.watch.show();
})();
