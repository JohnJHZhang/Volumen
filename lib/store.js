'use strict';
/**
 * 磁盘层：资料库目录、书籍索引、正文分片、封面、壁纸。
 * 所有数据落在 <appData>/Volumen/library 下，用户可整体备份/迁移。
 * （v1.9.0 更名前为 <appData>/Folio/library，main.js 启动时自动迁移。）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
/* v1.17.2（#1）：目录顺序修正（预览块错序） */
const chapterOrder = require('./chapter-order');

let ROOT = '';
const DIRS = ['books', 'text', 'covers', 'audio', 'wallpapers', 'avatars', 'tmp', 'fonts', 'comics'];

function init(root) {
  ROOT = root;
  for (const d of DIRS) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
  return ROOT;
}
function root() { return ROOT; }
function p(...a) { return path.join(ROOT, ...a); }

function hashId(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/* ---------- 索引 ---------- */
const INDEX = () => p('index.json');
function loadIndex() {
  return readJson(INDEX(), { version: 3, books: [], shelves: [], sources: [], settings: null });
}
function saveIndex(idx) { writeJson(INDEX(), idx); }

/* ---------- 正文 ---------- */
function saveBookText(bookId, chapters) {
  const file = p('books', bookId + '.json');
  writeJson(file, { id: bookId, chapters, savedAt: Date.now() });
  return file;
}
function loadBookText(bookId) {
  return readJson(p('books', bookId + '.json'), null);
}

/*
 * v1.17.2（#1）：带顺序修正的读入口。
 *
 * 中文小说站的目录页常常是「顶部最新章预览（倒序）+ 下面正文目录（正序）」，
 * 抓取时两段用同一个选择器，节点顺序照抄页面顺序，于是落盘的 chapters
 * 是「35,33,32,…,24, 1,2,…,23」这种先倒后正的拼接。目录面板因此显示错序。
 *
 * 这里在**读取时**修正，不改磁盘上的正文文件：
 *   - 原文件保持抓取时的原样，判断失误时随时可以回退；
 *   - 修正结果按文件 mtime 缓存，反复读目录不会重复计算。
 *
 * 另一个必须做的事是**进度迁移**：书目里的 `lastChapter` 是旧数组下标，
 * 重排后同一数字会指向别的章节。修正生效时顺手把 index.json 里的
 * lastChapter 改写成新下标，并打 `tocOrderFixed` 标记避免重复迁移。
 */
const _orderCache = new Map();

function loadBookTextOrdered(bookId) {
  const t = loadBookText(bookId);
  if (!t || !Array.isArray(t.chapters)) return t;

  const file = p('books', bookId + '.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch (_) { /* 文件读不到就每次都算 */ }
  const key = String(bookId) + '|' + mtime + '|' + t.chapters.length;
  const hit = _orderCache.get(String(bookId));
  if (hit && hit.key === key) {
    return { chapters: hit.chapters, reordered: hit.reordered, orderReason: hit.orderReason };
  }

  const r = chapterOrder.sortChapters(t.chapters);
  _orderCache.set(String(bookId), {
    key, chapters: r.chapters, reordered: r.reordered, orderReason: r.reason, remap: r.remap,
  });

  /*
   * 进度迁移：只做一次。
   * 用 `tocOrderFixed` 标记，避免用户手动跳章后又被旧映射拉回去。
   */
  if (r.reordered && typeof r.remap === 'function') {
    try {
      const idx = loadIndex();
      const b = (idx.books || []).find((x) => x.id === bookId);
      if (b && !b.tocOrderFixed) {
        const old = Number(b.lastChapter) || 0;
        const next = r.remap(old);
        b.lastChapter = next;
        b.tocOrderFixed = true;
        saveIndex(idx);
      }
    } catch (_) { /* 索引读不到不影响正文读取 */ }
  }

  return { chapters: r.chapters, reordered: r.reordered, orderReason: r.reason };
}

/** 测试与「恢复原顺序」用：清掉顺序修正缓存 */
function clearOrderCache(bookId) {
  if (bookId == null) _orderCache.clear();
  else _orderCache.delete(String(bookId));
}
function deleteBookText(bookId) {
  try { fs.unlinkSync(p('books', bookId + '.json')); } catch (_) {}
}

/** 删除某本书的封面（扩展名不定，按 id 前缀扫一遍） */
function deleteCover(bookId) {
  let n = 0;
  try {
    for (const f of fs.readdirSync(p('covers'))) {
      if (f.replace(/\.[^.]+$/, '') === String(bookId)) {
        try { fs.unlinkSync(p('covers', f)); n++; } catch (_) {}
      }
    }
  } catch (_) {}
  return n;
}

/* ---------- 封面 ---------- */
function saveCover(bookId, buffer, ext = '.jpg') {
  const clean = (ext || '.jpg').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.jpg';
  const rel = path.join('covers', bookId + clean);
  fs.writeFileSync(p(rel), buffer);
  return rel;
}
function coverUrl(rel) {
  if (!rel) return '';
  const abs = path.isAbsolute(rel) ? rel : p(rel);
  if (!existsPath(abs)) return '';
  // 统一使用根相对路径（folio-file:///<rel>）
  return 'folio-file:///' + encodeURI(path.relative(ROOT, abs).split(path.sep).join('/'));
}

/* ---------- 壁纸 ---------- */
/*
 * v1.14.0（#1）：壁纸以前是「只增不删」。
 *
 * 每次点「选择图片」都会用 hash(size + Date.now()) 生成一个新文件名写进
 * wallpapers/，然后只把 settings.wallpaper.rel 指向最新的那张 —— 旧的全部
 * 留在原地，谁都不引用、也没有任何入口能删。用户切了几十次壁纸，目录里就
 * 攒出 117 个文件、12.1MB，在「缓存分区」里显示成一块不可清理的占用。
 *
 * 壁纸目录的语义应该是「当前壁纸 + 可能需要回滚的历史」，但既然没有回滚功能，
 * 那它就只该有当前这一张。这里改成写入前先清掉旧文件 —— 不留垃圾。
 */
function saveWallpaper(buffer, ext) {
  const id = hashId(buffer.length + ':' + Date.now());
  const clean = (ext || '.jpg').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.jpg';
  const rel = path.join('wallpapers', id + clean);
  fs.writeFileSync(p(rel), buffer);
  /* 只保留最新这一张，其余全部回收（含历史遗留） */
  pruneWallpapers(rel);
  return rel;
}

/**
 * 清理壁纸目录，只保留 keepRel 指向的那一个文件。
 * 传空值就是全部清空（「移除壁纸」与「清理全部缓存」都走这里）。
 */
function pruneWallpapers(keepRel) {
  const abs = p('wallpapers');
  const keep = keepRel ? path.basename(normSlash(keepRel)) : '';
  let entries = [];
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { return { bytes: 0, files: 0 }; }
  let bytes = 0, files = 0;
  for (const e of entries) {
    if (keep && e.name === keep) continue;
    /* .DS_Store 之类也一并清掉，它在 macOS 上会稳定复现 */
    const fp = path.join(abs, e.name);
    try {
      if (e.isDirectory()) {
        const s = dirSize(fp);
        fs.rmSync(fp, { recursive: true, force: true });
        bytes += s.total; files += s.files;
      } else {
        const sz = fs.statSync(fp).size;
        fs.unlinkSync(fp);
        bytes += sz; files++;
      }
    } catch (_) {}
  }
  return { bytes, files };
}

/** 统一成 / 分隔的相对路径，避免 Windows 上出现反斜杠 */
function normSlash(x) {
  return String(x || '').split(/[\\/]/).filter(Boolean).join('/');
}


function existsPath(f) {
  try { return fs.statSync(f).isFile(); } catch (_) { return false; }
}

/* ---------- 音频 ---------- */
function importAudio(srcPath) {
  const ext = path.extname(srcPath).toLowerCase();
  const st = fs.statSync(srcPath);
  const id = hashId(srcPath + st.size + st.mtimeMs);
  const name = id + ext;
  fs.copyFileSync(srcPath, p('audio', name));
  return { rel: path.join('audio', name), size: st.size };
}

/* ---------- 文本 ---------- */
function importText(srcPath) {
  const ext = path.extname(srcPath).toLowerCase() || '.txt';
  const st = fs.statSync(srcPath);
  const id = hashId(srcPath + st.size + st.mtimeMs);
  const name = id + ext;
  fs.copyFileSync(srcPath, p('text', name));
  return { rel: path.join('text', name), size: st.size };
}

/* ---------- 字体 ---------- */
const FONT_EXT = ['.ttf', '.otf', '.ttc', '.woff', '.woff2'];
const FONT_META = () => p('fonts', 'fonts.json');

/** 读字体元数据表：{ [rel]: { name, family, size, addedAt } } */
function fontMeta() { return readJson(FONT_META(), {}); }
function saveFontMeta(m) { writeJson(FONT_META(), m); }

function importFont(srcPath) {
  const ext = path.extname(srcPath).toLowerCase();
  if (!FONT_EXT.includes(ext)) throw new Error('Unsupported font format: ' + ext);
  const st = fs.statSync(srcPath);
  const maxBytes = 40 * 1024 * 1024;
  if (st.size > maxBytes) throw new Error('Font file too large (max 40 MB)');
  const id = hashId(srcPath + st.size + st.mtimeMs);
  const name = id + ext;
  fs.copyFileSync(srcPath, p('fonts', name));
  const rel = 'fonts/' + name;
  /*
   * 字体族名刻意保留 `FolioFont_` 前缀：它已经被写进用户 index.json 与
   * @font-face 规则里。v1.9.0 更名时若一并改掉，老用户已导入的字体
   * 会因为找不到家族名而全部失效。这个前缀只在内部使用，不影响界面。
   */
  const family = 'FolioFont_' + id;
  const display = path.basename(srcPath).replace(/\.[^.]+$/, '');
  // 记录原始文件名，UI 才能显示可读名字（磁盘上仍是哈希名，避免重名冲突）
  const meta = fontMeta();
  meta[rel] = { name: display, file: path.basename(srcPath), family, size: st.size, addedAt: Date.now() };
  saveFontMeta(meta);
  return { rel, name: display, file: path.basename(srcPath), size: st.size, family };
}

/** 列出已导入字体：磁盘扫描 + 元数据补名，缺失元数据的用哈希名兜底 */
function listFonts() {
  const dir = p('fonts');
  let files = [];
  try { files = fs.readdirSync(dir); } catch (_) {}
  const meta = fontMeta();
  return files
    .filter((n) => FONT_EXT.includes(path.extname(n).toLowerCase()))
    .map((n) => {
      const rel = 'fonts/' + n;
      const m = meta[rel] || {};
      const family = m.family || 'FolioFont_' + n.replace(/\.[^.]+$/, '');
      return {
        rel,
        url: fileUrl(rel),
        name: m.name || n.replace(/\.[^.]+$/, ''),
        file: m.file || n,
        family,
        size: m.size || 0,
      };
    });
}

function deleteFont(rel) {
  if (!rel) return false;
  const abs = path.isAbsolute(rel) ? rel : p(rel);
  // 只允许删除 fonts 目录内的文件
  if (!path.normalize(abs).startsWith(path.normalize(p('fonts')))) return false;
  let ok = false;
  try { fs.unlinkSync(abs); ok = true; } catch (_) { ok = false; }
  if (ok) {
    const meta = fontMeta();
    delete meta[String(rel).split(path.sep).join('/')];
    saveFontMeta(meta);
  }
  return ok;
}

/* ---------- 漫画 ---------- */
function comicDir(comicId) {
  const d = p('comics', comicId);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/*
 * v1.9.0（#3）：漫画导入提速。
 * 原来每页都是一次 writeFileSync —— 同步阻塞，几百页串起来就是几十秒。
 * 这里加一组异步写：一次并发写若干页，只是把等待叠起来，不改变落盘内容。
 */
const PAGE_WRITE_CONCURRENCY = 16;

function comicPageName(index, ext = '.jpg') {
  const clean = (ext || '.jpg').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.jpg';
  return String(index).padStart(5, '0') + clean;
}

/** 异步写单页，返回相对路径 */
async function writeComicPageAsync(comicId, index, buffer, ext = '.jpg') {
  const d = comicDir(comicId);
  const name = comicPageName(index, ext);
  await fs.promises.writeFile(path.join(d, name), buffer);
  return 'comics/' + comicId + '/' + name;
}

/**
 * 批量写页面。items: [{ index, data, ext }]
 * 返回 [{ index, rel, bytes, width, height }]，顺序与输入一致。
 * 并发上限固定，避免一次打开上千个文件句柄。
 */
async function writeComicPages(comicId, items) {
  const out = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor;
      cursor += 1;
      const it = items[i];
      const rel = await writeComicPageAsync(comicId, it.index, it.data, it.ext);
      out[i] = { index: it.index, rel, bytes: it.data.length,
        width: it.width, height: it.height };
    }
  }
  const n = Math.max(1, Math.min(PAGE_WRITE_CONCURRENCY, items.length));
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

function writeComicPage(comicId, index, buffer, ext = '.jpg') {
  const d = comicDir(comicId);
  const name = comicPageName(index, ext);
  fs.writeFileSync(path.join(d, name), buffer);
  return 'comics/' + comicId + '/' + name;
}
function deleteComicDir(comicId) {
  try { fs.rmSync(p('comics', comicId), { recursive: true, force: true }); return true; } catch (_) { return false; }
}
function fileUrl(rel) {
  if (!rel) return '';
  return 'folio-file:///' + encodeURI(String(rel).split(path.sep).join('/'));
}

/* ---------- 磁盘占用 ---------- */
function diskUsage() {
  let total = 0, files = 0;
  (function walk(d) {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of list) {
      const fp = path.join(d, e.name);
      if (e.isDirectory()) walk(fp);
      else { try { total += fs.statSync(fp).size; files++; } catch (_) {} }
    }
  })(ROOT);
  return { total, files };
}

function clearTemp() {
  const d = p('tmp');
  let n = 0;
  try {
    /*
     * v1.10.0（#1）：tmp 里可能有子目录（下载中转、解包中间产物）。
     * 原实现只 unlinkSync 顶层条目，遇到目录会抛 EISDIR 被 catch 吞掉，
     * 表现为「点了清理临时文件，占用一点没变」。
     */
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const fp = path.join(d, e.name);
      try {
        if (e.isDirectory()) fs.rmSync(fp, { recursive: true, force: true });
        else fs.unlinkSync(fp);
        n++;
      } catch (_) {}
    }
  } catch (_) {}
  return n;
}

