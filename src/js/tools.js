/* ============================================================
   v1.9.0 — 功能管理（原「书源」）
   - 导出书源：把已导入书源导出为 JSON 备份
   - 书签：查看 / 导出 / 清空全部书签
   - 格式转换：MOBI / AZW3 / EPUB / TXT 互转

   本模块只负责这三个新增分区。书源本身的导入与管理仍在 sources.js，
   两者共用 #view-sources 里的 pane 容器（见 srcHubPaneBox）。
   ============================================================ */
(function () {
  'use strict';

  const { $, esc, t } = U;
  const TOOLS = {};

  /* ---------------- 分区切换 ---------------- */

  /**
   * v1.10.0（#2）：一级页的卡片不再就地展开，而是跳转到二级页。
   * 各面板的标题 / 描述统一由二级页头（#srcSubTitle / #srcSubDesc）渲染，
   * 面板内部不再重复写一遍，避免「顶栏标题 + 页头标题 + 卡片标题」三重重复。
   */
  const PANELS = ['zlib', 'platform', 'new', 'export', 'bookmark', 'convert', 'cleanup', 'maker', 'jianguo', 'webdav'];
  const CARD_OF = {
    zlib: 'hubZlib', platform: 'hubPlatform', new: 'hubNew',
    export: 'hubExportSources', bookmark: 'hubBookmarks', convert: 'hubConvert',
    cleanup: 'hubCleanup', maker: 'hubMaker', jianguo: 'hubJianguo', webdav: 'hubWebdav',
  };
  const PANEL_SEL = {
    zlib: '#srcPanelZlib', platform: '#srcPanelImport', new: '#srcPanelNew',
    export: '#srcPanelExport', bookmark: '#srcPanelBookmark', convert: '#srcPanelConvert',
    cleanup: '#srcPanelCleanup', maker: '#srcPanelMaker', jianguo: '#srcPanelJianguo',
    webdav: '#srcPanelWebdav',
  };
  /** 每个模块在二级页上要显示的标题与描述（用 i18n key） */
  const META = {
    zlib: { title: 'zlib.title', desc: 'zlib.desc' },
    platform: { title: 'import.title', desc: 'import.desc' },
    new: { title: 'src.hub.new', desc: 'src.hub.newDesc' },
    export: { title: 'src.export.sources', desc: 'src.export.sourcesDesc' },
    bookmark: { title: 'src.bookmark.title', desc: 'src.bookmark.desc' },
    convert: { title: 'src.convert.title', desc: 'src.convert.desc' },
    cleanup: { title: 'src.cleanup.title', desc: 'src.cleanup.desc', meta: 'src.cleanup.meta' },
    maker: { title: 'src.maker.title', desc: 'src.maker.desc', meta: 'src.maker.meta' },
    jianguo: { title: 'src.jg.title', desc: 'src.jg.desc' },
    webdav: { title: 'set.webdav', desc: 'set.webdavDesc' },
  };

  function panelEl(name) {
    return $(PANEL_SEL[name]);
  }

  /** 二级页当前展示的模块名（null 表示不在二级页） */
  TOOLS.sub = null;

  /**
   * 打开指定模块的二级页；传 null 返回一级页。
   * 只让目标面板 display:block，其余保持隐藏——二级页里永远只展示一块内容。
   */
  function showPanel(only) {
    const sub = only && PANELS.includes(only) ? only : null;
    TOOLS.sub = sub;

    PANELS.forEach((name) => {
      const p = panelEl(name);
      if (p) p.classList.toggle('on', name === sub);
      const card = CARD_OF[name] && $('#' + CARD_OF[name]);
      if (card) card.classList.toggle('expanded', name === sub);
    });

    const hub = $('#srcHub');
    const subPane = $('#srcPaneSub');
    const listPane = $('#srcPaneList');
    if (hub) hub.classList.toggle('hide', !!sub);
    if (subPane) subPane.classList.toggle('on', !!sub);
    if (sub && listPane) listPane.classList.remove('on');

    /*
     * v1.10.0（#3）：模块名只在顶栏出现一次。
     * 二级页头的 h2 保留给读屏软件（.sr-only），视觉上只显示一句说明，
     * 否则「顶栏 + 页头」两行都是「导入新书源」，正是用户指出的重复。
     */
    const titleEl = $('#srcSubTitle');
    const descEl = $('#srcSubDesc');
    const meta = sub ? META[sub] : null;
    if (titleEl) titleEl.textContent = meta ? t(meta.title) : '';
    if (descEl) descEl.textContent = meta ? t(meta.desc) : '';
    const vt = $('#viewTitle');
    if (vt) vt.textContent = meta ? t(meta.title) : t('src.title');
    /*
     * v1.15.0（#3/#4）：页头副标题也得跟着换。
     * 原来只有 SRC.showPane 会写 #viewMeta，所以从书源列表点进「替换和净化规则」
     * 会残留「共 0 个书源 · 0 个启用中」——明明是净化规则页，副标题却在报书源数。
     * 反过来也必须清空：从「一键制作书源」退回一级页，副标题会一直挂着
     * 「探测结果可直接导出或导入」。所以没声明 meta 就写空串，让视图干净。
     */
    const vm = $('#viewMeta');
    if (vm && sub) vm.textContent = meta && meta.meta ? t(meta.meta) : '';

    if (sub === 'export') renderExport();
    if (sub === 'bookmark') renderBookmarks();
    if (sub === 'convert') renderConvert();
    if (sub === 'cleanup') renderCleanup();
    if (sub === 'maker') renderMaker();
    if (sub === 'jianguo') renderJianguo();
    /* v1.17.2（#4）：WebDAV 面板从设置页搬过来，进入时回填已保存的配置 */
    if (sub === 'webdav' && window.SETTINGS && SETTINGS.refreshWebdav) SETTINGS.refreshWebdav();
    /* v1.9.0（#6）：导入面板进入时清空上次的残留子面板 */
    if (sub === 'new') {
      ['#srcPanelPreview', '#srcPanelUrl', '#srcPanelPaste'].forEach((s) => {
        const n = $(s);
        if (n) n.classList.remove('on');
      });
    }
    /* 进入二级页时滚回顶部，否则会带着一级页的滚动位置 */
    const host = $('#view-sources');
    if (host && sub) host.scrollTop = 0;
  }
  TOOLS.showPanel = showPanel;
  TOOLS.openSub = (name) => showPanel(name);

  /* ---------------- 导出书源 ---------------- */

  function renderExport() {
    const list = $('#expSrcList');
    const cnt = $('#expSrcCount');
    const all = $('#expSrcAll');
    if (!list) return;
    const sources = (S.state.index.sources || []);
    if (cnt) cnt.textContent = t('src.export.count', { n: sources.length });
    if (all) all.checked = true;
    if (!sources.length) {
      list.innerHTML = `<div class="empty" style="padding:26px 10px">
        <h3>${esc(t('src.export.empty'))}</h3>
        <p>${esc(t('src.export.emptyDesc'))}</p></div>`;
      return;
    }
    list.innerHTML = sources.map((s, i) => `
      <div class="exp-item" data-sid="${esc(s.id || ('i' + i))}">
        <div class="ei-main">
          <div class="ei-t">${esc(s.name || t('src.unnamed'))}</div>
          <div class="ei-d">${esc(s.url || s.searchUrl || '')}</div>
        </div>
        <div class="ei-side">
          <span class="chip">${esc(s.group || s.kind || 'JSON')}</span>
        </div>
      </div>`).join('');
  }

  async function doExportSources() {
    const sources = S.state.index.sources || [];
    if (!sources.length) { UI.toast(t('src.export.empty'), 'err'); return; }
    // 导出成 Legado 兼容的数组结构：用户可直接再导入回来
    const payload = JSON.stringify(sources, null, 2);
    const target = await window.folio.saveFile({
      title: t('src.export.sources'),
      defaultPath: '书源备份-' + new Date().toISOString().slice(0, 10) + '.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!target) return;
    const w = await window.folio.exportText(target, payload);
    if (w.ok) UI.toast(t('src.export.done', { n: sources.length, path: target.split(/[\\/]/).pop() }));
    else UI.toast(t('msg.err', { msg: w.error }), 'err');
  }

  /* ---------------- 书签 ---------------- */

  /**
   * 书签来自每本书的 bookmarks 数组（阅读器里添加时写入）。
   * 这里聚合成一个可总览、可导出的全局列表。
   */
  function allBookmarks() {
    const out = [];
    for (const b of S.books()) {
      const arr = Array.isArray(b.bookmarks) ? b.bookmarks : [];
      arr.forEach((m, i) => {
        out.push({
          bookId: b.id, bookTitle: b.title || '', index: i,
          chapter: m.chapter != null ? m.chapter : 0,
          chapterTitle: m.chapterTitle || '',
          text: m.text || m.note || '',
          at: m.at || m.createdAt || 0,
        });
      });
    }
    out.sort((a, b) => (b.at || 0) - (a.at || 0));
    return out;
  }
  TOOLS.allBookmarks = allBookmarks;

  function renderBookmarks() {
    const list = $('#bmList');
    if (!list) return;
    const items = allBookmarks();
    const chip = $('#hubBookmarkCount');
    if (chip) chip.textContent = items.length;
    if (!items.length) {
      list.innerHTML = `<div class="empty" style="padding:26px 10px">
        <h3>${esc(t('src.bookmark.empty'))}</h3>
        <p>${esc(t('src.bookmark.emptyDesc'))}</p></div>`;
      return;
    }
    list.innerHTML = items.map((m, i) => `
      <div class="bm-item" data-bid="${esc(m.bookId)}" data-idx="${m.index}">
        <span class="bm-n">${i + 1}</span>
        <div class="bm-main">
          <div class="bm-t">${esc(m.bookTitle)}${m.chapterTitle ? ' · ' + esc(m.chapterTitle) : ''}</div>
          ${m.text ? `<div class="bm-q">${esc(m.text)}</div>` : ''}
          <div class="bm-m">${m.at ? esc(U.fmtDate(m.at).slice(0, 16)) : ''}</div>
        </div>
      </div>`).join('');
  }

  async function exportBookmarks() {
    const items = allBookmarks();
    if (!items.length) { UI.toast(t('src.bookmark.empty'), 'err'); return; }
    const lines = items.map((m, i) => {
      const head = `${i + 1}. ${m.bookTitle}${m.chapterTitle ? ' · ' + m.chapterTitle : ''}`;
      return [head, m.text ? '   ' + m.text : '', ''].join('\n');
    });
    const target = await window.folio.saveFile({
      title: t('src.bookmark.export'),
      defaultPath: '书签-' + new Date().toISOString().slice(0, 10) + '.txt',
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (!target) return;
    const w = await window.folio.exportText(target, lines.join('\n'));
    if (w.ok) UI.toast(t('src.bookmark.exported', { n: items.length }));
    else UI.toast(t('msg.err', { msg: w.error }), 'err');
  }

  async function clearBookmarks() {
    const items = allBookmarks();
    if (!items.length) { UI.toast(t('src.bookmark.empty'), 'err'); return; }
    const yes = await UI.confirm(t('src.bookmark.clearConfirm', { n: items.length }), {
      title: t('src.bookmark.clear'),
      ok: t('src.bookmark.clear'),
    });
    if (!yes) return;
    for (const b of S.books()) {
      if (Array.isArray(b.bookmarks) && b.bookmarks.length) b.bookmarks = [];
    }
    S.save && S.save();
    renderBookmarks();
    UI.toast(t('src.bookmark.cleared'));
  }

  /* ---------------- 格式转换 ---------------- */

  const cvState = { files: [], busy: false, results: [] };

  const TARGETS = {
    epub: { label: 'EPUB', ext: 'epub' },
    txt: { label: 'TXT', ext: 'txt' },
  };

  function renderConvert() {
    const list = $('#cvList');
    const go = $('#cvGo');
    if (go) go.disabled = cvState.busy || !cvState.files.length;
    if (!list) return;
    if (!cvState.results.length) { list.innerHTML = ''; return; }
    list.innerHTML = cvState.results.map((r) => `
      <div class="exp-item cv-item">
        <div class="ei-main">
          <div class="ei-t">${esc(r.name)}
            <span class="cv-tag ${r.ok ? 'ok' : 'err'}">${r.ok ? esc(TARGETS[r.to].label) : esc(t('src.convert.fail'))}</span>
          </div>
          <div class="ei-d">${esc(r.msg || '')}</div>
        </div>
        <div class="ei-side">
          <span class="chip">${esc(r.from.toUpperCase())} → ${esc((r.to || '').toUpperCase())}</span>
        </div>
      </div>`).join('');
  }

  async function pickConvertFiles() {
    const files = await window.folio.pickFiles({
      title: t('src.convert.pickBtn'),
      filters: [{ name: t('src.convert.filter'), extensions: ['mobi', 'azw3', 'azw', 'epub', 'txt'] }],
    });
    if (!files || !files.length) return;
    cvState.files = files.slice();
    cvState.results = [];
    renderConvert();
    UI.toast(t('src.convert.picked', { n: files.length }));
  }

  async function runConvert() {
    if (cvState.busy || !cvState.files.length) return;
    const to = ($('#cvTarget') && $('#cvTarget').value) || 'epub';
    cvState.busy = true;
    renderConvert();
    cvState.results = [];
    for (const f of cvState.files) {
      const from = (f.split('.').pop() || '').toLowerCase();
      const name = f.split(/[\\/]/).pop();
      try {
        const r = await window.folio.convertBook(f, to);
        if (r.ok) {
          cvState.results.push({
            name, from, to, ok: true,
            msg: t('src.convert.saved', { path: String(r.data.path || '').split(/[\\/]/).pop() }),
          });
        } else {
          cvState.results.push({ name, from, to, ok: false, msg: r.error || '' });
        }
      } catch (e) {
        cvState.results.push({ name, from, to, ok: false, msg: String(e && e.message || e) });
      }
      renderConvert();
    }
    cvState.busy = false;
    cvState.files = [];
    renderConvert();
    const ok = cvState.results.filter((r) => r.ok).length;
    UI.toast(t('src.convert.summary', { ok, n: cvState.results.length }));
  }

  /* ---------------- v1.15.0（#3）替换与净化规则 ---------------- */

  /*
   * 规则存在 settings.cleanupRules（见 state.js 的 DEFAULT_SETTINGS），
   * 由主进程在「读章节」时即时套用 —— 所以这里改完立刻 S.saveSettings()，
   * 下一次翻页就是新结果，不需要重启，也不需要整库重算。
   */
  function cleanupRules() {
    if (!Array.isArray(S.state.settings.cleanupRules)) S.state.settings.cleanupRules = [];
    return S.state.settings.cleanupRules;
  }

  function renderCleanup() {
    const list = $('#clList');
    const cnt = $('#clCount');
    const hubCnt = $('#hubCleanupCount');
    const master = $('#clMaster');
    const rules = cleanupRules();
    if (cnt) cnt.textContent = t('src.cleanup.count', { n: rules.length });
    if (hubCnt) hubCnt.textContent = rules.length;
    if (master) master.classList.toggle('on', S.state.settings.cleanupEnabled !== false);
    fillCleanupBooks();
    if (!list) return;
    if (!rules.length) {
      list.innerHTML = `<div class="empty empty-slim">
        <h3>${esc(t('src.cleanup.empty'))}</h3>
        <p>${esc(t('src.cleanup.emptyDesc'))}</p></div>`;
      return;
    }
    list.innerHTML = rules.map((r, i) => `
      <div class="cl-item${r.enabled === false ? ' off' : ''}" data-i="${i}">
        <div class="switch${r.enabled === false ? '' : ' on'}" data-clact="toggle"></div>
        <div class="cl-main">
          <div class="cl-t">${esc(r.name || r.pattern)}</div>
          <div class="cl-p">
            <code>${esc(String(r.pattern).slice(0, 90))}</code>
            ${r.replacement ? `<span class="cl-arrow">→</span><code>${esc(String(r.replacement).slice(0, 40))}</code>` : `<span class="cl-del">${esc(t('src.cleanup.remove'))}</span>`}
          </div>
          <div class="cl-m">
            <span class="chip">${esc(t(r.regex ? 'src.cleanup.regex' : 'src.cleanup.literal'))}</span>
            <span class="chip">${esc(t(r.scope === 'text' ? 'src.cleanup.scopeText' : 'src.cleanup.scopeLine'))}</span>
          </div>
        </div>
        <div class="cl-side">
          <button class="icon-btn" data-clact="edit" title="${esc(t('src.cleanup.editOne'))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>
          </button>
          <button class="icon-btn" data-clact="del" title="${esc(t('src.cleanup.delOne'))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M9.5 7V4.8h5V7M7 7l.8 12.2h8.4L17 7"/></svg>
          </button>
        </div>
      </div>`).join('');
  }

  /** 试运行的下拉：只列有本地正文的书（没正文跑不了规则） */
  function fillCleanupBooks() {
    const sel = $('#clTestBook');
    if (!sel) return;
    const cur = sel.value;
    const books = S.books().filter((b) => b.format !== 'NET' || b.filePath);
    if (!books.length) {
      sel.innerHTML = `<option value="">${esc(t('src.cleanup.noBook'))}</option>`;
      return;
    }
    sel.innerHTML = books.map((b) =>
      `<option value="${esc(b.id)}">${esc(b.title || t('nav.untitled'))}</option>`).join('');
    if (cur && books.some((b) => b.id === cur)) sel.value = cur;
  }

  /** 幂等追加；返回 {added, dup} */
  function addCleanupRules(incoming) {
    const rules = cleanupRules();
    const seen = new Set(rules.map((r) => r.id));
    let added = 0, dup = 0;
    for (const r of incoming || []) {
      if (!r || !r.pattern) continue;
      if (seen.has(r.id)) { dup += 1; continue; }
      seen.add(r.id);
      rules.push(r);
      added += 1;
    }
    if (added) S.saveSettings();
    renderCleanup();
    return { added, dup };
  }

  async function importCleanupFile() {
    const files = await window.folio.pickFiles({
      title: t('src.cleanup.fromFile'),
      filters: [{ name: 'Rules', extensions: ['json', 'txt', 'conf', 'csv'] }],
    });
    if (!files || !files.length) return;
    const r = await window.folio.cleanupParseFile(files[0]);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    const d = r.data || {};
    const n = addCleanupRules(d.rules);
    if (d.errors && d.errors.length) UI.toast(d.errors[0], 'err');
    UI.toast(t('src.cleanup.imported', { n: n.added, dup: n.dup }));
  }

  async function importCleanupUrl() {
    const row = $('#clUrlRow');
    const inp = $('#clUrlInput');
    if (!row || !inp) return;
    if (row.classList.contains('hide')) {
      row.classList.remove('hide');
      inp.focus();
      return;
    }
    const url = String(inp.value || '').trim();
    if (!url) { UI.toast(t('src.cleanup.needUrl'), 'err'); return; }
    UI.toast(t('src.cleanup.fetching'));
    const r = await window.folio.cleanupParseUrl(url);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    const d = r.data || {};
    const n = addCleanupRules(d.rules);
    if (!n.added && !n.dup) { UI.toast(t('src.cleanup.noneFound'), 'err'); return; }
    row.classList.add('hide');
    inp.value = '';
    UI.toast(t('src.cleanup.imported', { n: n.added, dup: n.dup }));
  }

  async function importCleanupPaste() {
    const box = $('#clPasteRow');
    const area = $('#clPasteArea');
    if (!box || !area) return;
    if (box.classList.contains('hide')) { box.classList.remove('hide'); area.focus(); return; }
    const txt = String(area.value || '').trim();
    if (!txt) { UI.toast(t('src.cleanup.needContent'), 'err'); return; }
    const r = await window.folio.cleanupParseText(txt);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    const d = r.data || {};
    const n = addCleanupRules(d.rules);
    if (!n.added && !n.dup) { UI.toast(t('src.cleanup.noneFound'), 'err'); return; }
    box.classList.add('hide');
    area.value = '';
    UI.toast(t('src.cleanup.imported', { n: n.added, dup: n.dup }));
  }

  /** 新增 / 编辑一条规则：用两行 prompt 收 pattern 与 replacement */
  async function editCleanupRule(i) {
    const rules = cleanupRules();
    const cur = i >= 0 ? rules[i] : null;
    const pattern = await UI.prompt(
      t(cur ? 'src.cleanup.edit' : 'src.cleanup.add'),
      cur ? cur.pattern : '',
      t('src.cleanup.patternHint'));
    if (pattern == null) return;
    if (!String(pattern).trim()) { UI.toast(t('src.cleanup.needPattern'), 'err'); return; }
    const replacement = await UI.prompt(
      t('src.cleanup.replacement'),
      cur ? cur.replacement : '',
      t('src.cleanup.replacementHint'));
    if (replacement == null) return;
    /* 以 / 开头并以 /flags 结尾的当作正则，与 lib/cleanup.js 的推断保持一致 */
    const looksRe = /^\/.+\/[gimsuy]*$/.test(String(pattern).trim());
    let pat = String(pattern).trim(), rep = String(replacement), flags = 'g';
    if (looksRe) {
      const m = /^\/(.+)\/([gimsuy]*)$/.exec(pat);
      if (m) { pat = m[1]; rep = rep.replace(/^\//, '').replace(/\/[gimsuy]*$/, '') || rep; flags = m[2] || 'g'; }
    }
    const row = {
      id: cur ? cur.id : '',
      name: String(pat).slice(0, 24),
      pattern: pat,
      replacement: rep,
      regex: looksRe,
      scope: looksRe && /\\n|\\r/.test(pat) ? 'text' : 'line',
      enabled: cur ? cur.enabled !== false : true,
    };
    /* 走主进程统一规范化（含 id 生成与正则可编译性校验），避免两处逻辑漂移 */
    const parsed = await window.folio.cleanupParseText(JSON.stringify([row]));
    const one = parsed.ok && parsed.data.rules[0];
    if (!one) { UI.toast(t('msg.err', { msg: (parsed.data && parsed.data.errors[0]) || 'invalid' }), 'err'); return; }
    if (i >= 0) rules[i] = Object.assign({}, one, { id: cur.id || one.id });
    else rules.push(one);
    S.saveSettings();
    renderCleanup();
  }

  async function testCleanup() {
    const out = $('#clTestOut');
    const sel = $('#clTestBook');
    if (!out || !sel) return;
    const bookId = sel.value;
    if (!bookId) { UI.toast(t('src.cleanup.noBook'), 'err'); return; }
    out.classList.remove('hide');
    out.innerHTML = `<div class="cl-testing"><span class="spinner"></span>${esc(t('src.cleanup.testing'))}</div>`;
    /*
     * 一次调用拿全部统计（cleanupTestAll），再取一次原文用于对照展示。
     * 之前写成「先取原文、再取净化后」，两次都传了空 pattern 占位，
     * 结果右边那栏显示的其实是「应用了一条空规则」的原文 —— 看起来像规则没生效。
     */
    const [r, raw, cleaned] = await Promise.all([
      window.folio.cleanupTestAll(bookId, cleanupRules(), 0),
      /* 传一条永不命中的规则，只为拿到未净化的原文（beforeText） */
      window.folio.cleanupTest(
        bookId, { pattern: '\u0000\u0000never', replacement: '', regex: false, enabled: true, scope: 'line' }, 0),
      /* 净化后就是正常的读章节口子，走的是主进程里同一套规则 */
      window.folio.bookChapter(bookId, 0),
    ]);
    if (!r.ok) {
      out.innerHTML = `<div class="cl-testing err">${esc(r.error || '')}</div>`;
      return;
    }
    const d = r.data;
    const hits = d.hits || [];
    const hit = hits.filter((h) => h.hits > 0).length;
    const saved = d.beforeLen - d.afterLen;
    const before = (raw.ok && raw.data && raw.data.beforeText) || '';
    const after = (cleaned.ok && cleaned.data && cleaned.data.text) || '';

    out.innerHTML = `
      <div class="cl-test-head">
        <b>${esc(d.title || '')}</b>
        <span class="chip">${esc(t('src.cleanup.charBefore', { n: d.beforeLen }))}</span>
        <span class="chip accent">${esc(t('src.cleanup.charAfter', { n: d.afterLen }))}</span>
        <span class="chip">${esc(t('src.cleanup.hitRules', { n: hit }))}</span>
        ${saved > 0 ? `<span class="chip ok">−${saved}</span>` : ''}
      </div>
      <div class="cl-test-cols">
        <div><div class="cl-cc">${esc(t('src.cleanup.before'))}</div><pre id="clBefore"></pre></div>
        <div><div class="cl-cc">${esc(t('src.cleanup.after'))}</div><pre id="clAfter"></pre></div>
      </div>`;
    /* 用 textContent 写入，避免正文里的标签被当 HTML 解析 */
    const pb = out.querySelector('#clBefore');
    const pa = out.querySelector('#clAfter');
    if (pb) pb.textContent = before.slice(0, 800);
    if (pa) pa.textContent = after.slice(0, 800);
  }

  /* ---------------- v1.15.0（#4）一键制作书源 ---------------- */

  const mkState = { busy: false, result: null, unsub: null, steps: [] };

  function renderMaker() {
    /* 进去时把上次的结果留着（同一会话内换了页面回来还能接着导出） */
    if (mkState.result) paintMakerResult(mkState.result);
    paintMakerSteps(mkState.steps);
    /* v1.19.5（#3）：「书源制作」子面板的初始化（bksmaker.js 在 tools.js 之后加载） */
    if (window.BKS && BKS.open) BKS.open();
  }

  function paintMakerSteps(steps) {
    const box = $('#mkSteps');
    if (!box) return;
    if (!steps || !steps.length) { box.innerHTML = ''; return; }
    box.innerHTML = steps.map((s) => `
      <div class="mk-step ${s.ok ? 'ok' : 'err'}">
        <span class="mk-dot"></span>
        <span class="mk-n">${esc(s.name)}</span>
        <span class="mk-d">${esc(s.detail || '')}</span>
      </div>`).join('');
  }

  function paintMakerResult(res) {
    const box = $('#mkResult');
    if (!box || !res) return;
    box.classList.remove('hide');
    const nm = $('#mkResName');
    const sc = $('#mkResScore');
    const note = $('#mkResNote');
    const json = $('#mkJson');
    const src = (res.source) || {};
    if (nm) nm.textContent = src.bookSourceName || '—';
    if (sc) sc.textContent = (res.complete ? t('src.maker.complete') : t('src.maker.partial')) + ' · ' + (res.score || 0);
    if (note) note.textContent = res.note || '';
    if (json) json.textContent = JSON.stringify(res.legacy || res.source || {}, null, 2);
    ['#mkExport', '#mkImport'].forEach((s) => {
      const b = $(s);
      if (b) b.disabled = false;
    });
  }

  async function runMaker() {
    if (mkState.busy) return;
    const urlEl = $('#mkUrl');
    const kwEl = $('#mkKw');
    const url = String((urlEl && urlEl.value) || '').trim();
    if (!url) { UI.toast(t('src.maker.needUrl'), 'err'); return; }
    const go = $('#mkGo');
    mkState.busy = true;
    mkState.steps = [];
    mkState.result = null;
    const resBox = $('#mkResult');
    if (resBox) resBox.classList.add('hide');
    if (go) { go.disabled = true; go.textContent = t('src.maker.probing'); }
    paintMakerSteps([{ name: t('src.maker.start'), ok: true, detail: url }]);

    /* 分步进度由主进程推事件；不依赖它也能跑完（最终结果一次返回） */
    if (mkState.unsub) { try { mkState.unsub(); } catch (_) {} }
    mkState.unsub = window.folio.onMakerStep((s) => {
      mkState.steps.push(s);
      paintMakerSteps(mkState.steps);
    });

    try {
      const r = await window.folio.makerProbe(url, { keyword: String((kwEl && kwEl.value) || '').trim() });
      /*
       * v1.17.3：主进程的 IPC 包装固定返回 {ok:true,data}，探测失败时
       * data.ok 才是 false（例如站点打不开、没找到搜索入口）。老实现只看
       * r.ok，于是失败会被当成成功：结果卡显示成「— / 不完整 / 0」，
       * 真正的错误提示反而丢了。这里按 data.ok 判，失败时把主进程已经
       * 产出的失败步骤画出来，并弹一条可读的错误。
       */
      const data = r && r.ok ? r.data : null;
      if (!r.ok || !data || data.ok === false) {
        const msg = (data && data.error) || r.error || '';
        UI.toast(t('msg.err', { msg }), 'err');
        if (data && Array.isArray(data.steps) && data.steps.length) {
          mkState.steps = data.steps;
        } else {
          mkState.steps.push({ name: t('src.maker.failed'), ok: false, detail: msg });
        }
        paintMakerSteps(mkState.steps);
        return;
      }
      mkState.result = data;
      mkState.steps = (data && data.steps) || mkState.steps;
      paintMakerSteps(mkState.steps);
      paintMakerResult(data);
      UI.toast(t('src.maker.done', { name: (data.source && data.source.bookSourceName) || '' }));
    } catch (e) {
      UI.toast(t('msg.err', { msg: String(e && e.message || e) }), 'err');
    } finally {
      mkState.busy = false;
      if (go) { go.disabled = false; go.textContent = t('src.maker.go'); }
    }
  }

  async function importMade() {
    if (!mkState.result) return;
    const r = await window.folio.makerImport(mkState.result);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    /*
     * 主进程已直接写进 index.json。渲染层的 S.state.index.sources 还是旧的，
     * 必须把新数组灌回去并重绘，否则「已导入书源」里看不到刚生成的源，
     * 用户会以为导入失败而重复点。
     */
    if (r.data && Array.isArray(r.data.sources)) {
      S.state.index.sources = r.data.sources;
      try { S.saveSettings(); } catch (_) {}
    }
    const a = (r.data && r.data.added && r.data.added[0]) || {};
    App.refreshCounts();
    UI.toast(t(a.updated ? 'src.maker.importedUpd' : 'src.maker.imported', { name: a.name || '' }));
  }

  async function exportMade() {
    if (!mkState.result) return;
    const r = await window.folio.makerExport(mkState.result);
    if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
    const target = await window.folio.saveFile({
      title: t('src.maker.export'),
      defaultPath: (r.data.name || 'book-source') + '.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!target) return;
    const w = await window.folio.exportText(target, r.data.json);
    if (w.ok) UI.toast(t('src.export.done', { n: 1, path: target.split(/[\\/]/).pop() }));
    else UI.toast(t('msg.err', { msg: w.error }), 'err');
  }

  /* ================= v1.17.0（#4b）坚果云云同步 =================
   *
   * 参考 MoRead 的「坚果云云同步」，但按用户要求做成功能管理下的独立二级菜单。
   *
   * 地址不让用户填：坚果云只支持 dav.jianguoyun.com/dav 一个端点，
   * 让用户自己拼只会填错；真正需要填的是账号 + **应用密码**（不是登录密码）。
   */
  function jgCfg() {
    const st = S.state.settings;
    if (!st.jianguo || typeof st.jianguo !== 'object') {
      st.jianguo = { user: '', pass: '', dir: '/Volumen', auto: false, lastSyncAt: 0 };
    }
    return st.jianguo;
  }

  function jgState(msg, kind) {
    const n = $('#jgState');
    if (!n) return;
    n.textContent = msg || '—';
    n.style.color = kind === 'err' ? 'var(--danger, #d93025)'
      : (kind === 'ok' ? 'var(--accent)' : '');
  }

  /** 表单 → 设置（不落盘，落盘由 save 按钮统一做） */
  function jgReadForm() {
    const c = jgCfg();
    const u = $('#jgUser'); const p = $('#jgPass'); const d = $('#jgDir');
    if (u) c.user = u.value.trim();
    if (p) c.pass = p.value;
    if (d) c.dir = d.value.trim() || '/Volumen';
    return c;
  }

  /** 一级卡片右上角的 chip：v1.17.2（#4）改为反映 WebDAV 配置状态 */
  function syncJgChip() {
    const chip = $('#hubWdState');
    if (!chip) return;
    const c = (S.state.settings.webdav) || {};
    if (!c.url || !c.user) { chip.textContent = t('set.webdavNotConfigured'); return; }
    chip.textContent = c.auto ? t('set.webdavAuto') : t('set.webdavConfigured');
  }
  TOOLS.syncWdChip = syncJgChip;

  function renderJianguo() {
    const c = jgCfg();
    const u = $('#jgUser'); const p = $('#jgPass'); const d = $('#jgDir'); const a = $('#jgAuto');
    if (u) u.value = c.user || '';
    if (p) p.value = c.pass || '';
    if (d) d.value = c.dir || '/Volumen';
    if (a) a.classList.toggle('on', !!c.auto);
    if (c.lastSyncAt) {
      jgState(t('src.jg.lastSync', { time: new Date(c.lastSyncAt).toLocaleString() }), 'ok');
    } else if (!c.user || !c.pass) {
      jgState(t('src.jg.chipOff'));
    } else {
      jgState(t('src.jg.configured'), 'ok');
    }
    syncJgChip();
    /* 没配置完就不去打扰服务器 */
    const box = $('#jgRemote');
    if (box && (!c.user || !c.pass)) {
      box.innerHTML = `<div class="bak-empty">${esc(t('src.jg.needConfig'))}</div>`;
    }
  }
  TOOLS.renderJianguo = renderJianguo;
  TOOLS.syncJgChip = syncJgChip;
  /* 供诊断脚本直接驱动合并流程，不参与业务逻辑 */
  TOOLS._jgMergeSources = null;

  function jgEnsure() {
    const c = jgReadForm();
    S.saveSettings();
    if (!c.user || !c.pass) {
      UI.toast(t('src.jg.needConfig'), 'err');
      return null;
    }
    return c;
  }

  /** 拉云端文件列表 */
  async function jgRefreshRemote() {
    const c = jgReadForm();
    if (!c.user || !c.pass) {
      jgState(t('src.jg.needConfig'), 'err');
      return;
    }
    const box = $('#jgRemote');
    if (box) box.innerHTML = `<div class="bak-empty"><span class="spinner"></span></div>`;
    const r = await window.folio.jianguoList(c);
    if (!r || !r.ok) {
      const msg = (r && r.error) || '';
      if (box) box.innerHTML = `<div class="bak-empty">${esc(msg || '—')}</div>`;
      jgState(t('src.jg.fail', { msg }), 'err');
      return;
    }
    const list = r.data || [];
    const cnt = $('#jgRemoteCount');
    if (cnt) cnt.textContent = list.length;
    jgState(t('src.jg.ok'), 'ok');
    if (!list.length) {
      if (box) box.innerHTML = `<div class="bak-empty">${esc(t('src.jg.remoteEmpty'))}</div>`;
      return;
    }
    if (!box) return;
    box.innerHTML = list.map((f) => {
      const isSrc = f.kind === 'sources';
      return `<div class="bak-row" data-name="${esc(f.name)}" data-kind="${esc(f.kind)}">
        <div class="bi">${isSrc ? ICON.globe : ICON.folder}</div>
        <div class="bm">
          <div class="bn">${esc(f.name)}</div>
          <div class="bs">${esc(U.fmtBytes(f.bytes))} · ${esc(f.modified || '')}</div>
        </div>
        <span class="chip">${esc(t(isSrc ? 'src.jg.kindSources' : 'src.jg.kindBackup'))}</span>
        <button class="btn ghost sm" data-jgpull="1">${esc(t('src.jg.pull'))}</button>
        <button class="icon-btn" data-jgrm="1" title="${esc(t('src.delete'))}">${ICON.trash}</button>
      </div>`;
    }).join('');

    $$('#jgRemote [data-jgpull]').forEach((n) => n.addEventListener('click', async (e) => {
      const row = e.target.closest('.bak-row');
      const name = row.dataset.name;
      const kind = row.dataset.kind;
      if (kind === 'backup') {
        const ok = await UI.confirm(t('src.jg.pullBackupConfirm', { name }));
        if (!ok) return;
        UI.toast(t('src.jg.pulling'));
        const rr = await window.folio.jianguoDownloadBackup(jgReadForm(), name);
        if (!rr || !rr.ok) { UI.toast(t('msg.err', { msg: (rr && rr.error) || '' }), 'err'); return; }
        UI.toast(t('src.jg.pulled', { n: (rr.data && rr.data.restored) || 0 }));
        /* 整库被换掉了，索引要重新读一遍，否则界面上还是旧数据 */
        await S.load();
        try { SRC.render(); } catch (_) {}
        try { LIB.render(); } catch (_) {}
        try { App.refreshCounts(); } catch (_) {}
        try { App.renderShelves(); } catch (_) {}
        renderJianguo();
        return;
      }
      await jgMergeSources(name);
    }));

    $$('#jgRemote [data-jgrm]').forEach((n) => n.addEventListener('click', async (e) => {
      const name = e.target.closest('.bak-row').dataset.name;
      const ok = await UI.confirm(t('src.jg.removeConfirm', { name }));
      if (!ok) return;
      const rr = await window.folio.jianguoRemove(jgReadForm(), name);
      if (!rr || !rr.ok) { UI.toast(t('msg.err', { msg: (rr && rr.error) || '' }), 'err'); return; }
      jgRefreshRemote();
    }));
  }

  /**
   * 下载书源并合并。
   * 按 name+url 判重（与 sources.js 的导入判重键一致），
   * 已存在的**不覆盖** —— 本地可能手动改过规则，覆盖会把修好的选择器冲掉。
   */
  async function jgMergeSources(name, cfgOverride) {
    /* 从界面点进来时读表单；诊断脚本可以直接传 cfg，绕开 DOM */
    const c = cfgOverride || jgReadForm();
    if (!c.user || !c.pass) { UI.toast(t('src.jg.needConfig'), 'err'); return; }
    const r = await window.folio.jianguoDownloadSources(c, name);
    if (!r || !r.ok) { UI.toast(t('msg.err', { msg: (r && r.error) || '' }), 'err'); return; }
    const incoming = (r.data && r.data.sources) || [];
    if (!incoming.length) { UI.toast(t('src.jg.srcEmpty'), 'warn'); return; }

    if (!S.state.index.sources) S.state.index.sources = [];
    const byKey = new Map(S.state.index.sources.map((s) => [s.name + '|' + s.url, s]));
    let added = 0; let dup = 0; let healed = 0;
    for (const s of incoming) {
      if (!s || !s.name || !s.url) continue;
      const key = s.name + '|' + s.url;
      if (byKey.has(key)) {
        /*
         * v1.18.1（#2）：本地旧条目缺 jsLib / login.ui，而坚果云上的这份有，
         * 就补上（只补缺的，不覆盖本地已有规则），否则登录脚本还是缺 host。
         */
        const old = byKey.get(key);
        let patched = false;
        if (!old.jsLib && s.jsLib) { old.jsLib = s.jsLib; patched = true; }
        if ((!old.login || !old.login.ui) && s.login && s.login.ui) {
          old.login = Object.assign({}, old.login || {}, { ui: s.login.ui });
          patched = true;
        }
        if (patched) healed++; else dup++;
        continue;
      }
      const row = Object.assign({}, s, {
        id: s.id || ('src-jg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
        addedAt: s.addedAt || Date.now(),
      });
      S.state.index.sources.push(row);
      byKey.set(key, row);
      added++;
    }
    S.saveNow();
    if ((added || healed) && SRC.clearOnlineCache) SRC.clearOnlineCache();
    try { SRC.render(); } catch (_) {}
    try { App.refreshCounts(); } catch (_) {}
    if (added) UI.toast(t('src.jg.merged', { n: added, dup }));
    else if (healed) UI.toast(t('src.healed', { n: healed }));
    else UI.toast(t('src.jg.allDup', { n: dup }), 'warn');
    renderJianguo();
  }

  TOOLS._jgMergeSources = jgMergeSources;

  async function jgPushSources() {
    const c = jgEnsure();
    if (!c) return;
    const sources = S.state.index.sources || [];
    if (!sources.length) { UI.toast(t('src.jg.noLocal'), 'err'); return; }
    UI.toast(t('src.jg.uploading'));
    const r = await window.folio.jianguoUploadSources(c);
    if (!r || !r.ok) { UI.toast(t('msg.err', { msg: (r && r.error) || '' }), 'err'); return; }
    c.lastSyncAt = Date.now();
    S.saveSettings();
    UI.toast(t('src.jg.pushed', { n: sources.length }));
    jgRefreshRemote();
  }

  async function jgPushBackup() {
    const c = jgEnsure();
    if (!c) return;
    UI.toast(t('src.jg.uploading'));
    jgState(t('src.jg.uploading'));
    const r = await window.folio.jianguoUploadBackup(c);
    if (!r || !r.ok) {
      UI.toast(t('msg.err', { msg: (r && r.error) || '' }), 'err');
      jgState(t('src.jg.fail', { msg: (r && r.error) || '' }), 'err');
      return;
    }
    c.lastSyncAt = Date.now();
    S.saveSettings();
    UI.toast(t('src.jg.bakPushed', { name: (r.data && r.data.name) || '' }));
    jgState(t('src.jg.lastSync', { time: new Date(c.lastSyncAt).toLocaleString() }), 'ok');
    syncJgChip();
    jgRefreshRemote();
  }

  async function jgTest() {
    if (!jgEnsure()) return;
    jgState(t('src.jg.testing'));
    const r = await window.folio.jianguoTest(jgReadForm());
    if (!r || !r.ok) {
      const msg = (r && r.error) || '';
      jgState(t('src.jg.fail', { msg }), 'err');
      UI.toast(t('msg.err', { msg }), 'err');
      return;
    }
    jgState(t('src.jg.testOk', { dir: (r.data && r.data.dir) || '' }), 'ok');
    UI.toast(t('src.jg.testOk', { dir: (r.data && r.data.dir) || '' }));
    jgRefreshRemote();
  }

  /* ---------------- 初始化 ---------------- */

  TOOLS.init = function () {
    /*
     * v1.10.0（#2）：四张卡片的点击从「就地展开」改为「跳转二级页」。
     * 用户反馈一级页里点开一块内容后，卡片和表单挤在一起，
     * 层级关系看不出来；改成跳转后，一级页始终是干净的功能清单。
     */
    $('#hubExportSources') && $('#hubExportSources').addEventListener('click', () => showPanel('export'));
    $('#hubBookmarks') && $('#hubBookmarks').addEventListener('click', () => showPanel('bookmark'));
    $('#hubConvert') && $('#hubConvert').addEventListener('click', () => showPanel('convert'));
    /* v1.15.0（#3/#4）：两个新二级模块 */
    $('#hubCleanup') && $('#hubCleanup').addEventListener('click', () => showPanel('cleanup'));
    $('#hubMaker') && $('#hubMaker').addEventListener('click', () => showPanel('maker'));
    /* v1.17.2（#4）：WebDAV 管理取代坚果云云同步卡片，面板内仍保留坚果云预设 */
    $('#hubWebdav') && $('#hubWebdav').addEventListener('click', () => showPanel('webdav'));

    /* ---- 坚果云云同步 ---- */
    $('#jgSave') && $('#jgSave').addEventListener('click', () => {
      const c = jgReadForm();
      S.saveSettings();
      syncJgChip();
      jgState(c.user && c.pass ? t('src.jg.saved') : t('src.jg.chipOff'), c.user && c.pass ? 'ok' : '');
      UI.toast(t('src.jg.saved'));
    });
    $('#jgTest') && $('#jgTest').addEventListener('click', jgTest);
    $('#jgRefresh') && $('#jgRefresh').addEventListener('click', jgRefreshRemote);
    $('#jgPushSrc') && $('#jgPushSrc').addEventListener('click', jgPushSources);
    $('#jgPullSrc') && $('#jgPullSrc').addEventListener('click', () => jgMergeSources());
    $('#jgPushBak') && $('#jgPushBak').addEventListener('click', jgPushBackup);
    $('#jgAuto') && $('#jgAuto').addEventListener('click', () => {
      const c = jgReadForm();
      c.auto = !c.auto;
      $('#jgAuto').classList.toggle('on', c.auto);
      S.saveSettings();
      syncJgChip();
      UI.toast(t(c.auto ? 'src.jg.autoOn' : 'src.jg.autoOff'));
    });

    /* ---- 替换和净化规则 ---- */
    const clMaster = $('#clMaster');
    if (clMaster) {
      clMaster.addEventListener('click', () => {
        S.state.settings.cleanupEnabled = S.state.settings.cleanupEnabled === false;
        S.saveSettings();
        renderCleanup();
        UI.toast(t(S.state.settings.cleanupEnabled ? 'src.cleanup.masterOn' : 'src.cleanup.masterOff'));
      });
    }
    const bindIf = (sel, ev, fn) => { const n = $(sel); if (n) n.addEventListener(ev, fn); };
    bindIf('#clImportFile', 'click', importCleanupFile);
    bindIf('#clImportUrl', 'click', importCleanupUrl);
    bindIf('#clUrlGo', 'click', importCleanupUrl);
    bindIf('#clUrlCancel', 'click', () => { const r = $('#clUrlRow'); if (r) r.classList.add('hide'); });
    bindIf('#clImportPaste', 'click', importCleanupPaste);
    bindIf('#clPasteGo', 'click', importCleanupPaste);
    bindIf('#clPasteCancel', 'click', () => { const r = $('#clPasteRow'); if (r) r.classList.add('hide'); });
    bindIf('#clAdd', 'click', () => editCleanupRule(-1));
    bindIf('#clTestGo', 'click', testCleanup);
    bindIf('#clClearAll', 'click', async () => {
      const n = cleanupRules().length;
      if (!n) return;
      const yes = await UI.confirm(t('src.cleanup.clearConfirm', { n }), { title: t('src.cleanup.clearAll') });
      if (!yes) return;
      S.state.settings.cleanupRules = [];
      S.saveSettings();
      renderCleanup();
      UI.toast(t('src.cleanup.cleared', { n }));
    });

    /* 规则行的开关 / 编辑 / 删除：事件委托到列表容器 */
    const clList = $('#clList');
    if (clList) {
      clList.addEventListener('click', async (e) => {
        const item = e.target.closest('.cl-item');
        if (!item) return;
        const i = Number(item.dataset.i);
        const act = e.target.closest('[data-clact]');
        if (!act) return;
        const rules = cleanupRules();
        const r = rules[i];
        if (!r) return;
        const kind = act.dataset.clact;
        if (kind === 'toggle') {
          r.enabled = r.enabled === false;
          S.saveSettings();
          renderCleanup();
          return;
        }
        if (kind === 'edit') { await editCleanupRule(i); return; }
        if (kind === 'del') { rules.splice(i, 1); S.saveSettings(); renderCleanup(); return; }
      });
    }

    /* ---- 一键制作书源 ---- */
    bindIf('#mkGo', 'click', runMaker);
    bindIf('#mkImport', 'click', importMade);
    bindIf('#mkExport', 'click', exportMade);
    const mkUrl = $('#mkUrl');
    if (mkUrl) mkUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') runMaker(); });

    /* 二级页统一返回按钮 */
    const subBack = $('#srcSubBack');
    if (subBack) subBack.addEventListener('click', () => showPanel(null));

    $('#expSrcGo') && $('#expSrcGo').addEventListener('click', doExportSources);
    $('#bmExport') && $('#bmExport').addEventListener('click', exportBookmarks);
    $('#bmClear') && $('#bmClear').addEventListener('click', clearBookmarks);

    $('#cvPick') && $('#cvPick').addEventListener('click', pickConvertFiles);
    $('#cvGo') && $('#cvGo').addEventListener('click', runConvert);

    // 拖拽文件到虚线框即可转换
    const drop = $('#cvDrop');
    if (drop) {
      const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
      ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
        stop(e); drop.classList.add('hot');
      }));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
        stop(e); drop.classList.remove('hot');
      }));
      drop.addEventListener('drop', (e) => {
        const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
          .map((f) => f.path).filter(Boolean);
        if (!files.length) return;
        cvState.files = files;
        cvState.results = [];
        renderConvert();
        UI.toast(t('src.convert.picked', { n: files.length }));
      });
    }
  };

  window.TOOLS = TOOLS;
})();
