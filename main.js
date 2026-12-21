'use strict';
/**
 * Folio 主进程：窗口管理、自定义协议、IPC 服务、系统能力。
 */
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, nativeTheme, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');

const store = require('./lib/store');
const epub = require('./lib/epub');
const mobi = require('./lib/mobi');
const textlib = require('./lib/text');
const zipwrite = require('./lib/zipwrite');
const engine = require('./lib/source-engine');
/* v1.15.0（#3）：替换与净化规则引擎 */
const cleanup = require('./lib/cleanup');
/* v1.15.0（#4）：一键制作书源（站点结构探测 + 规则生成） */
const maker = require('./lib/source-maker');
/* v1.17.0（#4）：网页搜书需要在主进程侧解析 HTML，复用已有的抽取与文本工具 */
const hx = require('./lib/extract');
const htmlLib = require('./lib/html');
const webdav = require('./lib/webdav');
const smtp = require('./lib/smtp');
const platforms = require('./lib/platforms');
const zlib = require('./lib/zlib');
/* v1.17.1：请求策略（UA 预设 / 规则选项 / 重试退避 / 空壳判定 / 编码优先级） */
const reqPolicy = require('./lib/req-policy');

/*
 * v1.9.0（#15）：版本号以 package.json 为准。
 * 未打包运行时 app.getVersion() 返回的是 Electron 自身版本（33.4.11），
 * 界面会把「v33.4.11」当成软件版本显示出来。打包后再回退到 app.getVersion()。
 */
function appVersion() {
  try {
    const v = require('./package.json').version;
    if (v) return v;
  } catch (_) { /* 打包后 package.json 可能不在，落到下一行 */ }
  return app.getVersion();
}

const isMac = process.platform === 'darwin';
const isDev = !app.isPackaged;
let win = null;

/* ---------------- 自定义协议：folio-file:// ---------------- */
protocol.registerSchemesAsPrivileged([{
  scheme: 'folio-file',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false },
}]);

/**
 * 协议约定：folio-file:///<root 相对路径>
 * 例：folio-file:///covers/abc.jpg → <userData>/library/covers/abc.jpg
 * 绝对路径同样支持（会先去掉前导斜杠再比对根目录），但一律做穿越校验。
 */
function resolveInRoot(rel) {
  const root = store.root();
  if (!root) return null;
  const clean = String(rel || '').replace(/^\/+/, '');
  if (!clean) return null;
  const norm = path.normalize(path.resolve(root, clean));
  const normRoot = path.normalize(root);
  if (!norm.startsWith(normRoot + path.sep)) return null;
  return norm;
}

function registerProtocol() {
  protocol.handle('folio-file', async (req) => {
    try {
      const u = new URL(req.url);
      // hostname 段（folio-file://covers/a.jpg）也视为根相对路径的一部分
      let raw = u.pathname || '';
      if (u.hostname && u.hostname !== 'localhost') raw = '/' + u.hostname + raw;
      const abs = resolveInRoot(decodeURIComponent(raw));
      if (!abs || !fs.existsSync(abs)) return new Response('Not Found', { status: 404 });
      // 字体必须带正确的 MIME，否则 @font-face 会被静默丢弃
      // 音频必须带 MIME + Content-Length + Range 支持，否则 <audio> 拿不到总时长、也无法拖动进度
      const ext = path.extname(abs).toLowerCase();
      const MIME = {
        '.ttf': 'font/ttf', '.otf': 'font/otf', '.ttc': 'font/collection',
        '.woff': 'font/woff', '.woff2': 'font/woff2',
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
        '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
        '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4',
        '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac',
        '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
        '.wma': 'audio/x-ms-wma', '.aiff': 'audio/aiff', '.aif': 'audio/aiff',
        /* v1.9.0：mp4 容器同时给 audio/video 两个 MIME，<audio> 与 <video> 都能播 */
        '.mp4': 'audio/mp4', '.m4v': 'audio/mp4',
        '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.mov': 'video/quicktime',
        '.webm': 'video/webm', '.mkv': 'video/x-matroska',
      };
      const type = MIME[ext];
      // 音频/视频自建响应：显式给出 Content-Length 并自行处理 Range，
      // 交给 net.fetch 透传时 Chromium 拿不到长度会返回 duration=Infinity
      if (type && (type.startsWith('audio/') || type.startsWith('video/'))) {
        const size = fs.statSync(abs).size;
        const range = req.headers.get('Range') || req.headers.get('range');
        if (range) {
          const m = /bytes=(\d*)-(\d*)/.exec(range);
          let start = m && m[1] ? parseInt(m[1], 10) : 0;
          let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
          if (!Number.isFinite(start) || start < 0) start = 0;
          if (!Number.isFinite(end) || end >= size) end = size - 1;
          if (start > end) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' },
            });
          }
          const stream = fs.createReadStream(abs, { start, end });
          return new Response(Readable.toWeb(stream), {
            status: 206,
            headers: {
              'Content-Type': type,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-cache',
            },
          });
        }
        const stream = fs.createReadStream(abs);
        return new Response(Readable.toWeb(stream), {
          status: 200,
          headers: {
            'Content-Type': type,
            'Content-Length': String(size),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-cache',
          },
        });
      }
      const res = await net.fetch(pathToFileURL(abs).toString());
      if (!type) return res;
      const headers = new Headers(res.headers);
      headers.set('Content-Type', type);
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      return new Response('Bad Request: ' + e.message, { status: 400 });
    }
  });
}

/* ---------------- 窗口 ---------------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: false,
    // 与页面 --bg 保持一致，避免首帧与切换主题时露出窗口底色
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141416' : '#f2f2f4',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 16 } : undefined,
    // 不启用 vibrancy：毛玻璃由系统外观决定，会与应用内主题脱节，
    // 表现为切到深色后标题栏/侧栏仍是浅色
    vibrancy: undefined,
    visualEffectState: undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => { win = null; });

  // 外链一律走系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  return win;
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* ---------------- 网络抓取（统一超时 + 编码纠正） ---------------- */
async function fetchText(url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout || 20000);
  try {
    const res = await net.fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers,
      body: opts.body,
      signal: controller.signal,
      redirect: 'follow',
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    /*
     * v1.17.1：编码判定统一交给 req-policy.decodeBody。
     * 老实现「声明非 utf-8 就直接按声明解」，两个坑：
     *   1. 书源写 "charset":"gbk" 的极多，但真页面常含 GB18030 才有的
     *      生僻字（镕、喆、堃），按 gbk 解会冒出一堆 U+FFFD；
     *   2. 站点 content-type 常写 utf-8 而页面实际是 gbk，
     *      相信声明反而更糟。
     * decodeBody 内部：GBK→gb18030 升格、声明 utf-8 时严格校验后回落嗅探。
     */
    const declared = String(opts.charset || (ct.match(/charset=([\w-]+)/) || [])[1] || '');
    const body = reqPolicy.decodeBody(declared, buf, textlib).text;
    return { status: res.status, body, headers: Object.fromEntries(res.headers.entries()) };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? '请求超时' : e.message);
  } finally {
    clearTimeout(timer);
  }
}
engine.setNetFetcher(fetchText);

/* ---------------- v1.17.1：WebView 渲染取页 ---------------- */
/**
 * 用隐藏 BrowserWindow 真渲染一次页面，返回 DOM 的 outerHTML。
 *
 * 为什么需要：部分站点（Cloudflare 五秒盾、纯 Vue/React 渲染的目录页）
 * 纯 HTTP 请求只能拿到挑战脚本或空骨架，抽取规则再怎么调都是 0 节点。
 * 书源在规则末尾写 `##{"webView":true}` 即可切到这条通道。
 *
 * 实现要点：
 *  - 用独立 persist 分区（`webview-fetch`），不污染主窗口的登录态；
 *  - 显示为 false，但也设了 offscreen，避免抢焦点；
 *  - 共享 session，所以预热阶段的 cookie 在这里依然有效；
 *  - 超时后强制 destroy，防止僵尸窗口堆积；
 *  - 首屏 did-finish-load 之后再等 `wait` 毫秒，给异步目录/限流脚本留时间。
 */
let _renderWin = null;
let _renderBusy = false;

function renderPage(url, opts = {}) {
  return new Promise((resolve, reject) => {
    if (!app.isReady()) { reject(new Error('应用尚未就绪，无法渲染页面')); return; }
    const timeout = Math.max(5000, Math.min(60000, Number(opts.timeout) || 30000));
    const wait = Math.max(0, Math.min(15000, Number(opts.wait) || 0));

    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        offscreen: true,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        javascript: true,
        images: false,
        partition: 'persist:webview-fetch',
        // 与主窗口区分开，反爬脚本据此识别「这是真浏览器」
        backgroundThrottling: false,
      },
    });
    _renderWin = win;
    _renderBusy = true;

    let settled = false;
    const finish = (err, html) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      _renderBusy = false;
      if (_renderWin === win) _renderWin = null;
      try { if (!win.isDestroyed()) win.destroy(); } catch (_) { /* 已销毁 */ }
      if (err) reject(err); else resolve(html);
    };

    const timer = setTimeout(() => {
      finish(new Error(`WebView 渲染超时（${Math.round(timeout / 1000)}s）`));
    }, timeout);

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, u) => {
      /* 允许站内跳转（有些站会先跳一次规范化地址），拦外域弹窗 */
      if (!/^https?:/i.test(u)) e.preventDefault();
    });

    win.webContents.on('did-finish-load', () => {
      const grab = () => {
        if (settled) return;
        win.webContents.executeJavaScript('document.documentElement.outerHTML', true)
          .then((html) => finish(null, String(html || '')))
          .catch((e) => finish(new Error('读取渲染结果失败：' + (e && e.message))));
      };
      /* 给异步脚本（目录懒加载、五秒盾）一点时间 */
      if (wait > 0) setTimeout(grab, wait);
      else setTimeout(grab, 600);
    });

    win.webContents.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
      /* -3 是主动中断（比如重定向），不算失败 */
      if (code === -3 || isMainFrame === false) return;
      finish(new Error(`WebView 加载失败（${code} ${desc}）：${failedUrl || url}`));
    });

    win.webContents.on('render-process-gone', () => {
      finish(new Error('WebView 渲染进程异常退出，站点可能有强反爬脚本'));
    });

    const extra = opts.headers || {};
    /* 自定义 UA 必须走 webPreferences 之前的 setUserAgent，这里用 loadURL 的 headers 只能带 Referer 等 */
    const ua = (() => {
      for (const k of Object.keys(extra)) {
        if (/^user-?agent$/i.test(k)) return extra[k];
      }
      return '';
    })();
    if (ua) win.webContents.setUserAgent(ua);
    win.loadURL(url, { httpReferrer: extra.Referer || extra.referer || undefined })
      .catch((e) => finish(new Error('WebView 打开失败：' + (e && e.message))));
  });
}
engine.setRenderer(renderPage);

/* ---------------- v1.17.1：抓取诊断 ---------------- */
/**
 * 逐个通道试抓一个地址，把每一步的结论原样返回给界面。
 *
 * 对应需求里的「快速排查并修复该书源」：用户拿到的不是一句「失败」，
 * 而是「HTTP 能通但返回挑战页 → 建议开 webView」这种可执行的结论。
 */
async function diagnoseFetch(url, opts = {}) {
  const steps = [];
  const origin = (() => { try { return new URL(url).origin; } catch (_) { return ''; } })();
  let cookie = '';

  /* 步骤 1：会话预热 */
  if (origin) {
    try {
      const res = await net.fetch(origin + '/', {
        headers: reqPolicy.buildHeaders({}, origin),
        redirect: 'follow',
      });
      const sc = res.headers.get('set-cookie') || '';
      cookie = sc ? sc.split(';')[0] : '';
      steps.push({
        step: 'warmup', ok: true,
        detail: `首页 HTTP ${res.status}` + (cookie ? '，已取得会话 Cookie' : '，站点未下发 Cookie'),
      });
    } catch (e) {
      steps.push({ step: 'warmup', ok: false, detail: '首页访问失败：' + e.message });
    }
  }

  /* 步骤 2：默认 UA 抓页 */
  const uaList = [
    ['desktop', reqPolicy.UA_PRESETS.desktop],
    ['mobile', reqPolicy.UA_PRESETS.mobile],
  ];
  let lastBody = '';
  for (const [label, ua] of uaList) {
    try {
      const headers = { 'User-Agent': ua, 'Accept-Language': 'zh-CN,zh;q=0.9' };
      if (cookie) headers.Cookie = cookie;
      if (origin) headers.Referer = origin + '/';
      const res = await net.fetch(url, { headers, redirect: 'follow' });
      const buf = Buffer.from(await res.arrayBuffer());
      const body = reqPolicy.decodeBody('', buf, textlib).text;
      lastBody = body;
      /*
       * 诊断只看「反爬特征」不看长度（minLen: 0）。
       * 诊断打的是书源首页，很多站的首页就是几十字节的跳转页或框架页，
       * 按长度判会把「能通」说成「失败」，结论就直接误导用户去见 webView。
       */
      const shell = reqPolicy.isShellPage(body, { minLen: 0 });
      const meta = reqPolicy.pickMeta(body);
      steps.push({
        step: 'ua:' + label, ok: res.status < 400 && !shell.shell,
        charset: reqPolicy.decodeBody('', buf, textlib).encoding,
        size: body.length,
        detail: `HTTP ${res.status}，${body.length} 字符` +
          (shell.shell ? `，${shell.reason}` : '，页面正常') +
          (meta.name ? `，meta 书名「${meta.name}」` : ''),
      });
    } catch (e) {
      steps.push({ step: 'ua:' + label, ok: false, detail: e.message });
    }
  }

  /* 步骤 3：WebView 渲染 */
  try {
    const html = await renderPage(url, {
      headers: { 'User-Agent': reqPolicy.UA_PRESETS.desktop, Referer: origin ? origin + '/' : '' },
      timeout: Number(opts.timeout) || 30000,
      wait: Number(opts.wait) || 1200,
    });
    const shell = reqPolicy.isShellPage(html, { minLen: 0 });
    const meta = reqPolicy.pickMeta(html);
    steps.push({
      step: 'webview', ok: !shell.shell,
      size: html.length,
      detail: `${html.length} 字符` + (shell.shell ? `，${shell.reason}` : '，渲染成功') +
        (meta.name ? `，meta 书名「${meta.name}」` : ''),
    });
  } catch (e) {
    steps.push({ step: 'webview', ok: false, detail: e.message });
  }

  const best = steps.find((s) => s.ok && s.step.startsWith('ua:')) ? 'http'
    : (steps.find((s) => s.step === 'webview' && s.ok) ? 'webview' : '');
  return {
    steps,
    recommend: best,
    advice: best === 'webview'
      ? '纯 HTTP 抓不到内容，但浏览器渲染成功：请在书源的目录/搜索规则末尾加 ##{"webView":true}'
      : (best === 'http' ? '' : '三条通道都失败：可能是站点已下线、需要登录，或本机网络无法访问该站点'),
    sample: lastBody.slice(0, 400),
  };
}
/* 诊断脚本入口（.devtools 用；渲染进程走 web:diagnose IPC） */
global.__diagnose = diagnoseFetch;
global.__renderPage = renderPage;
/*
 * v1.15.0（#3）：把 Buffer 解成字符串，兼带 BOM 与 GBK 兜底。
 * 书源导入里原本内联了这段逻辑；净化规则文件要复用它，
 * 提出来一份，避免两处 Keyword 编码策略漂移。
 */