/* ---------- 缓存分区统计 ---------- */
/** 缓存类目录：可被「清理缓存」安全删除（不含 books 正文与 covers 封面） */
const CACHE_KINDS = {
  tmp: 'tmp',                 // 导入中转 / 下载临时文件
  thumbs: 'avatars',          // 头像与缩略图缓存
  comics: 'comics',           // 漫画解包页（可由原文件重新解包）
  /*
   * v1.14.0（#1）：壁纸也能清了。
   * 以前这里没有壁纸，界面上那张卡片就既不可点、也没有任何入口，
   * 用户看着 12.1MB / 117 个文件却无从下手。
   * 清掉之后 settings.wallpaper.rel 会指向一个不存在的文件 —— 这不会崩，
   * 因为 applyWallpaper 只认 rel 字符串，实际加载失败就是纯色背景；
   * 但更干净的做法是同时把设置里的 rel 抹掉，见 cache:clear 的处理。
   */
  wallpapers: 'wallpapers',
};

function dirSize(d) {
  let total = 0, files = 0;
  (function walk(x) {
    let list = [];
    try { list = fs.readdirSync(x, { withFileTypes: true }); } catch (_) { return; }
    for (const e of list) {
      const fp = path.join(x, e.name);
      if (e.isDirectory()) walk(fp);
      else { try { total += fs.statSync(fp).size; files++; } catch (_) {} }
    }
  })(d);
  return { total, files };
}

