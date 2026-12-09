/* ============================================================
   labels.js —— 栏目标签 / 枚举中文的唯一运行时来源
   数据源：/zb/api/v2/schema（其 options 由 dictionary 字典表生成）
     - kindLabels[kind] = 栏目名（content_types.label）
     - options[field][value] = 枚举中文（dictionary.name）
   这样「后台改栏目名 / 改字典」→ 首页与详情页同时生效，不再各存一份硬编码。
   加载失败时 lbl() 回退原始值（宁可显示 code，也不白屏）。
   暴露 window.NLLabels：
     ready          Promise，schema 拉完即 resolve（供页面等待后再渲染）
     kind(k)        栏目中文名
     lbl(f, v)      枚举中文
     isLoaded()     是否已就绪
   ============================================================ */
(function () {
  "use strict";
  var API = window.NL_API || "/zb/api/v2";
  var kindLabels = {};
  var options = {};
  var loaded = false;

  function build(schema) {
    var kinds = (schema && schema.kinds) || [];
    kinds.forEach(function (k) {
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
  }

  var ready = fetch(API + "/schema", { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { if (j && j.data) build(j.data); })
    .catch(function () { /* 失败保持空表，lbl 回退原始值 */ });

  function kind(k) { return kindLabels[k] || k || ""; }
  function lbl(field, v) {
    if (v == null || v === "null" || v === "") return "";
    var m = options[field];
    return (m && m[String(v)]) || String(v);
  }
  function isLoaded() { return loaded; }

  window.NLLabels = { ready: ready, kind: kind, lbl: lbl, isLoaded: isLoaded };
})();
