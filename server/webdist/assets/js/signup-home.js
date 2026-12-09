/* 首页「在线报名」板块：拉取公开报名事项并渲染入口卡片。 */
(function () {
  function init() {
    var grid = document.getElementById('signupGrid');
    var empty = document.getElementById('signupEmpty');
    if (!grid || !window.NLSignup) return;
    window.NLSignup.loadList().then(function (acts) {
      if (!acts.length) {
        if (empty) empty.hidden = false;
        return;
      }
      grid.innerHTML = window.NLSignup.renderGrouped(acts);
      window.NLSignup.bind(grid, acts);
      if (empty) empty.hidden = true;
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