/** 分目录占用明细：books 正文 / covers 封面 / audio / text / comics / fonts / wallpapers / tmp */
function breakdown() {
  const out = {};
  for (const d of DIRS) {
    const abs = p(d);
    if (!fs.existsSync(abs)) { out[d] = { bytes: 0, files: 0 }; continue; }
    const s = dirSize(abs);
    out[d] = { bytes: s.total, files: s.files };
  }
  return out;
}

/** 清理指定缓存分区，返回释放的字节数与删除文件数 */
function clearCache(kinds) {
  const list = Array.isArray(kinds) && kinds.length ? kinds : ['tmp'];
  let bytes = 0, files = 0;
  for (const k of list) {
    const dir = CACHE_KINDS[k] || (DIRS.includes(k) ? k : null);
    if (!dir) continue;
    const abs = p(dir);
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const fp = path.join(abs, e.name);
      try {
        if (e.isDirectory()) {
          const s = dirSize(fp);
          fs.rmSync(fp, { recursive: true, force: true });
          bytes += s.total; files += s.files;
        } else {
          const sz = fs.statSync(fp).size;
          fs.unlinkSync(fp);
          bytes += sz; files++;
        }
      } catch (_) {}
    }
  }
  return { bytes, files };
}

/* ---------- v1.10.0（#1）：孤儿文件扫描与回收 ---------- */

