/* v1.19.5 运行时验证：由 main.js 在 FOLIO_UI_VERIFY=1 时驱动，走真实主进程与 IPC。
 * 覆盖：#1 默认分组 + 分组条搬到内容区顶部、#2 内嵌默认封面、#3 书源制作模块。
 */
'use strict';

async function run(win) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (c) => win.webContents.executeJavaScript(c, true);
  const results = [];
  const ok = (name, cond, extra) => {
    results.push({ name, ok: !!cond });
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  };

  await sleep(900);

  /* ================= #1 默认分组 + 分组条位置 ================= */
  const g1 = await js(`(async () => {
    const out = {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.state.index.books = [
      { id: 'g-b1', title: '默认书甲', type: 'book', format: 'TXT', addedAt: 3000, progress: 0 },
      { id: 'g-b2', title: '默认书乙', type: 'book', format: 'EPUB', addedAt: 2000, progress: 0 },
      { id: 'g-c1', title: '漫画丙', type: 'comic', format: 'CBZ', addedAt: 1000, progress: 0 },
    ];
    window.S.state.index.shelves = [];
    window.S.ensureDefaultShelves(true);
    window.App.goto('library');
    await sleep(200);

    out.defaults = window.S.GROUP_MODULES.map((m) => {
      const d = window.S.defaultShelfOf(m);
      return d ? (m + ':' + d.name + ':' + d.isDefault) : (m + ':none');
    });
    out.shelfListGone = !document.getElementById('shelfList');
    out.grpBarExists = !!document.getElementById('grpBar');
    out.grpBarInContent = !!(document.getElementById('view-library') && document.getElementById('view-library').querySelector('#grpBar'));
    out.grpBarBeforeBody = (() => {
      const bar = document.getElementById('grpBar');
      const body = document.getElementById('libBody');
      return !!(bar && body && (bar.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING));
    })();
    const chips = [...document.querySelectorAll('#grpBar .grp-chip')];
    out.chipTexts = chips.map((n) => n.textContent.trim());
    out.defaultChipOn = (() => {
      const d = window.S.defaultShelfIdOf('library');
      const c = chips.find((x) => x.dataset.gshelf === d);
      return !!(c && c.classList.contains('on') && c.classList.contains('is-default'));
    })();
    out.defaultHasMore = (() => {
      const d = window.S.defaultShelfIdOf('library');
      const c = chips.find((x) => x.dataset.gshelf === d);
      return !!(c && c.querySelector('[data-sm]'));
    })();
    out.newBtnExists = !!document.getElementById('btnNewShelf');
    return out;
  })()`);
  ok('四个模块各有默认分组', g1.defaults.every((x) => /默认分组:true$/.test(x)), g1.defaults.join(' | '));
  ok('侧栏 #shelfList 已移除', g1.shelfListGone);
  ok('分组条 #grpBar 位于 #view-library 内容区', g1.grpBarExists && g1.grpBarInContent);
  ok('分组条在列表正文 #libBody 之前', g1.grpBarBeforeBody);
  ok('分组条首个 chip 是默认分组且高亮', g1.defaultChipOn, g1.chipTexts.join(' / '));
  ok('默认分组没有「更多」菜单（不可删/不可改名）', !g1.defaultHasMore);
  ok('新建分组 + 按钮仍在', g1.newBtnExists);

  /* 移入自定义分组后，默认分组（模块首页）不再显示它 */
  const g2 = await js(`(async () => {
    const out = {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.state.shelfId = null;
    window.S.addShelf('技术书', null, 'library');
    window.App.refreshCounts();
    const sh = window.S.shelvesOf('library').find((s) => s.name === '技术书');
    const def = window.S.defaultShelfOf('library');
    const before = window.S.filtered().map((b) => b.id);
    window.S.moveBooks(['g-b1'], sh.id);
    const home = window.S.filtered().map((b) => b.id);
    window.S.state.shelfId = sh.id;
    const inTech = window.S.filtered().map((b) => b.id);
    window.S.state.shelfId = def.id;
    const inDefault = window.S.filtered().map((b) => b.id);
    window.S.state.shelfId = null;
    window.LIB.render();
    await sleep(120);
    out.before = before; out.home = home; out.inTech = inTech; out.inDefault = inDefault;
    out.b1Shelf = window.S.findBook('g-b1').shelfId;
    out.removeDefault = window.S.removeShelf(def.id);
    window.S.renameShelf(def.id, '乱改名');
    out.defaultNameAfterRename = window.S.defaultShelfOf('library').name;
    out.techCount = window.S.moduleBooks('library').filter((b) => window.S.bookInShelf(b, sh.id)).length;
    out.defaultCount = window.S.moduleBooks('library').filter((b) => window.S.bookInShelf(b, def.id)).length;
    return out;
  })()`);
  ok('移动前默认分组（首页）含 2 本书', g2.before.includes('g-b1') && g2.before.includes('g-b2'), g2.before.join(','));
  ok('移到技术书后默认分组（首页）不再显示它', !g2.home.includes('g-b1') && g2.home.includes('g-b2'), g2.home.join(','));
  ok('技术书分组里可见被移入的书', g2.inTech.length === 1 && g2.inTech[0] === 'g-b1', g2.inTech.join(','));
  ok('显式选中默认分组同样只显示未分组条目', !g2.inDefault.includes('g-b1') && g2.inDefault.includes('g-b2'), g2.inDefault.join(','));
  ok('默认分组不可删除', g2.removeDefault === false);
  ok('默认分组不可改名', g2.defaultNameAfterRename === '默认分组', g2.defaultNameAfterRename);
  ok('分组计数：技术书 1、默认分组 1', g2.techCount === 1 && g2.defaultCount === 1, `${g2.techCount}/${g2.defaultCount}`);

  /* 漫画分组条 */
  const g3 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.App.goto('comics');
    await sleep(200);
    const bar = document.getElementById('cmGrpBar');
    const libBar = document.getElementById('grpBar');
    return {
      cmBarVisible: !!bar && bar.style.display !== 'none',
      cmChips: bar ? [...bar.querySelectorAll('.grp-chip')].map((n) => n.textContent.trim()) : [],
      libBarHidden: !!libBar && libBar.style.display === 'none',
      homeHasComic: window.S.filtered().some((b) => b.id === 'g-c1'),
    };
  })()`);
  ok('漫画视图有独立分组条且书架分组条隐藏', g3.cmBarVisible && g3.libBarHidden, JSON.stringify(g3.cmChips));
  ok('漫画默认分组包含未分组漫画', g3.homeHasComic);

  /* 隐私空间分组条 */
  const g4 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.state.index.books.push({ id: 'p-1', title: '私密书', type: 'book', private: true, format: 'TXT', addedAt: 500 });
    await window.S.setPrivacyPassword('1234');
    window.App.goto('privacy');
    await sleep(200);
    const chips = [...document.querySelectorAll('#privBody .pv-gchip')];
    const def = window.S.defaultShelfIdOf('privacy');
    const defChip = chips.find((c) => c.dataset.gshelf === def);
    window.S.addShelf('私密组甲', null, 'privacy');
    window.PRIV.render();
    await sleep(120);
    const chips2 = [...document.querySelectorAll('#privBody .pv-gchip')];
    const custom = chips2.find((c) => c.textContent.includes('私密组甲'));
    return {
      defChip: !!defChip,
      defOn: !!(defChip && defChip.classList.contains('on')),
      defMore: !!(defChip && defChip.querySelector('[data-gsm]')),
      customHasMore: !!(custom && custom.querySelector('[data-gsm]')),
      defaultVisible: !!document.querySelector('#privBody .pv-gchip.is-default'),
      lockedToolbarHidden: (() => {
        window.S.lockPrivacy(); window.PRIV.render();
        return !document.querySelector('#privBody .pv-gchip');
      })(),
    };
  })()`);
  ok('隐私空间有默认分组 chip 且首页高亮', g4.defChip && g4.defOn && g4.defaultVisible, JSON.stringify(g4));
  ok('隐私空间默认分组无删除/改名入口、自定义组有', !g4.defMore && g4.customHasMore);
  ok('隐私空间锁定时不渲染分组条', g4.lockedToolbarHidden);

  /* 详情面板未分组显示默认分组 */
  const g5 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    window.S.unlockPrivacy && window.S.unlockPrivacy();
    window.App.goto('library');
    await sleep(160);
    window.LIB.select('g-b2', false);
    await sleep(200);
    const rows = [...document.querySelectorAll('#detailBody .meta-row')].map((r) => r.textContent);
    return { shelfRow: rows.find((x) => /分组/.test(x)) || '', detail: document.getElementById('detailBody').textContent.slice(0, 60) };
  })()`);
  ok('详情面板未分组显示「默认分组」', /默认分组/.test(g5.shelfRow), g5.shelfRow);

  /* ================= #2 内嵌默认封面 ================= */
  const c1 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    const items = [
      { id: 'cv-book', title: '书籍甲', author: '作者甲', type: 'book', format: 'EPUB' },
      { id: 'cv-text', title: '文本乙', author: '作者乙', type: 'text', format: 'TXT' },
      { id: 'cv-comic', title: '漫画丙', type: 'comic', format: 'CBZ' },
      { id: 'cv-ab', title: '有声丁', type: 'audiobook', format: 'MP3' },
      { id: 'cv-audio', title: '音频戊', type: 'audio', format: 'MP3' },
      { id: 'cv-net', title: '网文己', type: 'book', format: 'NET', sourceName: '某书源' },
    ];
    out.icons = items.map((it) => window.U.coverIconOf(it));
    out.htmls = items.map((it) => window.U.genCoverHTML(it));
    out.hasGen = out.htmls.every((h) => /class="gen-cover"/.test(h));
    out.hasIco = out.htmls.every((h) => /class="gc-ico"/.test(h) && /src="\\.\\.\\/assets\\/covers\\/cover-[a-z]+\\.png"/.test(h));
    out.keepTitle = out.htmls[0].includes('书籍甲') && out.htmls[0].includes('作者甲');
    out.distinct = new Set(out.icons).size;
    /* 图片素材在真实 DOM 里能加载成功（naturalWidth > 0） */
    const probe = document.createElement('img');
    const loaded = await new Promise((resolve) => {
      probe.onload = () => resolve(probe.naturalWidth);
      probe.onerror = () => resolve(0);
      probe.src = '../assets/covers/cover-book.png';
    });
    out.probeW = loaded;
    /* 渲染真实网格卡片：无封面条目走 .gen-cover + .gc-ico */
    window.S.state.index.books = [
      { id: 'cv-1', title: '无封面书籍', author: '甲', type: 'book', format: 'EPUB', addedAt: 9 },
      { id: 'cv-2', title: '无封面漫画', author: '乙', type: 'comic', format: 'CBZ', addedAt: 8 },
      { id: 'cv-3', title: '无封面有声书', author: '丙', type: 'audiobook', format: 'MP3', addedAt: 7 },
    ];
    window.S.state.shelfId = null;
    window.App.goto('library');
    await sleep(300);
    const cards = [...document.querySelectorAll('#libBody .gen-cover')];
    out.cardGen = cards.length;
    out.cardIco = cards.filter((c) => c.querySelector('img.gc-ico')).length;
    /* 详情面板封面 */
    window.LIB.select('cv-1', false);
    await sleep(250);
    out.detailIco = !!document.querySelector('#detailBody .gen-cover img.gc-ico');
    return out;
  })()`);
  ok('六类条目各取对应默认封面图标', c1.distinct === 6, c1.icons.join(' | '));
  ok('genCoverHTML 输出 .gen-cover + .gc-ico 内嵌素材', c1.hasGen && c1.hasIco);
  ok('genCoverHTML 保留书名 / 作者文本', c1.keepTitle);
  ok('内嵌图标素材可从页面加载', c1.probeW > 0, 'naturalWidth=' + c1.probeW);
  ok('网格卡片无封面条目渲染内嵌图标', c1.cardGen >= 1 && c1.cardIco === c1.cardGen, `${c1.cardIco}/${c1.cardGen}`);
  ok('详情面板封面渲染内嵌图标', c1.detailIco);

  /* ================= #3 书源制作：卡片 / 子标签 / 三栏 / 全量字段 / 动作 ================= */
  const b1 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    window.S.state.index.sources = [];
    window.App.goto('sources');
    await sleep(200);
    window.TOOLS.showPanel(null);
    await sleep(150);
    const card = document.getElementById('hubMaker');
    out.cardTitle = card ? (card.querySelector('.hc-t') || {}).textContent : '';
    out.cardDesc = card ? (card.querySelector('.hc-d') || {}).textContent : '';
    if (card) card.click();
    await sleep(300);
    out.panelOn = !!document.getElementById('srcPanelMaker').classList.contains('on');
    out.subTabs = [...document.querySelectorAll('#bsSubTabs .bs-subtab')].map((b) => b.textContent.trim());
    out.autoOn = document.getElementById('bsPaneAuto').classList.contains('on');
    /* 原有一键探测控件仍在 */
    out.oldCtrls = !!document.getElementById('mkUrl') && !!document.getElementById('mkKw')
      && !!document.getElementById('mkGo') && !!document.getElementById('mkExport')
      && !!document.getElementById('mkImport') && !!document.getElementById('mkSteps') && !!document.getElementById('mkResult');
    /* 切到书源制作 */
    document.querySelector('#bsSubTabs [data-bs-tab="studio"]').click();
    await sleep(200);
    out.studioOn = document.getElementById('bsPaneStudio').classList.contains('on');
    out.groups = [...document.querySelectorAll('#bsForm .bs-grp')].map((g) => g.dataset.bsSec);
    out.groupTitles = [...document.querySelectorAll('#bsForm .bs-grp-t')].map((n) => n.textContent.trim());
    out.fieldCount = document.querySelectorAll('#bsForm [data-bs-id]').length;
    out.hasNsField = [...document.querySelectorAll('#bsForm [data-bs-id]')].some((n) => n.dataset.bsNs === 'ruleToc' && n.dataset.bsId === 'chapterList');
    out.reqFields = [...document.querySelectorAll('#bsForm .bs-f.is-req [data-bs-id]')].map((n) => n.dataset.bsId);
    out.typeOpts = [...document.querySelectorAll('#bsForm [data-bs-id="bookSourceType"] .bs-opt')].map((n) => n.textContent.trim());
    out.tools = [...document.querySelectorAll('#bsTools [data-bs-tool]')].map((b) => b.textContent.trim());
    out.rtabs = [...document.querySelectorAll('#bsRTabs .bs-rtab')].map((b) => b.textContent.trim());
    out.panes = ['bsPaneEdit', 'bsPaneDebug', 'bsPaneList', 'bsPaneHelp'].map((id) => !!document.getElementById(id));
    out.jsonPh = (document.getElementById('source-json') || {}).placeholder || '';
    out.debugKey = !!document.getElementById('debug-key');
    out.debugText = !!document.getElementById('debug-text');
    out.filterEl = !!document.getElementById('bsListFilter');
    out.helpLen = (document.getElementById('bsHelp') || {}).textContent.length;
    return out;
  })()`);
  ok('卡片名称为「书源制作」', /书源制作/.test(b1.cardTitle), b1.cardTitle);
  ok('卡片描述覆盖全量制作', /全量|调试/.test(b1.cardDesc || ''), b1.cardDesc);
  ok('面板打开 + 两个子标签（一键探测 / 书源制作）', b1.panelOn && b1.subTabs.length === 2 && /一键探测/.test(b1.subTabs[0]) && /书源制作/.test(b1.subTabs[1]), b1.subTabs.join(' / '));
  ok('默认停在一键探测，原有控件全部保留', b1.autoOn && b1.oldCtrls);
  ok('切到书源制作子面板', b1.studioOn);
  ok('7 组全量字段（基础/搜索/发现/详情/目录/正文/其他）',
    b1.groups.join(',') === 'base,search,find,detail,directory,content,other'
    && b1.groupTitles.join(',') === '基础,搜索,发现,详情,目录,正文,其他', b1.groupTitles.join(' / '));
  ok('字段总数 74 项（14+11+10+11+10+11+7）', b1.fieldCount === 74, b1.fieldCount + ' 项');
  ok('字段带 namespace（ruleToc.chapterList）', b1.hasNsField);
  ok('必填项标记（bookSourceType / bookSourceUrl / bookSourceName）',
    b1.reqFields.join(',') === 'bookSourceType,bookSourceUrl,bookSourceName', b1.reqFields.join(','));
  ok('源类型 5 个选项（文本/音频/图片/文件/视频）', b1.typeOpts.join('/') === '文本/音频/图片/文件/视频', b1.typeOpts.join('/'));
  ok('工具栏 9 个动作', b1.tools.length === 9
    && /推送源/.test(b1.tools[0]) && /拉取源/.test(b1.tools[1]) && /生成源/.test(b1.tools[2])
    && /编辑源/.test(b1.tools[3]) && /清空表单/.test(b1.tools[4]) && /撤销操作/.test(b1.tools[5])
    && /重做操作/.test(b1.tools[6]) && /调试源/.test(b1.tools[7]) && /保存源/.test(b1.tools[8]), b1.tools.join(' | '));
  ok('右侧 4 个标签页（编辑源/调试源/源列表/帮助信息）',
    b1.rtabs.join('/') === '编辑源/调试源/源列表/帮助信息', b1.rtabs.join('/'));
  ok('四个标签页面板齐全（JSON/调试/列表/帮助）', b1.panes.every(Boolean));
  ok('编辑源 JSON 占位文案', /序列化/.test(b1.jsonPh), b1.jsonPh);
  ok('调试源：关键词输入 + 只读输出框', b1.debugKey && b1.debugText);
  ok('源列表：筛选框 + 帮助内容已渲染', b1.filterEl && b1.helpLen > 200, 'help ' + b1.helpLen + ' 字');

  /* 表单 ↔ JSON ↔ 校验 ↔ 保存 ↔ 拉取 ↔ 列表动作 全链路 */
  const b2 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    const fire = (el, ev) => el.dispatchEvent(new Event(ev, { bubbles: true }));
    const setField = (id, ns, v) => {
      const el = document.querySelector('#bsForm [data-bs-id="' + id + '"][data-bs-ns="' + ns + '"]');
      if (!el) return false;
      el.value = v; fire(el, 'input'); return true;
    };
    /* 清空表单 */
    window.BKS.state.cur = { ruleSearch: {}, ruleExplore: {}, ruleBookInfo: {}, ruleToc: {}, ruleContent: {}, bookSourceType: 0, enabled: true, enabledExplore: true };
    window.BKS.syncForm();
    /* 填一条源：必填 3 项 + 搜索/列表/目录/正文 */
    const typeWrap = document.querySelector('#bsForm [data-bs-id="bookSourceType"]');
    /* 默认选中「文本」(0)；点「音频」(1) 切过去再切回 */
    out.defType = window.BKS.state.cur.bookSourceType;
    typeWrap.querySelector('.bs-opt[data-bs-v="1"]').click();
    out.type1 = window.BKS.state.cur.bookSourceType;
    typeWrap.querySelector('.bs-opt[data-bs-v="0"]').click();
    out.type0 = window.BKS.state.cur.bookSourceType;
    out.optOn = typeWrap.querySelectorAll('.bs-opt.on').length;
    setField('bookSourceUrl', '', 'https://bks-smoke.test');
    setField('bookSourceName', '', '制作台冒烟源');
    setField('searchUrl', '', '/search?q={{key}}');
    setField('bookList', 'ruleSearch', '.list li');
    setField('name', 'ruleSearch', 'a@text');
    setField('bookUrl', 'ruleSearch', 'a@href');
    setField('chapterList', 'ruleToc', 'dl dd');
    setField('content', 'ruleContent', '#content');
    /* 布尔开关 */
    const sw = document.querySelector('#bsForm [data-bs-id="enabledExplore"]');
    sw.click();
    out.swOff = !window.BKS.state.cur.enabledExplore;
    sw.click();
    out.swOn = !!window.BKS.state.cur.enabledExplore;
    /* 生成源 → JSON 文本 */
    window.BKS.actGen();
    await sleep(80);
    const ta = document.getElementById('source-json');
    out.json = ta.value;
    let parsed = null; try { parsed = JSON.parse(ta.value); } catch (_) {}
    out.parsedOk = !!parsed && parsed.bookSourceName === '制作台冒烟源'
      && parsed.ruleSearch && parsed.ruleSearch.bookList === '.list li'
      && parsed.ruleToc && parsed.ruleToc.chapterList === 'dl dd'
      && parsed.ruleContent && parsed.ruleContent.content === '#content'
      && parsed.bookSourceType === 0;
    out.tabEdit = document.getElementById('bsPaneEdit').classList.contains('on');
    /* 修改 JSON → 编辑源 → 表单回填 */
    parsed.bookSourceName = '制作台改名源';
    parsed.ruleSearch.name = 'h3 a@text';
    ta.value = JSON.stringify(parsed, null, 2);
    window.BKS.actEdit();
    await sleep(80);
    out.formBack = document.querySelector('#bsForm [data-bs-id="bookSourceName"]').value === '制作台改名源'
      && document.querySelector('#bsForm [data-bs-id="name"][data-bs-ns="ruleSearch"]').value === 'h3 a@text';
    /* 坏 JSON → 拒绝并保留原值 */
    ta.value = '{bad json';
    window.BKS.actEdit();
    await sleep(60);
    out.badKept = window.BKS.state.cur.bookSourceName === '制作台改名源';
    /* 撤销 / 重做 */
    window.BKS.state.undo.length = 0; window.BKS.state.redo.length = 0;
    window.BKS.state.undo.push(JSON.stringify(window.BKS.state.cur));
    const prev = JSON.parse(JSON.stringify(window.BKS.state.cur));
    prev.bookSourceName = '撤销前';
    window.BKS.state.cur.bookSourceName = '撤销后';
    out.undoReady = true;
    /* 保存源 → 入书库
       v1.19.5：actSave 前先把「编辑源」文本同步回 cur —— 上一步坏 JSON 测试后
       textarea 里仍是坏内容，actEdit 被拒且未回写；真实使用里用户重新生成/编辑
       才会同步。这里模拟用户点击「生成源」把最新表单写回 JSON 文本再保存。 */
    window.BKS.state.cur.bookSourceName = '制作台改名源';
    window.BKS.actGen();
    await sleep(80);
    window.BKS.actSave();
    await sleep(500);
    const lib = window.S.state.index.sources || [];
    out.savedInLib = lib.some((s) => s.name === '制作台改名源' && String(s.url).includes('bks-smoke.test'));
    out.savedNormalized = (() => {
      const hit = lib.find((s) => s.name === '制作台改名源');
      return !!(hit && hit.search && hit.search.list === '.list li' && hit.toc && hit.toc.list === 'dl dd' && hit.chapter && hit.chapter.content === '#content');
    })();
    /* 重复保存同 URL 不新增 */
    const before = lib.length;
    window.BKS.actSave();
    await sleep(400);
    out.noDup = (window.S.state.index.sources || []).length === before;
    /* 拉取源 → 源列表 */
    window.BKS.actPull();
    await sleep(120);
    out.pulled = window.BKS.state.list.length === (window.S.state.index.sources || []).length && window.BKS.state.list.length >= 1;
    out.pullLegado = (() => {
      const s = window.BKS.state.list[0];
      return !!(s && s.bookSourceName && s.bookSourceUrl && s.searchUrl && s.ruleToc && s.ruleToc.chapterList);
    })();
    out.listTab = document.getElementById('bsPaneList').classList.contains('on');
    out.listRows = document.querySelectorAll('#bsSrcList .bs-src-item').length;
    /* 筛选 */
    const flt = document.getElementById('bsListFilter');
    flt.value = '不存在的关键字'; fire(flt, 'input');
    await sleep(50);
    out.filterNone = document.querySelectorAll('#bsSrcList .bs-src-item').length === 0;
    flt.value = ''; fire(flt, 'input');
    await sleep(50);
    out.filterReset = document.querySelectorAll('#bsSrcList .bs-src-item').length >= 1;
    /* 校验失败项标红（缺必填的源）：actPush 会把未通过校验的 URL 记入 st.failed */
    window.BKS.state.list.push({ bookSourceUrl: 'https://bad-tool.test', bookSourceName: '' });
    await window.BKS.actPush();
    await sleep(300);
    out.failRow = !!document.querySelector('#bsSrcList .bs-src-item.fail');
    window.BKS.state.list.pop();
    window.BKS.state.failed.clear();
    window.BKS.renderList();
    /* 帮助内容含正则提示 */
    const helpTxt = document.getElementById('bsHelp').textContent;
    out.helpRegex = /\\^\\$\\(\\)\\[\\]\\{\\}\\.\\?\\+\\*\\|/.test(helpTxt) && /\\?s/.test(helpTxt) && /\\?m/.test(helpTxt) && /\\?i/.test(helpTxt);
    return out;
  })()`);
  ok('布尔开关可切换 enabledExplore', b2.swOff && b2.swOn);
  ok('源类型单选写回数字（0 ↔ 1，只有一个高亮）', b2.defType === 0 && b2.type1 === 1 && b2.type0 === 0 && b2.optOn === 1, `def=${b2.defType} ->1=${b2.type1} ->0=${b2.type0}`);
  ok('生成源：表单序列化为 Legado JSON（顶层 + ruleSearch/ruleToc/ruleContent）', b2.parsedOk && b2.tabEdit);
  ok('编辑源：JSON 解析回表单（顶层与 namespace 字段都回填）', b2.formBack);
  ok('编辑源：非法 JSON 被拒绝且不破坏当前源', b2.badKept);
  ok('保存源：写入书库并按内部结构规范化', b2.savedInLib && b2.savedNormalized);
  ok('保存源：同 URL 重复保存不新增条目', b2.noDup);
  ok('拉取源：书库 → Legado 结构进入源列表', b2.pulled && b2.pullLegado);
  ok('源列表：切到列表标签并渲染源行', b2.listTab && b2.listRows >= 1);
  ok('源列表：筛选无命中 / 清空筛选可还原', b2.filterNone && b2.filterReset);
  ok('源列表：校验失败的源标红', b2.failRow);
  ok('帮助信息：正则转义与 (?s)/(?m)/(?i) 提示齐全', b2.helpRegex);

  /* 调试源：真实走 normalize → 搜索链路（站点不存在，应输出规范化成功 + 搜索失败） */
  const b3 = await js(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    window.BKS.state.cur = {
      bookSourceName: '调试源', bookSourceUrl: 'http://127.0.0.1:1', bookSourceType: 0,
      searchUrl: '/s?q={{key}}', ruleSearch: { bookList: '.item', name: 'a@text', bookUrl: 'a@href' },
      ruleToc: { chapterList: 'dd' }, ruleContent: { content: '#c' },
      ruleExplore: {}, ruleBookInfo: {},
    };
    window.BKS.syncForm();
    const dk = document.getElementById('debug-key');
    dk.value = '测试';
    /* 走工具栏「⇏ 调试源」按钮（data-bs-tool=7），与用户操作一致 */
    document.querySelector('#bsTools [data-bs-tool="7"]').click();
    await sleep(900);
    const txt = document.getElementById('debug-text').value;
    out.dataTab = document.getElementById('bsPaneDebug').classList.contains('on');
    out.hasNorm = /规范化/.test(txt);
    out.hasSearch = /搜索/.test(txt);
    out.hasEnd = /调试结束/.test(txt);
    out.txt = txt.split('\\n').slice(0, 4).join(' | ');
    return out;
  })()`);
  ok('调试源：切到调试标签并输出日志', b3.dataTab && b3.hasNorm && b3.hasSearch && b3.hasEnd, b3.txt);

  /* ================= 无未捕获错误 ================= */
  const errs = await js(`window.__E__ || []`);
  ok('无未捕获运行时错误（分组 / 封面 / 书源制作）', !errs.length, JSON.stringify(errs));

  const failures = results.filter((x) => !x.ok).length;
  console.log(`\n===== ${results.length - failures}/${results.length} PASS =====`);
  return failures;
}

module.exports = { run };