function decodeText(buf) {
  let raw = buf.toString('utf8');
  const hasBom = raw.charCodeAt(0) === 0xfeff;
  if (hasBom) raw = raw.slice(1);
  /* 没 BOM 却出现替换字符，多半是按 UTF-8 读 GBK 了 */
  if (!hasBom && /\uFFFD/.test(raw)) {
    try { raw = new TextDecoder('gb18030').decode(buf); } catch (_) { /* 无 gb18030 支持则沿用 utf8 */ }
  }
  return raw;
}
/*
 * v1.15.0（#4）：一键制作书源要自己发请求探站点结构。
 * 直接借用 engine 的 fetchText（已含 UA / 编码嗅探 / 超时 / 状态码判断），
 * 让 maker 不必重复一套网络层；它只需要 body 字符串。
 */
maker.setEngine({
  fetchText: async (url, opts) => {
    const r = await fetchText(url, opts || {});
    if (r.status >= 400) throw new Error('HTTP ' + r.status);
    return r.body;
  },
  /*
   * v1.19.1（#2）：有些站点首页只回一个 39 字节的守卫脚本
   * （`<script src="/_guard/auto.js"></script>`），纯 HTTP 抓不到任何内容。
   * 把隐藏窗口渲染借给 maker，探测到「空壳页」时自动升级到真浏览器。
   */
  renderPage: async (url, opts) => renderPage(url, Object.assign({ wait: 1500 }, opts || {})),
});
// WebDAV 复用 Electron 的 net.fetch，自动继承系统代理与证书策略
webdav.setFetcher((u, o) => net.fetch(u, o));