/*
 * 「清理缓存」清完还显示一堆占用的真正原因：
 * 删除书籍只在索引里摘掉条目，磁盘上的正文 / 封面 / 音频文件如果因为
 * 某次异常没被删掉，就会永远留在库里——它们不再被任何书引用，
 * 却照样被 diskUsage() 统计进去，界面上看就是「清了没效果」。
 *
 * 这里以 index.json 为唯一真相，反查各目录里没有被引用的文件。
 * 只扫「派生与素材」目录，字体、壁纸、头像属于用户主动配置项，不动。
 */
const ORPHAN_SCAN = ['books', 'covers', 'audio', 'text', 'comics'];

/** 读取索引里所有仍被引用的相对路径 */
function referencedPaths() {
  const refs = new Set();
  let idx = {};
  try { idx = JSON.parse(fs.readFileSync(p('index.json'), 'utf8')); } catch (_) { return refs; }
  const books = Array.isArray(idx.books) ? idx.books : [];
  for (const b of books) {
    if (!b) continue;
    // 正文 / 封面 / 音频轨 / 缩略图等直接存相对路径的字段
    for (const key of ['rel', 'cover', 'coverRel', 'relPath']) {
      if (b[key]) refs.add(normRel(b[key]));
    }
    if (Array.isArray(b.tracks)) {
      for (const tr of b.tracks) {
        if (tr && tr.rel) refs.add(normRel(tr.rel));
        if (tr && tr.url) refs.add(normRel(urlToRel(tr.url)));
      }
    }
    if (Array.isArray(b.pages)) {
      for (const pg of b.pages) {
        if (pg && pg.rel) refs.add(normRel(pg.rel));
        if (pg && pg.url) refs.add(normRel(urlToRel(pg.url)));
      }
    }
    // 正文分片按 id 命名（books/<id>.json），封面按 <id>.<ext>，音频按 <id>.<ext>
    if (b.id) {
      refs.add(normRel(path.join('books', b.id + '.json')));
      refs.add('@id:' + b.id);
    }
  }
  return refs;
}

