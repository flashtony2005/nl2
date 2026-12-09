/* 南岭禅寺 · 内容详情页：从后台接口取单篇，渲染正文 */
(function () {
  var API = window.NL_API || "/zb/api/v2";
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  };
  var nn = function (v) { return v == null || v === "null" || v === "" ? null : v; };

  /* 版式：优先 URL 参数（后台预览未保存的版式时用），其次站点的 site_template.layout。
   * 三套版式共用同一 HTML 骨架，仅靠 body[data-layout] 切 CSS，所以这里只打标记。 */
  var LAYOUTS = { classic: 1, zen: 1, palace: 1 };
  function applyLayout(name) {
    if (name && LAYOUTS[name] && name !== "classic") {
      document.body.setAttribute("data-layout", name);
    } else {
      document.body.removeAttribute("data-layout");
    }
  }
  var qsLayout = new URLSearchParams(location.search).get("layout");
  if (qsLayout) applyLayout(qsLayout);

  /* 栏目标签与枚举中文统一取自 /schema（labels.js 会把字典表的中文构建成表）。
   * 这里不再硬编码 —— 后台改栏目名 / 改字典，详情页立即跟着变。
   * 保留一层极简兜底：labels.js 未就绪时显示原始值，不显示空白。 */
  function lbl(field, v) {
    if (window.NLLabels) return window.NLLabels.lbl(field, v);
    return v == null ? "" : String(v);
  }
  function kindLabel(k) {
    if (window.NLLabels) return window.NLLabels.kind(k);
    return k || "";
  }

  var qs = new URLSearchParams(location.search);
  var id = qs.get("id") || "";
  var kind = qs.get("kind") || (id.indexOf("_") > 0 ? id.split("_").slice(0, 2).join("_") : "");
  if (id && !kind.match(/^nl_|^home_/)) {
    // 兜底：从 id 前缀推断（nl_hall_xxx / home_slot_xxx）
    var m = id.match(/^(nl_[a-z]+|home_slot|asset)_/);
    if (m) kind = m[1];
  }

  function fail(msg) {
    $("articleEmpty").hidden = false;
    $("emptyDesc").textContent = msg || "该内容可能已下线，或链接不完整。";
  }

  if (!id || !kind) { fail("链接不完整：缺少内容编号。"); return; }

  // 详情页不传 layout 时，跟官网首页保持一致：读一次站点模板的版式，
  // 避免首页是玄色、点进详情又跳回宣纸。
  if (!qsLayout) {
    fetch(API + "/site_template", { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { applyLayout(j && j.data && j.data.layout); })
      .catch(function () {});
  }

  fetch(API + "/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id))
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (j) {
      var a = j && j.data;
      if (!a) throw new Error("empty");
      // 等标签表就绪再渲染：确保栏目名/枚举中文取自 /schema 而非硬编码。
      // labels.js 已在 <head> 后同步引入，这里通常已 resolve，几乎无等待。
      var labelsReady = (window.NLLabels && window.NLLabels.ready) || Promise.resolve();
      return labelsReady.then(function () { return a; });
    })
    .then(function (a) {
      // 标题与栏目
      $("articleTitle").textContent = a.title || "未命名";
      document.title = (a.title || "南岭禅寺") + " · 南岭禅寺";
      $("crumbKind").textContent = kindLabel(kind);

      // 封面
      var cover = nn(a.cover);
      if (cover) {
        var img = document.createElement("img");
        img.src = cover; img.alt = a.title || "";
        $("articleCover").appendChild(img);
      } else {
        $("articleCover").hidden = true;
      }

      // 元信息：栏目 · 日期 · 来源 · 证据等级 · 场次
      var meta = [];
      if (nn(a.categoryName)) meta.push("分类 · " + a.categoryName);
      if (nn(a.eventType)) meta.push(lbl("eventType", a.eventType));
      if (nn(a.startAt)) meta.push("时间 " + a.startAt + (nn(a.endAt) && a.endAt !== a.startAt ? " 至 " + a.endAt : ""));
      if (nn(a.publishedAt)) meta.push(a.publishedAt);
      if (nn(a.address)) meta.push(a.address);
      if (nn(a.tradition)) meta.push(lbl("tradition", a.tradition));
      if (nn(a.lineage)) meta.push(lbl("lineage", a.lineage));
      if (nn(a.school)) meta.push(lbl("school", a.school));
      if (nn(a.method)) meta.push(lbl("method", a.method));
      if (nn(a.meritType)) meta.push(lbl("meritType", a.meritType));
      if (nn(a.deity)) meta.push("供奉 " + a.deity);
      if (nn(a.location)) meta.push(a.location);
      if (nn(a.openTime)) meta.push("开放 " + a.openTime);
      if (nn(a.host)) meta.push("主法 " + a.host);
      if (nn(a.faqGroup)) meta.push(lbl("faqGroup", a.faqGroup));
      if (nn(a.topicType)) meta.push(lbl("topicType", a.topicType));
      if (nn(a.durationMin)) meta.push("约 " + a.durationMin + " 分钟");
      if (nn(a.difficulty)) meta.push(lbl("difficulty", a.difficulty));
      if (nn(a.phase)) meta.push(a.phase + (nn(a.progress) ? " · 进度 " + a.progress + "%" : ""));
      if (nn(a.volumes)) meta.push(a.volumes);
      if (nn(a.era)) meta.push(a.era);
      if (nn(a.source)) meta.push("来源：" + a.source);
      $("articleMeta").innerHTML = meta.map(function (x) {
        return '<span class="chip">' + esc(x) + "</span>";
      }).join("");

      // 正文：先取 content，没有则用 summary；剥离脚本类标签
      var body = nn(a.content) || nn(a.summary) || "";
      body = String(body).replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/ on[a-z]+="[^"]*"/gi, "");
      if (!body) body = "<p class='muted'>该条目暂无正文。</p>";

      // 正文先渲染（报名卡片异步补入，避免正文等待接口）
      $("articleBody").innerHTML = body;

      // 在线报名：拉取该文章关联/内嵌的报名事项，替换 [[signup:id]] 占位符，
      // 并在正文末尾补齐按 articleId 关联但没写占位符的报名卡片。
      if (window.NLSignup) {
        $("articleBody").dataset.sgKind = kind;
        $("articleBody").dataset.sgId = id;
        window.NLSignup.loadForArticle(kind, id).then(function (acts) {
          if (!acts.length) return;
          var host = $("articleBody");
          host.innerHTML = window.NLSignup.injectIntoArticle(body, acts);
          // 在正文容器上做一次事件委托，覆盖其中所有内嵌卡片（含报名后再渲染的）
          window.NLSignup.bind(host, acts);
        });
      }

      // 附注：来源链接 + 证据等级 + 合规提示
      var notes = [];
      if (nn(a.sourceUrl)) {
        notes.push('<a href="' + esc(a.sourceUrl) + '" target="_blank" rel="noopener noreferrer">原文出处 ↗</a>');
      }
      if (nn(a.evidenceLevel)) notes.push(esc(lbl("evidenceLevel", a.evidenceLevel)));
      if (kind === "nl_merit") notes.push(esc("本页仅作福田项目说明，不提供在线收款；登记请经客堂办理。"));
      if (kind === "nl_vow") notes.push(esc("祈福登记信息仅寺院内部使用，不公开展示。"));
      $("articleNote").innerHTML = notes.join('　｜　');

      $("article").hidden = false;
      window.scrollTo(0, 0);
    })
    .catch(function (e) { fail(e.message === "HTTP 404" ? "内容不存在或已下线。" : "加载失败，请稍后重试。"); });

  /* 移动端导航 */
  var nav = $("nav"), burger = $("burger");
  burger.addEventListener("click", function () { nav.classList.toggle("open"); });
})();
