/* Folio — v1.4.0 平台导入（扫码登录 + 书架同步）与 Kindle SMTP 推送 */
(function () {
  'use strict';
  const { $, $$, esc, t } = U;
  const IMP = {
    platform: '',        // weread | ximalaya | shuqi | qidian | fanqie
    ticket: '',
    pollTimer: null,
    cookie: '',
    kw: '',
    caps: null,          // 当前平台支持哪些通道，由主进程返回
    shelf: [],
    picked: new Set(),
  };

  const PLAT_META = [
    { id: 'weread', icon: 'book', nameKey: 'import.weread', descKey: 'import.wereadDesc' },
    { id: 'ximalaya', icon: 'audio', nameKey: 'import.ximalaya', descKey: 'import.ximalayaDesc' },
    { id: 'shuqi', icon: 'book', nameKey: 'import.shuqi', descKey: 'import.shuqiDesc' },
    { id: 'qidian', icon: 'book', nameKey: 'import.qidian', descKey: 'import.qidianDesc' },
    { id: 'fanqie', icon: 'book', nameKey: 'import.fanqie', descKey: 'import.fanqieDesc' },
  ];

  function kdCfg() {
    const st = S.state.settings;
    if (!st.kindle || typeof st.kindle !== 'object') {
      st.kindle = {
        enabled: false, host: '', port: 465, secure: true,
        user: '', pass: '', to: '', fromName: 'Folio',
      };
    }
    return st.kindle;
  }

  /* ================= 平台卡片 ================= */
  IMP.renderPlatforms = function () {
    const box = $('#platGrid');
    if (!box) return;
    box.innerHTML = PLAT_META.map((p) => `
      <div class="plat-card ${IMP.platform === p.id ? 'on' : ''}" data-pid="${p.id}">
        <div class="ic" style="display:grid;place-items:center;margin:0 auto;width:30px;height:30px;opacity:.8">
          ${p.icon === 'audio' ? ICON.audio : ICON.book}
        </div>
        <div class="pn">${esc(t(p.nameKey))}</div>
        <div class="pd">${esc(t(p.descKey))}</div>
      </div>`).join('');
    $$('#platGrid .plat-card').forEach((n) => {
      n.addEventListener('click', () => IMP.selectPlatform(n.dataset.pid));
    });
  };

  IMP.selectPlatform = async function (id) {
    IMP.platform = id;
    impStopPoll();
    IMP.ticket = '';
    IMP.cookie = '';
    IMP.kw = '';
    IMP.renderPlatforms();
    $('#platShelfBox').innerHTML = '';
    const qrBox = $('#qrBox');
    const cookieBox = $('#cookieBox');
    const kwRow = $('#platKwRow');
    const kwInput = $('#platKw');
    if (kwInput) kwInput.value = '';

    /*
     * v1.8.1：先问平台支持哪些通道，再决定展示什么。
     * 以前一律先拉二维码——喜马拉雅端点下线后，用户每次点它都只看到
     * 「无法获取二维码：返回非 JSON（200）」，而真正可用的 Cookie 通道
     * 藏在二级开关后面。现在扫码不支持的平台直接进 Cookie 模式。
     */
    let caps = null;
    try {
      const r = await window.folio.platformCaps(id);
      if (r && r.ok) caps = r.data;
    } catch (_) { /* 取不到就按最保守的假设：只有 Cookie */ }
    IMP.caps = caps || { qr: false, cookie: true, search: false };

    if (IMP.caps.qr) {
      qrBox.classList.remove('hide');
      cookieBox.classList.add('hide');
      if (kwRow) kwRow.classList.add('hide');
      $('#qrRefresh').classList.remove('hide');
      $('#qrCookieMode').classList.remove('hide');
      await impStartQr();
      return;
    }

    // 无扫码通道：直接进入 Cookie 模式
    qrBox.classList.remove('hide');
    const imgBox = $('#qrImg');
    imgBox.innerHTML = `<div class="qr-na">${ICON.lock || ''}</div>`;
    $('#qrRefresh').classList.add('hide');
    $('#qrCookieMode').classList.add('hide');
    $('#qrState').textContent = t('import.cookieOnly');
    $('#qrState').style.color = '';
    $('#qrHint').textContent = t('import.cookieOnlyHint');
    cookieBox.classList.remove('hide');
    // 支持公开搜索的平台，额外给一个关键词输入框
    if (kwRow) kwRow.classList.toggle('hide', !IMP.caps.search);
    setTimeout(() => { const c = $('#platCookie'); if (c) c.focus(); }, 60);
  };

  async function impStartQr() {
    const imgBox = $('#qrImg');
    const state = $('#qrState');
    imgBox.innerHTML = `<span class="spinner"></span>`;
    state.textContent = t('import.waiting');
    state.style.color = '';
    const r = await window.folio.platformQrStart(IMP.platform);
    if (!r.ok) {
      imgBox.innerHTML = '';
      state.textContent = t('import.failed', { msg: r.error || '' });
      state.style.color = '#d93025';
      $('#qrHint').textContent = t('import.cookieHint');
      $('#cookieBox').classList.remove('hide');
      return;
    }
    IMP.ticket = r.data.ticket;
    IMP.cookie = r.data.cookie || '';
    imgBox.innerHTML = `<img src="${esc(r.data.image)}" alt="QR">`;
    state.textContent = t('import.waiting');
    impStartPoll();
  }

  function impStartPoll() {
    impStopPoll();
    let ticks = 0;
    IMP.pollTimer = setInterval(async () => {
      ticks++;
      if (ticks > 150) { impStopPoll(); $('#qrState').textContent = t('import.expired'); return; }
      const r = await window.folio.platformQrPoll(IMP.platform, IMP.ticket);
      if (!r.ok) return;
      const st = r.data.status;
      const n = $('#qrState');
      if (st === 'waiting') { n.textContent = t('import.waiting'); return; }
      if (st === 'scanned') { n.textContent = t('import.scanned'); n.style.color = 'var(--accent)'; return; }
      if (st === 'expired') {
        impStopPoll();
        n.textContent = t('import.expired'); n.style.color = '#d93025';
        return;
      }
      if (st === 'confirmed') {
        impStopPoll();
        IMP.cookie = r.data.cookie || IMP.cookie;
        n.textContent = t('import.confirmed');
        n.style.color = 'var(--accent)';
        UI.toast(t('import.confirmed'));
        loadShelf();
      }
    }, 2000);
  }

  function impStopPoll() {
    if (IMP.pollTimer) { clearInterval(IMP.pollTimer); IMP.pollTimer = null; }
  }

  /* ================= 书架同步 ================= */
  async function loadShelf() {
    const box = $('#platShelfBox');
    const kwInput = $('#platKw');
    IMP.kw = kwInput ? kwInput.value.trim() : '';
    /*
     * v1.8.1：书旗 / 喜马拉雅不需要 Cookie 也能走公开搜索，
     * 因此「缺凭据」只在平台确实需要 Cookie 时才拦。搜索优先——
     * 用户填了关键词就说明他想按关键词找书，而不是同步私人书架。
     */
    const needCookie = IMP.caps ? IMP.caps.cookie !== false : true;
    const hasSearch = IMP.caps ? !!IMP.caps.search : false;
    if (!IMP.cookie && !(hasSearch && IMP.kw)) {
      if (needCookie) { UI.toast(t('import.cookieHint'), 'err'); return; }
    }
    box.innerHTML = `<div class="bak-empty"><span class="spinner"></span></div>`;
    const r = await window.folio.platformShelf(IMP.platform, IMP.cookie, IMP.kw);
    if (!r.ok) {
      const msg = r.error || '';
      box.innerHTML = `<div class="bak-empty">${esc(t('import.failed', { msg }))}</div>`;
      // 失败时把 Cookie / 关键词入口露出来，别让用户卡在死路上
      $('#cookieBox').classList.remove('hide');
      if (hasSearch && $('#platKwRow')) $('#platKwRow').classList.remove('hide');
      return;
    }
    IMP.shelf = r.data || [];
    IMP.picked = new Set(IMP.shelf.map((_, i) => i));
    if (!IMP.shelf.length) {
      box.innerHTML = `<div class="bak-empty">${esc(t('import.shelfEmpty'))}</div>`;
      return;
    }
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;padding:4px 2px 8px">
        <span class="chip accent">${esc(t('import.importedCount', { n: IMP.shelf.length }))}</span>
        <div class="tb-spacer"></div>
        <button class="btn primary sm" id="platImport">${esc(t('import.importSelected'))}</button>
      </div>` + IMP.shelf.map((b, i) => `
      <div class="ps-row" data-i="${i}">
        <div class="checkbox ${IMP.picked.has(i) ? 'on' : ''}" data-pk="1">${ICON.check}</div>
        <div class="ps-cv">${b.cover
          ? `<img src="${esc(b.cover)}" alt="${esc(b.title || '')}" loading="lazy" onerror="this.style.display='none';if(window.LIB&&LIB.fallbackCover)LIB.fallbackCover(this)">`
          : esc((b.title || '?').slice(0, 1))}</div>
        <div class="ps-m">
          <div class="ps-t">${esc(b.title)}</div>
          <div class="ps-a">${esc(b.author || '')}${b.tracks ? ' · ' + esc(t('import.tracks', { n: b.tracks })) : ''}</div>
        </div>
      </div>`).join('');

    $$('#platShelfBox .ps-row').forEach((n) => {
      n.addEventListener('click', () => {
        const i = Number(n.dataset.i);
        if (IMP.picked.has(i)) IMP.picked.delete(i); else IMP.picked.add(i);
        n.querySelector('.checkbox').classList.toggle('on', IMP.picked.has(i));
      });
    });
    $('#platImport').addEventListener('click', doImportShelf);
  }

  /** 稳定短哈希：同一平台的同一条目重复导入时用于去重 */
  function stableId(s) {
    let h = 5381;
    const str = String(s);
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  function doImportShelf() {
    const picked = IMP.shelf.filter((_, i) => IMP.picked.has(i));
    if (!picked.length) { UI.toast(t('import.shelfEmpty'), 'err'); return; }
    const isAudio = IMP.platform === 'ximalaya';
    let n = 0;
    for (const b of picked) {
      // 同一平台同一条目只入一次库
      const key = b.platformId || (b.title + '|' + (b.author || ''));
      const id = `plat-${IMP.platform}-${stableId(key)}`;
      if (S.findBook(id)) continue;
      S.upsertBook({
        id,
        type: isAudio ? 'audiobook' : 'book',
        format: IMP.platform === 'weread' ? 'WEREAD' : 'XIMALAYA',
        title: b.title,
        author: b.author || '',
        intro: b.intro || '',
        cover: '',
        coverUrl: b.cover || '',
        chapters: 0,
        words: 0,
        sizeLabel: t('dl.source') + ' · ' + (IMP.platform === 'weread' ? t('import.weread') : t('import.ximalaya')),
        addedAt: Date.now(),
        importedAt: Date.now(),
        origin: b.url || '',
        progress: b.progress || 0,
        lastChapter: 0,
        lastReadAt: b.progress ? Date.now() : 0,
        favorite: false,
        shelfId: null,
        tags: [IMP.platform],
        platform: IMP.platform,
        platformId: b.platformId || '',
        platformUrl: b.url || '',
        tracks: b.tracks || 0,
        // 平台书目只有元数据，正文需在平台内阅读；不伪造本地正文
        remote: true,
      });
      n++;
    }
    S.saveNow();
    App.refreshCounts();
    LIB.render();
    UI.toast(t('import.importedCount', { n }));
  }

  /* ================= Kindle SMTP ================= */
  const PRESETS = [
    { name: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, secure: true },
    { name: '163 邮箱', host: 'smtp.163.com', port: 465, secure: true },
    { name: '126 邮箱', host: 'smtp.126.com', port: 465, secure: true },
    { name: 'Gmail', host: 'smtp.gmail.com', port: 465, secure: true },
    { name: 'Outlook', host: 'smtp-mail.outlook.com', port: 587, secure: false },
    { name: 'iCloud', host: 'smtp.mail.me.com', port: 587, secure: false },
  ];

  IMP.renderKindle = function () {
    const c = kdCfg();
    $('#kdEnabled').classList.toggle('on', !!c.enabled);
    $('#kdHost').value = c.host || '';
    $('#kdPort').value = c.port || 465;
    $('#kdUser').value = c.user || '';
    $('#kdPass').value = c.pass || '';
    $('#kdTo').value = c.to || '';
    $('#kdFromName').value = c.fromName || 'Folio';
    $('#kdSecure').checked = c.secure !== false;

    const box = $('#kdPresets');
    if (box && !box.__bound) {
      box.innerHTML = PRESETS.map((p, i) =>
        `<button class="btn ghost sm" data-preset="${i}">${esc(p.name)}</button>`).join('');
      $$('#kdPresets [data-preset]').forEach((n) => n.addEventListener('click', () => {
        const p = PRESETS[Number(n.dataset.preset)];
        const c2 = kdCfg();
        c2.host = p.host; c2.port = p.port; c2.secure = p.secure;
        S.saveSettings();
        IMP.renderKindle();
        UI.toast(t('msg.saved'));
      }));
      box.__bound = true;
    }
  };

  function kdReadForm() {
    const c = kdCfg();
    c.host = $('#kdHost').value.trim();
    c.port = Number($('#kdPort').value) || 465;
    c.user = $('#kdUser').value.trim();
    c.pass = $('#kdPass').value;
    c.to = $('#kdTo').value.trim();
    c.fromName = $('#kdFromName').value.trim() || 'Folio';
    c.secure = $('#kdSecure').checked;
    S.saveSettings();
    return c;
  }

  function kdState(msg, kind) {
    const n = $('#kdState');
    if (!n) return;
    n.textContent = msg || '—';
    n.style.color = kind === 'err' ? '#d93025' : (kind === 'ok' ? 'var(--accent)' : '');
  }

  /* ================= 初始化 ================= */
  IMP.init = function () {
    if (!$('#platGrid')) return;
    IMP.renderPlatforms();
    IMP.renderKindle();

    // 二维码刷新 / Cookie 兜底
    $('#qrRefresh').addEventListener('click', impStartQr);
    $('#qrCookieMode').addEventListener('click', () => {
      $('#cookieBox').classList.toggle('hide');
    });
    $('#platCookieOk').addEventListener('click', () => {
      const v = $('#platCookie').value.trim();
      if (!v) { UI.toast(t('import.cookieHint'), 'err'); return; }
      IMP.cookie = v;
      impStopPoll();
      $('#qrState').textContent = t('import.confirmed');
      $('#qrState').style.color = 'var(--accent)';
      loadShelf();
    });
    /* v1.8.1：关键词输入——回车即搜索，省掉一次点击 */
    const kwEl = $('#platKw');
    if (kwEl) {
      kwEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); loadShelf(); }
      });
    }
    $('#platShelf').addEventListener('click', loadShelf);

    // Kindle 表单
    ['#kdHost', '#kdPort', '#kdUser', '#kdPass', '#kdTo', '#kdFromName'].forEach((sel) => {
      const n = $(sel);
      if (n) n.addEventListener('change', kdReadForm);
    });
    $('#kdSecure').addEventListener('change', kdReadForm);
    $('#kdEnabled').addEventListener('click', () => {
      const c = kdCfg();
      c.enabled = !c.enabled;
      $('#kdEnabled').classList.toggle('on', c.enabled);
      S.saveSettings();
    });

    $('#kdVerify').addEventListener('click', async () => {
      const c = kdReadForm();
      if (!c.host) { UI.toast(t('import.kindleServer'), 'err'); return; }
      const btn = $('#kdVerify');
      btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`;
      kdState(t('import.verify') + '…');
      const r = await window.folio.smtpVerify(c);
      btn.disabled = false; btn.textContent = t('import.verify');
      if (r.ok) {
        kdState(t('import.verifyOk') + ' · ' + (r.data.tls ? 'TLS' : 'PLAIN') +
          (r.data.auth ? ' · AUTH ' + r.data.auth : ''), 'ok');
        UI.toast(t('import.verifyOk'));
      } else {
        kdState(t('import.verifyFail', { msg: r.error || '' }), 'err');
        UI.toast(t('import.verifyFail', { msg: r.error || '' }), 'err');
      }
    });

    $('#kdSend').addEventListener('click', async () => {
      const c = kdReadForm();
      if (!c.host || !c.to) { UI.toast(t('import.kindleTo'), 'err'); return; }
      const book = S.state.detailId ? S.findBook(S.state.detailId) : S.books()[0];
      if (!book) { UI.toast(t('import.noBook'), 'err'); return; }
      const btn = $('#kdSend');
      btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`;
      UI.job(t('import.send') + '…', 40);
      const r = await window.folio.smtpSend(Object.assign({}, c, {
        from: c.user, to: c.to,
        subject: 'Folio · ' + book.title,
        text: t('import.sendHint'),
        bookId: book.id,
        bookTitle: book.title,
      }));
      UI.jobEnd();
      btn.disabled = false; btn.textContent = t('import.send');
      if (r.ok) {
        kdState(t('import.sendOk', { to: c.to }), 'ok');
        UI.toast(t('import.sendOk', { to: c.to }));
      } else {
        kdState(t('import.sendFail', { msg: r.error || '' }), 'err');
        UI.toast(t('import.sendFail', { msg: r.error || '' }), 'err');
      }
    });
  };

  window.IMP = IMP;
})();
