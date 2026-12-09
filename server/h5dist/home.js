/* ============================================================
   home.js —— H5 首页版式层
   区块键与官网 webdist/index.html 的 section id 一一对应：
     hero 首屏 / ticker 快讯 / yaowen 要闻 / shanmen 山门 / fahui 法讯
     chashan 殿堂 / jiaoguan 教观行门法脉 / canon 经论 / futian 福田
     ketang 客堂 / footer 页脚
   后台「官网模板」的区块开关与顺序（surfaces.site）直接作用于这里，
   H5 不再维护第二份清单。
   本层只产出 DOM 与轮播交互，跳转一律走 hash 路由，交给 app.js。
   ============================================================ */
(function () {
  "use strict";
  var C = window.H5C;
  var esc = C.esc, el = C.el, img = C.img, nn = C.nn;

  function D() { return window.NL_DATA || {}; }
  function sec(key, cls, inner) {
    if (!inner) return "";
    return '<section class="sec ' + (cls || "") + '" data-section="' + key + '">' + inner + "</section>";
  }
  function head(cn, en, moreHref, moreText) {
    return '<div class="sec-head"><div class="sec-head-main"><span class="cn">' + esc(cn) + "</span>" +
      (en ? '<span class="en">' + esc(en) + "</span>" : "") + "</div>" +
      (moreHref ? '<a class="more" href="' + esc(moreHref) + '">' + esc(moreText || "更多") + " ›</a>" : "") +
      "</div>";
  }
  function catTag(it) {
    var n = nn(it && it.categoryName);
    return n ? '<span class="cat-tag">' + esc(n) + "</span>" : "";
  }
  var PHONE_ICO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h3.6l1.9 4.7-2.6 1.9a12.5 12.5 0 0 0 4.5 4.5l1.9-2.6 4.7 1.9v3.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2z"/></svg>';

  function telHref(phone) {
    var p = String(phone || "").trim();
    return /^[\d\-+\s()]{6,}$/.test(p) ? "tel:" + p.replace(/\s/g, "") : "";
  }

  // ---------------- hero：主视觉（可多张轮播） ----------------
  function heroSlides(data) {
    var slots = (data.slots || []).filter(function (s) { return s && nn(s.cover); });
    var heros = slots.filter(function (s) { return String(s.home_slot || "") === "hero"; });
    if (!heros.length) heros = slots.slice(0, 1);
    if (heros.length) {
      return heros.map(function (s) {
        var parts = String(nn(s.content) || "").split("|");
        return {
          src: C.media(s.cover), title: nn(s.title) || "", sub: nn(s.summary) || "",
          tag: (parts[0] || "").trim(), caption: (parts[1] || "").trim(),
          edit: C.editAttr("home_slot", s, "cover", "主视觉 · " + (s.title || "")),
          editTitle: C.editAttr("home_slot", s, "title", "主视觉标题"),
          editSub: C.editAttr("home_slot", s, "summary", "主视觉简介")
        };
      });
    }
    var h = (D().site || {}).hero;
    if (!h) return [];
    return [{ src: C.media(h.img), title: h.title, sub: h.sub, tag: "", caption: h.caption || "" }];
  }
  function heroHtml(data, tpl) {
    var slides = heroSlides(data);
    if (!slides.length) return "";
    var site = (tpl && tpl.site) || {};
    var eyebrow = site.tagline || ((D().site || {}).tagline) || "";
    var items = slides.map(function (s, i) {
      return '<div class="sw-slide' + (i === 0 ? " is-active" : "") + '">' +
        img(s.src, "sw-img", s.title, s.edit) +
        '<div class="hero-mask"></div>' +
        '<div class="hero-txt">' +
        (eyebrow ? '<span class="hero-eyebrow">' + esc(eyebrow) + "</span>" : "") +
        (s.tag ? '<span class="hero-tag">' + esc(s.tag) + "</span>" : "") +
        '<h1 class="hero-title"' + (s.editTitle || "") + ">" + esc(s.title) + "</h1>" +
        (s.sub ? '<p class="hero-sub"' + (s.editSub || "") + ">" + esc(s.sub) + "</p>" : "") +
        "</div></div>";
    }).join("");
    var dots = slides.length > 1 ? '<div class="sw-dots">' + slides.map(function (s, i) {
      return '<button class="sw-dot' + (i === 0 ? " is-active" : "") + '" data-dot="' + i +
        '" aria-label="第 ' + (i + 1) + ' 张"></button>';
    }).join("") + "</div>" : "";
    var cap = slides[0].caption;
    return sec("hero", "hero",
      '<div class="sw sw--hero" data-swiper><div class="sw-track">' + items + "</div>" + dots + "</div>" +
      '<div class="hero-actions">' +
      '<a class="btn btn-primary" href="#/hall">朝山礼佛</a>' +
      '<a class="btn btn-ghost" href="' + esc(C.listHref("nl_event")) + '">法会通启</a>' +
      "</div>" +
      (cap ? '<p class="hero-cap">' + esc(cap) + "</p>" : ""));
  }

  // ---------------- ticker：法讯快讯条 ----------------
  function tickerHtml(data) {
    var lines = (data.slots || []).filter(function (s) {
      return s && nn(s.title) && String(s.home_slot || "") !== "hero";
    }).map(function (s) { return nn(s.title); });
    if (!lines.length) lines = ((D().site || {}).ticker || []).slice();
    if (!lines.length) return "";
    var line = lines.join("　　·　　");
    return sec("ticker", "ticker",
      '<div class="ticker-inner"><span class="ticker-label">法讯</span>' +
      '<div class="ticker-track"><span class="ticker-text">' + esc(line + "　　·　　" + line) + "</span></div>" +
      '<a class="ticker-more" href="#/news">更多 ›</a></div>');
  }

  // ---------------- yaowen：重点文章大卡 ----------------
  function featureHtml(data) {
    var api = (data.article || []).filter(function (a) { return a && a.featured; });
    var list = api.length
      ? C.latest(api, 2).map(function (a) {
          return {
            title: a.title, summary: nn(a.summary) || "", img: C.media(nn(a.cover) || ""),
            date: C.dateOf(a), href: C.detailHref("nl_article", a), it: a
          };
        })
      : (D().feature || []).slice(0, 2).map(function (f) {
          return { title: f.title, summary: f.summary, img: C.media(f.img), date: f.date, href: "#/news" };
        });
    if (!list.length) return "";
    var cards = list.map(function (it) {
      return '<a class="feature-card" href="' + esc(it.href) + '">' +
        (it.img ? '<div class="feature-img">' + img(it.img, "", it.title, C.editAttr("nl_article", it.it, "cover", "要闻封面")) + "</div>" : "") +
        '<div class="feature-body">' +
        (it.date ? '<span class="feature-date">' + esc(String(it.date).slice(0, 10)) + "</span>" : "") +
        '<h3' + C.editAttr("nl_article", it.it, "title", "要闻标题") + ">" + esc(it.title) + "</h3>" +
        (it.summary ? "<p" + C.editAttr("nl_article", it.it, "summary", "要闻摘要") + ">" + esc(it.summary) + "</p>" : "") +
        '<span class="feature-go">阅读全文</span></div></a>';
    }).join("");
    return sec("yaowen", "feature", head("要闻", "FEATURED", "#/news", "全部动态") +
      '<div class="feature-grid">' + cards + "</div>");
  }

  // ---------------- shanmen：寺院概况 ----------------
  function shanmenHtml(data) {
    var t = (data.temple || [])[0];
    var fb = D().temple || {};
    var intro = t ? (nn(t.summary) || C.stripHtml(t.content)) : fb.intro;
    if (!intro) return "";
    var facts = [];
    if (t) {
      if (nn(t.tradition)) facts.push(["宗风", C.lbl("tradition", t.tradition)]);
      if (nn(t.abbot)) facts.push(["住持", t.abbot]);
      if (nn(t.address)) facts.push(["所在", t.address]);
      if (nn(t.phone)) facts.push(["客堂", t.phone]);
    } else {
      facts = (fb.facts || []).slice();
    }
    var founding = t && nn(t.foundedNote)
      ? String(t.foundedNote).split(/[；;\n]/).map(function (s) { return s.trim(); }).filter(Boolean)
      : (fb.founding || []).map(function (f) { return f[0] + "　" + f[1]; });
    var note = t ? "始建年代诸说不一，此处并列呈现，不强行归并；引用时请注明出处与证据等级。" : (fb.note || "");
    return sec("shanmen", "shanmen", head("山门", "ABOUT", "#/me", "来寺参访") +
      '<p class="lead">' + esc(intro) + "</p>" +
      (facts.length ? '<div class="facts">' + facts.map(function (f) {
        return '<div class="fact"><span>' + esc(f[0]) + "</span><strong>" + esc(f[1]) + "</strong></div>";
      }).join("") + "</div>" : "") +
      (founding.length ? '<div class="founding"><h4>始建沿革（多口径并列）</h4><ul>' +
        founding.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ul>" +
        (note ? '<p class="note">' + esc(note) + "</p>" : "") + "</div>" : ""));
  }

  // ---------------- fahui：法讯两栏 + 法会通栏 ----------------
  function newsCol(title, en, items, kind) {
    var rows = C.latest(items, 4);
    if (!rows.length) return "";
    return '<div class="news-col"><div class="col-head"><h3>' + esc(title) + "</h3><em>" + esc(en) + "</em></div>" +
      '<ul class="news-list">' + rows.map(function (it) {
        return '<li><a href="' + esc(C.detailHref(kind, it)) + '">' + catTag(it) +
          '<span class="news-title">' + esc(it.title) + "</span>" +
          '<span class="news-date">' + esc(C.dateOf(it)) + "</span></a></li>";
      }).join("") + "</ul>" +
      '<a class="col-more" href="' + esc(C.listHref(kind)) + '">更多 ›</a></div>';
  }
  function eventBand(items) {
    var list = C.latest(items, 3);
    if (!list.length) return "";
    var up = D().upcoming || {};
    var cards = list.map(function (it) {
      var cover = C.media(nn(it.cover) || "");
      var tag = C.lbl("eventType", nn(it.eventType)) || nn(it.categoryName) || "法会";
      var when = C.dateOf(it);
      return '<a class="event-card" href="' + esc(C.detailHref("nl_event", it)) + '">' +
        (cover ? '<div class="event-thumb">' + img(cover, "", it.title, C.editAttr("nl_event", it, "cover", "法会封面")) + "</div>" : "") +
        '<div class="event-text"><span class="event-tag">' + esc(tag) + "</span>" +
        "<h4>" + esc(it.title) + "</h4>" +
        (nn(it.summary) ? "<p>" + esc(it.summary) + "</p>" : "") +
        (when ? '<span class="event-when">' + esc(when) + "</span>" : "") +
        "</div></a>";
    }).join("");
    var tel = phone || up.phone || "";
    return '<div class="event-band"><div class="col-head"><h3>法会与共修</h3><em>UPCOMING</em></div>' +
      '<div class="event-cards">' + cards + "</div>" +
      '<div class="event-foot"><span>' + esc(up.note || "法会日程以寺方最新通启为准，报名与随喜一律经客堂办理。") + "</span>" +
      (tel ? '<span class="event-tel">客堂 <a href="' + esc(telHref(tel) || "#/me") + '">' + esc(tel) + "</a></span>" : "") +
      '<a class="col-more" href="' + esc(C.listHref("nl_event")) + '">更多法会 ›</a></div></div>';
  }
  /* 客堂电话：整页只解析一次（接口的 nl_temple 优先，其次静态兜底），各区块共用 */
  var phone = "";
  function resolvePhone(data) {
    var t = (data.temple || [])[0];
    var v = D().visit || {};
    return (t && (nn(t.phone) || nn(t.contact))) || v.phone || "";
  }
  function fahuiHtml(data) {
    var fb = D().news || {};
    var tabs = fb.tabs || [];
    var main = (data.article || []).length ? data.article
      : ((tabs[0] || {}).items || []).map(function (x) { return { title: x.title, publishedAt: x.date }; });
    var second = (data.rebuild || []).length ? data.rebuild
      : ((tabs[2] || {}).items || []).map(function (x) { return { title: x.title, publishedAt: x.date }; });
    var cols = newsCol("最新", "LATEST", main, "nl_article") + newsCol("寺务", "TEMPLE", second, "nl_rebuild");
    var band = eventBand((data.event || []).length ? data.event
      : ((D().upcoming || {}).items || []).map(function (x) { return { title: x.title, summary: x.desc, cover: x.img, eventType: x.tag }; }));
    if (!cols && !band) return "";
    return sec("fahui", "fahui", head("法讯通启", "NEWS & EVENTS", "#/news", "全部法讯") +
      '<p class="sec-note">以下内容整理自寺院公众号公开通启与调研核验资料；法会日程以寺方最新通启为准。</p>' +
      (cols ? '<div class="news-cols">' + cols + "</div>" : "") + band);
  }

  // ---------------- chashan：殿堂与胜迹 + 朝山路线 ----------------
  /* 殿堂单元格：图 + 图下说明。标题/分类/简介一律在图下方，不叠在图上（不挡画面）。
   * mode = big（左侧大图：分类 + 标题 + 简介）| side（右侧小图：只标题） */
  function hallCell(h, mode) {
    var showTag = mode !== "side", showDesc = mode === "big";
    return '<a class="hall-cell is-' + mode + '" href="' + esc(h.href) + '">' +
      '<div class="hall-ph">' + img(h.img, "", h.title, C.editAttr("nl_hall", h.it, "cover", "殿堂封面")) + "</div>" +
      '<div class="hall-cap">' +
      (showTag && h.badge ? '<span class="hall-tag">' + esc(h.badge) + "</span>" : "") +
      '<h3' + C.editAttr("nl_hall", h.it, "title", "殿堂名称") + ">" + esc(h.title) + "</h3>" +
      (showDesc && h.desc ? "<p" + C.editAttr("nl_hall", h.it, "summary", "殿堂简介") + ">" + esc(h.desc) + "</p>" : "") +
      "</div></a>";
  }
  function chashanHtml(data) {
    // 首页只放三条：左 1 大图 + 右 2 小图；其余在「全部殿堂」（#/hall）里看
    var halls = (data.hall || []).length
      ? data.hall.slice(0, 3).map(function (h) {
          return {
            title: h.title, desc: nn(h.summary) || "", img: C.media(nn(h.cover) || ""),
            badge: nn(h.categoryName) || "", href: C.detailHref("nl_hall", h), it: h
          };
        })
      : (D().halls || []).slice(0, 3).map(function (h) {
          return { title: h.title, desc: h.desc, img: C.media(h.img), badge: h.badge || "", href: "#/hall" };
        });
    if (!halls.length) return "";
    // 左 1 大图 + 右 2 小图
    var main = halls[0], side = halls.slice(1, 3);
    var mosaic = '<div class="hall-mosaic' + (side.length ? "" : " is-only") + '">' +
      hallCell(main, "big") +
      (side.length ? '<div class="hall-side' + (side.length === 1 ? " is-single" : "") + '">' +
        side.map(function (h) { return hallCell(h, "side"); }).join("") + "</div>" : "") +
      "</div>";
    var routes = (data.route || []).map(function (r) {
      var meta = [];
      if (nn(r.durationMin)) meta.push("约 " + r.durationMin + " 分钟");
      if (nn(r.season)) meta.push(r.season);
      return '<a class="route-card" href="' + esc(C.detailHref("nl_route", r)) + '"><h4>' + esc(r.title) + "</h4>" +
        (nn(r.summary) ? "<p>" + esc(r.summary) + "</p>" : "") +
        (meta.length ? '<span class="route-meta">' + esc(meta.join(" · ")) + "</span>" : "") + "</a>";
    }).join("");
    return sec("chashan", "chashan", head("殿堂与胜迹", "HALLS & SCENERY", "#/hall", "全部殿堂") +
      '<p class="sec-note">封面图含重建规划设计效果图与走访实景，具体以寺院现场为准。</p>' +
      mosaic +
      (routes ? '<div class="route-list"><h4 class="sub-head">朝山路线</h4>' + routes + "</div>" : ""));
  }

  // ---------------- jiaoguan：教观 / 行门 / 法脉 ----------------
  function jiaoguanHtml(data) {
    var kinds = ["nl_teaching", "nl_practice", "nl_patriarch"];
    var fb = D().pillars || [];
    var cards = kinds.map(function (k, i) {
      var it = (data[k] || [])[0];
      var f = fb[i] || {};
      if (!it && !f.title) return "";
      var title = it ? it.title : f.title;
      var desc = it ? (nn(it.summary) || "") : (f.desc || "");
      var cover = C.media((it && nn(it.cover)) || f.img || "");
      var href = it ? C.detailHref(k, it) : "#/news";
      return '<a class="pillar-card" href="' + esc(href) + '">' +
        '<div class="pillar-img">' + img(cover, "", title, C.editAttr(k, it, "cover", "支柱封面")) +
        '<div class="pillar-cap">' + (it ? catTag(it) : "") +
        "<h3" + C.editAttr(k, it, "title", "标题") + ">" + esc(title) + "</h3></div></div>" +
        '<div class="pillar-body">' + (desc ? "<p" + C.editAttr(k, it, "summary", "简介") + ">" + esc(desc) + "</p>" : "") +
        '<span class="go">查看全文</span></div></a>';
    }).join("");
    if (!cards) return "";
    return sec("jiaoguan", "jiaoguan", head("教宗天台 · 行归净土", "DOCTRINE & PRACTICE") +
      '<p class="sec-note">本寺名为禅寺而实承天台宗。教理以天台判教与止观为宗，行持以净土持名、回向为归。</p>' +
      '<div class="pillar-list">' + cards + "</div>");
  }

  // ---------------- canon：经论荐读 ----------------
  function canonHtml(data) {
    var list = (data.canon || []).length
      ? data.canon.slice(0, 4).map(function (c) {
          return { title: c.title, say: nn(c.excerpt) || "", desc: nn(c.summary) || "", href: C.detailHref("nl_canon", c), it: c };
        })
      : (D().canons || []).map(function (c) { return { title: c.title, say: c.say, desc: c.desc, href: "#/news" }; });
    if (!list.length) return "";
    return sec("canon", "canon", head("经论荐读", "CANON", "#/me", "索请法宝") +
      '<div class="canon-list">' + list.map(function (c, i) {
        return '<a class="canon-card" href="' + esc(c.href) + '"><span class="no">' + String(i + 1).padStart(2, "0") + "</span>" +
          '<div class="canon-main">' + (c.it ? catTag(c.it) : "") +
          "<h3>" + esc(c.title) + "</h3>" +
          (c.say ? '<p class="say">' + esc(c.say) + "</p>" : "") +
          (c.desc ? "<p>" + esc(c.desc) + "</p>" : "") + "</div></a>";
      }).join("") + "</div>");
  }

  // ---------------- futian：福田功德（只作说明，不设线上收款） ----------------
  function futianHtml(data) {
    var list = (data.merit || []).length
      ? data.merit.slice(0, 6).map(function (m) {
          return { name: m.title, desc: nn(m.summary) || "", href: C.detailHref("nl_merit", m), it: m };
        })
      : ((D().merit || {}).items || []).map(function (m) { return { name: m.name, desc: m.desc, href: "#/me" }; });
    if (!list.length) return "";
    var mt = D().merit || {};
    var tel = phone || mt.phone || "";
    return sec("futian", "futian", head("福田功德", "MERIT", "#/me", "登记咨询") +
      '<div class="merit-list">' + list.map(function (m) {
        // 分类名与标题同名（如「长年灯」）时不重复显示标签
        var tag = (m.it && nn(m.it.categoryName) && nn(m.it.categoryName) !== m.name) ? catTag(m.it) : "";
        return '<a class="merit-card" href="' + esc(m.href) + '">' + tag +
          "<h3>" + esc(m.name) + "</h3>" + (m.desc ? "<p>" + esc(m.desc) + "</p>" : "") + "</a>";
      }).join("") + "</div>" +
      '<p class="merit-note">' + esc(mt.note || "本页仅作福田项目说明，不提供在线支付、收款码或账号；登记与随喜请一律经客堂办理。") +
      (tel ? '　客堂：<a href="' + esc(telHref(tel) || "#/me") + '">' + esc(tel) + "</a>" : "") + "</p>");
  }

  // ---------------- ketang：客堂与问答 ----------------
  function ketangHtml(data) {
    var t = (data.temple || [])[0];
    var v = D().visit || {};
    var tel = phone || v.phone || "";
    var faqs = (data.faq || []).slice(0, 4);
    var qa = faqs.length ? '<div class="info-card"><h3>客堂问答</h3><div class="qa-list">' + faqs.map(function (q) {
      var ans = C.stripHtml(nn(q.content) || nn(q.summary) || "");
      return '<details class="qa"><summary>' + esc(q.title) + "</summary><p>" + esc(ans) + "</p>" +
        '<a class="qa-more" href="' + esc(C.detailHref("nl_faq", q)) + '">查看全文 ›</a></details>';
    }).join("") + "</div></div>" : "";
    return sec("ketang", "ketang", head("来寺与客堂", "VISIT & CONTACT", "#/me", "客堂详情") +
      '<div class="ketang-card"><h3>' + esc(v.contactTitle || "客堂咨询") + "</h3>" +
      "<p>" + esc(v.contactDesc || "参访、法会、福田登记、义工等事宜，请先与客堂联系；寺院不通过任何个人账号收款。") + "</p>" +
      (tel ? '<a class="btn btn-primary btn-tel" href="' + esc(telHref(tel) || "#/me") + '">' + PHONE_ICO + "拨打电话 " + esc(tel) + "</a>" : "") +
      (t && nn(t.openTime) ? '<p class="ketang-meta">开放：' + esc(t.openTime) + "</p>" : "") +
      (t && nn(t.address) ? '<p class="ketang-meta">所在：' + esc(t.address) + "</p>" : "") +
      "</div>" + qa);
  }

  // ---------------- footer：站点信息与合规资质 ----------------
  function footerHtml(data, tpl) {
    var f = D().footer || {};
    var site = (tpl && tpl.site) || {};
    var lic = String(site.license || "").trim();
    var icp = String(site.icp || "").trim();
    var parts = [];
    if (lic) parts.push("《互联网宗教信息服务许可证》：" + lic);
    if (icp) parts.push("ICP 备案：" + icp);
    return sec("footer", "footer",
      '<div class="footer-brand"><strong>' + esc(site.title || (D().site || {}).name || "南岭禅寺") + "</strong>" +
      (site.sub ? "<span>" + esc(site.sub) + "</span>" : "") + "</div>" +
      (f.desc ? '<p class="footer-desc">' + esc(f.desc) + "</p>" : "") +
      '<p class="footer-legal">' + esc(site.legalNote || f.legalNote || "") + "</p>" +
      (parts.length ? '<p class="footer-lic">' + esc(parts.join("　｜　")) + "</p>" : "") +
      '<p class="footer-copy">' + esc(f.copyright || "") + "</p>");
  }

  // ---------------- 总入口 ----------------
  function render(data, tpl) {
    phone = resolvePhone(data);
    var html = '<div class="home">' +
      heroHtml(data, tpl) +
      tickerHtml(data) +
      featureHtml(data) +
      shanmenHtml(data) +
      fahuiHtml(data) +
      chashanHtml(data) +
      jiaoguanHtml(data) +
      canonHtml(data) +
      futianHtml(data) +
      ketangHtml(data) +
      footerHtml(data, tpl) +
      "</div>";
    return el(html);
  }

  /* 应用后台模板：先按配置顺序重排，再按开关隐藏。只移动 .home 的直接子节点。 */
  function applyState(root, tpl) {
    if (!root || !tpl) return;
    var wrap = root.querySelector(".home") || root;
    var order = tpl.order || C.SECTIONS;
    order.forEach(function (k) {
      var n = wrap.querySelector('[data-section="' + k + '"]');
      if (n && n.parentNode === wrap) wrap.appendChild(n);
    });
    wrap.querySelectorAll("[data-section]").forEach(function (n) {
      var k = n.getAttribute("data-section");
      n.hidden = !!(tpl.sections && tpl.sections[k] === 0);
    });
  }

  // ---------------- 轮播 ----------------
  function initSwiper(root) {
    root.querySelectorAll("[data-swiper]").forEach(function (box) {
      if (box.__wired) return;
      box.__wired = true;
      var track = box.querySelector(".sw-track");
      var slides = Array.prototype.slice.call(box.querySelectorAll(".sw-slide"));
      var dots = Array.prototype.slice.call(box.querySelectorAll(".sw-dot"));
      if (!track || slides.length < 2) return;
      var idx = 0, timer = null, downX = null, moved = false;
      function show(n) {
        idx = (n + slides.length) % slides.length;
        track.style.transform = "translateX(" + (-idx * 100) + "%)";
        slides.forEach(function (s, i) { s.classList.toggle("is-active", i === idx); });
        dots.forEach(function (d, i) { d.classList.toggle("is-active", i === idx); });
      }
      function play() { stop(); timer = setInterval(function () { show(idx + 1); }, 5000); }
      function stop() { if (timer) clearInterval(timer); timer = null; }
      box.addEventListener("click", function (e) {
        var d = e.target.closest ? e.target.closest("[data-dot]") : null;
        if (d) { e.preventDefault(); e.stopPropagation(); show(parseInt(d.getAttribute("data-dot"), 10)); play(); return; }
        if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; }
      }, true);
      box.addEventListener("touchstart", function (e) {
        downX = e.touches && e.touches[0] ? e.touches[0].clientX : null; moved = false; stop();
      }, { passive: true });
      box.addEventListener("touchend", function (e) {
        if (downX == null) return;
        var upX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : downX;
        var dx = upX - downX;
        if (Math.abs(dx) > 40) { moved = true; show(idx + (dx < 0 ? 1 : -1)); }
        downX = null; play();
      }, { passive: true });
      box.addEventListener("mouseenter", stop);
      box.addEventListener("mouseleave", play);
      play();
    });
  }

  function init(root) { initSwiper(root); }

  window.H5Home = { render: render, init: init, applyState: applyState };
})();
