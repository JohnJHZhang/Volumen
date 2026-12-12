'use strict';
/*
 * v1.11.0 专项验证：#1 / #2 / #3
 *
 * 必须在 app ready 之前 require main.js —— 它内部要调
 * protocol.registerSchemesAsPrivileged，晚一步就会抛错。
 *
 * 与 smoke-cache 一样把 userData 指向临时目录：
 * 本脚本会走「导入书源」的落地流程，不能碰用户真实书库。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', path.join(os.tmpdir(), 'volumen-smoke-1110-' + process.pid));

require('../../main.js');

let PASS = 0;
let FAIL = 0;
function log(name, ok, extra) {
  if (ok) PASS++;
  else FAIL++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await sleep(400);
  const wins = BrowserWindow.getAllWindows();
  if (!wins.length) { console.log('NO WINDOW'); app.exit(1); return; }
  const w = wins[0];
  if (w.webContents.isLoading()) {
    await new Promise((r) => w.webContents.once('did-finish-load', r));
  }
  await sleep(600);

  const js = (code) => w.webContents.executeJavaScript(code, true);

  /* ===================== #1 导入书源跳转 ===================== */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      // 先离开书源页，确保是从「别处」点进来的
      window.App.goto('home'); await w(260);

      // 走全局入口的真实路径
      window.SRC.focusImport();
      await w(520);

      const hub = document.getElementById('srcHub');
      const sub = document.getElementById('srcPaneSub');
      const list = document.getElementById('srcPaneList');
      const panelNew = document.getElementById('srcPanelNew');
      const urlPanel = document.getElementById('srcPanelUrl');
      const title = document.getElementById('viewTitle');
      const focused = document.activeElement;

      return {
        view: window.S.state.view,
        hubHidden: hub ? hub.classList.contains('hide') : null,
        subOn: sub ? sub.classList.contains('on') : null,
        listOn: list ? list.classList.contains('on') : null,
        panelNewOn: panelNew ? panelNew.classList.contains('on') : null,
        urlOn: urlPanel ? urlPanel.classList.contains('on') : null,
        toolsSub: window.TOOLS ? window.TOOLS.sub : null,
        title: title ? title.textContent : '',
        focusedId: focused ? focused.id : '',
      };
    })()`);

    log('#1 点「导入书源」后进入书源视图', r.view === 'sources', `view=${r.view}`);
    log('#1 跳的是「导入新书源」二级页（#srcPaneSub）', r.subOn === true, `subOn=${r.subOn}`);
    log('#1 不再跳到「已导入书源」页', r.listOn === false, `listOn=${r.listOn}`);
    log('#1 一级页已收起', r.hubHidden === true, `hubHidden=${r.hubHidden}`);
    log('#1 「导入新书源」面板被选中', r.panelNewOn === true, `panelNewOn=${r.panelNewOn}`);
    log('#1 TOOLS.sub 记为 new', r.toolsSub === 'new', `sub=${r.toolsSub}`);
    log('#1 顶栏标题为「导入新书源」', /导入新书源/.test(r.title), `"${r.title}"`);
    log('#1 「从网址导入」表单已展开', r.urlOn === true, `urlOn=${r.urlOn}`);
    log('#1 光标落到网址输入框', r.focusedId === 'srcUrlInput', `focus=${r.focusedId}`);
  }

  /* ===================== #2 品牌区无图标 / 间距 ===================== */
  {
    const r = await js(`(() => {
      const brand = document.querySelector('.brand');
      const mark = document.querySelector('.brand-mark');
      const svgInBrand = brand ? brand.querySelectorAll('svg').length : -1;
      const name = document.querySelector('.brand .name');
      const g = (n, p) => n ? parseFloat(getComputedStyle(n)[p]) : 0;
      const firstNav = document.querySelector('.nav-group .nav-item');
      const nameBox = name ? name.getBoundingClientRect() : null;
      const brandBox = brand ? brand.getBoundingClientRect() : null;
      return {
        hasMark: !!mark,
        svgInBrand,
        padTop: g(brand, 'paddingTop'),
        padBottom: g(brand, 'paddingBottom'),
        nameSize: g(name, 'fontSize'),
        nameHeight: nameBox ? Math.round(nameBox.height) : 0,
        brandHeight: brandBox ? Math.round(brandBox.height) : 0,
        text: name ? name.textContent.replace(/\\s+/g, '') : '',
      };
    })()`);

    log('#2 左侧顶部已无图标（.brand-mark 不存在）', r.hasMark === false);
    log('#2 品牌区内无任何 svg', r.svgInBrand === 0, `svg=${r.svgInBrand}`);
    log('#2 顶部留白 >=22px（避开交通灯）', r.padTop >= 22, `top=${r.padTop}px`);
    log('#2 底部留白 >=14px', r.padBottom >= 14, `bottom=${r.padBottom}px`);
    log('#2 上留白大于下留白（视觉重心下沉）', r.padTop > r.padBottom,
      `${r.padTop} vs ${r.padBottom}`);
    log('#2 名称文字仍在', /竹卷·Volumen/.test(r.text), r.text);
    log('#2 名称字号未变（>=15px）', r.nameSize >= 15, `${r.nameSize}px`);
  }

  /* ===================== #3 三处搜书框已移除 ===================== */
  {
    const r = await js(`(() => {
      const ids = {
        srcSearchInput: 'srcSearchInput',
        srcSearchScope: 'srcSearchScope',
        srcSearchBtn: 'srcSearchBtn',
        srcResults: 'srcResults',
        zlibKw: 'zlibKw',
        zlibSearchBtn: 'zlibSearchBtn',
        zlibResults: 'zlibResults',
      };
      const present = {};
      for (const [k, v] of Object.entries(ids)) present[k] = !!document.getElementById(v);
      // 「导入新书源」面板本就没有搜书框，确认它仍无
      const panelNew = document.getElementById('srcPanelNew');
      const newHasSearch = panelNew ? !!panelNew.querySelector('.src-search') : null;
      // 全站搜索类输入框只应剩工具栏内那个
      const allSearchInputs = Array.from(document.querySelectorAll('input')).filter((n) => {
        const ph = n.getAttribute('placeholder') || '';
        return /搜索书名|书名、作者|书名或作者/.test(ph);
      }).map((n) => n.id || n.className);
      return { present, newHasSearch, allSearchInputs, cssLeft: !!document.querySelector('.src-search') };
    })()`);

    log('#3 「已导入书源」搜索输入框已移除', r.present.srcSearchInput === false);
    log('#3 「已导入书源」搜索范围下拉已移除', r.present.srcSearchScope === false);
    log('#3 「已导入书源」搜索按钮已移除', r.present.srcSearchBtn === false);
    log('#3 「已导入书源」结果容器已移除', r.present.srcResults === false);
    log('#3 「Z-Library」关键词框已移除', r.present.zlibKw === false);
    log('#3 「Z-Library」搜索按钮已移除', r.present.zlibSearchBtn === false);
    log('#3 「Z-Library」结果容器已移除', r.present.zlibResults === false);
    log('#3 「导入新书源」面板内无搜书框', r.newHasSearch === false, `new=${r.newHasSearch}`);
    log('#3 页面内已无 .src-search 区块', r.cssLeft === false);
    log('#3 残留的搜书输入框只剩工具栏模块内搜索',
      r.allSearchInputs.length <= 1, JSON.stringify(r.allSearchInputs));
  }

  /* ===================== Z-Library 登录功能仍完好 ===================== */
  {
    const r = await js(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms));
      window.App.goto('sources');
      if (window.TOOLS) window.TOOLS.showPanel('zlib');
      await w(300);
      return {
        panel: !!document.getElementById('srcPanelZlib'),
        email: !!document.getElementById('zlibEmail'),
        pass: !!document.getElementById('zlibPass'),
        doctor: !!document.getElementById('zlibDoctor'),
        login: !!document.getElementById('zlibLogin'),
        domains: !!document.getElementById('zlibDomains'),
        state: !!document.getElementById('zlibState'),
      };
    })()`);
    log('#3 Z-Library 面板仍在', r.panel === true);
    log('#3 登录相关控件全部保留',
      r.email && r.pass && r.doctor && r.login && r.domains && r.state,
      JSON.stringify(r));
  }

  /* ===================== 全流程无运行时错误 ===================== */
  {
    const errs = await js('window.__ERR__ || []');
    log('v1.11.0 三项改动全程无运行时错误', !errs || errs.length === 0,
      JSON.stringify(errs || []));
  }

  console.log(`\n===== ${PASS} PASS / ${FAIL} FAIL =====`);
  app.exit(FAIL === 0 ? 0 : 1);
});
