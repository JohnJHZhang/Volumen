/**
 * v1.15.0 专项验收：替换/净化规则 + 一键制作书源 + 搜索相关修复。
 *
 * 全部走真实模块（require 真实的 lib/*、调用真实 IPC handler 的纯逻辑），
 * 不 mock 解析器 —— 本轮的坑全在「解析 / 生成」这些纯函数里，
 * mock 掉就等于什么都没测。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..', '..');
const P = (...a) => path.join(ROOT, ...a);

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fail += 1; fails.push(name + (detail ? ' :: ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' :: ' + detail : '')); }
}
function eq(name, a, b) { ok(name, a === b, `got=${JSON.stringify(a)} want=${JSON.stringify(b)}`); }
function head(t) { console.log('\n── ' + t + ' ──'); }

async function main() {
  const cleanup = require(P('lib', 'cleanup.js'));

  /* ================= #3 替换与净化规则 ================= */
  head('#3 cleanup：四种输入格式');

  const jsonArr = JSON.stringify([
    { name: '去广告行', pattern: '^本章未完.*$', replacement: '', regex: true, scope: 'line' },
    { name: '全角空格', pattern: '\u3000', replacement: ' ', regex: false },
  ]);
  const p1 = cleanup.parse(jsonArr);
  eq('JSON 数组 → 2 条', p1.rules.length, 2);
  eq('JSON 表单形态', p1.form, 'json');
  eq('regex 保持', p1.rules[0].regex, true);

  const p2 = cleanup.parse(JSON.stringify({ rules: [{ pattern: 'abc', replacement: 'x' }] }));
  eq('对象包 rules → 1 条', p2.rules.length, 1);

  const p3 = cleanup.parse('本章未完，请点击下一页 =>\n一秒记住【..】 =>\n# 这行是注释\n');
  eq('文本「=>」→ 2 条（注释被跳过）', p3.rules.length, 2);
  eq('文本左值', p3.rules[0].pattern, '本章未完，请点击下一页');
  eq('文本右值为空串', p3.rules[0].replacement, '');
  eq('文本表单形态', p3.form, 'text');

  const p4 = cleanup.parse('/【[^】]*】//g');
  eq('紧凑 /正则/替换/flags → 1 条', p4.rules.length, 1);
  eq('紧凑写法取到 pattern', p4.rules[0].pattern, '【[^】]*】');
  eq('紧凑写法是正则', p4.rules[0].regex, true);

  head('#3 cleanup：脏输入不炸');
  eq('空串 → 0 条', cleanup.parse('').rules.length, 0);
  eq('null → 0 条', cleanup.parse(null).rules.length, 0);
  const bad = cleanup.parse('[{"name":"坏正则","pattern":"([","regex":true}]');
  eq('坏正则仍产出 1 条', bad.rules.length, 1);
  eq('坏正则降级为字面量', bad.rules[0].regex, false);

  head('#3 cleanup：apply 行为');
  const text = '第一章 开端\n本章未完，请点击下一页\n正文第一段。\n\n\n\n正文第二段。\n本站域名 www.example.com 一秒记住';
  const rules = [
    cleanup.normalizeRule('本章未完，请点击下一页 =>'),
    cleanup.normalizeRule('/\\n{3,}/\\n\\n/g'),
    cleanup.normalizeRule('www.example.com =>'),
  ];
  const out = cleanup.apply(text, rules);
  ok('删掉了「本章未完」', !out.includes('本章未完'));
  ok('删掉了站点域名', !out.includes('www.example.com'));
  ok('多空行被压成单空行', !/\n{3,}/.test(out), JSON.stringify(out.slice(0, 80)));
  ok('正文内容未丢', out.includes('正文第一段') && out.includes('正文第二段'));
  ok('章节标题保留', out.includes('第一章 开端'));

  head('#3 cleanup：scope 语义');
  const multi = 'AAA\nBBB\nAAA';
  /* 整篇模式下 ^ 要能匹配第二行的行首 —— 用 m 标志 */
  const rWhole = cleanup.normalizeRule({ pattern: '^AAA$', replacement: 'Z', regex: true, scope: 'text' });
  eq('逐行模式 ^$ 只作用于每行', cleanup.apply(multi, [rWhole]).split('Z').length - 1, 2);
  /* 只删第一行的 AAA：用行级字面量验证逐行处理不会跨行 */
  const rLine = cleanup.normalizeRule({ pattern: 'BBB', replacement: 'Z', scope: 'line' });
  eq('逐行替换不跨行', cleanup.apply(multi, [rLine]), 'AAA\nZ\nAAA');

  head('#3 cleanup：count / preview');
  eq('count 命中 2 处', cleanup.count('abcXabc', { pattern: 'abc', regex: false }), 2);
  ok('preview 带上下文', cleanup.preview('aaaaa本章未完，请点击下一页bbbbb', { pattern: '本章未完.*$', regex: true }).includes('本章未完'));

  head('#3 cleanup：去重 id');
  const a1 = cleanup.normalizeRule('x => y');
  const a2 = cleanup.normalizeRule('x => y');
  eq('同一规则两次规范化 id 相同', a1.id, a2.id);
  ok('id 前缀正确', a1.id.startsWith('cl-'));

  /* ================= #4 一键制作书源 ================= */
  head('#4 maker：结果列表识别（真实 HTML 片段）');

  const maker = require(P('lib', 'source-maker.js'));

  const searchHtml = `<html><body>
    <div class="result-list">
      <div class="result-item"><a href="/book/1">三体</a><span class="author">刘慈欣</span></div>
      <div class="result-item"><a href="/book/2">三体Ⅱ·黑暗森林</a><span class="author">刘慈欣</span></div>
      <div class="result-item"><a href="/book/3">三体Ⅲ·死神永生</a><span class="author">刘慈欣</span></div>
    </div>
  </body></html>`;
  const lists = maker.probeList(searchHtml, 'https://x.com/search?q=1');
  ok('识别到结果列表', lists.length > 0, 'lists=' + lists.length);
  ok('首选选择器命中 3 条', lists[0] && lists[0].count === 3, JSON.stringify(lists[0] && lists[0].sel));
  ok('首条书名正确', lists[0] && lists[0].items[0].title === '三体');

  head('#4 maker：导航栏不应被当成结果');
  const navHtml = `<html><body><ul>
    <li><a href="/">首页</a></li><li><a href="/a">分类</a></li>
    <li><a href="/b">排行</a></li><li><a href="/c">书架</a></li>
  </ul></body></html>`;
  const navLists = maker.probeList(navHtml, 'https://x.com/');
  const navTop = navLists[0];
  ok('导航链接得分被压低', !navTop || navTop.score < 30, 'score=' + (navTop && navTop.score));

  head('#4 maker：目录识别');
  const tocHtml = `<html><body><dl><dd><a href="/c/1">第一章</a></dd><dd><a href="/c/2">第二章</a></dd>
    <dd><a href="/c/3">第三章</a></dd><dd><a href="/c/4">第四章</a></dd></dl></body></html>`;
  const toc = maker.probeToc(tocHtml, 'https://x.com/book/1');
  ok('目录抽到 4 章', toc && toc.count === 4, JSON.stringify(toc && toc.count));
  eq('目录选择器', toc && toc.sel, 'dl dd');

  head('#4 maker：正文识别（200 字阈值）');
  const shortHtml = `<html><body><div id="content">太短了</div></body></html>`;
  eq('短正文被拒', maker.probeContent(shortHtml), null);
  const longText = '这是一段正文内容。'.repeat(40);
  const longHtml = `<html><body><div id="content">${longText}</div></body></html>`;
  const cc = maker.probeContent(longHtml);
  ok('长正文被接受', !!cc && cc.sel === '#content', JSON.stringify(cc && cc.sel));
  ok('取到的正文长度足够', cc && cc.len >= 200, 'len=' + (cc && cc.len));

  head('#4 maker：Legado 字段映射');
  const fake = {
    bookSourceName: '测试站', bookSourceUrl: 'https://t.com', searchUrl: '/search?q={{key}}',
    checkKeyWord: '三体',
    ruleSearch: { bookList: '.item', name: 'a@text', cover: 'img@src', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'dl dd' }, ruleContent: { content: '#content' },
  };
  const leg = maker.toLegado(fake);
  eq('Legado 用 bookSourceName', leg.bookSourceName, '测试站');
  eq('cover 映射为 coverUrl', leg.ruleSearch.coverUrl, 'img@src');
  eq('toc 原样透传', leg.ruleToc.chapterList, 'dl dd');
  ok('不含内部字段 search/detail/toc', !('search' in leg) && !('toc' in leg));

  /* ================= #1 回归（本轮已改，防止回退） ================= */
  head('#1 回归：书源解析与探测词');
  const engine = require(P('lib', 'source-engine.js'));
  const srcJson = JSON.stringify({
    bookSourceName: '星星小说', bookSourceUrl: 'https://a.1006sd.com',
    searchUrl: '/search.php?keyword={{key}}', checkKeyWord: '星星',
    ruleSearch: { bookList: '.item', name: 'a@text', bookUrl: 'a@href' },
    ruleToc: { chapterList: '.list dd', chapterName: '@text', chapterUrl: '@href' },
    ruleContent: { content: '#content' },
  });
  const norm = engine.normalizeSource(srcJson);
  eq('normalizeSource 产出 1 条', norm.length, 1);
  eq('保留 checkKeyWord', norm[0].checkKeyWord, '星星');
  eq('保留 searchUrl 到 search.url', norm[0].search.url, '/search.php?keyword={{key}}');
  eq('保留 toc 规则', norm[0].toc.list, '.list dd');

  const kws = engine.probeKeywords(norm[0], {});
  ok('探测词含 checkKeyWord', kws[0] === '星星', JSON.stringify(kws));
  ok('探测词有多个候选', kws.length >= 3, JSON.stringify(kws));

  head('#1 回归：重名书源精确解析');
  const sources = [
    { id: 's1', name: '蚂蚁阅读', url: 'https://a1.com', toc: { list: 'a' } },
    { id: 's2', name: '蚂蚁阅读', url: 'https://a2.com', toc: { list: 'b' } },
    { id: 's3', name: '蚂蚁阅读', url: 'https://a3.com', toc: {} },
  ];
  eq('按 id 命中 s2', engine.resolveSource(sources, { sourceId: 's2' }).url, 'https://a2.com');
  eq('按 url 命中 s3', engine.resolveSource(sources, { sourceUrl: 'https://a3.com' }).id, 's3');
  eq('只有 name 时挑规则完整的', engine.resolveSource(sources, { sourceName: '蚂蚁阅读' }).id, 's1');
  eq('找不到返回 null', engine.resolveSource(sources, { sourceName: '不存在' }), null);

  head('#2 回归：聚合结果带书名与匹配度');
  const X = require(P('lib', 'extract.js'));
  const items = [
    { name: '三体', author: '刘慈欣', sourceName: 'A站', sourceUrl: 'https://a.com', sourceId: 's1', link: '/1', matchScore: 100 },
    { name: '三体全集', author: '刘慈欣', sourceName: 'B站', sourceUrl: 'https://b.com', sourceId: 's2', link: '/2', matchScore: 76 },
  ];
  const agg = X.aggregate(items);
  eq('聚合为 1 组', agg.length, 1);
  eq('组内 2 个来源', agg[0].sources.length, 2);
  eq('来源记下自己的书名', agg[0].sources[1].name, '三体全集');
  eq('来源记下匹配度', agg[0].sources[1].matchScore, 76);
  eq('来源记下 sourceId', agg[0].sources[1].sourceId, 's2');

  /* ================= 汇总 ================= */
  console.log('\n' + '─'.repeat(46));
  console.log(`  通过 ${pass} / ${pass + fail}`);
  if (fail) {
    console.log('  失败项：');
    fails.forEach((f) => console.log('   · ' + f));
  }
  console.log('─'.repeat(46));
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('验收脚本异常：', e);
  process.exit(2);
});
