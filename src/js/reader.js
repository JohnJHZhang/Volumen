/* Folio — 阅读器：章节、进度、字体、配色、护眼 */
(function () {
  'use strict';
  const { $, el, esc, t, clamp } = U;
  const RD = {};

  const FONTS = {
    serif: 'var(--font-read)',
    sans: 'var(--font-sans-read)',
    kai: '"Kaiti SC", "STKaiti", "KaiTi", "Hiragino Mincho ProN", var(--font-read)',
  };

  /* 自定义字体：由 settings.js 注入 @font-face 后登记到这里，供阅读器按字体族使用 */
  RD.customFonts = [];
  RD.setFontList = function (list) {
    RD.customFonts = Array.isArray(list) ? list : [];
  };
  function resolveFont(key) {
    if (FONTS[key]) return FONTS[key];
    /*
     * v1.8.0：内置开源字体走 FOLIO_FONTS 的完整字体栈。
     * 栈里内置字体在前、系统字体在后——内置字体缺字时会自动落到系统字体，
     * 不会出现一个个方块。
     */
    if (window.FOLIO_FONTS) {
      const st = FOLIO_FONTS.stack(key);
      if (st) return st;
    }
    const hit = RD.customFonts.find((f) => f.family === key);
    if (hit) return `"${hit.family}", var(--font-read)`;
    return FONTS.serif;
  }

  let audioURL = null;

  /*
   * v1.19.4（#2）：目录宽度（px）。范围 180–520，默认 266。
   * 存 settings.rdTocWidth，拖动结束写回；双击手柄恢复默认。
   * 单测/无设置环境（老版本存档没有该字段）也能工作：读不到就用默认值。
   */
  const TOC_W_MIN = 180;
  const TOC_W_MAX = 520;
  const TOC_W_DEF = 266;
  function tocWidth() {
    const st = S.state.settings || {};
    const w = Number(st.rdTocWidth);
    if (!Number.isFinite(w) || w <= 0) return TOC_W_DEF;
    return Math.min(TOC_W_MAX, Math.max(TOC_W_MIN, Math.round(w)));
  }
  function setTocWidth(w, save) {
    const v = Math.min(TOC_W_MAX, Math.max(TOC_W_MIN, Math.round(w)));
    const toc = $('#rdToc');
    if (toc) toc.style.setProperty('--rd-toc-w', v + 'px');
    S.state.settings.rdTocWidth = v;
    if (save) S.saveSettings();
    return v;
  }
  /** 把持久化的宽度应用到目录面板（进入阅读器 / 改设置后调用） */
  function applyTocWidth() {
    const toc = $('#rdToc');
    if (toc) toc.style.setProperty('--rd-toc-w', tocWidth() + 'px');
  }
  RD.tocWidth = tocWidth;
  RD.setTocWidth = setTocWidth;

  /*
   * v1.9.0（#13）：字体选项改成下拉后，回填只剩「把当前值写进 select」。
   * 单独抽出来是因为设置页改字体、删字体后都要同步这里。
   */
  function syncFontSel() {
    const sel = $('#rdFontSel');
    if (!sel) return;
    const want = S.state.settings.readerFont;
    if (want && sel.value !== want) {
      // 值不在当前选项里（字体被删了）就保持原样，避免下拉显示成空
      if ([...sel.options].some((o) => o.value === want)) sel.value = want;
    }
  }
  RD.syncFontSel = syncFontSel;

  function applyStyle() {
    const st = S.state.settings;
    /*
     * v1.19.3（#5）：兜底确保字体下拉有选项。
     * 正常启动流程已由 app.js 渲染；这里防止某些路径（热重载、字体加载晚于
     * 首次 applyStyle）出现空下拉。
     */
    try {
      const fs = $('#rdFontSel');
      if (fs && !fs.options.length && window.SETTINGS && SETTINGS.renderFontOptions) {
        SETTINGS.renderFontOptions();
      }
    } catch (_) {}
    const root = $('#reader');
    /* 主题落在 body 容器上，具体配色由 .reader[data-rd=…] 这套变量决定 */
    root.dataset.rd = st.readerTheme || 'light';
    const page = $('#rdPage');
    page.style.setProperty('--rd-fs', st.fontSize + 'px');
    page.style.setProperty('--rd-lh', (st.lineHeight / 100).toString());
    page.style.setProperty('--rd-pad', st.pageMargin + 'px');
    page.style.setProperty('--rd-font', resolveFont(st.readerFont));
    // v1.8.0：默认版心从 680 放宽到 820，宽屏模式给到 96%——
    // 原来 680 在 27 寸屏上左右各留一大片空白，读起来像在看窄条。
    const wideMode = st.readerWidth || (st.readerWide ? 'wide' : 'normal');
    const wMap = { narrow: '640px', normal: '820px', wide: '96%' };
    page.style.setProperty('--rd-w', wMap[wideMode] || '820px');
    root.dataset.rdWidth = wideMode;

    $('#rdFs').value = st.fontSize;
    $('#rdFsV').textContent = st.fontSize;
    $('#rdLh').value = st.lineHeight;
    $('#rdLhV').textContent = (st.lineHeight / 100).toFixed(2);
    $('#rdPad').value = st.pageMargin;
    $('#rdPadV').textContent = st.pageMargin;
    // v1.8.0：版心宽度三档的选中态回填
    U.$$('#rdWidthSeg button').forEach((b) => b.classList.toggle('on', b.dataset.w === wideMode));
    /* v1.9.0（#13）：字体选项已改为下拉，回填就是设一次 value */
    syncFontSel();
    U.$$('#rdThemes .rd-theme-sw').forEach((b) => b.classList.toggle('on', b.dataset.rd === st.readerTheme));
  }

  /* v1.8.0：会话计时 —— 阅读界面里补上「已读时长 / 字数 / 本章进度」三类信息 */
  let sessionStart = 0;
  let sessionChars = 0;

  function fmtDuration(ms) {
    const min = Math.floor(ms / 60000);
    if (min < 60) return `${Math.max(1, min)} 分钟`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }

  function renderMeta() {
    const box = $('#rdMeta');
    if (!box) return;
    const b = S.state.activeBook;
    if (!b) { box.textContent = ''; return; }
    const parts = [];
    const total = S.state.chapters.length || 0;
    if (total) parts.push(`${total} 章`);
    if (b.words) parts.push(`${U.fmtNum ? U.fmtNum(b.words) : b.words} 字`);
    if (sessionStart) parts.push(`已读 ${fmtDuration(Date.now() - sessionStart)}`);
    box.textContent = parts.join(' · ');
  }

  function updateProgress() {
    const b = S.state.activeBook;
    if (!b) return;
    if (!sessionStart) sessionStart = Date.now();
    const total = S.state.chapters.length || 1;
    const sc = $('#rdScroll');
    /*
     * v1.9.0：内容不足一屏时（scrollHeight <= clientHeight）没有可滚动区间，
     * 此时用户其实已经「看完了本页」，按本页读完计。原来直接取 0，
     * 在字号调大 / 边距调宽后容易整章挤进一屏，进度就一直是 0%。
     */
    const scrollable = sc ? sc.scrollHeight - sc.clientHeight : 0;
    const inChap = sc && scrollable > 1
      ? sc.scrollTop / scrollable
      : (sc && sc.scrollHeight > 0 ? 1 : 0);
    const frac = clamp((S.state.chapterIndex + inChap) / total, 0, 1);
    const pct = Math.round(frac * 100);
    $('#rdPct').textContent = pct + '%';
    $('#rdBarFill').style.width = pct + '%';
    $('#rdPos').textContent = total > 1
      ? `${S.state.chapterIndex + 1} / ${total}`
      : `${Math.round(inChap * 100)}%`;
    S.setProgress(b.id, frac, S.state.chapterIndex);
    renderMeta();
  }

  /** v1.8.0：把本次会话时长写进统计，再清空计时器 */
  function flushSession() {
    if (sessionStart) {
      const kind = (S.state.activeBook && S.state.activeBook.type === 'comic') ? 'comic' : 'read';
      S.addReadingTime(kind, Date.now() - sessionStart);
    }
    sessionStart = 0;
  }

  RD.open = async function (id) {
    const b = S.findBook(id);
    if (!b) return;
    S.state.activeBook = b;
    audioURL = null;

    const root = $('#reader');
    /*
     * v1.9.0：进入前先记下是否本来就在阅读中。
     * 以前这里一上来就 root.classList.add('on')，后面若因为「没有正文」提前
     * return，整屏就停在一个空白的阅读器上：顶栏 3.2s 后自动隐藏，用户既
     * 看不到内容也找不到返回按钮——这正是搜索里双击打开时看到的画面。
     */
    const wasOpen = root.classList.contains('on');
    /* 兜底：任何提前退出都要把界面恢复原状，不能留半屏残影 */
    const bail = (msg) => {
      if (msg) UI.toast(msg, 'err');
      if (!wasOpen) {
        root.classList.remove('on');
        $('#rdPop').classList.remove('on');
        $('#rdToc').classList.remove('on');
        document.body.style.overflow = '';
      }
      S.state.activeBook = wasOpen ? S.state.activeBook : null;
      if (window.REST) REST.setActive('text', false);
      return false;
    };

    root.classList.add('on');
    document.body.style.overflow = 'hidden';
    $('#rdTitle').textContent = String(b.title || '').trim() || t('nav.untitled');
    /*
     * v1.9.0：每次打开都把顶栏显出来。
     * 上一次关窗前可能停在「已隐藏」状态（hide 类没被清掉），
     * 于是重新打开时顶栏一直是隐藏的，用户找不到返回按钮。
     */
    $('#rdBar').classList.remove('hide');
    applyStyle();
    /* v1.19.4（#2）：每次打开都把持久化的目录宽度接回来 */
    applyTocWidth();

    // 文本素材：直接展示原文
    if (b.type === 'text') {
      $('#rdToc').classList.remove('on');
      $('#rdTocBtn').classList.add('hide');
      $('#rdText').style.fontFamily = '';
      $('#rdChTitle').textContent = t('reader.textHint');
      const r = await window.folio.bookChaptersText(b.id);
      /*
       * v1.19.0（#6）：文本素材按整篇展示，而不是只取第 0 章。
       * 以前 `r.data[0].text` 只渲染第一章 —— 一旦 HTML/MD/长 TXT 被切成多章，
       * 阅读器就只显示开头一段，正文「加载不全」。现在把各章拼起来（带章节
       * 标题分隔），保证整篇可读。
       */
      let txt = '';
      if (r.ok && Array.isArray(r.data) && r.data.length) {
        txt = r.data
          .map((c) => (c.title ? c.title + '\n\n' : '') + (c.text || ''))
          .join('\n\n\n').trim();
      }
      if (!txt) txt = b.preview || '';
      if (!txt) return bail(t('reader.noContent', { name: b.title }));
      $('#rdText').textContent = txt;
      $('#rdFoot').classList.remove('hide');
      $('#rdPos').textContent = `${U.fmtNum(b.words || 0)}`;
      $('#rdPct').textContent = '—';
      $('#rdScroll').scrollTop = 0;
      return true;
    }

    // 书籍
    $('#rdTocBtn').classList.remove('hide');
    $('#rdText').style.fontFamily = '';
    $('#rdFoot').classList.remove('hide');
    const r = await window.folio.bookChapters(b.id);
    if (!r.ok) { return bail(t('msg.err', { msg: r.error })); }
    S.state.chapters = (r.data && r.data.chapters) || [];
    /*
     * v1.9.0：没有正文章节时不要静默 return。
     * 网络书籍在「还没下载正文」的形态下就是 chapters=0 —— 此时必须明确
     * 告诉用户去下载，而不是把一个空白阅读器留在屏幕上。
     *
     * v1.17.0（#2/#3）：现在「加入书架」允许目录为空（见 sources.js 的
     * addShelfWithoutToc），所以这里会遇到更多「有条目、没章节」的书。
     * 除了一句提示，还要给出**可点击的补目录动作** —— 光说「没有内容，
     * 请先下载」对用户等于死胡同：他不知道下载入口在哪，也不知道是
     * 目录没抽到还是正文没抓。
     */
    if (!S.state.chapters.length) {
      const online = b.format === 'NET' && b.link;
      if (!online) return bail(t('reader.noContent', { name: b.title }));
      const why = b.tocErr ? `（${String(b.tocErr).slice(0, 80)}）` : '';
      const ok = await UI.confirm(`${t('reader.noContent', { name: b.title })}${why}\n\n${t('src.refillHint')}`);
      if (!ok) return bail('');
      UI.toast(t('src.refilling'));
      const rr = window.SRC && window.SRC.refillToc ? await window.SRC.refillToc(b.id) : { ok: false };
      if (!rr.ok) return bail(t('msg.err', { msg: rr.error || '' }));
      UI.toast(t('src.refillOk', { n: rr.chapters }));
      /* 补齐后重新走一遍 open，这次就有章节了 */
      return RD.open(b.id);
    }
    /* v1.19.2（#1）：lastChapter 可能是脏数据（字符串 / NaN / 越界），先归一化成整数 */
    const rawLast = Number(b.lastChapter);
    const lastIdx = Number.isFinite(rawLast) ? Math.trunc(rawLast) : 0;
    S.state.chapterIndex = clamp(lastIdx, 0, Math.max(0, S.state.chapters.length - 1));
    renderToc();
    await RD.goChapter(S.state.chapterIndex, false);
    // v1.8.0：进入阅读界面即开始累计久读提醒的时长
    if (window.REST) REST.setActive('text', true);
    /* v1.9.0：正文已就绪，启动顶栏自动隐藏计时（只对非空正文生效） */
    if (typeof RD._showBars === 'function') RD._showBars();
    return true;
  };

  function renderToc() {
    const list = $('#rdTocList');
    const chapters = S.state.chapters;
    $('#rdTocCnt').textContent = chapters.length ? chapters.length + '' : '';
    list.innerHTML = '';
    chapters.forEach((c, i) => {
      const n = el('div', 'rd-toc-item' + (i === S.state.chapterIndex ? ' on' : ''));
      n.textContent = c.title || t('reader.chapterN', { n: i + 1 });
      n.dataset.i = String(i);
      list.appendChild(n);
    });
    /*
     * v1.19.2（#1）：目录点击改成容器上的事件委托（pointerdown 触发）。
     * 以前每个条目各绑一个 click —— 条目多时既慢，又依赖 mousedown/mouseup
     * 落在同一元素上；用 pointerdown 在按下瞬间就切换章节，即使随后发生
     * 微小位移/重绘也不会被判成「点了没反应」。
     */
    if (!list.dataset.bound) {
      list.dataset.bound = '1';
      list.addEventListener('pointerdown', (e) => {
        if (e.button != null && e.button !== 0) return;
        const it = e.target.closest('.rd-toc-item');
        if (!it || !list.contains(it)) return;
        const i = Number(it.dataset.i);
        if (!Number.isFinite(i)) return;
        e.preventDefault();
        RD.goChapter(i, true);
      });
    }
    const cur = list.querySelector('.on');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  /* ======================================================================
     v1.17.2（#3）：书签
     原缺陷：阅读器里只有「选中文字」这一件事被处理（还得靠 enableCaret），
     但**没有任何地方把选区写成书签** —— 功能管理里的书签面板因此永远是空的，
     用户选中文字后也看不到任何可点的操作入口。这里补上完整链路：
       选中 → 浮出操作条 → 加书签（写入 book.bookmarks）→ 面板可查/可导出
     ====================================================================== */

  let selBarHideTimer = null;

  function currentSelText() {
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
    // 只认正文里的选区，避免把标题栏/目录里的文字也当成书签内容
    const text = String(sel).trim();
    if (!text) return '';
    const node = sel.getRangeAt(0).commonAncestorContainer;
    const host = node.nodeType === 1 ? node : node.parentElement;
    if (!host || !host.closest('#rdText, #rdChTitle')) return '';
    return text.slice(0, 600);
  }

  function hideSelBar() {
    const bar = $('#rdSelBar');
    if (!bar) return;
    bar.classList.remove('on');
    bar.setAttribute('aria-hidden', 'true');
  }

  RD.hideSelBar = hideSelBar;

  function showSelBar() {
    const bar = $('#rdSelBar');
    if (!bar) return;
    const text = currentSelText();
    if (!text) { hideSelBar(); return; }
    const sel = window.getSelection();
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { hideSelBar(); return; }

    bar.classList.add('on');
    bar.setAttribute('aria-hidden', 'false');
    /* 先显示再量尺寸，否则 offsetWidth 还是 0，左侧会被弹出屏幕 */
    const bw = bar.offsetWidth || 168;
    const bh = bar.offsetHeight || 34;
    const gap = 8;
    let left = rect.left + rect.width / 2 - bw / 2;
    let top = rect.top - bh - gap;
    // 上方空间不够就翻到选区下面
    if (top < 8) top = rect.bottom + gap;
    left = Math.max(8, Math.min(window.innerWidth - bw - 8, left));
    top = Math.max(8, Math.min(window.innerHeight - bh - 8, top));
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
  }

  /**
   * 把一段选区写成书签。存进 book.bookmarks，字段与 tools.js 的
   * allBookmarks() 读取格式严格对齐（chapter / chapterTitle / text / at）。
   */
  function addBookmark(text) {
    const b = S.state.activeBook;
    if (!b) return false;
    const body = String(text || '').trim();
    if (!body) { UI.toast(t('reader.selEmpty'), 'err'); return false; }

    const idx = S.state.chapterIndex || 0;
    const ch = (S.state.chapters && S.state.chapters[idx]) || {};
    const live = S.findBook(b.id) || b;
    if (!Array.isArray(live.bookmarks)) live.bookmarks = [];

    /* 同一章同一段文字重复加没有意义，直接提示并跳过 */
    const dup = live.bookmarks.some((m) => m && m.chapter === idx && String(m.text || '') === body);
    if (dup) { UI.toast(t('reader.bookmarkExists'), 'err'); return false; }

    live.bookmarks.unshift({
      chapter: idx,
      chapterTitle: ch.title || $('#rdChTitle').textContent || '',
      text: body.slice(0, 600),
      at: Date.now(),
    });
    S.upsertBook(live);
    /* 书签面板的计数徽标要跟着动；面板没渲染时这步是空操作 */
    if (window.TOOLS && TOOLS.allBookmarks) {
      const chip = $('#hubBookmarkCount');
      if (chip) chip.textContent = String(TOOLS.allBookmarks().length);
    }
    UI.toast(t('reader.bookmarkAdded'));
    return true;
  }

  RD.addBookmark = addBookmark;

  /**
   * 顶栏书签按钮：有选区就存选区；没有选区就存「当前章节开头」，
   * 这样用户想标记「读到这章」时不必先去拖一段文字。
   */
  RD.bookmarkCurrent = function () {
    const text = currentSelText();
    if (text) return addBookmark(text);
    const b = S.state.activeBook;
    if (!b) return false;
    const idx = S.state.chapterIndex || 0;
    const ch = (S.state.chapters && S.state.chapters[idx]) || {};
    const body = String($('#rdText').textContent || '').trim();
    /* 没选区时用本章开头一小段当摘要，比空书签有用 */
    return addBookmark(body ? body.slice(0, 120) : (ch.title || t('reader.chapterN', { n: idx + 1 })));
  };

  function copySelText(text) {
    const body = String(text || currentSelText()).trim();
    if (!body) return;
    const done = () => UI.toast(t('reader.copied'));
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(body).then(done, () => fallbackCopy(body, done));
    } else {
      fallbackCopy(body, done);
    }
  }

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    } catch (_) { /* 复制失败就别再打扰用户 */ }
  }

  RD.goChapter = async function (index, scroll) {
    const b = S.state.activeBook;
    if (!b) return;
    index = clamp(index, 0, Math.max(0, S.state.chapters.length - 1));
    S.state.chapterIndex = index;
    /*
     * v1.19.2（#1）：先同步目录高亮/滚动/进度，再加载正文。
     * 以前高亮要等 await bookChapter 之后才更新：如果那次 IPC 慢或提前 return，
     * 目录上看起来「点了没反应」；提前 return 的分支更是连高亮都不动。
     */
    const syncToc = () => {
      U.$$('#rdTocList .rd-toc-item').forEach((n, i) => n.classList.toggle('on', i === index));
      const cur = $('#rdTocList .on');
      if (cur && typeof cur.scrollIntoView === 'function') cur.scrollIntoView({ block: 'nearest' });
      updateProgress();
    };
    syncToc();
    const r = await window.folio.bookChapter(b.id, index);
    let data = (r.ok && r.data) || null;
    /*
     * v1.18.1（#3）：换源后目录已经换成新源的，但正文是按需抓的。
     * 翻到还没抓过正文的章节（text 为空 / 长度 0）时，用当前书源规则
     * 抓这一章并回写 books/<id>.json，用户感知就是"换源后接着读"。
     *
     * v1.19.2（#2）：历史版本抓不到正文时会写入「（本章内容为空）」等占位符，
     * 老判断把非空占位符当成有效正文，于是这一章永远不再重抓。
     * 这里把占位符一并视为「未抓取」。
     */
    const ph = /^（(?:本章内容为空|本章抓取失败[：:][^）]*|未抓取)）$/;
    const bodyText = data ? String(data.text || '').trim() : '';
    const needFetch = b.format === 'NET' && b.link
      && (!data || !bodyText || ph.test(bodyText));
    if (needFetch && window.SRC && SRC.findSource) {
      const src = SRC.findSource({
        sourceId: b.sourceId, sourceUrl: b.sourceUrl, sourceName: b.sourceName,
      });
      if (src) {
        $('#rdChTitle').textContent = t('msg.loading');
        $('#rdText').textContent = '';
        try {
          const fr = await window.folio.fetchBookChapter({ bookId: b.id, index, source: src });
          const fd = (fr && fr.ok && fr.data) || null;
          if (fd && fd.text != null) {
            data = { title: fd.title || (S.state.chapters[index] && S.state.chapters[index].title) || '', text: fd.text };
            if (S.state.chapters[index]) S.state.chapters[index].length = String(fd.text).length;
          } else if (fr && !fr.ok) {
            /* IPC 包装把异常转成了 {ok:false,error}，这里要原样带出原因 */
            data = {
              title: (S.state.chapters[index] && S.state.chapters[index].title) || '',
              text: t('reader.fetchFail', { msg: String(fr.error || '').slice(0, 80) }),
            };
          }
        } catch (e) {
          data = { title: (S.state.chapters[index] && S.state.chapters[index].title) || '',
            text: t('reader.fetchFail', { msg: String((e && e.message) || e).slice(0, 80) }) };
        }
      }
    }
    if (!data) { $('#rdText').textContent = t('reader.fetchFail', { msg: '章节不存在' }); syncToc(); return; }
    /* 章节标题来自目录：即使 book:chapter 拿不到正文，也要显示当前章名 */
    const fallbackTitle = (S.state.chapters[index] && S.state.chapters[index].title) || '';
    $('#rdChTitle').textContent = data.title || fallbackTitle || (S.state.chapters.length > 1 ? t('reader.chapterN', { n: index + 1 }) : '');
    $('#rdText').textContent = data.text;
    $('#rdScroll').scrollTop = 0;
    // 更新目录高亮（v1.19.2：统一走 syncToc，早退分支也能同步）
    syncToc();
  };

  RD.close = function () {
    flushSession();
    if (window.REST) REST.setActive('text', false);
    $('#reader').classList.remove('on');
    $('#rdPop').classList.remove('on');
    $('#rdToc').classList.remove('on');
    document.body.style.overflow = '';
    S.state.activeBook = null;
    S.state.chapters = [];
    LIB.render();
    LIB.renderDetail();
  };

  RD.init = function () {
    $('#rdClose').addEventListener('click', RD.close);
    $('#rdTocBtn').addEventListener('click', () => {
      $('#rdToc').classList.toggle('on');
      $('#rdTocBtn').classList.toggle('on', $('#rdToc').classList.contains('on'));
    });
    /*
     * v1.19.4（#2）：目录宽度拖拽。
     * 手柄贴在目录右边界，往右拖变宽（与列宽拖拽同一套符号约定）。
     * 拖动期间给 .rd-toc 加 .dragging 取消宽度过渡，松手才写盘。
     */
    const tocGrip = $('#rdTocGrip');
    if (tocGrip) {
      tocGrip.title = t('reader.tocDrag');
      tocGrip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const toc = $('#rdToc');
        const startX = e.clientX;
        const startW = tocWidth();
        toc.classList.add('dragging');
        tocGrip.classList.add('on');
        document.body.classList.add('col-resizing');
        let last = startW;
        const move = (ev) => {
          last = Math.min(TOC_W_MAX, Math.max(TOC_W_MIN, startW + (ev.clientX - startX)));
          toc.style.setProperty('--rd-toc-w', last + 'px');
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          toc.classList.remove('dragging');
          tocGrip.classList.remove('on');
          document.body.classList.remove('col-resizing');
          setTocWidth(last, true);
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      tocGrip.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setTocWidth(TOC_W_DEF, true);
      });
    }
    applyTocWidth();
    $('#rdPrev').addEventListener('click', () => RD.goChapter(S.state.chapterIndex - 1, true));
    $('#rdNext').addEventListener('click', () => RD.goChapter(S.state.chapterIndex + 1, true));
    $('#rdBmBtn').addEventListener('click', () => RD.bookmarkCurrent());

    /* ---- v1.17.2（#3）：选区浮条 ---- */
    const selBar = $('#rdSelBar');
    if (selBar) {
      /* 用 mouseup/keyup 而不是 selectionchange：selectionchange 在拖选过程中
         每移动一像素都触发，浮条会跟着抖；松手再判定才稳。 */
      const onSelEnd = () => {
        clearTimeout(selBarHideTimer);
        /* 等一帧，让浏览器把选区状态落定 */
        requestAnimationFrame(() => showSelBar());
      };
      $('#rdScroll').addEventListener('mouseup', onSelEnd);
      document.addEventListener('keyup', (e) => {
        if (!$('#reader').classList.contains('on')) return;
        if (e.shiftKey || e.key === 'Shift') onSelEnd();
      });
      /* 点空白处/滚走就收起，不要一直悬在页面上 */
      $('#rdScroll').addEventListener('mousedown', (e) => {
        if (!e.target.closest('#rdSelBar')) hideSelBar();
      });
      $('#rdScroll').addEventListener('scroll', hideSelBar, { passive: true });
      window.addEventListener('resize', hideSelBar);

      $('#rdSelBm').addEventListener('mousedown', (e) => {
        /* 必须挡掉：按下就把选区清了，按钮的 click 里就读不到文字 */
        e.preventDefault(); e.stopPropagation();
      });
      $('#rdSelBm').addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        const text = currentSelText();
        if (addBookmark(text)) hideSelBar();
      });
      $('#rdSelCopy').addEventListener('mousedown', (e) => {
        e.preventDefault(); e.stopPropagation();
      });
      $('#rdSelCopy').addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        copySelText(currentSelText());
        hideSelBar();
      });
    }
    $('#rdFull').addEventListener('click', async () => {
      const r = await window.folio.isFullScreen();
      const cur = r && r.ok ? r.data : false;
      window.folio.setFullScreen(!cur);
    });

    $('#rdSet').addEventListener('click', (e) => {
      const pop = $('#rdPop');
      const on = pop.classList.toggle('on');
      if (!on) return;
      /*
       * v1.19.3（#5）：兜底再渲染一次字体下拉。
       * 若启动阶段字体加载失败或被延迟，至少打开阅读设置时下拉里一定有选项，
       * 不会出现「下拉为空、选不了字体」。
       */
      try {
        const fs = $('#rdFontSel');
        if (fs && !fs.options.length && window.SETTINGS && SETTINGS.renderFontOptions) {
          SETTINGS.renderFontOptions();
          syncFontSel();
        }
      } catch (_) {}
      applyStyle();
      const r = e.currentTarget.getBoundingClientRect();
      pop.style.left = Math.min(window.innerWidth - 306, r.right - 292) + 'px';
      pop.style.top = (r.bottom + 8) + 'px';
    });

    const st = () => S.state.settings;
    const bind = (id, key, fmt) => {
      const inp = $('#' + id);
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        st()[key] = v;
        const lab = $('#' + id + 'V');
        if (lab) lab.textContent = fmt ? fmt(v) : v;
        applyStyle();
        S.saveSettings();
      });
    };
    bind('rdFs', 'fontSize');
    bind('rdLh', 'lineHeight', (v) => (v / 100).toFixed(2));
    bind('rdPad', 'pageMargin');

    // v1.8.0：版心宽度切换（窄 / 标准 / 宽）
    U.$$('#rdWidthSeg button').forEach((b) => b.addEventListener('click', () => {
      st().readerWidth = b.dataset.w;
      U.$$('#rdWidthSeg button').forEach((x) => x.classList.toggle('on', x === b));
      applyStyle(); S.saveSettings();
    }));

    /*
     * v1.9.0（#13）：字体选项已合并成下拉，change 事件由 settings.js
     * 填充选项时统一绑定，这里不再单独处理按钮点击。
     */

    U.$$('#rdThemes .rd-theme-sw').forEach((b) => b.addEventListener('click', () => {
      st().readerTheme = b.dataset.rd;
      U.$$('#rdThemes .rd-theme-sw').forEach((x) => x.classList.toggle('on', x === b));
      applyStyle(); S.saveSettings();
    }));

    // 滚动进度
    let raf = null;
    $('#rdScroll').addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = null; updateProgress(); });
    }, { passive: true });

    // 键盘
    document.addEventListener('keydown', (e) => {
      if (!$('#reader').classList.contains('on')) return;
      if (e.key === 'Escape') {
        if ($('#rdPop').classList.contains('on')) { $('#rdPop').classList.remove('on'); return; }
        RD.close();
      }
      if (e.key === 'ArrowLeft') RD.goChapter(S.state.chapterIndex - 1, true);
      if (e.key === 'ArrowRight') RD.goChapter(S.state.chapterIndex + 1, true);
    });

    /*
     * v1.8.0：点击左右两侧翻页。
     * 判定方式：把可视区按 26% / 48% / 26% 三段切，
     * 落在左右两侧才翻页，中间留着让用户选字、拖选。
     * 同时排除：点在按钮/目录/浮层上、有文字选区、刚拖选过。
     */
    const CLICK_ZONE = 0.26;
    let dragged = false;
    $('#rdScroll').addEventListener('mousedown', () => { dragged = false; });
    $('#rdScroll').addEventListener('mousemove', (e) => {
      if (e.buttons) dragged = true;
    });
    $('#rdScroll').addEventListener('click', (e) => {
      if (!$('#reader').classList.contains('on')) return;
      if (e.target.closest('button, a, input, .rd-toc, .rd-pop')) return;
      if (dragged) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && String(sel).length) return;      // 有选区说明在选字，不翻页
      const box = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientX - box.left) / Math.max(1, box.width);
      if (ratio <= CLICK_ZONE) RD.goChapter(S.state.chapterIndex - 1, true);
      else if (ratio >= 1 - CLICK_ZONE) RD.goChapter(S.state.chapterIndex + 1, true);
    });

    // 指针移过两侧时给个「可点」提示，否则用户不知道能点
    $('#rdScroll').addEventListener('mousemove', (e) => {
      if (e.buttons) return;
      const box = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientX - box.left) / Math.max(1, box.width);
      const side = ratio <= CLICK_ZONE ? 'left' : (ratio >= 1 - CLICK_ZONE ? 'right' : '');
      $('#reader').dataset.rdSide = side;
    });
    $('#rdScroll').addEventListener('mouseleave', () => {
      $('#reader').dataset.rdSide = '';
    });

    // 自动隐藏工具栏
    let hideTimer = null;
    const showBars = () => {
      $('#rdBar').classList.remove('hide');
      $('#rdFoot').classList.remove('hide');
      clearTimeout(hideTimer);
      /*
       * v1.9.0：正文为空时不隐藏顶栏。
       * 空白页面上用户没有滚动、没有移动鼠标的理由，一隐藏就只剩一片白，
       * 连「退出阅读」都点不到。这里把「必须有返回入口」作为硬约束。
       */
      if (!String($('#rdText').textContent || '').trim()) return;
      hideTimer = setTimeout(() => {
        if ($('#rdPop').classList.contains('on')) return;
        $('#rdBar').classList.add('hide');
        $('#rdFoot').classList.add('hide');
      }, 3200);
    };
    $('#reader').addEventListener('mousemove', showBars);
    $('#reader').addEventListener('wheel', showBars, { passive: true });
    /* 打开阅读器后也主动启动一次计时，否则不动鼠标时顶栏永远不会自动隐藏 */
    RD._showBars = showBars;
  };

  RD.applyStyle = applyStyle;
  // 字体列表变化后，重渲染浮层里的自定义字体按钮
  RD.refreshFonts = function () {
    if (window.SETTINGS && window.SETTINGS.renderFontOptions) window.SETTINGS.renderFontOptions();
    applyStyle();
  };

  window.RD = RD;
})();
