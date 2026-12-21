/* Folio — 应用状态与持久化 */
(function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    language: 'zh-CN',
    theme: 'light',
    accent: 'blue',
    /*
     * v1.15.0（#3）：替换与净化规则。
     * 存在 settings 里而不是独立的 rules.json，是因为设置本来就随备份/WebDAV
     * 一起走；单独开一个文件就得额外接一遍备份、还原、跨机迁移三条链路。
     * 每条规则形如 { id, name, pattern, replacement, regex, scope, enabled }。
     */
    cleanupRules: [],
    cleanupEnabled: true,
    density: 'comfy',
    viewMode: 'grid',
    sortKey: 'added',
    sortDir: 'desc',
    filterType: 'all',
    /*
     * v1.8.0：列表 / 紧凑 / 表格三种视图的列宽（px）。
     * 存成"视图 -> 列名 -> 宽度"，拖动表头分隔线后就地写回并持久化。
     */
    colWidths: {
      list: { main: 0, prog: 74, act: 64 },
      compact: { author: 120, words: 64, prog: 64 },
      table: { title: 0, author: 130, words: 88, progress: 84, size: 92, added: 128 },
    },
    eyeCare: false,
    eyeCareWarmth: 55,
    /*
     * v1.8.0：默认字体改为内置的思源黑体。
     * 不再用 'serif' —— 原来 'serif' 走的是系统衬线栈，各平台字形差异极大，
     * 而内嵌的思源黑体在 macOS / Windows 上是同一套字形，正文观感稳定。
     */
    readerFont: 'noto',
    fontSize: 17,
    lineHeight: 186,
    pageMargin: 34,
    // v1.8.0：版心宽度 narrow | normal | wide
    readerWidth: 'normal',
    // v1.8.0：默认字体迁移标记，避免老用户每次启动都被改回内置字体
    fontMigrated: false,
    // v1.8.0：长时间阅读提醒（护眼/护耳）
    readerBreak: { enabled: true, interval: 45 },
    /*
     * v1.8.0：书源书籍的追更与更新通知。
     * follow: 是否追更；notify: 有新章节时是否提示；lastCheckAt: 上次检查时间
     */
    follow: { enabled: true, notify: true, checkOnLaunch: true },
    readerTheme: 'light',
    detailOpen: true,
    sidebarOpen: true,
    /* v1.19.4（#2）：阅读器目录宽度（px，默认 266，可拖动 180–520） */
    rdTocWidth: 266,
    // 隐私空间：passwordHash 为空表示未设密码
    privacy: { passwordHash: '', salt: '', locked: true, 
      /*
       * v1.9.0：隐私空间自己的显示偏好。
       * 不复用 viewMode / sortKey —— 那是书架的偏好，隐私空间是独立模块，
       * 用户可能在书架用网格、在隐私空间用列表，两者互不干扰。
       */
      viewMode: 'grid', sortKey: 'added', sortDir: 'desc', filterType: 'all' },
    /* 有声书播放器偏好；v1.13.0 增加 waveStyle（波形外观） */
    audio: { rate: 1, volume: 0.8, waveStyle: 'bars' },
    /* v1.14.0（#2）：启动时自动检查 GitHub 新版本 */
    autoCheckUpdate: true,
    // 壁纸：light/dark 各自一套清晰度参数
    wallpaper: {
      rel: '',            // 相对资料库路径
      name: '',
      dataUrl: '',        // 内存缓存（大图不落盘 base64）
      fit: 'cover',
      light: { clarity: 100, blur: 0, dim: 42 },
      dark: { clarity: 74, blur: 4, dim: 46 },
    },
    // 搜索模块的筛选与排序（独立于书架的 sortKey，避免互相干扰）
    search: {
      year: 'all',        // all | 具体年份 | 'unknown'
      lang: 'all',        // all | zh | en | ja | ko | other
      format: 'all',      // all | EPUB | TXT | PDF | NET | CBZ ...
      sortKey: 'relevance',
      sortDir: 'desc',
      // v1.8.0：搜索历史，最多保留 12 条，仅存关键词不存结果
      history: [],
    },
    // v1.6.0：搜索模块是否同时检索已导入书源（关闭后只查本地书架）
    onlineSearch: true,
    /* v1.17.0（#4）：搜索方式与网页搜书偏好 */
    searchMode: 'src',            // src 书源 | web 网页
    webSearch: {
      engine: 'bing',             // bing | baidu | sogou | so360
    },
    // v1.7.0：书源检索策略
    sourceSearch: {
      mode: 'fuzzy',      // fuzzy 模糊匹配 | exact 精准搜索
      concurrency: 6,     // 并发线程数，书源多或站点限流时调低
    },
    // 下载与缓存
    download: { dir: '', concurrency: 4, keepSource: true, autoCover: true },
    // WebDAV 备份
    webdav: { url: '', user: '', pass: '', dir: '/Folio', auto: false, lastSyncAt: 0 },
    /*
     * v1.17.0（#4b）坚果云云同步。
     * 地址不存 —— 坚果云固定是 dav.jianguoyun.com/dav，只让用户填账号与应用密码。
     * auto 为真时，启动与退出各推一次整包备份。
     */
    jianguo: { user: '', pass: '', dir: '/Volumen', auto: false, lastSyncAt: 0 },
    // Kindle 推送（SMTP）
    kindle: {
      enabled: false, host: '', port: 465, secure: true,
      user: '', pass: '', to: '', fromName: 'Folio',
    },
    /*
     * v1.8.0：阅读 / 收听时长统计（首页看板用）。
     * 按 "YYYY-MM-DD" 累加毫秒，只保留最近 400 天，避免索引无限膨胀。
     * 分 kind 记录：read 阅读、listen 收听、comic 看漫画。
     */
    stats: { days: {}, lastPrune: 0 },
    // Z-Library：记住上次选中的镜像与邮箱，域名缓存避免每次重新探测
    zlib: { domain: '', email: '', domainCache: [], checkedAt: 0 },
  };

  const state = {
    index: { version: 3, books: [], shelves: [], sources: [], settings: null },
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    view: 'library',
    shelfId: null,
    query: '',
    /*
     * v1.10.0（#4）：各模块的模块内搜索关键词。
     * 与 state.query（搜索模块的全局检索）分开存放：
     * 在书架里搜「三体」，不该把搜索模块的词带过来，也不该影响收藏。
     * 键为视图名，值为关键词；缺省视为空。
     */
    localQuery: {},
    selection: new Set(),
    selectMode: false,
    detailId: null,
    activeBook: null,     // 阅读中的项
    chapters: [],
    chapterIndex: 0,
    sys: {},
    ready: false,
  };

  function deepMerge(base, patch) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    for (const k of Object.keys(patch || {})) {
      const v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object' && base[k] !== null) {
        out[k] = deepMerge(base[k], v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  async function load() {
    const r = await window.folio.loadIndex();
    if (r && r.ok && r.data) {
      state.index = r.data;
      if (!Array.isArray(state.index.books)) state.index.books = [];
      if (!Array.isArray(state.index.shelves)) state.index.shelves = [];
      if (!Array.isArray(state.index.sources)) state.index.sources = [];
      state.settings = deepMerge(DEFAULT_SETTINGS, state.index.settings || {});
    }
    sanitizeWallpaper();
    migrateFonts();
    migrateSearchCfg();
    migrateShelfModules();
    migrateAudioItems();
    ensureDefaultShelves();
    state.ready = true;
    return state;
  }

  /* ==========================================================================
     v1.19.5（#1）：默认分组
     · 书架 / 有声书 / 漫画 / 隐私空间 四个模块各有一个「默认分组」；
     · 默认分组是该模块的首页（进入模块默认选中它），且不可删除；
     · 新加入的条目默认归属默认分组（shelfId 为空即等价于落在默认分组）；
     · 条目被移动到其他分组后，不再显示在默认分组里。
     · 兼容旧数据：迁移完成后每个模块必有且只有一条 isDefault 分组；
       用户自定义分组排在默认分组之后，组内顺序保持既有创建顺序。
     ========================================================================== */
  const DEFAULT_SHELF_NAME = '默认分组';

  function defaultShelfOf(view) {
    const v = view || state.view;
    const mod = GROUP_MODULES.includes(v) ? v : DEFAULT_GROUP_MODULE;
    const list = (state.index.shelves || []).filter((s) => {
      const m = s.module || DEFAULT_GROUP_MODULE;
      return m === mod;
    });
    return list.find((s) => s && s.isDefault) || null;
  }

  function defaultShelfIdOf(view) {
    const s = defaultShelfOf(view);
    return s ? s.id : null;
  }

  /** 判断某个 shelfId 是否为默认分组 */
  function isDefaultShelf(shelfId) {
    if (!shelfId) return false;
    const s = (state.index.shelves || []).find((x) => x.id === shelfId);
    return !!(s && s.isDefault);
  }

  /**
   * 条目是否归属某个分组。
   * · 普通分组：严格相等（b.shelfId === shelfId）；
   * · 默认分组：sheetId 为空（未分组）或显式指向默认分组本身，
   *   这样「新加的条目自动在默认分组」与「移走之后不再显示」同时成立。
   */
  function bookInShelf(b, shelfId) {
    if (!b) return false;
    if (!shelfId) return true;
    const shelves = state.index.shelves || [];
    const target = shelves.find((x) => x.id === shelfId);
    /*
     * v1.19.5（#1 修正）：条目的 shelfId 可能指向「别的模块的分组」——
     * 典型场景：书架里进过分组的条目被移入隐私空间（模块从 library 变成
     * privacy），shelfId 还留着书架分组的 id。这种悬挂引用对该模块而言
     * 等价于「未归属分组」，不能因此把条目从默认分组里挤掉（否则条目在隐私
     * 空间里任何分组都看不到，等于凭空消失）。
     */
    const own = b.shelfId ? shelves.find((x) => x.id === b.shelfId) : null;
    const ownMod = own ? (own.module || DEFAULT_GROUP_MODULE) : null;
    const effShelf = ownMod === moduleOfBook(b) ? b.shelfId : null;
    if (target && target.isDefault) return !effShelf || effShelf === shelfId;
    return effShelf === shelfId;
  }

  /**
   * 迁移 / 自愈：保证四个模块各有一条默认分组。
   * 放在迁移链末尾（migrateShelfModules 之后）——老数据没有 isDefault 概念，
   * 这里一次性补齐；之后即使索引被外部工具改写，启动时也能自愈。
   */
  function ensureDefaultShelves(force) {
    if (!Array.isArray(state.index.shelves)) state.index.shelves = [];
    const arr = state.index.shelves;
    let changed = false;
    GROUP_MODULES.forEach((mod) => {
      const ofMod = arr.filter((s) => (s.module || DEFAULT_GROUP_MODULE) === mod);
      let def = ofMod.find((s) => s && s.isDefault);
      if (!def) {
        def = {
          id: 'sh-default-' + mod,
          name: DEFAULT_SHELF_NAME,
          parentId: null,
          module: mod,
          icon: 'folder',
          isDefault: true,
          createdAt: 1,
        };
        arr.unshift(def);
        changed = true;
      } else if (def.name !== DEFAULT_SHELF_NAME) {
        def.name = DEFAULT_SHELF_NAME;
        changed = true;
      }
      // 同一模块只允许一条默认分组：多余的去掉标记（但不丢用户数据）
      ofMod.forEach((s) => {
        if (s !== def && s && s.isDefault) { s.isDefault = false; changed = true; }
      });
    });
    if (changed || force) save();
    return changed;
  }

  /** 某个模块的全部条目（不考虑分组），用于默认分组的计数与过滤 */
  function moduleBooks(view) {
    const v = view || state.view;
    let list = state.index.books.slice();
    if (v === 'privacy') return list.filter((b) => b.private);
    list = list.filter((b) => !b.private);
    if (v === 'comics') return list.filter((b) => U.typeKey(b) === 'comic');
    if (v === 'audiobooks') return list.filter((b) => {
      const k = U.typeKey(b);
      return k === 'audiobook' || k === 'audio';
    });
    if (v === 'library') return list.filter((b) => {
      const k = U.typeKey(b);
      return k !== 'comic' && k !== 'audiobook' && k !== 'audio';
    });
    return list;
  }

  /**
   * v1.19.0（#8）：取消「导入语音」模块与阅读器里的音频播放界面。
   * 历史遗留的 type='audio' 单集条目如果不迁移，就会变成「打不开、播不了」的孤儿
   * （阅读器不再有音频播放分支）。这里把每条 audio 转成等价的有声书（单轨）：
   * 补 tracks 数组，让 AB.open 能直接播；type 改为 audiobook 后也会出现在
   * 有声书模块里，与新的导入路径一致。
   */
  function migrateAudioItems() {
    const arr = state.index.books || [];
    let changed = false;
    arr.forEach((b) => {
      if (!b || b.type !== 'audio') return;
      const rel = b.relPath || b.rel || '';
      if (!Array.isArray(b.tracks) || !b.tracks.length) {
        b.tracks = rel ? [{
          title: b.title || '音频',
          rel,
          url: '',
          bytes: b.bytes || 0,
          ext: String(b.format || '').toUpperCase(),
          origin: b.origin || '',
        }] : [];
      }
      b.type = 'audiobook';
      changed = true;
    });
    if (changed) save();
  }

  /**
   * v1.8.1：分组按模块隔离的迁移。
   * 老版本所有模块共用一份分组。升级后要给每个分组补上 module 字段，
   * 否则它们在 shelvesOf() 里会被当成「无归属」而全部消失。
   * 历史上分组只能在书架模块里创建，所以统一落到 library——
   * 用户之后可以在其他模块里新建各自的分组，互不影响。
   */
  function migrateShelfModules() {
    const arr = state.index.shelves || [];
    let changed = false;
    arr.forEach((s) => {
      if (!s.module) { s.module = 'library'; changed = true; }
    });
    if (changed) save();
  }

  /**
   * v1.8.1：搜索策略一次性迁移。
   * v1.7.0 ~ v1.8.0 落盘的是并发 6~12、单源 20s、整轮 25s，这套参数是按
   * 「只搜几个源」设计的。用户现在有 500+ 书源，沿用旧值一轮只能覆盖 ~30%，
   * 「支持全部书源」在用户那里依旧失效。
   *
   * 实测（519 个真实书源）：单源耗时呈两极分布——69% 在 4s 内返回，
   * 4~8s 区间几乎为空，其余全部卡到超时。因此单源 4s 不会误杀；
   * 96 并发下 519 个源约 5.4 轮 × 4s ≈ 22s 可全覆盖。
   * 这里一次性把三项拉到新基线，之后用户的自行调整不再干预。
   */
  function migrateSearchCfg() {
    const st = state.settings;
    if (st.searchCfgMigrated) return;
    if (!st.sourceSearch || typeof st.sourceSearch !== 'object') st.sourceSearch = {};
    const c = st.sourceSearch;
    c.concurrency = 96;
    c.timeout = 4000;
    c.budget = 30000;
    st.searchCfgMigrated = true;
  }

  /**
   * v1.8.0：老用户的默认字体迁移。
   * 旧版本的默认值是 'serif'（系统衬线栈），各家平台字形差异很大。1.8.0 起
   * 内嵌了思源黑体，默认改用它。这里只在「从没迁移过」且当前仍是 'serif'
   * 时改一次并打标记，之后用户自己再选回衬线体不会被反复改回去。
   */
  function migrateFonts() {
    const st = state.settings;
    if (st.fontMigrated) return;
    if (!st.readerFont || st.readerFont === 'serif') st.readerFont = 'noto';
    st.fontMigrated = true;
  }

  /**
   * 壁纸自愈：
   * 历史上曾把 base64 缩略图写进 dataUrl 并落盘，一旦 rel 为空就会用 1×1 的小图
   * 被 cover 拉伸铺满整屏（表现为整片粉红/深红）。此处以"磁盘上真有文件"为唯一判据，
   * 无效条目直接清空，dataUrl 仅作为运行时缓存不再参与持久化。
   */
  function sanitizeWallpaper() {
    const wp = state.settings.wallpaper;
    if (!wp || typeof wp !== 'object') {
      state.settings.wallpaper = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.wallpaper));
      return false;
    }
    // 运行时缓存永不落盘
    delete wp.dataUrl;
    const rel = String(wp.rel || '').trim();
    if (!rel) {
      // 只有 dataUrl 残留 = 无效壁纸
      state.settings.wallpaper = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.wallpaper));
      return true;
    }
    wp.rel = rel;
    if (!wp.light || typeof wp.light !== 'object') wp.light = { clarity: 100, blur: 0, dim: 42 };
    if (!wp.dark || typeof wp.dark !== 'object') wp.dark = { clarity: 74, blur: 4, dim: 46 };
    return false;
  }
  const saveDebounced = (() => {
    let timer = null;
    return () => {
      clearTimeout(timer);
      timer = setTimeout(() => saveNow(), 260);
    };
  })();

  async function saveNow() {
    // 落盘前剔除运行时字段，避免 base64 污染索引
    const settings = JSON.parse(JSON.stringify(state.settings));
    if (settings.wallpaper) delete settings.wallpaper.dataUrl;
    const payload = {
      version: 3,
      books: state.index.books,
      shelves: state.index.shelves,
      sources: state.index.sources,
      settings,
    };
    state.index = payload;
    await window.folio.saveIndex(payload);
  }

  function save() { saveDebounced(); }

  function saveSettings() {
    state.index.settings = state.settings;
    save();
  }

  /* ---- 书库查询 ---- */
  function books() { return state.index.books; }

  function findBook(id) {
    return state.index.books.find((b) => b.id === id) || null;
  }

  function shelves() { return state.index.shelves; }

  /*
   * v1.8.1：分组按模块隔离。
   * 原来所有模块共用一份分组列表——在书架建的分组会出现在有声书、漫画、
   * 隐私空间里，在一个模块里删分组又会把别处的分组一起删掉。
   * 现在每个分组带 module 字段，只在它所属的模块里出现；
   * 老数据没有该字段，按「书架」处理（历史分组本来就建在书架上）。
   */
  const GROUP_MODULES = ['library', 'audiobooks', 'comics', 'privacy'];
  const DEFAULT_GROUP_MODULE = 'library';

  /** 某个模块的分组列表；传 null 表示当前视图对应的模块。默认分组永远排第一 */
  function shelvesOf(view) {
    const v = view || state.view;
    const mod = GROUP_MODULES.includes(v) ? v : DEFAULT_GROUP_MODULE;
    return state.index.shelves.filter((s) => {
      const m = s.module || DEFAULT_GROUP_MODULE;
      return m === mod;
    }).sort((a, b) => {
      if (!!a.isDefault !== !!b.isDefault) return a.isDefault ? -1 : 1;
      return 0;
    });
  }

  /** 当前分组是否属于某个模块（防止跨模块误用 shelfId） */
  function shelfBelongsTo(shelfId, view) {
    const s = state.index.shelves.find((x) => x.id === shelfId);
    if (!s) return false;
    const v = view || state.view;
    const mod = GROUP_MODULES.includes(v) ? v : DEFAULT_GROUP_MODULE;
    return (s.module || DEFAULT_GROUP_MODULE) === mod;
  }

  function shelfBookCount(shelfId) {
    return state.index.books.filter((b) => bookInShelf(b, shelfId)).length;
  }

  function upsertBook(book) {
    /*
     * v1.19.2（#3）：过滤值为 undefined 的键。
     * 以前 `Object.assign({}, old, patch)` 里 patch 的 undefined 会覆盖旧值，
     * 而 JSON.stringify 会把值为 undefined 的键直接丢掉 —— 一次合并就把
     * 书名（或作者等字段）永久抹掉，书架上那本书从此只剩格式标签。
     * 这里只合并「明确有值」的字段，旧值不会被 undefined 冲掉。
     */
    const clean = {};
    if (book && typeof book === 'object') {
      for (const k of Object.keys(book)) {
        if (book[k] !== undefined) clean[k] = book[k];
      }
    }
    const i = state.index.books.findIndex((b) => b.id === clean.id);
    if (i >= 0) state.index.books[i] = Object.assign({}, state.index.books[i], clean);
    else state.index.books.unshift(clean);
    save();
  }

  function removeBooks(ids) {
    const set = new Set(ids);
    state.index.books = state.index.books.filter((b) => !set.has(b.id));
    save();
  }

  function toggleFavorite(id) {
    const b = findBook(id);
    if (!b) return false;
    b.favorite = !b.favorite;
    save();
    return b.favorite;
  }

  function setProgress(id, progress, chapterIndex) {
    const b = findBook(id);
    if (!b) return;
    b.progress = Math.max(0, Math.min(1, progress));
    if (chapterIndex != null) b.lastChapter = chapterIndex;
    b.lastReadAt = Date.now();
    save();
  }

  function addShelf(name, parentId, view) {
    // v1.8.1：分组记录它属于哪个模块，不同模块的分组互不可见
    const v = view || state.view;
    const mod = GROUP_MODULES.includes(v) ? v : DEFAULT_GROUP_MODULE;
    const s = {
      id: 'sh-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: String(name).trim(),
      parentId: parentId || null,
      module: mod,
      icon: 'folder',
      createdAt: Date.now(),
    };
    state.index.shelves.push(s);
    save();
    return s;
  }

  function renameShelf(id, name) {
    const s = state.index.shelves.find((x) => x.id === id);
    if (!s) return;
    // v1.19.5（#1）：默认分组固定叫「默认分组」，不接受改名
    if (s.isDefault) return;
    s.name = String(name).trim();
    save();
  }

  function removeShelf(id) {
    const s = state.index.shelves.find((x) => x.id === id);
    /*
     * v1.19.5（#1）：默认分组不可删除 —— 它是模块首页，删掉后「未分组条目」
     * 就没有归属（也无处可回）。这里直接拒绝，UI 侧也不提供删除入口。
     */
    if (s && s.isDefault) return false;
    state.index.shelves = state.index.shelves.filter((s) => s.id !== id);
    state.index.books.forEach((b) => {
      if (b.shelfId === id) b.shelfId = null;   // 被删分组的条目回到默认分组
    });
    if (state.shelfId === id) state.shelfId = null;
    save();
    return true;
  }

  function moveBooks(ids, shelfId) {
    const set = new Set(ids);
    /*
     * v1.8.1：移入分组时只接受「与条目所属模块匹配」的分组。
     * 否则把有声书拖进书架的分组后，它在书架里看不见、在有声书里
     * 又因为分组不属于该模块而看不见，等于条目凭空消失。
     *
     * v1.19.5（#1）：移动到默认分组 == 回退到未分组状态（shelfId=null），
     * 这样默认分组里看到的永远是「未归属任何自定义分组的条目」；
     * 条目一旦被移到其它分组，shelfId 不再为空，默认分组里自然不再显示。
     */
    if (shelfId) {
      const s = state.index.shelves.find((x) => x.id === shelfId);
      if (s) {
        const mod = s.module || DEFAULT_GROUP_MODULE;
        const toDefault = !!s.isDefault;
        state.index.books.forEach((b) => {
          if (!set.has(b.id)) return;
          if (moduleOfBook(b) !== mod) return;
          b.shelfId = toDefault ? null : shelfId;
        });
        save();
        return;
      }
    }
    state.index.books.forEach((b) => { if (set.has(b.id)) b.shelfId = null; });
    save();
  }

  /**
   * 一本条目归属哪个模块——决定它能进哪些分组。
   * 判定规则必须和 util.typeKey 保持一致，否则会出现「这条在 A 模块可见、
   * 却只能进 B 模块的分组」这种自相矛盾的状态。
   */
  function moduleOfBook(b) {
    if (!b) return 'library';
    if (b.private) return 'privacy';
    const t = b.type;
    if (t === 'comic') return 'comics';
    if (t === 'audiobook' || t === 'audio') return 'audiobooks';
    return 'library';
  }

  /* ---- v1.8.0：阅读时长统计 ---- */

  /** 今天的日期键（本地时区，避免跨时区把时长记到别人的"昨天"） */
  function dayKey(ts) {
    const d = new Date(ts || Date.now());
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /**
   * 记一次阅读/收听会话。
   * kind: read | listen | comic；ms 为本次时长（毫秒）。
   * 小于 5 秒的抖动直接丢弃，否则翻一下就记一笔会把统计撑虚。
   */
  function addReadingTime(kind, ms, ts) {
    const dur = Math.round(Number(ms) || 0);
    if (dur < 5000) return false;
    const st = state.settings;
    if (!st.stats || typeof st.stats !== 'object') st.stats = { days: {}, lastPrune: 0 };
    if (!st.stats.days || typeof st.stats.days !== 'object') st.stats.days = {};
    const key = dayKey(ts);
    const cur = st.stats.days[key] || { read: 0, listen: 0, comic: 0 };
    cur[kind] = (cur[kind] || 0) + dur;
    st.stats.days[key] = cur;
    pruneStats();
    saveSettings();
    return true;
  }

  /** 只保留最近 400 天，防止索引文件随年月无限增长 */
  function pruneStats() {
    const st = state.settings;
    const days = (st.stats && st.stats.days) || {};
    const keys = Object.keys(days).sort();
    const keep = 400;
    if (keys.length <= keep) return;
    for (const k of keys.slice(0, keys.length - keep)) delete days[k];
  }

  /** 汇总某段区间内的时长：返回 {read, listen, comic, total} */
  function sumReadingTime(fromTs, toTs) {
    const days = (state.settings.stats && state.settings.stats.days) || {};
    const from = dayKey(fromTs);
    const to = dayKey(toTs);
    const out = { read: 0, listen: 0, comic: 0, total: 0 };
    for (const k of Object.keys(days)) {
      if (k < from || k > to) continue;
      const d = days[k] || {};
      out.read += d.read || 0;
      out.listen += d.listen || 0;
      out.comic += d.comic || 0;
    }
    out.total = out.read + out.listen + out.comic;
    return out;
  }

  /* ---- 隐私空间 ---- */
  const PRIV_HASH_ITER = 120000;

  function privCfg() {
    if (!state.settings.privacy || typeof state.settings.privacy !== 'object') {
      state.settings.privacy = { passwordHash: '', salt: '', locked: true };
    }
    return state.settings.privacy;
  }

  /** 隐私空间是否已设密码 */
  function privacyHasPassword() { return !!privCfg().passwordHash; }
  /** 隐私空间当前是否处于解锁状态 */
  function privacyUnlocked() { return !privacyHasPassword() ? false : !privCfg().locked; }

  /** PBKDF2-SHA256（WebCrypto），存 hash 不存明文 */
  async function hashPassword(pass, saltHex) {
    const enc = new TextEncoder();
    const salt = saltHex ? hexToBuf(saltHex) : crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', enc.encode(String(pass)), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: PRIV_HASH_ITER, hash: 'SHA-256' }, key, 256);
    return { hash: bufToHex(new Uint8Array(bits)), salt: bufToHex(new Uint8Array(salt)) };
  }
  function bufToHex(buf) {
    return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  function hexToBuf(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  async function setPrivacyPassword(pass) {
    const { hash, salt } = await hashPassword(pass);
    const cfg = privCfg();
    cfg.passwordHash = hash;
    cfg.salt = salt;
    cfg.locked = false;      // 刚设置完保持解锁，避免立刻要求再输一次
    saveSettings();
    return true;
  }

  async function checkPrivacyPassword(pass) {
    const cfg = privCfg();
    if (!cfg.passwordHash) return false;
    const { hash } = await hashPassword(pass, cfg.salt);
    return hash === cfg.passwordHash;
  }

  async function unlockPrivacy(pass) {
    const ok = await checkPrivacyPassword(pass);
    if (!ok) return false;
    privCfg().locked = false;
    saveSettings();
    return true;
  }

  function lockPrivacy() {
    if (!privacyHasPassword()) return;
    privCfg().locked = true;
    saveSettings();
  }

  async function changePrivacyPassword(oldPass, newPass) {
    const ok = await checkPrivacyPassword(oldPass);
    if (!ok) return false;
    await setPrivacyPassword(newPass);
    return true;
  }

  /** 忘记密码：清空密码与隐私空间内全部条目（由调用方负责删文件） */
  function resetPrivacy() {
    const ids = state.index.books.filter((b) => b.private).map((b) => b.id);
    state.index.books = state.index.books.filter((b) => !b.private);
    state.settings.privacy = { passwordHash: '', salt: '', locked: true };
    saveSettings();
    return ids;
  }

  function setPrivate(ids, on) {
    const set = new Set(ids);
    state.index.books.forEach((b) => {
      if (!set.has(b.id)) return;
      if (on) { b.private = true; b.favorite = false; }
      else { b.private = false; }
    });
    save();
  }
  function privateBooks() { return state.index.books.filter((b) => b.private); }

  /* ---- 搜索模块的年份 / 语言 / 格式筛选 ---- */

  /** 把各种写法的语言标记归一成 zh / en / ja / ko / other */
  function langGroup(raw) {
    const s = String(raw || '').toLowerCase().trim();
    if (!s) return '';
    if (/^(zh|chi|zho|cmn)/.test(s) || s.includes('chinese') || s.includes('中文')) return 'zh';
    if (/^(en|eng)/.test(s) || s.includes('english')) return 'en';
    if (/^(ja|jpn)/.test(s) || s.includes('japanese') || s.includes('日本語')) return 'ja';
    if (/^(ko|kor)/.test(s) || s.includes('korean') || s.includes('한국')) return 'ko';
    return 'other';
  }

  function applySearchFilters(list) {
    const cfg = state.settings.search || {};
    let out = list;

    // 年份
    if (cfg.year && cfg.year !== 'all') {
      if (cfg.year === 'unknown') out = out.filter((b) => !b.year);
      else out = out.filter((b) => Number(b.year) === Number(cfg.year));
    }

    // 语言
    if (cfg.lang && cfg.lang !== 'all') {
      out = out.filter((b) => langGroup(b.language) === cfg.lang);
    }

    // 格式
    if (cfg.format && cfg.format !== 'all') {
      out = out.filter((b) => String(b.format || '').toUpperCase() === String(cfg.format).toUpperCase());
    }
    return out;
  }

  /* ---- v1.8.0：搜索历史 ---- */
  const SEARCH_HISTORY_MAX = 12;

  /** 记一条搜索历史（去重、最近的排前面） */
  function pushSearchHistory(kw) {
    const q = String(kw || '').trim();
    if (!q) return;
    const cfg = state.settings.search;
    if (!Array.isArray(cfg.history)) cfg.history = [];
    const rest = cfg.history.filter((x) => x !== q);
    rest.unshift(q);
    cfg.history = rest.slice(0, SEARCH_HISTORY_MAX);
    saveSettings();
  }

  /** 清空搜索历史 */
  function clearSearchHistory() {
    state.settings.search.history = [];
    saveSettings();
  }

  /** 统计当前书库中可用的年份与格式，供筛选下拉框动态生成 */
  function searchFacets() {
    const pool = state.index.books.filter((b) => !b.private);
    const years = new Set();
    const formats = new Set();
    let unknownYear = 0;
    for (const b of pool) {
      if (b.year) years.add(Number(b.year));
      else unknownYear++;
      if (b.format) formats.add(String(b.format).toUpperCase());
    }
    return {
      years: [...years].sort((a, b) => b - a),
      formats: [...formats].sort(),
      unknownYear,
      langs: ['zh', 'en', 'ja', 'ko', 'other'],
    };
  }

  /* ---- 过滤 / 排序 ---- */
  function filtered() {
    /*
     * v1.10.0（#4）：搜索模块用全局 query（会同时打网络书源）；
     * 其余模块用各自的 localQuery，只在模块内部过滤，互不串味。
     */
    const localKey = state.localQuery && state.localQuery[state.view];
    const q = (state.view === 'search' ? state.query : (localKey || '')).trim().toLowerCase();
    let list = state.index.books.slice();

    // 隐私内容永不进入书架 / 收藏 / 最近阅读
    if (state.view !== 'privacy') list = list.filter((b) => !b.private);

    // v1.8.0：漫画独立成模块，书架 / 最近阅读 / 收藏 不再混入漫画
    if (state.view !== 'comics' && state.view !== 'privacy') {
      list = list.filter((b) => U.typeKey(b) !== 'comic');
    }
    /*
     * v1.9.0：有声书（含单集音频）同样独立成模块。
     * 之前只在 audiobooks 视图里「额外包含」audio/audiobook，却没有在其他
     * 视图里排除它们，于是导入的 mp3 会同时出现在书架和有声书两处——
     * 用户在书架里看到一堆「没有正文的音频」，观感就是导入出了问题。
     * 隐私空间例外：那里是用户自己挑进去的，什么类型都应照原样显示。
     */
    if (state.view !== 'audiobooks' && state.view !== 'privacy') {
      list = list.filter((b) => {
        const k = U.typeKey(b);
        return k !== 'audiobook' && k !== 'audio';
      });
    }

    if (state.view === 'favorites') list = list.filter((b) => b.favorite);
    if (state.view === 'recent') list = list.filter((b) => b.lastReadAt);
    // 有声书模块：有声书（多轨）与单集音频都归入此处
    if (state.view === 'audiobooks') {
      list = list.filter((b) => {
        const k = U.typeKey(b);
        return k === 'audiobook' || k === 'audio';
      });
    }
    // v1.8.0：漫画模块
    if (state.view === 'comics') list = list.filter((b) => U.typeKey(b) === 'comic');
    /*
     * v1.19.5（#1）：默认分组过滤语义。
     * · 选中某个分组：按 bookInShelf 过滤（默认分组 = 未归属任何自定义分组的条目）；
     * · 未选分组（shelfId=null）且处于带分组的四个模块时：模块首页即默认分组，
     *   同样只显示「未归属自定义分组」的条目 —— 条目被移动到其它分组后，
     *   在默认分组（模块首页）里自然不再显示。
     */
    if (state.shelfId) {
      list = list.filter((b) => bookInShelf(b, state.shelfId));
    } else if (GROUP_MODULES.includes(state.view)) {
      const defId = defaultShelfIdOf(state.view);
      if (defId) list = list.filter((b) => bookInShelf(b, defId));
    }

    const ft = state.settings.filterType;
    if (ft === 'book' || ft === 'text' || ft === 'audio' || ft === 'comic' || ft === 'audiobook') {
      list = list.filter((b) => U.typeKey(b) === ft);
    }
    if (ft === 'fav') list = list.filter((b) => b.favorite);
    if (ft === 'unread') list = list.filter((b) => (b.progress || 0) < 0.995);
    if (ft === 'reading') list = list.filter((b) => (b.progress || 0) > 0 && (b.progress || 0) < 0.995);
    if (ft === 'done') list = list.filter((b) => (b.progress || 0) >= 0.995);

    if (q) {
      list = list.filter((b) =>
        (b.title || '').toLowerCase().includes(q) ||
        (b.author || '').toLowerCase().includes(q) ||
        (b.sourceName || '').toLowerCase().includes(q) ||
        (b.format || '').toLowerCase().includes(q) ||
        (b.tags || []).some((x) => String(x).toLowerCase().includes(q)));
    }

    /*
     * v1.8.0：搜索界面只呈现「搜出来的东西」。
     * 未输入关键词时直接返回空列表——否则整个书库都会被当成「搜索结果」
     * 铺在搜索页上，既不符合搜索模块的语义，也让用户误以为导入内容被检索到了。
     */
    if (state.view === 'search') {
      if (!q) return [];
      list = applySearchFilters(list);
    }

    const isSearch = state.view === 'search';
    const key = isSearch ? state.settings.search.sortKey : state.settings.sortKey;
    const dir = (isSearch ? state.settings.search.sortDir : state.settings.sortDir) === 'asc' ? 1 : -1;
    const cmp = (a, b) => {
      let va, vb;
      switch (key) {
        case 'title': va = (a.title || '').toLowerCase(); vb = (b.title || '').toLowerCase(); break;
        case 'author': va = (a.author || '').toLowerCase(); vb = (b.author || '').toLowerCase(); break;
        // 漫画按页数参与"字数"排序，否则整类都排在末尾
        case 'words': va = a.words || (a.comic && a.comic.pageCount) || 0;
          vb = b.words || (b.comic && b.comic.pageCount) || 0; break;
        case 'progress': va = a.progress || 0; vb = b.progress || 0; break;
        case 'size': va = a.bytes || 0; vb = b.bytes || 0; break;
        case 'recent': va = a.lastReadAt || 0; vb = b.lastReadAt || 0; break;
        case 'year': va = Number(a.year) || 0; vb = Number(b.year) || 0; break;
        case 'format': va = String(a.format || '').toUpperCase(); vb = String(b.format || '').toUpperCase(); break;
        // relevance：标题命中优先于作者命中，短标题更靠前，最后回落到添加时间
        case 'relevance': {
          const qq = q || '';
          const score = (x) => {
            if (!qq) return 0;
            const ti = (x.title || '').toLowerCase();
            const au = (x.author || '').toLowerCase();
            let s = 0;
            if (ti === qq) s += 100;
            else if (ti.startsWith(qq)) s += 60;
            else if (ti.includes(qq)) s += 40;
            if (au === qq) s += 30;
            else if (au.includes(qq)) s += 15;
            if ((x.sourceName || '').toLowerCase().includes(qq)) s += 6;
            if ((x.format || '').toLowerCase().includes(qq)) s += 4;
            return s;
          };
          const sa = score(a), sb = score(b);
          if (sa !== sb) return (sa - sb) * dir;
          const la = (a.title || '').length, lb = (b.title || '').length;
          if (la !== lb) return (la - lb) * dir;
          return ((a.addedAt || 0) - (b.addedAt || 0)) * dir;
        }
        default: va = a.addedAt || 0; vb = b.addedAt || 0;
      }
      if (typeof va === 'string') {
        const r = va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' });
        return r * dir;
      }
      return (va - vb) * dir;
    };
    list.sort(cmp);

    if (state.view === 'recent') list.sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
    return list;
  }

  /**
   * v1.19.0（#9）：查找与给定书名同名的已有条目（用于「加入书架时提示是否替换」）。
   *
   * 匹配规则：书名归一（去首尾空白、忽略大小写）后完全相同即算同名。
   * 如果调用方能给出作者，则优先返回作者也一致的那一条；没有作者信息时，
   * 退回第一条同名条目——用户要的是「同名提醒」，宁可多提醒也别漏。
   * 排除 excludeId（避免「自己更新自己」被当成同名冲突）。
   */
  function findSameTitle(title, author, excludeId) {
    const nm = String(title || '').trim().toLowerCase();
    if (!nm) return null;
    const au = String(author || '').trim().toLowerCase();
    const list = (state.index.books || []).filter((b) => b && b.id !== excludeId);
    let fallback = null;
    for (const b of list) {
      if (String(b.title || '').trim().toLowerCase() !== nm) continue;
      if (!fallback) fallback = b;
      if (!au) return b;
      const ba = String(b.author || '').trim().toLowerCase();
      if (ba && ba === au) return b;
    }
    return fallback;
  }

  window.S = {
    state, DEFAULT_SETTINGS, deepMerge,
    load, save, saveNow, saveSettings,
    books, findBook, findSameTitle, shelves, shelfBookCount,
    shelvesOf, shelfBelongsTo, moduleOfBook, GROUP_MODULES,
    /* v1.19.5（#1）：默认分组 */
    DEFAULT_SHELF_NAME, defaultShelfOf, defaultShelfIdOf, isDefaultShelf, bookInShelf,
    ensureDefaultShelves, moduleBooks,
    upsertBook, removeBooks, toggleFavorite, setProgress,
    privacyHasPassword, privacyUnlocked, setPrivacyPassword, checkPrivacyPassword,
    unlockPrivacy, lockPrivacy, changePrivacyPassword, resetPrivacy, setPrivate, privateBooks,
    addShelf, renameShelf, removeShelf, moveBooks,
    filtered, searchFacets, langGroup, applySearchFilters,
    pushSearchHistory, clearSearchHistory, SEARCH_HISTORY_MAX,
    dayKey, addReadingTime, sumReadingTime,
  };
})();
