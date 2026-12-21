'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);
const on = (ch, cb) => {
  const h = (_e, p) => cb(p);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('folio', {
  // 索引
  loadIndex: () => invoke('index:load'),
  saveIndex: (idx) => invoke('index:save', idx),
  patchIndex: (patch) => invoke('index:patch', patch),

  // 系统
  sysInfo: () => invoke('sys:info'),
  setTheme: (mode) => invoke('sys:theme', mode),
  openPath: (p) => invoke('sys:openPath', p),
  openExternal: (u) => invoke('sys:openExternal', u),
  showItem: (p) => invoke('sys:showItem', p),
  diskUsage: () => invoke('sys:disk'),
  clearTmp: () => invoke('sys:clearTmp'),
  setTitle: (t) => invoke('sys:setTitle', t),
  setFullScreen: (v) => invoke('sys:setFullScreen', v),
  isFullScreen: () => invoke('sys:isFullScreen'),

  // v1.19.0（#5）：资料库存储位置
  dataLocation: () => invoke('data:getLocation'),
  setDataLocation: (dir) => invoke('data:setLocation', { dir }),
  resetDataLocation: () => invoke('data:resetLocation'),
  relaunchApp: () => invoke('data:relaunch'),

  // 对话框
  pickFiles: (opts) => invoke('dialog:pickFiles', opts),
  pickDir: (opts) => invoke('dialog:pickDir', opts),
  saveFile: (opts) => invoke('dialog:saveFile', opts),

  // 书籍
  importBook: (p) => invoke('book:import', p),
  bookChapters: (id) => invoke('book:chapters', id),
  bookChapter: (id, i) => invoke('book:chapter', id, i),
  /* v1.18.1（#3）：换源后写入新目录 / 按需抓取新源章节正文 */
  saveBookToc: (payload) => invoke('book:saveToc', payload),
  fetchBookChapter: (payload) => invoke('book:fetchChapter', payload),
  bookChaptersText: (id) => invoke('book:chaptersText', id),
  deleteBookText: (id) => invoke('book:deleteText', id),
  // v1.9.0：功能管理 → 格式转换（输出到源文件同目录）
  convertBook: (filePath, target) => invoke('book:convert', filePath, target),

  // 素材
  importText: (p) => invoke('media:importText', p),
  importAudio: (p) => invoke('media:importAudio', p),
  importAudiobook: (p) => invoke('audio:importBook', p),
  deleteAudiobook: (id) => invoke('audio:deleteBook', id),

  // 自定义字体
  importFont: (p) => invoke('font:import', p),
  deleteFont: (rel) => invoke('font:delete', rel),
  listFonts: () => invoke('font:list'),

  // 漫画
  importComic: (p) => invoke('comic:import', p),
  deleteComic: (id) => invoke('comic:delete', id),
  comicPages: (id) => invoke('comic:pages', id),

  // 书源
  parseSourceFile: (p) => invoke('source:parseFile', p),
  parseSourceUrl: (u) => invoke('source:parseUrl', u),
  parseSourceText: (t) => invoke('source:parseText', t),
  /* v1.19.5（#3）：书源制作 —— 读取原文 / 规范化（Legado 对象 → 内部结构） */
  readSourceText: (p) => invoke('source:readText', p),
  normalizeSource: (raw) => invoke('source:normalize', raw),
  searchSource: (s, k, page) => invoke('source:search', s, k, page),
  sourceDetail: (s, u) => invoke('source:detail', s, u),
  sourceToc: (s, u) => invoke('source:toc', s ? s : null, u),
  // v1.16.0（#3）：详情 + 目录一次拿（内部按 ruleBookInfo.tocUrl 取目录页）
  sourceDetailToc: (s, u) => invoke('source:detailToc', s || null, u),
  sourceChapter: (s, u) => invoke('source:chapter', s, u),
  probeSource: (s) => invoke('source:probe', s),
  loginSource: (s, cred) => invoke('source:login', s, cred),
  downloadBook: (payload) => invoke('net:downloadBook', payload),
  /* v1.17.0（#2/#3）：只登记条目，不抓正文 —— 目录失败也能先进书架 */
  addToShelf: (payload) => invoke('net:addToShelf', payload),

  // v1.7.0：多源并发搜索 / 批量校验 / 换源取正文
  searchMany: (sources, kw, opts) => invoke('source:searchMany', sources, kw, opts),
  probeMany: (sources, opts) => invoke('source:probeMany', sources, opts),
  chapterByLink: (sources, target, opts) => invoke('source:chapterByLink', sources, target, opts),
  onSearchProgress: (cb) => on('source:searchProgress', cb),
  // v1.8.1：搜索增量结果，边搜边出
  onSearchBatch: (cb) => on('source:searchBatch', cb),
  onProbeProgress: (cb) => on('source:probeProgress', cb),

  // v1.15.0（#3）：替换与净化规则
  cleanupParseFile: (p) => invoke('cleanup:parseFile', p),
  cleanupParseUrl: (u) => invoke('cleanup:parseUrl', u),
  cleanupParseText: (t) => invoke('cleanup:parseText', t),
  cleanupTest: (bookId, rule, idx) => invoke('cleanup:test', bookId, rule, idx),
  cleanupTestAll: (bookId, rules, idx) => invoke('cleanup:testAll', bookId, rules, idx),

  // v1.15.0（#4）：一键制作书源
  makerProbe: (url, opts) => invoke('maker:probe', url, opts),
  makerImport: (payload) => invoke('maker:import', payload),
  makerExport: (payload) => invoke('maker:export', payload),
  onMakerStep: (cb) => on('maker:step', cb),

  /* v1.17.0（#4）：网页搜书 —— 抓页面 + 本机识别 */
  webFetch: (url, opts) => invoke('web:fetch', url, opts),
  webMakeSource: (payload) => invoke('web:makeSource', payload),
  /* v1.17.1：书源抓取诊断（会话预热 / UA 轮换 / WebView 渲染三通道对比） */
  webDiagnose: (url, opts) => invoke('web:diagnose', url, opts),
  webRenderTest: (url, opts) => invoke('web:renderTest', url, opts),
  webResetWarmup: () => invoke('web:resetWarmup'),

  // 壁纸
  importWallpaper: (p) => invoke('wallpaper:import', p),  readWallpaper: (p) => invoke('wallpaper:read', p),
  /* v1.14.0（#1）：移除壁纸时要真的删文件，不能只改设置 */
  removeWallpaper: (rel) => invoke('wallpaper:remove', rel),

  // 导出
  exportText: (p, c) => invoke('export:text', p, c),
  exportJson: (p, o) => invoke('export:json', p, o),
  exportCopy: (p, b64) => invoke('export:copyBuffer', p, b64),

  // v1.4.0：下载与缓存管理
  cacheStats: () => invoke('cache:stats'),
  clearCache: (kinds) => invoke('cache:clear', kinds),
  /* v1.14.0（#2）：版本更新检测 */
  checkUpdate: (force) => invoke('update:check', force),
  openUpdate: (url) => invoke('update:open', url),
  // v1.10.0（#1）：扫描 / 回收无主文件（索引已不引用，但还占磁盘）
  scanOrphans: () => invoke('cache:orphans'),
  purgeOrphans: () => invoke('cache:purgeOrphans'),
  saveToDir: (payload) => invoke('net:saveToDir', payload),

  // v1.4.0：备份管理
  listBackups: () => invoke('backup:list'),
  createBackup: (opts) => invoke('backup:create', opts),
  deleteBackup: (name) => invoke('backup:delete', name),
  restoreBackup: (name) => invoke('backup:restore', name),

  // v1.4.0：WebDAV
  webdavTest: (cfg) => invoke('webdav:test', cfg),
  webdavList: (cfg) => invoke('webdav:list', cfg),
  webdavUpload: (cfg) => invoke('webdav:upload', cfg),
  webdavDownload: (cfg, name) => invoke('webdav:download', cfg, name),
  webdavRemove: (cfg, name) => invoke('webdav:remove', cfg, name),

  /*
   * v1.17.0（#4b）坚果云云同步：功能管理里的独立二级菜单。
   * 与上面那组通用 WebDAV 的区别是「地址不用填」——坚果云固定走
   * dav.jianguoyun.com/dav，这里只收账号 + 应用密码。
   */
  jianguoTest: (cfg) => invoke('jianguo:test', cfg),
  jianguoList: (cfg) => invoke('jianguo:list', cfg),
  jianguoUploadSources: (cfg) => invoke('jianguo:uploadSources', cfg),
  jianguoDownloadSources: (cfg, name) => invoke('jianguo:downloadSources', cfg, name),
  jianguoUploadBackup: (cfg) => invoke('jianguo:uploadBackup', cfg),
  jianguoDownloadBackup: (cfg, name) => invoke('jianguo:downloadBackup', cfg, name),
  jianguoRemove: (cfg, name) => invoke('jianguo:remove', cfg, name),
  jianguoAutoInfo: () => invoke('jianguo:autoInfo'),

  // v1.4.0：第三方平台导入
  platformList: () => invoke('platform:list'),
  // v1.8.1：先问平台支持哪些通道（扫码 / Cookie / 公开搜索），
  // 界面据此决定展示哪个入口，而不是一律先试扫码再报错
  platformCaps: (id) => invoke('platform:caps', id),
  platformQrStart: (id) => invoke('platform:qrStart', id),
  platformQrPoll: (id, ticket) => invoke('platform:qrPoll', id, ticket),
  platformShelf: (id, cookie, kw) => invoke('platform:shelf', id, cookie, kw),
  platformTracks: (id, albumId, cookie) => invoke('platform:tracks', id, albumId, cookie),

  // v1.4.0：Kindle / SMTP
  smtpVerify: (cfg) => invoke('smtp:verify', cfg),
  smtpSend: (cfg) => invoke('smtp:send', cfg),

  // v1.4.0：Z-Library
  zlibDoctor: (extra) => invoke('zlib:doctor', extra),
  zlibLogin: (domain, email, pass) => invoke('zlib:login', domain, email, pass),
  zlibSearch: (domain, kw, opts) => invoke('zlib:search', domain, kw, opts),
  zlibDetail: (domain, book) => invoke('zlib:detail', domain, book),
  zlibDownload: (payload) => invoke('zlib:download', payload),

  // 菜单 / 事件
  setMenuLabels: (l) => invoke('i18n:menu', l),
  onMenu: (cb) => on('menu:action', cb),
  onDownloadProgress: (cb) => on('net:progress', cb),
});
