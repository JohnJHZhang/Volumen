/* ============================================================
   v1.17.0（#4）网页搜书 —— 搜索页的第二种模式
   ------------------------------------------------------------
   对标 MoRead 的「网页搜书（搜索页的一种模式）」：

     · 搜索框左侧下拉：书源 / 网页
     · 网页模式用搜索引擎找站点（必应 / 百度 / 搜狗 / 360）
     · 也可以把小说站的目录页网址直接粘进来
     · 抓回页面后在本机识别目录与正文，认出来就能一键入架

   与书源模式的区别：书源模式走用户导入的规则（稳定、可换源）；
   网页模式什么都不需要，直接去网上找 —— 书源里压根没有的书、
   或者某个从没做过书源的站，靠它兜底。

   判定全部在主进程做（web:fetch），这里只管画和交互。
   ============================================================ */
(function () {
  'use strict';

  const { t } = I18N;
  const U = window.U;
  const WS = {};

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.from((r || document).querySelectorAll(s)); }
  function esc(s) { return U.esc(String(s == null ? '' : s)); }

  /* 四个引擎的查询地址。只做 URL 拼接，抓取统一走 web:fetch。 */
  const ENGINES = {
    bing: (k) => 'https://www.bing.com/search?q=' + encodeURIComponent(k),
    baidu: (k) => 'https://www.baidu.com/s?wd=' + encodeURIComponent(k),
    sogou: (k) => 'https://www.sogou.com/web?query=' + encodeURIComponent(k),
    so360: (k) => 'https://www.so.com/s?q=' + encodeURIComponent(k),
  };

  /** 当前引擎（跟着设置走，切了会记住） */
  function engine() {
    const s = S.state.settings.webSearch;
    return (s && s.engine) || 'bing';
  }

  /** 输入的是网址就直开，否则当关键词交给搜索引擎 */
  function resolveInput(raw) {
    const s = String(raw || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (/^www\./i.test(s)) return 'https://' + s;
    /* 形如 xxx.com/path 也当网址 —— 用户往往不会带协议头 */
    if (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(s) && !/\s/.test(s)) return 'https://' + s;
    return (ENGINES[engine()] || ENGINES.bing)(s);
  }

  function hostOf(u) {
    try { return new URL(u).host.replace(/^www\./, ''); } catch (_) { return ''; }
  }

  /* ---------- 状态 ---------- */
  const st = {
    kind: '',        /* serp | toc | book | content | blocked | unknown */
    url: '',
    lastUrl: '',
    stack: [],       /* 返回上一页用的历史栈，最多 12 层 */
    items: [],
    busy: false,
    keyword: '',
  };
  WS.state = st;

  /* ---------- 界面元素 ---------- */
  function mode() {
    return (S.state.settings.searchMode === 'web') ? 'web' : 'src';
  }
  WS.mode = mode;
  /* 供诊断脚本直接验证「网址 vs 关键词」的判定，不参与业务逻辑 */
  WS._resolveInput = resolveInput;

  /** 模式切换时同步所有只属于网页模式的控件 */
  WS.syncModeUI = function () {
    const web = mode() === 'web';
    const bar = $('#webSearchBar');
    if (bar) bar.classList.toggle('hide', !web);
    const seg = $('#osModeSeg');
    /* 模糊/精准只对书源有意义，网页模式下收起来 */
    if (seg) seg.style.display = web ? 'none' : '';
    const eng = $('#webEngine');
    if (eng) eng.value = engine();
    const inp = $('#searchInput');
    if (inp) {
      inp.placeholder = web ? t('search.webPlaceholder') : t('search.hint');
    }
    /* 网页模式启动时，书源结果区应该收掉，别两个结果并存 */
    if (web && window.SRC && SRC.clearOnline) {
      const os = $('#onlineSearch');
      if (os) os.classList.add('hide');
    }
    if (!web) WS.hide();
  };

  WS.hide = function () {
    const box = $('#webSearch');
    if (box) box.classList.add('hide');
    const body = $('#webBody');
    if (body) body.innerHTML = '';
    st.kind = '';
    st.lastUrl = '';
    st.stack = [];
  };

  /* ---------- 渲染 ---------- */
  function shell(title, sub) {
    const box = $('#webSearch');
    if (!box) return null;
    box.classList.remove('hide');
    const tEl = $('.ws-t span', box);
    if (tEl && title) tEl.textContent = title;
    const subEl = $('#wsSub');
    if (subEl) subEl.textContent = sub || '';
    const back = $('#wsBack');
    if (back) {
      back.classList.toggle('hide', !st.stack.length);
      back.onclick = () => {
        const prev = st.stack.pop();
        if (prev) WS.fetch(prev, true);
      };
    }
    const cnt = $('#wsCount');
    if (cnt) cnt.textContent = st.items.length ? String(st.items.length) : '';
    return $('#webBody');
  }

  function loading(host) {
    const body = shell(t('search.webSection'), t('search.webFetching', { host: host || '…' }));
    if (!body) return;
    body.innerHTML = `<div class="ws-loading"><span class="spinner"></span>
      <span>${esc(t('search.webFetching', { host: host || '…' }))}</span></div>`;
  }

  function cardBad(text, sub, extra) {
    const body = shell(t('search.webSection'), '');
    if (!body) return;
    body.innerHTML = `<div class="ws-card bad">
      <div class="ws-card-t">${esc(text)}</div>
      <div class="ws-card-s">${esc(sub || '')}</div>
      ${extra || ''}
    </div>`;
  }

  /* 搜索引擎结果页 → 站点入口列表 */
  function renderSerp(d) {
    st.kind = 'serp';
    st.items = d.items || [];
    const body = shell(t('search.webSection'),
      t('search.webSerpSub', { n: st.items.length, engine: engine() }));
    if (!body) return;

    if (!st.items.length) {
      body.innerHTML = `<div class="ws-card bad">
        <div class="ws-card-t">${esc(t('search.webNoResult'))}</div>
        <div class="ws-card-s">${esc(t('search.webNoResultHint'))}</div>
      </div>`;
      return;
    }
    body.innerHTML = `<div class="ws-list">${st.items.map((it, i) => `
      <div class="ws-row" data-wi="${i}">
        <div class="ws-row-main">
          <div class="ws-row-t">${esc(it.title)}</div>
          <div class="ws-row-s">${esc(it.host || hostOf(it.url))}</div>
        </div>
        <button class="btn sm" data-wopen="${i}">${esc(t('search.webOpen'))}</button>
      </div>`).join('')}</div>`;

    $$('[data-wopen]', body).forEach((b) => {
      b.addEventListener('click', () => {
        const it = st.items[Number(b.dataset.wopen)];
        if (it) WS.fetch(it.url);
      });
    });
    $$('.ws-row', body).forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-wopen]')) return;
        const it = st.items[Number(row.dataset.wi)];
        if (it) WS.fetch(it.url);
      });
    });
  }

  /* 目录页 → 直接可入架 */
  function renderToc(d) {
    st.kind = 'toc';
    st.items = [];
    const body = shell(t('search.webSection'),
      t('search.webTocSub', { n: d.chapters || 0, host: hostOf(d.url) }));
    if (!body) return;
    const sample = (d.sample || []).map((c) =>
      `<li>${esc(c.title)}</li>`).join('');
    body.innerHTML = `<div class="ws-card ok">
      <div class="ws-card-t">${esc(d.name || d.title || t('search.webTocTitle'))}</div>
      <div class="ws-card-s">${esc(t('search.webTocFound', { n: d.chapters || 0 }))}</div>
      <ul class="ws-toc">${sample}</ul>
      <div class="ws-card-a">
        <button class="btn primary sm" id="wsAdd">${esc(t('search.webAddShelf'))}</button>
        <button class="btn ghost sm" id="wsPurge">${esc(t('search.webOpenBrowser'))}</button>
      </div>
      <div class="ws-src">${esc(d.url)}</div>
    </div>`;
    const add = $('#wsAdd', body);
    if (add) add.addEventListener('click', () => addToShelf(d));
    const pb = $('#wsPurge', body);
    if (pb) pb.addEventListener('click', () => window.folio.openExternal(d.url));
  }

  /* 详情页 → 再跟一次目录，或直接入架（目录可后补） */
  function renderBook(d) {
    st.kind = 'book';
    st.items = [];
    const body = shell(t('search.webSection'), t('search.webBookSub', { host: hostOf(d.url) }));
    if (!body) return;
    body.innerHTML = `<div class="ws-card">
      <div class="ws-card-t">${esc(d.name || d.title || t('search.webBookTitle'))}</div>
      <div class="ws-card-s">${esc(t('search.webBookHint'))}</div>
      <div class="ws-card-a">
        <button class="btn primary sm" id="wsAdd">${esc(t('search.webAddShelf'))}</button>
        <button class="btn ghost sm" id="wsOpenPage">${esc(t('search.webOpenBrowser'))}</button>
      </div>
      <div class="ws-src">${esc(d.url)}</div>
    </div>`;
    const add = $('#wsAdd', body);
    if (add) add.addEventListener('click', () => addToShelf(d));
    const op = $('#wsOpenPage', body);
    if (op) op.addEventListener('click', () => window.folio.openExternal(d.url));
  }

  function renderContent(d) {
    st.kind = 'content';
    st.items = [];
    const body = shell(t('search.webSection'), t('search.webContentSub', { host: hostOf(d.url) }));
    if (!body) return;
    body.innerHTML = `<div class="ws-card">
      <div class="ws-card-t">${esc(d.name || d.title || t('search.webContentTitle'))}</div>
      <div class="ws-card-s">${esc(t('search.webContentFound', { n: d.words || 0 }))}</div>
      <div class="ws-card-a">
        <button class="btn primary sm" id="wsAdd">${esc(t('search.webAddShelf'))}</button>
        <button class="btn ghost sm" id="wsOpenPage">${esc(t('search.webOpenBrowser'))}</button>
      </div>
      <div class="ws-src">${esc(d.url)}</div>
    </div>`;
    const add = $('#wsAdd', body);
    if (add) add.addEventListener('click', () => addToShelf(d));
    const op = $('#wsOpenPage', body);
    if (op) op.addEventListener('click', () => window.folio.openExternal(d.url));
  }

  function renderBlocked(d) {
    cardBad(
      t('search.webBlocked'),
      d.error === 'cloudflare'
        ? t('search.webBlockedCf', { host: hostOf(d.url) })
        : t('search.webBlockedVerify', { host: hostOf(d.url) })
    );
  }

  function renderUnknown(d) {
    cardBad(t('search.webUnknown'), t('search.webUnknownHint'), `<div class="ws-src">${esc(d.url)}</div>`);
  }

  /**
   * 入架：把网页页面临时拼成一个书源，复用书源那套 link/sourceId 逻辑。
   * 这样「网页搜到的书」和「书源搜到的书」在书架里是同一类条目，
   * 换源、补目录、更新目录都能直接用。
   */
  async function addToShelf(d) {
    const name = d.name || d.title || hostOf(d.url) || t('search.webBookTitle');
    const srcName = hostOf(d.url) || 'web';
    UI.toast(t('search.webAdding', { name }));
    const made = await window.folio.webMakeSource({
      url: d.url, name: srcName,
      tocSel: d.tocSel || '', contentSel: d.contentSel || '',
    });
    if (!made || !made.ok) {
      UI.toast(t('msg.err', { msg: (made && made.error) || '' }), 'err');
      return;
    }
    const src = made.data.source;
    /*
     * 网页源先进书源库，否则入架后「来源书源」指向一个不存在的源，
     * 换源 / 补目录 / 更新目录都会找不到规则。
     * 入库写法对齐 sources.js 的导入路径：直接 push 进 index.sources
     * → saveNow → 清在线检索缓存 → 重渲染，没有单独的 saveSources IPC。
     *
     * 注意 src 已经是 normalizeSource 之后的**内部格式**，
     * 字段是 url / name / toc.list / chapter.content，
     * 不是 Legado 的 bookSourceUrl / ruleToc。
     */
    const srcUrl = String(src.url || '');
    const hit = (SRC.sources() || []).find((x) => String(x.url || '') === srcUrl);
    if (hit) {
      /* 同站已导入过：直接复用它，免得一个站点攒出十几条同源记录 */
      src.id = hit.id;
      src.name = hit.name || src.name;
    } else {
      const row = Object.assign({}, src, {
        id: 'src-web-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        group: t('search.webGroup'),
        enabled: true,
        addedAt: Date.now(),
      });
      if (!S.state.index.sources) S.state.index.sources = [];
      S.state.index.sources.push(row);
      S.saveNow();
      if (SRC.clearOnlineCache) SRC.clearOnlineCache();
      try { SRC.render(); } catch (_) {}
      try { App.refreshCounts(); } catch (_) {}
      src.id = row.id;
    }
    const book = {
      name, title: name, link: d.url,
      sourceName: src.name || srcName,
      sourceUrl: src.url || ('https://' + srcName),
      sourceId: src.id || '',
    };
    const nb = await window.SRC.addShelfWithoutToc(book, src, null, '');
    if (!nb) return;

    /* 目录页认出来了就顺手补一次正文，省得用户还要再点一次「补目录」 */
    if (d.tocSel && SRC.refillToc) {
      UI.toast(t('search.webAdding', { name }));
      const rr = await SRC.refillToc(nb.id);
      if (rr && rr.ok) {
        UI.toast(t('search.webAdded', { name: nb.title || name }));
        if (window.App && App.goto) App.goto('library');
        return;
      }
    }
    UI.toast(t('search.webAdded', { name: nb.title || name }));
    if (window.App && App.goto) App.goto('library');
  }
  WS.addToShelf = addToShelf;

  /* ---------- 抓取 ---------- */
  WS.fetch = async function (input, isBack) {
    const raw = String(input || '').trim();
    if (!raw) return;
    const url = isBack ? raw : resolveInput(raw);
    if (st.busy) return;

    /* 非返回动作要压栈，供「返回上一页」使用 */
    if (!isBack && st.lastUrl && st.lastUrl !== url) {
      st.stack.push(st.lastUrl);
      if (st.stack.length > 12) st.stack.shift();
    }
    st.busy = true;
    st.keyword = /^https?:/i.test(raw) ? '' : raw;
    loading(hostOf(url));

    let r;
    try {
      r = await window.folio.webFetch(url, { timeout: 18000 });
    } catch (e) {
      r = { ok: false, error: e.message || String(e) };
    }
    st.busy = false;

    if (!r || !r.ok) {
      cardBad(t('search.webOpenFail'), (r && r.error) || t('search.webNetErr'));
      return;
    }
    const d = r.data || {};
    st.url = d.url || url;
    st.lastUrl = st.url;

    if (d.kind === 'serp') return renderSerp(d);
    if (d.kind === 'toc') return renderToc(d);
    if (d.kind === 'book') return renderBook(d);
    if (d.kind === 'content') return renderContent(d);
    if (d.kind === 'blocked') return renderBlocked(d);
    return renderUnknown(d);
  };

  /** 由 app.js 的搜索主流程调用：关键词搜网页 */
  WS.search = function (kw) {
    const q = String(kw || '').trim();
    if (!q) return;
    st.stack = [];
    st.lastUrl = '';
    WS.fetch(q);
  };

  /* ---------- 初始化 ---------- */
  WS.init = function () {
    const sm = $('#searchMode');    if (sm) {
      sm.value = mode();
      sm.addEventListener('change', () => {
        S.state.settings.searchMode = sm.value === 'web' ? 'web' : 'src';
        S.saveSettings();
        WS.syncModeUI();
        /* 切到网页模式且已经有词，直接搜一次，省一次点击 */
        const kw = ($('#searchInput') || {}).value || '';
        if (sm.value === 'web' && kw.trim()) WS.search(kw);
        if (sm.value === 'src') {
          WS.hide();
          if (kw.trim() && window.SRC && SRC.searchOnline) SRC.searchOnline(kw, { force: true });
        }
      });
    }

    const eng = $('#webEngine');
    if (eng) {
      eng.addEventListener('change', () => {
        if (!S.state.settings.webSearch) S.state.settings.webSearch = {};
        S.state.settings.webSearch.engine = eng.value;
        S.saveSettings();
        const kw = ($('#searchInput') || {}).value || '';
        if (kw.trim() && mode() === 'web') WS.search(kw);
      });
    }

    /* 粘贴网址：优先读剪贴板，拿不到就让用户手动补到搜索框 */
    const paste = $('#webPaste');
    if (paste) {
      paste.addEventListener('click', async () => {
        let txt = '';
        try { txt = await navigator.clipboard.readText(); } catch (_) { txt = ''; }
        const inp = $('#searchInput');
        if (txt && /^https?:\/\//i.test(txt.trim())) {
          if (inp) inp.value = txt.trim();
          WS.fetch(txt.trim());
        } else {
          if (inp) { inp.value = ''; inp.focus(); }
          UI.toast(t('search.webPasteHint'), 'warn');
        }
      });
    }

    /* 嗅探本页：把当前输入框里的内容当网址抓一次并识别 */
    const sniff = $('#webSniff');
    if (sniff) {
      sniff.addEventListener('click', () => {
        const inp = $('#searchInput');
        const v = (inp && inp.value || '').trim();
        if (!v) { UI.toast(t('search.webPasteHint'), 'warn'); return; }
        WS.fetch(v);
      });
    }

    WS.syncModeUI();
  };

  window.WS = WS;
})();