/* ============================================================
   app.js —— H5 编排层：hash 路由 / 四 tab / 内页挂载 / 启动流程
   首页版式由 home.js 产出并常驻复用（切页不重建、轮播不重复起定时器）。
   所有数据来自真实 /zb/api/v2，与官网 /site、后台管理台同源。
   ============================================================ */
(function () {
  "use strict";
  var C = window.H5C, Home = window.H5Home, Pages = window.H5Pages, A = C.API;

  var view = document.getElementById("view");
  var topbar = document.getElementById("topbar");
  var topbarTitle = document.getElementById("topbarTitle");
  var backBtn = document.getElementById("backBtn");
  var tabbar = document.getElementById("tabbar");

  var tpl = C.defaults();     // 后台模板（启动时一次取回）
  var data = null;            // 首页数据缓存
  var homeNode = null;        // 首页 DOM 常驻
  var homePending = null;     // 首页加载中的 Promise（避免重复请求）
  var lastList = "";          // 进入详情前所在的列表页，详情「‹」回退到它

  function setTitle(t) { topbarTitle.textContent = t || ""; }

  function setChrome(name, title) {
    var isHome = name === "home";
    topbar.hidden = isHome;
    document.body.classList.toggle("is-home", isHome);
    if (!isHome) setTitle(title || "");
    tabbar.querySelectorAll(".tab").forEach(function (t) {
      var key = t.getAttribute("data-route").replace("#/", "");
      t.classList.toggle("active", key === name);
    });
    window.scrollTo(0, 0);
  }

  // ---------------- 首页 ----------------
  function loadHome() {
    if (homePending) return homePending;
    homePending = Promise.all([
      A.homeSlots().catch(function () { return []; }),
      A.list("nl_temple", { limit: 1 }).catch(function () { return []; }),
      A.list("nl_article", { limit: 20 }).catch(function () { return []; }),
      A.list("nl_rebuild", { limit: 12 }).catch(function () { return []; }),
      A.list("nl_event", { limit: 12 }).catch(function () { return []; }),
      A.list("nl_hall", { limit: 12 }).catch(function () { return []; }),
      A.list("nl_teaching", { limit: 3 }).catch(function () { return []; }),
      A.list("nl_practice", { limit: 3 }).catch(function () { return []; }),
      A.list("nl_patriarch", { limit: 3 }).catch(function () { return []; }),
      A.list("nl_canon", { limit: 6 }).catch(function () { return []; }),
      A.list("nl_merit", { limit: 8 }).catch(function () { return []; }),
      A.list("nl_faq", { limit: 12 }).catch(function () { return []; }),
      A.list("nl_route", { limit: 6 }).catch(function () { return []; })
    ]).then(function (r) {
      return {
        slots: r[0], temple: r[1], article: r[2], rebuild: r[3], event: r[4], hall: r[5],
        teaching: r[6], practice: r[7], patriarch: r[8], canon: r[9], merit: r[10],
        faq: r[11], route: r[12]
      };
    });
    return homePending;
  }

  /* 区块入场：首屏与快讯条不参与；2.5s 后兜底全部显形，绝不因动效卡住内容 */
  function initReveal(root) {
    if (!root || !("IntersectionObserver" in window)) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    root.classList.add("js-reveal");
    var io = new IntersectionObserver(function (ents) {
      ents.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.05 });
    root.querySelectorAll(".sec").forEach(function (n) { io.observe(n); });
    setTimeout(function () {
      root.querySelectorAll(".sec").forEach(function (n) { n.classList.add("in"); });
    }, 2500);
  }

  function drawHome() {
    if (!homeNode) {
      homeNode = Home.render(data, tpl);
      Home.init(homeNode);
      initReveal(homeNode);
    }
    Home.applyState(homeNode, tpl);
    view.replaceChildren(homeNode);
  }

  function renderHome() {
    setChrome("home");
    if (data) { drawHome(); return; }
    view.innerHTML = C.skeleton("加载首页…");
    Promise.all([loadHome(), C.labelsReady]).then(function (res) {
      data = res[0];
      if (isRoute("home")) drawHome();
    }).catch(function (err) {
      homePending = null;
      view.innerHTML = "";
      view.appendChild(C.errorBox(err, function () { data = null; renderHome(); }));
    });
  }

  // ---------------- 路由 ----------------
  function normalizeHash(h) {
    // 兼容 #news / #hall 这类无斜杠深链
    if (/^#[a-z]/i.test(h) && h.indexOf("/") < 0) return "#/" + h.slice(1);
    return h;
  }
  function parse() {
    var h = normalizeHash(location.hash || "#/home");
    var raw = h.replace(/^#\//, "");
    var qi = raw.indexOf("?");
    var path = qi >= 0 ? raw.slice(0, qi) : raw;
    var q = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : "");
    var parts = path.split("/").filter(Boolean);
    return { name: parts[0] || "home", parts: parts, q: q, hash: h };
  }
  function isRoute(name) { return parse().name === name; }

  function routeFn() {
    var r = parse();
    if (r.hash !== location.hash) history.replaceState(null, "", location.pathname + location.search + r.hash);
    switch (r.name) {
      case "news":
        lastList = r.hash;
        setChrome("news", "法讯通启");
        view.replaceChildren(Pages.news(r.q));
        break;
      case "hall":
        lastList = r.hash;
        setChrome("hall", "殿堂与胜迹");
        view.replaceChildren(Pages.hall());
        break;
      case "me":
        setChrome("me", "来寺与客堂");
        view.replaceChildren(Pages.me(tpl));
        break;
      case "list":
        lastList = r.hash;
        var kind = r.parts[1] || "nl_article";
        setChrome("list", C.kindLabel(kind));
        view.replaceChildren(Pages.list(kind, r.q));
        break;
      case "detail":
        var dk = r.parts[1] || "nl_article", did = r.parts[2] || "";
        setChrome("detail", C.kindLabel(dk));
        view.replaceChildren(Pages.detail(dk, did));
        break;
      default:
        renderHome();
    }
  }

  // ---------------- 事件 ----------------
  backBtn.addEventListener("click", function () {
    // 详情页的「‹」固定回到该栏目列表，不跟浏览器历史走：
    // 深链直接打开详情时 history.back() 会退回任意上一页甚至离开站点。
    var r = parse();
    var parent = { detail: "#/home", list: "#/home", news: "#/home", hall: "#/home", me: "#/home", home: "#/home" }[r.name] || "#/home";
    if (r.name === "detail" && r.parts[1]) parent = lastList || C.listHref(r.parts[1]);
    if (location.hash === parent) { routeFn(); return; }
    location.hash = parent;
  });

  tabbar.querySelectorAll(".tab").forEach(function (t) {
    t.addEventListener("click", function (e) {
      e.preventDefault();
      var r = t.getAttribute("data-route");
      if (location.hash === r) { routeFn(); return; }
      location.hash = r;
    });
  });

  window.addEventListener("hashchange", routeFn);

  // ---------------- 启动 ----------------
  if (!location.hash) history.replaceState(null, "", location.pathname + location.search + "#/home");
  routeFn();

  // 模板与标签表并行取回：区块开关/顺序、站点信息、栏目名与字典中文都以后台为准。
  // 拿不到就保持内置默认，任何一级失败都不该白屏。
  Promise.all([C.loadTemplate(), C.labelsReady]).then(function (res) {
    tpl = res[0];
    C.applySkin(tpl);
    document.title = (tpl.site.title || "南岭禅寺") + " · " + (tpl.site.tagline || "教宗天台 行归净土");
    if (homeNode) Home.applyState(homeNode, tpl);
    if (isRoute("me")) routeFn();   // 客堂页要用到站点资质信息，重挂一次
  }).catch(function () { /* 保持内置默认 */ });

  window.H5App = { setTitle: setTitle, reload: function () { location.reload(); } };
})();
