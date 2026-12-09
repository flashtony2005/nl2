/* ============================================================
   pages.js —— H5 内页：法讯聚合页 / 通用列表页 / 殿堂页 / 详情页 / 客堂页
   数据全部来自 /zb/api/v2，与官网 list.html、article.html 同源同口径。
   列表排序：接口按后台维护序（sort_order, updated_at）返回，这里统一按
   发布日倒序重排，保证「最新」是真的最新；分页在本地做，避免顺序跳变。
   ============================================================ */
(function () {
  "use strict";
  var C = window.H5C, A = C.API;
  var esc = C.esc, el = C.el, img = C.img, nn = C.nn;

  var PAGE = 10;
  /* 法讯聚合页的栏目切换：只放前台该看的栏目 */
  var NEWS_KINDS = [
    { kind: "nl_article", name: "寺务动态" },
    { kind: "nl_event", name: "法会通启" },
    { kind: "nl_rebuild", name: "重建进行时" },
    { kind: "nl_faq", name: "客堂问答" }
  ];

  function D() { return window.NL_DATA || {}; }
  var PHONE_ICO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h3.6l1.9 4.7-2.6 1.9a12.5 12.5 0 0 0 4.5 4.5l1.9-2.6 4.7 1.9v3.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2z"/></svg>';
  function telHref(phone) {
    var p = String(phone || "").trim();
    return /^[\d\-+\s()]{6,}$/.test(p) ? "tel:" + p.replace(/\s/g, "") : "";
  }

  // ---------------- 列表行 ----------------
  function metaChips(it) {
    var out = [];
    if (nn(it.categoryName)) out.push(esc(it.categoryName));
    if (nn(it.eventType)) out.push(esc(C.lbl("eventType", it.eventType)));
    if (nn(it.location)) out.push(esc(it.location));
    if (nn(it.openTime)) out.push(esc(it.openTime));
    if (nn(it.phase)) out.push(esc(it.phase + (nn(it.progress) ? " · " + it.progress + "%" : "")));
    return out;
  }
  function rowCard(it, kind) {
    var cover = C.media(nn(it.cover) || "");
    var chips = metaChips(it);
    var d = C.dateOf(it);
    return '<a class="row" href="' + esc(C.detailHref(kind, it)) + '">' +
      (cover ? '<div class="row-thumb">' + img(cover, "", it.title, C.editAttr(kind, it, "cover", "封面")) + "</div>" : "") +
      '<div class="row-main"><h3' + C.editAttr(kind, it, "title", "标题") + ">" + esc(it.title || "未命名") + "</h3>" +
      (nn(it.summary) ? "<p>" + esc(it.summary) + "</p>" : "") +
      '<div class="row-meta">' + chips.map(function (c) { return '<span class="chip">' + c + "</span>"; }).join("") +
      (d ? "<time>" + esc(d) + "</time>" : "") + "</div></div></a>";
  }
  function gridCard(it, kind) {
    var cover = C.media(nn(it.cover) || "");
    // 角标已经显示分类，chip 里去掉分类，只留位置/开放时间等补充信息
    var chips = metaChips(it).filter(function (c) { return c !== nn(it.categoryName); });
    return '<a class="grid-card" href="' + esc(C.detailHref(kind, it)) + '">' +
      '<div class="grid-img">' + (cover ? img(cover, "", it.title, C.editAttr(kind, it, "cover", "封面")) : '<span class="noimg">暂无图片</span>') + "</div>" +
      '<div class="grid-txt">' +
      (nn(it.categoryName) ? '<span class="hall-tag">' + esc(it.categoryName) + "</span>" : "") +
      '<h3' + C.editAttr(kind, it, "title", "标题") + ">" + esc(it.title || "") + "</h3>" +
      (nn(it.summary) ? "<p>" + esc(it.summary) + "</p>" : "") +
      (chips.length ? '<div class="row-meta">' + chips.slice(0, 2).map(function (c) { return '<span class="chip">' + c + "</span>"; }).join("") + "</div>" : "") +
      "</div></a>";
  }

  /* 列表页骨架：kindTabs（可选）+ 分类 chips + 行容器 + 加载更多 */
  function buildList(opts) {
    var node = el('<div class="inner-page list-page">' +
      (opts.kindTabs ? '<div class="kind-tabs" data-kinds>' + opts.kindTabs.map(function (k) {
        return '<button class="kind-tab' + (k.kind === opts.kind ? " is-on" : "") + '" data-kind="' + esc(k.kind) + '">' +
          esc(k.name) + "</button>";
      }).join("") + "</div>" : "") +
      '<div class="chips" data-chips></div>' +
      '<div class="rows' + (opts.grid ? " is-grid" : "") + '" data-rows>' + C.skeleton(opts.loading || "加载中…") + "</div>" +
      '<div class="more-wrap" data-more hidden><button class="btn btn-ghost" type="button">加载更多</button></div>' +
      "</div>");
    return node;
  }

  function mountList(node, opts) {
    var kind = opts.kind, category = opts.category || "";
    var chipsBox = node.querySelector("[data-chips]");
    var rowsBox = node.querySelector("[data-rows]");
    var moreWrap = node.querySelector("[data-more]");
    var all = [], shown = PAGE;

    function paint() {
      var rows = all.slice(0, shown);
      rowsBox.innerHTML = rows.length
        ? rows.map(function (it) { return (opts.grid ? gridCard : rowCard)(it, kind); }).join("")
        : C.emptyBox("暂无内容");
      moreWrap.hidden = shown >= all.length;
    }
    function load() {
      rowsBox.innerHTML = C.skeleton(opts.loading || "加载中…");
      A.list(kind, { limit: 200, category: category || "" })
        .then(function (rows) {
          all = C.latest(rows || []);
          paint();
        })
        .catch(function (err) {
          rowsBox.innerHTML = "";
          rowsBox.appendChild(C.errorBox(err, load));
        });
    }
    function paintChips(cats) {
      var list = (cats || []).filter(function (c) { return c && c.code; });
      if (list.length < 2) { chipsBox.innerHTML = ""; chipsBox.hidden = true; return; }
      chipsBox.hidden = false;
      chipsBox.innerHTML = '<button class="chip-btn' + (category ? "" : " is-on") + '" data-cat="">全部</button>' +
        list.map(function (c) {
          return '<button class="chip-btn' + (String(c.code) === String(category) ? " is-on" : "") +
            '" data-cat="' + esc(c.code) + '">' + esc(c.name) + "</button>";
        }).join("");
    }

    node.addEventListener("click", function (e) {
      var t = e.target && e.target.closest ? e.target : null;
      if (!t) return;
      var cat = t.closest("[data-cat]");
      if (cat) {
        category = cat.getAttribute("data-cat") || "";
        chipsBox.querySelectorAll(".chip-btn").forEach(function (b) { b.classList.toggle("is-on", b === cat); });
        shown = PAGE;
        load();
        return;
      }
      var kt = t.closest("[data-kind]");
      if (kt) {
        var k = kt.getAttribute("data-kind");
        if (k && k !== kind) {
          kind = k; category = ""; shown = PAGE;
          node.querySelectorAll("[data-kind]").forEach(function (b) { b.classList.toggle("is-on", b === kt); });
          if (opts.onKind) opts.onKind(kind);
          A.categories(kind).catch(function () { return []; }).then(paintChips);
          load();
        }
        return;
      }
      if (t.closest("[data-more]")) { shown += PAGE; paint(); }
    });

    A.categories(kind).catch(function () { return []; }).then(paintChips);
    load();
    return node;
  }

  // ---------------- 法讯聚合页（tab：寺务动态 / 法会 / 重建 / 问答） ----------------
  function news(q) {
    var kind = (q && q.get("kind")) || "nl_article";
    if (!NEWS_KINDS.some(function (k) { return k.kind === kind; })) kind = "nl_article";
    var node = buildList({
      kind: kind, category: (q && q.get("category")) || "",
      kindTabs: NEWS_KINDS, loading: "加载法讯…"
    });
    return mountList(node, {
      kind: kind, category: (q && q.get("category")) || "", loading: "加载法讯…",
      onKind: function (k) { if (window.H5App) window.H5App.setTitle(C.kindLabel(k)); }
    });
  }

  // ---------------- 通用列表页（#/list/{kind}） ----------------
  function list(kind, q) {
    var node = buildList({ kind: kind, category: (q && q.get("category")) || "", loading: "加载中…" });
    return mountList(node, { kind: kind, category: (q && q.get("category")) || "", loading: "加载中…" });
  }

  // ---------------- 殿堂页（网格 + 朝山路线） ----------------
  function hall() {
    var node = buildList({ kind: "nl_hall", grid: true, loading: "加载殿堂…" });
    mountList(node, { kind: "nl_hall", grid: true, loading: "加载殿堂…" });
    var routeBox = el('<div class="route-box" data-routes></div>');
    node.appendChild(routeBox);
    A.list("nl_route", { limit: 20 }).then(function (rows) {
      var list = C.latest(rows || []);
      if (!list.length) return;
      routeBox.innerHTML = '<h3 class="sub-head">朝山路线</h3>' + list.map(function (r) {
        var meta = [];
        if (nn(r.durationMin)) meta.push("约 " + r.durationMin + " 分钟");
        if (nn(r.season)) meta.push(r.season);
        return '<a class="route-card" href="' + esc(C.detailHref("nl_route", r)) + '"><h4>' + esc(r.title) + "</h4>" +
          (nn(r.summary) ? "<p>" + esc(r.summary) + "</p>" : "") +
          (meta.length ? '<span class="route-meta">' + esc(meta.join(" · ")) + "</span>" : "") + "</a>";
      }).join("");
    }).catch(function () { /* 路线是加分项，失败不打断主列表 */ });
    return node;
  }

  // ---------------- 详情页 ----------------
  function detailMeta(a) {
    var meta = [];
    if (nn(a.categoryName)) meta.push("分类 · " + a.categoryName);
    if (nn(a.eventType)) meta.push(C.lbl("eventType", a.eventType));
    if (nn(a.startAt)) meta.push("时间 " + a.startAt + (nn(a.endAt) && a.endAt !== a.startAt ? " 至 " + a.endAt : ""));
    if (nn(a.publishedAt)) meta.push(a.publishedAt);
    if (nn(a.address)) meta.push(a.address);
    if (nn(a.tradition)) meta.push(C.lbl("tradition", a.tradition));
    if (nn(a.lineage)) meta.push(C.lbl("lineage", a.lineage));
    if (nn(a.school)) meta.push(C.lbl("school", a.school));
    if (nn(a.method)) meta.push(C.lbl("method", a.method));
    if (nn(a.meritType)) meta.push(C.lbl("meritType", a.meritType));
    if (nn(a.deity)) meta.push("供奉 " + a.deity);
    if (nn(a.location)) meta.push(a.location);
    if (nn(a.openTime)) meta.push("开放 " + a.openTime);
    if (nn(a.host)) meta.push("主法 " + a.host);
    if (nn(a.faqGroup)) meta.push(C.lbl("faqGroup", a.faqGroup));
    if (nn(a.topicType)) meta.push(C.lbl("topicType", a.topicType));
    if (nn(a.durationMin)) meta.push("约 " + a.durationMin + " 分钟");
    if (nn(a.difficulty)) meta.push(C.lbl("difficulty", a.difficulty));
    if (nn(a.phase)) meta.push(a.phase + (nn(a.progress) ? " · 进度 " + a.progress + "%" : ""));
    if (nn(a.volumes)) meta.push(a.volumes);
    if (nn(a.era)) meta.push(a.era);
    if (nn(a.translator)) meta.push(a.translator);
    if (nn(a.source)) meta.push("来源：" + a.source);
    return meta;
  }
  function detailNotes(kind, a) {
    var notes = [];
    if (nn(a.sourceUrl)) {
      notes.push('<a href="' + esc(a.sourceUrl) + '" target="_blank" rel="noopener noreferrer">原文出处 ↗</a>');
    }
    if (nn(a.evidenceLevel)) notes.push(esc("证据等级 " + C.lbl("evidenceLevel", a.evidenceLevel)));
    if (nn(a.legalNote)) notes.push(esc(a.legalNote));
    if (kind === "nl_merit") notes.push(esc("本页仅作福田项目说明，不提供在线收款；登记请经客堂办理。"));
    if (kind === "nl_product") notes.push(esc("请购请至客堂，本站仅作展示，不设线上支付。"));
    if (kind === "nl_event") notes.push(esc("法会日程以寺方最新通启为准，报名与随喜一律经客堂办理。"));
    if (kind === "nl_vow") notes.push(esc("祈福登记信息仅寺院内部使用，不公开展示。"));
    return notes;
  }
  function detail(kind, id) {
    var node = el('<div class="inner-page detail-page"><div data-detail>' + C.skeleton("加载详情…") + "</div></div>");
    var box = node.querySelector("[data-detail]");
    function load() {
      box.innerHTML = C.skeleton("加载详情…");
      Promise.all([A.one(kind, id), C.labelsReady]).then(function (res) {
        var a = res[0];
        if (!a) throw new Error("详情不存在");
        var cover = C.media(nn(a.cover) || "");
        var meta = detailMeta(a);
        var notes = detailNotes(kind, a);
        var body = C.rich(nn(a.content) || nn(a.summary) || "");
        if (!C.meaningful(body)) body = '<p class="muted">该条目暂无正文。</p>';
        box.innerHTML =
          (cover ? '<div class="detail-hero">' + img(cover, "hero-img", a.title, C.editAttr(kind, a, "cover", "封面")) + "</div>" : "") +
          '<div class="detail-block">' +
          '<h2 class="detail-title"' + C.editAttr(kind, a, "title", "标题") + ">" + esc(a.title || "未命名") + "</h2>" +
          (meta.length ? '<div class="row-meta">' + meta.map(function (m) { return '<span class="chip">' + esc(m) + "</span>"; }).join("") + "</div>" : "") +
          "</div>" +
          '<div class="detail-block"><div class="rich"' + C.editAttr(kind, a, "content", "正文") + ">" + body + "</div></div>" +
          (notes.length ? '<div class="detail-notes">' + notes.join("　｜　") + "</div>" : "");
        if (window.H5App) window.H5App.setTitle(a.title || C.kindLabel(kind));
      }).catch(function (err) {
        box.innerHTML = "";
        box.appendChild(C.errorBox(err, load));
      });
    }
    load();
    return node;
  }

  // ---------------- 客堂页 ----------------
  function me(tpl) {
    var node = el('<div class="inner-page me-page"><div data-me>' + C.skeleton("加载中…") + "</div></div>");
    var box = node.querySelector("[data-me]");
    Promise.all([
      A.list("nl_temple", { limit: 1 }).catch(function () { return []; }),
      A.list("nl_faq", { limit: 30 }).catch(function () { return []; }),
      A.list("nl_merit", { limit: 20 }).catch(function () { return []; }),
      C.labelsReady
    ]).then(function (res) {
      var t = (res[0] || [])[0] || {};
      var faqs = C.latest(res[1] || []);
      var merits = C.latest(res[2] || []);
      var v = D().visit || {};
      var site = (tpl && tpl.site) || {};
      var phone = nn(t.phone) || nn(t.contact) || v.phone || "";
      var rows = [];
      if (nn(t.title)) rows.push(["寺名", t.title]);
      if (nn(t.address)) rows.push(["所在", t.address]);
      if (nn(t.tradition)) rows.push(["宗风", C.lbl("tradition", t.tradition)]);
      if (nn(t.abbot)) rows.push(["住持", t.abbot]);
      if (nn(t.openTime)) rows.push(["开放", t.openTime]);
      if (phone) rows.push(["客堂", phone]);
      var lic = String(site.license || "").trim();
      var icp = String(site.icp || "").trim();
      var licParts = [];
      if (lic) licParts.push("《互联网宗教信息服务许可证》：" + lic);
      if (icp) licParts.push("ICP 备案：" + icp);

      box.innerHTML =
        '<div class="ketang-card">' +
        "<h3>" + esc(v.contactTitle || "客堂咨询") + "</h3>" +
        "<p>" + esc(v.contactDesc || "参访、法会、福田登记、义工等事宜，请先与客堂联系；寺院不通过任何个人账号收款。") + "</p>" +
        (phone ? '<a class="btn btn-primary btn-tel" href="' + esc(telHref(phone) || "#/home") + '">' + PHONE_ICO + "拨打电话 " + esc(phone) + "</a>" +
          '<p class="ketang-meta">' + esc(v.phoneNote || "客堂电话（微信同号）") + "</p>" : "") +
        "</div>" +
        (rows.length ? '<div class="info-card"><h3>来寺信息</h3><table class="info-table">' +
          rows.map(function (r) { return "<tr><th>" + esc(r[0]) + "</th><td>" + esc(r[1]) + "</td></tr>"; }).join("") +
          "</table></div>" : "") +
        (merits.length ? '<div class="info-card"><h3>福田登记</h3><ul class="plain-list">' +
          merits.map(function (m) {
            return '<li><a href="' + esc(C.detailHref("nl_merit", m)) + '">' + esc(m.title) + "</a>" +
              (nn(m.registerVia) ? '<span class="plain-note">' + esc(m.registerVia) + "</span>" : "") + "</li>";
          }).join("") + "</ul>" +
          '<p class="merit-note">本页仅作福田项目说明，不提供在线支付、收款码或账号；登记与随喜请一律经客堂办理。</p></div>' : "") +
        (faqs.length ? '<div class="info-card"><h3>客堂问答</h3><div class="qa-list">' +
          faqs.map(function (q) {
            var ans = C.stripHtml(nn(q.content) || nn(q.summary) || "");
            return '<details class="qa"><summary>' + esc(q.title) + "</summary><p>" + esc(ans) + "</p>" +
              '<a class="qa-more" href="' + esc(C.detailHref("nl_faq", q)) + '">查看全文 ›</a></details>';
          }).join("") + "</div></div>" : "") +
        '<div class="info-card legal-card"><h3>合规说明</h3>' +
        "<p>" + esc(site.legalNote || "本站仅作寺院信息展示，不开展线上宗教活动，不设线上功德箱与网络募捐；法会、祈福、福田登记一律经客堂办理。") + "</p>" +
        (licParts.length ? '<p class="footer-lic">' + esc(licParts.join("　｜　")) + "</p>" : "") +
        '<p class="footer-copy">' + esc(((D().footer || {}).copyright) || "") + "</p></div>";
    }).catch(function (err) {
      box.innerHTML = "";
      box.appendChild(C.errorBox(err, function () { location.reload(); }));
    });
    return node;
  }

  window.H5Pages = { news: news, list: list, hall: hall, detail: detail, me: me };
})();
