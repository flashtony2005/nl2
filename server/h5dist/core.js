/* ============================================================
   core.js —— H5 基础层：配置 / 真实接口 / 标签表 / 站点模板 / 工具函数
   零 DOM 渲染、零事件绑定，只暴露 window.H5C。
   数据全部来自 /zb/api/v2（与官网 /site、后台管理台同源）：
     - 内容：/zb/api/v2/{kind}?limit=&category=&kw=
     - 详情：/zb/api/v2/{kind}/{id}
     - 分类：/zb/api/v2/categories/{scope}
     - 标签：/zb/api/v2/schema（栏目名 + 字典枚举中文）
     - 模板：/zb/api/v2/site_template（区块开关 / 顺序 / 站点信息 / 资质）
   ============================================================ */
(function () {
  "use strict";
  var params = new URLSearchParams(location.search);
  var BASE = window.__BASE__ || "/";              // 运行时算出的绝对基址（含尾斜杠）
  var origin = (params.get("api") || "").replace(/\/+$/, "") || location.origin;
  var V2 = origin + "/zb/api/v2";

  /* 首页区块：键与官网 webdist/index.html 的 section id、后端 SECTION_CATALOG 一一对应。
   * 这样后台「官网模板」里的区块开关与顺序，H5 天然跟着变，不必再维护第二份清单。 */
  var SECTIONS = [
    "hero", "ticker", "yaowen", "shanmen", "fahui", "chashan",
    "jiaoguan", "canon", "futian", "ketang", "footer"
  ];

  var SITE_DEFAULTS = {
    title: "南岭禅寺",
    tagline: "教宗天台 · 行归净土",
    sub: "耒阳 · 鹿岐峰",
    license: "",
    icp: "",
    legalNote: "本站仅作寺院信息展示，不开展线上宗教活动，不设线上功德箱与网络募捐；法会、祈福、福田登记一律经客堂办理。"
  };

  function defaults() {
    var s = {};
    SECTIONS.forEach(function (k) { s[k] = 1; });
    return { layout: "classic", sections: s, order: SECTIONS.slice(), site: Object.assign({}, SITE_DEFAULTS) };
  }

  /* 归一化后台模板：只认目录里的键，脏键一律丢弃；缺什么补什么，绝不返回半份配置。 */
  function sanitize(raw) {
    var d = defaults();
    if (!raw || typeof raw !== "object") return d;
    var sections = {};
    SECTIONS.forEach(function (k) {
      var v = raw.sections ? raw.sections[k] : undefined;
      sections[k] = (v === undefined || v === null) ? 1 : (v === 0 || v === false || v === "0" ? 0 : 1);
    });
    var given = (raw.surfaces && raw.surfaces.site) || [];
    var order = [];
    (Array.isArray(given) ? given : []).forEach(function (k) {
      if (SECTIONS.indexOf(k) >= 0 && order.indexOf(k) < 0) order.push(k);
    });
    SECTIONS.forEach(function (k) { if (order.indexOf(k) < 0) order.push(k); });
    var site = {};
    Object.keys(SITE_DEFAULTS).forEach(function (k) {
      var v = raw.site ? raw.site[k] : undefined;
      site[k] = (v == null || String(v).trim() === "") ? SITE_DEFAULTS[k] : String(v).trim();
    });
    var layout = ["classic", "zen", "palace"].indexOf(raw.layout) >= 0 ? raw.layout : "classic";
    return { layout: layout, sections: sections, order: order, site: site };
  }

  /* 模板真源是后端；接口不可用时回退静态 template.json，再不行用内置默认。
   * 三级兜底，任何一级都不能让页面白屏。 */
  function loadTemplate() {
    var override = params.get("tpl");
    var urls = override ? [override] : [V2 + "/site_template", BASE + "template.json"];
    return urls.reduce(function (chain, url) {
      return chain.then(function (found) {
        if (found) return found;
        return fetchJson(url, { cache: "no-store" }).then(function (j) {
          var raw = j && j.data ? j.data : j;
          if (!raw || typeof raw !== "object" || !Object.keys(raw).length) return null;
          return sanitize(raw);
        }).catch(function () { return null; });
      });
    }, Promise.resolve(null)).then(function (s) { return s || defaults(); });
  }

  /* 版式 → 皮肤：官网三套版式共用骨架只切 CSS，H5 同理只切变量。
   * classic 宣纸；zen / palace 走墨色（玄色禅意 / 朱墙重彩在窄屏上统一收敛成墨底）。 */
  function applySkin(tpl) {
    var layout = (tpl && tpl.layout) || "classic";
    var qsLayout = params.get("layout");
    if (qsLayout) layout = qsLayout;
    document.body.setAttribute("data-skin", layout === "classic" ? "paper" : "ink");
  }

  // ---------------- 接口层 ----------------
  function fetchJson(url, opts) {
    return fetch(url, opts || {}).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function get(path) {
    return fetchJson(V2 + path, { headers: { Accept: "application/json" } }).then(function (j) {
      if (j && j.ok === false) throw new Error(j.error || "接口错误");
      return j.data;
    });
  }
  function qs(p) {
    var a = [];
    Object.keys(p || {}).forEach(function (k) {
      var v = p[k];
      if (v == null || v === "") return;
      a.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
    });
    return a.join("&");
  }
  function list(kind, p) { return get("/" + encodeURIComponent(kind) + "?" + qs(p || {})); }
  function one(kind, id) { return get("/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id)); }
  function categories(scope) { return get("/categories/" + encodeURIComponent(scope)); }
  function homeSlots() { return list("home_slot", { limit: 50 }); }
  function schema() { return get("/schema"); }
  function siteTemplate() { return get("/site_template"); }

  var API = {
    get: get, raw: fetchJson, v2: V2, qs: qs,
    list: list, one: one, categories: categories,
    homeSlots: homeSlots, schema: schema, siteTemplate: siteTemplate
  };

  // ---------------- 标签表：栏目名 / 枚举中文的唯一运行时来源 ----------------
  // 后台改栏目名或字典 → H5 立即跟着变，不再各存一份硬编码。失败时回退原始值。
  var kindLabels = {}, options = {}, loaded = false;
  var labelsReady = (location.protocol === "file:" ? Promise.resolve() : schema())
    .then(function (s) {
      ((s && s.kinds) || []).forEach(function (k) {
        if (!k || !k.kind) return;
        kindLabels[k.kind] = k.label || k.kind;
        (k.fields || []).forEach(function (f) {
          if (!f || !f.key || !f.options || !f.options.length) return;
          var m = options[f.key] || (options[f.key] = {});
          f.options.forEach(function (o) {
            if (o && o.value != null) m[String(o.value)] = o.label;
          });
        });
      });
      loaded = true;
    })
    .catch(function () { /* 保持空表，lbl 回退原始值 */ });

  function kindLabel(k) { return kindLabels[k] || k || ""; }
  function lbl(field, v) {
    if (v == null || v === "null" || v === "") return "";
    var m = options[field];
    return (m && m[String(v)]) || String(v);
  }

  // ---------------- 纯函数工具 ----------------
  /* 接口里空值可能被序列化成字符串 "null"，统一归零 */
  function nn(v) { return v == null || v === "null" || v === "" ? null : v; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function el(html) {
    var t = document.createElement("template");
    t.innerHTML = String(html).trim();
    return t.content.firstElementChild;
  }
  /* 不用 loading="lazy"：移动端快速滚动 / 整页截图会出现空白区块 */
  function img(src, cls, alt, extra) {
    if (!src) return "";
    return '<img class="' + esc(cls || "") + '" src="' + esc(src) + '" alt="' + esc(alt || "") +
      '" onerror="this.style.display=\'none\'"' + (extra || "") + ">";
  }
  function stripHtml(html) {
    return String(html == null ? "" : html).replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
  }
  function meaningful(html) { return stripHtml(html).length >= 8; }
  function safeTags(t) {
    if (Array.isArray(t)) return t;
    try { var a = JSON.parse(t); return Array.isArray(a) ? a : (t ? [t] : []); }
    catch (e) { return t ? [t] : []; }
  }
  function take(arr, n) { return (arr || []).slice(0, n == null ? (arr || []).length : n); }

  /* 媒体地址：后台上传的回 /uploads/…，站点静态图回 /site/assets/…，都是站内绝对路径。
   * 旧存储前缀（file/api/download）也一并兼容，避免历史内容裂图。 */
  var LEGACY = ["api/file/download/", "file/api/download/"];
  /* H5 专用封面：原图在窄屏小卡片里看不清（宽幅全景 / 多图拼接），
   * 换成从原图裁出的版本；官网仍用原图，两端互不影响。 */
  var COVER_CROP = {
    "hero.webp": "hero-h5.webp",
    "meipian_05.webp": "meipian_05-h5.webp"
  };
  function cropCover(u) {
    return String(u).replace(/([^\/?#]+)(\?[^#]*)?$/, function (m, name, q) {
      var to = COVER_CROP[name];
      return to ? to + (q || "") : m;
    });
  }
  function media(p) {
    if (!p) return "";
    var s = String(p).replace(/\\/g, "/").trim();
    if (/^(https?:)?\/\//i.test(s) || s.indexOf("data:") === 0 || s.indexOf("wxfile://") === 0) return s;
    for (var i = 0; i < LEGACY.length; i++) {
      var at = s.indexOf(LEGACY[i]);
      if (at >= 0) return cropCover(origin + "/file/api/download/" + s.slice(at + LEGACY[i].length).replace(/^\/+/, ""));
    }
    return cropCover(s.charAt(0) === "/" ? origin + s : origin + "/" + s);
  }

  /* 正文富文本：剥脚本/样式/事件属性，图片地址统一走 media()。
   * 后台正文里常混 markdown 图片 ![](url)，先转成 <img> 再交给浏览器。 */
  function rich(html) {
    var s = String(html == null ? "" : html)
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
      .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "");
    s = s.replace(/<img([^>]*?)src=(["'])([^"']+)\2/gi, function (m, pre, q, url) {
      return "<img" + pre + "src=" + q + media(url) + q;
    });
    return s.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, function (m, alt, url) {
      return '<img src="' + esc(media(url)) + '" alt="' + esc(alt) + '">';
    });
  }

  /* 发布日：优先业务日期（startAt / publishedAt），否则退回创建时间 */
  function dateOf(it) {
    var d = nn(it && it.startAt) || nn(it && it.publishedAt) || String((it && it.created_at) || "").slice(0, 10);
    return d ? String(d).slice(0, 10) : "";
  }
  function tsOf(it) {
    var t = Date.parse(dateOf(it) || "");
    return isNaN(t) ? 0 : t;
  }
  /* 接口按后台维护序（sort_order, updated_at）返回，不是发布日 ——
   * 「最新 N 条」必须自己按发布日倒序重排，否则只是「前 N 条」。 */
  function latest(items, n) {
    return (items || []).filter(function (it) { return it && nn(it.title); })
      .slice()
      .sort(function (a, b) { return tsOf(b) - tsOf(a); })
      .slice(0, n == null ? (items || []).length : n);
  }
  function dateText(v) { return v ? String(v).slice(0, 10).replace(/-/g, ".") : ""; }

  /* 详情页链接：#/detail/{kind}/{id} */
  function detailHref(kind, it) {
    var id = nn(it && it._articleId) || "";
    return id ? "#/detail/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id) : "#/me";
  }
  function listHref(kind, category) {
    return "#/list/" + encodeURIComponent(kind) + (category ? "?category=" + encodeURIComponent(category) : "");
  }

  // ---------------- 可视化编辑埋点 ----------------
  // 只有 ?edit=1 才输出 data-edit，正常访问零开销。
  // 格式：kind|id|field|label —— 后台模拟器据此拉详情、改字段、回写。
  var EDIT_MODE = params.get("edit") === "1";
  function editAttr(kind, item, field, label) {
    if (!EDIT_MODE || !item) return "";
    var id = nn(item._articleId) || "";
    if (!id) return "";
    return ' data-edit="' + esc([kind, id, field, label || field].join("|")) + '"';
  }

  function skeleton(msg) { return '<div class="skeleton">' + esc(msg || "加载中…") + "</div>"; }
  function emptyBox(text) { return '<div class="empty">' + esc(text || "暂无内容") + "</div>"; }
  function errorBox(err, retry) {
    var node = el('<div class="empty">加载失败：' + esc((err && err.message) || err) +
      '<br><button class="btn" data-retry="1">重试</button></div>');
    var b = node.querySelector("[data-retry]");
    if (b) b.addEventListener("click", function () { retry && retry(); });
    return node;
  }

  window.H5C = {
    params: params, BASE: BASE, origin: origin,
    SECTIONS: SECTIONS, defaults: defaults, sanitize: sanitize,
    loadTemplate: loadTemplate, applySkin: applySkin,
    API: API,
    labelsReady: labelsReady, kindLabel: kindLabel, lbl: lbl, labelsLoaded: function () { return loaded; },
    nn: nn, esc: esc, el: el, img: img, stripHtml: stripHtml, meaningful: meaningful,
    safeTags: safeTags, take: take, media: media, cropCover: cropCover, rich: rich,
    dateOf: dateOf, tsOf: tsOf, latest: latest, dateText: dateText,
    detailHref: detailHref, listHref: listHref,
    skeleton: skeleton, emptyBox: emptyBox, errorBox: errorBox,
    EDIT_MODE: EDIT_MODE, editAttr: editAttr
  };
})();