/* ---------------- IPC ---------------- */
function registerIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }
  });
  /* 原生对话框返回的是纯值（路径数组 / 路径字符串），渲染层按原始类型消费。
     不能用 handle() 包装，否则 pickFiles() 得到 { ok, data } 而不是数组。 */
  const handleRaw = (ch, fn) => ipcMain.handle(ch, async (_e, ...args) => fn(...args));

  /* --- 索引 --- */
  handle('index:load', () => store.loadIndex());
  handle('index:save', (idx) => {
    store.saveIndex(idx);
    /* v1.15.0（#3）：规则改了，净化缓存必须立刻作废，否则改完看着没变化 */
    _cleanCache = null;
    return true;
  });
  handle('index:patch', (patch) => {
    const idx = store.loadIndex();
    Object.assign(idx, patch);
    store.saveIndex(idx);
    return idx;
  });

  /* --- 系统信息 --- */
  handle('sys:info', () => ({
    platform: process.platform,
    arch: process.arch,
    /* v1.9.0（#15）：开发态 app.getVersion() 是 Electron 版本，改用 package.json */
    version: appVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    dataRoot: store.root(),
    home: os.homedir(),
    downloads: app.getPath('downloads'),
    dark: nativeTheme.shouldUseDarkColors,
    locale: app.getLocale(),
    cpus: os.cpus().length,
    totalMem: os.totalmem(),
  }));
  handle('sys:theme', (mode) => {
    nativeTheme.themeSource = mode === 'system' ? 'system' : mode;
    const dark = nativeTheme.shouldUseDarkColors;
    // 同步窗口底色，否则切换主题时标题栏与边角会残留旧色
    if (win && !win.isDestroyed()) win.setBackgroundColor(dark ? '#141416' : '#f2f2f4');
    return dark;
  });
  handle('sys:openPath', (p) => shell.openPath(p));
  handle('sys:openExternal', (u) => { if (/^https?:/.test(u)) shell.openExternal(u); return true; });
  handle('sys:showItem', (p) => { shell.showItemInFolder(p); return true; });
  handle('sys:disk', () => store.diskUsage());
  handle('sys:clearTmp', () => store.clearTemp());
  handle('sys:setTitle', (t) => { if (win) win.setTitle(t); return true; });
  handle('sys:setFullScreen', (v) => { if (win) win.setFullScreen(v); return true; });
  handle('sys:isFullScreen', () => (win ? win.isFullScreen() : false));

  /* --- v1.19.0（#5）：资料库存储位置 --- */
  handle('data:getLocation', () => ({
    current: store.root(),
    isCustom: path.resolve(store.root()) !== path.resolve(DEFAULT_DATA_ROOT),
    default: DEFAULT_DATA_ROOT,
  }));
  /*
   * 迁移资料库到新目录。
   *
   * 流程：校验目标 → 把当前 library 整个拷到「目标/library」→ 落配置 →
   * 让用户重启生效。重启比运行时热切换稳得多：store 的 ROOT、协议处理器、
   * 已打开的阅读器 / 封面 URL、各种缓存句柄都指着旧路径，热切换要逐个重连，
   * 任何一处漏掉都会读到半截数据；重启后全部从新路径干净初始化。
   *
   * 关键安全点：**只拷不删**。源目录保留，确认新位置能正常打开后，用户想清理
   * 旧目录再手动删 —— 绝不在迁移时动用户的原始数据。
   */
  handle('data:setLocation', async (payload) => {
    const raw = String((payload && payload.dir) || '').trim();
    if (!raw) throw new Error('未选择目标目录');
    const base = path.resolve(raw);
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
      throw new Error('目标目录不存在');
    }
    const srcLib = path.resolve(store.root());
    const destLib = path.join(base, 'library');
    if (path.resolve(destLib) === srcLib) throw new Error('目标与当前位置相同');
    /* 不能迁进自己的子目录，否则递归复制会把自己套娃 */
    if ((path.resolve(destLib) + path.sep).startsWith(srcLib + path.sep)) {
      throw new Error('不能迁移到当前资料库的子目录内');
    }
    /* 目标已有 library 且非空：直接采用它（视为「指向一份已有的库」），不覆盖 */
    let adopted = false;
    if (fs.existsSync(destLib) && fs.existsSync(path.join(destLib, 'index.json'))) {
      adopted = true;
    } else {
      fs.mkdirSync(destLib, { recursive: true });
      fs.cpSync(srcLib, destLib, { recursive: true });
    }
    writeCustomDataRoot(destLib);
    return { dir: destLib, adopted };
  });
  /* 恢复到默认位置（只改指向，不搬数据——默认目录里本就有一份或将重新初始化） */
  handle('data:resetLocation', () => {
    writeCustomDataRoot('');
    return { dir: DEFAULT_DATA_ROOT };
  });
  /* 重启应用使新资料库位置生效 */
  handle('data:relaunch', () => {
    app.relaunch();
    app.exit(0);
    return true;
  });

  /* --- 打开对话框（返回原始值，不包装 ok/data） --- */
  handleRaw('dialog:pickFiles', async (opts) => {
    const r = await dialog.showOpenDialog(win, {
      title: opts?.title || '选择文件',
      properties: ['openFile'].concat(opts?.multiple === false ? [] : ['multiSelections']),
      filters: opts?.filters || [{ name: '所有文件', extensions: ['*'] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handleRaw('dialog:pickDir', async (opts) => {
    const r = await dialog.showOpenDialog(win, {
      title: opts?.title || '选择目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? '' : r.filePaths[0];
  });
  handleRaw('dialog:saveFile', async (opts) => {
    const r = await dialog.showSaveDialog(win, {
      title: opts?.title || '保存',
      defaultPath: opts?.defaultPath || path.join(app.getPath('downloads'), 'folio-export.txt'),
      filters: opts?.filters,
    });
    return r.canceled ? '' : r.filePath;
  });

  /* --- 导入书籍 --- */
  handle('book:import', async (filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    const st = fs.statSync(filePath);
    const base = path.basename(filePath, ext);
    const id = store.hashId(filePath + ':' + st.size + ':' + st.mtimeMs);
    const sizeMB = Math.round(st.size / 104857.6) / 10;

    if (ext === '.epub') {
      const parsed = epub.parseEpub(fs.readFileSync(filePath));
      const bookId = id;
      store.saveBookText(bookId, parsed.chapters);
      let cover = '', coverUrl = '';
      if (parsed.cover) {
        cover = store.saveCover(bookId, parsed.cover.buffer, parsed.cover.ext);
        coverUrl = store.coverUrl(cover);
      }
      return {
        book: {
          id: bookId,
          type: 'book',
          format: 'EPUB',
          title: parsed.title || base,
          author: parsed.author,
          publisher: parsed.publisher,
          language: parsed.language,
          year: parsed.year || 0,
          intro: parsed.description,
          cover, coverUrl,
          chapters: parsed.chapters.length,
          words: textlib.countWords(parsed.chapters.map((c) => c.text).join('')),
          bytes: st.size,
          sizeLabel: sizeMB + ' MB',
          importedAt: Date.now(),
          addedAt: Date.now(),
          origin: filePath,
          progress: 0,
          lastChapter: 0,
          favorite: false,
          shelfId: null,
          tags: [],
        },
        chapters: parsed.chapters.map((c, i) => ({ index: i, title: c.title })),
      };
    }

    /* v1.8.0：MOBI / AZW3 / AZW —— PalmDOC 容器，自研解析（lib/mobi.js） */
    if (ext === '.mobi' || ext === '.azw3' || ext === '.azw') {
      const parsed = mobi.parseMobi(fs.readFileSync(filePath));
      const bookId = id;
      store.saveBookText(bookId, parsed.chapters);
      let cover = '', coverUrl = '';
      if (parsed.cover) {
        cover = store.saveCover(bookId, parsed.cover.buffer, parsed.cover.ext);
        coverUrl = store.coverUrl(cover);
      }
      return {
        book: {
          id: bookId,
          type: 'book',
          format: ext === '.mobi' ? 'MOBI' : 'AZW3',
          title: parsed.title || base,
          author: parsed.author,
          publisher: parsed.publisher,
          language: parsed.language,
          year: parsed.year || 0,
          intro: parsed.intro,
          cover, coverUrl,
          chapters: parsed.chapters.length,
          words: textlib.countWords(parsed.chapters.map((c) => c.text).join('')),
          bytes: st.size,
          sizeLabel: sizeMB + ' MB',
          importedAt: Date.now(),
          addedAt: Date.now(),
          origin: filePath,
          progress: 0,
          lastChapter: 0,
          favorite: false,
          shelfId: null,
          tags: [],
        },
        chapters: parsed.chapters.map((c, i) => ({ index: i, title: c.title })),
      };
    }

    // 纯文本族（含 HTML / Markdown —— parseDocument 按扩展名规整正文并切章）
    const raw = fs.readFileSync(filePath);
    const parsed = textlib.parseDocument(raw, ext);
    const text = parsed.text;
    const encoding = parsed.encoding;
    const chapters = parsed.chapters;
    const bookId = id;
    store.saveBookText(bookId, chapters);
    const firstPara = text.split('\n').map((s) => s.trim()).find((s) => s.length > 12) || '';
    return {
      book: {
        id: bookId,
        type: 'book',
        format: ext.replace('.', '').toUpperCase() || 'TXT',
        title: base,
        author: '',
        // 文件名里带年份（如「三体 2008」）时顺手识别，便于按年份筛选
        year: (() => {
          const m = base.match(/(?:^|[^0-9])(1[5-9]\d{2}|20\d{2}|21\d{2})(?:[^0-9]|$)/);
          return m ? Number(m[1]) : 0;
        })(),
        intro: firstPara.slice(0, 200),
        cover: '',
        chapters: chapters.length,
        words: textlib.countWords(text),
        bytes: st.size,
        sizeLabel: sizeMB + ' MB',
        encoding,
        importedAt: Date.now(),
        addedAt: Date.now(),
        origin: filePath,
        progress: 0,
        lastChapter: 0,
        favorite: false,
        shelfId: null,
        tags: [],
      },
      chapters: chapters.map((c, i) => ({ index: i, title: c.title })),
    };
  });

  /* --- 导入文本素材 / 音频 --- */
  handle('media:importText', (filePath) => {
    const raw = fs.readFileSync(filePath);
    /* v1.19.0（#6）：HTML / Markdown 先规整成纯文本再入库，避免阅读器里满屏标签 */
    const parsed = textlib.parseDocument(raw, path.extname(filePath));
    const text = parsed.text;
    const encoding = parsed.encoding;
    const imp = store.importText(filePath);
    const st = fs.statSync(filePath);
    const chapters = parsed.chapters;
    const bookId = store.hashId(imp.rel + st.size);
    store.saveBookText(bookId, chapters);
    return {
      id: bookId,
      type: 'text',
      relPath: imp.rel,
      format: path.extname(filePath).replace('.', '').toUpperCase() || 'TXT',
      title: path.basename(filePath, path.extname(filePath)),
      rel: imp.rel,
      encoding,
      chars: text.length,
      words: textlib.countWords(text),
      lines: text.split('\n').length,
      bytes: st.size,
      sizeLabel: (Math.round(st.size / 104857.6) / 10) + ' MB',
      preview: text.slice(0, 800),
      addedAt: Date.now(),
      favorite: false,
      shelfId: null,
      tags: [],
      origin: filePath,
    };
  });

  handle('media:importAudio', async (filePath) => {
    const st = fs.statSync(filePath);
    const imp = store.importAudio(filePath);
    const ext = path.extname(filePath).replace('.', '').toUpperCase();
    return {
      id: store.hashId(imp.rel + st.size),
      type: 'audio',
      format: ext,
      title: path.basename(filePath, path.extname(filePath)),
      rel: imp.rel,
      relPath: imp.rel,
      bytes: st.size,
      sizeLabel: (Math.round(st.size / 104857.6) / 10) + ' MB',
      addedAt: Date.now(),
      favorite: false,
      shelfId: null,
      tags: [],
      origin: filePath,
      duration: 0,
    };
  });

  /* --- 有声书：多音轨作为一个条目 --- */
  handle('audio:importBook', async (filePaths) => {
    /*
     * v1.9.0：兼容三种入参形态。
     * 渲染层历史上传过 { paths: [...] }（见 library.js 的 importPaths），
     * 旧代码却只认数组，于是 path.extname() 收到一个对象，抛出
     * 「The "path" argument must be of type string. Received an instance of Object」。
     * 这里统一拆包：{ paths } / 数组 / 单个字符串。
     */
    const raw = (filePaths && !Array.isArray(filePaths) && typeof filePaths === 'object' && Array.isArray(filePaths.paths))
      ? filePaths.paths
      : filePaths;
    const list = (Array.isArray(raw) ? raw : [raw])
      .flat(Infinity)
      .filter((f) => typeof f === 'string' && f);
    if (!list.length) throw new Error('没有选择文件');
    /* v1.9.0：新增 .mp4 —— 视频容器里的音轨同样能直接播放，用户常把整本有声书存成 mp4 */
    const AUDIO_EXT = ['.mp3', '.m4a', '.m4b', '.wav', '.aac', '.flac', '.ogg', '.opus', '.wma', '.aiff', '.mp4', '.m4v'];
    const tracks = [];
    let totalBytes = 0;
    for (const fp of list) {
      const ext = path.extname(fp).toLowerCase();
      if (!AUDIO_EXT.includes(ext)) continue;
      const st = fs.statSync(fp);
      const imp = store.importAudio(fp);
      totalBytes += st.size;
      tracks.push({
        title: path.basename(fp, path.extname(fp)),
        rel: imp.rel,
        url: store.fileUrl(imp.rel),
        bytes: st.size,
        ext: ext.replace('.', '').toUpperCase(),
        origin: fp,
      });
    }
    if (!tracks.length) throw new Error('没有可导入的音频文件');
    // 多轨按文件名自然排序，保证章节顺序正确
    const nat = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    tracks.sort(nat);
    const first = list[0];
    const baseId = store.hashId(tracks.map((t) => t.rel).join('|') + totalBytes);
    const folder = path.basename(path.dirname(first));
    const title = tracks.length === 1
      ? tracks[0].title
      : (folder && folder !== '.' ? folder : tracks[0].title.replace(/[\s_-]*\d+$/, '') || '有声书');
    // 封面：从音频文件内嵌图提取（ID3 APIC / FLAC picture），失败则不设
    let coverRel = '', coverUrl = '';
    try {
      const cov = require('./lib/audio-meta').readCover(first);
      if (cov) {
        coverRel = store.saveCover(baseId, cov.data, cov.ext);
        coverUrl = store.coverUrl(coverRel);
      }
    } catch (_) {}
    // 时长：优先读容器头，读不到交给渲染层用 <audio> 实测
    let duration = 0;
    try { duration = require('./lib/audio-meta').readDuration(first) || 0; } catch (_) {}
    return {
      id: baseId,
      type: 'audiobook',
      format: tracks.length > 1 ? 'MULTI' : tracks[0].ext,
      title,
      author: '',
      rel: tracks[0].rel,
      bytes: totalBytes,
      sizeLabel: (Math.round(totalBytes / 104857.6) / 10) + ' MB',
      addedAt: Date.now(),
      favorite: false,
      shelfId: null,
      tags: [],
      origin: first,
      cover: coverRel,
      coverUrl,
      duration,
      tracks,
      progress: 0,
      lastTrack: 0,
      lastTime: 0,
    };
  });

  handle('audio:deleteBook', (bookId) => {
    const t = store.loadBookText(bookId);
    const rels = (t && Array.isArray(t.chapters) ? t.chapters : []).map((c) => c.rel).filter(Boolean);
    for (const rel of rels) {
      try { fs.unlinkSync(store.p(rel)); } catch (_) {}
    }
    store.deleteBookText(bookId);
    store.deleteCover(bookId);
    return true;
  });

  /* --- 自定义字体 --- */
  handle('font:import', async (filePath) => {
    const imp = store.importFont(filePath);
    return Object.assign({ url: store.fileUrl(imp.rel) }, imp);
  });
  handle('font:delete', (rel) => store.deleteFont(rel));
  handle('font:list', () => store.listFonts());

  /* --- 漫画 --- */
  handle('comic:import', async (filePath) => {
    const comic = require('./lib/comic');
    const st = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const kind = comic.detectKind(filePath);
    if (!kind) throw new Error('不支持的漫画格式：' + ext);
    if (kind === 'tar') throw new Error('暂不支持 CBT（TAR）格式，请转为 CBZ 或 PDF');

    const baseId = store.hashId(filePath + st.size + st.mtimeMs);
    const title = path.basename(filePath, path.extname(filePath));
    const buf = fs.readFileSync(filePath);
    let pages = [];

    /*
     * v1.9.0（#3）：漫画导入提速。
     * 原实现拿到一页就 writeFileSync 一页 —— 同步阻塞 IO，500 页的漫画要等
     * 好几十秒，界面全程无响应。现在先把待写页收集起来，再交给 store 的
     * 批量异步写入（并发 16），等待时间叠在一起，落盘结果完全一致。
     */
    if (kind === 'zip') {
      const z = comic.readComicZip(buf);
      const batch = [];
      z.pageNames.forEach((name, i) => {
        const data = z.read(name);
        if (!data || !data.length) return;
        const pext = path.extname(name).toLowerCase() || '.jpg';
        batch.push({ index: i + 1, data, ext: pext });
      });
      pages = await store.writeComicPages(baseId, batch);
    } else if (kind === 'pdf') {
      const p = comic.readComicPdf(buf);
      const batch = [];
      let i = 0;
      for (const img of p.pages) {
        i++;
        if (!img.ext) continue;
        batch.push({ index: i, data: img.data, ext: img.ext, width: img.width, height: img.height });
      }
      pages = await store.writeComicPages(baseId, batch);
      if (!pages.length) {
        store.deleteComicDir(baseId);
        throw new Error('该 PDF 未包含可提取的图片页');
      }
    }

    if (!pages.length) throw new Error('没有解析出任何页面');

    /* 批量写入只回 rel，这里统一补上可访问 URL，保持与旧结构一致 */
    pages = pages.map((p) => Object.assign({}, p, { url: store.fileUrl(p.rel) }));

    // 页面清单落盘，打开时不必再扫描目录
    store.saveBookText(baseId, pages.map((p) => ({ title: 'Page ' + p.index, rel: p.rel, text: '' })));

    // 封面取第一页（coverUrl 供书架直接渲染，cover 供导出/迁移）
    let coverRel = '', coverUrl = '';
    try {
      const first = fs.readFileSync(store.p(pages[0].rel));
      coverRel = store.saveCover(baseId, first, path.extname(pages[0].rel));
      coverUrl = store.coverUrl(coverRel);
    } catch (_) {}

    return {
      id: baseId,
      type: 'comic',
      format: kind === 'pdf' ? 'PDF' : 'CBZ',
      title,
      author: '',
      rel: '',
      relPath: '',
      bytes: st.size,
      sizeLabel: (Math.round(st.size / 104857.6) / 10) + ' MB',
      addedAt: Date.now(),
      favorite: false,
      shelfId: null,
      tags: [],
      origin: filePath,
      cover: coverRel,
      coverUrl,
      comic: {
        dir: 'comics/' + baseId,
        pageCount: pages.length,
        pages,
      },
      progress: 0,
      lastPage: 0,
    };
  });
  handle('comic:delete', (comicId) => {
    store.deleteComicDir(comicId);   // 解包出的页面目录
    store.deleteBookText(comicId);   // 页面清单 books/<id>.json
    store.deleteCover(comicId);      // 首帧封面
    return true;
  });
  handle('comic:pages', (comicId) => {
    const t = store.loadBookText(comicId);
    if (t && Array.isArray(t.chapters)) {
      return { pages: t.chapters.map((c, i) => ({ index: i, rel: c.rel, url: store.fileUrl(c.rel) })) };
    }
    // 目录扫描兜底
    const dir = store.p('comics', comicId);
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { return { pages: [] }; }
    return {
      pages: names
        .filter((n) => /\.(jpe?g|png|webp|gif|bmp|avif|jp2)$/i.test(n))
        .sort(require('./lib/comic').naturalCmp)
        .map((n, i) => { const rel = 'comics/' + comicId + '/' + n;
          return { index: i, rel, url: store.fileUrl(rel) }; }),
    };
  });

  /* --- 正文读取 --- */
  /*
   * v1.15.0（#3）：读取正文时套用替换与净化规则。
   *
   * 规则表存在 index.settings.cleanupRules 里（随设置一起跨机备份），
   * 章节正文本身不落「已净化」副本 —— 用户随时可以开关某条规则，
   * 若把净化结果缓存下来，改规则就得整库重算，且原文明文被覆盖后
   * 再想「关掉规则看看原文」就没有了。每次读章节跑一遍规则，
   * 一条 30 章的章节表也就几毫秒，比缓存一致性麻烦省事得多。
   */
  let _cleanCache = null;
  let _cleanCacheAt = 0;
  function cleanRules() {
    /*
     * 规则表随每次翻页都要用，别每次都去读 1MB 的 index.json
     * （998 个书源的索引解析一次约 5ms，翻 30 章就是 150ms 白费）。
     * 用 800ms 的短缓存 + index:save 时主动作废，改规则立刻生效。
     */
    const now = Date.now();
    if (_cleanCache && now - _cleanCacheAt < 800) return _cleanCache;
    let rules = [];
    try {
      const idx = store.loadIndex();
      const st = (idx && idx.settings) || {};
      /* 总开关关着就一条都不套，用户想「看看原文」时不用逐条关 */
      if (st.cleanupEnabled === false) rules = [];
      else if (Array.isArray(st.cleanupRules)) rules = st.cleanupRules.filter((x) => x && x.enabled !== false);
    } catch (_) { rules = []; }
    _cleanCache = rules;
    _cleanCacheAt = now;
    return rules;
  }
  function withClean(text) {
    const rules = cleanRules();
    if (!rules.length) return text;
    try { return cleanup.apply(text, rules); } catch (_) { return text; }
  }

  /*
   * v1.19.2（#2）：占位符判定。
   *
   * 老版本抓不到正文时，把 '（本章内容为空）' / '（本章抓取失败：…）' /
   * '（未抓取）' 当作正文写进 books/<id>.json。阅读器看到非空文本就不再重抓，
   * 于是这些章节永远停在占位符上 —— 用户看到的就是「本章内容为空」。
   *
   * 现在把这三类占位符统一认成「未抓取」：
   *   - 落盘时不再写占位符（text 留空，保留 url，下次打开自动按需重抓）；
   *   - 读取时把历史遗留的占位符也当空文本，触发重抓。
   */
  const PLACEHOLDER_RE = /^（(?:本章内容为空|本章抓取失败[：:][^）]*|未抓取)）$/;
  function isPlaceholder(text) {
    const s = String(text == null ? '' : text).trim();
    return !s || PLACEHOLDER_RE.test(s);
  }

  /*
   * v1.18.1（#3）：换源后把新书源的章节目录落盘到 books/<id>.json。
   *
   * 旧实现换源只改书目里的 sourceId / link / chapters 数量，正文文件里
   * 还是旧源的章节表与正文 —— 打开阅读器看到的目录和「来源书源」对不上，
   * 新源的书也读不到。这里用新源目录整体替换章节表（正文留空，阅读器
   * 翻到哪章按需抓哪章，见下面的 book:fetchChapter）。
   */
  handle('book:saveToc', (payload) => {
    const p = payload || {};
    const bookId = String(p.bookId || '');
    const list = Array.isArray(p.chapters) ? p.chapters : [];
    if (!bookId) throw new Error('缺少书籍 ID');
    const chapters = list.map((c) => {
      const row = {
        title: String((c && c.title) || '').trim(),
        url: String((c && c.url) || '').trim(),
        text: '',
      };
      if (c && c.isVolume) row.isVolume = true;
      return row;
    }).filter((c) => c.title);
    store.saveBookText(bookId, chapters);
    store.clearOrderCache(bookId);
    return { count: chapters.length };
  });

  /*
   * v1.19.2（#2）：老版本落盘的章节只有 {title,text}、没有 url，
   * 直接抛「该章节没有可抓取的地址」等于把历史书永久判死。
   * 这里缺 url 时按「书源目录 → 标题匹配」把地址补回来（只补当前这一章），
   * 补到就写回章节对象，下次不用再查。
   */
  const resolveChapterUrl = async (bookId, source, ch, index) => {
    try {
      const idx = store.loadIndex();
      const b = (idx.books || []).find((x) => x.id === bookId);
      const tocBase = String((b && (b.tocUrl || b.link)) || '').trim();
      if (!tocBase || typeof engine.fetchToc !== 'function') return '';
      const list = await withLegadoState(source, () => engine.fetchToc(source, tocBase));
      const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/\d{2}-\d{2}$/, '');
      const want = norm(ch.title);
      const hit = (list || []).find((c) => c && norm(c.title) === want)
        || (list || []).find((c) => c && want && norm(c.title).includes(want))
        || (list || [])[index];
      return hit && hit.url ? String(hit.url).trim() : '';
    } catch (_) { return ''; }
  };

  /*
   * v1.18.1（#3）：按目录下标抓取新源的章节正文并回写。
   *
   * 阅读器翻到「新源目录里、正文还没抓」的那一章时调用；抓到的正文写回
   * books/<id>.json 的同一位置，下次打开直接读缓存，不会重复打站点。
   */
  handle('book:fetchChapter', async (payload) => {
    const p = payload || {};
    const bookId = String(p.bookId || '');
    const index = Number(p.index) || 0;
    const source = p.source || null;
    if (!bookId) throw new Error('缺少书籍 ID');
    if (!source) throw new Error('缺少书源');
    const raw = store.loadBookText(bookId);
    const ordered = store.loadBookTextOrdered(bookId);
    const ch = ordered && ordered.chapters && ordered.chapters[index];
    if (!ch) throw new Error('章节不存在');
    if (!isPlaceholder(ch.text) && !p.force) {
      return { title: ch.title, text: withClean(ch.text), cached: true };
    }
    let url = String(p.url || ch.url || '').trim();
    if (!url) url = await resolveChapterUrl(bookId, source, ch, index);
    if (!url) throw new Error('该章节没有可抓取的地址');
    /* v1.19.1：正文规则依赖 java.put/get 的 book_id 等，跨 IPC 要走缓存 */
    const r = await withLegadoState(source, () => engine.fetchChapter(source, url));
    /*
     * v1.19.2（#2）：抓不到正文时**不写占位符**，text 留空保留 url，
     * 这样下次打开这一章还会再按需抓一次；只有真的拿到正文才落盘。
     */
    const gotText = String(r.content || '');
    ch.url = url;
    ch.text = gotText;
    /* 回写以磁盘原始数组为准；重排过的目录再按 title+url 找一次，避免写到被丢弃的副本 */
    if (raw && Array.isArray(raw.chapters)) {
      let target = raw.chapters[index];
      if (!target || target.title !== ch.title) {
        target = raw.chapters.find((c) => c && c.title === ch.title && (c.url || '') === url)
          || raw.chapters.find((c) => c && c.title === ch.title);
      }
      if (target) { target.url = url; target.text = gotText; }
      store.saveBookText(bookId, raw.chapters);
    }
    return { title: ch.title || r.title || '', text: withClean(gotText), cached: false };
  });

  handle('book:chapters', (bookId) => {
    const t = store.loadBookText(bookId);
    if (!t) return { chapters: [] };
    /*
     * v1.17.2（#1）：目录顺序修正在**出口**做，不在导入时改文件。
     *
     * 原因：同一个拷贝可能被别的端用旧版本读过，落盘改顺序会让
     * 「lastChapter 是按下标存的」这件事彻底失去参照。留原文件不动、
     * 出口按需修正，随时可以回退，也不会因为一次判断失误毁掉正文文件。
     */
    const ordered = store.loadBookTextOrdered(bookId);
    const list = ordered.chapters || [];
    return {
      chapters: list.map((c, i) => ({ index: i, title: c.title, length: (c.text || '').length })),
      /* 重排信息带给渲染层：目录面板可以据此提示「已修正预览块错序」 */
      reordered: !!ordered.reordered,
      orderReason: ordered.orderReason || '',
    };
  });
  handle('book:chapter', (bookId, index) => {
    /* 取值必须走同一个排序出口，否则目录显示的顺序与正文对不上 */
    const t = store.loadBookTextOrdered(bookId);
    if (!t || !t.chapters || !t.chapters[index]) return null;
    /*
     * v1.19.2（#2）：历史数据里遗留的占位符（本章内容为空 / 抓取失败 / 未抓取）
     * 一律按「没有正文」返回，阅读器据此触发按需重抓，而不是把占位符当正文。
     */
    const rawText = t.chapters[index].text;
    return {
      title: t.chapters[index].title,
      text: isPlaceholder(rawText) ? '' : withClean(rawText),
      total: t.chapters.length,
    };
  });
  handle('book:chaptersText', (bookId) => {
    /* 导出 / 备份拿到的顺序也要与阅读器一致 */
    const t = store.loadBookTextOrdered(bookId);
    if (!t) return [];
    /* v1.15.0（#3）：导出 / 备份拿到的应该是净化后的正文，与阅读界面一致 */
    return (t.chapters || []).map((c) => ({ title: c.title, text: withClean(c.text) }));
  });
  handle('book:deleteText', (bookId) => {
    store.deleteBookText(bookId);
    store.deleteCover(bookId);
    return true;
  });

  /*
   * v1.9.0：图书格式转换（功能管理 → 工具）。
   * 输出落在源文件同目录，同名带 -<目标格式> 后缀，绝不覆盖原文件。
   * 支持 EPUB / TXT / MOBI / AZW3 作为输入，EPUB / TXT 作为输出。
   */
  handle('book:convert', async (filePath, target) => {
    if (!filePath) throw new Error('没有选择文件');
    const ext = path.extname(filePath).toLowerCase();
    const to = String(target || 'epub').toLowerCase();
    if (!['epub', 'txt'].includes(to)) throw new Error('不支持的目标格式：' + to);

    const buf = fs.readFileSync(filePath);
    const base = path.basename(filePath, ext);

    /* --- 读成 { title, author, chapters:[{title,text}] } --- */
    let book;
    if (ext === '.epub') {
      const parsed = epub.parseEpub(buf);
      book = { title: parsed.title || base, author: parsed.author || '', chapters: parsed.chapters || [] };
    } else if (ext === '.mobi' || ext === '.azw3' || ext === '.azw') {
      const parsed = mobi.parseMobi(buf);
      book = { title: parsed.title || base, author: parsed.author || '', chapters: parsed.chapters || [] };
    } else if (ext === '.txt') {
      const txt = textlib.sniffDecode(buf);
      book = { title: base, author: '', chapters: textlib.splitChapters(txt) };
    } else {
      throw new Error('不支持的源格式：' + ext);
    }
    if (!book.chapters || !book.chapters.length) throw new Error('没有解析到正文');

    const outPath = path.join(path.dirname(filePath), `${base}-${to}.${to}`);

    if (to === 'txt') {
      const body = book.chapters
        .map((c, i) => `${c.title || `第 ${i + 1} 章`}\n\n${c.text || ''}`)
        .join('\n\n\n');
      fs.writeFileSync(outPath, body, 'utf8');
      return { path: outPath, chapters: book.chapters.length };
    }

    /* --- 生成最小可用的 EPUB 3 --- */
    const esc1 = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const uuid = 'urn:uuid:' + require('crypto').randomUUID();
    const pages = book.chapters.map((c, i) => {
      const paras = String(c.text || '')
        .split(/\n{2,}/)
        .map((p) => p.trim()).filter(Boolean)
        .map((p) => '    <p>' + esc1(p).replace(/\n/g, '<br/>') + '</p>')
        .join('\n');
      return {
        name: `OEBPS/ch${String(i + 1).padStart(4, '0')}.xhtml`,
        data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh">
<head><meta charset="utf-8"/><title>${esc1(c.title || '第 ' + (i + 1) + ' 章')}</title>
<link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
  <h2>${esc1(c.title || '第 ' + (i + 1) + ' 章')}</h2>
${paras || '    <p></p>'}
</body></html>`, 'utf8'),
      };
    });

    const navItems = book.chapters.map((c, i) =>
      `      <li><a href="ch${String(i + 1).padStart(4, '0')}.xhtml">${esc1(c.title || '第 ' + (i + 1) + ' 章')}</a></li>`).join('\n');
    const spine = book.chapters.map((_, i) => `    <itemref idref="c${i + 1}"/>`).join('\n');
    const manifest = book.chapters.map((_, i) =>
      `    <item id="c${i + 1}" href="ch${String(i + 1).padStart(4, '0')}.xhtml" media-type="application/xhtml+xml"/>`).join('\n');

    const entries = [
      // mimetype 必须是第一个条目且不压缩，否则阅读器会拒绝
      { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
      {
        name: 'META-INF/container.xml',
        data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`, 'utf8'),
      },
      {
        name: 'OEBPS/content.opf',
        data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="zh">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">${uuid}</dc:identifier>
    <dc:title>${esc1(book.title)}</dc:title>
    <dc:language>zh</dc:language>
    <dc:creator>${esc1(book.author || '佚名')}</dc:creator>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
${manifest}
  </manifest>
  <spine>
${spine}
  </spine>
</package>`, 'utf8'),
      },
      {
        name: 'OEBPS/nav.xhtml',
        data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh">
<head><meta charset="utf-8"/><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>
${navItems}
</ol></nav></body></html>`, 'utf8'),
      },
      {
        name: 'OEBPS/style.css',
        data: Buffer.from('body{font-family:serif;line-height:1.8;margin:0;padding:1.2em}h2{font-size:1.15em;margin:1em 0 .8em}p{text-indent:2em;margin:.55em 0}', 'utf8'),
      },
      ...pages,
    ];

    fs.writeFileSync(outPath, zipwrite.createZip(entries));
    return { path: outPath, chapters: book.chapters.length };
  });

  /* --- v1.15.0（#3）：替换与净化规则 --- */

  /**
   * 从本地文件解析规则。文件可能是 JSON 也可能是纯文本，
   * 编码可能是 UTF-8（带/不带 BOM）或 GBK —— 与书源导入同一套兜底策略。
   */
  handle('cleanup:parseFile', async (filePath) => {
    if (!filePath) throw new Error('未选择文件');
    let buf;
    try { buf = fs.readFileSync(filePath); }
    catch (e) { throw new Error(`无法读取文件：${path.basename(filePath)}（${e.code || e.message}）`); }
    if (!buf.length) throw new Error('文件内容为空');
    return cleanup.parse(decodeText(buf));
  });

  /** 从网址拉规则文件。同样走 fetchText，自动继承代理与编码嗅探。 */
  handle('cleanup:parseUrl', async (url) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('需要 http/https 开头的完整网址');
    const r = await fetchText(u);
    if (r.status >= 400) throw new Error('HTTP ' + r.status);
    const out = cleanup.parse(r.body);
    out.url = u;
    return out;
  });

  /** 直接把渲染层粘贴的文本变成规则（不落盘） */
  handle('cleanup:parseText', (txt) => cleanup.parse(txt));

  /**
   * 试运行：拿一本书的首章跑一遍规则，把命中数与前后对照都给回去。
   * 用户点「试一下」时最想知道两件事：这条规则到底有没有命中、命中之后长什么样。
   */
  handle('cleanup:test', (bookId, rule, chapterIndex) => {
    const t = store.loadBookText(bookId);
    if (!t || !t.chapters || !t.chapters.length) throw new Error('这本书还没有本地正文，无法试运行');
    const i = Math.max(0, Math.min(t.chapters.length - 1, Number(chapterIndex) || 0));
    const raw = String(t.chapters[i].text || '');
    const n = cleanup.count(raw, rule);
    return {
      chapter: i,
      title: t.chapters[i].title || '',
      total: t.chapters.length,
      hits: n,
      before: cleanup.preview(raw, rule) || raw.slice(0, 160),
      /* v1.15.0（#3）：整段原文的前 1600 字，供「原文 / 净化后」对照展示用 */
      beforeText: raw.slice(0, 1600),
      /* after 是「只应用这一条」的结果；整表结果看 cleanupTestAll */
      after: cleanup.apply(raw, [Object.assign({}, rule, { enabled: true })]).slice(0, 1600),
      beforeLen: raw.length,
    };
  });

  /**
   * 试运行整张表：给统计用（多少条规则、在首章各命中几次）。
   */
  handle('cleanup:testAll', (bookId, rules, chapterIndex) => {
    const t = store.loadBookText(bookId);
    if (!t || !t.chapters || !t.chapters.length) throw new Error('这本书还没有本地正文，无法试运行');
    const i = Math.max(0, Math.min(t.chapters.length - 1, Number(chapterIndex) || 0));
    const raw = String(t.chapters[i].text || '');
    const list = Array.isArray(rules) ? rules : [];
    return {
      chapter: i,
      title: t.chapters[i].title || '',
      beforeLen: raw.length,
      afterLen: cleanup.apply(raw, list).length,
      hits: list.map((r) => ({ id: r && r.id, hits: cleanup.count(raw, r) })),
    };
  });

  /**
   * 清空缓存的「已净化」正文，让下次打开按新规则重新算。
   * v1.15.0（#3）：净化在读取时即时套用（见 withClean），本就不落盘缓存，
   * 这里保留接口只为兼容可能存在的旧缓存文件。
   */
  handle('cleanup:reset', () => ({ removed: 0 }));

  /* --- v1.15.0（#4）：一键制作书源 --- */

  /**
   * 探测站点并生成书源。
   * 整个过程要跑十几个请求，可能十几秒；渲染层会显示分步进度，
   * 所以这里把 onStep 转成事件推回去。
   */
  handle('maker:probe', async (siteUrl, opts) => {
    const u = String(siteUrl || '').trim();
    if (!u) throw new Error('请输入站点网址');
    const url = /^https?:\/\//i.test(u) ? u : 'https://' + u;
    const res = await maker.make(url, Object.assign({}, opts || {}, {
      onStep: (s) => {
        /* 有窗口就把进度推给渲染层；没有也不影响主流程 */
        try { if (win && !win.isDestroyed()) win.webContents.send('maker:step', s); } catch (_) {}
      },
    }));
    return res;
  });

  /**
   * 把生成的书源直接导入书源库。
   * 复用「从文本导入」那条路径（engine.normalizeSource + 去重），
   * 保证手工导入和自动生成进库后的数据结构完全一致。
   */
  handle('maker:import', async (payload) => {
    const one = payload && payload.source ? payload.source : payload;
    if (!one) throw new Error('没有可导入的书源');
    const list = engine.normalizeSource(typeof one === 'string' ? one : JSON.stringify(one));
    if (!list.length) throw new Error('书源结构不完整，无法导入');
    const idx = store.loadIndex();
    if (!Array.isArray(idx.sources)) idx.sources = [];
    const added = [];
    for (const s of list) {
      /* 同 URL 视为同一个站点的重复源，更新而不是新增 */
      const dup = idx.sources.find((x) => String(x.url || '') === String(s.url || ''));
      const row = Object.assign({}, s, {
        id: (dup && dup.id) || ('src-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
        addedAt: (dup && dup.addedAt) || Date.now(),
        enabled: true,
      });
      /*
       * v1.18.1（#2）：同 URL 更新时保留旧条目里已有的 jsLib ——
       * 新生成的书源不一定带公共函数库，覆盖掉会把登录脚本打回原形。
       */
      if (dup && !row.jsLib && dup.jsLib) row.jsLib = dup.jsLib;
      if (dup) {
        Object.assign(dup, row);
        added.push({ name: row.name, updated: true });
      } else {
        idx.sources.push(row);
        added.push({ name: row.name, updated: false });
      }
    }
    store.saveIndex(idx);
    return { added, sources: idx.sources };
  });

  /**
   * v1.17.0（#4）：网页搜书 —— 抓一页，在本机判断「这页是什么」。
   *
   * 对标 MoRead 的「网页搜书（搜索页的一种模式）」：不依赖用户已导入书源，
   * 直接把搜索引擎结果页或小说站页面抓回来解析。渲染层只负责画，
   * 判定全在这里做，理由是字符编码、反爬页识别、相对路径补齐
   * 都必须在拿到原始 HTML 的地方处理，交给渲染层只会拿到已解码的碎信息。
   *
   * 返回按「这页是什么」分类，渲染层据此决定卡片长什么样：
   *   serp      搜索引擎结果页 → 列站点入口
   *   toc       目录页         → 可直接入架（章节数已知）
   *   book      详情页         → 可入架（再跟一次目录）
   *   content   正文页         → 可当单章订阅
   *   blocked   反爬/验证页    → 明确告知，不假装是空页面
   *   unknown   认不出来       → 如实说
   */
  handle('web:fetch', async (rawUrl, opts) => {
    opts = opts || {};
    const input = String(rawUrl || '').trim();
    if (!input) throw new Error('请输入网址或书名');
    const url = /^https?:\/\//i.test(input) ? input
      : (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(input) ? 'https://' + input : '');
    if (!url) throw new Error('不是有效的网址');

    const r = await fetchText(url, { timeout: opts.timeout || 18000 });
    const html = String(r.body || '');
    const finalUrl = url;
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const plain = title.replace(/<[^>]+>/g, '').trim();

    /* ---------- 反爬 / 验证页 ---------- */
    /*
     * 这类页面通常很短、且带验证关键词。不单独识别的话会被判成
     * 「unknown」，用户看到「认不出来」会以为是自己粘错了网址。
     */
    const blockedRe = /(cf-browser-verification|cloudflare|请开启\s*javascript|安全验证|人机验证|访问验证|滑动验证|verify you are human|captcha)/i;
    const shortBody = String(html.replace(/<script[\s\S]*?<\/script>/gi, '')).length < 4000;
    if (blockedRe.test(html) && shortBody) {
      return {
        kind: 'blocked', url: finalUrl, title: plain,
        error: /cloudflare/i.test(html) ? 'cloudflare' : 'verify',
      };
    }
    if (r.status >= 400) {
      return { kind: 'blocked', url: finalUrl, title: plain, error: 'HTTP ' + r.status };
    }

    /* ---------- 搜索引擎结果页 ---------- */
    const host = (finalUrl.match(/^https?:\/\/([^\/?#]+)/i) || [])[1] || '';
    const bareHost = host.replace(/^www\./, '');
    const isSerpHost = /(^|\.)(bing|baidu|sogou|so|google|sm|yandex|duckduckgo)\.(com|cn|net)$/i.test(bareHost);
    /*
     * 只看域名不够：
     *   · 部分引擎有镜像域名（cn.bing.com、m.baidu.com 已覆盖，但还有各类中转）；
     *   · 镜像站、代理站、自定义搜索页的域名完全不是这几家；
     *   · 用户也可能把「结果页 URL」直接粘进来。
     * 所以再做一次结构识别：命中 ≥4 条「标题+外链」且外链域名高度分散，就当结果页。
     * 结构识别只对「不像书页」的页面生效，避免把目录页误判成结果页。
     */
    const serpProbe = (() => {
      const SERP_SELS = ['li.b_algo h2 a', '#content_left h3 a', 'h3 a', '.result h3 a', '.vrwrap h3 a'];
      let best = [];
      for (const sel of SERP_SELS) {
        let nodes = [];
        try { nodes = hx.nodesOf(html, sel).nodes || []; } catch (_) { continue; }
        const items = [];
        for (const n of nodes) {
          /* 节点上的文本要经 hx.pick('@text')；htmlLib.textOf 收的是 HTML 字符串，喂节点对象会得到空串 */
          const t = String(hx.pick(n, '@text') || '').trim().replace(/\s+/g, ' ');
          if (!t || t.length > 90) continue;
          const h = hx.pick(n, '@href') || '';
          if (!/^https?:/i.test(h)) continue;
          /* 「网页 / 图片 / 视频」这类导航项与备案信息都不是结果 */
          if (/^(网页|图片|视频|地图|词典|学术|航班|搜索|更多|全部|资讯|知道|文库|经验|音乐|翻译|购物|新闻|贴吧|百科|登录|注册|首页)$/.test(t)) continue;
          if (/备案|ICP备|公网安备|增值电信|许可证|隐私|条款|举报|营业执照|关于我们|联系我们|帮助中心|广告合作/i.test(t)) continue;
          try { if (new URL(h).host === bareHost) continue; } catch (_) {}
          items.push({ title: t, url: h, host: (h.match(/^https?:\/\/([^\/?#]+)/i) || [])[1] || '' });
        }
        if (items.length > best.length) best = items;
      }
      const seen = new Set();
      const uniq = [];
      for (const it of best) {
        if (seen.has(it.url)) continue;
        seen.add(it.url);
        uniq.push(it);
      }
      return { items: uniq, hosts: new Set(uniq.map((x) => x.host)).size };
    })();

    /* 像书页的页面不抢着当结果页：目录体量、长正文都说明它是内容页 */
    const tocPeek = maker.probeToc(html, finalUrl);
    const contentPeek = maker.probeContent(html);
    const looksLikePage = !!(tocPeek && tocPeek.count >= 3) || !!(contentPeek && contentPeek.len >= 800);

    if (isSerpHost || (!looksLikePage && serpProbe.items.length >= 4 && serpProbe.hosts >= 2)) {
      return { kind: 'serp', url: finalUrl, title: plain, items: serpProbe.items.slice(0, 60) };
    }

    /* ---------- 目录页 / 详情页 / 正文页 ---------- */
    const toc = tocPeek;
    const content = contentPeek;
    const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '';
    const bookName = String(h1.replace(/<[^>]+>/g, '') || plain || '').trim().slice(0, 80);
    const intro = '';

    if (toc && toc.count >= 3) {
      return {
        kind: 'toc', url: finalUrl, title: plain, name: bookName,
        chapters: toc.count, tocSel: toc.sel,
        sample: (toc.sample || []).slice(0, 6),
        hasContent: !!content,
      };
    }
    if (content) {
      /* 有正文没目录 —— 多半是章节正文页，或者整本单页 */
      return {
        kind: 'content', url: finalUrl, title: plain, name: bookName,
        words: content.len, contentSel: content.sel,
      };
    }
    if (h1 || /(小说|book|read|novel)/i.test(bareHost)) {
      /* 像书的详情页，但目录要再跟一次（交给渲染层点「看目录」） */
      return { kind: 'book', url: finalUrl, title: plain, name: bookName, intro };
    }
    return { kind: 'unknown', url: finalUrl, title: plain };
  });

  /**
   * 把网页搜到的页面拼成一个书源（供入架使用）。
   *
   * v1.17.0（#4）修正：这里必须返回**本项目的内部规范化格式**，
   * 而不是 Legado 原始字段名。入架、换源、补目录、抓正文全都直接读
   * `source.url` / `source.toc.list` / `source.chapter.content`，
   * 早期版本返回 bookSourceUrl/ruleToc 会让 downloadBook 拿到空规则，
   * 表现为「入架成功但一章都抓不到」。
   * 所以先按 Legado 写，再统一过一遍 engine.normalizeSource。
   */
  handle('web:makeSource', async (payload) => {
    const p = payload || {};
    const u = String(p.url || '').trim();
    if (!u) throw new Error('缺少页面地址');
    const host = (u.match(/^https?:\/\/([^\/?#]+)/i) || [])[1] || 'web';
    const name = String(p.name || host).trim();
    const raw = {
      bookSourceName: name,
      bookSourceUrl: 'https://' + host,
      bookSourceGroup: '网页搜书',
      enabled: true,
      searchUrl: '',
      ruleSearch: {},
      ruleBookInfo: { name: 'h1@text', tocUrl: '' },
      ruleToc: { chapterList: p.tocSel || '', chapterName: 'a@text', chapterUrl: 'a@href' },
      ruleContent: { content: p.contentSel || '' },
    };
    const list = engine.normalizeSource(raw);
    if (!list.length) throw new Error('无法为这个页面生成书源');
    return { source: list[0], name, host };
  });

  /** 导出为 .json（Legado 兼容数组），落盘由渲染层选路径 */
  handle('maker:export', async (payload) => {
    const one = payload && payload.source ? payload.source : payload;
    if (!one) throw new Error('没有可导出的书源');
    const legado = maker.toLegado(one);
    return { json: JSON.stringify([legado], null, 2), name: legado.bookSourceName || 'book-source' };
  });

  /* --- 书源 --- */
  handle('source:parseFile', async (filePath) => {    if (!filePath) throw new Error('未选择文件');
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch (e) {
      throw new Error(`无法读取文件：${path.basename(filePath)}（${e.code || e.message}）`);
    }
    if (!buf.length) throw new Error('文件内容为空');
    /* 书源 JSON 常见 UTF-8（可能带 BOM），也可能来自 Windows 记事本存成 GBK/GB18030 */
    let raw = buf.toString('utf8');
    const hasBom = raw.charCodeAt(0) === 0xfeff;
    if (hasBom) raw = raw.slice(1);
    if (!hasBom && /\uFFFD/.test(raw)) {
      try { raw = new TextDecoder('gb18030').decode(buf); } catch (_) { /* 无 gb18030 支持则沿用 utf8 */ }
    }
    const list = engine.normalizeSource(raw);
    if (!list.length) {
      throw new Error('未识别到书源：需包含 bookSourceName/bookSourceUrl 或 name/url 字段');
    }
    return list;
  });
  handle('source:parseUrl', async (url) => {
    const res = await fetchText(url);
    return engine.normalizeSource(res.body);
  });
  handle('source:parseText', (txt) => engine.normalizeSource(txt));
  /*
   * v1.19.5（#3）：书源制作模块需要两件以前没有的能力：
   *   · `source:readText` —— 「打开」本地 .json/.txt 书源文件时保留**原始** Legado
   *     对象（parseText 会先规范化，customButton / enabledCookieJar 这类字段会被丢掉，
   *     在制作台里编辑后再保存就没了）。走 GB18030 兜底，与 parseFile 一致。
   *   · `source:normalize` —— 制作台表单就是 Legado 原生结构，调试/保存前统一过一遍
   *     normalizeSource，保证「手工做的源」和「导入的源」进库后一模一样。
   */
  handle('source:readText', async (filePath) => {
    if (!filePath) throw new Error('未选择文件');
    const buf = fs.readFileSync(filePath);
    if (!buf.length) return '';
    let raw = buf.toString('utf8');
    const hasBom = raw.charCodeAt(0) === 0xfeff;
    if (hasBom) raw = raw.slice(1);
    if (!hasBom && /\uFFFD/.test(raw)) {
      try { raw = new TextDecoder('gb18030').decode(buf); } catch (_) { /* 沿用 utf8 */ }
    }
    return raw;
  });
  handle('source:normalize', (raw) => {
    const one = raw && raw.bookSource ? raw.bookSource : raw;
    if (!one) throw new Error('没有可整理的书源');
    return engine.normalizeSource(typeof one === 'string' ? one : JSON.stringify(one));
  });
  /*
   * v1.19.1（#1）：Legado 规则的 `java.put / java.get` 共享表（kv）要跨 IPC 活着。
   *
   * 大灰狼这类聚合源：`ruleToc.chapterList` 里 `java.put('book_id', …)`，
   * `ruleToc.chapterUrl` 里 `java.get('book_id')` 再拼下一段 data: 载荷。
   * 但渲染层是「一次 IPC 拿详情 / 再发一次 IPC 拿目录 / 再发一次拿正文」，
   * 主进程每次收到的都是反序列化出来的**新** source 对象，挂在
   * `source.__legadoState` 上的 kv 根本传不过去 —— 正文的 book_id 就丢了。
   * 所以在主进程按书源 key 缓存一份 kv，调用前灌回去、调用后收回来。
   */
  const legadoKvCache = new Map();
  const legadoKeyOf = (source) => {
    const s = source || {};
    return String(s.id || s.url || s.name || '');
  };
  const withLegadoState = async (source, fn) => {
    const key = legadoKeyOf(source);
    const cached = key && legadoKvCache.get(key);
    if (cached && source && typeof source === 'object') {
      const st = source.__legadoState || {};
      source.__legadoState = {
        variable: st.variable != null ? st.variable : (cached.variable || ''),
        cookies: Object.assign({}, cached.cookies || {}, st.cookies || {}),
        loginInfo: st.loginInfo != null ? st.loginInfo : (cached.loginInfo || ''),
        kv: Object.assign({}, cached.kv || {}, st.kv || {}),
      };
    }
    try {
      return await fn();
    } finally {
      if (key && source && source.__legadoState) {
        const st = source.__legadoState;
        legadoKvCache.set(key, {
          variable: st.variable || '',
          cookies: Object.assign({}, st.cookies || {}),
          loginInfo: st.loginInfo || '',
          kv: Object.assign({}, st.kv || {}),
        });
      }
    }
  };

  handle('source:search', async (source, keyword, page, opts) => withLegadoState(source,
    () => engine.searchSource(source, keyword, page || 1, opts || {})));
  handle('source:detail', async (source, bookUrl) => withLegadoState(source,
    () => engine.fetchDetail(source, bookUrl)));
  handle('source:toc', async (source, bookUrl) => withLegadoState(source,
    () => engine.fetchToc(source, bookUrl)));
  /*
   * v1.16.0（#3）：详情 + 目录一次拿全。
   * 目录页与详情页分离的站点必须靠 detail.tocUrl 才知道去哪取章节；
   * 前端并行发两个请求（都拿详情页地址）会把「站点正常」误报成
   * 「目录规则没抽到任何章节」。
   */
  handle('source:detailToc', async (source, bookUrl) => withLegadoState(source,
    () => engine.fetchDetailAndToc(source, bookUrl)));
  handle('source:chapter', async (source, chapterUrl) => withLegadoState(source,
    () => engine.fetchChapter(source, chapterUrl)));
  handle('source:probe', async (source) => engine.probeSource(source));
  handle('source:login', async (source, cred) => engine.verifyLogin(source, cred || {}));

  /* v1.7.0：多源并发搜索 —— 进度通过 source:searchProgress 推给渲染层 */
  handle('source:searchMany', async (sources, keyword, opts) => {
    const o = opts || {};
    return engine.searchMany(sources, keyword, {
      mode: o.mode,
      concurrency: o.concurrency,
      page: o.page,
      // v1.8.1：单源超时与总预算可由渲染层覆盖
      timeout: o.timeout,
      budget: o.budget,
      onProgress: (p) => sendToRenderer('source:searchProgress', p),
      /*
       * v1.8.1：增量结果。
       * 500 多个书源一轮要跑十几分钟，等全部结束才返回的话界面一直是空的。
       * 这里每完成一批就把累计结果推出去，渲染层边收边画。
       */
      onBatch: (b) => sendToRenderer('source:searchBatch', b),
    });
  });
  /* v1.7.0：批量校验书源（书源管理里清理失效条目用） */
  handle('source:probeMany', async (sources, opts) => {
    const o = opts || {};
    return engine.probeMany(sources, {
      concurrency: o.concurrency,
      keyword: o.keyword,
      onProgress: (p) => sendToRenderer('source:probeProgress', p),
    });
  });
  /* v1.7.0：换源取正文 —— 按 sourceName 找回书源，复用它的正文规则 */
  handle('source:chapterByLink', async (sources, target, opts) =>
    engine.fetchChapterByLink(sources, target, opts || {}));

  /* --- 网络书入库 --- */
  /*
   * v1.17.0（#2/#3）：只登记书籍条目，不抓正文。
   *
   * 为什么需要它：原来「加入书架」必须先把目录抓下来、再把每章正文抓下来，
   * 任何一步失败就整条中止。但目录抓取恰恰是最容易被站点反爬/改版影响的
   * 环节，于是出现「搜到了书、点加入书架、报目录没抽到章节、什么也没进书架」
   * —— 用户的核心诉求是「先把书收进书架」，而不是「一次就把全本下完」。
   *
   * 现在把它拆成两步：
   *   1) 加入书架 = 登记条目（书名/作者/封面/书源/链接/目录地址），立刻可见；
   *   2) 正文按需抓取 = 用户点开读的时候，或显式点「缓存全本」时才跑。
   *
   * 目录抓不到也照样入架，详情页会给「重试补目录」，阅读时也会再试一次。
   */
  handle('net:addToShelf', async (payload) => {
    const { source, book, chapters, detail } = payload || {};
    const src = source || {};
    const link = String(book.link || '');
    /*
     * id 的算法必须与 net:downloadBook 完全一致，否则「先入架、后补正文」
     * 两条路径会算出两个不同的 id，正文永远对不上条目。
     */
    const id = 'net-' + store.hashId((book.sourceUrl || '') + link);
    const d = detail || {};
    const toc = Array.isArray(chapters) ? chapters : [];

    let cover = '';
    let coverUrl = '';
    const coverSrc = d.cover || book.cover || '';
    if (coverSrc) {
      try {
        const res = await net.fetch(coverSrc);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1024) {
          cover = store.saveCover(id, buf, path.extname(new URL(coverSrc).pathname) || '.jpg');
          coverUrl = store.coverUrl(cover);
        }
      } catch (_) { /* 封面拿不到不影响入架 */ }
    }

    /*
     * 目录能拿到就先落一份只有标题的章节表，阅读器据此显示目录；
     * 拿不到就留 0 章，由「补目录」在详情页/阅读时补齐。
     * 这里不写正文文件 —— 没有正文的空壳章节会让 book:chapters 有内容、
     * book:chapter 却是空的，阅读器反而更困惑。
     */
    return {
      book: {
        id, type: 'book', format: 'NET',
        title: d.name || book.name || book.title || '',
        author: d.author || book.author || '',
        intro: d.intro || book.intro || '',
        cover, coverUrl,
        chapters: toc.length,
        words: 0,
        sizeLabel: '在线书源',
        sourceName: book.sourceName || src.name || '',
        sourceUrl: book.sourceUrl || src.bookSourceUrl || '',
        link,
        /* 目录页地址留痕：站点详情页与目录页分离时，靠它重试补目录 */
        tocUrl: (detail && detail.tocUrl) || '',
        sourceId: src.name || book.sourceId || '',
        addedAt: Date.now(), progress: 0, lastChapter: 0,
        favorite: false, shelfId: null, tags: [],
      },
      tocCount: toc.length,
    };
  });

  handle('net:downloadBook', async (payload) => {
    const { source, book, chapters, concurrency = 4 } = payload;
    const id = 'net-' + store.hashId(book.sourceUrl + book.link);
    const existing = store.loadBookText(id);
    const out = existing ? existing.chapters.slice() : new Array(chapters.length).fill(null);
    let done = 0;
    /*
     * v1.19.2（#2）：已落盘的章节如果只有占位符（老版本抓不到正文时写入的
     * 「（本章内容为空）」等），视为「未抓取」，这次重新抓。
     */
    const queue = chapters.map((c, i) => ({ c, i }))
      .filter((x) => !out[x.i] || isPlaceholder(out[x.i].text));

    async function worker() {
      while (queue.length) {
        const { c, i } = queue.shift();
        /*
         * v1.19.2（#2/#3）：章节记录补存 url（老版本只存 {title,text}，导致
         * 「按需重抓」时拿不到地址）；抓不到正文时 text 留空、不写占位符，
         * 下次打开这一章会自动重抓。
         */
        const base = { title: c.title || '', url: String(c.url || '').trim() };
        try {
          const r = await withLegadoState(source, () => engine.fetchChapter(source, c.url));
          const text = String((r && r.content) || '');
          out[i] = { title: c.title || r.title || '', url: base.url, text };
        } catch (e) {
          out[i] = { title: c.title || '', url: base.url, text: '' };
        }
        done++;
        sendToRenderer('net:progress', { bookId: id, done, total: chapters.length });
        if (done % 5 === 0) store.saveBookText(id, out.filter(Boolean));
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, 8) }, worker));
    const finalChapters = out.map((c, i) => c || { title: chapters[i].title, url: String(chapters[i].url || '').trim(), text: '' });
    store.saveBookText(id, finalChapters);

    let cover = '', coverUrl = '';
    if (book.cover) {
      try {
        const res = await net.fetch(book.cover);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1024) {
          cover = store.saveCover(id, buf, path.extname(new URL(book.cover).pathname) || '.jpg');
          coverUrl = store.coverUrl(cover);
        }
      } catch (_) {}
    }

    return {
      book: {
        id, type: 'book', format: 'NET',
        /*
         * v1.19.2（#3）：书名兜底。LIB.downloadNet 只传 book.title（不传 name），
         * 老代码写死 `title: book.name` → undefined；返回后 LIB 用 Object.assign
         * 合并，undefined 把原有 title 覆盖掉，书架上这本书就永远没有书名了。
         * 这里按 name / title 双字段兜底，author / sourceName / sourceId 一并兜底。
         */
        title: book.name || book.title || '',
        author: book.author || book.name || book.title || '',
        intro: book.intro || '',
        cover, coverUrl, chapters: finalChapters.length,
        words: textlib.countWords(finalChapters.map((c) => c.text).join('')),
        sizeLabel: '在线书源',
        sourceName: book.sourceName || (source && source.name) || '',
        sourceUrl: book.sourceUrl || (source && (source.bookSourceUrl || source.url)) || '',
        link: book.link, sourceId: (source && (source.id || source.name)) || '',
        addedAt: Date.now(), progress: 0, lastChapter: 0,
        favorite: false, shelfId: null, tags: [],
      },
      chapters: finalChapters.map((c, i) => ({ index: i, title: c.title, url: c.url })),
    };
  });

  /* --- 壁纸 --- */
  handle('wallpaper:import', (filePath) => {
    const buf = fs.readFileSync(filePath);
    const rel = store.saveWallpaper(buf, path.extname(filePath));
    return { rel: rel.split(path.sep).join('/'), url: 'folio-file:///' + encodeURI(rel.split(path.sep).join('/')),
      bytes: buf.length,
      name: path.basename(filePath) };
  });
  handle('wallpaper:read', (filePath) => {
    const buf = fs.readFileSync(filePath);
    return { data: buf.toString('base64'), bytes: buf.length, name: path.basename(filePath) };
  });
  /*
   * v1.14.0（#1）：真正删掉壁纸文件。
   * 以前「移除壁纸」只把 settings.wallpaper 重置成默认值，文件原地不动 ——
   * 用户在壁纸卡片上点了移除、看着清空了，回头一看磁盘占用一分没少。
   * 这个接口做两件事：删掉指定文件，并把目录里其余的也一并回收。
   */
  handle('wallpaper:remove', (rel) => {
    const stats = store.pruneWallpapers('');
    return { bytes: stats.bytes, files: stats.files, rel: String(rel || '') };
  });

  /* --- 导出 --- */
  handle('export:text', (target, content) => {
    fs.writeFileSync(target, content, 'utf8');
    return true;
  });
  handle('export:json', (target, obj) => {
    fs.writeFileSync(target, JSON.stringify(obj, null, 2), 'utf8');
    return true;
  });
  handle('export:copyBuffer', (target, b64) => {
    fs.writeFileSync(target, Buffer.from(b64, 'base64'));
    return true;
  });

  /* --- 语言 --- */
  handle('i18n:menu', (labels) => buildMenu(labels));

  /* ================= v1.14.0（#2）版本更新检测 ================= */
  /*
   * 走 GitHub 的 releases/latest 接口拿最新正式版。
   *
   * 为什么放主进程：渲染进程受 CSP 限制（connect-src 只有 'self' 和 folio-file:），
   * 直接 fetch api.github.com 会被拦掉；主进程用 Electron 的 net.fetch
   * 还能自动继承系统代理设置 —— 用户挂着公司代理时也能通。
   *
   * 结果做 30 分钟内存缓存：启动时自动查一次、用户点「检查更新」再查一次，
   * 短时间内反复点不该反复打接口（GitHub 未授权限额是 60 次/小时/IP）。
   */
  const UPD_REPO = 'JohnJHZhang/Volumen';
  const UPD_URL = `https://api.github.com/repos/${UPD_REPO}/releases/latest`;
  const UPD_RELEASES = `https://github.com/${UPD_REPO}/releases`;
  const updCache = { at: 0, data: null };
  const UPD_TTL = 30 * 60 * 1000;

  /** 语义化版本比较：a > b 返回 1，相等返回 0，小于返回 -1 */
  function cmpVersion(a, b) {
    const norm = (v) => String(v || '').replace(/^v/i, '').split(/[.\-+]/)
      .map((x) => parseInt(x, 10)).map((x) => (isFinite(x) ? x : 0));
    const A = norm(a), B = norm(b);
    const n = Math.max(A.length, B.length);
    for (let i = 0; i < n; i++) {
      const x = A[i] || 0, y = B[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  handle('update:check', async (force) => {
    const now = Date.now();
    if (!force && updCache.data && now - updCache.at < UPD_TTL) {
      return Object.assign({ cached: true }, updCache.data);
    }
    const cur = appVersion();
    try {
      const res = await net.fetch(UPD_URL, {
        headers: {
          /* 不带 Accept 也能用，但显式声明 GitHub 会走 v3 稳定格式 */
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Volumen/' + cur,
        },
        redirect: 'follow',
      });
      if (!res.ok) {
        /*
         * 404 说明仓库还没有任何 release；403 多半是限额。
         * 这些都是「查不到」，不是「出错」——不该在界面上报红。
         */
        const reason = res.status === 404 ? 'noRelease' : res.status === 403 ? 'rateLimit' : ('HTTP ' + res.status);
        return { ok: false, reason, current: cur, releasesUrl: UPD_RELEASES };
      }
      const j = await res.json();
      const latest = String(j.tag_name || '').replace(/^v/i, '');
      const assets = (j.assets || []).map((a) => ({
        name: a.name, size: a.size, url: a.browser_download_url,
      }));
      /* 按平台挑一个默认下载项，避免让用户自己在一堆文件里找 */
      const plat = process.platform === 'darwin'
        ? (process.arch === 'arm64' ? 'arm64.dmg' : '.dmg')
        : 'Setup.exe';
      const pick = assets.find((a) => a.name.endsWith(plat)) || assets[0] || null;
      const data = {
        ok: true,
        current: cur,
        latest,
        hasUpdate: cmpVersion(latest, cur) > 0,
        name: j.name || '',
        notes: String(j.body || '').slice(0, 4000),
        publishedAt: j.published_at || '',
        pageUrl: j.html_url || UPD_RELEASES,
        downloadUrl: pick ? pick.url : (j.html_url || UPD_RELEASES),
        assets,
      };
      updCache.at = now; updCache.data = data;
      return data;
    } catch (e) {
      const reason = /timeout|abort/i.test(String(e && e.message)) ? 'timeout' : 'network';
      return { ok: false, reason, current: cur, releasesUrl: UPD_RELEASES, error: String(e && e.message || e) };
    }
  });
  /* 打开下载页：交给系统浏览器，不在应用内开窗口 */
  handle('update:open', (url) => {
    const u = String(url || UPD_RELEASES);
    /* 只允许 GitHub 域名，避免被诱导打开任意地址 */
    if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com)\//i.test(u)) {
      return { ok: false, error: 'blocked' };
    }
    shell.openExternal(u);
    return { ok: true };
  });

  /* ================= v1.4.0 下载与缓存管理 ================= */
  handle('cache:stats', () => {
    const total = store.diskUsage();
    const parts = store.breakdown();
    /*
     * v1.10.0（#1）：把「孤儿文件」也统计进来。
     * 这些文件已经不被任何书引用，但还占着磁盘——用户在界面上看到
     * 「清了缓存占用没变」主要就是它们。单独算一份，界面上可以
     * 明确提示「还有 N MB 无主文件可回收」。
     */
    let orphans = { bytes: 0, files: 0 };
    try {
      const o = store.scanOrphans();
      orphans = { bytes: o.bytes, files: o.files };
    } catch (_) {}
    return {
      total,
      parts,
      orphans,
      downloads: app.getPath('downloads'),
      tmp: store.p('tmp'),
      root: store.root(),
    };
  });
  /*
   * v1.14.0（#1）：清壁纸必须连设置一起改。
   * 只删文件的话，settings.wallpaper.rel 还指着一个不存在的路径 ——
   * 界面上「移除壁纸」按钮还是可用的，壁纸缩略图却是一片空白，
   * 用户会以为壁纸坏了。这里返回 clearedWallpaper 让渲染进程知道要重置。
   */
  handle('cache:clear', (kinds) => {
    const r = store.clearCache(kinds);
    const list = Array.isArray(kinds) ? kinds : [];
    const wallCleared = list.includes('wallpapers') || list.includes('wallpaper');
    return Object.assign({}, r, { wallCleared });
  });
  /* v1.10.0（#1）：回收没有被索引引用的孤儿文件 */
  handle('cache:orphans', () => store.scanOrphans());
  handle('cache:purgeOrphans', () => store.purgeOrphans());

  /* ================= v1.4.0 备份管理 ================= */
  handle('backup:list', () => store.listBackups());
  handle('backup:create', async (opts) => {
    // opts.to: 'file' 让用户自选位置；默认落在资料库 backups/
    if (opts && opts.to === 'file') {
      const target = await dialog.showSaveDialog(win, {
        title: '保存资料库备份',
        defaultPath: path.join(app.getPath('downloads'),
          'folio-backup-' + new Date().toISOString().slice(0, 10) + '.zip'),
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      });
      if (target.canceled || !target.filePath) return null;
      const r = store.createBackup(target.filePath);
      return { name: path.basename(target.filePath), path: target.filePath, bytes: r.bytes, files: r.files, external: true };
    }
    return store.createBackupLocal();
  });
  handle('backup:delete', (name) => store.deleteBackup(name));
  handle('backup:restore', async (nameOrPath) => {
    let target = String(nameOrPath || '');
    if (!target) {
      const r = await dialog.showOpenDialog(win, {
        title: '选择备份包',
        properties: ['openFile'],
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      target = r.filePaths[0];
    } else if (!path.isAbsolute(target)) {
      target = store.p('backups', path.basename(target));
    }
    if (!fs.existsSync(target)) throw new Error('备份包不存在');
    const r = store.restoreBackup(target);
    return Object.assign({ path: target }, r);
  });

  /* ================= v1.4.0 WebDAV ================= */
  handle('webdav:test', (cfg) => webdav.test(cfg || {}));
  handle('webdav:list', (cfg) => webdav.list(cfg || {}));
  handle('webdav:upload', async (cfg) => {
    const c = cfg || {};
    await webdav.ensureDir(c, c.dir);
    const bak = store.createBackupLocal();
    const buf = fs.readFileSync(bak.path);
    const up = await webdav.upload(c, bak.name, buf);
    return Object.assign({ local: bak }, up);
  });
  handle('webdav:download', async (cfg, name) => {
    const c = cfg || {};
    const buf = await webdav.download(c, name);
    const local = path.join(store.p('backups'), path.basename(name));
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, buf);
    return { name, path: local, bytes: buf.length };
  });
  handle('webdav:remove', (cfg, name) => webdav.remove(cfg || {}, name));

  /* ================= v1.17.0（#4b）坚果云云同步 =================
   *
   * 坚果云走标准 WebDAV，但只能通过「应用密码」，且 WebDAV 端点固定是
   *   https://dav.jianguoyun.com/dav/
   * 用户在这里通常只填账号（邮箱）+ 应用密码，不该让他自己拼地址。
   * 所以这一组 IPC 收 `{ user, pass, dir }`，地址和默认目录由主进程补。
   *
   * 与前一组 webdav:* 的分工：
   *   webdav:*     设置页里的通用 WebDAV（整包备份 zip）
   *   jianguo:*    功能管理 → 坚果云云同步（书源包 / 整包，独立二级菜单）
   */
  const JG_HOST = 'https://dav.jianguoyun.com/dav';
  function jgCfg(raw) {
    const c = raw || {};
    return {
      url: String(c.url || JG_HOST).trim() || JG_HOST,
      user: String(c.user || '').trim(),
      pass: String(c.pass || ''),
      dir: String(c.dir || '/Volumen').trim() || '/Volumen',
    };
  }
  /* 书源单独成包：只含书源数组，方便在不同设备间只同步书源 */
  const SRC_FILE = 'volumen-sources.json';

  handle('jianguo:test', async (cfg) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    const r = await webdav.test(c);
    return { reachable: !!r.reachable, dav: !!r.dav, status: r.status, dir: c.dir, url: c.url };
  });

  handle('jianguo:list', async (cfg) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    const all = await webdav.list(c);
    /* 分类给渲染层：书源包 / 整包备份，其余不展示 */
    return all.map((x) => Object.assign({}, x, {
      kind: /^volumen-sources.*\.json$/i.test(x.name) ? 'sources' : 'backup',
    }));
  });

  /* 上传书源：把当前库里的书源单独推到云端，覆盖同名文件 */
  handle('jianguo:uploadSources', async (cfg) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    const idx = store.loadIndex() || {};
    const sources = Array.isArray(idx.sources) ? idx.sources : [];
    await webdav.ensureDir(c, c.dir);
    const body = Buffer.from(JSON.stringify({
      app: 'Volumen', kind: 'sources', version: appVersion(),
      exportedAt: Date.now(), count: sources.length, sources,
    }, null, 2), 'utf8');
    return webdav.upload(c, SRC_FILE, body);
  });

  /* 下载书源：拉回云端书源包，按 name+url 合并（不覆盖本地已有规则） */
  handle('jianguo:downloadSources', async (cfg, name) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    const file = String(name || SRC_FILE);
    const buf = await webdav.download(c, file);
    let parsed;
    try { parsed = JSON.parse(buf.toString('utf8')); } catch (_) {
      throw new Error('云端书源文件不是合法 JSON');
    }
    const list = Array.isArray(parsed) ? parsed : (parsed.sources || []);
    if (!Array.isArray(list)) throw new Error('云端书源格式无法识别');
    /* v1.18.1（#2）：云端书源过一遍 normalizeSource，保证 jsLib / login.ui 不丢 */
    const norm = engine.normalizeSource(JSON.stringify(list));
    return { name: file, count: list.length, sources: norm.length ? norm : list, bytes: buf.length };
  });

  /* 上传整包备份（书籍 / 设置 / 书源 / 封面等），并回写同步时间 */
  handle('jianguo:uploadBackup', async (cfg) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    await webdav.ensureDir(c, c.dir);
    const bak = store.createBackupLocal('jianguo');
    const up = await webdav.upload(c, bak.name, fs.readFileSync(bak.path));
    return Object.assign({ local: bak }, up);
  });

  /* 下载整包并立即恢复到本地（恢复前主进程侧会自动留一份当前数据的副本） */
  handle('jianguo:downloadBackup', async (cfg, name) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    const file = String(name || '');
    if (!/\.zip$/i.test(file)) throw new Error('只能下载 .zip 备份包');
    const buf = await webdav.download(c, file);
    const local = path.join(store.p('backups'), path.basename(file));
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, buf);
    /* 恢复前先给当前数据留底，误操作还能救回来 */
    const safety = store.createBackupLocal('before-restore');
    const r = store.restoreBackup(local);
    return { name: file, path: local, bytes: buf.length, restored: r.restored, skipped: r.skipped, safety };
  });

  handle('jianguo:remove', async (cfg, name) => {
    const c = jgCfg(cfg);
    if (!c.user || !c.pass) throw new Error('请先填写坚果云账号与应用密码');
    return webdav.remove(c, String(name || ''));
  });

  /* 自动同步：设置里开了 auto 后，启动与退出各推一次 */
  handle('jianguo:autoInfo', async () => {
    const idx = store.loadIndex() || {};
    const jg = (idx.settings && idx.settings.jianguo) || {};
    return {
      enabled: !!jg.auto,
      configured: !!(jg.user && jg.pass),
      lastSyncAt: Number(jg.lastSyncAt) || 0,
      dir: jg.dir || '/Volumen',
    };
  });

  /* ================= v1.17.1 书源抓取诊断 ================= */
  /**
   * 把「排查反爬与网络环境」这件事做成一键：依次试
   *   ① 会话预热（首页是否下发 Cookie）
   *   ② 桌面 UA 抓页
   *   ③ 手机 UA 抓页
   *   ④ WebView 渲染
   * 每条都带回状态码 / 字节数 / 是否空壳 / 抽到的 og meta，
   * 最后给出「该开 webView 还是该换 UA」的结论。
   */
  handle('web:diagnose', (url, opts) => diagnoseFetch(String(url || ''), opts || {}));
  handle('web:renderTest', async (url, opts) => {
    const o = opts || {};
    const html = await renderPage(String(url || ''), {
      headers: { 'User-Agent': reqPolicy.pickUA(o.ua), Referer: o.referer || undefined },
      timeout: o.timeout, wait: o.wait,
    });
    return { size: html.length, length: html.length, sample: html.slice(0, 600), html };
  });
  /* 手改书源规则后清一次预热缓存，让下一次抓取重新建会话 */
  handle('web:resetWarmup', () => { engine.resetWarmup(); return true; });

  /* ================= v1.4.0 在线下载：写入指定目录 ================= */
  handle('net:saveToDir', async (payload) => {
    const { dir, filename, dataUrl, text, bookId } = payload || {};
    /*
     * v1.19.0（#2）：三种来源平级判断，别再相互嵌套。
     *
     * 旧实现把 `bookId` 分支写在 `if (dataUrl)` 内部（dataUrl 既不是 data:
     * 就当 bookId 处理）。可书架 / 详情页的「下载到本地」只传
     * `{ dir, filename, bookId }`，根本没有 dataUrl —— 于是整段 if 被跳过，
     * buf 一直是 null，最后抛「没有可写入的内容」。表现就是用户点「下载到本地」，
     * 进度跑完像是成功了，磁盘上却没有任何文件。
     *
     * 现在按优先级平级取内容：dataUrl(base64) → text → bookId(导出已抓正文)。
     */
    let buf = null;
    if (dataUrl && /^data:/.test(dataUrl)) {
      buf = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
    } else if (text != null) {
      buf = Buffer.from(String(text), 'utf8');
    } else if (bookId) {
      // 内部书源书籍：把已抓取的正文导出为 TXT（标题 + 正文，章节间空行分隔）
      /* v1.19.3：与阅读器同序；无排序结果退回原始章节表 */
      const o = store.loadBookTextOrdered(bookId);
      const t = o && o.chapters ? o : store.loadBookText(bookId);
      const chapters = (t && Array.isArray(t.chapters)) ? t.chapters : [];
      const body = chapters.map((c) => (c.title ? c.title + '\n\n' : '') + (c.text || '')).join('\n\n\n').trim();
      if (!body) throw new Error('这本书还没有已下载的正文可导出，请先缓存正文');
      buf = Buffer.from(body, 'utf8');
    }
    if (!buf) throw new Error('没有可写入的内容');
    /* v1.19.3（#2）：未显式传 dir 时回落设置里的下载目录 */
    let chosen = dir;
    if (!chosen) {
      try {
        const idx = store.loadIndex();
        chosen = (idx && idx.settings && idx.settings.download && idx.settings.download.dir) || '';
      } catch (_) { chosen = ''; }
    }
    const target = store.resolveDownloadDir(chosen, app.getPath('downloads'));
    const safeName = String(filename || 'folio-download')
      .replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
    const out = path.join(target, safeName);
    fs.writeFileSync(out, buf);
    return { path: out, dir: target, bytes: buf.length, filename: path.basename(out) };
  });

  /* ================= v1.4.0 其他平台导入 ================= */
  handle('platform:list', () => platforms.list());
  handle('platform:caps', (id) => platforms.caps(id));
  handle('platform:qrStart', (id) => platforms.qrStart(id));
  handle('platform:qrPoll', (id, ticket) => platforms.qrPoll(id, ticket));
  // v1.8.1：多带一个关键词——无法读取私人书架的平台（书旗/喜马拉雅）
  // 会用它在公开搜索里取回可导入的书目/专辑
  handle('platform:shelf', (id, cookie, kw) => platforms.shelf(id, cookie, kw));
  handle('platform:tracks', (id, albumId, cookie) => platforms.tracks(id, albumId, cookie));

  /* ================= v1.4.0 Kindle SMTP ================= */
  handle('smtp:verify', (cfg) => smtp.verify(cfg || {}));
  handle('smtp:send', async (cfg) => {
    const c = Object.assign({}, cfg || {});
    // 附件可以直接给本机文件路径，由主进程读取，避免把大文件 base64 传过 IPC
    if (c.attachmentPath) {
      const abs = String(c.attachmentPath);
      if (!fs.existsSync(abs)) throw new Error('附件不存在：' + abs);
      const st = fs.statSync(abs);
      if (st.size > 50 * 1024 * 1024) throw new Error('附件超过 50 MB，Kindle 网关可能拒收');
      c.attachment = { filename: path.basename(abs), data: fs.readFileSync(abs) };
      delete c.attachmentPath;
    } else if (c.bookId) {
      const t = store.loadBookText(c.bookId);
      if (!t || !Array.isArray(t.chapters)) throw new Error('找不到这本书的正文');
      const content = t.chapters
        .map((ch) => (ch.title ? ch.title + '\n\n' : '') + (ch.text || ''))
        .join('\n\n\n');
      c.attachment = {
        filename: (c.bookTitle || 'folio-book').replace(/[^\w\u4e00-\u9fa5.-]/g, '_') + '.txt',
        data: Buffer.from(content, 'utf8'),
      };
      c.text = c.text || ('竹卷 · Volumen 推送：' + (c.bookTitle || ''));
      delete c.bookId; delete c.bookTitle;
    }
    return smtp.send(c);
  });

  /* ================= v1.4.0 Z-Library ================= */
  handle('zlib:doctor', (extraDomains) => zlib.doctor(extraDomains));
  handle('zlib:login', (domain, email, password) => zlib.login(domain, email, password));
  handle('zlib:search', (domain, keyword, opts) => zlib.search(domain, keyword, opts || {}));
  handle('zlib:detail', (domain, book) => zlib.detail(domain, book));
  handle('zlib:download', async (payload) => {
    const { domain, book, cookie, dir, concurrency = 1 } = payload || {};
    const r = await zlib.download(domain, book, { cookie });
    const target = store.resolveDownloadDir(dir, app.getPath('downloads'));
    let filename = r.filename;
    if (!filename) {
      const ext = (book && book.format ? String(book.format).toLowerCase() : 'epub');
      filename = String((book && book.title) || 'zlib-book')
        .replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) + '.' + (ext || 'epub');
    }
    const out = path.join(target, filename);
    fs.writeFileSync(out, r.buffer);
    void concurrency;
    return { path: out, dir: target, filename, bytes: r.buffer.length, contentType: r.contentType, via: r.via };
  });
}

/* ---------------- 应用菜单 ---------------- */
let menuLabels = null;
function buildMenu(labels) {
  if (labels) menuLabels = labels;
  const L = menuLabels || {};
  const t = (k, d) => (L[k] || d);
  const isMacApp = isMac;
  const template = [
    ...(isMacApp ? [{
      label: '竹卷 · Volumen',
      submenu: [
        { role: 'about', label: t('menu.about', '关于竹卷 · Volumen') },
        { type: 'separator' },
        { label: t('menu.settings', '设置…'), accelerator: 'Cmd+,', click: () => sendToRenderer('menu:action', 'settings') },
        { type: 'separator' },
        { role: 'services', label: t('menu.services', '服务') },
        { type: 'separator' },
        { role: 'hide', label: t('menu.hide', '隐藏竹卷 · Volumen') },
        { role: 'hideOthers', label: t('menu.hideOthers', '隐藏其他') },
        { role: 'unhide', label: t('menu.unhide', '显示全部') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.quit', '退出竹卷 · Volumen') },
      ],
    }] : []),
    {
      label: t('menu.file', '文件'),
      submenu: [
        /* v1.19.0（#7/#8）：导入统一为「导入文件」，取消「导入语音」入口 */
        { label: t('menu.importFile', '导入文件…'), accelerator: 'CmdOrCtrl+O', click: () => sendToRenderer('menu:action', 'import-file') },
        { type: 'separator' },
        { label: t('menu.importSource', '导入书源…'), accelerator: 'CmdOrCtrl+Shift+S', click: () => sendToRenderer('menu:action', 'import-source') },
        { type: 'separator' },
        ...(isMacApp ? [] : [{ label: t('menu.settings', '设置…'), accelerator: 'Ctrl+,', click: () => sendToRenderer('menu:action', 'settings') }, { type: 'separator' }]),
        { role: 'close', label: t('menu.close', '关闭窗口') },
        ...(isMacApp ? [] : [{ role: 'quit', label: t('menu.quit', '退出') }]),
      ],
    },
    {
      label: t('menu.edit', '编辑'),
      submenu: [
        { role: 'undo', label: t('menu.undo', '撤销') },
        { role: 'redo', label: t('menu.redo', '重做') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.cut', '剪切') },
        { role: 'copy', label: t('menu.copy', '拷贝') },
        { role: 'paste', label: t('menu.paste', '粘贴') },
        { role: 'selectAll', label: t('menu.selectAll', '全选') },
      ],
    },
    {
      label: t('menu.view', '显示'),
      submenu: [
        { label: t('menu.lib', '书架'), accelerator: 'CmdOrCtrl+1', click: () => sendToRenderer('menu:action', 'goto-library') },
        { label: t('menu.sources', '书源'), accelerator: 'CmdOrCtrl+2', click: () => sendToRenderer('menu:action', 'goto-sources') },
        { type: 'separator' },
        { role: 'reload', label: t('menu.reload', '重新载入') },
        { role: 'toggleDevTools', label: t('menu.devtools', '开发者工具') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('menu.resetZoom', '实际大小') },
        { role: 'zoomIn', label: t('menu.zoomIn', '放大') },
        { role: 'zoomOut', label: t('menu.zoomOut', '缩小') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.fullscreen', '进入全屏幕') },
      ],
    },
    {
      label: t('menu.window', '窗口'),
      submenu: [
        { role: 'minimize', label: t('menu.minimize', '最小化') },
        { role: 'zoom', label: t('menu.zoom', '缩放') },
        ...(isMacApp ? [{ type: 'separator' }, { role: 'front', label: t('menu.front', '前置全部窗口') }] : []),
      ],
    },
  ];
  const m = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(m);
  return true;
}
buildMenu(null);

/* ---------------- 生命周期 ---------------- */

/*
 * v1.9.0（#15）/ v1.10.0（#15 续）：软件名一路改过三次 —— Folio → Volumen → 竹卷。
 * productName 一动，app.getPath('userData') 就跟着换目录，老用户的书库会整片「消失」。
 * 这里在取 userData 之前先做一次「接力」，按新到旧的顺序认领第一个有效书库：
 * 新目录已有 library 就什么都不做；否则从 Volumen、Folio 里挑第一个有 library 的，
 * 直接把 userData 指过去 —— 原地继续用，不复制、不占双份磁盘（Folio 目录有 446MB，
 * 复制一份代价太大）。
 */
(function adoptLegacyUserData() {
  try {
    const has = (d) => { try { return fs.existsSync(d); } catch (_) { return false; } };
    const hasLib = (d) => has(path.join(d, 'library', 'index.json'));
    const parent = path.dirname(app.getPath('userData'));
    const cur = app.getPath('userData');

    /* 当前目录已经是有效书库，直接用 */
    if (hasLib(cur)) return;

    /* v1.10.0：Volumen 在前、Folio 在后，越新的越优先 */
    for (const name of ['Volumen', 'Folio']) {
      const legacy = path.join(parent, name);
      if (legacy === cur) continue;
      if (hasLib(legacy)) {
        app.setPath('userData', legacy);
        return;
      }
    }

    /* 兜底：旧目录有 library 但没有 index.json（半截数据），只补 library 内容 */
    for (const name of ['Volumen', 'Folio']) {
      const oldLib = path.join(parent, name, 'library');
      const nextLib = path.join(cur, 'library');
      if (oldLib !== nextLib && has(oldLib) && !has(nextLib)) {
        fs.cpSync(oldLib, nextLib, { recursive: true });
        return;
      }
    }
  } catch (_) { /* 迁移失败不阻塞启动，最坏情况是回到空库 */ }
})();

/*
 * v1.14.0（#3）：测试模式必须写临时目录，绝不能碰真实书库。
 *
 * 这是「本地缓存数据不清」和「客户端里带着测试数据」两个问题的同一个根：
 * FOLIO_SMOKE / FOLIO_RENDER 跑的是真实 main.js，userData 也指向真实的
 * Application Support/Volumen，于是每次截图、每次回归都会往用户的
 * library/ 里塞测试书、测试壁纸、测试音频。跑完不清理就永久留在那儿，
 * 而打包只会打包 src/ 与 lib/，用户拿到的安装包当然干净 —— 但开发机上
 * 「覆盖安装后数据没清」的感受，其实是被测试数据反复污染出来的。
 *
 * 所以这里在 store 初始化之前把 userData 整个切到临时目录。
 * 必须在 app.whenReady 之前完成，否则 store.init 已经拿着旧路径了。
 */
const TESTING = !app.isPackaged
  && (process.env.FOLIO_SMOKE === '1' || process.env.FOLIO_RENDER === '1'
    || process.env.FOLIO_UI_VERIFY === '1');
if (TESTING) {
  try {
    const sandbox = path.join(os.tmpdir(), 'volumen-test-' + process.pid);
    fs.mkdirSync(sandbox, { recursive: true });
    app.setPath('userData', sandbox);
  } catch (_) { /* 建不出来就退回默认路径，最坏情况是测试污染书库 */ }
}

/*
 * v1.19.0（#5）：资料库位置可自定义。
 *
 * 默认资料库在 <userData>/library。用户可以把它迁到任意目录（比如大容量
 * 外置盘、同步盘）。自定义路径记在 <userData>/data-location.json —— 必须
 * 独立于资料库本身，否则「库在哪」这件事就得先知道「库在哪」才能读到，
 * 成了死循环。测试态（沙箱）永远用默认位置，不读这个配置。
 */
const DATA_LOC_FILE = path.join(app.getPath('userData'), 'data-location.json');
const DEFAULT_DATA_ROOT = path.join(app.getPath('userData'), 'library');

function readCustomDataRoot() {
  if (TESTING) return '';
  try {
    const j = JSON.parse(fs.readFileSync(DATA_LOC_FILE, 'utf8'));
    const dir = String(j && j.libraryDir || '').trim();
    /* 自定义目录必须真实存在且是目录，否则回落默认（盘拔了也不至于打不开） */
    if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  } catch (_) { /* 没配置 / 读不动就用默认 */ }
  return '';
}
function writeCustomDataRoot(dir) {
  try {
    if (dir) fs.writeFileSync(DATA_LOC_FILE, JSON.stringify({ libraryDir: dir }, null, 2), 'utf8');
    else { try { fs.unlinkSync(DATA_LOC_FILE); } catch (_) {} }
  } catch (_) {}
}

let appRoot = readCustomDataRoot() || DEFAULT_DATA_ROOT;

/* 自动化验证入口（仅在设置对应环境变量时启用，正常启动完全不受影响）
   FOLIO_SMOKE=1   运行 .devtools/smoke.js 的功能断言，退出码非 0 表示有用例失败
   FOLIO_RENDER=1  运行 .devtools/render.js 生成界面截图，输出到 .devtools/shots
   v1.14.0（#3）：打包后一律不认这两个变量 —— .devtools 不在安装包里，
   require 会抛 MODULE_NOT_FOUND；而且正式版不该留任何测试入口。 */
app.whenReady().then(() => {
  store.init(appRoot);
  registerProtocol();
  registerIpc();
  const w = createWindow();

  /*
   * v1.14.0（#2 补充）：升级后清一次渲染层缓存。
   *
   * 「覆盖安装后本地缓存数据不清」有两层含义，这是第二层：
   * 应用从来没清理过 Electron 自己的 HTTP / Code Cache / GPU Cache。
   * 版本一升级，src/ 里的 js、css、字体全都变了，而 Chromium 的磁盘缓存
   * 还留着上一版的副本 —— 表现就是「装了新版，界面还是旧的」，
   * 用户只能手动删 Application Support 才能好。
   *
   * 用 userData 下一个 version 标记文件判断是否换过版本：
   * 只在版本号真的变了时清一次，同版本重启不动缓存（不影响启动速度）。
   * 注意只清 cache，不碰 localStorage / IndexedDB / 书库。
   */
  try {
    const stampFile = path.join(app.getPath('userData'), '.version');
    const cur = appVersion();
    let prev = '';
    try { prev = fs.readFileSync(stampFile, 'utf8').trim(); } catch (_) {}
    if (prev !== cur) {
      const ses = w.webContents.session;
      ses.clearCache().catch(() => {});
      /* clearCodeCaches 在个别平台可能不存在，逐项 try */
      try { ses.clearCodeCaches && ses.clearCodeCaches({}); } catch (_) {}
      try { fs.writeFileSync(stampFile, cur, 'utf8'); } catch (_) {}
    }
  } catch (_) { /* 清缓存失败不该阻塞启动 */ }

  const TEST_OK = !app.isPackaged;

  if (TEST_OK && process.env.FOLIO_RENDER === '1') {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try { await require('./.devtools/render.js').run(w); } catch (e) { console.error('RENDER FATAL', e); }
        app.exit(0);
      }, 600);
    });
  }

  /*
   * v1.19.4：运行时 UI 验证入口（仅开发态，FOLIO_UI_VERIFY=1）。
   * 走真实主进程与 IPC，在渲染层跑 DOM 断言，退出码非 0 表示失败。
   */
  if (TEST_OK && process.env.FOLIO_UI_VERIFY === '1') {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const failures = await require('./.devtools/verify-1.19.5-ui.js').run(w);
          app.exit(failures ? 1 : 0);
        } catch (e) { console.error('UI VERIFY FATAL', e); app.exit(2); }
      }, 700);
    });
  }

  if (TEST_OK && process.env.FOLIO_SMOKE === '1') {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const failures = await require('./.devtools/smoke.js').run(w);
          app.exit(failures ? 1 : 0);
        } catch (e) {
          console.error('SMOKE FATAL', e);
          app.exit(2);
        }
      }, 500);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

/* WebDAV 自动同步：退出前上传一次（仅在用户开启且已配置时）
   读的是磁盘上的 index.json，避免依赖渲染进程是否还活着。 */
let autoSyncDone = false;
app.on('before-quit', (e) => {
  if (autoSyncDone) return;
  let cfg = null;
  try {
    const idx = store.loadIndex();
    cfg = idx && idx.settings && idx.settings.webdav;
  } catch (_) {}
  if (!cfg || !cfg.auto || !cfg.url) return;
  autoSyncDone = true;
  e.preventDefault();
  (async () => {
    try {
      await webdav.ensureDir(cfg, cfg.dir);
      const bak = store.createBackupLocal('autosync');
      await webdav.upload(cfg, bak.name, fs.readFileSync(bak.path));
    } catch (err) {
      console.error('[folio] webdav autosync failed:', err && err.message);
    } finally {
      app.exit(0);
    }
  })();
});

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

process.on('uncaughtException', (e) => {
  console.error('[folio] uncaught:', e);
});
