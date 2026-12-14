/* ============================================================
   版本更新检测（v1.14.0 #2）
   - 启动后异步查一次 GitHub releases/latest，不阻塞界面
   - 侧栏版本号变成可点的更新徽标；「关于」页有检查入口
   - 网络请求全在主进程（渲染进程 CSP 只允许 self / folio-file:）
   ============================================================ */
(function () {
  'use strict';

  const { t } = I18N;
  const U = window.U;

  const state = {
    checking: false,
    /* last: 最近一次检测结果（主进程返回的原始对象） */
    last: null,
    dismissed: '',   // 用户点过「稍后」的版本号，同版本不再重复弹
  };

  function q(id) { return document.getElementById(id); }

  /* ---------- 界面同步 ---------- */

  /** 侧栏版本徽标：只在「有新版」时变成可点的高亮态 */
  function syncBadge() {
    const btn = q('appVersion');
    if (!btn) return;
    const sys = S.state.sys || {};
    const cur = sys.version || '0.0.0';
    const r = state.last;
    const has = !!(r && r.ok && r.hasUpdate);

    btn.textContent = has ? `v${cur} → v${r.latest}` : `v${cur}`;
    btn.classList.toggle('has-update', has);
    btn.title = has
      ? t('set.update.badgeTip', { v: r.latest })
      : t('set.update.badgeTipNone');
    /* 没新版时它只是个静态标签，别让它有按钮手感 */
    btn.setAttribute('aria-disabled', has ? 'false' : 'true');
  }

  /** 「关于」页那一行的状态文字与按钮 */
  function syncRow() {
    const txt = q('updState');
    const go = q('updGo');
    const chk = q('updCheck');
    if (!txt) return;

    if (state.checking) {
      txt.textContent = t('set.update.checking');
      if (go) go.classList.add('hide');
      if (chk) chk.disabled = true;
      return;
    }
    if (chk) chk.disabled = false;

    const r = state.last;
    if (!r) {
      txt.textContent = t('set.update.idle');
      if (go) go.classList.add('hide');
      return;
    }
    if (!r.ok) {
      txt.textContent = r.reason === 'rateLimit'
        ? t('set.update.rateLimit')
        : r.reason === 'noRelease'
          ? t('set.update.noRelease')
          : t('set.update.failed');
      if (go) go.classList.add('hide');
      return;
    }
    if (r.hasUpdate) {
      txt.textContent = t('set.update.available', { cur: r.current, latest: r.latest });
      if (go) {
        go.classList.remove('hide');
        go.dataset.url = r.downloadUrl || r.pageUrl || '';
      }
    } else {
      txt.textContent = t('set.update.latest', { v: r.current });
      if (go) go.classList.add('hide');
    }
  }

  /* ---------- 检测 ---------- */

  async function check(force) {
    if (state.checking) return state.last;
    state.checking = true;
    syncRow();
    try {
      const r = await window.folio.checkUpdate(!!force);
      /* 所有 IPC 都包了一层 { ok, data }，取 data 才是真正的结果 */
      state.last = (r && r.data) || r || null;
    } catch (e) {
      state.last = { ok: false, reason: 'network', error: String(e && e.message || e) };
    } finally {
      state.checking = false;
    }
    syncBadge();
    syncRow();
    return state.last;
  }

  /**
   * 自动检测。刻意延后几秒：启动瞬间要并行做书库加载、字体加载、
   * 首页统计，这时候再发一个网络请求会拖慢首屏 —— 用户感知不到少这 2 秒，
   * 但一定感知得到冷启动变慢。
   */
  function autoCheck(delay) {
    const cfg = S.state.settings || {};
    /* 用户可以在设置里关掉自动检查，尊重这个开关 */
    if (cfg.autoCheckUpdate === false) return;
    setTimeout(() => { check(false); }, typeof delay === 'number' ? delay : 2600);
  }

  /* ---------- 事件 ---------- */

  function bind() {
    const btn = q('appVersion');
    btn && btn.addEventListener('click', async () => {
      /*
       * 有新版：直接去下载页（这是用户点它的唯一动机）；
       * 没新版：顺手当「检查更新」用，并跳到关于页给他看结果。
       */
      const r = state.last;
      if (r && r.ok && r.hasUpdate) {
        window.folio.openUpdate(r.downloadUrl || r.pageUrl);
        return;
      }
      check(true);
      if (window.App && App.goto) App.goto('settings');
    });

    const chk = q('updCheck');
    chk && chk.addEventListener('click', () => check(true));

    const go = q('updGo');
    go && go.addEventListener('click', () => {
      const u = go.dataset.url || (state.last && (state.last.downloadUrl || state.last.pageUrl)) || '';
      if (u) window.folio.openUpdate(u);
    });

    /* 自动检查开关 */
    const sw = q('updAuto');
    sw && sw.addEventListener('click', () => {
      const next = S.state.settings.autoCheckUpdate === false;
      S.state.settings.autoCheckUpdate = next;
      S.saveSettings();
      syncAuto();
      if (next) check(true);
    });
  }

  /** 开关的选中态 */
  function syncAuto() {
    const sw = q('updAuto');
    if (!sw) return;
    sw.classList.toggle('on', S.state.settings.autoCheckUpdate !== false);
  }

  window.UPD = {
    init() {
      bind();
      syncBadge();
      syncRow();
      syncAuto();
      autoCheck();
    },
    check,
    /* 供验证脚本与调试用 */
    state: () => state,
    _syncBadge: syncBadge,
    _syncRow: syncRow,
    _syncAuto: syncAuto,
    _cmp: (a, b) => {
      /* 主进程里已经比过一次，这里留一个前端可测的同一套逻辑 */
      const norm = (v) => String(v || '').replace(/^v/i, '').split(/[.\-+]/)
        .map((x) => parseInt(x, 10)).map((x) => (isFinite(x) ? x : 0));
      const A = norm(a), B = norm(b);
      const n = Math.max(A.length, B.length);
      for (let i = 0; i < n; i++) {
        const x = A[i] || 0, y = B[i] || 0;
        if (x > y) return 1;
        if (x < y) return -1;
      }
      return 0;
    },
  };
})();
