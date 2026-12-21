/* Folio — 书架渲染、视图切换、详情面板 */
(function () {
  'use strict';
  const { $, el, esc, t, fmtNum, fmtBytes, fmtDate, genCoverHTML, typeKey, statusKey, readTime } = U;

  const LIB = {};

  function metaLine(item) {
    const bits = [];
    if (item.author) bits.push(esc(item.author));
    if (item.type === 'comic') {
      // 漫画优先展示页数，比字数/大小更有意义
      const n = item.comic && item.comic.pageCount;
      if (n) bits.push(`${fmtNum(n)} ${t('comic.pages')}`);
    } else if (item.type === 'audiobook') {
      const n = (item.tracks || []).length;
      if (n) bits.push(t('ab.trackCount', { n }));
    } else if (item.chapters > 1) bits.push(t('card.chapters', { n: item.chapters }));
    else if (item.words) bits.push(t('card.words', { n: fmtNum(item.words) }));
    // 副标题只保留两项，避免单行截断
    if (item.sizeLabel && bits.length < 2) bits.push(item.sizeLabel);
    else if (item.format && bits.length < 2) bits.push(item.format);
    if (!bits.length) bits.push(esc(t('type.' + typeKey(item))));
    return bits.join(' · ');
  }

  /*
   * v1.19.4（#4）：封面兜底。
   * 条目有内嵌/远程封面地址（coverUrl）时用 <img>，但加载失败（文件丢失、
   * 路径失效、网络书源封面 404）时旧实现只把 img 藏起来，留下一个空壳
   * （.cover-wrap.noimg）—— 用户看到的是空白占位。现在 onerror 直接替换成
   * 程序化默认封面（与无封面条目同一套 genCoverHTML），保证卡片/详情/列表
   * 任何位置都永远有一张可见的封面。
   *
   * 注意：不能把 genCoverHTML 直接塞进 onerror 内联属性（引号/HTML 嵌套易错），
   * 所以用 data-fb 标记 + 全局委托（见 bindCoverFallback）在捕获阶段统一替换。
   */
  function coverInner(item) {
    if (item.coverUrl) {
      return `<img src="${esc(item.coverUrl)}" alt="" loading="lazy"
        data-fb="${esc(item.id || '')}"
        onerror="this.style.display='none';this.parentNode.classList.add('noimg');if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)">`;
    }
    return genCoverHTML(item);
  }

  /**
   * v1.19.4（#4）：把加载失败的 <img> 替换成默认封面。
   * 详情面板 / 列表 / 网格 / 表格 / 隐私空间 都通过这里兜底。
   */
  LIB.fallbackCover = function (img) {
    if (!img || !img.parentNode) return;
    const host = img.parentNode;
    if (host.querySelector('.gen-cover')) return;   // 已经替换过，避免重复
    const id = img.getAttribute('data-fb') || '';
    const b = id ? S.findBook(id) : null;
    const item = b || { id: id || 'x', title: img.getAttribute('alt') || '', author: '' };
    const html = genCoverHTML(item);
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const node = wrap.firstElementChild;
    if (node) {
      host.classList.remove('noimg');
      img.replaceWith(node);
    }
  };

  function typeBadge(item) {
    const k = typeKey(item);
    return `<span class="badge-type">${esc(item.format || t('type.' + k)).slice(0, 6)}</span>`;
  }

  /* ---------------- v1.8.0：视图列宽 ---------------- */

  /** 某视图的列宽表（带默认值兜底，避免旧索引缺字段时报错） */
  function colW(view, key, fallback) {
    const all = S.state.settings.colWidths || {};
    const v = all[view] || {};
    const n = Number(v[key]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  /** 写回列宽并持久化 */
  function setColW(view, key, px) {
    const st = S.state.settings;
    if (!st.colWidths || typeof st.colWidths !== 'object') st.colWidths = {};
    if (!st.colWidths[view] || typeof st.colWidths[view] !== 'object') st.colWidths[view] = {};
    st.colWidths[view][key] = Math.round(px);
    S.saveSettings();
  }

  /**
   * 给一个「列宽手柄」绑定拖拽。
   * host 是被拖的那一列的起点，取它的下一个兄弟元素的宽度来调整：
   * 这样表格里拖动表头分隔线时，改的是左侧那列的宽度，符合直觉。
   */
  function bindColResize(handle, opts) {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = opts.get();
      const min = opts.min || 56;
      const max = opts.max || 720;
      document.body.classList.add('col-resizing');
      const move = (ev) => {
        const w = Math.min(max, Math.max(min, startW + (ev.clientX - startX)));
        opts.set(w);
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('col-resizing');
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    // 双击手柄恢复默认
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (opts.reset) opts.reset();
    });
  }

  /** 重建一个视图（拖拽结束后刷新，让宽度立刻生效） */
  function rerender() { LIB.render(); }

  /**
   * 把容器内所有 [data-grip] 手柄按 spec 绑好拖拽。
   * 拖动时只改 CSS 变量（即时反馈），松手才落盘并重渲染，
   * 避免每移动 1px 就重建整张列表。
   *
   * v1.8.1 修复「拖动方向异常」：
   * 手柄必须贴在受控列的**右边界**上——因为改宽度时移动的正是右边界。
   * 之前列表/紧凑把手柄放在受控列左侧，改宽度动的是右边缘，而右侧
   * 又是 flex:1 的弹性列在吸收空间，视觉上手柄纹丝不动、反倒是标题被
   * 挤得往反方向跑，看起来就是「拖左变宽、拖右变窄」。
   * 现在把 delta 的符号和真实边缘对齐：手柄在右边界 → 往右拖变宽。
   */
  function bindColGrips(root, view, spec) {
    const varMap = { prog: '--lw-prog', act: '--lw-act', author: '--lw-author', words: '--lw-words' };
    U.$$('[data-grip]', root).forEach((h) => {
      const key = h.dataset.grip;
      const item = spec.find((x) => x.key === key);
      if (!item) return;
      h.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = item.get();
        // 手柄贴在列的哪一侧，就决定了鼠标位移该往哪个方向换算成宽度
        const sign = h.dataset.edge === 'left' ? -1 : 1;
        document.body.classList.add('col-resizing');
        const move = (ev) => {
          const w = Math.min(item.max, Math.max(item.min, startW + sign * (ev.clientX - startX)));
          const cssVar = varMap[key];
          if (cssVar) root.style.setProperty(cssVar, w + 'px');
          root.__pending = root.__pending || {};
          root.__pending[key] = w;
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('col-resizing');
          const pend = root.__pending || {};
          for (const k of Object.keys(pend)) setColW(view, k, pend[k]);
          if (Object.keys(pend).length) rerender();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      // 双击恢复该列默认宽度
      h.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setColW(view, key, item.def);
        rerender();
      });
    });
  }

  /* ---------------- 网格 ---------------- */
  /*
   * v1.19.2（#3）：书名兜底。
   * 历史版本把在线书源书籍的 title 合并成了 undefined（见 state.js upsertBook），
   * 这些条目在 index.json 里已经没有 title 键，书架上只剩一个「NET」标签。
   * 渲染层统一兜底成「未命名」，同时启动时用详情接口回填（见 backfillTitles）。
   */
  function bookTitle(b) {
    const s = String((b && b.title) || '').trim();
    return s || t('nav.untitled');
  }

  function renderGrid(list) {
    const wrap = el('div', 'grid');
    for (const b of list) {
      const c = el('div', 'card' + (S.state.selection.has(b.id) ? ' picked' : ''));
      c.dataset.id = b.id;
      const prog = Math.round((b.progress || 0) * 100);
      c.innerHTML = `
        <div class="cover-wrap">
          ${coverInner(b)}
          ${typeBadge(b)}
          ${b.favorite ? `<span class="badge-fav">${ICON.star}</span>` : ''}
          <span class="badge-check">${ICON.check}</span>
          ${prog > 0 ? `<div class="badge-progress"><i style="width:${prog}%"></i></div>` : ''}
        </div>
        <div class="c-text">
          <div class="c-title">${esc(bookTitle(b))}</div>
          <div class="c-sub">${metaLine(b) || '&nbsp;'}</div>
        </div>`;
      wrap.appendChild(c);
    }
    return wrap;
  }

  /* ---------------- 列表 ---------------- */
  function renderList(list) {
    const wrap = el('div', 'list');
    const wProg = colW('list', 'prog', 74);
    const wAct = colW('list', 'act', 64);
    // 列宽通过 CSS 变量下发，行样式统一引用，避免逐行写死
    wrap.style.setProperty('--lw-prog', wProg + 'px');
    wrap.style.setProperty('--lw-act', wAct + 'px');
    wrap.classList.add('has-resizer');
    for (const b of list) {
      const prog = Math.round((b.progress || 0) * 100);
      const r = el('div', 'list-row' + (S.state.selection.has(b.id) ? ' picked' : ''));
      r.dataset.id = b.id;
      r.innerHTML = `
        <div class="thumb">${coverInner(b)}</div>
        <div class="col-main">
          <div class="r-title">${esc(bookTitle(b))}</div>
          <div class="r-meta">${b.author ? `<span>${esc(b.author)}</span>` : ''}
            ${b.type === 'comic' && b.comic && b.comic.pageCount ? `<span>${fmtNum(b.comic.pageCount)} ${esc(t('comic.pages'))}</span>` : ''}
            ${b.chapters ? `<span>${t('card.chapters', { n: b.chapters })}</span>` : ''}
            ${b.words ? `<span>${t('card.words', { n: fmtNum(b.words) })}</span>` : ''}
            ${b.sizeLabel ? `<span>${esc(b.sizeLabel)}</span>` : ''}
            <span>${esc(b.format || '')}</span></div>
        </div>
        <span class="col-grip" data-edge="left" data-grip="prog" title="${esc(t('tool.colResize'))}"></span>
        <div class="col-prog"><div class="prog-ring">${prog > 0 ? prog + '%' : '—'}</div></div>
        <span class="col-grip" data-edge="left" data-grip="act" title="${esc(t('tool.colResize'))}"></span>
        <div class="col-act">
          <button class="icon-btn sm-act" data-act="fav" title="${t(b.favorite ? 'detail.unfavorite' : 'detail.favorite')}">
            ${b.favorite ? ICON.star : ICON.starOutline}</button>
          <button class="icon-btn sm-act" data-act="more" title="更多">${ICON.more}</button>
        </div>`;
      wrap.appendChild(r);
    }
    bindColGrips(wrap, 'list', [
      { key: 'prog', get: () => colW('list', 'prog', 74), min: 48, max: 220, def: 74 },
      { key: 'act', get: () => colW('list', 'act', 64), min: 44, max: 200, def: 64 },
    ]);
    return wrap;
  }

  /* ---------------- 紧凑 ---------------- */
  function renderCompact(list) {
    const wrap = el('div', 'compact');
    wrap.style.setProperty('--lw-author', colW('compact', 'author', 120) + 'px');
    wrap.style.setProperty('--lw-words', colW('compact', 'words', 64) + 'px');
    for (const b of list) {
      const prog = Math.round((b.progress || 0) * 100);
      const r = el('div', 'crow' + (S.state.selection.has(b.id) ? ' picked' : ''));
      r.dataset.id = b.id;
      r.innerHTML = `
        ${prog > 0 ? '<span class="cdot"></span>' : '<span class="cdot" style="opacity:0"></span>'}
        <span class="ct">${esc(bookTitle(b))}</span>
        <span class="col-grip" data-edge="left" data-grip="author" title="${esc(t('tool.colResize'))}"></span>
        <span class="ca">${esc(b.author || '—')}</span>
        <span class="col-grip" data-edge="left" data-grip="words" title="${esc(t('tool.colResize'))}"></span>
        <span class="cs">${b.type === 'comic' && b.comic && b.comic.pageCount ? fmtNum(b.comic.pageCount) : b.words ? fmtNum(b.words) : '—'}</span>
        <span class="cs">${prog > 0 ? prog + '%' : '—'}</span>`;
      wrap.appendChild(r);
    }
    bindColGrips(wrap, 'compact', [
      { key: 'author', get: () => colW('compact', 'author', 120), min: 60, max: 320, def: 120 },
      { key: 'words', get: () => colW('compact', 'words', 64), min: 44, max: 200, def: 64 },
    ]);
    return wrap;
  }

  /* ---------------- 表格 ---------------- */
  function renderTable(list) {
    const wrap = el('div', 'table-wrap');
    const sk = S.state.settings.sortKey;
    const sd = S.state.settings.sortDir;
    const th = (key, label, align) => {
      const sorted = sk === key;
      // v1.8.0：手柄内嵌在 th 内，拖动改的是「本列」宽度
      return `<th data-sort="${key}" class="${sorted ? 'sorted' : ''}" ${align ? 'style="text-align:right"' : ''}>
        <span class="th-lab">${esc(label)}${sorted ? `<span class="arw">${sd === 'asc' ? '▲' : '▼'}</span>` : ''}</span>
        <span class="th-grip" data-grip="${key}" title="${esc(t('tool.colResize'))}"></span></th>`;
    };
    // v1.8.0：表格列宽用 colgroup 下发，标题列自适应剩余宽度
    const cw = (k, d) => colW('table', k, d);
    const wTitle = cw('title', 0);
    wrap.innerHTML = `<table class="tbl">
      <colgroup>
        <col${wTitle ? ` style="width:${wTitle}px"` : ''}>
        <col style="width:${cw('author', 130)}px">
        <col style="width:${cw('words', 88)}px">
        <col style="width:${cw('progress', 84)}px">
        <col style="width:${cw('size', 92)}px">
        <col style="width:${cw('added', 128)}px">
      </colgroup>
      <thead><tr>
      ${th('title', t('tool.sort.title'))}
      ${th('author', t('tool.sort.author'))}
      ${th('words', t('tool.sort.words'), 1)}
      ${th('progress', t('tool.sort.progress'), 1)}
      ${th('size', t('tool.sort.size'), 1)}
      ${th('added', t('tool.sort.added'))}
    </tr></thead><tbody></tbody></table>`;
    const tb = wrap.querySelector('tbody');
    for (const b of list) {
      const prog = Math.round((b.progress || 0) * 100);
      const tr = el('tr', S.state.selection.has(b.id) ? 'picked' : '');
      tr.dataset.id = b.id;
      tr.innerHTML = `
        <td><div class="t-flex"><div class="t-mini">${coverInner(b)}</div>
          <div><div class="t-title">${esc(bookTitle(b))}</div>
          <div style="font-size:10.5px;color:var(--text-3);margin-top:1px">${esc(b.format || '')}${b.favorite ? ' · ★' : ''}</div></div></div></td>
        <td style="color:var(--text-2)">${esc(b.author || '—')}</td>
        <td class="t-num">${b.words ? fmtNum(b.words) : '—'}</td>
        <td class="t-num">${prog > 0 ? prog + '%' : '—'}</td>
        <td class="t-num">${esc(b.sizeLabel || '—')}</td>
        <td style="color:var(--text-3);font-size:11px">${fmtDate(b.addedAt).slice(0, 16)}</td>`;
      tb.appendChild(tr);
    }
    // 表格列宽：拖动表头分隔线，改的是左侧那列
    U.$$('.th-grip', wrap).forEach((h) => {
      const key = h.dataset.grip;
      const def = { title: 220, author: 130, words: 88, progress: 84, size: 92, added: 128 }[key];
      const cur = () => colW('table', key, def);
      h.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = cur();
        const cols = U.$$('colgroup col', wrap);
        const idx = ['title', 'author', 'words', 'progress', 'size', 'added'].indexOf(key);
        document.body.classList.add('col-resizing');
        const move = (ev) => {
          /* v1.8.1：表格表头手柄贴在 th 的右边缘，右拖即变宽 */
          const w = Math.min(720, Math.max(56, startW + (ev.clientX - startX)));
          if (cols[idx]) cols[idx].style.width = w + 'px';
          h.__w = w;
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('col-resizing');
          if (h.__w) { setColW('table', key, h.__w); rerender(); }
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      h.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setColW('table', key, def);
        rerender();
      });
    });
    return wrap;
  }

  function renderEmpty(filtered) {
    const wrap = el('div', 'empty');
    const view = S.state.view;
    // 有声书模块自身为空时用专属文案，避免"空空如也"的文不对题
    if (view === 'audiobooks' && moduleIsEmpty(view)) {
      wrap.innerHTML = `
        <div class="art">${ICON.headphone || ICON.book}</div>
        <h3>${esc(t('ab.empty'))}</h3>
        <p>${esc(t('ab.emptyDesc'))}</p>
        <button class="btn primary lg" id="emptyImport">${ICON.down}${esc(t('menu.importFile'))}</button>`;
      const b0 = wrap.querySelector('#emptyImport');
      if (b0) b0.addEventListener('click', () => LIB.importFiles('auto'));
      return wrap;
    }
    // v1.8.0：漫画模块自身为空时给出导入引导
    if (view === 'comics' && moduleIsEmpty(view)) {
      wrap.innerHTML = `
        <div class="art">${ICON.comic || ICON.image}</div>
        <h3>${esc(t('comic.empty'))}</h3>
        <p>${esc(t('comic.emptyDesc'))}</p>
        <button class="btn primary lg" id="emptyImport">${ICON.down}${esc(t('menu.importFile'))}</button>`;
      const bc = wrap.querySelector('#emptyImport');
      if (bc) bc.addEventListener('click', () => LIB.importFiles('auto'));
      return wrap;
    }
    // 搜索模块未输入关键词时给出引导，而不是把书库当成搜索结果列出来
    if (view === 'search' && !S.state.query) {
      /*
       * v1.10.0（#3/#5）：这里原来有个 <h3>搜索</h3>，与顶栏标题重复；
       * 用户要求未搜索时这块区域留白，不放大字标题，只留一句轻提示。
       */
      wrap.innerHTML = `
        <div class="art">${ICON.search}</div>
        <p>${esc(t('search.hint'))}</p>`;
      return wrap;
    }
    /*
     * v1.15.0（#6）：搜了但本地书架没命中。
     *
     * 老实现无条件铺一块 320px 高的空状态，而书源在线结果渲染在它下面的
     * #onlineSearch 里 —— 用户实测时书源已扫出 652 条，屏幕正中却顶着一个
     * 巨大的「没有搜索到内容」，看起来像是整体搜索失败（截图问题）。
     *
     * 现在按三种情形分档：
     *   A. 书源已有结果      → 只留一条单行提示，把版面全让给结果
     *   B. 书源还在检索      → 单行「正在检索…」，不抢空间
     *   C. 书源也真的空      → 保留完整空状态（此时它确实是唯一信息）
     */
    if (view === 'search' && S.state.query) {
      const on = onlineState();
      const hasOnline = on.items > 0;
      const scanning = !hasOnline && on.busy;
      if (hasOnline || scanning) {
        wrap.classList.add('empty-slim');
        wrap.innerHTML = `
          <div class="art">${ICON.search}</div>
          <p>${esc(t(hasOnline ? 'search.localNone' : 'search.localNoneBusy', { q: S.state.query }))}</p>`;
        return wrap;
      }
      wrap.innerHTML = `
        <div class="art">${ICON.search}</div>
        <h3>${esc(t('search.noHit'))}</h3>
        <p>${esc(t('search.noHitDesc', { q: S.state.query }))}</p>`;
      return wrap;
    }
    const hasQuery = !!S.state.query || filtered;
    wrap.innerHTML = `
      <div class="art">${hasQuery ? ICON.search : ICON.book}</div>
      <h3>${esc(t(hasQuery ? 'empty.filtered' : 'empty.title'))}</h3>
      <p>${esc(t(hasQuery ? 'empty.filteredDesc' : 'empty.desc'))}</p>
      ${hasQuery ? '' : `<button class="btn primary lg" id="emptyImport">${ICON.down}${esc(t('tool.import'))}</button>`}`;
    const btn = wrap.querySelector('#emptyImport');
    if (btn) btn.addEventListener('click', () => LIB.importDialog());
    return wrap;
  }

  /**
   * v1.15.0（#6）：读一眼书源在线检索的现状。
   * 在线结果由 sources.js 维护（SRC.__online），这里只读不写；
   * 拿不到就当作「没有在线结果」，空状态退回原来的完整版。
   */
  function onlineState() {
    try {
      const o = (window.SRC && window.SRC.__online) || {};
      return {
        items: Array.isArray(o.items) ? o.items.length : 0,
        busy: !!o.busy,
      };
    } catch (_) {
      return { items: 0, busy: false };
    }
  }

  /** 该模块自身是否一条内容都没有（与筛选条件无关） */
  function moduleIsEmpty(view) {
    const pool = S.books().filter((b) => !b.private);
    if (view === 'audiobooks') {
      return !pool.some((b) => {
        const k = U.typeKey(b);
        return k === 'audiobook' || k === 'audio';
      });
    }
    // v1.8.0：漫画模块同理
    if (view === 'comics') return !pool.some((b) => U.typeKey(b) === 'comic');
    return false;
  }

  LIB.render = function () {
    const list = S.filtered();
    const view = S.state.view;
    // 书架类视图共用一套渲染逻辑，只换落点容器
    const body = listBody();
    if (!body) return;
    body.innerHTML = '';

    /*
     * v1.18.0：标题与计数只归「书目类视图」所有。
     *
     * 在线搜索、补目录这类异步流程结束时会调 LIB.render() 重绘列表，如果此时
     * 用户已经切到书源 / 设置 / 首页，这里再写一次 #viewTitle 就会把顶栏标题
     * 覆盖成「书架」——书源二级页（如替换净化规则）刚设好的标题被冲掉。
     * 所以不是书目类视图时直接跳过标题与副标题。
     */
    const TITLE_VIEWS = ['library', 'favorites', 'recent', 'audiobooks', 'comics', 'search'];
    if (TITLE_VIEWS.indexOf(view) !== -1) {
      // 视图标题
      let title = t('nav.library');
      if (view === 'favorites') title = t('nav.favorites');
      else if (view === 'recent') title = t('nav.recent');
      else if (view === 'audiobooks') title = t('nav.audiobooks');
      else if (view === 'comics') title = t('nav.comics');
      else if (view === 'search') title = t('nav.search');
      if (S.state.shelfId) {
        // v1.8.1：分组按模块隔离，当前分组必须属于本模块才显示其名称
        const sh = S.shelvesOf(view).find((s) => s.id === S.state.shelfId);
        if (sh) title = sh.isDefault ? t('shelf.default') : sh.name;
      }
      $('#viewTitle').textContent = title;
      $('#viewMeta').textContent = `${list.length} / ${S.books().length}`;
    }

    if (!list.length) {
      /*
       * v1.10.0（#4）：模块内搜索有词时也算「处于筛选状态」，
       * 空态文案要说「没找到」而不是「书架还是空的」。
       */
      const lq = (S.state.localQuery && S.state.localQuery[S.state.view]) || '';
      const filtering = !!(S.state.query || lq || S.state.settings.filterType !== 'all' || S.state.shelfId);
      body.appendChild(renderEmpty(filtering));
      /* v1.12.1（#1）：列表空了，详情面板不能再挂着上一本 */
      LIB.syncDetailWithList();
      return;
    }

    const mode = S.state.settings.viewMode;
    if (mode === 'list') body.appendChild(renderList(list));
    else if (mode === 'compact') body.appendChild(renderCompact(list));
    else if (mode === 'table') body.appendChild(renderTable(list));
    else body.appendChild(renderGrid(list));

    bindRows(body);
    /*
     * v1.12.1（#1）：列表重建后，detailId 指向的条目可能已经不在当前列表里
     * （切模块 / 搜索 / 筛选 / 分组都能造成）。这里统一收口，
     * 否则右侧会一直显示一本「在别处」的书，看着像选中了却又没高亮。
     */
    LIB.syncDetailWithList();
    /* v1.17.0（#6）：列表重建后「是否已全选」可能变了，工具栏按钮跟着刷 */
    LIB.syncSelectAllBtn();
  };

  function rowId(target) {
    const host = target.closest('[data-id]');
    return host ? host.dataset.id : null;
  }

  function bindRows(root) {
    if (root.__bound) return;
    root.__bound = true;
    root.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-act]');
      const host = e.target.closest('[data-id]');
      const th = e.target.closest('th[data-sort]');

      if (th) {
        const key = th.dataset.sort;
        if (S.state.settings.sortKey === key) {
          S.state.settings.sortDir = S.state.settings.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          S.state.settings.sortKey = key;
          S.state.settings.sortDir = key === 'title' || key === 'author' ? 'asc' : 'desc';
        }
        S.saveSettings();
        LIB.render();
        return;
      }
      if (!host) return;
      const id = host.dataset.id;

      if (S.state.selectMode) {
        if (S.state.selection.has(id)) S.state.selection.delete(id);
        else S.state.selection.add(id);
        LIB.syncSelection();
        return;
      }
      if (actBtn) {
        const act = actBtn.dataset.act;
        if (act === 'fav') { S.toggleFavorite(id); LIB.render(); }
        if (act === 'more') { e.stopPropagation(); openRowMenu(e, id); }
        return;
      }
      // 单击选中 → 详情；双击 → 阅读
      LIB.select(id, false);
    });

    /*
     * v1.12.1（#1）：点列表空白处取消选中。
     * 原来只有「选中」没有「取消」，用户想让详情面板空下来只能去点别的书，
     * 结果面板永远挂着一本，看起来像是「未选中却显示了上一本」。
     */
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-id]')) return;
      if (e.target.closest('th[data-sort]')) return;
      if (S.state.selectMode) return;
      LIB.clearSelection();
    });

    root.addEventListener('dblclick', (e) => {
      const id = rowId(e.target);
      if (id) LIB.openItem(id);
    });

    root.addEventListener('contextmenu', (e) => {
      const id = rowId(e.target);
      if (!id) return;
      e.preventDefault();
      if (!S.state.selection.has(id)) LIB.select(id, false);
      openRowMenu(e, id);
    });
  }

  /** 当前列表容器：搜索用 #searchBody，漫画用 #cmBody，其余书架类视图用 #libBody */
  function listBody() {
    if (S.state.view === 'search') return $('#searchBody');
    if (S.state.view === 'comics') return $('#cmBody');
    /* v1.19.4（#3）：隐私空间条目也走 LIB.select 选中，高亮要落到 #privBody */
    if (S.state.view === 'privacy') return $('#privBody');
    return $('#libBody');
  }

  /**
   * v1.17.0（#6）：所有可能承载条目的容器。
   *
   * 这里不能只认 listBody()。隐私空间的列表由 PRIV 自己渲染进 #privBody，
   * 而「多选 / 全选」的选中集合是全应用共用一个 Set —— 只要把四个容器
   * 一起扫，浮动选择条就能在书架、有声书、漫画、收藏、隐私空间通用，
   * 不必再复制一套选择逻辑进 privacy.js。
   */
  const SEL_BODIES = ['libBody', 'cmBody', 'searchBody', 'privBody'];

  /**
   * 当前视图里「看得见的条目」id —— 全选的依据只认屏幕上这一批。
   * 筛选、分组、模块内搜索都会收窄范围，全选跟着收窄才符合直觉：
   * 用户看到 12 本，全选就该是 12 本，而不是把库里 200 本全选上。
   */
  LIB.visibleIds = function () {
    if (S.state.view === 'privacy') {
      return (window.PRIV && PRIV.visibleIds) ? PRIV.visibleIds() : [];
    }
    return S.filtered().map((b) => b.id);
  };

  LIB.syncSelection = function () {
    /* 选中集合是全局的，四套容器一起刷，避免切模块后残留 picked 高亮 */
    SEL_BODIES.forEach((id) => {
      const body = $('#' + id);
      if (!body) return;
      U.$$('.card, .list-row, .crow, tr, .pv-card', body).forEach((n) => {
        const on = S.state.selection.has(n.dataset.id);
        n.classList.toggle('picked', on);
      });
    });
    const n = S.state.selection.size;
    const bar = $('#selBar');
    if (n > 0) {
      if (!bar) {
        const b = el('div', '');
        b.id = 'selBar';
        b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:22px;z-index:700;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;border-radius:22px;background:var(--panel);backdrop-filter:blur(24px) saturate(180%);border:1px solid var(--line);box-shadow:var(--shadow-lg);font-size:12.5px';
        b.innerHTML = `<span id="selCount"></span>
          <button class="btn sm" id="selAll">${ICON.selectAll}<span id="selAllTxt"></span></button>
          <button class="btn sm" id="selMove">${ICON.folder}<span>${esc(t('shelf.moveTo'))}</span></button>
          <button class="btn sm danger" id="selDel">${ICON.trash}<span>${esc(t('tool.batchDelete'))}</span></button>
          <button class="icon-btn" id="selCancel">${ICON.close}</button>`;
        document.body.appendChild(b);
        $('#selCancel', b).addEventListener('click', () => LIB.exitSelect());
        $('#selDel', b).addEventListener('click', () => LIB.deleteSelected());
        $('#selMove', b).addEventListener('click', (ev) => LIB.moveMenu(ev));
        $('#selAll', b).addEventListener('click', () => LIB.selectAll());
      }
      $('#selCount').textContent = t('tool.selected', { n });
    } else if (bar) {
      bar.remove();
    }
    LIB.syncSelectAllBtn();
  };

  /**
   * v1.17.0（#6）：全选 / 取消全选。
   *
   * 触点有两个 —— 工具栏的图标按钮和浮动条里的文字按钮，两者都走这里，
   * 所以「当前算不算全选」只在这一处判断，避免两边显示打架。
   * 未指定 force 时按当前状态取反：没选满就全选，选满了就清空。
   */
  LIB.selectAll = function (force) {
    const ids = LIB.visibleIds();
    if (!ids.length) return;
    if (!S.state.selectMode) {
      LIB.enterSelect();
      S.state.selection.clear();
    }
    const sel = S.state.selection;
    const on = (force === undefined) ? !ids.every((id) => sel.has(id)) : !!force;
    if (on) ids.forEach((id) => sel.add(id));
    else ids.forEach((id) => sel.delete(id));
    LIB.syncSelection();
  };

  /** 工具栏 #btnSelectAll 与浮动条 #selAll 的文案 / 状态，都从这里出 */
  LIB.syncSelectAllBtn = function () {
    const ids = LIB.visibleIds();
    const sel = S.state.selection;
    const allOn = ids.length > 0 && ids.every((id) => sel.has(id));
    const tb = $('#btnSelectAll');
    if (tb) {
      /*
       * v1.17.0（#6）：按钮的显隐也在这里收口。
       * 用户明确要求的是「书架 / 有声书 / 漫画 / 收藏 / 隐私空间」五个列表，
       * 所以只在这五个视图 + 已进入多选时出现；列表为空时没东西可选，也收起。
       * 不放在 App.goto 里，是因为筛选、分组、模块内搜索都会让列表变空，
       * 显隐必须跟着当前实际条目数走，而不是跟着「切到了哪个视图」。
       */
      const SHOW_IN = ['library', 'audiobooks', 'comics', 'favorites', 'privacy'];
      const show = (S.state.selectMode || SHOW_IN.includes(S.state.view)) && ids.length > 0;
      tb.classList.toggle('hide', !show);
      tb.classList.toggle('on', allOn);
      tb.title = allOn ? t('tool.unselectAll') : t('tool.selectAll');
      tb.setAttribute('aria-pressed', allOn ? 'true' : 'false');
    }
    const bt = $('#selAllTxt');
    if (bt) bt.textContent = allOn ? t('tool.unselectAll') : t('tool.selectAll');
  };

  LIB.select = function (id, scroll) {
    S.state.detailId = id;
    LIB.renderDetail();
    const body = listBody();
    if (body) {
      U.$$('[data-id]', body).forEach((n) => n.classList.toggle('sel', n.dataset.id === id));
      U.$$('.card', body).forEach((n) => {
        const cw = n.querySelector('.cover-wrap');
        if (cw) cw.style.boxShadow = n.classList.contains('sel')
          ? '0 0 0 2px var(--accent), 0 10px 26px rgba(0,0,0,.16)' : '';
      });
    }
    if (!S.state.settings.detailOpen) LIB.toggleDetail(true);
  };

  /**
   * v1.12.1（#1）：取消选中，详情面板回到空态。
   * 点空白处、切换模块、列表重渲染后当前条目不再可见时都会调用。
   */
  LIB.clearSelection = function () {
    if (!S.state.detailId) return;
    S.state.detailId = null;
    LIB.renderDetail();
    const body = listBody();
    if (body) {
      U.$$('.sel', body).forEach((n) => n.classList.remove('sel'));
      U.$$('.card', body).forEach((n) => {
        const cw = n.querySelector('.cover-wrap');
        if (cw) cw.style.boxShadow = '';
      });
    }
  };

  /**
   * v1.12.1（#1）：详情面板显示的条目是否仍属于当前列表。
   *
   * 「未选中却显示上一本」最容易复现的两条路径，都是列表换了一批
   * 而 detailId 没跟着失效：
   *   ① 换了模块（书架 → 收藏，收藏里没有那本）；
   *   ② 模块内的搜索 / 筛选 / 分组把当前条目过滤掉了。
   * 两条的共同特征都是「detailId 仍在库里，但不在 filtered() 里」。
   */
  LIB.syncDetailWithList = function () {
    if (!S.state.detailId) return;
    const still = S.filtered().some((b) => b.id === S.state.detailId);
    if (!still) LIB.clearSelection();
  };

  LIB.enterSelect = function () {
    S.state.selectMode = true;
    S.state.selection.clear();
    document.body.classList.add('selecting');
    $('#btnImport').classList.add('hide');
    /* v1.17.0（#6）：工具栏的全选按钮只在多选模式下出现 */
    const sa = $('#btnSelectAll');
    if (sa) sa.classList.remove('hide');
    if (!$('#btnExitSelect')) {
      const b = el('button', 'btn sm');
      b.id = 'btnExitSelect';
      b.innerHTML = `${ICON.close}<span>${esc(t('tool.selectionMode'))}</span>`;
      b.addEventListener('click', () => LIB.exitSelect());
      $('#btnImport').parentNode.insertBefore(b, $('#btnImport'));
    }
    /* v1.17.0（#6）：进入多选后「是否已全选」要重新判定 */
    LIB.syncSelectAllBtn();
  };

  LIB.exitSelect = function () {
    S.state.selectMode = false;
    S.state.selection.clear();
    document.body.classList.remove('selecting');
    $('#btnImport').classList.remove('hide');
    /* v1.17.0（#6）：退出多选，全选按钮一并收起 */
    const sa = $('#btnSelectAll');
    if (sa) sa.classList.add('hide');
    const b = $('#btnExitSelect');
    if (b) b.remove();
    LIB.syncSelection();
    LIB.render();
  };

  /* 统一删除：按类型清磁盘文件，音频条目会逐个删掉所有音轨 */
  function purgeFiles(ids) {
    const jobs = [];
    for (const id of ids) {
      const b = S.findBook(id);
      if (!b) continue;
      if (b.type === 'book') jobs.push(window.folio.deleteBookText(id));
      else if (b.type === 'comic') jobs.push(window.folio.deleteComic(id));
      else if (b.type === 'audiobook') jobs.push(window.folio.deleteAudiobook(id));
      else if (b.type === 'text' || b.type === 'audio') jobs.push(window.folio.deleteBookText(id));
    }
    return Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => {})));
  }

  /**
   * v1.19.0（#9）：静默删除一本书（清磁盘文件 + 移出索引），供「同名替换」调用。
   * 与 deleteBooks 的区别是不再弹二次确认——调用方（替换确认框）已经问过了。
   */
  LIB.purgeBook = async function (id) {
    if (!id) return;
    await purgeFiles([id]);
    S.removeBooks([id]);
  };

  LIB.deleteSelected = async function () {
    const ids = [...S.state.selection];
    if (!ids.length) return;
    const ok = await UI.confirm(t('msg.confirmRemove', { n: ids.length }));
    if (!ok) return;
    await purgeFiles(ids);
    S.removeBooks(ids);
    S.state.selection.clear();
    LIB.exitSelect();
    LIB.render();
    // 侧栏徽标（全部 / 收藏 / 最近 / 分组书架）必须同步重算，否则删完数字还是旧的
    if (App.refreshCounts) App.refreshCounts();
    UI.toast(t('msg.removed', { n: ids.length }));
  };

  /** 供隐私空间等外部视图复用 */
  LIB.deleteBooks = async function (ids) {
    if (!ids || !ids.length) return;
    const ok = await UI.confirm(t('msg.confirmRemove', { n: ids.length }));
    if (!ok) return;
    await purgeFiles(ids);
    S.removeBooks(ids);
    LIB.render();
    if (App.refreshCounts) App.refreshCounts();
    if (window.PRIV) PRIV.render();
    UI.toast(t('msg.removed', { n: ids.length }));
  };

  LIB.moveMenu = function (ev) {
    /*
     * v1.8.1：可移入的分组 = 当前选中条目所属模块的分组。
     * 三个模块的分组互不相通，跨模块移动只会让条目在两边都看不见。
     */
    const ids = [...S.state.selection];
    const mods = new Set(ids.map((id) => S.moduleOfBook(S.findBook(id))));
    const targetMod = mods.size === 1 ? [...mods][0] : S.state.view;
    const view = targetMod === 'privacy' ? 'privacy' : targetMod;
    /*
     * v1.19.5（#1）：分组菜单第一项固定是「默认分组」（= 未归属任何自定义分组），
     * 其余自定义分组按创建顺序排在后面。移入默认分组由 S.moveBooks 归位为 shelfId=null。
     */
    const items = S.shelvesOf(view);
    UI.menu(ev, items.map((s) => ({
      label: s.isDefault ? t('shelf.default') : s.name,
      icon: s.isDefault ? 'book' : 'folder',
      onClick: () => {
        S.moveBooks(ids, s.isDefault ? null : s.id);
        LIB.exitSelect();
        LIB.render();
        // 换组后各分组书架的计数随之变化
        if (App.refreshCounts) App.refreshCounts();
        UI.toast(t('msg.moved', { name: s.isDefault ? t('shelf.default') : s.name }));
      },
    })));
  };

  function openRowMenu(e, id) {
    const b = S.findBook(id);
    if (!b) return;
    const multi = S.state.selection.size > 1;
    const items = [
      { label: t('detail.continue'), icon: 'play', onClick: () => LIB.openItem(id) },
      {
        label: b.favorite ? t('detail.unfavorite') : t('detail.favorite'),
        icon: b.favorite ? 'star' : 'starOutline',
        onClick: () => { S.toggleFavorite(id); LIB.render(); },
      },
      { sep: true },
      {
        label: t('shelf.moveTo'), icon: 'folder',
        onClick: () => {
          const targets = multi ? [...S.state.selection] : [id];
          // v1.8.1：只列出该条目所属模块的分组
          // v1.19.5（#1）：默认分组排第一，其余为自定义分组
          const mod = S.moduleOfBook(b);
          const pool = S.shelvesOf(mod === 'privacy' ? 'privacy' : mod);
          UI.menu(e, pool.map((s) => ({
            label: s.isDefault ? t('shelf.default') : s.name,
            onClick: () => {
              S.moveBooks(targets, s.isDefault ? null : s.id);
              LIB.render();
              if (App.refreshCounts) App.refreshCounts();
              UI.toast(t('msg.moved', { name: s.isDefault ? t('shelf.default') : s.name }));
            },
          })));
        },
      },
      { label: t('tool.select'), icon: 'check', onClick: () => { LIB.enterSelect(); S.state.selection.add(id); LIB.syncSelection(); } },
      { sep: true },
      {
        label: b.private ? t('privacy.moveOut') : t('privacy.moveIn'),
        icon: b.private ? 'unlock' : 'lock',
        onClick: () => {
          const targets = multi ? [...S.state.selection] : [id];
          S.setPrivate(targets, !b.private);
          LIB.render();
          App.refreshCounts();
          if (window.PRIV) PRIV.render();
          UI.toast(t(b.private ? 'privacy.movedOut' : 'privacy.movedIn', { name: b.title }));
        },
      },
      { sep: true },
      { label: t('detail.remove'), icon: 'trash', danger: true, onClick: () => LIB.removeOne(id) },
    ];
    UI.menu(e, items);
  }

  LIB.removeOne = async function (id) {
    const b = S.findBook(id);
    if (!b) return;
    const isComic = b.type === 'comic';
    const ok = await UI.confirm(
      isComic ? `${t('comic.deleteHint')}\n\n${b.title}` : t('msg.confirmRemove', { n: 1 })
    );
    if (!ok) return;
    await purgeFiles([id]);
    S.removeBooks([id]);
    if (S.state.detailId === id) S.state.detailId = null;
    LIB.render();
    LIB.renderDetail();
    if (App.refreshCounts) App.refreshCounts();
    if (window.PRIV) PRIV.render();
    UI.toast(t('msg.removed', { n: 1 }));
  };

  /* ---------------- 详情面板 ---------------- */
  LIB.renderDetail = function () {
    const box = $('#detailBody');
    const b = S.state.detailId ? S.findBook(S.state.detailId) : null;
    /*
     * v1.19.4（#3）：隐私条目只在隐私空间视图显示详情。
     * 从隐私空间切到书架 / 收藏 / 最近阅读等视图时，detailId 可能还指着
     * 一条隐私书；若不拦，右侧就会在普通视图里暴露私密内容。
     * 隐私空间未解锁时同理（render 已清理，这里兜底）。
     */
    if (b && b.private && S.state.view !== 'privacy') {
      S.state.detailId = null;
      box.innerHTML = '';
      const d = el('div', 'd-empty');
      d.innerHTML = `${ICON.panel}<div>${esc(t('detail.emptyHint'))}</div>`;
      box.appendChild(d);
      return;
    }
    if (!b) {
      /*
       * v1.12.1（#1）：详情面板「未选中却仍显示上一本」的收口点。
       *
       * detailId 指向的书不在了（被删、被移进隐私空间、换了书库），
       * 或者压根没选中，都走这里。除了清空面板，还要把 detailId 抹掉：
       * 否则它会一直指向一本不存在的书，下次任何一次 renderDetail()
       * 都还得靠「找不到」来兜底，选中态也永远是脏的。
       */
      S.state.detailId = null;
      box.innerHTML = '';
      const d = el('div', 'd-empty');
      d.innerHTML = `${ICON.panel}<div>${esc(t('detail.emptyHint'))}</div>`;
      box.appendChild(d);
      return;
    }
    const prog = Math.round((b.progress || 0) * 100);
    const sh = b.shelfId ? S.shelves().find((s) => s.id === b.shelfId) : null;
    // v1.19.5（#1）：未归属自定义分组（或指向已删除分组）统一显示「默认分组」
    const shLabel = (sh && !sh.isDefault) ? sh.name : t('shelf.default');
    const k = typeKey(b);
    const st = statusKey(b);

    const rows = [];
    const addRow = (key, val, cls) => {
      if (val === undefined || val === null || val === '') return;
      rows.push(`<div class="meta-row"><span class="k">${esc(t(key))}</span><span class="v ${cls || ''}">${val}</span></div>`);
    };

    addRow('detail.format', `<span class="chip">${esc(b.format || '—')}</span>`);
    addRow('detail.size', esc(b.sizeLabel || fmtBytes(b.bytes) || '—'));
    if (b.chapters) addRow('detail.chapters', esc(String(b.chapters)));
    if (b.type === 'comic' && b.comic && b.comic.pageCount) {
      addRow('detail.pages', `${fmtNum(b.comic.pageCount)} ${esc(t('comic.pages'))}`);
      if (b.lastPage) addRow('detail.readTo', esc(String(b.lastPage)));
    }
    if (b.words) addRow('detail.words', `${fmtNum(b.words)} · ${esc(readTime(b.words))}`);
    if (b.encoding) addRow('detail.encoding', esc(b.encoding));
    addRow('detail.added', esc(fmtDate(b.addedAt)));
    /*
     * v1.17.0（#5）：来源书源改成可点击切换。
     *
     * 在线书的书源失效是常态（站点关停/改版，实测一份备份里四成站点已死）。
     * 原来这一行是纯文本，用户看到「来源书源：顶点小说」却点不动 ——
     * 想换源只能回搜索页重新搜一次、再重新入架，阅读进度全丢。
     *
     * 现在它是个按钮：点开弹出「书名匹配的候选书源」列表，选一个就把
     * 这本书的 sourceId/sourceUrl/link 指向新源，并按章节标题尽可能
     * 把阅读进度搬过去（见 LIB.switchSource）。
     */
    if (b.sourceName) {
      const canSwitch = b.format === 'NET' || b.type === 'book';
      const label = esc(b.sourceName)
        + (canSwitch ? `<span class="ss-ico">${ICON.swap || '⇄'}</span>` : '');
      addRow('detail.source',
        canSwitch
          ? `<button class="src-switch" id="dSwitchSrc" title="${esc(t('detail.switchSrcHint'))}">${label}</button>`
          : esc(b.sourceName));
    }
    // v1.19.5（#1）：未归属任何自定义分组时显示「默认分组」
    addRow('detail.shelf', esc(shLabel));
    if (b.origin) {
      const short = String(b.origin).split(/[\\/]/).slice(-2).join('/');
      rows.push(`<div class="meta-row"><span class="k">${esc(t('detail.origin'))}</span>
        <span class="v mono" style="font-size:10px" title="${esc(b.origin)}">${esc(short)}</span></div>`);
    }

    box.innerHTML = `
      <div class="d-cover">${coverInner(b)}</div>
      <div class="d-title">${esc(bookTitle(b))}</div>
      <div class="d-author">${esc(b.author || (b.type === 'text' ? t('type.text') : b.type === 'audio' ? t('type.audio') : b.type === 'comic' ? t('type.comic') : t('card.unknown')))}</div>
      <div class="d-chiprow">
        <span class="chip accent">${ICON.book}${esc(t('type.' + k))}</span>
        <span class="chip">${esc(t('status.' + st))}</span>
        ${b.favorite ? `<span class="chip" style="color:#c99700">${ICON.star}${esc(t('nav.favorites'))}</span>` : ''}
        ${b.type === 'book' && b.format === 'NET' ? `<span class="chip">${esc(t('src.title'))}</span>` : ''}
      </div>
      <div class="d-actions">
        <button class="btn primary" id="dOpen">${ICON.play}${esc(t('detail.continue'))}</button>
        <button class="icon-btn" id="dFav" style="width:34px;height:34px" title="${esc(t(b.favorite ? 'detail.unfavorite' : 'detail.favorite'))}">
          ${b.favorite ? ICON.star : ICON.starOutline}</button>
      </div>
      ${netActions(b, prog)}
      <div class="d-progress">
        <div class="lab"><span data-i18n="detail.progress">${esc(t('detail.progress'))}</span><span>${prog}%</span></div>
        <div class="bar"><i style="width:${prog}%"></i></div>
      </div>
      ${b.intro ? `<div class="d-section"><h4>${esc(t('detail.note'))} / ${esc(t('src.intro'))}</h4>
        <div class="d-intro">${esc(b.intro)}</div></div>` : ''}
      <div class="d-section"><h4>${esc(t('detail.more'))}</h4>${rows.join('')}</div>
      <div class="d-section"><h4>${esc(t('detail.identify'))}</h4>
        <div class="meta-row"><span class="k">ID</span><span class="v mono" style="font-size:10px">${esc(b.id)}</span></div>
        <div class="meta-row" style="border:none"><span class="k">URL</span>
          <span class="v mono" style="font-size:10px">${esc(b.link || b.sourceUrl || b.origin || 'folio://local')}</span></div>
      </div>
      <div class="d-section" style="display:flex;gap:7px;flex-wrap:wrap">
        ${b.origin ? `<button class="btn ghost sm" id="dReveal">${esc(t('detail.reveal'))}</button>` : ''}
        ${b.type === 'book' ? `<button class="btn ghost sm" id="dExport">${esc(t('detail.export'))}</button>` : ''}
        <button class="btn ghost sm danger" id="dRemove">${esc(t('detail.remove'))}</button>
      </div>`;

    $('#dOpen', box).addEventListener('click', () => LIB.openItem(b.id));
    $('#dFav', box).addEventListener('click', () => { S.toggleFavorite(b.id); LIB.render(); LIB.renderDetail(); });
    $('#dRemove', box).addEventListener('click', () => LIB.removeOne(b.id));
    const rv = $('#dReveal', box);
    if (rv) rv.addEventListener('click', () => window.folio.showItem(b.origin));
    const ex = $('#dExport', box);
    if (ex) ex.addEventListener('click', () => LIB.exportBook(b));

    /* v1.8.0：追更 / 通知 / 检查更新 / 下载 */
    const dfT = $('#dfToggle', box);
    if (dfT) dfT.addEventListener('click', () => {
      b.follow = !b.follow;
      S.upsertBook({ id: b.id, follow: b.follow });
      dfT.classList.toggle('on', b.follow);
      UI.toast(t(b.follow ? 'follow.nowOn' : 'follow.nowOff', { name: b.title }));
      LIB.renderDetail();
    });
    const dfN = $('#dfNotify', box);
    if (dfN) dfN.addEventListener('click', () => {
      b.followNotify = !(b.followNotify !== false);
      S.upsertBook({ id: b.id, followNotify: b.followNotify });
      dfN.classList.toggle('on', b.followNotify);
      UI.toast(t(b.followNotify ? 'follow.notifyOn' : 'follow.notifyOff'));
    });
    const dfC = $('#dfCheck', box);
    if (dfC) dfC.addEventListener('click', () => LIB.checkUpdate(b.id, dfC));
    const dfD = $('#dfDownload', box);
    if (dfD && !dfD.disabled) dfD.addEventListener('click', () => LIB.downloadNet(b.id, dfD));
    /* v1.17.0（#5）：来源书源可点击换源 */
    const ds = $('#dSwitchSrc', box);
    if (ds) ds.addEventListener('click', (e) => LIB.switchSource(b.id, e));
  };

  /**
   * v1.8.0：书源作品的追更 / 更新通知 / 下载。
   * 仅对"从书源搜索添加"的条目显示——本地导入的文件没有更新一说。
   */
  function netActions(b, prog) {
    const fromSource = !!(b.sourceUrl || b.link) && (b.format === 'NET' || b.sourceName);
    if (!fromSource) return '';
    const f = S.state.settings.follow || {};
    const following = !!b.follow;
    const canDownload = b.type === 'book' && !!b.link;
    const done = prog >= 99;
    return `
      <div class="d-follow">
        <div class="df-head">
          <span class="df-t">${esc(t('follow.title'))}</span>
          <span class="chip ${following ? 'accent' : ''}">${esc(t(following ? 'follow.on' : 'follow.off'))}</span>
        </div>
        <div class="df-rows">
          <div class="df-row">
            <div class="lab">
              <div class="t">${esc(t('follow.watch'))}</div>
              <div class="d">${esc(t('follow.watchDesc'))}</div>
            </div>
            <div class="switch${following ? ' on' : ''}" id="dfToggle"></div>
          </div>
          <div class="df-row">
            <div class="lab">
              <div class="t">${esc(t('follow.notify'))}</div>
              <div class="d">${esc(t('follow.notifyDesc'))}</div>
            </div>
            <div class="switch${b.followNotify !== false && f.notify ? ' on' : ''}" id="dfNotify"></div>
          </div>
        </div>
        <div class="df-meta" id="dfMeta">
          ${esc(b.lastCheckAt ? t('follow.lastCheck', { time: fmtDate(b.lastCheckAt) }) : t('follow.never'))}
          ${b.updates ? ` · ${esc(t('follow.updatesN', { n: b.updates }))}` : ''}
        </div>
        <div class="df-acts">
          <button class="btn ghost sm" id="dfCheck">${ICON.wand || ICON.globe}${esc(t('follow.check'))}</button>
          <button class="btn ghost sm" id="dfDownload" ${canDownload ? '' : 'disabled'}>${ICON.down}${esc(done ? t('follow.redownload') : t('follow.download'))}</button>
        </div>
      </div>`;
  }

  LIB.toggleDetail = function (force) {
    const open = force != null ? force : !S.state.settings.detailOpen;
    S.state.settings.detailOpen = open;
    $('#detail').classList.toggle('hidden', !open);
    $('#btnDetail').classList.toggle('on', open);
    S.saveSettings();
  };

  /**
   * v1.16.0（#3）：统一的「取目录」入口。
   *
   * 书架里的追更检查、整本下载原来都是 `sourceToc(src, b.link)` ——
   * 直接把书的详情页地址当目录页请求。详情与目录分页的站点因此永远拿到
   * 0 章，且报错文案会误导用户去改选择器。
   * 这里改走 sourceDetailToc：先解析详情，按 ruleBookInfo.tocUrl 找到目录页，
   * 再抽章节，并把两种失败（请求失败 / 规则抽空）分开返回。
   */
  async function tocOf(src, link) {
    const r = await window.folio.sourceDetailToc(src, link);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '', chapters: [] };
    const d = r.data || {};
    return {
      ok: !d.tocErr,
      error: d.tocErr || '',
      chapters: d.chapters || [],
    };
  }

  /**
   * v1.8.0：检查某本书是否有更新（重新拉目录，比对章节数）。
   * 有新增就把差值记到 b.updates 上，追更开关打开时给出提示。
   */
  LIB.checkUpdate = async function (id, btn) {
    const b = S.findBook(id);
    if (!b) return;
    const src = (SRC.sources() || []).find((x) => x.id === b.sourceId)
      || (SRC.sources() || []).find((x) => x.name === b.sourceName);
    if (!src || !b.link) {
      UI.toast(t('follow.noSource'), 'err');
      return;
    }
    if (btn) { btn.disabled = true; btn.dataset.old = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span>${esc(t('follow.checking'))}`; }
    try {
      /* v1.16.0（#3）：走合并入口，目录页生命周期地址由 detail.tocUrl 决定 */
      const toc = await tocOf(src, b.link);
      if (!toc.ok) throw new Error(toc.error || 'toc failed');
      const list = toc.chapters;
      const total = list.length;
      const known = Number(b.chapters) || 0;
      const delta = Math.max(0, total - known);
      const patch = { id, lastCheckAt: Date.now(), chapters: total || known };
      if (delta > 0) {
        patch.updates = (Number(b.updates) || 0) + delta;
        patch.newChapters = delta;
      } else {
        patch.updates = b.updates || 0;
      }
      S.upsertBook(patch);
      const nb = S.findBook(id);
      if (delta > 0) {
        if (nb.follow !== false && nb.followNotify !== false
          && (S.state.settings.follow || {}).notify) {
          UI.toast(t('follow.newChapters', { name: b.title, n: delta }));
        } else {
          UI.toast(t('follow.foundNew', { n: delta }));
        }
      } else {
        UI.toast(t('follow.uptodate', { name: b.title }));
      }
      LIB.renderDetail();
    } catch (e) {
      UI.toast(t('follow.checkFail', { msg: String(e.message || e).slice(0, 50) }), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = btn.dataset.old || esc(t('follow.check')); }
    }
  };

  /** v1.8.0：从书源下载 / 追加更新后的章节 */
  /**
   * v1.17.0（#5）：按书名在所有书源里找这本书，弹出候选列表供切换。
   *
   * 参考 MoRead 的「换源」策略，但按本项目的规模做了取舍：
   *   · 优先「当前在用的源」，其次「上次成功过的源」，最后才是其余启用源
   *     —— 换源的目的通常是「这个源坏了」，把坏源排在前面没有意义；
   *   · 关键词用书名，去掉常见的后缀噪声（`（1-3）`、`全集`、`精校版` 之类），
   *     全名很多站搜不到；
   *   · 每个候选显示「源名 · 匹配度 · 该源报出的书名」，避免同名不同书。
   *
   * 切换动作见 LIB.applySource。
   */
  LIB.switchSource = async function (id, ev) {
    const b = S.findBook(id);
    if (!b) return;
    const all = (SRC.sources() || []).filter((s) => s.enabled !== false);
    if (!all.length) { UI.toast(t('follow.noSource'), 'err'); return; }

    /*
     * 排序：当前源 → 成功过的 → 其余。
     * 注意不要把当前源排除掉：用户可能只是想确认「我用的就是它」。
     */
    const curKey = String(b.sourceId || b.sourceName || '');
    const ordered = all.slice().sort((a, b2) => {
      const isA = a.id === b.sourceId || a.name === b.sourceName ? 0 : 1;
      const isB = b2.id === b.sourceId || b2.name === b.sourceName ? 0 : 1;
      if (isA !== isB) return isA - isB;
      const la = Number(a.lastOkAt) || 0, lb = Number(b2.lastOkAt) || 0;
      if (la !== lb) return lb - la;
      return (Number(b2.weight) || 0) - (Number(a.weight) || 0);
    });

    const kw = cleanTitleForSearch(b.title || '');
    UI.toast(t('detail.switching', { kw }));

    let items = [];
    try {
      items = await SRC.searchOnline(kw, { force: true, srcId: null }) || [];
    } catch (_) { items = []; }

    /*
     * 只保留「书名相容」的结果。判据与聚合一致：包含即算同本，
     * 但要求源不是当前源（当前源那条没有切换意义，除非它就是唯一结果）。
     */
    const tl = String(b.title || '').trim().toLowerCase();
    const cands = items.filter((r) => {
      const n = String(r.name || '').trim().toLowerCase();
      if (!n) return false;
      return n === tl || n.includes(tl) || tl.includes(n);
    });

    if (!cands.length) {
      UI.toast(t('detail.noOtherSource', { kw }), 'err');
      return;
    }

    /*
     * 同一本书在同一源里可能出现多条（多站点），按「源名」去重，
     * 保留匹配度最高的那条。
     */
    const bySrc = new Map();
    for (const r of cands) {
      const key = String(r.sourceId || r.sourceName || '?');
      const prev = bySrc.get(key);
      if (!prev || (r.matchScore || 0) > (prev.matchScore || 0)) bySrc.set(key, r);
    }
    const list = Array.from(bySrc.values())
      .sort((a, b2) => (b2.matchScore || 0) - (a.matchScore || 0))
      .slice(0, 12);

    const menuItems = [{ labelText: t('detail.switchPick', { n: list.length }) }];
    for (const r of list) {
      const isCur = r.sourceId === b.sourceId || r.sourceName === b.sourceName;
      menuItems.push({
        label: r.sourceName + (isCur ? ` · ${t('detail.current')}` : ''),
        hint: [
          r.name && r.name !== b.title ? r.name : '',
          r.matchScore ? r.matchScore + '%' : '',
        ].filter(Boolean).join(' '),
        on: isCur,
        onClick: () => LIB.applySource(id, r),
      });
    }
    if (typeof UI.menu === 'function') UI.menu(ev, menuItems);
  };

  /** 书名清洗：去掉常见后缀噪声，提高跨站命中率 */
  function cleanTitleForSearch(title) {
    let s = String(title || '').trim();
    // 全角括号里的卷次说明：（1-3）、(全套)、【完本】
    s = s.replace(/[（(【\[][^）)】\]]{0,12}[）)】\]]/g, '');
    s = s.replace(/(全集|精校版?|校对版?|完本|完结|最新章节|txt|epub)$/i, '');
    s = s.replace(/\s+/g, ' ').trim();
    return s || String(title || '').trim();
  }

  /**
   * v1.17.0（#5）：真正执行换源。
   *
   * 只改「指向」（sourceId / sourceUrl / link / sourceName / 目录地址），
   * **不动** 阅读进度与添加时间 —— 用户换源是为了"接着读"，不是重来。
   *
   * 进度按章节标题对齐（与 MoRead 一致的四级兜底，这里取前两级，
   * 因为本书的 chapterIndex 本来就是按标题记录的）：
   *   1) 标题完全一致 → 2) 标题包含 → 3) 按比例落位
   */
  LIB.applySource = async function (id, r) {
    const b = S.findBook(id);
    if (!b || !r) return;
    const src = (SRC.sources() || []).find((x) => x.id === r.sourceId)
      || (SRC.sources() || []).find((x) => x.name === r.sourceName);
    if (!src) { UI.toast(t('follow.noSource'), 'err'); return; }

    const oldChapter = Number(b.lastChapter) || 0;
    /*
     * v1.18.1（#3）：旧实现从 S.state.chapters 取当前章节标题 —— 那个数组
     * 只在阅读器打开时才加载，从详情页换源时永远是空的，进度只能按比例
     * 硬算，经常落错章。这里改成直接读磁盘上的旧目录；
     * 内存里的 S.state.chapters 只有在它确实属于这本书时才当后备。
     */
    const memChapters = (S.state.activeBook && S.state.activeBook.id === id && Array.isArray(S.state.chapters))
      ? S.state.chapters : [];
    let oldTitle = (memChapters[oldChapter] && memChapters[oldChapter].title) || '';
    let oldTotal = Number(b.chapters) || 0;
    try {
      const oldToc = await window.folio.bookChapters(id);
      const list = (oldToc && oldToc.ok && oldToc.data && oldToc.data.chapters) || [];
      if (list.length) {
        oldTotal = list.length;
        /* 磁盘目录是权威来源：能读到就以它为准，避免被别的书的章名带偏 */
        if (list[oldChapter]) oldTitle = list[oldChapter].title || oldTitle;
      }
    } catch (_) { /* 读不到旧目录就退回按比例对齐 */ }

    UI.job(t('detail.switchingToc'), 30);
    let chapters = [];
    let detail = null;
    let tocErr = '';
    try {
      const r0 = await window.folio.sourceDetailToc(src, r.link);
      if (r0 && r0.ok && r0.data) {
        chapters = r0.data.chapters || [];
        detail = r0.data.detail || null;
        tocErr = r0.data.tocErr || '';
      } else {
        tocErr = (r0 && r0.error) || '';
      }
    } catch (e) {
      tocErr = e.message || String(e);
    }
    UI.jobEnd();

    /* 换源后目录拿不到也别拦着 —— 至少把指向换过去，用户可以稍后补 */
    let newIndex = 0;
    if (chapters.length) {
      newIndex = matchChapterIndex(chapters, oldChapter, oldTitle, oldTotal);
    }

    /*
     * v1.18.1（#3）：把新源目录整体写进 books/<id>.json，正文先留空，
     * 阅读器翻到哪章按需抓哪章。这样"来源书源"和阅读器目录始终一致。
     */
    if (chapters.length) {
      try { await window.folio.saveBookToc({ bookId: id, chapters }); } catch (_) {}
    }

    /*
     * 新源详情页给出的书名 / 作者 / 简介 / 封面一并更新（书名与作者只在
     * 原条目缺失时补，避免站点把书名写成"xxx最新章节"反而盖掉正确书名）。
     */
    const d = detail || {};
    const patch = {
      id,
      sourceId: src.id,
      sourceName: src.name,
      sourceUrl: src.bookSourceUrl || r.sourceUrl || b.sourceUrl,
      link: r.link,
      chapters: chapters.length || b.chapters || 0,
      lastChapter: newIndex,
      tocErr,
      switchedAt: Date.now(),
      /* 换源后旧的正文缓存已经对不上新目录了，标记一下让阅读器重新抓 */
      textStale: true,
      tocOrderFixed: false,
    };
    if (!b.title && d.name) patch.title = d.name;
    if (!b.author && d.author) patch.author = d.author;
    /* 简介以新源为准（新源信息更新），拿不到就保留旧值；封面不动避免跨域图挂掉 */
    if (d.intro) patch.intro = d.intro;
    S.upsertBook(patch);

    LIB.render();
    LIB.renderDetail();
    if (chapters.length) {
      UI.toast(t('detail.switched', { name: src.name, n: chapters.length }));
    } else {
      UI.toast(t('detail.switchedNoToc', { name: src.name, msg: String(tocErr).slice(0, 60) }), 'warn');
    }
  };

  /**
   * 按章节标题把旧进度搬到新目录（v1.17.0 #5）。
   * 顺序：完全一致 → 包含 → 按比例。都失败就回第 0 章，不硬跳末尾。
   */
  function matchChapterIndex(chapters, oldIdx, oldTitle, oldTotal) {
    const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/第[0-9零一二三四五六七八九十百千]+[章节回]/g, '');
    const want = norm(oldTitle);
    if (want) {
      const exact = chapters.findIndex((c) => norm(c.title) === want);
      if (exact >= 0) return exact;
      const inc = chapters.findIndex((c) => norm(c.title).includes(want) || want.includes(norm(c.title)));
      if (inc >= 0) return inc;
    }
    if (oldTotal > 0) {
      const ratio = oldIdx / oldTotal;
      return Math.max(0, Math.min(chapters.length - 1, Math.round(ratio * chapters.length)));
    }
    return Math.max(0, Math.min(chapters.length - 1, oldIdx));
  }

  LIB.downloadNet = async function (id, btn) {
    const b = S.findBook(id);
    if (!b || !b.link) return;
    const src = (SRC.sources() || []).find((x) => x.id === b.sourceId)
      || (SRC.sources() || []).find((x) => x.name === b.sourceName);
    if (!src) { UI.toast(t('follow.noSource'), 'err'); return; }
    if (btn) { btn.disabled = true; btn.dataset.old = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span>${esc(t('follow.downloading'))}`; }
    try {
      /* v1.16.0（#3）：同上 */
      const toc = await tocOf(src, b.link);
      if (!toc.ok) throw new Error(toc.error || 'toc failed');
      const chapters = toc.chapters;
      if (!chapters.length) throw new Error(t('follow.noChapters'));
      const r = await window.folio.downloadBook({
        source: src,
        /*
         * v1.19.2（#3）：同时传 name 与 title。
         * 主进程 net:downloadBook 返回的 book 用 name / title 双字段兜底，
         * 老实现只传 title，主进程按 book.name 取值 → undefined，
         * 合并回条目时把书架里这本书原有的书名覆盖成空。
         */
        book: { name: b.title, title: b.title, author: b.author, cover: b.coverUrl, link: b.link, sourceUrl: b.sourceUrl, sourceName: b.sourceName, sourceId: b.sourceId },
        chapters,
        concurrency: (S.state.settings.download || {}).concurrency || 4,
      });
      if (!r.ok) throw new Error(r.error || 'download failed');
      const nb = r.data && r.data.book ? r.data.book : null;
      // 复用原有条目 id，保持书架位置与阅读进度不变
      const bookTitle = (nb && nb.title) || b.title || '';
      S.upsertBook(Object.assign({}, nb || {}, {
        id,
        shelfId: b.shelfId,
        favorite: b.favorite,
        progress: b.progress,
        lastChapter: b.lastChapter,
        follow: b.follow,
        followNotify: b.followNotify,
        updates: 0,
        addedAt: b.addedAt,
        lastReadAt: b.lastReadAt,
        title: bookTitle,
      }));
      /*
       * v1.19.3（#2）：详情页「下载到本地」必须真的把书落成 TXT。
       *
       * 旧实现只调 net:downloadBook 把正文写进内部资料库（library/books/*.json），
       * 随后就 toast「已下载到本地」—— 用户到设置里指定的下载文件夹一看，
       * 里面什么都没有。这里在下载完成后按设置里的下载目录（未设置则系统
       * 「下载」文件夹）写出 `书名.txt`；落盘失败按失败提示，绝不谎报成功。
       */
      const dlDirCfg = (S.state.settings.download || {}).dir || '';
      const safeBookName = String(bookTitle || 'book')
        .replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book';
      const saved = await window.folio.saveToDir({
        dir: dlDirCfg,
        filename: safeBookName + '.txt',
        bookId: (nb && nb.id) || id,
      });
      if (!saved || !saved.ok) {
        throw new Error((saved && saved.error) || t('follow.saveFail'));
      }
      const savedPath = (saved.data && saved.data.path) || '';
      UI.toast(t('follow.downloadedTo', { name: bookTitle, path: savedPath }));
      LIB.render();
      LIB.renderDetail();
    } catch (e) {
      UI.toast(t('follow.downloadFail', { msg: String(e.message || e).slice(0, 50) }), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = btn.dataset.old || esc(t('follow.download')); }
    }
  };

  LIB.exportBook = async function (b) {
    const r = await window.folio.bookChaptersText(b.id);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    const txt = r.data.map((c, i) => `${c.title || t('reader.chapterN', { n: i + 1 })}\n\n${c.text}`).join('\n\n\n');
    const target = await window.folio.saveFile({
      title: t('detail.export'),
      defaultPath: b.title + '.txt',
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (!target) return;
    const w = await window.folio.exportText(target, txt);
    if (w.ok) UI.toast(t('msg.exported', { path: target.split(/[\\/]/).pop() }));
    else UI.toast(t('msg.err', { msg: w.error }), 'err');
  };

  /* ---------------- 搜索模块 ---------------- */
  /** 搜索框所在模块的标题行 + 结果计数，随输入实时更新 */
  LIB.renderSearchMeta = function () {
    if (S.state.view !== 'search') return;
    const n = S.filtered().length;
    $('#viewMeta').textContent = S.state.query
      ? t('search.resultCount', { n })
      : t('search.hint');
    const clr = $('#searchClear');
    if (clr) clr.classList.toggle('hide', !S.state.query);
    LIB.renderSearchHistory();
  };

  /** v1.8.0：渲染搜索历史（未输入关键词时才显示） */
  LIB.renderSearchHistory = function () {
    const box = $('#searchHistory');
    const chips = $('#shChips');
    if (!box || !chips) return;
    const hist = (S.state.settings.search.history || []);
    const show = !!hist.length && !S.state.query;
    box.classList.toggle('hide', !show);
    if (!show) { chips.innerHTML = ''; return; }
    chips.innerHTML = hist.map((kw) =>
      `<button class="sh-chip" data-kw="${esc(kw)}">${esc(kw)}</button>`).join('');
    U.$$('.sh-chip', chips).forEach((b) => b.addEventListener('click', () => {
      const kw = b.dataset.kw;
      const inp = $('#searchInput');
      if (inp) inp.value = kw;
      S.state.query = kw;
      S.pushSearchHistory(kw);
      LIB.render();
      LIB.renderSearchMeta();
      LIB.renderSearchHistory();
      if (SRC.onQueryChange) SRC.onQueryChange(kw);
    }));
  };

  /** 清空搜索词，回到未输入状态 */
  LIB.clearSearch = function () {
    S.state.query = '';
    const inp = $('#searchInput');
    if (inp) inp.value = '';
    LIB.render();
    LIB.renderSearchMeta();
    LIB.renderSearchHistory();
    /* v1.12.0（#1）：clearOnline 现在会取消排队中的检索并作废在跑的轮次 */
    if (SRC.clearOnline) SRC.clearOnline();
    if (window.App && App.syncSearchGoBtn) App.syncSearchGoBtn();
    if (inp) inp.focus();
  };

  /* ---- 搜索筛选器：年份 / 语言 / 格式 / 排序 ---- */

  const LANG_LABEL = {
    zh: '中文', en: 'English', ja: '日本語', ko: '한국어', other: '其他',
  };
  const SORT_OPTIONS = [
    ['relevance', 'search.sort.relevance'],
    ['title', 'tool.sort.title'],
    ['author', 'tool.sort.author'],
    ['year', 'search.year'],
    ['format', 'search.format'],
    ['added', 'tool.sort.added'],
    ['size', 'tool.sort.size'],
    ['progress', 'tool.sort.progress'],
  ];

  /** 重建下拉项（书库变化后年份/格式清单可能变） */
  LIB.renderSearchFilters = function () {
    if (!$('#sfYear')) return;
    const cfg = S.state.settings.search;
    const facets = S.searchFacets();

    const yearSel = $('#sfYear');
    yearSel.innerHTML = `<option value="all">${esc(t('search.allYears'))}</option>`
      + facets.years.map((y) => `<option value="${y}">${y}</option>`).join('')
      + (facets.unknownYear ? `<option value="unknown">${esc(t('search.unknownYear'))}</option>` : '');

    const langSel = $('#sfLang');
    langSel.innerHTML = `<option value="all">${esc(t('search.allLangs'))}</option>`
      + facets.langs.map((l) => `<option value="${l}">${esc(LANG_LABEL[l] || l)}</option>`).join('');

    const fmtSel = $('#sfFormat');
    fmtSel.innerHTML = `<option value="all">${esc(t('search.allFormats'))}</option>`
      + facets.formats.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');

    const sortSel = $('#sfSort');
    sortSel.innerHTML = SORT_OPTIONS.map(([k, lk]) =>
      `<option value="${k}">${esc(t(lk))}</option>`).join('');

    // 回填当前值，值已不存在时回落到 all
    const keep = (sel, val) => {
      const ok = Array.from(sel.options).some((o) => o.value === String(val));
      sel.value = ok ? String(val) : 'all';
      return sel.value;
    };
    cfg.year = keep(yearSel, cfg.year);
    cfg.lang = keep(langSel, cfg.lang);
    cfg.format = keep(fmtSel, cfg.format);
    sortSel.value = cfg.sortKey;
    $('#sfDir').classList.toggle('flip', cfg.sortDir === 'asc');
    LIB.renderFacetLine();
  };

  /** 顶部一行提示：当前生效的筛选条件摘要 */
  LIB.renderFacetLine = function () {
    const box = $('#searchFacets');
    if (!box) return;
    const cfg = S.state.settings.search;
    const bits = [];
    if (cfg.year !== 'all') bits.push(`${t('search.year')}: ${cfg.year === 'unknown' ? t('search.unknownYear') : cfg.year}`);
    if (cfg.lang !== 'all') bits.push(`${t('search.lang')}: ${LANG_LABEL[cfg.lang] || cfg.lang}`);
    if (cfg.format !== 'all') bits.push(`${t('search.format')}: ${cfg.format}`);
    /*
     * v1.9.0（#2）：没有生效筛选时整行留空。
     * 原来固定渲染一句「未选择筛选条件」之类的提示，白白占掉一行高度；
     * 空字符串让 CSS 的 :empty 收起这一行（见 .search-facet-line）。
     */
    box.innerHTML = bits.length
      ? `<span class="chip accent">${ICON.filter || ''}${esc(bits.join(' · '))}</span>`
      : '';
  };

  LIB.bindSearchFilters = function () {
    const onChange = (id, key) => {
      const n = $(id);
      if (!n) return;
      n.addEventListener('change', () => {
        S.state.settings.search[key] = n.value;
        S.saveSettings();
        LIB.renderFacetLine();
        LIB.render();
        LIB.renderSearchMeta();
      });
    };
    onChange('#sfYear', 'year');
    onChange('#sfLang', 'lang');
    onChange('#sfFormat', 'format');
    onChange('#sfSort', 'sortKey');

    const dir = $('#sfDir');
    if (dir) {
      dir.addEventListener('click', () => {
        const cfg = S.state.settings.search;
        cfg.sortDir = cfg.sortDir === 'asc' ? 'desc' : 'asc';
        dir.classList.toggle('flip', cfg.sortDir === 'asc');
        S.saveSettings();
        LIB.render();
      });
    }

    const reset = $('#sfReset');
    if (reset) {
      reset.addEventListener('click', () => {
        const cfg = S.state.settings.search;
        cfg.year = 'all'; cfg.lang = 'all'; cfg.format = 'all';
        cfg.sortKey = 'relevance'; cfg.sortDir = 'desc';
        S.saveSettings();
        LIB.renderSearchFilters();
        LIB.render();
        LIB.renderSearchMeta();
      });
    }
  };

  /* ---------------- 导入 ---------------- */
  /*
   * v1.19.0（#7）：导入入口统一为「导入文件」。
   * 以前这里并列「导入图书 / 导入文本 / 导入漫画 / 有声书 / 导入语音」五个入口，
   * 用户必须先选对类别再选文件，选错了就报错或进错模块。现在只保留一个
   * 「导入文件」，选完文件后按扩展名自动归入对应模块（图书 / 漫画 / 有声书）。
   * v1.19.0（#8）：同时取消「导入语音」入口。
   */
  LIB.importDialog = function () {
    const items = [
      {
        label: t('menu.importFile'), icon: 'down', hint: 'EPUB · TXT · MD · CBZ · MP3',
        onClick: () => LIB.importFiles('auto'),
      },
      { sep: true },
      { label: t('menu.importSource'), icon: 'globe', onClick: () => { window.SRC && window.SRC.focusImport(); } },
    ];
    const r = $('#btnImport').getBoundingClientRect();
    UI.menuAt({ x: r.right - 170, y: r.bottom + 7 }, items);
  };

  LIB.importFiles = async function (kind) {
    /* v1.19.0（#7）：统一按「全部支持格式」选文件，后续按扩展名路由到模块 */
    const filters = [{
      name: t('menu.importFile'),
      extensions: [
        'epub', 'mobi', 'azw3', 'azw', 'txt', 'md', 'markdown', 'text', 'log', 'htm', 'html', 'rtf',
        'cbz', 'zip', 'pdf', 'cbt',
        'mp3', 'm4a', 'm4b', 'wav', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'mp4', 'm4v',
      ],
    }];
    const files = await window.folio.pickFiles({ title: t('menu.importFile'), filters });
    if (!files || !files.length) return;
    await LIB.importPaths(files, kind);
  };

  const COMIC_EXT = ['cbz', 'pdf', 'cbt', 'zip'];
  /* v1.8.0：新增 mobi / azw3 / azw —— 三者同为 PalmDOC 容器，走 lib/mobi.js */
  const BOOK_EXT = ['epub', 'mobi', 'azw3', 'azw', 'txt', 'md', 'markdown', 'text', 'log', 'htm', 'html', 'rtf'];
  /* v1.19.0（#7/#8）：取消「导入语音」，音频统一归入有声书（多轨/单轨）模块 */
  const ABOOK_EXT = ['mp3', 'm4a', 'm4b', 'wav', 'aac', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'mp4', 'm4v'];

  /*
   * v1.19.0（#7）：按扩展名决定归属模块。
   *   · 文本 / 电子书（epub/mobi/azw/txt/md/html…）→ 图书（书架）
   *   · 漫画（cbz/pdf/cbt/zip）                    → 漫画
   *   · 音频（mp3/m4a/mp4/m4v…）                   → 有声书
   * 返回 '' 表示不支持该格式。
   */
  function routeKind(ext) {
    if (BOOK_EXT.includes(ext)) return 'book';
    if (COMIC_EXT.includes(ext)) return 'comic';
    if (ABOOK_EXT.includes(ext)) return 'audiobook';
    return '';
  }

  LIB.importPaths = async function (files, forced) {
    const books = [], comics = [], abooks = [], errors = [];
    for (const f of files) {
      const ext = (f.split('.').pop() || '').toLowerCase();
      /* v1.19.0（#7）：统一按扩展名路由到对应模块 */
      const kind = routeKind(ext);
      if (!kind) { errors.push(f); continue; }
      const r = kind === 'book' ? await window.folio.importBook(f)
        : kind === 'comic' ? await window.folio.importComic(f)
        : await window.folio.importAudiobook({ paths: [f] });
      if (r.ok) {
        const item = kind === 'book' ? (r.data.book || r.data)
          : kind === 'comic' ? r.data
          : (r.data.book || r.data);
        /*
         * v1.19.0（#9）：导入前检查同名书，弹窗询问是否替换。
         * v1.19.3（#3）：增加「保留两者」选项 —— 三选一：
         *   · 替换   → 删旧条目（含磁盘文件），保留新导入的条目；
         *   · 保留两者 → 旧条目与新条目同时入架（两条并存，各自独立）；
         *   · 取消   → 放弃本次导入，并清掉刚写进磁盘的正文/漫画/音频，
         *              避免留下孤儿文件。
         */
        const same = item && item.title && S.findSameTitle
          ? S.findSameTitle(item.title, item.author, item.id) : null;
        if (same) {
          const choice = await UI.confirm3(t('src.sameNameReplace', {
            name: same.title || item.title,
            old: [same.author, same.format].filter(Boolean).join(' · ') || t('card.unknown'),
            nw: [item.author, item.format].filter(Boolean).join(' · '),
          }), {
            ok: t('src.sameNameOk'),
            extra: t('src.sameNameKeepBoth'),
            cancel: t('src.sameNameCancel'),
          });
          if (choice === 'cancel') {
            /* 放弃：清理刚导入产生的文件（不删已存在的旧条目） */
            try { await purgeFiles([item.id]); } catch (_) {}
            continue;
          }
          if (choice === 'ok') {
            try { await LIB.purgeBook(same.id); } catch (_) { S.removeBooks([same.id]); }
          } else {
            /*
             * 保留两者：旧条目原样保留，新导入的条目直接入架。
             * 新旧条目的 id 本就不同（id 由源文件路径+大小+mtime 生成，且
             * findSameTitle 已排除同 id 项），不需要改名或复制文件；
             * 两条同时存在，由用户自行决定之后删哪一条。
             */
          }
        }
        if (kind === 'book') books.push(item);
        else if (kind === 'comic') comics.push(item);
        else abooks.push(item);
      } else errors.push(r.error || f);
    }
    const all = books.concat(comics, abooks);
    for (const b of all) S.upsertBook(b);

    /*
     * v1.9.0 修复「导入后书架 / 图书 / 有声书不显示」(#4)。
     * 根因不是导入失败——文件确实落盘、索引也确实写进去了；而是导入完成的
     * 瞬间，当前的筛选条件把新条目挡住了：
     *   · 停在某个分组里 → 新书 shelfId 为空，被 state.shelfId 过滤掉
     *   · 类型筛选是「文本/图书」→ 导入的漫画/有声书被 filterType 过滤掉
     *   · 搜索框还留着上次的关键词 → 被 state.query 过滤掉
     * 表现就是「导入成功但书架上什么都没有」，用户只会判定为导入坏了。
     *
     * 这里在导入成功后主动清掉这三层筛选，并把视图切到新内容所属的模块，
     * 保证用户导入完一定能看到刚导入的东西。
     */
    if (all.length) {
      const kindOf = (b) => typeKey(b);
      const kinds = new Set(all.map(kindOf));
      // 目标模块：全是有声书/音频 → 有声书；全是漫画 → 漫画；否则书架
      let target = 'library';
      if ([...kinds].every((k) => k === 'audiobook' || k === 'audio')) target = 'audiobooks';
      else if ([...kinds].every((k) => k === 'comic')) target = 'comics';

      S.state.shelfId = null;
      S.state.query = '';
      if (S.state.settings.filterType !== 'all') {
        S.state.settings.filterType = 'all';
        S.saveSettings();
      }
      const si = $('#searchInput');
      if (si) si.value = '';
      // 只有当前不在目标模块时才切换，避免打断用户停留在原视图的意图
      if (S.state.view !== target) {
        if (window.App && App.goto) App.goto(target);
      }
    }

    if (books.length) UI.toast(t('msg.imported', { n: books.length }));
    if (comics.length) UI.toast(t('msg.importedComic', { n: comics.length }));
    if (abooks.length) UI.toast(t('msg.importedAudio', { n: abooks.length }));
    if (errors.length) UI.toast(t('msg.importFail', { msg: String(errors[0]).slice(0, 60) }), 'err');
    LIB.render();
    LIB.renderShelves();
    App.refreshCounts();
    if (all.length === 1) LIB.select(all[0].id);
  };

  /** 按类型打开：漫画走竖滑阅读器，有声书走播放器，其余走文本/音频阅读器 */
  LIB.openItem = function (id) {
    const b = S.findBook(id);
    if (!b) return;
    const k = typeKey(b);
    if (k === 'comic') window.CM.open(id);
    else if (k === 'audiobook') window.AB.open(id);
    else window.RD.open(id);
  };
  /**
   * v1.19.2（#3）：历史条目回填书名。
   *
   * 旧版本在「下载全本」时会把在线书源书籍的 title 合并成 undefined，
   * index.json 里这些条目已经没有 title 键（只剩 format:'NET'、author、link）。
   * 渲染层兜底显示「未命名」，但用户要的是真书名：启动后在后台用
   * sourceDetail（详情接口）把书名/作者补回来并写回索引。
   * 只处理 title 为空、有 link、且能找回书源的条目；失败就跳过，不影响启动。
   */
  LIB.backfillTitles = async function () {
    if (!window.folio || !window.folio.sourceDetail) return 0;
    const books = S.state.index.books || [];
    const missing = books.filter((b) => b && !String(b.title || '').trim() && b.link && b.format === 'NET');
    if (!missing.length) return 0;
    let fixed = 0;
    for (const b of missing) {
      try {
        const src = (window.SRC && SRC.findSource)
          ? SRC.findSource({ sourceId: b.sourceId, sourceUrl: b.sourceUrl, sourceName: b.sourceName })
          : null;
        if (!src) continue;
        const r = await window.folio.sourceDetail(src, b.link);
        const d = (r && r.ok && r.data) || null;
        if (!d || !String(d.name || '').trim()) continue;
        const patch = { id: b.id, title: String(d.name).trim() };
        if (!String(b.author || '').trim() && d.author) patch.author = String(d.author).trim();
        if (!String(b.intro || '').trim() && d.intro) patch.intro = String(d.intro).trim();
        S.upsertBook(patch);
        fixed += 1;
      } catch (_) { /* 单个条目回填失败不影响其它条目 */ }
    }
    if (fixed) { try { LIB.render(); LIB.renderDetail(); } catch (_) {} }
    return fixed;
  };
  window.LIB = LIB;
})();
