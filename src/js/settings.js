/* Folio — 设置：语言、外观、阅读、壁纸、存储、关于 */
(function () {
  'use strict';
  const { $, $$, el, esc, t } = U;
  const SET = {};

  const ACCENTS = ['blue', 'graphite', 'teal', 'indigo', 'rose', 'amber'];

  /*
   * v1.9.0（#7）：设置项按二级分类归并。
   * 原来十几个分组一路平铺，找一项要滚很久；现在左侧选分类，右侧只显示该类的分组。
   * 一个分类可以包含多个 .set-group（例如「外观与阅读」含外观 / 阅读 / 壁纸三块）。
   */
  const SET_CATS = {
    general: ['general'],
    appearance: ['appearance', 'reading', 'wallpaper'],
    /* v1.17.2（#4）：备份管理并入「存储与缓存」，不再单独占一个一级分类 */
    storage: ['storage', 'download', 'backup'],
    platform: ['platform'],
    about: ['about'],
  };

  let setCat = 'general';

  function showSetCat(cat) {
    const groups = SET_CATS[cat] || ['general'];
    setCat = cat;
    $$('#setNav .sn-item').forEach((b) => b.classList.toggle('on', b.dataset.set === cat));
    $$('#setBody .set-group').forEach((g) => {
      g.classList.toggle('hide', !groups.includes(g.dataset.set));
    });
    /*
     * v1.10.0（#3）：一类下只有一个分组时，左侧分类名和右侧分组标题完全一样，
     * 屏幕上一左一右重复两遍同一个词。这类分组把自身 h3 藏起来，
     * 名字交给左侧导航承担；一个分类含多个分组时（外观与阅读、存储与缓存、
     * 备份与同步）各分组标题仍有区分作用，保留。
     */
    $$('#setBody .set-group').forEach((g) => {
      const solo = groups.length === 1 && groups[0] === g.dataset.set;
      g.classList.toggle('solo', solo);
    });
    const body = $('#setBody');
    if (body) body.scrollTop = 0;
    const host = $('#view-settings');
    if (host) host.scrollTop = 0;
  }
  SET.showSetCat = showSetCat;
  SET.groupOf = () => setCat;
  const ACCENT_COLOR = {
    blue: '#0071e3', graphite: '#636366', teal: '#0f9b8e',
    indigo: '#5a54d6', rose: '#d05070', amber: '#b8801a',
  };

  /* ================= 自定义字体 ================= */
  // 已导入字体以 @font-face 注入页面，登记到 RD.customFonts 供阅读器使用
  let fontsCache = [];

  function fontFaceStyle() {
    let node = $('#fontFaces');
    if (!node) {
      node = document.createElement('style');
      node.id = 'fontFaces';
      document.head.appendChild(node);
    }
    return node;
  }

  function applyFontFaces(list) {
    const css = list.map((f) => `@font-face{
  font-family:"${f.family}";
  src:url("${f.url}");
  font-display:swap;
}`).join('\n');
    fontFaceStyle().textContent = css;
    if (window.RD && window.RD.setFontList) window.RD.setFontList(list);
  }

  async function loadFonts() {
    const r = await window.folio.listFonts();
    const list = (r && r.ok ? r.data : []).map((f) => ({
      rel: f.rel,
      url: f.url,
      // 主进程已记录原始文件名与稳定族名，直接沿用
      name: f.name || f.rel.split('/').pop(),
      family: f.family || 'FolioFont_' + String(f.rel).replace(/[^a-z0-9]/gi, ''),
      size: f.size || 0,
    }));
    fontsCache = list;
    applyFontFaces(list);
    // 族名漂移时把已选字体映射回来，避免导入后阅读器字体静默失效
    const st = S.state.settings;
    if (st.readerFont && st.readerFont.indexOf('FolioFont_') === 0 && !list.some((f) => f.family === st.readerFont)) {
      st.readerFont = 'serif';
    }
    if (window.RD && window.RD.setFontList) window.RD.setFontList(list);
    return list;
  }

  function renderFontOptions() {
    const st = S.state.settings;
    const sel = $('#fontSel');
    if (!sel) return;
    /*
     * v1.8.0：字体下拉分两组。
     * 第一组是随软件内嵌的开源 / 免费商用字体（同安装包分发，跨平台字形一致），
     * 第二组是系统衬线 / 无衬线 / 楷体兜底，最后是用户自己导入的字体。
     * 内置字体排在前面并用 optgroup 标注来源，用户一眼能看出哪些不用另外装。
     */
    const builtinSys = [
      ['serif', t('font.sys.serif')], ['sans', t('font.sys.sans')], ['kai', t('font.sys.kai')],
    ];
    const builtinList = (window.FOLIO_FONTS ? FOLIO_FONTS.BUILTIN : []);
    let html = '';
    if (builtinList.length) {
      html += `<optgroup label="${esc(t('font.group.builtin'))}">` +
        builtinList.map((f) => `<option value="${f.key}">${esc(t(f.name))}</option>`).join('') +
        '</optgroup>';
    }
    html += `<optgroup label="${esc(t('font.group.system'))}">` +
      builtinSys.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('') +
      '</optgroup>';
    if (fontsCache.length) {
      html += `<optgroup label="${esc(t('font.group.custom'))}">` +
        fontsCache.map((f) => `<option value="${f.family}">${esc(f.name)}</option>`).join('') +
        '</optgroup>';
    }
    sel.innerHTML = html;

    // 已选字体若已不存在，回退到内置默认字体（思源黑体）
    const fallback = (window.FOLIO_FONTS && FOLIO_FONTS.DEFAULT) || 'serif';
    const ok = builtinSys.some(([v]) => v === st.readerFont) ||
      builtinList.some((f) => f.key === st.readerFont) ||
      fontsCache.some((f) => f.family === st.readerFont);
    if (!ok) st.readerFont = fallback;
    sel.value = st.readerFont;

    // 字体列表：内置字体只展示不可删，导入字体保留删除按钮
    const box = $('#fontList');
    if (box) {
      const builtinCards = builtinList.map((f) => `
        <div class="font-item builtin" data-key="${esc(f.key)}">
          <span class="fi-name" style="font-family:'${esc(f.family)}'">${esc(t(f.name))}</span>
          <span class="fi-sample" style="font-family:'${esc(f.family)}'">Aa 你好 123</span>
          <span class="fi-tag">${esc(t('font.builtinTag'))}</span>
        </div>`).join('');
      const customCards = fontsCache.map((f) => `
        <div class="font-item" data-rel="${esc(f.rel)}">
          <span class="fi-name" style="font-family:'${esc(f.family)}'">${esc(f.name)}</span>
          <span class="fi-sample" style="font-family:'${esc(f.family)}'">Aa 你好 123</span>
          <button class="icon-btn fi-del" data-del="${esc(f.rel)}" title="${esc(t('shelf.menu.delete'))}">${ICON.trash}</button>
        </div>`).join('');
      const custom = customCards || `<div class="font-empty">${esc(t('set.font.empty'))}</div>`;
      box.innerHTML = builtinCards + custom;

      $$('#fontList [data-del]').forEach((b) => b.addEventListener('click', async (e) => {
        e.stopPropagation();
        const okDel = await UI.confirm(t('set.font.confirmDelete'));
        if (!okDel) return;
        const r = await window.folio.deleteFont(b.dataset.del);
        if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
        await loadFonts();
        renderFontOptions();
        if (window.RD && window.RD.refreshFonts) window.RD.refreshFonts();
        UI.toast(t('set.font.deleted'));
      }));
    }

    /*
     * v1.9.0（#13）：阅读器浮层的字体选项改为下拉。
     * 原来这里是三组并排按钮（内置 / 系统 / 自定义），字体一多就挤成好几行，
     * 把浮层顶得很长。现在复用设置页那套 optgroup 分组，只填一个 select。
     */
    const rdSel = $('#rdFontSel');
    if (rdSel) {
      const groups = [];
      if (builtinList.length) {
        groups.push([t('font.group.builtin'),
          builtinList.map((f) => [f.key, t(f.name)])]);
      }
      groups.push([t('font.group.system'), builtinSys.map(([v, l]) => [v, l])]);
      if (fontsCache.length) {
        groups.push([t('font.group.custom'),
          fontsCache.map((f) => [f.family, f.name])]);
      }
      rdSel.innerHTML = groups.map(([label, items]) =>
        `<optgroup label="${esc(label)}">` +
        items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('') +
        '</optgroup>').join('');
      // 当前值若已被删除，落到内置默认，避免下拉显示成空白
      const known = groups.some(([, items]) => items.some(([v]) => v === st.readerFont));
      if (!known) st.readerFont = fallback;
      rdSel.value = st.readerFont;

      /*
       * v1.19.3（#5）：change 只绑一次。
       * 旧实现每次 renderFontOptions() 都 addEventListener，设置页开关一次 /
       * 导入字体一次就多叠一层监听，同一次改字体被重复写入与保存。
       * 用 dataset 标记幂等绑定，避免重复挂载。
       */
      if (!rdSel.dataset.folioBound) {
        rdSel.dataset.folioBound = '1';
        rdSel.addEventListener('change', () => {
          st.readerFont = rdSel.value;
          S.saveSettings();
          if (window.RD) {
            if (RD.applyStyle) RD.applyStyle();
            if (RD.syncFontSel) RD.syncFontSel();
          }
        });
      }
    }
  }

  SET.loadFonts = loadFonts;
  SET.renderFontOptions = renderFontOptions;
  SET.fonts = () => fontsCache;

  SET.applyTheme = function () {
    const st = S.state.settings;
    const dark = st.theme === 'dark' ||
      (st.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.accent = st.accent || 'blue';
    $('#app').classList.toggle('dense', st.density === 'compact');
    window.folio.setTheme(st.theme === 'system' ? 'system' : st.theme);
    applyWallpaper(dark);
    applyEyeCare();
  };

  /* ---------------- 护眼模式 ---------------- */
  function applyEyeCare() {
    const st = S.state.settings;
    let layer = document.getElementById('eyeLayer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'eyeLayer';
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9990;opacity:0;transition:opacity .35s ease;mix-blend-mode:multiply';
      document.body.appendChild(layer);
    }
    if (st.eyeCare) {
      const w = st.eyeCareWarmth || 55;
      const alpha = 0.04 + (w / 100) * 0.14;
      layer.style.background = `linear-gradient(180deg, rgba(255,186,96,${alpha}), rgba(255,164,60,${alpha * 1.1}))`;
      layer.style.opacity = '1';
    } else {
      layer.style.opacity = '0';
    }
  }

  /* ---------------- 壁纸 ---------------- */
  /** 壁纸是否有效：只认磁盘上真实存在的文件，避免 1×1 base64 残留被拉伸成整屏色块 */
  function wallpaperSrc(wp) {
    const rel = String((wp && wp.rel) || '').trim().replace(/\\/g, '/');
    if (!rel) return '';
    return 'folio-file:///' + encodeURI(rel);
  }

  function applyWallpaper(dark) {
    const st = S.state.settings;
    const wp = st.wallpaper || {};
    const box = $('#wallpaper');
    const img = $('#wpImg');
    const scrim = $('#wpScrim');

    const src = wallpaperSrc(wp);
    if (!src) {
      box.classList.remove('on');
      img.style.backgroundImage = 'none';
      scrim.style.opacity = '0';
      document.body.classList.remove('has-wp');
      const root = document.documentElement.style;
      root.removeProperty('--sidebar');
      root.removeProperty('--toolbar');
      root.removeProperty('--panel');
      root.removeProperty('--card-veil');
      return;
    }
    box.classList.add('on');
    document.body.classList.add('has-wp');
    const cfg = dark ? (wp.dark || {}) : (wp.light || {});
    const clarity = cfg.clarity == null ? 100 : cfg.clarity;
    const blur = cfg.blur || 0;
    const dim = cfg.dim == null ? 40 : cfg.dim;

    img.style.backgroundImage = `url("${src}")`;
    const fit = wp.fit || 'cover';
    img.style.backgroundSize = fit === 'cover' ? 'cover' : fit === 'contain' ? 'contain' : 'auto';
    // 清晰度：低清晰度 → 降低对比/提升模糊 + 轻微降饱和
    const clarityBlur = (100 - clarity) / 100 * 2.2;
    const sat = 0.55 + clarity / 100 * 0.45;
    img.style.filter = `blur(${(blur + clarityBlur).toFixed(2)}px) saturate(${sat.toFixed(2)})`;
    scrim.style.background = dark ? '#0e0e10' : '#f2f2f4';
    scrim.style.opacity = String(dim / 100);
    // 面板半透明让壁纸透出来：遮罩越浓，面板越不透明以保住文字可读性
    const d = dim / 100;
    document.documentElement.style.setProperty('--sidebar', dark
      ? `rgba(28,28,30,${(0.34 + d * 0.46).toFixed(2)})`
      : `rgba(255,255,255,${(0.42 + d * 0.42).toFixed(2)})`);
    document.documentElement.style.setProperty('--toolbar', dark
      ? `rgba(22,22,24,${(0.36 + d * 0.42).toFixed(2)})`
      : `rgba(255,255,255,${(0.45 + d * 0.4).toFixed(2)})`);
    document.documentElement.style.setProperty('--panel', dark
      ? `rgba(30,30,33,${(0.46 + d * 0.42).toFixed(2)})`
      : `rgba(255,255,255,${(0.62 + d * 0.3).toFixed(2)})`);
    // 卡片文字衬底：随遮罩浓度一起加深，保证任何壁纸下文字都能读清
    document.documentElement.style.setProperty('--card-veil', dark
      ? `rgba(20,20,23,${(0.58 + d * 0.24).toFixed(2)})`
      : `rgba(255,255,255,${(0.72 + d * 0.16).toFixed(2)})`);
  }
  SET.applyWallpaper = applyWallpaper;

  function refreshWallpaperUI() {
    const st = S.state.settings;
    const wp = st.wallpaper || {};
    const dark = document.documentElement.dataset.theme === 'dark';
    const src = wallpaperSrc(wp);
    const has = !!src;

    $('#wpThumb').classList.toggle('has-img', has);
    $('#wpThumbLabel').textContent = has ? '' : t('set.wallpaper.none');
    $('#wpThumbInner').style.backgroundImage = has ? `url("${src}")` : 'none';
    $('#wpName').textContent = has ? t('set.wallpaper.active', { name: wp.name || '—' }) : t('set.wallpaper.none');

    // 未设置壁纸时，"移除壁纸"与适配/清晰度控件都没有意义，统一禁用
    $('#wpClear').disabled = !has;
    $('#wpCard').classList.toggle('no-wp', !has);
    $$('#wpCard input[type="range"], #wpFitSeg button').forEach((n) => { n.disabled = !has; });

    $$('#wpFitSeg button').forEach((b) => b.classList.toggle('on', b.dataset.fit === (wp.fit || 'cover')));
    const cfg = dark ? (wp.dark || {}) : (wp.light || {});
    const c = dark ? $('#wpDarkClarity') : $('#wpLightClarity');
    c.value = cfg.clarity == null ? 100 : cfg.clarity;
    $(dark ? '#wpDarkClarityVal' : '#wpLightClarityVal').textContent = c.value;
    const b = dark ? $('#wpDarkBlur') : $('#wpLightBlur');
    b.value = cfg.blur || 0;
    $(dark ? '#wpDarkBlurVal' : '#wpLightBlurVal').textContent = b.value;
    const d = dark ? $('#wpDarkDim') : $('#wpLightDim');
    d.value = cfg.dim == null ? 40 : cfg.dim;
    $(dark ? '#wpDarkDimVal' : '#wpLightDimVal').textContent = d.value;

    // 同时把另一模式的值也刷上（便于切换前后都准确）
    $$('#wpLightClarity, #wpDarkClarity, #wpLightBlur, #wpDarkBlur, #wpLightDim, #wpDarkDim').forEach((inp) => {
      const mode = inp.id.includes('Light') ? 'light' : 'dark';
      const field = inp.id.includes('Clarity') ? 'clarity' : inp.id.includes('Blur') ? 'blur' : 'dim';
      const v = (wp[mode] || {})[field];
      if (v != null) inp.value = v;
      const lab = document.getElementById(inp.id + 'Val');
      if (lab) lab.textContent = inp.value;
    });
  }

  /* ---------------- 渲染 ---------------- */
  SET.render = function () {
    const st = S.state.settings;

    // 语言
    const lg = $('#langGrid');
    lg.innerHTML = window.I18N.LANGS.map((l) => `
      <div class="lang-cell ${l.code === st.language ? 'on' : ''}" data-lang="${l.code}">
        <div class="gl">${esc(l.short)}</div>
        <div class="nm">${esc(l.label)}</div>
      </div>`).join('');
    $$('#langGrid .lang-cell').forEach((n) => n.addEventListener('click', () => {
      App.setLanguage(n.dataset.lang);
    }));
    $('#curLang').textContent = t('lang.' + st.language);

    // 主题 / 密度
    $('#themeSel').value = st.theme;
    $('#densitySel').value = st.density;
    renderFontOptions();

    // accent
    const row = $('#accentRow');
    row.innerHTML = ACCENTS.map((a) => `<div class="sw ${a === st.accent ? 'on' : ''}" data-accent="${a}"
      style="background:${ACCENT_COLOR[a]};color:${ACCENT_COLOR[a]}" title="${a}"></div>`).join('');
    $$('#accentRow .sw').forEach((n) => n.addEventListener('click', () => {
      st.accent = n.dataset.accent;
      $$('#accentRow .sw').forEach((x) => x.classList.toggle('on', x === n));
      SET.applyTheme(); S.saveSettings();
    }));

    // 护眼
    $('#eyeCareSw').classList.toggle('on', st.eyeCare);
    $('#eyeCareWarm').value = st.eyeCareWarmth;
    $('#eyeCareWarmVal').textContent = st.eyeCareWarmth;

    // 阅读
    $('#fontSizeRng').value = st.fontSize;
    $('#fontSizeVal').textContent = st.fontSize;
    $('#lineHeightRng').value = st.lineHeight;
    $('#lineHeightVal').textContent = (st.lineHeight / 100).toFixed(2);
    $('#marginRng').value = st.pageMargin;
    $('#marginVal').textContent = st.pageMargin;
    // v1.8.0：久读提醒
    if (window.REST) REST.sync();

    refreshWallpaperUI();
    refreshStorage();
    refreshDownload();
    refreshCache();
    refreshBackups();
    refreshWebdav();
    refreshAbout();
  };

  /* ================= v1.4.0 下载与缓存管理 ================= */
  let cacheCache = null;

  function dlDir() {
    const st = S.state.settings;
    if (!st.download || typeof st.download !== 'object') st.download = { dir: '', concurrency: 4 };
    return st.download;
  }

  async function refreshDownload() {
    const d = dlDir();
    const sys = S.state.sys || {};
    const shown = d.dir || (sys.downloads || '') || '—';
    $('#dlDirText').textContent = shown;
    $('#dlDirText').title = shown;
    $('#dlDirReset').disabled = !d.dir;
    const rng = $('#dlConcurrency');
    rng.value = d.concurrency || 4;
    $('#dlConcurrencyVal').textContent = rng.value;
  }

  async function refreshCache() {
    const r = await window.folio.cacheStats();
    if (!r.ok) return;
    cacheCache = r.data;
    const LABEL = {
      tmp: 'set.cache.tmp', comics: 'set.cache.comics', avatars: 'set.cache.thumbs',
      books: 'set.cache.books', covers: 'set.cache.covers', audio: 'set.cache.audio',
      text: 'set.cache.text', fonts: 'set.cache.fonts', wallpapers: 'set.cache.wallpapers',
    };
    const ORDER = ['tmp', 'comics', 'avatars', 'covers', 'books', 'text', 'audio', 'fonts', 'wallpapers'];
    const parts = r.data.parts || {};
    $('#cacheGrid').innerHTML = ORDER.filter((k) => LABEL[k]).map((k) => {
      const v = parts[k] || { bytes: 0, files: 0 };
      /*
       * v1.14.0（#1）：可清理范围扩大到壁纸。
       * 以前只有 tmp / comics / avatars 三块能点，壁纸那块明明占了 12MB、
       * 117 个文件，却既不可点、也没有任何入口 —— 用户在截图里圈出来的就是这个。
       */
      const clearable = k === 'tmp' || k === 'comics' || k === 'avatars' || k === 'wallpapers';
      /* 占着空间才有「可清理」的意义，0 字节的卡片点了也是白点 */
      const showClear = clearable && (v.bytes || 0) > 0;
      return `<div class="cache-cell" data-kind="${k}" ${showClear ? 'data-clearable="1"' : ''}>
        <div class="ck">${esc(t(LABEL[k]))}</div>
        <div class="cv">${esc(U.fmtBytes(v.bytes || 0))}</div>
        <div class="cf">${v.files || 0} ${esc(t('set.filesShort'))}${showClear ? ' · ' + esc(t('set.clearable')) : ''}</div>
      </div>`;
    }).join('');
    $('#cacheTotalText').textContent = t('set.cacheTotal', {
      size: U.fmtBytes((r.data.total && r.data.total.total) || 0),
      files: (r.data.total && r.data.total.files) || 0,
    });

    /*
     * v1.10.0（#1）：孤儿文件提示。
     * 「清理缓存」以前清完占用不变，是因为还有一批索引已经不引用的文件
     * 留在 books / covers / audio / text / comics 里，谁都不认领、也没人删。
     * 这里把它们单独列出来，并给一个明确的回收入口。
     */
    const orph = r.data.orphans || { bytes: 0, files: 0 };
    const orphBox = $('#cacheOrphan');
    if (orphBox) {
      const has = (orph.bytes || 0) > 0 || (orph.files || 0) > 0;
      orphBox.classList.toggle('hide', !has);
      if (has) {
        orphBox.innerHTML = `
          <span class="co-ic">${ICON.trash || ''}</span>
          <span class="co-t">${esc(t('set.orphanFound', {
            size: U.fmtBytes(orph.bytes || 0), n: orph.files || 0,
          }))}</span>
          <div class="tb-spacer"></div>
          <button class="btn ghost sm" id="cacheOrphanGo">${esc(t('set.orphanClear'))}</button>`;
        const go = $('#cacheOrphanGo');
        if (go) {
          go.addEventListener('click', async () => {
            const ok = await UI.confirm(t('set.orphanConfirm', {
              size: U.fmtBytes(orph.bytes || 0), n: orph.files || 0,
            }), { ok: t('set.orphanClear') });
            if (!ok) return;
            const pr = await window.folio.purgeOrphans();
            if (pr.ok) {
              UI.toast(t('set.orphanDone', { size: U.fmtBytes(pr.data.bytes || 0) }));
              refreshCache(); refreshStorage();
            } else UI.toast(t('msg.err', { msg: pr.error }), 'err');
          });
        }
      } else {
        orphBox.innerHTML = '';
      }
    }

    $$('#cacheGrid [data-clearable]').forEach((n) => {
      n.addEventListener('click', async () => {
        const kind = n.dataset.kind;
        const ok = await UI.confirm(t('set.cacheClearConfirm', { name: t(LABEL[kind] || kind) }));
        if (!ok) return;
        const cr = await window.folio.clearCache([kind]);
        if (!cr.ok) { UI.toast(t('msg.err', { msg: cr.error }), 'err'); return; }
        /*
         * v1.14.0（#1）：清了壁纸就把设置里的 rel 一起抹掉。
         * 否则设置还指着一个已经不存在的文件 —— 缩略图空白、
         * 「移除壁纸」按钮却还是可用态，看着像坏了。
         */
        if (cr.data && cr.data.wallCleared) {
          st().wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
          S.saveSettings();
          SET.applyTheme();
          refreshWallpaperUI();
        }
        UI.toast(t('set.cacheCleared', { size: U.fmtBytes(cr.data.bytes || 0) }));
        refreshCache(); refreshStorage();
      });
    });
  }

  /* ================= v1.4.0 备份管理 ================= */
  async function refreshBackups() {
    const r = await window.folio.listBackups();
    const box = $('#bakList');
    if (!r.ok) { box.innerHTML = `<div class="bak-empty">${esc(r.error)}</div>`; return; }
    const list = r.data || [];
    if (!list.length) {
      box.innerHTML = `<div class="bak-empty">${esc(t('set.backupEmpty'))}</div>`;
      return;
    }
    box.innerHTML = list.map((b) => `
      <div class="bak-row" data-name="${esc(b.name)}">
        <div class="bi">${ICON.check}</div>
        <div class="bm">
          <div class="bn">${esc(b.name)}</div>
          <div class="bs">${esc(U.fmtBytes(b.bytes))} · ${esc(U.fmtDate ? U.fmtDate(b.createdAt) : new Date(b.createdAt).toLocaleString())}</div>
        </div>
        <button class="btn ghost sm" data-restore="1">${esc(t('set.backupRestore'))}</button>
        <button class="icon-btn" data-delbak="1" title="${esc(t('shelf.menu.delete'))}">${ICON.trash}</button>
      </div>`).join('');

    $$('#bakList [data-restore]').forEach((n) => n.addEventListener('click', async (e) => {
      const row = e.target.closest('.bak-row');
      const name = row.dataset.name;
      const ok = await UI.confirm(t('set.backupRestoreConfirm', { name }));
      if (!ok) return;
      const rr = await window.folio.restoreBackup(name);
      if (!rr.ok) { UI.toast(t('msg.err', { msg: rr.error }), 'err'); return; }
      UI.toast(t('set.backupRestored', { n: (rr.data && rr.data.restored) || 0 }));
      setTimeout(() => location.reload(), 700);
    }));
    $$('#bakList [data-delbak]').forEach((n) => n.addEventListener('click', async (e) => {
      const row = e.target.closest('.bak-row');
      const name = row.dataset.name;
      const ok = await UI.confirm(t('set.backupDeleteConfirm', { name }));
      if (!ok) return;
      await window.folio.deleteBackup(name);
      refreshBackups();
    }));
  }

  /* ================= v1.4.0 WebDAV ================= */
  function wdCfg() {
    const st = S.state.settings;
    if (!st.webdav || typeof st.webdav !== 'object') {
      st.webdav = { url: '', user: '', pass: '', dir: '/Folio', auto: false, lastSyncAt: 0 };
    }
    return st.webdav;
  }

  function wdReadForm() {
    const c = wdCfg();
    c.url = $('#wdUrl').value.trim();
    c.user = $('#wdUser').value.trim();
    c.pass = $('#wdPass').value;
    c.dir = $('#wdDir').value.trim() || '/Folio';
    S.saveSettings();
    return c;
  }

  function wdState(msg, kind) {
    const n = $('#wdState');
    if (!n) return;
    n.textContent = msg || '—';
    n.style.color = kind === 'err' ? '#d93025' : (kind === 'ok' ? 'var(--accent)' : '');
  }

  async function refreshWebdav() {
    const c = wdCfg();
    $('#wdUrl').value = c.url || '';
    $('#wdUser').value = c.user || '';
    $('#wdPass').value = c.pass || '';
    $('#wdDir').value = c.dir || '/Folio';
    $('#wdAuto').classList.toggle('on', !!c.auto);
    if (c.lastSyncAt) {
      wdState(t('set.webdavLastSync', {
        time: new Date(c.lastSyncAt).toLocaleString(),
      }), 'ok');
    } else if (!c.url) {
      wdState(t('set.webdavNotConfigured'));
    } else {
      wdState(t('set.webdavConfigured'));
    }
    // 远端列表：未配置时只显示提示，避免无谓请求
    const box = $('#wdList');
    if (!c.url) {
      box.innerHTML = `<div class="bak-empty">${esc(t('set.webdavNotConfigured'))}</div>`;
    }
  }

  async function wdLoadRemote() {
    const c = wdReadForm();
    if (!c.url) { UI.toast(t('set.webdavNotConfigured'), 'err'); return; }
    const box = $('#wdList');
    box.innerHTML = `<div class="bak-empty"><span class="spinner"></span></div>`;
    const r = await window.folio.webdavList(c);
    if (!r.ok) {
      box.innerHTML = `<div class="bak-empty">${esc(r.error || '—')}</div>`;
      wdState(t('set.webdavFail', { msg: r.error || '' }), 'err');
      return;
    }
    const list = (r.data || []).filter((x) => /\.zip$/i.test(x.name));
    if (!list.length) {
      box.innerHTML = `<div class="bak-empty">${esc(t('set.webdavEmpty'))}</div>`;
      wdState(t('set.webdavOk'), 'ok');
      return;
    }
    box.innerHTML = list.map((b) => `
      <div class="bak-row" data-name="${esc(b.name)}">
        <div class="bi">${ICON.globe}</div>
        <div class="bm">
          <div class="bn">${esc(b.name)}</div>
          <div class="bs">${esc(U.fmtBytes(b.bytes))} · ${esc(b.modified || '')}</div>
        </div>
        <button class="btn ghost sm" data-pull="1">${esc(t('set.webdavPull'))}</button>
        <button class="icon-btn" data-rmremote="1" title="${esc(t('shelf.menu.delete'))}">${ICON.trash}</button>
      </div>`).join('');
    wdState(t('set.webdavOk'), 'ok');

    $$('#wdList [data-pull]').forEach((n) => n.addEventListener('click', async (e) => {
      const name = e.target.closest('.bak-row').dataset.name;
      const ok = await UI.confirm(t('set.webdavPullConfirm', { name }));
      if (!ok) return;
      const rr = await window.folio.webdavDownload(c, name);
      if (!rr.ok) { UI.toast(t('msg.err', { msg: rr.error }), 'err'); return; }
      UI.toast(t('set.webdavPulled', { name }));
      refreshBackups();
    }));
    $$('#wdList [data-rmremote]').forEach((n) => n.addEventListener('click', async (e) => {
      const name = e.target.closest('.bak-row').dataset.name;
      const ok = await UI.confirm(t('set.webdavRemoveConfirm', { name }));
      if (!ok) return;
      const rr = await window.folio.webdavRemove(c, name);
      if (!rr.ok) { UI.toast(t('msg.err', { msg: rr.error }), 'err'); return; }
      wdLoadRemote();
    }));
  }

  async function refreshStorage() {
    const r = await window.folio.diskUsage();
    if (r.ok) {
      $('#usageText').textContent = `${U.fmtBytes(r.data.total)} · ${t('set.files', { n: r.data.files })}`;
      /*
       * v1.9.0（#14）：本地存储展示从侧栏左下移到首页，
       * 这里顺手把结果广播出去，首页与设置页共用同一次统计。
       */
      S.state.storageUsage = { total: r.data.total, files: r.data.files };
      if (window.HOME && HOME.setStorage) HOME.setStorage(S.state.storageUsage);
    }
  }

  async function refreshAbout() {
    const sys = S.state.sys;
    $('#dataRoot').textContent = sys.dataRoot || '—';
    /* v1.19.0（#5）：资料库若迁到自定义位置，显示「恢复默认」入口 */
    try {
      const loc = await window.folio.dataLocation();
      if (loc && loc.ok && loc.data) {
        $('#dataRoot').textContent = loc.data.current || sys.dataRoot || '—';
        const reset = $('#btnResetRoot');
        if (reset) reset.classList.toggle('hide', !loc.data.isCustom);
      }
    } catch (_) { /* 取不到就维持 sys.dataRoot */ }
    $('#aboutVer').textContent = 'v' + (sys.version || '1.4.0');
    const rows = [
      ['set.version', 'v' + (sys.version || '1.4.0')],
      ['set.platform', `${sys.platform === 'darwin' ? 'macOS' : 'Windows'} · ${sys.arch}`],
      ['set.backend', t('set.backend.local')],
      ['set.engine', `Electron ${sys.electron || '—'}`],
      ['set.channel', t('set.channel.stable')],
      ['set.cores', String(sys.cpus || '—')],
    ];
    $('#aboutMeta').innerHTML = rows.map(([k, v], i) => `
      <div class="am-cell">
        <div class="k">${esc(t(k))}</div>
        <div class="v ${i === 2 ? 'mono' : ''}">${esc(v)}</div>
      </div>`).join('') + `
      <div class="am-cell" style="grid-column:1 / -1">
        <div class="k">Chromium</div>
        <div class="v mono">${esc(sys.chrome || '—')} · Node ${esc(sys.node || '—')}</div>
      </div>`;
  }

  /* ---------------- 事件绑定 ---------------- */
  SET.init = function () {
    const st = () => S.state.settings;

    /* v1.9.0（#7）：设置页二级分类导航 */
    $$('#setNav .sn-item').forEach((b) => b.addEventListener('click', () => showSetCat(b.dataset.set)));
    showSetCat('general');

    $('#themeSel').addEventListener('change', (e) => {
      st().theme = e.target.value;
      SET.applyTheme(); S.saveSettings(); refreshWallpaperUI();
    });
    $('#densitySel').addEventListener('change', (e) => {
      st().density = e.target.value;
      SET.applyTheme(); S.saveSettings();
    });
    $('#fontSel').addEventListener('change', (e) => {
      st().readerFont = e.target.value; S.saveSettings();
      if (window.RD && window.RD.applyStyle) window.RD.applyStyle();
    });

    $('#fontImport').addEventListener('click', async () => {
      const files = await window.folio.pickFiles({
        title: t('set.font.import'), multiple: true,
        filters: [{ name: 'Fonts', extensions: ['ttf', 'otf', 'ttc', 'woff', 'woff2'] }],
      });
      if (!files || !files.length) return;
      const added = [];
      for (const f of files) {
        const r = await window.folio.importFont(f);
        if (r.ok) added.push(r.data.name);
        else UI.toast(t('msg.err', { msg: r.error }), 'err');
      }
      if (added.length) {
        await loadFonts();
        renderFontOptions();
        UI.toast(t('set.font.imported', { n: added.length }));
      }
    });

    $('#eyeCareSw').addEventListener('click', () => {
      st().eyeCare = !st().eyeCare;
      $('#eyeCareSw').classList.toggle('on', st().eyeCare);
      applyEyeCare(); S.saveSettings();
    });
    /*
     * v1.8.0：长时间阅读提醒
     * v1.12.0（#3）：默认值与旧字段一并受理。
     * 老版本的 settings.readerBreak 是 { enabled, interval }，
     * interval 是单一阈值（默认 45）。升级后要把它迁到两条新线里：
     * 阅读沿用旧值，听书按 60 分钟封顶 —— 旧值最大 90，对耳朵太长了。
     */
    const brkCfg = () => {
      const s = S.state.settings;
      let c = s.readerBreak;
      if (!c || typeof c !== 'object') c = s.readerBreak = {};
      if (typeof c.enabled !== 'boolean') c.enabled = false;
      /* 旧字段迁移：只做一次，迁完把 interval 抹掉 */
      if (c.interval != null && c.eyeInterval == null) {
        const old = Number(c.interval);
        c.eyeInterval = Math.max(1, Number.isFinite(old) && old > 0 ? old : 20);
        c.earInterval = Math.min(60, Math.max(1, c.eyeInterval));
        delete c.interval;
      }
      if (c.eyeInterval == null) c.eyeInterval = 20;
      /*
       * 护耳这条上限 60 分钟 —— 60-60 原则里「连续不超过 60 分钟」是硬要求。
       * 不管值来自旧字段迁移还是设置里改过，出口统一压一次上限，
       * 避免界面先同步成 90、实际却按 60 生效这种前后不一致。
       */
      if (c.earInterval == null) c.earInterval = 60;
      else c.earInterval = Math.min(60, Math.max(1, Number(c.earInterval) || 60));
      return c;
    };
    brkCfg();
    $('#brkSw').addEventListener('click', () => {
      const c = brkCfg();
      c.enabled = !c.enabled;
      $('#brkSw').classList.toggle('on', c.enabled);
      S.saveSettings();
      if (window.REST) { REST.reset(); REST.sync(); }
    });
    const eyeSel = $('#brkEyeInterval');
    if (eyeSel) {
      eyeSel.addEventListener('change', (e) => {
        if (window.REST) REST.setInterval('eye', e.target.value);
        else { brkCfg().eyeInterval = Number(e.target.value); S.saveSettings(); }
      });
    }
    const earSel = $('#brkEarInterval');
    if (earSel) {
      earSel.addEventListener('change', (e) => {
        if (window.REST) REST.setInterval('ear', e.target.value);
        else { brkCfg().earInterval = Number(e.target.value); S.saveSettings(); }
      });
    }

    $('#eyeCareWarm').addEventListener('input', (e) => {
      st().eyeCareWarmth = Number(e.target.value);
      $('#eyeCareWarmVal').textContent = e.target.value;
      applyEyeCare(); S.saveSettings();
    });

    $('#fontSizeRng').addEventListener('input', (e) => {
      st().fontSize = Number(e.target.value);
      $('#fontSizeVal').textContent = e.target.value;
      S.saveSettings();
    });
    $('#lineHeightRng').addEventListener('input', (e) => {
      st().lineHeight = Number(e.target.value);
      $('#lineHeightVal').textContent = (e.target.value / 100).toFixed(2);
      S.saveSettings();
    });
    $('#marginRng').addEventListener('input', (e) => {
      st().pageMargin = Number(e.target.value);
      $('#marginVal').textContent = e.target.value;
      S.saveSettings();
    });

    /* 壁纸 */
    $('#wpPick').addEventListener('click', async () => {
      const files = await window.folio.pickFiles({
        title: t('set.wallpaper.pick'), multiple: false,
        filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'heic'] }],
      });
      if (!files || !files.length) return;
      const r = await window.folio.importWallpaper(files[0]);
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
      st().wallpaper.rel = r.data.rel;
      st().wallpaper.name = r.data.name;
      st().wallpaper.dataUrl = '';
      S.saveSettings();
      SET.applyTheme();
      refreshWallpaperUI();
      UI.toast(t('set.wallpaper.active', { name: r.data.name }));
    });

    $('#wpClear').addEventListener('click', async () => {
      /*
       * v1.14.0（#1）：以前这里只把 settings.wallpaper 重置成默认值，
       * 磁盘上的文件原地不动 —— 用户点了「移除壁纸」、界面也清空了，
       * 但缓存分区里的占用一分没少，时间一长就攒成 12MB / 117 个文件。
       * 现在真的删，删完顺手刷新缓存卡片。
       */
      const rel = st().wallpaper.rel || '';
      st().wallpaper = Object.assign({}, window.S.DEFAULT_SETTINGS.wallpaper);
      S.saveSettings();
      SET.applyTheme();
      refreshWallpaperUI();
      let freed = 0;
      try {
        const r = await window.folio.removeWallpaper(rel);
        if (r && r.ok) freed = (r.data && r.data.bytes) || 0;
      } catch (_) { /* 删文件失败不影响「已移除」这个结果 */ }
      refreshCache(); refreshStorage();
      UI.toast(freed > 0
        ? t('set.cacheCleared', { size: U.fmtBytes(freed) })
        : t('set.wallpaper.cleared'));
    });

    $$('#wpFitSeg button').forEach((b) => b.addEventListener('click', () => {
      st().wallpaper.fit = b.dataset.fit;
      $$('#wpFitSeg button').forEach((x) => x.classList.toggle('on', x === b));
      SET.applyTheme(); S.saveSettings(); refreshWallpaperUI();
    }));

    const bindWp = (id, mode, field) => {
      const inp = $('#' + id);
      inp.addEventListener('input', () => {
        if (!st().wallpaper[mode]) st().wallpaper[mode] = {};
        st().wallpaper[mode][field] = Number(inp.value);
        $('#' + id + 'Val').textContent = inp.value;
        SET.applyTheme(); S.saveSettings();
      });
    };
    bindWp('wpLightClarity', 'light', 'clarity');
    bindWp('wpLightBlur', 'light', 'blur');
    bindWp('wpLightDim', 'light', 'dim');
    bindWp('wpDarkClarity', 'dark', 'clarity');
    bindWp('wpDarkBlur', 'dark', 'blur');
    bindWp('wpDarkDim', 'dark', 'dim');

    /* 存储 */
    $('#btnRevealRoot').addEventListener('click', () => window.folio.openPath(S.state.sys.dataRoot || ''));
    /* v1.19.0（#5）：更改资料库位置 —— 选目录 → 迁移 → 提示重启 */
    $('#btnChangeRoot').addEventListener('click', async () => {
      const dir = await window.folio.pickDir({ title: t('set.dataRoot.change') });
      if (!dir) return;
      const ok = await UI.confirm(t('set.dataRoot.confirm', { dir }));
      if (!ok) return;
      UI.toast(t('set.dataRoot.moving'));
      const r = await window.folio.setDataLocation(dir);
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
      const relaunch = await UI.confirm(
        (r.data && r.data.adopted ? t('set.dataRoot.adopted') : t('set.dataRoot.moved', { dir: (r.data && r.data.dir) || dir }))
        + '\n\n' + t('set.dataRoot.restartHint'));
      if (relaunch) window.folio.relaunchApp();
    });
    $('#btnResetRoot').addEventListener('click', async () => {
      const ok = await UI.confirm(t('set.dataRoot.resetConfirm'));
      if (!ok) return;
      const r = await window.folio.resetDataLocation();
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
      const relaunch = await UI.confirm(t('set.dataRoot.restartHint'));
      if (relaunch) window.folio.relaunchApp();
    });
    $('#btnClearTmp').addEventListener('click', async () => {
      const r = await window.folio.clearTmp();
      if (r.ok) {
        /* v1.10.0（#1）：清完要连缓存分区一起刷新，否则卡片数字停在旧值 */
        UI.toast(t('set.cacheCleared', { size: U.fmtBytes(0) }));
        refreshCache(); refreshStorage();
      }
    });
    $('#btnBackup').addEventListener('click', async () => {
      const target = await window.folio.saveFile({
        title: t('set.backup'),
        defaultPath: 'folio-index-' + new Date().toISOString().slice(0, 10) + '.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (!target) return;
      const r = await window.folio.exportJson(target, {
        version: 3, books: S.books(), shelves: S.shelves(),
        sources: S.sources(), settings: S.state.settings,
      });
      if (r.ok) UI.toast(t('msg.exported', { path: target.split(/[\\/]/).pop() }));
    });

    /* ---------- v1.4.0 下载与缓存 ---------- */
    $('#dlDirPick').addEventListener('click', async () => {
      const dir = await window.folio.pickDir({ title: t('set.downloadDir.pick') });
      if (!dir) return;
      dlDir().dir = dir;
      S.saveSettings();
      refreshDownload();
      UI.toast(t('msg.saved'));
    });
    $('#dlDirReset').addEventListener('click', () => {
      dlDir().dir = '';
      S.saveSettings();
      refreshDownload();
      UI.toast(t('msg.saved'));
    });
    $('#dlDirReveal').addEventListener('click', async () => {
      const d = dlDir();
      const target = d.dir || (S.state.sys && S.state.sys.downloads) || '';
      if (target) window.folio.openPath(target);
    });
    $('#dlConcurrency').addEventListener('input', (e) => {
      dlDir().concurrency = Number(e.target.value);
      $('#dlConcurrencyVal').textContent = e.target.value;
      S.saveSettings();
    });
    $('#cacheReveal').addEventListener('click', () => {
      if (cacheCache && cacheCache.tmp) window.folio.openPath(cacheCache.tmp);
      else window.folio.openPath(S.state.sys.dataRoot || '');
    });
    $('#cacheClearTmp').addEventListener('click', async () => {
      const r = await window.folio.clearCache(['tmp']);
      if (r.ok) {
        UI.toast(t('set.cacheCleared', { size: U.fmtBytes(r.data.bytes || 0) }));
        refreshCache(); refreshStorage();
      }
    });
    $('#cacheClearAll').addEventListener('click', async () => {
      const ok = await UI.confirm(t('set.cacheClearAllConfirm'));
      if (!ok) return;
      /*
       * v1.10.0（#1）：清理全部缓存时连孤儿文件一起回收。
       * 用户点「清理全部缓存」的预期是「把能清的都清掉、占用降下来」，
       * 如果只清 tmp/comics/avatars，books 里那堆没人认领的正文和封面
       * 还留着，占用几乎不变，用户会认为这个按钮没生效。
       */
      const r = await window.folio.clearCache(['tmp', 'comics', 'avatars']);
      let freed = (r.ok && r.data && r.data.bytes) || 0;
      const po = await window.folio.purgeOrphans();
      if (po.ok) freed += (po.data && po.data.bytes) || 0;
      UI.toast(t('set.cacheCleared', { size: U.fmtBytes(freed) }));
      refreshCache(); refreshStorage();
    });

    /* ---------- v1.4.0 备份 ---------- */
    const doBackup = async (to) => {
      UI.job(t('set.backupWorking'), 40);
      const r = await window.folio.createBackup({ to });
      UI.jobEnd();
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
      if (!r.data) return;   // 取消另存为
      UI.toast(t('set.backupDone', { size: U.fmtBytes(r.data.bytes || 0) }));
      refreshBackups();
    };
    $('#bakCreateLocal').addEventListener('click', () => doBackup('local'));
    $('#bakCreateFile').addEventListener('click', () => doBackup('file'));
    $('#bakRefresh').addEventListener('click', refreshBackups);
    $('#bakRestoreFile').addEventListener('click', async () => {
      const ok = await UI.confirm(t('set.backupRestoreConfirm', { name: t('set.backupRestorePick') }));
      if (!ok) return;
      const r = await window.folio.restoreBackup('');
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error }), 'err'); return; }
      if (!r.data) return;
      UI.toast(t('set.backupRestored', { n: r.data.restored || 0 }));
      setTimeout(() => location.reload(), 700);
    });

    /* ---------- v1.4.0 WebDAV ---------- */
    /*
     * v1.17.2（#4）：WebDAV 已从设置页搬到「功能管理 → WebDAV 管理」二级菜单。
     * 控件 id 全部保留，这段绑定照旧可用；只补上新增的服务预设按钮。
     */
    $$('#wdPresets [data-wd]').forEach((b) => b.addEventListener('click', () => {
      const P = {
        jianguo: { url: 'https://dav.jianguoyun.com/dav', dir: '/Volumen' },
        nextcloud: { url: '', dir: '/Volumen' },
        synology: { url: '', dir: '/Volumen' },
      }[b.dataset.wd];
      if (!P) return;
      /* Nextcloud / 群晖 的地址因部署而异，只能给个形状提示，不硬塞错地址 */
      $('#wdUrl').value = P.url;
      $('#wdUrl').placeholder = b.dataset.wd === 'nextcloud'
        ? 'https://example.com/remote.php/dav/files/<用户名>'
        : (b.dataset.wd === 'synology' ? 'https://nas:5006/folio' : 'https://dav.jianguoyun.com/dav');
      $('#wdDir').value = P.dir;
      if (P.url) $('#wdUrl').focus(); else $('#wdUrl').focus();
      wdState(t(P.url ? 'set.webdavConfigured' : 'set.webdavNotConfigured'));
    }));
    ['#wdUrl', '#wdUser', '#wdPass', '#wdDir'].forEach((sel) => {
      $(sel).addEventListener('change', () => {
        const c = wdReadForm();
        if (!c.url) wdState(t('set.webdavNotConfigured'));
        else wdState(t('set.webdavConfigured'));
      });
    });
    $('#wdAuto').addEventListener('click', () => {
      const c = wdCfg();
      c.auto = !c.auto;
      $('#wdAuto').classList.toggle('on', c.auto);
      S.saveSettings();
    });
    $('#wdTest').addEventListener('click', async () => {
      const c = wdReadForm();
      if (!c.url) { UI.toast(t('set.webdavNotConfigured'), 'err'); return; }
      const btn = $('#wdTest');
      btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`;
      wdState(t('set.webdavTesting'));
      const r = await window.folio.webdavTest(c);
      btn.disabled = false; btn.textContent = t('set.webdavTest');
      if (r.ok) {
        wdState(t('set.webdavOk') + (r.data && r.data.dav ? ' · WebDAV' : ''), 'ok');
        UI.toast(t('set.webdavOk'));
      } else {
        wdState(t('set.webdavFail', { msg: r.error || '' }), 'err');
        UI.toast(t('set.webdavFail', { msg: r.error || '' }), 'err');
      }
    });
    $('#wdRefresh').addEventListener('click', wdLoadRemote);
    $('#wdUpload').addEventListener('click', async () => {
      const c = wdReadForm();
      if (!c.url) { UI.toast(t('set.webdavNotConfigured'), 'err'); return; }
      const btn = $('#wdUpload');
      btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`;
      UI.job(t('set.webdavUploading'), 30);
      const r = await window.folio.webdavUpload(c);
      UI.jobEnd();
      btn.disabled = false; btn.textContent = t('set.webdavUpload');
      if (!r.ok) {
        UI.toast(t('set.webdavFail', { msg: r.error || '' }), 'err');
        wdState(t('set.webdavFail', { msg: r.error || '' }), 'err');
        return;
      }
      const cc = wdCfg();
      cc.lastSyncAt = Date.now();
      S.saveSettings();
      wdState(t('set.webdavLastSync', { time: new Date().toLocaleString() }), 'ok');
      UI.toast(t('set.webdavUploaded', { name: (r.data && r.data.name) || '' }));
      refreshBackups();
      wdLoadRemote();
    });
  };

  SET.refreshStorage = refreshStorage;
  SET.refreshWebdav = refreshWebdav;   /* v1.17.2（#4）：功能管理里的 WebDAV 二级页进入时回填 */
  SET.refreshAbout = refreshAbout;
  SET.refreshWallpaperUI = refreshWallpaperUI;
  /* v1.14.0：截图与调试用 —— 让外部能直接刷新缓存网格 */
  SET.refreshCacheNow = refreshCache;

  /* 系统主题变化 */
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (S.state.settings.theme === 'system') { SET.applyTheme(); refreshWallpaperUI(); }
  });

  window.SETTINGS = SET;
})();
