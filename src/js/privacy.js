/* ============================================================
   隐私空间
   - 密码锁定（PBKDF2 存哈希，不存明文）
   - 移入 / 移出：私密条目不出现在书架、收藏、最近阅读
   - 忘记密码：清空隐私空间全部内容并重置密码
   ============================================================ */
(function () {
  'use strict';

  const { t } = I18N;
  const U = window.U;

  const state = {
    mode: 'unlock',     // unlock | set | change
    onDone: null,
    busy: false,
  };

  const el = {};
  function q(id) { return document.getElementById(id); }

  function cache() {
    el.lock = q('privlock');
    el.title = q('plTitle');
    el.desc = q('plDesc');
    el.pass = q('plPass');
    el.pass2 = q('plPass2');
    el.old = q('plOld');
    el.err = q('plErr');
    el.cancel = q('plCancel');
    el.ok = q('plOk');
    el.forgot = q('plForgot');

    el.view = q('view-privacy');
    el.body = q('privBody');
    el.count = q('privCount');
    el.changeBtn = q('privChangePass');
    el.lockBtn = q('privLockNow');
    /* v1.9.0：隐私空间补齐的视图 / 排序 / 类型筛选 / 新建分组 */
    el.viewSeg = q('privViewSeg');
    el.sort = q('privSort');
    el.sortDir = q('privSortDir');
    el.typeFilter = q('privType');
    el.newShelf = q('privNewShelf');
  }

  function showErr(msg) {
    if (!el.err) return;
    el.err.textContent = msg || '';
    el.err.classList.toggle('on', !!msg);
  }

  /* ---------- 弹窗 ---------- */
  function openDialog(mode, onDone) {
    state.mode = mode;
    state.onDone = onDone || null;
    state.busy = false;

    const has = S.privacyHasPassword();
    el.pass.value = '';
    el.pass2.value = '';
    el.old.value = '';

    if (mode === 'set') {
      el.title.textContent = t('privacy.setPass');
      el.desc.textContent = t('privacy.desc');
      el.old.classList.add('hide');
      el.pass2.classList.remove('hide');
      el.forgot.style.display = 'none';
    } else if (mode === 'change') {
      el.title.textContent = t('privacy.changePass');
      el.desc.textContent = t('privacy.oldPass') + ' → ' + t('privacy.newPass');
      el.old.classList.remove('hide');
      el.pass2.classList.remove('hide');
      el.forgot.style.display = 'none';
    } else {
      el.title.textContent = t('privacy.enterPass');
      el.desc.textContent = t('privacy.desc');
      el.old.classList.add('hide');
      el.pass2.classList.add('hide');
      el.forgot.style.display = has ? '' : 'none';
    }
    // 确认按钮文案随模式变化：设密/改密不该显示"解锁"
    if (el.ok) {
      el.ok.textContent = mode === 'set' ? t('privacy.setPassBtn')
        : mode === 'change' ? t('privacy.changePassBtn')
        : t('privacy.unlock');
    }

    showErr('');
    el.lock.classList.add('on');
    el.lock.setAttribute('aria-hidden', 'false');
    setTimeout(() => { (mode === 'change' ? el.old : el.pass).focus(); }, 60);
  }

  function closeDialog() {
    el.lock.classList.remove('on');
    el.lock.setAttribute('aria-hidden', 'true');
    state.onDone = null;
    el.pass.value = '';
    el.pass2.value = '';
    el.old.value = '';
    showErr('');
  }

  async function submit() {
    if (state.busy) return;
    const mode = state.mode;
    const p1 = el.pass.value;
    const p2 = el.pass2.value;

    if (mode === 'unlock') {
      if (!p1) { showErr(t('privacy.passPlaceholder')); return; }
      state.busy = true;
      el.ok.disabled = true;
      const ok = await S.unlockPrivacy(p1);
      state.busy = false;
      el.ok.disabled = false;
      if (!ok) { showErr(t('privacy.passWrong')); el.pass.select(); return; }
      const cb = state.onDone;
      closeDialog();
      UI.toast(t('privacy.unlocked'));
      if (cb) cb(true);
      render();
      return;
    }

    if (p1.length < 4) { showErr(t('privacy.passTooShort')); return; }
    if (p1 !== p2) { showErr(t('privacy.passMismatch')); return; }

    state.busy = true;
    el.ok.disabled = true;

    if (mode === 'change') {
      const ok = await S.changePrivacyPassword(el.old.value, p1);
      state.busy = false;
      el.ok.disabled = false;
      if (!ok) { showErr(t('privacy.passWrong')); el.old.select(); return; }
      closeDialog();
      UI.toast(t('privacy.passChanged'));
      render();
      return;
    }

    await S.setPrivacyPassword(p1);
    state.busy = false;
    el.ok.disabled = false;
    const cb = state.onDone;
    closeDialog();
    UI.toast(t('privacy.passSet'));
    if (cb) cb(true);
    render();
  }

  async function forgot() {
    const yes = await UI.confirm(t('privacy.forgotHint'), {
      title: t('privacy.forgot'),
      ok: t('privacy.forgotConfirm'),
    });
    if (!yes) return;
    const ids = S.resetPrivacy();
    try {
      await Promise.all(ids.map((id) => window.folio.deleteBookText(id).catch(() => {})));
    } catch (_) { /* 文件删除失败不阻塞 */ }
    closeDialog();
    UI.toast(t('privacy.forgotDone'));
    if (window.LIB && LIB.render) LIB.render();
    if (window.App && App.refreshCounts) App.refreshCounts();
    render();
  }

  /*
   * v1.19.4（#3）：离开隐私空间模块 5 分钟后自动锁定。
   *
   * 触发点只有 App.goto —— 每次切视图都会调用；在隐私空间里待着不会
   * 重置这个计时器（离开那一刻才起表），计时到点后调用 S.lockPrivacy()
   * 并重绘隐私空间（若用户已切回隐私空间，则显示锁屏）。
   *
   * 取消时机：回到隐私空间视图、或手动锁定 / 重置密码时。
   */
  const AUTO_LOCK_MS = 5 * 60 * 1000;
  let autoLockTimer = null;

  function clearAutoLock() {
    if (autoLockTimer) { clearTimeout(autoLockTimer); autoLockTimer = null; }
  }

  /** 由 App.goto 在每次切换视图后调用：离开 privacy 起表，回到 privacy 撤表 */
  function onViewChange(view) {
    if (view === 'privacy') { clearAutoLock(); return; }
    if (!S.privacyHasPassword() || !S.privacyUnlocked()) { clearAutoLock(); return; }
    if (autoLockTimer) return;   // 已经在倒计时，不重复起表
    autoLockTimer = setTimeout(() => {
      autoLockTimer = null;
      if (!S.privacyHasPassword() || !S.privacyUnlocked()) return;
      S.lockPrivacy();
      if (S.state.detailId) {
        const b = S.findBook(S.state.detailId);
        if (b && b.private) {
          S.state.detailId = null;
          if (window.LIB && LIB.renderDetail) LIB.renderDetail();
        }
      }
      if (window.PRIV) render();
      UI.toast(t('privacy.locked'));
    }, AUTO_LOCK_MS);
  }


  /* v1.9.0：隐私空间的显示偏好，跟随隐私空间自己的记录，不与书架共用 */
  const SORTS = [
    ['added', 'tool.sort.added'], ['title', 'tool.sort.title'], ['author', 'tool.sort.author'],
    ['words', 'tool.sort.words'], ['progress', 'tool.sort.progress'],
    ['size', 'tool.sort.size'], ['recent', 'tool.sort.recent'],
  ];
  const TYPES = [
    ['all', 'filter.all'], ['book', 'filter.book'], ['text', 'filter.text'],
    ['comic', 'filter.comic'], ['audiobook', 'type.audiobook'],
  ];

  function pref() {
    if (!S.state.settings.privacy || typeof S.state.settings.privacy !== 'object') {
      S.state.settings.privacy = { passwordHash: '', salt: '', locked: true };
    }
    const p = S.state.settings.privacy;
    if (!p.viewMode) p.viewMode = 'grid';
    if (!p.sortKey) p.sortKey = 'added';
    if (!p.sortDir) p.sortDir = 'desc';
    if (!p.filterType) p.filterType = 'all';
    return p;
  }

  /** 填充排序 / 类型两个下拉，并按当前偏好选中 */
  function fillSelects() {
    const p = pref();
    if (el.sort && !el.sort.options.length) {
      el.sort.innerHTML = SORTS
        .map(([k, lk]) => `<option value="${k}">${U.esc(t(lk))}</option>`).join('');
    }
    if (el.typeFilter && !el.typeFilter.options.length) {
      el.typeFilter.innerHTML = TYPES
        .map(([k, lk]) => `<option value="${k}">${U.esc(t(lk))}</option>`).join('');
    }
    if (el.sort) el.sort.value = p.sortKey;
    if (el.typeFilter) el.typeFilter.value = p.filterType;
    if (el.sortDir) {
      // 升序时把箭头翻个面，和书架排序按钮的视觉语言保持一致
      el.sortDir.classList.toggle('flip', p.sortDir === 'asc');
      el.sortDir.title = t('tool.sort') + ' · ' + t(p.sortDir === 'asc' ? 'tool.asc' : 'tool.desc');
    }
    if (el.viewSeg) {
      U.$$('button', el.viewSeg).forEach((b) => b.classList.toggle('on', b.dataset.pvm === p.viewMode));
    }
  }

  /** 按隐私空间自己的偏好过滤 + 排序（不读写书架的 sortKey / filterType） */
  function shape(list) {
    const p = pref();
    let out = list.slice();
    if (p.filterType && p.filterType !== 'all') {
      out = out.filter((b) => U.typeKey(b) === p.filterType);
    }
    const dir = p.sortDir === 'asc' ? 1 : -1;
    const key = p.sortKey;
    const val = (b) => {
      switch (key) {
        case 'title': return (b.title || '').toLowerCase();
        case 'author': return (b.author || '').toLowerCase();
        // 漫画按页数参与"字数"排序，与书架保持一致
        case 'words': return b.words || (b.comic && b.comic.pageCount) || 0;
        case 'progress': return b.progress || 0;
        case 'size': return b.bytes || 0;
        case 'recent': return b.lastReadAt || 0;
        default: return b.addedAt || 0;
      }
    };
    out.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va === vb) return 0;
      if (typeof va === 'string') return va.localeCompare(vb) * dir;
      return (va < vb ? -1 : 1) * dir;
    });
    return out;
  }

  /*
   * v1.19.4（#4）：隐私空间封面兜底。
   * 旧实现只认 b.cover（本地相对路径），且没有 onerror 兜底：
   *   - 条目只有 coverUrl（网络书源 / 导入后回填的条目）时直接走默认封面；
   *   - 本地封面文件丢失时 <img> 破图，卡片上一片空白。
   * 现在优先 coverUrl / cover 拼 folio-file 地址，加载失败（或没有封面）
   * 一律回落到程序化默认封面 genCoverHTML。
   */
  function coverOf(b) {
    let src = '';
    if (b.coverUrl) src = String(b.coverUrl);
    else if (b.cover) src = 'folio-file:///' + encodeURI(String(b.cover).replace(/\\/g, '/'));
    if (!src) return U.genCoverHTML(b, 'sm');
    return `<img src="${U.esc(src)}" alt="" loading="lazy"
      data-fb="${U.esc(b.id || '')}"
      onerror="this.style.display='none';if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)">`;
  }

  function cardHTML(b) {
    const kind = U.typeKey(b);
    return `
      <div class="pv-card" data-id="${b.id}" title="${U.esc(b.title || '')}">
        <div class="pv-cover">${coverOf(b)}<span class="pv-kind">${t('type.' + kind)}</span></div>
        <div class="pv-nm">${U.esc(b.title || '')}</div>
        <div class="pv-au">${U.esc(b.author || '—')}</div>
      </div>`;
  }

  /* v1.9.0：列表 / 紧凑 / 表格三种视图 —— 隐私空间此前只有网格，用户无法切换 */
  function listHTML(items) {
    return `<div class="list">${items.map((b) => {
      const prog = Math.round((b.progress || 0) * 100);
      return `
        <div class="list-row" data-id="${b.id}">
          <div class="thumb">${coverOf(b)}</div>
          <div class="col-main">
            <div class="r-title">${U.esc(b.title || '')}</div>
            <div class="r-meta">
              ${b.author ? `<span>${U.esc(b.author)}</span>` : ''}
              <span>${t('type.' + U.typeKey(b))}</span>
              <span>${U.esc(b.format || '')}</span>
            </div>
          </div>
          <div class="col-prog"><div class="prog-ring">${prog > 0 ? prog + '%' : '—'}</div></div>
        </div>`;
    }).join('')}</div>`;
  }

  function compactHTML(items) {
    return `<div class="compact">${items.map((b) => {
      const prog = Math.round((b.progress || 0) * 100);
      return `
        <div class="crow" data-id="${b.id}">
          <span class="cdot"${prog > 0 ? '' : ' style="opacity:0"'}></span>
          <span class="ct">${U.esc(b.title || '')}</span>
          <span class="ca">${U.esc(b.author || '—')}</span>
          <span class="cs">${prog > 0 ? prog + '%' : '—'}</span>
        </div>`;
    }).join('')}</div>`;
  }

  function tableHTML(items) {
    return `<div class="table-wrap"><table class="tbl">
      <colgroup>
        <col><col style="width:130px"><col style="width:88px">
        <col style="width:84px"><col style="width:128px">
      </colgroup>
      <thead><tr>
        <th>${U.esc(t('tool.sort.title'))}</th>
        <th>${U.esc(t('tool.sort.author'))}</th>
        <th style="text-align:right">${U.esc(t('tool.sort.words'))}</th>
        <th style="text-align:right">${U.esc(t('tool.sort.progress'))}</th>
        <th>${U.esc(t('tool.sort.added'))}</th>
      </tr></thead><tbody>
      ${items.map((b) => {
        const prog = Math.round((b.progress || 0) * 100);
        const n = b.type === 'comic' && b.comic && b.comic.pageCount
          ? U.fmtNum(b.comic.pageCount) : b.words ? U.fmtNum(b.words) : '—';
        return `<tr data-id="${b.id}">
          <td><div class="t-flex"><div class="t-mini">${coverOf(b)}</div>
            <div><div class="t-title">${U.esc(b.title || '')}</div>
            <div style="font-size:10.5px;color:var(--text-3);margin-top:1px">${U.esc(b.format || '')}</div></div></div></td>
          <td style="color:var(--text-2)">${U.esc(b.author || '—')}</td>
          <td class="t-num">${n}</td>
          <td class="t-num">${prog > 0 ? prog + '%' : '—'}</td>
          <td style="color:var(--text-3);font-size:11px">${U.fmtDate(b.addedAt).slice(0, 16)}</td>
        </tr>`;
      }).join('')}
      </tbody></table></div>`;
  }

  function gridHTML(items) {
    return `<div class="pv-grid">${items.map(cardHTML).join('')}</div>`;
  }

  /**
   * v1.8.1：隐私空间自带一套分组。
   * 它不走 LIB 那套渲染（有自己的锁屏和网格），所以分组筛选条要在这里
   * 单独画一份。分组数据仍然来自 S.shelvesOf('privacy')，与其他模块隔离。
   *
   * v1.19.5（#1）：与其它模块一致，隐私空间也带「默认分组」——
   *   · 排在最前、不可删除/不可改名；
   *   · 未选分组（shelfId=null）时高亮默认分组，等价于模块首页；
   *   · 计数与过滤统一走 S.bookInShelf 语义（默认分组 = 未归属自定义分组的条目）。
   */
  function groupsBarHTML(items) {
    const arr = S.shelvesOf ? S.shelvesOf('privacy') : [];
    const cur = S.state.shelfId;
    const cnt = (id) => items.filter((b) => (S.bookInShelf ? S.bookInShelf(b, id) : b.shelfId === id)).length;
    const def = arr.find((s) => s.isDefault) || null;
    const defOn = !cur || (def && cur === def.id);
    const chips = arr.map((s) => {
      const n = cnt(s.id);
      const on = s.isDefault ? defOn : cur === s.id;
      return `<span class="pv-gchip ${on ? 'on' : ''} ${s.isDefault ? 'is-default' : ''}" data-gshelf="${U.esc(s.id)}" role="button" tabindex="0">
        ${U.esc(s.isDefault ? t('shelf.default') : s.name)}${n ? `<i>${n}</i>` : ''}${
          s.isDefault ? '' : `<span class="grp-more" data-gsm="${U.esc(s.id)}" title="${U.esc(t('shelf.menu'))}">${ICON.more}</span>`
        }</span>`;
    }).join('');
    return `<div class="pv-gbar">${chips}</div>`;
  }

  function bindGroupsBar(root) {
    root.querySelectorAll('[data-gshelf]').forEach((b) => {
      b.addEventListener('click', (e) => {
        if (e.target.closest('[data-gsm]')) return;
        const id = b.dataset.gshelf || null;
        const s = S.shelvesOf('privacy').find((x) => x.id === id);
        if (s && s.isDefault) S.state.shelfId = null;   // 默认分组 = 模块首页
        else S.state.shelfId = (S.state.shelfId === id) ? null : (id || null);
        render();
        if (window.App && App.renderShelves) App.renderShelves();
      });
    });
    root.querySelectorAll('[data-gsm]').forEach((n) => {
      n.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = n.dataset.gsm;
        const s = S.shelvesOf('privacy').find((x) => x.id === id);
        if (!s || s.isDefault) return;
        UI.menu(e, [
          {
            label: t('shelf.menu.rename'), icon: 'text', onClick: async () => {
              const v = await UI.prompt(t('shelf.menu.rename'), s.name);
              if (v) { S.renameShelf(id, v); render(); if (window.App && App.renderShelves) App.renderShelves(); }
            },
          },
          {
            label: t('shelf.menu.delete'), icon: 'trash', danger: true, onClick: async () => {
              const ok = await UI.confirm(t('shelf.confirmDelete'));
              if (ok) { S.removeShelf(id); render(); if (window.App && App.renderShelves) App.renderShelves(); }
            },
          },
        ]);
      });
    });
  }

  function renderLocked(root) {
    root.innerHTML = `
      <div class="empty">
        <div class="art">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4.6" y="10.2" width="14.8" height="9.6" rx="2.2"/><path d="M8.1 10.2V7.6a3.9 3.9 0 0 1 7.8 0v2.6"/><path d="M12 13.6v2.8"/></svg>
        </div>
        <h3>${t('privacy.locked')}</h3>
        <p>${t('privacy.hidden')}</p>
        <button class="btn primary" id="privUnlockBtn" style="margin-top:14px">${t('privacy.unlock')}</button>
      </div>`;
    const btn = root.querySelector('#privUnlockBtn');
    if (btn) btn.addEventListener('click', () => openDialog('unlock', () => render()));
  }

  function render() {
    if (!el.view) return;
    const has = S.privacyHasPassword();
    const unlocked = S.privacyUnlocked();
    /*
     * v1.19.4（#3）：锁屏 / 未设密码时，详情面板不能还挂着隐私条目。
     * 隐私空间锁定后清掉指向隐私条目的 detailId，右侧回到空态，
     * 避免锁屏旁边还显示「刚看过的书」。
     */
    if ((!has || !unlocked) && S.state.detailId) {
      const db = S.findBook(S.state.detailId);
      if (db && db.private) {
        S.state.detailId = null;
        if (window.LIB && LIB.renderDetail) LIB.renderDetail();
      }
    }
    /* v1.8.1：隐私空间有自己的分组——当前选中的分组若不属于本模块则忽略 */
    if (S.state.shelfId && S.shelfBelongsTo && !S.shelfBelongsTo(S.state.shelfId, 'privacy')) {
      S.state.shelfId = null;
    }
    const all = S.privateBooks();
    /*
     * v1.19.5（#1）：默认分组 = 模块首页。未选分组时按默认分组过滤
     * （只显示未归属自定义分组的条目），与其它模块的 filtered() 语义一致。
     */
    const defId = S.defaultShelfIdOf ? S.defaultShelfIdOf('privacy') : null;
    const curId = S.state.shelfId || defId;
    const inShelf = curId
      ? all.filter((b) => (S.bookInShelf ? S.bookInShelf(b, curId) : b.shelfId === curId))
      : all;
    const items = shape(inShelf);

    if (el.count) el.count.textContent = t('privacy.count', { n: all.length });
    if (el.changeBtn) el.changeBtn.style.display = has ? '' : 'none';
    if (el.lockBtn) el.lockBtn.style.display = has && unlocked ? '' : 'none';

    /*
     * v1.9.0：锁屏 / 未设密码时，工具栏（视图切换、排序、筛选、新建分组）
     * 全部隐藏——此时它们既无内容可作用，也会泄露「这里有多少东西」。
     */
    const showTools = has && unlocked;
    const tools = [el.viewSeg, el.sort, el.sortDir, el.typeFilter, el.newShelf];
    tools.forEach((n) => { if (n) n.style.display = showTools ? '' : 'none'; });

    fillSelects();

    if (!has) {
      // 还没设密码
      el.body.innerHTML = `
        <div class="empty">
          <div class="art">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4.6" y="10.2" width="14.8" height="9.6" rx="2.2"/><path d="M8.1 10.2V7.6a3.9 3.9 0 0 1 7.8 0v2.6"/><circle cx="12" cy="15" r="1.15"/></svg>
          </div>
          <h3>${t('privacy.setPass')}</h3>
          <p>${t('privacy.desc')}</p>
          <button class="btn primary" id="privSetBtn" style="margin-top:14px">${t('privacy.setPass')}</button>
        </div>`;
      const b = el.body.querySelector('#privSetBtn');
      if (b) b.addEventListener('click', () => openDialog('set', () => render()));
      return;
    }

    if (!unlocked) { renderLocked(el.body); return; }

    const bar = groupsBarHTML(all);
    const p = pref();
    /*
     * v1.9.0：按隐私空间自己的视图模式渲染。
     * 四种渲染都要能承载分组筛选条，所以统一拼在内容前面。
     */
    if (!items.length) {
      const empty = `
        <div class="empty">
          <div class="art">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4.6" y="10.2" width="14.8" height="9.6" rx="2.2"/><path d="M8.1 10.2V7.6a3.9 3.9 0 0 1 7.8 0v2.6"/><circle cx="12" cy="15" r="1.15"/></svg>
          </div>
          <h3>${t(inShelf.length ? 'empty.filtered' : 'privacy.empty')}</h3>
          <p>${t(inShelf.length ? 'empty.filteredDesc' : 'privacy.emptyHint')}</p>
        </div>`;
      // 有分组但没有条目时，至少把筛选条画出来，否则用户无法切回「全部」
      el.body.innerHTML = `${bar}${empty}`;
      bindGroupsBar(el.body);
      return;
    }

    const mode = p.viewMode;
    const bodyHTML = mode === 'list' ? listHTML(items)
      : mode === 'compact' ? compactHTML(items)
      : mode === 'table' ? tableHTML(items)
      : gridHTML(items);
    el.body.innerHTML = `${bar}${bodyHTML}`;
    bindGroupsBar(el.body);
    /* v1.17.0（#6）：重绘后把选中高亮和全选按钮状态接回去 */
    if (window.LIB && LIB.syncSelection) LIB.syncSelection();
  }

  /* ---------- 打开条目 ---------- */
  function openItem(id) {
    const b = S.findBook(id);
    if (!b) return;
    const kind = U.typeKey(b);
    if (kind === 'comic' && window.CM) CM.open(id);
    else if (kind === 'audiobook' && window.AB) AB.open(id);
    else if (window.RD) RD.open(id);
  }

  /*
   * v1.19.4（#3）：隐私空间支持右侧查看书籍详情。
   * 单击 = 选中并在右侧详情面板展示；双击 = 打开阅读（与书架一致）。
   * 多选模式下点击仍是切换选中，不干扰批量操作。
   */
  function selectItem(id) {
    if (window.LIB && LIB.select) LIB.select(id, false);
  }

  /**
   * v1.17.0（#6）：当前隐私空间「看得见」的条目 id，供 LIB.selectAll 取用。
   *
   * 隐私空间不走 LIB.render（有自己的锁屏与网格），所以不能靠 S.filtered()
   * 反推屏幕上有什么。这里直接读容器里的 [data-id]：渲染进 DOM 的自然就是
   * 当前分组 + 排序 + 类型筛选之后那一批，全选跟着它走最不容易错。
   * 未解锁时容器里是锁屏，[data-id] 取不到，天然返回空。
   */
  function visibleIds() {
    if (!el.body) return [];
    if (!S.privacyUnlocked()) return [];
    return U.$$('[data-id]', el.body).map((n) => n.dataset.id).filter(Boolean);
  }

  /* ---------- 初始化 ---------- */
  function init() {
    cache();
    if (!el.lock) return;

    el.ok && el.ok.addEventListener('click', submit);
    el.cancel && el.cancel.addEventListener('click', closeDialog);
    el.forgot && el.forgot.addEventListener('click', forgot);

    el.lock && el.lock.addEventListener('click', (e) => {
      if (e.target === el.lock) closeDialog();
    });

    [el.pass, el.pass2, el.old].forEach((inp) => {
      if (!inp) return;
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeDialog(); }
      });
    });

    el.changeBtn && el.changeBtn.addEventListener('click', () => openDialog('change', () => render()));
    el.lockBtn && el.lockBtn.addEventListener('click', () => {
      clearAutoLock();
      S.lockPrivacy();
      UI.toast(t('privacy.locked'));
      render();
    });

    /* ---------- v1.9.0：视图切换 / 排序 / 类型筛选 / 新建分组 ---------- */
    if (el.viewSeg) {
      U.$$('button', el.viewSeg).forEach((b) => {
        b.addEventListener('click', () => {
          const p = pref();
          p.viewMode = b.dataset.pvm || 'grid';
          S.saveSettings();
          render();
        });
      });
    }
    if (el.sort) {
      el.sort.addEventListener('change', () => {
        const p = pref();
        p.sortKey = el.sort.value;
        // 换排序字段时重置方向：文本类升序更自然，数值类降序更常用
        p.sortDir = (p.sortKey === 'title' || p.sortKey === 'author') ? 'asc' : 'desc';
        S.saveSettings();
        render();
      });
    }
    if (el.sortDir) {
      el.sortDir.addEventListener('click', () => {
        const p = pref();
        p.sortDir = p.sortDir === 'asc' ? 'desc' : 'asc';
        S.saveSettings();
        render();
      });
    }
    if (el.typeFilter) {
      el.typeFilter.addEventListener('change', () => {
        const p = pref();
        p.filterType = el.typeFilter.value;
        S.saveSettings();
        render();
      });
    }
    if (el.newShelf) {
      el.newShelf.addEventListener('click', async () => {
        const name = await UI.prompt(t('shelf.new'), '', t('shelf.newName'));
        if (!name) return;
        // 重名校验只在隐私空间这个模块内做，别撞到书架的同名分组
        if (S.shelvesOf('privacy').some((s) => s.name === name)) {
          UI.toast(t('msg.dupName'), 'err');
          return;
        }
        S.addShelf(name, null, 'privacy');
        if (window.App && App.renderShelves) App.renderShelves();
        UI.toast(t('msg.shelfCreated', { name }));
        render();
      });
    }

    /*
     * v1.19.4（#3）：隐私空间单击 = 选中并在右侧看详情（与书架一致），
     * 双击才打开阅读。旧实现单击直接 openItem，没有机会看到详情面板。
     */
    el.body && el.body.addEventListener('click', (e) => {
      const host = e.target.closest('[data-id]');
      if (!host || e.target.closest('[data-gshelf]')) return;
      /*
       * v1.17.0（#6）：多选模式下点击 = 切换选中，不再直接打开。
       * 原来这里无条件 openItem，于是「全选」在隐私空间永远点不出效果——
       * 点一下就把书打开了，选中集合根本没机会变化。
       */
      if (S.state.selectMode) {
        const id = host.dataset.id;
        if (S.state.selection.has(id)) S.state.selection.delete(id);
        else S.state.selection.add(id);
        LIB.syncSelection();
        return;
      }
      selectItem(host.dataset.id);
    });

    /* v1.19.4（#3）：双击打开阅读（与书架一致） */
    el.body && el.body.addEventListener('dblclick', (e) => {
      const host = e.target.closest('[data-id]');
      if (!host || e.target.closest('[data-gshelf]')) return;
      if (S.state.selectMode) return;
      openItem(host.dataset.id);
    });

    /* 点隐私空间空白处取消选中，详情面板回到空态 */
    el.body && el.body.addEventListener('click', (e) => {
      if (e.target.closest('[data-id]') || e.target.closest('[data-gshelf]')) return;
      if (S.state.selectMode) return;
      if (window.LIB && LIB.clearSelection) LIB.clearSelection();
    });

    el.body && el.body.addEventListener('contextmenu', (e) => {
      const host = e.target.closest('[data-id]');
      if (!host) return;
      e.preventDefault();
      const id = host.dataset.id;
      const b = S.findBook(id);
      UI.menuAt({ x: e.clientX, y: e.clientY }, [
        /* v1.17.0（#6）：隐私空间也要能进多选，否则全选按钮无从触发 */
        { label: t('tool.select'), icon: 'check', onClick: () => {
          LIB.enterSelect();
          S.state.selection.add(id);
          LIB.syncSelection();
        } },
        { sep: true },
        { label: t('privacy.moveOut'), icon: 'unlock', onClick: () => {
          S.setPrivate([id], false);
          UI.toast(t('privacy.movedOut', { name: b ? b.title : '' }));
          render();
          if (window.LIB && LIB.refresh) LIB.refresh();
        } },
        { sep: true },
        { label: t('detail.remove'), icon: 'trash', danger: true, onClick: () => LIB.deleteBooks([id]) },
      ]);
    });

    render();
  }

  window.PRIV = {
    init, render, visibleIds,
    onViewChange, clearAutoLock,
    AUTO_LOCK_MS,
    openDialog,
    isOpen: () => !!(el.lock && el.lock.classList.contains('on')),
    closeDialog,
  };
})();
