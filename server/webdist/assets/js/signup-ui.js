/* 南岭禅寺官网 · 报名与签到 UI 组件
 * 数据来自公开 API（无需登录）：
 *   GET  /api/public/signups                       开放报名列表
 *   GET  /api/public/signups/{id}                  单个事项
 *   GET  /api/public/articles/{kind}/{id}/signups  某篇文章关联/内嵌的报名
 *   POST /api/public/signups/{id}/register         在线报名（正选 / 候补）
 *   POST /api/public/signups/{id}/checkin          自助签到核销
 * 与 H5（server-node/h5.ts）共用同一套 API 与字段结构，行为保持一致。
 * 暴露全局 window.NLSignup，供 site.js / article.js 调用。 */
(function () {
  var TYPE_LABEL = {
    fahui: '法会', practice: '共修', lecture: '讲经共读',
    volunteer: '义工护持', other: '事项'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>\"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function fmtDate(iso) {
    if (!iso) return '以寺方通启为准';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  var state = { expanded: {}, roles: {}, results: {} };

  function api(url, options) {
    return fetch(url, Object.assign({ credentials: 'omit' }, options || {}))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); });
  }

  /* 渲染单个报名卡片（展开态带报名表单） */
  function renderCard(act) {
    var st = act.stats || {};
    var expanded = !!state.expanded[act.id];
    var roles = (act.participantRoles && act.participantRoles.length) ? act.participantRoles : ['信众'];
    var chosen = state.roles[act.id] || roles[0];
    var res = state.results[act.id];

    var badge = '<span class="sg-badge sg-open">开放报名</span>';
    if (st.isDeadlinePassed || act.status === 'closed') {
      badge = '<span class="sg-badge sg-closed">报名已截止</span>';
    } else if (st.isFull && act.waitlistEnabled && !st.isWaitlistFull) {
      badge = '<span class="sg-badge sg-wait">正选已满 · 可候补</span>';
    } else if (st.isFull) {
      badge = '<span class="sg-badge sg-closed">名额已满</span>';
    }

    var cap = act.capacity > 0
      ? (st.confirmedCount + ' / ' + act.capacity + ' 人' + (act.waitlistEnabled ? '（候补 ' + st.waitlistedCount + ' 人）' : ''))
      : ('已报 ' + st.confirmedCount + ' 人（不限额）');

    return '<div class="sg-card" data-sg-card="' + esc(act.id) + '">' +
      '<div class="sg-head"><div>' +
        '<div class="sg-kicker">在线报名 · ' + esc(TYPE_LABEL[act.activityType] || '事项') + '</div>' +
        '<div class="sg-title">' + esc(act.title) + '</div>' +
      '</div>' + badge + '</div>' +
      (act.summary ? '<p class="sg-summary">' + esc(act.summary) + '</p>' : '') +
      '<div class="sg-facts">' +
        '<div><b>时间</b>' + esc(act.timeNote || fmtDate(act.startAt)) + '</div>' +
        '<div><b>地点</b>' + esc(act.location || '南岭禅寺') + '</div>' +
        '<div><b>对象</b>' + esc(roles.join(' / ')) + '</div>' +
        '<div><b>截止</b>' + esc(fmtDate(act.signupDeadline)) + '</div>' +
        '<div><b>名额</b>' + esc(cap) + '</div>' +
      '</div>' +
      (res ? '<div class="sg-result ' + (res.kind || '') + '">' + res.html + '</div>' : '') +
      (!expanded
        ? '<button type="button" class="sg-btn sg-primary" data-sg-toggle="' + esc(act.id) + '"' +
            (st.canRegister ? '' : ' disabled') + '>' +
            (st.canRegister ? (st.isFull ? '加入候补名单' : '立即报名') : '当前不可报名') +
          '</button>'
        : '<form class="sg-form" data-sg-form="' + esc(act.id) + '">' +
            '<div class="sg-field"><span>参与身份</span><div class="sg-roles">' +
              roles.map(function (r) {
                return '<button type="button" class="sg-role' + (chosen === r ? ' is-on' : '') +
                  '" data-sg-role="' + esc(act.id) + '" data-role="' + esc(r) + '">' + esc(r) + '</button>';
              }).join('') +
            '</div></div>' +
            '<div class="sg-field"><span>姓名 / 法名 *</span><input name="name" required placeholder="请输入您的姓名或法名" /></div>' +
            '<div class="sg-field"><span>联系电话 *</span><input name="phone" required placeholder="用于通知转正与现场签到" /></div>' +
            '<div class="sg-row">' +
              '<div class="sg-field"><span>报名人数</span><input name="attendeeCount" type="number" min="1" max="10" value="1" /></div>' +
              '<div class="sg-field"><span>备注（选填）</span><input name="note" placeholder="素斋 / 挂单 / 岗位意向" /></div>' +
            '</div>' +
            '<div class="sg-actions">' +
              '<button type="submit" class="sg-btn sg-primary">' + (st.isFull ? '提交候补登记' : '确认提交报名') + '</button>' +
              '<button type="button" class="sg-btn sg-ghost" data-sg-toggle="' + esc(act.id) + '">收起</button>' +
            '</div>' +
          '</form>') +
    '</div>';
  }

  function findAct(acts, id) {
    for (var i = 0; i < acts.length; i++) { if (acts[i].id === id) return acts[i]; }
    return null;
  }

  /* 事件委托：绑定到一个容器上，acts 是当前可见事项数组 */
  function bind(host, acts) {
    if (!host || host.__sgBound) return;
    host.__sgBound = true;
    host.addEventListener('click', function (e) {
      var t = e.target;
      var tog = t.closest('[data-sg-toggle]');
      if (tog) {
        var id = tog.getAttribute('data-sg-toggle');
        state.expanded[id] = !state.expanded[id];
        rerender(host, acts);
        return;
      }
      var role = t.closest('[data-sg-role]');
      if (role) {
        var rid = role.getAttribute('data-sg-role');
        state.roles[rid] = role.getAttribute('data-role');
        rerender(host, acts);
        return;
      }
    });
    host.addEventListener('submit', function (e) {
      var form = e.target.closest('[data-sg-form]');
      if (!form) return;
      e.preventDefault();
      var id = form.getAttribute('data-sg-form');
      var act = findAct(acts, id);
      if (!act) return;
      var fd = new FormData(form);
      var payload = {
        name: String(fd.get('name') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        roleLabel: state.roles[id] || ((act.participantRoles || ['信众'])[0]),
        attendeeCount: Math.max(1, parseInt(fd.get('attendeeCount'), 10) || 1),
        note: String(fd.get('note') || '').trim()
      };
      var btn = form.querySelector('button[type=submit]');
      if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
      api('/api/public/signups/' + encodeURIComponent(id) + '/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function (r) {
        if (!r.ok || !r.j || !r.j.ok) {
          var msg = (r.j && r.j.error) || '报名未成功，请稍后重试或电话联系客堂。';
          state.results[id] = { kind: 'sg-err', html: esc(msg) };
        } else {
          var d = r.j.data || {};
          var reg = d.registration || {};
          if (d.waitlistRank) {
            state.results[id] = { kind: 'sg-wait', html: '正选名额已满，您已进入<b>候补名单第 ' + esc(d.waitlistRank) + ' 位</b>；有空缺将按序自动转正，届时会电话通知。' };
          } else {
            state.results[id] = { kind: 'sg-ok', html: '报名成功！请凭核销码到现场签到：<span class="sg-code">' + esc(reg.checkinCode || '') + '</span>' };
          }
          state.expanded[id] = false;
          if (act.stats) { act.stats.confirmedCount += payload.attendeeCount; }
        }
        rerender(host, acts);
      }).catch(function () {
        state.results[id] = { kind: 'sg-err', html: '网络连接失败，请稍后重试或电话联系客堂。' };
        rerender(host, acts);
      });
    });
  }

  /* 卡片级重渲染：只替换状态变化的那一类卡片，不动正文其它内容。
     首页列表与文章正文散落的内嵌卡片都走这一条路径。 */
  function rerender(host, acts) {
    var cards = host.querySelectorAll('[data-sg-card]');
    Array.prototype.forEach.call(cards, function (el) {
      var id = el.getAttribute('data-sg-card');
      var act = findAct(acts, id);
      if (!act) return;
      var wrap = document.createElement('div');
      wrap.innerHTML = renderCard(act);
      var fresh = wrap.firstChild;
      if (fresh && el.parentNode) el.parentNode.replaceChild(fresh, el);
    });
  }

  function loadList() {
    return api('/api/public/signups').then(function (r) {
      return (r.ok && r.j && r.j.ok && Array.isArray(r.j.data)) ? r.j.data : [];
    }).catch(function () { return []; });
  }

  function loadForArticle(kind, id) {
    return api('/api/public/articles/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id) + '/signups')
      .then(function (r) {
        return (r.ok && r.j && r.j.ok && Array.isArray(r.j.data)) ? r.j.data : [];
      }).catch(function () { return []; });
  }

  /* 替换正文里的 [[signup:<id>]] 占位符为报名卡片，文末补齐关联的其它报名 */
  function injectIntoArticle(bodyHtml, acts) {
    var used = {};
    var html = String(bodyHtml).replace(/\[\[signup:([a-zA-Z0-9_-]+)\]\]/g, function (_, sid) {
      var act = findAct(acts, sid);
      if (!act) return '';
      used[sid] = true;
      return '<div class="sg-inline">' + renderCard(act) + '</div>';
    });
    var tail = acts.filter(function (a) { return !used[a.id]; })
      .map(function (a) { return '<div class="sg-inline">' + renderCard(a) + '</div>'; }).join('');
    if (tail) {
      html += '<section class="sg-article-more"><h3>相关报名</h3>' + tail + '</section>';
    }
    return html;
  }

  /* 按活动类别分组渲染（法会 / 共修 / 讲经共读 / 朝山 / 义工护持 / 事项）。
     每组一个题签 + 该组卡片网格，便于一个板块容纳多类信息。 */
  var TYPE_ORDER = ['fahui', 'practice', 'lecture', 'pilgrimage', 'volunteer', 'other'];
  function renderGrouped(acts) {
    var buckets = {};
    acts.forEach(function (a) {
      var t = TYPE_LABEL[a.activityType] ? a.activityType : 'other';
      (buckets[t] = buckets[t] || []).push(a);
    });
    return TYPE_ORDER.filter(function (t) { return buckets[t] && buckets[t].length; })
      .map(function (t) {
        return '<div class="sg-group">' +
          '<div class="sg-group-head"><h4>' + esc(TYPE_LABEL[t]) + '</h4>' +
          '<em>' + esc(t.toUpperCase()) + '</em><span class="sg-group-count">' + buckets[t].length + ' 项</span></div>' +
          '<div class="signup-grid">' + buckets[t].map(renderCard).join('') + '</div>' +
          '</div>';
      }).join('');
  }

  window.NLSignup = {
    renderCard: renderCard,
    renderList: function (acts) { return acts.map(renderCard).join(''); },
    renderGrouped: renderGrouped,
    bind: bind,
    loadList: loadList,
    loadForArticle: loadForArticle,
    injectIntoArticle: injectIntoArticle
  };
})();
