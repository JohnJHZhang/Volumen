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
   *
   * v1.13.0（#1）：光有「跟进度染色」还不够——用户要的是波形跟着声音跳。
   * 这里补一条 AnalyserNode 实时链路：
   *   <audio> → MediaElementSource → Analyser → destination
   * 播放时用 rAF 每帧读频谱，把「当前 1/N 段」的柱子按真实响度重新标定，
   * 于是柱子会随人声忽高忽低，暂停就落回静态峰值。
   * 实测 folio-file:// 在 file:// 页面里不会污染 Analyser（能读到非零频点），
   * 所以不需要给 audio 加 crossOrigin，也就不会因为 CORS 失败而变哑。
   */
  const wave = {
    peaks: null,     // Float32Array，0..1 —— 整段的静态峰值轮廓
    live: null,      // Float32Array，0..1 —— 播放时随声音跳动的实时幅度
    src: '',         // 波形对应的音轨地址，用于判断缓存是否失效
    pending: '',     // 正在解码的地址，避免重复解码
    key: '',         // 退化波形的种子
    style: 'bars',   // v1.13.0（#2）：bars | blocks | area | line | dots
    w: 0, h: 0, dpr: 1,
    raf: 0,          // 实时绘制的 rAF 句柄
    live2: false,    // 当前是否处于实时模式（有 Analyser 且在播）
    env: 0,          // 平滑后的整体响度，用于呼吸感
    agc: 0,          // v1.16.0（#2）自动增益参考峰值，把语音频谱拉到可用高度
  };

  /* ---------- 实时频谱 ---------- */
  /*
   * 只建一条链路，且 createMediaElementSource 对一个 <audio> 只能调一次
   * （第二次会抛 InvalidStateError），所以句柄挂在这里复用。
   */
  const liveCtx = { ac: null, src: null, an: null, buf: null, td: null, failed: false };

  function liveSetup() {
    if (liveCtx.an || liveCtx.failed) return liveCtx.an;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !el.audio) { liveCtx.failed = true; return null; }
    try {
      const ac = new AC();
      const src = ac.createMediaElementSource(el.audio);
      const an = ac.createAnalyser();
      an.fftSize = 1024;
      /*
       * v1.16.0（#2）：0.72 → 0.52。
       * 0.72 是浏览器默认值，时间常数偏大，频谱数据滞后 3~4 帧。
       * 对音乐可视化无所谓，但用户这次要的是「像音频软件那样跳动」——
       * 0.72 出来的观感是「黏」，人声已经出声了柱子还慢半拍。
       * 0.52 保留一点去抖，同时让起音跟得上。
       */
      an.smoothingTimeConstant = 0.52;
      src.connect(an);
      /* 必须接回 destination，否则 MediaElementSource 会把声音「截走」——变成静音 */
      an.connect(ac.destination);
      liveCtx.ac = ac; liveCtx.src = src; liveCtx.an = an;
      liveCtx.buf = new Uint8Array(an.frequencyBinCount);
      liveCtx.td = new Uint8Array(an.fftSize);
      return an;
    } catch (_) {
      /* 建不起来就永远走静态波形，不反复重试 */
      liveCtx.failed = true;
      return null;
    }
  }

  /**
   * 读一帧，把频谱压成 n 个 0..1 的幅度。
   * 用对数分箱：人声能量集中在低频，线性分箱会让右边一片死寂。
   */
  function liveFrame(n) {
    const an = liveCtx.an;
    if (!an) return null;
    const buf = liveCtx.buf;
    an.getByteFrequencyData(buf);
    const out = new Float32Array(n);
    const bins = buf.length;                 // 512
    /* 只取到 ~6kHz：有声书的信息量基本都在这里，再往上是嘶声 */
    const top = Math.max(8, Math.floor(bins * 0.42));
    for (let i = 0; i < n; i++) {
      /* 对数分布：低频段宽、高频段窄，视觉上更接近「音乐软件的频谱」 */
      const a = Math.pow(i / n, 1.7);
      const b = Math.pow((i + 1) / n, 1.7);
      let s = 0, c = 0;
      const from = Math.floor(a * top), to = Math.max(from + 1, Math.floor(b * top));
      for (let j = from; j < to && j < bins; j++) { s += buf[j]; c++; }
      out[i] = c ? (s / c) / 255 : 0;
    }
    return out;
  }

  /** 播了就起 rAF，停了就落回静态图 */
  function liveStart() {
    if (wave.raf) return;
    if (!liveSetup()) return;
    if (liveCtx.ac && liveCtx.ac.state === 'suspended') {
      /* 用户手势之外建出来的 ctx 是 suspended，播的时候必须 resume */
      liveCtx.ac.resume().catch(() => {});
    }
    wave.live2 = true;
    const tick = () => {
      if (!state.open) { liveStop(); return; }
      const n = waveBars();
      if (!wave.live || wave.live.length !== n) wave.live = new Float32Array(n);
      const f = liveFrame(n);
      if (f) {
        /*
         * v1.16.0（#2）：逐 bin 平滑改成「快起慢落」，系数也调紧了。
         * 原来统一 0.55 —— 上升和下降一样慢，柱子像是被水托着飘上去，
         * 没有音频软件那种「敲一下就弹起来」的手感。
         * 现在上升 0.88（1~2 帧内到位）、下降 0.26（约 4~5 帧回落），
         * 这就是电平表里标准的 attack / release 分离。
         */
        for (let i = 0; i < n; i++) {
          const k = f[i] > wave.live[i] ? 0.88 : 0.26;
          wave.live[i] += (f[i] - wave.live[i]) * k;
        }
        /*
         * 自动增益参考值。
         * 有声书人声的 FFT 归一化幅度普遍只有 0.08~0.35，直接画出来是
         * 一条矮毛毛虫，"跳动"根本看不出来。这里跟一个「慢升慢降」的
         * 参考峰值，画的时候按它把柱子拉到可用高度（见 barValue 的 gain）。
         * 只升不降、只降不升都不行：升得太快会一直顶格，降得太快会
         * 在换气间把增益冲高、下一句又忽然压回去。0.18 / 0.006 是
         * 实测下来朗读语音比较稳的一对。
         */
        let mx = 0;
        for (let i = 0; i < n; i++) if (wave.live[i] > mx) mx = wave.live[i];
        const gk = mx > (wave.agc || 0) ? 0.18 : 0.006;
        wave.agc = (wave.agc || 0) + (mx - (wave.agc || 0)) * gk;
        /*
         * v1.15.0（#7）：整体响度改用「快起慢落」。
         * 等系数平滑（原来统一 0.2）在 60fps 下约 130ms 才跟上，
         * 且起落一样快，视觉上像被压平的呼吸条，跳不起来。
         * 现在上升系数 0.5（约 30ms 到 90%），下降 0.12（约 250ms 回落），
         * 就是电平表常见的 attack/release 手感 —— 声音一响整条立刻胀开，
         * 停下来再缓缓收回，人眼才读得出"这一下有多响"。
         */
        let sum = 0;
        for (let i = 0; i < n; i++) sum += wave.live[i];
        const avg = sum / n;
        const k = avg > wave.env ? 0.5 : 0.12;
        wave.env += (avg - wave.env) * k;
      }
      drawWave(currentRatio());
      wave.raf = requestAnimationFrame(tick);
    };
    wave.raf = requestAnimationFrame(tick);
  }

  function liveStop() {
    if (wave.raf) { cancelAnimationFrame(wave.raf); wave.raf = 0; }
    wave.live2 = false;
    wave.live = null;
    wave.env = 0;
    wave.agc = 0;
    drawWave(currentRatio());
  }

  function currentRatio() {
    const d = el.audio ? el.audio.duration : NaN;
    const c = el.audio ? el.audio.currentTime : 0;
    return isFinite(d) && d > 0 ? c / d : 0;
  }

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
      dim: dark ? 0.3 : 0.26,
      dark,
    };
  }

  /**
   * 取第 i 根柱子该画多高（0..1）。
   *
   * v1.13.0（#1）的初版只让播放头前后一小段随声音动，其余保持静态轮廓。
   * v1.15.0（#7）改成用户要的样子 —— **整体跳动**：
   *
   *   高度 = 骨架形状(peaks[i]) × 整体响度增益 + 频谱纹理 + 播放头强调
   *
   * 三层含义：
   *   1. 整体增益 —— 由 `wave.env`（当前帧的能量均值，已做时间平滑）驱动，
   *      安静处整条压到 0.6 倍左右、人声起来时放大到 1.3 倍，这样一眼就能
   *      看出"现在声音大不大"，而不是只有播放头那一小撮在动；
   *   2. 频谱纹理 —— 把实时频谱按时间轴位置铺到整条柱子上，读的是
   *      "此刻这段声音长什么样"，幅度收得比较小，避免盖掉整体起伏；
   *   3. 播放头强调 —— 保留初版的局部抬升，让"正在播的这一点"仍然最亮最高。
   *
   * 为什么不当成"每根柱子独立跟随"：那样整条会变成随机噪点，既失去
   * 音频形状（这是波浪图存在的意义），也让人看不出进度。整条同步起伏 +
   * 局部细节，才是"声音大时一起跳一下"的观感。
   */
  /**
   * 单根柱子的高度（0..1）。
   *
   * v1.16.0（#2）重写。
   *
   * 用户反馈「依旧是根据播放进度展示」是对的，而且原因比表面更深：
   * 这里过去的基准是 `peaks`，而 `peaks` 在没有真实解码波形时来自
   * `fakePeaks()` —— 一串**与声音完全无关**的伪随机数。于是：
   *   · 播放时高度变化 = 伪随机骨架 × 整体增益，节奏感是假的；
   *   · 真正随播放位置变的只有颜色切分（playedX），
   *     视觉上就像「一张静态图在随进度扫」。
   *
   * 现在的做法：
   *   · 有实时频谱 ⇒ **以频谱为主体**，每根柱子映射到自己那段频率，
   *     静态骨架只做很轻的塑形（让它还有整段的起伏轮廓，不至于乱抖）；
   *   · 没有实时频谱（暂停 / 无音频上下文）⇒ 才退回静态骨架。
   *
   * 另外加了「低频重、高频轻」的自然衰减与轻微的次谐波，
   * 这是音频软件里跳动的观感来源：人声一出来整条先鼓一下，高频再细碎地跳。
   */
  function barValue(i, n, peaks, playedIdx, liveOn) {
    const base = peaks[i] || 0;
    if (!liveOn || !wave.live || !wave.live.length) return base;

    const L = wave.live.length;
    /*
     * 1:1 映射到频谱 bin。
     * liveFrame() 输出时已经按 `(i/n)^1.7` 做过对数分箱，每根柱子对应的
     * 就是自己那一段频率。这里再套一次幂函数会变成「二次对数压缩」，
     * 前半段挤在一起、后半段被压成一条直线 —— 那不是频谱，是装饰。
     */
    const t = i / Math.max(1, n - 1);
    const fi = Math.min(L - 1, Math.max(0, Math.round(t * (L - 1))));
    const lv = wave.live[fi] || 0;

    /*
     * 自动增益。
     * 人声的 FFT 归一化幅度只有 0.08~0.35，若直接当高度用，整条波纹就是
     * 一条矮毛毛虫 —— 用户说的「看不出在跳」有一半是这个原因。
     * 这里按最近峰值（wave.agc，快升慢降）做归一化，把「当前最大那根」
     * 稳定映射到接近满格，于是气声、重音、停顿之间的相对高低才拉得开。
     */
    const agc = Math.max(0.04, wave.agc || 0);
    let norm = lv / agc;

    /*
     * 高频补偿：语音能量随频率衰减极快，不抬右半段的话右边永远是死的。
     * 线性抬到 1.55 倍，刚好让 3~6kHz 的齿音也跳得起来。
     */
    norm *= 1 + 0.55 * t;

    /* 0.78 次幂软化：把归一化后顶到 1 的那几根压平，避免削顶成方块 */
    const spec = Math.min(1, Math.pow(Math.max(0, norm), 0.78));
    const env = Math.min(1, Math.max(0, (wave.env || 0) * 2.4));

    /*
     * 高度构成（频谱绝对主导）：
     *   0.06      底噪，安静时仍有一条细线，不是空白
     *   spec*0.86 主体 —— 完全由这一段的实时频谱决定
     *   env*0.10  整条随总响度一起呼吸
     * peaks 只剩 ±6% 的塑形权重，因为它本身是伪随机骨架，
     * 权重再高就又回到「假跳动」了。
     */
    let v = (0.06 + spec * 0.86) * (0.94 + 0.06 * Math.min(1, base * 1.4)) + env * 0.10;

    /*
     * v1.16.0（#2）：播放头**不再参与高度**。
     *
     * 上一版这里给播放头附近 ±n*6% 的柱子加 0.34 倍抬升，本意是保留
     * 「此刻正在读这里」的指向性。但用户两次反馈「波纹跟播放进度走」，
     * 而这条抬升是唯一还能让高度随 currentTime 变化的东西 —— 只要它
     * 存在，拖动进度条时柱子群就会整片移动，观感依然是「静态图形在扫描」。
     *
     * 进度的表达已经有两处，且都不占用高度维度：
     *   · 已播段/未播段分色（playedX 切分渐变）
     *   · 播放头那根竖亮线（drawWave 末尾单独绘制）
     * 所以这里直接归零，让高度 100% 由声音决定。
     *
     * playedIdx 仍保留在签名里：调用点多（5 种波形样式），改签名收益
     * 不大，且冒烟测试按现有签名调用。
     */
    void playedIdx;

    if (!isFinite(v)) return base;
    return Math.min(1, Math.max(0.02, v));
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
    const r = Math.max(0, Math.min(1, ratio || 0));
    const playedX = w * r;
    const playedIdx = Math.round(playedX / (w / n));
    const liveOn = wave.live2 && !!wave.live;

    const g = {
      ctx, w, h, n, C, playedX, playedIdx, liveOn,
      mid: h / 2,
      maxH: h * 0.86,
      peaks: wave.peaks,
      grad: (() => {
        const v = ctx.createLinearGradient(0, 0, w, 0);
        v.addColorStop(0, C.c1);
        v.addColorStop(0.45, C.c2);
        v.addColorStop(1, C.c3);
        return v;
      })(),
    };

    const style = wave.style || 'bars';
    if (STYLES[style]) STYLES[style](g);
    else STYLES.bars(g);

    /* 播放头：一根细亮线，比单纯染色更清楚「现在到哪了」 */
    if (r > 0 && r < 1) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = C.playhead;
      ctx.fillRect(Math.round(playedX), g.mid - g.maxH / 2 - 3, 1.6, g.maxH + 6);
      ctx.restore();
    }
  }

  /* ---------- 五种波形样式 ---------- */
  /*
   * v1.13.0（#2）：右下角「更多」可切换。
   * 五种都共用同一份幅度数据，只是画法不同；
   * 每个样式自己处理「已播放 / 未播放」两段的明暗，保持分界清楚。
   */

  /**
   * 把一段峰值重采样到 m 个点（最近邻）。
   * 有些样式（块状、点阵）要的柱数比默认少，直接用会让形状错位，
   * 所以先重采样再画，保证「样式换了但形状还是这一段音频」。
   */
  function resample(src, m) {
    if (!src || !src.length) return new Float32Array(m);
    if (src.length === m) return src;
    const out = new Float32Array(m);
    for (let i = 0; i < m; i++) out[i] = src[Math.floor((i * src.length) / m)] || 0;
    return out;
  }
  const STYLES = {
    /* 柱状：默认样式，圆头竖条 */
    bars(g) {
      const { ctx, w, n, C, peaks, grad, mid, maxH, playedX, playedIdx, liveOn } = g;
      const gap = 2.1;
      const bw = Math.max(2, (w - gap * (n - 1)) / n);
      const rr = Math.min(bw / 2, 2.2);
      /* 画一个区间；range 决定哪几根柱子，alpha 决定明暗 */
      const slab = (from, to, alpha) => {
        if (to <= from) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        for (let i = from; i < to; i++) {
          const x = i * (bw + gap);
          const bh = Math.max(3, barValue(i, n, peaks, playedIdx, liveOn) * maxH);
          const y = mid - bh / 2;
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, bw, bh, rr); ctx.fill(); }
          else ctx.fillRect(x, y, bw, bh);
        }
        ctx.restore();
      };
      /* 已播区截止在哪根柱子：按柱子的右边界判断，和播放头对齐 */
      let cut = n;
      for (let i = 0; i < n; i++) {
        if (i * (bw + gap) + bw > playedX + 0.5) { cut = i; break; }
      }
      /* 先淡后浓：淡色一次画满，满色再覆盖已播区 */
      slab(0, n, C.dim);
      slab(0, cut, 1);
    },

    /* 块状：更少更粗的方块，中间留一条缝，像硬件电平表 */
    blocks(g) {
      const { ctx, w, n, C, peaks, grad, mid, maxH, playedX, playedIdx, liveOn } = g;
      /*
       * 关键：柱数不能沿用 g.n。
       * g.n 是按容器宽度算「每根 ~3.5px」得来的，块状要的是「一眼看出比柱状粗」，
       * 所以单独降到 ~55%，间距反而可以放到 5px 而不显得碎。
       */
      const nb = Math.max(10, Math.round(n * 0.55));
      const lp = resample(peaks, nb);
      const li = Math.round((playedIdx / Math.max(1, n)) * nb);
      const gap = 5;
      const bw = Math.max(4, (w - gap * (nb - 1)) / nb);
      const rr = Math.min(2.5, bw / 3);
      const slab = (from, to, alpha) => {
        if (to <= from) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        for (let i = from; i < to; i++) {
          const x = i * (bw + gap);
          const v = barValue(i, nb, lp, li, liveOn);
          const bh = Math.max(5, v * maxH * 0.92);
          const y = mid - bh / 2;
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, bw, bh, rr); ctx.fill(); }
          else ctx.fillRect(x, y, bw, bh);
          /* 中间横向切一道缝，做出「上下两半」的电平表观感 */
          ctx.clearRect(x, mid - 1, bw, 2);
        }
        ctx.restore();
      };
      let cut = nb;
      for (let i = 0; i < nb; i++) {
        if (i * (bw + gap) + bw > playedX + 0.5) { cut = i; break; }
      }
      slab(0, nb, C.dim);
      slab(0, cut, 1);
    },

    /* 面积：一条上下对称的包络 + 内侧填充，安静得像呼吸 */
    area(g) {
      const { ctx, w, n, C, peaks, grad, mid, maxH, playedX, playedIdx, liveOn } = g;
      const pts = new Array(n);
      for (let i = 0; i < n; i++) {
        pts[i] = Math.max(0.02, barValue(i, n, peaks, playedIdx, liveOn)) * maxH * 0.5;
      }
      const xAt = (i) => (i / (n - 1 || 1)) * w;
      /*
       * 上下各描一条边，中间填满 —— 比单边包络更像「声波」。
       * 用 lineTo 而非 quadraticCurveTo：柱子本身就是采样点，
       * 再加曲线插值会在跳动时把峰值抹圆，反而看不出响度变化。
       */
      const band = (from, to, alpha) => {
        if (to - from < 2) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(xAt(from), mid - pts[from]);
        for (let i = from + 1; i < to; i++) ctx.lineTo(xAt(i), mid - pts[i]);
        for (let i = to - 1; i >= from; i--) ctx.lineTo(xAt(i), mid + pts[i]);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      let cut = n;
      for (let i = 0; i < n; i++) { if (xAt(i) > playedX) { cut = i; break; } }
      band(0, n, C.dim);
      band(0, Math.max(cut, 2), 1);
    },

    /* 声纹：上下对称的细线，最有「录音」的气质 */
    line(g) {
      const { ctx, w, n, C, peaks, mid, maxH, playedX, playedIdx, liveOn } = g;
      const grad2 = ctx.createLinearGradient(0, mid - maxH / 2, 0, mid + maxH / 2);
      grad2.addColorStop(0, C.c3);
      grad2.addColorStop(0.5, C.c1);
      grad2.addColorStop(1, C.c2);
      const seg = (from, to, alpha) => {
        if (to <= from) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = grad2;
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = from; i < to; i++) {
          const x = (i / n) * w;
          const v = barValue(i, n, peaks, playedIdx, liveOn);
          const dy = Math.max(1.5, v * maxH * 0.5);
          ctx.moveTo(x, mid - dy);
          ctx.lineTo(x, mid + dy);
        }
        ctx.stroke();
        ctx.restore();
      };
      const cut = Math.max(1, Math.round((playedX / w) * n));
      seg(cut, n, C.dim);
      seg(0, cut, 1);
    },

    /* 点阵：一圈圆点随响度呼吸，最轻量 */
    dots(g) {
      const { ctx, w, n, C, peaks, mid, maxH, playedX, playedIdx, liveOn } = g;
      /*
       * 点数跟柱数走即可（一个点对一根柱子），
       * 但间距要压到 4px 左右——早先用 6px 起点，结果 700px 宽只有 30 来列，
       * 看着像没画完。上下两颗点之间的连线就是「幅度」，所以要留够纵向空间。
       */
      const cnt = Math.max(24, Math.min(160, Math.round(w / 4.2)));
      const lp = resample(peaks, cnt);
      const li = Math.round((playedIdx / Math.max(1, n)) * cnt);
      const step = w / cnt;
      const rr = Math.max(1.1, Math.min(2.4, step * 0.22));
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, C.c1);
      grad.addColorStop(0.5, C.c2);
      grad.addColorStop(1, C.c3);
      const cut = Math.max(1, Math.round((playedX / w) * cnt));
      for (let i = 0; i < cnt; i++) {
        const x = (i + 0.5) * step;
        const v = barValue(i, cnt, lp, li, liveOn);
        const dy = Math.max(2, v * maxH * 0.46);
        ctx.save();
        ctx.globalAlpha = i < cut ? 1 : C.dim;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, mid - dy, rr, 0, Math.PI * 2);
        ctx.arc(x, mid + dy, rr, 0, Math.PI * 2);
        ctx.fill();
        /* 中间一条极淡的基线，让点阵有「中轴」可依，不然上下两排点像散落的 */
        ctx.globalAlpha = (i < cut ? 1 : C.dim) * 0.22;
        ctx.fillRect(x - step * 0.5, mid - 0.5, step, 1);
        ctx.restore();
      }
    },
  };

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
        drawWave(isFinite(d) && d > 0 ? c / d : 0);
      }
    }).catch(() => { wave.pending = ''; });
  }

  /* ---------- 波形样式（v1.13.0 #2） ---------- */
  /*
   * 「更多」菜单里的五项。顺序按视觉重量排，柱状放第一（默认）。
   * key 同时用作 settings 里的持久化值，不要随便改。
   */
  const WAVE_STYLES = [
    { key: 'bars', name: 'ab.waveBars', icon: 'waveBars' },
    { key: 'blocks', name: 'ab.waveBlocks', icon: 'waveBlocks' },
    { key: 'area', name: 'ab.waveArea', icon: 'waveArea' },
    { key: 'line', name: 'ab.waveLine', icon: 'waveLine' },
    { key: 'dots', name: 'ab.waveDots', icon: 'waveDots' },
  ];

  /** 从设置里恢复波形样式，非法值一律回落到柱状 */
  function applyWaveStyle() {
    const cfg = (S.state.settings && S.state.settings.audio) || {};
    const ok = WAVE_STYLES.some((s) => s.key === cfg.waveStyle);
    wave.style = ok ? cfg.waveStyle : 'bars';
    if (el.wave) el.wave.dataset.style = wave.style;
  }

  /** 切换样式：立刻重画 + 写回设置，不改播放状态 */
  function setWaveStyle(key) {
    if (!WAVE_STYLES.some((s) => s.key === key)) return;
    if (wave.style === key) return;
    wave.style = key;
    if (el.wave) el.wave.dataset.style = key;
    drawWave(currentRatio());
    if (!S.state.settings.audio) S.state.settings.audio = { rate: 1, volume: 0.8 };
    S.state.settings.audio.waveStyle = key;
    S.saveSettings();
    const item = WAVE_STYLES.find((s) => s.key === key);
    if (item && window.UI) UI.toast(t(item.name));
  }

  /** 「更多」按钮：弹出样式列表，当前项打勾 */
  function openWaveMenu(ev) {
    if (!window.UI || !UI.menu) return;
    const items = WAVE_STYLES.map((s) => ({
      label: t(s.name),
      icon: s.icon,
      on: wave.style === s.key,
      onClick: () => setWaveStyle(s.key),
    }));
    UI.menu(ev, items);
  }

  /* ---------- 工具 ---------- */
  /**
   * 时间格式化。
   *
   * v1.17.0（#1）：用户要求进度条两端是「00:00:00 到音频结尾时间」的固定形态。
   *
   * 原来只有超过 1 小时才带小时位（`1:23:45`），否则是 `12:34`。这会让
   * 同一个位置的时间文本在两段音频之间来回变宽变窄，进度条上方的排版
   * 跟着抖；而且小时位只补了 1 位，超过 10 小时又变宽。
   *
   * 现在统一成 `HH:MM:SS`，两端始终等宽，短音频也不会退化成 `12:34`。
   */
  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const tot = Math.floor(sec);
    const s = tot % 60;
    const m = Math.floor(tot / 60) % 60;
    const h = Math.floor(tot / 3600);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(s)}`;
  }

  /** 时长未知时用它占位，宽度与 fmt(0) 完全一致，避免排版跳动 */
  const TIME_PLACEHOLDER = '00:00:00';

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
    /*
     * v1.17.0（#1）：时长没就绪时原来显示 `--:--`。
     * 这既和 `00:00:00` 不等宽（排版会跳），也不符合「从头 0 到尾时长」
     * 的形态。没就绪就当 0 显示，元数据一到 durationchange 会立刻刷新。
     */
    if (el.dur) el.dur.textContent = isFinite(d) && d > 0 ? fmt(d) : TIME_PLACEHOLDER;
    const ratio = isFinite(d) && d > 0 ? c / d : 0;
    if (el.seek && !state._seeking) {
      const r = ratio * 1000;
      el.seek.value = String(Math.round(r));
      el.seek.style.setProperty('--p', Math.round(r / 10) + '%');
    }
    /*
     * v1.12.1（#2）：波形跟着进度染色
     * v1.13.0（#1）：实时模式下改由 rAF 每帧重画（它同时要读频谱），
     * 这里就不要重复画了 —— 两处都画会让进度头一帧跳两下。
     */
    if (!state._seeking && !wave.raf) drawWave(ratio);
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
    /* v1.13.0（#1）：关掉播放器要停掉 rAF，否则定时器会在后台一直空转 */
    liveStop();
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

    /* v1.13.0（#2）：「更多」→ 切换波形样式 */
    const moreBtn = q('abMoreBtn');
    moreBtn && moreBtn.addEventListener('click', openWaveMenu);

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
      drawWave(currentRatio());
      /* v1.13.0（#1）：开播即接上实时频谱，柱子开始随声音跳 */
      liveStart();
    });
    el.audio.addEventListener('pause', () => {
      syncPlayIcon();
      /* v1.13.0（#1）：暂停就落回静态峰值，避免柱子冻在最后一帧的跳动姿态 */
      liveStop();
    });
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
    /* v1.13.0（#2）：恢复上次选的波形样式 */
    applyWaveStyle();
  }

  window.AB = {
    init, open, close, toggle, next, prev,
    isOpen: () => state.open,
    currentId: () => state.bookId,
    /* v1.12.1（#2）：供冒烟测试与调试面板检查波形状态 */
    _wave: wave,
    _drawWave: drawWave,
    /* v1.13.0：波形样式与实时频谱的调试入口 */
    _styles: () => WAVE_STYLES.map((s) => s.key),
    _setStyle: setWaveStyle,
    _style: () => wave.style,
    _live: () => ({ on: wave.live2, raf: !!wave.raf, an: !!liveCtx.an, failed: liveCtx.failed }),
    _liveFrame: liveFrame,
    _barValue: barValue,
  };
})();
