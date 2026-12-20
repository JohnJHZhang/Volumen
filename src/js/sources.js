/* Folio — 书源管理：导入、删减、检测、在线搜索与下载 */
(function () {
  'use strict';
  const { $, $$, el, esc, t } = U;
  const SRC = {
    pending: [], picked: new Set(), results: [], scope: 'all', detail: null,
    filterText: '', filterState: 'all', loginId: null,
    /* v1.6.0：书源模块改为两级目录，pane 取值 hub（一级） / list（二级） */
    pane: 'hub',
    /* v1.7.0：最近一次检索/校验里失败的书源，用于在结果区提示 */
    failed: [],
  };

  /*
   * v1.18.1（#1）：登录面板挂在书源行下方后就成了 #srcList 的子节点，
   * 而 SRC.render() 会重写 list.innerHTML —— 面板会被一起冲掉，
   * 此后 $('#srcPanelLogin') 再也取不到。这里留一份元素引用，
   * 列表重建后靠它把面板重新挂回去。
   */
  let loginPanelEl = null;
  function loginPanel() {
    if (loginPanelEl && loginPanelEl.isConnected) return loginPanelEl;
    const cur = $('#srcPanelLogin');
    if (cur) loginPanelEl = cur;
    return loginPanelEl;
  }

  /** 一级 / 二级目录切换；书源模块重进时保持用户上次所在层级 */
  function showPane(which) {
    SRC.pane = which === 'list' ? 'list' : 'hub';
    const hub = $('#srcHub');
    const pane = $('#srcPaneList');
    const subPane = $('#srcPaneSub');
    if (hub) hub.classList.toggle('hide', SRC.pane !== 'hub');
    if (pane) pane.classList.toggle('on', SRC.pane === 'list');
    /*
     * v1.10.0（#2）：功能管理各模块有了自己的二级页 #srcPaneSub，
     * 与「已导入书源」的二级页平级。切到其中任一页时，
     * 另一页必须收起，否则会出现两块内容叠在一起。
     */
    if (subPane && SRC.pane !== 'sub') {
      subPane.classList.remove('on');
      if (window.TOOLS) TOOLS.sub = null;
    }
    const title = $('#viewTitle');
    if (title) title.textContent = t(SRC.pane === 'hub' ? 'src.title' : 'src.list');
    const meta = $('#viewMeta');
    if (meta) {
      const arr = sources();
      meta.textContent = SRC.pane === 'hub'
        ? t('src.count', { n: arr.length })
        : t('src.count', { n: arr.length }) + ' · ' +
          t('src.enabledCount', { n: arr.filter((s) => s.enabled !== false).length });
    }
    // v1.8.0：Z-Library / 平台导入这两个面板现在挂在**一级目录**下，
    // 进入一级时收起，只有点对应卡片才展开，避免一进来就是一大片表单。
    syncHubPanes();
    // 进入二级目录时滚动回顶部，避免带着一级的滚动位置
    const host = $('#view-sources');
    if (host && SRC.pane === 'list') host.scrollTop = 0;
  }
  SRC.showPane = showPane;

  /**
   * 一级目录里的两个可展开面板（Z-Library / 其他平台导入）。
   * only 为 null 时全部收起；给 'zlib' / 'platform' 则只展开对应那块。
   */
  function syncHubPanes(only) {
    /*
     * v1.9.0：一级页的展开面板从 2 块扩到 5 块（多了导出 / 书签 / 格式转换）。
     * 统一交给 TOOLS.showPanel 处理，这里只保留旧接口以兼容既有调用方，
     * 避免两处各存一份展开状态、互相把对方的面板关掉。
     *
     * v1.10.0（#2）：showPanel 现在负责「一级页 / 二级页」的整体切换，
     * 所以只有在真正停在一级页时才转交给它——否则从二级页返回一级
     * 或进入二级页时，会被它把 #srcHub 重新显示出来。
     */
    if (SRC.pane === 'hub' && window.TOOLS && TOOLS.showPanel) { TOOLS.showPanel(only || null); return; }
    if (SRC.pane !== 'hub') return;
    const z = $('#srcPanelZlib');
    const p = $('#srcPanelImport');
    if (z) z.classList.toggle('on', only === 'zlib');
    if (p) p.classList.toggle('on', only === 'platform');
    const cards = { hubZlib: 'zlib', hubPlatform: 'platform' };
    for (const id of Object.keys(cards)) {
      const n = $('#' + id);
      if (n) n.classList.toggle('expanded', only === cards[id]);
    }
  }
  SRC.syncHubPanes = syncHubPanes;

  function sources() { return S.state.index.sources || []; }

  /**
   * v1.15.0（#1）：按结果的来源标识精确找回书源。
   *
   * 库里 998 个源有 73 组重名（「蚂蚁阅读」4 个域名、「酷我小说」4 个），
   * 其中 57 组目录规则、71 组搜索规则互不相同。老代码用 `s.name ===` 反查，
   * 只会拿到同名里的第一个 —— 结果来自 A、规则却用 B，目录抓不到，
   * 「加入书架」就报「没有找到结果」。
   *
   * 优先级：id（库内唯一）> url（站点根，精确）> 同 host > name 兜底。
   */
  function findSource(ref) {
    const list = sources();
    if (!list.length || !ref) return null;
    const id = ref.sourceId || ref.id || '';
    if (id) {
      const byId = list.find((s) => s.id === id);
      if (byId) return byId;
    }
    const url = String(ref.sourceUrl || ref.url || ref.sourceKey || '').trim();
    if (url) {
      const byUrl = list.find((s) => String(s.url || '') === url);
      if (byUrl) return byUrl;
      const host = hostOf(url);
      if (host) {
        const byHost = list.find((s) => hostOf(s.url) === host);
        if (byHost) return byHost;
      }
    }
    const name = String(ref.sourceName || ref.name || '').trim();
    if (!name) return null;
    const same = list.filter((s) => s.name === name);
    if (same.length === 1) return same[0];
    if (same.length > 1) {
      /* 重名且无 url 可对：优先取规则完整（有目录列表）的那一个 */
      return same.find((s) => s.toc && s.toc.list) || same[0];
    }
    return null;
  }
  function hostOf(u) {
    try { return new URL(String(u || '')).host.toLowerCase(); } catch (_) { return ''; }
  }
  SRC.findSource = findSource;

  /** 在线检索的统一出口：默认直连主进程，冒烟测试可替换 SRC._search */
  function runSearch(source, keyword) {
    const fn = SRC._search || ((src, kw) => window.folio.searchSource(src, kw, 1));
    return fn(source, keyword);
  }
  SRC.sources = sources;

  /* ---- v1.7.0：搜索策略（精准/模糊 + 并发线程数） ---- */
  function searchCfg() {
    const st = S.state.settings;
    if (!st.sourceSearch || typeof st.sourceSearch !== 'object') {
      st.sourceSearch = { mode: 'fuzzy', concurrency: 96, timeout: 4000, budget: 30000 };
    }
    const c = st.sourceSearch;
    if (c.mode !== 'exact' && c.mode !== 'fuzzy') c.mode = 'fuzzy';
    const n = Number(c.concurrency);
    /*
     * v1.8.1：并发默认 6 → 96，上限 12 → 96。
     * 用户实际有 519 个启用书源，12 并发下整轮只能覆盖 30%，
     * 「支持全部书源」就成了空话。实测 80~96 并发下整轮十余秒可扫完全部。
     * 提高并发不会给单一站点加压——每个请求打的是不同域名。
     *
     * v1.10.0（#9）：上限 96 → 256。界面档位已扩到 2/4/8/16/32/64/128/256，
     * 如果这里还卡 96，用户选 128 或 256 会被静默截回 96，等于档位白加。
     */
    c.concurrency = Number.isFinite(n) ? Math.max(1, Math.min(256, Math.round(n))) : 96;
    /*
     * v1.8.1：单源超时与整轮预算。
     * 之前单源 20s，500 多个源里几十个卡死的就能把一轮拖到十几分钟，
     * 用户看到的是长时间「检索中」+ 零星几条结果，误以为只搜了几个源。
     * 实测耗时分布：69% 在 4s 内返回，4~8s 区间几乎为空，其余全卡到超时，
     * 所以单源 4s 已足够区分活源与死源，不会误杀。
     */
    const to = Number(c.timeout);
    c.timeout = Number.isFinite(to) && to >= 3000 ? Math.min(60000, Math.round(to)) : 4000;
    const bg = Number(c.budget);
    /* v1.8.1：预算 25s → 30s。96 并发下 519 个源约 5.4 轮 × 4s ≈ 22s 覆盖完，
     * 30s 留出余量。设 0 表示不限时。 */
    c.budget = c.budget === 0 ? 0 : (Number.isFinite(bg) && bg >= 5000 ? Math.min(300000, Math.round(bg)) : 30000);
    return c;
  }
  SRC.searchCfg = searchCfg;

  /** 并发检索入口：优先走主进程的 searchMany（带聚合与排序），拿不到就退回逐源并发 */
  async function searchPool(pool, kw, opts) {
    opts = opts || {};
    const cfg = searchCfg();
    // SRC._search 被替换（冒烟测试打桩）时不能用 searchMany，
    // 否则桩函数不生效、真的去打网络；此时统一走逐源路径。
    const many = SRC._searchMany || (SRC._search ? null : window.folio.searchMany);
    if (typeof many === 'function') {
      const r = await many(pool, kw, {
        mode: opts.mode || cfg.mode,
        concurrency: opts.concurrency || cfg.concurrency,
        // v1.8.1：单源超时 4s、总预算 30s——见 searchCfg 里的实测说明
        timeout: cfg.timeout || 4000,
        budget: cfg.budget == null ? 30000 : cfg.budget,
      });
      if (r && r.ok) {
        const d = r.data || {};
        return {
          items: d.items || [],
          failed: d.failed || [],
          aborted: !!d.aborted,
          scanned: d.scanned || 0,
        };
      }
      // 主进程报错时退化到逐源模式，保证「至少能搜」
    }
    const settled = await Promise.all(pool.map(async (s) => {
      try {
        const r = await runSearch(s, kw);
        return { items: r && r.ok && Array.isArray(r.data) ? r.data : [], name: s.name };
      } catch (e) {
        return { items: [], name: s.name, reason: e.message || String(e) };
      }
    }));
    const failed = settled.filter((x) => x.reason)
      .map((x) => ({ sourceName: x.name, reason: x.reason }));
    const items = settled.flatMap((x) => x.items);
    items.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
    return { items, failed, aborted: false, scanned: pool.length };
  }
  SRC.searchPool = searchPool;

  /** 按当前筛选条件过滤书源（名称 / 地址 / 启用状态 / 登录状态） */
  function visibleSources() {
    const q = SRC.filterText.trim().toLowerCase();
    return sources().filter((s) => {
      if (q) {
        const hay = `${s.name || ''} ${s.url || ''} ${s.group || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const st = SRC.filterState;
      if (st === 'on' && s.enabled === false) return false;
      if (st === 'off' && s.enabled !== false) return false;
      if (st === 'auth' && !(s.auth && s.auth.loggedIn)) return false;
      return true;
    });
  }

  /**
   * v1.18.0（#1）：置顶排序。
   * 置顶项永远排在最前，置顶内部按「置顶时间倒序」（后置顶的在最上面）；
   * 未置顶项保持原顺序 —— 用稳定排序，不改变用户已有的书源次序。
   * 这条排序同时作用于书源列表与在线搜索的书源池，两处顺序一致。
   */
  function sortByPinned(list) {
    const arr = (list || []).slice();
    arr.sort((a, b) => {
      const pa = !!(a && a.pinned), pb = !!(b && b.pinned);
      if (pa !== pb) return pa ? -1 : 1;
      if (pa && pb) return (Number(b.pinnedAt) || 0) - (Number(a.pinnedAt) || 0);
      return 0;
    });
    return arr;
  }
  SRC.sortByPinned = sortByPinned;

  /**
   * 书源可搜索性判定：必须同时有**搜索地址**和**列表规则**，缺一不可。
   * 只看 `Object.keys(search).length` 是不够的 —— 只写了字段规则（name/link）
   * 而没写 searchUrl 的书源，键数照样非零，导入后一搜索就报「缺少搜索地址」。
   * 预览与列表都靠它把搜不了的书源显式标出来，避免用户导入完才发现。
   */
  function searchState(s) {
    const r = (s && s.search) || {};
    const hasUrl = !!(r.url || r.searchUrl);
    const hasList = !!(r.list || r.bookList);
    if (hasUrl && hasList) return { ok: true, key: 'src.rule', tip: '' };
    if (hasUrl && !hasList) return { ok: false, key: 'src.ruleNoList', tip: t('src.ruleNoListTip') };
    if (!hasUrl && hasList) return { ok: false, key: 'src.ruleNoUrl', tip: t('src.ruleNoUrlTip') };
    return { ok: false, key: 'src.ruleNone', tip: t('src.ruleNoneTip') };
  }
  SRC.searchState = searchState;

  /**
   * v1.18.0（#2）：登录地址是不是一段 JS 脚本（Legado 的 loginUrl）。
   * 与主进程 lib/legado-runtime.js 的 isScriptLogin 保持同一判据 ——
   * 渲染层拿它决定「要不要把面板切到账号密码模式、要不要显示 loginUi 字段名」。
   */
  function isScriptLogin(s) {
    const u = String((s && s.login && s.login.url) || '').trim();
    if (!u) return false;
    if (/^https?:\/\//i.test(u)) return false;
    if (u.length > 200) return true;
    return /\bfunction\s+[A-Za-z_$]/.test(u) || /\b(source|cookie|java)\./.test(u);
  }
  SRC.isScriptLogin = isScriptLogin;

  /** 解析 loginUi（JSON 字符串或数组）→ 字段定义列表 */
  function parseLoginUi(s) {
    let raw = s && s.login ? s.login.ui : null;
    if (!raw) raw = s && s.loginUi;
    if (!raw) return [];
    let arr = raw;
    if (typeof raw === 'string') {
      const str = raw.trim();
      if (!str) return [];
      try { arr = JSON.parse(str); } catch (_) { return []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x) => x && typeof x === 'object' && x.name)
      .map((x) => ({
        name: String(x.name),
        type: String(x.type || 'text').toLowerCase(),
        action: x.action ? String(x.action) : '',
      }));
  }
  SRC.parseLoginUi = parseLoginUi;

  /** 从 loginUi 里挑出账号 / 密码两个输入框 */
  function pickCredFields(fields) {
    const list = fields || [];
    const inputs = list.filter((f) => f.type !== 'button');
    const passField = inputs.find((f) => f.type === 'password')
      || inputs.find((f) => /密码|password|pass|pwd/i.test(f.name)) || null;
    const userField = inputs.find((f) => f !== passField && /邮箱|账号|帐号|用户名|手机|email|user|account|mail/i.test(f.name))
      || inputs.find((f) => f !== passField) || null;
    return { userField, passField };
  }
  SRC.pickCredFields = pickCredFields;

  SRC.render = function () {
    const list = $('#srcList');
    const arr = sources();
    /* v1.18.0（#1）：置顶项排最前 */
    const shown = sortByPinned(visibleSources());
    const cntText = t('src.count', { n: arr.length }) +
      (arr.length ? ' · ' + t('src.enabledCount', { n: arr.filter((s) => s.enabled !== false).length }) : '');
    const cnt = $('#srcPaneCount');
    if (cnt) cnt.textContent = cntText;
    // 一级目录卡片上的启用数量
    const hubCnt = $('#hubSrcCount');
    if (hubCnt) hubCnt.textContent = arr.filter((s) => s.enabled !== false).length;
    /* v1.17.0（#4b）：坚果云卡片的 chip 跟着设置走，书源变化时顺手同步一次 */
    if (window.TOOLS && TOOLS.syncJgChip) TOOLS.syncJgChip();
    const cntSrc = $('#cntSrc');
    if (cntSrc) cntSrc.textContent = arr.length;

    /*
     * v1.18.1（#1）：下面要重写 list.innerHTML。如果登录面板此刻还挂在
     * 列表里，冲突之前先把引用攥在手里，重建后再由 placeLoginPanel 挂回去。
     */
    if (!loginPanelEl) loginPanelEl = $('#srcPanelLogin');

    if (!arr.length) {
      list.innerHTML = `<div class="empty" style="padding:34px 20px">
        <div class="art" style="width:56px;height:56px;border-radius:16px">${ICON.globe}</div>
        <p style="font-size:12.5px;color:var(--text-3)">${esc(t('src.empty'))}</p></div>`;
    } else if (!shown.length) {
      list.innerHTML = `<div class="empty" style="padding:30px 20px">
        <p style="font-size:12.5px;color:var(--text-3)">${esc(t('src.filterEmpty'))}</p></div>`;
    } else {
      list.innerHTML = shown.map((s) => {
        const authed = s.auth && s.auth.loggedIn;
        // v1.7.1：缺搜索规则的书源在列表里直接标出来，
        // 不用等搜索失败才发现。以前这种源看起来和正常源没区别。
        const st = searchState(s);
        const ruleChip = st.ok ? '' :
          `<span class="chip warn" style="margin-left:6px;font-size:9.5px"
             title="${esc(st.tip)}">${esc(t(st.key))}</span>`;
        return `
        <div class="src-row ${s.enabled === false ? 'off' : ''}${s.pinned ? ' pinned' : ''}" data-sid="${esc(s.id)}">
          <div class="checkbox ${s.checked ? 'on' : ''}" data-ck="1">${ICON.check}</div>
          <div class="s-mid">
            <div class="s-name">${esc(s.name)}${ruleChip}
              ${authed ? `<span class="chip accent" style="margin-left:6px;font-size:9.5px">${esc(t('src.loggedIn'))}</span>` : ''}
              ${s.pinned ? `<span class="chip accent" style="margin-left:6px;font-size:9.5px">${esc(t('src.pinned'))}</span>` : ''}
            </div>
            <div class="s-url">${esc(s.url)}</div>
          </div>
          <div class="switch ${s.enabled !== false ? 'on' : ''}" data-sw="1" title="${esc(t(s.enabled !== false ? 'src.enabled' : 'src.disabled'))}"></div>
          <button class="icon-btn pin-btn ${s.pinned ? 'on' : ''}" data-pin="1" title="${esc(t(s.pinned ? 'src.unpin' : 'src.pin'))}">${ICON.pin || ICON.star || '★'}</button>
          <button class="btn sm ghost" data-login="1" title="${esc(t('src.login'))}">${esc(t(authed ? 'src.logout' : 'src.login'))}</button>
          <button class="btn sm ghost" data-probe="1">${esc(t('src.probe'))}</button>
          <button class="btn sm ghost" data-diag="1" title="${esc(t('src.diagTip'))}">${esc(t('src.diag'))}</button>
          <button class="icon-btn" data-del="1" title="${esc(t('src.delete'))}">${ICON.trash}</button>
        </div>`;
      }).join('');
    }

    /*
     * v1.11.0（#3）：搜索范围下拉随「搜索书籍」框一起移除。
     * 这里原先往 #srcSearchScope 灌启用中的书源列表，节点没了就只剩空转。
     */
    /*
     * v1.18.1（#1）：登录面板跟随当前登录书源行下方。
     * 列表重建后原来挂在行后面的面板会被 innerHTML 冲掉，这里重新挂一次。
     */
    placeLoginPanel();
    updateDelBtn();
  };

  /**
   * v1.18.1（#1）：把登录面板挂到当前登录书源行（.src-row[data-sid]）的正下方；
   * 没有正在登录的书源、或该行被过滤掉时，放回 #srcList 之后并收起。
   */
  function placeLoginPanel() {
    const panel = loginPanel();
    const list = $('#srcList');
    if (!panel || !list) return;
    const row = SRC.loginId
      ? list.querySelector('.src-row[data-sid="' + String(SRC.loginId).replace(/"/g, '\\"') + '"]')
      : null;
    if (row && row.parentNode === list) {
      if (row.nextSibling !== panel) row.insertAdjacentElement('afterend', panel);
      return;
    }
    /* 行不在当前列表里：面板回到列表后面，并收起，避免挂在错误的行下面 */
    if (panel.parentNode !== list.parentNode || panel.previousSibling !== list) {
      if (list.parentNode) list.parentNode.insertBefore(panel, list.nextSibling);
    }
    if (SRC.loginId) panel.classList.remove('on');
  }

  function updateDelBtn() {
    const picked = sources().filter((s) => s.checked);
    const n = picked.length;
    const btn = $('#srcDelSelected');
    btn.classList.toggle('hide', n === 0);
    btn.textContent = `${t('src.deleteSelected')} (${n})`;
    /*
     * v1.18.0（#1）：批量启用 / 停用 / 置顶按钮与删除按钮同一套显示规则 ——
     * 没勾选就收起来，勾了 n 个就带 (n)。其中「批量启用」只在所选里确实
     * 有停用的书源时出现，「批量停用」只在确实有启用的书源时出现，
     * 避免点了没反应的死按钮。
     */
    const setBtn = (id, key, show) => {
      const b = $(id);
      if (!b) return;
      b.classList.toggle('hide', !show);
      b.textContent = `${t(key)} (${n})`;
    };
    const anyOff = picked.some((s) => s.enabled === false);
    const anyOn = picked.some((s) => s.enabled !== false);
    const anyPinned = picked.some((s) => s.pinned);
    const anyUnpinned = picked.some((s) => !s.pinned);
    setBtn('#srcEnableSelected', 'src.enableSelected', n > 0 && anyOff);
    setBtn('#srcDisableSelected', 'src.disableSelected', n > 0 && anyOn);
    setBtn('#srcPinSelected', 'src.pinSelected', n > 0 && anyUnpinned);
    setBtn('#srcUnpinSelected', 'src.unpinSelected', n > 0 && anyPinned);
  }

  /**
   * 全局「导入 → 导入书源…」的落地位置。
   *
   * v1.11.0（#1）：这里原来调的是 showPane('list')，跳的是「已导入书源」
   * —— 一个只做管理的页面，连导入控件都没有，用户点「导入书源」反被送去
   * 看自己已有的书源列表。改为跳「导入新书源」二级页，并把「从网址导入」
   * 那条表单直接展开、光标落到输入框，点一次就能开始填。
   */
  SRC.focusImport = function () {
    App.goto('sources');
    if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('new');
    /* showPanel('new') 会把三个子面板都收起，这里再把「从网址导入」拉起来 */
    const paste = $('#srcPanelPaste');
    if (paste) paste.classList.remove('on');
    const url = $('#srcPanelUrl');
    if (url) url.classList.add('on');
    setTimeout(() => { const n = $('#srcUrlInput'); if (n) n.focus(); }, 80);
  };

  /* ------- 导入预览 ------- */
  function showPreview(list) {
    SRC.pending = list;
    SRC.picked = new Set(list.map((_, i) => i));
    const box = $('#srcPreviewList');
    box.innerHTML = list.map((s, i) => {
      const st = searchState(s);
      return `
      <div class="src-pick" data-i="${i}">
        <div class="checkbox on" data-ck="1">${ICON.check}</div>
        <div style="flex:1 1 auto;min-width:0">
          <div class="p-name">${esc(s.name)}</div>
          <div class="p-url">${esc(s.url)}</div>
        </div>
        <span class="chip${st.ok ? '' : ' warn'}"${st.tip ? ` title="${esc(st.tip)}"` : ''}>${esc(t(st.key))}</span>
      </div>`;
    }).join('');
    $('#srcPanelPreview').classList.add('on');
    box.querySelectorAll('.src-pick').forEach((n) => {
      n.addEventListener('click', (e) => {
        const i = Number(n.dataset.i);
        if (SRC.picked.has(i)) SRC.picked.delete(i);
        else SRC.picked.add(i);
        n.querySelector('.checkbox').classList.toggle('on', SRC.picked.has(i));
      });
    });
  }

  function doImport(list) {
    const byKey = new Map(sources().map((s) => [s.name + '|' + s.url, s]));
    /*
     * v1.18.1（#2）：同 URL 不同名也算同一个源 —— 书源改过 display name
     * （例如旧库里是「大灰狼聚合5.11.14」、新文件里带 emoji 前缀）时，
     * 按 name+url 判重会把它当成新源，旧条目依旧缺 jsLib，登录还是报
     * host is not defined。补一个按 url 的索引，专门用来补 jsLib / loginUi。
     */
    const byUrl = new Map();
    for (const s of sources()) {
      const u = String(s.url || '');
      if (u && !byUrl.has(u)) byUrl.set(u, s);
    }
    let added = 0, dup = 0, healed = 0;
    for (const s of list) {
      const key = s.name + '|' + s.url;
      let old = byKey.get(key);
      if (!old) {
        /*
         * URL 相同但名字不同：若旧条目缺 jsLib / login.ui 而新文件有，
         * 走「补齐」分支；否则仍按新源处理（两个不同名字的书源可以共存）。
         */
        const sameUrl = byUrl.get(String(s.url || ''));
        if (sameUrl && ((!sameUrl.jsLib && s.jsLib)
          || ((!sameUrl.login || !sameUrl.login.ui) && s.login && s.login.ui))) {
          old = sameUrl;
        }
      }
      if (old) {
        /* v1.7.1：已存在但规则是空的书源要「补规则」，而不是简单跳过。
           1.7.0 导入时把顶层 searchUrl 丢了，这些书源在库里就是 search.url 为空，
           直接判重会让用户永远修不好——只能先删再导。 */
        const before = searchState(old);
        const after = searchState(s);
        /*
         * v1.18.0（#2）：老版本导入的书源没有存 jsLib，重新导入同一份文件时
         * 把 jsLib / loginUi 补上，用户不用先删再导就能修好登录验证。
         */
        let patched = false;
        if (!old.jsLib && s.jsLib) { old.jsLib = s.jsLib; patched = true; }
        if (!old.variable && s.variable) { old.variable = s.variable; patched = true; }
        if ((!old.login || !old.login.ui) && s.login && s.login.ui) {
          old.login = Object.assign({}, old.login || {}, { ui: s.login.ui });
          patched = true;
        }
        if (patched) {
          if (!before.ok && after.ok) {
            old.search = s.search || {};
            old.detail = s.detail || old.detail || {};
            old.toc = s.toc || old.toc || {};
            old.chapter = s.chapter || old.chapter || {};
            old.charset = s.charset || old.charset || '';
            old.weight = Number(s.weight) || old.weight || 0;
            old.login = (s.login && Object.keys(s.login).length) ? s.login : (old.login || {});
            old.healedAt = Date.now();
          }
          healed++;
          continue;
        }
        if (!before.ok && after.ok) {
          old.search = s.search || {};
          old.detail = s.detail || old.detail || {};
          old.toc = s.toc || old.toc || {};
          old.chapter = s.chapter || old.chapter || {};
          old.charset = s.charset || old.charset || '';
          old.weight = Number(s.weight) || old.weight || 0;
          old.login = (s.login && Object.keys(s.login).length) ? s.login : (old.login || {});
          old.healedAt = Date.now();
          healed++;
          continue;
        }
        dup++;
        continue;
      }
      // v1.7.1：charset / weight / login 必须一起存下来。
      // 早先只存四个规则段，GBK 站点导入后编码声明丢失 → 搜索回来全是乱码，
      // 依赖登录态的书源也会因为 login 被丢掉而直接失效。
      /*
       * v1.15.0（#1）：checkKeyWord / bookUrlPattern / enabledExplore / exploreUrl
       * 也一起落库。丢掉 checkKeyWord 的直接后果是「测试」只能瞎猜关键词，
       * 于是几乎每个源点测试都是「检测失败」。
       */
      const row = {
        id: 'src-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: s.name, url: s.url, group: s.group || '',
        comment: s.comment || '',
        enabled: s.enabled !== false,
        charset: s.charset || '',
        weight: Number(s.weight) || 0,
        checkKeyWord: s.checkKeyWord || '',
        bookUrlPattern: s.bookUrlPattern || '',
        enabledExplore: s.enabledExplore !== false,
        exploreUrl: s.exploreUrl || '',
        type: Number(s.type) || 0,
        /* v1.18.0（#2）：jsLib 是登录脚本的公共函数库，丢了登录就永远跑不通 */
        jsLib: s.jsLib || '',
        /* v1.19.1（#1）：书源顶层 variable（线路/搜索源等）要一起落库 */
        variable: s.variable || '',
        search: s.search || {}, detail: s.detail || {},
        toc: s.toc || {}, chapter: s.chapter || {},
        login: s.login || {},
        addedAt: Date.now(),
      };
      S.state.index.sources.push(row);
      byKey.set(key, row);
      added++;
    }
    S.saveNow();
    // 新增书源后旧缓存一律作废，否则同一关键词仍返回导入前的结果
    if (added || healed) clearOnlineCache();
    SRC.render();
    App.refreshCounts();
    $('#srcPanelPreview').classList.remove('on');
    $('#srcPanelUrl').classList.remove('on');
    $('#srcPanelPaste').classList.remove('on');
    /* v1.9.0（#6）：导入成功后收起一级页的导入面板，回到功能管理首页 */
    if (SRC.pane === 'hub' && added && window.TOOLS && TOOLS.showPanel) TOOLS.showPanel(null);
    if (added) UI.toast(t('src.imported', { n: added }));
    if (healed) UI.toast(t('src.healed', { n: healed }));
    if (dup) UI.toast(t('src.dup'));
  }

  SRC.init = function () {
    /* v1.6.0：一级入口 → 二级「已导入书源」 */
    const hubImported = $('#hubImported');
    if (hubImported) {
      hubImported.addEventListener('click', () => {
        showPane('list');
        SRC.render();
      });
    }
    /*
     * v1.10.0（#2）：导入新书源改为跳转二级页，与其它功能模块一致。
     */
    const hubNew = $('#hubNew');
    if (hubNew) {
      hubNew.addEventListener('click', () => {
        if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('new');
        else syncHubPanes('new');
      });
    }
    const paneBack = $('#srcPaneBack');
    if (paneBack) paneBack.addEventListener('click', () => showPane('hub'));

    /* v1.10.0（#2）：Z-Library / 平台导入同样跳转二级页 */
    const hubZlib = $('#hubZlib');
    if (hubZlib) {
      hubZlib.addEventListener('click', () => {
        if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('zlib');
        else syncHubPanes('zlib');
      });
    }
    const hubPlat = $('#hubPlatform');
    if (hubPlat) {
      hubPlat.addEventListener('click', () => {
        if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('platform');
        else syncHubPanes('platform');
        if (window.IMP && IMP.renderPlatforms) IMP.renderPlatforms();
      });
    }

    $('#impUrl').addEventListener('click', () => {
      $('#srcPanelPaste').classList.remove('on');
      $('#srcPanelUrl').classList.toggle('on');
      setTimeout(() => $('#srcUrlInput').focus(), 60);
    });
    $('#impFile').addEventListener('click', async () => {
      const files = await window.folio.pickFiles({
        title: t('src.add.file'),
        filters: [{ name: 'JSON', extensions: ['json', 'txt'] }],
      });
      if (!files || !files.length) return;
      /* 支持一次选多个书源文件，逐个解析后合并成一份预览 */
      const merged = [];
      const errs = [];
      for (const f of files) {
        const r = await window.folio.parseSourceFile(f);
        if (r && r.ok && Array.isArray(r.data)) merged.push(...r.data);
        else errs.push((r && r.error) || t('src.parseFail'));
      }
      if (!merged.length) {
        const msg = errs.length ? errs[0] : t('src.parseFail');
        UI.toast(t('src.failed', { msg }), 'err');
        return;
      }
      if (errs.length) UI.toast(t('src.partial', { n: merged.length, e: errs.length }));
      showPreview(merged);
    });
    $('#impPaste').addEventListener('click', () => {
      $('#srcPanelUrl').classList.remove('on');
      $('#srcPanelPaste').classList.toggle('on');
      setTimeout(() => $('#srcPasteArea').focus(), 60);
    });

    $('#srcUrlFetch').addEventListener('click', async () => {
      const url = $('#srcUrlInput').value.trim();
      if (!url) return;
      const btn = $('#srcUrlFetch');
      btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`;
      const r = await window.folio.parseSourceUrl(url);
      btn.disabled = false; btn.textContent = t('src.fetch');
      if (!r.ok) { UI.toast(t('src.failed', { msg: r.error }), 'err'); return; }
      if (!r.data.length) { UI.toast(t('src.failed', { msg: 'no source found' }), 'err'); return; }
      showPreview(r.data);
    });

    $('#srcPasteParse').addEventListener('click', async () => {
      const txt = $('#srcPasteArea').value.trim();
      if (!txt) return;
      const r = await window.folio.parseSourceText(txt);
      if (!r.ok) { UI.toast(t('src.failed', { msg: r.error }), 'err'); return; }
      showPreview(r.data);
    });

    $('#srcPreviewAll').addEventListener('click', () => {
      const all = SRC.picked.size !== SRC.pending.length;
      SRC.picked = all ? new Set(SRC.pending.map((_, i) => i)) : new Set();
      $$('#srcPreviewList .src-pick').forEach((n) => {
        n.querySelector('.checkbox').classList.toggle('on', SRC.picked.has(Number(n.dataset.i)));
      });
    });
    $('#srcPreviewConfirm').addEventListener('click', () => {
      const list = SRC.pending.filter((_, i) => SRC.picked.has(i));
      if (!list.length) { UI.toast(t('src.selectFirst'), 'err'); return; }
      doImport(list);
    });

    $('#srcSelectAll').addEventListener('click', () => {
      const all = sources().every((s) => s.checked);
      sources().forEach((s) => { s.checked = !all; });
      SRC.render();
    });
    $('#srcDelSelected').addEventListener('click', async () => {
      const ids = new Set(sources().filter((s) => s.checked).map((s) => s.id));
      if (!ids.size) return;
      const ok = await UI.confirm(t('msg.confirmRemove', { n: ids.size }));
      if (!ok) return;
      S.state.index.sources = sources().filter((s) => !ids.has(s.id));
      S.saveNow(); SRC.render(); App.refreshCounts();
    });

    /* v1.18.0（#1）：批量启用 / 停用 / 置顶 / 取消置顶 */
    const batchSet = (fn, tipKey) => {
      const picked = sources().filter((s) => s.checked);
      if (!picked.length) return;
      const n = fn(picked);
      S.saveNow();
      clearOnlineCache();
      SRC.render();
      if (tipKey && n) UI.toast(t(tipKey, { n }));
    };
    const onBatch = (id, fn, tipKey) => {
      const b = $(id);
      if (b) b.addEventListener('click', () => batchSet(fn, tipKey));
    };
    onBatch('#srcEnableSelected', (picked) => {
      let n = 0;
      picked.forEach((s) => { if (s.enabled === false) { s.enabled = true; n++; } });
      return n;
    }, 'src.enabledBatch');
    onBatch('#srcDisableSelected', (picked) => {
      let n = 0;
      picked.forEach((s) => { if (s.enabled !== false) { s.enabled = false; n++; } });
      return n;
    }, 'src.disabledBatch');
    onBatch('#srcPinSelected', (picked) => {
      const now = Date.now();
      let n = 0;
      picked.forEach((s, i) => {
        if (!s.pinned) { s.pinned = true; s.pinnedAt = now + i; n++; }
      });
      return n;
    }, 'src.pinnedBatch');
    onBatch('#srcUnpinSelected', (picked) => {
      let n = 0;
      picked.forEach((s) => { if (s.pinned) { s.pinned = false; delete s.pinnedAt; n++; } });
      return n;
    }, 'src.unpinnedBatch');

    // 行内事件（事件委托）
    $('#srcList').addEventListener('click', async (e) => {
      const row = e.target.closest('.src-row');
      if (!row) return;
      const id = row.dataset.sid;
      const s = sources().find((x) => x.id === id);
      if (!s) return;

      if (e.target.closest('[data-ck]')) {
        s.checked = !s.checked;
        row.querySelector('.checkbox').classList.toggle('on', s.checked);
        updateDelBtn();
        return;
      }
      if (e.target.closest('[data-sw]')) {
        s.enabled = s.enabled === false;
        row.querySelector('.switch').classList.toggle('on', s.enabled !== false);
        row.classList.toggle('off', s.enabled === false);
        S.saveNow(); SRC.render(); return;
      }
      /* v1.18.0（#1）：行内置顶 / 取消置顶 */
      if (e.target.closest('[data-pin]')) {
        if (s.pinned) {
          s.pinned = false;
          delete s.pinnedAt;
        } else {
          s.pinned = true;
          s.pinnedAt = Date.now();
        }
        S.saveNow();
        clearOnlineCache();
        SRC.render();
        UI.toast(t(s.pinned ? 'src.pinnedOne' : 'src.unpinnedOne', { name: s.name }));
        return;
      }
      if (e.target.closest('[data-del]')) {
        s.checked = false;
        S.state.index.sources = sources().filter((x) => x.id !== id);
        S.saveNow(); SRC.render(); App.refreshCounts(); return;
      }
      if (e.target.closest('[data-login]')) {
        const authed = s.auth && s.auth.loggedIn;
        if (authed) {
          // 已登录时按钮为「退出登录」，直接清理
          delete s.auth;
          S.saveNow(); SRC.render();
          UI.toast(t('src.logoutDone'));
        } else {
          openLogin(id);
        }
        return;
      }
      const probeBtn = e.target.closest('[data-probe]');
      if (probeBtn) {
        probeBtn.disabled = true;
        const old = probeBtn.textContent;
        probeBtn.innerHTML = `<span class="spinner"></span>`;
        const r = await window.folio.probeSource(s);
        probeBtn.disabled = false;
        if (r.ok && r.data.ok) {
          probeBtn.textContent = t('src.probeOk', { n: r.data.count });
          /*
           * v1.15.0（#1）：命中时把「用了哪个词」说出来。
           * 用户往往不知道探测词是什么，看到「OK · 3」也会疑惑是不是随便凑的。
           */
          UI.toast(t('src.probeOkKw', { n: r.data.count, kw: r.data.keyword || '' }));
        } else {
          probeBtn.textContent = old;
          const d = r.data || {};
          /*
           * 老代码固定拼「检测失败 · {reason}」。现在我们能分辨两种情形：
           *   - reasonKey=empty：站点能打开，只是一组探测词都没命中
           *     → 说清试了哪些词，提示可以手动指定关键词再测
           *   - 其它：真正的请求/规则错误，原样带出
           */
          if (d.reasonKey === 'empty') {
            UI.toast(t('src.probeEmpty', { kws: (d.tried || []).join(' / ') }), 'err');
          } else {
            UI.toast(t('src.probeFail') + ' · ' + (d.reason || r.error || ''), 'err');
          }
        }
        setTimeout(() => { probeBtn.textContent = t('src.probe'); }, 4000);
        return;
      }

      /*
       * v1.17.1（#2）：抓取诊断。
       *
       * 需求里的「快速排查并修复该书源」要做成一键：拿书源首页跑
       * ① 会话预热 ② 桌面 UA ③ 手机 UA ④ WebView 渲染 四条通道，
       * 每条都给出状态码 / 大小 / 是否空壳，最后直接告诉用户该改什么。
       * 用户不必再去猜「到底是反爬还是规则写错」。
       */
      const diagBtn = e.target.closest('[data-diag]');
      if (diagBtn) {
        const home = String(s.url || '').replace(/\/+$/, '') + '/';
        diagBtn.disabled = true;
        diagBtn.innerHTML = `<span class="spinner"></span>`;
        let r;
        try {
          r = await window.folio.webDiagnose(home, {});
        } catch (err) {
          r = { ok: false, error: err.message };
        }
        diagBtn.disabled = false;
        diagBtn.textContent = t('src.diag');
        const d = (r && r.data) || {};
        if (!r || r.ok === false || !d.steps) {
          UI.toast(t('src.diagFail') + ' · ' + ((r && r.error) || ''), 'err');
          return;
        }
        const lines = d.steps.map((st) => {
          const name = t('src.diag.' + String(st.step).replace(':', '_')) || st.step;
          return `${st.ok ? '✓' : '✗'} ${name}：${st.detail}`;
        });
        if (d.advice) lines.push('', d.advice);
        /* 结论直接给到用户，不让他去翻日志 */
        UI.toast(d.recommend === 'webview'
          ? t('src.diagNeedWebView')
          : (d.recommend === 'http' ? t('src.diagHttpOk') : t('src.diagAllFail')),
          d.recommend ? '' : 'err');
        /* 详细四通道结果放进菜单，可读性比塞进 toast 好 */
        UI.menuAt({ x: e.clientX, y: e.clientY }, lines.map((tx) => ({
          label: tx, onClick: () => {
            if (navigator.clipboard) navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
            UI.toast(t('src.diagCopied'));
          },
        })));
      }
    });

    /*
     * v1.11.0（#3）：本页的「搜索书籍」框已移除。
     * 搜索统一走左侧「搜索」模块（aggregate 全部书源），
     * 书源页只做管理。随之去掉 doSearch / #srcSearchBtn /
     * #srcSearchInput / #srcResults 的全部绑定与 renderResults 调用，
     * 避免留下一堆指向不存在节点的空引用。
     */

    /* v1.6.0：搜索模块里的在线书源结果 —— 点击进详情，下载按钮直接入架 */
    const onlineBody = $('#onlineBody');
    if (onlineBody) {
      onlineBody.addEventListener('click', (e) => {
        const dl = e.target.closest('[data-osdl]');
        if (dl) {
          const i = Number(dl.dataset.osdl);
          download(ONLINE.items[i], dl);
          return;
        }
        const card = e.target.closest('[data-os]');
        if (card) showDetail(ONLINE.items[Number(card.dataset.os)], { host: onlineBody, from: 'online' });
      });
    }
    const osMore = $('#osMore');
    if (osMore) {
      osMore.addEventListener('click', () => {
        ONLINE.shown += 40;
        renderOnline();
      });
    }

    /* ---- 筛选 ---- */
    const fin = $('#srcFilterInput');
    if (fin) {
      fin.addEventListener('input', () => {
        SRC.filterText = fin.value;
        SRC.render();
      });
    }
    const fsel = $('#srcFilterState');
    if (fsel) {
      fsel.addEventListener('change', () => {
        SRC.filterState = fsel.value;
        SRC.render();
      });
    }
    const fclr = $('#srcFilterClear');
    if (fclr) {
      fclr.addEventListener('click', () => {
        SRC.filterText = '';
        SRC.filterState = 'all';
        if (fin) fin.value = '';
        if (fsel) fsel.value = 'all';
        SRC.render();
      });
    }

    /* ---- 登录面板 ---- */
    const lmSeg = $('#loginModeSeg');
    if (lmSeg) {
      lmSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        $$('button', lmSeg).forEach((x) => x.classList.toggle('on', x === b));
        const mode = b.dataset.lm;
        $$('.src-login-form').forEach((f) => f.classList.toggle('hide', f.dataset.mode !== mode));
      });
    }

    const loginVerify = $('#loginVerify');
    if (loginVerify) {
      loginVerify.addEventListener('click', async () => {
        const s = sources().find((x) => x.id === SRC.loginId);
        if (!s) return;
        const mode = ($('#loginModeSeg .on') || {}).dataset
          ? $('#loginModeSeg .on').dataset.lm : 'cookie';
        const cred = mode === 'cookie'
          ? { mode: 'cookie', cookie: ($('#loginCookie') || {}).value || '' }
          : {
            mode: 'account',
            username: ($('#loginUser') || {}).value || '',
            password: ($('#loginPass') || {}).value || '',
          };
        if (mode === 'cookie' && !cred.cookie.trim()) {
          UI.toast(t('src.cookieHint'), 'err');
          return;
        }
        if (mode === 'account' && (!cred.username.trim() || !cred.password)) {
          UI.toast(t('src.userHint'), 'err');
          return;
        }

        const st = $('#loginState');
        const msg = $('#loginMsg');
        loginVerify.disabled = true;
        loginVerify.innerHTML = `<span class="spinner"></span>`;
        if (st) st.textContent = t('src.loginVerifying');
        if (msg) { msg.classList.add('hide'); msg.textContent = ''; }

        const r = await window.folio.loginSource(s, cred);
        loginVerify.disabled = false;
        loginVerify.textContent = t('src.verify');

        const d = (r && r.data) || null;
        if (r.ok && d && d.ok) {
          const authed = !!d.loggedIn;
          /*
           * v1.18.0（#2）：脚本登录失败时也要把「为什么失败」留下来 ——
           * 服务端原话（例如「登录校验失败！请检查密码是否正确」）比
           * 一句「登录失败」有用得多。所以 auth 里除了 loggedIn 还存
           * reason / messages / fields，面板重开还能看到上次的结果。
           *
           * v1.19.1（#1）：登录态的物料必须整体落盘 —— 聚合源（大灰狼）
           * 登录后，搜索地址脚本要读 `source.getVariable()` 取服务器线路、
           * 用 `cookie.getCookie(host)` 取 qttoken。只存一个 cookie 字符串
           * 是不够的：
           *   variable  —— 脚本 setArgument 写下的线路/搜索源等变量
           *   cookies   —— per-host 罐（host → "qttoken=…; deviceId=…"）
           *   loginInfo —— 登录表单键值（邮箱/密码/密钥/自定义项）
           * 少了它们，登录后搜索仍按默认变量/空 cookie 发请求 → 搜不出书。
           */
          s.auth = {
            loggedIn: authed,
            cookie: d.cookie || '',
            token: d.token || '',
            variable: d.variable || '',
            cookies: (d.cookies && typeof d.cookies === 'object') ? d.cookies : {},
            loginInfo: d.loginInfo || '',
            mode: d.mode === 'script' ? 'account' : mode,
            user: mode === 'account' ? cred.username : '',
            reason: d.reason || '',
            messages: Array.isArray(d.messages) ? d.messages.slice(-6) : [],
            at: Date.now(),
          };
          S.saveNow();
          if (st) st.textContent = authed ? t('src.verifyOk') : t('src.verifyNoAuth');
          if (msg && !authed && d.reason) {
            msg.classList.remove('hide');
            msg.textContent = d.reason;
          }
          UI.toast(authed ? t('src.verifyOk') : t('src.verifyNoAuth'), authed ? '' : 'err');
          SRC.render();
        } else {
          /*
           * v1.18.1（#2）：登录脚本因缺少公共函数库（jsLib）而加载失败时，
           * 不再只甩一句「host is not defined」，给出可操作的中文原因，
           * 并把这条提示存到书源上，重开面板仍能看到。
           */
          const why = (d && d.reason) || r.error || '—';
          const needLib = !!(d && d.needsJsLib);
          if (needLib) {
            s.auth = {
              loggedIn: false,
              cookie: (s.auth && s.auth.cookie) || '',
              token: (s.auth && s.auth.token) || '',
              mode: 'account',
              user: mode === 'account' ? cred.username : '',
              reason: why,
              messages: Array.isArray(d && d.messages) ? d.messages.slice(-6) : [],
              needsJsLib: true,
              missingIdent: (d && d.missingIdent) || '',
              at: Date.now(),
            };
            S.saveNow();
          }
          if (st) st.textContent = needLib ? t('src.needJsLibShort') : '';
          showLoginMsg(msg, why, needLib);
          UI.toast(needLib ? t('src.needJsLibShort') : t('src.verifyFail', { msg: why }), 'err');
        }
      });
    }

    const loginLogout = $('#loginLogout');
    if (loginLogout) {
      loginLogout.addEventListener('click', () => {
        const s = sources().find((x) => x.id === SRC.loginId);
        if (!s) return;
        delete s.auth;
        S.saveNow();
        SRC.render();
        closeLogin();
        UI.toast(t('src.logoutDone'));
      });
    }
    const loginCancel = $('#loginCancel');
    if (loginCancel) loginCancel.addEventListener('click', closeLogin);

    /* v1.7.0：批量校验书源 → 列出失效条目 → 一键清理 */
    const svProbe = $('#svProbe');
    if (svProbe) svProbe.addEventListener('click', runProbeAll);
    const svClean = $('#svClean');
    if (svClean) svClean.addEventListener('click', cleanDeadSources);
  };

  /* ==========================================================================
     v1.7.0：书源体检 —— 批量校验 + 清理失效
     失效源不只会拖慢搜索（每个都要等超时），还会挤占并发位，让好源排不上队。
     ========================================================================== */
  const VERIFY = { busy: false, results: [], done: 0, total: 0 };

  /** 校验结果落库到 source.health，供列表展示与清理判断 */
  function stampHealth(results) {
    const now = Date.now();
    const map = new Map(results.map((r) => [r.sourceName, r]));
    for (const s of sources()) {
      const r = map.get(s.name);
      if (!r) continue;
      s.health = {
        ok: !!r.ok,
        checkedAt: now,
        count: r.count || 0,
        reason: r.reason || '',
      };
    }
    S.saveNow();
  }

  async function runProbeAll() {
    if (VERIFY.busy) return;
    const pool = sources().filter((s) => s.enabled !== false);
    if (!pool.length) { UI.toast(t('src.selectFirst'), 'err'); return; }

    const btn = $('#svProbe');
    const st = $('#svState');
    const list = $('#svList');
    VERIFY.busy = true;
    VERIFY.done = 0;
    VERIFY.total = pool.length;
    VERIFY.results = [];
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>`;
    if (list) { list.classList.remove('hide'); list.innerHTML = ''; }
    if (st) { st.classList.remove('hide'); st.textContent = t('src.verifyRunning', { done: 0, total: pool.length }); }

    const fn = SRC._probeMany || window.folio.probeMany;
    let results = [];
    try {
      const r = await fn(pool, { concurrency: searchCfg().concurrency });
      if (r && r.ok) results = r.data || [];
      else results = pool.map((s) => ({ ok: false, sourceName: s.name, reason: r ? r.error : '校验失败' }));
    } catch (e) {
      results = pool.map((s) => ({ ok: false, sourceName: s.name, reason: e.message || String(e) }));
    }

    VERIFY.busy = false;
    VERIFY.results = results;
    VERIFY.done = results.length;
    btn.disabled = false;
    btn.textContent = t('src.verifyRun');
    stampHealth(results);
    renderVerify();
  }

  /** 渲染体检结果：分组列出可用 / 失效，失效的给出原因 */
  function renderVerify() {
    const list = $('#svList');
    const st = $('#svState');
    const clean = $('#svClean');
    if (!list) return;
    const results = VERIFY.results;
    const bad = results.filter((r) => !r.ok);
    const good = results.filter((r) => r.ok);
    if (st) {
      st.classList.remove('hide');
      st.textContent = t('src.verifyDone', { ok: good.length, bad: bad.length });
      st.classList.toggle('accent', bad.length === 0);
    }
    if (clean) clean.classList.toggle('hide', bad.length === 0);
    if (!results.length) { list.classList.add('hide'); return; }

    list.classList.remove('hide');
    const row = (r) => `
      <div class="sv-row ${r.ok ? '' : 'bad'}">
        <span class="sv-ic">${r.ok ? '✓' : '✕'}</span>
        <span class="sv-name">${esc(r.sourceName)}</span>
        <span class="sv-msg">${esc(r.ok ? t('src.verifyHit', { n: r.count || 0 }) : (r.reason || t('src.verifyFail')))}</span>
      </div>`;
    list.innerHTML = bad.map(row).join('') + good.map(row).join('');
  }

  /** 删除所有校验失败的启用书源 */
  function cleanDeadSources() {
    const dead = new Set(VERIFY.results.filter((r) => !r.ok).map((r) => r.sourceName));
    if (!dead.size) return;
    const keep = sources().filter((s) => !dead.has(s.name));
    const removed = sources().length - keep.length;
    S.state.index.sources = keep;
    S.saveNow();
    clearOnlineCache();
    VERIFY.results = VERIFY.results.filter((r) => r.ok);
    SRC.render();
    App.refreshCounts();
    renderVerify();
    UI.toast(t('src.verifyCleaned', { n: removed }));
  }

  /**
   * v1.18.1（#2）：登录面板的提示区。缺 jsLib 时除了原因，再给一个
   * 「重新导入书源补齐」的按钮，点了直接跳「导入新书源」。
   */
  function showLoginMsg(msg, text, needLib) {
    if (!msg) return;
    msg.classList.remove('hide');
    msg.textContent = text || '';
    if (!needLib) return;
    const btn = el('button', 'btn sm ghost', t('src.needJsLibBtn'));
    btn.style.marginTop = '8px';
    btn.addEventListener('click', () => {
      if (window.TOOLS && TOOLS.showPanel) TOOLS.showPanel('new');
      else if (window.App) App.goto('sources');
    });
    msg.appendChild(document.createElement('br'));
    msg.appendChild(btn);
  }

  /** 打开某个书源的登录面板 */
  function openLogin(id) {
    const s = sources().find((x) => x.id === id);
    if (!s) return;
    SRC.loginId = id;
    const panel = loginPanel();
    const name = $('#loginSrcName');
    if (name) name.textContent = t('src.loginTitle') + ' · ' + s.name;
    const st = $('#loginState');
    const authed = s.auth && s.auth.loggedIn;
    if (st) st.textContent = authed ? t('src.loggedIn') : t('src.loggedOut');

    /*
     * v1.18.0（#2）：脚本登录的书源只认「账号密码」，Cookie 模式对它无效。
     * 打开面板时若识别到 loginUrl 是脚本，直接把模式切到账号密码，
     * 并把 loginUi 里的字段名（如「邮箱 / 密码」）写进输入框的占位符，
     * 用户一眼就知道该填什么。
     */
    const scriptLogin = isScriptLogin(s);
    const uiFields = scriptLogin ? parseLoginUi(s) : [];
    const credFields = scriptLogin ? pickCredFields(uiFields) : { userField: null, passField: null };
    const userPh = $('#loginUser');
    const passPh = $('#loginPass');
    if (userPh) {
      userPh.placeholder = credFields.userField
        ? t('src.loginFieldTip', { name: credFields.userField.name })
        : t('src.userHint');
    }
    if (passPh) {
      passPh.placeholder = credFields.passField
        ? t('src.loginFieldTip', { name: credFields.passField.name })
        : t('src.passHint');
    }
    const modeSeg = $('#loginModeSeg');
    if (modeSeg) modeSeg.classList.toggle('hide', scriptLogin);

    // 回填已保存的凭据，避免重复输入
    const ck = $('#loginCookie');
    const us = $('#loginUser');
    const ps = $('#loginPass');
    if (ck) ck.value = (s.auth && s.auth.cookie) || '';
    if (us) us.value = (s.auth && s.auth.user) || '';
    if (ps) ps.value = '';

    const mode = scriptLogin ? 'account' : ((s.auth && s.auth.mode) || 'cookie');
    $$('#loginModeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.lm === mode));
    $$('.src-login-form').forEach((f) => f.classList.toggle('hide', f.dataset.mode !== mode));

    /* 上次验证留下的服务端原话，重开面板还能看到 */
    const msg = $('#loginMsg');
    if (msg) {
      const reason = (s.auth && !authed && s.auth.reason) || '';
      msg.textContent = '';
      if (reason) showLoginMsg(msg, reason, !!(s.auth && s.auth.needsJsLib));
      else msg.classList.add('hide');
    }

    const lo = $('#loginLogout');
    if (lo) lo.style.display = authed ? '' : 'none';
    if (!panel) return;
    /* v1.18.1（#1）：先把面板挪到当前书源行下方，再展开并滚动到位 */
    placeLoginPanel();
    panel.classList.add('on');
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function closeLogin() {
    SRC.loginId = null;
    const panel = loginPanel();
    if (panel) panel.classList.remove('on');
    /* v1.18.1（#1）：收起后把面板放回 #srcList 之后，保持原 DOM 结构 */
    placeLoginPanel();
  }

  /* ==========================================================================
     v1.6.0：搜索模块里的书源在线检索
     —— 修复「导入书源后在搜索模块搜不到在线书籍」
     本地书架结果走 LIB.render() 落到 #searchBody；
     这里把启用书源的在线结果落到 #onlineSearch，两块并存互不干扰。
     ========================================================================== */
  const ONLINE = {
    kw: '', items: [], busy: false, shown: 40,
    /** v1.7.0：本次检索失败的书源，用于在结果区提示「哪些源没返回」 */
    failed: [],
    /** 已成功返回过结果的关键词，避免筛选变化时重复打网络 */
    cache: new Map(),
    // v1.8.1：渐进式检索进度（已扫描 / 总源数 / 是否被时间预算截断）
    scanned: 0, total: 0, aborted: false, round: 0,
  };
  /*
   * v1.8.0：原来这里写死 6，导致「只搜了 6 个书源」——用户导入 20 个源，
   * 只有前 6 个会被检索，其余的永远不出结果。检索范围必须等于「全部启用书源」。
   * concurrency 只控制同时发出多少请求，不限制总数。
   *
   * v1.8.1：500 → 2000。用户库里已有 519 个启用源，写 500 会把最后 19 个
   * 悄悄切掉——数量不多，但「覆盖全部书源」这句话就名不副实了。
   * 这里的上限只用于拦住「误导入上万个源」这类极端情况。
   */
  const ONLINE_MAX_SRC = 2000;

  /** 在线检索开关（默认开启），关闭后搜索模块只查本地书架 */
  function onlineOn() {
    const st = S.state.settings;
    if (typeof st.onlineSearch !== 'boolean') st.onlineSearch = true;
    return st.onlineSearch;
  }
  SRC.onlineOn = onlineOn;

  /** 清空在线检索缓存（书源增删后必须丢弃旧结果，否则会命中过期数据） */
  function clearOnlineCache() { ONLINE.cache.clear(); }
  SRC.clearOnlineCache = clearOnlineCache;
  /*
   * v1.10.0（#5）：给自动化验收用的入口 —— 灌入结果并走真实渲染路径。
   * 不联网也能验证「已加入书架」的判定与按钮文案，避免测试各写一份假 DOM。
   */
  SRC.__feedOnline = function (items, kw) {
    ONLINE.kw = kw || '';
    ONLINE.items = items || [];
    ONLINE.busy = false;
    ONLINE.shown = 40;
    ONLINE.failed = [];
    renderOnline();
    return ONLINE.items.length;
  };

  /** 取当前启用的书源池（v1.18.0：按置顶顺序排，与书源列表一致） */
  function onlinePool() {
    /* 必须有 search.url 才能检索，否则一定失败，白白占一个并发的名额 */
    return sortByPinned(sources().filter((s) => s.enabled !== false && s.search && s.search.url));
  }
  SRC.onlinePool = onlinePool;
  /* 供冒烟测试与调试面板读取本轮进度 */
  SRC.__online = ONLINE;
  /* v1.9.0：结果列表渲染在检索中 / 检索完两个分支里，供冒烟与调试统一触发 */
  SRC._renderOnline = () => renderOnline();

  function onlineBox() { return $('#onlineSearch'); }

  /**
   * 清空并隐藏在线结果区（关键词为空 / 离开搜索模块时调用）。
   *
   * v1.12.0（#1）：这里原来只清状态，没管两件「还在路上」的事，
   * 于是清空搜索框后结果会自己冒回来：
   *   1. onlineKick 是 420ms 防抖的，已经排队的那一次不会被取消，
   *      420ms 后照样拿旧关键词发起检索；
   *   2. 正在跑的那一轮 searchOnline 结束时会判断 round === ONLINE.round
   *      才落定结果——轮次号没变，它能顺利把结果写回来。
   * 现在一并处理：先 cancel 排队中的调用，再把轮次号推进一格作废在跑的，
   * 最后才清状态，避免旧结果覆盖清空后的界面。
   */
  SRC.clearOnline = function () {
    if (onlineKick.cancel) onlineKick.cancel();
    ONLINE.round = (ONLINE.round || 0) + 1;
    ONLINE.kw = '';
    ONLINE.items = [];
    ONLINE.busy = false;
    ONLINE.aborted = false;
    ONLINE.scanned = 0;
    ONLINE.shown = 40;
    ONLINE.failed = [];
    const box = onlineBox();
    if (box) {
      box.classList.add('hide');
      const body = $('#onlineBody');
      if (body) body.innerHTML = '';
      const cnt = $('#osCount');
      if (cnt) cnt.textContent = '';
      const more = $('#osMore');
      if (more) more.classList.add('hide');
    }
    /* v1.15.0（#6）：清空后空状态要还原成完整的「没有搜索到内容」 */
    if (_onlineTier !== 0) {
      _onlineTier = 0;
      try { if (window.LIB && window.LIB.render) window.LIB.render(); } catch (_) {}
    }
  };

  /* v1.15.0（#6）：上一帧的在线结果档位 0=无 1=检索中 2=有结果，用于判断要不要重排空状态 */
  let _onlineTier = 0;

  /** 渲染在线结果列表 */
  function renderOnline() {
    const had = _onlineTier;
    renderOnlineInner();
    /*
     * v1.15.0（#6）：在线结果「有没有」这件事会改变搜索页中部的空状态
     * （有结果时整块压成一行提示，把版面让给下面的结果列表）。
     * 只在档位切换（0 ↔ 有）时重排一次，边搜边出期间不跟着抖。
     */
    const now = (ONLINE.items || []).length > 0 ? 2 : (ONLINE.busy ? 1 : 0);
    if (now !== had) {
      _onlineTier = now;
      try { if (window.LIB && window.LIB.render) window.LIB.render(); } catch (_) {}
    }
  }

  function renderOnlineInner() {
    const box = onlineBox();
    const body = $('#onlineBody');
    if (!box || !body) return;
    const kw = ONLINE.kw;
    const cnt = $('#osCount');
    const more = $('#osMore');

    if (ONLINE.busy) {
      box.classList.remove('hide');
      /*
       * v1.8.1：边搜边出。
       * 还在检索时，如果已经有命中就先列出来（顶部挂一条「已扫描 N/M 个源」），
       * 而不是让用户对着空列表等——500 多个源不可能几十秒跑完。
       */
      const scanned = Number(ONLINE.scanned) || 0;
      const total = Number(ONLINE.total) || Math.min(onlinePool().length, ONLINE_MAX_SRC);
      if (cnt) cnt.textContent = ONLINE.items.length ? t('search.onlineCount', { n: ONLINE.items.length }) : '';
      if (more) more.classList.add('hide');
      const head = `<div class="os-progress" style="display:flex;align-items:center;gap:8px;padding:10px 2px;color:var(--text-3);font-size:11.5px">
        <span class="spinner"></span>${esc(t('search.onlineScanning', { done: scanned, total }))}</div>`;
      if (!ONLINE.items.length) {
        body.innerHTML = head;
        return;
      }
      const partial = ONLINE.items.slice(0, ONLINE.shown);
      body.innerHTML = head + `<div class="os-list">${partial.map((r, i) => onlineItemHTML(r, i, kw)).join('')}</div>`;
      return;
    }
    if (!ONLINE.items.length) {
      box.classList.remove('hide');
      if (cnt) cnt.textContent = '0';
      if (more) more.classList.add('hide');
      // v1.8.1：超时截断与「真的没结果」要区分开，否则用户不知道是源不够还是还在跑
      const tip = ONLINE.aborted
        ? t('search.onlineAborted', { done: ONLINE.scanned || 0, total: ONLINE.total || 0 })
        : t('search.onlineEmpty');
      body.innerHTML = `<div style="padding:14px 2px;color:var(--text-3);font-size:12px">${esc(tip)}</div>`;
      return;
    }

    box.classList.remove('hide');
    if (cnt) cnt.textContent = t('search.onlineCount', { n: ONLINE.items.length });
    const slice = ONLINE.items.slice(0, ONLINE.shown);
    body.innerHTML = `<div class="os-list">${slice.map((r, i) => onlineItemHTML(r, i, kw)).join('')}</div>${failedNote(ONLINE.failed)}`;
    if (more) more.classList.toggle('hide', ONLINE.items.length <= ONLINE.shown);
  }

  /**
   * v1.8.1：单条在线结果的 HTML。
   * 抽成函数是因为检索中（增量）和检索完（最终）两个分支都要用，
   * 之前各写一份必然会漂移。
   *
   * v1.10.0（#5）：结果已经在本地的，按钮直接显示「已加入书架」并禁用，
   * 让用户一眼看出哪些不用再加一次，而不是点下去才发现重复。
   */
  function onlineItemHTML(r, i, kw) {
    const inShelf = isInShelf(r);
    const btn = inShelf
      ? `<button class="btn sm ok" data-osinshelf="${i}" disabled>${esc(t('src.inShelf'))}</button>`
      : `<button class="btn sm" data-osdl="${i}">${esc(t('src.addShelf'))}</button>`;
    return `
      <div class="result-item${inShelf ? ' added' : ''}" data-os="${i}">
        <div class="ri-cover">${r.cover
          ? `<img src="${esc(r.cover)}" loading="lazy" data-fb="${esc(r.id || '')}" onerror="this.style.display='none';if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)">`
          : U.genCoverHTML(r)}</div>
        <div class="ri-main">
          <div class="ri-t">${U.highlight(r.name, kw)}</div>
          <div class="ri-m">${r.author ? `<span>${esc(r.author)}</span>` : ''}
            ${r.kind ? `<span>${esc(r.kind)}</span>` : ''}
            ${r.status ? `<span>${esc(r.status)}</span>` : ''}
            ${r.lastChapter ? `<span>${esc(r.lastChapter.slice(0, 22))}</span>` : ''}</div>
          <div class="ri-n">${esc(r.sourceName)}${srcBadges(r)}</div>
        </div>
        <!-- v1.9.0：这里点下去抓取章节并入书架，按钮必须写「加入书架」，
             写「下载」会让用户以为只是存到本地磁盘（#12） -->
        ${btn}
      </div>`;
  }

  /**
   * v1.10.0（#5）：判断一条在线结果是否已经在本机书库里。
   * v1.19.0（#9）：判定收紧 —— 同名同源（同链接/同来源）才算「已在书架」。
   * 同名但来源不同时按钮仍可点，点击后走「同名替换」确认框（download() 里）。
   * 这样用户既能一眼看到重复项，也有机会换源替换旧条目。
   */
  function isInShelf(r) {
    const name = String((r && r.name) || '').trim().toLowerCase();
    if (!name) return false;
    const author = String((r && r.author) || '').trim().toLowerCase();
    const link = String((r && r.link) || '').trim();
    const surl = String((r && r.sourceUrl) || '').trim();
    const books = S.books ? S.books() : [];
    for (const b of books) {
      if (!b) continue;
      const bt = String(b.title || '').trim().toLowerCase();
      if (bt !== name) continue;
      /* 作者可比时要求也对上，避免同名不同书误判 */
      const ba = String(b.author || '').trim().toLowerCase();
      if (author && ba && ba !== author) continue;
      /* v1.19.0（#9）：有链接信息时，必须是同一条来源链接才算「已加入」 */
      if (link) {
        if (String(b.link || '').trim() !== link) continue;
        if (surl && String(b.sourceUrl || '').trim() && String(b.sourceUrl || '').trim() !== surl) continue;
      }
      return true;
    }
    return false;
  }
  SRC.isInShelf = isInShelf;

  /** v1.7.0：来源标签 —— 同一个源有多个可用站点时显示可换源数量 */
  function srcBadges(r) {
    const n = (r.sources && r.sources.length) || r.sourceCount || 1;
    const extra = n > 1 ? `<span class="chip sm-src" title="${esc(t('src.altSource'))}">${esc(t('src.altCount', { n }))}</span>` : '';
    const score = typeof r.matchScore === 'number' && r.matchScore > 0 && r.matchScore < 100
      ? `<span class="chip">${r.matchScore}%</span>` : '';
    return extra + score;
  }

  /** 失败源提示：明确告诉用户哪些书源没返回，而不是静默少结果 */
  function failedNote(failed) {
    if (!failed || !failed.length) return '';
    const names = failed.map((f) => f.sourceName || '?').join('、');
    return `<div class="os-failed">${esc(t('src.failedSources', { n: failed.length, names }))}</div>`;
  }

  /** 对全部启用书源发起并发检索；scope 为书源 id 时只查那一个 */
  async function searchOnline(kw, opts) {
    opts = opts || {};
    /*
     * v1.18.0（#3）：opts.srcId 显式给定时按它（换源等内部调用传 null 表示全部）；
     * 没给时用搜索页下拉选中的书源（settings.onlineSource）。
     */
    const srcId = (opts.srcId !== undefined) ? opts.srcId : onlineSourceId();
    const key = kw + '|' + (srcId || 'all');
    if (!opts.force && ONLINE.cache.has(key)) {
      ONLINE.kw = kw;
      ONLINE.items = ONLINE.cache.get(key);
      ONLINE.shown = 40;
      renderOnline();
      return ONLINE.items;
    }
    const pool = onlinePool().filter((s) => !srcId || s.id === srcId);
    if (!pool.length) {
      ONLINE.kw = kw;
      ONLINE.items = [];
      ONLINE.busy = false;
      renderOnline();
      return [];
    }
    ONLINE.kw = kw;
    ONLINE.busy = true;
    ONLINE.shown = 40;
    /*
     * v1.8.1：记录本轮检索的轮次号。
     * 用户可能连续改关键词，上一轮还没跑完就发了新请求——
     * 增量结果回来时必须能分辨「这是不是当前这轮」，否则旧结果会盖掉新结果。
     */
    ONLINE.round = (ONLINE.round || 0) + 1;
    const round = ONLINE.round;
    ONLINE.scanned = 0;
    ONLINE.total = Math.min(pool.length, ONLINE_MAX_SRC);
    renderOnline();

    const cfg = searchCfg();
    const slice = pool.slice(0, ONLINE_MAX_SRC);
    const res = await searchPool(slice, kw, {
      mode: cfg.mode,
      concurrency: cfg.concurrency,
      round,
    });
    // 只在仍是当前轮次时才落定最终结果
    if (round === ONLINE.round) {
      ONLINE.busy = false;
      ONLINE.items = res.items;
      ONLINE.failed = res.failed;
      ONLINE.aborted = !!res.aborted;
      if (res.scanned) ONLINE.scanned = res.scanned;
      ONLINE.cache.set(key, ONLINE.items);
      renderOnline();
    }
    return res.items;
  }
  SRC.searchOnline = searchOnline;

  /**
   * v1.8.1：接收主进程推来的增量结果。
   * 边搜边出——500 多个书源不可能几十秒跑完，等全部结束再画的话
   * 用户会长时间盯着「检索中」，以为功能坏了。
   */
  function bindBatchFeed() {
    if (!window.folio || !window.folio.onSearchBatch || ONLINE.__boundBatch) return;
    ONLINE.__boundBatch = true;
    window.folio.onSearchBatch((b) => {
      if (!b || !ONLINE.busy) return;
      // 只接受「没有更新的轮次」发来的数据；轮次由 searchPool 传入并回传给主进程太绕，
      // 这里用关键词比对：关键词已经变了说明是过期结果，直接丢弃。
      if (b.keyword && ONLINE.kw && b.keyword !== ONLINE.kw) return;
      if (Array.isArray(b.items) && b.items.length >= ONLINE.items.length) {
        ONLINE.items = b.items;
        ONLINE.failed = b.failed || ONLINE.failed;
      }
      ONLINE.scanned = b.scanned || ONLINE.scanned;
      if (b.total) ONLINE.total = b.total;
      renderOnline();
    });
  }

  /** 关键词变化时由搜索模块调用：空词清空，非空则防抖发起在线检索 */
  const onlineKick = U.debounce((kw) => {
    if (!kw) { SRC.clearOnline(); return; }
    searchOnline(kw);
  }, 420);

  SRC.onQueryChange = function (kw) {
    const q = String(kw || '').trim();
    if (S.state.view !== 'search') return;
    syncOnlineSwitch();
    if (!onlineOn() || !q) { SRC.clearOnline(); return; }
    // 关键词没变就不重复请求
    if (q === ONLINE.kw && (ONLINE.items.length || ONLINE.busy)) return;
    onlineKick(q);
  };

  /**
   * v1.18.0（#3）：单书源选择。
   * 存在 settings.onlineSource 里（书源 id，空串 = 全部启用书源），
   * 跨会话保留。searchOnline 的 opts.srcId 本来就能只查一个源，
   * 这里补的是「界面上能选」+「选完记得住」两件事。
   */
  function onlineSourceId() {
    const st = S.state.settings;
    const id = String(st.onlineSource || '');
    if (!id) return '';
    /* 选中的书源可能已被删或停用，这时自动回到「全部」 */
    const hit = sources().find((s) => s.id === id && s.enabled !== false);
    return hit ? id : '';
  }
  SRC.onlineSourceId = onlineSourceId;

  /** 当前这一轮检索实际要用的书源池（单源时只含那一个） */
  function onlineActivePool() {
    const pool = onlinePool();
    const id = onlineSourceId();
    return id ? pool.filter((s) => s.id === id) : pool;
  }
  SRC.onlineActivePool = onlineActivePool;

  /** 把书源池灌进 #osSource 下拉；只在书源变化 / 同步时调 */
  function fillOnlineSourceSelect() {
    const sel = $('#osSource');
    if (!sel) return;
    const pool = onlinePool();
    const cur = onlineSourceId();
    const optAll = `<option value="">${esc(t('search.onlineAllSources'))}</option>`;
    const opts = pool.map((s) =>
      `<option value="${esc(s.id)}">${esc(s.name)}${s.pinned ? ' ★' : ''}</option>`).join('');
    sel.innerHTML = optAll + opts;
    sel.value = cur;
    sel.disabled = !onlineOn() || pool.length === 0;
  }
  SRC.fillOnlineSourceSelect = fillOnlineSourceSelect;

  /** 同步搜索模块顶部的开关与书源计数 */
  function syncOnlineSwitch() {
    const sw = $('#osEnabled');
    if (sw) sw.classList.toggle('on', onlineOn());
    fillOnlineSourceSelect();
    const pool = onlineActivePool();
    const n = pool.length;
    const cnt = $('#osSrcCount');
    if (cnt) {
      const id = onlineSourceId();
      cnt.textContent = id
        ? t('search.onlineSrcSingle', { name: (pool[0] && pool[0].name) || '' })
        : t('search.onlineSrcCount', { n });
    }
    const retry = $('#osRetry');
    if (retry) retry.classList.toggle('hide', !onlineOn() || n === 0);
    // v1.7.0：匹配模式 / 线程数回填
    const cfg = searchCfg();
    const seg = $('#osModeSeg');
    if (seg) $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.mode === cfg.mode));
    const th = $('#osThread');
    if (th && String(th.value) !== String(cfg.concurrency)) th.value = String(cfg.concurrency);
    // 关闭在线检索时，策略控件一并置灰，避免误以为还能生效
    const on = onlineOn();
    if (seg) seg.classList.toggle('off', !on);
    if (th) th.disabled = !on;
    const srcSel = $('#osSource');
    if (srcSel) srcSel.disabled = !on || onlinePool().length === 0;
  }

  /** 绑定开关与「重新检索」：开关状态写入 settings，跨会话保留 */
  SRC.bindOnlineSwitch = function () {
    /* v1.8.1：订阅主进程的增量结果，边搜边出 */
    bindBatchFeed();
    const sw = $('#osEnabled');
    if (sw && !sw.__bound) {
      sw.__bound = true;
      sw.addEventListener('click', () => {
        S.state.settings.onlineSearch = !onlineOn();
        S.saveSettings();
        syncOnlineSwitch();
        const q = ($('#searchInput') || {}).value || '';
        if (onlineOn() && q.trim()) searchOnline(q.trim(), { force: true });
        else SRC.clearOnline();
        UI.toast(t(onlineOn() ? 'search.onlineOnTip' : 'search.onlineOffTip'));
      });
    }
    const retry = $('#osRetry');
    if (retry && !retry.__bound) {
      retry.__bound = true;
      retry.addEventListener('click', () => {
        const q = (($('#searchInput') || {}).value || '').trim();
        if (!q || !onlineOn()) return;
        clearOnlineCache();
        searchOnline(q, { force: true });
      });
    }

    /* v1.7.0：精准 / 模糊匹配切换 —— 改变策略后缓存失效，立即重搜 */
    const seg = $('#osModeSeg');
    if (seg && !seg.__bound) {
      seg.__bound = true;
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || !onlineOn()) return;
        const cfg = searchCfg();
        if (cfg.mode === b.dataset.mode) return;
        cfg.mode = b.dataset.mode;
        S.saveSettings();
        syncOnlineSwitch();
        clearOnlineCache();
        const q = (($('#searchInput') || {}).value || '').trim();
        if (q) searchOnline(q, { force: true });
        UI.toast(t(cfg.mode === 'exact' ? 'search.modeExactTip' : 'search.modeFuzzyTip'));
      });
    }

    /* v1.7.0：并发线程数 —— 只在下次检索生效，避免改一次就打一次网络 */
    const th = $('#osThread');
    if (th && !th.__bound) {
      th.__bound = true;
      th.addEventListener('change', () => {
        /*
         * v1.10.0（#9）：先把值写进去，再让 searchCfg() 统一收敛。
         * 原来直接 cfg.concurrency = Number(th.value)，绕过了上下限，
         * 越界值会原样留在设置里，下次读到才被改写——期间状态不一致。
         */
        const cfg = searchCfg();
        cfg.concurrency = Number(th.value) || 64;
        const fixed = searchCfg().concurrency;   // 收敛一次，写回合法值
        S.saveSettings();
        syncOnlineSwitch();
        UI.toast(t('search.threadTip', { n: fixed }));
      });
    }

    /*
     * v1.18.0（#3）：单书源下拉。
     * 切换书源等于换了检索范围，旧缓存一律作废并立刻重搜当前关键词。
     */
    const srcSel = $('#osSource');
    if (srcSel && !srcSel.__bound) {
      srcSel.__bound = true;
      srcSel.addEventListener('change', () => {
        const id = String(srcSel.value || '');
        S.state.settings.onlineSource = id;
        S.saveSettings();
        syncOnlineSwitch();
        clearOnlineCache();
        const q = (($('#searchInput') || {}).value || '').trim();
        if (q && onlineOn()) searchOnline(q, { force: true });
        else SRC.clearOnline();
        UI.toast(id
          ? t('search.onlineSingleTip', { name: (srcSel.selectedOptions[0] || {}).textContent || '' })
          : t('search.onlineAllTip'));
      });
    }
    syncOnlineSwitch();
  };

  /*
   * v1.11.0（#3）：renderResults 随「搜索书籍」框一起删除。
   * 书源页不再有自己的结果列表，所有搜书结果都渲染在搜索模块的 #onlineBody。
   */

  /* ---------------- v1.4.0：下载目录 ---------------- */
  function dlCfg() {
    const st = S.state.settings;
    if (!st.download || typeof st.download !== 'object') {
      st.download = { dir: '', concurrency: 4, keepSource: true, autoCover: true };
    }
    return st.download;
  }

  /** 当前生效的保存目录（可由用户在详情页临时覆盖） */
  function saveDir() {
    const c = dlCfg();
    return c.dir || (S.state.sys && S.state.sys.downloads) || '';
  }

  function dirLabel() {
    const d = saveDir();
    return d || t('dl.saveToDefault');
  }

  async function pickDir() {
    const dir = await window.folio.pickDir({ title: t('dl.saveToPick') });
    if (!dir) return false;
    dlCfg().dir = dir;
    S.saveSettings();
    return true;
  }
  async function showDetail(book, opts) {
    opts = opts || {};
    const src = findSource(book) || {};   /* v1.15.0（#1）：防重名错配 */
    UI.toast(t('src.searching'));
    /*
     * v1.16.0（#3）：改成一次「详情 + 目录」的合并请求。
     *
     * 原来这里是并行两个 IPC，且**两个都传 book.link（详情页地址）**：
     *   sourceDetail(src, book.link)
     *   sourceToc(src, book.link)      ← 目录页分离的站点在这里空手而归
     * 目录页地址只能从详情页按 ruleBookInfo.tocUrl 解析出来，所以必须先取详情。
     * 老实现把「请求错了页面」一律报成「目录规则没抽到任何章节」，
     * 用户照着提示去改选择器只会越改越糟。
     */
    const res = await window.folio.sourceDetailToc(src, book.link);
    const payload = (res && res.ok && res.data) || null;
    const info = (payload && payload.detail) || {};
    const chapters = (payload && payload.chapters) || [];
    const tocErr = (payload && payload.tocErr) || '';
    const detailErr = (res && !res.ok && res.error) || '';
    /* 目录页地址与详情页不同时留痕，便于判断「是不是抓错页面了」 */
    const tocBase = (payload && payload.tocBase) || '';
    SRC.detail = { book, src, info, chapters, tocErr, detailErr, tocBase };
    /* 书源没找到（被删了 / 重名且规则不全）也要说清楚 */
    const noSrc = !src || !src.name;

    /*
     * 详情渲染到来源容器：搜索模块落 #onlineBody。
     * v1.11.0（#3）：书源页的 #srcResults 已随搜书框删除，
     * 这里不再拿它当默认容器——没有宿主节点时直接放弃渲染，
     * 免得往 null 上写 innerHTML。
     */
    const box = opts.host || $('#onlineBody');
    if (!box) return;
    const info2 = Object.assign({}, book, info);
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:9px;margin-bottom:12px">
        <button class="btn ghost sm" id="dBack">${ICON.arrowLeft}${esc(t('src.back'))}</button>
        <div style="font-size:13px;font-weight:600">${esc(info2.name || book.name)}</div>
      </div>

      <div class="dl-detail">
        <div class="dl-cv">${(info2.cover || book.cover)
          ? `<img src="${esc(info2.cover || book.cover)}" data-fb="${esc(book.id || '')}" onerror="this.style.display='none';if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)">`
          : U.genCoverHTML(book)}</div>
        <div class="dl-info">
          <div class="dl-t">${esc(info2.name || book.name)}</div>
          <div class="dl-a">${esc(info2.author || book.author || t('dl.author'))}</div>
          <div class="dl-tags">
            ${info2.status ? `<span class="chip">${esc(info2.status)}</span>` : ''}
            ${chapters.length ? `<span class="chip accent">${esc(t('dl.chapters', { n: chapters.length }))}</span>` : ''}
            ${book.sourceName ? `<span class="chip">${esc(t('dl.source'))} · ${esc(book.sourceName)}</span>` : ''}
            ${info2.year ? `<span class="chip">${esc(String(info2.year))}</span>` : ''}
            ${info2.language ? `<span class="chip">${esc(String(info2.language).slice(0, 10))}</span>` : ''}
          </div>
        </div>
      </div>

      <!-- 保存目录选择 -->
      <div class="dl-save-row">
        <span class="n">${esc(t('dl.saveTo'))}</span>
        <div class="dl-dir" id="dDir" title="${esc(dirLabel())}">${esc(dirLabel())}</div>
        <button class="btn ghost sm" id="dDirPick">${esc(t('dl.saveToPick'))}</button>
        <button class="btn primary sm" id="dDlSave">${esc(t('dl.saveHere'))}</button>
      </div>

      <div class="d-intro" style="max-height:132px;margin:12px 0">${esc(info2.intro || book.intro || t('dl.noIntro'))}</div>

      ${altSourceBlock(book)}

      <div style="font-size:10.5px;font-weight:640;text-transform:uppercase;letter-spacing:.06em;color:var(--text-3);margin-bottom:7px">
        ${esc(t('src.toc'))}${chapters.length ? ' · ' + chapters.length : ''}</div>
      <div style="max-height:250px;overflow-y:auto;font-size:12px;line-height:1.9;color:var(--text-2)">
        ${chapters.slice(0, 400).map((c) => `<div>${esc(c.title)}</div>`).join('')}
        ${chapters.length > 400 ? '<div style="opacity:.5">…</div>' : ''}
        ${chapters.length ? '' : `<div class="toc-empty">${esc(tocProblem(noSrc, tocErr, detailErr))}</div>`}
      </div>
      <div class="dl-hint">${esc(t('src.downloadHint'))}</div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="btn ghost sm" id="dDlShelf">${esc(t('src.download'))}</button>
        <button class="btn ghost sm" id="dExport">${esc(t('dl.exportTxt'))}</button>
      </div>`;

    /* 返回：回到搜索结果列表（v1.11.0 起详情只从搜索模块进入） */
    $('#dBack', box).addEventListener('click', () => {
      renderOnline();
    });

    // v1.7.0：换源
    bindAltSources(box, book, opts);

    $('#dDirPick', box).addEventListener('click', async () => {
      if (await pickDir()) {
        const n = $('#dDir', box);
        if (n) { n.textContent = dirLabel(); n.title = dirLabel(); }
        UI.toast(t('msg.saved'));
      }
    });

    /* v1.15.0（#1）：目录为空时按钮禁用 + 说清原因，不再是点了才弹一句空话 */
    const blockDl = (b) => {
      if (chapters.length) return false;
      UI.toast(tocProblem(noSrc, tocErr, detailErr), 'err');
      return true;
    };
    $('#dDlSave', box).disabled = !chapters.length;
    $('#dDlShelf', box).disabled = !chapters.length;
    $('#dExport', box).disabled = !chapters.length;

    // 下载并保存到指定目录（不加入书架，纯落盘）
    $('#dDlSave', box).addEventListener('click', async () => {
      if (blockDl()) return;
      const btn = $('#dDlSave', box);
      await download(info2, btn, chapters, { toDir: true });
    });

    // 下载并入书架（原有行为）
    $('#dDlShelf', box).addEventListener('click', async () => {
      if (blockDl()) return;
      const btn = $('#dDlShelf', box);
      /*
       * v1.15.0（#1）：把来源标识一起带进下载。
       * 老代码这里构造的是 { ...book, ...info, link, sourceName }，
       * info 里没有 sourceId/sourceUrl，重名时 download() 内部又退回按 name 找，
       * 会二次错配。显式补上，让整条链只认一次来源。
       */
      await download({
        ...book, ...info, link: book.link,
        sourceName: book.sourceName,
        sourceId: book.sourceId || '',
        sourceUrl: book.sourceUrl || '',
      }, btn, chapters);
    });

    // 导出为 TXT 到指定目录（v1.19.0#2：先抓正文，导出完整内容而非只有章节标题）
    $('#dExport', box).addEventListener('click', async () => {
      if (blockDl()) return;
      const btn = $('#dExport', box);
      /*
       * 旧实现把 `chapters.map(c => c.title + '\n')` 当正文写出去，导出的
       * TXT 里只有一串章节名、没有任何正文 —— 和「下载到本地却没内容」是
       * 同一类问题的另一面。现在统一走 download() 的落盘路径：它会先抓正文、
       * 落库，再由 net:saveToDir 按 bookId 导出「标题 + 正文」的完整 TXT。
       */
      await download(info2, btn, chapters, { toDir: true });
    });
  }

  /* ==========================================================================
     v1.7.0：换源
     一本聚合结果里 sources[] 记录了所有命中该书的书源与详情页链接。
     换源就是把当前 book 的 sourceName / link 切到另一条，后续目录与正文
     自动走那条书源自己的规则（fetchChapterByLink 按 sourceName 找回规则）。
     ========================================================================== */

  /**
   * v1.15.0（#2）：检索到这本书的全部书源。
   *
   * 用户要的是「点开一本搜到的书，能看见有哪些书源检索到了它，且书名要对得上」。
   * 老实现只把 sourceName 平铺成一排按钮，三个问题：
   *   1. 不含当前项之外的排序依据 —— 聚合时按书名+作者合并，同一组里可能混进
   *      「夜航西飞」与「夜航西飞全集精校版」，谁更贴近用户搜的词看不出来；
   *   2. 不显示每个源报的书名，用户切过去才发现是合集/删减版；
   *   3. 不显示该源是否还在本地书源库里（源被删了，点下去必然失败）。
   * 现在每项带上：书名（与本组主书名不同时高亮）+ 作者 + 匹配度 + 源是否可用。
   */
  function altSources(book) {
    const all = (book && book.sources) || [];
    const out = all.filter((x) => x && x.link &&
      !(x.sourceName === book.sourceName && x.link === book.link));
    /* 匹配度高的排前面；同分保持原顺序（聚合时已按源名稳定） */
    out.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
    return out;
  }

  /**
   * 这一组结果里出现过的书名去重。
   * 只报一个书名时说明各源一致，不必逐条重复显示，省下的横向空间给书源名。
   */
  function altTitles(book) {
    const set = new Set();
    const push = (v) => { const s = String(v || '').trim(); if (s) set.add(s); };
    push(book.name);
    ((book && book.sources) || []).forEach((x) => push(x && x.name));
    return Array.from(set);
  }

  function altSourceBlock(book) {
    const alts = altSources(book);
    if (!alts.length) return '';
    const pool = sources();
    const titles = altTitles(book);
    const varied = titles.length > 1;
    /* 书名归一：与主书名一致的不再重复写，省一行高度 */
    const titleNote = (x) => {
      const nm = String((x && x.name) || '').trim();
      if (!nm || nm === String(book.name || '').trim()) return '';
      return `<span class="as-nm" title="${esc(nm)}">${esc(nm)}</span>`;
    };
    /* 源是否还在本地库里：不在就禁用，别让用户点了才报「未找到书源」 */
    const alive = (x) => !!findSource({
      sourceId: x.sourceId, sourceUrl: x.sourceUrl, sourceName: x.sourceName,
    });
    const cls = (on) => 'as-item' + (on ? '' : ' dead');
    return `
      <div class="alt-src">
        <div class="as-head">
          <span class="as-t">${esc(t('src.altSource'))}</span>
          <span class="chip">${esc(t('src.altCount', { n: alts.length + 1 }))}</span>
          ${varied ? `<span class="as-warn" title="${esc(titles.join(' / '))}">${esc(t('src.altTitleDiff', { n: titles.length }))}</span>` : ''}
        </div>
        <div class="as-list">
          <span class="as-item on" title="${esc(book.link || '')}">
            <span class="as-sw">${esc(book.sourceName || '—')}</span>
            ${titleNote({ name: book.name })}
          </span>
          ${alts.map((x, i) => {
            const ok = alive(x);
            return `
            <button class="${cls(ok)}" data-alt="${i}"${ok ? '' : ' disabled'}
              title="${esc(x.link || '')}${ok ? '' : ' · ' + esc(t('src.altDeadTip'))}">
              <span class="as-sw">${esc(x.sourceName)}</span>
              ${titleNote(x)}
              ${x.matchScore ? `<span class="as-score">${x.matchScore}%</span>` : ''}
            </button>`;
          }).join('')}
        </div>
      </div>`;
  }
  /** 供冒烟测试直接验证候选源块的产物 */
  SRC._altBlock = altSourceBlock;

  /** 供冒烟测试走真实的导入路径（含空规则补齐逻辑） */
  SRC._doImport = doImport;

  /** 绑换源点击：切源后重新拉详情与目录，并更新来源标签 */
  function bindAltSources(box, book, opts) {
    const list = $('.as-list', box);
    if (!list) return;
    list.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-alt]');
      if (!b) return;
      if (b.disabled) {
        /* v1.15.0（#2）：源已不在库里，直接说清楚，别让人等一个必然失败的请求 */
        UI.toast(t('src.altDeadTip'), 'err');
        return;
      }
      const target = altSources(book)[Number(b.dataset.alt)];
      if (!target) return;
      b.disabled = true;
      b.innerHTML = `<span class="spinner"></span>`;
      // 切源：sourceName / link / sourceUrl 一起换，元数据保留（书名作者不会因换源而变）
      /*
       * v1.15.0（#1）：sourceId 必须一起换成目标源自己的。
       * 只换 name/url 的话，findSource 会先命中旧 id，换源等于没换。
       * 候选里没有 id 时（老缓存结果）清空它，让 findSource 走 url 匹配。
       */
      const next = Object.assign({}, book, {
        sourceName: target.sourceName,
        sourceUrl: target.sourceUrl || book.sourceUrl,
        sourceId: target.sourceId || '',
        link: target.link,
      });
      UI.toast(t('src.altSwitching', { name: target.sourceName }));
      await showDetail(next, opts);
    });
  }

  function safeName(s) {
    return String(s || 'book').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book';
  }

  /**
   * v1.15.0（#1）：目录为空时给人话，而不是一句「没有找到结果」。
   *
   * 老实现里三个按钮（落盘 / 加入书架 / 导出）在 `chapters.length === 0`
   * 时一律 toast `src.noResult`（「没有找到结果」），而 download() 拉目录失败
   * 又 toast `src.probeFail`（「检测失败」）—— 两句都只说了「不行」，
   * 没说「为什么不行、该怎么办」。用户反馈的正是这两句。
   */
  function tocProblem(noSrc, tocErr, detailErr) {
    if (noSrc) return t('src.tocNoSource');
    if (detailErr) return t('src.tocDetailErr', { msg: String(detailErr).slice(0, 120) });
    if (tocErr) return t('src.tocErr', { msg: String(tocErr).slice(0, 120) });
    /*
     * v1.16.0（#3）：把「抓错页面」从「规则失效」里分出来。
     * 走到这里说明目录页请求成功、规则也跑完、但一条节点都没抽到，
     * 而详情页与目录页地址相同 —— 这才是需要用户去改选择器的情形。
     * 若两者不同，说明站点结构变了（原来能抽到的选择器现在落空），
     * 提示里要带上目录页地址，用户才有的放矢。
     */
    const tb = SRC.detail && SRC.detail.tocBase;
    const bl = SRC.detail && SRC.detail.book && SRC.detail.book.link;
    if (tb && bl && tb !== bl) return t('src.tocEmptyOnTocPage', { url: String(tb).slice(0, 100) });
    return t('src.tocEmpty');
  }
  SRC._tocProblem = tocProblem;

  /**
   * 加入书架 / 落盘。
   *
   * v1.17.0（#2/#3）重写核心策略。
   *
   * 用户报的两个 bug 是同一根因的两个侧面：
   *   #2「搜索小说时必须搜索拉取目录」—— 搜索本身不拉目录，是「加入书架」在拉；
   *   #3「搜索后无法加入书架」—— 因为拉目录失败就把整个入架流程中止了。
   *
   * 目录抓取是整个书源链路里最脆弱的一环（站点改版、反爬、目录页分离、
   * 需要登录），把它设成入架的前置条件，等于让一本书能否进书架取决于
   * 站点最不稳定的那个页面。这没有道理：用户点「加入书架」要的是**把书收进来**，
   * 不是「立刻把全本抓完」。
   *
   * 现在拆成「先入架，后补正文」：
   *   1) 目录拿得到 → 直接抓正文（原行为，一次到位）；
   *   2) 目录拿不到 → **仍然入架**，只是 chapters=0、正文待缓存，
   *      并在详情页给「补目录」入口。用户随时可以在书架看到这本书。
   *   3) opts.toDir（只落盘）仍要求有目录 —— 没有章节就没东西可落。
   */
  async function download(book, btn, chaptersPre, opts) {
    opts = opts || {};
    const src = findSource(book) || {};   /* v1.15.0（#1）：防重名错配 */
    const old = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span>`;
    }
    const restore = () => { if (btn) { btn.disabled = false; btn.textContent = old; } };

    /* 书源被删了就没法抓任何东西，这时只登记条目就是自欺欺人 */
    if (!src || !src.name) {
      restore();
      UI.toast(t('src.tocNoSource'), 'err');
      return;
    }

    /*
     * v1.19.0（#9）：加入书架前检查同名书，弹窗询问是否替换。
     * 只对「加入书架」路径生效（opts.toDir 只是落盘，不碰书架）。
     * 替换 = 先删掉同名旧条目（含磁盘文件），再把新书入架；用户取消则中止，
     * 不改变现有书架内容。同名不同 id 才算冲突（同 id 是同一条目，直接更新即可）。
     */
    if (!opts.toDir) {
      const newTitle = String(book.name || book.title || '').trim();
      const newAuthor = String(book.author || '').trim();
      const same = newTitle && S.findSameTitle ? S.findSameTitle(newTitle, newAuthor, null) : null;
      /* 同一来源同一链接就是同一条目（重复点「加入书架」更新正文），不算冲突 */
      const sameEntry = same && String(same.link || '') === String(book.link || '')
        && String(same.sourceUrl || '') === String(book.sourceUrl || '');
      if (same && !sameEntry) {
        const ok = await UI.confirm(t('src.sameNameReplace', {
          name: same.title || newTitle,
          old: [same.author, same.format].filter(Boolean).join(' · ') || t('card.unknown'),
          nw: [newAuthor, book.sourceName || src.name || ''].filter(Boolean).join(' · '),
        }), { ok: t('src.sameNameOk'), cancel: t('src.sameNameCancel') });
        if (!ok) { restore(); return; }
        /* 用户确认替换：先清掉旧条目（磁盘 + 索引） */
        try {
          if (window.LIB && LIB.purgeBook) await LIB.purgeBook(same.id);
          else S.removeBooks([same.id]);
        } catch (_) { S.removeBooks([same.id]); }
      }
    }

    let chapters = chaptersPre;
    let detail = null;
    let tocErr = '';
    let toc = { ok: true, data: chapters || [] };
    if (!chapters || !chapters.length) {
      /*
       * v1.16.0（#3）：走合并入口，让它自己按 tocUrl 找到真正的目录页。
       * v1.17.0：**失败不再中止**，只是记下原因，继续走「先入架」。
       */
      const r = await window.folio.sourceDetailToc(src, book.link);
      detail = (r && r.ok && r.data && r.data.detail) || null;
      toc = {
        ok: !!(r && r.ok),
        data: (r && r.ok && r.data && r.data.chapters) || [],
        error: (r && r.ok && r.data && r.data.tocErr) || (r && !r.ok && r.error) || '',
      };
      tocErr = toc.error;
      chapters = toc.data;
    }

    /* 目录为空：先入架（只在落盘模式下拒绝——没有章节就无从落盘） */
    if (!chapters.length) {
      if (opts.toDir) {
        restore();
        UI.toast(tocProblem(false, toc.ok ? '' : tocErr, ''), 'err');
        return;
      }
      await addShelfWithoutToc(book, src, detail, tocErr);
      restore();
      return;
    }

    UI.job(t('src.downloading', { done: 0, total: chapters.length }), 0);
    const unsub = window.folio.onDownloadProgress((p) => {
      UI.job(t('src.downloading', { done: p.done, total: p.total }), p.done / p.total * 100);
    });

    const concurrency = dlCfg().concurrency || 4;
    const r = await window.folio.downloadBook({ source: src, book, chapters, concurrency });
    unsub();
    UI.jobEnd();
    restore();

    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }

    if (opts.toDir) {
      // 只落盘：把抓到的正文写入用户选定目录，不进入书架
      const saved = await window.folio.saveToDir({
        dir: dlCfg().dir,
        filename: safeName(r.data.book.title) + '.txt',
        bookId: r.data.book.id,
      });
      if (saved.ok) UI.toast(t('dl.downloaded', { path: saved.data.path }));
      else UI.toast(t('msg.err', { msg: saved.error }), 'err');
      return;
    }

    S.upsertBook(r.data.book);
    App.refreshCounts();
    window.LIB.render();
    UI.toast(t('src.downloaded', { name: r.data.book.title }));
    /*
     * v1.10.0（#5）：加入成功后重绘在线结果，这条的按钮立刻变成「已加入书架」。
     * 只改当前按钮的文案不够——用户可能同时搜到同一本书的多个来源，
     * 那些条目的状态也该一起更新。
     */
    try { renderOnline(); } catch (_) {}
  }

  /**
   * 目录抓不到时的入架路径（v1.17.0 #2/#3）。
   *
   * 只登记元数据，正文留空。随后：
   *   · 详情页显示「目录待补齐」+「补目录」按钮；
   *   · 阅读器打开时会给明确提示并提供重试（见 reader.js 的 noContent 分支）。
   *
   * 为什么要给「补目录」而不是静默留白：用户看到书进了书架，点开却是空的，
   * 会以为「加了个假书」。明确告诉他缺什么、并且一键能重试，才是可用的状态。
   */
  async function addShelfWithoutToc(book, src, detail, tocErr) {
    const r = await window.folio.addToShelf({ source: src, book, chapters: [], detail });
    if (!r || !r.ok) {
      UI.toast(t('msg.err', { msg: (r && r.error) || '' }), 'err');
      return null;
    }
    const nb = r.data && r.data.book;
    if (!nb) return null;
    /* 把失败原因挂到条目上，详情页据此解释「为什么目录是空的」 */
    nb.tocErr = tocErr || '';
    S.upsertBook(nb);
    App.refreshCounts();
    try { window.LIB.render(); } catch (_) {}
    /*
     * 文案要明确「已经进书架了」，否则用户会以为又失败了。
     * 用 warn 色而不是 err 色 —— 这不是失败，是一件带后续动作的成功。
     */
    UI.toast(t('src.addedNoToc', { name: nb.title }), 'warn');
    try { renderOnline(); } catch (_) {}
    return nb;
  }
  SRC.addShelfWithoutToc = addShelfWithoutToc;

  /**
   * 补目录（v1.17.0 #2/#3）：对已经入架但没有目录的书重新抓一次目录。
   * 成功后把章节表写进条目，用户就能正常点开读了。
   */
  async function refillToc(bookId) {
    const b = S.findBook(bookId);
    if (!b) return { ok: false, error: 'not found' };
    const book = { link: b.link, sourceName: b.sourceName, sourceUrl: b.sourceUrl, name: b.title };
    const src = findSource(book);
    if (!src) return { ok: false, error: t('src.tocNoSource') };
    const r = await window.folio.sourceDetailToc(src, b.link);
    const chapters = (r && r.ok && r.data && r.data.chapters) || [];
    const err = (r && r.ok && r.data && r.data.tocErr) || (r && !r.ok && r.error) || '';
    if (!chapters.length) return { ok: false, error: err || t('src.tocEmpty') };
    b.chapters = chapters.length;
    b.tocErr = '';
    S.upsertBook(b);
    /* 章节表落到正文文件里，阅读器才能按章节读 */
    try {
      await window.folio.downloadBook({
        source: src,
        book,
        chapters,
        concurrency: dlCfg().concurrency || 4,
      });
    } catch (_) { /* 正文抓取失败不影响目录已补齐 */ }
    try { window.LIB.render(); } catch (_) {}
    return { ok: true, chapters: chapters.length };
  }
  SRC.refillToc = refillToc;

  window.SRC = SRC;
})();
