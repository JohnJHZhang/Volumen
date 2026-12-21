/* Folio — 应用入口：UI 基础组件、视图切换、书架、拖放、i18n 应用 */
(function () {
  'use strict';
  const { $, $$, el, esc, t } = U;
  const App = {};

  /* ================= UI 基础组件 ================= */
  const UI = {};

  UI.toast = function (msg, kind) {
    const box = $('#toasts');
    // 同一句话只保留最新一条，避免连续切换设置时堆叠
    U.$$('.toast', box).forEach((old) => {
      if (old.dataset.msg === msg) { clearTimeout(old.__timer); old.remove(); }
    });
    const n = el('div', 'toast' + (kind === 'err' ? ' err' : ''));
    n.dataset.msg = msg;
    n.innerHTML = `${kind === 'err' ? ICON.info : ICON.check}<span>${esc(msg)}</span>`;
    box.appendChild(n);
    // 最多同时显示 3 条，超出时立刻回收最旧的
    const all = U.$$('.toast', box);
    if (all.length > 3) all.slice(0, all.length - 3).forEach((x) => { clearTimeout(x.__timer); x.remove(); });
    n.__timer = setTimeout(() => {
      n.classList.add('out');
      setTimeout(() => n.remove(), 220);
    }, kind === 'err' ? 3600 : 2200);
  };

  UI.confirm = function (msg, opts) {
    return new Promise((resolve) => {
      const scrim = $('#scrim'), sheet = $('#sheet');
      $('#sheetTitle').textContent = (opts && opts.title) || t('msg.confirm');
      $('#sheetText').textContent = msg;
      $('#sheetInput').classList.add('hide');
      $('#sheetOk').textContent = (opts && opts.ok) || t('msg.yes');
      $('#sheetCancel').textContent = (opts && opts.cancel) || t('msg.cancel');
      const extra = $('#sheetExtra');
      if (extra) {
        extra.classList.toggle('hide', !(opts && opts.extra));
        extra.textContent = (opts && opts.extra) || '';
      }
      scrim.classList.add('on'); sheet.classList.add('on');

      const done = (v) => {
        scrim.classList.remove('on'); sheet.classList.remove('on');
        $('#sheetOk').onclick = null; $('#sheetCancel').onclick = null;
        if (extra) extra.onclick = null;
        scrim.onclick = null;
        resolve(v);
      };
      $('#sheetOk').onclick = () => done(true);
      $('#sheetCancel').onclick = () => done(false);
      if (extra && opts && opts.extra) extra.onclick = () => done('extra');
      scrim.onclick = () => done(false);
    });
  };

  /**
   * v1.19.3（#3）：三选项确认弹窗 —— 返回 'ok' / 'extra' / 'cancel'。
   * 用于本地导入同名书：「替换」「保留两者」「取消」。
   */
  UI.confirm3 = function (msg, opts) {
    return new Promise((resolve) => {
      const scrim = $('#scrim'), sheet = $('#sheet');
      const extra = $('#sheetExtra');
      $('#sheetTitle').textContent = (opts && opts.title) || t('msg.confirm');
      $('#sheetText').textContent = msg;
      $('#sheetInput').classList.add('hide');
      $('#sheetOk').textContent = (opts && opts.ok) || t('msg.yes');
      $('#sheetCancel').textContent = (opts && opts.cancel) || t('msg.cancel');
      if (extra) {
        extra.classList.toggle('hide', !(opts && opts.extra));
        extra.textContent = (opts && opts.extra) || '';
      }
      scrim.classList.add('on'); sheet.classList.add('on');

      const done = (v) => {
        scrim.classList.remove('on'); sheet.classList.remove('on');
        $('#sheetOk').onclick = null; $('#sheetCancel').onclick = null;
        if (extra) extra.onclick = null;
        scrim.onclick = null;
        resolve(v);
      };
      $('#sheetOk').onclick = () => done('ok');
      $('#sheetCancel').onclick = () => done('cancel');
      if (extra) extra.onclick = () => done('extra');
      scrim.onclick = () => done('cancel');
    });
  };

  UI.prompt = function (title, def, hint) {
    return new Promise((resolve) => {
      const scrim = $('#scrim'), sheet = $('#sheet'), inp = $('#sheetInput');
      $('#sheetTitle').textContent = title;
      $('#sheetText').textContent = hint || '';
      inp.classList.remove('hide');
      inp.value = def || '';
      const extra = $('#sheetExtra');
      if (extra) extra.classList.add('hide');
      $('#sheetOk').textContent = t('msg.confirm');
      $('#sheetCancel').textContent = t('msg.cancel');
      scrim.classList.add('on'); sheet.classList.add('on');
      setTimeout(() => { inp.focus(); inp.select(); }, 60);

      const done = (v) => {
        scrim.classList.remove('on'); sheet.classList.remove('on');
        $('#sheetOk').onclick = null; $('#sheetCancel').onclick = null;
        if (extra) extra.onclick = null;
        inp.onkeydown = null; scrim.onclick = null;
        resolve(v);
      };
      $('#sheetOk').onclick = () => done(inp.value.trim());
      $('#sheetCancel').onclick = () => done(null);
      scrim.onclick = () => done(null);
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') done(inp.value.trim());
        if (e.key === 'Escape') done(null);
      };
    });
  };

  function buildMenu(items) {
    const m = $('#menu');
    m.innerHTML = items.map((it, i) => {
      if (it.sep) return '<div class="menu-sep"></div>';
      if (it.labelText) return `<div class="menu-label">${esc(it.labelText)}</div>`;
      const ico = it.icon && ICON[it.icon] ? `<span style="display:grid;place-items:center;width:15px;opacity:.75">${ICON[it.icon]}</span>` : '<span style="width:15px"></span>';
      return `<div class="menu-item ${it.on ? 'on' : ''} ${it.danger ? 'danger' : ''}" data-mi="${i}"
        ${it.danger ? 'style="color:#d93025"' : ''}>
        ${ico}<span>${esc(it.label)}</span>${it.hint ? `<span class="k">${esc(it.hint)}</span>` : ''}</div>`;
    }).join('');
    m.querySelectorAll('[data-mi]').forEach((n) => {
      n.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const it = items[Number(n.dataset.mi)];
        hideMenu();
        if (it && it.onClick) it.onClick(ev);
      });
    });
    return m;
  }

  function hideMenu() { $('#menu').classList.remove('on'); }

  // 记录"菜单刚被打开"，用于让打开它的那次点击不触发全局关闭
  let menuJustOpened = false;

  UI.menuAt = function (pos, items) {
    const m = buildMenu(items);
    m.classList.add('on');
    m.style.left = '0px'; m.style.top = '0px';
    const r = m.getBoundingClientRect();
    const x = Math.min(Math.max(8, pos.x), window.innerWidth - r.width - 8);
    const y = Math.min(Math.max(8, pos.y), window.innerHeight - r.height - 8);
    m.style.left = x + 'px'; m.style.top = y + 'px';
    // 同一轮点击的冒泡结束后立刻复位，后续点击照常关闭
    menuJustOpened = true;
    setTimeout(() => { menuJustOpened = false; }, 0);
  };

  UI.menu = function (ev, items) {
    // 关键：菜单由本次点击打开，若让事件继续冒泡到 document，
    // 全局的 hideMenu 会立刻把它关掉，表现为"点了没反应"
    if (ev && ev.stopPropagation) ev.stopPropagation();
    if (ev && ev.preventDefault) ev.preventDefault();
    const r = ev.currentTarget && ev.currentTarget.getBoundingClientRect
      ? ev.currentTarget.getBoundingClientRect()
      : { left: ev.clientX, right: ev.clientX, top: ev.clientY, bottom: ev.clientY };
    UI.menuAt({ x: r.left, y: r.bottom + 6 }, items);
  };

  UI.job = function (title, pct) {
    const j = $('#job');
    j.classList.add('on');
    $('#jobTitle').textContent = title;
    $('#jobBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    const m = String(title).match(/(\d+)\s*\/\s*(\d+)/);
    $('#jobNum').textContent = m ? Math.round((m[1] / m[2]) * 100) + '%' : '';
  };
  UI.jobEnd = function () {
    $('#job').classList.remove('on');
  };

  window.UI = UI;

  document.addEventListener('click', (e) => {
    if (e.target.closest('#menu')) return;
    // 刚由本次点击打开的菜单不应被同一次点击关掉：
    // 打开动作发生在冒泡到 document 之前，这里用一个短暂标记跳过本次
    if (menuJustOpened) { menuJustOpened = false; return; }
    hideMenu();
  });
  window.addEventListener('resize', hideMenu);
  document.addEventListener('scroll', hideMenu, true);

  /* ================= 视图切换 ================= */

  /**
   * v1.10.0（#4）：模块内搜索框的占位文案。
   * 每个模块只说自己的范围，用户一眼能看出「只搜这里」。
   */
  const LOCAL_PLACEHOLDER = {
    library: 'search.localLibrary',
    audiobooks: 'search.localAudio',
    comics: 'search.localComic',
    favorites: 'search.localFav',
    privacy: 'search.localPrivacy',
  };

  App.goto = function (view) {
    S.state.view = view;
    $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));

    // 最近阅读、收藏、有声书、漫画与书架共用同一个视图容器（内容由 filtered() 按 view 过滤）
    const container = (view === 'recent' || view === 'favorites' || view === 'audiobooks')
      ? 'library' : view;
    $$('.view').forEach((v) => v.classList.toggle('on', v.id === 'view-' + container));

    const libraryish = view === 'library' || view === 'favorites' || view === 'recent'
      || view === 'audiobooks' || view === 'comics' || view === 'search';
    const isHome = view === 'home';
    const noChrome = view === 'settings' || view === 'privacy';
    /*
     * v1.19.4（#3）：隐私空间也要能看右侧详情。
     * 隐私空间不在 libraryish 里（它有自己的锁屏与渲染），但 #detail 面板
     * 必须跟着显示；未解锁时锁屏上没有可选中条目，详情面板自动回空态。
     */
    const showDetail = libraryish || view === 'privacy';
    // 详情面板只在书架类视图与隐私空间中显示
    $('#detail').style.display = showDetail ? '' : 'none';
    $('#viewSeg').classList.toggle('hide', !libraryish);
    $('#btnSort').classList.toggle('hide', !libraryish);
    $('#btnFilter').classList.toggle('hide', !libraryish);
    $('#btnImport').classList.toggle('hide', noChrome || isHome);
    if (isHome) { $('#viewSeg').classList.add('hide'); $('#btnSort').classList.add('hide'); $('#btnFilter').classList.add('hide'); }
    $('#btnDetail').classList.toggle('hide', noChrome && view !== 'privacy');

    /*
     * v1.10.0（#4）：模块内搜索框只在「书架 / 有声书 / 漫画 / 收藏 / 隐私空间」出现。
     * 搜索模块自己有大搜索框，最近阅读与首页不需要，书源与设置没有书籍列表。
     */
    const LOCAL_SEARCH_VIEWS = ['library', 'audiobooks', 'comics', 'favorites', 'privacy'];
    const showTbSearch = LOCAL_SEARCH_VIEWS.includes(view);
    const tbS = $('#tbSearch');
    if (tbS) {
      tbS.classList.toggle('hide', !showTbSearch);
      const inp = $('#tbSearchInput');
      /* 切模块时把输入框同步成该模块自己的关键词，避免看到上一个模块的词 */
      if (inp && showTbSearch) {
        inp.value = (S.state.localQuery && S.state.localQuery[view]) || '';
        const clr = $('#tbSearchClear');
        if (clr) clr.classList.toggle('hide', !inp.value);
      }
      if (inp) {
        inp.placeholder = t(LOCAL_PLACEHOLDER[view] || 'search.local');
      }
    }

    if (view === 'home') {
      // v1.8.0：首页数据看板
      $('#viewTitle').textContent = t('nav.home');
      $('#viewMeta').textContent = t('home.meta');
      if (window.HOME) HOME.render();
    } else if (view === 'sources') {
      // v1.6.0：书源改为一级目录（hub）+ 二级目录（已导入书源），标题与计数交给 showPane 维护
      /*
       * v1.10.0（#2）：功能管理的各模块也有了二级页（#srcPaneSub）。
       * showPane 会把二级页收起，所以先记下用户上次停留的模块，
       * 等 showPane 归位后再重新打开，避免每次切回都退回一级页。
       */
      const sub = (window.TOOLS && TOOLS.sub) || null;
      if (SRC.showPane) SRC.showPane(SRC.pane || 'hub');
      SRC.render();
      if (sub && window.TOOLS && TOOLS.showPanel) TOOLS.showPanel(sub);
    } else if (view === 'settings') {
      $('#viewTitle').textContent = t('set.title');
      $('#viewMeta').textContent = 'v' + (S.state.sys.version || '1.19.5');
      SETTINGS.render();
    } else if (view === 'privacy') {
      // 未设密码时先引导设置，已设密码且锁定时要求解锁
      if (window.PRIV) PRIV.render();
      $('#viewTitle').textContent = t('nav.privacy');
      const n = S.privateBooks().length;
      $('#viewMeta').textContent = t('privacy.count', { n });
    } else if (view === 'search') {
      $('#viewTitle').textContent = t('nav.search');
      const n = S.filtered().length;
      $('#viewMeta').textContent = S.state.query
        ? t('search.resultCount', { n })
        : t('search.hint');
      LIB.renderSearchFilters();
      LIB.render();
      // v1.6.0：带着关键词进入搜索模块时，同步拉一次书源在线结果
      if (S.state.query && SRC.onQueryChange) SRC.onQueryChange(S.state.query);
      else if (SRC.clearOnline) SRC.clearOnline();
      // 进入搜索模块即聚焦输入框，符合「点了就能打字」的预期
      const si = $('#searchInput');
      if (si) setTimeout(() => si.focus(), 60);
    } else {
      const map = {
        recent: 'nav.recent', favorites: 'nav.favorites',
        audiobooks: 'nav.audiobooks', comics: 'nav.comics', library: 'nav.library',
      };
      const tv = t(map[view] || 'nav.library');
      if (tv !== (map[view] || 'nav.library')) $('#viewTitle').textContent = tv;
      LIB.render();
    }
    /*
     * v1.17.0（#6）：切视图后全选按钮的显隐与状态要重算。
     * 放在 goto 末尾统一收口，隐私空间（不走 LIB.render）也能跟上。
     */
    if (window.LIB && LIB.syncSelectAllBtn) LIB.syncSelectAllBtn();
    /*
     * v1.19.4（#3）：离开隐私空间起 5 分钟自动锁定计时；回到隐私空间撤表。
     * 放在 goto 末尾、所有分支之后，保证任何切视图路径都会走到。
     */
    if (window.PRIV && PRIV.onViewChange) PRIV.onViewChange(view);
    /*
     * v1.19.5（#1）：分组条随视图切换重绘 —— 只有书架 / 有声书 / 漫画显示；
     * 进入带分组的模块时若选中的分组不属于本模块，回到模块首页（默认分组）。
     */
    if (S.state.shelfId && S.shelfBelongsTo && !S.shelfBelongsTo(S.state.shelfId, view)) S.state.shelfId = null;
    renderShelves();
    $('#content').scrollTop = 0;
  };

  /* ================= 分组（融入各模块，不再独立展示） ================= */

  /**
   * 哪些模块需要显示分组筛选入口。
   * v1.8.1：收紧为「书架 / 有声书 / 漫画 / 隐私空间」四个模块——
   * 分组数据在这四个模块之间互相独立，其余模块（最近阅读、收藏、搜索、
   * 书源、设置）不显示分组，避免出现「同一个分组在五六个地方都能看到」。
   */
  const GROUP_VIEWS = ['library', 'audiobooks', 'comics', 'privacy'];

  /**
   * v1.19.5（#1）：分组条从侧栏搬到内容区顶部（表格列标题上方）。
   * 书架 / 有声书 / 收藏 / 最近阅读共用 #view-library 容器，分组条用 #grpBar；
   * 漫画用 #cmGrpBar；隐私空间自带 #privBody 内的分组条（privacy.js 渲染）。
   */
  function grpBarFor(view) {
    if (view === 'comics') return $('#cmGrpBar');
    if (view === 'library' || view === 'audiobooks') return $('#grpBar');
    return null;
  }

  /**
   * v1.8.0：分组不再是左侧独立模块，而是各模块内部的一个筛选维度。
   * 这里按当前模块统计组内条目数——书架只数图书，有声书只数音频，
   * 漫画只数漫画，隐私空间只数隐私条目，避免出现「0 本的分组」。
   *
   * v1.19.5（#1）：计数改用 S.bookInShelf 语义 —— 默认分组统计的是
   * 「未归属任何自定义分组」的条目，条目被移到其他分组后默认分组计数随之减少。
   */
  function groupCount(shelfId) {
    const v = S.state.view;
    const pool = S.moduleBooks ? S.moduleBooks(v) : S.books();
    return pool.filter((b) => (S.bookInShelf ? S.bookInShelf(b, shelfId) : b.shelfId === shelfId)).length;
  }

  /** 当前分组是否为选中态：未选任何分组（模块首页）等价于选中默认分组 */
  function isShelfActive(shelfId, view) {
    const cur = S.state.shelfId;
    if (!cur) {
      const def = S.defaultShelfOf ? S.defaultShelfOf(view) : null;
      return !!def && def.id === shelfId;
    }
    return cur === shelfId;
  }

  function shelfChipHTML(s, n) {
    const on = isShelfActive(s.id, S.state.view);
    const def = !!s.isDefault;
    return `<div class="grp-chip ${on ? 'on' : ''} ${def ? 'is-default' : ''}" data-gshelf="${esc(s.id)}" role="button" tabindex="0" title="${esc(def ? t('shelf.default') : s.name)}">
      <span class="grp-name">${esc(def ? t('shelf.default') : s.name)}</span>
      ${n ? `<i class="grp-cnt">${n}</i>` : ''}
      ${def ? '' : `<span class="grp-more" data-sm="${esc(s.id)}" title="${esc(t('shelf.menu'))}">${ICON.more}</span>`}
    </div>`;
  }

  function renderShelves() {
    const view = S.state.view;
    const barLib = $('#grpBar');
    const barCm = $('#cmGrpBar');
    // 先全部收起，再按当前模块点亮对应的那一条
    [barLib, barCm].forEach((b) => { if (b) b.style.display = 'none'; });

    const bar = grpBarFor(view);
    // 分组入口只在书架 / 有声书 / 漫画出现（隐私空间自带分组条，其余模块没有分组）
    if (!bar) return;
    bar.style.display = '';

    /*
     * v1.8.1：只取当前模块自己的分组。
     * v1.19.5（#1）：默认分组永远排第一（state.shelvesOf 已保证），且不可删除。
     */
    const arr = S.shelvesOf ? S.shelvesOf(view) : S.shelves();

    // 当前选中的分组如果不属于本模块（例如刚切换模块），自动回到模块首页
    if (S.state.shelfId && S.shelfBelongsTo && !S.shelfBelongsTo(S.state.shelfId, view)) {
      S.state.shelfId = null;
    }

    const list = bar.querySelector('.grp-list');
    if (!list) return;
    list.innerHTML = arr.map((s) => shelfChipHTML(s, groupCount(s.id))).join('');

    list.querySelectorAll('.grp-chip').forEach((n) => {
      n.addEventListener('click', (e) => {
        if (e.target.closest('[data-sm]')) return;
        const id = n.dataset.gshelf;
        const s = arr.find((x) => x.id === id);
        if (!s) return;
        if (s.isDefault) {
          // 默认分组 = 模块首页：清空筛选即回到首页
          S.state.shelfId = null;
        } else {
          // 再次点击同一分组回到默认分组（模块首页），不再取消到「全部」
          S.state.shelfId = (S.state.shelfId === id) ? null : id;
        }
        renderShelves();
        LIB.render();
      });
    });
    list.querySelectorAll('[data-sm]').forEach((n) => {
      n.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = n.dataset.sm;
        const s = S.shelvesOf(view).find((x) => x.id === id);
        if (!s || s.isDefault) return;
        UI.menu(e, [
          {
            label: t('shelf.menu.rename'), icon: 'text', onClick: async () => {
              const v = await UI.prompt(t('shelf.menu.rename'), s.name);
              if (v) { S.renameShelf(id, v); renderShelves(); LIB.render(); }
            },
          },
          {
            label: t('shelf.menu.delete'), icon: 'trash', danger: true, onClick: async () => {
              const ok = await UI.confirm(t('shelf.confirmDelete'));
              if (ok) { S.removeShelf(id); renderShelves(); LIB.render(); }
            },
          },
        ]);
      });
    });
  }

  /** 在当前模块新建分组（分组条 + 按钮共用；重名校验只在同模块内做） */
  async function createShelfInView() {
    const view = S.state.view;
    if (!GROUP_VIEWS.includes(view)) return;
    const v = await UI.prompt(t('shelf.new'), '', t('shelf.newName'));
    if (!v) return;
    const name = String(v).trim();
    if (!name) return;
    if (S.shelvesOf(view).some((s) => s.name === name || (s.isDefault && name === t('shelf.default')))) {
      UI.toast(t('msg.dupName'), 'err');
      return;
    }
    S.addShelf(name, null, view);
    if (view === 'privacy' && window.PRIV) PRIV.render();
    renderShelves();
    App.refreshCounts();
    UI.toast(t('msg.shelfCreated', { name }));
  }

  App.refreshCounts = function () {
    // 计数一律排除隐私条目，避免通过徽标数字泄露隐私空间规模
    const list = S.books().filter((b) => !b.private);
    const $cntAll = $('#cntAll');
    const $cntFav = $('#cntFav');
    const $cntRecent = $('#cntRecent');
    const $cntSrc = $('#cntSrc');
    const $cntAbook = $('#cntAbook');
    if ($cntAll) $cntAll.textContent = list.length;
    if ($cntFav) $cntFav.textContent = list.filter((b) => b.favorite).length;
    if ($cntRecent) $cntRecent.textContent = list.filter((b) => b.lastReadAt).length;
    if ($cntSrc) $cntSrc.textContent = SRC.sources().length;
    if ($cntAbook) {
      $cntAbook.textContent = list.filter((b) => {
        const k = U.typeKey(b);
        return k === 'audiobook' || k === 'audio';
      }).length;
    }
    const $cntPriv = $('#cntPrivacy');
    if ($cntPriv) $cntPriv.textContent = S.privateBooks().length;
    renderShelves();
  };

  /* ================= 侧栏导航 ================= */
  function bindNav() {
    $$('.nav-item').forEach((n) => {
      if (n.__navBound) return;
      n.__navBound = true;
      n.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const view = n.dataset.view;
        if (!view) return;
        // 从侧栏进入书架类视图时清掉书架过滤，避免“点了没反应”的错觉
        if (view === 'library' || view === 'recent' || view === 'favorites'
          || view === 'audiobooks' || view === 'comics') {
          S.state.shelfId = null;
        }
        App.goto(view);
        renderShelves();
      });
    });
  }

  /* ================= 排序 / 筛选 / 视图按钮 ================= */
  function bindToolbar() {
    $$('#viewSeg button').forEach((b) => {
      b.addEventListener('click', () => {
        S.state.settings.viewMode = b.dataset.mode;
        $$('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
        S.saveSettings();
        LIB.render();
      });
    });

    $('#btnSort').addEventListener('click', (e) => {
      const st = S.state.settings;
      const keys = [
        ['added', 'tool.sort.added'], ['title', 'tool.sort.title'], ['author', 'tool.sort.author'],
        ['words', 'tool.sort.words'], ['progress', 'tool.sort.progress'],
        ['size', 'tool.sort.size'], ['recent', 'tool.sort.recent'],
      ];
      UI.menu(e, keys.map(([k, lk]) => ({
        label: t(lk), on: st.sortKey === k,
        hint: st.sortKey === k ? (st.sortDir === 'asc' ? '↑' : '↓') : '',
        onClick: () => {
          if (st.sortKey === k) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
          else { st.sortKey = k; st.sortDir = (k === 'title' || k === 'author') ? 'asc' : 'desc'; }
          S.saveSettings(); LIB.render();
        },
      })).concat([
        { sep: true },
        {
          label: t('tool.asc'), on: st.sortDir === 'asc',
          onClick: () => { st.sortDir = 'asc'; S.saveSettings(); LIB.render(); },
        },
        {
          label: t('tool.desc'), on: st.sortDir === 'desc',
          onClick: () => { st.sortDir = 'desc'; S.saveSettings(); LIB.render(); },
        },
      ]));
    });

    $('#btnFilter').addEventListener('click', (e) => {
      const cur = S.state.settings.filterType;
      /* v1.19.0（#8）：取消「语音」类型筛选（音频统一归入有声书模块） */
      const items = [['all', 'filter.all'], ['book', 'filter.book'], ['text', 'filter.text'],
        ['comic', 'filter.comic'], ['fav', 'filter.fav'], ['unread', 'filter.unread'],
        ['reading', 'filter.reading'], ['done', 'filter.done']];
      UI.menu(e, items.map(([k, lk]) => ({
        label: t(lk), on: cur === k,
        onClick: () => {
          S.state.settings.filterType = k;
          S.saveSettings(); LIB.render();
          UI.toast(t('msg.filterApplied', { name: t(lk) }));
        },
      })));
    });

    $('#btnDetail').addEventListener('click', () => LIB.toggleDetail());
    /* v1.17.0（#6）：工具栏全选 —— 没进多选时先自动进入，再灌满当前可见列表 */
    $('#btnSelectAll').addEventListener('click', () => LIB.selectAll());
    $('#btnDetailClose').addEventListener('click', () => LIB.toggleDetail(false));
    $('#btnSidebar').addEventListener('click', () => {
      $('#app').classList.toggle('sidebar-collapsed');
      S.state.settings.sidebarOpen = !$('#app').classList.contains('sidebar-collapsed');
      S.saveSettings();
    });
    $('#btnImport').addEventListener('click', () => LIB.importDialog());
    // v1.19.5（#1）：新建分组入口挂在内容区顶部分组条（书架 / 有声书 / 漫画各一个）
    ['#btnNewShelf', '#cmNewShelf'].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.addEventListener('click', () => createShelfInView());
    });

    const sq = U.debounce(() => {
      LIB.render();
      LIB.renderSearchMeta();
    }, 130);

    /*
     * v1.12.0（#2）：搜索框的显式提交。
     * 输入即搜的体验保留（打字时结果已经在刷新），这个按钮负责
     * 「我现在就要搜」这件事：跳过 420ms 防抖立即发起在线检索，
     * 同时把关键词写进历史。空输入时按钮是禁用态，不会点了没反应。
     */
    const runSearch = (opts) => {
      const raw = ($('#searchInput') || {}).value || '';
      const kw = raw.trim();
      if (!kw) return;
      S.state.query = raw;
      if (S.state.view !== 'search') App.goto('search');
      LIB.render();
      LIB.renderSearchMeta();
      if (kw) { S.pushSearchHistory(kw); LIB.renderSearchHistory(); }
      /*
       * v1.17.0（#4）：搜索方式分两路。
       *   网页 —— 抓搜索引擎结果页，在本机识别站点（不走书源规则）；
       *   书源 —— 原有链路，在已导入的书源里并发检索。
       * 两者互斥：一次搜索只有一种模式在跑，否则结果区会并存两批互相矛盾的东西。
       */
      if (window.WS && WS.mode() === 'web') {
        if (SRC.clearOnline) SRC.clearOnline();
        WS.search(kw);
        return;
      }
      if (window.WS) WS.hide();
      /* force：绕过「关键词没变就不重搜」的短路，用户点了就一定有响应 */
      if (SRC.searchOnline && S.state.settings.onlineSearch !== false) {
        if (opts && opts.force) SRC.clearOnlineCache && SRC.clearOnlineCache();
        SRC.searchOnline(kw, { force: true });
      } else if (SRC.onQueryChange) {
        SRC.onQueryChange(raw);
      }
    };
    App.runSearch = runSearch;

    /** 有内容才让搜索按钮可点，空输入时淡出 */
    const syncGoBtn = () => {
      const btn = $('#searchGo');
      if (!btn) return;
      const has = !!((($('#searchInput') || {}).value) || '').trim();
      btn.disabled = !has;
      btn.classList.toggle('off', !has);
    };
    App.syncSearchGoBtn = syncGoBtn;

    const $si = $('#searchInput');
    if ($si) {
      $si.addEventListener('input', (e) => {
        const v = e.target.value;
        S.state.query = v;
        syncGoBtn();
        // 在书架上打字也自动进入搜索模块，否则结果无处可落
        if (S.state.view !== 'search' && S.state.query) App.goto('search');
        else sq();
        /*
         * v1.15.0（#5）：打字不再自动打网络。
         *
         * 老实现这里挂着 `SRC.onQueryChange(e.target.value)`，它内部是
         * 420ms 防抖后直接调 searchOnline —— 效果是「刚敲完两个字，整轮
         * 989 个书源已经在跑了」，用户根本没点搜索，结果却自己冒出来，
         * 中途还不断重排列表。用户明确要求：只有点搜索 / 回车才检索书源。
         *
         * 现在只做两件事：
         *   1. 本地书架结果照样实时过滤（sq，纯内存，不联网）；
         *   2. 输入框被清空时，收掉上一轮的在线结果区，别让它挂在空关键词下。
         * 真正的书源检索统一由 runSearch() 触发。
         */
        if (!v.trim() && SRC.clearOnline) SRC.clearOnline();
      });
      $si.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.target.value = ''; S.state.query = '';
          syncGoBtn();
          LIB.render(); LIB.renderSearchMeta();
          if (SRC.clearOnline) SRC.clearOnline();
        }
        /*
         * v1.15.0（#5）：回车 = 点搜索。
         * 原来回车只写搜索历史，不发起检索，用户按了回车看到没反应，
         * 只能再去点按钮。现在补上 runSearch 与历史两步。
         */
        if (e.key === 'Enter') {
          e.preventDefault();
          runSearch({ force: true });
        }
      });
    }
    const $go = $('#searchGo');
    if ($go) $go.addEventListener('click', () => runSearch());
    syncGoBtn();

    const $sc = $('#searchClear');
    if ($sc) $sc.addEventListener('click', () => LIB.clearSearch());

    /*
     * v1.10.0（#4）：模块内搜索的输入事件。
     * 只写本模块的 localQuery 并重渲染当前模块，不触发书源在线检索，
     * 也不跳转到搜索模块——用户要的是「在这个列表里找」。
     */
    const tbInput = $('#tbSearchInput');
    if (tbInput) {
      const localRender = U.debounce(() => {
        LIB.render();
        App.refreshCounts();
      }, 120);
      tbInput.addEventListener('input', () => {
        const v = tbInput.value;
        if (!S.state.localQuery) S.state.localQuery = {};
        S.state.localQuery[S.state.view] = v;
        const clr = $('#tbSearchClear');
        if (clr) clr.classList.toggle('hide', !v);
        localRender();
      });
      tbInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          tbInput.value = '';
          S.state.localQuery[S.state.view] = '';
          const clr = $('#tbSearchClear');
          if (clr) clr.classList.add('hide');
          LIB.render();
          App.refreshCounts();
        }
      });
    }
    const tbClear = $('#tbSearchClear');
    if (tbClear) {
      tbClear.addEventListener('click', () => {
        const inp = $('#tbSearchInput');
        if (inp) { inp.value = ''; inp.focus(); }
        if (S.state.localQuery) S.state.localQuery[S.state.view] = '';
        tbClear.classList.add('hide');
        LIB.render();
        App.refreshCounts();
      });
    }

    // v1.8.0：一键清空搜索历史
    const $shc = $('#shClear');
    if ($shc) {
      $shc.addEventListener('click', async () => {
        const ok = await UI.confirm(t('search.historyClearConfirm'));
        if (!ok) return;
        S.clearSearchHistory();
        LIB.renderSearchHistory();
        UI.toast(t('search.historyCleared'));
      });
    }

    if (LIB.bindSearchFilters) LIB.bindSearchFilters();
    if (SRC.bindOnlineSwitch) SRC.bindOnlineSwitch();
  }

  /* ================= 拖放导入 ================= */
  function bindDrop() {
    let depth = 0;
    const dz = $('#dropzone');
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      depth++;
      dz.classList.add('on');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) dz.classList.remove('on');
    });
    window.addEventListener('dragover', (e) => { e.preventDefault(); });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      dz.classList.remove('on');
      const files = Array.from(e.dataTransfer.files || [])
        .map((f) => { try { return window.folio.pathOf ? window.folio.pathOf(f) : f.path; } catch (_) { return f.path; } })
        .filter(Boolean);
      if (!files.length) return;
      const imgs = files.filter((f) => /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f));
      const rest = files.filter((f) => !imgs.includes(f));
      if (rest.length) await LIB.importPaths(rest);
      if (imgs.length && !rest.length) {
        const r = await window.folio.importWallpaper(imgs[0]);
        if (r.ok) {
          S.state.settings.wallpaper.rel = r.data.rel;
          S.state.settings.wallpaper.name = r.data.name;
          S.state.settings.wallpaper.dataUrl = '';
          S.saveSettings(); SETTINGS.applyTheme(); SETTINGS.refreshWallpaperUI();
          UI.toast(t('set.wallpaper.active', { name: r.data.name }));
        }
      }
    });
  }

  /* ================= 语言 ================= */
  App.setLanguage = async function (code) {
    S.state.settings.language = code;
    window.I18N.set(code);
    S.saveSettings();
    applyI18n();
    await window.folio.setMenuLabels(menuLabels(code));
    App.goto(S.state.view);
    SETTINGS.render();
    LIB.renderDetail();
    UI.toast(t('msg.langChanged', { name: t('lang.' + code) }));
  };

  function menuLabels(code) {
    const prev = window.I18N.get();
    window.I18N.set(code);
    const keys = ['menu.file', 'menu.edit', 'menu.view', 'menu.window', 'menu.help',
      'menu.importFile', 'menu.importSource',
      'menu.settings', 'menu.about', 'menu.quit', 'menu.close', 'menu.services',
      'menu.hide', 'menu.hideOthers', 'menu.unhide', 'menu.undo', 'menu.redo',
      'menu.cut', 'menu.copy', 'menu.paste', 'menu.selectAll', 'menu.lib', 'menu.sources',
      'menu.reload', 'menu.devtools', 'menu.resetZoom', 'menu.zoomIn', 'menu.zoomOut',
      'menu.fullscreen', 'menu.minimize', 'menu.zoom', 'menu.front'];
    const out = {};
    for (const k of keys) out[k] = t(k);
    window.I18N.set(prev);
    return out;
  }

  function applyI18n() {
    $$('[data-i18n]').forEach((n) => {
      const k = n.dataset.i18n;
      const v = t(k);
      if (v !== k) n.textContent = v;
    });
    // placeholder：支持 data-i18n-ph 通用属性 + 少量历史硬编码
    $$('[data-i18n-ph]').forEach((n) => {
      const v = t(n.dataset.i18nPh);
      if (v && v !== n.dataset.i18nPh) n.placeholder = v;
    });
    const ph = {
      '#searchInput': 'tool.search',
      '#srcUrlInput': 'src.urlPlaceholder',
      '#srcPasteArea': 'src.pasteHint',
      '#srcSearchInput': 'src.searchPlaceholder',
    };
    for (const sel of Object.keys(ph)) {
      const n = $(sel);
      if (n && !n.dataset.i18nPh) n.placeholder = t(ph[sel]);
    }
    /* v1.9.0（#15）：标题跟随应用名，不再写死 */
    const appName = t('app.name');
    document.title = appName + ' — ' + t('app.tagline');
    const tb = $('#tbTitle');
    if (tb) tb.textContent = appName;
    $$('#viewSeg button')[0].title = t('tool.view.grid');
    $$('#viewSeg button')[1].title = t('tool.view.list');
    $$('#viewSeg button')[2].title = t('tool.view.compact');
    $$('#viewSeg button')[3].title = t('tool.view.table');
    $('#btnSort').title = t('tool.sort');
    $('#btnFilter').title = t('tool.filter');
    $('#btnDetail').title = t('detail.title');
    $('#btnImport').title = t('tool.import');
    $('#btnSelectAll').title = t('tool.selectAll');
    ['#btnNewShelf', '#cmNewShelf'].forEach((sel) => {
      const b = $(sel);
      if (b) b.title = t('shelf.new');
    });
    /* v1.9.0：隐私空间工具栏的 title 也要随语言切换 */
    const pvSeg = $$('#privViewSeg button');
    ['grid', 'list', 'compact', 'table'].forEach((m, i) => {
      if (pvSeg[i]) pvSeg[i].title = t('tool.view.' + m);
    });
    const pvSort = $('#privSort');
    if (pvSort) pvSort.title = t('tool.sort');
    const pvType = $('#privType');
    if (pvType) pvType.title = t('tool.filter');
    const pvNew = $('#privNewShelf');
    if (pvNew) pvNew.title = t('shelf.new');
    $('#rdTocBtn').title = t('reader.toc');
    $('#rdFull').title = t('reader.fullscreen');
    $('#rdSet').title = t('reader.settings');
  }
  App.applyI18n = applyI18n;

  /* ================= 启动 ================= */
  async function boot() {
    await S.load();
    const st = S.state.settings;

    const sys = await window.folio.sysInfo();
    if (sys.ok) S.state.sys = sys.data;
    document.documentElement.dataset.platform = S.state.sys.platform || 'darwin';

    window.I18N.set(st.language || 'zh-CN');
    applyI18n();
    await window.folio.setMenuLabels(menuLabels(st.language || 'zh-CN'));

    SETTINGS.applyTheme();
    SETTINGS.init();
    // 先加载自定义字体，再渲染设置与阅读器，避免字体选项缺失
    try { await SETTINGS.loadFonts(); } catch (_) {}
    /*
     * v1.19.3（#5）：启动时就把字体选项渲染出来。
     *
     * 旧实现只有进入设置页（SET.render）或导入字体后才调 renderFontOptions()，
     * 于是用户从未打开过设置页就直接阅读时，阅读浮层里的字体下拉
     * （#rdFontSel）一个 <option> 都没有 —— 打开下拉是空的，选不了字体。
     * 这里在字体加载完成后统一渲染一次，设置页与阅读器两个下拉同时就绪。
     */
    try { SETTINGS.renderFontOptions(); } catch (_) {}

    $$('#viewSeg button').forEach((x) => x.classList.toggle('on', x.dataset.mode === st.viewMode));

    LIB.renderShelves = renderShelves;
    bindNav();
    bindToolbar();
    bindDrop();
    RD.init();
    CM.init();
    AB.init();
    PRIV.init();
    /* v1.17.0（#4）：网页搜书（搜索页的第二种模式） */
    if (window.WS && WS.init) WS.init();
    SRC.init();
    /* v1.9.0：功能管理里的导出 / 书签 / 格式转换 */
    if (window.TOOLS && TOOLS.init) TOOLS.init();
    if (window.REST) REST.init();
    ZL.init();
    IMP.init();

    // 左下角作者信息
    const ver = $('#appVersion');
    if (ver) ver.textContent = 'v' + (S.state.sys.version || '1.19.5');
    /*
     * v1.14.0（#2）：版本更新检测。
     * 放在这里（而不是 init 一开头）是为了让书库渲染、字体加载先跑完；
     * autoCheck 内部还会再等 2.6 秒才真正发请求，冷启动不受影响。
     */
    if (window.UPD) UPD.init();
    /*
     * 左下角外链统一走系统浏览器。
     * 不用 <a target="_blank">：Electron 里会新开一个应用内窗口，
     * 而且主进程的 will-navigate 会把非 file:// 的跳转直接拦掉。
     */
    const links = [
      /* v1.9.0：仓库已更名 Volumen，左下角直指项目仓库 */
      ['#auGithub', 'https://github.com/JohnJHZhang/Volumen'],
      ['#auSite', 'https://johnjhzhang.com'],
    ];
    links.forEach(([sel, url]) => {
      const n = document.querySelector(sel);
      if (!n) return;
      n.addEventListener('click', (e) => {
        e.preventDefault();
        window.folio.openExternal(url);
      });
    });

    // 初始视图
    const q = new URLSearchParams(location.search);
    // 初始视图：导航首项为「搜索」，故默认落在搜索模块
    App.goto(q.get('view') || 'home');
    App.refreshCounts();
    LIB.render();
    LIB.renderSearchMeta();
    LIB.toggleDetail(st.detailOpen);
    LIB.renderDetail();

    if (!st.sidebarOpen) $('#app').classList.add('sidebar-collapsed');

    /*
     * v1.19.2（#3）：后台回填历史条目的缺失书名。
     * 不 await：启动路径不被网络请求拖慢，回填完成后自行重绘。
     */
    if (LIB.backfillTitles) { try { LIB.backfillTitles(); } catch (_) {} }

    // 菜单动作
    window.folio.onMenu((action) => {
      switch (action) {
        /* v1.19.0（#7/#8）：统一导入入口，取消「导入语音」 */
        case 'import-file': LIB.importFiles('auto'); break;
        case 'import-source': SRC.focusImport(); break;
        case 'settings': App.goto('settings'); break;
        case 'goto-library': App.goto('library'); break;
        case 'goto-sources': App.goto('sources'); break;
      }
    });

    // 托盘显示提示
    setTimeout(() => {
      if (!S.books().length) UI.toast(t('empty.desc'));
    }, 700);
  }

  window.App = App;
  window.LIB = window.LIB;
  /* 隐私空间有自己的分组筛选条，切换后要同步左侧栏的选中态 */
  App.renderShelves = renderShelves;

  document.addEventListener('DOMContentLoaded', boot);

  window.addEventListener('beforeunload', () => { S.saveNow(); });
})();
