import type { MemoryStore } from './store.ts'

/**
 * Renders the mobile-first 南岭禅寺 H5 site served at /H5/ (used by /admin/nl/simulator
 * iframe and directly accessible by visitors) AND the public /article.html preview page.
 *
 * Implements the exact postMessage visual-editing contract expected by simulator.tsx:
 *   - Sends { source: 'nl-h5-edit', type: 'ready' } once loaded
 *   - In ?edit=1 mode, highlights [data-edit-kind] elements with an orange dashed box
 *   - Clicking an editable element posts { source: 'nl-h5-edit', type: 'select', kind, id, field, label, route }
 *   - Listens to { source: 'nl-simulator', type: 'route' | 'reload' | 'clear' }
 */
export function renderH5Html(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover" />
  <title>南岭禅寺 · H5 微官网</title>
  <style>
    :root {
      --bg: #F7F4EF;
      --card: #FFFDF9;
      --border: #E4DACD;
      --ink: #2B2320;
      --sub: #6D5F54;
      --crimson: #B31722;
      --crimson-soft: #FBEEEF;
      --jade: #2F6B4F;
      --jade-soft: #E7F0E8;
      --gold: #9A6B1E;
      --gold-soft: #F7EEDC;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      padding-bottom: 66px;
    }
    .topbar {
      position: sticky; top: 0; z-index: 20;
      background: rgba(251, 248, 243, 0.96);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
      padding: 12px 16px;
      display: flex; align-items: center; justify-content: space-between;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .seal {
      width: 28px; height: 28px; border-radius: 6px;
      background: var(--crimson); color: #fff;
      font-weight: 700; font-size: 14px;
      display: flex; align-items: center; justify-content: center;
      font-family: "Songti SC", "Noto Serif SC", serif;
    }
    .brand-title { font-size: 15px; font-weight: 700; letter-spacing: 0.04em; }
    .brand-sub { font-size: 11px; color: var(--sub); }
    .edit-pill {
      font-size: 10px; padding: 2px 7px; border-radius: 99px;
      background: #FFF3E0; color: #C2410C; border: 1px solid #FDBA74;
    }
    .page { padding: 14px; max-width: 680px; margin: 0 auto; }
    .hero {
      background: linear-gradient(155deg, #2B2320 0%, #4A2522 65%, #7C1D24 100%);
      color: #FBF8F3; border-radius: 14px; padding: 22px 18px;
      margin-bottom: 14px; position: relative; overflow: hidden;
    }
    .hero-tag { font-size: 11px; letter-spacing: 0.16em; opacity: 0.85; color: #E8C78B; }
    .hero h1 { margin: 6px 0; font-size: 21px; font-family: "Songti SC", serif; font-weight: 600; }
    .hero p { margin: 0; font-size: 12.5px; opacity: 0.88; }
    .merit-banner {
      background: linear-gradient(135deg, #8F0D25 0%, #B71633 65%, #9B0F28 100%);
      border: 1.5px solid #E5C287;
      border-radius: 14px;
      padding: 15px 16px;
      margin-bottom: 14px;
      color: #FDE7C2;
      box-shadow: 0 6px 18px rgba(138, 12, 34, 0.22);
    }
    .merit-banner-head {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .merit-banner-kicker { font-size: 11px; letter-spacing: 0.14em; color: #F4CF95; }
    .merit-banner-title { font-family: "Songti SC", serif; font-size: 18px; font-weight: 700; margin: 2px 0 3px; letter-spacing: 0.08em; }
    .merit-banner-sub { font-size: 12px; color: rgba(253, 231, 194, 0.88); margin: 0; }
    .merit-go-btn {
      display: inline-flex; align-items: center; justify-content: center;
      min-height: 40px; padding: 7px 14px; border-radius: 8px;
      background: #FDE5BC; color: #8C0B23; font-size: 13px; font-weight: 700;
      text-decoration: none; flex-shrink: 0;
    }
    .merit-quick-row {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px;
      margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(246, 216, 164, 0.28);
    }
    .merit-quick-link {
      display: flex; align-items: center; justify-content: center;
      min-height: 36px; padding: 4px 6px; border-radius: 7px;
      background: rgba(94, 8, 24, 0.55); border: 1px solid rgba(246, 216, 164, 0.4);
      color: #FDE7C2; font-size: 12px; font-weight: 600; text-decoration: none;
    }
    .section-head {
      display: flex; align-items: baseline; justify-content: space-between;
      margin: 18px 2px 10px;
    }
    .section-title { font-size: 14px; font-weight: 700; letter-spacing: 0.04em; }
    .section-more { font-size: 11.5px; color: var(--crimson); cursor: pointer; background: none; border: none; padding: 0; }
    .card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 12px; padding: 14px; margin-bottom: 10px;
    }
    .card-click { cursor: pointer; transition: border-color 0.15s; }
    .card-click:hover { border-color: var(--crimson); }
    .card-title { font-size: 14.5px; font-weight: 600; margin: 0 0 4px; color: var(--ink); }
    .card-desc { font-size: 12.5px; color: var(--sub); margin: 0; }
    .meta-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; font-size: 11px; color: var(--sub); }
    .badge {
      display: inline-flex; align-items: center; gap: 3px;
      padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 500;
      background: #F2EBDD; color: var(--ink);
    }
    .badge.open { background: var(--jade-soft); color: var(--jade); }
    .badge.waitlist { background: var(--gold-soft); color: var(--gold); }
    .badge.closed { background: #EEEAE4; color: #7B6C60; }
    .badge.crimson { background: var(--crimson-soft); color: var(--crimson); }
    .signup-card {
      background: #FFFBF4; border: 1.5px solid #DFC7A7;
      border-radius: 12px; padding: 14px; margin: 14px 0;
    }
    .signup-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .signup-kicker { font-size: 11px; color: var(--crimson); font-weight: 600; letter-spacing: 0.06em; }
    .signup-title { font-size: 15px; font-weight: 700; margin: 2px 0 6px; }
    .signup-facts { font-size: 12px; color: var(--sub); display: grid; gap: 4px; margin: 8px 0 12px; }
    .signup-facts b { color: var(--ink); font-weight: 600; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center;
      padding: 8px 14px; border-radius: 8px; border: 1px solid transparent;
      font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .btn-primary { background: var(--crimson); color: #fff; }
    .btn-primary:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-outline { background: transparent; border-color: var(--border); color: var(--ink); }
    .btn-full { width: 100%; }
    .form-grid { display: grid; gap: 9px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--border); }
    .field label { display: block; font-size: 11.5px; color: var(--sub); margin-bottom: 3px; }
    .field input, .field select, .field textarea {
      width: 100%; padding: 8px 10px; border-radius: 8px;
      border: 1px solid var(--border); background: #fff; font-size: 13px; color: var(--ink);
    }
    .role-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .role-chip {
      padding: 4px 10px; border-radius: 8px; font-size: 12px;
      border: 1px solid var(--border); background: #fff; cursor: pointer; color: var(--ink);
    }
    .role-chip.is-on { border-color: var(--crimson); background: var(--crimson-soft); color: var(--crimson); font-weight: 600; }
    .result-box {
      margin-top: 10px; padding: 10px 12px; border-radius: 8px; font-size: 12.5px;
      background: var(--jade-soft); color: var(--jade); border: 1px solid #C6DFC9;
    }
    .result-box.warn { background: var(--gold-soft); color: var(--gold); border-color: #E8D5A8; }
    .result-box.err { background: #F7E4E2; color: #A61B1B; border-color: #E6B9B5; }
    .code-pill {
      display: inline-block; font-family: ui-monospace, monospace; font-weight: 700;
      font-size: 15px; letter-spacing: 0.1em; padding: 2px 8px; border-radius: 6px;
      background: #fff; border: 1px solid currentColor; margin-top: 4px;
    }
    .back-btn {
      background: none; border: none; color: var(--crimson); font-size: 13px;
      cursor: pointer; padding: 0 0 10px; display: inline-flex; align-items: center; gap: 4px;
    }
    .article-body { font-size: 14px; color: var(--ink); white-space: pre-wrap; margin: 12px 0; }
    .tabbar {
      position: fixed; left: 0; right: 0; bottom: 0; z-index: 30;
      height: 56px; background: #FFFDF9; border-top: 1px solid var(--border);
      display: grid; grid-template-columns: repeat(5, 1fr);
    }
    .tab-item {
      border: none; background: none; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 2px;
      font-size: 11px; color: var(--sub); cursor: pointer;
    }
    .tab-item.is-on { color: var(--crimson); font-weight: 700; }
    .tab-dot { font-size: 15px; line-height: 1; }
    /* Visual edit mode highlights */
    body.is-edit [data-edit-kind] {
      outline: 1.5px dashed #EA580C;
      outline-offset: 2px;
      border-radius: 4px;
      cursor: pointer;
      position: relative;
    }
    body.is-edit [data-edit-kind].is-selected {
      outline: 2px solid #B31722;
      background: rgba(179, 23, 34, 0.06);
    }
    .empty { text-align: center; padding: 28px 12px; color: var(--sub); font-size: 12.5px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="seal">南</div>
      <div>
        <div class="brand-title">南岭禅寺</div>
        <div class="brand-sub">教宗天台 · 行归净土</div>
      </div>
    </div>
    <span id="editBadge" class="edit-pill" style="display:none">点选编辑模式</span>
  </header>

  <main id="app" class="page">
    <div class="empty">加载中…</div>
  </main>

  <nav class="tabbar" aria-label="H5 底部导航">
    <button type="button" class="tab-item" data-route="#/home"><span class="tab-dot">寺</span><span>首页</span></button>
    <button type="button" class="tab-item" data-route="#/news"><span class="tab-dot">讯</span><span>法讯</span></button>
    <button type="button" class="tab-item" data-route="#/list/nl_event"><span class="tab-dot">会</span><span>法会</span></button>
    <button type="button" class="tab-item" data-route="#/hall"><span class="tab-dot">殿</span><span>殿堂</span></button>
    <button type="button" class="tab-item" data-route="#/me"><span class="tab-dot">堂</span><span>客堂</span></button>
  </nav>

  <script>
  (function () {
    const params = new URLSearchParams(location.search);
    const isEdit = params.get('edit') === '1';
    if (isEdit) {
      document.body.classList.add('is-edit');
      document.getElementById('editBadge').style.display = 'inline-block';
    }

    const state = {
      route: location.hash || '#/home',
      articles: [],
      events: [],
      halls: [],
      temple: null,
      signups: [],
      expandedSignupId: null,
      selectedRoles: {},
      submitResults: {},
    };

    const TYPE_LABEL = {
      fahui: '法会', practice: '共修', lecture: '讲经 / 共读',
      pilgrimage: '朝山参学', volunteer: '义工护持', other: '其他事务'
    };

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtDate(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    async function apiGet(url) {
      const r = await fetch(url);
      const j = await r.json();
      return j.data;
    }

    async function loadData() {
      const [articles, events, halls, temples, signups] = await Promise.all([
        apiGet('/zb/api/v2/nl_article?limit=30').catch(() => []),
        apiGet('/zb/api/v2/nl_event?limit=30').catch(() => []),
        apiGet('/zb/api/v2/nl_hall?limit=30').catch(() => []),
        apiGet('/zb/api/v2/nl_temple?limit=5').catch(() => []),
        apiGet('/api/public/signups').catch(() => []),
      ]);
      state.articles = articles || [];
      state.events = events || [];
      state.halls = halls || [];
      state.temple = (temples && temples[0]) || null;
      state.signups = signups || [];
      render();
    }

    function renderSignupWidget(act) {
      const st = act.stats || {};
      const expanded = state.expandedSignupId === act.id;
      const roles = Array.isArray(act.participantRoles) && act.participantRoles.length ? act.participantRoles : ['信众'];
      const chosenRole = state.selectedRoles[act.id] || roles[0];
      const res = state.submitResults[act.id];

      let statusBadge = '<span class="badge open">开放报名</span>';
      if (st.isDeadlinePassed || act.status === 'closed') {
        statusBadge = '<span class="badge closed">报名已截止</span>';
      } else if (st.isFull && act.waitlistEnabled && !st.isWaitlistFull) {
        statusBadge = '<span class="badge waitlist">正选已满 · 可候补</span>';
      } else if (st.isFull) {
        statusBadge = '<span class="badge closed">名额已满</span>';
      }

      const capText = act.capacity > 0
        ? (st.confirmedCount + ' / ' + act.capacity + ' 人' + (act.waitlistEnabled ? '（候补 ' + st.waitlistedCount + ' 人）' : ''))
        : ('已报 ' + st.confirmedCount + ' 人（不限额）');

      return '<div class="signup-card" data-signup-card="' + esc(act.id) + '">' +
        '<div class="signup-head">' +
          '<div>' +
            '<div class="signup-kicker">活动 / 事务报名 · ' + esc(TYPE_LABEL[act.activityType] || '事项') + '</div>' +
            '<div class="signup-title">' + esc(act.title) + '</div>' +
          '</div>' +
          statusBadge +
        '</div>' +
        '<div class="signup-facts">' +
          '<div><b>什么时间：</b>' + esc(act.timeNote || fmtDate(act.startAt)) + '</div>' +
          '<div><b>什么地方：</b>' + esc(act.location || '南岭禅寺') + '</div>' +
          '<div><b>面向人群：</b>' + esc(roles.join(' / ')) + '</div>' +
          '<div><b>报名截止：</b>' + esc(fmtDate(act.signupDeadline)) + '</div>' +
          '<div><b>当前名额：</b>' + esc(capText) + '</div>' +
        '</div>' +
        (res ? '<div class="result-box ' + (res.kind || '') + '">' + res.html + '</div>' : '') +
        (!expanded
          ? '<button type="button" class="btn btn-primary btn-full" data-toggle-signup="' + esc(act.id) + '"' +
              (!st.canRegister ? ' disabled' : '') + '>' +
              (st.canRegister ? (st.isFull ? '加入候补名单' : '立即报名') : '当前不可报名') +
            '</button>'
          : '<form class="form-grid" data-signup-form="' + esc(act.id) + '">' +
              '<div class="field"><label>参与身份</label><div class="role-chips">' +
                roles.map(function (r) {
                  return '<button type="button" class="role-chip' + (chosenRole === r ? ' is-on' : '') + '" data-pick-role="' + esc(act.id) + '" data-role="' + esc(r) + '">' + esc(r) + '</button>';
                }).join('') +
              '</div></div>' +
              '<div class="field"><label>姓名 / 法名 *</label><input name="name" required placeholder="请输入您的姓名或法名" /></div>' +
              '<div class="field"><label>联系电话 *</label><input name="phone" required placeholder="用于通知转正与现场签到" /></div>' +
              '<div class="field"><label>报名人数</label><input name="attendeeCount" type="number" min="1" max="10" value="1" /></div>' +
              '<div class="field"><label>备注（选填）</label><input name="note" placeholder="如素斋、挂单、义工岗位意向等" /></div>' +
              '<div style="display:flex;gap:8px">' +
                '<button type="submit" class="btn btn-primary" style="flex:1">' + (st.isFull ? '提交候补登记' : '确认提交报名') + '</button>' +
                '<button type="button" class="btn btn-outline" data-toggle-signup="' + esc(act.id) + '">收起</button>' +
              '</div>' +
            '</form>'
        ) +
      '</div>';
    }

    function editAttr(kind, id, field, label) {
      if (!isEdit) return '';
      return ' data-edit-kind="' + esc(kind) + '" data-edit-id="' + esc(id) + '" data-edit-field="' + esc(field) + '" data-edit-label="' + esc(label) + '"';
    }

    function renderArticleCard(a) {
      const id = a.legacyId || a._articleId.replace(a.kind + '_', '');
      const linked = state.signups.filter(function (s) {
        return s.articleId === a._articleId || (a.content && a.content.indexOf('[[signup:' + s.id + ']]') >= 0);
      });
      return '<div class="card card-click" data-open-detail="' + esc(a.kind) + ':' + esc(id) + '">' +
        '<div class="card-title"' + editAttr(a.kind, id, 'title', a.title + ' · 标题') + '>' + esc(a.title) + '</div>' +
        '<p class="card-desc"' + editAttr(a.kind, id, 'summary', a.title + ' · 摘要') + '>' + esc(a.summary || '') + '</p>' +
        '<div class="meta-row">' +
          (a.categories && a.categories[0] ? '<span class="badge">' + esc(a.categories[0].name) + '</span>' : '') +
          (a.lunarDate ? '<span class="badge">' + esc(a.lunarDate) + '</span>' : '') +
          (a.venue ? '<span class="badge">' + esc(a.venue) + '</span>' : '') +
          (linked.length ? '<span class="badge crimson">含在线报名 · ' + linked.length + '</span>' : '') +
        '</div>' +
      '</div>';
    }

    async function renderDetail(kind, id) {
      const app = document.getElementById('app');
      app.innerHTML = '<div class="empty">加载文章与内嵌报名…</div>';
      try {
        const [art, embedded] = await Promise.all([
          apiGet('/zb/api/v2/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id)),
          apiGet('/api/public/articles/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id) + '/signups'),
        ]);
        const rawBody = String(art.content || '');
        const renderedIds = new Set();
        let bodyHtml = esc(rawBody).replace(/\\[\\[signup:([a-zA-Z0-9_-]+)\\]\\]/g, function (_, actId) {
          const hit = (embedded || []).find(function (x) { return x.id === actId; });
          if (!hit) return '';
          renderedIds.add(actId);
          return renderSignupWidget(hit);
        });
        const tailWidgets = (embedded || [])
          .filter(function (x) { return !renderedIds.has(x.id); })
          .map(renderSignupWidget)
          .join('');

        app.innerHTML =
          '<button type="button" class="back-btn" data-go="#/news">← 返回列表</button>' +
          '<article class="card">' +
            '<h2 style="margin:0 0 6px;font-size:18px;font-family:Songti SC,serif"' + editAttr(kind, id, 'title', '文章标题') + '>' + esc(art.title) + '</h2>' +
            '<div class="meta-row" style="margin-bottom:10px">' +
              (art.categories && art.categories[0] ? '<span class="badge">' + esc(art.categories[0].name) + '</span>' : '') +
              (art.lunarDate ? '<span class="badge">' + esc(art.lunarDate) + '</span>' : '') +
              (art.venue ? '<span class="badge">' + esc(art.venue) + '</span>' : '') +
            '</div>' +
            '<div class="article-body"' + editAttr(kind, id, 'content', '正文内容') + '>' + bodyHtml + '</div>' +
            tailWidgets +
          '</article>';
      } catch (err) {
        app.innerHTML = '<div class="empty">未找到对应内容</div>';
      }
    }

    function render() {
      const app = document.getElementById('app');
      const r = state.route || '#/home';
      document.querySelectorAll('.tab-item').forEach(function (btn) {
        btn.classList.toggle('is-on', btn.getAttribute('data-route') === r);
      });

      if (r.startsWith('#/detail/')) {
        const parts = r.slice('#/detail/'.length).split('/');
        renderDetail(parts[0], parts.slice(1).join('/'));
        return;
      }

      if (r === '#/news') {
        app.innerHTML =
          '<div class="section-head"><span class="section-title">寺院法讯与文章</span><span class="brand-sub">点击进入查看正文及内嵌报名</span></div>' +
          (state.articles.length ? state.articles.map(renderArticleCard).join('') : '<div class="empty">暂无法讯</div>');
        return;
      }

      if (r === '#/list/nl_event') {
        app.innerHTML =
          '<div class="section-head"><span class="section-title">近期法会与活动报名</span></div>' +
          state.signups.map(renderSignupWidget).join('') +
          '<div class="section-head"><span class="section-title">法会通启</span></div>' +
          (state.events.length ? state.events.map(renderArticleCard).join('') : '<div class="empty">暂无法会</div>');
        return;
      }

      if (r === '#/hall') {
        app.innerHTML =
          '<div class="section-head"><span class="section-title">殿堂胜迹</span></div>' +
          (state.halls.length ? state.halls.map(renderArticleCard).join('') : '<div class="empty">暂无殿堂</div>');
        return;
      }

      if (r === '#/me') {
        app.innerHTML =
          '<div class="card">' +
            '<div class="card-title">南岭禅寺 · 客堂服务</div>' +
            '<p class="card-desc">凭报名后生成的 6 位核销码可至现场签到；已过展示期限的活动会自动从前台隐藏。</p>' +
            '<form class="form-grid" id="checkinSelfForm">' +
              '<div class="field"><label>选择事项</label><select name="activityId">' +
                state.signups.map(function (s) {
                  return '<option value="' + esc(s.id) + '">' + esc(s.title) + '</option>';
                }).join('') +
              '</select></div>' +
              '<div class="field"><label>核销码或报名手机号</label><input name="code" required placeholder="例如 NL2046 或手机号" /></div>' +
              '<button type="submit" class="btn btn-primary btn-full">现场签到核销</button>' +
              '<div id="checkinSelfMsg"></div>' +
            '</form>' +
          '</div>';
        return;
      }

      // Default: #/home
      const t = state.temple;
      const tId = t ? (t.legacyId || t._articleId.replace('nl_temple_', '')) : 'origin';
      app.innerHTML =
        '<section class="hero">' +
          '<div class="hero-tag">耒阳 · 鹿岐峰</div>' +
          '<h1' + editAttr('nl_temple', tId, 'title', '寺院主标题') + '>' + esc(t ? t.title : '南岭禅寺山门缘起') + '</h1>' +
          '<p' + editAttr('nl_temple', tId, 'summary', '寺院简介') + '>' + esc(t ? t.summary : '教宗天台 · 行归净土，道风清净。') + '</p>' +
        '</section>' +
        '<section class="merit-banner" aria-label="弘法利生与点灯祈福入口">' +
          '<div class="merit-banner-head">' +
            '<div>' +
              '<div class="merit-banner-kicker">在线祈福 · 室内平板扫码</div>' +
              '<div class="merit-banner-title">弘法利生 · 点灯祈福</div>' +
              '<p class="merit-banner-sub">燃灯供佛、建寺安僧、供斋香油与功德箱随喜</p>' +
            '</div>' +
            '<a class="merit-go-btn" href="/merit/">进入大厅 →</a>' +
          '</div>' +
          '<div class="merit-quick-row">' +
            '<a class="merit-quick-link" href="/merit/?project=diandeng">点灯祈福</a>' +
            '<a class="merit-quick-link" href="/merit/?project=jiansi">建寺安僧</a>' +
            '<a class="merit-quick-link" href="/merit/?project=gongzhai">供斋香油</a>' +
            '<a class="merit-quick-link" href="/merit/?project=gongdexiang">随喜功德</a>' +
          '</div>' +
        '</section>' +
        '<div class="section-head">' +
          '<span class="section-title">正在进行的报名（' + state.signups.length + '）</span>' +
          '<button type="button" class="section-more" data-go="#/list/nl_event">全部报名 →</button>' +
        '</div>' +
        (state.signups.length
          ? state.signups.slice(0, 2).map(renderSignupWidget).join('')
          : '<div class="empty">当前暂无展示中的报名事项</div>') +
        '<div class="section-head">' +
          '<span class="section-title">法讯要闻</span>' +
          '<button type="button" class="section-more" data-go="#/news">更多法讯 →</button>' +
        '</div>' +
        state.articles.slice(0, 3).map(renderArticleCard).join('') +
        '<div class="section-head">' +
          '<span class="section-title">殿堂巡礼</span>' +
          '<button type="button" class="section-more" data-go="#/hall">全部殿堂 →</button>' +
        '</div>' +
        state.halls.slice(0, 2).map(renderArticleCard).join('');
    }

    // Event delegation
    document.addEventListener('click', function (e) {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;

      // Visual edit selection intercepts clicks on editable elements (unless clicking form/button controls)
      if (isEdit && !target.closest('button,input,select,textarea,form,.signup-card')) {
        const editable = target.closest('[data-edit-kind]');
        if (editable) {
          e.preventDefault();
          e.stopPropagation();
          document.querySelectorAll('.is-selected').forEach(function (el) { el.classList.remove('is-selected'); });
          editable.classList.add('is-selected');
          window.parent.postMessage({
            source: 'nl-h5-edit',
            type: 'select',
            kind: editable.getAttribute('data-edit-kind'),
            id: editable.getAttribute('data-edit-id'),
            field: editable.getAttribute('data-edit-field'),
            label: editable.getAttribute('data-edit-label'),
            route: state.route,
          }, '*');
          return;
        }
      }

      const roleBtn = target.closest('[data-pick-role]');
      if (roleBtn) {
        const actId = roleBtn.getAttribute('data-pick-role');
        state.selectedRoles[actId] = roleBtn.getAttribute('data-role');
        render();
        return;
      }

      const toggleBtn = target.closest('[data-toggle-signup]');
      if (toggleBtn) {
        const actId = toggleBtn.getAttribute('data-toggle-signup');
        state.expandedSignupId = state.expandedSignupId === actId ? null : actId;
        render();
        return;
      }

      const tab = target.closest('[data-route]');
      if (tab) {
        state.route = tab.getAttribute('data-route');
        location.hash = state.route;
        render();
        return;
      }

      const goBtn = target.closest('[data-go]');
      if (goBtn) {
        state.route = goBtn.getAttribute('data-go');
        location.hash = state.route;
        render();
        return;
      }

      const detailCard = target.closest('[data-open-detail]');
      if (detailCard) {
        const pair = detailCard.getAttribute('data-open-detail').split(':');
        state.route = '#/detail/' + pair[0] + '/' + pair.slice(1).join(':');
        location.hash = state.route;
        render();
      }
    });

    document.addEventListener('submit', async function (e) {
      const form = e.target;
      if (!(form instanceof HTMLFormElement)) return;
      e.preventDefault();

      if (form.id === 'checkinSelfForm') {
        const fd = new FormData(form);
        const actId = String(fd.get('activityId') || '');
        const code = String(fd.get('code') || '');
        const box = document.getElementById('checkinSelfMsg');
        const r = await fetch('/api/public/signups/' + encodeURIComponent(actId) + '/checkin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: code }),
        });
        const j = await r.json();
        if (j.ok) {
          box.innerHTML = '<div class="result-box">签到成功：' + esc(j.data.name) + '（' + esc(j.data.roleLabel) + ' · ' + esc(j.data.checkinCode) + '）</div>';
          loadData();
        } else {
          box.innerHTML = '<div class="result-box err">' + esc(j.error || '签到失败') + '</div>';
        }
        return;
      }

      const actId = form.getAttribute('data-signup-form');
      if (!actId) return;
      const fd = new FormData(form);
      const act = state.signups.find(function (x) { return x.id === actId; });
      const roleLabel = state.selectedRoles[actId] || (act && act.participantRoles && act.participantRoles[0]) || '信众';
      const r = await fetch('/api/public/signups/' + encodeURIComponent(actId) + '/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: fd.get('name'),
          phone: fd.get('phone'),
          roleLabel: roleLabel,
          attendeeCount: Number(fd.get('attendeeCount') || 1),
          note: fd.get('note'),
        }),
      });
      const j = await r.json();
      if (j.ok) {
        const reg = j.data.registration;
        const isWait = reg.status === 'waitlisted';
        state.submitResults[actId] = {
          kind: isWait ? 'warn' : '',
          html: (isWait
            ? '正选名额已满，您已进入<b>候补名单第 ' + esc(j.data.waitlistRank) + ' 位</b>（有空缺将自动转正）。'
            : '报名成功！请凭下方核销码到现场签到：') +
            '<br/><span class="code-pill">' + esc(reg.checkinCode) + '</span>',
        };
        state.expandedSignupId = null;
        await loadData();
      } else {
        state.submitResults[actId] = { kind: 'err', html: esc(j.error || '提交失败') };
        render();
      }
    });

    // Listen for messages from /admin/nl/simulator
    window.addEventListener('message', function (e) {
      const d = e.data;
      if (!d || d.source !== 'nl-simulator') return;
      if (d.type === 'route' && d.route) {
        state.route = d.route;
        location.hash = d.route;
        render();
      } else if (d.type === 'reload') {
        loadData();
      } else if (d.type === 'clear') {
        document.querySelectorAll('.is-selected').forEach(function (el) { el.classList.remove('is-selected'); });
      }
    });

    loadData().then(function () {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'nl-h5-edit', type: 'ready' }, '*');
      }
    });
  })();
  </script>
</body>
</html>`
}

export function renderArticlePreviewHtml(_store: MemoryStore): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>南岭禅寺 · 文章预览</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif SC", sans-serif; background: #F7F4EF; color: #2B2320; }
    .wrap { max-width: 720px; margin: 24px auto; padding: 28px 26px; background: #FFFDF9; border: 1px solid #E4DACD; border-radius: 14px; }
    .kicker { font-size: 12px; color: #B31722; letter-spacing: 0.1em; }
    h1 { margin: 6px 0 10px; font-family: "Songti SC", serif; font-size: 24px; }
    .summary { color: #6D5F54; font-size: 14px; padding-bottom: 14px; border-bottom: 1px solid #EDE5D9; }
    .content { margin: 18px 0; white-space: pre-wrap; line-height: 1.85; font-size: 15px; }
    .embed-box { margin: 20px 0; padding: 16px 18px; border: 1.5px solid #DFC7A7; background: #FFFBF4; border-radius: 12px; }
    .embed-title { font-size: 16px; font-weight: 700; margin: 4px 0 8px; }
    .embed-meta { font-size: 13px; color: #5C4F45; line-height: 1.8; }
    .embed-link { display: inline-block; margin-top: 10px; padding: 8px 16px; border-radius: 8px; background: #B31722; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap" id="root">加载中…</div>
  <script>
  (async function() {
    const sp = new URLSearchParams(location.search);
    const kind = sp.get('kind') || 'nl_article';
    const rawId = sp.get('id') || '';
    const id = rawId.startsWith(kind + '_') ? rawId.slice(kind.length + 1) : rawId;
    const esc = (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    try {
      const [aRes, sRes] = await Promise.all([
        fetch('/zb/api/v2/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id)).then(r => r.json()),
        fetch('/api/public/articles/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id) + '/signups').then(r => r.json()),
      ]);
      if (!aRes.ok) throw new Error(aRes.error || '未找到文章');
      const a = aRes.data;
      const signups = sRes.ok ? (sRes.data || []) : [];
      const card = (act) => '<div class="embed-box">' +
        '<div class="kicker">文章内嵌报名（展示有效期内可见）</div>' +
        '<div class="embed-title">' + esc(act.title) + '</div>' +
        '<div class="embed-meta">' +
          '<div>时间：' + esc(act.timeNote || act.startAt) + '</div>' +
          '<div>地点：' + esc(act.location) + '</div>' +
          '<div>参与身份：' + esc((act.participantRoles || []).join(' / ')) + '</div>' +
          '<div>名额：' + (act.capacity > 0 ? act.stats.confirmedCount + ' / ' + act.capacity + ' 人（候补 ' + act.stats.waitlistedCount + ' 人）' : '不限额') + '</div>' +
        '</div>' +
        '<a class="embed-link" href="/H5/#/detail/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id) + '">前往 H5 填写报名 →</a>' +
      '</div>';
      const used = new Set();
      let html = esc(a.content || '').replace(/\\[\\[signup:([a-zA-Z0-9_-]+)\\]\\]/g, (_, sid) => {
        const hit = signups.find(x => x.id === sid);
        if (!hit) return '';
        used.add(sid);
        return card(hit);
      });
      const tail = signups.filter(x => !used.has(x.id)).map(card).join('');
      document.getElementById('root').innerHTML =
        '<div class="kicker">南岭禅寺 · 正文预览</div>' +
        '<h1>' + esc(a.title) + '</h1>' +
        '<div class="summary">' + esc(a.summary || '') + '</div>' +
        '<div class="content">' + html + '</div>' + tail;
    } catch (e) {
      document.getElementById('root').innerHTML = '<p>加载失败：' + esc(e.message) + '</p>';
    }
  })();
  </script>
</body>
</html>`
}
