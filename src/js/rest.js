/* Folio — 长时间阅读健康提醒
 *
 * v1.8.0 初版：三条通道（文本 / 漫画 / 有声书）共用一个计时器，
 * 达到阈值弹一次「你已经连续读了 N 分钟」，文案是泛泛一句「休息一下」。
 *
 * v1.12.0（#3）按用眼 / 用耳的国际通行建议重做：
 *
 *   看屏幕遵循 20-20-20 —— 每 20 分钟，看向 20 英尺（约 6 米）外，持续 20 秒。
 *   听音频遵循 60-60   —— 音量不超过最大音量的 60%，连续收听不超过 60 分钟。
 *
 * 两套法则的时间尺度差三倍，所以不能再共用一个阈值：原来阅读和收听
 * 都按 45 分钟提醒，对眼睛太晚、对耳朵太晚且没说清音量。现在拆成两条
 * 独立计时，阅读（文本 / 漫画）走 20 分钟，听书走 60 分钟，各自独立
 * 配置、互不干扰；两条同时活跃时，先到的那条先提醒。
 */
(function () {
  'use strict';
  const { $, esc, t } = U;

  const REST = {};

  /* ================= 两套法则的默认参数 ================= */

  /** 20-20-20（用眼）：每 20 分钟，看 6 米外 20 秒 */
  const EYE = { key: 'eye', defaultInterval: 20, rule: '20-20-20', unit: 'eye' };
  /** 60-60（用耳）：音量 ≤60%、连续 ≤60 分钟 */
  const EAR = { key: 'ear', defaultInterval: 60, rule: '60-60', unit: 'ear' };

  /** 当前各通道是否活跃 */
  const active = { text: 0, comic: 0, listen: 0 };

  let tick = null;

  /**
   * 两条独立的计时线，单位毫秒。
   * 分开存是这次改动的核心 —— 合成一个就退回 v1.8.0 的老问题。
   */
  const clock = {
    eye: { elapsed: 0, lastTs: 0 },
    ear: { elapsed: 0, lastTs: 0 },
  };

  /**
   * 读取并规整提醒配置。
   * v1.12.0（#3）：兼容旧版 { enabled, interval } —— 旧字段在 settings.js
   * 里已迁移，这里再兜一层，保证任何入口（含直接改 settings 的测试）
   * 读到的都是 eyeInterval / earInterval 两个数。
   */
  function cfg() {
    const s = S.state.settings;
    let c = s.readerBreak;
    if (!c || typeof c !== 'object') c = s.readerBreak = {};
    if (c.interval != null && c.eyeInterval == null) {
      const old = Number(c.interval);
      c.eyeInterval = Math.max(1, Number.isFinite(old) && old > 0 ? old : EYE.defaultInterval);
      c.earInterval = Math.min(EAR.defaultInterval, c.eyeInterval);
      delete c.interval;
    }
    /* 缺失时补默认值，跟 settings.js 的 brkCfg() 保持同一套兜底 */
    if (!(Number(c.eyeInterval) > 0)) c.eyeInterval = EYE.defaultInterval;
    if (!(Number(c.earInterval) > 0)) c.earInterval = EAR.defaultInterval;
    return c;
  }

  /** 眼睛这条：文本 / 漫画任一在跑就算 */
  function eyeActive() { return !!(active.text || active.comic); }
  /** 耳朵这条：只有听书通道 */
  function earActive() { return !!active.listen; }

  function intervalOf(spec) {
    const c = cfg();
    const raw = spec.key === 'eye' ? c.eyeInterval : c.earInterval;
    const n = Number(raw);
    return Math.max(1, Number.isFinite(n) && n > 0 ? n : spec.defaultInterval);
  }

  function thresholdOf(spec) {
    /*
     * 测试钩子：允许直接指定毫秒阈值，跳过真等待。
     * 主循环有个「至少推进 1ms」的下限，钩子也要照做，
     * 否则阈值 0/1 时 elapsed 永远够不着，测试看起来像没触发。
     */
    const forced = REST._force && REST._force[spec.key];
    if (forced != null) return Math.max(1, forced);
    return intervalOf(spec) * 60000;
  }

  function resetClock(spec) {
    clock[spec.key].elapsed = 0;
    clock[spec.key].lastTs = Date.now();
  }

  REST.reset = function () {
    resetClock(EYE);
    resetClock(EAR);
  };

  /**
   * 通道开关。key: 'text' | 'comic' | 'listen'
   * 会话开始与结束都要调用，确保计时只在真正使用时推进。
   */
  REST.setActive = function (key, on) {
    if (!(key in active)) return;
    const eyeWas = eyeActive();
    const earWas = earActive();
    active[key] = on ? 1 : 0;
    /* 从「不活跃」变为「活跃」时重新计时，避免把闲置时间算进去 */
    if (!eyeWas && eyeActive()) resetClock(EYE);
    if (!earWas && earActive()) resetClock(EAR);
  };

  /** 通道全关 */
  REST.clear = function () {
    active.text = 0; active.comic = 0; active.listen = 0;
    clock.eye.elapsed = 0;
    clock.ear.elapsed = 0;
  };

  /* ================= 弹窗 ================= */

  /**
   * 统一的提示正文（用户指定的措辞）。
   * 后面再接一段「按法则该怎么做」，把建议落到具体动作上。
   */
  function bodyFor(spec, minutes) {
    const head = t('brk.body');
    const tipKey = spec.key === 'eye' ? 'brk.eyeTip' : 'brk.earTip';
    return head + '\n\n' + t(tipKey, { n: minutes });
  }

  function popup(spec) {
    const minutes = intervalOf(spec);
    const isEye = spec.key === 'eye';
    UI.confirm(bodyFor(spec, minutes), {
      title: t(isEye ? 'brk.eyeTitle' : 'brk.earTitle'),
      ok: t(isEye ? 'brk.eyeOk' : 'brk.earOk'),
      cancel: t('brk.later'),
    }).then((ok) => {
      /* 无论用户选哪项都重新计时，否则确认框一关又会立刻再弹 */
      resetClock(spec);
      if (!ok) return;
      /* 立即休息：退出当前界面。护耳那条只要求停下来，不必关掉软件 */
      try {
        if (isEye) {
          if ($('#reader') && $('#reader').classList.contains('on') && window.RD) RD.close();
          else if ($('#comic') && $('#comic').classList.contains('on') && window.CM) CM.close();
        } else if (window.AB && AB.close) {
          AB.close();
        }
      } catch (_) {}
    });
  }

  /* ================= 主循环 ================= */

  function loop() {
    const c = cfg();
    if (!c.enabled) {
      clock.eye.elapsed = 0; clock.eye.lastTs = Date.now();
      clock.ear.elapsed = 0; clock.ear.lastTs = Date.now();
      return;
    }
    const now = Date.now();

    /*
     * 眼睛：文本 / 漫画累计。
     * 时间差取满 1ms 下限：主循环 10 秒一跳，真实运行下 dt 远大于 1，
     * 这个下限只对「同一毫秒内连跳两次」有影响（测试钩子会用极短阈值），
     * 保证累计确实在推进，不会出现永远差一点到阈值的情况。
     */
    const eye = clock.eye;
    const dtEye = Math.max(1, now - (eye.lastTs || now));
    eye.lastTs = now;
    if (!eyeActive()) eye.elapsed = 0;
    else eye.elapsed += dtEye;

    /* 耳朵：只听书累计 */
    const ear = clock.ear;
    const dtEar = Math.max(1, now - (ear.lastTs || now));
    ear.lastTs = now;
    if (!earActive()) ear.elapsed = 0;
    else ear.elapsed += dtEar;

    /*
     * 先判定谁先到。
     * 两条同时超阈值时优先提醒眼睛 —— 视疲劳的反馈比听觉损伤更即时，
     * 而且护耳那条本身要求「停下来」而不是「换个界面继续」。
     */
    if (eyeActive() && eye.elapsed >= thresholdOf(EYE)) {
      eye.elapsed = 0;
      popup(EYE);
      return;
    }
    if (earActive() && ear.elapsed >= thresholdOf(EAR)) {
      ear.elapsed = 0;
      popup(EAR);
    }
  }

  /** 诊断用：两条计时线的累计时长与阈值 */
  REST.debug = function () {
    return {
      eye: { elapsed: clock.eye.elapsed, threshold: thresholdOf(EYE), active: eyeActive() },
      ear: { elapsed: clock.ear.elapsed, threshold: thresholdOf(EAR), active: earActive() },
      active: Object.assign({}, active),
      rule: { eye: EYE.rule, ear: EAR.rule },
    };
  };

  /** 仅供测试：立即跑一次判定 */
  REST.tick = function () { loop(); };

  /** 供冒烟测试直接注入阈值（毫秒），不用真等 20 分钟 */
  REST.setForceThreshold = function (eyeMs, earMs) {
    REST._force = REST._force || {};
    if (eyeMs != null) REST._force.eye = eyeMs;
    if (earMs != null) REST._force.ear = earMs;
  };

  REST.init = function () {
    if (tick) clearInterval(tick);
    resetClock(EYE);
    resetClock(EAR);
    /* 10 秒粒度足够：阈值以分钟计，没必要每秒跑一次 */
    tick = setInterval(loop, 10000);
    REST.sync();
  };

  /** 把设置项的状态同步到界面 */
  REST.sync = function () {
    const c = cfg();
    const sw = $('#brkSw');
    if (sw) sw.classList.toggle('on', !!c.enabled);
    const eyeSel = $('#brkEyeInterval');
    if (eyeSel) eyeSel.value = String(intervalOf(EYE));
    const earSel = $('#brkEarInterval');
    if (earSel) earSel.value = String(intervalOf(EAR));
    /* 关闭时把两条明细置灰，避免误以为还在生效 */
    const wrap = $('#brkDetail');
    if (wrap) wrap.classList.toggle('off', !c.enabled);
  };

  /** 设置项变更：写回并重置计时，避免旧累计带着新阈值继续跑 */
  REST.setInterval = function (which, minutes) {
    const c = cfg();
    const n = Math.max(1, Number(minutes) || 0);
    if (which === 'eye') c.eyeInterval = n;
    else if (which === 'ear') c.earInterval = n;
    S.saveSettings();
    resetClock(which === 'ear' ? EAR : EYE);
    REST.sync();
  };

  REST.EYE = EYE;
  REST.EAR = EAR;
  window.REST = REST;
})();
