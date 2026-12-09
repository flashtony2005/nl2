/* 南岭禅寺 · 官网首页
 * 数据来源：CMS 公开读接口 `/zb/api/v2/{kind}?limit=n`（仅返回已发布内容）。
 * 策略：先渲染 data.js 的静态兜底（保证不白屏），再逐栏取数；
 *       某一栏有已发布内容时用库里的数据覆盖，没有则保留兜底。
 */
(function () {
  var D = window.NL_DATA || {};
  var API = window.NL_API || "/zb/api/v2";
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  };
  /* 接口里空值可能被序列化成字符串 "null"，统一归零 */
  var nn = function (v) { return v == null || v === "null" || v === "" ? null : v; };

  function get(kind, limit) {
    if (location.protocol === "file:") return Promise.resolve([]);
    var url = API + "/" + encodeURIComponent(kind) + "?limit=" + (limit || 6);
    return fetch(url, { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : { data: [] }; })
      .then(function (j) { return (j && j.data) || []; })
      .catch(function () { return []; });
  }

  /* 详情页链接：article.html?kind=..&id=.. */
  function link(kind, it) {
    var id = nn(it._articleId) || "";
    if (!id) return "#ketang";
    return "article.html?kind=" + encodeURIComponent(kind) + "&id=" + encodeURIComponent(id);
  }

  function catOf(it) {
    var n = nn(it.categoryName) || "";
    return n ? '<span class="cat-tag">' + esc(n) + "</span>" : "";
  }

  function dateOf(it) {
    var d = nn(it.startAt) || nn(it.publishedAt) || String(it.created_at || "").slice(0, 10);
    return String(d).slice(0, 10);
  }

  /* 枚举中文统一取自 /schema（labels.js 从字典表构建），不再各存一份硬编码。
   * 后台改字典 / 改栏目名 → 首页与详情页同时生效。 */
  function lbl(field, v) {
    if (window.NLLabels) return window.NLLabels.lbl(field, v);
    return v == null ? "" : String(v);
  }

  /* ── 栏目渲染 ── */
  /* 三栏列表：每栏只放最新 4 条，底部挂「更多」进 list.html。
   * 接口按后台维护序（sort_order, updated_at）返回，不是发布日 —— 这里必须自己按
   * 发布日倒序重排，否则「最新四条」只是「前四条」。 */
  var NEWS_SHOW = 4;

  function latest(items, n) {
    return (items || []).filter(function (it) { return it && nn(it.title); })
      .slice()
      .sort(function (a, b) {
        var ta = Date.parse(dateOf(a) || "") || 0;
        var tb = Date.parse(dateOf(b) || "") || 0;
        return tb - ta;
      })
      .slice(0, n);
  }

  function renderNews(col, title, en, items, kind) {
    var rows = latest(items, NEWS_SHOW);
    if (!rows.length) { col.innerHTML = ""; return; }
    col.innerHTML =
      '<div class="col-head"><h3>' + esc(title) + "</h3><em>" + esc(en) + "</em></div>" +
      '<ul class="list">' +
      rows.map(function (it) {
        var href = kind ? link(kind, it) : "#ketang";
        return '<li><a href="' + esc(href) + '" title="' + esc(it.title) + '">' + catOf(it) + esc(it.title) + "</a>" +
          '<span class="date">' + esc(dateOf(it)) + "</span></li>";
      }).join("") +
      "</ul>" +
      (kind
        ? '<a class="col-more" href="list.html?kind=' + encodeURIComponent(kind) + '">更多 ›</a>' 
        : "");
  }

  /* 法会与共修：整幅横版区块。
   * 原来是挤在四栏最右边的窄卡（232px），只有文字、没有图，既不显眼也读不进。
   * 现在独立成一条通栏：左侧竖排标题 + 右侧带缩略图的卡片横排，视觉重心明显。
   * 有 cover 才出图；没图时退化成纯文字卡，不破版。 */
  function renderUpcoming(items, hasMore) {
    var up = D.upcoming || {};
    var list = (items || []).filter(function (it) { return it && nn(it.title); });
    if (!list.length) {
      var host0 = $("upcoming");
      if (host0) host0.innerHTML = "";
      return;
    }
    var cards = list.map(function (it) {
      var img = nn(it.cover) || nn(it.img) || "";
      var tag = lbl("eventType", nn(it.eventType)) || nn(it.tag) || "法会";
      var sum = nn(it.summary) || nn(it.desc) || "";
      return '<a class="dharma-card' + (img ? " has-img" : "") + '" href="' + esc(it.href || "#ketang") + '">' +
        (img ? '<div class="dharma-thumb"><img src="' + esc(img) + '" alt="' + esc(it.title) + '" loading="lazy" /></div>' : "") +
        '<div class="dharma-text"><span class="dharma-tag">' + esc(tag) + "</span>" +
        "<h4>" + esc(it.title) + "</h4>" +
        (sum ? "<p>" + esc(sum) + "</p>" : "") +
        "</div></a>";
    }).join("");

    $("upcoming").innerHTML =
      '<div class="dharma-head"><h3>' + esc(up.title || "法会与共修") + "</h3><em>" +
      esc(up.en || "UPCOMING") + "</em></div>" +
      '<div class="dharma-cards">' + cards + "</div>" +
      '<div class="dharma-foot"><span>' + esc(up.note || "法会日程以寺方最新通启为准，报名与随喜一律经客堂办理。") + "</span>" +
      '<span class="dharma-foot-right">' +
      '<span class="dharma-tel">客堂 <strong>' + esc(up.phone || "") + "</strong></span>" +
      // 法讯三栏的「法会 EVENTS」已并入本通栏，这里补上出口，否则法会没有「看全部」的入口
      (hasMore ? '<a class="dharma-more" href="list.html?kind=nl_event">更多法会 ›</a>' : "") +
      "</span></div>";
  }

  function renderHalls(items) {
    $("halls").innerHTML = items.map(function (x) {
      var img = nn(x.img) || nn(x.cover) || "";
      return '<a class="tile reveal" href="' + esc(x.href || "#ketang") + '">' +
        (img ? '<img src="' + esc(img) + '" alt="' + esc(x.title) + '" loading="lazy" />' : "") +
        (x.badge ? '<span class="badge">' + esc(x.badge) + "</span>" : "") +
        '<div class="tile-txt"><h3>' + esc(x.title) + "</h3><p>" + esc(x.desc || "") + "</p></div></a>";
    }).join("");
  }

  function renderPillars(items) {
    var ids = { nl_practice: "xingmen", nl_patriarch: "famai" };
    $("pillars").innerHTML = items.map(function (p) {
      var id = ids[p.kind] || "";
      return '<a class="entry reveal" href="' + esc(p.href || "#ketang") + '"' + (id ? ' id="' + id + '"' : "") + ">" +
        '<div class="entry-img"><img src="' + esc(p.img) + '" alt="' + esc(p.title) + '" loading="lazy" />' +
        (p.badge ? '<span class="badge">' + esc(p.badge) + "</span>" : "") + "</div>" +
        '<div class="entry-body">' + catOf(p) + "<h3>" + esc(p.title) + "</h3><p>" + esc(p.desc || "") + "</p>" +
        '<span class="go">' + esc(p.go || "查看全文") + "</span></div></a>";
    }).join("");
  }

  function renderCanons(items) {
    $("canons").innerHTML = items.map(function (c, i) {
      return '<a class="canon reveal" href="' + esc(c.href || "#ketang") + '"><div class="no">' + String(i + 1).padStart(2, "0") + "</div>" +
        catOf(c) + "<h3>" + esc(c.title) + "</h3>" +
        (c.say ? '<p class="say">' + esc(c.say) + "</p>" : "") +
        "<p>" + esc(c.desc || "") + "</p></a>";
    }).join("");
  }

  function renderMerit(items) {
    var mt = D.merit || {};
    $("meritList").innerHTML = items.map(function (m) {
      return '<a class="merit" href="' + esc(m.href || "#ketang") + '">' + catOf(m) + "<h3>" + esc(m.name) + "</h3><p>" + esc(m.desc || "") + "</p></a>";
    }).join("");
    $("meritNote").innerHTML = esc(nn(mt.note) || "本页仅作福田项目说明，不提供在线收款；登记与随喜请经客堂办理。") +
      (mt.phone ? "　客堂：" + esc(mt.phone) : "");
  }

  function renderFaq(items) {
    if (!items || !items.length) return;
    var box = $("qaBlock"), list = $("qaList");
    if (!box || !list) return;
    list.innerHTML = items.map(function (q) {
      var ans = nn(q.answer) || nn(q.content) || nn(q.summary) || "";
      ans = String(ans).replace(/<[^>]+>/g, " ").trim();
      var more = link("nl_faq", q);
      return '<details class="qa"><summary>' + esc(q.title) + '</summary><p>' + esc(ans) +
        '</p><a class="qa-more" href="' + esc(more) + '">查看全文 ›</a></details>';
    }).join("");
    box.hidden = false;
    box.setAttribute("data-src", "api:nl_faq");
  }

  function renderRoutes(items) {
    if (!items || !items.length) return;
    var row = $("routeRow");
    if (!row) return;
    row.innerHTML = items.map(function (r) {
      var meta = [];
      if (nn(r.durationMin)) meta.push("约 " + r.durationMin + " 分钟");
      if (nn(r.difficulty)) meta.push("强度 " + r.difficulty);
      if (nn(r.season)) meta.push(r.season);
      return '<a class="route-item" href="' + esc(link("nl_route", r)) + '"><h4>' + esc(r.title) + "</h4><p>" + esc(nn(r.summary) || "") + "</p>" +
        (meta.length ? '<span class="route-meta">' + esc(meta.join(" · ")) + "</span>" : "") + "</a>";
    }).join("");
    row.hidden = false;
    row.setAttribute("data-src", "api:nl_route");
  }

  /* ── 后台模板配置（区块开关 / 顺序 / 站点信息 / 页脚资质） ──
 * 真源：/zb/api/v2/site_template（管理台「官网模板」写入）。
 * 拿不到就用 data.js 的静态兜底 —— 后台没配、接口挂了都不该白屏。
 */
var SECTION_EL = {
  hero: ".hero",
  ticker: ".ticker",
  yaowen: "#yaowen",
  shanmen: "#shanmen",
  fahui: "#fahui",
  chashan: "#chashan",
  jiaoguan: "#jiaoguan",
  canon: "#canon",
  futian: "#futian",
  ketang: "#ketang",
  footer: ".site-footer"
};

function getTemplate() {
  if (location.protocol === "file:") return Promise.resolve(null);
  return fetch(API + "/site_template", { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { return (j && j.data) || null; })
    .catch(function () { return null; });
}

/* 页脚资质行：许可证编号 / ICP 备案为空时**不展示该行**（合规红线 6）。
 * 后台填了才出现，避免把「待寺方提供」这种占位公开出去。 */
function applyFooterLegal(site) {
  var old = document.querySelector(".legal-row");
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var lic = String((site && site.license) || "").trim();
  var icp = String((site && site.icp) || "").trim();
  var note = String((site && site.legalNote) || "").trim();
  var parts = [];
  if (lic) parts.push("《互联网宗教信息服务许可证》：" + lic);
  if (icp) parts.push("ICP 备案：" + icp);
  var main = parts.join("　｜　");
  if (!main && !note) return;
  var row = document.createElement("div");
  row.className = "legal-row";
  row.innerHTML = (main ? "<span>" + esc(main) + "</span>" : "") +
    (note ? "<span>" + esc(note) + "</span>" : "");
  var copy = document.querySelector(".copyright");
  if (copy && copy.parentNode) copy.parentNode.insertBefore(row, copy);
}

/* 应用模板：先按配置顺序重排，再按开关隐藏，最后覆盖站点信息。
 * 只处理已存在的元素，缺块（老 HTML）也不会报错。 */
function applyTemplate(tpl) {
  if (!tpl) return;
  // 版式：classic（默认，宣纸多栏）/ zen（玄色禅意）/ palace（唐风宫式）。
  // URL 参数优先 —— 后台预览未保存的版式时带 ?layout=zen，不必先落库。
  // 三套共用同一 HTML 骨架，仅靠 body[data-layout] 切换 CSS，
  // 所以这里只打标记，不重建 DOM。未知值回退 classic（移除标记）。
  var LAYOUTS = { classic: 1, zen: 1, palace: 1 };
  function applyLayout(name) {
    if (name && LAYOUTS[name] && name !== "classic") {
      document.body.setAttribute("data-layout", name);
    } else {
      document.body.removeAttribute("data-layout");
    }
  }
  var qsLayout = new URLSearchParams(location.search).get("layout");
  applyLayout(qsLayout || (tpl && tpl.layout));
  var order = (tpl.surfaces && tpl.surfaces.site) || [];
  var anchor = document.querySelector(".to-top");
  if (anchor && anchor.parentNode && order.length) {
    order.forEach(function (k) {
      var el = document.querySelector(SECTION_EL[k] || "");
      if (el) anchor.parentNode.insertBefore(el, anchor);
    });
  }
  var sections = tpl.sections || {};
  Object.keys(SECTION_EL).forEach(function (k) {
    var el = document.querySelector(SECTION_EL[k]);
    if (!el) return;
    var v = sections[k];
    var on = (v === undefined || v === null) ? true : !(v === 0 || v === false || v === "0");
    el.style.display = on ? "" : "none";
  });
  // 导航死链：目标区块被隐藏时，把对应锚点也藏起来
  Array.prototype.slice.call(document.querySelectorAll('#nav a[href^="#"]')).forEach(function (a) {
    var t = document.querySelector(a.getAttribute("href"));
    if (t && t.style.display === "none") a.style.display = "none";
  });

  var site = tpl.site || {};
  if (site.title) {
    var b = document.querySelector(".brand-text strong");
    if (b) b.textContent = site.title;
  }
  if (site.sub) {
    var bs = document.querySelector(".brand-text > span:last-child");
    if (bs) bs.textContent = site.sub;
  }
  applyFooterLegal(site);
  document.title = (site.title || "南岭禅寺") + " · " + (site.tagline || "教宗天台 行归净土");
}

/* ── 静态部分（主视觉 / 山门 / 客堂 / 页脚） ── */
  function renderStatic() {
    var h = (D.site || {}).hero;
    if (h) {
      $("heroImg").src = h.img;
      // tag 为空时整个隐藏，否则会留一个空胶囊
      $("heroTag").textContent = h.tag || "";
      $("heroTag").hidden = !h.tag;
      $("heroTitle").textContent = h.title;
      $("heroSub").textContent = h.sub;
      $("heroCap").textContent = h.caption;
      $("heroActions").innerHTML = (h.actions || []).map(function (a) {
        return '<a class="btn ' + (a.primary ? "btn-primary" : "btn-ghost") + '" href="' + esc(a.href) + '">' + esc(a.text) + "</a>";
      }).join("");
      document.title = (D.site.name || "南岭禅寺") + " · 教宗天台 行归净土";
    }
    if (D.site && D.site.ticker) {
      var line = D.site.ticker.join("　　·　　");
      $("tickerText").textContent = line + "　　·　　" + line;
    }

    var tp = D.temple || {};
    if (tp.intro) $("aboutIntro").textContent = tp.intro;
    if (tp.facts) {
      $("aboutFacts").innerHTML = tp.facts.map(function (f) {
        return '<div class="fact"><span>' + esc(f[0]) + "</span><strong>" + esc(f[1]) + "</strong></div>";
      }).join("");
    }
    if (tp.founding) {
      $("aboutFounding").innerHTML = tp.founding.map(function (f) {
        return "<li><em>" + esc(f[0]) + "</em><span>" + esc(f[1]) + "</span></li>";
      }).join("");
    }
    if (tp.note) $("aboutNote").textContent = tp.note;

    var f = D.footer || {};
    $("footerGrid").innerHTML =
      '<div class="footer-brand"><strong>' + esc((D.site && D.site.name) || "南岭禅寺") + "</strong><p>" + esc(f.desc || "") + "</p></div>" +
      (f.cols || []).map(function (c) {
        return "<div><h4>" + esc(c.h) + "</h4><ul>" +
          c.items.map(function (i) { return '<li><a href="#top">' + esc(i) + "</a></li>"; }).join("") +
          "</ul></div>";
      }).join("");
    $("copyright").textContent = f.copyright || "";
    if (f.legal) {
      var legalRow = document.createElement("div");
      legalRow.className = "legal-row";
      legalRow.innerHTML = "<span>" + esc(f.legal) + "</span><span>" + esc(f.legalNote || "") + "</span>";
      document.querySelector(".copyright").before(legalRow);
    }

    var v = D.visit || {};
    $("visitTable").innerHTML = (v.rows || []).map(function (r) {
      return "<tr><th>" + esc(r[0]) + "</th><td>" + esc(r[1]) + "</td></tr>";
    }).join("");
    $("visitCard").innerHTML =
      "<h3>" + esc(v.contactTitle || "客堂咨询") + "</h3><p>" + esc(v.contactDesc || "") + "</p>" +
      '<div class="map-phone">' + esc(v.phone || "") + "<small>" + esc(v.phoneNote || "") + "</small></div>";
  }

  function renderFallback() {
    renderHalls(D.halls || []);
    renderPillars(D.pillars || []);
    renderCanons(D.canons || []);
    renderMerit(((D.merit || {}).items || []).map(function (m) { return { name: m.name, desc: m.desc }; }));
    var t = (D.news || {}).tabs || [];
    renderNews($("newsMain"), t[0].name, t[0].en, t[0].items.map(function (x) { return { title: x.title, publishedAt: x.date }; }));
    renderNews($("newsSecond"), t[2].name, t[2].en, t[2].items.map(function (x) { return { title: x.title, publishedAt: x.date }; }));
    renderUpcoming((D.upcoming || {}).items.map(function (x) { return { title: x.title, summary: x.desc, tag: x.tag, img: x.img }; }));
    // 要闻也先出兜底：否则这一块要等接口回来才插入，会把下面全部顶下 ~700px，
    // 表现为「加载时先跳一下」。有接口数据时再由 renderFeature 整体覆盖。
    renderFeature(D.feature || []);
  }

  /* ── 用接口数据覆盖（仅当该栏有已发布内容） ── */
  function applyData(res) {
    var t = res.temple;
    if (t && t.length) {
      var a = t[0];
      if (nn(a.summary) || nn(a.content)) {
        $("aboutIntro").textContent = nn(a.summary) ? a.summary : String(a.content).replace(/<[^>]+>/g, "");
      }
      var facts = [];
      if (nn(a.tradition)) facts.push(["宗风", lbl("tradition", a.tradition)]);
      if (nn(a.abbot)) facts.push(["住持", a.abbot]);
      if (nn(a.address)) facts.push(["所在", a.address]);
      if (nn(a.phone)) facts.push(["客堂", a.phone]);
      if (facts.length) {
        $("aboutFacts").innerHTML = facts.map(function (f) {
          return '<div class="fact"><span>' + esc(f[0]) + "</span><strong>" + esc(f[1]) + "</strong></div>";
        }).join("");
      }
      mark("#shanmen", "api:nl_temple");
      mark("#aboutIntro", "api:nl_temple");
      if (nn(a.foundedNote)) {
        $("aboutFounding").innerHTML = String(a.foundedNote).split(/[；;\n]/).filter(Boolean).map(function (s) {
          return "<li><span>" + esc(s.trim()) + "</span></li>";
        }).join("");
      }
    }

    if (res.temple && res.temple.length) applyVisit(res.temple[0]);

    if (res.article.length) {
      renderNews($("newsMain"), "最新", "LATEST", res.article, "nl_article");
      // 要闻只取后台标了「重点」的文章；一条都没标时整块隐藏
      renderFeature(res.article.filter(function (a) { return a && a.featured; }));
    }
    if (res.rebuild.length) renderNews($("newsSecond"), "寺务", "TEMPLE", res.rebuild, "nl_rebuild");
    if (res.event.length) {
      // 法会只在通栏出现（三栏的「法会 EVENTS」已合并到此，避免上下重复同一批内容）
      renderUpcoming(latest(res.event, 3).map(function (e) { e.href = link("nl_event", e); return e; }), true);
    }

    if (res.hall.length) {
      renderHalls(res.hall.slice(0, 6).map(function (h) {
        return { title: h.title, desc: nn(h.summary) || "", img: nn(h.cover) || "", href: link("nl_hall", h), badge: nn(h.categoryName) || (nn(h.openTime) ? h.openTime : "") };
      }));
    }

    var byKind = {};
    if (res.teaching.length) byKind.nl_teaching = res.teaching[0];
    if (res.practice.length) byKind.nl_practice = res.practice[0];
    if (res.patriarch.length) byKind.nl_patriarch = res.patriarch[0];
    var order = ["nl_teaching", "nl_practice", "nl_patriarch"];
    if (Object.keys(byKind).length) {
      renderPillars(order.map(function (k, i) {
        var fb = (D.pillars || [])[i] || {};
        var it = byKind[k];
        if (!it) return { kind: k, title: fb.title, desc: fb.desc, img: fb.img, go: fb.go, href: fb.href, badge: fb.badge };
        return { kind: k, title: it.title, desc: nn(it.summary) || "", img: nn(it.cover) || fb.img, go: "查看全文", href: link(k, it), categoryName: nn(it.categoryName) || "" };
      }));
    }

    if (res.canon.length) {
      renderCanons(res.canon.slice(0, 3).map(function (c) {
        return { title: c.title, say: nn(c.excerpt) || "", desc: nn(c.summary) || "", href: link("nl_canon", c), categoryName: nn(c.categoryName) || "" };
      }));
    }
    if (res.merit.length) {
      renderMerit(res.merit.slice(0, 5).map(function (m) { return { name: m.title, desc: nn(m.summary) || "", href: link("nl_merit", m), categoryName: nn(m.categoryName) || "" }; }));
    }

    // 数据来源标记：核查脚本据此判断每个区块是否真的来自后台
    if (res.article.length || res.event.length || res.rebuild.length) mark("#fahui", "api");
    if (res.hall.length) mark("#chashan", "api:nl_hall");
    if (res.teaching.length || res.practice.length || res.patriarch.length) mark("#jiaoguan", "api");
    if (res.canon.length) mark("#canon", "api:nl_canon");
    if (res.merit.length) mark("#futian", "api:nl_merit");
  }

  /* ── 要闻：把「重点文章」放大成整幅大卡，放在首屏之下 ──
   * 取数：nl_article 里 featured=true 的已发布文章，按发布日倒序，最多 2 篇。
   * 没有 featured 文章时整块隐藏 —— 不留空架子。
   * 卡片整块可点进详情页；无封面时退化为纯文字卡，不破版。 */
  function renderFeature(items) {
    var grid = $("featureGrid");
    if (!grid) return;
    var sec = document.getElementById("yaowen");
    // 兼容两种数据形状：接口（cover / publishedAt / _articleId）
    // 与 data.js 兜底（img / date / href）。
    var norm = function (it) {
      return {
        title: nn(it.title) || "",
        summary: nn(it.summary) || "",
        img: nn(it.cover) || nn(it.img) || "",
        date: nn(it.publishedAt) || nn(it.date) || "",
        href: nn(it.href) || link("nl_article", it),
      };
    };
    var list = (items || []).map(norm).filter(function (it) { return it.title; })
      .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })
      .slice(0, 2);
    // 默认隐藏（见 site.css .feature{display:none}），有重点文章才显形
    if (sec) sec.classList.toggle("has-feature", list.length > 0);
    if (!list.length) return;
    grid.innerHTML = list.map(function (it) {
      return '<a class="feature-card reveal" href="' + esc(it.href) + '">' +
        (it.img ? '<div class="feature-img"><img src="' + esc(it.img) + '" alt="' + esc(it.title) + '" /></div>' : "") +
        '<div class="feature-body">' +
          '<span class="feature-date">' + esc(String(it.date).slice(0, 10)) + "</span>" +
          '<h3>' + esc(it.title) + "</h3>" +
          (it.summary ? "<p>" + esc(it.summary) + "</p>" : "") +
          '<span class="feature-go">阅读全文</span>' +
        "</div></a>";
    }).join("");
    // 兜底阶段不打 api 标记，避免核查脚本把静态数据误判成接口数据
    if ((items || []).some(function (it) { return nn(it._articleId); })) mark("#yaowen", "api:nl_article");
  }

  /* 区块数据来源标记（供核查脚本读取） */
  function mark(sel, src) {
    var n = document.querySelector(sel);
    if (n) n.setAttribute("data-src", src);
  }

  /* 首页展示位：hero = 主视觉，其余 = 快讯 */
  function applyHomeSlot(items) {
    if (!items || !items.length) return;
    var hero = null, lines = [];
    // 约定：homeSlot="hero" 优先；读接口未必暴露该列，故「排序第一」兜底为主视觉
    items.forEach(function (it, i) {
      if (!hero && (it.homeSlot === "hero" || i === 0)) hero = it;
      else if (it.title) lines.push(it.title);
    });
    if (hero) {
      if (nn(hero.cover)) $("heroImg").src = hero.cover;
      if (nn(hero.title)) $("heroTitle").textContent = hero.title;
      if (nn(hero.summary)) $("heroSub").textContent = hero.summary;
      if (nn(hero.content)) {
        var parts = String(hero.content).split("|");
        // 首段为空则隐藏整个标签（后台清掉「重建规划效果图」那行后不留空壳）
        $("heroTag").textContent = (parts[0] || "").trim();
        $("heroTag").hidden = !(parts[0] || "").trim();
        if (parts[1]) $("heroCap").textContent = parts[1].trim();
      }
      document.title = (hero.title || "南岭禅寺") + " · 教宗天台 行归净土";
      mark(".hero", "api:home_slot");
    }
    if (lines.length) {
      var line = lines.join("　　·　　");
      $("tickerText").textContent = line + "　　·　　" + line;
      mark(".ticker", "api:home_slot");
    }
  }

  /* 客堂信息表：以寺院概况的字段为准 */
  function applyVisit(t) {
    var rows = [];
    if (nn(t.title)) rows.push(["寺名", t.title]);
    if (nn(t.address)) rows.push(["所在", t.address]);
    if (nn(t.tradition)) rows.push(["宗风", lbl("tradition", t.tradition)]);
    if (nn(t.abbot)) rows.push(["住持", t.abbot]);
    if (nn(t.phone)) rows.push(["客堂", t.phone]);
    if (nn(t.openTime)) rows.push(["开放", t.openTime]);
    if (!rows.length) return;
    $("visitTable").innerHTML = rows.map(function (r) {
      return "<tr><th>" + esc(r[0]) + "</th><td>" + esc(r[1]) + "</td></tr>";
    }).join("");
    mark("#ketang", "api:nl_temple");
  }

  function bindInteractions() {
    var nav = $("nav"), burger = $("burger");
    burger.addEventListener("click", function () { nav.classList.toggle("open"); });
    nav.addEventListener("click", function (e) {
      if (e.target.tagName === "A") nav.classList.remove("open");
    });
    var links = Array.prototype.slice.call(nav.querySelectorAll('a[href^="#"]'));
    var secs = links.map(function (a) { return document.querySelector(a.getAttribute("href")); });
    var toTop = $("toTop");
    function onScroll() {
      var y = window.scrollY + 120, idx = -1;
      secs.forEach(function (s, i) { if (s && s.offsetTop <= y) idx = i; });
      links.forEach(function (a, i) { a.classList.toggle("active", i === idx && !a.classList.contains("nav-cta")); });
      toTop.classList.toggle("show", window.scrollY > 600);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    toTop.addEventListener("click", function () { window.scrollTo({ top: 0, behavior: "smooth" }); });

    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (ents) {
        ents.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
        });
      }, { threshold: 0.12 });
      document.querySelectorAll(".reveal").forEach(function (n) { io.observe(n); });
    } else {
      document.querySelectorAll(".reveal").forEach(function (n) { n.classList.add("in"); });
    }
  }

  renderStatic();
  renderFallback();
  bindInteractions();

  // 模板配置先到先用：区块顺序/开关、站点名、页脚资质都以后台为准。
  getTemplate().then(applyTemplate);

  // 等标签表（/schema，含字典中文）就绪再取内容渲染 —— 否则首帧会把
  // eventType/tradition 等显示成原始 code，等接口回来才纠正，出现闪变。
  // labels.js 与本站并行加载，通常已 resolve，几乎无额外等待。
  var labelsReady = (window.NLLabels && window.NLLabels.ready) || Promise.resolve();

  labelsReady.then(function () {
    return Promise.all([
      get("nl_temple", 1), get("nl_hall", 6), get("nl_teaching", 1), get("nl_practice", 1),
      get("nl_patriarch", 1), get("nl_canon", 3), get("nl_merit", 5), get("nl_event", 12),
      get("nl_article", 12), get("nl_rebuild", 12), get("nl_faq", 8), get("nl_route", 3),
      get("home_slot", 10)
    ]);
  }).then(function (r) {
    applyData({
      temple: r[0], hall: r[1], teaching: r[2], practice: r[3], patriarch: r[4],
      canon: r[5], merit: r[6], event: r[7], article: r[8], rebuild: r[9]
    });
    renderFaq(r[10]);
    renderRoutes(r[11]);
    applyHomeSlot(r[12]);
    document.querySelectorAll(".reveal").forEach(function (n) { n.classList.add("in"); });
  });
})();
