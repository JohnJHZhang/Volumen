/* ============================================================
   v1.19.5（#3）书源制作（Source Studio）
   - 「一键制作书源」更名为「书源制作」：保留原有一键探测（tools.js 中 mkState 那套），
     并新增一个「书源制作」子面板，功能全量参考 Legado Web 的书源管理页：
       · 左：7 组全量字段表单（基础 / 搜索 / 发现 / 详情 / 目录 / 正文 / 其他）
       · 中：9 个工具动作（推送 / 拉取 / 生成 / 编辑 / 清空 / 撤销 / 重做 / 调试 / 保存）
       · 右：4 个标签页（编辑源 JSON / 调试源 / 源列表 / 帮助信息）
   - 表单字段就是 Legado「书源」原生结构（bookSourceName / ruleSearch / ruleToc…），
     生成的 JSON 可直接导入「阅读」APP；本软件保存时再经主进程 normalizeSource 规范化入书库。
   - 不依赖任何第三方库；所有 DOM 由本文件按字段配置渲染。
   ============================================================ */
(function () {
  'use strict';

  const { $, $$, esc, t } = U;
  const BKS = {};

  /* ======================= 字段配置（Legado 书源原生字段） =======================
     与参考站 vo 配置一一对应：title / id / type / hint / required / namespace / array
  ======================================================================== */
  const FIELDS = {
    base: {
      name: 'bs.g.base',
      children: [
        { title: '源类型', id: 'bookSourceType', type: 'Array', array: ['文本', '音频', '图片', '文件', '视频'], required: true },
        { title: '源域名', id: 'bookSourceUrl', type: 'String', hint: '通常填写网站主页,例: https://www.qidian.com', required: true },
        { title: '源名称', id: 'bookSourceName', type: 'String', hint: '会显示在源列表', required: true },
        { title: '源分组', id: 'bookSourceGroup', type: 'String', hint: '描述源的特征信息' },
        { title: '源注释', id: 'bookSourceComment', type: 'String', hint: '描述源作者和状态' },
        { title: '登录地址', id: 'loginUrl', type: 'String', hint: '填写网站登录网址,仅在需要登录的源有用' },
        { title: '登录界面', id: 'loginUi', type: 'String', hint: '自定义登录界面' },
        { title: '登录检测', id: 'loginCheckJs', type: 'String', hint: '登录检测js' },
        { title: '封面解密', id: 'coverDecodeJs', type: 'String', hint: '封面解密js' },
        { title: '链接验证', id: 'bookUrlPattern', type: 'String', hint: '书籍URL正则，当详情页URL与源URL的域名不一致时有效，用于添加网址' },
        { title: '请求头', id: 'header', type: 'String', hint: '客户端标识' },
        { title: '变量说明', id: 'variableComment', type: 'String', hint: '书源变量说明' },
        { title: '并发率', id: 'concurrentRate', type: 'String', hint: '并发率，如1000(访问间隔1000ms)或者1/1000(1000ms内访问1次)' },
        { title: 'js库', id: 'jsLib', type: 'String', hint: 'js库, 可填写js或者key-value object获取在线js文件' },
      ],
    },
    search: {
      name: 'bs.g.search',
      children: [
        { title: '搜索地址', id: 'searchUrl', type: 'String', hint: '[域名可省略]/search.php@kw={{key}}' },
        { title: '校验文字', ns: 'ruleSearch', id: 'checkKeyWord', type: 'String', hint: '校验关键字，强烈建议填写' },
        { title: '列表规则', ns: 'ruleSearch', id: 'bookList', type: 'String', hint: '选择书籍节点 (规则结果为List<Element>)' },
        { title: '书名规则', ns: 'ruleSearch', id: 'name', type: 'String', hint: '选择节点书名 (规则结果为String)' },
        { title: '作者规则', ns: 'ruleSearch', id: 'author', type: 'String', hint: '选择节点作者 (规则结果为String)' },
        { title: '分类规则', ns: 'ruleSearch', id: 'kind', type: 'String', hint: '选择节点分类信息 (规则结果为String)' },
        { title: '字数规则', ns: 'ruleSearch', id: 'wordCount', type: 'String', hint: '选择节点字数信息 (规则结果为String)' },
        { title: '最新章节', ns: 'ruleSearch', id: 'lastChapter', type: 'String', hint: '选择节点最新章节 (规则结果为String)' },
        { title: '简介规则', ns: 'ruleSearch', id: 'intro', type: 'String', hint: '选择节点书籍简介 (规则结果为String)' },
        { title: '封面规则', ns: 'ruleSearch', id: 'coverUrl', type: 'String', hint: '选择节点书籍封面 (规则结果为String类型的url)' },
        { title: '详情地址', ns: 'ruleSearch', id: 'bookUrl', type: 'String', hint: '选择书籍详情页网址 (规则结果为String类型的url)' },
      ],
    },
    find: {
      name: 'bs.g.find',
      children: [
        { title: '发现地址', id: 'exploreUrl', type: 'String', hint: '单个发现格式<name>::<url>或者{url:<url>,title:<name>,style:...}；前者用换行符或者&&连接，后者放在数组内；可用js动态生成' },
        { title: '列表规则', ns: 'ruleExplore', id: 'bookList', type: 'String', hint: '选择书籍节点 (规则结果为List<Element>)' },
        { title: '书名规则', ns: 'ruleExplore', id: 'name', type: 'String', hint: '选择节点书名 (规则结果为String)' },
        { title: '作者规则', ns: 'ruleExplore', id: 'author', type: 'String', hint: '选择节点作者 (规则结果为String)' },
        { title: '分类规则', ns: 'ruleExplore', id: 'kind', type: 'String', hint: '选择节点分类信息 (规则结果为String)' },
        { title: '字数规则', ns: 'ruleExplore', id: 'wordCount', type: 'String', hint: '选择节点字数信息 (规则结果为String)' },
        { title: '最新章节', ns: 'ruleExplore', id: 'lastChapter', type: 'String', hint: '选择节点最新章节 (规则结果为String)' },
        { title: '简介规则', ns: 'ruleExplore', id: 'intro', type: 'String', hint: '选择节点书籍简介 (规则结果为String)' },
        { title: '封面规则', ns: 'ruleExplore', id: 'coverUrl', type: 'String', hint: '选择节点书籍封面 (规则结果为String类型的url)' },
        { title: '详情地址', ns: 'ruleExplore', id: 'bookUrl', type: 'String', hint: '选择书籍详情页网址 (规则结果为String类型的url)' },
      ],
    },
    detail: {
      name: 'bs.g.detail',
      children: [
        { title: '预处理', ns: 'ruleBookInfo', id: 'init', type: 'String', hint: '用于加速详情信息检索，只支持AllInOne规则' },
        { title: '书名规则', ns: 'ruleBookInfo', id: 'name', type: 'String', hint: '选择节点书名 (规则结果为String)' },
        { title: '作者规则', ns: 'ruleBookInfo', id: 'author', type: 'String', hint: '选择节点作者 (规则结果为String)' },
        { title: '分类规则', ns: 'ruleBookInfo', id: 'kind', type: 'String', hint: '选择节点分类信息 (规则结果为String)' },
        { title: '字数规则', ns: 'ruleBookInfo', id: 'wordCount', type: 'String', hint: '选择节点字数信息 (规则结果为String)' },
        { title: '最新章节', ns: 'ruleBookInfo', id: 'lastChapter', type: 'String', hint: '选择节点最新章节 (规则结果为String)' },
        { title: '简介规则', ns: 'ruleBookInfo', id: 'intro', type: 'String', hint: '选择节点书籍简介 (规则结果为String)' },
        { title: '封面规则', ns: 'ruleBookInfo', id: 'coverUrl', type: 'String', hint: '选择节点书籍封面 (规则结果为String类型的url)' },
        { title: '目录地址', ns: 'ruleBookInfo', id: 'tocUrl', type: 'String', hint: '选择书籍详情页网址 (规则结果为String类型的url, 与详情页相同时可省略)' },
        { title: '修改书籍', ns: 'ruleBookInfo', id: 'canReName', type: 'String', hint: '允许修改书名作者(规则结果为String类型, 默认不允许)' },
        { title: '下载URL', ns: 'ruleBookInfo', id: 'downloadUrls', type: 'String', hint: '文件类书源下载地址 (规则结果为String类型的url, 多个链接返回数组)' },
      ],
    },
    directory: {
      name: 'bs.g.directory',
      children: [
        { title: '更新前JS', ns: 'ruleToc', id: 'preUpdateJs', type: 'String', hint: '更新目录前调用JS 动态更新目录链接' },
        { title: '列表规则', ns: 'ruleToc', id: 'chapterList', type: 'String', hint: '选择目录列表的章节节点 (规则结果为List<Element>)' },
        { title: '章节名称', ns: 'ruleToc', id: 'chapterName', type: 'String', hint: '选择章节名称 (规则结果为String)' },
        { title: '章节地址', ns: 'ruleToc', id: 'chapterUrl', type: 'String', hint: '选择章节链接 (规则结果为String类型的Url)' },
        { title: '标题处理', ns: 'ruleToc', id: 'formatJs', type: 'String', hint: '遍历去重后的章节列表的回调，提供index(章节序号从1开始)、title(章节标题)变量，额外提供gInt(初始值0)，返回值作为新的标题' },
        { title: '卷名标识', ns: 'ruleToc', id: 'isVolume', type: 'String', hint: '章节名称是否是卷名 (规则结果为Bool)' },
        { title: '章节信息', ns: 'ruleToc', id: 'updateTime', type: 'String', hint: '选择章节信息（如更新时间） (规则结果为String)' },
        { title: '收费标识', ns: 'ruleToc', id: 'isVip', type: 'String', hint: '章节是否为VIP章节 (规则结果为Bool)' },
        { title: '购买标识', ns: 'ruleToc', id: 'isPay', type: 'String', hint: '章节是否为已购买 (规则结果为Bool)' },
        { title: '翻页规则', ns: 'ruleToc', id: 'nextTocUrl', type: 'String', hint: '选择目录下一页链接 (规则结果为List<String>或String)' },
      ],
    },
    content: {
      name: 'bs.g.content',
      children: [
        { title: '正文规则', ns: 'ruleContent', id: 'content', type: 'String', hint: '选择正文内容 (规则结果为String)' },
        { title: '副文规则', ns: 'ruleContent', id: 'subContent', type: 'String', hint: '选择副文内容 (规则结果为String)' },
        { title: '标题规则', ns: 'ruleContent', id: 'title', type: 'String', hint: '获取结果将会覆盖章节标题 (规则结果为String)' },
        { title: '翻页规则', ns: 'ruleContent', id: 'nextContentUrl', type: 'String', hint: '选择下一分页(不是下一章)链接 (规则结果为String类型的Url)' },
        { title: '脚本注入', ns: 'ruleContent', id: 'webJs', type: 'String', hint: '注入javascript，用于模拟鼠标点击等，必须有返回值，一般为String类型' },
        { title: '资源正则', ns: 'ruleContent', id: 'sourceRegex', type: 'String', hint: '匹配资源的url特征，用于嗅探' },
        { title: '替换规则', ns: 'ruleContent', id: 'replaceRegex', type: 'String', hint: '多页内容合并后替换，用于正文净化' },
        { title: '图片样式', ns: 'ruleContent', id: 'imageStyle', type: 'String', hint: 'FULL:铺满 不填:默认样式' },
        { title: '图片解密', ns: 'ruleContent', id: 'imageDecode', type: 'String', hint: '填写JavaScript 返回解密图片的bytes ' },
        { title: '购买操作', ns: 'ruleContent', id: 'payAction', type: 'String', hint: '填写JavaScript 返回购买链接或者调用购买接口' },
        { title: '回调操作', ns: 'ruleContent', id: 'callBackJs', type: 'String', hint: '填写JavaScript 变量event为事件对象名称' },
      ],
    },
    other: {
      name: 'bs.g.other',
      children: [
        { title: '启用搜索', id: 'enabled', type: 'Boolean' },
        { title: '启用发现', id: 'enabledExplore', type: 'Boolean' },
        { title: 'CookieJar', id: 'enabledCookieJar', type: 'Boolean' },
        { title: '启用事件监听', id: 'eventListener', type: 'Boolean' },
        { title: '启用定制按钮', id: 'customButton', type: 'Boolean' },
        { title: '搜索权重', id: 'weight', type: 'Number' },
        { title: '排序编号', id: 'customOrder', type: 'Number' },
      ],
    },
  };
  const SECTIONS = ['base', 'search', 'find', 'detail', 'directory', 'content', 'other'];
  const NS_KEYS = ['ruleSearch', 'ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent'];

  /* 工具栏动作：与参考站 ToolBar 9 项一一对应 */
  const TOOLS = [
    { key: 'push', cls: '', act: () => actPush() },
    { key: 'pull', cls: '', act: () => actPull() },
    { key: 'gen', cls: '', act: () => actGen() },
    { key: 'edit', cls: '', act: () => actEdit() },
    { key: 'clear', cls: 'ghost', act: () => actClear() },
    { key: 'undo', cls: 'ghost', act: () => actUndo() },
    { key: 'redo', cls: 'ghost', act: () => actRedo() },
    { key: 'debug', cls: '', act: () => actDebug() },
    { key: 'save', cls: 'primary', act: () => actSave() },
  ];

  /* 帮助条目（对应参考站 SourceHelp 的链接清单与正则提示） */
  const HELP_IDS = ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8', 'i9'];

  /* ======================= 状态 ======================= */
  function blankSource() {
    return {
      ruleSearch: {}, ruleExplore: {}, ruleBookInfo: {}, ruleToc: {}, ruleContent: {},
      bookSourceType: 0, enabled: true, enabledExplore: true,
    };
  }
  const st = {
    cur: blankSource(),          // 当前编辑的 Legado 书源对象
    list: [],                    // 源列表（工作区）
    saved: new Set(),            // 书库里已存在的书源 URL
    failed: new Set(),           // 最近一次推送校验失败的 URL
    sel: new Set(),              // 源列表勾选
    filter: '',
    rtab: 'editTab',             // 右侧标签页
    sub: 'auto',                 // 子标签：auto | studio
    debugBusy: false,
    undo: [],
    redo: [],
    inited: false,
    bound: false,
  };

  const clone = (o) => JSON.parse(JSON.stringify(o || {}));

  function isEmptyVal(v) {
    if (v === undefined || v === null) return true;
    if (typeof v === 'string') return !v.trim();
    if (Array.isArray(v)) return v.length === 0;
    return false;
  }
  function validSource(s) {
    return !!s && !isEmptyVal(s.bookSourceName) && !isEmptyVal(s.bookSourceUrl) && !isEmptyVal(s.bookSourceType);
  }
  /** 递归清理空串 / null / 纯空白字符串（对应参考站 Ne） */
  function cleanDeep(o) {
    if (!o || typeof o !== 'object') return o;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (v === '' || v === null || (typeof v === 'string' && !v.trim())) delete o[k];
      else if (v && typeof v === 'object' && !Array.isArray(v)) cleanDeep(v);
    }
    return o;
  }
  function normCur() {
    NS_KEYS.forEach((k) => {
      if (!st.cur[k] || typeof st.cur[k] !== 'object' || Array.isArray(st.cur[k])) st.cur[k] = {};
    });
    return st.cur;
  }

  /* ======================= 内部结构 → Legado（拉取源用） =======================
     normalizeSource 入库后是内部结构（name/url/search/detail/toc/chapter），
     拉回制作台要还原成 Legado 字段。只还原本软件支持的字段，扩展字段不保留。
  ========================================================================== */
  function internalToLegado(s) {
    s = s || {};
    const se = s.search || {}, de = s.detail || {}, to = s.toc || {}, ch = s.chapter || {};
    let searchUrl = se.url || s.searchUrl || '';
    const opt = {};
    if (se.method) opt.method = se.method;
    if (se.body) opt.body = se.body;
    if (se.charset) opt.charset = se.charset;
    if (se.contentType) opt.contentType = se.contentType;
    if (se.retry) opt.retry = se.retry;
    if (se.headers && Object.keys(se.headers).length) opt.headers = se.headers;
    if (Object.keys(opt).length) searchUrl += ',' + JSON.stringify(opt);
    const login = s.login || {};
    let loginUi = login.ui || s.loginUi || '';
    if (loginUi && typeof loginUi === 'object') loginUi = JSON.stringify(loginUi);
    return {
      bookSourceName: s.name || s.bookSourceName || '',
      bookSourceUrl: s.url || s.bookSourceUrl || '',
      bookSourceGroup: s.group || s.bookSourceGroup || '',
      bookSourceComment: s.comment || s.bookSourceComment || '',
      bookSourceType: Number(s.type != null ? s.type : s.bookSourceType) || 0,
      enabled: s.enabled !== false,
      enabledExplore: s.enabledExplore !== false,
      exploreUrl: s.exploreUrl || '',
      searchUrl,
      checkKeyWord: s.checkKeyWord || '',
      bookUrlPattern: s.bookUrlPattern || '',
      loginUrl: login.url || s.loginUrl || '',
      loginUi,
      header: se.headers && Object.keys(se.headers).length ? JSON.stringify(se.headers) : '',
      weight: Number(s.weight) || 0,
      ruleSearch: {
        bookList: se.list || se.bookList || '',
        name: se.name || '',
        author: se.author || '',
        kind: se.kind || '',
        wordCount: se.wordCount || '',
        lastChapter: se.lastChapter || '',
        intro: se.intro || '',
        coverUrl: se.cover || se.coverUrl || '',
        bookUrl: se.link || se.bookUrl || '',
      },
      ruleExplore: {},
      ruleBookInfo: {
        init: de.init || '',
        name: de.name || '',
        author: de.author || '',
        kind: de.kind || '',
        wordCount: de.wordCount || '',
        lastChapter: de.lastChapter || '',
        intro: de.intro || '',
        coverUrl: de.cover || de.coverUrl || '',
        tocUrl: de.tocUrl || '',
      },
      ruleToc: {
        chapterList: to.list || to.chapterList || '',
        chapterName: to.name || to.chapterName || '',
        chapterUrl: to.link || to.chapterUrl || '',
        nextTocUrl: to.nextTocUrl || '',
        isVolume: to.isVolume || '',
        updateTime: to.updateTime || '',
      },
      ruleContent: {
        content: ch.content || '',
        subContent: ch.subContent || '',
        title: ch.title || '',
        nextContentUrl: ch.nextContentUrl || '',
      },
    };
  }

  /* ======================= 表单渲染 ======================= */
  function fieldHTML(f) {
    const ns = f.ns || '';
    const req = f.required ? ' <i class="bs-req" title="必填">*</i>' : '';
    const attrs = `data-bs-id="${esc(f.id)}" data-bs-ns="${esc(ns)}"`;
    let ctl = '';
    if (f.type === 'String') {
      ctl = `<textarea class="bs-in" rows="1" spellcheck="false" ${attrs} placeholder="${esc(f.hint || '')}"></textarea>`;
    } else if (f.type === 'Boolean') {
      ctl = `<div class="switch bs-sw" role="switch" tabindex="0" ${attrs}></div>`;
    } else if (f.type === 'Number') {
      ctl = `<input class="bs-in bs-num" type="number" min="0" ${attrs}>`;
    } else if (f.type === 'Array') {
      ctl = `<div class="bs-opts" ${attrs}>` + (f.array || []).map((name, i) =>
        `<span class="bs-opt" role="button" tabindex="0" data-bs-v="${i}">${esc(name)}</span>`).join('') + '</div>';
    }
    const empty = (f.type === 'String' || f.type === 'Number' || f.type === 'Array') ? '' : '';
    return `<div class="bs-f ${req ? 'is-req' : ''}">
      <span class="bs-fl">${esc(f.title)}${req}</span>
      <div class="bs-fc">${ctl}${empty}<span class="bs-fh${f.hint ? '' : ' hide'}">${esc(f.hint || '')}</span></div>
    </div>`;
  }

  function buildForm() {
    const box = $('#bsForm');
    if (!box) return;
    box.innerHTML = SECTIONS.map((sec, i) => {
      const g = FIELDS[sec];
      return `<details class="bs-grp" data-bs-sec="${sec}" ${i < 2 ? 'open' : ''}>
        <summary class="bs-grp-h"><span class="bs-grp-t">${esc(t(g.name))}</span><i class="bs-grp-n">${g.children.length}</i></summary>
        <div class="bs-grp-b">${g.children.map(fieldHTML).join('')}</div>
      </details>`;
    }).join('');
    // 每组的汉字段名只在中文界面下显示（其余语言显示配置里的中文原名，Legado 术语本就是中文）
    syncForm();
    bindFormOnce();
  }

  function growTA(n) {
    if (!n || n.tagName !== 'TEXTAREA') return;
    n.style.height = 'auto';
    const h = Math.max(30, Math.min(220, n.scrollHeight || 30));
    n.style.height = h + 'px';
  }

  function syncForm() {
    const box = $('#bsForm');
    if (!box) return;
    const cur = st.cur || {};
    $$('[data-bs-id]', box).forEach((n) => {
      const ns = n.dataset.bsNs || '';
      const id = n.dataset.bsId;
      const holder = ns ? (cur[ns] || {}) : cur;
      const v = holder ? holder[id] : undefined;
      if (n.classList.contains('bs-sw')) {
        n.classList.toggle('on', !!v);
      } else if (n.classList.contains('bs-opts')) {
        const sel = Array.isArray(v) ? v : (v === undefined || v === null || v === '' ? [] : [v]);
        $$('.bs-opt', n).forEach((o) => o.classList.toggle('on', sel.map(Number).includes(Number(o.dataset.bsV))));
      } else if (n.tagName === 'TEXTAREA') {
        n.value = v == null ? '' : String(v);
        growTA(n);
      } else {
        n.value = v == null ? '' : String(v);
      }
    });
  }

  function setVal(ns, id, v) {
    const cur = normCur();
    if (ns) {
      if (!cur[ns] || typeof cur[ns] !== 'object') cur[ns] = {};
      cur[ns][id] = v;
    } else {
      cur[id] = v;
    }
  }

  function bindFormOnce() {
    const box = $('#bsForm');
    if (!box || box.__bsBound) return;
    box.__bsBound = true;
    box.addEventListener('input', (e) => {
      const n = e.target.closest('[data-bs-id]');
      if (!n) return;
      const ns = n.dataset.bsNs || '';
      const id = n.dataset.bsId;
      if (n.classList.contains('bs-num')) {
        const raw = n.value.trim();
        setVal(ns, id, raw === '' ? '' : Number(raw));
      } else if (n.tagName === 'TEXTAREA') {
        setVal(ns, id, n.value);
        growTA(n);
      }
    });
    box.addEventListener('click', (e) => {
      const sw = e.target.closest('.bs-sw');
      if (sw) {
        const ns = sw.dataset.bsNs || '';
        const id = sw.dataset.bsId;
        const holder = ns ? (st.cur[ns] || {}) : st.cur;
        const next = !(holder && holder[id]);
        setVal(ns, id, next);
        sw.classList.toggle('on', next);
        return;
      }
      const opt = e.target.closest('.bs-opt');
      if (opt) {
        const wrap = opt.closest('.bs-opts');
        if (!wrap) return;
        const ns = wrap.dataset.bsNs || '';
        const id = wrap.dataset.bsId;
        const val = Number(opt.dataset.bsV);
        /*
         * Legado 的 bookSourceType 是单个整数（0 文本 / 1 音频 / 2 图片 / 3 文件 / 4 视频），
         * 参考站用复选框组只是界面写法；这里按单选处理，写回数字，走 Number() 时不会被当成数组。
         */
        setVal(ns, id, val);
        $$('.bs-opt', wrap).forEach((o) => o.classList.toggle('on', Number(o.dataset.bsV) === val));
      }
    });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const sw = e.target.closest('.bs-sw');
      const opt = e.target.closest('.bs-opt');
      if (sw || opt) { e.preventDefault(); (sw || opt).click(); }
    });
  }

  /* ======================= 右侧标签页 ======================= */
  function setRTab(name) {
    st.rtab = name;
    $$('#bsRTabs .bs-rtab').forEach((b) => b.classList.toggle('on', b.dataset.bsRtab === name));
    const map = { editTab: '#bsPaneEdit', editDebug: '#bsPaneDebug', editList: '#bsPaneList', editHelp: '#bsPaneHelp' };
    Object.keys(map).forEach((k) => {
      const p = $(map[k]);
      if (p) p.classList.toggle('on', k === name);
    });
    if (name === 'editList') renderList();
  }

  function setSub(name) {
    st.sub = name === 'studio' ? 'studio' : 'auto';
    $$('#bsSubTabs .bs-subtab').forEach((b) => b.classList.toggle('on', b.dataset.bsTab === st.sub));
    const a = $('#bsPaneAuto'), s = $('#bsPaneStudio');
    if (a) a.classList.toggle('on', st.sub === 'auto');
    if (s) s.classList.toggle('on', st.sub === 'studio');
    if (st.sub === 'studio') {
      buildForm();
      setRTab(st.rtab || 'editTab');
      renderList();
      renderHelp();
    }
  }

  /* ======================= JSON 编辑源 ======================= */
  function pushJsonToTextarea() {
    const ta = $('#source-json');
    if (!ta) return;
    let txt = '';
    try { txt = JSON.stringify(st.cur, null, 4); } catch (_) { txt = ''; }
    ta.value = txt;
  }

  function parseJsonTextarea(silent) {
    const ta = $('#source-json');
    if (!ta) return false;
    const raw = String(ta.value || '').trim();
    if (!raw) { if (!silent) UI.toast(t('bs.msg.editErr'), 'err'); return false; }
    let obj;
    try { obj = JSON.parse(raw); } catch (_) { if (!silent) UI.toast(t('bs.msg.editErr'), 'err'); return false; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { if (!silent) UI.toast(t('bs.msg.editErr'), 'err'); return false; }
    snap();
    st.cur = obj;
    normCur();
    clearTimeout(parseJsonTextarea.__t);
    syncForm();
    return true;
  }

  /* ======================= 撤销 / 重做 ======================= */
  function snap() {
    try { st.undo.push(JSON.stringify(st.cur)); } catch (_) { return; }
    if (st.undo.length > 50) st.undo.shift();
    st.redo.length = 0;
  }
  function restore(json, msgKey) {
    try { st.cur = JSON.parse(json); } catch (_) { return; }
    normCur();
    pushJsonToTextarea();
    syncForm();
    UI.toast(t(msgKey));
  }
  function actUndo() {
    if (!st.undo.length) { UI.toast(t('bs.msg.noUndo')); return; }
    st.redo.push(JSON.stringify(st.cur));
    if (st.redo.length > 50) st.redo.shift();
    restore(st.undo.pop(), 'bs.msg.undo');
  }
  function actRedo() {
    if (!st.redo.length) { UI.toast(t('bs.msg.noRedo')); return; }
    st.undo.push(JSON.stringify(st.cur));
    if (st.undo.length > 50) st.undo.shift();
    restore(st.redo.pop(), 'bs.msg.redo');
  }

  /* ======================= 书库联动 ======================= */
  function libUrls() {
    const out = new Set();
    (S.state.index.sources || []).forEach((s) => { if (s && s.url) out.add(String(s.url)); });
    return out;
  }
  function syncLib(result) {
    if (result && Array.isArray(result.sources)) {
      S.state.index.sources = result.sources;
      try { S.saveSettings(); } catch (_) {}
    }
    if (st.cur && st.cur.bookSourceUrl) {
      st.saved = libUrls();
    }
    try { if (window.App && App.refreshCounts) App.refreshCounts(); } catch (_) {}
    try { if (window.SRC && SRC.render) SRC.render(); } catch (_) {}
  }

  /* ======================= 9 个工具动作 ======================= */
  async function importOne(src) {
    const r = await window.folio.makerImport({ source: src });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '导入失败' };
    syncLib(r.data);
    return { ok: true, data: r.data };
  }

  /* ⇈ 推送源：把源列表里通过校验的条目批量写入书库，失败条目标红 */
  async function actPush() {
    if (!st.list.length) { UI.toast(t('bs.msg.empty')); return; }
    // 当前正在编辑的源如果在列表里，先把它最新的内容同步进去
    const curUrl = st.cur && st.cur.bookSourceUrl;
    if (curUrl) {
      const hit = st.list.find((s) => String(s.bookSourceUrl || '') === String(curUrl));
      if (hit) Object.assign(hit, clone(st.cur));
    }
    const okList = [];
    st.failed.clear();
    st.list.forEach((s) => {
      const one = cleanDeep(clone(s));
      if (validSource(one)) okList.push(one);
      else if (one && one.bookSourceUrl) st.failed.add(String(one.bookSourceUrl));
    });
    if (!okList.length) {
      UI.toast(t('bs.msg.needFill'), 'err');
      setRTab('editList');
      renderList();
      return;
    }
    try {
      const r = await importOne(okList);
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error || '' }), 'err'); return; }
      const bad = st.list.length - okList.length;
      const nameOf = (r.data && r.data.added || []).map((a) => a.name).join('、');
      UI.toast(t('bs.msg.pushed', { total: st.list.length, ok: okList.length, bad }) + (nameOf ? ' · ' + nameOf : ''));
      st.saved = libUrls();
      setRTab('editList');
      renderList();
    } catch (e) {
      UI.toast(t('msg.err', { msg: String((e && e.message) || e) }), 'err');
    }
  }

  /* ⇊ 拉取源：把书库里的书源转为 Legado 结构填进源列表 */
  function actPull() {
    const arr = S.state.index.sources || [];
    st.list = arr.map((s) => internalToLegado(clone(s)));
    st.saved = libUrls();
    st.sel.clear();
    st.failed.clear();
    setRTab('editList');
    renderList();
    UI.toast(t('bs.msg.pulled', { n: st.list.length }));
  }

  /* ⋙ 生成源：把当前源序列化成 JSON 放到「编辑源」标签页 */
  function actGen() {
    normCur();
    pushJsonToTextarea();
    setRTab('editTab');
    UI.toast(t('bs.msg.gen'));
  }

  /* ⋘ 编辑源：把「编辑源」里的 JSON 解析回表单 */
  function actEdit() {
    if (parseJsonTextarea()) {
      UI.toast(t('bs.msg.edited'));
      setRTab('editTab');
    }
  }

  /* ✗ 清空表单 */
  function actClear() {
    snap();
    st.cur = blankSource();
    st.redo = [];
    pushJsonToTextarea();
    syncForm();
    UI.toast(t('bs.msg.cleared'));
  }

  /* ⇏ 调试源 */
  function actDebug() {
    setRTab('editDebug');
    runDebug();
  }

  /* ✓ 保存源：校验必填 → 清理空值 → 写入书库（同 URL 更新，不重复新增） */
  async function actSave() {
    normCur();
    const one = cleanDeep(clone(st.cur));
    if (!validSource(one)) {
      UI.toast(t('bs.msg.needFill'), 'err');
      // 高亮必填项
      $$('#bsForm .bs-f.is-req').forEach((n) => n.classList.add('miss'));
      setTimeout(() => $$('#bsForm .bs-f.miss').forEach((n) => n.classList.remove('miss')), 1800);
      return;
    }
    try {
      const r = await importOne(one);
      if (!r.ok) { UI.toast(t('msg.err', { msg: r.error || '' }), 'err'); return; }
      const a = (r.data && r.data.added && r.data.added[0]) || {};
      st.saved = libUrls();
      // 同步到源列表
      const url = String(one.bookSourceUrl || '');
      const hit = st.list.find((s) => String(s.bookSourceUrl || '') === url);
      if (hit) Object.keys(hit).forEach((k) => delete hit[k]), Object.assign(hit, clone(one));
      else st.list.push(clone(one));
      st.failed.delete(url);
      renderList();
      UI.toast(t(a.updated ? 'src.maker.importedUpd' : 'bs.msg.saved', { name: one.bookSourceName || '' }));
    } catch (e) {
      UI.toast(t('msg.err', { msg: String((e && e.message) || e) }), 'err');
    }
  }

  /* ======================= 调试输出 ======================= */
  function dbgAppend(line) {
    const ta = $('#debug-text');
    if (!ta) return;
    ta.value += line + '\n';
    ta.scrollTop = ta.scrollHeight;
  }
  function fmtVal(v, max) {
    const s = v === undefined || v === null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    return s.length > (max || 120) ? s.slice(0, max || 120) + '…' : s;
  }
  function searchKeyOf(src) {
    const r = (src && src.ruleSearch) || {};
    return String(r.checkKeyWord || '').trim() || '我的';
  }

  async function runDebug() {
    if (st.debugBusy) return;
    const ta = $('#debug-text');
    if (ta) ta.value = '';
    normCur();
    const one = cleanDeep(clone(st.cur));
    if (!validSource(one)) { UI.toast(t('bs.msg.needFill'), 'err'); return; }
    const key = String(($('#debug-key') || {}).value || '').trim() || searchKeyOf(one);
    const keyEl = $('#debug-key');
    if (keyEl && !keyEl.value.trim()) keyEl.value = key;
    st.debugBusy = true;
    dbgAppend(t('bs.debug.title', { name: one.bookSourceName || '', key }));
    let internal = null;
    try {
      const nr = await window.folio.normalizeSource(one);
      if (!nr || !nr.ok || !Array.isArray(nr.data) || !nr.data.length) {
        dbgAppend('✗ ' + t('bs.debug.normFail') + '：' + ((nr && nr.error) || ''));
        dbgAppend(t('bs.debug.done'));
        return;
      }
      internal = nr.data[0];
      dbgAppend('✓ ' + t('bs.debug.norm', { name: internal.name || '', url: internal.url || '', type: internal.type == null ? 0 : internal.type }));

      /* 1) 搜索 */
      let items = [];
      let ms = Date.now();
      try {
        const sr = await window.folio.searchSource(internal, key, 1);
        ms = Date.now() - ms;
        if (!sr || !sr.ok) { dbgAppend(`✗ ${t('bs.debug.search')}（${ms}ms）：${(sr && sr.error) || ''}`); dbgAppend(t('bs.debug.done')); return; }
        items = sr.data || [];
        dbgAppend(`✓ ${t('bs.debug.search')}（${ms}ms）：${items.length} ${t('bs.debug.items')}`);
      } catch (e) {
        dbgAppend(`✗ ${t('bs.debug.search')}：${String((e && e.message) || e)}`);
        dbgAppend(t('bs.debug.done'));
        return;
      }
      if (!items.length) { dbgAppend('· ' + t('bs.debug.noRes')); dbgAppend(t('bs.debug.done')); return; }
      items.slice(0, 5).forEach((it, i) => {
        dbgAppend(`  ${i + 1}. ${fmtVal(it.name, 40)} / ${fmtVal(it.author, 20)} / ${fmtVal(it.link, 90)}`);
      });
      if (items[0].cover) dbgAppend('  ' + t('bs.debug.cover') + '：' + fmtVal(items[0].cover, 100));
      if (items[0].intro) dbgAppend('  ' + t('bs.debug.intro') + '：' + fmtVal(items[0].intro, 100));

      /* 2) 详情 */
      const bookUrl = items[0].link || internal.url;
      let detail = {};
      ms = Date.now();
      try {
        const dr = await window.folio.sourceDetail(internal, bookUrl);
        ms = Date.now() - ms;
        if (!dr || !dr.ok) { dbgAppend(`✗ ${t('bs.debug.detail')}（${ms}ms）：${(dr && dr.error) || ''}`); dbgAppend(t('bs.debug.done')); return; }
        detail = dr.data || {};
        dbgAppend(`✓ ${t('bs.debug.detail')}（${ms}ms）：${fmtVal(detail.name, 40)} / ${fmtVal(detail.author, 24)}`);
        dbgAppend('  ' + t('bs.debug.tocUrl') + '：' + fmtVal(detail.tocUrl || bookUrl, 100));
        dbgAppend('  ' + t('bs.debug.lastChapter') + '：' + fmtVal(detail.lastChapter, 60));
      } catch (e) {
        dbgAppend(`✗ ${t('bs.debug.detail')}：${String((e && e.message) || e)}`);
        dbgAppend(t('bs.debug.done'));
        return;
      }

      /* 3) 目录 */
      let chapters = [];
      ms = Date.now();
      try {
        const tr = await window.folio.sourceToc(internal, detail.tocUrl || bookUrl);
        ms = Date.now() - ms;
        if (!tr || !tr.ok) { dbgAppend(`✗ ${t('bs.debug.toc')}（${ms}ms）：${(tr && tr.error) || ''}`); dbgAppend(t('bs.debug.done')); return; }
        chapters = tr.data || [];
        dbgAppend(`✓ ${t('bs.debug.toc')}（${ms}ms）：${chapters.length} ${t('bs.debug.chapters')}`);
        chapters.slice(0, 4).forEach((c, i) => dbgAppend(`  ${i + 1}. ${fmtVal(c.title, 40)} → ${fmtVal(c.url, 80)}`));
      } catch (e) {
        dbgAppend(`✗ ${t('bs.debug.toc')}：${String((e && e.message) || e)}`);
        dbgAppend(t('bs.debug.done'));
        return;
      }
      const first = chapters.find((c) => c && c.url && !c.isVolume);
      if (!first) { dbgAppend('· ' + t('bs.debug.noChapter')); dbgAppend(t('bs.debug.done')); return; }

      /* 4) 正文 */
      ms = Date.now();
      try {
        const cr = await window.folio.sourceChapter(internal, first.url);
        ms = Date.now() - ms;
        if (!cr || !cr.ok) { dbgAppend(`✗ ${t('bs.debug.chapter')}（${ms}ms）：${(cr && cr.error) || ''}`); dbgAppend(t('bs.debug.done')); return; }
        const ch = cr.data || {};
        const content = String(ch.content || '');
        dbgAppend(`✓ ${t('bs.debug.chapter')}（${ms}ms）：${fmtVal(ch.title || first.title, 40)} · ${content.length} ${t('bs.debug.chars')}`);
        dbgAppend('  ' + fmtVal(content.replace(/\s+/g, ' '), 160));
      } catch (e) {
        dbgAppend(`✗ ${t('bs.debug.chapter')}：${String((e && e.message) || e)}`);
      }
      dbgAppend(t('bs.debug.done'));
    } catch (e) {
      dbgAppend('✗ ' + String((e && e.message) || e));
      dbgAppend(t('bs.debug.done'));
    } finally {
      st.debugBusy = false;
    }
  }

  /* ======================= 源列表 ======================= */
  function srcName(s) { return (s && s.bookSourceName) || t('bs.msg.unnamed'); }
  function matchSrc(s, q) {
    if (!q) return true;
    const str = [s.bookSourceName, s.bookSourceUrl, s.bookSourceGroup, s.bookSourceComment].join(' ').toLowerCase();
    return str.includes(q);
  }
  function renderList() {
    const box = $('#bsSrcList');
    if (!box) return;
    const filterEl = $('#bsListFilter');
    if (filterEl && filterEl.value !== st.filter) filterEl.value = st.filter;
    const q = st.filter.trim().toLowerCase();
    const rows = st.list.filter((s) => matchSrc(s, q));
    if (!st.list.length) {
      box.innerHTML = `<div class="bs-empty">${esc(t('bs.list.empty'))}</div>`;
      return;
    }
    if (!rows.length) {
      box.innerHTML = `<div class="bs-empty">${esc(t('bs.list.none'))}</div>`;
      return;
    }
    const curUrl = String((st.cur && st.cur.bookSourceUrl) || '');
    box.innerHTML = rows.map((s) => {
      const url = String(s.bookSourceUrl || '');
      const editing = !!url && url === curUrl;
      const unsaved = !st.saved.has(url);
      const failed = st.failed.has(url);
      const sel = st.sel.has(url);
      const cls = ['bs-src-item', sel ? 'sel' : '', editing ? 'cur' : '', unsaved ? 'unsaved' : '', failed ? 'fail' : ''].filter(Boolean).join(' ');
      return `<div class="${cls}" data-bs-url="${esc(url)}" title="${esc(t('bs.list.editTip'))}">
        <input type="checkbox" class="bs-ck" ${sel ? 'checked' : ''} data-bs-url="${esc(url)}">
        <div class="bs-src-m">
          <div class="bs-src-n">${esc(srcName(s))}</div>
          <div class="bs-src-u">${esc(url)}</div>
        </div>
        <span class="bs-src-tag">${editing ? esc(t('bs.list.editing')) : (failed ? esc(t('bs.list.fail')) : (unsaved ? esc(t('bs.list.unsaved')) : ''))}</span>
      </div>`;
    }).join('');
  }

  function listTargets() {
    const q = st.filter.trim().toLowerCase();
    const rows = st.list.filter((s) => matchSrc(s, q));
    if (!st.sel.size) return rows.slice();
    return rows.filter((s) => st.sel.has(String(s.bookSourceUrl || '')));
  }

  async function actListDelete() {
    const picks = listTargets();
    if (!st.sel.size) { UI.toast(t('bs.msg.pickFirst')); return; }
    if (!st.sel.size) return;
    const ok = await UI.confirm(t('bs.msg.confirmDel', { n: st.sel.size }), { title: t('bs.list.delete'), ok: t('msg.yes'), cancel: t('msg.cancel') });
    if (!ok) return;
    const urls = new Set(st.sel);
    st.list = st.list.filter((s) => !urls.has(String(s.bookSourceUrl || '')));
    st.sel.clear();
    // 同步从书库删除
    const lib = S.state.index.sources || [];
    const before = lib.length;
    const rest = lib.filter((s) => !urls.has(String(s.url || '')));
    if (rest.length !== before) {
      S.state.index.sources = rest;
      try { await S.saveNow(); } catch (_) {}
      st.saved = libUrls();
      try { if (window.App && App.refreshCounts) App.refreshCounts(); } catch (_) {}
      try { if (window.SRC && SRC.render) SRC.render(); } catch (_) {}
    }
    renderList();
    UI.toast(t('bs.msg.deleted', { n: urls.size }));
  }

  async function actListClear() {
    if (!st.list.length) return;
    const ok = await UI.confirm(t('bs.msg.confirmClear'), { title: t('bs.list.clear'), ok: t('msg.yes'), cancel: t('msg.cancel') });
    if (!ok) return;
    st.list = [];
    st.sel.clear();
    st.failed.clear();
    renderList();
    UI.toast(t('bs.msg.clearedList'));
  }

  function actListExport() {
    if (!st.list.length) { UI.toast(t('bs.msg.empty')); return; }
    const targets = listTargets();
    const d = new Date();
    const p2 = (x) => String(x).padStart(2, '0');
    const ts = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    const payload = JSON.stringify(targets, null, 4);
    window.folio.saveFile({
      title: t('bs.list.export'),
      defaultPath: `BookSource_${ts}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }).then(async (target) => {
      if (!target) return;
      const w = await window.folio.exportText(target, payload);
      if (w && w.ok) UI.toast(t('bs.msg.exported', { n: targets.length, path: String(target).split(/[\\/]/).pop() }));
      else UI.toast(t('msg.err', { msg: (w && w.error) || '' }), 'err');
    });
  }

  /** 打开本地书源文件：读原文 → JSON.parse → 合并进源列表（同 URL 覆盖） */
  function loadTextSources(text, label) {
    let obj;
    try { obj = JSON.parse(String(text || '').replace(/^\uFEFF/, '')); }
    catch (e) { UI.toast(t('bs.msg.fileErr') + '：' + String((e && e.message) || e), 'err'); return; }
    const arr = Array.isArray(obj) ? obj : (obj && (obj.bookSources || obj.sources || obj.data) ? (obj.bookSources || obj.sources || obj.data) : [obj]);
    const good = (Array.isArray(arr) ? arr : []).filter((s) => s && typeof s === 'object' && (s.bookSourceName || s.bookSourceUrl));
    if (!good.length) { UI.toast(t('bs.msg.fileErr'), 'err'); return; }
    let added = 0, upd = 0;
    good.forEach((s) => {
      const url = String(s.bookSourceUrl || '');
      const hit = st.list.find((x) => String(x.bookSourceUrl || '') === url && url);
      if (hit) { Object.keys(hit).forEach((k) => delete hit[k]); Object.assign(hit, clone(s)); upd += 1; }
      else { st.list.push(clone(s)); added += 1; }
    });
    setRTab('editList');
    renderList();
    UI.toast(t('bs.msg.loadedFile', { label: label || '', add: added, upd }));
  }

  /* ======================= 帮助信息 ======================= */
  function renderHelp() {
    const box = $('#bsHelp');
    if (!box) return;
    const items = HELP_IDS.map((k) => `<li>${esc(t('bs.help.' + k))}</li>`).join('');
    const ritems = [1, 2, 3, 4].map((i) => `<li>${esc(t('bs.help.r' + i))}</li>`).join('');
    const fits = [1, 2, 3, 4].map((i) => `<li>${esc(t('bs.help.f' + i))}</li>`).join('');
    box.innerHTML = `
      <p class="bs-help-p">${esc(t('bs.help.intro'))}</p>
      <h4 class="bs-help-h">${esc(t('bs.help.syntaxTitle'))}</h4>
      <ul class="bs-help-ul">${items}</ul>
      <h4 class="bs-help-h">${esc(t('bs.help.regexTitle'))}</h4>
      <ul class="bs-help-ul">${ritems}</ul>
      <h4 class="bs-help-h">${esc(t('bs.help.faqTitle'))}</h4>
      <ul class="bs-help-ul">${fits}</ul>
      <div class="bs-help-note">
        <b>${esc(t('bs.help.noteTitle'))}</b>
        <p>${esc(t('bs.help.n1'))}</p>
        <p>${esc(t('bs.help.n2'))}</p>
      </div>`;
  }

  /* ======================= 渲染工具栏 / 初始化 ======================= */
  function renderTools() {
    const box = $('#bsTools');
    if (!box) return;
    box.innerHTML = TOOLS.map((x, i) =>
      `<button class="btn sm bs-tool ${x.cls}" data-bs-tool="${i}" type="button">${esc(t('bs.t.' + x.key))}</button>`).join('');
  }

  function bindOnce() {
    if (st.bound) return;
    st.bound = true;

    const tabs = $('#bsSubTabs');
    if (tabs) {
      tabs.addEventListener('click', (e) => {
        const b = e.target.closest('[data-bs-tab]');
        if (b) setSub(b.dataset.bsTab);
      });
    }

    const rtabs = $('#bsRTabs');
    if (rtabs) {
      rtabs.addEventListener('click', (e) => {
        const b = e.target.closest('[data-bs-rtab]');
        if (b) setRTab(b.dataset.bsRtab);
      });
    }

    const tools = $('#bsTools');
    if (tools) {
      tools.addEventListener('click', (e) => {
        const b = e.target.closest('[data-bs-tool]');
        if (!b) return;
        const it = TOOLS[Number(b.dataset.bsTool)];
        if (it && it.act) it.act();
      });
    }

    const jsonTa = $('#source-json');
    if (jsonTa) {
      jsonTa.addEventListener('change', () => { parseJsonTextarea(false); });
      jsonTa.addEventListener('blur', () => { parseJsonTextarea(true); });
    }

    const dk = $('#debug-key');
    if (dk) {
      dk.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); setRTab('editDebug'); runDebug(); }
      });
    }

    const flt = $('#bsListFilter');
    if (flt) {
      flt.addEventListener('input', () => { st.filter = flt.value || ''; renderList(); });
    }

    const list = $('#bsSrcList');
    if (list) {
      list.addEventListener('click', (e) => {
        const ck = e.target.closest('.bs-ck');
        const row = e.target.closest('.bs-src-item');
        if (!row) return;
        const url = row.dataset.bsUrl || '';
        if (ck) {
          if (ck.checked) st.sel.add(url); else st.sel.delete(url);
          row.classList.toggle('sel', ck.checked);
          return;
        }
        // 点击行：切换为当前编辑源
        const hit = st.list.find((s) => String(s.bookSourceUrl || '') === url);
        if (!hit) return;
        snap();
        st.cur = clone(hit);
        normCur();
        pushJsonToTextarea();
        syncForm();
        renderList();
      });
    }

    const openBtn = $('#bsListOpen');
    if (openBtn) {
      openBtn.addEventListener('click', async () => {
        const r = await window.folio.pickFiles({
          title: t('bs.list.open'),
          multiple: false,
          filters: [{ name: 'Book Source', extensions: ['json', 'txt'] }],
        });
        // pickFiles 是 handleRaw，直接返回路径数组
        let files = [];
        if (Array.isArray(r)) files = r;
        else if (r && Array.isArray(r.data)) files = r.data;
        if (!files.length) return;
        const fpath = files[0];
        try {
          const tr = await window.folio.readSourceText(fpath);
          if (!tr || !tr.ok) { UI.toast(t('msg.err', { msg: (tr && tr.error) || '' }), 'err'); return; }
          loadTextSources(tr.data, String(fpath).split(/[\\/]/).pop());
        } catch (e) {
          UI.toast(t('bs.msg.fileErr') + '：' + String((e && e.message) || e), 'err');
        }
      });
    }

    const delBtn = $('#bsListDelete');
    if (delBtn) delBtn.addEventListener('click', () => { actListDelete(); });
    const clrBtn = $('#bsListClear');
    if (clrBtn) clrBtn.addEventListener('click', () => { actListClear(); });
    const expBtn = $('#bsListExport');
    if (expBtn) expBtn.addEventListener('click', () => { actListExport(); });
  }

  /* 暴露给 tools.js / 测试 */
  BKS.state = st;
  BKS.FIELDS = FIELDS;
  BKS.internalToLegado = internalToLegado;
  BKS.setRTab = setRTab;
  BKS.setSub = setSub;
  BKS.renderList = renderList;
  BKS.syncForm = syncForm;
  BKS.actGen = actGen;
  BKS.actEdit = actEdit;
  BKS.actPull = actPull;
  BKS.actPush = actPush;
  BKS.actSave = actSave;
  BKS.actClear = actClear;
  BKS.actUndo = actUndo;
  BKS.actRedo = actRedo;
  BKS.runDebug = runDebug;
  /** 进入「书源制作」二级页时由 tools.js 的 renderMaker 调用 */
  BKS.open = function () {
    bindOnce();
    renderTools();
    // 保留上次所在子标签；默认仍是一键探测
    setSub(st.sub || 'auto');
    renderList();
    renderHelp();
  };
  window.BKS = BKS;
})();
