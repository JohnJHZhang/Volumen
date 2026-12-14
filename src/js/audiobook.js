/* ============================================================
   有声书播放器
   - 多音轨（一个条目 = 一张专辑 / 一本书的多个文件）
   - 倍速 0.75 / 1 / 1.25 / 1.5 / 2，音量 0–100
   - 定时关闭（15 / 30 / 60 分钟）
   - 进度持久化：lastTrack + lastTime，关闭再开自动续播
   ============================================================ */
(function () {
  'use strict';

  const { t } = I18N;
  const U = window.U;

  const state = {
    open: false,
    bookId: null,
    book: null,
    tracks: [],
    index: 0,
    listOpen: false,
    sleepTimer: 0,
    sleepAt: 0,
    _sleepHandle: 0,
    _seeking: false,
  };

  const el = {};
  function q(id) { return document.getElementById(id); }

  function cache() {
    el.root = q('abook');
    el.close = q('abClose');
    el.title = q('abTitle');
    el.meta = q('abMeta');
    el.status = q('abStatus');
    el.listBtn = q('abListBtn');
    el.art = q('abArt');
    el.trackName = q('abTrackName');
    el.cur = q('abCur');
    el.dur = q('abDur');
    el.seek = q('abSeek');
    el.prev = q('abPrev');
    el.play = q('abPlay');
    el.next = q('abNext');
    el.rate = q('abRate');
    el.volume = q('abVolume');
    el.volumeVal = q('abVolumeVal');
    el.sleep = q('abSleep');
    el.tracks = q('abTracks');
    el.audio = q('abAudio');
    /* v1.12.1（#2）：新舞台的波形与收藏 */
    el.waveWrap = q('abWaveWrap');
    el.wave = q('abWave');
    el.waveHint = q('abWaveHint');
    el.fav = q('abFav');
  }

  /* ---------- 彩色波形 ---------- */
  /*
   * v1.12.1（#2）：波形不是装饰。
   * 优先用 WebAudio 真的把音频解码出来算每段 RMS/峰值，这样形状和音频内容一致；
   * 但解码有几个现实约束：
   *   - decodeAudioData 要整段 PCM 进内存，一小时的 mp3 解出来是几百 MB；
   *   - folio-file 协议能拿到 ArrayBuffer，但不保证所有封装（如 m4b）都能解。
   * 所以策略是「能解就解，解不了就退化成稳定的装饰波形」——退化波形用曲目 id 做种子，
   * 同一段音频每次画出来一样，不会出现「每次打开形状都变」的怪相。
   */
  const wave = {
    peaks: null,     // Float32Array，0..1
    src: '',         // 波形对应的音轨地址，用于判断缓存是否失效
    pending: '',     // 正在解码的地址，避免重复解码
    key: '',         // 退化波形的种子
    color: '',       // 当前强调色，主题变化时重绘
    w: 0, h: 0, dpr: 1,
  };

  /** 波形柱数量：跟容器宽度走，保证每根柱子大约 4px 宽 */
  function waveBars() {
    const w = wave.w || 0;
    return Math.max(24, Math.min(180, Math.round(w / 5.2)));
  }

  /**
   * 退化波形：以种子生成确定性的峰值序列。
   * 形态上模拟真实语音——整体有起伏包络、局部有强弱变化，
   * 而不是一条随机噪点，否则一眼就看出是假的。
   */
  function fakePeaks(seed, n) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const rnd = () => {
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      return ((h >>> 0) % 10000) / 10000;
    };
    const out = new Float32Array(n);
    /* 两层低频包络叠正弦，让整体有大段落的高低起伏（像章节的开合） */
    const f1 = 0.6 + rnd() * 1.4;
    const f2 = 2.2 + rnd() * 2.4;
    const p1 = rnd() * Math.PI * 2;
    const p2 = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const env = 0.52
        + 0.24 * Math.sin(t * Math.PI * f1 + p1)
        + 0.14 * Math.sin(t * Math.PI * f2 + p2);
      /* 局部抖动让柱高不呆板 */
      const jitter = 0.72 + rnd() * 0.5;
      /* 首尾收一点，避免波形顶到边框 */
      const edge = Math.min(1, Math.min(t, 1 - t) * 9 + 0.42);
      out[i] = Math.max(0.06, Math.min(1, env * jitter * edge));
    }
    return out;
  }

  /** 把解码后的声道数据压成 n 个峰值 */
  function reducePeaks(channel, n) {
    const out = new Float32Array(n);
    const step = Math.max(1, Math.floor(channel.length / n));
    let max = 0;
    for (let i = 0; i < n; i++) {
      const start = i * step;
      let peak = 0;
      for (let j = 0; j < step; j += 3) {
        const v = Math.abs(channel[start + j] || 0);
        if (v > peak) peak = v;
      }
      out[i] = peak;
      if (peak > max) max = peak;
    }
    /* 归一化：安静的有声书也有可见的波形，否则全是一条平线 */
    if (max > 0.0001) {
      const g = 1 / max;
      for (let i = 0; i < n; i++) out[i] = Math.min(1, out[i] * g);
    }
    return out;
  }

  /**
   * 尝试真的解码音频算波形。
   * 失败一律静默降级——波形只是观感，不该因此报错或阻塞播放。
   */
  async function decodePeaks(src, n) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const res = await fetch(src);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    /* 一小时的有声书解出来太大，超过 24MB 源文件就不解了 */
    if (buf.byteLength > 24 * 1024 * 1024) return null;
    const ctx = new AC();
    try {
      const audio = await new Promise((resolve, reject) => {
        /* 老式回调与 Promise 两种签名都要兼顾 */
        const p = ctx.decodeAudioData(buf, resolve, reject);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
      });
      const ch = audio.getChannelData(0);
      return reducePeaks(ch, n);
    } finally {
      try { ctx.close(); } catch (_) {}
    }
  }

  /** 按当前主题取波形配色（彩色：低→高渐变，和强调色联动） */
  function waveColors() {
    const st = getComputedStyle(document.documentElement);
    const accent = (st.getPropertyValue('--accent') || '#0071e3').trim() || '#0071e3';
    const dark = document.documentElement.dataset.theme === 'dark';
    return {
      /* 彩色渐变用三段，观感接近「频谱」 */
      c1: accent,
      c2: dark ? '#5ac8fa' : '#34aadc',
      c3: dark ? '#bf5af2' : '#af52de',
      playhead: accent,
      /* 未播放部分也用同一套渐变，只是压暗 —— 全灰的波形看不出「彩色」 */
      dim: dark ? 0.3 : 0.26,
    };
  }

  /** 画波形；ratio 为已播放比例（0..1） */
  function drawWave(ratio) {
    const cv = el.wave;
    if (!cv) return;
    const n = waveBars();
    /* 换宽度后峰值数量不匹配就重算（用同一段音频重采样，不是重解码） */
    if (!wave.peaks || wave.peaks.length !== n) {
      wave.peaks = fakePeaks(wave.key || 'volumen', n);
      wave.fake = true;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = wave.w, h = wave.h;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const C = waveColors();
    const peaks = wave.peaks;
    const gap = 2.1;
    const bw = Math.max(2, (w - gap * (n - 1)) / n);
    const mid = h / 2;
    const maxH = h * 0.86;
    const r = Math.min(bw / 2, 2.2);
    const playedX = w * Math.max(0, Math.min(1, ratio || 0));

    /* 彩色渐变：横向三段，模拟频谱的冷暖过渡 */
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, C.c1);
    grad.addColorStop(0.45, C.c2);
    grad.addColorStop(1, C.c3);

    /*
     * 先画未播放部分：同一套渐变 + 低透明度。
     * 早先用了纯灰，结果「彩色波形」在静止（未播放）时完全看不出来——
     * 而用户打开播放器第一眼看到的恰恰是静止状态。
     * 顺序很重要：先淡后浓，避免已播放的柱子被后画的淡色盖住。
     */
    ctx.save();
    ctx.globalAlpha = C.dim;
    ctx.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap);
      /* 已经播过的跳过，留给下面满色的那一遍 */
      if (x + bw <= playedX + 0.5) continue;
      const bh = Math.max(3, peaks[i] * maxH);
      const y = mid - bh / 2;
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(x, y, bw, bh, r);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, bw, bh);
      }
    }
    ctx.restore();

    /* 再画已播放部分：满色，与未播放部分形成明确分界 */
    ctx.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap);
      if (x + bw > playedX + 0.5) continue;
      const bh = Math.max(3, peaks[i] * maxH);
      const y = mid - bh / 2;
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(x, y, bw, bh, r);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, bw, bh);
      }
    }

    /* 播放头：一根细亮线，比单纯染色更清楚「现在到哪了」 */
    if (ratio > 0 && ratio < 1) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = C.playhead;
      ctx.fillRect(Math.round(playedX), mid - maxH / 2 - 3, 1.6, maxH + 6);
      ctx.restore();
    }
  }

  /** 容器尺寸变化时重算画布 */
  function measureWave() {
    const wrap = el.waveWrap;
    if (!wrap) return false;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return false;
    const changed = w !== wave.w || h !== wave.h;
    wave.w = w; wave.h = h;
    return changed;
  }

  /** 换曲目后重算波形：先用真实解码，失败则留退化波形 */
  function buildWave(src, seed) {
    wave.key = seed || src || 'volumen';
    wave.src = src;
    measureWave();
    const n = waveBars();
    /* 先立刻画一版退化波形，避免解码期间是一片空白 */
    wave.peaks = fakePeaks(wave.key, n);
    wave.fake = true;
    drawWave(0);
    if (!src || wave.pending === src) return;
    wave.pending = src;
    decodePeaks(src, n).then((peaks) => {
      if (wave.pending !== src) return;
      wave.pending = '';
      /* 仍然停在这一轨才采用解码结果 */
      if (el.audio && el.audio.src && el.audio.src !== src) return;
      if (peaks && peaks.length) {
        wave.peaks = peaks;
        wave.fake = false;
        const d = el.audio.duration;
        const c = el.audio.currentTime;
        drawWave(isFinite(d) && d > 0 ? c / d : 0);
      }
    }).catch(() => { wave.pending = ''; });
  }

  /* ---------- 工具 ---------- */
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec % 60);
    const m = Math.floor(sec / 60) % 60;
    const h = Math.floor(sec / 3600);
    const p = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
  }

  function trackUrl(tr) {
    const rel = String((tr && tr.rel) || '').trim().replace(/\\/g, '/');
    if (!rel) return '';
    return 'folio-file:///' + encodeURI(rel);
  }

  /** 从 settings 读取并应用播放偏好 */
  function applyPrefs() {
    const cfg = (S.state.settings && S.state.settings.audio) || {};
    const rate = Number(cfg.rate) || 1;
    const vol = cfg.volume === undefined ? 0.8 : Number(cfg.volume);
    el.audio.playbackRate = rate;
    el.audio.volume = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0.8));

    // 倍速：.seg 按钮组，同步选中态
    if (el.rate) {
      el.rate.querySelectorAll('button[data-rate]').forEach((b) => {
        b.classList.toggle('on', Number(b.dataset.rate) === rate);
      });
    }
    if (el.volume) {
      const pct = Math.round(el.audio.volume * 100);
      el.volume.value = String(pct);
      el.volume.style.setProperty('--p', pct + '%');
      if (el.volumeVal) el.volumeVal.textContent = pct + '%';
    }
  }

  function savePrefs() {
    if (!S.state.settings.audio) S.state.settings.audio = { rate: 1, volume: 0.8 };
    S.state.settings.audio.rate = el.audio.playbackRate;
    S.state.settings.audio.volume = el.audio.volume;
    S.saveSettings();
  }

  /* ---------- 播放控制 ---------- */
  function loadTrack(i, seekTo) {
    if (!state.tracks.length) return;
    const n = state.tracks.length;
    state.index = ((i % n) + n) % n;
    const tr = state.tracks[state.index];
    const src = trackUrl(tr);
    if (!src) return;

    el.audio.src = src;
    el.audio.currentTime = 0;
    if (el.trackName) {
      el.trackName.textContent = tr.title || t('ab.trackN', { n: state.index + 1 });
    }
    syncTrackActive();
    /* v1.12.1（#2）：切轨要换波形。用 rel 当种子，同一轨每次都长一样。 */
    measureWave();
    buildWave(src, (tr && (tr.rel || tr.title)) || String(state.index));
    if (seekTo > 0) {
      const go = () => {
        try { el.audio.currentTime = seekTo; } catch (_) { /* 元数据未就绪 */ }
        el.audio.removeEventListener('loadedmetadata', go);
      };
      el.audio.addEventListener('loadedmetadata', go);
    }
    if (state.book) {
      state.book.lastTrack = state.index;
      S.save();
    }
  }

  function play() {
    const p = el.audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  }

  function toggle() {
    if (el.audio.paused) play(); else el.audio.pause();
  }

  function next(auto) {
    if (state.index >= state.tracks.length - 1) {
      if (auto) { el.audio.pause(); syncPlayIcon(); return; }
      loadTrack(0, 0); play();
      return;
    }
    loadTrack(state.index + 1, 0); play();
  }

  function prev() {
    // 播放超过 3 秒：回到本轨开头；否则上一轨
    if (el.audio.currentTime > 3) { el.audio.currentTime = 0; return; }
    if (state.index === 0) { el.audio.currentTime = 0; return; }
    loadTrack(state.index - 1, 0); play();
  }

  function seekTo(ratio) {
    const d = el.audio.duration;
    if (!isFinite(d) || d <= 0) return;
    el.audio.currentTime = Math.max(0, Math.min(1, ratio)) * d;
  }

  function syncPlayIcon() {
    if (!el.play) return;
    const playing = !el.audio.paused && !el.audio.ended;
    el.root.classList.toggle('playing', playing);
    el.play.setAttribute('data-state', playing ? 'pause' : 'play');
    el.play.innerHTML = playing
      ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1.2"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.2"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.2v13.6a.8.8 0 0 0 1.22.68l10.4-6.8a.8.8 0 0 0 0-1.36L9.22 4.52A.8.8 0 0 0 8 5.2z"/></svg>';
  }

  function updateTime() {
    const d = el.audio.duration;
    const c = el.audio.currentTime;
    if (el.cur) el.cur.textContent = fmt(c);
    if (el.dur) el.dur.textContent = isFinite(d) ? fmt(d) : '--:--';
    const ratio = isFinite(d) && d > 0 ? c / d : 0;
    if (el.seek && !state._seeking) {
      const r = ratio * 1000;
      el.seek.value = String(Math.round(r));
      el.seek.style.setProperty('--p', Math.round(r / 10) + '%');
    }
    /* v1.12.1（#2）：波形跟着进度染色 */
    if (!state._seeking) drawWave(ratio);
    // 进度持久化（约每 4 秒一次）
    if (state.book && Math.floor(c) % 4 === 0) {
      state.book.lastTrack = state.index;
      state.book.lastTime = c;
      const total = state.tracks.length || 1;
      state.book.progress = Math.min(0.999, (state.index + (isFinite(d) && d > 0 ? c / d : 0)) / total);
      state.book.lastReadAt = Date.now();
      S.save();
    }
  }

  /* ---------- 音轨列表 ---------- */
  function syncTrackActive() {
    if (!el.tracks) return;
    el.tracks.querySelectorAll('.ab-tr').forEach((row) => {
      row.classList.toggle('on', Number(row.dataset.i) === state.index);
    });
  }

  /** 收藏心形状态（v1.12.1 #2 新增舞台上的心形按钮） */
  function syncFav() {
    if (!el.fav) return;
    const on = !!(state.book && state.book.favorite);
    el.fav.classList.toggle('on', on);
    el.fav.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  /** 收藏：改库 + 立刻同步心形与列表，不等重渲染 */
  function toggleFav() {
    if (!state.book) return;
    const on = S.toggleFavorite(state.book.id);
    syncFav();
    if (window.LIB && LIB.render) LIB.render();
    UI.toast(t(on ? 'detail.favorite' : 'detail.unfavorite'));
  }

  function renderTracks() {
    if (!el.tracks) return;
    /*
     * v1.12.1（#2）：右侧常驻文件列表。
     * 原来列表是抽屉（点按钮滑出），切轨得先开抽屉再点，听完一集还要再开一次；
     * 现在固定常驻，条目多时自己滚动。正在播放的那条带一个跳动的音量条，
     * 比单纯改个颜色更容易一眼找到。
     */
    el.tracks.innerHTML = `
      <div class="ab-tr-head">
        <span class="h" data-i18n="ab.fileList">文件列表</span>
        <span class="c">${state.tracks.length}</span>
      </div>` + state.tracks.map((tr, i) => `
      <div class="ab-tr${i === state.index ? ' on' : ''}" data-i="${i}" role="button" tabindex="0">
        <span class="num">${i === state.index ? '<span class="bars"><i></i><i></i><i></i></span>' : (i + 1)}</span>
        <span class="nm" title="${U.esc(tr.title || '')}">${U.esc(tr.title || t('ab.trackN', { n: i + 1 }))}</span>
        <span class="du">${tr.duration ? fmt(tr.duration) : ''}</span>
      </div>`).join('');
    syncTrackActive();
    /* 打开时把当前轨滚进可视区，长列表不至于一进来就找不到在哪 */
    const cur = el.tracks.querySelector('.ab-tr.on');
    if (cur && cur.scrollIntoView) {
      try { cur.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }
  }

  /* ---------- 定时关闭 ---------- */
  function setSleep(minutes) {
    state.sleepTimer = Number(minutes) || 0;
    clearTimeout(state._sleepHandle);
    if (!state.sleepTimer) {
      state.sleepAt = 0;
      if (el.status) el.status.textContent = '';
      return;
    }
    state.sleepAt = Date.now() + state.sleepTimer * 60000;
    el.audio.pause();
    play();
    // 立即刷新一次倒计时：否则要在下一个 timeupdate 才有文案，
    // 暂停状态下 timeupdate 不触发，用户点了定时却看不到任何反馈
    tickSleep();
    state._sleepHandle = setTimeout(() => {
      el.audio.pause();
      syncPlayIcon();
      state.sleepTimer = 0;
      state.sleepAt = 0;
      if (el.sleep) {
        el.sleep.querySelectorAll('button[data-min]').forEach((x) => {
          x.classList.toggle('on', x.dataset.min === '0');
        });
      }
      if (el.status) el.status.textContent = t('ab.sleepDone');
    }, state.sleepTimer * 60000);
  }

  function tickSleep() {
    if (!state.sleepAt || !el.status) return;
    const left = Math.max(0, state.sleepAt - Date.now());
    const m = Math.floor(left / 60000);
    const s = Math.floor((left % 60000) / 1000);
    el.status.textContent = t('ab.sleepLeft', { time: `${m}:${String(s).padStart(2, '0')}` });
  }

  /* ---------- 打开 / 关闭 ---------- */
  function open(bookId) {
    const book = S.findBook(bookId);
    if (!book) return;
    const tracks = Array.isArray(book.tracks) ? book.tracks.filter((x) => x && x.rel) : [];
    if (!tracks.length) {
      UI.toast(t('ab.noTracks'));
      return;
    }
    state.open = true;
    abSessionStart = Date.now();
    abPlayed = false;
    state.bookId = bookId;
    state.book = book;
    state.tracks = tracks;
    state.index = Math.max(0, Math.min(tracks.length - 1, Number(book.lastTrack) || 0));

    el.root.classList.add('on');
    el.root.setAttribute('aria-hidden', 'false');
    el.title.textContent = book.title || t('type.audiobook');
    el.meta.textContent = [book.author, t('ab.trackCount', { n: tracks.length })].filter(Boolean).join(' · ');

    // 封面
    if (el.art) {
      const cover = book.cover ? 'folio-file:///' + encodeURI(String(book.cover).replace(/\\/g, '/')) : '';
      el.art.innerHTML = cover
        ? `<img src="${U.esc(cover)}" alt="">`
        : U.genCoverHTML(book, 'ab');
    }

    renderTracks();
    applyPrefs();
    el.audio.src = '';
    loadTrack(state.index, Number(book.lastTime) || 0);
    syncPlayIcon();
    syncFav();
    tickSleep();
    /* 等布局稳定再量尺寸——刚 display:flex 时 clientWidth 还是 0 */
    requestAnimationFrame(() => {
      measureWave();
      const tr = state.tracks[state.index];
      buildWave(el.audio.getAttribute('src') || '', (tr && (tr.rel || tr.title)) || bookId);
    });
  }

  /* v1.8.0：收听时长统计 —— 仅当本次会话真正播放过才计入 */
  let abSessionStart = 0;
  let abPlayed = false;

  function abFlush() {
    if (abSessionStart && abPlayed) {
      S.addReadingTime('listen', Date.now() - abSessionStart);
    }
    abSessionStart = 0;
    abPlayed = false;
  }

  function close() {
    if (!state.open) return;
    abFlush();
    if (window.REST) REST.setActive('listen', false);
    el.audio.pause();
    el.audio.removeAttribute('src');
    el.audio.load();
    state.open = false;
    state.book = null;
    state.tracks = [];
    clearTimeout(state._sleepHandle);
    el.root.classList.remove('on');
    el.root.setAttribute('aria-hidden', 'true');
    S.saveNow();
    if (window.LIB && LIB.refresh) LIB.refresh();
  }

  /* ---------- 初始化 ---------- */
  function init() {
    cache();
    if (!el.root) return;

    el.close && el.close.addEventListener('click', close);

    el.play && el.play.addEventListener('click', () => { toggle(); });
    el.prev && el.prev.addEventListener('click', prev);
    el.next && el.next.addEventListener('click', () => next(false));

    el.listBtn && el.listBtn.addEventListener('click', () => {
      /*
       * v1.12.1（#2）：列表改成常驻后，这个按钮的作用变成「收起 / 展开列表」，
       * 窄窗口下才有意义；宽窗口下 CSS 已经把列表钉住，按钮只切换 body 的类。
       */
      state.listOpen = !state.listOpen;
      el.root.classList.toggle('list-on', state.listOpen);
    });

    el.tracks && el.tracks.addEventListener('click', (e) => {
      const row = e.target.closest('.ab-tr');
      if (!row) return;
      loadTrack(Number(row.dataset.i), 0);
      play();
    });
    /* 键盘可达：右侧列表能用上下键切轨 */
    el.tracks && el.tracks.addEventListener('keydown', (e) => {
      const row = e.target.closest('.ab-tr');
      if (!row) return;
      const i = Number(row.dataset.i);
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        loadTrack(i, 0); play();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const to = Math.max(0, Math.min(state.tracks.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        const next = el.tracks.querySelector(`.ab-tr[data-i="${to}"]`);
        if (next) next.focus();
      }
    });

    /* v1.12.1（#2）：点波形直接 seek —— 波形本身就是一根大进度条 */
    const waveSeek = (e) => {
      const cv = el.wave;
      if (!cv) return;
      const r = cv.getBoundingClientRect();
      if (!r.width) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      seekTo(ratio);
      drawWave(ratio);
      if (el.cur) {
        const d = el.audio.duration;
        if (isFinite(d) && d > 0) el.cur.textContent = fmt(ratio * d);
      }
    };
    el.wave && el.wave.addEventListener('click', waveSeek);

    /* 收藏 */
    el.fav && el.fav.addEventListener('click', toggleFav);

    el.seek && el.seek.addEventListener('input', () => {
      state._seeking = true;
      const d = el.audio.duration;
      if (isFinite(d) && d > 0) {
        const r = Number(el.seek.value) / 1000;
        el.seek.style.setProperty('--p', Number(el.seek.value) / 10 + '%');
        if (el.cur) el.cur.textContent = fmt(r * d);
      }
    });
    el.seek && el.seek.addEventListener('change', () => {
      state._seeking = false;
      seekTo(Number(el.seek.value) / 1000);
    });

    el.rate && el.rate.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-rate]');
      if (!b) return;
      e.stopPropagation();
      const r = Number(b.dataset.rate) || 1;
      el.audio.playbackRate = r;
      el.rate.querySelectorAll('button[data-rate]').forEach((x) => x.classList.toggle('on', x === b));
      savePrefs();
    });

    el.volume && el.volume.addEventListener('input', () => {
      const v = Number(el.volume.value) / 100;
      el.audio.volume = Math.max(0, Math.min(1, v));
      if (el.volumeVal) el.volumeVal.textContent = Math.round(v * 100) + '%';
      el.volume.style.setProperty('--p', Number(el.volume.value) + '%');
    });
    el.volume && el.volume.addEventListener('change', savePrefs);

    el.sleep && el.sleep.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-min]');
      if (!b) return;
      e.stopPropagation();
      el.sleep.querySelectorAll('button[data-min]').forEach((x) => x.classList.toggle('on', x === b));
      setSleep(b.dataset.min);
    });

    /* 音频事件 */
    el.audio.addEventListener('timeupdate', updateTime);
    el.audio.addEventListener('durationchange', updateTime);
    el.audio.addEventListener('play', () => {
      syncPlayIcon();
      // 只有真的播放过才计收听时长，仅打开界面不算
      abPlayed = true;
      if (!abSessionStart) abSessionStart = Date.now();
      if (window.REST) REST.setActive('listen', true);
      /* 播放时把当前进度重画一次：暂停时段改过尺寸可能留下旧画面 */
      const d = el.audio.duration;
      drawWave(isFinite(d) && d > 0 ? el.audio.currentTime / d : 0);
    });
    el.audio.addEventListener('pause', syncPlayIcon);
    el.audio.addEventListener('ended', () => next(true));
    el.audio.addEventListener('loadedmetadata', () => {
      updateTime();
      // 若偏好倍速，切轨后需重设（部分内核会重置）
      el.audio.playbackRate = Number(S.state.settings.audio && S.state.settings.audio.rate) || 1;
      /*
       * v1.12.1（#2）：元数据到位后立刻按真实时长重画波形。
       * 解码是异步的，若解码比 loadedmetadata 慢，此时 peaks 还是退化版本；
       * buildWave 的回调会再覆盖一次，这里只是让「已播放比例」马上正确。
       */
      const d = el.audio.duration;
      drawWave(isFinite(d) && d > 0 ? el.audio.currentTime / d : 0);
    });
    el.audio.addEventListener('error', () => {
      if (el.status) el.status.textContent = t('ab.error');
    });

    /* 定时关闭倒计时 */
    setInterval(() => { if (state.open) tickSleep(); }, 1000);

    /*
     * v1.12.1（#2）：窗口尺寸变化要重画波形。
     * 柱数跟着容器宽度走，宽度变了不重算会出现「柱子被拉伸」或右侧留白。
     */
    const onResize = U.debounce(() => {
      if (!state.open) return;
      if (measureWave()) {
        const n = waveBars();
        /* 数量变了就用同一段的峰值重采样，不重新解码 */
        if (wave.peaks && wave.peaks.length !== n) {
          const old = wave.peaks;
          const out = new Float32Array(n);
          for (let i = 0; i < n; i++) out[i] = old[Math.floor(i * old.length / n)] || 0;
          wave.peaks = out;
        }
      }
      const d = el.audio.duration;
      const c = el.audio.currentTime;
      drawWave(isFinite(d) && d > 0 ? c / d : 0);
    }, 120);
    window.addEventListener('resize', onResize);

    /* 主题 / 强调色变了要换波形配色，否则深色下还留着浅色的柱子 */
    const onTheme = () => {
      if (!state.open) return;
      const d = el.audio.duration;
      const c = el.audio.currentTime;
      drawWave(isFinite(d) && d > 0 ? c / d : 0);
    };
    window.addEventListener('folio-theme', onTheme);
    if (window.MutationObserver) {
      new MutationObserver(onTheme).observe(document.documentElement, {
        attributes: true, attributeFilter: ['data-theme', 'data-accent'],
      });
    }

    /* 键盘 */
    document.addEventListener('keydown', (e) => {
      if (!state.open) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); el.audio.currentTime += 15; }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); el.audio.currentTime -= 15; }
      else if (e.code === 'Escape') { close(); }
    });

    applyPrefs();
  }

  window.AB = {
    init, open, close, toggle, next, prev,
    isOpen: () => state.open,
    currentId: () => state.bookId,
    /* v1.12.1（#2）：供冒烟测试与调试面板检查波形状态 */
    _wave: wave,
    _drawWave: drawWave,
  };
})();