function normRel(x) {
  return String(x || '').split(/[\\/]/).filter(Boolean).join('/');
}

function urlToRel(u) {
  const s = String(u || '');
  const i = s.indexOf('///');
  if (i >= 0) {
    try { return decodeURI(s.slice(i + 3)); } catch (_) { return s.slice(i + 3); }
  }
  return s;
}

/**
 * 列出孤儿文件。返回 { bytes, files, items[] }。
 * idRefs 里的书 id 用于放过「按 id 命名但扩展名不同」的封面 / 音频。
 */
function scanOrphans() {
  const refs = referencedPaths();
  const idRefs = new Set();
  for (const r of refs) if (r.startsWith('@id:')) idRefs.add(r.slice(4));

  const items = [];
  let bytes = 0;
  for (const d of ORPHAN_SCAN) {
    let entries = [];
    try { entries = fs.readdirSync(p(d), { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const rel = d + '/' + e.name;
      const abs = p(d, e.name);
      if (e.isDirectory()) {
        // comics/<id>/ 目录：目录名就是书 id 时保留
        if (d === 'comics' && idRefs.has(e.name)) continue;
        const s = dirSize(abs);
        items.push({ rel, dir: true, bytes: s.total, files: s.files });
        bytes += s.total;
        continue;
      }
      if (refs.has(normRel(rel))) continue;
      // 按 id 命名的封面 / 音频 / 正文：扩展名不同也算被引用
      const base = e.name.replace(/\.[^.]+$/, '');
      if ((d === 'covers' || d === 'audio') && idRefs.has(base)) continue;
      // 索引文件本身与字体元数据永远保留
      if (e.name === 'fonts.json') continue;
      let sz = 0;
      try { sz = fs.statSync(abs).size; } catch (_) {}
      items.push({ rel, dir: false, bytes: sz, files: 1 });
      bytes += sz;
    }
  }
  return { bytes, files: items.reduce((n, x) => n + x.files, 0), items };
}

/** 删除全部孤儿文件，返回实际释放量 */
function purgeOrphans() {
  const scan = scanOrphans();
  let bytes = 0, files = 0;
  for (const it of scan.items) {
    const abs = p(it.rel.split('/').join(path.sep));
    try {
      if (it.dir) fs.rmSync(abs, { recursive: true, force: true });
      else fs.unlinkSync(abs);
      bytes += it.bytes; files += it.files;
    } catch (_) {}
  }
  return { bytes, files };
}

/* ---------- 整体备份 / 还原 ---------- */
const BACKUP_DIR = () => {
  const d = p('backups');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

/** 收集资料库里的所有文件（相对路径 + 字节），跳过 backups 自身避免递归 */
function collectFiles(skipDir) {
  const out = [];
  (function walk(dir) {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of list) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDir && path.normalize(fp) === path.normalize(skipDir)) continue;
        walk(fp);
      } else {
        try {
          out.push({
            name: path.relative(ROOT, fp).split(path.sep).join('/'),
            data: fs.readFileSync(fp),
            mtime: fs.statSync(fp).mtime,
          });
        } catch (_) {}
      }
    }
  })(ROOT);
  return out;
}

