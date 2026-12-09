/* 南岭禅寺 · 栏目内容列表页
 *
 * 入口：list.html?kind=nl_article[&category=01]
 *   - kind      栏目（nl_article / nl_event / nl_rebuild …）
 *   - category  可选，分类 code，用于在列表内筛选
 *
 * 为什么需要这个页：首页「法讯通启」三栏每栏只放最新 4 条，
 * 之前没有承载「更多」的落地页 —— 点「更多」只能回客堂，等于没有出口。
 *
 * 排序：接口按 sort_order ASC, updated_at DESC 返回，那是后台维护顺序，
 * 不是发布时间。这里统一按发布日倒序重排，保证「最新」是真的最新。
 *
 * 分页：接口单次最多回 500 条；本页按 PAGE 步进加载，
 * 全部取回后在本地排序，再分批渲染，避免「加载更多」时顺序跳变。
 */
(function () {
  "use strict";
  var API = window.NL_API || "/zb/api/v2";
  var PAGE = 12;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  };
  var nn = function (v) { return v == null || v === "null" || v === "" ? null : v; };

  function lbl(field, v) {
    if (window.NLLabels) return window.NLLabels.lbl(field, v);
    return v == null ? "" : String(v);
  }
  function kindLabel(k) {
    if (window.NLLabels) return window.NLLabels.kind(k);
    return k || "";
  }

  var qs = new URLSearchParams(location.search);
  var kind = qs.get("kind") || "nl_article";
  var category = qs.get("category") || "";

  function detailLink(it) {
    var id = nn(it._articleId) || "";
    return id ? "article.html?kind=" + encodeURIComponent(kind) + "&id=" + encodeURIComponent(id) : "#";
  }

  /* 发布日：优先业务日期（publishedAt / startAt），否则退回创建时间 */
  function dateOf(it) {
    var d = nn(it.startAt) || nn(it.publishedAt) || String(it.created_at || "").slice(0, 10);
    return d ? String(d).slice(0, 10) : "";
  }
  function tsOf(it) {
    var d = dateOf(it);
    var t = d ? Date.parse(d) : NaN;
    return isNaN(t) ? 0 : t;
  }

  function fail(msg) {
    $("listEmpty").hidden = false;
    $("listEmpty").querySelector("p").textContent = msg;
    $("listRows").innerHTML = "";
  }

  /* 分类筛选项：只在库里确实有分类时才显示，避免出现点了没反应的按钮 */
  function renderFilters(all) {
    var box = $("listFilters");
    var seen = {}, cats = [];
    all.forEach(function (it) {
      var code = nn(it.categoryCode) || nn(it.category);
      var name = nn(it.categoryName);
      if (!code || !name || seen[code]) return;
      seen[code] = 1;
      cats.push({ code: code, name: name });
    });
    if (cats.length < 2) { box.hidden = true; return; }

    var html = '<a class="list-filter' + (category ? "" : " is-on") + '" href="list.html?kind=' +
      encodeURIComponent(kind) + '">全部</a>';
    cats.forEach(function (c) {
      var on = c.code === category ? " is-on" : "";
      html += '<a class="list-filter' + on + '" href="list.html?kind=' + encodeURIComponent(kind) +
        "&category=" + encodeURIComponent(c.code) + '">' + esc(c.name) + "</a>";
    });
    box.innerHTML = html;
    box.hidden = false;
  }

  var all = [];
  var shown = PAGE;

  function renderRows() {
    var rows = all.slice(0, shown);
    $("listRows").innerHTML = rows.map(function (it) {
      var cover = nn(it.cover);
      var d = dateOf(it);
      var meta = [];
      if (nn(it.categoryName)) meta.push(esc(it.categoryName));
      if (nn(it.eventType)) meta.push(esc(lbl("eventType", it.eventType)));
      if (nn(it.address)) meta.push(esc(it.address));
      var sum = nn(it.summary) || "";
      return '<li class="list-row">' +
        (cover ? '<a class="list-row-thumb" href="' + esc(detailLink(it)) + '">' +
          '<img src="' + esc(cover) + '" alt="' + esc(it.title) + '" loading="lazy" /></a>' : "") +
        '<div class="list-row-main">' +
        "<h3><a href=\"" + esc(detailLink(it)) + "\">" + esc(it.title || "未命名") + "</a></h3>" +
        (sum ? "<p>" + esc(sum) + "</p>" : "") +
        (meta.length ? '<div class="list-row-meta">' + meta.map(function (m) {
          return '<span class="chip">' + m + "</span>";
        }).join("") + "</div>" : "") +
        "</div>" +
        (d ? '<time class="list-row-date">' + esc(d) + "</time>" : "") +
        "</li>";
    }).join("");

    $("listCount").textContent = all.length ? "共 " + all.length + " 条" : "";
    $("listMoreWrap").hidden = shown >= all.length;
    $("listEmpty").hidden = all.length > 0;
  }

  if (!kind.match(/^nl_|^home_/)) {
    fail("链接不完整：缺少栏目参数。");
    return;
  }

  // 与详情页一致：不传 layout 时跟随站点模板版式，避免首页玄色、列表页跳回宣纸
  fetch(API + "/site_template", { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      var l = j && j.data && j.data.layout;
      if (l && l !== "classic") document.body.setAttribute("data-layout", l);
    })
    .catch(function () {});

  var url = API + "/" + encodeURIComponent(kind) + "?limit=500" +
    (category ? "&category=" + encodeURIComponent(category) : "");

  fetch(url, { credentials: "omit" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (j) { return (j && j.data) || []; })
    .then(function (list) {
      var labelsReady = (window.NLLabels && window.NLLabels.ready) || Promise.resolve();
      return labelsReady.then(function () { return list; });
    })
    .then(function (list) {
      all = list.filter(function (it) { return it && nn(it.title); });
      // 接口按后台维护序返回，这里按发布日倒序重排
      all.sort(function (a, b) { return tsOf(b) - tsOf(a); });

      var name = kindLabel(kind);
      $("crumbKind").textContent = name;
      $("listTitle").textContent = name;
      document.title = name + " · 南岭禅寺";

      renderFilters(list);
      renderRows();
      window.scrollTo(0, 0);
    })
    .catch(function (e) {
      fail(e.message === "HTTP 404" ? "该栏目不存在。" : "加载失败，请稍后重试。");
    });

  $("listMore").addEventListener("click", function () {
    shown += PAGE;
    renderRows();
  });

  /* 移动端导航 */
  var nav = $("nav"), burger = $("burger");
  burger.addEventListener("click", function () { nav.classList.toggle("open"); });
})();
