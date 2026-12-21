/* Folio — 通用工具 */
(function () {
  'use strict';
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const t = (k, v) => (window.I18N ? window.I18N.t(k, v) : k);

  function fmtNum(n) {
    if (n == null) return '—';
    if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
    if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1) + '万';
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtBytes(b) {
    if (!b && b !== 0) return '—';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' ' + t('unit.kb');
    if (b < 1073741824) return (b / 1048576).toFixed(1) + ' ' + t('unit.mb');
    return (b / 1073741824).toFixed(2) + ' ' + t('unit.gb');
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function relTime(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    const m = Math.floor(diff / 60000);
    if (m < 1) return '刚刚';
    if (m < 60) return m + ' 分钟前';
    const h = Math.floor(m / 60);
    if (h < 24) return h + ' 小时前';
    const d = Math.floor(h / 24);
    if (d < 30) return d + ' 天前';
    return fmtDate(ts).slice(0, 10);
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  /* 由字符串确定性地派生一组封面配色 */
  const PALETTES = [
    ['#3a4a5c', '#6b8299'], ['#5c3a3a', '#a1685f'], ['#3c4a3a', '#77916b'],
    ['#4a3c5c', '#8a7aa8'], ['#5c4a2e', '#b39662'], ['#2f4550', '#5f8b95'],
    ['#523a4a', '#96708a'], ['#31403f', '#6d928a'], ['#42392e', '#9c8768'],
    ['#333a52', '#6a7396'], ['#502f3f', '#a05f74'], ['#3b3f33', '#8b9070'],
    ['#2c3a45', '#5a7c8c'], ['#4b342a', '#96674b'], ['#423c52', '#8273a0'],
    ['#54322e', '#9d6255'],
  ];
  function palette(seedStr) {
    let h = 0;
    const s = String(seedStr || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return PALETTES[h % PALETTES.length];
  }

  /*
   * v1.19.5（#2）：软件内嵌默认封面。
   * 书籍 / 文本 / 漫画 / 有声书 / 音频 / 网络书 在没有内嵌封面（或封面加载失败）时，
   * 使用软件内置的默认封面：按条目类型取对应的图标素材（assets/covers/cover-*.png），
   * 叠在程序化渐变底上。素材由 scripts/make-cover-icons.py 生成并随包分发。
   */
  const COVER_ICONS = {
    book: '../assets/covers/cover-book.png',
    text: '../assets/covers/cover-text.png',
    comic: '../assets/covers/cover-comic.png',
    audiobook: '../assets/covers/cover-audiobook.png',
    audio: '../assets/covers/cover-audio.png',
    net: '../assets/covers/cover-net.png',
  };

  /** 按条目类型选默认封面图标（网络书 sourceName/NET 走 net 地球图标） */
  function coverIconOf(item) {
    if (!item) return COVER_ICONS.book;
    const k = typeKey(item);
    if (k === 'comic' || k === 'audiobook' || k === 'audio' || k === 'text') return COVER_ICONS[k];
    if (item.sourceName || String(item.format || '').toUpperCase() === 'NET') return COVER_ICONS.net;
    return COVER_ICONS.book;
  }

  function genCoverHTML(item) {
    const [a, b] = palette(item.id || item.title || 'x');
    const title = esc(item.title || '');
    const author = esc(item.author || '');
    const ico = coverIconOf(item);
    return `<div class="gen-cover" style="background:linear-gradient(150deg,${a},${b})">
      <img class="gc-ico" src="${ico}" alt="" draggable="false">
      <div class="gc-top">${author ? `<span class="gc-a">${author}</span>` : ''}</div>
      <div class="gc-bot">
        <div class="gc-line"></div>
        <div class="gc-t">${title}</div>
      </div>
    </div>`;
  }

  /**
   * v1.12.0（#1）：给返回的包裹函数挂一个 cancel()。
   *
   * 原来的实现只有 clearTimeout 在「下一次调用」时才生效 —— 如果调用方
   * 主动清空了输入（清空按钮 / Esc / 离开页面），那个已经排上队的
   * setTimeout 仍会照常触发，把「清空后的空关键词」当成一次检索发出去，
   * 于是清了搜索框结果又自己回来了。有 cancel() 才能让调用方真正撤销。
   */
  function debounce(fn, ms) {
    let timer = null;
    function wrapped(...args) {
      clearTimeout(timer);
      timer = setTimeout(() => { timer = null; fn.apply(this, args); }, ms);
    }
    wrapped.cancel = () => { clearTimeout(timer); timer = null; };
    return wrapped;
  }

  function typeKey(item) {
    if (item.type === 'comic') return 'comic';
    if (item.type === 'text') return 'text';
    if (item.type === 'audiobook') return 'audiobook';
    if (item.type === 'audio') return 'audio';
    return 'book';
  }
  function statusKey(item) {
    const p = item.progress || 0;
    if (p >= 0.995) return 'done';
    if (p > 0) return 'reading';
    return 'unread';
  }

  function readTime(words) {
    // 中文约 400 字/分钟
    const mins = Math.max(1, Math.round((words || 0) / 400));
    if (mins < 60) return t('detail.minutes', { n: mins });
    return t('detail.hours', { n: (mins / 60).toFixed(1).replace(/\.0$/, '') });
  }

  /* 高亮匹配 */
  function highlight(text, q) {
    const s = esc(text);
    if (!q) return s;
    const qq = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      return s.replace(new RegExp('(' + qq + ')', 'gi'),
        '<mark style="background:var(--accent-soft);color:var(--accent);border-radius:3px;padding:0 1px">$1</mark>');
    } catch (_) { return s; }
  }

  window.U = {
    $, $$, el, esc, t, fmtNum, fmtBytes, fmtDate, relTime, clamp,
    palette, genCoverHTML, coverIconOf, COVER_ICONS, debounce, typeKey, statusKey, readTime, highlight,
  };
})();
