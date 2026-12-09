/* ============================================================
   edit.js —— H5 可视化编辑态（仅 ?edit=1 时加载）
   给渲染后的 DOM 元素（home.js/app.js 已埋 data-edit="kind|id|field|label"）
   加高亮/角标，拦截点击并 postMessage 给后台模拟器父窗口。
   本身不改数据、不调接口；保存与回写全在后台 /admin/nl/simulator 完成。
   ============================================================ */
(function () {
  "use strict";
  var params = new URLSearchParams(location.search);
  if (params.get("edit") !== "1") return;

  var MSG = "nl-h5-edit";
  var selected = null;

  // ---------------- 样式 ----------------
  var css = document.createElement("style");
  css.textContent = [
    "[data-edit]{outline:2px dashed rgba(255,106,44,.75)!important;cursor:crosshair!important;position:relative!important}",
    "[data-edit]:hover{outline-color:#1e7bef!important;background:rgba(30,123,239,.10)!important}",
    "[data-edit].is-selected{outline:3px solid #ff3a3a!important;background:rgba(255,58,58,.10)!important}",
    ".nl-badge{position:absolute;z-index:9999;top:0;right:0;background:#ff6a2c;color:#fff;font:11px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;padding:1px 6px;border-radius:0 0 0 6px;pointer-events:none;white-space:nowrap;max-width:90px;overflow:hidden;text-overflow:ellipsis}",
    "[data-edit].is-selected .nl-badge{background:#ff3a3a}",
    ".nl-edit-tip{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);z-index:9998;background:rgba(0,0,0,.72);color:#fff;font:12px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;padding:6px 14px;border-radius:999px;pointer-events:none}",
    "body.is-editing .tabbar{opacity:.55}",
  ].join("\n");
  document.head.appendChild(css);

  var tip = document.createElement("div");
  tip.className = "nl-edit-tip";
  tip.textContent = "编辑模式 · 点选图片或文字修改";
  document.body.appendChild(tip);
  document.body.classList.add("is-editing");

  // ---------------- 给埋点元素加角标 ----------------
  function decorate(root) {
    (root || document).querySelectorAll("[data-edit]").forEach(function (n) {
      if (n.__zzDecorated) return;
      n.__zzDecorated = true;
      var parts = String(n.getAttribute("data-edit") || "").split("|");
      if (parts.length < 4) return;
      // img 是空元素不能 append，角标插到父节点并跟随定位
      var host = n.tagName === "IMG" || n.tagName === "INPUT" ? n.parentNode : n;
      if (!host) return;
      if (getComputedStyle(host).position === "static") host.style.position = "relative";
      var badge = document.createElement("span");
      badge.className = "nl-badge";
      // 优先显示中文标签（parts[3]），没有才回退字段名 —— 徽标给运营看，
      // "适合年龄" 比 "ageRange" 有用得多；字段名仍在 postMessage 里原样传给后台。
      badge.textContent = parts[3] || parts[2];
      host.appendChild(badge);
    });
  }

  function markSelected(el) {
    if (selected) selected.classList.remove("is-selected");
    selected = el;
    if (selected) selected.classList.add("is-selected");
  }

  // ---------------- 点击拦截（capture 优先于 app.js 的跳转委托） ----------------
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var el = t.closest("[data-edit]");
    // 角标自身不可以成为命中目标
    if (!el || (e.target && e.target.classList && e.target.classList.contains("nl-badge"))) return;
    e.preventDefault();
    e.stopPropagation();
    markSelected(el);
    var p = String(el.getAttribute("data-edit")).split("|");
    window.parent.postMessage({
      source: MSG,
      type: "select",
      kind: p[0] || "",
      id: p[1] || "",
      field: p[2] || "",
      label: p[3] || "",
      route: location.hash || "#/home",
    }, "*");
  }, true);

  // ---------------- DOM 重建（hash 切页）后重新加角标 ----------------
  var mo = new MutationObserver(function () { decorate(document.getElementById("view")); });
  var view = document.getElementById("view");
  if (view) mo.observe(view, { childList: true, subtree: true });
  decorate(document);

  // ---------------- 父窗口指令 ----------------
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || d.source !== "nl-simulator") return;
    if (d.type === "reload") location.reload();
    if (d.type === "route") {
      location.hash = d.route || "#/home";
    }
    if (d.type === "clear") markSelected(null);
  });

  // 首帧通父窗口：编辑态已就绪
  window.parent.postMessage({ source: MSG, type: "ready" }, "*");
})();