/**
 * 创建备份包：把整个资料库（索引 + 正文 + 封面 + 音频 + 字体…）打成 zip。
 * @param {string} target 目标文件绝对路径
 */
function createBackup(target) {
  const { createZip } = require('./zipwrite');
  const entries = collectFiles(BACKUP_DIR());
  // 附一份元信息，还原时校验来源
  entries.push({
    name: 'folio-backup.json',
    data: Buffer.from(JSON.stringify({
      app: 'Volumen', appAlias: 'Folio', version: 2, createdAt: Date.now(), files: entries.length,
    }, null, 2)),
    mtime: new Date(),
  });
  const buf = createZip(entries);
  fs.writeFileSync(target, buf);
  return { path: target, bytes: buf.length, files: entries.length };
}

/** 把备份包直接落在资料库 backups/ 目录下，返回文件信息 */
function createBackupLocal(tag) {
  const name = `folio-backup-${(tag || new Date().toISOString().slice(0, 10))}-${Date.now().toString(36)}.zip`;
  const target = path.join(BACKUP_DIR(), name);
  const r = createBackup(target);
  return { name, path: target, bytes: r.bytes, files: r.files, createdAt: Date.now() };
}

function listBackups() {
  const dir = BACKUP_DIR();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names
    .filter((n) => /\.zip$/i.test(n))
    .map((n) => {
      let bytes = 0, at = 0;
      try { const st = fs.statSync(path.join(dir, n)); bytes = st.size; at = st.mtimeMs; } catch (_) {}
      return { name: n, path: path.join(dir, n), bytes, createdAt: at };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function deleteBackup(name) {
  const safe = path.basename(String(name || ''));
  if (!/\.zip$/i.test(safe)) return false;
  try { fs.unlinkSync(path.join(BACKUP_DIR(), safe)); return true; } catch (_) { return false; }
}

/**
 * 从备份包还原：清空 books/covers/audio/text/comics/fonts/wallpapers，再按包内路径写回。
 * 索引 index.json 一并还原，调用方需在成功后重新加载页面。
 */
function restoreBackup(zipPath) {
  const { readZip } = require('./zip');
  const buf = fs.readFileSync(zipPath);
  const z = readZip(buf);
  if (!z.has('index.json')) throw new Error('备份包缺少 index.json，不是有效的竹卷 · Volumen 备份');

  // 安全前缀白名单：只写回资料库内部目录
  const allow = new Set(['books', 'text', 'covers', 'audio', 'wallpapers', 'avatars', 'fonts', 'comics']);
  const restoreDirs = ['books', 'text', 'covers', 'audio', 'wallpapers', 'avatars', 'fonts', 'comics'];
  for (const d of restoreDirs) {
    try { fs.rmSync(p(d), { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(p(d), { recursive: true });
  }

  let restored = 0, skipped = 0;
  for (const name of z.names) {
    if (name === 'folio-backup.json') continue;
    const seg = String(name).split('/');
    if (!allow.has(seg[0]) && name !== 'index.json') { skipped++; continue; }
    if (name.includes('..')) { skipped++; continue; }
    const data = z.read(name);
    if (!data) { skipped++; continue; }
    const target = p(name);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      restored++;
    } catch (_) { skipped++; }
  }
  return { restored, skipped };
}

/* ---------- 下载目录 ---------- */
/** 解析实际生效的下载目录：用户自定义优先，否则系统下载夹 */
function resolveDownloadDir(custom, downloadsPath) {
  const c = String(custom || '').trim();
  if (c) {
    try { fs.mkdirSync(c, { recursive: true }); return c; } catch (_) {}
  }
  return downloadsPath || ROOT;
}

module.exports = {
  init, root, p, hashId, readJson, writeJson,
  loadIndex, saveIndex,
  saveBookText, loadBookText, loadBookTextOrdered, clearOrderCache, deleteBookText, deleteCover,
  saveCover, coverUrl, saveWallpaper, pruneWallpapers, existsPath,
  importAudio, importText, diskUsage, clearTemp, INDEX,
  importFont, deleteFont, listFonts, comicDir, writeComicPage, deleteComicDir, fileUrl,
  // v1.9.0（#3）：漫画页面异步批量写入，导入时不再逐页同步阻塞
  writeComicPageAsync, writeComicPages, comicPageName,
  // v1.4.0：缓存分区 / 备份 / 下载目录
  DIRS, breakdown, clearCache, dirSize,
  // v1.10.0（#1）：孤儿文件扫描与回收 —— 「清理缓存」清不掉的那部分
  scanOrphans, purgeOrphans,
  createBackup, createBackupLocal, listBackups, deleteBackup, restoreBackup,
  resolveDownloadDir, BACKUP_DIR,
};
